import {createCipheriv,createDecipheriv,hkdfSync,randomBytes} from 'node:crypto'
import {fail} from './codex.js'

// Only the same Grok registration can unseal the backlog. Never store the
// pairing code, the task plaintext or an automatically reusable grant here.
function keyFor(id,code){
  return hkdfSync('sha256',Buffer.from(code,'hex'),id,'AgentDesk/grok-outbox/v1',32)
}
function seal(row,context,value){
  const iv=randomBytes(12)
  const cipher=createCipheriv('aes-256-gcm',keyFor(row.id,row.code),iv)
  cipher.setAAD(Buffer.from(context))
  const data=Buffer.concat([cipher.update(JSON.stringify(value),'utf8'),cipher.final()])
  return Buffer.concat([iv,cipher.getAuthTag(),data])
}
function unseal(id,code,context,box){
  try{
    const decipher=createDecipheriv('aes-256-gcm',keyFor(id,code),box.subarray(0,12))
    decipher.setAuthTag(box.subarray(12,28))
    decipher.setAAD(Buffer.from(context))
    return JSON.parse(Buffer.concat([decipher.update(box.subarray(28)),decipher.final()]).toString('utf8'))
  }catch{fail('原登记或排队数据无法核对，未恢复。请检查原对话编号。')}
}

export class Outbox {
  constructor(ledger){
    this.ledger=ledger
    this.db=ledger.db
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS grok_bindings (id TEXT PRIMARY KEY, label BLOB NOT NULL, reconnect TEXT);
      CREATE TABLE IF NOT EXISTS grok_waiting (seq INTEGER PRIMARY KEY, job TEXT UNIQUE, target TEXT NOT NULL, packet BLOB);
      CREATE INDEX IF NOT EXISTS grok_fifo ON grok_waiting(target,seq);`)
    ledger.tx(()=>{
      // Delegated rights are scoped to one DSH process. Never restore them.
      for(const t of this.db.prepare("SELECT id FROM jobs WHERE state='waiting' AND id NOT IN (SELECT job FROM grok_waiting WHERE packet IS NOT NULL)").all()){
        ledger.update(t.id,'cancelled')
      }
      this.db.exec("DELETE FROM grok_waiting WHERE job NOT IN (SELECT id FROM jobs WHERE state IN ('waiting','queued','working','stopping'))")
      this.db.exec("DELETE FROM grok_bindings WHERE reconnect IS NULL AND id NOT IN (SELECT target FROM grok_waiting)")
    })
  }
  binding(row){
    this.db.prepare('INSERT OR IGNORE INTO grok_bindings(id,label) VALUES(?,?)').run(row.id,seal(row,'registration',row.title))
  }
  remember(row,request){
    this.ledger.tx(()=>{
      this.binding(row)
      this.db.prepare('UPDATE grok_bindings SET reconnect=? WHERE id=?').run(request,row.id)
    })
  }
  release(id,request){
    this.db.prepare('UPDATE grok_bindings SET reconnect=NULL WHERE id=? AND reconnect=?').run(id,request)
    this.clean(id)
  }
  clean(id){
    this.db.prepare('DELETE FROM grok_bindings WHERE id=? AND reconnect IS NULL AND NOT EXISTS (SELECT 1 FROM grok_waiting WHERE target=?)').run(id,id)
  }
  forget(id){
    this.db.prepare('DELETE FROM grok_bindings WHERE id=?').run(id)
  }
  dormant(){
    return this.db.prepare('SELECT DISTINCT target FROM grok_waiting JOIN grok_bindings ON id=target').all()
  }
  restore(id,code,request,continuation){
    if(typeof id!=='string'||!/^desktop-[a-f0-9-]{36}$/.test(id)||!/^([a-f0-9]{24})$/.test(code||''))fail('请用原对话的登记信息恢复。')
    const b=this.db.prepare('SELECT * FROM grok_bindings WHERE id=?').get(id)
    if(!b||continuation&&(!request||request!==b.reconnect))fail('原等待已停止或登记失效，请在原会话核对。')
    const title=unseal(id,code,'registration',b.label)
    return {id,title,code,project:'Grok 桌面 · 已登记',updated:Date.now(),log:[]}
  }
  // Called inside the transaction creating the ledger entry.
  enqueue(row,t){
    const packet=t.delegate?null:seal(row,t.task_id,{task:t.task,archive:t.archive})
    if(packet)this.binding(row)
    this.db.prepare('INSERT INTO grok_waiting(job,target,packet) VALUES(?,?,?)').run(t.task_id,row.id,packet)
  }
  waiting(){
    return this.db.prepare('SELECT job,target FROM grok_waiting WHERE packet IS NOT NULL ORDER BY seq').all()
  }
  interrupted(){
    // A task already handed to Xiaoge could have run. Keep the row visible
    // and hold *later* deliveries for this exact registration pending review.
    return this.db.prepare(`SELECT j.id AS job, b.id AS target,
        (SELECT meta FROM events WHERE id=j.id AND kind='inbox' ORDER BY seq DESC LIMIT 1) AS receipt
      FROM jobs j JOIN grok_bindings b ON j.dest='grok|'||b.id
      WHERE j.state IN ('queued','working','stopping')`).all()
  }
  recover(row){
    const result=[]
    for(const v of this.db.prepare('SELECT job,packet FROM grok_waiting WHERE target=? AND packet IS NOT NULL ORDER BY seq').all(row.id)){
      const data=unseal(row.id,row.code,v.job,v.packet)
      result.push({id:v.job,task:data.task,archive:data.archive})
    }
    return result
  }
  remove(t){
    this.db.prepare('DELETE FROM grok_waiting WHERE job=? AND target=?').run(t.task_id,t.id)
    this.clean(t.id)
  }
  // Reserve before handing off to the external inbox. A crash after this point
  // is uncertain, not a reason to repeat an external submit.
  reserve(t){
    this.ledger.tx(()=>{
      const j=this.ledger.read(t.task_id)
      if(j?.state!=='waiting'||!this.ledger.allowed(j.grant_id))fail('任务已撤回或已投递。')
      // Discard the sealed task at handoff. Keep only a marker so that an
      // interrupted delivery can be inspected even when it was the last one.
      if(t.delegate)this.remove(t)
      else if(this.db.prepare('UPDATE grok_waiting SET packet=NULL WHERE job=? AND target=? AND packet IS NOT NULL').run(t.task_id,t.id).changes!==1)
        fail('无法核对排队记录。')
      this.ledger.update(t.task_id,'queued')
    })
  }
}

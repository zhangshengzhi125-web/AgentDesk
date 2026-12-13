import {DatabaseSync} from 'node:sqlite'
import {createHash,randomUUID} from 'node:crypto'
import {build,instance} from './events.js'
import {fail} from './codex.js'
import {createReadStream,writeFileSync,readFileSync,mkdirSync} from 'node:fs'
import {join,dirname} from 'node:path'

export const sha=text=>createHash('sha256').update(text).digest('hex')
export async function fileDigest(path){
  const sum=createHash('sha256')
  for await(const bytes of createReadStream(path))sum.update(bytes)
  return sum.digest('hex')
}
// The ledger keeps digests and state. The optional outbox stores only sealed
// task payloads and registration labels. Pairing codes and tickets stay in memory.
// Active rights are explicitly session-scoped and are never restored on restart.
export class Ledger {
  constructor(path=':memory:'){
    this.db=new DatabaseSync(path)
    if(path!==':memory:')this.folder=join(dirname(path),'receipts')
    this.db.exec('PRAGMA busy_timeout=2500; PRAGMA synchronous=FULL;')
    this.db.exec("CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, dest TEXT NOT NULL, digest TEXT NOT NULL, grant_id TEXT NOT NULL, state TEXT NOT NULL, proof TEXT, updated INTEGER NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS claims (id TEXT PRIMARY KEY, dest TEXT NOT NULL, started INTEGER NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, version TEXT, host TEXT, id TEXT, kind TEXT, meta TEXT);"+
      "CREATE TABLE IF NOT EXISTS revoked (id TEXT PRIMARY KEY, at INTEGER NOT NULL);"+
      "CREATE TABLE IF NOT EXISTS speeches (id TEXT PRIMARY KEY, meeting TEXT, round INTEGER, seat TEXT, digest TEXT, UNIQUE(meeting, round, seat));")
  }
  tx(fn){
    this.db.exec('BEGIN IMMEDIATE')
    try {const result=fn();this.db.exec('COMMIT');return result}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  note(id,kind,meta={}){
    this.db.prepare('INSERT INTO events(at,version,host,id,kind,meta) VALUES (?,?,?,?,?,?)').run(Date.now(),build,instance,id,kind,JSON.stringify(meta))
  }
  read(id){return this.db.prepare('SELECT * FROM jobs WHERE id=?').get(id)}
  recent(dest){return this.db.prepare('SELECT * FROM jobs WHERE dest=? ORDER BY updated DESC, rowid DESC LIMIT 10').all(dest)}
  allowed(id){return !this.db.prepare('SELECT 1 FROM revoked WHERE id=?').get(id)}
  add(id,dest,task,grant,enqueue=null){
    const digest=sha(JSON.stringify([dest,grant,task]))
    return this.tx(()=>{
      if(!this.allowed(grant))fail('授权已撤销。')
      const old=this.read(id)
      if(old){
        if(old.digest!==digest)fail('同一编号的目标、任务内容或授权出现变化，已阻止重复执行。')
        return false
      }
      const state=enqueue?'waiting':'queued'
      this.db.prepare("INSERT INTO jobs VALUES(?,?,?,?,?,NULL,?)").run(id,dest,digest,grant,state,Date.now())
      enqueue?.()
      this.note(id,state,{dest,grant,digest})
      return true
    })
  }
  claim(id,dest){
    return this.tx(()=>{
      const j=this.read(id)
      if(j?.state!=='queued'||j.dest!==dest||!this.allowed(j.grant_id))return false
      const changed=this.db.prepare('INSERT OR IGNORE INTO claims VALUES(?,?,?)').run(id,dest,Date.now()).changes
      if(!changed)return false
      this.update(id,'working')
      return true
    })
  }
  update(id,state,proof=null){
    this.db.prepare('UPDATE jobs SET state=?,proof=?,updated=? WHERE id=?').run(state,proof?JSON.stringify(proof):null,Date.now(),id)
    this.note(id,state,proof||{})
  }
  revoke(grant){
    this.tx(()=>{
      if(!this.db.prepare('INSERT OR IGNORE INTO revoked VALUES(?,?)').run(grant,Date.now()).changes)return
      this.note(grant,'revoked')
      for(const row of this.db.prepare("SELECT id,state FROM jobs WHERE grant_id=? AND state IN ('queued','working')").all(grant))
        this.update(row.id,row.state==='queued'?'cancelled':'stopping')
    })
  }
  done(id,state,proof,cleanup=null){
    return this.tx(()=>{
      const job=this.read(id)
      if(!job||!['waiting','working','stopping','queued'].includes(job.state))return false
      cleanup?.()
      const active=this.allowed(job.grant_id)&&job.state!=='stopping'
      this.update(id,active||state==='cancelled'||state==='unknown'?state:'late',proof)
      return active
    })
  }
  async verified(id,grant,path){
    const j=this.read(id)
    if(!j||j.grant_id!==grant||j.state!=='reported'||!this.allowed(grant))return null
    const p=JSON.parse(j.proof||'{}')
    if(!p.fileHash||p.pathHash!==sha(path))return null
    const digest=await fileDigest(path).catch(()=>null)
    if(digest!==p.fileHash||!this.allowed(grant))return null
    return p
  }
  saveReport(id,report){
    if(!this.folder||!/^[0-9a-f-]{36}$/i.test(id))return {}
    mkdirSync(this.folder,{recursive:true})
    const file=join(this.folder,id+'.txt')
    writeFileSync(file,report,{flag:'wx',mode:0o600})
    return {fileHash:sha(readFileSync(file)),pathHash:sha(file)}
  }
  restore(j){
    if(!this.folder||j.state!=='reported'||!this.allowed(j.grant_id))return null
    const proof=JSON.parse(j.proof||'{}')
    if(!proof.fileHash||!proof.pathHash)return null
    const file=join(this.folder,j.id+'.txt')
    try{
      const bytes=readFileSync(file)
      if(sha(file)===proof.pathHash&&sha(bytes)===proof.fileHash&&proof.reportHash===proof.fileHash)
        return bytes.toString('utf8')
    }catch{}
    return '回报文件缺失或摘要不符，已停止恢复，未重做。'
  }
  speech(c,side,message){
    const hash=sha(message)
    this.tx(()=>{
      const result=this.db.prepare("INSERT OR IGNORE INTO speeches VALUES(?,?,?,?,?)").run(c.messageId,c.id,c.round,side,hash)
      if(result.changes!==1)fail('本轮发言已经入账。')
      this.note(c.messageId,'reply',{meeting:c.id,round:c.round,side,hash,...c.receipt})
    })
  }
  close(){this.db.close()}
}

import {DatabaseSync} from 'node:sqlite'
import {createHash,randomUUID} from 'node:crypto'
import {join} from 'node:path'
import {fail} from './codex.js'

const digest=data=>createHash('sha256').update(data).digest('hex')
const transmitting=new Set(['running','waiting','paused'])
const states=new Set([...transmitting,'interrupted','review','accepted','blocked','stopped'])
const sources=new Set(['dsh','service'])
const lastNote='服务已中断。核对在途任务及回报后，由本人重新授权。未自动重派。'

// A separate, user-local archive. Never serialize live grants, step prompts,
// connection handles, pairing codes, adapter commands, or a task claim ticket.
export function recordOf(p){
  const {abort,steps,policyId,seats,managedBy,...record}=p
  const active=[...steps.values()].map(({index,role,kind,task_id,workerPid})=>({index,role,kind,task_id,workerPid}))
  return {...record,active}
}

export class ProjectArchive {
  constructor(root){
    this.db=new DatabaseSync(join(root,'projects.sqlite'))
    this.db.exec(`PRAGMA busy_timeout=3000; PRAGMA synchronous=FULL;
      CREATE TABLE IF NOT EXISTS project_owners(source TEXT PRIMARY KEY, token TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS projects(
        seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, source TEXT NOT NULL, revision INTEGER NOT NULL,
        state TEXT NOT NULL, goal TEXT NOT NULL, updated INTEGER NOT NULL, body TEXT NOT NULL, digest TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS project_source_seq ON projects(source,seq);`)
  }
  tx(run){
    this.db.exec('BEGIN IMMEDIATE')
    try{const result=run();this.db.exec('COMMIT');return result}
    catch(e){this.db.exec('ROLLBACK');throw e}
  }
  read(id){
    const row=this.db.prepare('SELECT * FROM projects WHERE id=?').get(id)
    if(!row)fail('找不到该项目记录。')
    if(digest(row.body)!==row.digest)fail('项目档案校验失败，已禁止恢复。')
    const p=JSON.parse(row.body)
    if(p.id!==row.id||p.revision!==row.revision||p.source!==row.source||p.state!==row.state||
       p.goal!==row.goal||!states.has(p.state)||!Array.isArray(p.items)||!Array.isArray(p.events))
      fail('档案格式不正确，已禁止恢复。')
    return p
  }
  list(){
    return this.db.prepare('SELECT id,source,state,revision,substr(goal,1,160) goal,updated FROM projects ORDER BY updated DESC,seq DESC LIMIT 500').all()
  }
  markInterrupted(p){
    p.state='interrupted';p.revision++;p.stage='待重新授权';p.note=lastNote
    p.interruptedSteps=p.active||[]
    p.active=[]
    for(const step of p.interruptedSteps)
      p.events.push({time:Date.now(),text:'中断时正在处理 '+step.role+' · '+step.kind+'，请核对原单。',task_id:step.task_id})
    p.events.push({text:lastNote,time:Date.now()})
    this.put(p)
  }
  interrupt(id){
    this.tx(()=>{
      if(!this.owns())return
      const record=this.read(id)
      if(record.source===this.source&&transmitting.has(record.state))this.markInterrupted(record)
    })
  }
  // One writer per source. A retiring DSH instance cannot overwrite newer
  // progress if both copies briefly overlap while the plugin reloads.
  acquire(source){
    if(!sources.has(source)||this.source)fail('项目来源无效。')
    this.source=source
    this.token=randomUUID()
    return this.tx(()=>{
      const row=this.db.prepare('SELECT id FROM projects WHERE source=? ORDER BY seq DESC LIMIT 1').get(source)
      const p=row?this.read(row.id):null
      this.db.prepare('INSERT OR REPLACE INTO project_owners VALUES(?,?)').run(source,this.token)
      if(!p||['accepted','stopped'].includes(p.state))return null
      if(transmitting.has(p.state))this.markInterrupted(p)
      delete p.active
      return {...p,steps:new Map(),abort:new AbortController()}
    })
  }
  owns(){
    try{return this.db.prepare('SELECT token FROM project_owners WHERE source=?').get(this.source)?.token===this.token}
    catch{return false}
  }
  put(p){
    if(!this.owns())fail('服务实例已变化，旧实例已停止后续操作。')
    const body=JSON.stringify({...p,source:this.source})
    const result=this.db.prepare(`INSERT INTO projects(id,source,revision,state,goal,updated,body,digest) VALUES(?,?,?,?,?,?,?,?)
       ON CONFLICT(id) DO UPDATE SET revision=excluded.revision,state=excluded.state,updated=excluded.updated,
       body=excluded.body,digest=excluded.digest WHERE projects.source=excluded.source AND projects.revision=excluded.revision-1`)
      .run(p.id,this.source,p.revision,p.state,p.goal,Date.now(),body,digest(body))
    if(result.changes!==1)fail('项目版本已变化，请重新核对。')
  }
  save(p){ this.tx(()=>this.put(recordOf(p))) }
  close(){this.db.close()}
}

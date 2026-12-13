import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {randomUUID,randomBytes} from 'node:crypto'
import {homedir} from 'node:os'
import {basename,isAbsolute,join} from 'node:path'
import {existsSync,readFileSync} from 'node:fs'
import {open,readdir,readFile,stat,lstat,mkdir} from 'node:fs/promises'
import {fail,PublicError} from './codex.js'

const uid=/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i
const title=s=>typeof s==='string'?s.replace(/\s+/g,' ').trim().slice(0,95):''
const dirs=async p=>(await readdir(p,{withFileTypes:true}).catch(()=>[])).filter(d=>d.isDirectory()&&!d.isSymbolicLink())
const problem='Grok 未返回完整回复。请检查 Grok 终端登录和额度，核对原会话后再决定是否重发。'
const add=(row,m)=>{ row.log.push({...m,seq:randomUUID()});row.log=row.log.slice(-24);row.updated=Date.now() }
function localExe() {
  try {
    const file=JSON.parse(readFileSync(new URL('./local.json',import.meta.url),'utf8').replace(/^\uFEFF/,'')).grok
    if (file && isAbsolute(file)&&basename(file).toLowerCase()==='grok.exe'&&existsSync(file)) return file
  } catch {}
  return ''
}

// Read only the documented ACP visible text events. Never replay tools or thoughts.
export function grokMessages(lines,id) {
  const rows=[]
  let role=''
  for (const line of lines) {
    let event
    try { event=JSON.parse(line) } catch {continue}
    if (event?.method!=='session/update') continue
    const p=event.params
    if (p?.sessionId&&p.sessionId!==id) continue
    const u=p?.update||p
    const kind=u?.sessionUpdate
    const next=kind==='user_message_chunk'?'user':kind==='agent_message_chunk'?'assistant':''
    if (!next || u.content?.type!=='text'||typeof u.content.text!=='string') continue
    if (role!==next) rows.push({role:next,seq:rows.length,text:''})
    role=next
    rows.at(-1).text=(rows.at(-1).text+u.content.text).slice(-24000)
  }
  return rows.filter(m=>m.text.trim()).slice(-24)
}

export class Grok {
  constructor(options={}) {
    this.exe=options.exe??localExe()
    this.home=options.home||process.env.GROK_HOME||join(homedir(),'.grok')
    this.room=options.room||join(process.env.AGENTDESK_DATA||process.env.LOCALAPPDATA||homedir(),'AgentDesk','grok-room')
    this.env=options.env||process.env
    this.local=new Map()
    this.saved=new Map()
    this.jobs=new Map()
    this.scanTime=0
  }
  async scan() {
    const root=join(this.home,'sessions'), found=new Map()
    for(const group of await dirs(root)) {
      const path=join(root,group.name)
      for(const child of await dirs(path)) {
        const id=child.name
        if(!uid.test(id)) continue
        const folder=join(path,id),file=join(folder,'summary.json')
        try {
          const st=await lstat(file)
          if(!st.isFile()||st.size>512000) continue
          const s=JSON.parse(await readFile(file,'utf8'))
          const info=s.info||{},cwd=info.cwd||s.cwd
          if ((info.sessionId||info.session_id||id)!==id||typeof cwd!=='string'||!isAbsolute(cwd)||cwd.startsWith('\\\\')||s.archived||s.is_subagent) continue
          found.set(id,{id,folder,cwd,title:title(s.generated_title)||title(info.title)||title(s.title)||'Grok · '+id.slice(-6),project:basename(cwd),updated:st.mtimeMs,log:[]})
        } catch {}
      }
    }
    for(const [id,row] of this.local){
      if(!row.code&&!this.jobs.has(id)&&found.has(id)&&row.fresh)row.fresh=false
    }
    this.saved=found
    this.scanTime=Date.now()
  }
  async list(force=false) {
    if(force||Date.now()-this.scanTime>5000) {
      this.loading??=this.scan().finally(()=>{this.loading=null})
      await this.loading
    }
    const entries=new Map([...this.saved,...this.local])
    return [...entries.values()].map(({id,title,project,updated,code})=>({id,title,project,updated,front:false,
      active:this.local.has(id),manual:!!code,busy:this.jobs.has(id)})).sort((a,b)=>+b.active-+a.active||b.updated-a.updated)
  }
  async check(id) {
    await this.list()
    const row=this.local.get(id)||this.saved.get(id)
    if(!row)fail('请重新选择可用的 Grok 会话。')
    return row
  }
  create(label) {
    if(!this.exe)fail('未找到 grok.exe。请安装 Grok Build 命令行并刷新协作台配置。')
    if(this.local.size>=100)fail('本次打开的 Grok 窗口过多。')
    const id=randomUUID()
    this.local.set(id,{id,cwd:this.room,title:title(label)||'新 Grok 对话 · '+id.slice(-6),project:'Grok 终端',updated:Date.now(),log:[],fresh:true})
    return id
  }
  // Grok Build desktop chooses a mailbox explicitly. No global chat hooks or history access.
  pair(label) {
    if(!title(label)||this.local.size>=100)fail('请指定一个简短的窗口名称，或先断开不用的窗口。')
    const id='desktop-'+randomUUID(),code=randomBytes(12).toString('hex')
    this.local.set(id,{id,code,title:title(label),project:'Grok 桌面 · 已登记',updated:Date.now(),log:[]})
    return {id,code,note:'已登记。请保留配对码，仅用本对话的配对码收件、回复或断开。不要把配对码转发给其他助手。'}
  }
  paired(code) {
    const r=code&&[...this.local.values()].find(x=>x.code&&x.code===code)
    if(!r)fail('配对码无效或窗口已断开。请在原 Grok 聊天重新登记。')
    return r
  }
  mail(action,code,ticket,message) {
    const row=this.paired(code),job=this.jobs.get(row.id)
    if(action==='disconnect'){
      job?.cancel()
      this.local.delete(row.id)
      return {disconnected:true}
    }
    if(action==='receive')return job?{ticket:job.ticket,text:job.input,pending:true}:{pending:false}
    if(!job||ticket!==job.ticket||action!=='reply'||!message?.trim()||message.length>16000)fail('请先接收并核对当前收件编号。过期或已回复的消息不能再次提交。')
    job.complete(message)
    return {delivered:true}
  }
  async history(r) {
    const folder=r.folder||this.saved.get(r.id)?.folder
    if(!folder)return []
    const path=join(folder,'updates.jsonl')
    const st=await lstat(path).catch(()=>null)
    if(!st?.isFile())return []
    if(r.cache?.at===st.mtimeMs&&r.cache.size===st.size)return r.cache.messages
    const file=await open(path,'r')
    try {
      const length=Math.min(st.size,1024*1024),buf=Buffer.alloc(length)
      const {bytesRead}=await file.read(buf,0,length,st.size-length)
      const messages=grokMessages(buf.toString('utf8',0,bytesRead).split('\n'),r.id)
      r.cache={at:st.mtimeMs,size:st.size,messages}
      return messages
    } finally {await file.close()}
  }
  async read(id) {
    const row=await this.check(id)
    let messages=await this.history(row)
    const job=this.jobs.get(id)
    if (row.log.length && (!messages.length || (row.cache?.at||0)<=row.updated))messages=row.log
    messages=[...messages]
    if(job){
      if(messages.at(-1)?.text!==job.input)messages.push({role:row.code?'pending':'user',text:job.input,seq:job.ticket})
      if(job.partial)messages.push({role:'assistant',text:job.partial,partial:true,seq:job.ticket+'-p'})
    }
    if(row.error)messages.push({role:'notice',text:row.error,seq:'error'})
    return {messages,busy:!!job,manual:!!row.code,waiting:false}
  }
  async ready(id) {
    const row=await this.check(id)
    if(this.jobs.has(id))fail('Grok 正在工作或等待原窗口收件。')
    if(!row.code){
      if(!this.exe)fail('本机没有可用的 Grok 命令行。')
      if(row.cwd===this.room)await mkdir(this.room,{recursive:true})
      if(!(await stat(row.cwd).catch(()=>null))?.isDirectory())fail('Grok 项目目录已不可用。')
      const active=await readFile(join(this.home,'active_sessions.json'),'utf8').catch(()=>null)
      if(active?.includes(id))fail('Grok 终端正在使用此会话。请先结束当前任务，或新建对话。')
    }
    return row
  }
  async begin(id,input,signal) {
    const row=await this.ready(id)
    const history=await this.history(row)
    signal?.throwIfAborted()
    if(this.jobs.has(id))fail('Grok 正在工作。')
    if(history.length&&(!row.log.length||row.cache.at>row.updated))row.log=history
    if(!row.code)this.local.set(id,row)
    row.error=''
    const job={ticket:randomUUID(),input,partial:''}
    this.jobs.set(id,job)
    const done=new Promise((resolve,reject)=>{
      let child,settled=false
      const finish=(answer,error)=>{
        if(settled)return
        settled=true
        clearTimeout(timer)
        signal?.removeEventListener('abort',job.cancel)
        this.jobs.delete(id)
        if(error) {
          child?.kill()
          row.error=error
          reject(new PublicError(error))
          return
        }
        add(row,{role:'user',text:input})
        add(row,{role:'assistant',text:answer})
        row.fresh=false
        this.scanTime=0
        resolve(answer)
      }
      job.cancel=()=>finish(null,'该次等待已停止，未自动重发。')
      job.complete=text=>finish(text)
      const timer=setTimeout(()=>finish(null,row.code?'Grok 桌面收件已超时。':problem),row.code?600000:180000)
      signal?.addEventListener('abort',job.cancel,{once:true})
      if(row.code)return
      const env={...this.env}
      for(const k of Object.keys(env))if(/^(ELECTRON_|DSH_|NODE_OPTIONS$|CODEX_)/i.test(k))delete env[k]
      const args=[row.fresh?'--session-id':'--resume',id,'--no-auto-update','--deny','*','--permission-mode','dontAsk',
        '--disable-web-search','--no-subagents','--no-memory','--max-turns','1','--verbatim','--output-format','stream-json','--include-partial-messages','-p']
      try {
        child=spawn(this.exe,args,{env,cwd:row.cwd,windowsHide:true,stdio:['pipe','pipe','pipe']})
        let final='',err='',mismatch=false
        child.on('error',()=>finish(null,problem))
        child.stdin.on('error',()=>{})
        child.stderr.on('data',b=>{if(err.length<8000)err+=b.toString()})
        createInterface({input:child.stdout}).on('line',line=>{
          if(settled||line.length>4000000)return
          let e
          try{e=JSON.parse(line)}catch{return}
          if(!e)return
          if(e.session_id&&e.session_id!==id){mismatch=true;return}
          if(e.type==='assistant'){
            const body=e.message?.content?.filter?.(s=>s.type==='text').map(s=>s.text).join('')||e.text||''
            if(typeof body==='string')job.partial=((e.subtype==='delta'?job.partial:'')+body).slice(-24000)
          }
          if(e.type==='result'&&e.session_id===id&&e.subtype==='success'&&!e.is_error&&typeof e.result==='string')final=e.result.trim().slice(0,24000)
        })
        child.on('close',exit=>{
          if(exit===0&&final&&!mismatch)return finish(final)
          finish(null,mismatch?'Grok 返回了其他会话的编号，已停止。':/auth|login|sign in|unauthorized|api.key/i.test(err)?'请先在 Grok 终端登录，再检查原对话。':problem)
        })
        child.stdin.end(input,'utf8')
      } catch { finish(null,problem) }
    })
    done.catch(()=>{})
    return {ticket:job.ticket,manual:!!row.code,done}
  }
  dispose(){for(const job of this.jobs.values())job.cancel();this.local.clear()}
}

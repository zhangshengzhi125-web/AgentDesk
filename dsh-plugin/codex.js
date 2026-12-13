import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {Changes} from './events.js'
import {existsSync, readFileSync} from 'node:fs'
import {isAbsolute, basename} from 'node:path'
import {randomUUID} from 'node:crypto'
import {homedir} from 'node:os'
import {mkdir} from 'node:fs/promises'
import {join} from 'node:path'

export class PublicError extends Error {}
export class WindowOccupied extends PublicError {}
export const fail = message => { throw new PublicError(message) }
const busy = '这个 Codex 对话正在工作或已被其他窗口占用。请等任务结束，或切换到其他对话。'
const codexId = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i
const safeName = s => String(s || '').replace(/\s+/g,' ').trim().slice(0,110)

function locateCodex() {
  // Only use the absolute Codex executable selected by the local installer.
  try {
    const path = JSON.parse(readFileSync(new URL('./local.json', import.meta.url),'utf8').replace(/^\uFEFF/,'')).codex
    if (isAbsolute(path) && basename(path).toLowerCase()==='codex.exe' && existsSync(path)) return path
  } catch {}
  fail('未找到 Codex 命令行。若 Codex 已升级，请重新运行协作台安装脚本。')
}

// Public, local app-server API. Never open Codex's databases or session files.
class Rpc {
  constructor() { this.n = 0; this.pending = new Map() }
  start() {
    if (this.proc) return this.ready
    const env = {...process.env}
    for (const k of Object.keys(env)) if (/^(ELECTRON_|DSH_|NODE_OPTIONS$)/i.test(k)) delete env[k]
    const p = this.proc = spawn(locateCodex(),['app-server','--stdio'],{windowsHide:true,cwd:homedir(),env,stdio:['pipe','pipe','ignore']})
    const close = () => {
      if (this.proc !== p) return
      this.proc = null
      this.onDisconnect?.()
      for (const fn of this.pending.values()) fn({error:{}})
      this.pending.clear()
    }
    p.on('error',close); p.on('exit',close); p.stdin.on('error',close)
    createInterface({input:p.stdout}).on('line',line=>{
      if (this.proc !== p) return
      let msg
      try { msg = JSON.parse(line) } catch { return }
      if (msg.method && msg.id != null) {
        // The bridge never grants a permission or an approval on the user's behalf.
        p.stdin.write(JSON.stringify({id:msg.id,error:{code:-32601,message:'Use the original Codex window for interactive actions.'}})+'\n')
      } else if (msg.id != null) this.pending.get(msg.id)?.(msg)
      else if (msg.method) this.onEvent?.(msg.method,msg.params)
    })
    this.ready = this.request('initialize',{clientInfo:{name:'dsh_desktop_bridge',version:'2.0.0'},capabilities:{experimentalApi:true}})
      .then(()=>p.stdin.write('{"method":"initialized"}\n')).catch(err=>{p.kill();close();throw err})
    return this.ready
  }
  request(method,params,timeout=18000) {
    const id = ++this.n
    return new Promise((resolve,reject)=>{
      const timer = setTimeout(()=>{
        this.pending.delete(id)
        reject(new PublicError('Codex 响应超时。请检查原对话状态，避免重复发送。'))
      },timeout)
      this.pending.set(id,msg=>{
        clearTimeout(timer); this.pending.delete(id)
        if (!msg.error) return resolve(msg.result)
        const s = String(msg.error.message || '')
        if (method==='thread/resume' && /lock|writer|busy|already active|another process/i.test(s))
          return reject(new WindowOccupied(busy))
        reject(new PublicError(/lock|writer|busy|active/i.test(s) ? busy :
          'Codex 暂时无法处理此会话。请在 Codex 中确认它可用，或选择其他会话。'))
      })
      this.proc.stdin.write(JSON.stringify({method,params,id})+'\n')
    })
  }
  async call(method,params) { await this.start(); return this.request(method,params) }
  dispose() { this.proc?.stdin.end() }
}

export function publicCodexTurns(data) {
  const messages = []
  for (const t of [...data].reverse()) {
    for (const item of t.items || []) {
      let text, role
      if (item.type==='userMessage') {
        text = (item.content || []).filter(p=>p.type==='text').map(p=>p.text).join('\n')
        role = 'user'
      } else if (item.type==='agentMessage' && item.phase!=='commentary') {
        text = item.text
        role = 'assistant'
      }
      if (text?.trim()) messages.push({role,text:text.slice(0,24000),turn:t.id,seq:item.id})
    }
  }
  return messages.slice(-20)
}

export class Codex {
  constructor(api=new Rpc()) {
    this.api = api
    this.live = new Map()
    this.changes=new Changes()
    this.api.onDisconnect=()=>{this.page=null;this.live.clear();this.changes.emit()}
    this.api.onEvent=(method,param)=>this.event(method,param)
  }
  event(method,p) {
    const current = this.live.get(p?.threadId)
    if (!current || (current.turn && (p.turnId || p.turn?.id)!==current.turn)) return
    if (method==='item/agentMessage/delta') current.text = ((current.text||'')+p.delta).slice(-24000)
    if (method==='turn/completed') {
      current.done = true
      this.live.delete(p.threadId)
      this.changes.emit();this.onChange?.()
      // Release the local writer as soon as this turn is complete.
      this.api.call('thread/unsubscribe',{threadId:p.threadId}).catch(()=>{})
    }
  }
  async threadPage(includedThreadIds,cursor) {
    const params={limit:100,currentAccountOnly:true,sortKey:'updated_at',archived:false,sourceKinds:['appServer','vscode','cli','exec']}
    if(includedThreadIds)params.includedThreadIds=includedThreadIds
    if(cursor)params.cursor=cursor
    const {data,nextCursor}=await this.api.call('thread/list',params)
    const rows=data.filter(t=>!t.ephemeral && !t.parentThreadId && typeof t.id==='string' && codexId.test(t.id))
      .map(t=>({id:t.id,title:safeName(t.name)||'未命名对话 · '+t.id.slice(-6),project:basename(t.cwd||''),updated:t.updatedAt*1000,
        busy:t.status?.type==='active'||this.live.has(t.id),front:false,active:t.status?.type==='idle'||t.status?.type==='active'}))
    return {rows,nextCursor}
  }
  async list(force=false,keep=[]) {
    let page=this.page
    if(force || !page || Date.now()-this.at>=4000){
      page=await this.threadPage()
      page.extra=new Map()
      this.page=page
      this.at=Date.now()
    }
    if(!page.nextCursor || !keep.length)return page.rows
    const ids=[...new Set(keep.filter(id=>typeof id==='string' && codexId.test(id) && !page.rows.some(t=>t.id===id)))]
    if(!ids.length)return page.rows
    const missing=ids.filter(id=>!page.extra.has(id))
    if(missing.length){
      // Filter by the requested IDs before pagination. Older servers may ignore
      // this filter, so follow their opaque cursors but retain only exact matches.
      const found=new Map(),seen=new Set(),deadline=Date.now()+18000
      let cursor
      do{
        const {rows,nextCursor}=await this.threadPage(missing,cursor)
        for(const row of rows)if(missing.includes(row.id))found.set(row.id,row)
        if(found.size===missing.length || !nextCursor)break
        if(typeof nextCursor!=='string'||seen.has(nextCursor)||Date.now()>=deadline)fail('Codex 会话列表未能完整加载，请稍后刷新。')
        seen.add(nextCursor)
        cursor=nextCursor
      }while(true)
      for(const id of missing)page.extra.set(id,found.get(id))
    }
    return [...page.rows,...ids.map(id=>page.extra.get(id)).filter(Boolean)]
  }
  async check(id) {
    if (typeof id!=='string' || !codexId.test(id) || !(await this.list(false,[id])).some(t=>t.id===id)) fail('请选择列表中的 Codex 对话。')
  }
  async read(id) {
    await this.check(id)
    const {data}=await this.api.call('thread/turns/list',{threadId:id,limit:8,itemsView:'full',sortDirection:'desc'})
    const current=this.live.get(id)
    const messages=publicCodexTurns(data)
    const busyNow=data[0]?.status==='inProgress'||!!current
    if (current?.text && messages.at(-1)?.text!==current.text) messages.push({role:'assistant',text:current.text,partial:true})
    return {messages,busy:busyNow,waiting:false}
  }
  async send(id,text,signal,created,authorized) {
    const fresh=id==='@new'
    if(fresh){
      const cwd=join(process.env.AGENTDESK_DATA||process.env.LOCALAPPDATA||homedir(),'AgentDesk','codex-room')
      await mkdir(cwd,{recursive:true})
      signal?.throwIfAborted()
      const r=await this.api.call('thread/start',{cwd,approvalPolicy:'never',sandbox:'read-only'})
      id=r.thread.id
      if(!codexId.test(id))fail('无法新建 Codex 讨论会话。')
      created?.(id)
      this.at=0
    }else{
      await this.check(id)
      if (this.live.has(id) || (await this.read(id)).busy) fail(busy)
    }
    if (this.live.has(id)) fail(busy)
    const current={text:''}
    this.live.set(id,current)
    try {
      signal?.throwIfAborted()
      const r=fresh?{thread:{id}}:await this.api.call('thread/resume',{threadId:id,excludeTurns:true,sandbox:'read-only',approvalPolicy:'never'})
      if (r.thread.id!==id) fail(busy)
      if (r.thread.status?.type==='active') throw new WindowOccupied(busy)
      signal?.throwIfAborted()
      if(authorized&&!authorized())fail('已撤销，未启动 Codex。')
      const result=await this.api.call('turn/start',{threadId:id,clientUserMessageId:randomUUID(),
        input:[{type:'text',text:'【来自 多方协作台 · 请仅作文字回复，勿调用工具或转发】\n'+text,text_elements:[]}]})
      current.turn=result.turn.id
      this.at=0
      return {accepted:true,turn:current.turn,id}
    } catch(e) {
      this.live.delete(id)
      this.api.call('thread/unsubscribe',{threadId:id}).catch(()=>{})
      throw e
    }
  }
  async answer(id,turn) {
    if(this.live.get(id)?.turn===turn)return null
    const {data}=await this.api.call('thread/turns/list',{threadId:id,limit:5,itemsView:'full',sortDirection:'desc'})
    const row=data.find(t=>t.id===turn)
    if(!row||row.status==='inProgress')return null
    if(row.status!=='completed')fail('Codex 本次回复未完成。')
    const text=publicCodexTurns([row]).filter(m=>m.role==='assistant').at(-1)?.text
    if(!text?.trim())fail('Codex 未返回可见文字。')
    return text
  }
  async waitAnswer(id,turn,signal){
    while(this.live.get(id)?.turn===turn)await this.changes.wait(this.changes.revision,signal)
    signal.throwIfAborted()
    const text=await this.answer(id,turn)
    if(!text)fail('未确认 Codex 完成事件，已保留原会话，未重发。')
    return text
  }
  dispose() { this.api.dispose() }
}

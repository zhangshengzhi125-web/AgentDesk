import {Work} from './work.js'
import {Ledger} from './ledger.js'
import {TaskDesk} from './tasks.js'
import {Projects} from './projects.js'
import {Control} from './control.js'
import {Hub} from './hub.js'
import {Changes,Wake,build,instance} from './events.js'
import {randomUUID} from 'node:crypto'
import {basename} from 'node:path'
import {Codex, PublicError, WindowOccupied, fail} from './codex.js'

const textOnly = c => Array.isArray(c) ? c.filter(p=>p?.type==='text' && typeof p.text==='string').map(p=>p.text).join('\n') : ''
const clean = t=>typeof t==='string' ? t.replace(/\s+/g,' ').trim().slice(0,120) : ''
const limited = msgs=>{
  let left=90000, out=[]
  for (const m of [...msgs].reverse()) {
    if (left<1) break
    const text=m.text.slice(0,Math.min(24000,left))
    out.unshift({...m,text:text+(text.length<m.text.length?'…':'')})
    left-=text.length
  }
  return out
}

export function visible(records) {
  const messages=[]
  for (const {event:e} of records) {
    if (!e || (e.surfaceOp && (e.surfaceOp.kind??e.surfaceOp)!=='append')) continue
    const user=e.type==='user/message'
    if (!user && e.type!=='assistant/message') continue
    const m=user?e.data:e.data?.message
    if (user && !['user','agent-message'].includes(m?.source?.kind)) continue
    const text=textOnly(m?.content)
    if (text.trim()) messages.push({role:user?'user':'assistant',text,seq:e.seq,time:e.time,
      ...(user?{rpc:m.source.rpcId}:{turn:e.data.turn})})
  }
  return messages.sort((a,b)=>a.seq-b.seq)
}

function validText(s) {
  if (typeof s!=='string'|| !s.trim() || s.length>16000 || s.includes('\0')) fail('请输入 1 到 16000 个字符。')
  return s.trim()
}
const idOk = s=>typeof s==='string' && s.length>0 && s.length<=250 && !/[\x00-\x1f]/.test(s)
const signal = () => AbortSignal.timeout(12000)

export class Bridge {
  constructor(ctx,codex=new Codex(),grok,ledger=new Ledger()) {
    this.ctx=ctx
    this.ctrl=ctx.sessionController
    this.work=new Work(this)
    this.codex=codex
    this.selected={dsh:'',codex:'',grok:''}
    this.activity=new Changes()
    this.views=new Changes()
    this.codex.onChange=()=>this.views.emit()
    this.wake=new Wake()
    this.hub=new Hub(this,grok)
    this.wake.updates.events.on('changed',()=>this.meeting.changed())
    this.ledger=ledger
    this.tasks=new TaskDesk(this)
    this.projects=new Projects(this)
    this.control=new Control(this)
    this.grokRevision=0
    this.front=new Map()
    this.bindings=new Map()
    this.busy=new Set()
    this.streams=new Map()
    this.watched=new Map()
    this.tickets=new Map()
    this.inbox=new Map()
    this.revision=0
  }
  dispose() { this.projects.dispose();this.meeting.dispose();this.tasks.dispose();this.ledger.close();this.wake.dispose();this.grok.dispose();this.codex.dispose(); this.streams.clear(); this.bindings.clear(); this.inbox.clear() }
  async toCodex(id,text,source) {
    this.meeting.ensureFree('codex',id)
    try { return await this.codex.send(id,text) }
    catch (e) {
      // Only an explicit rejection before turn/start qualifies. Never replay timeouts.
      if (!(e instanceof WindowOccupied)) throw e
      const target=(await this.codex.list(false,[id])).find(t=>t.id===id)
      if (!target || this.inbox.size>=80) fail('目标已占用，本地收件箱不可用。请稍后再试。')
      const number=randomUUID()
      this.inbox.set(number,{number,target:id,title:target.title,source:idOk(source)?source:'',text,time:Date.now()})
      return {accepted:false,queued:true,number,note:'原对话被占用。已放入临时收件箱，未写入 Codex。请在目标对话说「接收 DSH 收件箱消息」。退出 DSH 后清空。'}
    }
  }
  inboxOp(q) {
    if (q.op==='inbox') return {ok:true,items:[...this.inbox.values()].map(({text,...meta})=>meta)}
    const item=this.inbox.get(q.number)
    if (!item || item.target!==q.target) fail('收件编号与目标不匹配，或此消息已经被接收。')
    this.inbox.delete(q.number)
    return {ok:true,...item}
  }
  async codexView(id) {
    const view=await this.codex.read(id)
    const pending=[...this.inbox.values()].filter(v=>v.target===id)
    for(const v of pending) view.messages.push({role:'pending',text:v.text,seq:v.number})
    return {...view,messages:limited(view.messages),pending:pending.length}
  }
  event(session,event) {
    if(event.type==='turn/end')this.activity.emit()
    if(['user/message','turn/end','assistant/message'].includes(event.type))this.views.emit()
    const t=this.tickets.get(session.id)
    if (!t || t.done) return
    if (event.type==='user/message' && event.data?.source?.rpcId===t.rpc) {
      t.admitted=true;t.admittedAt=Date.now();t.sequence=event.seq
    }
    if (!t.admitted) return
    if (event.type==='assistant/message') {
      const text=textOnly(event.data?.message?.content)
      if (text) t.answer=text.slice(0,32000)
    }
    if (event.type==='turn/end') { t.done=true;t.endAt=Date.now();t.reason=event.data?.reason?.kind || event.data?.reason }
  }
  async waitReceipt(id,rpc,stop){
    for(;;){
      stop.throwIfAborted()
      const t=this.tickets.get(id)
      if(!t||t.rpc!==rpc)fail('目标回执已改变，未重发。')
      if(t.done)return {done:true,answer:t.answer||'',reason:typeof t.reason==='string'?t.reason:'ended',admittedAt:t.admittedAt,endAt:t.endAt,sequence:t.sequence}
      await this.activity.wait(this.activity.revision,stop)
    }
  }
  stream({agent,frame}) {
    const id=agent?.id
    if (!id || (this.watched.get(id)||0)<Date.now()-9000) return
    if (frame.type==='end') this.streams.delete(id)
    if (frame.type==='start') this.streams.set(id,'')
    if (frame.type==='chunk' && frame.chunk?.type==='text-delta')
      this.streams.set(id,((this.streams.get(id)||'')+frame.chunk.text).slice(-24000))
  }
  async dshRows(force=false) {
    const now=Date.now()
    for (const [id,t] of this.front) if (now-t>8500) this.front.delete(id)
    for (const [id,t] of this.watched) if (now-t>12000) {this.watched.delete(id);this.streams.delete(id)}
    for (const [id,t] of this.tickets) if (now-t.at>600000&&t.done) this.tickets.delete(id)
    if (force || !this.catalog || now-this.updated>2700) {
      if (!this.loading) this.loading=this.ctrl.list({},signal()).then(({items})=>{
        this.catalog=items; this.updated=Date.now()
      }).finally(()=>{this.loading=null})
      await this.loading
    }
    const archived=new Set(this.ctx.workspaceRegistry?.archivedSessionIds||[])
    return this.catalog.filter(s=>idOk(s.sessionId) && !s.parentSessionId && !archived.has(s.sessionId) &&
      s.formatStatus!=='migration-required' && (s.agentAvailable||this.front.has(s.sessionId)||!s.blank||clean(s.projections?.values?.title)))
      .map(s=>({id:s.sessionId,title:clean(s.projections?.values?.title)||clean(s.projections?.values?.titleSnapshot?.title)||clean(s.projections?.title)||'未命名会话 · '+s.sessionId.slice(-6),
        project:basename(s.cwd||''),route:this.work.summary(s),updated:s.updatedAt,front:this.front.has(s.sessionId),active:!!s.agentAvailable,busy:!!s.running||this.busy.has(s.sessionId)||this.meeting.holds('dsh',s.sessionId)}))
      .sort((a,b)=>+b.front-+a.front||+b.active-+a.active||b.updated-a.updated)
  }
  async check(id,force=false) {
    if (!idOk(id) || !(await this.dshRows(force)).some(s=>s.id===id))
      fail('找不到这个 DSH 会话，可能已归档、迁移或关闭。请刷新列表。')
  }
  async snapshot(id) {
    await this.check(id)
    this.watched.set(id,Date.now())
    const [page,state,route]=await Promise.all([
      this.ctrl.page({address:{kind:'session',sessionId:id},maxMessages:28},signal()),
      this.ctrl.state({sessionId:id},signal()), this.work.current(id)
    ])
    const messages=visible(page.records)
    const partial=this.streams.get(id)
    if (partial && state.running) messages.push({role:'assistant',text:partial,partial:true})
    return {messages:limited(messages),route,busy:state.running||!!state.queue?.length,waiting:!!state.pendingInput?.length}
  }
  async send(id,text,sender,stopSignal,expected,authorized,allowWait=false) {
    if(!stopSignal)this.meeting.ensureFree('dsh',id)
    await this.check(id,true)
    if (this.busy.has(id)) {
      if(allowWait)return {deferred:true}
      fail('这个 DSH 会话正在接收上一条消息。')
    }
    this.busy.add(id)
    try {
      const state=await this.ctrl.state({sessionId:id},signal())
      if(allowWait&&(state.running||state.pendingInput?.length||state.queue?.length))return {deferred:true,waiting:!!state.pendingInput?.length}
      if (state.running || state.pendingInput?.length || state.queue?.length)
        fail('目标 DSH 会话正在处理任务或等待确认。请稍后发送，或切换到另一会话。')
      if(expected!==undefined)await this.work.guard(id,expected)
      if(!stopSignal)this.meeting.ensureFree('dsh',id)
      if(authorized&&!authorized())fail('授权已撤销。')
      stopSignal?.throwIfAborted()
      const rpc='bridge-'+randomUUID()
      const ticket={rpc,at:Date.now(),done:false,admitted:false}
      this.tickets.set(id,ticket)
      try {
        const response=await this.ctrl.prompt({sessionId:id,requestId:rpc,mode:'queue',
          content:[{type:'text',text:'【来自 '+sender+'】\n'+text}]},signal())
        if (!response?.accepted) fail('DSH 没有接收此消息，请检查目标会话。')
        return {accepted:true,ticket:rpc}
      } catch(err) { this.tickets.delete(id);throw err }
    } finally {this.busy.delete(id)}
  }
  async receipt(id,rpc) {
    const t=this.tickets.get(id)
    if (!t || t.rpc!==rpc) fail('此回执已过期。请在原会话查看结果，不要重复发送。')
    if (t.done) return {done:true,answer:t.answer||'',reason:typeof t.reason==='string'?t.reason:'ended'}
    const state=await this.ctrl.state({sessionId:id},signal())
    if (state.pendingInput?.length) return {done:false,waiting:true}
    if (!state.running && !state.queue?.length && Date.now()-t.at>1200) {
      const view=await this.snapshot(id)
      const pos=view.messages.findIndex(m=>m.rpc===rpc)
      if (pos>=0) {
        const replies=[]
        for (const m of view.messages.slice(pos+1)) {
          if (m.role==='user') break
          if (!m.partial) replies.push(m.text)
        }
        return {done:true,answer:replies.at(-1)||'',reason:'idle'}
      }
    }
    return {done:false,waiting:false}
  }
  async dispatch(q,origin,source) {
    try {
      if(q?.op==='control')return {ok:true,...await this.control.action(q,origin,source)}
      if(['meeting','mail','attend','standby','tasks','project','dispatch','worker','contact','contacts','new'].includes(q?.op))
        return {ok:true,...await this.hub.action(q,origin,source)}
      if(!['Codex','DSH','桌面协作台'].includes(origin))fail('该窗口未授权。')
      if (origin==='Codex' && ['inbox','receive'].includes(q?.op)) return this.inboxOp(q)
      if (!q || !['dsh','codex','grok'].includes(q.side)) fail('请选择 DSH 或 Codex。')
      const {op,side,id}=q, dsh=side==='dsh',grok=side==='grok'
      if(op==='work' && dsh && origin==='桌面协作台')return {ok:true,...await this.work.action(q)}
      if (origin==='Codex' && !dsh) fail('Codex 工具只可选择 DSH 会话。')
      if (op==='front' && origin==='DSH') {
        if (idOk(id)) this.front.set(id,Date.now())
        return {ok:true}
      }
      if (op==='status') return {ok:true,version:2,release:4,loadedVersion:build,instance,selected:this.selected,revision:this.revision}
      const wrap=data=>({ok:true,side,id,selected:this.selected[side],revision:this.revision,...data})
      if (op==='list') {
        const refresh=q.refresh===true
        const rows=dsh?await this.dshRows(refresh):grok?await this.grok.list(refresh):
          await this.codex.list(refresh,[this.selected.codex,this.bindings.get(q.source),origin==='桌面协作台'&&q.pin])
        const items=rows.slice(0,200)
        if(grok&&origin==='桌面协作台')items.push(...this.tasks.offline())
        const pinned=origin==='桌面协作台'&&rows.find(row=>row.id===q.pin)
        if(pinned&&!items.includes(pinned))items.push(pinned)
        const selected=rows.find(row=>row.id===this.selected[side])
        if (selected&&!items.includes(selected)) items.push(selected)
        return wrap({release:4,loadedVersion:build,instance,supportsProjects:true,supportsControl:true,supportsTasks:true,supportsStandby:true,items,total:rows.length,bound:this.bindings.get(q.source)||''})
      }
      if (!idOk(id)) fail('需要完整的目标会话编号。')
      if (op==='select') {
        if (dsh) await this.check(id)
        else await this[side].check(id)
        this.selected[side]=id
        this.revision++;this.views.emit()
        return wrap({id})
      }
      if (op==='bind' && side==='codex' && origin==='DSH') {
        await this.check(q.source)
        if (q.enabled) {await this.codex.check(id);this.bindings.set(q.source,id)}
        else this.bindings.delete(q.source)
        return wrap({bound:this.bindings.get(q.source)||''})
      }
      if (op==='read') {
        const view=dsh?await this.snapshot(id):grok?await this.grok.read(id):await this.codexView(id)
        return wrap({...view,messages:limited(view.messages),busy:view.busy||this.meeting.holds(side,id)||this.tasks.busy(side,id)||this.projects.reserved(side,id)})
      }
      if (op==='send') {
        const text=validText(q.text)
        const pin=q.pin
        if(pin!==undefined){
          if(origin!=='桌面协作台'||pin?.side!==side||pin?.id!==id||dsh&&!pin.route)fail('请重新核对独立工作窗口和模型。')
        }else if (this.selected[side]!==id) fail('目标已经切换。请确认标题后再发送，草稿会保留。')
        this.meeting.ensureFree(side,id)
        if(grok){
          const job=await this.grok.begin(id,'【来自 '+origin+' · 仅文字回复】\n'+text)
          job.done.then(()=>this.views.emit(),()=>this.views.emit())
          return wrap({ticket:job.ticket,accepted:!job.manual,queued:job.manual,note:job.manual?'已暂存 10 分钟。请在 Grok 桌面原对话里说「接收并回复协作台消息」。':''})
        }
        return wrap(dsh?await this.send(id,text,origin,undefined,pin?.route):await this.toCodex(id,text,origin==='DSH'?q.source:pin?'':this.selected.dsh))
      }
      if (op==='result' && dsh) return wrap(await this.receipt(id,q.ticket))
      fail('未知操作。')
    } catch(err) {
      const code=String(err?.code||'')
      return {ok:false,error:err instanceof PublicError?err.message:
        '窗口请求未完成，请刷新并检查原会话。'+(/^[a-z0-9_-]+\/[a-z0-9_-]+$/.test(code)?' ('+code+')':'')}
    }
  }
  async agent(args,exec) {
    try {
      const source=exec.agent?.id
      const id=this.bindings.get(source)
      if (!id) fail('请用户在 多方协作台面板选好 Codex 会话，并允许本会话使用。')
      const row=(await this.codex.list(false,[id])).find(t=>t.id===id)
      if (!row) fail('此 Codex 对话已不可用。请重新选择。')
      if (args.action==='target') return {ok:true,id,title:row.title}
      if (args.id!==id) fail('目标不匹配。请重新查询目标。')
      if (args.action==='read') return {ok:true,id,...await this.codex.read(id)}
      if (args.action==='send') {
        exec.signal?.throwIfAborted()
        if (this.bindings.get(source)!==id) fail('已切换或取消授权。')
        return {ok:true,id,...await this.toCodex(id,validText(args.message),source)}
      }
      fail('不支持此操作。')
    } catch (err) { return {ok:false,error:err instanceof PublicError?err.message:'请检查选中的 Codex 会话。'} }
  }
}

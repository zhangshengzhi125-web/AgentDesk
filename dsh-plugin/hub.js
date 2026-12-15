import {Meeting,names} from './meeting.js'
import {Grok} from './grok.js'
import {fail} from './codex.js'

const routes=['codex-grok','dsh-grok','grok-dsh','grok-codex','dsh-dsh']
const scope=(route,from)=>route==='codex-grok'?route:route+':'+from
const desktop='桌面协作台'
function message(s){
  if(typeof s!=='string'||!s.trim()||s.includes('\0')||s.length>16000)fail('需要 1 到 16000 个字符的文字。')
  return s.trim()
}
export class Hub {
  constructor(b,grok=new Grok()){
    this.b=b
    b.grok=grok
    b.meeting=new Meeting(b)
    this.links=new Map()
    this.version=0
  }
  async setLink(q){
    if(!routes.includes(q.route)||q.version!==this.version)fail('授权状态已有变化，请刷新后再试。')
    const [source,target]=q.route.split('-')
    const from=source==='codex'?'本机 Codex':q.targets?.[source],id=q.route==='dsh-dsh'?q.peer:q.targets?.[target]
    if(!from||from==='@new')fail('请先选择具体的来源窗口。')
    if(q.route==='dsh-dsh'&&id===from&&(q.read||q.send))fail('请选择另一个 DSH 会话。')
    const key=scope(q.route,from)
    if(q.read||q.send){
      const verify=async(side,id)=>{
        if(!id||id==='@new')fail('请先选择一个具体的目标窗口。')
        if(side==='dsh')return this.b.check(id)
        return this.b[side].check(id)
      }
      if(source!=='codex')await verify(source,from)
      if(source==='grok'&&!this.b.grok.local.get(from)?.code)fail('请先在 Grok Build 桌面聊天中登记窗口，再选中它。')
      await verify(target,id)
      const destination=target==='dsh'?await this.b.work.current(id):null
      const sender=source==='dsh'?await this.b.work.current(from):null
      if(q.version!==this.version)fail('授权状态已有变化，请刷新。')
      this.links.set(key,{from,id,destination,sender,read:q.read===true,send:q.send===true})
    }else this.links.delete(key)
    this.version++
  }
  async contact(q,origin,source){
    const b=this.b,target=q.target
    if(origin==='Grok')source=b.grok.paired(q.code).id
    if(origin==='Codex')source='本机 Codex'
    const direction=origin.toLowerCase()+'-'+target
    if(!routes.includes(direction))fail('该方向未授权。')
    const key=scope(direction,source),grant=this.links.get(key)
    const allowed=()=>grant&&grant.from===source&&this.links.get(key)===grant
    if(!allowed())fail('尚未授权此方向。请在桌面「多方讨论 → 单独授权」选择目标和权限。')
    const {id,read,send}=grant
    if(grant.sender)await b.work.guard(source,grant.sender)
    if(grant.destination)await b.work.guard(id,grant.destination)
    const list=target==='dsh'?await b.dshRows():target==='codex'?await b.codex.list(false,[id]):await b.grok.list()
    const row=list.find(x=>x.id===id)
    if(!row||!allowed())fail('授权目标已失效。')
    if(q.action==='target')return {id,title:row.title,read,send}
    if(q.id!==id)fail('窗口编号不匹配，请重新核对授权目标。')
    if(q.action==='read'&&read){
      const view=target==='dsh'?await b.snapshot(id):await b[target].read(id)
      if(!allowed())fail('授权已撤销。')
      return {id,busy:view.busy,messages:view.messages.filter(m=>['user','assistant'].includes(m.role)).slice(-10).map(m=>({role:m.role,text:m.text.slice(0,5000),partial:m.partial}))}
    }
    if(q.action!=='send'||!send)fail('该操作尚未获得单独授权。')
    b.meeting.ensureFree(target,id)
    const text=message(q.message)
    if(target==='dsh')return b.send(id,text,origin==='DSH'?'DSH · 已授权会话':origin,undefined,grant.destination??undefined,allowed)
    if(target==='codex')return b.toCodex(id,'【来自 Grok】\n'+text,source)
    const job=await b.grok.begin(id,'【来自 '+origin+' · 仅文字回复】\n'+text)
    return {accepted:!job.manual,queued:job.manual,ticket:job.ticket,note:job.manual?'请在 Grok 桌面会话收件。':'请稍后查看原窗口。'}
  }
  async action(q,origin,source){
    const b=this.b,m=b.meeting
    const admin=origin===desktop
    if(q.op==='project'&&admin)return b.projects.action(q)
    if(q.op==='tasks'&&admin)return b.tasks.desktop(q)
    if(q.op==='dispatch'&&['DSH 助手','Grok','Codex'].includes(origin)){
      const id=origin==='Grok'?b.grok.paired(q.code).id:origin==='Codex'?q.target:source
      return b.tasks.dispatch(q,origin==='DSH 助手'?'dsh':origin.toLowerCase(),id)
    }
    if(q.op==='worker'&&(origin==='Grok'||origin==='Codex')){
      const id=origin==='Grok'?b.grok.paired(q.code).id:q.target
      return b.tasks.worker(q,origin.toLowerCase(),id)
    }
    if(q.op==='standby'&&(origin==='Grok'||origin==='Codex')){
      const side=origin.toLowerCase()
      if(!q.hold||!(q.signal instanceof AbortSignal))fail('需要原窗口的实时连接。')
      if(!['discussion','task','both'].includes(q.scope))fail('请选择值守范围。')
      q.signal.throwIfAborted()
      const taskScope=side==='grok'&&q.scope!=='discussion'
      const projectId=q.project_id??undefined
      if(Object.hasOwn(q,'development_scope')&&(side!=='codex'||!projectId))
        fail('单独开发授权仅适用于已选定的 Codex 项目成员。')
      if(projectId!==undefined&&(q.scope!=='task'||!q.expected||q.reconnect!=null||q.continuation||typeof projectId!=='string'||!projectId))
        fail('项目值守需要本项目、指定原会话和仅任务范围，不能跨服务续接。')
      const recover=taskScope&&q.scope==='task'&&typeof q.reconnect==='string'&&/^[0-9a-f-]{36}$/.test(q.reconnect)
      if((q.reconnect!=null||q.continuation)&&(!recover||!q.expected))fail('自动重连限已选定的 Grok 原会话，仅接任务。')
      if(q.continuation&&b.grok.local.has(q.expected))
        b.tasks.outbox.restore(q.expected,q.code,q.reconnect,true)
      const row=side==='grok'?
        taskScope&&!projectId&&q.expected&&!b.grok.local.has(q.expected)?b.tasks.restore(q):b.grok.paired(q.code):null
      const id=side==='grok'?row.id:q.target
      if(side==='codex'&&!/^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id))fail('缺少当前 Codex 对话编号。')
      if(q.expected&&q.expected!==id)fail('值守指令与本窗口不符。请在指定的原会话中使用。')
      if(projectId!==undefined){
        if(!b.projects.canWait(projectId,side,id,q))return {next:'stop',kind:'closed'}
      }else if(b.projects.reserved(side,id))fail('请使用本项目的专用值守指令。')
      if(b.tasks.busy(side,id)&&!(taskScope&&b.tasks.forTarget(side,id).some(t=>t.state==='queued'||t.reconcile&&t.state==='stopping')))fail('请先核对本窗口尚未结束的任务。')
      if(m.holds(side,id)){
        const seat=m.current.attendance[side]
        if(!seat||!seat.done&&(seat.seen||seat.notified||seat.monitor||q.scope==='task'))fail('本场已接入或未启用连续参会。')
      }
      if(b.wake.pending.has(id)||b.wake.sinks.has(id))fail('该窗口已有值守或监听连接，请勿重复开启。')
      if(recover)b.tasks.outbox.remember(row,q.reconnect)
      try{
        const wait=b.wake.wait(id,q.scope,q.signal,projectId)
        if(taskScope&&!projectId)b.tasks.pump(id)
        const result=await wait
        if(recover&&b.tasks.aborter.signal.aborted&&result.next==='stop')return {kind:'service-restart',next:'stop'}
        return result
      }finally{
        if(recover&&!b.tasks.aborter.signal.aborted)b.tasks.outbox.release(id,q.reconnect)
      }
    }
    if(q.op==='attend'&&(origin==='Grok'||origin==='Codex')){
      const side=origin.toLowerCase()
      const id=side==='grok'?b.grok.paired(q.code).id:q.target
      if(q.action==='reply')q={...q,message:message(q.message)}
      const c=m.current,a=c?.attendance[side]
      const hold=q.signal instanceof AbortSignal&&q.action==='wait'&&a&&q.meeting_id===c.id&&id===c.targets[side]
      if(hold&&a.waiter&&!a.waiter.aborted)fail('该原会话已在等待本轮，请勿重复接入。')
      if(hold){
        q.signal.throwIfAborted()
        a.waiter=q.signal
        if(a.live&&!a.done&&!a.turn?.received&&m.active)m.changed()
      }
      try{
        for(;;){
          q.signal?.throwIfAborted()
          const result=m.attend(q,side,id)
          if(!hold||result.next!=='wait')return result
          await m.changes.wait(m.changes.revision,q.signal)
        }
      }finally{
        if(hold&&a.waiter===q.signal){
          delete a.waiter
          // Cancel this call only. Preserve any issued ticket and allow an
          // explicit same-seat wait to resume the meeting between turns.
          if(a.live&&!a.done&&!a.turn?.received&&m.current===c&&m.active)m.changed()
        }
      }
    }
    if(q.op==='meeting'){
      if(q.action==='propose')return m.propose(q,origin,source)
      if(q.action==='status')return admin?m.poll(q):m.status()
      if(origin==='Codex'&&['receive','reply'].includes(q.action))return m.floor(q)
      if(admin){
        if(q.action==='start')return m.start(q)
        if(q.action==='extend'||q.action==='finish')return m.revise(q)
        if(q.action==='stop'){
          if(!m.stop(q.id,q.side&&names[q.side]?names[q.side]+' 的讨论授权已撤销，已停止后续发言。':undefined))fail('这场讨论已经结束。')
          return m.poll(q)
        }
        if(q.action==='dismiss'){m.cancelProposal(q.id);return m.poll(q)}
      }
    }
    if(q.op==='contacts'&&admin){
      if(q.action==='set')await this.setLink(q)
      else if(q.action!=='list')fail('无效的授权操作。')
      return {links:Object.fromEntries(this.links),version:this.version}
    }
    if(q.op==='contact'&&['Codex','DSH 助手','Grok'].includes(origin))
      return this.contact(q,origin==='DSH 助手'?'DSH':origin,source)
    if(q.op==='mail'&&origin==='Grok'){
      if(q.action==='open'){
        const pair=b.grok.pair(q.title)
        b.grokRevision++
        m.changed()
        b.views.emit()
        return pair
      }
      const id=b.grok.paired(q.code).id
      if(q.action!=='disconnect'&&m.holds('grok',id)&&m.current.attendance.grok)
        fail('此窗口已选连续参会。请用 grok_attend 接收本场发言。')
      if(q.action==='disconnect'){
        b.projects.disconnect('grok',id)
        b.tasks.disconnect(id)
        b.tasks.outbox.forget(id)
        b.wake.end(id)
        if(m.holds('grok',id))m.stop(m.current.id,'Grok 已断开，讨论停止。')
        for(const [k,v] of this.links)if(v.from===id||v.id===id)this.links.delete(k)
        this.version++
      }
      const reply=b.grok.mail(q.action,q.code,q.ticket,q.action==='reply'?message(q.message):'')
      if(q.action==='disconnect'){b.grokRevision++;m.changed();b.views.emit()}
      return reply
    }
    if(q.op==='new'&&q.side==='grok'&&(admin||origin==='DSH')){
      const id=b.grok.create(q.title)
      b.selected.grok=id;b.revision++
      return {id,selected:id}
    }
    fail('请从对应的窗口操作。')
  }
}

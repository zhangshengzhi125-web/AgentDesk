import {randomUUID} from 'node:crypto'
import {fail,PublicError} from './codex.js'
import {Xiaoge} from './xiaoge.js'
import {sha} from './ledger.js'
import {Outbox} from './outbox.js'
const key=(side,id)=>side+'|'+id
const validId=id=>typeof id==='string'&&id.length>0&&id.length<=250&&!/[\x00-\x1f]/.test(id)
const pending=t=>t&&['queued','working','stopping'].includes(t.state)
const active=t=>t&&(t.state==='waiting'||pending(t))
const maxWaiting=8

const text=(s,max=16000)=>{
  if(typeof s!=='string'||!s.trim()||s.length>max||s.includes('\0'))fail('请提供有效的任务或回报文字。')
  return s.trim()
}

// Only a deliberate assignment creates work. Discussion messages never enter this queue.
export class TaskDesk {
  constructor(bridge){
    this.b=bridge
    this.rows=new Map()
    this.ledger=bridge.ledger
    this.inbox=new Xiaoge()
    this.grants=new Map()
    this.aborter=new AbortController()
    this.outbox=new Outbox(this.ledger)
    this.draining=new Set()
    for(const {job,target,receipt} of this.outbox.interrupted()){
      this.rows.set(job,{task_id:job,side:'grok',id:target,grant:job,source:'上次运行',state:'stopping',
        external:receipt?JSON.parse(receipt).external:undefined,reconcile:true,revoked:true,
        report:'上次投递中断，结果待核实。后续任务已暂停。请到原会话或小格核实已停止，确认后才继续。'})
    }
    for(const {job,target} of this.outbox.waiting()){
      this.rows.set(job,{task_id:job,side:'grok',id:target,grant:job,source:'工作台本人',state:'waiting',
        report:'加密排队中，等待原对话恢复。可在本窗口撤回。'})
    }
  }

  changed(){if(!this.aborter.signal.aborted)this.b.meeting.changed()}
  authorized(t){
    return !t.revoked&&!this.aborter.signal.aborted&&this.ledger.allowed(t.grant)&&
      (!t.project||!this.b.projects?.archive||this.b.projects.archive.owns())&&
      (!t.policyId||t.policyId===this.b.control?.policy?.id)&&
      (!t.delegate||this.grants.get(key(t.side,t.id))===t.delegate)
  }
  uncertain(t,report){
    if(this.aborter.signal.aborted||!active(t))return
    t.state='stopping';t.report=report+' 后续投递已暂停，请核实已停止。'
    t.reconcile=true;t.revoked=true;delete t.ticket
    this.ledger.update(t.task_id,'stopping')
    this.changed()
  }
  finish(t,state,report){
    if(this.aborter.signal.aborted)return
    let archive={}
    if(t.archive&&state==='reported'&&this.authorized(t)){
      try{archive=this.ledger.saveReport(t.task_id,report)}
      catch{state='unknown';report='无法确认回报存档，请核对原会话。未自动重做。'}
    }
    const open=this.ledger.done(t.task_id,state,{reportHash:sha(report),external:t.external,...archive},
      t.side==='grok'?()=>this.outbox.remove(t):null)
    t.state=open||state==='cancelled'||t.reconcile?state:'late'
    if(t.reconcile)this.b.views.emit()
    t.report=report;t.updated=Date.now()
    delete t.ticket
    this.changed()
    if(t.side==='grok')queueMicrotask(()=>this.pump(t.id))
  }
  forTarget(side,id){return Array.from(this.rows.values()).filter(t=>t.side===side&&t.id===id)}
  busy(side,id){return this.forTarget(side,id).some(pending)}
  backlog(id){return this.forTarget('grok',id).filter(t=>t.state==='waiting')}
  offline(){
    return this.outbox.dormant().filter(x=>!this.b.grok.local.has(x.target)).map(({target:id})=>({
      id,title:'等待原会话恢复 · '+id.slice(-6),project:'加密排队',offline:true,busy:false
    }))
  }
  restore(q){
    const row=this.outbox.restore(q.expected,q.code,q.reconnect,q.continuation)
    const tasks=this.outbox.recover(row)
    for(const data of tasks){
      const t=this.rows.get(data.id)
      if(!t||t.state!=='waiting'||t.id!==row.id)fail('无法确认原任务。')
      this.inbox.parse(data.task)
    }
    for(const data of tasks){
      const t=this.rows.get(data.id)
      t.task=data.task;t.archive=data.archive;t.report='已恢复，等待按登记顺序投递。'
    }
    this.b.grok.local.set(row.id,row)
    this.b.grokRevision++
    this.changed()
    this.b.views.emit()
    return row
  }
  submit(t,route){
    this.deliver(t,route).catch(e=>{
      if(this.aborter.signal.aborted||!active(t))return
      const report=e instanceof PublicError?e.message:'目标状态未确认，未自动重发。请查看原单。'
      if(t.side==='grok')this.uncertain(t,report)
      else this.finish(t,'unknown',report)
    })
  }
  ready(id){
    return !this.aborter.signal.aborted&&!this.b.meeting.holds('grok',id)&&this.b.grok.local.get(id)?.code&&
      (this.b.wake.accepts(id,'task')||this.b.wake.sinks.has(id))
  }
  async pump(id,newMonitor=false){
    if(!this.ready(id)||this.draining.has(id))return
    const current=this.forTarget('grok',id).find(pending)
    if(current){
      if(current.project)return
      // An interrupted listener may reconnect before claim. Reuse only the
      // notification. Never submit to the inbox a second time.
      if(current.state==='queued'&&current.external&&this.authorized(current)){
        if(newMonitor)this.b.wake.send(id,'task',current.task_id)
        else this.b.wake.signal(id,'task',current.task_id)
      }
      return
    }
    const t=this.backlog(id)[0]
    if(!t?.task||!this.authorized(t))return
    this.draining.add(id)
    try{
      if(t.delegate?.sender)await this.b.work.guard(t.delegate.source,t.delegate.sender)
      if(!this.ready(id)||!this.authorized(t)||t.state!=='waiting'||this.busy('grok',id))return
      this.outbox.reserve(t)
      t.state='queued';t.report='开始投递，等待小格确认单号。';this.changed()
      this.submit(t)
    }catch(e){
      if(!this.aborter.signal.aborted&&t.state==='waiting')this.finish(t,'blocked','派单来源或排队记录无法核对，未继续投递。')
    }finally{
      this.draining.delete(id)
      // A cancellation event during the async route check may have found this
      // target locked. Release the next entry on that state change, without polling.
      if(t.state!=='waiting'&&this.ready(id)&&!this.busy('grok',id)&&this.backlog(id).length)
        queueMicrotask(()=>this.pump(id))
    }
  }
  status(side,id){
    const dest=key(side,id),g=this.grants.get(dest)
    const waiting=side==='grok'?this.backlog(id):[]
    const extra=this.forTarget(side,id).filter(active).map(t=>this.ledger.read(t.task_id)).filter(Boolean)
    const records=[...new Map([...this.ledger.recent(dest),...extra].map(j=>[j.id,j])).values()]
    const items=records.map(j=>{
      const t=this.rows.get(j.id)
      return {task_id:j.id,state:t?.state||(['queued','working','stopping'].includes(j.state)?'unknown':j.state),
        task:t?.task||(t?.state==='waiting'?'待恢复的加密任务':'历史编号 '+j.id),source:t?.source||'上次运行',updated:j.updated,external:t?.external,
        report:t?.report||this.ledger.restore(j)||'仅留有历史状态和摘要。请先查看原会话，未自动重派。'}
    })
    return {items,dispatcher:g?{grant_id:g.grant_id,title:g.sourceTitle}:null,
      supportsQueue:side==='grok',waitingCount:waiting.length,queueLimit:maxWaiting,
      offline:side==='grok'&&!this.b.grok.local.get(id)?.code,
      supportsStandby:true,standby:this.b.wake.pending.get(id)?.scope,monitor:this.b.wake.sinks.has(id),xiaoge:this.inbox.ready,pending:this.busy(side,id),inMeeting:this.b.meeting.holds(side,id)}
  }
  async choices(side){
    const rows=side==='dsh'?await this.b.dshRows():await this.b[side].list()
    return rows.filter(r=>validId(r.id)&&r.id!=='@new'&&(side!=='grok'||this.b.grok.local.get(r.id)?.code))
      .map(({id,title})=>({side,id,title:({dsh:'DSH',codex:'Codex',grok:'Grok'})[side]+' · '+(title||'窗口').slice(0,75)+' · '+id.slice(-8)}))
  }
  async authorize(q){
    const {side,id,from,source}=q,k=key(side,id)
    if(!['dsh','grok','codex'].includes(from)||!validId(source)||key(from,source)===k||q.grant!==id)
      fail('请选择另一个具体窗口作为派单方。')
    const src=(await this.choices(from)).find(r=>r.id===source)
    const dest=(await this.choices(side)).find(r=>r.id===id)
    if(!src||!dest)fail('来源或目标已失效，请重新选择。')
    const sender=from==='dsh'?await this.b.work.current(source):null
    if(from==='dsh'&&!sender)fail('无法核对派单窗口模型。')
    if(side==='dsh')await this.b.work.guard(id,q.route)
    if(this.b.projects?.reserved(side,id)||this.b.projects?.reserved(from,source))fail('项目窗口不可另行委托派单。')
    if(this.grants.has(k)||this.aborter.signal.aborted)fail('请先核对并撤销原派单权限。')
    if([src,dest].some(r=>r.side==='grok'&&!this.b.grok.local.get(r.id)?.code))fail('Grok 已断开。')
    this.grants.set(k,{grant_id:randomUUID(),side,id,from,source,sender,route:q.route,sourceTitle:src.title,title:dest.title})
    this.changed();return this.status(side,id)
  }

  cancel(t){
    t.revoked=true
    this.ledger.note(t.task_id,'cancel-request',{previous:t.state})
    if(t.state==='queued'||t.state==='waiting'){
      this.finish(t,'cancelled','已取消，不再发给窗口。')
      this.blockExternal(t)
      if(t.side==='grok')this.b.views.emit()
    }else{
      t.state='stopping';t.report='已撤销后续投递，已送达的操作请核对原会话。'
      this.ledger.update(t.task_id,'stopping')
    }
    this.changed()
  }
  blockExternal(t){
    if(t.external&&!this.aborter.signal.aborted)this.inbox.finish(t,false,'DSH 已撤销，停止领取。').catch(()=>{
      t.report='小格原单状态未确认，请核对原单。';this.changed()
    })
  }
  revoke(g){
    this.ledger.revoke(g.grant_id)
    this.grants.delete(key(g.side,g.id))
    for(const t of this.forTarget(g.side,g.id).filter(t=>t.delegate===g&&active(t)))this.cancel(t)
    this.changed()
  }
  async dispatch(q,from,source){
    const mine=[...this.grants.values()].filter(g=>g.from===from&&g.source===source)
    if(q.action==='targets')return {targets:mine.map(({grant_id,title,side})=>({grant_id,title,side,format:side==='grok'?'task 为 JSON 字符串，含 title、sheet、read、report、stop 五个字段，任务单和回报目录使用完整路径。':side==='codex'?'仅限只读分析':'沿用所选模型和原权限'}))}
    const g=mine.find(row=>row.grant_id===q.grant_id)
    if(!g)fail('本窗口没有这项派单授权。')
    if(g.sender)await this.b.work.guard(g.source,g.sender)
    if(this.grants.get(key(g.side,g.id))!==g)fail('派单权限已撤销。')
    if(q.action==='assign'){
      if(this.b.meeting.holds(from,source)||this.busy(from,source))fail('讨论中或执行任务时不能转派。')
      const task_id=q.task_id
      await this.desktop({action:'assign',side:g.side,id:g.id,grant:g.id,route:g.route,task_id,task:q.task},g)
      if(this.grants.get(key(g.side,g.id))!==g)fail('授权已撤销。')
      return {task_id,accepted:true,state:this.rows.get(task_id)?.state||this.ledger.read(task_id)?.state}
    }
    const t=this.rows.get(q.task_id)
    if(q.action!=='status'||!t||t.delegate!==g)fail('只能查询本次授权下自己派发的任务。')
    return {task_id:t.task_id,state:t.state,report:t.report}
  }
  async desktop(q,delegate,project,access){
    const {side,id,task_id}=q
    if(!['grok','codex','dsh'].includes(side)||!validId(id)||id==='@new')fail('请固定一个已有窗口。')
    if(q.action==='status')return this.status(side,id)
    if(q.action==='stopStandby'){
      if(!this.b.wake.pending.has(id)||q.grant!==id)fail('当前窗口未在值守。')
      this.b.wake.pending.get(id).close()
      return this.status(side,id)
    }
    if(q.action==='sources'){
      const groups=await Promise.all(['dsh','grok','codex'].map(s=>this.choices(s).catch(()=>[])))
      return {items:groups.flat().filter(r=>r.side!==side||r.id!==id)}
    }
    if(q.action==='authorize')return this.authorize(q)
    if(q.action==='revoke'){
      const g=this.grants.get(key(side,id))
      if(!g||g.grant_id!==q.grant_id)fail('授权已变化，请刷新。')
      this.revoke(g)
      return this.status(side,id)
    }

    if(q.action==='cancel'){
      const t=this.rows.get(task_id)
      if(!t||t.side!==side||t.id!==id||!active(t))fail('该任务已结束或目标不符。')
      if(t.state==='stopping'){
        if(q.grant!==id)fail('请先核实原窗口已经停止。')
        this.finish(t,'unknown','用户已核对原窗口，结束跟踪。')
      }else this.cancel(t)
      return this.status(side,id)
    }
    if(q.action!=='assign'||q.grant!==id||typeof task_id!=='string'||!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(task_id))fail('请确认本次派发和目标窗口。')
    const body=text(q.task,12000)
    const initial=this.b.wake.pending.get(id)
    const buffered=side==='grok'&&(q.queue===true||!!delegate)
    if(side==='dsh'){
      if(!q.route?.provider||!q.route?.model)fail('请先核对 DSH 窗口的模型。')
      await this.b.check(id,true)
      await this.b.work.guard(id,q.route)
    }else if(side==='codex'){
      await this.b.codex.check(id)
      if(initial&&this.b.wake.pending.get(id)!==initial)fail('原窗口值守已变化，本次未派发。')
      if(this.b.wake.pending.has(id)&&!this.b.wake.accepts(id,'task',project?.id))fail('值守范围不符，未派发任务。')
    }
    else {
      if(!this.b.grok.local.get(id)?.code)fail('请选择已登记的 Grok 桌面会话。')
      if(initial&&initial.scope==='discussion')fail('此窗口只值守讨论，不接任务。')
      if(!buffered&&!this.b.wake.sinks.has(id)&&!this.b.wake.accepts(id,'task',project?.id))fail('小格事件监听未接入，未向待领格派单。')
      if(!this.inbox.ready)fail('未找到已核对的小格接口，未派单。')
      this.inbox.parse(body)
    }
    if(this.aborter.signal.aborted)fail('当前连接已关闭。')
    access?.check()
    // Only the in-process scheduler supplies project. Never trust a wire field.
    if(this.b.projects?.reserved(side,id,project?.id))fail('项目期间不能另向此窗口派单。')
    if(project){
      if(!this.b.projects.issuing(project,side,id))fail('本项目已暂停或结束，未投递。')
      if(side!=='dsh'&&(!initial||initial!==this.b.wake.pending.get(id)||!this.b.wake.accepts(id,'task',project.id)))
        fail('项目值守已变化，未投递。')
    }
    if(delegate&&(this.grants.get(key(side,id))!==delegate||this.b.meeting.holds(delegate.from,delegate.source)||this.busy(delegate.from,delegate.source)))fail('派单授权已变化或来源正在参与其他任务。')

    const grant=delegate?.grant_id||task_id,dest=key(side,id)
    const payload=JSON.stringify([body,q.route?.provider||'',q.route?.model||''])
    if(this.ledger.read(task_id)){
      this.ledger.add(task_id,dest,payload,grant)
      return this.status(side,id)
    }
    if(buffered){
      if(this.b.meeting.holds(side,id))fail('此窗口正在参加讨论。')
      if(this.backlog(id).length>=maxWaiting)fail('排队已满，请等待前面的任务完成或撤回。')
    }else{
      if(side==='grok'&&this.backlog(id).length)fail('已有排队任务，请按顺序入队。')
      this.b.meeting.ensureFree(side,id,project?.id)
    }
    const t={task_id,side,id,task:body,grant,delegate,project,archive:!delegate&&q.archive===true,source:project?'协作项目 · '+project.id.slice(-6):delegate?.sourceTitle||'工作台本人',
      state:buffered?'waiting':'queued',updated:Date.now(),report:buffered?'排队中，等待原窗口接单。':'已入账，准备投递。'}
    if(access){
      t.policyId=access.policyId;t.source='后台 · '+access.actor;t.controlTitle=access.title
    }
    if(!this.ledger.add(task_id,dest,payload,grant,buffered?()=>this.outbox.enqueue(this.b.grok.local.get(id),t):null))return this.status(side,id)
    this.rows.set(task_id,t);this.changed()
    if(this.rows.size>250)for(const [k,v] of this.rows)if(!active(v)){this.rows.delete(k);break}
    if(buffered)this.pump(id)
    else this.submit(t,q.route)
    return this.status(side,id)
  }
  claim(t){
    if(!this.authorized(t)||!this.ledger.claim(t.task_id,key(t.side,t.id)))fail('该任务已被领取或授权撤销。')
    t.state='working';t.report='已登记开工，等待原会话回报。';this.changed()
  }
  async deliver(t,route){
    const live=()=>this.authorized(t)&&active(t)
    const signal=this.aborter.signal
    if(t.side==='grok'){
      const item=await this.inbox.submit(t,live)
      t.external=item.id
      if(!live()){if(item.status==='open')this.blockExternal(t);return}
      this.ledger.note(t.task_id,'inbox',{external:item.id})
      if(item.status!=='open'||item.needs_zhang){
        let report=item.block_reason||'小格已阻塞此单。'
        if(t.project){
          const ref=typeof item.id==='string'&&/^t\d{14}[0-9a-f]{4}$/.test(item.id)?'小格单号 '+item.id+'。':''
          const reason=typeof item.block_reason==='string'?item.block_reason.trim():''
          const blocked=item.status==='blocked'||item.needs_zhang===true
          report=(blocked?'小格已拦截，未通知 Grok，任务未领取。':'小格回执状态未确认。')+
            ref+'请核对原单和停线条款，勿重复派单。'+(blocked&&reason?'\n'+reason:'')
        }
        this.finish(t,'blocked',report);return
      }
      const notified=this.b.wake.signal(t.id,'task',t.task_id,t.project?.id)||(!t.project&&this.b.wake.send(t.id,'task',t.task_id))
      if(!notified&&t.project){this.blockExternal(t);this.finish(t,'blocked','项目值守已断开，未确认领取。请核对原单。');return}
      if(t.project)t.inboxNotified=true
      t.report=notified?'已通知监听端，等待原窗口领取。':'监听已断开，未确认领取，请核对原单。'
      this.changed();return
    }
    if(t.side==='codex'&&this.b.wake.signal(t.id,'task',t.task_id,t.project?.id)){
      t.codexWait=true
      t.report=t.project?.development_scope&&t.project.kind==='implement'?
        '已通知原会话，等待领取授权范围内的开发任务。':'已通知原会话，等待领取只读分析。'
      this.changed();return
    }
    if(t.project&&t.side==='codex')fail('Codex 项目窗口未值守，不改用直接写入。')
    const prompt=t.project?t.task:(t.delegate||t.policyId?'获授权的派单窗口提交了任务，可查看本单回报。':'用户通过工作台提交任务。')+
      '任务编号 '+t.task_id+'。请在原权限及任务范围内完成并验证，报告结果。不得转派或扩权。额外授权须用户确认。\n'+t.task
    if(t.side==='dsh'){
      let sent
      for(;;){
        if(!live())return
        const rev=this.b.activity.revision
        sent=await this.b.send(t.id,prompt,'工作台任务',signal,route,()=>{
          if(!live())return false
          this.claim(t);return true
        },true)
        if(!sent.deferred)break
        t.report='尚未发送，等待 DSH 原会话结束当前轮。';this.changed()
        await this.b.activity.wait(rev,signal)
      }
      if(signal.aborted)return
      this.ledger.note(t.task_id,'host-accepted',{rpc:sent.ticket})
      const result=await this.b.waitReceipt(t.id,sent.ticket,signal)
      const ok=['completed','idle','ended'].includes(result.reason)&&!!result.answer?.trim()
      this.finish(t,ok?'reported':'failed',result.answer?.slice(0,16000)||'原窗口没有返回可见结果。')
      return
    }
    this.claim(t)
    const sent=await this.b.codex.send(t.id,prompt,signal,undefined,live)
    if(signal.aborted)return
    this.ledger.note(t.task_id,'host-accepted',{turn:sent.turn})
    this.finish(t,'reported',await this.b.codex.waitAnswer(t.id,sent.turn,signal))
  }
  async worker(q,side,id){
    const t=this.rows.get(q.task_id)
    if(!t||t.id!==id||t.side!==side||!(side==='grok'&&t.external||side==='codex'&&t.codexWait))fail('本窗口无此任务。')
    // Determine which tool may claim and report from the stored project step,
    // never from task text, the inbound action, or a self-declared grant.
    const developer=t.codexWait&&t.project?.development_scope
    if(developer){
      if(q.developer!==true||q.project_id!==t.project.id||!['implement','review'].includes(t.project.kind))
        fail('本单限原项目成员使用 bridge_project_work 和原项目编号处理。')
    }else if(Object.hasOwn(q,'developer')||side==='codex'&&Object.hasOwn(q,'project_id'))fail('本单未授权使用 Codex 项目开发工具。')
    if(q.action==='claim'){
      if(t.state!=='queued')fail('请核对已领取任务，不要重复执行。')
      this.claim(t)
      if(t.codexWait){
        t.ticket=randomUUID()
        if(developer){
          const execute=t.project.kind==='implement'
          return {next:execute?'execute':'review',task_id:t.task_id,ticket:t.ticket,task:t.task,source:t.source,
            project_id:t.project.id,development_scope:t.project.development_scope,scope:t.project.scope,
            note:execute?'仅在核准的项目与成员范围内开发和测试。操作前通过 bridge_project_work 核对 status，撤销立即停止。禁止转派。':
              '本次仅分析所提供的文字，不访问文件、不运行命令、不转派。仅通过 bridge_project_work 核对状态并回报。'}
        }
        return {next:'review',task_id:t.task_id,ticket:t.ticket,task:t.task,source:t.source,...(t.project?{project_id:t.project.id}:{}),
          note:'仅分析本单提供的文字。禁止执行命令、调用其他工具、修改文件、分享原会话内容或转派。仅通过 bridge_review 回报。'}
      }
      try{await this.inbox.claim(t,()=>this.authorized(t))}
      catch(e){this.uncertain(t,'原单未确认领取，未启动执行。');throw e}
      if(!this.authorized(t)){this.blockExternal(t);this.finish(t,'cancelled','领取期间撤销。');return {next:'cancel'}}
      t.ticket=randomUUID()
      if(t.project)this.changed()
      return {next:'execute',task_id:t.task_id,id:t.external,ticket:t.ticket,task:t.task,source:t.source,
        ...(t.project?{project_id:t.project.id,project_prompt:t.project.prompt}:{})}
    }
    if(!t.ticket||q.ticket!==t.ticket)fail('回执无效，请核对原任务。')
    const open=()=>this.authorized(t)&&t.state==='working'
    if(q.action==='status')return {next:open()?'continue':'cancel'}
    const msg=text(q.message,12000)
    if(q.action==='progress'){
      if(open()){t.report=msg;this.changed()}
      return {next:open()?'continue':'cancel'}
    }
    if(!['complete','cancelled','fail'].includes(q.action))fail('未知任务操作。')
    delete t.ticket
    // An authenticated cancellation acknowledgement may close only the
    // already claimed external ticket, never publish a result after revocation.
    const withdrawn=()=>!!t.project&&t.revoked&&t.state==='stopping'&&!t.reconcile&&
      q.action==='cancelled'&&!this.aborter.signal.aborted
    if(!t.codexWait&&(open()||withdrawn())){
      try{
        if(withdrawn())await this.inbox.finish(t,false,'协作项目已停止，原会话已确认取消。',withdrawn)
        else await this.inbox.finish(t,q.action==='complete',msg,open)
      }
      catch(e){this.uncertain(t,'原单回执未确认，请核对原单。');throw e}
    }
    const delivered=open()
    this.finish(t,q.action==='complete'?'reported':q.action==='cancelled'?'cancelled':'failed',msg)
    return {delivered,next:'stop',...(t.project?{project_id:t.project.id,
      continue_project:delivered&&q.action==='complete'&&t.project.kind!=='summary'&&this.b.projects.canWait(t.project.id,side,id)}:{})}
  }
  disconnect(id){
    for(const g of this.grants.values())if(g.from==='grok'&&g.source===id||g.side==='grok'&&g.id===id)this.revoke(g)
    for(const t of this.forTarget('grok',id).filter(active)){
      if(t.state==='queued'||t.state==='waiting')this.cancel(t)
      else this.finish(t,'unknown','原窗口已断开，结果未知。')
    }
  }
  dispose(){this.aborter.abort();this.rows.clear();this.grants.clear()}
}

import {randomUUID} from 'node:crypto'
import {isAbsolute} from 'node:path'
import {fail,PublicError} from './codex.js'
import {inspectRepo} from './workspaces.js'
import {prepareTree,verifyChanges,verifyDelivery} from './project-git.js'
import {parsePlan,parseReview,parseIntervention,allowance,makePrompt,memberKeys,canDevelop,maxMembers,maxParallel} from './project-format.js'

const roleName=role=>role==='lead'?'协调方':'窗口 '+role.toUpperCase()
const stageName={plan:'拆分计划',implement:'开发',review:'交叉复核',intervene:'协调介入',summary:'交付总结'}
const isLive=p=>p&&['waiting','running','paused'].includes(p.state)
const same=(m,side,id)=>m.side===side&&m.id===id
const inRange=(v,min,max)=>Number.isInteger(v)&&v>=min&&v<=max
const input=(s,max,label)=>{
  if(typeof s!=='string'||!s.trim()||s.length>max||/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(s))fail('请核对'+label+'，最多 '+max+' 字。')
  return s.trim()
}
const location=(s,label)=>{
  const path=input(s,1000,label)
  if(!isAbsolute(path)||/[\r\n\t]/.test(path))fail(label+'须为完整路径。')
  return path
}
const model=v=>v?.provider&&v?.model?{provider:v.provider,model:v.model}:null
const clipped=(s,n)=>s.length<=n?s:s.slice(0,n-1).replace(/[\uD800-\uDBFF]$/,'')+'…'
const passed=item=>item.state==='复核通过'
const held=item=>['已挂起','未通过'].includes(item.state)
const readyDeps=(p,item)=>p.independent&&item.dependsOn.every(i=>passed(p.items[i-1]))
const paths=item=>(item.paths||[]).map(s=>s.normalize('NFKC').toUpperCase()+'/')
function recoveryOptions(p){
  const retry=[],advance=[]
  if(p.state==='blocked'&&p.recoverable&&p.steps.size===0){
    for(const [i,item] of p.items.entries()){
      if(held(item))retry.push(i+1)
      if(item.state!=='待执行'||item.attempt!==0)continue
      // A person can attest to missing legacy dependencies, never override
      // a declared prerequisite or a known overlap with unfinished work.
      if(p.independent?readyDeps(p,item):!p.items.slice(0,i).some(other=>!passed(other)&&
        paths(item).some(a=>paths(other).some(b=>a.startsWith(b)||b.startsWith(a)))))advance.push(i+1)
    }
  }
  return {retry,advance}
}

// One desktop-authorized project at a time, never inferred from a discussion.
// Project records survive a service restart, but authority never does.
export class Projects {
  constructor(b){this.b=b}
  attach(archive,source){
    this.archive=archive
    this.current=archive.acquire(source)
  }
  reserved(side,id,projectId){
    const p=this.current
    return !!isLive(p)&&p.id!==projectId&&(p.seats||Object.keys(p.members)).some(k=>same(p.members[k],side,id))
  }
  canWait(id,side,target,request){
    const p=this.current
    const member=p?.id===id&&Object.values(p.members).find(m=>same(m,side,target))
    if(!member)fail('项目编号或值守窗口不匹配。')
    if(p.seats&&!p.seats.some(k=>p.members[k]===member))return false
    // A wait must repeat exactly the per-member scope chosen on the desktop.
    // The in-process completion check has no incoming standby request.
    if(request&&(Object.hasOwn(request,'development_scope')!==Object.hasOwn(member,'development_scope')||
        request.development_scope!==member.development_scope))
      fail('开发授权未匹配，请在原会话使用本项目为该成员生成的完整指令。')
    return !!isLive(p)
  }
  issuing(step,side,id){
    const p=this.current
    return p?.state==='running'&&!step.waiting&&p.steps.get(step.role)===step&&same(p.members[step.role],side,id)&&
      (!this.archive||this.archive.owns())
  }
  recovery(){
    return this.current?.recoverable?recoveryOptions(this.current):undefined
  }
  status(){
    if(!this.current)return {state:'idle',revision:0}
    const {abort,steps,recoverable,...snapshot}=this.current
    const active=[...steps.values()].map(({index,role,kind,stage,waiting,task_id})=>({index,role,kind,stage,waiting,task_id}))
    return structuredClone({...snapshot,active,...(recoverable&&{recovery:recoveryOptions(this.current)})})
  }
  async options(keep=[]){
    const [dsh,codex]=await Promise.all([this.b.dshRows(true),this.b.codex.list(true,keep).catch(()=>[])])
    const items=[]
    const append=(side,rows)=>{
      const label={dsh:'DSH',grok:'Grok',codex:'Codex'}[side]
      for(const row of rows){
        if(!row.id||row.id==='@new'||side==='grok'&&!row.code)continue
        items.push({side,id:row.id,title:label+' · '+clipped(row.title||'未命名',90)+' · '+row.id.slice(-6),
          route:side==='dsh'?model(row.route):null,standby:this.b.wake.pending.get(row.id)?.scope})
      }
    }
    append('dsh',dsh.slice(0,200))
    append('grok',this.b.grok.local.values())
    append('codex',codex)
    return {items,maxMembers,maxParallel,supportsCodexMembers:true,supportsRecovery:true,supportsGit:true}
  }
  update(p,note,task_id,display=note){
    p.revision++
    if(note){
      p.note=display
      p.events.push({text:note,time:Date.now(),task_id})
    }
    if(this.archive&&!this.storageFailure){
      try{this.archive.save(p)}
      catch{
        this.storageFailure=true
        const error='项目进度未能安全保存。已停止后续投递，请检查本机存储并核对原单。'
        if(isLive(p))this.close(p,'blocked',error)
        else {p.note=error;this.changed()}
        fail(error)
      }
    }
    this.changed()
  }
  changed(){this.b.meeting.changed()}
  close(p,state,note,recoverable=false){
    // Stopping after a block adds one event, but the desktop still needs both causes.
    const priorBlock=state==='stopped'&&p.state==='blocked'?p.note:null
    p.state=state
    p.recoverable=recoverable&&state==='blocked'&&!p.steps.size&&p.items.some(held)
    p.stage={blocked:'已停线',stopped:'已停止',accepted:'已验收',review:'等待人工验收'}[state]
    for(const item of p.items){
      if(['开发中','复核中','返工中','待复核','待返工','待协调'].includes(item.state))item.state=p.stage
    }
    p.abort.abort()
    note=this.cancelSteps(p,note)
    p.steps.clear()
    this.update(p,note,undefined,priorBlock?priorBlock+'\n'+note:note)
  }
  cancelSteps(p,note){
    for(const step of p.steps.values()){
      const active=this.b.tasks.rows.get(step.task_id)
      if(active?.project===step&&['working','queued','waiting'].includes(active.state)){
        try{this.b.tasks.cancel(active)}
        catch{active.revoked=true;note+=' 第 '+step.index+' 项撤销回执未确认，请核对原单。'}
      }
    }
    for(const {id} of Object.values(p.members)){
      const wait=this.b.wake.pending.get(id)
      if(wait?.project_id===p.id)wait.close()
    }
    return note
  }
  disconnect(side,id){
    if(this.reserved(side,id))this.close(this.current,'blocked','成员已断开登记，后续投递停止。请先核对原单。')
  }
  dispose(){
    this.disposed=true
    const archive=this.archive
    this.archive=null
    try{
      // Keep the last durable step and its id for reconciliation. A voluntary
      // desktop Stop, unlike process shutdown, is a permanent terminal event.
      if(isLive(this.current)){
        // If disk I/O fails on shutdown, acquire() reconciles the last save.
        try{archive?.interrupt(this.current.id)}catch{this.storageFailure=true}
        this.close(this.current,'stopped','服务退出，项目不再投递。')
      }
    }finally{archive?.close()}
  }
  async start(q,access){
    if(this.storageFailure)fail('项目档案不可用，请检查本机存储。')
    const previous=this.current
    if(this.starting||previous&&!['stopped','accepted'].includes(previous.state))fail('请先验收或结束当前项目。')
    if(q.confirmed!==true||!inRange(q.limit,1,12)||!inRange(q.retries,0,3))fail('请确认项目范围、拆单上限和返工次数。')
    const p={id:randomUUID(),revision:0,goal:input(q.goal,2000,'项目目标'),scope:input(q.scope,1000,'授权范围'),
      criteria:input(q.criteria,1000,'验收标准'),members:{},limit:q.limit,retries:q.retries,sheet:'',report:'',
      state:'running',kind:'plan',stage:stageName.plan,current:0,items:[],events:[],summary:'',abort:new AbortController(),
      steps:new Map(),parallel:q.parallel===undefined?1:q.parallel,batch:0}
    const workers=memberKeys(q.members)
    if(q.members.lead.side==='adapter')fail('请在独立服务中核对适配器。')
    const roles=['lead',...workers]
    const developers=workers.filter(k=>canDevelop(q.members[k])).length
    const isolated=q.action==='startIsolated'
    if(isolated&&(access||!q.repo)||!isolated&&q.repo!==undefined)fail('请在项目面板核对 Git 隔离范围。')
    p.independent=isolated?q.independent===true:q.action==='startIndependent'
    p.leadAuto=q.leadAuto===true
    if(q.independent!==undefined&&q.independent!==p.independent||p.independent&&q.independent!==true||
       q.leadAuto!==undefined&&typeof q.leadAuto!=='boolean'||!isolated&&!p.independent&&p.leadAuto!==(q.action==='startManaged'))
      fail('请核对协调介入和独立推进选项。')
    const min=q.action==='startParallel'?2:1
    if(!inRange(p.parallel,min,isolated||p.independent||p.leadAuto||min===2?Math.min(maxParallel,developers,q.limit):1))
      fail('请确认并行上限，不能超过执行成员数、拆单上限或 '+maxParallel+' 单。')
    if(q.action==='startGroup'&&roles.length<4)fail('项目成员不完整，请刷新并重新确认。')
    const requested=roles.map(k=>q.members[k])
    if(requested.some(r=>typeof r.id!=='string'||!r.id||r.id.length>250)||
      new Set(requested.map(r=>r.id)).size!==roles.length)fail('协调窗口和各成员必须使用不同的会话。')
    if(requested.some(r=>r.side==='grok')){
      if(!this.b.tasks.inbox.ready)fail('小格任务接口不可用。')
      p.sheet=location(q.sheet,'任务单路径')
      p.report=location(q.report,'回报目录')
    }
    this.starting=true
    try{
      if(isolated)Object.assign(p,await inspectRepo(location(q.repo,'Git 仓库根目录')))
      const {items}=await this.options(requested.filter(r=>r.side==='codex').map(r=>r.id))
      for(const role of roles){
        const {id,side,route,development_scope}=q.members[role]
        const item=items.find(r=>same(r,side,id))
        if(!item)fail(roleName(role)+'已不可用，请重新选择。')
        if(side==='dsh')await this.b.work.guard(id,route)
        p.members[role]={side,id,title:item.title,route:side==='dsh'?model(route):null,
          ...(development_scope!==undefined&&{development_scope})}
      }
      if(this.disposed||this.current!==previous)fail('服务或项目已变化，请刷新。')
      if(access){
        access.check()
        p.policyId=access.policyId;p.managedBy=access.actor
      }
      this.ensureAvailable(Object.values(p.members))
      makePrompt(p,'plan')
      this.current=p
      this.update(p,'已授权 '+roles.length+' 个窗口参与项目，等待协调窗口拆分任务。')
      this.launch(p,this.run(p))
      return this.status()
    }finally{this.starting=false}
  }
  ensureAvailable(members){
    for(const {side,id} of members){
      this.b.meeting.ensureFree(side,id)
      if(side==='grok'&&(!this.b.grok.local.get(id)?.code||!this.b.tasks.inbox.ready))
        fail('原 Grok 登记或小格接口不可用。')
      if(this.b.tasks.backlog(id).length||this.b.wake.pending.has(id)||this.b.wake.sinks.has(id)||
         [...this.b.tasks.grants.values()].some(g=>same(g,side,id)||g.from===side&&g.source===id))
        fail('所选成员仍有排队、值守、监听或派单授权。请先在任务窗口核对。')
    }
  }
  launch(p,work){
    work.catch(e=>{
      if(this.current!==p||!isLive(p))return
      try{this.close(p,'blocked',e instanceof PublicError?e.message:'本步未能确认，已停止后续投递，请核对原任务。')}
      catch(error){
        // A retiring writer cannot persist the shutdown event after takeover.
        // update() already revoked its steps and notified the local desktop.
        if(!this.storageFailure)throw error
      }
    })
  }
  async reopen(previous,q,access){
    if(this.storageFailure)fail('项目档案不可用，请检查本机存储。')
    const {action,index,revision,confirmed}=q
    const keys=['op','action','client','id','revision','index','confirmed']
    const single=action==='advance',lead=action==='coordinate'
    if(single)keys.push('confirmIndependent')
    if(action==='recover')keys.push('extra','note')
    const allowed=recoveryOptions(previous)
    const eligible=single?allowed.advance:allowed.retry
    if(this.starting||confirmed!==true||revision!==previous.revision||!eligible.includes(index)||
       Object.keys(q).some(k=>!keys.includes(k))||single&&q.confirmIndependent!==true)
      fail('当前操作不可用，请重新核对项目、任务和最新复核记录。')
    const old=previous.items[index-1]
    let note=''
    if(action==='recover'){
      if(!inRange(q.extra,0,3)||allowance(previous,old)+q.extra<1)fail('请核对本项剩余返工额度，单次可追加 0 至 3 次。')
      if(q.note!==undefined&&q.note!=='')note=input(q.note,500,'本项返工说明')
    }
    this.starting=true
    try{
      const seats=new Set(single&&!previous.leadAuto?[]:['lead'])
      for(const item of previous.items){
        if(item!==old&&(single||item.state!=='待执行'))continue
        seats.add(item.owner);seats.add(item.reviewer)
      }
      const members=[...seats].map(k=>previous.members[k])
      const {items}=await this.options(members.filter(m=>m.side==='codex').map(m=>m.id))
      for(const role of seats){
        const {side,id,route}=previous.members[role]
        if(!items.some(m=>same(m,side,id)))fail(roleName(role)+'的原会话不可用，未改派。')
        if(side==='dsh')await this.b.work.guard(id,route)
      }
      if(this.disposed||previous!==this.current||previous.state!=='blocked'||previous.revision!==revision)
        fail('项目或授权已变化，请刷新。')
      access?.check()
      this.ensureAvailable(members)
      // Keep the plan and evidence, never a previous wait, ticket or live step.
      const p={...previous,abort:new AbortController(),steps:new Map(),items:structuredClone(previous.items),
        events:previous.events.slice(),state:'running',current:index,batch:old.batch,seats:[...seats],
        recoverable:false,leadAuto:lead||previous.leadAuto}
      const item=p.items[index-1]
      if(lead)item.state='待协调'
      if(action==='recover'){
        item.extraRetries=(item.extraRetries||0)+q.extra
        item.recoveryNote=note
        item.state='待返工'
        makePrompt(p,'implement')
      }
      this.current=p
      const by=access?access.actor+' 按后台授权':'本人'
      this.update(p,'第 '+index+' 项，'+by+(single?'已确认独立，单独执行并复核。':lead?'交原协调方决定后续处理。':
        '确认返工，本项追加 '+q.extra+' 次。'+note))
      this.launch(p,this.drive(p,single?index:0,lead?index:0))
      return this.status()
    }finally{this.starting=false}
  }
  async restore(p,q){
    const rebind=q.action==='rebind'
    const state=rebind?'blocked':'interrupted'
    if(!this.archive||this.storageFailure||this.starting||this.disposed||p.state!==state||
       q.confirmed!==true||q.revision!==p.revision||q.id!==p.id)fail('请刷新项目并确认原单已核对。')
    if(rebind&&(p.source!=='dsh'||p.policyId||!p.recoverable||!Object.entries(p.members).some(([key,m])=>
        m.side==='grok'&&typeof q.grok?.[key]==='string'&&q.grok[key]!==m.id)))fail('当前项目没有需要更新的 Grok 登记。')
    this.starting=true
    try{
      const members=await this.checkRestore(p,q)
      if(this.disposed||this.current!==p||p.state!==state||q.revision!==p.revision)
        fail('项目记录已变化，未重新派单。')
      if(rebind){
        p.members=members
        this.update(p,'本人已核对并更新 Grok 登记，项目仍停线，未发出任务。',undefined,p.note)
        return this.status()
      }
      const next={...p,members,events:p.events.slice(),items:structuredClone(p.items),abort:new AbortController(),
        state:'running',steps:new Map(),recoverable:false}
      delete next.interruptedSteps
      // An acknowledged implementation goes to review, never to a second
      // implementation. Only a manually reconciled, incomplete attempt can retry.
      for(const item of next.items){
        if(['开发中','返工中'].includes(item.state)){
          item.attempt--
          item.state=item.attempt?'待返工':'待执行'
          item.retryInterrupted=true
        }else if(item.state==='复核中')item.state='待复核'
      }
      this.current=next
      this.update(next,'本人已核对中断时的任务，重新授权未完成工作。通过项不重做，原后台授权未恢复。')
      this.launch(next,next.items.length?this.drive(next):this.run(next))
      return this.status()
    }finally{this.starting=false}
  }
  async checkRestore(p,q){
    const members=structuredClone(p.members)
    memberKeys(members)
    const {items}=await this.options(Object.values(members).filter(m=>m.side==='codex').map(m=>m.id))
    for(const [role,m] of Object.entries(members)){
      if(m.side==='grok'&&q.grok?.[role]){
        const entry=items.find(i=>same(i,'grok',q.grok[role]))
        if(!entry)fail('Grok 登记已变更。请重新选择。')
        m.id=entry.id;m.title=entry.title
      }
      if(!items.some(i=>same(m,i.side,i.id)))fail(roleName(role)+'的原会话不可用，请核对后再恢复。')
      if(m.side==='dsh')await this.b.work.guard(m.id,m.route)
    }
    if(new Set(Object.values(members).map(m=>m.id)).size!==Object.keys(members).length)
      fail('恢复时须为每位成员选择不同的会话。')
    this.ensureAvailable(Object.values(members))
    return members
  }
  async action(q){
    if(q.action==='options')return this.options()
    if(q.action==='status')return this.status()
    // Older services must reject an expanded roster instead of silently using A and B.
    if(['start','startGroup','startParallel','startManaged','startIndependent','startIsolated'].includes(q.action))return this.start(q)
    const p=this.current
    if(!p||p.id!==q.id)fail('项目已变化，请刷新。')
    if(q.action==='restore'||q.action==='rebind')return this.restore(p,q)
    if(['recover','advance','coordinate'].includes(q.action))return this.reopen(p,q)
    if(q.action==='pause'&&['running','waiting'].includes(p.state)){
      p.state='paused';this.update(p,'暂停后续投递，已发出的任务仍可能完成。')
    }else if(q.action==='resume'&&p.state==='paused'){
      p.state='running';this.sync(p);this.update(p,'已继续本项目。')
    }else if(q.action==='stop'&&!['accepted','stopped'].includes(p.state)){
      this.close(p,'stopped','已撤销本项目授权。已交付的任务请到原窗口核对，未自动重试。')
    }else if(q.action==='accept'&&p.state==='review'&&q.revision===p.revision){
      if(p.repo){
        await verifyDelivery(p)
        if(this.disposed||this.current!==p||p.state!=='review'||q.revision!==p.revision)fail('进度已变化，请重新核对。')
      }
      this.close(p,'accepted','用户已核对项目结果并验收。')
    }else fail('项目状态已变化或当前操作不可用。')
    return this.status()
  }
  sync(p){
    const all=[...p.steps.values()]
    const first=all[0]
    if(first){
      p.current=first.index
      p.kind=first.kind
      p.stage=p.parallel>1&&first.index?'第 '+p.batch+' 批 · '+first.stage:first.stage
    }
    if(isLive(p)&&p.state!=='paused')p.state=first&&all.every(s=>s.waiting)?'waiting':'running'
  }
  async ready(p,step){
    const role=step.role
    const {side,id}=p.members[role]
    for(;;){
      p.abort.signal.throwIfAborted()
      if(side==='grok'&&!this.b.grok.local.get(id)?.code)fail('Grok 已断开，请核对登记。')
      if(p.state!=='paused'){
        const waiting=side!=='dsh'&&!this.b.wake.accepts(id,'task',p.id)
        if(step.waiting!==waiting){
          step.waiting=waiting
          this.sync(p)
          this.update(p,waiting?'等待'+roleName(role)+'接入。请把本项目值守指令发到指定原会话。':roleName(role)+'已接入项目值守。')
        }
        if(!waiting)return
      }
      const changes=this.b.meeting.changes
      await changes.wait(changes.revision,p.abort.signal)
    }
  }
  async issue(p,kind,role,index=0){
    p.abort.signal.throwIfAborted()
    if(p.steps.has(role)||p.steps.size>=p.parallel)fail('项目成员或并行额度已占用，未重复派单。')
    const {side,id,route,development_scope}=p.members[role]
    const item=p.items[index-1]
    const stage=kind==='implement'&&item?.attempt>1?'返工':stageName[kind]
    const title=(index?'第 '+index+' 项 · ':'')+stage+' · '+roleName(role)
    const isolated=p.repo&&['implement','review'].includes(kind)
    if(isolated){
      const created=await prepareTree(p,index)
      p.abort.signal.throwIfAborted()
      if(created)this.update(p,'第 '+index+' 项已隔离至 '+item.space.path)
    }
    const prompt=makePrompt({...p,current:index},kind)
    const task=side==='grok'?JSON.stringify({
      title:'项目 '+p.id.slice(-6)+' · '+title+(item?' · '+item.title+' · '+item.task:''),
      sheet:p.sheet,report:p.report,
      read:'仅处理 project_prompt 指定阶段，按其格式通过 grok_work 回报。项目目标如下。\n'+p.goal,
      stop:'如缺少 project_prompt 或授权撤销，立即停止。\n【范围和停止条件】\n'+p.scope+'\n【验收标准】\n'+p.criteria
    }):prompt
    const step={id:p.id,task_id:randomUUID(),role,kind,prompt,index,stage,waiting:false,
      ...(development_scope!==undefined&&{development_scope,scope:p.scope})}
    p.steps.set(role,step)
    this.sync(p)
    this.update(p)
    for(;;){
      await this.ready(p,step)
      p.abort.signal.throwIfAborted()
      if(p.state==='paused')continue
      try{
        await this.b.tasks.desktop({action:'assign',side,id,route,grant:id,task_id:step.task_id,task},null,step)
        break
      }catch(e){
        if(p.state==='paused'&&!this.b.tasks.rows.has(step.task_id))continue
        throw e
      }
    }
    p.abort.signal.throwIfAborted()
    this.update(p,title+(side==='grok'?'，已交工作台，等待小格确认。':'，任务已提交。'),step.task_id)
    let announced=false,claimed=false
    for(;;){
      p.abort.signal.throwIfAborted()
      const row=this.b.tasks.rows.get(step.task_id)
      if(!row||row.project!==step)fail('原任务记录已变化，请人工核对。')
      if(row.state==='reported'){
        const response=row.report.trim()
        if(!response||response.startsWith('【阻塞】'))fail(title+'，'+clipped(response||'回报为空。',800))
        if(isolated)await verifyChanges(p,index,kind)
        p.steps.delete(role)
        this.sync(p)
        if(kind==='implement'){
          item.report=response
          item.state='待复核'
        }
        this.update(p,title+'，已收到回报。',step.task_id)
        return response
      }
      if(!['queued','working'].includes(row.state))fail(title+' 未完成。'+clipped(row.report||'请核对回执。',600))
      if(row.inboxNotified&&!announced){
        announced=true
        this.update(p,title+'，小格已确认，已通知 Grok 领取。',step.task_id)
      }
      if(row.inboxNotified&&row.ticket&&!claimed){
        claimed=true
        this.update(p,title+'，Grok 已领取，等待回报。',step.task_id)
      }
      const changes=this.b.meeting.changes
      await changes.wait(changes.revision,p.abort.signal)
    }
  }
  async unpaused(p){
    while(p.state==='paused')await this.changes.wait(this.changes.revision,p.abort.signal)
    p.abort.signal.throwIfAborted()
  }
  // One queue per original conversation. A shared reviewer reads one report
  // at a time, even while other reviewers in the same batch are working.
  async phase(p,indices,kind){
    const jobs=new Map()
    for(const index of indices){
      const item=p.items[index-1]
      const role=kind==='implement'?item.owner:item.reviewer
      if(!jobs.has(role))jobs.set(role,[])
      jobs.get(role).push(index)
    }
    await Promise.all([...jobs].map(async([role,queue])=>{
      try{
        for(const index of queue){
          await this.unpaused(p)
          p.abort.signal.throwIfAborted()
          const item=p.items[index-1]
          if(kind==='implement'){
            if(allowance(p,item)<1)fail('本项返工额度不足，已停止派单。')
            if(item.attempt&&!item.retryInterrupted){
              const {attempt,report,review}=item
              ;(item.history??=[]).push({attempt,report,review})
            }
            delete item.retryInterrupted
            item.attempt++
            item.state=item.attempt>1?'返工中':'开发中'
            const report=await this.issue(p,kind,role,index)
            p.abort.signal.throwIfAborted()
            item.report=report
            item.state='待复核'
            this.update(p)
          }else{
            item.state='复核中'
            const result=await this.issue(p,kind,role,index)
            p.abort.signal.throwIfAborted()
            const verdict=parseReview(result)
            item.review=verdict.reason
            if(item.review.startsWith('【阻塞】'))fail('第 '+index+' 项复核停线。'+item.review)
            if(verdict.decision==='pass'){
              item.state='复核通过'
              this.update(p,'第 '+index+' 项复核通过。')
            }else if(p.leadAuto){
              const repeat=item.history?.some(h=>h.report===item.report&&h.review===item.review)
              item.state=repeat?'已挂起':'待协调'
              this.update(p,'第 '+index+' 项'+(repeat?'执行回报和复核意见重复，已挂起。':'待协调。')+item.review)
            }else if(verdict.decision==='rework'&&allowance(p,item)>0){
              item.state='待返工'
              this.update(p,'第 '+index+' 项退回原执行方。'+clipped(item.review,260))
            }else{
              item.state=p.independent?'已挂起':'未通过'
              this.update(p,'第 '+index+' 项'+(verdict.decision==='blocked'?'复核未通过。':'已达返工上限。')+item.review)
            }
          }
        }
      }catch(e){
        // Revoke siblings before yielding control back to a queued reviewer.
        if(isLive(p))this.close(p,'blocked',e instanceof PublicError?e.message:'本批回报未确认，已停止后续派单，请核对各原会话。')
        throw e
      }
    }))
    p.abort.signal.throwIfAborted()
  }
  async run(p){
    const reply=await this.issue(p,'plan','lead')
    p.abort.signal.throwIfAborted()
    const plan=parsePlan(reply,p.limit,memberKeys(p.members),p.parallel,p.independent||!!p.repo)
    this.checkPlan(p,plan)
    // Reject the whole plan before the first dispatch, including later batches.
    if(plan.some(item=>!canDevelop(p.members[item.owner])))fail(p.source==='service'?
      '计划将只读成员指定为执行方，已停止派单。':'计划将仅文字复核的 Codex 成员指定为执行方，已停止派单。')
    p.items=plan.map((x,i)=>{
      const batch=p.parallel===1?i+1:x.batch
      return {...x,batch,attempt:0,report:'',review:'',state:'待执行'}
    })
    this.update(p,'已拆分 '+plan.length+' 项，'+(p.parallel===1?'将依次开发和交叉复核。':'分 '+p.items.at(-1).batch+' 批，每批最多 '+p.parallel+' 单。'))
    await this.drive(p)
  }
  get changes(){return this.b.meeting.changes}
  checkPlan(p,plan){
    if(p.repo&&plan.some(job=>job.dependsOn.length))fail('Git 隔离要求每项从相同基线独立完成，请合并存在依赖的步骤。')
  }
  async intervene(p,index){
    await this.unpaused(p)
    const item=p.items[index-1]
    if(item.state!=='待协调'||p.steps.size)fail('该项暂不可协调。')
    const response=await this.issue(p,'intervene','lead',index)
    await this.unpaused(p)
    const {decision,extra,reason}=parseIntervention(response,allowance(p,item))
    ;(item.coordination??=[]).push({attempt:item.attempt,decision,extra,reason})
    if(decision==='hold')item.state='已挂起'
    else{
      item.extraRetries=(item.extraRetries||0)+extra
      item.recoveryNote=reason
      item.state='待返工'
    }
    this.update(p,'第 '+index+' 项，协调方决定'+(decision==='hold'?'挂起':extra?'追加 '+extra+' 次并返工':'返工')+'。'+reason)
  }
  async drive(p,only=0,coordinate=0){
    if(coordinate)await this.intervene(p,coordinate)
    for(let batch=1;batch<=p.items.at(-1).batch;batch++){
      await this.unpaused(p)
      p.abort.signal.throwIfAborted()
      let remaining=[]
      for(const [i,item] of p.items.entries()){
        if(item.batch!==batch||only&&i+1!==only)continue
        if(['待返工','待复核','待协调'].includes(item.state)||item.state==='待执行'&&(only||readyDeps(p,item)||
            !p.independent&&p.items.every(x=>x.batch>=batch||passed(x))))remaining.push(i+1)
      }
      if(!remaining.length)continue
      p.batch=batch
      while(remaining.length){
        await this.phase(p,remaining.filter(i=>['待执行','待返工'].includes(p.items[i-1].state)),'implement')
        await this.phase(p,remaining.filter(i=>p.items[i-1].state==='待复核'),'review')
        for(const i of remaining)if(p.items[i-1].state==='待协调')await this.intervene(p,i)
        remaining=remaining.filter(i=>p.items[i-1].state==='待返工')
      }
    }
    await this.unpaused(p)
    if(!p.items.every(passed)){
      const pending=p.items.map((item,i)=>held(item)?i+1:0).filter(Boolean)
      if(!pending.length)fail('任务进度存在缺口，请核对计划。')
      const first=p.items[pending[0]-1]
      const last=first.coordination?.at(-1)
      const reason=last?.decision==='hold'&&last.attempt===first.attempt?last.reason:
        p.leadAuto&&first.history?.some(h=>h.report===first.report&&h.review===first.review)?
          '执行回报和复核意见重复，已挂起。'+first.review:first.review
      this.close(p,'blocked','第 '+pending.join('、')+' 项待处理。已保留通过项，尚未提交验收。'+
        clipped(reason,500),true)
      return
    }
    const summary=await this.issue(p,'summary','lead')
    await this.unpaused(p)
    p.abort.signal.throwIfAborted()
    p.summary=summary
    this.close(p,'review','所有任务已交叉复核，请核对实际交付物和证据，再确认验收。')
  }
}

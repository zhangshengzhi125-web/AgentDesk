import {randomUUID} from 'node:crypto'
import {isAbsolute} from 'node:path'
import {fail,PublicError} from './codex.js'
import {parsePlan,parseReview,makePrompt,memberKeys,canDevelop,maxMembers,maxParallel} from './project-format.js'

const roleName=role=>role==='lead'?'协调方':'窗口 '+role.toUpperCase()
const stageName={plan:'拆分计划',implement:'开发',review:'交叉复核',summary:'交付总结'}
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

// One desktop-authorized project at a time, never inferred from a discussion.
// Every concurrent task must match its own in-memory seat reservation.
// There is no general dispatch grant or replay across service restarts.
export class Projects {
  constructor(b){this.b=b}
  reserved(side,id,projectId){
    const p=this.current
    return !!isLive(p)&&p.id!==projectId&&Object.values(p.members).some(m=>same(m,side,id))
  }
  canWait(id,side,target,request){
    const p=this.current
    const member=p?.id===id&&Object.values(p.members).find(m=>same(m,side,target))
    if(!member)fail('项目编号或值守窗口不匹配。')
    // A wait must repeat exactly the per-member scope chosen on the desktop.
    // The in-process completion check has no incoming standby request.
    if(request&&(Object.hasOwn(request,'development_scope')!==Object.hasOwn(member,'development_scope')||
        request.development_scope!==member.development_scope))
      fail('开发授权未匹配，请在原会话使用本项目为该成员生成的完整指令。')
    return !!isLive(p)
  }
  issuing(step,side,id){
    const p=this.current
    return p?.state==='running'&&!step.waiting&&p.steps.get(step.role)===step&&same(p.members[step.role],side,id)
  }
  status(){
    if(!this.current)return {state:'idle',revision:0}
    const {abort,steps,...snapshot}=this.current
    const active=[...steps.values()].map(({index,role,kind,stage,waiting,task_id})=>({index,role,kind,stage,waiting,task_id}))
    return structuredClone({...snapshot,active})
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
    return {items,maxMembers,maxParallel,supportsCodexMembers:true}
  }
  update(p,note,task_id,display=note){
    p.revision++
    if(note){
      p.note=display
      p.events.push({text:note,time:Date.now(),task_id})
    }
    this.b.meeting.changed()
  }
  close(p,state,note){
    // Stopping after a block adds one event, but the desktop still needs both causes.
    const priorBlock=state==='stopped'&&p.state==='blocked'?p.note:null
    p.state=state
    p.stage={blocked:'已停线',stopped:'已停止',accepted:'已验收',review:'等待人工验收'}[state]
    for(const item of p.items){
      if(['开发中','复核中','返工中','待复核','待返工'].includes(item.state))item.state=p.stage
    }
    p.abort.abort()
    for(const step of p.steps.values()){
      const active=this.b.tasks.rows.get(step.task_id)
      if(active?.project===step&&['working','queued','waiting'].includes(active.state)){
        try{this.b.tasks.cancel(active)}
        catch{active.revoked=true;note+=' 第 '+step.index+' 项撤销回执未确认，请核对原单。'}
      }
    }
    p.steps.clear()
    for(const {id} of Object.values(p.members)){
      const wait=this.b.wake.pending.get(id)
      if(wait?.project_id===p.id)wait.close()
    }
    this.update(p,note,undefined,priorBlock?priorBlock+'\n'+note:note)
  }
  disconnect(side,id){
    if(this.reserved(side,id))this.close(this.current,'blocked','成员已断开登记，后续投递停止。请先核对原单。')
  }
  dispose(){
    this.disposed=true
    if(isLive(this.current))this.close(this.current,'stopped','服务退出，项目不再投递。')
  }
  async start(q){
    const previous=this.current
    if(this.starting||previous&&!['stopped','accepted'].includes(previous.state))fail('请先验收或结束当前项目。')
    if(q.confirmed!==true||!inRange(q.limit,1,12)||!inRange(q.retries,0,3))fail('请确认项目范围、拆单上限和返工次数。')
    const p={id:randomUUID(),revision:0,goal:input(q.goal,2000,'项目目标'),scope:input(q.scope,1000,'授权范围'),
      criteria:input(q.criteria,1000,'验收标准'),members:{},limit:q.limit,retries:q.retries,sheet:'',report:'',
      state:'running',kind:'plan',stage:stageName.plan,current:0,items:[],events:[],summary:'',abort:new AbortController(),
      steps:new Map(),parallel:q.parallel===undefined?1:q.parallel,batch:0}
    const workers=memberKeys(q.members)
    const roles=['lead',...workers]
    const developers=workers.filter(k=>canDevelop(q.members[k])).length
    if(q.action==='startParallel'?!inRange(p.parallel,2,Math.min(maxParallel,developers,q.limit)):p.parallel!==1)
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
      for(const {side,id} of Object.values(p.members)){
        this.b.meeting.ensureFree(side,id)
        if(side==='grok'&&!this.b.grok.local.get(id)?.code)fail('请先重新登记 Grok。')
        if(this.b.tasks.backlog(id).length||this.b.wake.pending.has(id)||this.b.wake.sinks.has(id)||
           [...this.b.tasks.grants.values()].some(g=>same(g,side,id)||g.from===side&&g.source===id))
          fail('所选成员仍有排队、值守、监听或派单授权。请先在任务窗口核对。')
      }
      makePrompt(p,'plan')
      this.current=p
      this.update(p,'已授权 '+roles.length+' 个窗口参与项目，等待协调窗口拆分任务。')
      this.run(p).catch(e=>{
        if(this.current===p&&isLive(p))this.close(p,'blocked',e instanceof PublicError?e.message:'本步未能确认，已停止后续投递，请核对原任务。')
      })
      return this.status()
    }finally{this.starting=false}
  }
  async action(q){
    if(q.action==='options')return this.options()
    if(q.action==='status')return this.status()
    // Older services must reject an expanded roster instead of silently using A and B.
    if(['start','startGroup','startParallel'].includes(q.action))return this.start(q)
    const p=this.current
    if(!p||p.id!==q.id)fail('项目已变化，请刷新。')
    if(q.action==='pause'&&['running','waiting'].includes(p.state)){
      p.state='paused';this.update(p,'暂停后续投递，已发出的任务仍可能完成。')
    }else if(q.action==='resume'&&p.state==='paused'){
      p.state='running';this.sync(p);this.update(p,'已继续本项目。')
    }else if(q.action==='stop'&&!['accepted','stopped'].includes(p.state)){
      this.close(p,'stopped','已撤销本项目授权。已交付的任务请到原窗口核对，未自动重试。')
    }else if(q.action==='accept'&&p.state==='review'&&q.revision===p.revision){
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
        p.steps.delete(role)
        this.sync(p)
        const response=row.report.trim()
        if(!response||response.startsWith('【阻塞】'))fail(title+'，'+clipped(response||'回报为空。',800))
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
    while(p.state==='paused')await this.b.meeting.changes.wait(this.b.meeting.changes.revision,p.abort.signal)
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
            if(verdict.decision==='pass'){
              item.state='复核通过'
              this.update(p,'第 '+index+' 项复核通过。')
            }else{
              item.state='未通过'
              if(verdict.decision==='blocked')fail('第 '+index+' 项复核停线。'+item.review)
              if(item.attempt>p.retries)fail('第 '+index+' 项已达返工上限。'+item.review)
              item.state='待返工'
              this.update(p,'第 '+index+' 项退回原执行方。'+clipped(item.review,260))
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
    const plan=parsePlan(reply,p.limit,memberKeys(p.members),p.parallel)
    // Reject the whole plan before the first dispatch, including later batches.
    if(plan.some(item=>!canDevelop(p.members[item.owner])))fail('计划将仅文字复核的 Codex 成员指定为执行方，已停止派单。')
    const batches=new Map()
    p.items=plan.map((x,i)=>{
      const batch=p.parallel===1?i+1:x.batch
      if(!batches.has(batch))batches.set(batch,[])
      batches.get(batch).push(i+1)
      return {...x,batch,attempt:0,report:'',review:'',state:'待执行'}
    })
    this.update(p,'已拆分 '+plan.length+' 项，'+(p.parallel===1?'将依次开发和交叉复核。':'分 '+batches.size+' 批，每批最多 '+p.parallel+' 单。'))
    for(const [batch,indices] of batches){
      await this.unpaused(p)
      p.abort.signal.throwIfAborted()
      p.batch=batch
      let remaining=indices
      while(remaining.length){
        await this.phase(p,remaining,'implement')
        await this.phase(p,remaining,'review')
        remaining=remaining.filter(i=>p.items[i-1].state==='待返工')
      }
    }
    await this.unpaused(p)
    const summary=await this.issue(p,'summary','lead')
    await this.unpaused(p)
    p.abort.signal.throwIfAborted()
    p.summary=summary
    this.close(p,'review','所有任务已交叉复核，请核对实际交付物和证据，再确认验收。')
  }
}

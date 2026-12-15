import {randomUUID} from 'node:crypto'
import {existsSync, mkdirSync, mkdtempSync, writeFileSync} from 'node:fs'
import {delimiter, isAbsolute, join} from 'node:path'
import {Projects} from './projects.js'
import {ProjectArchive} from './archive.js'
import {Changes,build} from './events.js'
import {sha} from './ledger.js'
import {fail,PublicError} from './codex.js'
import {makePrompt,memberKeys,maxParallel} from './project-format.js'
import {loadAdapters,runAdapter} from './adapters.js'
import {inspectRepo,reviewSpace,verifySpace} from './workspaces.js'
import {prepareTree,verifyChanges} from './project-git.js'

const valid=(test,reason='请核对项目、授权和最新进度。')=>{if(!test)fail(reason)}
const roles=['lead',...'abcdefg']
const active=p=>p&&!['accepted','stopped'].includes(p.state)
const configChanged='适配器或程序已变化。请重新核对名单，未自动改派。'
const label={plan:'拆单',implement:'执行',review:'交叉复核',summary:'汇总'}
function only(q,keys){
  valid(q&&typeof q==='object'&&!Array.isArray(q)&&Object.keys(q).every(key=>keys.includes(key)))
}
function input(s,n){
  valid(typeof s==='string'&&s.trim()&&s.length<=n)
  return s.trim()
}
const catalogHash=map=>sha(JSON.stringify([...map.values()].map(row=>row.fingerprint)))
function findCodex(){
  for(const dir of (process.env.PATH||'').split(delimiter)){
    if(!isAbsolute(dir))continue
    const candidate=join(dir,process.platform==='win32'?'codex.exe':'codex')
    if(existsSync(candidate))return candidate
  }
}

// Reuse the plan parser, budgets, batch scheduler, reviewer and human
// acceptance rules. Only transport and seat discovery differ from DSH.
export class Independent extends Projects {
  constructor(root){
    super(null)
    this.root=root
    this.config=join(root,'adapters.json')
    this.signals=new Changes()
    this.attach(new ProjectArchive(root),'service')
  }
  get changes(){return this.signals}
  changed(){this.signals.emit()}
  cancelSteps(p,note){return note} // Projects.close already aborted every child.
  list(){
    const response={version:build,configPath:this.config,projects:this.archive.list(),adapters:[],canSetup:false}
    try{
      const map=loadAdapters(this.config)
      response.configRevision=catalogHash(map)
      response.adapters=[...map.values()].map(({id,title,type,develop})=>({id,title,type,develop}))
      response.canSetup=!existsSync(this.config)&&!!findCodex()
    }catch(e){response.errorHint=e instanceof PublicError?e.message:'智能体配置不可用。'}
    if(this.storageFailure)response.errorHint='无法保存进度，服务已停止后续派发。请先核对存储。'
    return response
  }
  setup(){
    const command=findCodex()
    valid(command&&!existsSync(this.config),'未找到本机 Codex，或已有适配器配置。不会覆盖原文件。')
    const adapters=['协调','成员 A','成员 B'].map((name,i)=>({
      id:'codex-'+roles[i],title:'Codex · '+name,type:'codex',develop:i!==0,command
    }))
    writeFileSync(this.config,JSON.stringify({version:1,adapters},null,2)+'\n',{flag:'wx',mode:0o600})
    this.changed()
    return this.list()
  }
  roster(q,previous){
    const map=loadAdapters(this.config)
    valid(q.configRevision===catalogHash(map),configChanged)
    const members={}
    const seats=previous?previous.members:q.members
    for(const key of Object.keys(seats)){
      const row=map.get(previous?previous.members[key].id:q.members[key])
      valid(row&&(!previous||row.fingerprint===previous.members[key].fingerprint),configChanged)
      members[key]={...row,side:'adapter'}
    }
    const ids=Object.values(members).map(m=>m.id)
    valid(new Set(ids).size===ids.length,'协调方与各成员需要不同的适配器编号。')
    memberKeys(members)
    return members
  }
  async checkRestore(p,q){
    for(const {workerPid} of p.interruptedSteps||[]){
      if(!workerPid)continue
      valid(Number.isSafeInteger(workerPid)&&workerPid>0)
      try{process.kill(workerPid,0)}
      catch(e){if(e.code==='ESRCH')continue}
      fail('上一次调用的本机进程 '+workerPid+' 可能仍在运行，请先核对并等待退出，未重复派单。')
    }
    const members=this.roster(q,p)
    for(const item of p.items)if(item.space)await verifySpace(item.space)
    return members
  }
  async start(q){
    only(q,['action','members','confirmed','configRevision','goal','scope','criteria','parallel','repo'])
    only(q.members,roles)
    valid(!this.starting&&!active(this.current)&&!this.storageFailure&&!this.disposed,
      '请先结束或验收当前独立项目，或核对服务状态。')
    valid(q.confirmed===true&&Number.isInteger(q.parallel)&&q.parallel>=1&&q.parallel<=maxParallel)
    this.starting=true
    try{
      const members=this.roster(q)
      const p={id:randomUUID(),source:'service',revision:0,goal:input(q.goal,2000),scope:input(q.scope,1000),
        criteria:input(q.criteria,1000),parallel:q.parallel,members,limit:12,retries:1,independent:true,leadAuto:false,
        state:'running',kind:'plan',stage:'拆分计划',current:0,items:[],events:[],summary:'',abort:new AbortController(),
        steps:new Map(),batch:0,repo:'',base:''}
      valid(typeof q.repo==='string'&&q.repo.length<=2048)
      valid(q.repo.trim()||q.parallel===1,'仅处理文字时请将并行数设为 1。')
      if(q.repo.trim())p.repo=q.repo.trim()
      makePrompt(p,'plan')
      if(q.repo.trim())Object.assign(p,await inspectRepo(q.repo.trim()))
      valid(!this.disposed)
      this.roster(q,p)
      this.current=p
      this.update(p,'本人授权独立项目。'+(p.repo?'Git 起点 '+p.base:'仅处理文字。'))
      this.launch(p,this.run(p))
      return {project:this.status()}
    }finally{this.starting=false}
  }
  checkPlan(p,plan){
    valid(plan.every(job=>!job.dependsOn.length&&(p.repo||!job.paths.length)),
      '独立任务须互不依赖，文字模式不得声明写入路径。请核对计划。')
  }
  async issue(p,kind,role,index=0){
    await this.unpaused(p)
    const member=p.members[role],item=p.items[index-1]
    const stage=label[kind],title=(index?'第 '+index+' 项 · ':'')+stage+' · '+member.title
    const step={task_id:randomUUID(),kind,index,role,stage,waiting:false}
    valid(!p.steps.has(role)&&p.steps.size<p.parallel)
    p.steps.set(role,step)
    this.sync(p)
    this.update(p,title+'，准备任务。',step.task_id)
    const readOnly=kind!=='implement'||!p.repo||!item.paths.length
    let cwd
    if(item&&p.repo){
      if(await prepareTree(p,index)){
        p.abort.signal.throwIfAborted()
        this.update(p,'第 '+index+' 项已隔离至 '+item.space.path)
      }
      cwd=item.space.path
    }else{
      const work=join(this.root,'scratch')
      mkdirSync(work,{recursive:true})
      cwd=mkdtempSync(join(work,'job-'))
    }
    await this.unpaused(p)
    p.abort.signal.throwIfAborted()
    const adapter=loadAdapters(this.config).get(member.id)
    valid(adapter&&adapter.fingerprint===member.fingerprint,configChanged)
    const extra=kind==='plan'?'只为实际修改声明明确路径。':
      readOnly?(item?.space?'只读核查当前工作区，不得修改。':'仅使用本单文字，不读写文件或运行命令。'):
      '只在当前任务工作树内按范围执行。不得更改其他工作区、切换分支、推送或合并。'
    const prompt=makePrompt({...p,current:index},kind)+'\n【独立服务】'+extra
    const reply=await runAdapter(adapter,{projectId:p.id,taskId:step.task_id,index,role,kind,
      cwd,prompt,readOnly,signal:p.abort.signal,beforeSend:pid=>{
        step.workerPid=pid
        this.update(p,title+'，已登记本次调用。',step.task_id)
      }})
    p.abort.signal.throwIfAborted()
    valid(!reply.startsWith('【阻塞】'),title+'，'+reply.slice(0,500))
    if(item?.space)await verifyChanges(p,index,kind)
    if(kind==='implement'){
      item.report=reply
      item.state='待复核'
    }
    p.steps.delete(role)
    this.sync(p)
    this.update(p,title+'，已收到回报。',step.task_id)
    return reply
  }
  async request(q){
    valid(q&&typeof q.action==='string'&&!this.disposed)
    if(q.action==='list')return this.list()
    if(q.action==='setup'){
      only(q,['action','confirmed'])
      valid(q.confirmed===true)
      return this.setup()
    }
    if(q.action==='get'||q.action==='diff'){
      valid(typeof q.id==='string')
      const project=this.archive.read(q.id)
      if(q.action==='get')return {project}
      const item=project.items[q.index-1]
      valid(Number.isInteger(q.index)&&item?.space&&item.space.repo===project.repo&&item.space.base===project.base&&
        item.space.projectId===q.id&&item.space.index===q.index,'该项没有已确认的 Git 工作树。')
      return reviewSpace(item.space)
    }
    if(q.action==='start')return this.start(q)
    const p=this.current
    only(q,['action','id','revision','confirmed','configRevision'])
    valid(p&&p.id===q.id&&p.revision===q.revision&&q.confirmed===true&&!this.starting)
    valid(['pause','resume','stop','restore','accept'].includes(q.action))
    return {project:await super.action(q)}
  }
}

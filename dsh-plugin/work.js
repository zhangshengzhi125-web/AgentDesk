import {basename,isAbsolute} from 'node:path'
import {stat} from 'node:fs/promises'
import {fail} from './codex.js'

const valid=s=>typeof s==='string'&&s.trim()&&s.length<=512&&!/[\x00-\x1f]/.test(s)
const signal=()=>AbortSignal.timeout(12000)
const route=r=>valid(r?.provider)&&valid(r?.model)?{provider:r.provider,model:r.model}:null
const equal=(a,b)=>a?.provider===b?.provider&&a?.model===b?.model
const values=v=>v?.modelSelection?.next??v?.modelSelection?.pending??v?.modelSelection?.lastUsed
const clean=s=>typeof s==='string'?s.trim().replace(/\s+/g,' ').slice(0,120):''
const changed='这个会话的模型或路由已变化。请核对后再操作。'
const busy=s=>s.running||s.queue?.length||s.pendingInput?.length

// Only the desktop can change a route. Never return provider configs to a client.
export class Work {
  constructor(b){
    this.b=b
    this.ctx=b.ctx
    this.ctrl=b.ctrl
    this.cache=new Map()
  }
  get defaults(){return route(this.ctx.agentDefaultModel?.currentSelection())}
  live(id){return this.ctx.agents?.get(id)?.model?.current()}
  summary(s){
    const live=this.live(s.sessionId)
    const cached=this.cache.get(s.sessionId)
    return route(live??values(s.projections?.values)??(cached?.updated===s.updatedAt?cached?.route:null))
  }
  async current(id){
    const live=this.live(id)
    if(live)return route(live)
    if(!this.ctrl.projections)return null
    const snapshot=await this.ctrl.projections({sessionId:id},signal())
    const next=route(this.live(id)??values(snapshot.values)??(snapshot.values?.modelSelection?this.defaults:null))
    if(next)this.cache.set(id,{updated:this.b.catalog?.find(s=>s.sessionId===id)?.updatedAt,route:next})
    return next
  }
  providers(){
    return this.ctx.llm.listProviders().filter(p=>valid(p.id)).map(p=>({id:p.id,title:clean(p.name)||p.id}))
  }
  projects(){
    return this.ctx.workspaceRegistry.list().map(w=>({id:w.id,title:clean(w.title)||basename(w.path),path:w.path}))
  }
  async options(id){
    let selected=this.defaults,project=''
    if(id){
      await this.b.check(id,true)
      selected=await this.current(id)
      project=this.b.catalog.find(r=>r.sessionId===id)?.cwd||''
    }
    return {providers:this.providers(),projects:this.projects(),route:selected,project}
  }
  async models(provider){
    if(!this.providers().some(p=>p.id===provider))fail('该模型路由已不可用，请刷新。')
    try{
      const entries=await this.ctx.llm.listModels(provider)
      return {items:entries.filter(m=>valid(m.id)).map(m=>({id:m.id,title:clean(m.name)||m.id}))}
    }catch{fail('该路由的模型列表暂不可用，请在 DSH 检查此路由，或选择另一条。')}
  }
  async validate(selection){
    const next=route(selection)
    if(!next||!this.providers().some(p=>p.id===next.provider))fail('请从 DSH 选择已启用的路由和模型。')
    try{
      if(await this.ctx.llm.isModelInCatalog(next.provider,next.model)){
        await this.ctx.llm.resolveCallConfig(next)
        return next
      }
    }catch{fail('DSH 无法使用该模型，请检查路由设置。没有自动切换到其他模型。')}
    fail('模型已从此路由移除，请重新选择。')
  }
  async create(q){
    const title=clean(q.title)
    if(!title||title.length>64)fail('请填写 1 至 64 个字的任务名称。')
    const selection=await this.validate(q.route)
    let workspace=this.projects().find(w=>w.id===q.workspaceId)
    if(q.path){
      if(q.workspaceId||typeof q.path!=='string'||!isAbsolute(q.path)||!(await stat(q.path).catch(()=>null))?.isDirectory())
        fail('请从本机选择已有的项目目录。')
      workspace=await this.ctx.workspaceRegistry.create(q.path)
    }
    if(!workspace)fail('请重新选择工作区。')
    const {sessionId:id}=await this.ctrl.create({workspaceId:workspace.id})
    try{
      await this.set(id,selection,undefined,true)
      await this.ctrl.rename({sessionId:id,title})
      await this.flush(this.ctx.agents.get(id).session)
      this.b.updated=0
      return {id,title,route:selection}
    }catch{
      this.b.updated=0
      fail('DSH 已建立尾号 '+id.slice(-6)+' 的会话，但未完成设置。请刷新后在该会话核对模型和名称，勿重复新建。')
    }
  }
  async flush(session){
    try{
      if(await this.ctx.sessions.flush(session))return
    }catch{}
    fail('会话可能已更新，但 DSH 未确认保存。请核对原会话后再操作。')
  }
  async set(id,selection,expected,created=false){
    const b=this.b
    if(!created)await b.check(id,true)
    b.meeting.ensureFree('dsh',id)
    if(b.busy.has(id))fail('会话正忙，请稍后再改。')
    b.busy.add(id)
    try{
      const next=created?selection:await this.validate(selection)
      const {agent}=await this.ctrl.resolveAgent(id)
      if(!agent||agent.id!==id||!agent.model?.select)fail('无法加载这个 DSH 会话，请刷新。')
      // SessionController.selectModel also persists a global default. Use the
      // validated session-local AgentModel operation without that side effect.
      const apply=async()=>{
        const state=await this.ctrl.state({sessionId:id},signal())
        b.meeting.ensureFree('dsh',id)
        if(busy(state)||agent.status==='running'||this.ctx.workspaceRegistry.archivedSessionIds.includes(id))
          fail('会话忙碌、待确认或已归档，不能切换模型。')
        const before=agent.model.current()
        if(!created&&(!route(expected)||!equal(before,expected)))fail(changed)
        agent.model.select(equal(before,next)?before:next)
        if(!created)await this.flush(agent.session)
        if(!equal(agent.model.current(),next))fail('DSH 未确认模型切换，请检查原会话。')
        b.updated=0
        return {id,route:next}
      }
      return await (this.ctrl.agents?.serializeImageAdmission?this.ctrl.agents.serializeImageAdmission(agent,apply):apply())
    }finally{b.busy.delete(id)}
  }
  async guard(id,expected){
    if(!route(expected))fail('无法核对这个会话的路由，请刷新。')
    const actual=await this.current(id)
    if(!equal(actual,expected))fail(changed)
  }
  async action(q){
    switch(q.action){
      case 'inspect':
        await this.b.check(q.id)
        return {id:q.id,route:await this.current(q.id)}
      case 'options':return this.options(q.id)
      case 'models':return this.models(q.provider)
      case 'create':return this.create(q)
      case 'set':return this.set(q.id,q.route,q.expected)
      default:fail('工作窗口操作无效。')
    }
  }
}

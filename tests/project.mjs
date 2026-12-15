// Offline integration: real project, routing, claims and ledger. No host, CLI,
// desktop conversations or user-installed adapter is needed.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {copyFileSync,existsSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {dirname,join,resolve} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setImmediate as turn} from 'node:timers/promises'
import {fixtureInbox} from './fixture-inbox.mjs'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
// Leave room for Git object names when the checkout is already deeply nested.
const scratch=process.argv.includes('--git')?mkdtempSync(join(tmpdir(),'ad-p-')):join(root,'.build','project-'+randomUUID())
const plugin=join(scratch,'dsh-plugin')
mkdirSync(plugin,{recursive:true})
// Never import a user's local.json, even when run directly from the installation.
for(const entry of readdirSync(join(root,'dsh-plugin'),{withFileTypes:true})){
  if(entry.isFile()&&(entry.name==='package.json'||entry.name.endsWith('.js')))
    copyFileSync(join(root,'dsh-plugin',entry.name),join(plugin,entry.name))
}
assert(!existsSync(join(plugin,'local.json')))
for(const key of ['CODEX_HOME','GROK_HOME','DSH_HOME','AGENTDESK_DATA'])process.env[key]=join(scratch,key)
const load=name=>import(pathToFileURL(join(plugin,name+'.js')).href)
const {Bridge}=await load('bridge')
const {Grok}=await load('grok')
const {Xiaoge}=await load('xiaoge')
const desk='桌面协作台'
const plan=(...owners)=>JSON.stringify({items:owners.map((owner,i)=>({
  owner,title:'Feature '+(i+1),task:'Implement item '+(i+1)+' in the supplied fixture'
}))})
const assigned=(...pairs)=>JSON.stringify({items:pairs.map(([owner,reviewer],i)=>({
  owner,reviewer,title:'Component '+(i+1),task:'Verify fixture '+(i+1)
}))})
const batches=(...rows)=>JSON.stringify({items:rows.map(([owner,reviewer,batch=1,paths],i)=>({
  owner,reviewer,batch,paths:paths??['src/item-'+(i+1)+'.js'],title:'Job '+(i+1),task:'Build fixture '+(i+1)
}))})
const review=(decision='pass',reason='Evidence checked')=>JSON.stringify({decision,reason})
const good=async promise=>{const r=await promise;assert.equal(r.ok,true,r.error);return r}
const denied=async promise=>assert.equal((await promise).ok,false,'operation must be rejected')

// DSH delivery is held until the test emits the actual receipt events. The
// assertions can then pause or withdraw after dispatch, before the reply.
async function scenario(name,test){
  const home=join(scratch,'.build','assurance-'+randomUUID())
  mkdirSync(home,{recursive:true})
  const route={provider:'offline',model:'fixture'}
  const team=Object.fromEntries(['lead',...'abcdefg'].map(k=>[k,{side:'dsh',id:'session-'+randomUUID(),route}]))
  const seats={lead:team.lead,a:team.a,b:team.b}
  const codexTeam=Array.from({length:3},()=>({id:randomUUID(),side:'codex'}))
  const [codex]=codexTeam
  const g=new Grok({exe:'',home,room:home})
  const pair=g.pair('Synthetic Grok')
  const grok={id:pair.id,side:'grok'}
  const adapter=fixtureInbox(Xiaoge,home)
  const sheet=join(home,'task.txt')
  writeFileSync(sheet,'Offline test only')
  const delivered=[],inbox=[]
  let notify,direct=0
  const cx={
    list:async()=>codexTeam.map(({id})=>({id,title:'Synthetic Codex'})),
    read:async()=>({busy:false,messages:[]}),
    check:async id=>assert(codexTeam.some(row=>row.id===id)),
    send:async()=>{direct++;throw Error('A project must never fall back to a direct Codex write')},
    dispose(){}
  }
  const ctrl={
    list:async()=>({items:Object.values(team).map(({id})=>({sessionId:id,agentAvailable:true,
      projections:{values:{title:id,modelSelection:{next:route}}}}))}),
    page:async()=>({records:[]}),state:async()=>({running:false}),
    prompt:async({sessionId,requestId,content})=>{
      const event=(type,data)=>bridge.event({id:sessionId},{type,data,seq:1})
      event('user/message',{source:{rpcId:requestId}})
      const message={sessionId,text:content[0].text,reply(text,reason='completed'){
        event('assistant/message',{message:{content:[{type:'text',text}]}})
        event('turn/end',{reason})
      }}
      delivered.push(message);inbox.push(message);notify?.()
      return {accepted:true}
    }
  }
  const bridge=new Bridge({sessionController:ctrl},cx,g)
  bridge.work.current=async()=>route
  bridge.tasks.inbox=new adapter()
  const options={goal:'Fixture goal',scope:'Only fixture test data',criteria:'Tests must pass',
    limit:3,retries:1,members:seats,confirmed:true,sheet,report:home}
  const project=(action,args={},origin=desk)=>bridge.dispatch({op:'project',action,...args},origin)
  const start=opt=>good(project('start',{...options,...opt}))
  const parallel=opt=>good(project('startParallel',{...options,parallel:2,...opt}))
  const status=()=>good(project('status'))
  const controller=new AbortController(),signal=controller.signal
  let timer
  const timeout=new Promise((_,reject)=>{
    timer=setTimeout(()=>reject(Error('No event in '+name)),process.argv.includes('--git')?120000:8000)
  })
  const wait=async predicate=>{
    const changes=bridge.meeting.changes
    for(;;){
      const rev=changes.revision
      const s=await status()
      if(predicate(s))return s
      assert(!['blocked','stopped','accepted','review'].includes(s.state),'Unexpected '+s.state+' '+s.note)
      await changes.wait(rev,signal)
    }
  }
  const state=wanted=>wait(s=>s.state===wanted)
  const nextCall=async()=>{
    if(!inbox.length)await new Promise(resolve=>{notify=resolve})
    notify=null
    const call=inbox.shift()
    assert.ok(call.text.includes(options.goal),'Goal must travel with the task')
    return call
  }
  const receive=async role=>{
    const call=await nextCall()
    assert.equal(call.sessionId,team[role].id,'Expected DSH '+role)
    return call
  }
  // Keep every receipt outstanding until all requested owners have actually
  // received their prompts. A sequential implementation cannot pass this check.
  const simultaneous=async roles=>{
    const remaining=new Map([...roles].map(role=>[team[role].id,role]))
    const calls={}
    for(let i=0;i<roles.length;i++){
      const call=await nextCall()
      const role=remaining.get(call.sessionId)
      assert.ok(role,'Unexpected or duplicate delivery in '+roles)
      remaining.delete(call.sessionId)
      calls[role]=call
    }
    return calls
  }
  const reply=async(role,text,reason)=>{const call=await receive(role);call.reply(text,reason);return call.text}
  const counts=n=>{
    for(const table of ['claims','jobs']){
      assert.equal(bridge.ledger.db.prepare('SELECT count(*) n FROM '+table).get().n,n,table)
    }
  }
  const remote=(who,request)=>who.side==='codex'?bridge.dispatch({target:who.id,...request},'Codex'):
    bridge.dispatch({code:pair.code,...request},'Grok')
  const arm=(who,project_id,extra={})=>remote(who,{op:'standby',project_id,scope:'task',expected:who.id,signal,hold:true,...extra})
  const claim=async(who,project_id,pending)=>{
    const event=await good(pending)
    assert.equal(event.next,'claim')
    assert.equal(event.project_id,project_id)
    const worker=(action,extra={})=>remote(who,{op:'worker',action,task_id:event.task_id,...extra})
    if(who===codex)await denied(worker('claim',{target:randomUUID()}))
    else await denied(worker('claim',{code:'wrong-pair'}))
    const work=await good(worker('claim'))
    assert.equal(work.project_id,project_id)
    assert.equal(work.next,who===codex?'review':'execute')
    if(who===grok){
      assert.ok(work.project_prompt.includes(options.goal))
      const fields=JSON.parse(work.task)
      assert.ok(fields.read.includes(options.goal))
      assert.ok(fields.stop.includes(options.scope)&&fields.stop.includes(options.criteria))
    }
    await denied(worker('claim'))
    const ticket={ticket:work.ticket}
    assert.equal((await good(worker('status',ticket))).next,'continue')
    return async message=>{
      const args={...ticket,message}
      const r=await good(worker('complete',args))
      assert(r.delivered)
      assert.equal(r.next,'stop')
      assert.equal(r.project_id,project_id)
      await denied(worker('complete',args))
      return r
    }
  }
  try{
    await Promise.race([test({options,seats,team,bridge,codex,codexTeam,grok,home,delivered,project,start,status,
      state,wait,receive,reply,counts,arm,claim,remote,parallel,simultaneous}),timeout])
    assert.equal(direct,0)
    assert.equal(bridge.wake.pending.size,0)
    assert.equal(bridge.tasks.grants.size,0,'Project must not confer general dispatch rights')
    console.log('PASS: '+name)
  }finally{clearTimeout(timer);controller.abort();bridge.dispose()}
}

if(process.argv.includes('--git'))await scenario('DSH isolated worktree, matching prompt and diff, changed delivery cannot be accepted',async({
  home,options,project,state,status,reply,receive
})=>{
  const {execFileSync}=await import('node:child_process')
  const repo=join(home,'sample');mkdirSync(repo)
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^GIT_/i.test(key)))
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:process.platform==='win32'?'NUL':'/dev/null'})
  const git=(...args)=>execFileSync('git',['-c','user.email=demo@example.test','-c','user.name=Example',
    '-c','core.hooksPath='+join(home,'disabled'),...args],{cwd:repo,env,encoding:'utf8',windowsHide:true}).trim()
  git('init','-q','-b','main')
  writeFileSync(join(repo,'base.txt'),'base')
  git('add','.');git('commit','-qm','fixture')
  await denied(project('start',{...options,repo}))
  await denied(project('startIsolated',{...options,repo},'DSH 助手'))
  const {id}=await good(project('startIsolated',{...options,repo}))
  const prompt=await reply('lead',JSON.stringify({items:[{owner:'a',reviewer:'b',task:'create file',title:'Feature',
    paths:['result.txt'],dependsOn:[]}]}))
  assert(prompt.includes('Git 工作树'))
  const task=await receive('a')
  const {space}= (await status()).items[0]
  assert(task.text.includes(space.path)&&space.path!==repo)
  const file=join(space.path,'result.txt')
  writeFileSync(file,'sample')
  task.reply('finished')
  assert((await reply('b',review())).includes(space.path))
  await reply('lead','ready')
  const {revision}=await state('review')
  writeFileSync(file,'unreviewed')
  await denied(project('accept',{id,revision}))
  writeFileSync(file,'sample')
  assert.equal((await good(project('accept',{id,revision}))).state,'accepted')
  assert.equal(git('status','--porcelain'),'')
})

await scenario('desktop-only start, explicit approval and bounded distinct members',async({
  project,options,seats,team,codex,codexTeam,grok,counts,status
})=>{
  assert.equal((await status()).state,'idle')
  const catalog=await good(project('options'))
  assert.equal(catalog.maxMembers,7)
  assert.equal(catalog.supportsCodexMembers,true)
  for(const member of [...Object.values(team),codex,grok])assert.ok(catalog.items.some(row=>row.id===member.id))
  assert(!JSON.stringify(catalog).includes('"code":'))
  for(const actor of ['Codex','DSH 助手','Grok','DSH']){
    await denied(project('start',options,actor))
    await denied(project('startGroup',{...options,members:team},actor))
    await denied(project('status',{},actor))
  }
  await denied(project('startGroup',options))
  for(const bad of [
    {confirmed:false},{goal:' '},{scope:''},{criteria:''},{limit:0},{limit:13},{retries:-1},{retries:4},
    {members:{...seats,b:seats.a}},{members:{...seats,b:seats.lead}},
    {members:{...seats,a:{...codex,development_scope:''}}},{members:{...seats,a:grok},sheet:'relative.txt'},
    {members:{lead:team.lead,a:team.a}},{members:{...seats,d:team.d}},
    {members:{...seats,unknown:team.c}},{members:{...team,h:grok}},
    {members:{...team,g:team.c}},{members:{...team,g:team.lead}},{members:{...team,g:{...codex,development_scope:'\t'}}},
    {members:{...seats,lead:{...codex,development_scope:'lead cannot execute'}}},
    {members:{...seats,a:codex,b:codexTeam[1]}},
    {members:{...team,g:{side:'grok',id:'desktop-'+randomUUID()}}},
    {members:{...team,g:{...team.g,route:{...team.g.route,model:'changed'}}}},
    {members:{...seats,b:{...seats.b,route:{...seats.b.route,model:'changed'}}}}
  ])await denied(project('start',{...options,...bad}))
  assert.equal((await status()).state,'idle')
  counts(0)
})

await scenario('DSH plan, pause in flight, cross-review, new repair and explicit final acceptance',async({
  project,options,counts,delivered,start,reply,receive,state,status,bridge,seats
})=>{
  const {id}=await start()
  await denied(bridge.dispatch({op:'tasks',action:'assign',...seats.a,grant:seats.a.id,
    task_id:randomUUID(),task:'outside project',project:{id}},desk))
  await denied(bridge.dispatch({op:'tasks',action:'authorize',...seats.a,grant:seats.a.id,
    from:'dsh',source:seats.lead.id},desk))
  const targets={dsh:seats.a.id,dsh2:seats.b.id}
  const meeting={op:'meeting',action:'start',owner:'fixture',topic:'Reserved seat test',
    seats:Object.keys(targets),targets,grants:targets,chair:'human',rounds:1}
  await denied(bridge.dispatch(meeting,desk))
  await denied(project('start',options))
  await denied(project('stop',{id:randomUUID()}))
  await denied(project('stop',{id},'Codex'))
  await denied(project('accept',{id,revision:(await status()).revision}))
  await reply('lead',plan('a','b'))
  const first=await receive('a')
  assert(first.text.includes('Implement item 1'))
  assert.equal((await good(project('pause',{id}))).state,'paused')
  first.reply('First draft')
  await turn()
  assert.equal((await status()).state,'paused')
  assert.equal(delivered.length,2)
  await good(project('resume',{id}))
  assert((await reply('b',review('rework','Missing case 987'))).includes('First draft'))
  assert((await reply('a','Repaired implementation')).includes('Missing case 987'))
  assert((await reply('b',review())).includes('Repaired implementation'))
  assert((await reply('b','Second component')).includes('Implement item 2'))
  assert((await reply('a',review())).includes('Second component'))
  await reply('lead','Final report')
  const final=await state('review')
  assert.equal(final.items.length,2)
  assert.deepEqual(final.items.map(x=>x.reviewer),['b','a'],'legacy plans retain the other member as reviewer')
  assert.equal(final.items[0].report,'Repaired implementation')
  assert.equal(final.items[1].report,'Second component')
  assert.equal(final.summary,'Final report')
  assert.equal(new Set(final.events.map(e=>e.task_id).filter(Boolean)).size,8)
  await denied(project('accept',{id,revision:final.revision-1}))
  assert.equal((await good(project('accept',{id,revision:final.revision}))).state,'accepted')
  counts(8)
  // Same meeting must be allowed after acceptance. No real participant is contacted.
  bridge.meeting.ask=async()=>'fixture reply'
  await good(bridge.dispatch(meeting,desk))
  await bridge.meeting.current.finished
  assert.equal(bridge.meeting.current.state,'completed')
})

await scenario('Eight windows reserve every seat and keep the designated owner and reviewer through repair',async({
  team,bridge,project,options,reply,state,counts,delivered
})=>{
  // Send a shuffled member object. Role keys, not JSON field order, determine identity.
  const members=Object.fromEntries(Object.entries(team).reverse())
  const {id}=await good(project('startGroup',{...options,members,limit:4}))
  const checkReserved=value=>{
    for(const {side,id} of Object.values(team))assert.equal(bridge.projects.reserved(side,id),value)
  }
  checkReserved(true)
  await good(project('pause',{id}))
  checkReserved(true)
  await denied(bridge.dispatch({op:'tasks',action:'assign',...team.g,grant:team.g.id,
    task_id:randomUUID(),task:'unrelated work'},desk))
  const targets={dsh:team.d.id,dsh2:team.f.id}
  const meeting={op:'meeting',action:'start',owner:'fixture',topic:'Reserved extra members',
    seats:Object.keys(targets),targets,grants:targets,chair:'human',rounds:1}
  await denied(bridge.dispatch(meeting,desk))
  await good(project('resume',{id}))
  const pairs=[['g','d'],['b','f'],['e','a'],['c','g']]
  await reply('lead',assigned(...pairs))
  assert((await reply('g','First version')).includes('Verify fixture 1'))
  assert((await reply('d',review('rework','Cover sample 42'))).includes('First version'))
  assert((await reply('g','Sample 42 passed')).includes('Cover sample 42'))
  assert((await reply('d',review())).includes('Sample 42 passed'))
  for(const [i,[owner,reviewer]] of pairs.entries()){
    if(i===0)continue
    const report='Checked sample '+(i+1)
    assert((await reply(owner,report)).includes('Verify fixture '+(i+1)))
    assert((await reply(reviewer,review())).includes(report))
  }
  checkReserved(true)
  await reply('lead','All four components verified')
  const final=await state('review')
  assert.equal(Object.keys(final.members).length,8)
  for(const [role,member] of Object.entries(team))assert.equal(final.members[role].id,member.id)
  assert.deepEqual(final.items.map(item=>[item.owner,item.reviewer]),pairs)
  assert.deepEqual(final.items.map(item=>item.attempt),[2,1,1,1])
  assert.equal(new Set(delivered.map(m=>m.sessionId)).size,8)
  assert.equal(new Set(final.events.map(e=>e.task_id).filter(Boolean)).size,12)
  await good(project('accept',{id,revision:final.revision}))
  checkReserved(false)
  counts(12)
  bridge.meeting.ask=async()=>'fixture reply'
  await good(bridge.dispatch(meeting,desk))
  await bridge.meeting.current.finished
  assert.equal(bridge.meeting.current.state,'completed')
})

for(const [name,invalid] of [
  ['missing explicit reviewer',['a']],
  ['self-review',['c','c']],
  ['unselected executor',['d','b']],
  ['unselected reviewer',['b','d']],
  ['coordinator as reviewer',['a','lead']]
]){
  await scenario('Expanded roster rejects '+name+' before dispatching even the first valid item',async({
    start,seats,team,reply,state,counts,delivered,bridge
  })=>{
    await start({members:{...seats,c:team.c}})
    await reply('lead',assigned(['c','b'],invalid))
    await state('blocked')
    assert.equal(delivered.length,1)
    assert.equal(bridge.projects.reserved(team.c.side,team.c.id),false)
    counts(1)
  })
}

await scenario('Codex coordinator: project-bound wake, claim, receipt, rearm and release',async({
  start,seats,codex,arm,claim,reply,state,counts
})=>{
  const {id}=await start({members:{...seats,lead:codex}})
  await state('waiting')
  counts(0)
  await denied(arm(codex,randomUUID()))
  await denied(arm(codex,undefined))
  await denied(arm(codex,id,{scope:'both'}))
  await denied(arm(codex,id,{expected:randomUUID()}))
  await denied(arm(codex,id,{development_scope:'not allowed'}))
  const submit=await claim(codex,id,arm(codex,id))
  const done=await submit(plan('a'))
  assert.equal(done.continue_project,true)
  const standby=arm(codex,id)
  await reply('a','Implemented')
  await reply('b',review())
  const summarize=await claim(codex,id,standby)
  const summary=await summarize('Coordinator report')
  assert.equal(summary.continue_project,false)
  assert.equal((await state('review')).summary,'Coordinator report')
  assert.equal((await good(arm(codex,id))).next,'stop')
  counts(4)
})

const development_scope='Only fixture/src\r\nTest with node --test'
await scenario('Codex member without development permission can only use the text review route',async({
  project,options,start,seats,codex,arm,remote,reply,state,counts
})=>{
  const members={...seats,a:codex}
  await denied(project('startParallel',{...options,parallel:2,members}))
  await denied(arm(codex,undefined,{development_scope}))
  const {id}=await start({members})
  await denied(arm(codex,id,{development_scope}))
  const pending=arm(codex,id)
  await reply('lead',plan('b'))
  await reply('b','Evidence')
  const {task_id}=await good(pending)
  const worker=(action,extra={})=>remote(codex,{op:'worker',task_id,action,...extra})
  await denied(worker('claim',{developer:true,project_id:id}))
  const claimed=await good(worker('claim'))
  assert.equal(claimed.next,'review')
  assert(claimed.task.includes('Evidence'))
  assert(!Object.hasOwn(claimed,'development_scope'))
  await denied(worker('status',{developer:true,project_id:id,ticket:claimed.ticket}))
  assert((await good(worker('complete',{ticket:claimed.ticket,message:review()}))).delivered)
  await reply('lead','Done')
  await state('review')
  counts(4)
})

await scenario('A Codex reviewer assigned a later implementation blocks the whole plan before delivery',async({
  start,seats,codex,arm,reply,state,counts,delivered
})=>{
  const {id}=await start({members:{...seats,a:codex}})
  const pending=arm(codex,id)
  await reply('lead',plan('b','a'))
  assert((await state('blocked')).note.includes('仅文字复核'))
  assert.equal((await good(pending)).next,'stop')
  assert.equal(delivered.length,1)
  counts(1)
})

await scenario('Codex developer: exact project, original thread and scope, rework and text-only peer review',async({
  start,seats,codex,grok,arm,remote,reply,state,counts,options,bridge
})=>{
  const {id,members}=await start({members:{...seats,a:{...codex,development_scope}}})
  assert.equal(members.a.development_scope,development_scope)
  for(const bad of [{},{development_scope:null},{development_scope:'different'},
    {development_scope:development_scope.replace('\r\n','\n')},{development_scope,scope:'both'},
    {development_scope,expected:randomUUID()},{development_scope,project_id:randomUUID()}])await denied(arm(codex,id,bad))
  await denied(arm(grok,id,{development_scope}))
  const prompt=await reply('lead',plan('a','b'))
  assert(prompt.includes(development_scope))
  const seen=new Set()
  const work=async(next,stage,message)=>{
    const event=await good(arm(codex,id,{development_scope}))
    assert.equal(event.project_id,id)
    assert.equal(event.next,'claim')
    assert(!seen.has(event.task_id))
    seen.add(event.task_id)
    const worker=(action,extra={})=>remote(codex,{op:'worker',developer:true,project_id:id,task_id:event.task_id,action,...extra})
    await denied(remote(codex,{op:'worker',task_id:event.task_id,action:'claim'}))
    for(const bad of [{developer:false},{project_id:null},{project_id:randomUUID()},{target:randomUUID()}])await denied(worker('claim',bad))
    const claimed=await good(worker('claim'))
    assert.equal(claimed.next,next)
    assert.equal(claimed.scope,options.scope)
    assert.equal(claimed.development_scope,development_scope)
    assert.equal(claimed.task_id,event.task_id)
    assert.equal(claimed.project_id,id)
    assert(claimed.task.includes(stage))
    if(next==='execute')assert(claimed.task.includes(development_scope))
    else assert(claimed.task.includes('开发授权不适用于复核'))
    await denied(worker('claim'))
    const receipt={ticket:claimed.ticket,message}
    await denied(worker('status',{ticket:randomUUID()}))
    await denied(worker('status',{...receipt,project_id:randomUUID()}))
    await denied(remote(codex,{op:'worker',task_id:event.task_id,action:'complete',...receipt}))
    assert.equal((await good(worker('status',{ticket:claimed.ticket}))).next,'continue')
    const ack=await good(worker('complete',receipt))
    assert.equal(ack.project_id,id)
    assert(ack.delivered&&ack.continue_project)
    await denied(worker('complete',receipt))
  }
  await work('execute','【执行】','First report')
  assert((await reply('b',review('rework','Fixture incomplete'))).includes('First report'))
  await work('execute','【返工】','Repaired')
  assert((await reply('b',review())).includes('Repaired'))
  await reply('b','Peer report')
  await work('review','Peer report',review())
  const last=arm(codex,id,{development_scope})
  await reply('lead','Final summary')
  assert.equal((await good(last)).next,'stop')
  assert.equal((await state('review')).items[0].attempt,2)
  assert.equal(bridge.tasks.busy('codex',codex.id),false)
  counts(8)
})

await scenario('Stopping the project cancels a claimed Codex development task and rejects late delivery',async({
  project,start,seats,codex,arm,remote,reply,state,counts
})=>{
  const {id}=await start({members:{...seats,b:{...codex,development_scope}}})
  const pending=arm(codex,id,{development_scope})
  await reply('lead',plan('b'))
  const {task_id}=await good(pending)
  const worker=(action,extra)=>remote(codex,{op:'worker',action,task_id,developer:true,project_id:id,...extra})
  const {ticket,next}=await good(worker('claim'))
  assert.equal(next,'execute')
  await good(project('stop',{id}))
  assert.equal((await good(worker('status',{ticket}))).next,'cancel')
  const late=await good(worker('complete',{ticket,message:'Late output'}))
  assert(!late.delivered&&!late.continue_project)
  await denied(worker('complete',{ticket,message:'Replay'}))
  assert.equal((await state('stopped')).items[0].report,'')
  counts(2)
})

await scenario('Three Codex windows: parallel work grants stay separate and reviews never authorize execution',async({
  parallel,codexTeam,arm,claim,remote,state,counts
})=>{
  const [lead,first,second]=codexTeam
  const a={...first,development_scope:'Only src/item-1.js with fixture A tests'}
  const b={...second,development_scope:'Only src/item-2.js with fixture B tests'}
  const {id}=await parallel({members:{lead,a,b}})
  await denied(arm(a,id,{development_scope:b.development_scope}))
  const planReply=await claim(lead,id,arm(lead,id))
  await planReply(batches('ab','ba'))
  const summary=arm(lead,id)
  const worker=async(who,other,expected)=>{
    const {task_id}=await good(arm(who,id,{development_scope:who.development_scope}))
    const request=(action,extra={})=>remote(who,{op:'worker',developer:true,project_id:id,task_id,action,...extra})
    await denied(request('claim',{target:other.id}))
    const job=await good(request('claim'))
    assert.equal(job.next,expected)
    assert.equal(job.development_scope,who.development_scope)
    assert(!job.task.includes(other.development_scope))
    const ticket={ticket:job.ticket}
    await denied(request('status',{...ticket,target:other.id}))
    assert.equal((await good(request('status',ticket))).next,'continue')
    return async message=>assert((await good(request('complete',{...ticket,message}))).delivered)
  }
  for(const expected of ['execute','review']){
    const [submitA,submitB]=await Promise.all([worker(a,b,expected),worker(b,a,expected)])
    await submitB(expected==='execute'?'Fixture B':review())
    await submitA(expected==='execute'?'Fixture A':review())
  }
  const summarize=await claim(lead,id,summary)
  await summarize('Reviewed both')
  assert.deepEqual((await state('review')).items.map(x=>x.report),['Fixture A','Fixture B'])
  counts(6)
})

await scenario('Codex, DSH and Grok use project waits, cross-review and stop at final handoff',async({
  start,seats,codex,grok,arm,claim,reply,state,counts,home,bridge
})=>{
  const {id}=await start({members:{...seats,lead:codex,a:grok}})
  const first=arm(grok,id)
  const planReply=await claim(codex,id,arm(codex,id))
  assert.equal((await planReply(plan('a','b'))).continue_project,true)
  const lead=arm(codex,id)
  await first
  const leaked=[]
  const detach=bridge.wake.attach(grok.id,event=>leaked.push(event))
  try{await bridge.tasks.pump(grok.id,true)}finally{detach()}
  assert.deepEqual(leaked,[],'Ordinary monitor must never replay a project task')
  const implement=await claim(grok,id,first)
  assert.equal((await implement('Grok result')).continue_project,true)
  const pending=arm(grok,id)
  assert((await reply('b',review())).includes('Grok result'))
  await reply('b','DSH result')
  const verify=await claim(grok,id,pending)
  const result=await verify(review())
  const closing=result.continue_project&&arm(grok,id)
  const summarize=await claim(codex,id,lead)
  await summarize('All reviewed')
  await state('review')
  if(closing)assert.equal((await good(closing)).next,'stop')
  counts(6)
  const files=readdirSync(join(home,'tasks'))
  assert.equal(files.length,2)
  for(const file of files)assert.equal(JSON.parse(readFileSync(join(home,'tasks',file),'utf8')).status,'done')
})

await scenario('A fourth window can join as Grok under a Codex coordinator and exchange work with both DSH members',async({
  start,seats,codex,grok,arm,claim,reply,state,counts
})=>{
  const {id}=await start({members:{...seats,lead:codex,c:grok}})
  const submit=await claim(codex,id,arm(codex,id))
  await submit(assigned(['a','c'],['c','b']))
  const lead=arm(codex,id)
  await reply('a','Fixture prepared')
  const verify=await claim(grok,id,arm(grok,id))
  assert.equal((await verify(review())).continue_project,true)
  const implement=await claim(grok,id,arm(grok,id))
  assert.equal((await implement('Grok fixture complete')).continue_project,true)
  const closing=arm(grok,id)
  assert((await reply('b',review())).includes('Grok fixture complete'))
  const summarize=await claim(codex,id,lead)
  await summarize('Team verified')
  const final=await state('review')
  assert.deepEqual(final.items.map(i=>i.reviewer),['c','b'])
  assert.equal(final.events.filter(e=>e.text.includes('已交工作台，等待小格确认')).length,2)
  assert.equal(final.events.filter(e=>e.text.includes('小格已确认，已通知 Grok 领取')).length,2)
  assert.equal(final.events.filter(e=>e.text.includes('Grok 已领取，等待回报')).length,2)
  assert.equal((await good(closing)).next,'stop')
  counts(6)
})

for(const [name,response,blocked] of [
  ['Explicit inbox block',{status:'blocked',needs_zhang:false},true],
  ['Approval required on an open inbox item',{status:'open',needs_zhang:true},true],
  ['Long inbox reason',{status:'blocked',block_reason:'需另行核对权限'+'。'.repeat(720)},true],
  ['Unrecognized inbox status',{status:'pending',needs_zhang:false},false],
  ['Malformed external reference',{status:'blocked',id:'invalid-ref'},true]
]){
  await scenario(name+' preserves the first review failure after withdrawal without claiming or retrying',async({
    bridge,seats,grok,start,arm,reply,state,wait,project,delivered
  })=>{
    const external='t202501010000001abc'
    const reason='需另行核对权限'
    let submits=0,release
    const receipt=new Promise(resolve=>{release=resolve})
    bridge.tasks.inbox.submit=()=>{submits++;return receipt}
    const {id}=await start({members:{...seats,c:grok}})
    const pending=arm(grok,id)
    await reply('lead',assigned(['b','c'],['a','c']))
    await reply('b','Evidence from the original developer')
    const before=await wait(s=>s.note.includes('已交工作台，等待小格确认'))
    const ref=before.events.at(-1).task_id
    assert.ok(ref)
    assert.match(before.note,/第 1 项 · 交叉复核 · 窗口 C/)
    release({id:external,block_reason:reason,code:'private-fixture-code',...response})
    const halted=await state('blocked')
    assert.equal((await good(pending)).next,'stop')
    assert.equal(halted.note.includes('小格已拦截，未通知 Grok，任务未领取。'),blocked)
    assert.equal(halted.note.includes(reason),blocked)
    assert.equal(halted.note.includes('小格回执状态未确认'),!blocked)
    assert.equal(halted.note.includes(external),!response.id)
    assert.match(halted.note,/请核对原单和停线条款，勿重复派单/)
    assert.doesNotMatch(halted.note,/invalid-ref|private-fixture-code/)
    assert.equal(halted.items[0].report,'Evidence from the original developer')
    assert.equal(halted.items[0].review,'')
    assert.equal(halted.items[1].state,'待执行')
    const stopped=await good(project('stop',{id}))
    assert.equal(stopped.state,'stopped')
    assert.equal(stopped.note,halted.note+'\n'+stopped.events.at(-1).text)
    assert.match(stopped.note,/已撤销本项目授权/)
    assert.equal(stopped.events.length,halted.events.length+1)
    assert.equal(stopped.events.filter(e=>e.text.includes('核对原单和停线条款')).length,1)
    assert.ok(!stopped.events.some(e=>e.text.includes('已通知 Grok 领取')))
    assert.ok(!stopped.events.some(e=>e.text.includes('Grok 已领取')))
    assert.equal(bridge.ledger.db.prepare('SELECT count(*) n FROM claims WHERE id=?').get(ref).n,0)
    assert.equal(submits,1)
    assert.equal(delivered.length,2)
  })
}

for(const [name,first,second,expected,retries=0] of [
  ['Invalid coordinator output','No structured plan',null,1],
  ['Plan exceeds approved task count',plan('a','b'),null,1],
  ['Invalid peer decision',plan('a'),'Looks good',3],
  ['Peer explicitly blocked despite available retries',plan('a'),review('blocked','Permission required'),3,1],
  ['No remaining repair allowance',plan('a'),review('rework'),3]
]){
  await scenario(name+' stops without automatic escalation',async({start,reply,state,project,counts})=>{
    const {id}=await start({limit:1,retries})
    await reply('lead',first)
    if(second){await reply('a','Worker report');await reply('b',second)}
    const stopped=await state('blocked')
    await denied(project('accept',{id,revision:stopped.revision}))
    await denied(project('resume',{id}))
    assert.equal((await good(project('stop',{id}))).state,'stopped')
    counts(expected)
  })
}

await scenario('Implementation blocked by permissions never reaches review',async({
  start,reply,state,counts
})=>{
  await start()
  await reply('lead',plan('a'))
  await reply('a','【阻塞】需要原窗口核验权限')
  await state('blocked')
  counts(2)
})

await scenario('One allowed repair does not silently authorize a second repair',async({
  start,reply,state,counts
})=>{
  await start({retries:1})
  await reply('lead',plan('b','a'))
  await reply('b','Attempt 1')
  await reply('a',review('rework','Missing evidence 1'))
  assert((await reply('b','Attempt 2')).includes('Missing evidence 1'))
  await reply('a',review('rework','Missing evidence 2'))
  const final=await state('blocked')
  assert.equal(final.items[0].attempt,2)
  assert.equal(final.items[1].attempt,0)
  assert.equal(final.summary,'')
  counts(5)
})

// Recovery uses the observed revision and only the original task number.
// The plan, target and granted scope are never reconstructed by the caller.
const recovery=(s,index,extra=1)=>({id:s.id,revision:s.revision,index,extra,confirmed:true})
const advance=(s,index)=>({id:s.id,revision:s.revision,index,confirmed:true,confirmIndependent:true})
const linked=(...rows)=>JSON.stringify({items:rows.map(([owner,reviewer,dependsOn,batch],i)=>({
  title:'Linked '+(i+1),task:'Evidence for item '+(i+1),owner,reviewer,dependsOn,
  paths:batch?['tests/item-'+(i+1)+'.js']:[],...(batch&&{batch})
}))})

await scenario('Only the desktop can opt into dependency-aware work within the approved capacity',async({
  options,project,status,counts
})=>{
  assert.equal((await good(project('options'))).supportsRecovery,true)
  const config={...options,parallel:1,independent:true}
  for(const actor of ['Codex','Grok','DSH 助手','DSH'])await denied(project('startIndependent',config,actor))
  for(const bad of [{confirmed:false},{independent:false},{parallel:0},{parallel:1.5},{parallel:3},{parallel:2,limit:1}]){
    await denied(project('startIndependent',{...config,...bad}))
  }
  assert.equal((await status()).state,'idle')
  counts(0)
})

await scenario('Exhausted repair requires a fresh desktop grant and racing requests can dispatch only once',async({
  start,project,reply,receive,state,status,counts,delivered
})=>{
  await start({retries:1})
  await reply('lead',plan('a','b','a'))
  await reply('a','Retain already approved evidence')
  await reply('b',review())
  await reply('b','Original evidence')
  await reply('a',review('rework','Missing check one'))
  await reply('b','Second attempt')
  await reply('a',review('rework','Missing check two'))
  const halted=await state('blocked')
  assert.deepEqual(halted.items.map(x=>x.state),['复核通过','未通过','待执行'])
  assert.deepEqual(halted.recovery.retry,[2])
  const request={...recovery(halted,2),note:'Retain all existing limits and fix the second check'}
  for(const actor of ['Codex','Grok','DSH','DSH 助手'])await denied(project('recover',request,actor))
  for(const bad of [
    {id:randomUUID()},{revision:halted.revision-1},{revision:undefined},{confirmed:false},
    {index:1},{index:3},{index:0},{index:'2'},{extra:0},{extra:-1},{extra:4},{extra:1.5},
    {extra:'1'},{note:'x'.repeat(501)},{owner:'a'},{scope:'extended'},{members:halted.members},{leadAuto:true}
  ])await denied(project('recover',{...request,...bad}))
  assert.equal((await status()).revision,halted.revision)
  counts(7)
  const results=await Promise.all([project('recover',request),project('recover',request)])
  assert.deepEqual(results.map(r=>r.ok).sort(),[false,true])
  const repair=await receive('b')
  assert.ok(repair.text.includes('Missing check two')&&repair.text.includes(request.note))
  assert.ok(repair.text.includes('Implement item 2'))
  await denied(project('recover',request))
  counts(8)
  repair.reply('Third attempt')
  assert.ok((await reply('a',review())).includes('Third attempt'))
  assert.ok((await reply('a','Last output')).includes('Implement item 3'))
  await reply('b',review())
  const summary=await reply('lead','Completed once')
  assert.ok(summary.includes('Retain already approved evidence')&&summary.includes('Third attempt'))
  const final=await state('review')
  assert.deepEqual(final.items.map(x=>x.attempt),[1,3,1])
  assert.deepEqual(final.items[0],halted.items[0])
  const item=final.items[1]
  assert.equal(item.extraRetries,1)
  assert.equal(item.report,'Third attempt')
  assert.ok(item.history.some(x=>x.attempt===2&&x.report==='Second attempt'&&x.review==='Missing check two'))
  await denied(project('recover',request))
  assert.equal(delivered.length,12)
  counts(12)
})

await scenario('Additional attempts are cumulative on the selected item and never fund another item',async({
  start,project,reply,state,counts
})=>{
  await start({retries:0})
  await reply('lead',plan('a','b'))
  for(let n=1;n<=4;n++){
    await reply('a','Draft '+n)
    await reply('b',n===4?review():review('rework','Needs another repair '+n))
    if(n===1||n===3){
      const held=await state('blocked')
      assert.equal(held.items[0].attempt,n)
      assert.equal(held.items[0].extraRetries??0,n-1)
      await good(project('recover',recovery(held,1,n===1?2:1)))
    }
  }
  await reply('b','Other draft')
  await reply('a',review('rework','Other item requires its own budget'))
  const last=await state('blocked')
  assert.equal(last.retries,0)
  assert.deepEqual(last.items.map(x=>x.attempt),[4,1])
  assert.deepEqual(last.items.map(x=>x.extraRetries??0),[3,0])
  assert.deepEqual(last.recovery.retry,[2])
  await denied(project('recover',recovery(last,2,0)))
  counts(11)
})

await scenario('Legacy manual advance requires independent confirmation, processes one item and keeps prior passes',async({
  start,project,reply,state,status,counts
})=>{
  await start({limit:4,retries:1})
  await reply('lead',plan('b','a','b','a'))
  await reply('b','Insufficient evidence')
  await reply('a',review('blocked','Source reference missing'))
  const held=await state('blocked')
  assert.equal(held.items[0].state,'未通过')
  assert.ok(held.recovery.advance.includes(3))
  const request=advance(held,3)
  await denied(project('advance',request,'Codex'))
  for(const bad of [{index:1},{revision:held.revision-1},{confirmed:false},{confirmIndependent:false},{extra:1}]){
    await denied(project('advance',{...request,...bad}))
  }
  const results=await Promise.all([project('advance',request),project('advance',request)])
  assert.deepEqual(results.map(r=>r.ok).sort(),[false,true])
  assert.ok((await reply('b','Independent proof')).includes('Implement item 3'))
  await reply('a',review())
  const next=await state('blocked')
  assert.deepEqual(next.items.map(x=>x.attempt),[1,0,1,0])
  assert.equal(next.summary,'')
  assert.deepEqual(next.recovery.retry,[1])
  assert.ok(!next.recovery.advance.includes(3))
  await denied(project('advance',request))
  await denied(project('advance',advance(next,3)))
  await denied(project('recover',recovery(held,1,0)))
  assert.equal((await status()).revision,next.revision)
  counts(5)
  // A user may spend a remaining repair without granting an extra one.
  await good(project('recover',recovery(next,1,0)))
  assert.ok((await reply('b','Updated source')).includes('Source reference missing'))
  await reply('a',review())
  for(const index of [2,4]){
    assert.ok((await reply('a','Complete '+index)).includes('Implement item '+index))
    await reply('b',review())
  }
  const summary=await reply('lead','Done')
  assert.ok(summary.includes('Independent proof'))
  const final=await state('review')
  assert.deepEqual(final.items.map(x=>x.attempt),[2,1,1,1])
  assert.equal(final.items[0].extraRetries??0,0)
  assert.deepEqual(final.items[2],next.items[2])
  counts(12)
})

await scenario('Stop and revoke invalidates both actions even using the final revision',async({
  start,project,reply,state,counts
})=>{
  const {id}=await start({retries:0})
  await reply('lead',plan('b','a'))
  await reply('b','Draft')
  await reply('a',review('rework','Missing evidence'))
  const held=await state('blocked')
  assert.deepEqual(held.recovery.retry,[1])
  const stopped=await good(project('stop',{id}))
  for(const snapshot of [held,stopped]){
    await denied(project('recover',recovery(snapshot,1)))
    await denied(project('advance',advance(snapshot,2)))
  }
  counts(3)
})

await scenario('An independent chain keeps dependent descendants parked until their own prerequisites pass',async({
  options,project,reply,state,counts
})=>{
  await good(project('startIndependent',{...options,independent:true,limit:5,retries:0,parallel:1}))
  const prompt=await reply('lead',linked(['a','b',[]],['b','a',[1]],['a','b',[2]],['b','a',[3]],['a','b',[1]]))
  assert.ok(prompt.includes('dependsOn'))
  await reply('a','Accepted root')
  await reply('b',review())
  await reply('b','Missing reference')
  await reply('a',review('rework','Provide a reference'))
  assert.ok((await reply('a','Unrelated branch')).includes('Evidence for item 5'))
  await reply('b',review())
  const halted=await state('blocked')
  assert.equal(halted.items[1].state,'已挂起')
  assert.deepEqual(halted.items.map(x=>x.attempt),[1,1,0,0,1])
  assert.deepEqual(halted.recovery.retry,[2])
  assert.equal(halted.summary,'')
  for(const n of [3,4]){
    assert.ok(!halted.recovery.advance.includes(n))
    await denied(project('advance',advance(halted,n)))
    await denied(project('recover',recovery(halted,n)))
  }
  counts(7)
  await good(project('recover',recovery(halted,2)))
  for(const [index,owner,reviewer] of [[2,'b','a'],[3,'a','b'],[4,'b','a']]){
    assert.ok((await reply(owner,'Now complete '+index)).includes('Evidence for item '+index))
    await reply(reviewer,review())
  }
  const summary=await reply('lead','All branches reconciled')
  assert.ok(summary.includes('Accepted root')&&summary.includes('Unrelated branch'))
  const done=await state('review')
  assert.deepEqual(done.items.map(x=>x.attempt),[1,2,1,1,1])
  assert.ok(done.items.every(x=>x.state==='复核通过'))
  counts(14)
})

await scenario('A held review in a parallel batch does not cancel its sibling or release a blocked dependency',async({
  options,project,team,reply,state,simultaneous,delivered,counts
})=>{
  await good(project('startIndependent',{...options,independent:true,members:team,limit:4,parallel:2}))
  await reply('lead',linked(['a','c',[],1],['b','d',[],1],['a','c',[1],2],['b','d',[2],2]))
  const writes=await simultaneous('ab')
  writes.a.reply('Draft A')
  writes.b.reply('Draft B')
  const reviews=await simultaneous('cd')
  reviews.c.reply(review('blocked','Item 1 needs a source'))
  await turn()
  assert.equal(delivered.length,5,'wait for peer evidence before choosing the next batch')
  reviews.d.reply(review())
  assert.ok((await reply('b','Sibling output')).includes('Evidence for item 4'))
  await reply('d',review())
  const held=await state('blocked')
  assert.equal(held.items[0].state,'已挂起')
  assert.deepEqual(held.items.map(x=>x.attempt),[1,1,0,1])
  assert.deepEqual(held.recovery.retry,[1])
  assert.deepEqual(held.active,[])
  counts(7)
  await good(project('recover',recovery(held,1,0)))
  assert.ok((await reply('a','Updated A')).includes('Item 1 needs a source'))
  await reply('c',review())
  assert.ok((await reply('a','Released output')).includes('Evidence for item 3'))
  await reply('c',review())
  await reply('lead','All verified')
  const result=await state('review')
  assert.deepEqual(result.items.map(x=>x.attempt),[2,1,1,1])
  counts(12)
})

await scenario('Normal mode collects an already-sent peer review before blocking and never repeats that sibling',async({
  parallel,team,project,reply,simultaneous,status,state,counts
})=>{
  await parallel({members:team})
  await reply('lead',batches('ac','bd',['a','c',2,['SRC/Item-1.js']]))
  const writes=await simultaneous('ab')
  writes.a.reply('Incomplete A')
  writes.b.reply('Complete B')
  const peers=await simultaneous('cd')
  peers.c.reply(review('blocked','No proof for A'))
  await turn()
  const pending=await status()
  await denied(project('recover',recovery(pending,1)))
  peers.d.reply(review('pass','B accepted'))
  const held=await state('blocked')
  assert.deepEqual(held.items.map(x=>x.state),['未通过','复核通过','待执行'])
  assert.equal(held.items[1].review,'B accepted')
  // Legacy declarations still expose a known file overlap across batches.
  assert.ok(!held.recovery.advance.includes(3))
  await denied(project('advance',advance(held,3)))
  counts(5)
  await good(project('recover',recovery(held,1,0)))
  await reply('a','Fixed A')
  await reply('c',review())
  assert.ok((await reply('a','Third output')).includes('Build fixture 3'))
  await reply('c',review())
  await reply('lead','All three checked')
  const result=await state('review')
  assert.deepEqual(result.items.map(x=>x.attempt),[2,1,1])
  assert.deepEqual(result.items[1],held.items[1])
  counts(10)
})

await scenario('With two held branches, recovery repairs only the selected item and releases its own descendants',async({
  options,project,reply,state,counts
})=>{
  await good(project('startIndependent',{...options,limit:4,independent:true,parallel:1}))
  await reply('lead',linked(['a','b',[]],['b','a',[]],['a','b',[1]],['b','a',[2]]))
  await reply('a','Draft one')
  await reply('b',review('blocked','No evidence one'))
  await reply('b','Draft two')
  await reply('a',review('blocked','No evidence two'))
  const first=await state('blocked')
  assert.deepEqual(first.recovery.retry,[1,2])
  await good(project('recover',recovery(first,2,0)))
  assert.ok((await reply('b','Fixed two')).includes('No evidence two'))
  await reply('a',review())
  assert.ok((await reply('b','Branch two')).includes('Evidence for item 4'))
  await reply('a',review())
  const second=await state('blocked')
  assert.deepEqual(second.items.map(x=>x.attempt),[1,2,0,1])
  assert.deepEqual(second.recovery.retry,[1])
  assert.equal(second.summary,'')
  await denied(project('accept',{id:second.id,revision:second.revision}))
  await good(project('recover',recovery(second,1,0)))
  assert.ok((await reply('a','Fixed one')).includes('No evidence one'))
  await reply('b',review())
  assert.ok((await reply('a','Branch one')).includes('Evidence for item 3'))
  await reply('b',review())
  await reply('lead','Both fixed')
  const done=await state('review')
  assert.deepEqual(done.items.map(x=>x.attempt),[2,2,1,1])
  counts(14)
})

for(const [name,response,reason] of [
  ['explicit safety stop','【阻塞】Scope withdrawn'],
  ['safety stop in a structured reply',review('blocked','【阻塞】Approval missing')],
  ['invalid receipt','Unrecognized decision'],
  ['failed review transport',review(),'error']
]){
  await scenario('Independent scheduling cannot bypass '+name,async({options,project,reply,state,counts})=>{
    await good(project('startIndependent',{...options,independent:true,parallel:1}))
    await reply('lead',linked(['a','b',[]],['b','a',[]]))
    await reply('a','Draft')
    await reply('b',response,reason)
    const halted=await state('blocked')
    assert.equal(halted.items[1].attempt,0)
    assert.equal(halted.summary,'')
    await denied(project('recover',recovery(halted,1)))
    await denied(project('advance',advance(halted,2)))
    counts(3)
  })
}

await scenario('An unconfirmed receipt on another branch disables recovery of a previously held item',async({
  project,options,reply,state,counts
})=>{
  await good(project('startIndependent',{...options,independent:true,parallel:1}))
  await reply('lead',linked(['a','b',[]],['b','a',[]],['a','b',[]]))
  await reply('a','Incomplete evidence')
  await reply('b',review('blocked','Missing report'))
  await reply('b','Unconfirmed response','error')
  const halted=await state('blocked')
  assert.equal(halted.items[0].state,'已挂起')
  assert.equal(halted.items[2].attempt,0)
  assert.deepEqual(halted.recovery?.retry??[],[])
  assert.deepEqual(halted.recovery?.advance??[],[])
  await denied(project('recover',recovery(halted,1)))
  await denied(project('advance',advance(halted,3)))
  counts(4)
})

await scenario('A recovered Codex owner must rejoin the correct project with the original scope and a fresh receipt',async({
  options,project,start,seats,codex,arm,remote,reply,state,counts,bridge
})=>{
  const {id}=await start({retries:0,members:{...seats,a:{...codex,development_scope}}})
  await reply('lead',plan('a'))
  const worker=(event,action,extra={})=>remote(codex,{op:'worker',action,developer:true,
    project_id:event.project_id,task_id:event.task_id,...extra})
  const first=await good(arm(codex,id,{development_scope}))
  const draft=await good(worker(first,'claim'))
  await good(worker(first,'complete',{ticket:draft.ticket,message:'Unconfirmed change'}))
  const idle=arm(codex,id,{development_scope})
  await reply('b',review('rework','Repeat fixture check'))
  const held=await state('blocked')
  assert.equal((await good(idle)).next,'stop')
  const fresh=await good(project('recover',recovery(held,1)))
  assert.equal(fresh.members.a.id,codex.id)
  assert.equal(fresh.members.a.development_scope,development_scope)
  assert.equal(fresh.scope,options.scope)
  await state('waiting')
  assert.equal(bridge.wake.pending.size,0)
  counts(3)
  await denied(arm(codex,fresh.id,{development_scope:'a different scope'}))
  const second=await good(arm(codex,fresh.id,{development_scope}))
  assert.equal(second.next,'claim')
  assert.equal(second.project_id,fresh.id)
  assert.notEqual(first.task_id,second.task_id)
  const task=await good(worker(second,'claim'))
  assert.equal(task.next,'execute')
  assert.equal(task.development_scope,development_scope)
  assert.equal(task.scope,options.scope)
  assert.ok(task.task.includes('Repeat fixture check'))
  await denied(worker(second,'complete',{ticket:draft.ticket,message:'Wrong receipt'}))
  await denied(worker(first,'complete',{ticket:draft.ticket,message:'Replayed receipt'}))
  await good(worker(second,'complete',{ticket:task.ticket,message:'New evidence'}))
  assert.ok((await reply('b',review())).includes('New evidence'))
  await reply('lead','Original approvals preserved')
  assert.equal((await state('review')).items[0].attempt,2)
  counts(6)
})

await scenario('Stopping a recovered item prevents a late execution result from triggering another review',async({
  project,start,receive,reply,state,status,counts
})=>{
  await start({retries:0})
  await reply('lead',plan('a','b'))
  await reply('a','Initial result')
  await reply('b',review('rework','Verification incomplete'))
  const held=await state('blocked')
  const next=await good(project('recover',recovery(held,1)))
  const attempt=await receive('a')
  await good(project('stop',{id:next.id}))
  attempt.reply('Late result')
  await turn()
  const stopped=await status()
  assert.equal(stopped.state,'stopped')
  assert.notEqual(stopped.items[0].report,'Late result')
  assert.equal(stopped.items[1].attempt,0)
  await denied(project('recover',recovery(stopped,1)))
  counts(4)
})

const managed=(project,options,extra={})=>good(project('startManaged',{...options,parallel:1,leadAuto:true,...extra}))
const decision=(decision,extra,reason)=>JSON.stringify({decision,extra,reason})
const coordinate=(s,index)=>({id:s.id,revision:s.revision,index,confirmed:true})

await scenario('Giving the coordinator a say requires explicit desktop approval',async({
  options,project,status,counts
})=>{
  const request={...options,parallel:1,independent:false,leadAuto:true}
  for(const actor of ['DSH','DSH 助手','Codex','Grok'])await denied(project('startManaged',request,actor))
  for(const bad of [{leadAuto:false},{leadAuto:undefined},{leadAuto:'true'},{independent:true},{confirmed:false}]){
    await denied(project('startManaged',{...request,...bad}))
  }
  assert.equal((await status()).state,'idle')
  counts(0)
})

await scenario('The coordinator spends initial repairs first and grants more only to the original owner and reviewer',async({
  options,project,reply,state,counts
})=>{
  await managed(project,options,{independent:false,retries:1})
  await reply('lead',plan('a','b'))
  await reply('a','Draft number 1')
  await reply('b',review('rework','Evidence gap 1'))
  const first=await reply('lead',decision('rework',0,'Attach the fixture log'))
  for(const text of ['【协调介入】','Draft number 1','Evidence gap 1',options.scope])assert.ok(first.includes(text))
  const repair=await reply('a','Draft number 2')
  assert.ok(repair.includes('Attach the fixture log')&&repair.includes('Evidence gap 1'))
  await reply('b',review('blocked','Evidence gap 2'))
  const second=await reply('lead',decision('add',2,'Record the actual output'))
  for(const text of ['【协调介入】','Draft number 2','Evidence gap 2'])assert.ok(second.includes(text))
  const extra=await reply('a','Accepted evidence')
  assert.ok(extra.includes('Record the actual output')&&extra.includes('Implement item 1'))
  await reply('b',review())
  await reply('b','Second item')
  await reply('a',review())
  await reply('lead','All checked')
  const done=await state('review')
  assert.equal(done.retries,1)
  assert.deepEqual(done.items.map(x=>x.attempt),[3,1])
  assert.deepEqual(done.items.map(x=>x.extraRetries??0),[2,0])
  assert.deepEqual(done.items[0].history,[
    {attempt:1,report:'Draft number 1',review:'Evidence gap 1'},
    {attempt:2,report:'Draft number 2',review:'Evidence gap 2'}
  ])
  assert.deepEqual(done.items[0].coordination,[
    {attempt:1,decision:'rework',extra:0,reason:'Attach the fixture log'},
    {attempt:2,decision:'add',extra:2,reason:'Record the actual output'}
  ])
  counts(12)
})

await scenario('A coordinator hold leaves independent work available and dependencies blocked',async({
  options,project,reply,state,counts
})=>{
  await good(project('startIndependent',{...options,independent:true,leadAuto:true,parallel:1}))
  await reply('lead',linked(['a','b',[]],['b','a',[1]],['a','b',[]]))
  await reply('a','Draft')
  await reply('b',review('blocked','Awaiting fixture evidence'))
  assert.ok((await reply('lead',decision('hold',0,'Need evidence first'))).includes('【协调介入】'))
  assert.ok((await reply('a','Other result')).includes('Evidence for item 3'))
  await reply('b',review())
  const held=await state('blocked')
  assert.deepEqual(held.items.map(x=>x.attempt),[1,0,1])
  assert.equal(held.items[0].state,'已挂起')
  assert.equal(held.items[0].coordination[0].decision,'hold')
  assert.deepEqual(held.recovery.retry,[1])
  assert.equal(held.summary,'')
  await denied(project('coordinate',coordinate(held,2)))
  counts(6)
})

await scenario('Identical reports and reviews prevent a coordinator from authorizing an endless repair cycle',async({
  project,options,reply,state,counts
})=>{
  await managed(project,options,{retries:0})
  await reply('lead',plan('b'))
  for(let i=0;i<2;i++){
    await reply('b','No new output')
    await reply('a',review('rework','Still missing proof'))
    if(i===0)await reply('lead',decision('add',1,'Add evidence'))
  }
  const held=await state('blocked')
  assert.equal(held.items[0].attempt,2)
  assert.equal(held.items[0].coordination.length,1)
  assert.deepEqual(held.recovery.retry,[1])
  assert.equal(held.summary,'')
  counts(6)
})

for(const [name,retries,response] of [
  ['approve its own plan',0,decision('pass',0,'Skip the review')],
  ['change the assigned owner',0,JSON.stringify({decision:'add',extra:1,reason:'Reassign',owner:'b'})],
  ['grant excessive repairs',0,decision('add',4,'Too many attempts')],
  ['rework without a remaining repair',0,decision('rework',0,'Try again')],
  ['add while repairs remain',1,decision('add',1,'Keep a reserve')],
  ['grant repairs in a hold',0,decision('hold',1,'Deferred')]
]){
  await scenario('A coordinator cannot '+name,async({project,options,reply,state,counts})=>{
    await managed(project,options,{retries})
    await reply('lead',plan('a'))
    await reply('a','Initial report')
    await reply('b',review('rework','Need evidence'))
    await reply('lead',response)
    const held=await state('blocked')
    assert.equal(held.items[0].owner,'a')
    assert.equal(held.items[0].reviewer,'b')
    assert.equal(held.items[0].attempt,1)
    assert.equal(held.items[0].extraRetries??0,0)
    assert.equal(held.summary,'')
    counts(4)
  })
}

await scenario('A desktop decision can bring the original coordinator back once for a failed legacy item',async({
  start,project,reply,state,counts
})=>{
  await start({retries:0})
  await reply('lead',plan('a','b'))
  await reply('a','Finished first item')
  await reply('b',review())
  await reply('b','Second draft')
  await reply('a',review('rework','Incomplete second item'))
  const held=await state('blocked')
  const request=coordinate(held,2)
  for(const actor of ['Codex','Grok','DSH 助手'])await denied(project('coordinate',request,actor))
  for(const bad of [{id:randomUUID()},{index:1},{confirmed:false},{revision:held.revision-1},{extra:1},{owner:'a'}]){
    await denied(project('coordinate',{...request,...bad}))
  }
  const results=await Promise.all([project('coordinate',request),project('coordinate',request)])
  assert.deepEqual(results.map(x=>x.ok).sort(),[false,true])
  await denied(project('recover',recovery(held,2)))
  const prompt=await reply('lead',decision('add',1,'Provide the full result'))
  assert.ok(prompt.includes('【协调介入】')&&prompt.includes('Second draft')&&prompt.includes('Incomplete second item'))
  assert.ok((await reply('b','Full output')).includes('Provide the full result'))
  await reply('a',review())
  await reply('lead','Finished both items')
  const final=await state('review')
  assert.equal(final.leadAuto,true)
  assert.deepEqual(final.items[0],held.items[0])
  assert.deepEqual(final.items.map(x=>x.attempt),[1,2])
  await denied(project('coordinate',request))
  counts(9)
})

await scenario('A project-wide stop during review never reaches the coordinator',async({
  options,project,reply,state,counts
})=>{
  await managed(project,options)
  await reply('lead',plan('a','b'))
  await reply('a','Draft')
  await reply('b',review('blocked','【阻塞】Missing approval'))
  const held=await state('blocked')
  assert.equal(held.items[1].attempt,0)
  await denied(project('coordinate',coordinate(held,1)))
  await denied(project('recover',recovery(held,1)))
  counts(3)
})

await scenario('Revocation overrides an outstanding coordinator decision',async({
  options,project,reply,receive,status,counts
})=>{
  const {id}=await managed(project,options,{retries:0})
  await reply('lead',plan('a'))
  await reply('a','Draft')
  await reply('b',review('blocked','No evidence'))
  const pending=await receive('lead')
  assert.ok(pending.text.includes('【协调介入】'))
  await good(project('stop',{id}))
  pending.reply(decision('add',3,'Late approval'))
  await turn()
  const stopped=await status()
  assert.equal(stopped.state,'stopped')
  assert.equal(stopped.items[0].extraRetries??0,0)
  await denied(project('coordinate',coordinate(stopped,1)))
  counts(4)
})

await scenario('A Codex coordinator receives only the text review ticket and re-arms for the summary',async({
  options,project,seats,codex,remote,claim,arm,reply,state,counts
})=>{
  const {id}=await managed(project,options,{members:{...seats,lead:codex}})
  const submit=await claim(codex,id,arm(codex,id))
  assert.equal((await submit(plan('a'))).continue_project,true)
  const pending=arm(codex,id)
  await reply('a','Incomplete draft')
  await reply('b',review('blocked','Missing test run'))
  const event=await good(pending)
  assert.equal(event.project_id,id)
  const worker=(action,fields={})=>remote(codex,{op:'worker',action,task_id:event.task_id,...fields})
  await denied(worker('claim',{developer:true,project_id:id}))
  const check=await good(worker('claim'))
  assert.equal(check.next,'review')
  assert.equal(check.project_id,id)
  assert.ok(!Object.hasOwn(check,'development_scope'))
  for(const text of ['【协调介入】','Missing test run','Incomplete draft'])assert.ok(check.task.includes(text))
  const answer={ticket:check.ticket,message:decision('rework',0,'Attach test output')}
  assert.equal((await good(worker('complete',answer))).continue_project,true)
  await denied(worker('complete',answer))
  const last=arm(codex,id)
  assert.ok((await reply('a','Fixture tests passed')).includes('Attach test output'))
  await reply('b',review())
  const summarize=await claim(codex,id,last)
  assert.equal((await summarize('Recorded')).continue_project,false)
  const final=await state('review')
  assert.equal(final.items[0].attempt,2)
  assert.equal(final.summary,'Recorded')
  counts(7)
})

await scenario('Parallel evidence is coordinated one item at a time without crossing owners or budgets',async({
  options,project,team,simultaneous,reply,receive,delivered,state,counts
})=>{
  await good(project('startIndependent',{...options,independent:true,leadAuto:true,retries:0,members:team,parallel:2}))
  await reply('lead',linked(['a','c',[],1],['b','d',[],1]))
  const writes=await simultaneous('ab')
  writes.a.reply('Fixture A')
  writes.b.reply('Fixture B')
  const peers=await simultaneous('cd')
  peers.d.reply(review('rework','Evidence for B missing'))
  peers.c.reply(review('blocked','Evidence for A missing'))
  const seen=[]
  for(let i=0;i<2;i++){
    const prompt=await receive('lead')
    await turn()
    assert.equal(delivered.length,6+i,'The lead can only have one active decision')
    const key=prompt.text.includes('Fixture A')?'A':'B'
    assert.ok(prompt.text.includes('Fixture '+key)&&prompt.text.includes('Evidence for '+key+' missing'))
    seen.push(key)
    prompt.reply(key==='A'?decision('hold',0,'Wait on A'):decision('add',1,'Fix B only'))
  }
  assert.deepEqual(seen.sort(),['A','B'])
  const retry=await reply('b','New B evidence')
  assert.ok(retry.includes('Fix B only')&&!retry.includes('Wait on A'))
  await reply('d',review())
  const held=await state('blocked')
  assert.deepEqual(held.recovery.retry,[1])
  assert.deepEqual(held.items.map(x=>x.extraRetries??0),[0,1])
  assert.deepEqual(held.items.map(x=>x.attempt),[1,2])
  counts(9)
  await good(project('recover',recovery(held,1)))
  await reply('a','New A evidence')
  await reply('c',review())
  await reply('lead','Fully checked')
  assert.deepEqual((await state('review')).items.map(x=>x.attempt),[2,2])
  counts(12)
})

await scenario('Recovery rechecks the DSH model and a user stop wins during asynchronous revalidation',async({
  start,project,reply,state,counts,bridge,seats,status
})=>{
  const {id}=await start({retries:0})
  await reply('lead',plan('a'))
  await reply('a','Missing evidence')
  await reply('b',review('rework','Provide evidence'))
  const held=await state('blocked')
  const prior=bridge.work.current
  bridge.work.current=async key=>key===seats.a.id?{provider:'offline',model:'other'}:prior(key)
  await denied(project('recover',recovery(held,1)))
  assert.equal((await status()).revision,held.revision)
  let arrived,release
  const entered=new Promise(resolve=>{arrived=resolve})
  const gate=new Promise(resolve=>{release=resolve})
  bridge.work.current=async key=>{
    if(key===seats.a.id){arrived();await gate}
    return prior(key)
  }
  const reopening=project('recover',recovery(held,1))
  await entered
  await good(project('stop',{id}))
  release()
  await denied(reopening)
  assert.equal((await status()).state,'stopped')
  counts(3)
})

await scenario('Failed DSH turn stops the project instead of trusting its answer',async({
  start,reply,state,counts
})=>{
  await start()
  await reply('lead',plan('a'),'error')
  await state('blocked')
  counts(1)
})

await scenario('Withdrawal during DSH work prevents additional dispatch on a late receipt',async({
  start,reply,project,receive,status,counts
})=>{
  const {id}=await start()
  await reply('lead',plan('a'))
  const active=await receive('a')
  await good(project('stop',{id}))
  active.reply('Late answer')
  await turn()
  assert.equal((await status()).state,'stopped')
  counts(2)
})

await scenario('Route change after planning prevents work at the new model',async({
  start,seats,bridge,receive,state,delivered
})=>{
  await start()
  const planning=await receive('lead')
  const previous=bridge.work.current
  bridge.work.current=async id=>id===seats.a.id?{provider:'offline',model:'other'}:previous(id)
  planning.reply(plan('a'))
  await state('blocked')
  assert.equal(delivered.length,1)
})

await scenario('Stopping a project releases an idle Grok worker in the last slot and rejects stale rearm',async({
  start,team,grok,arm,receive,project,counts,bridge
})=>{
  const members={...team,g:grok}
  const {id}=await start({members})
  const active=await receive('lead')
  const unused=arm(grok,id)
  await good(project('stop',{id}))
  assert.equal((await good(unused)).next,'stop')
  assert.equal((await good(arm(grok,id))).next,'stop')
  for(const member of Object.values(members))assert.equal(bridge.projects.reserved(member.side,member.id),false)
  active.reply(assigned(['g','f']))
  await turn()
  counts(1)
})

await scenario('Losing an extra Grok reviewer blocks the project even while a different worker is busy',async({
  start,seats,grok,arm,receive,reply,remote,state,counts,bridge,delivered
})=>{
  const members={...seats,c:grok}
  const {id}=await start({members})
  const waiting=arm(grok,id)
  await reply('lead',assigned(['a','c'],['b','a']))
  const working=await receive('a')
  assert.equal((await good(remote(grok,{op:'mail',action:'disconnect'}))).disconnected,true)
  assert.equal((await good(waiting)).next,'stop')
  working.reply('Late result')
  await turn()
  await state('blocked')
  for(const member of Object.values(members))assert.equal(bridge.projects.reserved(member.side,member.id),false)
  assert.equal(delivered.length,2)
  counts(2)
})

await scenario('Cancellation while DSH is busy stops the pending delivery',async({
  start,bridge,project,delivered,status
})=>{
  let observe
  const seen=new Promise(resolve=>{observe=resolve})
  bridge.ctrl.state=async()=>{observe();return {running:true}}
  const {id}=await start()
  await seen
  await turn()
  await good(project('stop',{id}))
  bridge.ctrl.state=async()=>({running:false})
  bridge.activity.emit()
  await turn()
  assert.equal((await status()).state,'stopped')
  assert.equal(delivered.length,0)
  assert.equal(bridge.ledger.db.prepare('SELECT count(*) n FROM claims').get().n,0)
})

await scenario('Parallel work requires desktop approval, matching start operation and explicit capacity',async({
  options,team,project,status,counts
})=>{
  assert.equal((await good(project('options'))).maxParallel,4)
  const config={...options,members:team,parallel:2,limit:6}
  for(const actor of ['Codex','DSH 助手','Grok','DSH'])await denied(project('startParallel',config,actor))
  await denied(project('startParallel',options))
  for(const bad of [
    {confirmed:false},{parallel:1},{parallel:5},{parallel:2.5},{parallel:'2'},
    {parallel:3,members:options.members},{parallel:3,limit:2}
  ])await denied(project('startParallel',{...config,...bad}))
  await denied(project('start',{...options,parallel:2}))
  await denied(project('startGroup',config))
  assert.equal((await status()).state,'idle')
  counts(0)
  const ordered=await good(project('startGroup',{...config,parallel:1}))
  assert.equal(ordered.parallel,1)
  await good(project('stop',{id:ordered.id}))
})

for(const [name,invalid] of [
  ['missing batch and path information',assigned('ab','ba')],
  ['more operations than approved',batches('ab','ba','ca')],
  ['one writer assigned twice',batches('ab','ac')],
  ['overlapping paths in a later batch',batches('ab',['b','c',2,['src/lib']],['c','a',2,['SRC/lib/ui.js']])],
  ['indeterminate write scope in a shared batch',batches('ab',['b','a',1,[]])]
]){
  await scenario('Reject entire parallel plan before dispatch for '+name,async({parallel,team,reply,state,counts})=>{
    await parallel({members:team})
    await reply('lead',invalid)
    await state('blocked')
    counts(1)
  })
}

await scenario('Four simultaneous writers and four reviewers keep the right evidence despite reversed replies',async({
  parallel,team,reply,simultaneous,state,status,counts,delivered
})=>{
  await parallel({members:team,parallel:4,limit:4})
  await reply('lead',batches('ad','bc','cb','da'))
  const writers=await simultaneous('abcd')
  const active=async(kind,roles)=>{
    const s=await status()
    assert.equal(s.parallel,4)
    assert.equal(s.batch,1)
    assert.equal(s.active.length,4)
    assert.deepEqual(s.active.map(x=>x.index).sort(),[1,2,3,4])
    assert.equal(new Set(s.active.map(x=>x.task_id)).size,4)
    for(const row of s.active){
      assert.equal(row.role,roles[row.index-1])
      assert.equal(row.kind,kind)
      assert.equal(row.waiting,false)
      assert.ok(row.task_id)
    }
    return s.active.map(x=>x.task_id)
  }
  const writerIds=await active('implement','abcd')
  for(const role of 'dcb')writers[role].reply('Result from '+role)
  await turn()
  assert.equal(delivered.length,5,'no review before the final implementation')
  writers.a.reply('Result from a')
  const reviews=await simultaneous('dcba')
  const reviewIds=await active('review','dcba')
  assert.equal(new Set([...writerIds,...reviewIds]).size,8)
  for(const [i,role] of [...'abcd'].entries()){
    const owner='dcba'[i]
    assert.ok(reviews[role].text.includes('Result from '+owner))
    for(const prompt of [writers[owner].text,reviews[role].text]){
      assert.ok(prompt.includes('src/item-'+(4-i)+'.js'))
    }
    reviews[role].reply(review('pass','Verified by '+role))
  }
  await reply('lead','All four verified')
  const done=await state('review')
  assert.deepEqual(done.active,[])
  assert.deepEqual(done.items.map(i=>i.report),[...'abcd'].map(k=>'Result from '+k))
  assert.deepEqual(done.items.map(i=>i.review),[...'dcba'].map(k=>'Verified by '+k))
  counts(10)
})

await scenario('Shared reviewer receives only one task at a time, with pause and batch boundaries respected',async({
  parallel,team,project,reply,receive,simultaneous,state,counts,delivered
})=>{
  const {id}=await parallel({members:team})
  await reply('lead',batches('ac','bc',['c','a',2,[]]))
  const writers=await simultaneous('ab')
  await good(project('pause',{id}))
  writers.b.reply('Second result')
  writers.a.reply('First result')
  await turn()
  assert.equal(delivered.length,3,'paused jobs must not advance to review')
  await good(project('resume',{id}))
  const first=await receive('c')
  await turn()
  assert.equal(delivered.length,4)
  const secondFirst=first.text.includes('Second result')
  assert.ok(secondFirst||first.text.includes('First result'))
  await good(project('pause',{id}))
  first.reply(review())
  await turn()
  assert.equal(delivered.length,4,'pause must also hold later reviews for this same person')
  await good(project('resume',{id}))
  const second=await receive('c')
  assert.ok(second.text.includes(secondFirst?'First result':'Second result'))
  assert.equal(delivered.length,5)
  second.reply(review())
  assert.ok((await reply('c','Independent follow-up')).includes('Build fixture 3'))
  await reply('a',review())
  await reply('lead','Batch summary')
  const done=await state('review')
  assert.deepEqual(done.items.map(i=>i.batch),[1,1,2])
  counts(8)
})

await scenario('Repairs wait for every review, reuse the original pair, then release the next batch',async({
  parallel,team,reply,simultaneous,state,counts,delivered
})=>{
  await parallel({members:team})
  await reply('lead',batches('ac','bd',['a','b',2,['src/item-1.js']]))
  const writers=await simultaneous('ab')
  writers.a.reply('Incomplete output')
  writers.b.reply('Valid output')
  const peers=await simultaneous('cd')
  peers.c.reply(review('rework','Add test 823'))
  await turn()
  assert.equal(delivered.length,5,'do not write while peer review is still active')
  peers.d.reply(review())
  assert.ok((await reply('a','Fixed output')).includes('Add test 823'))
  assert.ok((await reply('c',review())).includes('Fixed output'))
  assert.ok((await reply('a','Follow-up output')).includes('Build fixture 3'))
  await reply('b',review())
  await reply('lead','Both batches ready')
  const done=await state('review')
  assert.deepEqual(done.items.map(i=>i.attempt),[2,1,1])
  assert.equal(done.items[1].report,'Valid output')
  counts(10)
})

for(const stopped of [true,false]){
  await scenario((stopped?'User withdrawal':'Peer failure')+' releases all in-flight parallel jobs and ignores late receipts',async({
    parallel,team,bridge,project,reply,simultaneous,state,status,counts,delivered
  })=>{
    const {id}=await parallel({members:team,parallel:3})
    await reply('lead',batches('ad','be','cf'))
    const writers=await simultaneous('abc')
    if(stopped)await good(project('stop',{id}))
    else writers.a.reply('【阻塞】Insufficient scope')
    const expected=stopped?'stopped':'blocked'
    const done=await state(expected)
    assert.deepEqual(done.active,[])
    for(const key of stopped?'abc':'bc'){
      const [row]=bridge.tasks.forTarget('dsh',team[key].id)
      assert.equal(bridge.tasks.authorized(row),false)
      assert.equal(bridge.projects.reserved('dsh',team[key].id),false)
      writers[key].reply('Late answer')
    }
    await turn()
    assert.equal((await status()).state,expected)
    assert.equal(delivered.length,4)
    counts(4)
  })
}

await scenario('An unarmed Grok member does not block its concurrent DSH peer, and reviews stay paired',async({
  parallel,seats,grok,arm,claim,receive,reply,state,status,counts
})=>{
  const {id}=await parallel({members:{...seats,a:grok}})
  await reply('lead',batches('ab','ba'))
  const dsh=await receive('b')
  const running=await status()
  assert.equal(running.state,'running')
  assert.equal(running.active.find(row=>row.role==='a').waiting,true)
  assert.equal(running.active.find(row=>row.role==='b').waiting,false)
  const write=await claim(grok,id,arm(grok,id))
  dsh.reply('DSH output')
  assert.equal((await write('Grok output')).continue_project,true)
  const verify=await claim(grok,id,arm(grok,id))
  assert.ok((await reply('b',review())).includes('Grok output'))
  assert.equal((await verify(review())).continue_project,true)
  const closing=arm(grok,id)
  await reply('lead','Joint work checked')
  assert.equal((await good(closing)).next,'stop')
  const final=await state('review')
  assert.deepEqual(final.items.map(i=>i.report),['Grok output','DSH output'])
  counts(6)
})

for(const action of ['cancelled','complete']){
  await scenario('A failed DSH job revokes its claimed Grok sibling before '+action+' and prevents duplicate receipts',async({
    parallel,seats,grok,arm,remote,receive,reply,state,counts,home,bridge,status
  })=>{
    const {id}=await parallel({members:{...seats,b:grok}})
    const invite=arm(grok,id)
    await reply('lead',batches('ab','ba'))
    const dsh=await receive('a')
    const {task_id}=await good(invite)
    const worker=(action,extra)=>remote(grok,{op:'worker',action,task_id,...extra})
    const claimed=await good(worker('claim'))
    assert.equal(claimed.next,'execute')
    const ticket={ticket:claimed.ticket}
    dsh.reply('【阻塞】Permission needed')
    await state('blocked')
    assert.equal((await good(worker('status',ticket))).next,'cancel')
    const ack=await good(worker(action,{...ticket,message:action==='cancelled'?'Stopped':'Late result'}))
    assert.equal(ack.delivered,false)
    assert.equal(ack.continue_project,false)
    await denied(worker('complete',{...ticket,message:'Repeated result'}))
    assert.equal((await good(arm(grok,id))).next,'stop')
    counts(3)
    const external=JSON.parse(readFileSync(join(home,'tasks',claimed.id+'.json'),'utf8'))
    const local=bridge.ledger.read(task_id)
    if(action==='cancelled'){
      assert.equal(external.status,'blocked','Acknowledged cancellations must retire the claimed inbox task')
      assert.equal(local.state,'cancelled')
    }else{
      assert.notEqual(external.status,'done')
      assert.equal(local.state,'late')
      const stopped=await status()
      assert.equal(stopped.state,'blocked')
      assert.equal(stopped.items[1].report,'')
    }
  })
}

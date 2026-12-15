// Offline checks through the real desktop, Codex and DSH dispatch paths.
// Copy only code. Never load an installed adapter or a user configuration.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {copyFileSync,mkdtempSync,readdirSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setImmediate as turn} from 'node:timers/promises'

const scratch=mkdtempSync(join(tmpdir(),'bridge-control-'))
process.on('exit',()=>rmSync(scratch,{force:true,recursive:true}))
const plugin=fileURLToPath(new URL('../dsh-plugin/',import.meta.url))
for(const name of readdirSync(plugin)){
  if(name.endsWith('.js')||['package.json','control-schema.json'].includes(name))
    copyFileSync(join(plugin,name),join(scratch,name))
}
for(const key of ['CODEX_HOME','GROK_HOME','DSH_HOME','AGENTDESK_DATA'])process.env[key]=join(scratch,key)
const {Bridge}=await import(pathToFileURL(join(scratch,'bridge.js')).href)
const {Grok}=await import(pathToFileURL(join(scratch,'grok.js')).href)
const desktop='桌面协作台'
const good=async value=>{const r=await value;assert.equal(r.ok,true,r.error);return r}
const denied=async value=>assert.equal((await value).ok,false,'This operation must be refused')
const work={seat:'w2',task:'Check test sample'}
const meeting={seats:['w1','w2'],topic:'Compare fixture results',rounds:2}
const project={seats:['w1','w2','w3'],goal:'Review test fixture',criteria:'Proof supplied'}
const plan=JSON.stringify({items:[{owner:'a',title:'Sample',task:'Verify the sample output'}]})
const verdict=(decision='pass',reason='Sample verified')=>JSON.stringify({decision,reason})
const position=p=>({id:p.id,revision:p.revision})

async function scenario(name,test){
  const route={provider:'demo',model:'synthetic'}
  const dsh=Array.from({length:5},()=>({side:'dsh',id:'session-'+randomUUID(),route}))
  const codex=Array.from({length:3},()=>({side:'codex',id:randomUUID(),route:null}))
  const participants=dsh.slice(0,3)
  const settings={confirmed:true,scope:'Use test fixture only',project:true,meeting:true,task:true,
    rounds:3,limit:3,retries:1,parallel:1,leadAuto:true,independent:false,sheet:'',report:'',participants}
  const g=new Grok({exe:'',home:scratch,room:scratch})
  const client={
    list:async()=>codex.map(({id},i)=>({id,title:'Codex '+i})),
    check:async id=>assert.ok(codex.some(r=>r.id===id)),
    read:async()=>({busy:false,messages:[]}),
    send:async()=>{throw Error('Unexpected direct Codex send')},dispose(){}
  }
  const sent=[],pending=[]
  let announce
  const ctrl={
    list:async()=>({items:dsh.map(({id},i)=>({sessionId:id,agentAvailable:true,
      projections:{values:{title:'Demo '+i,modelSelection:{next:route}}}}))}),
    state:async()=>({running:false}),page:async()=>({records:[]}),
    prompt:async({sessionId,requestId,content})=>{
      const emit=(type,data)=>bridge.event({id:sessionId},{type,data,seq:1})
      emit('user/message',{source:{rpcId:requestId}})
      const msg={sessionId,text:content[0].text,reply(text){
        emit('assistant/message',{message:{content:[{type:'text',text}]}})
        emit('turn/end',{reason:'completed'})
      }}
      sent.push(msg);pending.push(msg);announce?.()
      return {accepted:true}
    }
  }
  const bridge=new Bridge({sessionController:ctrl},client,g)
  bridge.work.current=async()=>route
  const changes=bridge.meeting.changes
  const cancel=new AbortController()
  const wait=async check=>{
    for(;;){
      const rev=changes.revision
      const result=check()
      if(result)return result
      await changes.wait(rev,cancel.signal)
    }
  }
  const receive=async number=>{
    if(!pending.length)await new Promise(resolve=>{announce=resolve})
    announce=null
    const msg=pending.shift()
    assert.equal(msg.sessionId,dsh[number-1].id,'Wrong original window')
    return msg
  }
  const reply=async(n,body)=>{const msg=await receive(n);msg.reply(body);return msg.text}
  const local=(action,fields={})=>bridge.dispatch({op:'control',action,...fields},desktop)
  const panel=()=>good(local('panel'))
  const cx=(action,fields={},id=codex[0].id)=>bridge.dispatch({op:'control',action,target:id,...fields},'Codex')
  const ds=(action,fields={},id=dsh[4].id)=>bridge.dispatch({op:'control',action,...fields},'DSH 助手',id)
  const grant=async(fields={})=>{
    const {instance,revision}=await panel()
    const response=await good(local('grant',{...settings,instance,revision,...fields}))
    assert.ok(response.policy?.id)
    return response.policy
  }
  const revoke=async policy=>good(local('revoke',{instance:(await panel()).instance,id:policy.id,confirmed:true}))
  const request=(policy,fields)=>({request_id:randomUUID(),grant_id:policy.id,...fields})
  const status=()=>bridge.projects.status()
  const state=expected=>wait(()=>{
    const p=status()
    if(p.state===expected)return p
    assert.ok(!['blocked','stopped','review','accepted'].includes(p.state),'Unexpected project state '+p.state+': '+p.note)
  })
  const count=()=>bridge.ledger.db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n
  let timer
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout: '+name)),7000)})
  try{
    await Promise.race([test({bridge,changes,dsh,codex,settings,local,panel,cx,ds,grant,revoke,request,
      receive,reply,sent,status,state,count,wait}),timeout])
    console.log('PASS: '+name)
  }finally{
    clearTimeout(timer);cancel.abort();bridge.dispose()
  }
}

await scenario('Only the desktop can approve or revoke, no implicit writes before approval',async({
  local,panel,cx,ds,settings,request,bridge,count
})=>{
  const {policy,instance,revision}=await panel()
  assert.equal(policy,null)
  const fields={...settings,instance,revision}
  for(const invoke of [cx,ds]){
    await denied(invoke('grant',fields))
    await denied(invoke('panel'))
    await denied(invoke('assign',request({id:randomUUID()},work)))
  }
  for(const bad of [{confirmed:false},{revision:revision+1},{instance:randomUUID()},{scope:' '},
    {participants:[]},{participants:[...settings.participants,settings.participants[0]]},
    {project:false,meeting:false,task:false}]){
    await denied(local('grant',{...fields,...bad}))
  }
  assert.equal((await panel()).policy,null)
  assert.equal(bridge.projects.status().state,'idle')
  assert.equal(count(),0)
})

await scenario('Two host families see a single approved roster and the same change stream',async({
  panel,grant,local,settings,cx,ds,revoke,changes,codex,dsh,bridge
})=>{
  const before=await panel()
  const rev=changes.revision
  const policy=await grant()
  assert.ok(changes.revision>rev)
  for(const current of [await panel(),await good(cx('status',{client:'Codex'})),await good(ds('status')),
      await good(cx('status',{},codex[1].id)),await good(ds('status',{},dsh[3].id))]){
    assert.equal(current.policy.id,policy.id)
    assert.deepEqual(current,JSON.parse(JSON.stringify(current)),'DSH requires a lossless tool response')
    assert.equal(current.policy.scope,settings.scope)
    assert.deepEqual(current.policy.participants.map(p=>p.ref),['w1','w2','w3'])
    assert.ok(!JSON.stringify(current).includes(codex[2].id),'Unrelated session leaked')
  }
  for(const invoke of [cx,ds]){
    await denied(invoke('revoke',{id:policy.id,instance:before.instance,confirmed:true}))
  }
  await denied(local('grant',{...settings,revision:before.revision,instance:before.instance}))
  await denied(local('revoke',{instance:before.instance,id:randomUUID(),confirmed:true}))
  assert.equal((await panel()).policy.id,policy.id)
  const active=changes.revision
  await revoke(policy)
  assert.ok(changes.revision>active)
  assert.equal((await panel()).policy,null)
  assert.equal(bridge.tasks.grants.size,0)
})

await scenario('Control rejects an unsupported origin, an absent sender and substituted source fields',async({
  grant,request,bridge,ds,cx,count
})=>{
  const policy=await grant()
  const fields=request(policy,work)
  for(const origin of ['Grok','DSH','unknown','Codex','DSH 助手']){
    await denied(bridge.dispatch({op:'control',action:'assign',...fields},origin))
  }
  await denied(cx('assign',fields,'@new'))
  await denied(ds('assign',fields,'session-'+randomUUID()))
  await denied(ds('assign',{...fields,target:randomUUID()}))
  for(const extra of [{source:'other'},{client:'desktop'},{owner:'fixture'},{confirmed:true},{grant:'w1'}]){
    await denied(cx('assign',{...fields,...extra}))
  }
  assert.equal(count(),0)
})

await scenario('Authorization is limited to selected uses, exact participants and approved models',async({
  grant,request,cx,ds,dsh,bridge,count
})=>{
  const policy=await grant({project:false,meeting:false})
  await denied(ds('project_start',request(policy,project)))
  await denied(cx('meeting_start',request(policy,meeting)))
  for(const arg of [{seat:'w4'},{seat:dsh[3].id},{seat:'w0'},{task:''},{grant_id:randomUUID()},
    {request_id:undefined},{request_id:'bad'},{scope:'different scope'},{route:dsh[0].route},
    {development_scope:'outside'},{task_id:randomUUID()},{id:dsh[4].id}]){
    await denied(ds('assign',request(policy,{...work,...arg})))
  }
  const old=bridge.work.current
  bridge.work.current=async id=>id===dsh[1].id?{provider:'demo',model:'changed'}:old(id)
  await denied(cx('assign',request(policy,work)))
  assert.equal(count(),0)
})

await scenario('A lost reply or concurrent duplicate does not redispatch a task, desktop sees its lifecycle',async({
  grant,request,cx,ds,receive,count,sent,panel,bridge,changes,wait
})=>{
  const policy=await grant()
  const fields=request(policy,{...work,request_id:'a'+randomUUID().slice(1)})
  const rev=changes.revision
  const replies=await Promise.all([cx('assign',fields),cx('assign',fields)])
  assert.ok(replies.some(r=>r.ok),JSON.stringify(replies))
  const msg=await receive(2)
  assert.ok(msg.text.includes(work.task)&&msg.text.includes(policy.scope))
  assert.ok(changes.revision>rev)
  const id=fields.request_id
  const task=()=>bridge.tasks.rows.get(id)
  assert.equal(task().state,'working')
  assert.equal((await panel()).tasks.find(t=>t.id===id).state,'working')
  await denied(ds('assign',request(policy,{...work,seat:'w3'}),msg.sessionId))
  const working=changes.revision
  msg.reply('Fixture checked')
  await wait(()=>task().state==='reported')
  assert.ok(changes.revision>working)
  for(const view of [await panel(),await good(ds('status'))]){
    assert.equal(view.tasks.find(t=>t.id===id).state,'reported')
    assert.ok(view.activity.length)
  }
  await cx('assign',fields)
  await cx('assign',{...fields,request_id:fields.request_id.toUpperCase()})
  await denied(cx('assign',{...fields,task:'Changed task'}))
  assert.equal(count(),1)
  assert.equal(sent.length,1)
  await good(ds('assign',request(policy,{...work,seat:'w3'})))
  const second=await receive(3)
  assert.ok(second.text.includes(policy.scope))
  second.reply('Done')
  await turn()
  assert.equal(count(),2)
})

await scenario('Reapproval never revives an earlier grant or a delayed command',async({
  grant,revoke,request,cx,ds,receive,count,panel,local
})=>{
  const first=await grant()
  const delayed=request(first,work)
  await revoke(first)
  await denied(cx('assign',delayed))
  const second=await grant()
  assert.notEqual(first.id,second.id)
  await denied(ds('assign',request(first,work)))
  await denied(local('revoke',{instance:(await panel()).instance,id:first.id,confirmed:true}))
  assert.equal(count(),0)
  await good(ds('assign',request(second,work)))
  const call=await receive(2)
  assert.ok(call.text.includes(work.task))
  call.reply('Successful second authorization')
  await turn()
  assert.equal(count(),1)
})

await scenario('Project bounds, seat identities and fixed scope cannot be replaced over the tool',async({
  grant,request,cx,ds,dsh,count,status,settings
})=>{
  const policy=await grant()
  for(const fields of [{seats:['w1','w2','w2']},{seats:['w1','w2','w4']},{seats:['w1','w2']},
    {seats:['w1','w2',dsh[3].id]},{goal:' '},{criteria:''},{scope:'outside'},
    {members:settings.participants},{independent:true},{leadAuto:false},{retries:2},
    {limit:4},{parallel:2},{sheet:'alternative'},{report:'other'}]){
    await denied(cx('project_start',request(policy,{...project,...fields})))
  }
  await denied(ds('project_start',request(policy,{...project,confirmed:true})))
  assert.equal(status().state,'idle')
  assert.equal(count(),0)
})

await scenario('Backend projects can pause and resume across clients, only the desktop accepts',async({
  grant,request,cx,ds,reply,receive,panel,bridge,state,status,count,dsh,sent
})=>{
  const policy=await grant()
  const begin=request(policy,project)
  await good(cx('project_start',begin))
  const lead=await receive(1)
  assert.ok(lead.text.includes(policy.scope)&&lead.text.includes(project.goal))
  assert.equal(status().scope,policy.scope)
  assert.equal(status().leadAuto,true)
  assert.equal(status().independent,false)
  assert.equal(status().members.lead.id,dsh[0].id)
  assert.equal(status().members.a.id,dsh[1].id)
  assert.equal(status().members.b.id,dsh[2].id)
  lead.reply(plan)
  const first=await receive(2)
  const current=status()
  assert.equal((await panel()).project.id,current.id)
  await denied(ds('pause',request(policy,{id:current.id,revision:current.revision-1})))
  await denied(ds('pause',request(policy,{id:randomUUID(),revision:current.revision})))
  await denied(ds('assign',request(policy,{...work,seat:'w3'}),first.sessionId))
  await good(ds('pause',request(policy,position(current))))
  first.reply('First evidence')
  await turn()
  const paused=status()
  assert.equal(paused.state,'paused')
  assert.equal((await panel()).project.state,'paused')
  assert.equal((await good(cx('status'))).project.state,'paused')
  assert.equal(sent.length,2)
  await denied(cx('stop',request(policy,position(paused))))
  await denied(cx('resume',request(policy,position(current))))
  await good(cx('resume',request(policy,position(paused))))
  await reply(3,verdict())
  await reply(1,'Fixture approved for verification')
  const done=await state('review')
  assert.equal((await panel()).project.state,'review')
  for(const call of [cx,ds]){
    await denied(call('accept',request(policy,position(done))))
    await denied(call('stop',request(policy,position(done))))
  }
  await good(bridge.dispatch({op:'project',action:'accept',...position(done)},desktop))
  assert.equal(status().state,'accepted')
  await cx('project_start',begin)
  await turn()
  assert.equal(status().state,'accepted','A completed request cannot reopen a new project')
  assert.equal(count(),4)
  await good(ds('project_start',request(policy,project)))
  const repeat=await receive(1)
  assert.notEqual(status().id,done.id)
  await good(bridge.dispatch({op:'project',action:'stop',id:status().id},desktop))
  repeat.reply(plan)
  await turn()
  assert.equal(status().state,'stopped')
  assert.equal(count(),5)
})

for(const action of ['coordinate','recover']){
  await scenario('Only a confirmed quality failure can be reopened with '+action,async({
    grant,request,cx,ds,reply,receive,state,status,panel,count
  })=>{
    const policy=await grant()
    await good(ds('project_start',request(policy,project)))
    await reply(1,plan)
    await reply(2,'Incomplete evidence')
    await reply(3,verdict('blocked','Missing proof'))
    await reply(1,JSON.stringify({decision:'hold',extra:0,reason:'Wait for details'}))
    const held=await state('blocked')
    assert.deepEqual(held.recovery.retry,[1])
    assert.equal((await panel()).project.state,'blocked')
    const fields={...position(held),index:1,...(action==='recover'?{extra:0,note:'Add fixture evidence'}:{})}
    await denied(cx(action,request(policy,{...fields,index:2})))
    await denied(ds(action,request(policy,{...fields,revision:held.revision-1})))
    await denied(cx(action,request(policy,{...fields,scope:'Override'})))
    await denied(cx(action,request(policy,{...fields,extra:5})))
    await good(cx(action,request(policy,fields)))
    if(action==='coordinate'){
      const next=await receive(1)
      assert.ok(next.text.includes('Missing proof'))
      next.reply(JSON.stringify({decision:'rework',extra:0,reason:'Add fixture evidence'}))
    }
    const retry=await receive(2)
    assert.ok(retry.text.includes('Add fixture evidence')&&retry.text.includes(policy.scope))
    retry.reply('Updated evidence')
    await reply(3,verdict())
    await reply(1,'Work complete')
    const done=await state('review')
    assert.equal(done.id,held.id)
    assert.equal(done.items[0].attempt,2)
    assert.equal(status().items[0].history[0].report,'Incomplete evidence')
    assert.equal(count(),action==='coordinate'?8:7)
  })
}

await scenario('Neither client can turn a project-wide stop into a retry',async({
  grant,request,cx,ds,reply,state,count
})=>{
  const policy=await grant()
  await good(cx('project_start',request(policy,project)))
  await reply(1,plan)
  await reply(2,'【阻塞】User approval required')
  const halted=await state('blocked')
  await denied(cx('recover',request(policy,{...position(halted),index:1,extra:1})))
  await denied(ds('coordinate',request(policy,{...position(halted),index:1})))
  assert.equal(count(),2)
})

await scenario('Revocation during a project stops further delivery even with a late plan',async({
  grant,revoke,request,cx,ds,receive,count,status,panel
})=>{
  const policy=await grant()
  await good(ds('project_start',request(policy,project)))
  const planning=await receive(1)
  await revoke(policy)
  assert.equal((await panel()).policy,null)
  planning.reply(plan)
  await turn()
  assert.equal(status().state,'stopped')
  await denied(cx('resume',request(policy,position(status()))))
  assert.equal(count(),1)
})

await scenario('Meetings share the original roster, cap, progress and owner across Codex and DSH',async({
  grant,request,cx,ds,bridge,receive,reply,panel,changes,sent
})=>{
  const policy=await grant()
  for(const bad of [{rounds:4},{rounds:0},{seats:['w1','w4']},{seats:['w2','w2']},
    {chair:'human'},{owner:'elsewhere'},{continuous:true},{targets:{}},{grants:{}}]){
    await denied(ds('meeting_start',request(policy,{...meeting,...bad})))
  }
  const rev=changes.revision
  const start=request(policy,meeting)
  await good(cx('meeting_start',start))
  const lead=await receive(1)
  const run=bridge.meeting.current
  assert.ok(lead.text.includes(meeting.topic)&&lead.text.includes(policy.scope))
  assert.equal(run.chair,'dsh')
  assert.equal((await panel()).meeting.id,run.id)
  assert.equal((await good(ds('status'))).meeting.state,'running')
  assert.ok(changes.revision>rev)
  const change={id:run.id,expectedRounds:2,extra:1}
  await denied(ds('assign',request(policy,{...work,seat:'w3'}),lead.sessionId))
  await denied(ds('meeting_extend',request(policy,{...change,expectedRounds:1})))
  await denied(cx('meeting_extend',request(policy,{...change,extra:2})))
  await good(ds('meeting_extend',request(policy,change)))
  assert.equal(run.rounds,3)
  await denied(ds('meeting_extend',request(policy,change)))
  await denied(cx('meeting_finish',request(policy,{id:randomUUID()})))
  await good(cx('meeting_finish',request(policy,{id:run.id})))
  assert.equal(run.closing,true)
  assert.equal(run.rounds,2)
  lead.reply('Open')
  await reply(2,'Review')
  await reply(2,'Final review')
  await reply(1,'Summary')
  await run.finished
  assert.equal(run.state,'completed')
  assert.equal((await panel()).meeting.state,'completed')
  assert.equal(run.log.length,4)
  await cx('meeting_start',start)
  await turn()
  assert.equal(bridge.meeting.current.id,run.id)
  assert.equal(sent.length,4)
})

await scenario('Revoking the shared policy closes a live meeting and invalidates a late speech',async({
  grant,revoke,request,cx,receive,bridge,sent
})=>{
  const policy=await grant()
  await good(cx('meeting_start',request(policy,meeting)))
  const first=await receive(1)
  const current=bridge.meeting.current
  await revoke(policy)
  first.reply('Late')
  await current.finished
  assert.equal(current.state,'stopped')
  assert.equal(sent.length,1)
  assert.equal(current.log.length,0)
})

await scenario('Task reports are only visible under their exact policy and never become management authority',async({
  grant,revoke,request,cx,ds,receive,panel,wait,bridge
})=>{
  const policy=await grant()
  const {request_id:id}=request(policy,work)
  await good(cx('assign',{...work,request_id:id,grant_id:policy.id}))
  const task=await receive(2)
  const report='Verification code '+randomUUID()
  task.reply(report)
  await wait(()=>bridge.tasks.rows.get(id)?.state==='reported')
  const query={id,grant_id:policy.id}
  const latest=await good(cx('task_status',query))
  assert.ok(JSON.stringify(latest).includes(report))
  await denied(ds('task_status',{...query,id:randomUUID()}))
  await denied(cx('task_status',{...query,grant_id:randomUUID()}))
  await revoke(policy)
  await denied(cx('task_status',query))
  const next=await grant()
  await denied(ds('task_status',{id,grant_id:next.id}))
  assert.ok(!JSON.stringify(await good(ds('status'))).includes(report))
  assert.ok((await panel()).activity.length>0)
})

await scenario('A project-specific developer can only claim under the exact desktop-approved scope',async({
  grant,request,ds,bridge,dsh,codex,reply,status,state
})=>{
  const development_scope='Only run the fixture check'
  const participant={...codex[2],development_scope}
  const policy=await grant({participants:[dsh[0],participant,dsh[2]]})
  await denied(ds('project_start',request(policy,{...project,development_scope:'Replace original'})))
  await good(ds('project_start',request(policy,project)))
  const {id:project_id,members}=status()
  assert.equal(members.a.development_scope,development_scope)
  await reply(1,plan)
  await state('waiting')
  const target=participant.id
  const arm=fields=>bridge.dispatch({op:'standby',scope:'task',target,expected:target,
    project_id,hold:true,signal:new AbortController().signal,...fields},'Codex')
  await denied(arm({development_scope:'Changed permission'}))
  await denied(arm({}))
  const event=await good(arm({development_scope}))
  assert.equal(event.next,'claim')
  const worker=(action,fields)=>bridge.dispatch({op:'worker',action,target,task_id:event.task_id,
    developer:true,project_id,...fields},'Codex')
  await denied(worker('claim',{target:codex[1].id}))
  const claim=await good(worker('claim'))
  assert.equal(claim.next,'execute')
  assert.equal(claim.development_scope,development_scope)
  assert.equal(claim.scope,policy.scope)
  await good(worker('complete',{ticket:claim.ticket,message:'Approved test passed'}))
  await reply(3,verdict())
  await reply(1,'Verified')
  assert.equal((await state('review')).items[0].attempt,1)
})

await scenario('Closing automatic coordination forbids adding retries but preserves a funded manual repair',async({
  grant,request,cx,ds,reply,state,status,count
})=>{
  const policy=await grant({leadAuto:false})
  await good(ds('project_start',request(policy,project)))
  await reply(1,plan)
  await reply(2,'Partial results')
  await reply(3,verdict('blocked','Evidence missing'))
  const held=await state('blocked')
  const current={...position(held),index:1}
  await denied(ds('coordinate',request(policy,current)))
  await denied(cx('recover',request(policy,{...current,extra:1})))
  assert.equal(status().revision,held.revision)
  await good(ds('recover',request(policy,{...current,extra:0})))
  await reply(2,'Complete results')
  await reply(3,verdict())
  await reply(1,'Complete')
  assert.equal((await state('review')).items[0].attempt,2)
  assert.equal(count(),6)
})

await scenario('An independent desktop project cannot be adopted, stopped or observed as a backend project',async({
  grant,request,cx,ds,settings,dsh,receive,bridge,panel,revoke,status
})=>{
  const policy=await grant()
  const members={lead:dsh[0],a:dsh[1],b:dsh[2]}
  const goal='Private local test '+randomUUID()
  await good(bridge.dispatch({op:'project',action:'start',goal,criteria:project.criteria,scope:settings.scope,
    members,limit:3,retries:1,confirmed:true},desktop))
  const planning=await receive(1)
  const snapshot=status()
  assert.equal(snapshot.state,'running')
  assert.ok(!JSON.stringify(await good(cx('status'))).includes(goal))
  assert.notEqual((await panel()).project.id,snapshot.id)
  await denied(ds('pause',request(policy,position(snapshot))))
  await denied(cx('stop',request(policy,position(snapshot))))
  await revoke(policy)
  assert.equal(status().state,'running')
  await good(bridge.dispatch({op:'project',action:'stop',id:snapshot.id},desktop))
  planning.reply(plan)
  await turn()
  assert.equal(status().state,'stopped')
})

await scenario('A meeting approved only for discussion can neither be repurposed for work nor widened',async({
  grant,request,cx,ds,dsh,count,sent
})=>{
  const policy=await grant({participants:dsh.slice(0,2),task:false,project:false,rounds:1})
  await denied(cx('assign',request(policy,work)))
  await denied(ds('project_start',request(policy,project)))
  await denied(ds('meeting_start',request(policy,meeting)))
  await denied(cx('meeting_start',request(policy,{...meeting,rounds:1,seats:['w1','w3']})))
  assert.equal(count(),0)
  assert.equal(sent.length,0)
})

for(const [action,fields] of [['assign',work],['project_start',project],['meeting_start',meeting]]){
  await scenario('Revocation wins an asynchronous start race for '+action,async({
    grant,revoke,request,cx,bridge,status,sent,count
  })=>{
    const policy=await grant()
    const entered=Promise.withResolvers(),resume=Promise.withResolvers()
    const guard=bridge.work.guard.bind(bridge.work)
    bridge.work.guard=async(...args)=>{
      entered.resolve()
      await resume.promise
      return guard(...args)
    }
    const pending=cx(action,request(policy,fields))
    await entered.promise
    await revoke(policy)
    resume.resolve()
    await denied(pending)
    await turn()
    assert.equal(bridge.meeting.active,false)
    assert.equal(status().state,'idle')
    assert.equal(sent.length,0)
    assert.equal(count(),0)
  })
}

await scenario('Reentrant approval creates one policy, reset invalidates all previous revision checks',async({
  settings,local,panel,revoke
})=>{
  const {instance,revision}=await panel()
  const open={instance,revision,...settings}
  const results=await Promise.all([local('grant',open),local('grant',open)])
  assert.deepEqual(results.map(x=>x.ok).sort(),[false,true])
  const policy=results.find(x=>x.ok).policy
  assert.equal((await panel()).policy.id,policy.id)
  await denied(local('revoke',{id:policy.id,instance:randomUUID(),confirmed:true}))
  await denied(local('revoke',{id:policy.id,instance,confirmed:false}))
  await revoke(policy)
  await denied(local('grant',open))
  assert.equal((await panel()).policy,null)
})

await scenario('General Codex assignments stay read-only even for an approved project developer',async({
  grant,request,ds,bridge,dsh,codex,panel
})=>{
  const target=codex[2].id
  const participant={...codex[2],development_scope:'Test fixture folder only'}
  const policy=await grant({participants:[dsh[0],participant,dsh[1]]})
  const standby=good(bridge.dispatch({op:'standby',scope:'task',target,expected:target,
    hold:true,signal:new AbortController().signal},'Codex'))
  const fields=request(policy,work)
  await good(ds('assign',fields))
  const event=await standby
  assert.equal(event.next,'claim')
  assert.equal(event.task_id,fields.request_id)
  const worker=(action,extra)=>bridge.dispatch({op:'worker',target,action,task_id:event.task_id,...extra},'Codex')
  await denied(worker('claim',{developer:true,project_id:randomUUID()}))
  const task=await good(worker('claim'))
  assert.equal(task.next,'review')
  assert.equal(task.development_scope,undefined)
  assert.ok(task.task.includes(policy.scope))
  await good(worker('complete',{ticket:task.ticket,message:'Read-only result'}))
  assert.equal((await panel()).tasks.find(x=>x.id===fields.request_id).state,'reported')
})

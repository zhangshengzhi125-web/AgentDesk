import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Bridge} from '../dsh-plugin/bridge.js'
import {Grok} from '../dsh-plugin/grok.js'

const target=randomUUID(),source=randomUUID()
let direct=0
const codex={
  check:async()=>{},list:async()=>[target,source].map(id=>({id})),
  send:async()=>{direct++;throw Error('No second writer allowed')},dispose(){}
}
const g=new Grok({exe:''})
g.scan=async()=>{g.scanTime=Date.now()}
const b=new Bridge({sessionController:{}},codex,g)
const desk=q=>b.dispatch({op:'tasks',side:'codex',id:target,grant:target,...q},'桌面协作台')
const cod=q=>b.dispatch({target,...q},'Codex')
const arm=(scope,controller=new AbortController(),q={})=>cod({op:'standby',hold:true,scope,expected:target,signal:controller.signal,...q})
const assign=task_id=>desk({action:'assign',task_id,task:'private sample'})
const review=(task_id,q={})=>cod({op:'worker',action:'claim',task_id,...q})
const denied=async p=>assert.equal((await p).ok,false)
const guarded=fn=>Promise.race([fn,new Promise((_,reject)=>setTimeout(()=>reject(Error('No event')),4000).unref())])
const watchdog=setTimeout(()=>{throw Error('Unexpected wait')},12000)
try{
  await denied(arm('both',undefined,{expected:randomUUID()}))
  await denied(arm('all'))
  await denied(arm('task',undefined,{hold:false}))
  const original=new AbortController()
  const invitation=arm('discussion',original)
  await denied(arm('both'))
  await denied(assign(randomUUID()))
  assert.equal((await desk({action:'status'})).standby,'discussion')
  original.abort()
  assert.equal((await invitation).next,'stop')
  assert.equal(b.wake.pending.size,0)
  const unplug=new AbortController(),waiting=arm('both',unplug)
  const raced=assign(randomUUID())
  unplug.abort()
  await denied(raced);assert.equal((await waiting).next,'stop')
  assert.equal(direct,0)
  console.log('PASS: wrong target, scope, duplicate, disconnect and check/dispatch race')
  const seen=arm('task'),id=randomUUID()
  assert.ok((await assign(id)).ok)
  assert.deepEqual(await guarded(seen),{ok:true,kind:'task',next:'claim',task_id:id})
  assert.equal(b.tasks.rows.get(id).state,'queued')
  await denied(review(id,{target:source}));await denied(arm('task'))
  const [a,c]=await Promise.all([review(id),review(id)])
  assert.equal(a.next,'review');assert.equal(c.ok,false)
  const finish={action:'complete',ticket:a.ticket,message:'only this reply'}
  await denied(review(id,{...finish,ticket:randomUUID()}))
  assert.equal((await review(id,finish)).delivered,true)
  await denied(review(id,finish))
  const next=arm('both')
  assert.ok((await assign(id)).ok)
  assert.equal(b.wake.pending.get(target).scope,'both')
  await desk({action:'stopStandby'})
  assert.equal((await next).next,'stop')
  console.log('PASS: opaque notification, original-only read-only review, exactly one claim and receipt, no redispatch')
  const grant=await desk({action:'authorize',from:'codex',source})
  const grant_id=grant.dispatcher.grant_id,task_id=randomUUID()
  const dispatch={op:'dispatch',action:'assign',grant_id,task_id,task:'delegated'}
  const watch=arm('both')
  await denied(cod(dispatch))
  assert.ok((await cod({...dispatch,target:source})).ok)
  assert.equal((await watch).task_id,task_id)
  assert.ok((await desk({action:'revoke',grant_id})).ok)
  await denied(review(task_id))
  await denied(cod({...dispatch,target:source,action:'status'}))
  assert.equal(b.tasks.rows.get(task_id).state,'cancelled')
  const pair=g.pair('isolated Grok')
  const grok=b.dispatch({op:'standby',scope:'both',hold:true,signal:new AbortController().signal,code:pair.code},'Grok')
  assert.throws(()=>b.wake.attach(pair.id,()=>{}))
  assert.ok((await b.dispatch({op:'mail',action:'disconnect',code:pair.code},'Grok')).ok)
  assert.equal((await grok).next,'stop')
  assert.equal(b.wake.pending.size,0)
  assert.equal(direct,0)
  console.log('PASS: revoke before claim, Grok exclusive monitor and disconnect, zero direct sends')
  const paired=g.pair('disconnect')
  const targets={dsh:'fixture',grok:paired.id,codex:target}
  const awake=arm('discussion')
  const run=await b.dispatch({op:'meeting',action:'start',targets,grants:targets,owner:'test',topic:'sample',
    rounds:1,chair:'human',nativeFirst:true,codexAuto:true,grokAuto:true},'桌面协作台')
  assert.equal((await awake).meeting_id,run.id)
  const client=new AbortController()
  const waitingForTurn=cod({op:'attend',action:'wait',meeting_id:run.id,hold:true,signal:client.signal})
  await denied(cod({op:'attend',action:'wait',meeting_id:run.id,hold:true,signal:new AbortController().signal}))
  client.abort()
  await waitingForTurn
  await b.meeting.current.finished
  assert.equal(b.meeting.current.state,'stopped')
  assert.equal(b.meeting.current.log.length,0)
  console.log('PASS: cancelled waiting call halts discussion; no unconfirmed delivery')
}finally{clearTimeout(watchdog);b.dispose()}

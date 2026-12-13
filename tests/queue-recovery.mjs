import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {mkdirSync,readFileSync} from 'node:fs'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {Bridge} from '../dsh-plugin/bridge.js'
import {Grok} from '../dsh-plugin/grok.js'
import {Ledger} from '../dsh-plugin/ledger.js'
import {Xiaoge} from '../dsh-plugin/xiaoge.js'

const dir=fileURLToPath(new URL('../.build/queue-'+randomUUID()+'/',import.meta.url))
mkdirSync(dir,{recursive:true})
const path=join(dir,'events.sqlite'),source=randomUUID()
const control={list:async()=>[{id:source,title:'test source'}],dispose(){}}
const submits=[],claims=[],blocks=[]
const task=JSON.stringify({title:'sample-'+randomUUID(),sheet:join(dir,'sample.md'),report:dir,read:'fixture',stop:'stop here'})
const make=()=>{
  const bridge=new Bridge({sessionController:{}},control,new Grok({home:dir,room:dir,exe:''}),new Ledger(path))
  const inbox=new Xiaoge({script:'mock',python:'mock'})
  inbox.submit=async t=>{submits.push(t.task_id);return {id:t.task_id,status:'open'}}
  inbox.claim=async t=>claims.push(t.task_id)
  inbox.finish=async (t,ok)=>{if(!ok)blocks.push(t.task_id)}
  bridge.tasks.inbox=inbox
  return bridge
}
let b=make()
const pair=()=>b.grok.pair('fixture-'+randomUUID())
let p=pair()
const desk=(action,extra={})=>b.tasks.desktop({action,id:p.id,side:'grok',grant:p.id,...extra})
const assign=(task_id=randomUUID())=>desk('assign',{queue:true,task_id,task})
const cancel=task_id=>desk('cancel',{task_id})
const state=tid=>b.tasks.status('grok',p.id).items.find(t=>t.task_id===tid).state
const arm=(extra={})=>b.hub.action({op:'standby',hold:true,scope:'task',expected:p.id,code:p.code,signal:new AbortController().signal,...extra},'Grok')
const worker=(task_id,extra={})=>b.tasks.worker({action:'claim',task_id,...extra},'grok',p.id)
const restart=()=>{b.dispose();b=make()}
const tick=()=>new Promise(resolve=>setImmediate(resolve))
const complete=async id=>{
  const receipt=await worker(id)
  assert.equal(receipt.next,'execute')
  await assert.rejects(worker(id))
  assert.equal((await worker(id,{action:'complete',ticket:receipt.ticket,message:'fixture received'})).delivered,true)
  assert.equal(state(id),'reported')
}
const limit=setTimeout(()=>{throw Error('wait did not finish')},15000)
try{
  const keys=Array.from({length:8},()=>randomUUID())
  for(const k of keys)await assign(k)
  assert.equal((await assign(keys[0])).waitingCount,8)
  await assert.rejects(assign(),/排队已满/)
  await assert.rejects(desk('assign',{task_id:randomUUID(),task}),/监听未接入/)
  const title=b.grok.local.get(p.id).title
  restart()
  const file=readFileSync(path)
  for(const text of [title,JSON.parse(task).title,p.code])assert.equal(file.includes(text),false)
  assert.equal((await desk('status')).waitingCount,8)
  assert.equal(b.tasks.offline().length,1)
  for(const k of keys)await cancel(k)
  assert.equal(b.tasks.offline().length,0)
  await assert.rejects(arm())
  assert.equal(submits.length,0)
  console.log('PASS capacity, duplicate, encrypted contents, offline withdrawal and last binding release')

  p=pair()
  const first=randomUUID(),second=randomUUID()
  await assign(first);await assign(second)
  let reply
  b.tasks.inbox.submit=t=>new Promise(resolve=>{submits.push(t.task_id);reply=resolve})
  const event=arm()
  assert.deepEqual(submits,[first])
  assert.equal(state(first),'queued')
  restart()
  reply({id:first,status:'open'})
  assert.equal((await event).next,'stop')
  assert.equal(state(first),'stopping')
  const resumed=arm()
  assert.equal(state(second),'waiting')
  assert.deepEqual(submits,[first])
  await cancel(first)
  assert.equal((await resumed).task_id,second)
  await complete(second)
  assert.deepEqual(submits,[first,second])
  assert.deepEqual(claims,[second])
  assert.equal(state(first),'unknown')
  console.log('PASS interrupted submission holds later work, explicit reconciliation releases only the next item')

  p=pair()
  const held=randomUUID(),next=randomUUID()
  await assign(held);await assign(next)
  assert.equal((await arm()).task_id,held)
  assert.equal((await arm()).task_id,held)
  assert.equal(submits.filter(s=>s===held).length,1)
  const receipt=await worker(held)
  assert.equal(receipt.next,'execute')
  await assert.rejects(arm())
  restart()
  const reconnect=arm()
  assert.equal(state(held),'stopping')
  await assert.rejects(worker(held))
  assert.ok(!submits.includes(next))
  await cancel(held)
  assert.equal((await reconnect).task_id,next)
  await complete(next)
  assert.equal(claims.filter(s=>s===held).length,1)
  assert.equal(submits.filter(s=>s===held).length,1)
  console.log('PASS one external submission across repeated notifications, interrupted execution never reclaimed')

  p=pair()
  const retract=randomUUID()
  const real=b.tasks.inbox.submit
  b.tasks.inbox.submit=()=>new Promise(resolve=>{reply=resolve})
  await assign(retract)
  const cancelled=arm()
  await cancel(retract)
  reply({id:retract,status:'open'})
  await tick()
  assert.deepEqual(blocks,[retract])
  await assert.rejects(worker(retract))
  assert.equal(state(retract),'cancelled')
  await desk('stopStandby')
  assert.equal((await cancelled).next,'stop')
  b.tasks.inbox.submit=real
  const pending=randomUUID()
  await assign(pending)
  await b.hub.action({op:'mail',action:'disconnect',code:p.code},'Grok')
  restart()
  assert.equal(state(pending),'cancelled')
  await assert.rejects(arm())
  console.log('PASS cancelled during submit blocks late external item once, disconnect removes dormant rights')

  p=pair()
  const authorize=async()=> (await desk('authorize',{from:'codex',source})).dispatcher.grant_id
  const dispatch=(grant_id,task_id)=>b.tasks.dispatch({action:'assign',grant_id,task_id,task},'codex',source)
  const g=await authorize(),a=randomUUID(),c=randomUUID()
  assert.equal((await dispatch(g,a)).state,'waiting')
  await desk('revoke',{grant_id:g})
  assert.equal(state(a),'cancelled')
  await assert.rejects(dispatch(g,randomUUID()))
  const g2=await authorize()
  await dispatch(g2,c)
  const user=randomUUID()
  await assign(user)
  restart()
  assert.equal(state(c),'cancelled')
  assert.equal((await desk('status')).dispatcher,null)
  assert.equal((await arm()).task_id,user)
  await complete(user)
  assert.ok(!submits.includes(a)&&!submits.includes(c))
  console.log('PASS revocation and service exit discard delegated items, independent user queue survives')

  p=pair()
  // Revocation may happen while the dispatcher route is being rechecked.
  b.dshRows=async()=>[{id:source,title:'fixture source'}]
  b.work.current=async()=>({provider:'test',model:'sample'})
  b.work.guard=async()=>{}
  const grant=(await desk('authorize',{from:'dsh',source})).dispatcher.grant_id
  const deferred=randomUUID(),valid=randomUUID()
  await b.tasks.dispatch({action:'assign',grant_id:grant,task_id:deferred,task},'dsh',source)
  await assign(valid)
  let resolveRoute
  b.work.guard=()=>new Promise(resolve=>{resolveRoute=resolve})
  const afterCheck=arm()
  await desk('revoke',{grant_id:grant})
  assert.equal(state(deferred),'cancelled')
  resolveRoute()
  await tick()
  assert.deepEqual(submits.filter(t=>[valid,deferred].includes(t)),[valid])
  assert.equal((await afterCheck).task_id,valid)
  await complete(valid)
  console.log('PASS revoked dispatcher during route check releases the next authorized queue item')

  p=pair()
  const onAttach=randomUUID()
  await assign(onAttach)
  const notifications=[]
  const off=b.wake.attach(p.id,msg=>notifications.push(msg))
  await b.tasks.pump(p.id,true)
  await tick()
  assert.deepEqual(notifications,[{kind:'task',reference:onAttach}])
  await complete(onAttach);off()
  const stuck=randomUUID(),after=randomUUID()
  b.tasks.inbox.submit=async()=>{throw Error('missing acknowledgement')}
  await assign(stuck);await assign(after)
  const paused=arm()
  await tick()
  assert.equal(state(stuck),'stopping')
  assert.equal(state(after),'waiting')
  b.tasks.inbox.submit=real
  await cancel(stuck)
  assert.equal((await paused).task_id,after)
  await complete(after)
  assert.equal(b.tasks.outbox.waiting().length,0)
  console.log('PASS monitor attach wakes queued item, missing acknowledgement pauses until verified')
}finally{clearTimeout(limit);b.dispose()}

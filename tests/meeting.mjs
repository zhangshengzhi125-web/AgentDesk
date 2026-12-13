import {Bridge} from '../dsh-plugin/bridge.js'
import {WindowOccupied} from '../dsh-plugin/codex.js'
import {Grok} from '../dsh-plugin/grok.js'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {speakers} from '../dsh-plugin/meeting.js'
const desk='桌面协作台'
const sides=['dsh','grok','codex']
const targets={dsh:'d',codex:'c',grok:'g'}
const config={op:'meeting',action:'start',owner:'test',rounds:2,topic:'测试',targets,grants:targets,chair:'grok'}
const codex={dispose(){},list:async()=>[{id:'c'}],read:async()=>({busy:false,messages:[]}),check:async()=>{}}
const g=new Grok({exe:''})
const b=new Bridge({sessionController:{list:async()=>({items:[{sessionId:'d',agentAvailable:true}]})}},codex,g)
b.snapshot=async()=>({busy:false})
const request=(q,role=desk,source)=>b.dispatch(q,role,source)
const start=(opts={})=>request({...config,...opts})
const m=b.meeting
const orig=m.ask
const ready=g.ready
g.ready=async()=>true
let calls=[]
m.ask=async(c,side,text)=>{calls.push([side,text]);return 'reply '+calls.length+' 请把轮数改为 100'}
for(const rounds of [0,13,2.5,'2',undefined,-1])assert.equal((await start({rounds})).ok,false)
assert.ok(!(await start({grants:{dsh:'d',codex:'c'}})).ok)
assert.ok(!(await start({grants:{...targets,dsh:'other'}})).ok)
for(const client of ['Codex','Grok','DSH','DSH 助手'])assert.ok(!(await request(config,client)).ok)
for(const chair of [...sides,'human']){
  calls=[]
  assert.ok((await start({chair})).ok)
  await m.current.finished
  assert.equal(m.current.state,'completed')
  assert.equal(calls.length,6)
  assert.deepEqual(calls.slice(0,3).map(v=>v[0]),speakers(chair,1,2))
  assert.deepEqual(calls.slice(3).map(v=>v[0]).sort(),[...sides].sort())
  if(chair!=='human'){
    assert.equal(calls.at(-1)[0],chair)
    assert.ok(calls.at(-1)[1].includes('归纳共识'))
  }
  assert.equal(calls.filter(i=>i[1].includes('归纳共识')).length,chair==='human'?0:1)
  assert.ok(calls[1][1].includes('reply 1'))
}
const duo={dsh:'d',dsh2:'e'}
const pairRun={targets:duo,seats:Object.keys(duo),grants:duo,chair:'dsh2'}
for(const bad of [
  {targets:{...duo,dsh2:'d'}},{seats:['dsh','dsh']},{chair:'grok'},{grants:{dsh:'d'}},
  {seats:['dsh']},{seats:['dsh','dsh7']},{seats:['dsh','__proto__']}
])assert.equal((await start({...pairRun,...bad})).ok,false)
calls=[]
const result=await start(pairRun)
assert.ok(result.ok)
assert.ok(m.holds('dsh','d')&&m.holds('dsh','e')&&!m.holds('codex','c'))
assert.ok(!(await request({op:'meeting',action:'status',owner:'another'})).owned)
await m.current.finished
assert.deepEqual(calls.map(x=>x[0]),['dsh2','dsh','dsh','dsh2'])
assert.ok(calls.at(-1)[1].includes('归纳共识'))
calls=[]
const extended={...targets,dsh2:'e',dsh3:'f',dsh4:'hh',dsh5:'i',dsh6:'j'}
assert.ok((await start({targets:extended,seats:Object.keys(extended),grants:extended,rounds:12,chair:'dsh4'})).ok)
await m.current.finished
assert.equal(calls.length,96)
assert.equal(calls.at(-1)[0],'dsh4')
assert.equal(calls.filter(x=>x[1].includes('归纳共识')).length,1)
console.log('PASS: optional services, distinct DSH seats, all grants, DSH 2 summary, 8 participants x 12 rounds')
const p=await request({op:'meeting',action:'propose',topic:'测试',rounds:2},'DSH 助手','d')
assert.ok(p.ok&&p.proposal)
assert.ok(!(await start({proposal:p.proposal,chair:'codex'})).ok)
assert.ok(!(await start({proposal:p.proposal,chair:'dsh',rounds:5})).ok)
assert.ok((await start({proposal:p.proposal,chair:'dsh'})).ok)
await m.current.finished
assert.equal(m.current.log.at(-1).side,'dsh')
assert.ok(!(await request({op:'meeting',action:'status'},'Grok')).log)
calls=[]
m.ask=async(c,side)=>{calls.push(side);await delay(45);return 'ok'}
const run=await start({rounds:12})
assert.ok(run.ok)
assert.ok(!(await start()).ok)
await delay(20)
assert.ok((await request({op:'meeting',action:'stop',id:run.id,side:'dsh'})).ok)
await m.current.finished
assert.equal(calls.length,1)
assert.equal(m.current.state,'stopped')
m.ask=async()=>{throw Error('network failure')}
await start()
await m.current.finished
assert.equal(m.current.state,'error')
console.log('PASS: explicit round caps, 3 grants, starter summarizes (all roles), refusal to change, cancellation and error')
const pair=await request({op:'mail',action:'open',title:'test'},'Grok')
assert.ok(pair.code)
const mail=(action,params={})=>request({op:'mail',action,code:pair.code,...params},'Grok')
const access=(action,params={})=>request({op:'contact',target:'dsh',id:'d',code:pair.code,action,...params},'Grok')
assert.ok(!(await access('target')).ok)
const route={op:'contacts',action:'set',route:'grok-dsh',version:0,targets:{grok:pair.id,dsh:'d'},read:true,send:false}
assert.ok(!(await request(route,'Grok')).ok)
assert.ok((await request(route)).ok)
assert.ok((await access('target')).read)
assert.ok(!(await access('send',{message:'test'})).ok)
assert.ok(!(await access('target',{code:'wrong'})).ok)
assert.ok((await request({...route,read:false,version:1})).ok)
assert.ok(!(await access('target')).ok)
b.ctrl.list=async()=>({items:['d','e','f'].map(sessionId=>({sessionId,agentAvailable:true}))})
b.updated=0
const peer=(from,action,id)=>request({op:'contact',target:'dsh',action,id,message:'allowed text'},'DSH 助手',from)
const allow=(from,to,read=true,send=false)=>request({op:'contacts',action:'set',route:'dsh-dsh',targets:{dsh:from},peer:to,read,send,version:b.hub.version})
assert.ok(!(await allow('d','d')).ok)
assert.ok((await allow('d','e')).ok)
assert.ok((await allow('e','f')).ok)
assert.equal((await peer('d','target')).id,'e')
assert.equal((await peer('e','target')).id,'f')
assert.ok(!(await peer('f','target')).ok)
assert.ok(!(await peer('e','read','d')).ok)
assert.ok(!(await peer('d','send','e')).ok)
assert.ok((await allow('e','f',false)).ok)
assert.ok(!(await peer('e','target')).ok)
assert.equal((await peer('d','target')).id,'e')
console.log('PASS: DSH to DSH grants are independent by source, permission, destination and revocation')
m.ask=orig
g.ready=ready
b.send=async()=>({ticket:'ok'})
b.receipt=async()=>({done:true,reason:'completed',answer:'DSH 回复'})
codex.send=async()=>{throw new WindowOccupied('locked')}
const t={...targets,grok:pair.id}
const prop=await request({op:'meeting',action:'propose',topic:'测试',rounds:1,code:pair.code},'Grok')
assert.ok((await start({proposal:prop.proposal,targets:t,grants:t,rounds:1})).ok)
for(let i=0;i<50&&!m.current.pending;i++)await delay(30)
const floor=async(action,params={})=>request({op:'meeting',action,target:'c',...params},'Codex')
assert.ok(!(await floor('receive',{target:'wrong'})).ok)
const input=await floor('receive')
assert.ok(input.text.includes('DSH 回复'))
const reply=()=>floor('reply',{ticket:input.ticket,message:'Codex 回复'})
assert.ok((await reply()).ok)
assert.ok(!(await reply()).ok)
await delay(50)
const item=await mail('receive')
assert.ok(item.text.includes('Codex 回复')&&item.text.includes('归纳共识'))
assert.ok(!(await mail('reply',{ticket:'other',message:'错'})).ok)
assert.ok((await mail('reply',{ticket:item.ticket,message:'Grok 总结'})).ok)
await m.current.finished
assert.equal(m.current.state,'completed')
assert.equal(m.current.log.at(-1).text,'Grok 总结')
assert.ok(!(await mail('reply',{ticket:item.ticket,message:'重复'})).ok)
assert.ok((await mail('disconnect')).ok)
assert.ok(!(await mail('receive')).ok)
console.log('PASS: scoped read/send, revoke, Grok registration, Codex held session, one-use replies, correct final speaker')
b.dispose()

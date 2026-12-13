import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import {Bridge} from '../dsh-plugin/bridge.js'
import {Grok} from '../dsh-plugin/grok.js'
import {speakers} from '../dsh-plugin/meeting.js'

const desk='桌面协作台'
const id=randomUUID()
let direct=0,requests=0
const codex={
  async check(target){assert.equal(target,id)},
  async read(){direct++;return {busy:true}},
  async send(){direct++;throw Error('Cannot acquire a second writer')},
  dispose(){}
}
const g=new Grok({exe:''})
g.scan=async()=>{g.scanTime=Date.now()}
const b=new Bridge({sessionController:{}},codex,g)
b.snapshot=async()=>({busy:false})
b.send=async target=>{requests++;return {ticket:target}}
b.receipt=async target=>({done:true,reason:'completed',answer:'DSH '+target})
const m=b.meeting
const dispatch=(q,client=desk)=>b.dispatch(q,client)
const mail=(action,rest={})=>dispatch({op:'mail',action,...rest},'Grok')
const pair=await mail('open',{title:'测试桌面'})
const other=await mail('open',{title:'另一个窗口'})
const targets={dsh:'first',dsh2:'second',grok:pair.id,codex:id}
const config={op:'meeting',action:'start',targets,grants:targets,owner:'test',seats:Object.keys(targets),
  chair:'human',rounds:10,topic:'模拟验收',grokAuto:true,codexAuto:true}
const start=(opt={})=>dispatch({...config,...opt})
const poll=()=>dispatch({op:'meeting',action:'status',owner:config.owner})
const stop=()=>dispatch({op:'meeting',action:'stop',id:m.current.id,side:'codex'})
const attend=(side,action='wait',extra={})=>dispatch({op:'attend',action,meeting_id:m.current.id,
  ...(side==='grok'?{code:pair.code}:{target:id}),...extra},side==='grok'?'Grok':'Codex')
const waitFor=async cond=>{
  for(let i=0;i<400;i++){if(cond())return;await delay(10)}
  assert.fail('Timed out: '+m.current.note)
}
const untilTurn=async side=>{await waitFor(()=>m.current.attendance[side].turn);return attend(side)}
const post=(side,turn,message='仅文字建议')=>attend(side,'reply',{ticket:turn.ticket,message})
try{
  assert.equal((await start({grokAuto:'yes'})).ok,false)
  assert.equal((await start({grants:{...targets,codex:'different'}})).ok,false)
  for(const side of ['grok','codex']){
    const t={...targets,[side]:'@new'}
    assert.equal((await start({targets:t,grants:t})).ok,false)
  }
  const first=await start()
  assert.ok(first.ok)
  assert.equal(first.attendance.codex.state,'invited')
  assert.equal(first.attendance.grok.state,'invited')
  assert.equal((await attend('grok','wait',{code:other.code})).ok,false)
  assert.equal((await attend('codex','wait',{target:randomUUID()})).ok,false)
  assert.equal((await attend('codex','wait',{meeting_id:randomUUID()})).ok,false)
  assert.equal((await dispatch({op:'attend',meeting_id:first.id,action:'wait',target:id},'DSH')).ok,false)
  assert.equal((await attend('grok')).next,'wait')
  await delay(260)
  assert.equal(requests,0)
  assert.equal((await poll()).attendance.grok.state,'listening')
  assert.equal((await mail('receive',{code:pair.code})).ok,false)
  assert.equal((await attend('codex')).next,'wait')
  let old=null
  for(let round=1;round<=10;round++){
    for(const side of ['grok','codex']){
      const t=await untilTurn(side)
      assert.equal(t.next,'reply')
      assert.equal(t.round,round)
      assert.ok(t.text.includes('模拟验收'))
      assert.ok(t.text.includes(side==='grok'?'grok_attend':'bridge_attend'))
      assert.ok(!t.text.includes(pair.code))
      assert.equal((await poll()).attendance[side].state,'writing')
      assert.equal((await attend(side)).ok,false)
      assert.equal((await post(side,{ticket:randomUUID()})).ok,false)
      assert.equal((await post(side,t,' ')).ok,false)
      assert.equal((await post(side,t,'x'.repeat(16001))).ok,false)
      if(old)assert.equal((await post(side,old)).ok,false)
      const ack=await post(side,t,side+' 第 '+round+' 轮')
      assert.ok(ack.delivered)
      assert.equal(ack.next,round===10?'stop':'wait')
      assert.equal((await post(side,t)).ok,false)
      old=t
    }
  }
  await m.current.finished
  const result=await poll()
  assert.equal(result.state,'completed')
  assert.equal(result.count,40)
  assert.equal(requests,20)
  assert.equal(direct,0)
  assert.equal((await attend('codex')).next,'stop')
  assert.deepEqual(result.log.map(r=>r.side),Array.from({length:10},()=>config.seats).flat())
  assert.ok(!JSON.stringify(result).includes(pair.code))
  assert.equal((await dispatch({op:'meeting',action:'status'},'Grok')).attendance,undefined)
  console.log('PASS: 2 DSH + paired Grok + writer-owned Codex, 10 rounds, 40 turns; no other writer or duplicate')

  const duo={dsh:targets.dsh,codex:id}
  const codexOnly={seats:Object.keys(duo),targets:duo,grants:duo,grokAuto:false,chair:'codex',rounds:2}
  await start(codexOnly)
  assert.equal((await attend('codex','wait',{meeting_id:first.id})).ok,false)
  await attend('codex')
  const t=await untilTurn('codex')
  await post('codex',t)
  const last=await untilTurn('codex')
  assert.ok(last.text.includes('归纳共识'))
  assert.equal((await post('codex',last)).next,'stop')
  await m.current.finished
  assert.deepEqual(m.current.log.map(x=>x.side),[...speakers('codex',1,2,Object.keys(duo)),...speakers('codex',2,2,Object.keys(duo))])
  console.log('PASS: original Codex initiates and summarizes, old meeting rejected')

  await start({chair:'grok'})
  await attend('codex');await attend('grok')
  const unconfirmed=await untilTurn('grok')
  await stop();await m.current.finished
  assert.equal(m.current.state,'stopped')
  assert.equal((await post('grok',unconfirmed)).ok,false)
  assert.equal((await attend('codex')).next,'stop')
  assert.equal(g.jobs.size,0)
  await start(codexOnly)
  m.current.attendance.codex.deadline=Date.now()-1;m.changed()
  await m.current.finished
  assert.equal(m.current.state,'error')
  assert.equal(m.current.log.length,0)
  await start(codexOnly)
  await attend('codex')
  const expired=await untilTurn('codex')
  m.current.attendance.codex.deadline=Date.now()-1;m.changed()
  assert.equal((await post('codex',expired)).ok,false)
  await stop();await m.current.finished
  await start()
  await mail('disconnect',{code:pair.code});await m.current.finished
  assert.equal(m.current.state,'stopped')
  console.log('PASS: wrong seat, timeout, revoked grant, disconnect, stale and repeated replies')
}finally{b.dispose()}

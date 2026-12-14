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
const listen=(side,client=new AbortController(),extra={})=>attend(side,'wait',{hold:true,signal:client.signal,...extra})
const guarded=p=>Promise.race([p,new Promise((_,reject)=>setTimeout(()=>reject(Error('Missing event')),4000).unref())])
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

  // A reply in flight remains valid when both other windows lose their wait.
  const originalReceipt=b.receipt,receipt=Promise.withResolvers()
  const before=requests
  b.receipt=()=>receipt.promise
  const resumed=await start({rounds:1})
  const cx=new AbortController(),gx=new AbortController()
  const cWait=listen('codex',cx),gWait=listen('grok',gx)
  await waitFor(()=>requests===before+1)
  cx.abort();gx.abort()
  for(const response of await guarded(Promise.all([cWait,gWait])))assert.equal(response.ok,false)
  const paused=await poll()
  assert.equal(paused.state,'running')
  assert.match(paused.note,/重新接入/)
  for(const side of ['codex','grok'])assert.deepEqual(paused.attendance[side],{state:'disconnected'})
  b.receipt=originalReceipt
  receipt.resolve({done:true,reason:'completed',answer:'仅此一次'})
  await waitFor(()=>m.current.log.length===1)
  assert.equal(requests,before+1)
  assert.equal((await listen('codex',undefined,{meeting_id:first.id})).ok,false)
  assert.equal((await listen('codex',undefined,{target:randomUUID()})).ok,false)
  assert.equal((await listen('grok',undefined,{code:other.code})).ok,false)
  assert.equal((await attend('codex')).ok,false)
  const cx2=new AbortController(),secondWait=listen('codex',cx2)
  assert.equal((await poll()).attendance.codex.state,'listening')
  assert.equal((await listen('codex')).ok,false)
  assert.equal(requests,before+1)
  const firstTicket=await guarded(listen('grok'))
  assert.equal(firstTicket.next,'reply')
  assert.equal(requests,before+2)
  cx2.abort()
  assert.equal((await guarded(secondWait)).ok,false)
  assert.equal((await poll()).attendance.grok.state,'writing')
  assert.ok((await post('grok',firstTicket)).delivered)
  await waitFor(()=>m.current.log.length===3)
  assert.equal(m.current.attendance.codex.turn,null)
  const lastTicket=await guarded(listen('codex'))
  assert.equal(lastTicket.next,'reply')
  assert.equal((await post('codex',lastTicket)).next,'stop')
  await guarded(m.current.finished)
  assert.equal(m.current.id,resumed.id)
  assert.equal(m.current.state,'completed')
  assert.equal(m.current.log[0].text,'仅此一次')
  assert.deepEqual(m.current.log.map(e=>e.side),config.seats)
  assert.equal(new Set(m.current.log.map(e=>e.messageId)).size,4)
  assert.equal(direct,0)
  console.log('PASS: simultaneous disconnect, same-seat rejoin and exactly one receipt for each in-flight turn')

  // Interrupt on the ticket event, before the original waiter can receive it.
  for(const side of ['codex','grok']){
    const members={dsh:targets.dsh,[side]:targets[side]}
    await start({seats:Object.keys(members),targets:members,grants:members,chair:side,rounds:2,
      codexAuto:side==='codex',grokAuto:side==='grok'})
    const client=new AbortController(),a=m.current.attendance[side]
    const interrupt=()=>{if(a.turn&&!a.turn.received)client.abort()}
    m.changes.events.on('changed',interrupt)
    try{assert.equal((await guarded(listen(side,client))).ok,false)}
    finally{m.changes.events.off('changed',interrupt)}
    assert.equal(a.turn.received,false)
    const {ticket}=a.turn,deadline=a.deadline,prior=requests
    const lost=await poll()
    assert.equal(lost.attendance[side].state,'disconnected')
    assert.ok(lost.attendance[side].seconds>0)
    const turn=await guarded(listen(side))
    assert.equal(turn.ticket,ticket)
    assert.equal(a.deadline,deadline)
    assert.equal((await listen(side)).ok,false)
    assert.equal((await post(side,turn)).next,'wait')
    await waitFor(()=>m.current.log.length===1)
    // A client might finish its model turn without rearming the MCP wait.
    assert.deepEqual((await poll()).attendance[side],{state:'disconnected'})
    assert.equal(requests,prior)
    assert.equal((await post(side,turn)).ok,false)
    if(side==='codex'){
      const next=await guarded(listen(side))
      assert.equal(next.round,2)
      assert.notEqual(next.ticket,ticket)
      assert.equal(requests,prior+2)
      assert.equal((await post(side,next)).next,'stop')
    }else await stop()
    await guarded(m.current.finished)
    assert.equal(m.current.state,side==='codex'?'completed':'stopped')
    assert.equal((await listen(side)).next,'stop')
    assert.equal(g.jobs.size,0)
  }
  console.log('PASS: cancelled Codex/Grok waits preserve pending tickets and deadlines; missing rearm pauses until rejoin or stop')

  const send=b.send
  let attempts=0
  b.send=async(...args)=>++attempts===1?{deferred:true}:send(...args)
  await start({...codexOnly,chair:'human',rounds:1})
  const blocked=new AbortController(),blockedWait=listen('codex',blocked)
  await waitFor(()=>b.activity.events.listenerCount('changed')>0)
  blocked.abort()
  await guarded(blockedWait)
  b.activity.emit()
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(attempts,1)
  const replacement=new AbortController(),oldWait=listen('codex',replacement)
  // Reconnect before the cancelled call's finally block runs.
  replacement.abort()
  const activeWait=listen('codex')
  assert.equal((await guarded(oldWait)).ok,false)
  const final=await guarded(activeWait)
  assert.equal(final.next,'reply')
  assert.equal(attempts,2)
  assert.equal((await post('codex',final)).next,'stop')
  await guarded(m.current.finished)
  assert.equal(m.current.log.length,2)
  b.send=send
  console.log('PASS: deferred DSH send stays paused, immediate replacement wait survives old cancellation')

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

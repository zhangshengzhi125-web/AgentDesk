// Real stdio transports, private named pipe, no model or installed profile.
import {spawn} from 'node:child_process'
import {createServer} from 'node:net'
import {createInterface} from 'node:readline'
import {mkdirSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {randomUUID} from 'node:crypto'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'

const home=resolve('.build','wait-'+randomUUID().slice(-8))
const name='AgentDesk-'+randomUUID(),meeting_id=randomUUID()
const threadId=randomUUID(),code='a'.repeat(24),sessions=[],pipes=new Map()
mkdirSync(join(home,'AgentDesk'),{recursive:true})
writeFileSync(join(home,'AgentDesk','host.json'),JSON.stringify({name,supportsProjects:true}))
const connected=Promise.withResolvers(),dropped=Promise.withResolvers()
let requests=0
const server=createServer(s=>{
  s.on('error',()=>{})
  createInterface({input:s}).on('line',line=>{
    const q=JSON.parse(line)
    assert.equal(q.hold,true)
    assert.equal(q.progressToken,undefined)
    assert.equal(q._meta,undefined)
    const id=q.client+'-'+q.op+(q.scope?'-'+q.scope:'')
    assert(!pipes.has(id),'unexpected new wait')
    pipes.set(id,s)
    s.once('close',()=>{if(id==='Codex-standby-both')dropped.resolve()})
    if(++requests===6)connected.resolve()
  })
})
await new Promise(r=>server.listen('\\\\.\\pipe\\'+name,r))
function start(grok){
  const cp=spawn(resolve('plugins/agentdesk/AgentDesk.exe'),[grok?'--grok-mcp':'--mcp'],
    {cwd:home,windowsHide:true,env:{...process.env,AGENTDESK_DATA:home}})
  const events=[],done=Promise.withResolvers()
  const send=o=>cp.stdin.write(JSON.stringify({jsonrpc:'2.0',...o})+'\n')
  createInterface({input:cp.stdout}).on('line',l=>{
    const r=JSON.parse(l)
    if(r.method==='notifications/progress'){
      const {progressToken,progress,message}=r.params
      assert([0,'meeting','cancel'].includes(progressToken))
      assert(progress>(events.findLast(v=>v.progressToken===progressToken)?.progress??0))
      assert.match(message,/^等待原会话事件，已连接 \d+ 秒。$/)
      events.push(r.params)
    } else if(r.id>0){
      assert.equal(r.result?.isError,false,JSON.stringify([grok,r.id,r.result?.content]))
      assert.equal(JSON.parse(r.result.content[0].text).next,'stop')
      assert.notEqual(r.id,4)
      if(++done.count===(grok?2:3))done.resolve()
    }
  })
  done.count=0
  const call=(id,tool,args,progressToken)=>send({id,method:'tools/call',
    params:{name:(grok?'grok_':'bridge_')+tool,arguments:{...args,code:grok?code:undefined},
      _meta:{progressToken,threadId:grok?undefined:threadId}}})
  sessions.push({cp,events,send,done:done.promise,grok})
  send({id:0,method:'initialize',params:{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}}})
  send({method:'notifications/initialized'})
  call(1,'standby',{scope:'task'},0)
  call(2,'attend',{action:'wait',meeting_id},'meeting')
  if(!grok){
    call(3,'standby',{scope:'discussion'})
    call(4,'standby',{scope:'both'},'cancel')
  }
}
const deadline=setTimeout(()=>{throw Error('wait fixture timeout')},210000)
try{
  start(false);start(true)
  await connected.promise
  const started=Date.now()
  await delay(48000)
  sessions[0].send({method:'notifications/cancelled',params:{requestId:4}})
  await dropped.promise
  console.log('PASS: cancellation closed its wait pipe after the first progress update')
  await delay(92500)
  for(const [id,s] of pipes)if(id!=='Codex-standby-both')s.end('{"ok":true,"next":"stop"}\n')
  await Promise.all(sessions.map(s=>s.done))
  // Cross a fourth tick after completion to detect stale timers.
  await delay(46000-((Date.now()-started)%45000))
  for(const {events,grok} of sessions){
    for(const token of [0,'meeting']){
      const ticks=events.filter(e=>e.progressToken===token).map(e=>e.progress)
      assert.equal(ticks.length,3)
      assert(ticks.every((t,i)=>Math.abs(t-(i+1)*45)<5))
    }
    assert.equal(events.length,grok?6:7)
    console.log('PASS: '+(grok?'Grok':'Codex')+' standby and attend kept for 140s, no extra requests, no progress after result')
  }
  assert.equal(requests,6)
}finally{
  clearTimeout(deadline)
  for(const s of pipes.values())s.destroy()
  for(const {cp} of sessions)cp.stdin.end()
  server.close()
}

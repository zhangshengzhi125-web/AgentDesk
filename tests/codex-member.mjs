// Exercise the real MCP adapters and a private in-process fixture. No model,
// installed DSH service, workspace files or user configuration are accessed.
import {strict as assert} from 'node:assert'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {mkdirSync,writeFileSync} from 'node:fs'
import {createServer} from 'node:net'
import {join,resolve} from 'node:path'
import {createInterface} from 'node:readline'

const home=resolve('.build','codex-member-'+randomUUID().slice(-8))
const root=join(home,'AgentDesk'), name='AgentDesk-'+randomUUID()
const threadId=randomUUID(),project_id=randomUUID(),task_id=randomUUID(),ticket=randomUUID()
const development_scope='仅编辑 src/sample.js。\n仅可运行 node --test tests/sample.test.js。'
const wait={scope:'task',expected:threadId,project_id,development_scope}
const work={action:'claim',project_id,task_id}
const claim={next:'execute',project_id,task_id,ticket,development_scope,scope:'仅限样例项目',task:'测试样例'}
const standby='bridge_standby',worker='bridge_project_work'
mkdirSync(root,{recursive:true})
const advertise=supported=>writeFileSync(join(root,'host.json'),JSON.stringify({name,supportsProjects:true,supportsCodexMembers:supported}))
advertise(false)
const clients=[],requests=[]
let reply
const server=createServer(socket=>{
  createInterface({input:socket}).once('line',line=>{
    requests.push(JSON.parse(line))
    socket.end(JSON.stringify({ok:true,...reply})+'\n')
  })
})
await new Promise(r=>server.listen('\\\\.\\pipe\\'+name,r))
const timeout=setTimeout(()=>{throw Error('MCP adapter test timed out')},30000)
async function client(mode){
  const proc=spawn(resolve('plugins/agentdesk/AgentDesk.exe'),[mode],
    {cwd:home,windowsHide:true,env:{...process.env,AGENTDESK_DATA:home}})
  clients.push(proc)
  const lines=createInterface({input:proc.stdout})[Symbol.asyncIterator]()
  let id=0
  const send=o=>proc.stdin.write(JSON.stringify({jsonrpc:'2.0',...o})+'\n')
  const rpc=async(method,params)=>{
    send({id:++id,method,params})
    const line=await lines.next()
    assert(!line.done)
    const result=JSON.parse(line.value)
    assert.equal(result.id,id)
    assert.equal(result.error,undefined)
    return result.result
  }
  await rpc('initialize',{protocolVersion:'2025-06-18',capabilities:{},clientInfo:{name:'fixture',version:'1'}})
  send({method:'notifications/initialized'})
  const api=(await rpc('tools/list',{})).tools
  const call=(name,args,meta={threadId})=>rpc('tools/call',{name,arguments:args,_meta:meta})
  const rejected=async(name,args,meta)=>{
    const count=requests.length
    assert.equal((await call(name,args,meta)).isError,true)
    assert.equal(requests.length,count,'invalid request reached the service')
  }
  return {call,rejected,api}
}
try{
  const cx=await client('--mcp'),gx=await client('--grok-mcp')
  assert.deepEqual(cx.api.find(t=>t.name===worker).inputSchema.required,['action','project_id','task_id'])
  assert.equal(cx.api.find(t=>t.name===standby).inputSchema.properties.development_scope.maxLength,600)
  assert(!gx.api.some(t=>t.name===worker||t.inputSchema.properties.development_scope))
  await gx.rejected(worker,work)
  await gx.rejected('grok_standby',{...wait,code:'a'.repeat(24)})
  await cx.rejected(standby,wait)
  await cx.rejected(worker,work)
  console.log('PASS: Codex developer tool isolation and rejection of legacy services')

  advertise(true)
  const control='bridge_control'
  assert(cx.api.some(t=>t.name===control))
  assert(!gx.api.some(t=>t.name===control))
  await gx.rejected(control,{action:'status'})
  await cx.rejected(control,{action:'status'},{})
  for(const action of ['grant','revoke','accept','stop','panel'])await cx.rejected(control,{action})
  for(const key of ['op','client','target','source','confirmed','scope','route','owner','members'])
    await cx.rejected(control,{action:'status',[key]:'untrusted'})
  for(const value of [null,false,3,'','  ','a'.repeat(601),'a\0b','a\tb','a\u0080b','a\u202eb','a\u2068b']){
    await cx.rejected(standby,{...wait,development_scope:value})
  }
  for(const extra of [{scope:'both'},{project_id:undefined},{project_id:'old'},{expected:randomUUID()},
    {expected:undefined},{target:threadId},{recover:true}])await cx.rejected(standby,{...wait,...extra})
  await cx.rejected(standby,wait,{})
  await cx.rejected(worker,work,{})
  for(const extra of [{project_id:undefined},{project_id:'bad'},{task_id:'bad'},{target:threadId},{developer:true},
    {action:'unknown',ticket},{ticket},{message:'unexpected'},{action:'status'},{action:'status',ticket,message:'bad'},
    {action:'complete',ticket},{action:'fail',ticket,message:' '},{action:'cancelled',message:'x'},
    {action:'complete',ticket,message:'a'.repeat(12001)}])await cx.rejected(worker,{...work,...extra})
  await cx.rejected('bridge_review',work)
  await cx.rejected('bridge_review',{action:'claim',task_id,developer:true})
  console.log('PASS: development scope, thread ID, project ID, action and ticket validated before transport')

  async function invoke(tool,args,response){
    reply=response
    const count=requests.length
    const result=await cx.call(tool,args)
    assert.equal(result.isError,false,result.content[0].text)
    assert.deepEqual(JSON.parse(result.content[0].text),{ok:true,...reply})
    assert.equal(requests.length,count+1)
    const row=requests.at(-1)
    assert.equal(row.target,threadId)
    assert.equal(row.client,'Codex')
    return row
  }
  const command={action:'project_start',request_id:randomUUID(),grant_id:randomUUID(),seats:['w1','w2','w3'],goal:'fixture',criteria:'done'}
  assert.deepEqual(await invoke(control,command,{project:{state:'running'}}),{op:'control',target:threadId,client:'Codex',...command})
  console.log('PASS: backend management bound to Codex source, no delegated desktop-only operations or Grok access')
  const event={next:'claim',kind:'task',project_id,task_id}
  const wake=await invoke(standby,wait,event)
  assert.deepEqual(wake,{client:'Codex',op:'standby',hold:true,target:threadId,...wait})
  const request=await invoke(worker,work,claim)
  assert.deepEqual(request,{client:'Codex',op:'worker',target:threadId,developer:true,...work,ticket:null,message:null})
  for(const next of ['continue','cancel']){
    const status=await invoke(worker,{...work,action:'status',ticket},{next})
    assert.deepEqual(status,{...request,action:'status',ticket})
  }
  for(const action of ['complete','fail','cancelled']){
    const receipt=await invoke(worker,{...work,action,ticket,message:'样例'},{delivered:true,project_id,next:'stop',continue_project:action==='complete'})
    assert.deepEqual(receipt,{...request,action,ticket,message:'样例'})
  }
  await invoke(worker,work,{...claim,next:'review'})
  for(const bad of [{next:'other'},{project_id:randomUUID()},{task_id:randomUUID()},{scope:null},{development_scope:''},{ticket:null}]){
    reply={...claim,...bad}
    assert.equal((await cx.call(worker,work)).isError,true)
  }
  const old=await invoke(standby,{...wait,development_scope:undefined},event)
  assert(!Object.hasOwn(old,'development_scope'))
  const review=await invoke('bridge_review',{action:'claim',task_id},{next:'review',project_id,task_id,ticket,task:'文字资料'})
  assert(!Object.hasOwn(review,'developer')&&!Object.hasOwn(review,'project_id'))
  console.log('PASS: scoped Codex claim, status, receipt, malformed response rejection and read-only compatibility')
}finally{
  clearTimeout(timeout)
  for(const proc of clients)proc.stdin.end()
  server.close()
}

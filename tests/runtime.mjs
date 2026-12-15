import {stageInbox} from './stage-inbox.mjs'
import {spawn,spawnSync} from 'node:child_process'
import {resolve,join,dirname} from 'node:path'
import {fileURLToPath} from 'node:url'
import {mkdirSync,existsSync,readFileSync,writeFileSync,cpSync} from 'node:fs'
import net from 'node:net'
import {createServer} from 'node:http'
import {createInterface} from 'node:readline'
import assert from 'node:assert/strict'
import {setTimeout as delay} from 'node:timers/promises'
import {randomUUID} from 'node:crypto'

const root=resolve(dirname(fileURLToPath(import.meta.url)),'..')
const home=join(root,'.build','runtime-'+randomUUID().slice(0,8))
const exe=process.env.AGENTDESK_DSH_EXE||join(process.env.LOCALAPPDATA,'Programs','DeepSeek Harness','DeepSeek Harness.exe')
const cli=join(dirname(exe),'resources/app.asar/dsh/node_modules/@deepseek-ai/dsh-desktop-host/lib/cli.js')
const env={...process.env,GROK_HOME:join(home,'grok-test'),ELECTRON_RUN_AS_NODE:'1',DSH_HOME:home,AGENTDESK_DATA:home,CODEX_HOME:join(home,'codex-test'),BRIDGE_FIXTURE_LOCAL:'fixture'}
for(const key of Object.keys(env)) if (/API_KEY|^DEEPSEEK_/.test(key)) delete env[key]
mkdirSync(home,{recursive:true})
mkdirSync(env.CODEX_HOME,{recursive:true})
mkdirSync(env.GROK_HOME,{recursive:true})
const calledModels=[]
let script
let controlTurn
const checkedStages=[]
const model=createServer(async (req,res)=>{
  let input='';for await(const chunk of req)input+=chunk
  if(req.url.endsWith('/chat/completions'))calledModels.push(JSON.parse(input).model)
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  if(req.url.endsWith('/responses')){
    const item={type:'message',id:'msg_1',role:'assistant',content:[{type:'output_text',text:'Codex 本地联调成功',annotations:[]}],status:'completed',phase:'final_answer'}
    const response={id:'resp_'+Date.now(),object:'response',output:[item],status:'completed',created_at:Math.floor(Date.now()/1000),model:'gpt-5.4',usage:{input_tokens:20,output_tokens:4,total_tokens:24}}
    for(const row of [{type:'response.created',response:{...response,status:'in_progress',output:[]}},
      {type:'response.output_item.added',item:{...item,status:'in_progress',content:[]},output_index:0},
      {type:'response.output_text.delta',item_id:'msg_1',output_index:0,content_index:0,delta:item.content[0].text},
      {type:'response.output_item.done',item,output_index:0},{type:'response.completed',response}]) {
      res.write('event: '+row.type+'\ndata: '+JSON.stringify(row)+'\n\n');await delay(45)
    }
    res.end();return
  }
  let answer='窗口同步成功'
  if(controlTurn&&req.url.endsWith('/chat/completions')){
    const result=controlTurn(JSON.parse(input))
    if(result?.action){
      const call={index:0,id:'call_'+randomUUID().replaceAll('-',''),type:'function',
        function:{name:'bridge_control',arguments:JSON.stringify(result)}}
      for(const [delta,finish_reason] of [[{role:'assistant',tool_calls:[call]},null],[{},'tool_calls']]){
        res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'bridge-demo',
          created:1000,choices:[{index:0,delta,finish_reason}]})+'\n\n')
      }
      res.end('data: [DONE]\n\n')
      return
    }
    if(result)answer=result
  }
  if(script&&req.url.endsWith('/chat/completions')){
    const [stage,reply]=script.shift()??['unexpected','【阻塞】未预期的请求']
    const messages=JSON.parse(input).messages
    const latest=JSON.stringify(messages.findLast(m=>m.role==='user'&&JSON.stringify(m.content).includes('【自动项目协作】'))?.content??'')
    if(!latest.includes('【'+stage+'】'))console.log('Unexpected project messages',messages.map(m=>[m.role,JSON.stringify(m).includes('【'+stage+'】')]))
    checkedStages.push(latest.includes('【'+stage+'】')?stage:'unmatched '+stage)
    answer=typeof reply==='function'?await reply(latest):reply
  }
  for (const [delta,finish_reason] of [[{role:'assistant',content:answer.slice(0,2)},null],[{content:answer.slice(2)},null],[{},'stop']]) {
    res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:'bridge-demo',created:1000,choices:[{index:0,delta,finish_reason}]})+'\n\n')
    await delay(120)
  }
  res.end('data: [DONE]\n\n')
})
await new Promise(r=>model.listen(0,'127.0.0.1',r))
const url='http://127.0.0.1:'+model.address().port+'/v1'
writeFileSync(join(env.CODEX_HOME,'config.toml'),['model = "gpt-5.4"','model_provider = "bridge_fixture"','[model_providers.bridge_fixture]','name = "Bridge Fixture"','wire_api = "responses"','requires_openai_auth = false','base_url = "'+url+'"'].join('\n'))
writeFileSync(join(env.GROK_HOME,'config.toml'),['[models]','default="fixture"','[model.fixture]','model="fixture"','name="Test Grok"','base_url="'+url+'"','env_key="BRIDGE_FIXTURE_LOCAL"','api_backend="chat_completions"','context_window=120000','[endpoints]','xai_api_base_url="'+url+'"'].join('\n'))
const options={cwd:home,windowsHide:true,env,encoding:'utf8'}
const base=['--expose-internals',cli,'web']
const help=spawnSync(exe,[...base,'--help'],options)
assert.equal(help.status,0,help.stderr)
const profile=join(home,'profiles','web'),folder=join(profile,'node_modules','@local')
mkdirSync(folder,{recursive:true})
cpSync(process.env.BRIDGE_TEST_DSH_PLUGIN||join(root,'dsh-plugin'),join(folder,'agentdesk'),{recursive:true,dereference:true})
// Never let tests use a configured live inbox.
const localConfig=join(folder,'agentdesk','local.json')
const machine=existsSync(localConfig)?JSON.parse(readFileSync(localConfig,'utf8').replace(/^\uFEFF/,'')):{}
delete machine.xiaoge
stageInbox(folder,home)
writeFileSync(localConfig,JSON.stringify(machine))
machine.mockInbox=true
const pkg=JSON.parse(readFileSync(join(profile,'package.json')))
pkg.dsh.profile.bundles.push('@local/agentdesk')
writeFileSync(join(profile,'package.json'),JSON.stringify(pkg))
const fixture=join(folder,'fixture')
mkdirSync(fixture,{recursive:true})
writeFileSync(join(fixture,'package.json'),JSON.stringify({name:'@local/fixture',version:'1.0.0',type:'module',main:'index.js'}))
writeFileSync(join(fixture,'index.js'),[
  "export const inject=['sessionController']",
  "export function apply(ctx){setTimeout(async()=>{try{",
  "const c=ctx.sessionController;for (const title of ['桥接测试 A','桥接测试 B']){",
  "const {sessionId}=await c.create({cwd:process.cwd()}); await c.rename({sessionId,title})}",
  "console.error('fixture ready')",
  "}catch(e){console.error('fixture error',e.message)}},750)}"
].join('\n'))
writeFileSync(join(profile,'cordis.patch.yml'),[
  "- insert:\n    - id: bridge-test\n      name: '@local/fixture'",
  "- id: llm-pi-ai\n  config:\n    providers:\n      local-test:\n        api: openai-completions\n        baseURL: http://127.0.0.1:"+model.address().port+"/v1\n        apiKeyEnv: BRIDGE_FIXTURE_LOCAL\n        models:\n          - id: bridge-demo\n            name: Test\n            input: [text]",
  "      second-route:\n        api: openai-completions\n        baseURL: http://127.0.0.1:"+model.address().port+"/v1\n        apiKeyEnv: BRIDGE_FIXTURE_LOCAL\n        models:\n          - id: bridge-alt\n            name: Test B\n            input: [text]",
  "- id: agent-default-model\n  config: {provider: local-test, model: bridge-demo}",
].join('\n')+'\n')
let child=spawn(exe,[...base,'--host','127.0.0.1','--port','0','--no-open'],options)
let log=''
for(const pipe of [child.stdout,child.stderr]) pipe.on('data',s=>log+=s.toString())
const file=join(home,'AgentDesk','host.json')
let name
const call=(op,rest={})=>new Promise((res,rej)=>{
  let data=''
  const s=net.createConnection('\\\\.\\pipe\\'+name,()=>s.write(JSON.stringify({op,side:'dsh',client:'desktop',...rest})+'\n'))
  s.setTimeout(10000,()=>s.destroy(Error('Timeout')))
  s.on('data',buf=>data+=buf)
  s.on('error',rej)
  s.on('end',()=>{try{res(JSON.parse(data))}catch(e){rej(e)}})
})
// Exercise the actual DSH tool runner. Only the model is simulated, so the
// caller's session ID must come from the host and not from tool arguments.
async function checkControl(caller,target){
  const control=(action,options={})=>call('control',{side:undefined,action,...options})
  const initial=await control('panel')
  assert.ok(initial.ok,initial.error)
  const {instance,revision}=initial
  const {route}=await call('read',{id:target.id})
  const scope='Fixture only '+randomUUID()
  const approved=await control('grant',{instance,revision,confirmed:true,scope,
    project:false,meeting:false,task:true,rounds:1,limit:1,retries:0,parallel:1,leadAuto:false,independent:false,
    sheet:'',report:'',participants:[{side:'dsh',id:target.id,route}]})
  assert.ok(approved.ok,approved.error)
  const topic='Test bridge_control '+randomUUID()
  const task='Report sample '+randomUUID()
  const request_id=randomUUID(),grant_id=approved.policy.id
  const calls=[]
  let error,delivered=0
  controlTurn=({messages,tools})=>{
    // The host can append a separate user-role reminder after our prompt.
    const user=messages.filter(m=>m.role==='user').map(m=>JSON.stringify(m.content))
      .findLast(s=>s.includes(topic)||s.includes(task))
    if(user?.includes(task)){
      delivered++
      if(!user.includes(scope))error='Approved scope missing from task'
      return 'Synthetic task complete'
    }
    if(!user?.includes(topic))return
    if(!tools?.some(t=>t.function?.name==='bridge_control')){
      error='DSH did not advertise bridge_control'
      return 'No tool'
    }
    const receipt=JSON.stringify(messages.findLast(m=>m.role==='tool')?.content||'')
    if(calls.length===0){
      calls.push('status')
      return {action:'status'}
    }
    if(calls.length===1){
      if(!receipt.includes(grant_id)||!receipt.includes('w1')){
        error='Unexpected status receipt '+receipt.slice(0,220)
        return 'Status failed'
      }
      calls.push('assign')
      return {action:'assign',seat:'w1',task,request_id,grant_id}
    }
    if(!receipt.includes(request_id))error='Unexpected assignment receipt '+receipt.slice(0,220)
    calls.push('ack')
    return 'Synthetic control complete'
  }
  const watch=net.createConnection('\\\\.\\pipe\\'+name,()=>watch.write(JSON.stringify({
    op:'subscribe',owner:randomUUID(),client:'desktop',desk:true})+'\n'))
  const lines=createInterface({input:watch}),stream=lines[Symbol.asyncIterator]()
  const timer=setTimeout(()=>{lines.close();watch.destroy()},20000)
  try{
    const first=JSON.parse((await stream.next()).value)
    assert.equal(first.control,true)
    assert.equal(first.controlRevision,approved.revision)
    const sent=await call('send',{id:caller.id,pin:{side:'dsh',id:caller.id,route:caller.route},text:topic})
    assert.ok(sent.ok,sent.error)
    for(;;){
      const event=await stream.next()
      if(error)assert.fail(error)
      assert.ok(!event.done,'No completion event: '+calls.join(','))
      const data=JSON.parse(event.value)
      if(data.revision<=first.revision&&!calls.includes('ack'))continue
      const snapshot=await control('panel')
      assert.ok(snapshot.ok,snapshot.error)
      const row=snapshot.tasks.find(t=>t.id===request_id)
      if(!row||row.state!=='reported'||!calls.includes('ack'))continue
      const callerView=await call('read',{id:caller.id})
      if(callerView.busy||!callerView.messages.some(m=>m.text==='Synthetic control complete'))continue
      assert.equal(data.instance,instance)
      assert.ok(data.revision>first.revision)
      assert.ok(snapshot.activity.some(e=>e.request_id===request_id&&e.actor.endsWith(caller.id.slice(-6))))
      assert.equal(row.summary,'Synthetic task complete')
      const dest=await call('tasks',{action:'status',id:target.id})
      assert.equal(dest.items.filter(item=>item.task_id===request_id&&item.state==='reported').length,1)
      break
    }
    assert.equal(delivered,1)
    assert.deepEqual(calls,['status','assign','ack'])
    console.log('PASS: DSH native bridge_control status and assign, original caller, one task and desktop events')
  }finally{
    controlTurn=null
    clearTimeout(timer)
    watch.destroy()
    const revoked=await control('revoke',{instance,id:grant_id,confirmed:true})
    assert.ok(revoked.ok,revoked.error)
    assert.equal(revoked.policy,null)
  }
}
let mcp
async function checkMcp() {
  const program=process.env.BRIDGE_TEST_PROGRAM||join(root,'plugins/agentdesk/AgentDesk.exe')
  mcp=spawn(program,['--mcp'],{cwd:home,windowsHide:true,env:{...process.env,AGENTDESK_DATA:home}})
  let n=0
  let lines=createInterface({input:mcp.stdout})[Symbol.asyncIterator]()
  const rpc=async(method,params)=>{
    mcp.stdin.write(JSON.stringify({jsonrpc:'2.0',method,id:++n,params})+'\n')
    const msg=JSON.parse((await lines.next()).value)
    if(msg.error||msg.result?.isError)throw Error(JSON.stringify(msg).slice(0,250))
    return msg.result
  }
  const run=async(name,args)=>JSON.parse((await rpc('tools/call',{name,arguments:args})).content[0].text)
  await rpc('initialize',{protocolVersion:'2025-06-18'})
  const windows=await run('dsh_windows',{})
  assert.ok(windows.items.length>=2)
  const window_id=windows.items.find(t=>t.id!==windows.selected).id
  await run('dsh_window_select',{window_id})
  const sent=await run('dsh_window_send',{window_id,message:'从 Codex 发来的测试',wait_seconds:6})
  const read=await run('dsh_window_read',{window_id})
  console.log('MCP to DSH:',sent.done,sent.answer,read.messages.map(m=>[m.role,m.text.slice(0,75)]))
  assert.ok(read.messages.some(m=>m.text.includes('从 Codex 发来的测试')))
  assert.equal(sent.answer,'窗口同步成功')
  assert.ok(read.messages.some(m=>m.text==='窗口同步成功'))
  if(process.argv.includes('--trio')){
    const proposal=await run('bridge_meeting',{action:'propose',topic:'测试两轮',rounds:2})
    assert.ok(proposal.proposal)
    const targets={dsh:window_id,codex:'@new',grok:'@new'}
    const state=await call('meeting',{action:'start',targets,grants:targets,owner:'test',topic:'测试两轮',rounds:2,chair:'codex',proposal:proposal.proposal})
    assert.ok(state.ok,state.error)
    let result=state,prev=''
    for(let i=0;i<130&&result.state==='running';i++){
      await delay(700)
      result=await call('meeting',{action:'status',owner:'test'})
      if(prev!==result.note){console.log('Trio:',result.round,result.count,result.note);prev=result.note}
    }
    assert.equal(result.state,'completed')
    assert.deepEqual(result.log.map(x=>x.side),['codex','dsh','grok','dsh','grok','codex'])
    assert.equal(result.log.at(-1).text,'Codex 本地联调成功')
    assert.equal(result.log[4].text,'窗口同步成功')
    assert.equal((await call('read',{side:'grok',id:result.targets.grok})).messages.filter(x=>x.role==='assistant').length,2)
    console.log('PASS: three local clients, two rounds, six responses, no seventh turn')
    mcp.stdin.end()
    mcp=spawn(program,['--grok-mcp'],{cwd:home,windowsHide:true,env:{...process.env,AGENTDESK_DATA:home}})
    lines=createInterface({input:mcp.stdout})[Symbol.asyncIterator]()
    await rpc('initialize',{protocolVersion:'2025-06-18'})
    const names=(await rpc('tools/list',{})).tools.map(t=>t.name)
    assert.deepEqual(names.sort(),['bridge_contact','bridge_dispatch','bridge_meeting','grok_attend','grok_mail','grok_standby','grok_work'])
    const pair=await run('grok_mail',{action:'open',title:'Grok 桌面收件测试'})
    assert.ok(pair.code)
    const selected=await call('select',{side:'grok',id:pair.id})
    assert.ok(selected.ok)
    const queued=await call('send',{side:'grok',id:pair.id,text:'收件测试'})
    assert.ok(queued.queued)
    const receive=await run('grok_mail',{action:'receive',code:pair.code})
    assert.ok(receive.text.includes('收件测试'))
    assert.ok((await run('grok_mail',{action:'reply',code:pair.code,ticket:receive.ticket,message:'收到'})).delivered)
    assert.equal((await call('read',{side:'grok',id:pair.id})).messages.at(-1).text,'收到')
    console.log('PASS: Grok desktop MCP tool isolation, paired message, receipt and reply')
    // Drive the two original-window clients through the installed transport.
    // This entire host is under a temporary DSH home with loopback models.
    const original=spawn(program,['--mcp'],{cwd:home,windowsHide:true,env:{...process.env,AGENTDESK_DATA:home}})
    const replies=createInterface({input:original.stdout})[Symbol.asyncIterator]()
    try{
      const wired={dsh:window_id,grok:pair.id,codex:result.targets.codex}
      const begin=await call('meeting',{action:'start',targets:wired,grants:wired,owner:'auto',topic:'桌面接入联调',rounds:2,chair:'human',grokAuto:true,codexAuto:true})
      assert.ok(begin.ok,begin.error)
      let seq=0
      const onCodex=async(args,threadId=wired.codex)=>{
        original.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method:'tools/call',
          params:{name:'bridge_attend',arguments:{meeting_id:begin.id,...args},_meta:{threadId}}})+'\n')
        const {result}=JSON.parse((await replies.next()).value)
        if(result.isError)throw Error(result.content[0].text)
        return JSON.parse(result.content[0].text)
      }
      await assert.rejects(onCodex({action:'wait'},randomUUID()),/场次或目标窗口/)
      const onGrok=args=>run('grok_attend',{meeting_id:begin.id,code:pair.code,...args})

      const attend=async(fn,side)=>{
        for(let i=1;i<=2;i++){
          const item=await fn({action:'wait'})
          assert.equal(item.next,'reply')
          assert.equal(item.round,i)
          assert.ok(item.text.includes('窗口同步成功'))
          if(side==='Codex')assert.ok(item.text.includes('Grok 联调回复'))
          const ack=await fn({action:'reply',ticket:item.ticket,message:side+' 联调回复 '+i})
          assert.equal(ack.next,i===2?'stop':'wait')
        }
      }
      await Promise.all([attend(onGrok,'Grok'),attend(onCodex,'Codex')])

      const finished=await call('meeting',{action:'status',owner:'auto'})
      assert.equal(finished.state,'completed',finished.note)
      assert.deepEqual(finished.log.map(v=>v.side),['dsh','grok','codex','dsh','grok','codex'])
      console.log('PASS: separate Grok/Codex native MCP adapters, 2 rounds on real DSH; wrong thread rejected')
    }finally{original.stdin.end()}
    if(process.argv.includes('--standby')){
      const {standby}=await import('./standby-runtime.mjs')
      await standby({machine,program,home,env,call,name,run,pair,targets:{dsh:window_id,codex:result.targets.codex,grok:pair.id},
        fixtureStages:steps=>{script=steps;checkedStages.length=0}})
    }
    // A real monitor process receives only events; this test acts as the host model.
    const monitor=spawn(program,['--grok-monitor',pair.id],{windowsHide:true,env:{...process.env,AGENTDESK_DATA:home}})
    const stream=createInterface({input:monitor.stdout})[Symbol.asyncIterator]()
    const subscription=net.createConnection('\\\\.\\pipe\\'+name,()=>subscription.write(JSON.stringify({op:'subscribe',owner:'listener',client:'desktop'})+'\n'))
    const events=createInterface({input:subscription})[Symbol.asyncIterator]()
    const limit=setTimeout(()=>{monitor.kill();subscription.destroy()},30000)
    const taskState=async (id,side)=>call('tasks',{action:'status',side,id})
    async function notified(get,ready){
      for(;;){
        const v=await get()
        if(ready(v))return v
        const n=await events.next()
        assert.ok(!n.done,'event stream closed before expected delivery')
      }
    }
    try{
      await events.next()
      await notified(()=>taskState(pair.id,'grok'),s=>s.monitor)
      const duo={dsh:window_id,grok:pair.id}
      const begun=await call('meeting',{action:'start',targets:duo,grants:duo,seats:['dsh','grok'],owner:'fixture-watch',topic:'隔离事件测试',rounds:2,chair:'human',grokAuto:true})
      assert.ok(begun.ok,begun.error)
      for(let i=1;i<=2;i++){
        const event=await stream.next()
        assert.equal(event.value,'DSH meeting_id='+begun.id+' grok_attend')
        const receive=await run('grok_attend',{meeting_id:begun.id,code:pair.code,action:'wait'})
        assert.equal(receive.round,i)
        const response=await run('grok_attend',{meeting_id:begun.id,code:pair.code,action:'reply',ticket:receive.ticket,message:'event '+i})
        assert.equal(response.next,'stop')
      }
      const finished=await notified(()=>call('meeting',{action:'status'}),v=>v.state!=='running')
      assert.equal(finished.count,4)
      assert.equal(new Set(finished.log.map(r=>r.messageId)).size,4)
      assert.equal(finished.loadedVersion,'5.1.0')
      console.log('PASS: local monitor, two notifications, four unique statements, real DSH host, simulated Grok responder')
      const info=await call('read',{id:window_id})
      const task_id=randomUUID()
      const assigned=await call('tasks',{action:'assign',id:window_id,side:'dsh',grant:window_id,route:info.route,archive:true,task_id,task:'仅回复文字'})
      assert.ok(assigned.ok,assigned.error)
      const reported=await notified(()=>taskState(window_id,'dsh'),v=>v.items?.length&&!v.pending)
      assert.equal(reported.items[0].state,'reported',reported.items[0].report)
      assert.equal(readFileSync(join(home,'AgentDesk','receipts',task_id+'.txt'),'utf8'),'窗口同步成功')
      console.log('PASS: direct task, original DSH thread, native completion and archived receipt')
      if(machine.mockInbox){
        const grant=await call('tasks',{action:'authorize',id:pair.id,side:'grok',grant:pair.id,from:'codex',source:result.targets.codex})
        assert.ok(grant.ok,grant.error)
        const delegated=randomUUID()
        const data={op:'dispatch',client:'Codex',target:result.targets.codex,grant_id:grant.dispatcher.grant_id,task_id:delegated}
        const offer=await call('dispatch',{...data,action:'assign',task:JSON.stringify({title:'本地示例',sheet:join(home,'sample.md'),read:'样例',report:home,stop:'只读'})})
        assert.ok(offer.ok,offer.error)
        assert.equal((await stream.next()).value,'DSH task_id='+delegated+' grok_work')
        const item=await run('grok_work',{action:'claim',code:pair.code,task_id:delegated})
        assert.equal(item.next,'execute')
        const ack=await run('grok_work',{action:'complete',code:pair.code,ticket:item.ticket,task_id:delegated,message:'fixture'})
        assert.ok(ack.delivered)
        assert.equal((await call('dispatch',{...data,action:'status'})).report,'fixture')
        assert.ok((await call('tasks',{action:'revoke',id:pair.id,side:'grok',grant_id:grant.dispatcher.grant_id})).ok)
        assert.equal((await call('dispatch',{...data,action:'status'})).ok,false)
        console.log('PASS: grant, Grok monitor, MCP claim and completion through simulated inbox, revoke')
      }
    }finally{clearTimeout(limit);subscription.destroy();monitor.kill()}
  }
  mcp.stdin.end()
}
try {
  for(let i=0;i<75&&child.exitCode===null;i++){
    if (existsSync(file)&&log.includes('fixture ready'))break
    await delay(200)
  }
  console.log('Fixture',home)
  assert.ok(existsSync(file),'DSH pipe unavailable')
  name=JSON.parse(readFileSync(file)).name
  const rows=await call('list',{refresh:true})
  console.log(JSON.stringify(rows).slice(0,600))
  assert.ok(rows.items?.length>=2,'expected two windows')
  const [a,b]=rows.items
  assert.ok((await call('select',{id:a.id})).ok)
  const page=await call('read',{id:a.id})
  console.log('read',page.ok,page.busy,page.error)
  assert.ok(page.ok)
  assert.ok((await call('select',{id:b.id})).ok)
  assert.equal((await call('send',{id:a.id,text:'wrong window'})).ok,false)
  const sent=await call('send',{id:b.id,text:'中文联调'})
  console.log('send',sent.ok,sent.error)
  assert.ok(sent.ok)
  await delay(1100)
  const after=await call('read',{id:b.id})
  console.log('message keys',after.messages?.map(m=>[m.role,m.text.slice(0,80)]))
  assert.ok(after.messages.some(m=>m.text.includes('中文联调')))
  assert.equal((await call('read',{id:a.id})).messages.length,0)
  console.log('PASS: real DSH list, switch, send, read and target isolation')
  if(process.argv.includes('--control'))await checkControl(a,b)
  if (!process.argv.includes('--ui-only')) await checkMcp()
  if(process.argv.includes('--wpf')){
    const ui=spawn(join(root,'.build','Checks.exe'),['--meeting'],{cwd:root,windowsHide:true,env:{...process.env,AGENTDESK_DATA:home}})
    ui.stdout.on('data',x=>console.log(x.toString()))
    ui.stderr.on('data',x=>console.log(x.toString().slice(-500)))
    assert.equal(await new Promise(r=>ui.on('exit',r)),0)
  }
  if(process.argv.includes('--work')){
    const work=(action,opt={})=>call('work',{action,...opt})
    const prevSelection=(await call('list')).selected
    const opt=await work('options',{id:a.id})
    console.log('Options',opt.ok,opt.providers?.map(r=>r.id),opt.projects?.length,opt.route,opt.error)
    assert.equal(opt.route.model,'bridge-demo')
    const before=opt.route
    const route={provider:'second-route',model:'bridge-alt'}
    const available=await work('models',{provider:route.provider})
    assert.equal(available.items[0].id,route.model)
    const create=await work('create',{path:home,title:'评审窗口',route})
    assert.ok(create.ok,create.error)
    const id=create.id
    const again=await work('options',{id})
    assert.deepEqual(again.route,route)
    const secondProject=join(home,'SecondProject')
    mkdirSync(secondProject)
    const second=await work('create',{path:secondProject,title:'另一个项目',route:before})
    assert.ok(second.ok,second.error)
    const other=await work('options',{id:second.id})
    assert.equal(other.project.toLowerCase(),secondProject.toLowerCase())
    const workspaceId=other.projects.find(w=>w.path.toLowerCase()===home.toLowerCase()).id
    const same=await work('create',{workspaceId,title:'同项目独立会话',route})
    assert.ok(same.ok&&same.id!==id,same.error)
    assert.equal((await work('options',{id:same.id})).project.toLowerCase(),home.toLowerCase())
    assert.ok(!(await work('options',{client:'Codex',id})).ok)
    assert.ok(!(await work('set',{client:'Grok',id,expected:route,route:before})).ok)
    assert.ok(!(await work('set',{id,expected:route,route:{provider:'second-route',model:'not-available'}})).ok)
    console.log('PASS: same-project and cross-project tasks, desktop-only model changes, unavailable model rejection')
    const list=await call('list',{refresh:true})
    assert.ok(list.items.some(i=>i.id===id&&i.route.model===route.model&&i.title==='评审窗口'))
    assert.deepEqual((await work('options')).route,before)
    assert.deepEqual((await work('options',{id:a.id})).route,before)
    assert.equal(list.selected,prevSelection)
    const pin={id,side:'dsh',route}
    assert.ok(!(await call('send',{id:a.id,pin,text:'wrong'})).ok)
    assert.ok(!(await call('send',{id,pin:{...pin,route:before},text:'wrong model'})).ok)
    const tracked=calledModels.length
    const results=await Promise.all([call('send',{id,pin,text:'模型测试'}),call('send',{id:a.id,pin:{id:a.id,side:'dsh',route:before},text:'原路由并行'})])
    assert.ok(results.every(r=>r.ok),JSON.stringify(results))
    // Windows can defer starting a new session while WPF fixtures are closing.
    // Wait for both replies instead of assuming a fixed execution time.
    let separated=[]
    for(let n=0;n<80;n++){
      const [first,other]=await Promise.all([call('read',{id}),call('read',{id:a.id})])
      separated=first.messages
      if(!first.busy&&!other.busy&&[separated,other.messages].every(list=>list.some(m=>m.text==='窗口同步成功')))break
      await delay(200)
    }
    assert.deepEqual(new Set(calledModels.slice(tracked)),new Set(['bridge-alt','bridge-demo']))
    assert.ok((await call('read',{id:a.id})).messages.some(m=>m.text==='窗口同步成功'))
    assert.ok(separated.some(m=>m.text==='窗口同步成功')&&!separated.some(m=>m.text.includes('原路由并行')))
    assert.equal((await call('list')).selected,prevSelection)
    const seats=['dsh','dsh2'],targets={dsh:a.id,dsh2:id}
    const started=await call('meeting',{action:'start',targets,grants:targets,owner:'models',seats,topic:'双模型轮流评审',rounds:2,chair:'dsh2',routes:{dsh:before,dsh2:route}})
    assert.ok(started.ok,started.error)
    assert.ok(!(await work('set',{id,route:before,expected:route})).ok)
    let progress=started
    for(let n=0;n<55&&progress.state==='running';n++){
      await delay(350);progress=await call('meeting',{action:'status',owner:'models'})
    }
    assert.equal(progress.state,'completed',progress.note)
    assert.deepEqual(progress.log.map(m=>m.side),['dsh2','dsh','dsh','dsh2'])
    assert.deepEqual(calledModels.slice(-4),['bridge-alt','bridge-demo','bridge-demo','bridge-alt'])
    console.log('PASS: two concurrent routes and two rounds of separate DSH models with second session summarizing')
    if(process.argv.includes('--project')){
      script=[['拆分计划',JSON.stringify({items:[{title:'页码',task:'检查末页',owner:'a'}]})],
        ['执行','已检查首页'],['交叉复核','{"decision":"rework","reason":"请补充末页"}'],
        ['返工','已补测末页'],['交叉复核','{"decision":"pass","reason":"复验通过"}'],['项目总结','验收材料已齐备']]
      const project=(action,extra={})=>call('project',{action,...extra})
      const seat=(id,route)=>({side:'dsh',id,route})
      const runProject=async(action,members,limit,parallel,opts={})=>{
        const stages=script.map(r=>r[0])
        checkedStages.length=0
        const begin=await project(action,{confirmed:true,goal:'隔离分页复核',scope:'仅测试数据',criteria:'末页验证通过',
          members,limit,retries:1,parallel,...opts})
        assert.ok(begin.ok,begin.error)
        const sock=net.createConnection('\\\\.\\pipe\\'+name,()=>sock.write(JSON.stringify({op:'subscribe',client:'desktop',owner:randomUUID()})+'\n'))
        sock.setTimeout(35000,()=>sock.destroy(Error('project events timed out')))
        let state
        try{
          for await(const line of createInterface({input:sock})){
            state=await project('status')
            if(!['waiting','running'].includes(state.state))break
          }
        }finally{sock.destroy();script=null}
        assert.equal(state.state,'review',state.note)
        assert.deepEqual(checkedStages,stages)
        assert.equal(state.summary,'验收材料已齐备')
        assert.equal((await project('accept',{id:begin.id,revision:state.revision})).state,'accepted')
        return state
      }
      const members={lead:seat(same.id,route),a:seat(a.id,before),b:seat(id,route)}
      assert.equal((await runProject('start',members,1)).items[0].attempt,2)
      console.log('PASS: project across three isolated DSH sessions, one repair, peer review, summary and manual acceptance')
      script=[['拆分计划',JSON.stringify({items:[{title:'页码',task:'检查末页',owner:'a',reviewer:'b',paths:[],dependsOn:[]}]})],
        ['执行','已检查首页'],['交叉复核','{"decision":"blocked","reason":"缺少末页验证"}'],
        ['协调介入','{"decision":"add","extra":1,"reason":"补齐末页验证，无需改动文件"}'],
        ['返工','已补测末页'],['交叉复核','{"decision":"pass","reason":"复验通过"}'],['项目总结','验收材料已齐备']]
      const resolved=await runProject('startIndependent',members,1,1,{retries:0,independent:true,leadAuto:true})
      assert.equal(resolved.items[0].coordination[0].decision,'add')
      assert.equal(resolved.items[0].extraRetries,1)
      assert.equal(resolved.items[0].history[0].review,'缺少末页验证')
      assert.equal(resolved.items[0].attempt,2)
      console.log('PASS: coordinator adds one repair after blocked verdict in isolated DSH, retaining old evidence')
      for(const key of 'cdefg'){
        const slot=await work('create',{workspaceId,title:'隔离窗口 '+key,route})
        assert.ok(slot.ok,slot.error)
        members[key]=seat(slot.id,route)
      }
      const items=['ag','bf','ce','da'].map(([owner,reviewer])=>({
        title:'页码'+owner,owner,reviewer,task:'检查末页 '+owner
      }))
      script=[['拆分计划',JSON.stringify({items})],...items.flatMap(({owner,reviewer})=>[
        ['执行','完成检查 '+owner],['交叉复核',JSON.stringify({decision:'pass',reason:'复验通过 '+reviewer})]
      ]),['项目总结','验收材料已齐备']]
      const group=await runProject('startGroup',members,items.length)
      assert.deepEqual(group.items.map(i=>i.owner+i.reviewer),['ag','bf','ce','da'])
      for(const {owner,reviewer} of items){
        const hasReply=async(key,value)=>(await call('read',{id:members[key].id})).messages.some(m=>m.role==='assistant'&&m.text===value)
        assert.ok(await hasReply(owner,'完成检查 '+owner))
        assert.ok(await hasReply(reviewer,JSON.stringify({decision:'pass',reason:'复验通过 '+reviewer})))
      }
      console.log('PASS: eight DSH sessions with four distinct tasks, verified replies in every assigned execution and review window')
      // No model is allowed to reply until all four HTTP requests have arrived.
      // The deadline turns a serial implementation into a deterministic failure.
      const workload=items.map(item=>({...item,batch:1,paths:['src/module-'+item.owner+'.mjs']}))
      const barrier=stage=>{
        const pending=new Set(),gate=Promise.withResolvers()
        let timer
        return async prompt=>{
          const job=workload.find(i=>prompt.includes(i.paths[0]))
          if(!job||pending.has(job.owner))return '【阻塞】样例路径错误或重复'
          if(!pending.size)timer=setTimeout(()=>gate.resolve(false),14000)
          pending.add(job.owner)
          if(pending.size===workload.length){clearTimeout(timer);gate.resolve(true)}
          if(!await gate.promise)return '【阻塞】未同时收到四路请求'
          const evidence='证据-'+job.owner
          if(stage==='执行')return evidence
          return prompt.includes(evidence)?JSON.stringify({decision:'pass',reason:'验证-'+job.reviewer}):'【阻塞】证据不匹配'
        }
      }
      const writing=barrier('执行'),checking=barrier('交叉复核')
      script=[['拆分计划',JSON.stringify({items:workload})],...items.map(()=>['执行',writing]),
        ...items.map(()=>['交叉复核',checking]),['项目总结','验收材料已齐备']]
      const concurrent=await runProject('startParallel',members,4,4)
      assert.equal(concurrent.parallel,4)
      assert.deepEqual(concurrent.active,[])
      for(const job of concurrent.items){
        assert.equal(job.report,'证据-'+job.owner)
        assert.equal(job.review,'验证-'+job.reviewer)
        assert.equal(job.state,'复核通过')
      }
      console.log('PASS: four overlapping DSH model requests for implementation AND review with matched paths and evidence')
    }
    assert.ok(!(await work('set',{id,route:before,expected:before})).ok)
    const changed=await work('set',{id,route:before,expected:route})
    assert.ok(changed.ok,changed.error)
    assert.deepEqual((await work('options',{id})).route,before)
    assert.ok(!(await call('send',{id,pin,text:'stale'})).ok)
    console.log('PASS: DSH workspace create, per-session selection, independent send, default preserved, stale model rejected')
    if(process.argv.includes('--cold')){
      const finished=new Promise(r=>child.once('exit',r))
      child.kill()
      await finished
      log=''
      child=spawn(exe,[...base,'--host','127.0.0.1','--port','0','--no-open'],options)
      for(const pipe of [child.stdout,child.stderr])pipe.on('data',s=>log+=s.toString())
      for(let i=0;i<90&&child.exitCode===null;i++){
        if(existsSync(file)&&JSON.parse(readFileSync(file)).name!==name&&log.includes('fixture ready'))break
        await delay(200)
      }
      name=JSON.parse(readFileSync(file)).name
      const old=(await call('list',{refresh:true})).items.find(r=>r.id===id)
      assert.ok(old)
      if(process.argv.includes('--project')){
        const {ProjectArchive}=await import('../dsh-plugin/archive.js')
        const archive=new ProjectArchive(join(home,'AgentDesk'))
        try{
          const projects=archive.list().filter(row=>row.source==='dsh')
          assert.equal(projects.filter(row=>row.state==='accepted').length,process.argv.includes('--trio')&&process.argv.includes('--standby')?6:4)
          const last=archive.read(projects[0].id)
          assert.equal(last.items.length,4)
          assert(last.items.every(job=>job.report&&job.review&&job.state==='复核通过'))
          assert(!last.policyId&&!last.steps&&!last.abort)
          console.log('PASS: real DSH archive retains all accepted projects and four paired reports after restart')
        }finally{archive.close()}
      }
      const inspected=await work('inspect',{id})
      console.log('Cold session:',old.active,inspected.route,inspected.error)
      assert.deepEqual(inspected.route,before)
      assert.deepEqual((await call('read',{id})).route,before)
      console.log('PASS: persisted switch is visible after the isolated DSH profile is reopened')
    }
  }
  if (process.argv.includes('--hold')) {
    console.log('Web test:',log.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0])
    await delay(360000)
  }
} catch(e) {
  console.log(log.split('\n').filter(l=>!l.includes('token=')).join('\n').slice(-2000))
  throw e
} finally {child.kill();mcp?.kill();model.close()}

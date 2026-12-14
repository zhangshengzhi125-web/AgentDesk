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
  for (const [delta,finish_reason] of [[{role:'assistant',content:'窗口'},null],[{content:'同步成功'},null],[{},'stop']]) {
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
cpSync(join(root,'dsh-plugin'),join(folder,'agentdesk'),{recursive:true,dereference:true,filter:f=>!f.endsWith('local.json')})
// Never let tests use a configured live inbox.
const localConfig=join(folder,'agentdesk','local.json')
const machine=existsSync(localConfig)?JSON.parse(readFileSync(localConfig,'utf8').replace(/^\uFEFF/,'')):{}
delete machine.xiaoge
stageInbox(folder,home)
writeFileSync(localConfig,JSON.stringify(machine))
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
assert.equal(machine.xiaoge,undefined)
assert.ok(home.startsWith(join(root,'.build','runtime-')) && env.DSH_HOME===home && env.AGENTDESK_DATA===home)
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

const {readdirSync}=await import('node:fs')
const {once}=await import('node:events')
const program=join(root,'plugins','agentdesk','AgentDesk.exe')
const stateFile=()=>JSON.parse(readFileSync(file,'utf8'))
const inboxFiles=()=>existsSync(join(home,'tasks'))?readdirSync(join(home,'tasks')).filter(s=>/^t[0-9]{14}[a-f0-9]{4}\.json$/.test(s)):[]
let mcp,sub,iter,ui,seq=0
function launchMcp(){
  mcp=spawn(program,['--grok-mcp'],{cwd:home,windowsHide:true,env:{...env,AGENTDESK_DATA:home},stdio:['pipe','pipe','ignore']})
  iter=createInterface({input:mcp.stdout})[Symbol.asyncIterator]()
}
async function rpc(method,params){
  const requestId=++seq
  mcp.stdin.write(JSON.stringify({jsonrpc:'2.0',id:requestId,method,params})+'\n')
  const next=await iter.next()
  if(next.done)throw Error('fixture client closed')
  const msg=JSON.parse(next.value)
  if(msg.error||msg.result?.isError||msg.id!==requestId)throw Error('fixture MCP '+method+' unavailable')
  return msg.result
}
const tool=async(name,args)=>JSON.parse((await rpc('tools/call',{name,arguments:args})).content[0].text)
const init=async()=>{launchMcp();await rpc('initialize',{protocolVersion:'2025-06-18'})}
async function finishOwned(proc){
  if(!proc||proc.exitCode!==null||proc.signalCode!==null)return
  const ended=once(proc,'exit')
  proc.kill()
  await ended
}
const list=()=>call('list',{side:'grok',refresh:true})
const status=id=>call('tasks',{action:'status',side:'grok',id})
const wake=(pair,recover=false)=>tool('grok_standby',{scope:'task',recover,expected:pair.id,code:pair.code}).then(x=>x,()=>({next:'disconnected'}))
const assign=(id,num,queue=true)=>call('tasks',{action:'assign',side:'grok',id,grant:id,queue,task_id:num,task:JSON.stringify({title:'Cold fixture',sheet:join(home,'task.txt'),read:'Calculate 3 + 4 in memory',report:home,stop:'only one response'})})
async function hostReady(){
  const old=name
  for(let n=0;n<160&&child.exitCode===null;n++){
    if(existsSync(file)&&log.includes('fixture ready')&&stateFile().name!==old)break
    await delay(125)
  }
  assert.ok(existsSync(file)&&log.includes('fixture ready'),'fixture did not start')
  const meta=stateFile()
  assert.equal(meta.pid,child.pid)
  assert.ok(meta.name!==old&&/^AgentDesk-[\da-f-]{36}$/i.test(meta.name))
  assert.equal(meta.loadedVersion,'4.9.0')
  name=meta.name
  const l=await list()
  assert.ok(l.ok&&l.instance===meta.instance)
  const windows=await call('list',{side:'dsh',refresh:true})
  assert.ok(windows.ok&&windows.items.length>=2&&windows.items.every(w=>w.title.startsWith('桥接测试')))
  return meta
}
async function awaitScope(id,scope){
  sub=net.createConnection('\\\\.\\pipe\\'+name,()=>sub.write(JSON.stringify({op:'subscribe',owner:randomUUID(),client:'desktop'})+'\n'))
  const timer=setTimeout(()=>sub.destroy(),11000)
  try{
    for await(const line of createInterface({input:sub})){
      if(!line)continue
      const v=await status(id)
      if(v.ok&&(v.standby||null)===scope)return v
    }
    throw Error('fixture scope not reached')
  }finally{clearTimeout(timer);sub.destroy()}
}
const deadline=setTimeout(()=>{sub?.destroy();ui?.kill();mcp?.kill();child?.kill();model.close();process.exitCode=1},140000)
try{
  const restart=async()=>{
    const old=stateFile().instance
    await finishOwned(child)
    log=''
    child=spawn(exe,[...base,'--host','127.0.0.1','--port','0','--no-open'],options)
    for(const pipe of [child.stdout,child.stderr])pipe.on('data',s=>log+=s.toString())
    const next=await hostReady()
    assert.notEqual(old,next.instance)
  }
  const runOne=async(p,tid,receipt)=>{
    const delivery=await receipt
    assert.equal(delivery?.next,'claim')
    assert.equal(delivery.task_id,tid)
    const job=await tool('grok_work',{action:'claim',task_id:tid,code:p.code})
    assert.equal(job.next,'execute')
    const args={task_id:tid,code:p.code,ticket:job.ticket}
    assert.equal((await tool('grok_work',{...args,action:'status'})).next,'continue')
    assert.equal((await tool('grok_work',{...args,action:'complete',message:'7'})).delivered,true)
    assert.equal((await status(p.id)).items.find(t=>t.task_id===tid).state,'reported')
  }
  await hostReady()
  assert.equal((await list()).items.length,0)
  await init()
  const title='temporary isolated enrollment'
  const p=await tool('grok_mail',{action:'open',title})
  const id=p.id
  assert.ok(id.startsWith('desktop-')&&p.code)
  const desk=(action,opt={})=>call('tasks',{action,side:'grok',id,grant:id,...opt})
  writeFileSync(join(home,'task.txt'),'3 + 4')
  const first=randomUUID(),second=randomUUID(),third=randomUUID()
  assert.equal((await assign(id,first,false)).ok,false)
  assert.equal((await assign(id,first)).waitingCount,1)
  assert.equal((await assign(id,first)).waitingCount,1)
  assert.equal((await assign(id,second)).waitingCount,2)
  assert.equal((await assign(id,third)).waitingCount,3)
  assert.equal((await desk('cancel',{task_id:third})).waitingCount,2)
  assert.equal(inboxFiles().length,0)
  console.log('PASS queue opt-in, pre-delivery cancellation, same ID dedup, zero external submissions before wait')
  ui=spawn(join(root,'.build','Checks.exe'),['--queue-follow',id],{cwd:root,windowsHide:true,env,stdio:['ignore','pipe','ignore']})
  const panel=createInterface({input:ui.stdout})[Symbol.asyncIterator]()
  assert.equal((await panel.next()).value,'ready')
  await restart()
  assert.equal((await panel.next()).value,'reconnected')
  const offline=await list()
  assert.ok(offline.items.some(x=>x.id===id&&x.offline))
  const old=await status(id)
  assert.equal(old.waitingCount,2)
  assert.ok(old.offline&&!old.standby&&!old.dispatcher)
  assert.ok(!JSON.stringify(old).includes('Calculate 3'))
  const other=await tool('grok_mail',{action:'open',title})
  assert.notEqual(other.id,id)
  const unrelated=wake(other)
  await awaitScope(other.id,'task')
  assert.equal((await status(other.id)).waitingCount,0)
  assert.equal(inboxFiles().length,0)
  assert.ok((await call('tasks',{action:'stopStandby',id:other.id,side:'grok',grant:other.id})).ok)
  assert.equal((await unrelated).next,'stop')
  console.log('PASS encrypted backlog visible after service restart, same name does not receive')
  await runOne(p,first,wake(p))
  assert.equal(inboxFiles().length,1)
  assert.equal((await status(id)).waitingCount,1)
  const gap=randomUUID()
  assert.equal((await assign(id,gap)).waitingCount,2)
  await runOne(p,second,wake(p))
  await runOne(p,gap,wake(p))
  assert.equal(inboxFiles().length,3)
  assert.equal((await status(id)).waitingCount,0)
  assert.equal((await panel.next()).value,'reported')
  console.log('PASS WPF automatically reconnected, retained draft, cleared grant and followed all three receipts')
  console.log('PASS original registration recovery and FIFO delivery across two standby gaps')
  const watch=wake(p,true)
  await awaitScope(id,'task')
  await restart()
  const restored=await awaitScope(id,'task')
  assert.ok(!restored.offline&&!restored.pending&&!restored.dispatcher)
  assert.ok((await list()).items.some(x=>x.id===id&&x.manual))
  const last=randomUUID()
  assert.ok((await assign(id,last)).ok)
  await runOne(p,last,watch)
  assert.equal(inboxFiles().length,4)
  assert.equal((await status(id)).items.filter(t=>t.state==='reported').length,4)
  console.log('PASS live MCP wait survived real DSH process replacement, received one new task, no history replay')
  const stop=wake(p,true)
  await awaitScope(id,'task')
  assert.ok((await desk('stopStandby')).ok)
  assert.equal((await stop).next,'stop')
  await restart()
  assert.ok(!(await list()).items.some(x=>x.id===id))
  assert.ok(!(await status(id)).standby)
  assert.equal(inboxFiles().length,4)
  console.log('PASS stopped wait remained stopped after restart')
} finally {
  clearTimeout(deadline)
  sub?.destroy()
  await finishOwned(ui)
  await finishOwned(mcp)
  await finishOwned(child)
  model.close()
}

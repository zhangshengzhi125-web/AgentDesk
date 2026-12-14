import {join,resolve} from 'node:path'
import {existsSync,mkdirSync,cpSync,writeFileSync,readFileSync} from 'node:fs'
import {spawn,spawnSync} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {createInterface} from 'node:readline'
import {createServer} from 'node:net'
import {createServer as http} from 'node:http'
import assert from 'node:assert/strict'
const home=resolve('.build','limit-'+randomUUID().slice(-8))
const dir=join(home,'catalog')
mkdirSync(join(home,'AgentDesk'),{recursive:true})
for(const f of ['.agents','plugins'])cpSync(resolve(f),join(dir,f),{recursive:true})
const filename=join(dir,'plugins','agentdesk','mcp.json')
const pack=JSON.parse(readFileSync(filename,'utf8').replace(/^\uFEFF/,''))
const setup=pack.mcpServers.dsh
const testMs=Number(process.argv[2]||66000)
const longWait=process.argv.includes('--long-wait')
assert(Number.isSafeInteger(testMs)&&testMs>0)
setup.env={AGENTDESK_DATA:home}
writeFileSync(filename,JSON.stringify(pack))
const env={...process.env,CODEX_HOME:join(home,'codex'),AGENTDESK_DATA:home}
for(const k of Object.keys(env))if(/API_KEY|^DEEPSEEK_|^OPENAI_|^CODEX_(?!HOME)/i.test(k))delete env[k]
mkdirSync(env.CODEX_HOME,{recursive:true})
const opts={env,cwd:home,windowsHide:true}
const bin=process.env.AGENTDESK_CODEX_EXE || (existsSync('dsh-plugin/local.json')?JSON.parse(readFileSync('dsh-plugin/local.json','utf8').replace(/^\uFEFF/,'')).codex:null) || 'codex.exe'
const install=args=>{
 const r=spawnSync(bin,['plugin',...args,'--json'],{...opts,encoding:'utf8',timeout:30000})
 assert.equal(r.status,0,r.stderr.slice(0,250))
}
install(['marketplace','add',dir])
install(['add','agentdesk@agentdesk-local'])
const name='AgentDesk-'+randomUUID()
writeFileSync(join(home,'AgentDesk','host.json'),JSON.stringify({name}))
const pipe='\\\\.\\pipe\\'+name
let got=false,alarm,threadId
const server=createServer(s=>{
  s.once('data',chunk=>{
    const q=JSON.parse(chunk)
    assert.equal(q.op,'standby');assert.equal(threadId,q.target)
    got=true
    // Only this fixture delays the response. Progress notifications do not wake the model.
    alarm=setTimeout(()=>s.end(JSON.stringify({ok:true,kind:'closed',next:'stop'})+'\n'),testMs)
  })
  s.on('error',()=>{})
})
await new Promise(r=>server.listen(pipe,r))
let requests=0,received=false
const model=http(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk
  if(!req.url.endsWith('/responses')){res.writeHead(404);res.end();return}
  const data=JSON.parse(body)
  let ns
  const tool=data.tools.flatMap(t=>t.tools?.map(sub=>({...sub,parent:t.name}))||[t]).find(t=>t.name?.endsWith('bridge_standby'))
  assert.ok(tool,'no standby tool in fixture')
  ns=tool.parent
  const first=++requests===1
  if(!first){
    const output=data.input.find(x=>x.type==='function_call_output'&&x.call_id==='call_standby')
    received=JSON.stringify(output??{}).includes('closed')
    if(!received)console.log('Mock saw',JSON.stringify(output||{}).slice(-546))
  }
  const item=first?{id:'fc_wait',type:'function_call',namespace:ns,name:tool.name,call_id:'call_standby',
    arguments:JSON.stringify({scope:'discussion',expected:threadId}),status:'completed'}:
    {id:'msg_done',type:'message',role:'assistant',phase:'final_answer',content:[{type:'output_text',text:'done',annotations:[]}],status:'completed'}
  const response={id:'resp_'+requests,object:'response',output:[item],status:'completed',model:'gpt-5.4',created_at:Math.floor(Date.now()/1000),usage:{input_tokens:20,output_tokens:4,total_tokens:24}}
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const row of [{type:'response.created',response:{...response,status:'in_progress',output:[]}},
    {type:'response.output_item.added',item:{...item,status:'in_progress',...(first?{arguments:''}:{content:[]})},output_index:0},
    {type:'response.output_item.done',item,output_index:0},{type:'response.completed',response}]){
     res.write('event: '+row.type+'\ndata: '+JSON.stringify(row)+'\n\n')
  }
  res.end()
})
await new Promise(r=>model.listen(0,'127.0.0.1',r))
const config=join(env.CODEX_HOME,'config.toml')
if(longWait){
  const check=spawnSync('pwsh.exe',['-NoProfile','-NonInteractive','-File',resolve('tools/codex-wait.ps1'),'-Mode','Enable'],
    {...opts,encoding:'utf8',timeout:15000})
  assert.equal(check.status,0,check.stderr.slice(0,250))
  assert.ok(readFileSync(config,'utf8').includes('tool_timeout_sec = 43200'))
  // Codex filters inherited variables. Never connect to an installed pipe.
  writeFileSync(config,readFileSync(config,'utf8').replace('tool_timeout_sec = 43200',
    'tool_timeout_sec = 43200\nenv = { AGENTDESK_DATA = '+JSON.stringify(home)+' }'))
}
writeFileSync(config,['model="gpt-5.4"','model_provider="bridge_fixture"',readFileSync(config,'utf8'),
  '[model_providers.bridge_fixture]','name="Fixture"','wire_api="responses"','requires_openai_auth=false',
  'base_url="http://127.0.0.1:'+model.address().port+'/v1"'].join('\n'))
const turn=Promise.withResolvers()
const child=spawn(bin,['app-server','--stdio'],{...opts,stdio:['pipe','pipe','pipe']})
child.stderr.on('data',s=>String(s).split('\n').filter(l=>/agentdesk|tool_timeout|unsupported field/i.test(l)).forEach(l=>console.log(l.slice(-400))))
const pending=new Map()
let seq=0
createInterface({input:child.stdout}).on('line',line=>{
  const v=JSON.parse(line)
  if(v.method==='turn/completed')turn.resolve(v.params.turn.status)
  if(v.id!=null&&v.method){
    const q=v.params
    // Simulate a single user accepting the test tool in this isolated home.
    // No other tool, thread, server, file or persistent approval is accepted.
    const testOnly=v.method==='mcpServer/elicitation/request'&&q.threadId===threadId&&q.serverName==='dsh'&&
        q._meta?.tool_name==='bridge_standby'&&q._meta?.codex_approval_kind==='mcp_tool_call'&&!got
    child.stdin.write(JSON.stringify(testOnly?{id:v.id,result:{action:'accept',content:{}}}:
      {id:v.id,error:{code:-32601,message:'No approvals'}})+'\n')
    return
  }
  pending.get(v.id)?.(v);pending.delete(v.id)
})
const rpc=(method,params)=>new Promise((res,rej)=>{
 const id=++seq
 pending.set(id,v=>v.error?rej(Error(v.error.message)):res(v.result))
 child.stdin.write(JSON.stringify({method,id,params})+'\n')
})
const deadline=setTimeout(()=>{child.kill();throw Error('limit probe timeout')},testMs+19000)
try{
 await rpc('initialize',{clientInfo:{name:'limit_probe',version:'1.0.0'},capabilities:{experimentalApi:true}})
 child.stdin.write('{"method":"initialized"}\n')
 const {thread}=await rpc('thread/start',{cwd:home,ephemeral:true,approvalPolicy:'on-request',sandbox:'read-only'})
 const status=await rpc('mcpServerStatus/list',{serverName:'dsh'})
 const candidates=status.data.filter(s=>s.name==='dsh'&&s.tools?.bridge_standby)
 assert.equal(candidates.length,1)
 const match=candidates.find(s=>longWait?!s.pluginId:s.pluginId?.startsWith('agentdesk@'))
 if(!match)console.log(status.data.map(v=>[v.name,v.toolsError]))
 assert.ok(match,'test plugin not found')
 const start=Date.now()
 threadId=thread.id
 assert.equal(thread.modelProvider,'bridge_fixture')
 await rpc('turn/start',{threadId,input:[{type:'text',text:'Wait for test signal',text_elements:[]}]})
 const done=await turn.promise
 console.log({testMs,longWait,elapsed:Date.now()-start,isolated:got,requests,received,done})
 if(!got||!received||done!=='completed'||requests!==2)process.exitCode=1
}finally{clearTimeout(deadline);clearTimeout(alarm);child.stdin.end();server.close();model.close();model.closeAllConnections()}
process.exit(process.exitCode||0)

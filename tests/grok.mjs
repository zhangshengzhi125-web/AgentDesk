import {Grok,grokMessages} from '../dsh-plugin/grok.js'
import {createServer} from 'node:http'
import {join,resolve} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
const home=resolve('.build','gx-'+randomUUID().slice(0,8)),room=join(home,'room')
mkdirSync(room,{recursive:true})
let count=0
const server=createServer(async(req,res)=>{
  let payload=''
  for await(const c of req)payload+=c
  if(!req.url.endsWith('/chat/completions')){res.writeHead(404);res.end();return}
  const prompt=JSON.parse(payload)
  const text=JSON.stringify(prompt.messages)
  count++
  const answer=text.includes('回环二')&&text.includes('回环一')?'接续成功':'第一轮成功'
  res.writeHead(200,{'Content-Type':'text/event-stream'})
  for(const [delta,finish_reason] of [[{role:'assistant',content:answer.slice(0,2)},null],[{content:answer.slice(2)},null],[{},'stop']])
    res.write('data: '+JSON.stringify({id:'chatcmpl-mock',model:'fixture',object:'chat.completion.chunk',created:1730000000,choices:[{index:0,delta,finish_reason}]})+'\n\n')
  res.end('data: [DONE]\n\n')
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
const url='http://127.0.0.1:'+server.address().port+'/v1'
writeFileSync(join(home,'config.toml'),['[models]','default="fixture"','[model.fixture]','model="fixture"','name="Test Grok"','base_url="'+url+'"','env_key="BRIDGE_FIXTURE_KEY"','api_backend="chat_completions"','context_window=120000','[endpoints]','xai_api_base_url="'+url+'"'].join('\n'))
const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>/^(path|pathext|systemroot|temp|tmp|windir|comspec|programfiles|NUMBER_OF_PROCESSORS|PROCESSOR_ARCHITECTURE)$/i.test(k)))
Object.assign(env,{GROK_HOME:home,HOME:home,USERPROFILE:home,LOCALAPPDATA:home,APPDATA:home,BRIDGE_FIXTURE_KEY:'mock-only',NO_PROXY:'localhost,127.0.0.1',HTTP_PROXY:'http://127.0.0.1:1',HTTPS_PROXY:'http://127.0.0.1:1'})
const g=new Grok({env,home,room,exe:process.env.BRIDGE_GROK_TEST_EXE||join(process.env.USERPROFILE,'.grok','bin','grok.exe')})
const guard=setTimeout(()=>g.dispose(),45000)
try {
  const id=g.create('模拟对话')
  console.log('Test folder',home)
  const a=await g.begin(id,'回环一')
  assert.equal(await a.done,'第一轮成功')
  const b=await g.begin(id,'回环二')
  assert.equal(await b.done,'接续成功')
  const reader=new Grok({home,room,env,exe:g.exe})
  assert.ok((await reader.list()).some(v=>v.id===id))
  const log=await reader.read(id)
  console.log('Stored messages:',log.messages.map(m=>[m.role,m.text.slice(-20)]))
  assert.ok(log.messages.some(m=>m.text.includes('接续成功')))
  assert.equal(grokMessages([JSON.stringify({method:'session/update',params:{update:{sessionUpdate:'agent_thought_chunk',content:{type:'text',text:'hidden'}}}})],id).length,0)
  console.log('PASS: Grok CLI, isolated mock model, same session and persisted history',count)
} finally {clearTimeout(guard);g.dispose();server.close()}

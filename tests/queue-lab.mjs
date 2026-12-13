import {createServer} from 'node:http'
import {resolve,join} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {Codex} from '../dsh-plugin/codex.js'
import {spawn} from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {readFileSync} from 'node:fs'
const binary = JSON.parse(readFileSync(new URL('../dsh-plugin/local.json',import.meta.url),'utf8').replace(/^\uFEFF/,'')).codex
const nonce='wake-'+randomUUID()
let modelReplies=0
for(const key of Object.keys(process.env)) if(/^(CODEX_|OPENAI_|CHATGPT_|ANTHROPIC_|HTTP_PROXY|HTTPS_PROXY|ALL_PROXY)/i.test(key))delete process.env[key]

const dir=resolve('.build','queue-'+Date.now())
mkdirSync(dir,{recursive:true})
process.env.CODEX_HOME=dir
const server=createServer(async(req,res)=>{
  let body='';for await(const chunk of req)body+=chunk
  if (body.includes(nonce)) modelReplies++
  if (!req.url.endsWith('/responses')) {res.writeHead(404); res.end();return}
  const item={type:'message',id:'msg_'+Date.now(),role:'assistant',content:[{type:'output_text',text:'Codex 本地联调成功',annotations:[]}],status:'completed',phase:'final_answer'}
  const output=[item]
  const response={id:'resp_'+Date.now(),object:'response',output,status:'completed',created_at:Math.floor(Date.now()/1000),
    model:'gpt-5.4',usage:{input_tokens:20,output_tokens:4,total_tokens:24}}
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const row of [
    {type:'response.created',response:{...response,status:'in_progress',output:[]}},
    {type:'response.output_item.added',item:{...item,status:'in_progress',content:[]},output_index:0},
    {type:'response.output_text.delta',item_id:item.id,output_index:0,content_index:0,delta:item.content[0].text},
    {type:'response.output_item.done',item,output_index:0},
    {type:'response.completed',response}
  ]){
    res.write('event: '+row.type+'\ndata: '+JSON.stringify(row)+'\n\n')
    await delay(45)
  }
  res.end()
})
await new Promise(r=>server.listen(0,'127.0.0.1',r))
writeFileSync(join(dir,'config.toml'),[
  'model = "gpt-5.4"','model_provider = "bridge_fixture"','[model_providers.bridge_fixture]',
  'name = "Bridge Fixture"','wire_api = "responses"','requires_openai_auth = false',
  'base_url = "http://127.0.0.1:'+server.address().port+'/v1"'].join('\n'))
const owner = new Codex()
let id,report,done,fail,deadline
const observe=ms=>new Promise((yes,no)=>{done=()=>{clearTimeout(deadline);yes(true)};fail=()=>{clearTimeout(deadline);no(Error('Turn failed'))};deadline=setTimeout(()=>yes(false),ms)})
owner.api.onEvent=(method,p)=>{
  if (p?.threadId!==id || !id) return
  if (method==='turn/completed') {if(report)report.completions++;if(p.turn.status==='completed')done();else fail()}
  if (!report)return
  if (method==='turn/started')report.starts++
  if (method==='thread/queueChanged')report.queueChanged++
}
try{
  const t=await owner.api.call('thread/start',{cwd:dir,modelProvider:'bridge_fixture',sandbox:'read-only',approvalPolicy:'never'})
  assert.equal(t.thread.modelProvider,'bridge_fixture')
  id=t.thread.id
  assert.match(id,/^[0-9a-f-]{36}$/i)
  const first=observe(15000)
  await owner.api.call('turn/start',{threadId:id,input:[{type:'text',text:'First turn fixture',text_elements:[]}]})
  assert.ok(await first)
  const resume=process.argv.includes('--resume')
  report={resume,queueChanged:0,starts:0,completions:0}
  const response=observe(9000)
  const q=spawn(binary,['queue','--thread',id,'--message',nonce,...(resume?['--resume']:[])],{cwd:dir,windowsHide:true,timeout:12000})
  let trace=''
  for(const stream of [q.stdout,q.stderr])stream.on('data',s=>trace+=s)
  report.queueExit=await new Promise(r=>q.once('close',r))
  report.output=trace.replaceAll(dir,'<fixture>').replaceAll(id,'<id>').replaceAll(nonce,'<nonce>').trim().slice(-450)
  report.sameThreadCompleted=await response
  report.modelReplies=modelReplies
  console.log(report)
} finally {clearTimeout(deadline);owner.dispose();server.close();server.closeAllConnections()}
process.exit(0)

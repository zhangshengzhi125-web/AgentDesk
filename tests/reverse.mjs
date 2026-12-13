import {createServer} from 'node:http'
import {resolve,join} from 'node:path'
import {mkdirSync,writeFileSync} from 'node:fs'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {Codex} from '../dsh-plugin/codex.js'
import {Bridge} from '../dsh-plugin/bridge.js'

const dir=resolve('.build','cx-'+Date.now())
mkdirSync(dir,{recursive:true})
process.env.CODEX_HOME=dir
const server=createServer(async(req,res)=>{
  for await(const chunk of req) {}
  if (!req.url.endsWith('/responses')) {res.writeHead(404); res.end();return}
  const item={type:'message',id:'msg_1',role:'assistant',content:[{type:'output_text',text:'Codex 本地联调成功',annotations:[]}],status:'completed',phase:'final_answer'}
  const output=[item]
  const response={id:'resp_'+Date.now(),object:'response',output,status:'completed',created_at:Math.floor(Date.now()/1000),
    model:'gpt-5.4',usage:{input_tokens:20,output_tokens:4,total_tokens:24}}
  res.writeHead(200,{'content-type':'text/event-stream'})
  for(const row of [
    {type:'response.created',response:{...response,status:'in_progress',output:[]}},
    {type:'response.output_item.added',item:{...item,status:'in_progress',content:[]},output_index:0},
    {type:'response.output_text.delta',item_id:'msg_1',output_index:0,content_index:0,delta:item.content[0].text},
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
const a = new Codex()
const b = new Codex()
const safe = q => ({...q,message:undefined})
const bridge = new Bridge({sessionController:{list:async()=>({items:[{sessionId:'testSource',agentAvailable:true}]})}},b)
const pause=async(c,id,turn)=>{
  for (let n=0;n<42;n++){
    const result=await c.api.call('thread/turns/list',{threadId:id,limit:3,itemsView:'full'})
    const row=turn?result.data.find(r=>r.id===turn):result.data[0]
    if(row && row.status!=='inProgress' && !(row.status==='interrupted'&&n<18)) {
      assert.equal(row.status,'completed',row.error?.message?.slice(0,240)||'Turn state: '+row.status)
      return
    }
    await delay(260)
  }
  throw Error('Timeout waiting for the local mock')
}
try{
  const t=await a.api.call('thread/start',{cwd:dir,modelProvider:'bridge_fixture',sandbox:'read-only',approvalPolicy:'never'})
  assert.equal(t.thread.modelProvider,'bridge_fixture')
  const id=t.thread.id
  await a.api.call('turn/start',{threadId:id,input:[{type:'text',text:'回环窗口联调',text_elements:[]}]})
  await pause(a,id)
  console.log('Local Codex fixture established')
  const raw=await b.api.call('thread/list',{limit:5})
  console.log('Fixture threads',raw.data.map(x=>[x.source,x.status.type]))
  const list=await bridge.dispatch({op:'list',side:'codex'},'DSH')
  assert.ok(list.items.some(x=>x.id===id),'Fixture session missing')
  const act=(op,params={})=>bridge.dispatch({op,side:'codex',id,...params},'DSH')
  assert.ok((await act('select')).ok)
  const first=await act('read')
  assert.ok(first.messages.some(m=>m.text==='Codex 本地联调成功'))
  console.log('PASS: DSH can find and read active Codex text')
  if(!process.argv.includes('--open')){
    await a.api.call('thread/unsubscribe',{threadId:id})
    a.dispose()
    await delay(1800)
  }
  const sent=await act('send',{text:'第二轮来自 DSH 的消息'})
  console.log('Resume and send:',safe(sent))
  if (sent.queued) {
    assert.ok(process.argv.includes('--open') && !sent.accepted)
    const rows=await bridge.dispatch({op:'inbox'},'Codex')
    assert.equal(rows.items[0].target,id)
    assert.ok(!('text' in rows.items[0]))
    const receive=(target)=>bridge.dispatch({op:'receive',target,number:sent.number},'Codex')
    assert.equal((await receive('wrong')).ok,false)
    const result=await receive(id)
    assert.ok(result.text.includes('第二轮来自 DSH 的消息'))
    assert.equal((await receive(id)).ok,false)
    console.log('PASS: active writer preserved and inbox accepted exactly once')
  } else {
  assert.ok(sent.accepted,sent.error)
  await pause(b,id,sent.turn)
  const second=await act('read')
  console.log('Read after send:',second.messages?.map(x=>x.text.slice(-26)),second.error)
  assert.ok(second.messages.some(m=>m.text.includes('第二轮来自 DSH 的消息')))
  assert.equal(second.messages.at(-1).text,'Codex 本地联调成功')
  if (process.argv.includes('--open')) {
    const original=await a.read(id)
    console.log('Changes visible from original client:',original.messages.some(m=>m.text.includes('第二轮来自 DSH 的消息')))
  }
  const tool=(agent,action)=>bridge.agent({id,action},{agent:{id:agent}})
  assert.equal((await tool('testSource','read')).ok,false)
  assert.ok((await act('bind',{source:'testSource',enabled:true})).ok)
  assert.equal((await tool('testSource','target')).id,id)
  assert.ok((await tool('testSource','read')).ok)
  assert.equal((await tool('other','read')).ok,false)
  assert.ok((await act('bind',{source:'testSource',enabled:false})).ok)
  assert.equal((await tool('testSource','read')).ok,false)
  console.log('PASS: DSH to Codex resume/send/read and opt-in tool binding')
  }
}finally{a.dispose();bridge.dispose();server.close()}

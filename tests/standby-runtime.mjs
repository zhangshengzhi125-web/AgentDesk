import {spawn} from 'node:child_process'
import {createInterface} from 'node:readline'
import {readFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import net from 'node:net'
import assert from 'node:assert/strict'

// Run only inside runtime.mjs, with the mock model and freshly generated IDs.
export async function standby({machine,program,home,env,call,name,run,pair,targets}){
  assert.ok(home.includes('runtime-')&&env.CODEX_HOME===join(home,'codex-test'))
  assert.equal(JSON.parse(readFileSync(join(home,'AgentDesk','host.json'))).name,name)
  const opts={...env}
  for(const k of Object.keys(opts))if(/^(ELECTRON_|OPENAI_|CODEX_(?!HOME)|DSH_)/i.test(k))delete opts[k]
  const conf='mcp_servers.dsh={command='+JSON.stringify(program)+',args=["--mcp"],env={AGENTDESK_DATA='+JSON.stringify(home)+'}}'
  const owner=spawn(machine.codex,['app-server','--stdio','-c',conf],{cwd:home,env:opts,windowsHide:true,stdio:['pipe','pipe','ignore']})
  const pending=new Map()
  const ready=Promise.withResolvers()
  let seq=0
  const rpc=(method,params)=>new Promise((resolve,reject)=>{
    const id=++seq
    pending.set(id,m=>m.error?reject(Error(method+': '+m.error.message.slice(0,150))):resolve(m.result))
    owner.stdin.write(JSON.stringify({id,method,params})+'\n')
  })
  createInterface({input:owner.stdout}).on('line',line=>{
    const m=JSON.parse(line)
    if(m.method==='turn/completed'&&m.params?.threadId===targets.codex)ready.resolve(m.params.turn.status)
    if(m.id!=null){pending.get(m.id)?.(m);pending.delete(m.id)}
  })
  const subscription=net.createConnection('\\\\.\\pipe\\'+name,()=>subscription.write(JSON.stringify({op:'subscribe',owner:'standby-test',client:'desktop'})+'\n'))
  const events=createInterface({input:subscription})[Symbol.asyncIterator]()
  const deadline=setTimeout(()=>{subscription.destroy();owner.kill()},45000)
  const state=()=>call('meeting',{action:'status'})
  const until=async test=>{
    for(;;){
      const v=await state()
      if(test(v))return v
      assert.ok(!(await events.next()).done,'connection lost')
    }
  }
  const cx=async(tool,args)=>{
    const result=await rpc('mcpServer/tool/call',{threadId:targets.codex,server:'dsh',tool,arguments:args})
    if(result.isError)throw Error(result.content[0].text.slice(0,139))
    return JSON.parse(result.content[0].text)
  }
  const gx=(tool,args)=>run(tool,{...args,code:pair.code})
  try{
    await rpc('initialize',{clientInfo:{name:'bridge_standby_check',version:'1.0.0'},capabilities:{experimentalApi:true}})
    owner.stdin.write('{"method":"initialized"}\n')
    // The previous trio has its own owner. Hold a different fixture from its
    // first turn onward, exactly like a chat that stays open on the desktop.
    const init=await rpc('thread/start',{cwd:home,modelProvider:'bridge_fixture',sandbox:'read-only',approvalPolicy:'never'})
    assert.equal(init.thread.modelProvider,'bridge_fixture')
    targets.codex=init.thread.id
    await rpc('turn/start',{threadId:targets.codex,input:[{type:'text',text:'Fixture only',text_elements:[]}]})
    assert.equal(await ready.promise,'completed')
    assert.ok((await call('list',{side:'codex',refresh:true})).items.some(x=>x.id===targets.codex))
    const status=await rpc('mcpServerStatus/list',{serverName:'dsh'})
    assert.ok(status.data.some(v=>v.name==='dsh'&&v.tools?.bridge_standby),'Missing standby tool')
    await assert.rejects(cx('bridge_standby',{scope:'discussion',expected:randomUUID()}),/值守指令/)
    const c=cx('bridge_standby',{scope:'both',expected:targets.codex})
    const g=gx('grok_standby',{scope:'discussion',expected:targets.grok})
    const notices=Promise.all([c,g])
    notices.catch(()=>{})
    await Promise.race([until(v=>v.standby?.[targets.codex]==='both'&&v.standby?.[targets.grok]==='discussion'),notices.then(()=>assert.fail('early event'))])
    const start=await call('meeting',{action:'start',targets,grants:targets,owner:'standby-test',topic:'isolated discussion',rounds:2,chair:'human',nativeFirst:true,codexAuto:true,grokAuto:true})
    assert.ok(start.ok,start.error)
    for(const n of await notices)assert.deepEqual(n,{ok:true,kind:'discussion',next:'attend',meeting_id:start.id})
    const invited=await state()
    assert.equal(invited.count,0)
    assert.equal(invited.attendance.codex.state,'notified')
    const speak=async(callTool,tool)=>{
      for(let i=1;i<=2;i++){
        const msg=await callTool(tool,{action:'wait',meeting_id:start.id})
        assert.equal(msg.next,'reply');assert.equal(msg.round,i)
        const ack=await callTool(tool,{action:'reply',meeting_id:start.id,ticket:msg.ticket,message:tool+' '+i})
        assert.equal(ack.next,i===2?'stop':'wait')
      }
    }
    await Promise.all([speak(cx,'bridge_attend'),speak(gx,'grok_attend')])
    const done=await until(v=>v.state!=='running')
    assert.equal(done.state,'completed',done.note)
    assert.deepEqual(done.log.map(r=>r.side),['dsh','grok','codex','dsh','grok','codex'])
    assert.equal(new Set(done.log.map(r=>r.messageId)).size,6)
    console.log('PASS: 2 original standby connections, Codex app-server supplied thread ID, no first speech before confirmation, 2 rounds / 6 replies')
    const arm=async(side,fn,tool)=>{
      const pending=fn(tool,{scope:'task',expected:targets[side]})
      pending.catch(()=>{})
      await Promise.race([until(v=>v.standby?.[targets[side]]==='task'),pending.then(()=>assert.fail('early event'))])
      return {pending}
    }
    const work=async(side,fn,tool,worker,task)=>{
      const {pending}=await arm(side,fn,tool)
      const task_id=randomUUID(),id=targets[side]
      const state=await call('tasks',{action:'assign',side,id,grant:id,task_id,task})
      assert.ok(state.ok,state.error)
      assert.deepEqual(await pending,{ok:true,kind:'task',next:'claim',task_id})
      const msg=await fn(worker,{action:'claim',task_id})
      assert.equal(msg.next,side==='codex'?'review':'execute')
      assert.equal(msg.task,task)
      assert.equal((await fn(worker,{action:'status',task_id,ticket:msg.ticket})).next,'continue')
      const ack=await fn(worker,{action:'complete',task_id,ticket:msg.ticket,message:'fixture receipt'})
      assert.ok(ack.delivered)
      const status=await call('tasks',{action:'status',side,id})
      const row=status.items.find(x=>x.task_id===task_id)
      assert.equal(row.state,'reported')
      assert.equal(row.report,'fixture receipt')
      console.log('PASS: '+side+' rearmed after discussion, task notification -> claim -> status -> receipt')
    }
    await work('codex',cx,'bridge_standby','bridge_review','read-only fixture')
    if(machine.mockInbox)await work('grok',gx,'grok_standby','grok_work',JSON.stringify({title:'隔离值守测试',sheet:join(home,'standby.md'),read:'只读样例',report:home,stop:'仅测试'}))
    const {pending:stop}=await arm('codex',cx,'bridge_standby')
    await call('tasks',{action:'stopStandby',side:'codex',id:targets.codex,grant:targets.codex})
    assert.equal((await stop).next,'stop')
    const after=await rpc('thread/turns/list',{threadId:targets.codex,limit:5,itemsView:'full'})
    assert.equal(after.data.length,1)
    console.log('PASS: desktop stop releases Codex standby, no second writer or extra model turn')
  }finally{clearTimeout(deadline);subscription.destroy();owner.stdin.end()}
}

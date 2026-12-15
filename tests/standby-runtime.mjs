import {spawn,spawnSync} from 'node:child_process'
import {createInterface} from 'node:readline'
import {readFileSync,writeFileSync} from 'node:fs'
import {join} from 'node:path'
import {randomUUID} from 'node:crypto'
import net from 'node:net'
import assert from 'node:assert/strict'

// Run only inside runtime.mjs, with the mock model and freshly generated IDs.
export async function standby({machine,program,home,env,call,name,run,pair,targets,fixtureStages}){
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
  const deadline=setTimeout(()=>{subscription.destroy();owner.kill()},80000)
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
    if(process.argv.includes('--project')&&machine.mockInbox){
      const project=(action,opt={})=>call('project',{action,...opt})
      const options=await project('options')
      assert.equal(options.maxMembers,7)
      const seats=options.items
      const member=side=>seats.find(m=>m.side===side&&m.id===targets[side])
      const second=seats.find(m=>m.side==='dsh'&&m.id!==targets.dsh)
      assert.ok(second)
      assert.equal(options.maxParallel,4)
      // Use the actual Codex app-server thread identity. Only the isolated
      // desktop endpoint can grant the two synthetic DSH seats.
      const panel=(action,extra={})=>call('control',{side:undefined,action,...extra})
      const manage=(action,extra={})=>cx('bridge_control',{action,...extra})
      assert.ok(status.data.some(v=>v.tools?.bridge_control))
      assert.equal((await manage('status')).policy,null)
      const base=await panel('panel')
      const granted=await panel('grant',{confirmed:true,instance:base.instance,revision:base.revision,scope:'只用合成数据',
        project:false,meeting:true,task:true,leadAuto:false,independent:false,limit:1,retries:0,parallel:1,rounds:2,
        sheet:'',report:'',participants:[member('dsh'),second].map(({id,side,route})=>({id,side,route}))})
      assert.ok(granted.ok,granted.error)
      const info=await manage('status')
      const grant_id=info.policy.id
      assert.equal(grant_id,granted.policy.id)
      const dispatch={grant_id,request_id:info.next_request_id,seat:'w1',task:'仅回复样例'}
      const res=await manage('assign',dispatch)
      assert.equal(res.tasks[0].id,dispatch.request_id)
      await assert.rejects(manage('assign',dispatch))
      const awaitPanel=async test=>{
        for(;;){
          const snap=await panel('panel')
          assert(snap.ok,snap.error)
          if(test(snap))return snap
          assert.ok(!(await events.next()).done,'control subscription closed')
        }
      }
      const receipt=await awaitPanel(s=>s.tasks[0]?.state==='reported')
      assert.ok(receipt.activity.some(x=>x.actor.includes(targets.codex.slice(-6))))
      assert.equal((await manage('task_status',{grant_id,id:dispatch.request_id})).report,'窗口同步成功')
      const meet=await manage('meeting_start',{grant_id,request_id:randomUUID(),seats:['w2','w1'],topic:'隔离后台操作',rounds:1})
      assert.equal(meet.meeting.id,(await state()).id)
      const summary=await awaitPanel(s=>s.meeting.state==='completed')
      assert.equal(summary.meeting.count,2)
      assert.ok((await panel('revoke',{instance:base.instance,id:grant_id,confirmed:true})).ok)
      assert.equal((await manage('status')).policy,null)
      console.log('PASS: real Codex app-server controls fixture task and meeting, live desktop status and revocation')
      const start=await project('startParallel',{parallel:2,members:{lead:member('codex'),a:member('dsh'),b:second,c:member('grok')},
        goal:'隔离协作联调',criteria:'原窗口返回同步结果',scope:'仅使用测试数据',limit:2,retries:0,
        confirmed:true,sheet:join(home,'standby.md'),report:home})
      assert.ok(start.ok,start.error)
      const project_id=start.id
      await new Promise((resolve,reject)=>{
        const monitor=net.createConnection('\\\\.\\pipe\\'+name,()=>{
          monitor.write(JSON.stringify({op:'monitor',client:'Grok',target:targets.grok})+'\n')
        })
        monitor.once('data',()=>{monitor.destroy();reject(Error('ordinary monitor attached to project'))})
        monitor.once('error',reject)
        monitor.once('end',resolve)
        monitor.setTimeout(4000,()=>monitor.destroy(Error('monitor did not close')))
      })
      const step=async(side,stage,message,more)=>{
        const codex=side==='codex',fn=codex?cx:gx,tool=codex?'bridge_review':'grok_work'
        const event=await fn(codex?'bridge_standby':'grok_standby',{scope:'task',expected:targets[side],project_id})
        assert.equal(event.next,'claim')
        assert.equal(event.project_id,project_id)
        const task_id=event.task_id
        const job=await fn(tool,{action:'claim',task_id})
        assert.equal(job.project_id,project_id)
        assert.equal(job.next,codex?'review':'execute')
        assert.ok((codex?job.task:job.project_prompt).includes('【'+stage+'】'))
        if(!codex)assert.ok(job.project_prompt.includes('窗口同步成功'))
        const ack=await fn(tool,{action:'complete',task_id,ticket:job.ticket,message})
        assert.equal(ack.delivered,true)
        assert.equal(ack.continue_project,more)
      }
      await step('codex','拆分计划',JSON.stringify({items:[
        {title:'同步',task:'确认返回结果',owner:'a',reviewer:'c',batch:1,paths:['test/a.txt']},
        {title:'复验',task:'在第二窗口验证',owner:'b',reviewer:'c',batch:1,paths:['test/b.txt']}
      ]}),true)
      await step('grok','交叉复核',JSON.stringify({decision:'pass',reason:'同步结果符合预期'}),true)
      await step('grok','交叉复核',JSON.stringify({decision:'pass',reason:'第二窗口已验证'}),true)
      const finished=gx('grok_standby',{scope:'task',expected:targets.grok,project_id})
      finished.catch(()=>{})
      await step('codex','项目总结','隔离项目已完成',false)
      assert.equal((await finished).next,'stop')
      const review=await project('status')
      assert.equal(review.state,'review',review.note)
      assert.deepEqual(review.items.map(i=>[i.owner,i.reviewer,i.state]),[['a','c','复核通过'],['b','c','复核通过']])
      assert.equal((await project('accept',{id:project_id,revision:review.revision})).state,'accepted')
      console.log('PASS: parallel batch via Codex app-server, two DSH sessions, one shared Grok MCP reviewer with mock inbox and automatic standby release')
      // A fresh project with the same synthetic chats, this time with Codex
      // as a member. No code or commands from any model are ever evaluated.
      assert.equal(options.supportsCodexMembers,true)
      const scope='仅在测试目录操作。禁止安装依赖、联网或转派。'
      const development_scope='仅可写入 member.test.mjs 并运行 node --test member.test.mjs'
      fixtureStages([['拆分计划',JSON.stringify({items:[
        {title:'本地测试',task:'验证示例结果',owner:'a'},
        {title:'文字记录',task:'汇总示例结果',owner:'b'}
      ]})],['项目总结','模拟项目验收材料已齐备']])
      try{
        const dev=await project('start',{members:{lead:member('dsh'),a:{...member('codex'),development_scope},b:member('grok')},
          goal:'隔离开发及复核',scope,criteria:'测试通过且第二项完成复核',limit:2,retries:0,
          confirmed:true,sheet:join(home,'standby.md'),report:home})
        assert.ok(dev.ok,dev.error)
        const id=dev.id,bind={scope:'task',expected:targets.codex,project_id:id}
        await assert.rejects(cx('bridge_standby',bind))
        await assert.rejects(cx('bridge_standby',{...bind,development_scope:'different'}))
        const get=async next=>{
          const signal=await cx('bridge_standby',{...bind,development_scope})
          assert.equal(signal.next,'claim')
          assert.equal(signal.project_id,id)
          const task_id=signal.task_id
          await assert.rejects(cx('bridge_review',{action:'claim',task_id}))
          const invoke=(action,data={})=>cx('bridge_project_work',{action,task_id,project_id:id,...data})
          const job=await invoke('claim')
          assert.equal(job.next,next);assert.equal(job.project_id,id);assert.equal(job.task_id,task_id)
          assert.equal(job.development_scope,development_scope);assert.equal(job.scope,scope)
          await assert.rejects(invoke('claim'))
          const ticket=job.ticket
          const check=async()=>assert.equal((await invoke('status',{ticket})).next,'continue')
          return {check,task:job.task,async submit(message){
            await check()
            const ack=await invoke('complete',{ticket,message})
            assert.equal(ack.delivered,true);assert.equal(ack.project_id,id)
            assert.equal(ack.continue_project,true)
          }}
        }
        const grokStep=async message=>{
          const signal=await gx('grok_standby',{scope:'task',expected:targets.grok,project_id:id})
          assert.equal(signal.project_id,id)
          const task_id=signal.task_id
          const g=await gx('grok_work',{action:'claim',task_id})
          assert.equal(g.project_id,id)
          const ack=await gx('grok_work',{action:'complete',task_id,ticket:g.ticket,message})
          assert.equal(ack.delivered,true)
        }
        const coding=await get('execute')
        assert.ok(coding.task.includes('【执行】'))
        await coding.check()
        writeFileSync(join(home,'member.test.mjs'),"import assert from 'node:assert/strict'; assert.equal(2+3,5)\n",{flag:'wx'})
        await coding.check()
        const node=spawnSync(process.execPath,['--test','member.test.mjs'],{cwd:home,windowsHide:true,timeout:10000})
        assert.equal(node.status,0)
        await coding.submit('测试文件 member.test.mjs 已创建，node --test 通过。')
        await grokStep('{"decision":"pass","reason":"样例测试通过"}')
        await grokStep('第二项的隔离回报')
        const reviewOnly=await get('review')
        assert.ok(reviewOnly.task.includes('第二项的隔离回报'))
        await reviewOnly.submit('{"decision":"pass","reason":"收到了第二项的隔离回报"}')
        assert.equal((await cx('bridge_standby',{...bind,development_scope})).next,'stop')
        const complete=await project('status')
        assert.equal(complete.state,'review',complete.note)
        assert.equal((await project('accept',{id,revision:complete.revision})).state,'accepted')
        console.log('PASS: Codex app-server scoped member execution, fixture Node test, text-only review, denied scope mismatch and duplicate claim, stop after summary')
      }finally{fixtureStages(null)}
    }
    const after=await rpc('thread/turns/list',{threadId:targets.codex,limit:5,itemsView:'full'})
    assert.equal(after.data.length,1)
    console.log('PASS: desktop stop releases Codex standby, no second writer or extra model turn')
  }finally{clearTimeout(deadline);subscription.destroy();owner.stdin.end()}
}

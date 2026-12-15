// Two successive DSH plugin lifetimes share the real SQLite archive and
// receipt ledger. Everything outside the bridge is synthetic, including the
// desktop, worker IDs, model routes and inbox. Never import local.json.
import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {copyFileSync,mkdtempSync,mkdirSync,readdirSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath,pathToFileURL} from 'node:url'
import {setImmediate as turn} from 'node:timers/promises'
import {fixtureInbox} from './fixture-inbox.mjs'

const scratch=mkdtempSync(join(tmpdir(),'agentdesk-archive-'))
process.on('exit',()=>rmSync(scratch,{recursive:true,force:true,maxRetries:3}))
const src=fileURLToPath(new URL('../dsh-plugin/',import.meta.url))
for(const name of readdirSync(src)){
  if(name.endsWith('.js')||['control-schema.json','package.json'].includes(name))
    copyFileSync(join(src,name),join(scratch,name))
}
for(const key of ['CODEX_HOME','GROK_HOME','DSH_HOME','AGENTDESK_DATA'])process.env[key]=join(scratch,key)
const load=name=>import(pathToFileURL(join(scratch,name+'.js')).href)
const {Bridge}=await load('bridge')
const {Ledger}=await load('ledger')
const {Grok}=await load('grok')
const {Xiaoge}=await load('xiaoge')
const {ProjectArchive}=await load('archive')
const desktop='桌面协作台'
const plan=(...owners)=>JSON.stringify({items:owners.map((owner,i)=>({title:'Item '+i,task:'Test item '+i,owner}))})
const verdict=(decision='pass',reason='verified')=>JSON.stringify({decision,reason})
const good=async request=>{const r=await request;assert.equal(r.ok,true,r.error);return r}
const denied=async request=>assert.equal((await request).ok,false,'operation must be refused')
const confirm=p=>({id:p.id,revision:p.revision,confirmed:true})

async function scenario(name,test){
  const home=join(scratch,'.build','assurance-'+randomUUID())
  mkdirSync(home,{recursive:true})
  const sheet=join(home,'sheet.txt')
  writeFileSync(sheet,'Temporary test data')
  const Inbox=fixtureInbox(Xiaoge,home)
  const group=Object.fromEntries(['lead','a','b','caller'].map(k=>[k,{
    id:'session-'+randomUUID(),route:{provider:'offline',model:'demo-'+k},side:'dsh'
  }]))
  const {lead,a,b,caller}=group
  const options={members:{lead,a,b},goal:'Synthetic archive test',scope:'Only fixture data',criteria:'Verify results',
    limit:4,retries:1,parallel:1,sheet,report:home,confirmed:true}
  const calls=[]
  const open=new Set()
  const abort=new AbortController()
  function boot(){
    const routes=new Map(Object.values(group).map(m=>[m.id,{...m.route}]))
    const grok=new Grok({exe:'',home,room:home})
    const pending=[]
    let notify
    const ctrl={
      list:async()=>({items:[...routes].map(([sessionId,route])=>({sessionId,agentAvailable:true,
        projections:{values:{title:'Same synthetic title',modelSelection:{next:route}}}}))}),
      state:async()=>({running:false}),page:async()=>({records:[]}),
      async prompt({sessionId,requestId,content}){
        const emit=(type,data)=>bridge.event({id:sessionId},{type,data,seq:1})
        emit('user/message',{source:{rpcId:requestId}})
        const message={sessionId,prompt:content[0].text,reply(text){
          emit('assistant/message',{message:{content:[{type:'text',text}]}})
          emit('turn/end',{reason:'completed'})
        }}
        calls.push(message);pending.push(message);notify?.()
        return {accepted:true}
      }
    }
    const cx={list:async()=>[],send:async()=>assert.fail('unexpected CLI invocation'),dispose(){}}
    const bridge=new Bridge({sessionController:ctrl},cx,grok,new Ledger(join(home,'events.sqlite')))
    open.add(bridge)
    bridge.work.current=async id=>routes.get(id)
    bridge.tasks.inbox=new Inbox()
    const archive=new ProjectArchive(home)
    bridge.projects.attach(archive,'dsh')
    const project=(action,data={},origin=desktop)=>bridge.dispatch({op:'project',action,...data},origin)
    const local=(action,data={})=>bridge.dispatch({op:'control',action,...data},desktop)
    const assistant=(action,data={})=>bridge.dispatch({op:'control',action,...data},'DSH 助手',caller.id)
    const status=()=>bridge.projects.status()
    const state=async expected=>{
      const changes=bridge.meeting.changes
      for(;;){
        const rev=changes.revision
        const p=status()
        if(p.state===expected)return p
        assert.ok(['running','waiting','paused'].includes(p.state),p.state+' '+p.note)
        await changes.wait(rev,abort.signal)
      }
    }
    async function receive(role){
      if(!pending.length)await new Promise(resolve=>{notify=resolve})
      notify=null
      const msg=pending.shift()
      if(role)assert.equal(msg.sessionId,group[role].id,'wrong member, expected '+role)
      return msg
    }
    const reply=async(role,body)=>{const msg=await receive(role);msg.reply(body);return msg.prompt}
    return {archive,bridge,project,routes,ctrl,status,receive,reply,state,local,assistant,grok,
      start:fields=>good(project('start',{...options,...fields})),
      close(){if(open.delete(bridge))bridge.dispose()}}
  }
  let timer
  const timeout=new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Timeout: '+name)),10000)})
  try{
    await Promise.race([test({home,boot,group,options,calls,signal:abort.signal}),timeout])
    console.log('PASS: '+name)
  }finally{
    clearTimeout(timer)
    abort.abort()
    for(const bridge of open)bridge.dispose()
    await turn()
  }
}

await scenario('DSH restart retains completed items and task IDs, never old policy, automatic work or acceptance',
  async({boot,options,group,calls})=>{
    const first=boot()
    const {revision,instance}=await good(first.local('panel'))
    const {policy}=await good(first.local('grant',{revision,instance,confirmed:true,scope:options.scope,
      project:true,task:false,meeting:false,rounds:2,limit:3,retries:1,parallel:1,leadAuto:false,independent:false,
      participants:Object.values(options.members)}))
    await good(first.assistant('project_start',{seats:['w1','w2','w3'],request_id:randomUUID(),
      grant_id:policy.id,goal:options.goal,criteria:options.criteria}))
    await first.reply('lead',plan('a','b'))
    await first.reply('a','First evidence')
    await first.reply('b',verdict())
    const original=await first.receive('b')
    const started=first.status()
    assert.equal(started.policyId,policy.id)
    assert.equal(started.items[0].state,'复核通过')
    const oldTask=started.active[0].task_id
    assert.equal(first.bridge.ledger.read(oldTask).state,'working')
    const raw=JSON.stringify(first.archive.read(started.id))
    for(const value of [policy.id,'policyId','managedBy','"prompt":','"ticket":'])assert(!raw.includes(value))
    first.close()

    const second=boot()
    const saved=second.status()
    assert.equal(saved.id,started.id)
    assert.equal(saved.state,'interrupted')
    assert.equal(saved.interruptedSteps[0].task_id,oldTask)
    assert.deepEqual(saved.active,[])
    assert.deepEqual(saved.items[0],started.items[0])
    assert.equal((await good(second.local('panel'))).policy,null)
    await denied(second.assistant('resume',{...confirm(saved),request_id:randomUUID(),grant_id:policy.id}))
    await denied(second.project('restore',confirm(saved),'Codex'))
    await denied(second.project('restore',confirm(saved),'DSH 助手'))
    await denied(second.project('restore',{...confirm(saved),confirmed:false}))
    await denied(second.project('restore',confirm(started)))
    await denied(second.project('resume',confirm(saved)))
    const {id,route}=group.b
    second.routes.delete(id)
    second.routes.set('session-'+randomUUID(),route)
    await denied(second.project('restore',confirm(saved)))
    second.routes.set(id,{...route,provider:'changed'})
    await denied(second.project('restore',confirm(saved)))
    second.routes.set(id,{...route,model:'changed'})
    await denied(second.project('restore',confirm(saved)))
    original.reply('Stale result from the previous lifetime')
    await turn()
    assert.equal(calls.length,4)
    assert.deepEqual(second.status(),saved)
    assert.equal(second.bridge.tasks.rows.size,0)

    second.routes.set(id,route)
    const resumed=good(second.project('restore',confirm(saved)))
    await denied(second.project('restore',confirm(saved)))
    await resumed
    const retry=await second.receive('b')
    assert.notEqual(second.status().active[0].task_id,oldTask)
    retry.reply('Reconciled second evidence')
    await second.receive('a')
    assert.equal(second.status().items[1].state,'复核中')
    second.close()
    const third=boot()
    const interrupted=third.status()
    assert.equal(interrupted.state,'interrupted')
    assert.equal(interrupted.items[1].report,'Reconciled second evidence')
    assert.equal(interrupted.items[1].attempt,1)
    await good(third.project('restore',confirm(interrupted)))
    assert.match(await third.reply('a',verdict()),/Reconciled second evidence/)
    await third.reply('lead','Final summary')
    const review=await third.state('review')
    assert.deepEqual(review.items[0],started.items[0])
    assert.equal(review.items[1].attempt,1)
    third.close()
    const fourth=boot()
    assert.equal(fourth.status().state,'review')
    assert.equal(fourth.status().summary,'Final summary')
    await denied(fourth.project('restore',confirm(review)))
    await denied(fourth.project('accept',confirm(review),'DSH 助手'))
    await denied(fourth.project('accept',confirm(interrupted)))
    assert.equal((await good(fourth.project('accept',confirm(review)))).state,'accepted')
    fourth.close()
    const fifth=boot()
    assert.equal(fifth.status().state,'idle')
    assert.equal(fifth.archive.read(started.id).state,'accepted')
    assert.equal(fifth.archive.list().length,1)
    assert.equal(calls.length,8)
  })

await scenario('Only an explicitly rebound Grok seat may claim its new task, never restore the old pairing or ticket',
  async({boot,group,signal,calls})=>{
    const first=boot()
    const old=first.grok.pair('Demo')
    const {lead,a}=group
    const {id}=await first.start({members:{lead,a,b:{side:'grok',id:old.id}}})
    await first.reply('lead',plan('a'))
    await first.reply('a','DSH evidence')
    const waiting=await first.state('waiting')
    assert.equal(waiting.active[0].role,'b')
    assert(!JSON.stringify(first.archive.read(id)).includes(old.code))
    first.close()
    const second=boot()
    const saved=second.status()
    const fresh=second.grok.pair('Demo')
    await denied(second.project('restore',confirm(saved)))
    await denied(second.project('restore',{...confirm(saved),grok:{b:a.id}}))
    await denied(second.project('restore',{...confirm(saved),grok:{b:fresh.id}},'Grok'))
    assert.equal(second.bridge.tasks.rows.size,0)
    await good(second.project('restore',{...confirm(saved),grok:{b:fresh.id}}))
    const next=await second.state('waiting')
    assert.equal(next.members.b.id,fresh.id)
    const standby=code=>second.bridge.dispatch({op:'standby',project_id:id,expected:fresh.id,scope:'task',signal,hold:true,code},'Grok')
    await denied(standby(old.code))
    const event=await good(standby(fresh.code))
    assert.notEqual(event.task_id,waiting.active[0].task_id)
    const worker=(action,fields={})=>second.bridge.dispatch({op:'worker',action,task_id:event.task_id,code:fresh.code,...fields},'Grok')
    const {ticket,project_prompt}=await good(worker('claim'))
    assert.match(project_prompt,/DSH evidence/)
    await denied(worker('claim'))
    const body=JSON.stringify(second.archive.read(id))
    for(const secret of [ticket,fresh.code,old.code])assert(!body.includes(secret))
    await good(worker('complete',{ticket,message:verdict()}))
    await second.reply('lead','Summary after rebind')
    assert.equal((await second.state('review')).items[0].attempt,1)
    assert.equal(calls.length,3)
  })

await scenario('A blocked project can rebind Grok on the desktop without losing its stop reason or dispatching a retry',
  async({boot,options,calls})=>{
    const first=boot()
    const old=first.grok.pair('Demo')
    const members={...options.members,c:{side:'grok',id:old.id}}
    const {id}=await good(first.project('startGroup',{...options,members}))
    await first.reply('lead',JSON.stringify({items:[{title:'Fixture',task:'Check boundary',owner:'a',reviewer:'b'}]}))
    await first.reply('a','Initial evidence')
    await first.reply('b',verdict('blocked','Missing boundary check'))
    const blocked=await first.state('blocked')
    assert.deepEqual(blocked.recovery.retry,[1])
    assert.equal(blocked.items[0].review,'Missing boundary check')
    first.close()

    const second=boot()
    const saved=second.status()
    assert.equal(saved.state,'blocked')
    assert.equal(saved.members.c.id,old.id)
    const fresh=second.grok.pair('Demo')
    const request={...confirm(saved),grok:{c:fresh.id}}
    await denied(second.project('restore',request))
    await denied(second.project('rebind',request,'DSH 助手'))
    await denied(second.project('rebind',{...request,confirmed:false}))
    await denied(second.project('rebind',{...request,grok:{c:old.id}}))
    await denied(second.project('rebind',{...request,grok:{c:randomUUID()}}))
    assert.deepEqual(second.status(),saved)
    await good(second.project('rebind',request))
    await denied(second.project('rebind',request))
    await turn()
    const rebound=second.status()
    assert.equal(rebound.state,'blocked')
    assert.equal(rebound.members.c.id,fresh.id)
    for(const role of ['lead','a','b'])assert.deepEqual(rebound.members[role],saved.members[role])
    assert.equal(rebound.note,blocked.note)
    assert.deepEqual(rebound.items,saved.items)
    assert.deepEqual(rebound.recovery,blocked.recovery)
    assert.deepEqual(rebound.active,[])
    assert.equal(second.bridge.tasks.rows.size,0)
    assert.equal(calls.length,3)
    const stored=second.archive.read(id)
    assert.equal(stored.members.c.id,fresh.id)
    assert.equal(stored.note,blocked.note)
    assert(!JSON.stringify(stored).includes(fresh.code))

    const retry={index:1,extra:0}
    await denied(second.project('recover',{...confirm(saved),...retry}))
    await good(second.project('recover',{...confirm(rebound),...retry}))
    assert.match(await second.reply('a','Revised evidence'),/Missing boundary check/)
    await second.reply('b',verdict())
    await second.reply('lead','Checked again')
    const review=await second.state('review')
    assert.equal(review.items[0].attempt,2)
    assert.equal(calls.length,6)
  })

await scenario('Graceful shutdown persists the interruption before any new writer acquires the archive',
  async({boot,home,calls})=>{
    const first=boot()
    const {id}=await first.start()
    await first.receive('lead')
    const running=first.status()
    const observer=new ProjectArchive(home)
    try{
      assert.equal(observer.read(id).state,'running')
      first.close()
      const interrupted=observer.read(id)
      assert.equal(interrupted.state,'interrupted')
      assert.equal(interrupted.revision,running.revision+1)
      assert.equal(interrupted.interruptedSteps[0].task_id,running.active[0].task_id)
      assert.deepEqual(interrupted.active,[])
      const second=boot()
      assert.deepEqual(second.archive.read(id),interrupted)
      assert.deepEqual(second.status().interruptedSteps,interrupted.interruptedSteps)
      assert.equal(calls.length,1)
    }finally{observer.close()}
  })

await scenario('Interrupted rework retains its history and retry allowance, explicit stop remains terminal',
  async({boot,calls})=>{
    const first=boot()
    const {id}=await first.start()
    await first.reply('lead',plan('a'))
    await first.reply('a','Initial evidence')
    await first.reply('b',verdict('rework','Add a boundary case'))
    await first.receive('a')
    await good(first.project('pause',{id}))
    assert.equal(first.status().items[0].attempt,2)
    first.close()
    const second=boot()
    const saved=second.status()
    assert.equal(saved.state,'interrupted')
    assert.equal(saved.items[0].history.length,1)
    second.close()
    const third=boot()
    assert.deepEqual(third.status(),saved)
    await good(third.project('restore',confirm(saved)))
    assert.match((await third.receive('a')).prompt,/Add a boundary case/)
    assert.equal(third.status().items[0].attempt,2)
    assert.deepEqual(third.status().items[0].history,saved.items[0].history)
    await good(third.project('stop',{id}))
    third.close()
    const next=boot()
    const stored=next.archive.read(id)
    assert.equal(stored.state,'stopped')
    assert.equal(next.status().state,'idle')
    await denied(next.project('restore',confirm(stored)))
    assert.equal(calls.length,5)
  })

await scenario('A Codex member must be the same session and repeat its approved scope after service recovery',
  async({boot,group,signal,calls})=>{
    const member={side:'codex',id:randomUUID(),development_scope:'Synthetic sample only'}
    const list=id=>async()=>[{id,title:'Codex fixture'}]
    const first=boot()
    first.bridge.codex.list=list(member.id)
    const {id}=await first.start({members:{lead:group.lead,a:member,b:group.b}})
    await first.reply('lead',plan('a'))
    await first.state('waiting')
    first.close()
    const second=boot()
    const saved=second.status()
    const viaCodex=q=>second.bridge.dispatch({...q,target:member.id},'Codex')
    const wait=scope=>viaCodex({op:'standby',scope:'task',signal,project_id:id,expected:member.id,hold:true,
      development_scope:scope})
    second.bridge.codex.list=list(randomUUID())
    await denied(second.project('restore',confirm(saved)))
    second.bridge.codex.list=list(member.id)
    second.bridge.codex.check=async target=>assert.equal(target,member.id)
    assert.equal((await good(wait(member.development_scope))).next,'stop')
    assert.equal(second.bridge.wake.pending.size,0)
    await good(second.project('restore',confirm(saved)))
    await second.state('waiting')
    await denied(wait('Different scope'))
    const {task_id}=await good(wait(member.development_scope))
    const worker=(action,fields={})=>viaCodex({op:'worker',task_id,action,developer:true,project_id:id,...fields})
    await denied(viaCodex({op:'worker',task_id,action:'claim'}))
    const claim=await good(worker('claim'))
    assert.equal(claim.development_scope,member.development_scope)
    assert.equal(claim.next,'execute')
    await good(worker('complete',{ticket:claim.ticket,message:'Synthetic scoped result'}))
    await second.reply('b',verdict())
    await second.reply('lead','Final summary')
    await second.state('review')
    assert.equal(calls.length,3)
  })

await scenario('A partially received parallel batch repeats only the reconciled unfinished implementation',
  async({boot,group,options,calls})=>{
    const pair=async host=>{
      const rows=[await host.receive(),await host.receive()]
      const both=new Map(rows.map(m=>[m.sessionId,m]))
      assert.equal(both.size,2)
      return [both.get(group.a.id),both.get(group.b.id)]
    }
    const first=boot()
    await good(first.project('startParallel',{...options,parallel:2}))
    const items=['a','b'].map((owner,i)=>({owner,reviewer:i?'a':'b',batch:1,paths:[owner+'.txt'],
      title:'Component '+owner,task:'Check component '+owner}))
    await first.reply('lead',JSON.stringify({items}))
    const [received]=await pair(first)
    received.reply('A saved')
    await turn()
    assert.deepEqual(first.status().items.map(x=>x.state),['待复核','开发中'])
    first.close()
    const second=boot()
    const saved=second.status()
    assert.deepEqual(saved.interruptedSteps.map(step=>step.role),['b'])
    await good(second.project('restore',confirm(saved)))
    await second.reply('b','B resumed')
    const [a,b]=await pair(second)
    assert.match(a.prompt,/B resumed/)
    assert.match(b.prompt,/A saved/)
    a.reply(verdict())
    b.reply(verdict())
    await second.reply('lead','Both verified')
    const done=await second.state('review')
    assert.deepEqual(done.items.map(x=>x.attempt),[1,1])
    assert.equal(calls.length,7)
  })

await scenario('Damaged body fails verification, refuses restart and does not dispatch',
  async({boot,home,calls})=>{
    const first=boot()
    const {id}=await first.start()
    await first.receive('lead')
    first.close()
    const check=new ProjectArchive(home)
    try{
      check.db.prepare('UPDATE projects SET body=? WHERE id=?').run('{}',id)
      assert.throws(()=>check.read(id),/校验失败/)
      assert.throws(()=>check.acquire('dsh'),/校验失败/)
      assert.equal(calls.length,1)
    }finally{check.close()}
  })

await scenario('A new owner fences stale archive writes without interfering with the independent service',
  async({boot,home,calls})=>{
    const first=boot()
    const {id}=await first.start()
    await first.receive('lead')
    const other=new ProjectArchive(home)
    try{
      assert.equal(other.acquire('service'),null)
      await good(first.project('pause',{id}))
      const second=boot()
      const snapshot=second.archive.read(id)
      assert.equal(snapshot.state,'interrupted')
      await denied(first.project('resume',{id}))
      assert.equal(first.bridge.projects.storageFailure,true)
      first.close()
      assert.deepEqual(other.read(id),snapshot)
      assert.equal(calls.length,1)
    }finally{other.close()}
  })

await scenario('The first durable acknowledgement includes the implementation evidence before review starts',
  async({boot,calls})=>{
    const first=boot()
    const {id}=await first.start()
    await first.reply('lead',plan('a'))
    const work=await first.receive('a')
    const task=first.status().active[0].task_id
    const saved=Promise.withResolvers()
    // Tear down synchronously on the receipt event, before phase() resumes.
    const events=first.bridge.meeting.changes.events
    const capture=()=>{
      const last=first.status().events.at(-1)
      if(last.task_id!==task||!last.text.includes('已收到回报'))return
      events.off('changed',capture)
      saved.resolve(first.archive.read(id))
      first.close()
    }
    events.on('changed',capture)
    work.reply('Durable implementation')
    const record=await saved.promise
    assert.equal(record.items[0].report,'Durable implementation')
    assert.equal(record.items[0].state,'待复核')
    const second=boot()
    assert.equal(second.status().state,'interrupted')
    await good(second.project('restore',confirm(second.status())))
    assert.match(await second.reply('b',verdict()),/Durable implementation/)
    await second.reply('lead','Summary')
    await second.state('review')
    assert.equal(calls.length,4)
  })

await scenario('The retiring DSH process cannot send a task after awaiting a host check across takeover',
  async({boot,calls})=>{
    const first=boot()
    const entered=Promise.withResolvers(),resume=Promise.withResolvers()
    first.ctrl.state=async()=>{
      entered.resolve()
      await resume.promise
      return {running:false}
    }
    const {id}=await first.start()
    await entered.promise
    const second=boot()
    const snapshot=second.archive.read(id)
    assert.equal(snapshot.state,'interrupted')
    assert(!first.archive.owns()&&second.archive.owns())
    resume.resolve()
    await turn()
    assert.equal(calls.length,0)
    assert.equal(first.bridge.ledger.db.prepare('SELECT count(*) n FROM claims').get().n,0)
    assert.deepEqual(second.archive.read(id),snapshot)
  })

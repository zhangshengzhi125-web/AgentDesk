// Real local pipe and service process, disposable CLI adapters, no DSH or network.
import {spawn,execFileSync} from 'node:child_process'
import {once} from 'node:events'
import {createInterface} from 'node:readline'
import {connect} from 'node:net'
import {mkdtempSync,readFileSync,realpathSync,writeFileSync,mkdirSync,existsSync,rmSync} from 'node:fs'
import {join,resolve} from 'node:path'
import {tmpdir} from 'node:os'
import {setTimeout as delay} from 'node:timers/promises'
import assert from 'node:assert/strict'
import {build} from '../dsh-plugin/events.js'
import {Independent} from '../dsh-plugin/independent.js'

const home=mkdtempSync(join(realpathSync(tmpdir()),'agentdesk-service-'))
const root=join(home,'AgentDesk'),repo=join(home,'repo'),worker=join(home,'worker.mjs')
const config=join(root,'adapters.json'),file=join(root,'service.json'),calls=join(home,'calls.txt')
const env={...process.env,AGENTDESK_DATA:home}
for(const k of Object.keys(env))if(/^GIT_|API_KEY|^CODEX_|^DSH_|^OPENAI_/i.test(k))delete env[k]
const entry=resolve('dsh-plugin/service.js')
mkdirSync(root);mkdirSync(repo)
const write=(file,data)=>writeFileSync(file,JSON.stringify(data))
const git=(...args)=>execFileSync('git',['-c','user.email=fixture@example.test','-c','user.name=Fixture',
  '-c','core.hooksPath='+join(home,'no-hooks'),...args],{cwd:repo,env:{...env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'NUL'},encoding:'utf8',windowsHide:true}).trim()
const positions=['lead','a','b']
const rows=positions.map((id,i)=>({id,title:'Example '+id,command:process.execPath,develop:i>0,args:[worker,calls]}))
write(config,{version:1,adapters:rows})
writeFileSync(worker,`
import {writeFileSync,appendFileSync,existsSync} from 'node:fs'
let data=''
for await(const chunk of process.stdin)data+=chunk
const q=JSON.parse(data)
appendFileSync(process.argv[2],q.kind+' '+q.index+' '+q.taskId+'\\n')
const writing=q.prompt.includes('git-fixture')
let report
if(q.kind==='plan'){
 const full=q.prompt.includes('eight-fixture')
 const owners=full?['a','b','c','d']:['a','b']
 report=JSON.stringify({items:owners.map((owner,i)=>({
    title:'item '+i,owner,reviewer:full?'efga'[i]:i?'a':'b',task:'do '+i,paths:writing?[owner+'.txt']:[],dependsOn:[],
    ...(writing?{batch:1}:{})
 }))})
}else if(q.kind==='implement'){
 if(writing){
   if(q.readOnly)process.exit(9)
   writeFileSync(q.role+'.txt',q.role+' output\\n')
 }else if(!q.readOnly)process.exit(10)
 report='fixture complete '+q.role
}else if(q.kind==='review'){
 if(q.index===2&&!writing&&existsSync(process.argv[2]+'.hold')){
   for(let i=0;i<900&&!existsSync(process.argv[2]+'.release');i++)await new Promise(r=>setTimeout(r,50))
 }
 report=JSON.stringify({decision:'pass',reason:'checked'})
}else report='finished'
console.log(JSON.stringify({version:1,taskId:q.taskId,report}))
`)
let child,meta,client,events
const launch=()=>spawn(process.execPath,[entry],{cwd:home,windowsHide:true,env,stdio:['ignore','ignore','inherit']})
const pipe=()=>connect('\\\\.\\pipe\\'+meta.name)
const send=(s,q)=>s.write(JSON.stringify({...q,client:'desktop',secret:meta.secret})+'\n')
async function request(action,args={},ok=true){
  const s=pipe()
  s.setTimeout(100000,()=>s.destroy(Error('Timeout')))
  try{
    send(s,{action,...args})
    let data='';for await(const chunk of s)data+=chunk
    const result=JSON.parse(data)
    assert.equal(result.ok,ok,action+' '+result.error)
    return result
  }finally{s.destroy()}
}
async function boot(){
  child=launch()
  for(let n=0;n<200;n++){
    if(existsSync(file)&&JSON.parse(readFileSync(file)).pid===child.pid)break
    assert.equal(child.exitCode,null);await delay(50)
  }
  meta=JSON.parse(readFileSync(file))
  assert.equal(meta.pid,child.pid)
  client=pipe()
  client.setTimeout(90000,()=>client.destroy())
  events=createInterface({input:client})[Symbol.asyncIterator]()
  send(client,{action:'subscribe'})
  assert.equal(JSON.parse((await events.next()).value).kind,'ready')
  const list=await request('list')
  assert.equal(list.version,build)
  return list
}
async function stop(crash=false){
  const done=once(child,'exit')
  client.destroy()
  if(crash)child.kill();else await request('shutdown',{confirmed:true})
  await done
}
async function until(id,check){
  for(;;){
    const p=(await request('get',{id})).project
    if(check(p))return p
    assert(!['stopped','blocked','review'].includes(p.state),p.state+' '+p.note)
    assert(!(await events.next()).done)
  }
}
const command=({id,revision})=>({id,revision,confirmed:true})
try{
  const first=await boot()
  assert.equal(first.adapters.length,3)
  assert(!JSON.stringify(first).includes(worker))
  const duplicate=launch()
  assert.equal((await once(duplicate,'exit'))[0],2)
  const q={members:{lead:'lead',a:'a',b:'b'},goal:'text only',scope:'fixture',criteria:'outputs',
    repo:'',parallel:1,confirmed:true,configRevision:first.configRevision}
  await request('start',{...q,confirmed:false},false)
  await request('start',{...q,configRevision:'changed'},false)
  await request('start',{...q,parallel:2},false)
  await request('start',{...q,members:{...q.members,b:'a'}},false)
  assert(!existsSync(calls))
  console.log('PASS: private pipe, single service, validated roster and consent, no implicit execution')
  writeFileSync(calls+'.hold','test')
  const {project:p}=await request('start',q)
  const point=await until(p.id,x=>x.items[1]?.state==='复核中'&&x.active.some(s=>s.workerPid))
  for(let i=0;i<300&&!readFileSync(calls,'utf8').includes('review 2 ');i++)await delay(50)
  assert.ok(readFileSync(calls,'utf8').includes('review 2 '))
  assert.equal(point.items[0].state,'复核通过')
  const paused=(await request('pause',command(point))).project
  assert.equal(paused.state,'paused')
  await request('shutdown',{confirmed:true},false)
  await request('resume',command(point),false)
  await stop(true)
  const list=await boot()
  assert.equal(list.projects[0].state,'interrupted')
  const saved=(await request('get',{id:p.id})).project
  assert.equal(saved.items[0].state,'复核通过')
  assert.equal(saved.items[1].report,'fixture complete b')
  assert(!JSON.stringify(saved).includes(worker))
  await request('resume',command(saved),false)
  await request('restore',{...command(saved),configRevision:'bad'},false)
  assert.equal(saved.interruptedSteps[0].workerPid,point.active[0].workerPid)
  // Windows job containment may already have reaped the original worker.
  // The test runner is a known-live PID even on hosts that kill every child.
  await assert.rejects(Independent.prototype.checkRestore({interruptedSteps:[{workerPid:process.pid}]},{}),/进程/)
  let alive=true
  try{process.kill(point.active[0].workerPid,0)}catch(e){assert.equal(e.code,'ESRCH');alive=false}
  if(alive){
    const busy=await request('restore',{...command(saved),configRevision:first.configRevision},false)
    assert.match(busy.error,/进程/)
  }
  assert.equal(readFileSync(calls,'utf8').split('review 2 ').length,2)
  writeFileSync(calls+'.release','ready')
  for(let n=0;n<200;n++){
    try{process.kill(point.active[0].workerPid,0)}
    catch(e){assert.equal(e.code,'ESRCH');break}
    await delay(25)
  }
  await request('restore',{...command(saved),configRevision:first.configRevision})
  const done=await until(p.id,x=>x.state==='review')
  const log=readFileSync(calls,'utf8').trim().split('\n')
  assert.equal(log.filter(l=>l.startsWith('implement')).length,2)
  assert.equal(log.filter(l=>l.startsWith('plan')).length,1)
  assert.equal(log.filter(l=>l.startsWith('review 1')).length,1)
  assert.equal(new Set(log.map(l=>l.split(' ').at(-1))).size,log.length)
  await request('accept',command(done))
  console.log('PASS: abrupt exit, pause, explicit restore, pending review only, original reports, manual acceptance')
  git('init','-q','-b','main')
  writeFileSync(join(repo,'anchor.txt'),'initial\n')
  git('add','.');git('commit','-q','-m','seed')
  const base=git('rev-parse','HEAD')
  const group=(await request('start',{...q,repo,parallel:2,goal:'git-fixture'})).project
  const final=await until(group.id,x=>x.state==='review')
  assert.equal(final.base,base)
  assert.notEqual(final.items[0].space.path,final.items[1].space.path)
  for(const [i,job] of final.items.entries()){
    const detail=await request('diff',{id:group.id,index:i+1})
    assert.equal(detail.files[0].path,job.owner+'.txt')
    assert.ok(detail.diff.includes(job.owner+' output'))
  }
  const changed=join(final.items[0].space.path,'a.txt')
  writeFileSync(changed,'changed after review')
  await request('accept',command(final),false)
  writeFileSync(changed,'a output\n')
  await request('accept',command(final))
  assert.equal(git('rev-parse','HEAD'),base)
  assert.equal(git('status','--porcelain'),'')
  await stop()
  assert.equal((await boot()).projects.filter(p=>p.state==='accepted').length,2)
  console.log('PASS: two adapter worktrees, real diff, post-review change blocks approval, source stays clean, history persists')
  const reviewer=join(home,'reviewer.mjs')
  writeFileSync(reviewer,`
    let data=''
    for await(const chunk of process.stdin)data+=chunk
    const q=JSON.parse(data)
    if(!q.readOnly||q.kind!=='review'||!'efg'.includes(q.role))process.exit(4)
    console.log(JSON.stringify({version:1,taskId:q.taskId,report:JSON.stringify({decision:'pass',reason:'external '+q.role})}))
  `)
  const fullRows=[...rows,...[...'cdefg'].map(id=>({id,title:'Agent '+id,command:process.execPath,
    develop:'cd'.includes(id),args:'cd'.includes(id)?[worker,calls]:[reviewer]}))]
  write(config,{version:1,adapters:fullRows})
  const {configRevision}=await request('list')
  const members=Object.fromEntries(fullRows.map(({id})=>[id,id]))
  const full={...q,members,configRevision,repo,parallel:4,goal:'git-fixture eight-fixture'}
  await request('start',{...full,parallel:5},false)
  await request('start',{...full,members:{...members,h:'other'}},false)
  await request('start',{...full,members:{...members,g:'f'}},false)
  await request('start',{...full,members:{lead:'lead',a:'a',b:'b',d:'d'}},false)
  const {project:multi}=await request('start',full)
  const complete=await until(multi.id,x=>x.state==='review')
  assert.equal(Object.keys(complete.members).length,8)
  assert.deepEqual(complete.items.map(item=>item.review),['external e','external f','external g','checked'])
  assert.equal(new Set(complete.items.map(item=>item.space.path)).size,4)
  await request('accept',command(complete))
  assert.equal(git('status','--porcelain'),'')
  console.log('PASS: eight distinct seats, four Git tasks in one batch and an independent read-only reviewer program')
  await stop()
}finally{
  client?.destroy()
  if(child&&child.exitCode===null&&child.signalCode===null){const ended=once(child,'exit');child.kill();await ended}
  rmSync(home,{recursive:true,force:true,maxRetries:5,retryDelay:250})
}

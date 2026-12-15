// Only local fixtures run here. Even the Codex protocol test substitutes a
// Node process and uses a non-executable placeholder in the temporary folder.
import assert from 'node:assert/strict'
import childProcess from 'node:child_process'
import {randomUUID} from 'node:crypto'
import {existsSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs'
import {syncBuiltinESMExports} from 'node:module'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {setTimeout as pause} from 'node:timers/promises'
import {loadAdapters,runAdapter} from '../dsh-plugin/adapters.js'
import {PublicError} from '../dsh-plugin/codex.js'

const root=mkdtempSync(join(tmpdir(),'agentdesk adapters - '))
const file=join(root,'adapters.json')
const wrapper=join(root,'worker.mjs')
const marker=join(root,'started.txt')
const cli=join(root,process.platform==='win32'?'codex.exe':'codex')
const setup={id:'dev',title:'示例开发',type:'stdio',command:process.execPath,args:[wrapper],develop:true}
const readonly={...setup,id:'planner',title:'示例协调',develop:false}
const save=(...adapters)=>writeFileSync(file,'\uFEFF'+JSON.stringify({version:1,adapters}))
const configure=options=>{
  save({...setup,...options})
  return loadAdapters(file).get('dev')
}
const request=(options={})=>({projectId:randomUUID(),taskId:randomUUID(),index:1,kind:'implement',
  role:'a',prompt:'执行示例',cwd:root,...options})
const refused=error=>error instanceof PublicError&&!error.message.includes(root)&&!error.message.includes('FIXTURE_PRIVATE')
const launch=(mode,options)=>runAdapter(configure({args:[wrapper,mode]}),request(options))

try{
  const fixture=[
    "import {writeFileSync} from 'node:fs'",
    "let input='';for await(const s of process.stdin)input+=s",
    "const mode=process.argv[2]",
    "const q=mode==='codex'?{}:JSON.parse(input)",
    "const ok=report=>JSON.stringify({version:1,taskId:q.taskId,report})",
    "console.error('FIXTURE_PRIVATE')",
    "switch (mode){",
    "case 'info':console.log(ok(JSON.stringify({input:q,args:process.argv.slice(2),cwd:process.cwd(),private:process.env.AGENTDESK_TEST_PRIVATE})));break",
    "case 'wait':writeFileSync('started.txt',String(process.pid));setInterval(()=>{},1000);break",
    "case 'exit':console.log(ok('FIXTURE_PRIVATE'));process.exitCode=1;break",
    "case 'twice':console.log(ok('first'));console.log(ok('second'));break",
    "case 'bad-id':q.taskId='wrong';console.log(ok('FIXTURE_PRIVATE'));break",
    "case 'bad-json':console.log('FIXTURE_PRIVATE');break",
    "case 'empty':console.log(ok('    '));break",
    "case 'big':process.stdout.on('error',()=>{});console.log(ok('x'.repeat(300000)));break",
    "case 'long':console.log(ok('x'.repeat(16001)));break",
    "case 'broken':process.stdout.write(Buffer.from([255]));break",
    "case 'version':console.log(JSON.stringify({version:2,taskId:q.taskId,report:'unexpected'}));break",
    "case 'extra':console.log(JSON.stringify({version:1,taskId:q.taskId,report:'ok',exec:'unexpected'}));break",
    "case 'duplicate':console.log(ok('FIXTURE_PRIVATE').replace('{','{\"report\":\"a\",'));break",
    "case 'none':break",
    "case 'codex':",
    "console.log(JSON.stringify({type:'thread.started'}))",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',phase:'commentary',text:'FIXTURE_PRIVATE'}}))",
    "console.log(JSON.stringify({type:'item.completed',item:{type:'agent_message',text:input.trim()}}))",
    "if(!input.startsWith('incomplete'))console.log(JSON.stringify({type:'turn.completed'}))",
    "if(input.startsWith('twice'))console.log(JSON.stringify({type:'turn.completed'}))",
    "break",
    "default:console.log(ok('  完成  '))",
    "}"
  ].join('\n')
  writeFileSync(wrapper,fixture)
  writeFileSync(cli,'Not executable')
  assert.equal(loadAdapters(file).size,0)
  writeFileSync(file,'  ')
  assert.equal(loadAdapters(file).size,0)
  assert.throws(()=>loadAdapters('adapters.json'),refused)
  for(const invalid of ['{','[]','{"version":2,"adapters":[]}','{"version":1,"\\u0076ersion":1,"adapters":[]}',
    '{"version":1,"adapters":[],"command":""}',' '.repeat(131073)]){
    writeFileSync(file,invalid)
    assert.throws(()=>loadAdapters(file),refused)
  }
  save(setup,setup)
  assert.throws(()=>loadAdapters(file),refused)
  for(const exe of ['py','pyw','pythonw','python3.12','pypy3','nodejs']){
    const command=join(root,exe+'.exe')
    writeFileSync(command,'Not executable')
    assert.throws(()=>configure({command,args:['./local-script']}),refused)
  }
  for(const invalid of [{id:'bad name'},{title:'标题\n第二行'},{type:'script'},{develop:1},{develop:undefined},
      {shell:true},{args:['./file.mjs']},{args:[]},{args:[wrapper,'\0']},{command:'node.exe'},
      {command:join(root,'missing.exe')},{timeoutMs:0},{timeoutMs:43200001},
      {type:'codex',command:cli,args:['--no']},{type:'codex',args:[]}]){
    assert.throws(()=>configure(invalid),refused)
  }
  console.log('PASS: missing and empty files disable adapters, strict manifest, capabilities and trusted paths')

  save(setup,readonly)
  const roster=loadAdapters(file)
  const dev=roster.get('dev')
  const planner=roster.get('planner')
  assert.equal(roster.size,2)
  assert.equal(Object.isFrozen(dev),true)
  assert.match(dev.fingerprint,/^[a-f0-9]{64}$/)
  assert.equal(dev.fingerprint,loadAdapters(file).get('dev').fingerprint)
  assert.ok(!JSON.stringify([...roster.values()]).includes('worker.mjs'))
  assert.throws(()=>roster.set('new',dev),refused)
  assert.throws(()=>roster.delete('dev'),refused)
  await assert.rejects(runAdapter({...dev},request()),refused)
  await assert.rejects(runAdapter(planner,request()),refused)
  assert.equal(await runAdapter(planner,request({kind:'plan',index:0,role:'lead'})),'完成')
  assert.equal(await runAdapter(dev,request()),'完成')
  for(const invalid of [{index:13},{projectId:'bad'},{taskId:2},{kind:'other'},{role:'h'},{prompt:''},
      {cwd:'relative'},{cwd:join(root,'missing')},{signal:'signal'},{readOnly:1}]){
    await assert.rejects(runAdapter(dev,request(invalid)),refused)
  }
  save({...setup,title:'改名'})
  await assert.rejects(runAdapter(dev,request()),refused)
  save(setup)
  writeFileSync(wrapper,fixture+'\n')
  await assert.rejects(runAdapter(dev,request()),refused)
  console.log('PASS: frozen roster, stale descriptor rejected after config or program change, role and input checks')

  const inspect=configure({args:[wrapper,'info','fixed & arg']})
  const prompt='你好\n"; touch untrusted && echo end > unintended.txt'
  process.env.AGENTDESK_TEST_PRIVATE='FIXTURE_PRIVATE'
  try{
    for(const [kind,readOnly] of [['implement',false],['implement',true],['plan',false],['review',false],['intervene',false],['summary',false]]){
      const q=request({kind,readOnly,prompt,command:'untrusted',args:['untrusted']})
      const r=JSON.parse(await runAdapter(inspect,q))
      assert.deepEqual(r.args,['info','fixed & arg'])
      assert.equal(r.cwd,root)
      assert.equal(r.private,undefined)
      assert.deepEqual(r.input,{version:1,projectId:q.projectId,taskId:q.taskId,index:1,kind,role:'a',prompt,cwd:root,
        readOnly:kind!=='implement'||readOnly})
    }
  }finally{delete process.env.AGENTDESK_TEST_PRIVATE}
  assert.equal(existsSync(join(root,'unintended.txt')),false)
  console.log('PASS: UTF-8 task framing, fixed argv, environment allowlist, read-only stages and flag')

  for(const mode of ['exit','twice','bad-id','bad-json','empty','big','long','broken','version','extra','duplicate','none']){
    await assert.rejects(launch(mode),refused)
  }
  console.log('PASS: wrong ID, exit status, duplicate keys, extra fields, missing, oversized and malformed reports fail closed')

  const abort=new AbortController()
  const wait=configure({args:[wrapper,'wait'],timeoutMs:10000})
  await assert.rejects(runAdapter(wait,request({signal:AbortSignal.abort()})),refused)
  assert.equal(existsSync(marker),false)
  const task=request({signal:abort.signal})
  const started=runAdapter(wait,task)
  const cancelled=assert.rejects(started,error=>refused(error)&&error.message.includes('取消'))
  for(let i=0;!existsSync(marker)&&i<200;i++)await pause(20)
  assert.ok(existsSync(marker))
  await assert.rejects(runAdapter(wait,task),error=>refused(error)&&error.message.includes('重复'))
  abort.abort()
  await cancelled
  const pid=Number(readFileSync(marker,'utf8'))
  assert.throws(()=>process.kill(pid,0),{code:'ESRCH'})
  await assert.rejects(runAdapter(configure({args:[wrapper,'wait'],timeoutMs:200}),request()),
    error=>refused(error)&&error.message.includes('超时'))
  console.log('PASS: duplicate in-flight task blocked, pre-start cancellation, process termination and timeout')

  const original=childProcess.spawn
  let argv
  try{
    childProcess.spawn=(command,args,options)=>{
      assert.equal(command,cli)
      assert.equal(options.shell,false)
      argv=args
      return original(process.execPath,[wrapper,'codex'],options)
    }
    syncBuiltinESMExports()
    const adapter=configure({type:'codex',command:cli,args:[]})
    for(const [kind,readOnly] of [['plan',false],['implement',false],['implement',true],['review',false]]){
      assert.equal(await runAdapter(adapter,request({kind,readOnly,prompt:'测试响应'})),'测试响应')
      const writable=kind==='implement'&&!readOnly
      assert.deepEqual(argv,['--ask-for-approval','never','exec','--ephemeral','--ignore-user-config',
        '--disable','hooks','--disable','apps','--disable','plugins','--disable','skill_mcp_dependency_install',
        '--json','--sandbox',writable?'workspace-write':'read-only',
        ...(writable?[]:['--skip-git-repo-check','--disable','shell_tool']),'-'])
    }
    writeFileSync(join(root,'.git'),'fixture')
    await runAdapter(adapter,request({kind:'review'}))
    assert.equal(argv.includes('--skip-git-repo-check'),false)
    for(const prompt of ['incomplete','twice'])await assert.rejects(runAdapter(adapter,request({prompt})),refused)
    mkdirSync(join(root,'.codex'))
    argv=null
    await assert.rejects(runAdapter(adapter,request()),error=>refused(error)&&error.message.includes('.codex'))
    assert.equal(argv,null)
  }finally{
    childProcess.spawn=original
    syncBuiltinESMExports()
  }
  assert.equal(await launch('normal'),'完成')
  console.log('PASS: simulated Codex CLI, fixed sandbox modes, complete turn required, no real agent invoked')
}finally{
  rmSync(root,{recursive:true,force:true,maxRetries:3,retryDelay:100})
}

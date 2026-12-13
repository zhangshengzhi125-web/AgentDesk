import {fork} from 'node:child_process'
import {once} from 'node:events'
import {randomUUID} from 'node:crypto'
import {fileURLToPath} from 'node:url'
import {dirname,join,resolve} from 'node:path'
import {mkdirSync,readFileSync,writeFileSync,appendFileSync} from 'node:fs'
import {fixtureInbox} from './fixture-inbox.mjs'
import assert from 'node:assert/strict'
import {Ledger,sha,fileDigest} from '../dsh-plugin/ledger.js'
import {Bridge} from '../dsh-plugin/bridge.js'
import {Grok} from '../dsh-plugin/grok.js'
import {Xiaoge} from '../dsh-plugin/xiaoge.js'
import {build} from '../dsh-plugin/events.js'

const script=fileURLToPath(import.meta.url)
const root=resolve(dirname(script),'..')
if(process.argv[2]==='contender'){
  const [db,id]=process.argv.slice(3)
  const ledger=new Ledger(db)
  process.send('ready')
  process.on('message',async command=>{
    if(command==='start'){
      if(ledger.claim(id,'fixture'))process.send('write')
      else {ledger.close();process.disconnect()}
    }else if(command.file){
      if(command.commit){
        ledger.done(id,'reported',{pathHash:sha(command.file),fileHash:await fileDigest(command.file)})
      }
      // Simulate loss of the transport at the indicated boundary, without sending an acknowledgement.
      ledger.close();process.disconnect()
    }
  })
}else{
  const dir=join(root,'.build','assurance-'+randomUUID())
  mkdirSync(dir,{recursive:true})
  const db=join(dir,'ledger.sqlite')
  const result={version:build,scope:'isolated',start:new Date().toISOString(),races:[]}
  for(const commit of [false,true]){
    const id=randomUUID(),grant=randomUUID()
    const log=join(dir,id+'.writes'),file=join(dir,id+'.txt')
    let l=new Ledger(db)
    assert.equal(l.add(id,'fixture','unchanged',grant),true)
    l.close()
    const participants=Array.from({length:2},()=>fork(script,['contender',db,id],{cwd:dir,windowsHide:true}))
    const exits=participants.map(p=>once(p,'exit'))
    await Promise.all(participants.map(async p=>assert.equal((await once(p,'message'))[0],'ready')))
    // The independent test sink, not the claimant, counts each successful write.
    for(const p of participants)p.on('message',msg=>{
      assert.equal(msg,'write')
      writeFileSync(file,'same content\n')
      appendFileSync(log,JSON.stringify({at:Date.now(),id,pid:p.pid})+'\n')
      p.send({file,commit})
    })
    for(const p of participants)p.send('start')
    for(const [code] of await Promise.all(exits))assert.equal(code,0)
    l=new Ledger(db)
    assert.equal(l.add(id,'fixture','unchanged',grant),false)
    assert.throws(()=>l.add(id,'fixture','changed',grant),/同一编号/)
    assert.equal(l.claim(id,'fixture'),false)
    const writes=readFileSync(log,'utf8').trim().split('\n').length
    assert.equal(writes,1)
    const proof=await l.verified(id,grant,file)
    assert.equal(Boolean(proof),commit)
    const record={id,stage:commit?'after_completion_record':'before_completion_record',processes:2,writes,afterReconnect:l.read(id).state,
      allowedReceiptReplay:!!proof,fileHash:await fileDigest(file)}
    if(commit){
      assert.equal(proof.fileHash,record.fileHash)
      writeFileSync(file,'replacement\n')
      assert.equal(await l.verified(id,grant,file),null)
      record.replacedArtifactRejected=true
      writeFileSync(file,'same content\n')
      l.revoke(grant)
      assert.equal(await l.verified(id,grant,file),null)
      record.revokedReceiptRejected=true
    }
    result.races.push(record)
    l.close()
    console.log('PASS: two processes; one actual write; reconnect',record.afterReconnect)
  }

  const target='target',src='source',model={provider:'test',model:'local'}
  let writes=0,busy=false,accepted
  const control={
    async list(){return {items:[target,src,'other'].map(sessionId=>({sessionId,agentAvailable:true}))}},
    async state(){return {running:busy}},
    async prompt({requestId,sessionId}){
      const event=(type,data)=>bridge.event({id:sessionId},{type,data,seq:7})
      event('user/message',{source:{rpcId:requestId}})
      writes++
      accepted=()=>{
        event('assistant/message',{message:{content:[{type:'text',text:'result'}]}})
        event('turn/end',{reason:'completed'})
      }
      return {accepted:true}
    }
  }
  const grok=new Grok({exe:''})
  grok.scan=async()=>{grok.scanTime=Date.now()}
  const bridge=new Bridge({sessionController:control},{async list(){return []},dispose(){}},grok,new Ledger(db))
  bridge.work.current=async()=>model
  const request=(q,origin='桌面协作台',source)=>bridge.dispatch(q,origin,source)
  const desk=(action,opt={})=>request({op:'tasks',action,side:'dsh',id:target,route:model,...opt})
  const delegate=async()=>{const res=await desk('authorize',{from:'dsh',source:src,grant:target});assert.ok(res.ok,res.error);return res.dispatcher.grant_id}
  const fire=(grant_id,task_id,from=src)=>request({op:'dispatch',action:'assign',grant_id,task_id,task:'test only'},'DSH 助手',from)
  async function until(fn){
    const signal=AbortSignal.timeout(9000)
    while(!fn())await bridge.meeting.changes.wait(bridge.meeting.changes.revision,signal)
  }
  const g=await delegate()
  assert.equal((await fire(g,randomUUID(),'other')).ok,false)
  const ticket=randomUUID()
  busy=true
  assert.equal((await fire(g,ticket)).ok,true)
  await until(()=>bridge.tasks.rows.get(ticket).report.includes('等待 DSH'))
  assert.equal(writes,0)
  busy=false
  bridge.event({id:target},{type:'turn/end',data:{}})
  await until(()=>writes===1)
  assert.equal((await desk('revoke',{grant_id:g})).ok,true)
  const before=writes
  assert.equal((await fire(g,randomUUID())).ok,false)
  accepted()
  await until(()=>bridge.tasks.rows.get(ticket).state==='late')
  assert.equal(writes-before,0)
  assert.equal((await request({op:'dispatch',action:'status',grant_id:g,task_id:ticket},'DSH 助手',src)).ok,false)
  const g2=await delegate(),t2=randomUUID()
  busy=true
  assert.equal((await fire(g2,t2)).ok,true)
  await until(()=>bridge.tasks.rows.get(t2).report.includes('等待 DSH'))
  assert.equal((await desk('revoke',{grant_id:g2})).ok,true)
  busy=false;bridge.event({id:target},{type:'turn/end',data:{}})
  await new Promise(r=>setImmediate(r))
  assert.equal(writes-before,0)
  assert.equal(bridge.tasks.rows.get(t2).state,'cancelled')
  result.revoke={newAfterRevocation:writes-before,previouslyAccepted:before,lateReceipt:'local only',queued:'cancelled',sourceMismatch:'rejected'}
  console.log('PASS: DSH busy until idle event; revoked before/after claim; zero new deliveries')
  {
    const Fixture=fixtureInbox(Xiaoge,dir)
    bridge.tasks.inbox=new Fixture()
    const {id,code}=grok.pair('isolated')
    const task=JSON.stringify({title:'读测试文件',sheet:join(dir,'sample.md'),read:'只读样例',report:dir,stop:'无文件停止'})
    writeFileSync(join(dir,'sample.md'),'demo')
    const submit=(task_id,body=task)=>desk('assign',{side:'grok',id,grant:id,task_id,task:body})
    const t=randomUUID()
    assert.equal((await submit(t)).ok,false)
    const wake=Promise.withResolvers()
    bridge.wake.attach(id,v=>wake.resolve(v))
    assert.equal((await submit(t)).ok,true)
    const notice=await wake.promise
    assert.deepEqual(notice,{kind:'task',reference:t})
    const act=(action,opt={})=>request({op:'worker',action,code,task_id:t,...opt},'Grok')
    const [first,second]=await Promise.all([act('claim'),act('claim')])
    assert.equal(first.next,'execute',first.error)
    assert.equal(second.ok,false)
    assert.equal((await act('complete',{ticket:first.ticket,message:'fixture only'})).delivered,true)
    assert.equal((await act('complete',{ticket:first.ticket,message:'duplicate'})).ok,false)
    const r=JSON.parse(readFileSync(join(dir,'tasks',first.id+'.json'),'utf8'))
    assert.equal(r.status,'done')
    const blockId=randomUUID()
    assert.equal((await submit(blockId,task.replace('读测试文件','立即部署'))).ok,true)
    await until(()=>bridge.tasks.rows.get(blockId).state!=='queued')
    assert.equal(bridge.tasks.rows.get(blockId).state,'blocked')
    result.grok={simulated:true,submission:'accepted',claims:1,result:r.status,held:'blocked',notification:'one opaque identifier'}
    console.log('PASS: simulated inbox, one claim, complete, blocked item and no monitor checks')
  }
  result.events=bridge.ledger.db.prepare('SELECT seq,kind,at,version FROM events ORDER BY seq').all()
  result.end=new Date().toISOString()
  bridge.dispose()
  writeFileSync(join(root,'.build','assurance.json'),JSON.stringify(result,null,2))
  console.log('PASS: evidence',dir)
}

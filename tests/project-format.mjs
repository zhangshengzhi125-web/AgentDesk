import assert from 'node:assert/strict'
import {PublicError} from '../dsh-plugin/codex.js'
import {makePrompt,maxMembers,maxParallel,memberKeys,parsePlan,parseReview} from '../dsh-plugin/project-format.js'

const raw=JSON.stringify
const reject=fn=>assert.throws(fn,e=>e instanceof PublicError&&/[\u4e00-\u9fff]/.test(e.message))
const ticket={title:'分页',owner:'a',task:'修复第一条，验证 A:B 与 "C:D" 的显示'}
const second={title:'统计',owner:'b',task:'按任务编号汇总'}
const plan=[ticket,second]
const wrap=value=>'\x60\x60\x60json\r\n'+raw(value)+'\r\n\x60\x60\x60'
const result={decision:'pass',reason:'已经核对 A:B 和 "C:D"'}
assert.deepEqual(parsePlan(raw({items:plan}),2),plan)
assert.deepEqual(parsePlan(wrap({items:plan}),12),plan)
assert.deepEqual(parseReview(wrap(result)),result)
assert.deepEqual(parseReview(wrap({decision:'blocked',reason:'无权限核对'})),{decision:'blocked',reason:'无权限核对'})
assert.deepEqual(parseReview('  '+raw({...result,decision:'rework'})+'\n'),{...result,decision:'rework'})
const boundary={title:'题'.repeat(100),task:'单'.repeat(1000),owner:'a'}
assert.deepEqual(parsePlan(raw({items:[boundary]}),1),[boundary])
assert.equal(parseReview(raw({...result,reason:'据'.repeat(1000)})).reason.length,1000)
console.log('PASS: exact plan and review shapes, escaped punctuation, fenced replies and boundary sizes')

for(const malformed of [null,7,{},[],false,'',raw('text'),'null','[]','{}','no','{','  ',' '.repeat(16100),
  wrap(result)+'more','prefix '+raw(result),raw(result)+raw(result),'\x60\x60\x60js\n'+raw(result)+'\n\x60\x60\x60']){
  reject(()=>parsePlan(malformed,2))
  reject(()=>parseReview(malformed))
}
for(const n of [undefined,0,-1,1.1,13,'4',true,NaN,Infinity])reject(()=>parsePlan(raw({items:[ticket]}),n))
for(const bad of [[],[null],[{}],['task'],{one:ticket},null,[{...ticket,side:'a'}],
  ...['A','Grok','lead','a ','__proto__',true,1,null,['a']].map(owner=>[{...ticket,owner}]),
  [{...ticket,title:'x'.repeat(101)}],[{...ticket,task:'x'.repeat(1001)}],
  [ticket,{...second,title:' 分页 '}],[{...ticket,title:'é'},{...second,title:'e\u0301'}]]){
  reject(()=>parsePlan(raw({items:bad}),2))
}
reject(()=>parsePlan(raw({items:plan}),1))
reject(()=>parsePlan(raw({items:[{...ticket,task:'【阻塞】用户未授权'}]}),1))
reject(()=>parsePlan(raw({items:plan,another:false}),2))
reject(()=>parsePlan('{"items":[],"\\u0069tems":['+raw(ticket)+']}',1))
reject(()=>parsePlan('{"items":[{"owner":"b","title":"T","owner":"a","task":"U"}]}',1))
for(const bad of ['yes','Pass','pass ','approved',1,true,null,['pass']]){
  reject(()=>parseReview(raw({...result,decision:bad})))
}
for(const bad of ['',null,false,2,'   ','bad\nline','\t','\ufeff','\rfoo','x\u2028y','x\0y','x\u009cy','x\u202ey','x\ud800','\udfff']){
  reject(()=>parseReview(raw({...result,reason:bad})))
  for(const key of ['task','title'])reject(()=>parsePlan(raw({items:[{...ticket,[key]:bad}]}),2))
}
reject(()=>parseReview('{"decision":"rework","\\u0064ecision":"pass","reason":"x"}'))
reject(()=>parseReview('{"decision":"pass","reason":"x","__proto__":null}'))
reject(()=>parseReview(raw({...result,reason:'x'.repeat(1001)})))
reject(()=>parseReview(raw({...result,reason:' 【阻塞】不能确认权限'})))
assert.equal(parseReview(raw({decision:'blocked',reason:'【阻塞】权限不足'})).decision,'blocked')
console.log('PASS: reject invalid JSON, extra fields, duplicate keys and titles, unknown roles, control characters and ambiguous decisions')

const p={
  id:'demo',goal:'验收测试\n复核分页功能',scope:'只在测试目录内验证',criteria:'覆盖第一条和最后一条',
  limit:4,retries:1,members:{lead:{side:'codex'},a:{side:'dsh'},b:{side:'grok'}},
  current:1,items:plan.map(row=>({...row,attempt:1,report:row.title+'的回报',review:row.title+'的复核'}))
}
const initial={...p,items:[],current:0}
const planned=makePrompt(initial,'plan')
assert.match(planned,/【拆分计划】/)
assert.ok(planned.includes('DSH')&&planned.includes('Grok')&&planned.includes('1 至 4'))
const fresh={...p,items:[{...ticket,attempt:1,review:'',report:''}]}
assert.match(makePrompt(fresh,'implement'),/【执行】窗口 A/)
const redo=makePrompt({...p,items:[{...p.items[0],attempt:2}]},'implement')
assert.ok(redo.includes('返工')&&redo.includes('分页的复核')&&!redo.includes('统计的回报'))
const verify=makePrompt(p,'review')
assert.ok(verify.includes('立即停止并给出 blocked')&&verify.includes('只有证实了范围内可修复的缺陷时才给出 rework'))
assert.ok(verify.includes('窗口 B 独立复核窗口 A')&&verify.includes('分页的回报')&&!verify.includes('统计的回报'))
assert.match(makePrompt({...p,current:2},'review'),/窗口 A 独立复核窗口 B/)
const summary=makePrompt(p,'summary')
for(const row of p.items)assert.ok(summary.includes(row.report)&&summary.includes(row.review))
for(const kind of ['plan','implement','review','summary']){
  for(const key of ['goal','scope','criteria','members'])reject(()=>makePrompt({...p,[key]:null},kind))
  reject(()=>makePrompt({...p,members:{...p.members,b:{side:'codex',development_scope:' '}}},kind))
}
reject(()=>makePrompt(p,'other'))
reject(()=>makePrompt(initial,'review'))
reject(()=>makePrompt(initial,'summary'))
reject(()=>makePrompt(fresh,'review'))
reject(()=>makePrompt({...fresh,items:[{...ticket,attempt:2}]},'implement'))
console.log('PASS: distinct lead, implementation, rework, cross-review and summary prompts with required evidence')

const large={...p,goal:'目'.repeat(2000),scope:'域'.repeat(1000),criteria:'验'.repeat(1000),limit:12,
  items:Array.from({length:12},(_,i)=>({...boundary,title:String(i).padStart(100,'题'),attempt:2,report:'😀'.repeat(8000),review:'💬'.repeat(500)}))}
const original=raw(large)
for(const kind of ['plan','implement','review','summary']){
  const prompt=makePrompt(large,kind)
  if(kind!=='review')assert.match(prompt,/只回复一行以【阻塞】开头的原因/)
  assert.ok(prompt.length<=11000)
  for(const text of [large.goal,large.scope,large.criteria,'不扩权','不转派'])assert.ok(prompt.includes(text))
  assert.doesNotMatch(prompt,/[\ud800-\udfff]/u)
  if(kind==='review'||kind==='summary')assert.match(prompt,/已截断/)
  if(kind==='summary')for(const row of large.items)assert.ok(prompt.includes(row.title))
}
assert.equal(raw(large),original)
console.log('PASS: 12 large tasks, Unicode-safe marked excerpts, unabridged goal and boundaries, 11000-character budget and immutable input')

const seats=[...'abcdefg']
assert.equal(maxMembers,seats.length)
const fullTeam={lead:{side:'grok'},...Object.fromEntries(seats.map((k,i)=>[k,{side:i%2?'grok':'dsh'}]))}
for(let n=2;n<=7;n++){
  const selected=seats.slice(0,n)
  const members=Object.fromEntries(['lead',...selected].reverse().map(k=>[k,fullTeam[k]]))
  const keys=memberKeys(members)
  assert.deepEqual(keys,selected)
  const instructions=makePrompt({...initial,members},'plan')
  for(const k of seats)assert.equal(instructions.includes('窗口 '+k.toUpperCase()+' 为'),selected.includes(k))
  assert.equal(instructions.includes('reviewer'),n>2)
  const example=instructions.split('\n').find(line=>line.startsWith('{"items":'))
  const [item]=parsePlan(example,1,keys)
  assert.equal(item.owner,'a')
  assert.equal(item.reviewer,'b')
}
for(const members of [null,0,[],{},{a:p.members.a,b:p.members.b},{lead:p.members.lead,a:p.members.a},
  {...p.members,d:p.members.a},{...p.members,c:{side:'codex',development_scope:null}},{...p.members,c:null},
  {...p.members,c:{side:'Grok'}},{...p.members,lead:{side:'unknown'}},{...p.members,admin:p.members.a},
  {...fullTeam,h:p.members.b},{...fullTeam,lead:null}]){
  reject(()=>memberKeys(members))
  reject(()=>makePrompt({...initial,members},'plan'))
}
console.log('PASS: validate contiguous 2 to 7 workers, coordinator types and generated plan examples independently of seat order')

const readOnly={side:'codex'}
const development_scope='Only fixture/src\r\nTest with node --test'
const developer={...readOnly,development_scope}
const codexTeam={lead:readOnly,a:readOnly,b:developer}
assert.deepEqual(memberKeys(codexTeam),['a','b'])
for(const bad of [null,{},1,true,[],undefined,'','  ','x'.repeat(601),'a\tb','a\0b','a\x7fb','\u009b','\u202e','x\ud800']){
  reject(()=>memberKeys({...p.members,b:{...readOnly,development_scope:bad}}))
}
for(const members of [{...p.members,lead:developer},{...p.members,a:{side:'dsh',development_scope}},
  {...p.members,b:{side:'grok',development_scope}},{...codexTeam,b:readOnly}])reject(()=>memberKeys(members))
const restricted={...initial,members:codexTeam}
const instructionsCodex=makePrompt(restricted,'plan')
assert.ok(instructionsCodex.includes('仅文字复核')&&instructionsCodex.includes(development_scope))
assert.ok(instructionsCodex.includes('owner 只能从小写编号 b 中选择'))
assert.equal(JSON.parse(instructionsCodex.split('\n').find(s=>s.startsWith('{"items":'))).items[0].owner,'b')
reject(()=>makePrompt({...restricted,parallel:2},'plan'))
reject(()=>makePrompt({...restricted,current:1,items:[ticket]},'implement'))
const scoped={...restricted,current:1,items:[{...second,report:'Tested',attempt:1}]}
assert.ok(makePrompt(scoped,'implement').includes(development_scope))
assert.ok(makePrompt(scoped,'review').includes('开发授权不适用于复核'))
const allCodex={lead:readOnly,...Object.fromEntries(seats.map(k=>[k,{...developer,development_scope:k.repeat(600)}]))}
const maximumGrants=makePrompt({...large,members:allCodex,items:[],parallel:4},'plan')
for(const k of seats)assert.ok(maximumGrants.includes(k.repeat(600)))
assert(maximumGrants.length<=11000)
console.log('PASS: per-seat Codex grant validation, bounded plan, valid sample owner and text-only review')

const trio=memberKeys(p.members)
assert.deepEqual(parsePlan(raw({items:plan}),2,trio),[{...ticket,reviewer:'b'},{...second,reviewer:'a'}])
assert.deepEqual(parsePlan(raw({items:[ticket,{...second,reviewer:'a'}]}),2,trio),[{...ticket,reviewer:'b'},{...second,reviewer:'a'}])
const groupTask={...ticket,owner:'g',reviewer:'d'}
assert.deepEqual(parsePlan(wrap({items:[groupTask]}),1,seats),[groupTask])
const sample=raw({items:[{...ticket,reviewer:'b'}]})
for(const keys of [null,'ab',{},[],['a'],['a','a'],['b','a'],['a','c'],['a','b','lead'],[...seats,'h'],Array(3)])
  reject(()=>parsePlan(sample,1,keys))
reject(()=>parsePlan(raw({items:[{...groupTask,other:'c'}]}),1,seats))
for(const bad of [ticket,{...groupTask,owner:'d'},...['lead','h','A',' a','',null,['a'],false,1,'__proto__'].flatMap(k=>[
  {...groupTask,owner:k},{...groupTask,reviewer:k}])]){
  reject(()=>parsePlan(raw({items:[bad]}),1,seats))
  for(const stage of ['implement','review','summary'])
    reject(()=>makePrompt({...p,members:fullTeam,items:[{...bad,attempt:1,report:'结果',review:'复核'}]},stage))
}
reject(()=>parsePlan(raw({items:[ticket,{...second,reviewer:'a'}]}),2,seats))
reject(()=>parsePlan(raw({items:[groupTask]}),1,seats.slice(0,6)))
reject(()=>parsePlan(raw({items:[{...ticket,reviewer:'a'}]}),1,trio))
reject(()=>parsePlan(raw({items:[{...ticket,reviewer:null}]}),1,trio))
reject(()=>parsePlan('{"items":[{"reviewer":"c","\\u0072eviewer":"d","owner":"g","title":"T","task":"U"}]}',1,seats))
reject(()=>parsePlan('{"items":[{"owner":"b","owner":"a","title":"T","task":"U"}]}',1,trio))
console.log('PASS: named reviewer required for expanded teams, no self-review, out-of-team, duplicate or missing assignments')

const expanded={...large,members:fullTeam,items:large.items.map((row,i)=>({
  ...row,owner:seats[(i+6)%7],reviewer:seats[(i+3)%7]
}))}
const initialExpanded=raw(expanded)
const fullSummary=makePrompt(expanded,'summary')
assert.ok(fullSummary.length<=11000)
assert.doesNotMatch(fullSummary,/[\ud800-\udfff]/u)
for(const [i,row] of expanded.items.entries()){
  const owner=row.owner.toUpperCase(),reviewer=row.reviewer.toUpperCase()
  assert.ok(fullSummary.includes(row.title+' · '+owner+' 执行 · '+reviewer+' 复核'))
  const current={...expanded,current:i+1}
  const review=makePrompt(current,'review')
  assert.ok(review.includes('窗口 '+reviewer+' 独立复核窗口 '+owner))
  const redo=makePrompt(current,'implement')
  assert.ok(redo.includes('【返工】窗口 '+owner+' 负责执行，窗口 '+reviewer+' 负责复核'))
  for(const prompt of [review,redo,fullSummary]){
    assert.ok(prompt.length<=11000)
    for(const text of [row.title,expanded.goal,expanded.criteria,expanded.scope])assert.ok(prompt.includes(text))
  }
}
assert.equal(raw(expanded),initialExpanded)
console.log('PASS: all seven workers can execute, review and rework within the same bounded project summary')

assert.equal(maxParallel,4)
const one={...ticket,reviewer:'b',batch:1,paths:['src\\page.js','test/page.spec.js']}
const two={...second,reviewer:'a',batch:1,paths:['src/stats.js']}
const exclusive={...one,title:'汇总',batch:2,paths:[]}
const independent=[one,two,exclusive,{...one,batch:3,title:'验证'}]
const parseBatches=(items,parallel=2,keys=trio)=>parsePlan(raw({items}),12,keys,parallel)
const parsed=parseBatches(independent)
assert.deepEqual(parsed[0].paths,['src/page.js','test/page.spec.js'])
assert.deepEqual(parsed.map(item=>item.batch),[1,1,2,3])
assert.deepEqual(parsed[3].paths,parsed[0].paths)
assert.deepEqual(parsePlan(raw({items:plan}),2,trio,1),parsePlan(raw({items:plan}),2,trio))
const quad=seats.slice(0,4).map((owner,i)=>({
  ...one,title:'工作 '+i,owner,reviewer:'g',paths:['src/'+i]
}))
assert.deepEqual(parseBatches(quad,4,seats),quad)
assert.deepEqual(parseBatches([{...one,paths:[]}]),[{...one,paths:[]}])
for(const parallel of [null,0,-1,1.5,5,NaN,'2',true]){
  reject(()=>parseBatches([one],parallel,seats))
  reject(()=>makePrompt({...initial,members:fullTeam,parallel},'plan'))
}
reject(()=>parseBatches([one],3))
reject(()=>parseBatches(quad,3,seats))
reject(()=>parseBatches([one],1))
reject(()=>parseBatches(plan))
reject(()=>parseBatches([{...one,reviewer:undefined}]))
reject(()=>parseBatches([{...one,owner:'a',reviewer:'a'}]))
reject(()=>parseBatches([{...one,owner:'c'}]))
reject(()=>parseBatches([{...one,reviewer:'c'}]))
reject(()=>parseBatches([one,{...two,owner:'a',reviewer:'b'}]))
reject(()=>parseBatches([one,exclusive,two]))
reject(()=>parseBatches([one,{...two,batch:3}]))
reject(()=>parseBatches([one,{...two,paths:[]}]))
reject(()=>parseBatches([{...one,paths:[]},two]))
for(const batch of [undefined,null,0,2,-1,'1',true,1.1])reject(()=>parseBatches([{...one,batch}]))
reject(()=>parsePlan('{"items":[{"b\\u0061tch":1,'+raw(one).slice(1)+']}',2,trio,2))
reject(()=>parsePlan('{"items":[{"paths":[],'+raw(one).slice(1)+']}',2,trio,2))
console.log('PASS: explicit parallel protocol, contiguous batches, exclusive jobs, unique owners, shared reviewers and legacy serial compatibility')

for(const paths of [undefined,null,{},'src',true,[0],[{}],[null],[['src']],['A','a'],['src/a','src'],
  ['H'.repeat(241)],Array.from({length:9},(_,i)=>'entry'+i)]){
  reject(()=>parseBatches([{...one,paths}]))
}
for(const path of ['',' ',' .','..','.','src/.','src/../lib','../x','src/','/root','src//test','src\\',
  'C:\\test','d:src','\\\\server\\share','\\\\?\\C:\\src','a:b','./script','foo;bar/../x',
  'src/...','a/. /b','a/../b','a/ .. /b','src /a','src/a.','src/.\\x','src/foo*','src/file?.js',
  'src/PRN','con.js','COM1','com².js','LPT0','nul.mjs','aux .txt','conin$.js','dir/COM9/',
  'dir/CONOUT$','src/\\bad','src/<x>','src/\0','src/\rline','src/a\nb','a\tb','a\u202eb','\ud800',
  'src/．．/a','src／file','a/\ubf00\u200db']){
  reject(()=>parseBatches([{...one,paths:[path]}]))
}
for(const [first,last] of [['src','SRC'],['Src','SRC/foo'],['src\\nested','src'],['a/b','a\\B\\c'],
  ['élève','E\u0301le\u0300ve/test'],['Ｆｏｏ','foo/x']]){
  reject(()=>parseBatches([{...one,paths:[first]},{...two,paths:[last]}]))
  assert.equal(parseBatches([{...one,paths:[first]},{...two,batch:2,paths:[last]}]).length,2)
}
assert.equal(parseBatches([{...one,paths:['src']},{...two,paths:['src2']}]).length,2)
const maxPaths=Array.from({length:8},(_,i)=>'d/'+i+'x'.repeat(237))
assert.deepEqual(parseBatches([{...one,paths:maxPaths}])[0].paths,maxPaths)
console.log('PASS: bounded project-relative paths, Windows device and segment restrictions, case and Unicode aliases, ancestor conflicts only within a batch')

const parallelProject={...p,parallel:2,items:parsed.map(row=>({...row,attempt:1,report:'结果',review:'结论'}))}
const serialized=raw(parallelProject)
const instructions=makePrompt({...initial,parallel:2},'plan')
for(const word of ['owner','reviewer','batch','paths','每批最多 2 项','互不依赖','全部复核通过','单独一批'])
  assert.ok(instructions.includes(word))
const example=instructions.split('\n').find(line=>line.startsWith('{"items":'))
assert.equal(parsePlan(example,2,trio,2)[0].batch,1)
for(const kind of ['implement','review']){
  const prompt=makePrompt(parallelProject,kind)
  for(const word of ['第 1 批','src/page.js','test/page.spec.js','不增加实际权限','立即停止'])assert.ok(prompt.includes(word))
  assert.ok(!prompt.includes('src/stats.js'))
  assert.match(makePrompt({...parallelProject,current:3},kind),/第 2 批.*\n本项独占本批/)
  const huge={...large,parallel:2,items:[{...one,paths:maxPaths,attempt:2,report:'文'.repeat(16000),review:'改'.repeat(1000)}]}
  const long=makePrompt(huge,kind)
  assert.ok(long.length<=11000)
  for(const path of maxPaths)assert.ok(long.includes(path))
  reject(()=>makePrompt({...parallelProject,items:[{...one,reviewer:undefined}]},kind))
  reject(()=>makePrompt({...parallelProject,items:[{...one,paths:['../test']}]},kind))
  reject(()=>makePrompt({...parallelProject,items:[one,{...two,paths:['src']}]},kind))
}
assert.equal(raw(parallelProject),serialized)
const allBatches={...expanded,parallel:4,items:expanded.items.map((job,i)=>({...job,batch:Math.floor(i/4)+1,paths:['entry'+i]}))}
const complete=makePrompt(allBatches,'summary')
assert.ok(complete.length<=11000)
for(const [i,row] of allBatches.items.entries())assert.ok(complete.includes('第 '+row.batch+' 批 · 第 '+(i+1)+' 项 · '+row.title))
console.log('PASS: batch-aware plan, execution, repair, independent review and bounded summaries keep per-item write limits intact')

const graph=(items,parallel=1)=>parsePlan(raw({items}),12,trio,parallel,true)
const left={...ticket,reviewer:'b',paths:['src\\page.js'],dependsOn:[]}
const right={...second,reviewer:'a',paths:['src/stats.js'],dependsOn:[]}
const following={...right,title:'复用',dependsOn:[1],paths:['src/page.js']}
const graphItems=graph([left,right,following])
assert.deepEqual(graphItems.map(j=>j.batch),[1,2,3])
assert.deepEqual(graphItems[0],{...left,batch:1,paths:['src/page.js']})
assert.deepEqual(graphItems[2].dependsOn,[1])
for(const missing of ['reviewer','paths','dependsOn']){
  reject(()=>graph([{...left,[missing]:undefined}]))
}
reject(()=>graph([{...left,batch:1}]))
reject(()=>graph([{...left,paths:['../x']}]))
reject(()=>graph([{...left,paths:['share','SHARE/f']}]))
reject(()=>graph([{...left,reviewer:'a'}]))
reject(()=>graph([left,right],2))
reject(()=>parsePlan(raw({items:[left]}),1,trio))
reject(()=>parsePlan(raw({items:[left]}),1,trio,1,'true'))
reject(()=>parsePlan('{"items":[{"d\\u0065pendsOn":[1],'+raw(left).slice(1)+']}',1,trio,1,true))
for(const bad of [null,1,'1',{},false,[[1]],[1,1],[0],[-1],[2],[3],['1'],[false],[null],[1.1],[{}]]){
  reject(()=>graph([left,{...right,dependsOn:bad}]))
}
reject(()=>graph([left,right,{...following,dependsOn:[1,1]}]))
reject(()=>graph([{...left,dependsOn:[2]},right]))
assert.equal(graph([{...left,paths:[]}])[0].paths.length,0)
console.log('PASS: opt-in serial plans require explicit reviewers, valid relative paths and unique prior dependencies')

const batch1={...one,dependsOn:[]},batch2={...two,dependsOn:[]}
const chained=[batch1,batch2,{...exclusive,dependsOn:[1,2]},{...left,title:'合并',batch:3,dependsOn:[3],paths:['ＳＲＣ']}]
assert.deepEqual(graph(chained,2).map(i=>i.dependsOn),[[],[],[1,2],[3]])
for(const bad of [
  [batch1,{...batch2,dependsOn:[1]}],
  [{...batch1,paths:[]},batch2],
  [batch1,{...batch2,paths:['src']}],
  [batch1,{...batch2,batch:2,paths:['Src/Page.js']}],
  [...chained.slice(0,3),{...chained[3],dependsOn:[1]}],
  [...chained.slice(0,3),{...chained[3],dependsOn:[2]}],
  [...chained.slice(0,3),{...chained[3],dependsOn:[]}],
  [...chained.slice(0,3),{...chained[3],paths:['src','src/a']}],
  [batch1,{...batch2,batch:2,dependsOn:[1]},{...chained[3],dependsOn:[1]}]
])reject(()=>graph(bad,2))
const many=Array.from({length:12},(_,i)=>({...left,title:'任务 '+i,dependsOn:i?[i]:[]}))
assert.equal(graph(many).length,12)
assert.equal(graph([left,{...right,paths:['src/page.js-extra']}]).length,2)
console.log('PASS: same-batch references and undeclared cross-batch overlaps rejected, transitive dependencies accepted')

for(const parallel of [1,2,4]){
  const base={...large,independent:true,items:[],parallel,members:allCodex}
  const message=makePrompt(base,'plan')
  assert(message.length<=11000)
  for(const text of ['dependsOn','此前所有任务','禁止写入','仅当前置项全部复核通过'])assert(message.includes(text))
  assert(!message.includes('每批全部复核通过后才进入下一批'))
  const example=message.split('\n').find(line=>line.startsWith('{"items":'))
  assert.equal(Object.hasOwn(JSON.parse(example).items[0],'batch'),parallel>1)
  const item=parsePlan(example,1,seats,parallel,true)[0]
  assert.deepEqual(item.dependsOn,[])
  assert.equal(item.reviewer,'b')
  const task={...base,current:1,items:[{...item,paths:[],attempt:1,report:'报告'}]}
  assert.match(makePrompt(task,'implement'),/本项独占本批，禁止写入文件/)
  const message2=makePrompt(task,'review')
  for(const text of ['立即停止整个项目','【阻塞】','blocked 挂起本项','不修改或代做','开发授权不适用于复核'])assert(message2.includes(text))
  for(const invalid of [{...item,dependsOn:[1]},{...item,dependsOn:undefined},{...item,paths:['../x']}])
    reject(()=>makePrompt({...task,items:[invalid]},'implement'))
}
console.log('PASS: independent planning examples, no-write tasks and project-wide stop instructions survive maximum grant sizes')

const recovered={...p,independent:true,items:graphItems.map((x,i)=>({
  ...x,report:'交付 '+i,review:'复核意见 '+i,attempt:1,
  ...(i===0&&{attempt:4,extraRetries:2,recoveryNote:'仅核对报告，证据不足时标记未验证。'})
}))}
const checkpoint=raw(recovered)
for(const stage of ['implement','review']){
  const request=makePrompt(recovered,stage)
  for(const text of [p.scope,'仅本项追加 2 次','合计最多返工 3 次','仅核对报告','不增加权限','src/page.js'])assert(request.includes(text))
  if(stage==='implement')assert(request.includes('复核意见 0'))
  const other=makePrompt({...recovered,current:2},stage)
  assert(!other.includes('仅本项追加')&&!other.includes('仅核对报告'))
}
assert.match(makePrompt(recovered,'summary'),/第 4 次/)
assert.equal(raw(recovered),checkpoint)
const override=values=>({...recovered,items:[{...recovered.items[0],...values}]})
reject(()=>makePrompt(override({attempt:5}),'summary'))
for(const n of [-1,0.5,true,'1',null,Number.MAX_SAFE_INTEGER,Infinity]){
  for(const stage of ['implement','review','summary'])reject(()=>makePrompt(override({extraRetries:n}),stage))
}
for(const note of [' '.repeat(4),'x'.repeat(501),'a\0b','a\udaaa','x\u202e',false,null]){
  for(const stage of ['implement','review'])reject(()=>makePrompt(override({recoveryNote:note}),stage))
}
const maxNote='说'.repeat(500)
const maxRepair={...large,independent:true,parallel:4,members:allCodex,
  items:[{...recovered.items[0],paths:maxPaths,task:'项'.repeat(1000),review:'意'.repeat(1000),report:'报'.repeat(16000),recoveryNote:maxNote}]}
for(const stage of ['implement','review']){
  const request=makePrompt(maxRepair,stage)
  assert(request.length<=11000&&request.includes(maxNote)&&request.includes(large.scope))
}
console.log('PASS: bounded per-item recovery notes and retry counts stay local and can be summarized without expanding permissions')

for(const independent of [false,true]){
  const auto={...initial,leadAuto:true,independent,retries:0}
  const prompt=makePrompt(auto,'plan')
  assert(prompt.includes('初始返工额度为 0 次')&&prompt.includes('协调窗口在原授权范围内决定'))
  assert(!prompt.includes('每项最多返工 0 次'))
  const example=prompt.split('\n').find(line=>line.startsWith('{"items":'))
  const [task]=parsePlan(example,4,trio,1,independent)
  const item={...task,attempt:3,extraRetries:2,report:'执行回报',review:'已有意见',recoveryNote:'只补充原单证据'}
  const resumed={...auto,current:1,items:[item]}
  const review=makePrompt(resumed,'review')
  for(const text of ['只补充原单证据','【本项处理说明】','协调窗口决定','不得仅因初始返工额度用尽','【阻塞】','除全局停线外'])assert(review.includes(text))
  assert(!review.includes('负责人核对说明'))
  assert(makePrompt(resumed,'implement').includes('已有意见'))
  assert(makePrompt(resumed,'summary').includes('第 3 次'))
}
assert(!makePrompt(p,'review').includes('协调窗口决定'))
console.log('PASS: authorized coordinator handles quality decisions while scope and global stop instructions remain binding')

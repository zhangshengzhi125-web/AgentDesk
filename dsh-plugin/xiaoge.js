import {execFile} from 'node:child_process'
import {promisify} from 'node:util'
import {readFileSync} from 'node:fs'
import {basename,isAbsolute} from 'node:path'
import {fileDigest} from './ledger.js'
import {fail} from './codex.js'

const run=promisify(execFile)
const reviewed=new Set([
  '32fb53219ebeb8cd06bc6dd2e543430299394e70e77051ccf3de19683a1fe0a4',
  '9ec48bce3b386148c8c000a18755f3e4670b21d8ff798a28c194fb5c09af389c'
])
const pattern=/^t\d{14}[0-9a-f]{4}$/
function config(){
  try{return JSON.parse(readFileSync(new URL('./local.json',import.meta.url),'utf8').replace(/^\uFEFF/,'')).xiaoge}catch{}
}
export class Xiaoge {
  constructor(settings=config()){this.config=settings}
  get ready(){return !!this.config?.python&&!!this.config?.script}
  parse(task){
    let data
    try{data=JSON.parse(task)}catch{}
    const keys=['title','sheet','read','report','stop']
    if(!data||keys.some(k=>typeof data[k]!=='string'||!data[k].trim()||data[k].length>2800||data[k].includes('\0'))||
       !isAbsolute(data.sheet)||!isAbsolute(data.report)||Object.keys(data).some(k=>!keys.includes(k)))
      fail('小格任务必须填写 title、sheet、read、report 和 stop，任务单和回报目录使用完整路径。')
    return keys.map(k=>'--'+k+'='+data[k])
  }
  async call(op,args,check=()=>true){
    const cfg=this.config
    if(!this.ready||!isAbsolute(cfg.python)||basename(cfg.python).toLowerCase()!=='python.exe'||
       !isAbsolute(cfg.script)||basename(cfg.script)!=='xiaoge_inbox.py')
      fail('小格接口缺失或版本发生变化，请重新核对，未调用。')
    const digest=await fileDigest(cfg.script).catch(()=>null)
    if(!reviewed.has(digest)||(cfg.sha256!==undefined&&digest!==cfg.sha256))
      fail('小格接口缺失或版本发生变化，请重新核对，未调用。')
    if(!check())fail('授权已撤销，未继续提交。')
    let item
    try{
      const {stdout}=await run(cfg.python,['-I','-B','-X','utf8',cfg.script,op,...args],{windowsHide:true,timeout:14000,maxBuffer:350000})
      item=JSON.parse(stdout)
    }catch{fail('小格接口未确认操作，请核对原单，不要重新派发。')}
    if(!pattern.test(item?.id)||item.id!==args.find(a=>a.startsWith('--id='))?.slice(5)&&op!=='submit')fail('小格返回了不匹配的编号。')
    return item
  }
  submit(t,check){return this.call('submit',[...this.parse(t.task),'--note=DSH '+t.task_id],check)}
  async claim(t,check){
    const item=await this.call('claim',['--id='+t.external],check)
    const original=JSON.parse(t.task)
    if(item.status!=='claimed'||item.needs_zhang||item.note!=='DSH '+t.task_id||
       Object.keys(original).some(key=>original[key].trim()!==item[key]))fail('小格任务已阻塞或内容已变化。')
    return item
  }
  finish(t,ok,msg,check){return this.call(ok?'done':'block',['--id='+t.external,(ok?'--result=':'--reason=')+msg.slice(0,10000)],check)}
}

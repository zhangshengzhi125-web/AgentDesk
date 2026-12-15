import {spawn,execFile} from 'node:child_process'
import {createHash} from 'node:crypto'
import {lstatSync,readFileSync,realpathSync,statSync} from 'node:fs'
import {basename,delimiter,isAbsolute,join} from 'node:path'
import {fail,PublicError} from './codex.js'

// Keep executable paths and arguments out of project snapshots, worker replies
// and the UI. Only descriptors created by loadAdapters have a launch target.
const launches=new WeakMap()
const pending=new Set()
const windows=process.platform==='win32'
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const invalid=/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff]/u
const validText=(s,max)=>typeof s==='string'&&s.trim()&&s.length<=max&&!invalid.test(s)
const single=(s,max)=>validText(s,max)&&s===s.trim()&&!/[\r\n\t\u2028\u2029]/.test(s)
const localPath=s=>single(s,32000)&&isAbsolute(s)&&(!windows||/^[a-z]:[\\/]/i.test(s))
const badConfig='请核对本机 adapters.json 的版本、成员、程序路径和固定参数。未启动智能体。'
const changed='智能体配置或程序已变化，请重新核对参与者并授权。'
const noResult='智能体回报缺失、重复或格式不符。请先核对任务，未自动重派。'
const ended='智能体执行中断，未确认结果。请先核对任务，未自动重派。'
const aborted='已取消本次调用。请核对先前已经执行的操作。'
const shape=(obj,keys)=>obj&&typeof obj==='object'&&!Array.isArray(obj)&&Object.keys(obj).every(k=>keys.includes(k))

// Count keys before trusting JSON.parse's last-key-wins behavior. This also
// catches escaped duplicates, e.g. "develop" and "\u0064evelop".
function strictJson(text){
  let keys=0
  const result=JSON.parse(text,(_,v)=>{
    if(v&&typeof v==='object'&&!Array.isArray(v))keys+=Object.keys(v).length
    return v
  })
  if(keys!==text.replace(/"(?:[^"\\]|\\.)*"/g,'').split(':').length-1)throw Error()
  return result
}

function fileIdentity(file){
  const stat=statSync(file,{bigint:true})
  if(!stat.isFile())fail(badConfig)
  return [realpathSync.native(file),stat.dev,stat.ino,stat.size,stat.mtimeNs].map(String)
}

function descriptor(file,row){
  if(!shape(row,['id','title','type','develop','command','args','timeoutMs']))fail(badConfig)
  const {id,title,type='stdio',develop,command,args=[],timeoutMs=600000}=row
  if(typeof id!=='string'||!/^[a-z][a-z0-9_-]{0,47}$/.test(id)||!single(title,100)||
      !['stdio','codex'].includes(type)||typeof develop!=='boolean'||!localPath(command)||
      !Array.isArray(args)||args.length>32||args.some(arg=>!single(arg,4096))||
      !Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>43200000)fail(badConfig)
  const exe=basename(command).toLowerCase()
  if(windows&&!exe.endsWith('.exe')||/^(?:cmd|powershell|pwsh|sh|bash|wscript|cscript)(?:\.exe)?$/.test(exe))fail(badConfig)
  if(type==='codex'&&(args.length||exe!==(windows?'codex.exe':'codex')))fail(badConfig)
  // Interpreters must not resolve the wrapper script inside a project checkout.
  const script=/^(?:node(?:js)?|pyw?|(?:python|pypy)w?(?:[23](?:\.\d+)?)?)(?:\.exe)?$/.test(exe)
  if(script&&!localPath(args[0]))fail(badConfig)
  const identity=[id,title,type,develop,command,args,timeoutMs,fileIdentity(command),script&&fileIdentity(args[0])]
  const fingerprint=createHash('sha256').update(JSON.stringify(identity)).digest('hex')
  const adapter=Object.freeze({id,title,type,develop,fingerprint})
  launches.set(adapter,{file,command,args,timeoutMs})
  return adapter
}

export function loadAdapters(file){
  if(!localPath(file))fail(badConfig)
  const entries=new Map()
  try{
    let stat
    try{stat=statSync(file)}catch(e){if(e.code!=='ENOENT')throw e}
    if(stat&&(!stat.isFile()||stat.size>131072))fail(badConfig)
    const data=stat?new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(file)).trim():''
    if(data){
      const cfg=strictJson(data)
      if(!shape(cfg,['version','adapters'])||cfg.version!==1||!Array.isArray(cfg.adapters)||cfg.adapters.length>64)fail(badConfig)
      for(const row of cfg.adapters){
        const adapter=descriptor(file,row)
        if(entries.has(adapter.id))fail(badConfig)
        entries.set(adapter.id,adapter)
      }
    }
  }catch{fail(badConfig)}
  for(const key of ['set','delete','clear'])Object.defineProperty(entries,key,{value:()=>fail('智能体名单只读。')})
  return Object.freeze(entries)
}

function environment(codex){
  // No inherited model keys, script preload overrides, branch selectors or
  // parent bridge/session IDs. Login data stays under the user's own profile.
  const env={}
  for(const [key,value] of Object.entries(process.env)){
    if(/^(SystemRoot|WINDIR|SystemDrive|ComSpec|PATHEXT|ProgramFiles(?:\(x86\))?|USERPROFILE|USERNAME|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|TEMP|TMP|TMPDIR|LANG|LC_ALL)$/i.test(key)||
       codex&&/^CODEX_HOME$/i.test(key)&&localPath(value))env[key]=value
  }
  env.PATH=(process.env.PATH||'').split(delimiter).filter(localPath).join(delimiter)
  return env
}

function result(bytes,request,codex){
  const text=new TextDecoder('utf-8',{fatal:true}).decode(bytes)
  let report
  if(codex){
    // Only trust the final assistant message of a single successful exec turn.
    // Progress messages and tool output are not forwarded to the project.
    let complete=false
    for(const line of text.trimEnd().split(/\r?\n/)){
      const event=JSON.parse(line)
      if(complete||!event?.type||['turn.failed','error'].includes(event.type))fail(noResult)
      if(event.type==='item.completed'&&event.item?.type==='agent_message'&&event.item.phase!=='commentary')
        report=event.item.text
      if(event.type==='turn.completed')complete=true
    }
    if(!complete)fail(noResult)
  }else{
    const line=text.replace(/\r?\n$/,'')
    if(/[\r\n]/.test(line))fail(noResult)
    const reply=strictJson(line)
    if(!shape(reply,['version','taskId','report'])||reply.version!==1||reply.taskId!==request.taskId)fail(noResult)
    report=reply.report
  }
  if(!validText(report,16000))fail(noResult)
  return report.trim()
}

function terminate(child){
  if(!child.pid||child.exitCode!==null||child.signalCode!==null)return
  if(windows){
    // Only the process tree we just spawned, never a user-supplied PID.
    const kill=()=>{try{child.kill('SIGKILL')}catch{}}
    try{
      execFile(join(process.env.SystemRoot,'System32','taskkill.exe'),['/T','/F','/PID',String(child.pid)],
        {windowsHide:true,timeout:3000},err=>{if(err)kill()})
    }catch{kill()}
  }else{
    try{process.kill(-child.pid,'SIGKILL')}catch{try{child.kill('SIGKILL')}catch{}}
  }
}

function codexArgs({readOnly,cwd}){
  // A checkout may supply commands via local Codex settings. Do not load
  // that directory, even if it is a link. Keep user execpolicy rules in force.
  if(lstatSync(join(cwd,'.codex'),{throwIfNoEntry:false}))
    fail('工作目录含 .codex，独立内置适配器未启动。请核对项目配置。')
  const args=['--ask-for-approval','never','exec','--ephemeral','--ignore-user-config',
    '--disable','hooks','--disable','apps','--disable','plugins','--disable','skill_mcp_dependency_install',
    '--json','--sandbox',readOnly?'read-only':'workspace-write']
  // A planning or text-only task may run outside Git. Never bypass the Git
  // check for a writable task or persist project trust on the user's behalf.
  if(readOnly&&!lstatSync(join(cwd,'.git'),{throwIfNoEntry:false}))args.push('--skip-git-repo-check','--disable','shell_tool')
  args.push('-')
  return args
}

function invoke(spec,request,signal,codex,beforeSend){
  const {command,timeoutMs}=spec
  const args=codex?codexArgs(request):spec.args
  const input=codex?request.prompt:JSON.stringify(request)
  return new Promise((resolve,reject)=>{
    const child=spawn(command,args,{cwd:request.cwd,env:environment(codex),stdio:['pipe','pipe','ignore'],
      shell:false,windowsHide:true,detached:!windows})
    const chunks=[]
    let size=0,reason='',done=false
    const finish=()=>{
      if(done)return
      done=true
      clearTimeout(timer)
      signal?.removeEventListener('abort',cancel)
      if(reason)return reject(new PublicError(reason))
      try{resolve(result(Buffer.concat(chunks),request,codex))}catch{reject(new PublicError(noResult))}
    }
    const stop=message=>{
      if(done||reason)return
      reason=message
      child.stdin.destroy()
      child.stdout.destroy()
      terminate(child)
    }
    const cancel=()=>stop(aborted)
    const timer=setTimeout(()=>stop('智能体响应超时，请核对已执行的操作，未自动重派。'),timeoutMs)
    child.on('error',()=>stop(ended))
    child.stdin.on('error',()=>stop(ended))
    child.stdout.on('error',()=>stop(ended))
    child.stdout.on('data',chunk=>{
      size+=chunk.length
      if(size>(codex?8388608:131072))return stop('智能体输出过大，未采纳本次回报。')
      chunks.push(chunk)
    })
    child.once('close',code=>{
      if(code!==0&&!reason)reason=ended
      finish()
    })
    signal?.addEventListener('abort',cancel,{once:true})
    if(signal?.aborted)return cancel()
    if(!child.pid)return stop(ended)
    // If the parent disappears, a local worker may survive. Persist its PID
    // before it can receive any task text. Never kill a PID from an archive.
    try{beforeSend?.(child.pid)}catch{return stop(ended)}
    if(!reason)child.stdin.end(input+'\n')
  })
}

export async function runAdapter(adapter,task){
  const spec=launches.get(adapter)
  if(!spec||loadAdapters(spec.file).get(adapter.id)?.fingerprint!==adapter.fingerprint)fail(changed)
  const {projectId,taskId,index,kind,role,prompt,cwd,signal,readOnly=false}=task??{}
  if(typeof projectId!=='string'||!uuid.test(projectId)||typeof taskId!=='string'||!uuid.test(taskId)||
      !Number.isInteger(index)||index<0||index>12||!['plan','implement','review','intervene','summary'].includes(kind)||
      typeof role!=='string'||!/^(?:lead|[a-g])$/.test(role)||!validText(prompt,64000)||!localPath(cwd)||
      signal!==undefined&&!(signal instanceof AbortSignal)||typeof readOnly!=='boolean')
    fail('智能体任务缺少有效编号、阶段、工作目录或正文。')
  if(kind==='implement'&&!adapter.develop)fail('此智能体没有开发权限。')
  if(signal?.aborted)fail(aborted)
  const key=taskId.toLowerCase()
  if(pending.has(key))fail('同一任务正在执行，不可重复提交。')
  const request={version:1,projectId,taskId,index,kind,role,prompt,cwd,readOnly:readOnly||kind!=='implement'}
  pending.add(key)
  try{return await invoke(spec,request,signal,adapter.type==='codex',task.beforeSend)}
  catch(error){if(error instanceof PublicError)throw error;fail(ended)}
  finally{pending.delete(key)}
}

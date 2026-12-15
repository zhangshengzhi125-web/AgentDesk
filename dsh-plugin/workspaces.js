import {execFile} from 'node:child_process'
import {createHash,randomUUID} from 'node:crypto'
import {constants} from 'node:fs'
import {access,lstat,mkdir,open,readFile,realpath,writeFile} from 'node:fs/promises'
import {isUtf8} from 'node:buffer'
import {delimiter,dirname,isAbsolute,join,relative,resolve,sep} from 'node:path'
import {homedir,tmpdir} from 'node:os'
import {promisify} from 'node:util'
import {fail,PublicError} from './codex.js'

// Git worktrees keep each task's index and files separate. They share refs
// and objects. The adapter still needs an appropriate OS permission policy.
const execute=promisify(execFile)
const windows=process.platform==='win32'
const oid=/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const unsafe=/[\p{Cc}\p{Cf}\u2028\u2029]/u
const wrong='隔离工作区的目录、仓库、分支或起点已变化。请在本机核对，未自动修复。'
const requireValue=(ok,message=wrong)=>{if(!ok)fail(message)}
const same=(a,b)=>relative(a,b)===''
const under=(root,path)=>{
  const part=relative(root,path)
  return !isAbsolute(part)&&part!=='..'&&!part.startsWith('..'+sep)
}
const wrap=fn=>async input=>{
  try{return await fn(input)}
  catch(e){
    if(e instanceof PublicError)throw e
    fail('无法核对 Git 工作区，请检查本机 Git、目录权限和已有工作树。未自动删除任何目录。')
  }
}

// Find an executable before entering the repository. Never resolve git.exe
// through the working directory or forward a caller's Git redirections.
let resolvedGit
async function executable(){
  if(resolvedGit)return resolvedGit
  const paths=(process.env.PATH||'').split(delimiter).filter(isAbsolute)
  for(const dir of paths){
    const exe=join(dir,windows?'git.exe':'git')
    try{await access(exe,constants.X_OK);resolvedGit=exe;return exe}catch{}
  }
  fail('未找到 Git，请确认 git 已加入系统 PATH。')
}
async function git(repo,args,{cap=512*1024,partial=false,reason='Git 核对失败，请确认仓库完整、目录可信且 Git 版本支持工作树。'}={}){
  const env=Object.fromEntries(Object.entries(process.env).filter(([k])=>!/^GIT_/i.test(k)))
  Object.assign(env,{GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:windows?'NUL':'/dev/null',
    GIT_ATTR_NOSYSTEM:'1',GIT_NO_LAZY_FETCH:'1',GIT_TERMINAL_PROMPT:'0',GIT_ALLOW_PROTOCOL:'',
    GIT_OPTIONAL_LOCKS:'0',LC_ALL:'C'})
  const flags=['--no-pager','--no-replace-objects','--literal-pathspecs','-C',repo,
    '-c','core.hooksPath='+join(tmpdir(),'agentdesk-no-hooks-'+randomUUID()),
    '-c','core.fsmonitor=false','-c','core.quotePath=false','-c','color.ui=false',
    '-c','submodule.recurse=false','-c','protocol.allow=never']
  const bin=await executable()
  try{
    const {stdout}=await execute(bin,[...flags,...args],{env,windowsHide:true,timeout:30000,
      encoding:'buffer',maxBuffer:cap})
    return {text:stdout.toString('utf8'),cut:!isUtf8(stdout)}
  }catch(e){
    if(partial&&e.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER'&&e.stdout?.length===cap)
      return {text:e.stdout.toString('utf8'),cut:true}
    fail(reason)
  }
}
const line=async(repo,...args)=>(await git(repo,args)).text.replace(/\r?\n$/,'')
function absolute(path){
  requireValue(typeof path==='string'&&path.length<=2048&&isAbsolute(path)&&
    !unsafe.test(path)&&!path.split(/[\\/]/).includes('..')&&
    (!windows||/^[a-z]:[\\/][^:]+$/i.test(path)),'请选择本机 Git 工作树的完整根目录。')
  return resolve(path)
}
function root(){
  return join(absolute(process.env.AGENTDESK_DATA||process.env.LOCALAPPDATA||join(homedir(),'.local','share')),
    'AgentDesk','worktrees')
}
async function directory(path){
  const actual=await realpath(path)
  requireValue(same(actual,path)&&(await lstat(path)).isDirectory(),'工作区目录不可使用链接、别名或目录联接。')
  return actual
}
async function identity(path){
  const marker=await lstat(join(path,'.git')).catch(()=>null)
  requireValue(marker&&(marker.isDirectory()||marker.isFile()),'请选择含 .git 的工作树根目录。')
  // Smudge/clean/process filters may invoke arbitrary programs even during
  // status or checkout. Do not create an incomplete checkout in their place.
  const [config,info]=await Promise.all([
    line(path,'config','--includes','--name-only','--list','-z'),
    git(path,['rev-parse','--path-format=absolute','--show-toplevel','--git-common-dir','HEAD^{commit}','--symbolic-full-name','HEAD'],
      {reason:'仓库还没有可用的工作树或提交，请先确认起点。'})
  ])
  requireValue(!config.split('\0').some(k=>/^filter\..*\.(clean|smudge|process|required)$/i.test(k)),
    '仓库配置了外部文件过滤器，自动隔离已停止。请使用无需过滤器的仓库。')
  const [top,dir,head,ref,...extra]=info.text.trimEnd().split(/\r?\n/)
  requireValue(!info.cut&&!extra.length&&same(path,absolute(top))&&oid.test(head))
  const common=await directory(absolute(dir))
  return {common,head,ref}
}
export const inspectRepo=wrap(async path=>{
  const repo=await directory(absolute(path))
  requireValue(!under(repo,root())&&!under(root(),repo),'源仓库与任务工作区目录不能相互包含。')
  const {head}=await identity(repo)
  const status=await git(repo,['status','--porcelain=v1','-z','--untracked-files=normal','--ignore-submodules=none'],
    {cap:4096,partial:true})
  requireValue(!status.text&&!status.cut,'源仓库有未提交或未跟踪的文件，请先整理工作区。')
  return {repo,base:head}
})

function location(projectId,index){
  requireValue(typeof projectId==='string'&&uuid.test(projectId)&&Number.isInteger(index)&&index>=1&&index<=12,
    '请核对项目编号和任务序号。')
  return {path:join(root(),projectId,String(index)),branch:'agentdesk/'+projectId+'/'+index}
}
async function verify(space){
  const {repo,projectId,index,path,branch,base}=space
  const expected=location(projectId,index)
  requireValue(expected.path===path&&expected.branch===branch&&typeof base==='string'&&oid.test(base))
  await directory(path)
  // Persist the creation identity outside the checkout. An earlier ancestor
  // must not become the baseline simply by editing the project record.
  const meta=path+'.json'
  const info=await lstat(meta)
  requireValue(info.isFile()&&info.size<=16384)
  const saved=JSON.parse(await readFile(meta,'utf8'))
  requireValue(saved.repo===repo&&saved.projectId===projectId&&saved.index===index&&saved.base===base)
  await directory(absolute(repo))
  const [original,tree,listing]=await Promise.all([
    identity(repo),identity(path),line(repo,'worktree','list','--porcelain','-z')
  ])
  requireValue(same(original.common,tree.common)&&tree.ref==='refs/heads/'+branch)
  requireValue(listing.split('\0\0').some(record=>{
    const [top,...rest]=record.split('\0')
    return top.startsWith('worktree ')&&same(path,top.slice(9))&&rest.includes('branch refs/heads/'+branch)
  }))
  if(base!==tree.head)await git(path,['merge-base','--is-ancestor',base,tree.head],{reason:wrong})
  return tree.head
}
export const verifySpace=wrap(verify)

export const createSpace=wrap(async({repo,projectId,index,base})=>{
  const {path,branch}=location(projectId,index)
  const origin=await inspectRepo(repo)
  requireValue(base===undefined||base===origin.base,'源仓库起点已改变，请核对完整提交编号并重新确认。')
  // Check each managed directory before creating its child. The exclusive
  // reservation prevents two concurrent requests from adopting one checkout.
  for(const part of [dirname(root()),root(),dirname(path)]){
    await mkdir(part,{recursive:true,mode:0o700})
    await directory(part)
  }
  const exists=await lstat(path).catch(e=>{if(e.code!=='ENOENT')throw e})
  requireValue(!exists,'任务工作区已存在，未覆盖或重建。')
  const space={...origin,projectId,index,path,branch}
  await writeFile(path+'.json',JSON.stringify(space),{flag:'wx',mode:0o600})
    .catch(()=>fail('任务工作区已预留或目录不可写，未重复创建。'))
  // The destination can activate a different includeIf (onbranch/gitdir).
  // Inspect that configuration before allowing Git to populate any files.
  await git(origin.repo,['worktree','add','--quiet','--no-track','--no-checkout','-b',branch,path,origin.base],
    {reason:'新建工作树失败，请核对已有分支、工作目录和权限。保留现场供人工检查。'})
  requireValue(await verify(space)===space.base)
  await git(path,['read-tree','-m','-u',space.base],{reason:'初始化工作树失败，请核对磁盘空间、文件名与已有文件。'})
  return space
})

// Bound the complete JSON response, including escaped quotes and line breaks.
const cost=value=>Buffer.byteLength(JSON.stringify(value))
function preview(){
  const files=[],seen=new Set(),hash=createHash('sha256')
  let diff='',left=205000,fileBytes=55000,truncated=false
  return {
    cut(){truncated=true},
    // An untracked edit that only adds a final newline still changes the
    // evidence even though the UI renders the two previews identically.
    evidence(value){hash.update(String(Buffer.byteLength(value))+':').update(value)},
    file(path,status){
      if(seen.has(path))return true
      const item={path,status},size=cost(item)+1
      if(size>fileBytes||files.length>=350){truncated=true;return false}
      seen.add(path);files.push(item);fileBytes-=size
      return true
    },
    get full(){return !left},
    append(value){
      const safe=value.replace(/\r\n/g,'\n').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}]/gu,'�')
      const size=cost(safe)
      if(size<=left){diff+=safe;left-=size;return}
      let lo=0,hi=Math.min(safe.length,left)
      while(lo<hi){
        const mid=Math.ceil((lo+hi)/2)
        if(cost(safe.slice(0,mid))<=left)lo=mid
        else hi=mid-1
      }
      diff+=safe.slice(0,lo).replace(/[\ud800-\udbff]$/,'')
      truncated=true;left=0
    },
    result(head){return {head,files,diff,truncated,fingerprint:hash.digest('hex')}}
  }
}

// Only preview a regular, single-link file directly inside the checkout.
// Ignore binary payloads and avoid following symlinks, junctions or subrepos.
async function untracked(root,name,out){
  const file=resolve(root,name)
  out.append('\n--- /dev/null\n+++ b/'+name+'\n')
  const skip=()=>{out.cut();out.append('（链接、目录或不可读取的文件，未展开）\n')}
  if(!under(root,file)||same(root,file)||name.includes('\\')||name.includes(':'))return skip()
  let h
  try{
    const st=await lstat(file)
    if(!st.isFile()||st.nlink!==1||!same(file,await realpath(file)))return skip()
    h=await open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK)
    const current=await h.stat()
    if(!current.isFile()||current.nlink!==1||st.dev!==current.dev||st.ino!==current.ino)return skip()
    const buffer=Buffer.alloc(65536)
    const {bytesRead}=await h.read(buffer,0,buffer.length,0)
    const data=buffer.subarray(0,bytesRead)
    out.evidence(data)
    if(data.includes(0)||!isUtf8(data)){out.append('（二进制文件或非 UTF-8 文本）\n');out.cut();return}
    if(current.size>bytesRead)out.cut()
    out.append(data.length?'+'+data.toString().replace(/\n$/,'').replaceAll('\n','\n+')+'\n':'（空文件）\n')
  }catch{skip()}finally{await h?.close()}
}
export const reviewSpace=wrap(async space=>{
  const head=await verify(space)
  const {base,path}=space,out=preview()
  const flags=['diff','--no-ext-diff','--no-textconv','--no-renames','--no-color','--ignore-submodules=none',
    '--raw','--patch','--full-index','--no-abbrev','-z']
  // Comparing only the initial commit with the final working tree hides a
  // staged edit if the file was subsequently restored in the working tree.
  // --raw --patch -z returns each phase's name list and patch together.
  const phases=[['已暂存',['--cached',head]],['未暂存',[]]]
  if(base!==head)phases.unshift(['已提交',[base,head]])
  const [others,...patches]=await Promise.all([
    git(path,['ls-files','--others','--exclude-standard','-z'],{partial:true}),
    ...phases.map(([,refs])=>git(path,[...flags,...refs,'--'],{cap:310000,partial:true}))
  ])
  for(const [i,{text,cut}] of patches.entries()){
    if(cut)out.cut()
    if(!text)continue
    out.evidence(text)
    const split=text.indexOf('\0\0')
    if(split<0)out.cut()
    const entries=(split<0?text:text.slice(0,split+1)).split('\0')
    for(let i=0;i+2<entries.length;i+=2){
      const name=entries[i+1]
      const record=/^:([0-7]{6}) ([0-7]{6}) [a-f0-9]+ [a-f0-9]+ ([AMDTU])$/.exec(entries[i])
      if(!record||unsafe.test(name)){out.cut();continue}
      if(record.includes('160000')||record[3]==='U')out.cut()
      out.file(name,record[3])
    }
    if(split<0)continue
    const body=text.slice(split+2)
    if(/^Binary files /m.test(body))out.cut()
    out.append('\n【'+phases[i][0]+'】\n'+body)
  }
  if(others.cut)out.cut()
  if(others.text)out.append('\n【未跟踪】\n')
  for(const name of others.text.split('\0').slice(0,-1)){
    if(unsafe.test(name)){out.cut();continue}
    out.evidence(name)
    if(out.file(name,'?')&&!out.full)await untracked(path,name,out)
    else out.cut()
  }
  const current=await line(path,'rev-parse','HEAD^{commit}','--symbolic-full-name','HEAD')
  requireValue(current.replace(/\r\n/g,'\n')===head+'\nrefs/heads/'+space.branch,
    '审查期间分支或提交已变化，请重新查看。')
  return out.result(head)
})

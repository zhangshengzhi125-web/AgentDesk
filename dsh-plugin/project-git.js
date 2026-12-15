import {createHash} from 'node:crypto'
import {createSpace,reviewSpace,verifySpace} from './workspaces.js'
import {fail} from './codex.js'

const digest=review=>createHash('sha256').update(JSON.stringify(review)).digest('hex')
function bound(p,index){
  const s=p.items[index-1]?.space
  if(!s||s.projectId!==p.id||s.index!==index||s.repo!==p.repo||s.base!==p.base)
    fail('工作树与项目记录不符，请先核对。')
  return s
}
export async function prepareTree(p,index){
  const job=p.items[index-1]
  if(job.space){
    await verifySpace(bound(p,index))
    return false
  }
  const space=await createSpace({repo:p.repo,projectId:p.id,index,base:p.base})
  p.abort.signal.throwIfAborted()
  job.space=space
  return true
}
export async function verifyChanges(p,index,stage){
  const job=p.items[index-1]
  const audit=await reviewSpace(bound(p,index))
  if(stage!=='accept')p.abort.signal.throwIfAborted()
  if(audit.truncated)fail('工作区变更过大或存在无法完整核对的文件，请在本机审查。')
  if(!audit.files.every(f=>job.paths.some(path=>f.path===path||f.path.startsWith(path+'/'))))
    fail('任务工作区存在计划范围外的变更，请人工核查。')
  const signature=digest(audit)
  if(stage==='implement')job.evidence=signature
  else if(job.evidence!==signature)fail('交付后文件发生变化，不能直接通过复核或验收。')
}
export async function verifyDelivery(p){
  // Avoid both a 12-way process fan-out and a long sequence of UI waits.
  for(let i=0;i<p.items.length;i+=2){
    await Promise.all(p.items.slice(i,i+2).map((_,j)=>verifyChanges(p,i+j+1,'accept')))
  }
}

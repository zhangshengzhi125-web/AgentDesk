// Standalone local runtime. No DSH plugin context, HTTP server, scheduled
// inbox checks or implicit job restarts. Only the desktop opens this pipe.
import {DatabaseSync} from 'node:sqlite'
import {randomUUID} from 'node:crypto'
import {createServer} from 'node:net'
import {join} from 'node:path'
import {mkdirSync,readFileSync,writeFileSync,unlinkSync,renameSync,watch} from 'node:fs'
import {Independent} from './independent.js'
import {build} from './events.js'
import {PublicError,fail} from './codex.js'

const root=join(process.env.AGENTDESK_DATA||process.env.LOCALAPPDATA,'AgentDesk')
mkdirSync(root,{recursive:true})
// The OS releases this lock even after a power loss. Do not infer ownership
// from the process ID, timestamp or an old endpoint descriptor.
const lock=new DatabaseSync(join(root,'service-lock.sqlite'))
try{lock.exec('BEGIN EXCLUSIVE')}
catch{lock.close();process.exit(2)}

const scheduler=new Independent(root)
const endpoint=join(root,'service.json')
const name='AgentDesk-Service-'+randomUUID()
const secret=randomUUID()
const file=join(root,name+'.tmp')
const connections=new Set()
const subscriptions=new Set()
let shutting=false,revision=0
function announce(){
  const text=JSON.stringify({kind:'change',revision:++revision})+'\n'
  for(const socket of subscriptions){
    if(socket.writableLength>65536)socket.destroy()
    else socket.write(text)
  }
}
scheduler.changes.events.on('changed',announce)
const watcher=watch(root,(_,f)=>{
  if(!f||['projects.sqlite','adapters.json'].includes(f))announce()
})
function stop(){
  if(shutting)return
  shutting=true
  watcher.close()
  server.close()
  for(const s of connections)s.end()
  try{if(JSON.parse(readFileSync(endpoint,'utf8')).name===name)unlinkSync(endpoint)}catch{}
  scheduler.dispose()
  lock.close()
}
async function handle(socket,q){
  if(shutting||q?.secret!==secret||q.client!=='desktop')return socket.destroy()
  const {client,secret:_,...body}=q
  try{
    if(body.action==='subscribe'){
      socket.setTimeout(0)
      subscriptions.add(socket)
      socket.write(JSON.stringify({kind:'ready',revision,version:build})+'\n')
      return
    }
    if(body.action==='shutdown'){
      if(body.confirmed!==true||scheduler.starting||['running','waiting','paused'].includes(scheduler.current?.state))
        fail('当前有在途项目。结束项目后才可关闭服务。')
      socket.end('{"ok":true}\n')
      stop()
      return
    }
    const result=await scheduler.request(body)
    if(!socket.destroyed)socket.end(JSON.stringify({...result,ok:true})+'\n')
  }catch(e){
    if(!socket.destroyed)socket.end(JSON.stringify({ok:false,error:e instanceof PublicError?e.message:
      '独立项目操作未确认，请在档案中核对上次记录。'})+'\n')
  }
}
const server=createServer(socket=>{
  connections.add(socket)
  socket.setTimeout(120000,()=>socket.destroy())
  socket.on('error',()=>socket.destroy())
  socket.once('close',()=>{connections.delete(socket);subscriptions.delete(socket)})
  socket.setEncoding('utf8')
  let line=''
  const read=chunk=>{
    line+=chunk
    if(line.length>32000)return socket.destroy()
    const end=line.indexOf('\n')
    if(end<0)return
    socket.off('data',read)
    try{handle(socket,JSON.parse(line.slice(0,end))).catch(()=>socket.destroy())}
    catch{socket.destroy()}
  }
  socket.on('data',read)
})
server.listen('\\\\.\\pipe\\'+name,()=>{
  writeFileSync(file,JSON.stringify({name,secret,pid:process.pid,version:build}),{flag:'wx',mode:0o600})
  renameSync(file,endpoint)
})
process.once('SIGINT',stop)
process.once('SIGTERM',stop)

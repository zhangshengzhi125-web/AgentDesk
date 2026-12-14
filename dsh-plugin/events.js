import {EventEmitter,once} from 'node:events'
import {randomUUID} from 'node:crypto'


// No scheduled wakeups. Check the revision and subscribe in the same JS turn.
export class Changes {
  constructor(){this.events=new EventEmitter();this.events.setMaxListeners(128);this.revision=0}
  emit(){this.revision++;this.events.emit('changed')}
  async wait(rev,signal){
    if(rev!==this.revision)return
    await once(this.events,'changed',{signal})
  }
}
export const build='4.8.3'
export const instance=randomUUID()

// A monitor sees public opaque delivery IDs only. Text and pairing codes stay on
// the authenticated desktop/MCP paths. Never start another chat on disconnect.
export class Wake {
  constructor(){this.sinks=new Map();this.pending=new Map();this.updates=new Changes()}
  // A single live MCP request per original conversation. Nothing is queued for
  // a future client and no untrusted text is returned with a wake-up.
  accepts(id,kind,project_id){
    const waiter=this.pending.get(id)
    if(waiter?.project_id!==project_id)return false
    const scope=waiter?.scope
    return scope==='both'||scope===kind
  }
  wait(id,scope,signal,project_id){

    signal.throwIfAborted()
    if(this.pending.has(id)||this.sinks.has(id))throw Error('duplicate')
    return new Promise(resolve=>{
      const close=()=>finish({kind:'closed',next:'stop'})
      const finish=result=>{
        if(this.pending.get(id)?.finish!==finish)return
        this.pending.delete(id)
        signal.removeEventListener('abort',close)
        resolve(result)
        this.updates.emit()
      }
      this.pending.set(id,{scope,finish,close,project_id})
      signal.addEventListener('abort',close,{once:true})
      this.updates.emit()
    })
  }
  signal(id,kind,reference,project_id){
    if(!this.accepts(id,kind,project_id))return false
    const payload=kind==='discussion'?{meeting_id:reference,next:'attend'}:{task_id:reference,next:'claim'}
    if(project_id)payload.project_id=project_id
    this.pending.get(id).finish({kind,...payload})
    return true
  }
  attach(id,notify){
    if(this.sinks.has(id)||this.pending.has(id))throw Error('duplicate')
    this.sinks.set(id,notify);this.updates.emit()
    return ()=>{if(this.sinks.get(id)===notify){this.sinks.delete(id);this.updates.emit()}}
  }
  send(id,kind,reference){
    const sink=this.sinks.get(id)
    if(!sink)return false
    try {sink({kind,reference});return true}catch{return false}
  }
  end(id){
    this.pending.get(id)?.close()
    this.send(id,'closed',null)
    this.sinks.delete(id);this.updates.emit()
  }
  dispose(){for(const id of [...this.sinks.keys(),...this.pending.keys()])this.end(id)}
}

// Exercised only inside a new .build test profile. No external program is called.
import {randomBytes} from 'node:crypto'
import {mkdirSync,readFileSync,writeFileSync} from 'node:fs'
import {basename,dirname,join} from 'node:path'
import assert from 'node:assert/strict'

export function fixtureInbox(Adapter,home){
  assert.equal(basename(dirname(home)),'.build')
  assert.match(basename(home),/^(runtime|assurance)-[0-9a-f-]+$/)
  const dir=join(home,'tasks')
  mkdirSync(dir,{recursive:true})
  return class Fixture extends Adapter {
    constructor(){super({})}
    get ready(){return true}
    async call(action,args,check=()=>true){
      assert.ok(check())
      const fields=Object.fromEntries(args.map(arg=>{
        const i=arg.indexOf('=')
        return [arg.slice(2,i),arg.slice(i+1)]
      }))
      const id=action==='submit'?'t'+Date.now()+'0'+randomBytes(2).toString('hex'):fields.id
      assert.match(id,/^t\d{14}[0-9a-f]{4}$/)
      const file=join(dir,id+'.json')
      let item
      if(action==='submit'){
        const blocked=fields.title==='立即部署'
        item={...fields,id,status:blocked?'blocked':'open',needs_zhang:blocked}
      }else{
        item=JSON.parse(readFileSync(file,'utf8'))
        assert.equal(item.id,id)
        if(action==='claim'){assert.equal(item.status,'open');item.status='claimed'}
        else if(action==='done'){assert.equal(item.status,'claimed');item.status='done'}
        else {assert.equal(action,'block');item.status='blocked'}
      }
      writeFileSync(file,JSON.stringify(item),{flag:action==='submit'?'wx':'w'})
      return item
    }
  }
}

import assert from 'node:assert/strict'
import {randomUUID} from 'node:crypto'
import {Codex, PublicError} from '../dsh-plugin/codex.js'
import {Bridge} from '../dsh-plugin/bridge.js'
import {Hub} from '../dsh-plugin/hub.js'

// Synthetic metadata only. No app-server process, installed plugin or ledger.
const row=()=>({id:randomUUID(),name:'sample',updatedAt:10,status:{type:'idle'}})
const recent=Array.from({length:100},row)
const selected=row(),pinned=row(),bound=row(),other=row()
const ephemeral={...row(),ephemeral:true},child={...row(),parentThreadId:bound.id}
const older=[selected,pinned,bound,other,ephemeral,child]
const page={data:recent,nextCursor:'next page'}
function fake(list){
  const requests=[]
  const codex=new Codex({async call(method,params){
    if(method==='thread/turns/list'){
      assert.equal(params.threadId,pinned.id)
      assert.equal(params.limit,8)
      return {data:[]}
    }
    assert.equal(method,'thread/list')
    assert.equal(params.currentAccountOnly,true)
    assert.equal(params.archived,false)
    assert.equal(params.sortKey,'updated_at')
    assert.deepEqual(params.sourceKinds,['appServer','vscode','cli','exec'])
    assert.equal(params.limit,100)
    requests.push(params)
    return list(params)
  }})
  return {codex,requests}
}
{
  let visible=older
  const {codex,requests}=fake(({includedThreadIds:ids})=>ids?
    {data:visible.filter(t=>ids.includes(t.id)),nextCursor:null}:page)
  await assert.rejects(codex.check('bad'),PublicError)
  assert.equal(requests.length,0)
  await codex.check(recent[0].id)
  assert.equal((await codex.list()).length,100)
  assert.equal(requests.length,1)
  assert.equal(requests[0].includedThreadIds,undefined)
  const bridge=Object.assign(Object.create(Bridge.prototype),{codex,grok:{paired:()=>({id:'source'})},selected:{codex:selected.id},
    bindings:new Map([['fixture',bound.id]])})
  const reply=await bridge.dispatch({op:'list',side:'codex',source:'fixture',pin:pinned.id},'桌面协作台')
  assert.equal(reply.ok,true)
  assert.deepEqual(reply.items.slice(100).map(t=>t.id),[selected.id,bound.id,pinned.id])
  assert.deepEqual(requests[1].includedThreadIds,[selected.id,bound.id,pinned.id])
  assert.equal((await codex.read(pinned.id)).busy,false)
  assert.equal((await bridge.agent({action:'target'},{agent:{id:'fixture'}})).id,bound.id)
  const hub=Object.assign(Object.create(Hub.prototype),{b:bridge,links:new Map([
    ['grok-codex:source',{from:'source',id:other.id,read:true,send:false}]])})
  assert.equal((await hub.contact({target:'codex',action:'target'},'Grok')).id,other.id)
  assert.equal(requests.length,3)
  assert.equal((await codex.list()).length,100)
  assert.equal((await codex.list(false,[pinned.id,pinned.id])).length,101)
  assert.equal(requests.length,3)
  await assert.rejects(codex.check(ephemeral.id),PublicError)
  await assert.rejects(codex.check(child.id),PublicError)
  visible=[]
  await codex.list(true)
  await assert.rejects(codex.check(pinned.id),PublicError)
  visible=older
  codex.api.onDisconnect()
  await codex.check(pinned.id)
  console.log('PASS: targeted lookup for selected, pinned, bound and authorized IDs with refresh, filtering and isolated cache')
}
{
  // The server ignores includedThreadIds and still applies normal pagination.
  const {codex,requests}=fake(({cursor})=>cursor==='next page'?
    {data:[other],nextCursor:'opaque/2++'}:cursor==='opaque/2++'?
    {data:[bound,pinned],nextCursor:'unused'}:page)
  const rows=await codex.list(false,[pinned.id])
  assert.equal(rows.length,101)
  assert.equal(rows.at(-1).id,pinned.id)
  assert.deepEqual(requests.map(p=>p.cursor),[undefined,undefined,'next page','opaque/2++'])
  for(const p of requests.slice(1))assert.deepEqual(p.includedThreadIds,[pinned.id])
  console.log('PASS: old server ignores ID filter, follows opaque cursors without exposing unrelated rows')
}
{
  const {codex,requests}=fake(()=>page)
  await assert.rejects(codex.check(pinned.id),/未能完整加载/)
  assert.equal(requests.length,3)
  const err=new PublicError('simulated failure')
  const failed=fake(({includedThreadIds})=>{if(includedThreadIds)throw err;return page})
  await assert.rejects(failed.codex.check(bound.id),e=>e===err)
  assert.equal(failed.requests.length,2)
  const short=fake(()=>({data:recent.slice(0,2),nextCursor:null}))
  await assert.rejects(short.codex.check(pinned.id),PublicError)
  assert.equal(short.requests.length,1)
  console.log('PASS: rejects missing entries, cursor cycles and RPC errors without retries or writes')
}

import {copyFileSync,readFileSync,writeFileSync} from 'node:fs'
import {join,resolve} from 'node:path'
import assert from 'node:assert/strict'

// Install a fake adapter in the disposable copy of the DSH package only.
export function stageInbox(folder,home){
  const pkg=join(folder,'agentdesk')
  assert.equal(resolve(pkg),join(home,'profiles','web','node_modules','@local','agentdesk'))
  const tasks=join(pkg,'tasks.js')
  const source=readFileSync(tasks,'utf8')
  assert.ok(source.includes("from './xiaoge.js'"))
  copyFileSync(new URL('./fixture-inbox.mjs',import.meta.url),join(pkg,'fixture-inbox.mjs'))
  writeFileSync(join(pkg,'test-inbox.mjs'),[
    "import {Xiaoge as Base} from './xiaoge.js'",
    "import {fixtureInbox} from './fixture-inbox.mjs'",
    "export const Xiaoge=fixtureInbox(Base,process.env.AGENTDESK_DATA)"
  ].join('\n'))
  writeFileSync(tasks,source.replace("from './xiaoge.js'","from './test-inbox.mjs'"))
}

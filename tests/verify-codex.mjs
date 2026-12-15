import {spawn, spawnSync} from 'node:child_process';
import {randomInt} from 'node:crypto';
import {createInterface} from 'node:readline';
import assert from 'node:assert/strict';

const codex = spawn('codex.exe', ['app-server','--stdio'], {windowsHide:true});
const pending = new Map();
let index = 0;
codex.stderr.on('data', data => {
  for (const line of String(data).split('\n')) if (/agentdesk|agentdesk-local|dsh_chat/i.test(line)) console.error(line.slice(0, 850));
});
createInterface({input:codex.stdout}).on('line',line=>{
  const msg = JSON.parse(line);
  pending.get(msg.id)?.(msg);
});
function rpc(method, params) {
  const id = ++index;
  return new Promise((resolve,reject)=>{
    const timer = setTimeout(()=>reject(new Error('Timeout: '+method)), method==='mcpServer/tool/call' ? 130000 : 30000);
    pending.set(id,msg=>{
      pending.delete(id);
      clearTimeout(timer);
      if (msg.error) reject(new Error(method+' '+msg.error.message));
      else resolve(msg.result);
    });
    codex.stdin.write(JSON.stringify({method,params,id})+'\n');
  });
}
try {
  await rpc('initialize',{clientInfo:{name:'agentdesk_check',version:'1.0.0'},capabilities:{experimentalApi:true}});
  codex.stdin.write('{"method":"initialized"}\n');
  const resp = await rpc('skills/list',{cwds:[process.cwd()],forceReload:true});
  const skills=resp.data.flatMap(row=>row.skills).filter(s=>s.name.includes('dsh-chat') && s.enabled);
  console.log('DSH skills:',skills.map(s=>s.name));
  const mcp = await rpc('mcpServerStatus/list',{serverName:'dsh'});
  const match = mcp.data.find(server=>server.pluginId?.startsWith('agentdesk@') || server.name.includes('dsh'));
  assert.ok(match,'DSH MCP registration missing');
  console.log('DSH server:',match.name,match.pluginId,Object.keys(match.tools),match.toolsError);
  assert.equal(match.toolsError,null);
  assert.deepEqual(Object.keys(match.tools).sort(),['bridge_attend','bridge_control','bridge_dispatch','bridge_floor','bridge_meeting','bridge_project_work','bridge_review','bridge_standby','dsh_chat','dsh_history','dsh_inbox','dsh_receive','dsh_sessions','dsh_status','dsh_window_read','dsh_window_select','dsh_window_send','dsh_windows','grok_contact']);
  assert.ok(skills.length > 0,'DSH skill missing');
  const live = process.argv.includes('--live');
  if (process.argv.includes('--status') || live) {
    const {thread} = await rpc('thread/start',{cwd:process.cwd(),ephemeral:true,approvalPolicy:'never',sandbox:'read-only'});
    const result=await rpc('mcpServer/tool/call',{threadId:thread.id,server:match.name,tool:'dsh_status',arguments:{}});
    assert.ok(!result.isError);
    const status=JSON.parse(result.content[0].text);
    assert.ok(status.installed);
    console.log('DSH check through Codex:',status.version,status.model);
    if (live) {
      const call = async (tool, args) => {
        const msg = await rpc('mcpServer/tool/call', {threadId:thread.id,server:match.name,tool,arguments:args});
        if (msg.isError) throw new Error(msg.content[0].text);
        return JSON.parse(msg.content[0].text);
      };
      const code = '蓝桉' + randomInt(1000,10000);
      const first = await call('dsh_chat',{message:'【协作台联调】请记住代号“'+code+'”。只回复“已记住”。'});
      assert.equal(first.saved,true);
      console.log('First reply:',first.answer.slice(0,30),first.session_id);
      const sessions = await call('dsh_sessions',{});
      assert.ok(sessions.sessions.some(s=>s.session_id===first.session_id && s.turns===1));
      const desk = spawnSync('.build/Checks.exe',['--relay',first.session_id],{windowsHide:true,timeout:135000,encoding:'utf8'});
      if (desk.status !== 0) throw new Error(desk.stdout + desk.stderr.slice(0,350));
      const after = await call('dsh_history',{session_id:first.session_id,turns:2});
      assert.equal(after.turns.length,2);
      assert.equal(after.turns[0].Source,'Codex');
      assert.equal(after.turns[1].Source,'我');
      assert.ok(!after.turns[1].Prompt.includes(code));
      assert.ok(after.turns[1].Answer.includes(code));
      console.log('Desktop recovered the exact code:',code,'from DSH context. Codex read back both turns.');
    }
  }
} finally {
  codex.stdin.end();
  setTimeout(()=>codex.kill(),1000).unref();
}

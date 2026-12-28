'use strict';
// Codex answering a chat word by word (codex-live.js through planner.run), with a stand-in `codex` program.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const planner = require('../src/planner');

// kind: live speaks app-server; old knows only exec; refuses takes the question and fails; mute says hello and nothing more
const PROGRAM = `#!/usr/bin/env node
const kind = process.env.FAKE_KIND, fs = require('fs'), log = m => fs.appendFileSync(process.env.FAKE_LOG, m + '\\n');
log(process.argv[2]);
if (process.env.FAKE_ARGS) fs.writeFileSync(process.env.FAKE_ARGS, JSON.stringify(process.argv.slice(2)));
if (process.argv[2] === 'exec') { const q = fs.readFileSync(0, 'utf8'); console.log('exec:' + q); process.exit(0); }
if (kind === 'old') { console.error('unrecognized subcommand'); process.exit(2); }
const say = m => process.stdout.write(JSON.stringify(m) + '\\n');
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') say({ id: m.id, result: {} });
  if (m.method === 'thread/start') { log(JSON.stringify(m.params)); say({ id: m.id, result: { thread: { id: 't1' } } }); }
  if (m.method === 'turn/start') {
    log(JSON.stringify(m.params)); say({ id: m.id, result: {} });
    if (kind === 'mute') return;
    if (kind === 'refuses') return say({ method: 'turn/completed', params: { threadId: 't1', turn: { status: 'failed', error: { message: '401 Unauthorized' } } } });
    say({ id: 'srv', method: 'item/commandExecution/requestApproval', params: {} });
    say({ method: 'item/agentMessage/delta', params: { threadId: 't1', delta: '一段' } });
    setTimeout(() => {
      say({ method: 'item/agentMessage/delta', params: { threadId: 't1', delta: '两段' } });
      say({ method: 'item/completed', params: { threadId: 't1', item: { type: 'agentMessage', text: '一段两段' } } });
      say({ method: 'thread/tokenUsage/updated', params: { threadId: 't1', tokenUsage: { total: { totalTokens: 12, inputTokens: 9, cachedInputTokens: 4, outputTokens: 3 } } } });
      say({ method: 'turn/completed', params: { threadId: 't1', turn: { status: 'completed' } } });
    }, 60);
  }
});`;
async function ask(kind, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-live-')), log = path.join(dir, 'log');
  fs.writeFileSync(path.join(dir, 'codex'), PROGRAM, { mode: 0o755 });
  const env = { ...process.env, PATH: dir + path.delimiter + path.dirname(process.execPath) + path.delimiter + process.env.PATH, FAKE_KIND: kind, FAKE_LOG: log, SHELL: '/bin/sh' };
  const heard = [];
  try {
    const result = await planner.run('codex', '问题', { env, onText: t => heard.push(t), effort: 'low', ...options });
    return { result, heard, log: fs.readFileSync(log, 'utf8').trim().split('\n') };
  } catch (error) { return { error, heard, log: fs.readFileSync(log, 'utf8').trim().split('\n') }; }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const skip = process.platform === 'win32' ? 'the stand-in is a script with a #! line' : false;

test('Codex says its answer piece by piece, reading only', { skip }, async () => {
  const { result, heard, log } = await ask('live');
  assert.deepEqual(heard, ['一段', '两段']);
  assert.equal(result.output, '一段两段');
  assert.deepEqual(result.tokens, { input: 9, output: 3, cached: 4 });
  assert.equal(log[0], 'app-server');
  assert.equal(JSON.parse(log[1]).sandbox, 'read-only');
  assert.equal(JSON.parse(log[1]).approvalPolicy, 'never');
  assert.equal(JSON.parse(log[2]).effort, 'low');
});

test('an older Codex is asked the usual way, once', { skip }, async () => {
  const { result, log } = await ask('old');
  assert.match(result.output, /^exec:问题/);
  assert.deepEqual(log, ['app-server', 'exec']);
});

test('a refused question fails with the reason and is not asked twice; silence ends it', { skip }, async () => {
  const refused = await ask('refuses');
  assert.match(refused.error.message, /重新登录/);
  assert.equal(refused.log.filter(l => l === 'exec').length, 0);
  const mute = await ask('mute', { silence: 900, timeout: 60000 });
  assert.equal(mute.error.timedOut, true);
});

test('without onText nothing changes: codex exec', { skip }, async () => {
  const { log } = await ask('live', { onText: null });
  assert.deepEqual(log, ['exec']);
});

test('a card that listens hears Codex too; an older one still does the work, unheard', { skip }, async () => {
  const said = [], { result, log } = await ask('live', { onText: null, onWords: t => said.push(t) });
  assert.deepEqual([said, result.output, log[0]], [['一段', '两段'], '一段两段', 'app-server']);
  assert.match((await ask('old', { onText: null, onWords: () => {} })).result.output, /^exec:问题/);
});

// 2026-12-27 对着真 codex 0.180 试过：现在的型号都经 code_mode_host 调 MCP 工具，关了它就一样也查不了
test('project lookup keeps the words coming, with only the tools the app gives', { skip }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-home-')), seen = path.join(home, 'args');
  fs.writeFileSync(path.join(home, 'config.toml'), '[mcp_servers.mine]\ncommand = "x"\n[mcp_servers.mine.env]\nA = "1"\n[mcp_servers."my tool"]\ncommand = "y"\n');
  const servers = { lookup: true, node: 'node', script: 'mcp.js', tools: ['project_read'], env: {}, note: '' };
  process.env.FAKE_ARGS = seen; process.env.CODEX_HOME = home;
  try {
    for (const onText of [undefined, null]) {
      const { result, log } = await ask('live', { servers, ...(onText === null ? { onText } : {}) });
      const args = JSON.parse(fs.readFileSync(seen, 'utf8')), off = args.filter((_, i) => args[i - 1] === '--disable');
      assert.equal(log[0], onText === null ? 'exec' : 'app-server');
      assert.ok(off.includes('shell_tool') && !off.includes('code_mode_host'));
      assert.ok(args.includes('mcp_servers.servers.enabled_tools=["project_read"]'));
      if (onText === null) assert.ok(args.includes('--ignore-user-config'));
      else {
        assert.equal(result.output, '一段两段');
        assert.deepEqual(args.filter(a => a.endsWith('.enabled=false')), ['mcp_servers.mine.enabled=false', 'mcp_servers."my tool".enabled=false']);
      }
    }
  } finally { delete process.env.FAKE_ARGS; delete process.env.CODEX_HOME; fs.rmSync(home, { recursive: true, force: true }); }
});

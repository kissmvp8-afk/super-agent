'use strict';
// Kimi, OpenCode (DeepSeek, GLM) and Antigravity answering a chat word by word over ACP (acp-live.js through planner.run), with a stand-in program.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const planner = require('../src/planner');

// kind: live speaks ACP; old does not know the word; wordy opens a screen of its own; refuses takes the question and fails;
// silent ends without a word; stuck says everything and never ends
const PROGRAM = `#!/usr/bin/env node
const kind = process.env.FAKE_KIND, fs = require('fs'), log = m => fs.appendFileSync(process.env.FAKE_LOG, m + '\\n');
const acp = process.argv.includes('acp');
log(acp ? 'acp' : 'once');
if (!acp) { console.log('once:' + fs.readFileSync('request.md', 'utf8')); process.exit(0); }
if (kind === 'old') { console.error('unknown command'); process.exit(2); }
if (kind === 'wordy') { console.log('Welcome!'); setInterval(() => {}, 1000); return; }
const say = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
const up = update => say({ method: 'session/update', params: { sessionId: 's1', update } });
const word = text => up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
let asked = null;
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.id === 'may') {
    log(JSON.stringify(m.result));
    word('两段');
    if (kind !== 'stuck') say({ id: asked, result: { stopReason: 'end_turn', usage: { inputTokens: 9, outputTokens: 3, cachedReadTokens: 4 } } });
  }
  if (m.method === 'initialize') { log(JSON.stringify(m.params.clientCapabilities)); say({ id: m.id, result: { protocolVersion: 1 } }); }
  if (m.method === 'session/new') say({ id: m.id, result: { sessionId: 's1', ...JSON.parse(process.env.FAKE_MODELS) } });
  if (/^session\\/set_/.test(m.method)) { log(m.method + ' ' + (m.params.value || m.params.modelId)); word('不算'); say({ id: m.id, result: {} }); }
  if (m.method === 'session/prompt') {
    log(m.params.prompt[0].text); asked = m.id;
    if (kind === 'refuses') return say({ id: m.id, error: { code: -32603, message: 'Internal error', data: { details: '401 Unauthorized' } } });
    if (kind === 'silent') return say({ id: m.id, result: { stopReason: 'end_turn' } });
    up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: '想' } });
    word('一段');
    up({ sessionUpdate: 'tool_call', toolCallId: 'c', title: 'look', kind: 'search' });
    say({ id: 'may', method: 'session/request_permission', params: { sessionId: 's1', options: [{ optionId: 'y', kind: 'allow_once' }, { optionId: 'n', kind: 'reject_once' }] } });
  }
});`;
const option = value => ({ configOptions: [{ id: 'model', category: 'model', options: [{ value: 'other/one' }, { value }] }] });
async function ask(id, kind, { models = {}, ...options } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'acp-live-')), log = path.join(dir, 'log');
  for (const name of ['kimi', 'opencode', 'agy']) fs.writeFileSync(path.join(dir, name), PROGRAM, { mode: 0o755 });
  const env = { ...process.env, PATH: dir + path.delimiter + path.dirname(process.execPath) + path.delimiter + process.env.PATH, FAKE_KIND: kind, FAKE_LOG: log,
    FAKE_MODELS: JSON.stringify(models), SHELL: '/bin/sh' };
  const heard = [], steps = [];
  const lines = () => fs.readFileSync(log, 'utf8').trim().split('\n');
  try {
    const result = await planner.run(id, '问题', { env, secret: 'k', onText: t => heard.push(t), onStep: s => steps.push(s.name || s.kind), ...options });
    return { result, heard, steps, log: lines() };
  } catch (error) { return { error, heard, steps, log: lines() }; }
  finally { fs.rmSync(dir, { recursive: true, force: true }); }
}
const skip = process.platform === 'win32' ? 'the stand-in is a script with a #! line' : false;

test('the answer comes piece by piece, and nothing is allowed to run', { skip }, async () => {
  const { result, heard, steps, log } = await ask('kimi', 'live');
  assert.deepEqual(heard, ['一段', '\n两段']);
  assert.equal(result.output, '一段\n两段');
  assert.deepEqual(result.tokens, { input: 9, output: 3, cached: 4 });
  assert.deepEqual(steps, ['think', 'WebSearch']);
  assert.deepEqual(JSON.parse(log[1]), { fs: { readTextFile: false, writeTextFile: false }, terminal: false });
  assert.deepEqual(JSON.parse(log[3]), { outcome: { outcome: 'selected', optionId: 'n' } });
  assert.ok(!log.includes('once'));
});

test('the model asked for is the one that answers, or it is asked the usual way', { skip }, async () => {
  const flash = require('../src/providers').MODELS.deepseek.normal;
  const right = await ask('deepseek', 'live', { models: option(flash) });
  assert.ok(right.log.includes('session/set_config_option ' + flash));
  assert.equal(right.result.output, '一段\n两段', 'words from before the question are not the answer');
  const older = await ask('glm', 'live', { model: 'zhipuai/glm-5.4', models: { models: { availableModels: [{ modelId: 'zhipuai/glm-5.4' }] } } });
  assert.ok(older.log.includes('session/set_model zhipuai/glm-5.4'));
  const missing = await ask('deepseek', 'live', { models: option('deepseek/something-else') });
  assert.match(missing.result.output, /^once:问题/);
  assert.ok(!missing.log.some(l => /session\/set_|^问题/.test(l)));
});

test('a program without it, or one that stops without a word, is asked the usual way', { skip }, async () => {
  for (const kind of ['old', 'wordy', 'silent']) {
    const { result, log } = await ask('antigravity', kind);
    assert.match(result.output, /^once:问题/, kind);
    assert.equal(log.at(-1), 'once', kind);
  }
});

test('a refused question says why and is not asked twice; one that never ends still gives what it said', { skip }, async () => {
  const refused = await ask('kimi', 'refuses');
  assert.match(refused.error.message, /重新登录/);
  assert.ok(!refused.log.includes('once'));
  const stuck = await ask('deepseek', 'stuck', { models: option(require('../src/providers').MODELS.deepseek.normal), rest: 300 });
  assert.equal(stuck.result.output, '一段\n两段');
});

test('without onText nothing changes', { skip }, async () => {
  assert.deepEqual((await ask('kimi', 'live', { onText: null })).log, ['once']);
});

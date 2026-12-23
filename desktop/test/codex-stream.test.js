'use strict';
// Codex background JSONL event streaming (codexStream + planner.run --json wiring + older-CLI fallback + doing integration).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const planner = require('../src/planner');
const doing = require('../src/doing');

const SID = '0199a213-81c0-7800-8aa1-bbab2a035a53';
const unix = process.platform !== 'win32';

function makeEnv(scriptBody) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-codex-stream-'));
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'log');
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(bin, 'codex'), scriptBody, { mode: 0o755 });
  const env = {
    ...process.env,
    PATH: bin + path.delimiter + path.dirname(process.execPath) + path.delimiter + '/usr/bin:/bin',
    HOME: dir,
    SHELL: '/bin/sh',
    TEST_LOG: log,
  };
  return { dir, bin, log, env, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('codexStream parses all Codex --json event types, deduplicates item updates, streams deltas, and captures usage + session', () => {
  const steps = [];
  const deltas = [];
  const s = planner.codexStream(e => steps.push(e), d => deltas.push(d));
  const raw = [
    { type: 'thread.started', thread_id: SID },
    { type: 'turn.started' },
    { type: 'item.started', item: { id: 'i1', type: 'reasoning' } },
    { type: 'item.completed', item: { id: 'i1', type: 'reasoning', text: 'internal thoughts' } },
    { type: 'item.started', item: { id: 'i2', type: 'web_search', query: '' } },
    { type: 'item.updated', item: { id: 'i2', type: 'web_search', query: 'wet floor braking' } },
    { type: 'item.completed', item: { id: 'i2', type: 'web_search', query: 'wet floor braking' } },
    { type: 'item.started', item: { id: 'i3', type: 'command_execution', command: 'npm test', status: 'in_progress' } },
    { type: 'item.completed', item: { id: 'i3', type: 'command_execution', command: 'npm test', exit_code: 0, status: 'completed' } },
    { type: 'item.completed', item: { id: 'i4', type: 'file_change', changes: [{ path: '/Users/alice/repo/src/a.js', kind: 'update' }] } },
    { type: 'item.started', item: { id: 'i5', type: 'mcp_tool_call', server: 'obsidian', tool: 'search', arguments: { q: 'brake' } } },
    { type: 'item.completed', item: { id: 'i5', type: 'mcp_tool_call', server: 'obsidian', tool: 'search', arguments: { q: 'brake' } } },
    { type: 'item.started', item: { id: 'i6', type: 'mcp_tool_call', tool: 'custom_lookup', arguments: '{"k":1}' } },
    { type: 'item.started', item: { id: 'i7', type: 'agent_message', text: '' } },
    { type: 'item.updated', item: { id: 'i7', type: 'agent_message', text: '<<<FIELD_JSON\n' } },
    { type: 'item.completed', item: { id: 'i7', type: 'agent_message', text: '<<<FIELD_JSON\n{"verdict":"worth"}\nFIELD_JSON>>>' } },
    { type: 'turn.completed', usage: { input_tokens: 12000, cached_input_tokens: 9000, output_tokens: 350 } },
  ].map(x => JSON.stringify(x)).join('\n') + '\n';

  // Feed in odd-sized chunks to test line splitting across boundaries
  let progress = '';
  for (let i = 0; i < raw.length; i += 37) progress += s.push(raw.slice(i, i + 37));
  const end = s.end();

  assert.equal(end.session, SID);
  assert.equal(end.failed, false);
  assert.equal(end.error, null);
  assert.equal(end.result, '<<<FIELD_JSON\n{"verdict":"worth"}\nFIELD_JSON>>>');
  assert.deepEqual(end.tokens, { input: 12000, output: 350, cached: 9000 });
  assert.deepEqual(deltas, ['<<<FIELD_JSON\n', '{"verdict":"worth"}\nFIELD_JSON>>>']);
  assert.deepEqual(steps, [
    { kind: 'think' },
    { kind: 'tool', name: 'WebSearch', input: { query: '' } },
    { kind: 'tool', name: 'WebSearch', input: { query: 'wet floor braking' } },
    { kind: 'tool', name: 'Bash', input: { command: 'npm test' } },
    { kind: 'tool', name: 'Edit', input: { path: '/Users/alice/repo/src/a.js' } },
    { kind: 'tool', name: 'mcp__obsidian__search', input: { q: 'brake' } },
    { kind: 'tool', name: 'custom_lookup', input: { k: 1 } },
    { kind: 'text' },
  ]);
  assert.doesNotMatch(progress, /internal thoughts/, 'reasoning text is never leaked into progress/output');
  assert.match(progress, /（WebSearch）/);
  assert.match(progress, /（Edit）/);
});

test('codexStream passes plain text and non-Codex JSON lines straight through unchanged', () => {
  const steps = [];
  const s = planner.codexStream(e => steps.push(e));
  const plain = '思考中……\n\n<<<OUTLINE_JSON\n{"type":"survey","goal":"ok"}\nOUTLINE_JSON>>>';
  const out = s.push(plain.slice(0, 20)) + s.push(plain.slice(20));
  const end = s.end();
  assert.equal(out + end.rest, plain);
  assert.equal(end.result, null);
  assert.equal(end.tokens, null);
  assert.equal(end.session, null);
  assert.equal(end.failed, false);
  assert.equal(end.sawEvent, false);
  assert.deepEqual(steps, []);
});

test('codexStream records turn.failed / error cleanly, and clears transient reconnect error on turn.completed', () => {
  const transient = planner.codexStream();
  transient.push([
    { type: 'turn.started' },
    { type: 'error', message: 'Reconnecting... 1/5' },
    { type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: '好了' } },
    { type: 'turn.completed', usage: { input_tokens: 50, output_tokens: 10 } },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  const ok = transient.end();
  assert.equal(ok.failed, false);
  assert.equal(ok.error, null);
  assert.equal(ok.result, '好了');
  assert.deepEqual(ok.tokens, { input: 50, output: 10, cached: 0 });

  const broken = planner.codexStream();
  broken.push([
    { type: 'turn.started' },
    { type: 'error', message: '401 Unauthorized' },
    { type: 'turn.failed', error: { message: '401 Unauthorized' } },
  ].map(x => JSON.stringify(x)).join('\n') + '\n');
  const bad = broken.end();
  assert.equal(bad.failed, true);
  assert.equal(bad.error, '401 Unauthorized');

  // Listener errors never crash stream parsing
  const guarded = planner.codexStream(() => { throw new Error('boom'); }, () => { throw new Error('boom'); });
  assert.doesNotThrow(() => {
    guarded.push(JSON.stringify({ type: 'item.completed', item: { id: 'x', type: 'agent_message', text: 'ok' } }) + '\n');
    assert.equal(guarded.end().result, 'ok');
  });
});

test('argsFor codex snapshots are unchanged and --json is only wired in run() when onStep is passed and mode !== text', { skip: !unix }, async t => {
  assert.ok(!planner.argsFor('codex', 'plan').includes('--json'));
  assert.ok(!planner.argsFor('codex', 'review').includes('--json'));
  assert.ok(!planner.argsFor('codex', 'search').includes('--json'));
  assert.ok(!planner.argsFor('codex', 'write', 'gpt-6.2', 'high', SID).includes('--json'));

  const box = makeEnv(`#!/usr/bin/env node
const fs = require('fs');
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(process.argv.slice(2)) + '\\n');
fs.readFileSync(0, 'utf8');
if (process.argv.includes('--json')) {
  const say = o => process.stdout.write(JSON.stringify(o) + '\\n');
  say({ type: 'thread.started', thread_id: '${SID}' });
  say({ type: 'item.started', item: { id: 'r1', type: 'reasoning' } });
  say({ type: 'item.started', item: { id: 'w1', type: 'web_search', query: 'SAC alpha' } });
  say({ type: 'item.completed', item: { id: 'w1', type: 'web_search', query: 'SAC alpha' } });
  say({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: '<<<FIELD_JSON\\n{"ok":true}\\nFIELD_JSON>>>' } });
  say({ type: 'turn.completed', usage: { input_tokens: 400, cached_input_tokens: 100, output_tokens: 50 } });
} else {
  process.stdout.write('plain-answer\\ntokens used\\n777\\n');
}
`);
  t.after(box.cleanup);

  // 1) Without onStep: no --json
  const noStep = await planner.run('codex', '问题', { env: box.env, mode: 'plan' });
  assert.match(noStep.output, /^plain-answer/);
  assert.deepEqual(noStep.tokens, { total: 777 });

  // 2) mode: 'text' WITH onStep: still no --json
  const textSteps = [];
  await planner.run('codex', '只整理文字', { env: box.env, mode: 'text', onStep: e => textSteps.push(e) });
  assert.deepEqual(textSteps, []);

  // 3) plan mode WITH onStep: --json enabled, live onStep fired, clean output, tokens captured, session hidden in plan mode
  const planSteps = [];
  const planRes = await planner.run('codex', '判断值不值得做', { env: box.env, mode: 'plan', onStep: e => planSteps.push(e) });
  assert.equal(planRes.output, '<<<FIELD_JSON\n{"ok":true}\nFIELD_JSON>>>');
  assert.deepEqual(planRes.tokens, { input: 400, output: 50, cached: 100 });
  assert.equal(planRes.session, null, 'non-write mode never returns session');
  assert.deepEqual(planSteps, [
    { kind: 'think' },
    { kind: 'tool', name: 'WebSearch', input: { query: 'SAC alpha' } },
    { kind: 'text' },
  ]);

  // 4) write mode with resume + onStep: --json placed right after exec and before resume <SID> -, session captured
  const work = fs.mkdtempSync(path.join(box.dir, 'work-'));
  const writeRes = await planner.run('codex', '继续改', {
    env: box.env, mode: 'write', cwd: work, model: 'gpt-6.2', effort: 'high', resume: SID, onStep: () => {},
  });
  assert.equal(writeRes.session, SID);
  assert.equal(writeRes.resumed, true);

  const calls = fs.readFileSync(box.log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(calls[0].includes('--json'), false, 'without onStep: no --json');
  assert.equal(calls[1].includes('--json'), false, 'mode text: no --json');
  assert.deepEqual(calls[2].slice(0, 2), ['exec', '--json'], 'plan + onStep: --json right after exec');
  assert.deepEqual(calls[3].slice(0, 2), ['exec', '--json'], 'write + resume + onStep: --json right after exec');
  assert.deepEqual(calls[3].slice(-3), ['resume', SID, '-'], 'resume <SID> - remains at the tail');
  assert.ok(calls[3].indexOf('--json') < calls[3].indexOf('resume'));
});

test('older Codex CLI rejecting --json automatically retries once without --json and caches the binary', { skip: !unix }, async t => {
  const box = makeEnv(`#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(argv) + '\\n');
fs.readFileSync(0, 'utf8');
if (argv.includes('--json')) {
  process.stderr.write("error: unexpected argument '--json' found\\n");
  process.exit(2);
}
process.stderr.write('OpenAI Codex v0.1\\nsession id: ${SID}\\n');
process.stdout.write('老版本回答\\ntokens used\\n1,234\\n');
`);
  t.after(box.cleanup);

  const work = fs.mkdtempSync(path.join(box.dir, 'work-'));
  let executed = 0;
  const first = await planner.run('codex', '写代码', {
    env: box.env, mode: 'write', cwd: work, onStep: () => {}, onExecuted: () => { executed++; },
  });
  assert.match(first.output, /老版本回答/);
  assert.deepEqual(first.tokens, { total: 1234 });
  assert.equal(first.session, SID);
  assert.equal(executed, 1, 'onExecuted fires once even after internal --json fallback retry');

  // Second run on the same binary must remember it rejects --json and skip straight to plain exec
  const second = await planner.run('codex', '再来一次', { env: box.env, mode: 'plan', onStep: () => {} });
  assert.match(second.output, /老版本回答/);

  const calls = fs.readFileSync(box.log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.equal(calls.length, 3, '1st call tries --json then retries; 2nd call skips --json directly');
  assert.equal(calls[0].includes('--json'), true);
  assert.equal(calls[1].includes('--json'), false);
  assert.equal(calls[2].includes('--json'), false);
});

test('plain-text Codex stub ignoring --json preserves output and falls back to codexTokens and codexSession', { skip: !unix }, async t => {
  const box = makeEnv(`#!/bin/sh
cat > /dev/null
echo "session id: ${SID}" >&2
echo "<<<REVIEW_JSON"
echo '{"verdict":"ok","type":"review"}'
echo "REVIEW_JSON>>>"
echo "tokens used"
echo "9,876"
`);
  t.after(box.cleanup);

  const work = fs.mkdtempSync(path.join(box.dir, 'work-'));
  const res = await planner.run('codex', '检查', { env: box.env, mode: 'write', cwd: work, onStep: () => {} });
  assert.match(res.output, /<<<REVIEW_JSON[\s\S]*"verdict":"ok"[\s\S]*REVIEW_JSON>>>/);
  assert.deepEqual(res.tokens, { total: 9876 });
  assert.equal(res.session, SID);
});

test('Codex --json turn.failed surfaces real error reason and triggers model fallback when model_not_found', { skip: !unix }, async t => {
  const box = makeEnv(`#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(argv) + '\\n');
fs.readFileSync(0, 'utf8');
const say = o => process.stdout.write(JSON.stringify(o) + '\\n');
if (argv.includes('bad-model')) {
  say({ type: 'turn.started' });
  say({ type: 'turn.failed', error: { message: "The 'bad-model' model is not supported (model_not_found)" } });
  process.exit(0);
}
say({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: 'fallback ok' } });
say({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } });
`);
  t.after(box.cleanup);

  const res = await planner.run('codex', '问一下', { env: box.env, mode: 'plan', model: 'bad-model', onStep: () => {} });
  assert.equal(res.output, 'fallback ok');
  assert.deepEqual(res.modelFallback, { provider: 'codex', from: 'bad-model' });
});

test('doing.watchRun turns Codex --json onStep events into Chinese status lines without leaking local paths', async () => {
  const seen = [];
  await doing.track(x => seen.push(x.words), async () => {
    doing.say('判断值不值得做');
    const w = doing.watchRun('codex');
    const s = planner.codexStream(e => w.step(e));
    s.push(JSON.stringify({ type: 'item.started', item: { id: 'w1', type: 'web_search', query: 'wet floor braking' } }) + '\n');
    // Once structured step() events arrive, noisy stderr lines must not override them
    w.progress('Running: cat /Users/alice/.ssh/id_rsa\n');
    await new Promise(r => setTimeout(r, doing.GAP + 20));
    s.push(JSON.stringify({ type: 'item.completed', item: { id: 'f1', type: 'file_change', changes: [{ path: '/Users/alice/secret/src/planner.js' }] } }) + '\n');
    await new Promise(r => setTimeout(r, doing.GAP + 20));
    s.push(JSON.stringify({ type: 'item.started', item: { id: 'r1', type: 'reasoning' } }) + '\n');
    await new Promise(r => setTimeout(r, doing.GAP + 20));
    s.end();
  });
  assert.ok(seen.includes('正在查资料：wet floor braking'), 'seen: ' + JSON.stringify(seen));
  assert.ok(seen.includes('正在改文件：planner.js'), 'seen: ' + JSON.stringify(seen));
  assert.ok(!seen.some(x => /alice|secret|id_rsa/.test(x)), 'never leaks private paths');
  assert.ok(!seen.includes('正在运行一条命令'), 'progress() does not clobber structured step() events');
  assert.equal(seen.at(-1), '判断值不值得做', 'reasoning returns to stage label');
});

test('review and search modes wire --json right after exec, and tools-only runs reject with noReport in plan but succeed in write', { skip: !unix }, async t => {
  const box = makeEnv(`#!/usr/bin/env node
const fs = require('fs');
const argv = process.argv.slice(2);
fs.appendFileSync(process.env.TEST_LOG, JSON.stringify(argv) + '\\n');
const q = fs.readFileSync(0, 'utf8');
const say = o => process.stdout.write(JSON.stringify(o) + '\\n');
say({ type: 'thread.started', thread_id: '${SID}' });
say({ type: 'item.started', item: { id: 'w1', type: 'web_search', query: 'robot braking' } });
say({ type: 'item.completed', item: { id: 'w1', type: 'web_search', query: 'robot braking' } });
if (!q.includes('NO_ANSWER')) {
  say({ type: 'item.completed', item: { id: 'a1', type: 'agent_message', text: '第一段' } });
  say({ type: 'item.completed', item: { id: 'a2', type: 'agent_message', text: '第二段' } });
}
say({ type: 'turn.completed', usage: { input_tokens: 100, output_tokens: 20 } });
`);
  t.after(box.cleanup);

  const work = fs.mkdtempSync(path.join(box.dir, 'work-'));
  const reviewSteps = [];
  const rev = await planner.run('codex', '独立复核', { env: box.env, mode: 'review', cwd: work, onStep: e => reviewSteps.push(e) });
  assert.equal(rev.output, '第一段\n第二段');
  assert.equal(rev.session, null);
  assert.equal(reviewSteps[0].name, 'WebSearch');

  const searchRes = await planner.run('codex', '联网检索', { env: box.env, mode: 'search', onStep: () => {} });
  assert.equal(searchRes.output, '第一段\n第二段');

  const emptyPlan = await planner.run('codex', 'NO_ANSWER', { env: box.env, mode: 'plan', onStep: () => {} }).catch(e => e);
  assert.ok(emptyPlan instanceof planner.PlannerError);
  assert.equal(emptyPlan.noReport, true);

  const quietWrite = await planner.run('codex', 'NO_ANSWER', { env: box.env, mode: 'write', cwd: work, onStep: () => {} });
  assert.equal(quietWrite.output, '');
  assert.equal(quietWrite.session, SID);

  const calls = fs.readFileSync(box.log, 'utf8').trim().split('\n').map(l => JSON.parse(l));
  assert.deepEqual(calls[0].slice(0, 2), ['exec', '--json']);
  assert.deepEqual(calls[1].slice(0, 2), ['exec', '--json']);
  assert.ok(calls[1].includes('web_search="live"'));
});

test('chat mode (onText + onStep in plan mode) still uses codex app-server instead of exec --json', { skip: !unix }, async t => {
  const box = makeEnv(`#!/usr/bin/env node
const fs = require('fs');
fs.appendFileSync(process.env.TEST_LOG, process.argv[2] + '\\n');
const say = m => process.stdout.write(JSON.stringify(m) + '\\n');
require('readline').createInterface({ input: process.stdin }).on('line', l => {
  const m = JSON.parse(l);
  if (m.method === 'initialize') say({ id: m.id, result: {} });
  if (m.method === 'thread/start') say({ id: m.id, result: { thread: { id: 't1' } } });
  if (m.method === 'turn/start') {
    say({ id: m.id, result: {} });
    say({ method: 'item/started', params: { threadId: 't1', item: { type: 'reasoning' } } });
    say({ method: 'item/agentMessage/delta', params: { threadId: 't1', delta: '实时回复' } });
    say({ method: 'item/completed', params: { threadId: 't1', item: { type: 'agentMessage', text: '实时回复' } } });
    say({ method: 'turn/completed', params: { threadId: 't1', turn: { status: 'completed' } } });
  }
});
`);
  t.after(box.cleanup);

  const heard = [], steps = [];
  const res = await planner.run('codex', '聊天', { env: box.env, mode: 'plan', onText: d => heard.push(d), onStep: e => steps.push(e) });
  assert.equal(res.output, '实时回复');
  assert.deepEqual(heard, ['实时回复']);
  assert.deepEqual(steps, [{ kind: 'think' }]);
  assert.deepEqual(fs.readFileSync(box.log, 'utf8').trim().split('\n'), ['app-server']);
});

test('the output of the commands Codex ran does not count as its answer: a long run is not cut off at 2 MB', { skip: !unix }, async t => {
  const box = makeEnv(`#!/usr/bin/env node
process.stdin.resume();
process.stdin.on('end', () => {
  const out = 'x'.repeat(300000);
  for (let i = 0; i < 10; i++) console.log(JSON.stringify({ type: 'item.completed', item: { id: 'c' + i, type: 'command_execution', command: 'cat big', aggregated_output: out } }));
  console.log(JSON.stringify({ type: 'item.completed', item: { id: 'm', type: 'agent_message', text: '改好了' } }));
  console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 10, output_tokens: 5 } }));
});
`);
  t.after(box.cleanup);
  const res = await planner.run('codex', '检查', { env: box.env, mode: 'plan', onStep: () => {} });
  assert.equal(res.output.trim(), '改好了');
});

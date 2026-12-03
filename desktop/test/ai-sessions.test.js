'use strict';
// 同一条需求接着用同一个 AI 会话: the writer's session is kept per module (ai-sessions.js) and the next writing round of the same AI in the
// same folder goes on in it with the ledger's shorter prompt (worker.js); anything else starts afresh. No program is run here.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { AiSessions, MAX_AGE_MS } = require('../src/ai-sessions');
const { Worker } = require('../src/worker');
const { PlannerError } = require('../src/planner');

const SID = '0199a213-81c0-7800-8aa1-bbab2a035a53';
const SID2 = '0199a213-81c0-7800-8aa1-bbab2a035a54';

test('a session is kept per request and module, for the same AI in the same folder, and only for a while', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sessions-'));
  try {
    let now = 1000;
    const file = path.join(dir, 'ai-sessions.json');
    const a = new AiSessions(file, { now: () => now });
    a.remember('r1', 0, { provider: 'claude', cwd: '/lanes/0', id: SID });
    a.remember('r1', 1, { provider: 'claude', cwd: '/lanes/1', id: 'not a session id' });   // refused
    const b = new AiSessions(file, { now: () => now });   // kept between runs of the app
    assert.equal(b.find('r1', 0, { provider: 'claude', cwd: '/lanes/0' }), SID);
    assert.equal(b.find('r1', 0, { provider: 'codex', cwd: '/lanes/0' }), null, 'another AI starts afresh');
    assert.equal(b.find('r1', 0, { provider: 'claude', cwd: '/elsewhere' }), null, 'another folder starts afresh');
    assert.equal(b.find('r1', 1, { provider: 'claude', cwd: '/lanes/1' }), null);
    assert.equal(b.find('r2', 0, { provider: 'claude', cwd: '/lanes/0' }), null);
    now += MAX_AGE_MS + 1;
    assert.equal(b.find('r1', 0, { provider: 'claude', cwd: '/lanes/0' }), null, 'too old');
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), {}, 'and forgotten');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// One writing step run through Worker.perform with a stand-in work copy and backend.
function harness({ run }) {
  const calls = [], runs = [];
  const sessions = new AiSessions(null);
  const worker = new Worker({
    call: async (method, params) => { calls.push({ method, params }); return { outcome: 'ok' }; },
    run: async (id, prompt, options) => { runs.push({ id, prompt, resume: options.resume || null }); return run(runs.length, options); },
    workRoot: '/tmp/unused', secretOf: () => null, retryDelayMs: 0,
    layeredContextFor: () => '\n\n（整个项目的背景资料）',
  });
  worker.sessions = sessions;
  const ws = {
    lane: async m => '/lanes/' + m, laneRefresh: async () => false, shareDeps: async () => {}, laneHead: async () => 'a'.repeat(40),
    placeReuse: () => {}, laneCommit: async () => 'b'.repeat(40), changesBetween: async () => ({ files: [] }),
    laneReset: async () => { ws.resets++; }, resets: 0,
  };
  const step = (n, more = {}) => ({ action: 'write', step: n, module: 0, name: '记账', round: n, provider: 'claude', model: null,
    prompt: '完整的提示词：做一个记账小工具', followup: '接着上一轮的会话：只改这些问题', ...more });
  const perform = async s => {
    const active = { request: 'r1', folder: '/project', controller: new AbortController(), approvals: new AbortController(),
      steps: new Map([[s.step, {}]]) };
    await worker.perform(ws, active, s);
  };
  return { calls, runs, sessions, ws, step, perform };
}

test('the next round of the same writer goes on in its session with the shorter prompt; a checker or another AI never does', async () => {
  const h = harness({ run: () => ({ tail: '好了', session: SID }) });
  await h.perform(h.step(1));
  assert.equal(h.runs[0].resume, null, 'the first round starts afresh');
  assert.match(h.runs[0].prompt, /完整的提示词/);
  assert.match(h.runs[0].prompt, /整个项目的背景资料/);
  await h.perform(h.step(2));
  assert.equal(h.runs[1].resume, SID);
  assert.match(h.runs[1].prompt, /^接着上一轮的会话/);
  assert.doesNotMatch(h.runs[1].prompt, /完整的提示词|整个项目的背景资料/, 'what the session already has is not sent again');
  await h.perform(h.step(3, { provider: 'codex' }));
  assert.equal(h.runs[2].resume, null, 'another AI took it over');
  await h.perform(h.step(4, { followup: undefined }));
  assert.equal(h.runs[3].resume, null, 'the ledger offered no shorter prompt (a takeover)');
});

test('a failed round forgets the session; a session the program no longer has is started afresh with the whole prompt', async () => {
  let fail = null;
  const h = harness({ run: () => { if (fail) { const e = fail; fail = null; throw e; } return { tail: '好了', session: SID2 }; } });
  h.sessions.remember('r1', 0, { provider: 'claude', cwd: '/lanes/0', id: SID });
  fail = Object.assign(new PlannerError('Claude 找不到上一轮的会话'), { resumeMissing: true });
  await h.perform(h.step(2));
  assert.deepEqual(h.runs.map(r => r.resume), [SID, null]);
  assert.match(h.runs[1].prompt, /完整的提示词/);
  assert.equal(h.sessions.find('r1', 0, { provider: 'claude', cwd: '/lanes/0' }), SID2, 'the new session is kept');
  assert.equal(h.calls.at(-1).params.outcome, 'ok');
  fail = new PlannerError('Claude 的额度用完了');
  await h.perform(h.step(3));
  assert.equal(h.runs[2].resume, SID2);
  assert.equal(h.calls.at(-1).params.outcome, 'failed');
  assert.equal(h.sessions.find('r1', 0, { provider: 'claude', cwd: '/lanes/0' }), null, 'its half-done changes were thrown away');
});

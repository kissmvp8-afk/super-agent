'use strict';
// Gaps found by the all-AI simulation of 2026-12-01 (test/floors-e2e.js with FLOORS_E2E_ALL_AI=1): replies the person waits for are
// handed on when their AI cannot answer, and a model swap keeps the model family before the thinking level.
const test = require('node:test');
const assert = require('node:assert/strict');
const { replyWithRelay, isProgramFault, workPool } = require('../src/provider-relay');
const { choose } = require('../src/model-catalog');

test('a reply the person waits for goes to the next AI when the first is rate-limited or answers nothing usable', async () => {
  const asked = [];
  const next = failed => ({ provider: failed === 'antigravity' ? 'claude' : 'codex', model: null });
  const limited = await replyWithRelay({ provider: 'antigravity' }, next, async j => {
    asked.push(j.provider);
    if (j.provider === 'antigravity') throw new Error('Error: 429 rate limit reached');
    return { reply: '好的' };
  });
  assert.deepEqual(asked, ['antigravity', 'claude']);
  assert.equal(limited.job.provider, 'claude');
  assert.equal(limited.from.provider, 'antigravity');
  assert.match(limited.from.why, /429/);
  // an answer that could not be read counts the same way
  const unread = await replyWithRelay({ provider: 'antigravity' }, next, async j => (j.provider === 'antigravity' ? null : { reply: '在' }));
  assert.equal(unread.job.provider, 'claude');
  // the first one answering: nobody else is asked
  asked.length = 0;
  const first = await replyWithRelay({ provider: 'claude' }, next, async j => { asked.push(j.provider); return { reply: '在' }; });
  assert.deepEqual(asked, ['claude']);
  assert.equal(first.from, null);
  // nobody else to ask, or the stand-in fails too: null, so the caller keeps its own plain fallback
  assert.equal(await replyWithRelay({ provider: 'claude' }, () => null, async () => { throw new Error('额度用完了'); }), null);
  assert.equal(await replyWithRelay({ provider: 'antigravity' }, next, async () => { throw new Error('429'); }), null);
  // a stop or a budget question is never handed on
  await assert.rejects(replyWithRelay({ provider: 'claude' }, next, async () => { throw Object.assign(new Error('已取消'), { aborted: true }); }), /已取消/);
  await assert.rejects(replyWithRelay({ provider: 'deepseek' }, next, async () => { throw new Error('这次会超出预算，等你批准'); }), /预算/);
});

test('a missing thinking level keeps the model family: Hydrogen High never becomes the paid Neon High', () => {
  const agy = ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-medium', 'gemini-4-neon-high', 'gemini-4-neon-xhigh'];
  assert.deepEqual(choose('antigravity', 'gemini-4-hydrogen-high', agy), { model: 'gemini-4-hydrogen-medium', changed: true });
  assert.deepEqual(choose('antigravity', 'gemini-4-hydrogen-high', ['gemini-4-hydrogen', 'gemini-4-neon-high']), { model: 'gemini-4-hydrogen', changed: true });
  assert.deepEqual(choose('antigravity', 'gemini-4-hydrogen-low', ['gemini-4-hydrogen', 'gemini-4-neon-high']), { model: 'gemini-4-hydrogen', changed: true });
  // no model of that family at all: as before, the same level of the closest one (a free plan without Neon writes with Hydrogen)
  assert.deepEqual(choose('antigravity', 'gemini-4-neon-high', ['gemini-4-hydrogen-low', 'gemini-4-hydrogen-high']), { model: 'gemini-4-hydrogen-high', changed: true });
  assert.deepEqual(choose('antigravity', 'gemini-4-neon-xhigh', ['gemini-4-neon-high', 'gemini-4-neon-low']), { model: 'gemini-4-neon-high', changed: true });
  assert.deepEqual(choose('antigravity', 'gemini-4-neon-high', agy), { model: 'gemini-4-neon-high', changed: false });
  assert.deepEqual(choose('codex', 'gpt-6.2-astra', ['gpt-6-astra', 'gpt-6.2']), { model: 'gpt-6-astra', changed: true });
  // a newer Hydrogen is still Hydrogen, whatever its version number
  assert.deepEqual(choose('antigravity', 'gemini-4-hydrogen-high', ['gemini-4.5-hydrogen-medium', 'gemini-4-neon-high']), { model: 'gemini-4.5-hydrogen-medium', changed: true });
  assert.deepEqual(choose('antigravity', 'gemini-4-hydrogen-high', ['gemini-4-hydrogen-high-preview', 'gemini-4.5-hydrogen-high', 'gemini-4-hydrogen-low']), { model: 'gemini-4.5-hydrogen-high', changed: true });
  // only paid Neon listed: a free Hydrogen request is never turned into Neon; the preset is kept and the run hands on if refused
  assert.deepEqual(choose('antigravity', 'gemini-4-hydrogen-high', ['gemini-4-neon-high', 'gemini-4-neon-xhigh']), { model: 'gemini-4-hydrogen-high', changed: false, missing: true });
  assert.deepEqual(choose('antigravity', 'gemini-4-hydrogen', ['gemini-4-neon-high']), { model: 'gemini-4-hydrogen', changed: false, missing: true });
});

test('only a fault of the shared program rests the other AIs on it, never a file the task itself was missing', () => {
  for (const program of ['Error: File not found: request.md', 'Error: File not found: .super-agent-task.md', 'Error: Cannot find module \'opencode-ai\'',
    'opencode: command not found', 'Error: spawn opencode ENOENT', 'error: unknown option \'--mode\'', '没有找到 OpenCode 的程序'])
    assert.equal(isProgramFault(program), true, program);
  for (const task of ['Error: File not found: checkpoints/best.pt', "ENOENT: no such file or directory, open 'weights/actor.pt'",
    'Error: model not found: deepseek/deepseek-flash', 'Error: 429 rate limit reached', 'Error: DEEPSEEK_API_KEY missing'])
    assert.equal(isProgramFault(task), false, task);
});

test('an AI resting after two failures is not spare: with Codex resting, Gemini at 5% still checks the writing', () => {
  const all = ['claude', 'codex', 'antigravity'].map((id) => ({ id }));
  const low = new Set(['antigravity']);
  const resting = new Set(['codex']);
  const pool = workPool(all, { nearlyOut: (id) => low.has(id), coolingDown: (id) => resting.has(id) });
  assert.equal(pool.healthy, 1);
  assert.deepEqual(pool.agents.map((a) => a.id), ['claude', 'codex', 'antigravity']);
  // both others working: the nearly-out one is still spared
  resting.clear();
  assert.deepEqual(workPool(all, { nearlyOut: (id) => low.has(id), coolingDown: (id) => resting.has(id) }).agents.map((a) => a.id), ['claude', 'codex']);
});

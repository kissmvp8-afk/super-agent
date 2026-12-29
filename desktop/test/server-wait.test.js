'use strict';
// A module step that waits for a server (worker.js + server-tools.js): what it had written is recorded before it is put down, and when the
// app was closed meanwhile, the step goes on from there and still reports everything it changed, first half included.
const test = require('node:test');
const assert = require('node:assert/strict');
const { Worker } = require('../src/worker');
const { ServerTools } = require('../src/server-tools');
const { floorSteps } = require('../src/floor-steps');

const [START, HALF, DONE] = ['a', 'b', 'c'].map(c => c.repeat(40));
function harness(run) {
  const calls = [], commits = [], kept = new Map();
  let head = START, refreshes = 0;
  const ranges = [];
  const worker = new Worker({ call: async (method, params) => { calls.push({ method, params }); return { outcome: 'ok' }; }, run: (id, prompt, options) => run(options), workRoot: '/tmp/unused', secretOf: () => null, retryDelayMs: 0,
    serverHolds: { held: o => kept.get(o.serverPart) || null, hold: (o, commit) => (commit ? kept.set(o.serverPart, commit) : kept.delete(o.serverPart)) } });
  const ws = { lane: async m => '/lanes/' + m, snapshot: async () => null, laneRefresh: async () => { refreshes++; return false; }, shareDeps: async () => {}, laneHead: async () => head, placeReuse: () => {},
    laneCommit: async (m, words) => { commits.push(words); head = /等服务器/.test(words) ? HALF : DONE; return head; }, changesBetween: async (a, b) => { ranges.push([a, b]); return { files: [] }; }, laneReset: async () => {} };
  const active = { request: 'r1', folder: '/project', controller: new AbortController(), approvals: new AbortController(), steps: new Map([[1, {}]]) };
  const step = { action: 'write', step: 1, module: 0, name: '训练', round: 1, provider: 'claude', model: null, prompt: '写' };
  return { perform: (over = {}) => worker.perform(ws, active, { ...step, ...over }), active, calls, commits, kept, ranges, refreshes: () => refreshes };
}

test('put down, closed, taken up again: one round with all its changes', async () => {
  let first = true;
  const h = harness(async options => {
    if (first) {
      first = false;
      await options.onServerWait();
      options.onServerState({ machine: '实验室', name: '训练', since: 1, queued: false });
      assert.equal(h.active.steps.get(1).waiting.name, '训练');
      options.onServerState(null);
      assert.equal(h.active.steps.get(1).waiting, undefined);
      throw Object.assign(new Error('已停下'), { aborted: true });
    }
    return { tail: '好了' };
  });
  await h.perform();
  assert.equal(h.calls.at(-1).params.outcome, 'stopped');
  assert.equal(h.kept.get('module:0:write'), START);
  await h.perform();
  assert.equal(h.calls.at(-1).params.outcome, 'ok');
  assert.deepEqual(h.ranges.at(-1), [START, DONE]);
  assert.equal(h.refreshes(), 1, 'nothing of other modules is mixed into the half-done round');
  assert.equal(h.kept.size, 0);
});

test('each module, and each expert on it, has server tasks of its own', async () => {
  const seen = [];
  const h = harness(async options => { seen.push(ServerTools.prototype.scopeOf.call(null, options)); return { tail: '好了' }; });
  for (const over of [{}, { action: 'review' }, { action: 'review', role: '安全专家' }, { action: 'review', role: '性能专家' }]) {
    for (const module of [0, 1]) await h.perform({ ...over, module, provider: over.action === 'review' ? 'codex' : 'claude' });
  }
  assert.equal(seen.length, 8);
  assert.equal(new Set(seen).size, 8);
});

test('the step says it waits on a server', () => {
  const v = { stage: 'working', modules: [{ index: 0, name: '训练', state: 'writing' }] };
  const line = waiting => floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '训练', view: v, running: true, workerSteps: [{ module: 0, kind: 'write', provider: 'claude', waiting }] }] }).steps.find(s => s.part === 'module:0').progressLabel;
  assert.equal(line({ name: 'x', queued: false }), '服务器在跑');
  assert.equal(line({ name: 'x', queued: true }), '服务器排队');
  assert.equal(line({ ask: true }), '等你回答');
});

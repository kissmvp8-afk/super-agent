'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Research, rentalQuote } = require('../src/research');
const { Documents } = require('../src/documents');
const { FloorStore } = require('../src/floors');
const { register } = require('../src/floor-actions');

function temporary(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('retrying a pending publication delivers the saved handoff once with its original completion record', async t => {
  const dir = temporary(t), records = [], notices = [];
  const wait = Promise.withResolvers();
  const engine = new Research({ dir, finished: async (id, pkg) => {
    records.push(pkg);
    await wait.promise;
  }, onEvent: kind => notices.push(kind) });
  const s = engine.create('r', dir, '原目标');
  const handoff = { template: 'research', goal: '已复核的交接包', thresholds: [], best: null, deadEnds: [], rounds: 1 };
  Object.assign(s, { status: 'done', doneAt: 100, publicationPending: true, handoff,
    log: [{ at: 100, who: 'app', text: '这一层做完了：全部指标达标' }] });
  engine.save(s);
  const one = engine.end('r'), two = engine.end('r');
  wait.resolve();
  await Promise.all([one, two]);
  await engine.end('r');
  const saved = engine.get('r');
  assert.deepEqual(records, [handoff]);
  assert.equal(saved.doneAt, 100);
  assert.deepEqual(saved.log, s.log);
  assert.equal(saved.publicationPending, undefined);
  assert.equal(notices.filter(n => n === 'research:done').length, 1);
});

test('a saved decision survives restart, a stopped one stays stopped, and a changed rental quote still needs consent', async t => {
  const dir = temporary(t);
  const machine = { id: 'gpu', name: '测试机器', paid: true, price: 1, maxHours: 2 };
  const machineStore = { get: () => machine };
  let launches = 0;
  const make = () => new Research({ dir, machineStore,
    machines: { claim: () => true, release() {}, start: () => { launches++; } } });
  const original = make();
  for (const id of ['chosen', 'stopped']) {
    const s = original.create(id, dir, id);
    Object.assign(s, { confirmed: true, autoRounds: 0, roadmap: { thresholds: [] }, status: 'waiting', ask: { kind: 'choose' },
      rounds: [{ n: 2, step: 'decided', conclusion: { options: [{ title: '复测', what: '核对基线' }] } }] });
    original.save(s);
    original.choose(id, 0);
  }
  original.stop('stopped');
  const paid = original.create('paid', dir, '租机');
  Object.assign(paid, { confirmed: true, machine: 'gpu', status: 'waiting', ask: { kind: 'paid' },
    roadmap: { train: 'train', eval: 'eval', thresholds: [] }, rounds: [{ n: 0, step: 'run', change: { commit: 'abc' } }] });
  original.save(paid);
  original.approveRun('paid', rentalQuote(paid, machine).version);
  machine.price = 2;

  const next = make(), changed = [], options = { projectAvailable: true };
  next._change = async s => {
    assert.equal(next.get(s.request).resumeAfterDecision, undefined);
    changed.push(s.request);
    throw Error('测试停在新一轮');
  };
  next._workspace = async () => ({ base: () => ({ commit: 'base' }), changesBetween: async () => ({ files: [] }) });
  for (const id of ['chosen', 'stopped', 'paid']) await next.restore(dir, id, options);
  assert.deepEqual(changed, ['chosen']);
  assert.equal(next.get('chosen').rounds.at(-1).n, 3);
  assert.equal(next.get('stopped').rounds.at(-1).n, 2);
  assert.equal(next.get('paid').ask.kind, 'paid');
  assert.equal(next.get('paid').rounds[0].approvedRun, null);
  assert.equal(launches, 0);
});

test('startup restores only the current floor and one damaged paper cannot prevent the next request from resuming', async t => {
  const dir = temporary(t), folder = path.join(dir, 'project');
  fs.mkdirSync(folder);
  const floors = new FloorStore(path.join(dir, 'floors.json'));
  const [lab, writing, build] = floors.add(folder, [{ template: 'research' }, { template: 'writing' }, { template: 'build' }]);
  const research = new Research({ dir: path.join(dir, 'research') });
  for (const [id, step, status, level] of [
    ['running-job', 'run', 'running', lab], ['interrupted-ai', 'change', 'running', lab],
    ['unapproved', 'run', 'waiting', lab], ['moved', 'run', 'running', build],
  ]) {
    floors.assign(folder, level, id);
    const state = research.create(id, folder, id);
    state.status = status;
    state.rounds = [{ n: 0, step, ...(status === 'running' && step === 'run' ? { run: { job: { token: id } } } : {}) }];
    research.save(state);
  }
  const docs = new Documents({ dir: path.join(dir, 'documents'), changed() {} });
  floors.assign(folder, writing, 'broken');
  floors.assign(folder, writing, 'saved');
  docs.save({ request: 'saved', template: 'writing', folder, status: 'running' });
  fs.writeFileSync(docs.file('broken'), '{"unfinished"');
  const started = [], notifications = [];
  t.mock.method(Research.prototype, 'start', async id => started.push('research/' + id));
  t.mock.method(Documents.prototype, 'start', async id => started.push('writing/' + id));
  register({ dataDir: dir, projectInfo: () => ({ folder }), handle() {}, settings: { roles: {}, projects: [], notesVault: () => null },
    notify: (...args) => notifications.push(args), send() {}, agents: () => [] });
  await new Promise(resolve => setImmediate(resolve));
  assert.deepEqual(started.sort(), ['research/running-job', 'writing/saved']);
  assert.equal(research.get('interrupted-ai').status, 'stopped');
  assert.equal(research.get('unapproved').status, 'waiting');
  assert.equal(notifications.length, 1);
});

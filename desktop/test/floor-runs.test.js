'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Research } = require('../src/research');
const { experimentCard, answerExperiment } = require('../src/neighborhood');
const { register } = require('../src/floor-actions');
const { Documents } = require('../src/documents');

const tick = () => new Promise(resolve => setImmediate(resolve));

test('concurrent wakeups share one new pass, check eligibility after settling, and a stop cancels queued work', async () => {
  const docs = new Documents({});
  const runs = [];
  docs.advance = async () => {
    const wait = Promise.withResolvers();
    runs.push(wait);
    await wait.promise;
  };
  const first = docs.start('paper');
  assert.equal(first, docs.start('paper'));
  await tick();
  let eligible = false;
  const next = docs.resume('paper', () => eligible);
  assert.equal(docs.resume('paper', () => false), next);
  eligible = true;
  runs[0].reject(Error('old drive failed'));
  await assert.rejects(first, /old drive failed/);
  await tick();
  assert.equal(runs.length, 2);
  const cancelled = docs.resume('paper');
  const paused = docs.pause('paper');
  runs[1].resolve();
  await Promise.all([next, cancelled, paused]);
  assert.equal(docs.running(), false);
  assert.equal(runs.length, 2);
  const beforeStart = docs.start('paper');
  await docs.pause('paper');
  await beforeStart;
  assert.equal(runs.length, 2);
});

test('an answer on the phone while the previous research drive is settling starts the chosen round once', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-answer-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const id = 'brakes', opts = [{ title: '复查', what: '改一项配置' }];
  let changes = 0;
  const engine = new Research({
    dir, machineStore: { get: () => null }, onEvent(kind, event) {
      if (kind === 'research:ask' && event.ask.kind === 'choose') {
        const card = experimentCard(engine.get(id));
        answerExperiment(engine, dir, id, card.version, 0);
      }
    },
  });
  const state = engine.create(id, dir, '比较刹车距离');
  Object.assign(state, { confirmed: true, autoRounds: 0, roadmap: { thresholds: [] },
    rounds: [{ n: 0, step: 'decided', conclusion: { options: opts, recommended: 0 } }] });
  engine.save(state);
  engine._change = async () => { changes++; throw Error('测试停在改配置这一步'); };
  await engine.start(id);
  await tick();
  assert.deepEqual(engine.get(id).rounds.map(r => r.n), [0, 1]);
  assert.equal(changes, 1);
});

test('moving a research request waits for its old drive to stop before the new floor owns it', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-move-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'project'), id = 'brakes', handlers = new Map();
  fs.mkdirSync(folder);
  const item = { id, text: '研究刹车' };
  const building = register({
    dataDir: dir, projectInfo: () => ({ folder }), handle: (name, action) => handlers.set(name, action),
    backend: () => ({ request: async method => method === 'request.list' ? [item] : item }),
    settings: { roles: {}, projects: [], notesVault: () => null }, send() {}, notify() {}, agents: () => [],
  });
  const [lab, build] = building.floors.add(folder, [{ template: 'research' }, { template: 'build' }]);
  building.floors.assign(folder, lab, id);
  const stopping = Promise.withResolvers(), release = Promise.withResolvers();
  building.research.advance = async (_, signal) => {
    signal.addEventListener('abort', () => stopping.resolve(), { once: true });
    await release.promise;
  };
  const work = building.research.start(id);
  try {
    const moving = handlers.get('floors:move')(id, build);
    await stopping.promise;
    await tick();
    assert.equal(building.floors.floorOf(folder, id).id, lab);
    release.resolve();
    await moving;
    assert.equal(building.floors.floorOf(folder, id).id, build);
    assert.equal(building.research.running(id), false);
  } finally {
    release.resolve();
    await work;
  }
});

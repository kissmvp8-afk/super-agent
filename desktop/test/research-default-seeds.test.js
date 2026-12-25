'use strict';
// 2026-12-25 用户选「自己的机器默认开」：达标后自动换种子凑满 3 次取平均；租的机器不自动加；脚本不认种子时照样交付，不停下来叫人。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Research, MARKS, independentSeedCount } = require('../src/research');
const { Workspace } = require('../src/workspace');
const { MachineStore, Machines } = require('../src/machine');
const mark = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];

function lab(t, seed, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'default-seeds-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'), "require('fs').writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { brake: 0.4 }" + (seed ? ', seed: ' + seed : '') + ' }));\n');
  const store = new MachineStore(path.join(root, 'machines.json'));
  const own = store.put({ kind: 'local', name: '本机', folder: '' }), rented = store.put({ kind: 'ssh', name: '租的', host: 'me@cloud', folder: '/work', os: 'unix', paid: true, price: 2, maxHours: 1 });
  const engine = new Research({ dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }), workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines: new Machines({ store }), machineStore: store, handsOff: () => 'easy', pollMs: 20,
    runAI: async (_p, _prompt, { activity }) => {
      if (activity.step === 'roadmap') return mark('roadmap', { goal: '刹车', thresholds: [{ key: 'brake', label: '刹车', op: '<=', target: 0.5, unit: 'm' }], train: 'true', eval: 'node eval.js', notes: '', ...extra });
      if (activity.step === 'change') return mark('change', { summary: '评估脚本' });
      if (activity.step === 'review') return mark('review', { verdict: 'ok', problems: [] });
      if (activity.step === 'analyze') return mark('analyze', { conclusion: '达标', recommended: 0, options: [{ title: '再试', what: '调参' }] });
      return mark('critique', { verdict: 'ok', problems: [] });
    } });
  return { engine, project, own, rented };
}
async function finish(t, seed) {
  const { engine, project, own } = lab(t, seed);
  engine.create('q', project, '刹车距离降到 0.5 米以内');
  await engine.start('q');
  engine.confirm('q', { machine: own.id });
  await engine.start('q');
  const state = engine.get('q');
  assert.equal(state.status, 'done', JSON.stringify(state.ask));
  assert.equal(state.rounds.length, 1);
  return state;
}

test('自己的机器：达标后默认凑满 3 个种子再交付', { skip: process.platform === 'win32' }, async t => {
  const state = await finish(t, 'Number(process.env.SUPER_AGENT_SEED || 0)');
  assert.equal(independentSeedCount(state.rounds[0]), 3);
});

test('脚本每次都报同一个种子：试过一次就照常交付，不改代码也不叫人', { skip: process.platform === 'win32' }, async t => {
  const state = await finish(t, '7');
  assert.equal(state.rounds[0].seedReplications, 1);
  assert.equal(state.rounds[0].fixes, 0);
});

test('脚本根本不报种子：不重复跑', { skip: process.platform === 'win32' }, async t => {
  assert.equal((await finish(t, '')).rounds[0].seedReplications, undefined);
});

test('租的机器不自动加；自己关掉、自己指定的都照用户说的', async t => {
  for (const [patch, target, soft] of [[{ paid: true }, undefined, undefined], [{ targetSeeds: 1 }, undefined, undefined], [{ targetSeeds: 2 }, 2, undefined], [{ seeds: [5, 6] }, 2, undefined], [{}, 3, true]]) {
    const { engine, project, own, rented } = lab(t, '');
    engine.create('q', project, '刹车');
    await engine.start('q');
    const { paid, ...rest } = patch;
    engine.confirm('q', { machine: (paid ? rented : own).id, ...rest });
    const rm = engine.get('q').roadmap;
    assert.deepEqual([rm.targetSeeds, rm.softSeeds], [target, soft], JSON.stringify(patch));
  }
});

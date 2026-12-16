'use strict';
// The 12th CartPole run (main d4cb230): the plans not taken in a round lost their F numbers on every rebuild (and a re-check showed one
// plan's number under another's sentence), a split round ran the round's own plan twice, 「和第 0 轮比」 printed the per-seed mean's gain
// under the lowest seed's name, 「2/3 达标」 read as seeds, the whiteboard's counters broke one character a line and disagreed with the
// title above them, and the results table printed 439.68600000000004 and one number under two names.
const test = require('node:test');
const assert = require('node:assert/strict');
const paper = require('../src/paper');
const fork = require('../src/research-fork');
const tree = require('../src/swarm-tree');
const protocol = require('../src/research-protocol');
const Board = require('../src/renderer/board.js');

const T = [{ key: 'zoo_min_return', label: 'Zoo 最低回报', op: '>=', target: 475, unit: '' }];
const verdict = v => [{ key: 'zoo_min_return', value: v, pass: v >= 475 }];
function researchState() {
  return { request: 'q', folder: '/p', goal: 'PPO 在 CartPole-v1 上对比 SB3 默认与 Zoo 超参数', status: 'done',
    roadmap: { goal: 'CartPole', thresholds: T, train: 'python train.py', eval: 'python eval.py' },
    rounds: [
      { n: 0, title: '基线', step: 'decided', verdict: verdict(188.36), data: { metrics: { zoo_min_return: 188.36 } } },
      { n: 3, title: 'n_steps 32 改 128', step: 'decided', verdict: verdict(493.77), passed: true, data: { metrics: { zoo_min_return: 493.77 } },
        fork: { commit: 'a'.repeat(40), children: [
          { id: 'q-r3c0', title: 'n_steps 32 改 128', done: true, chosen: true, passed: true, met: 1, total: 1, verdict: verdict(493.77) },
          { id: 'q-r3c1', title: 'n_epochs 20 改 10', done: true, passed: false, met: 0, total: 1, verdict: verdict(103.07) },
          { id: 'q-r3c2', title: 'n_envs 8 改 4', done: true, passed: false, met: 0, total: 1, verdict: verdict(368.23) },
          { id: 'q-r3c3', title: 'gae_lambda 改成 0.95', done: true, passed: false, met: 0, total: 1, verdict: verdict(301.5) },
        ] } },
    ] };
}
const floors = { room: () => [{ template: 'research', name: 'CartPole', floor: 'r' }], floor: () => ({ requests: ['q'] }) };

test('1. every plan not taken keeps its own F number when the evidence is rebuilt, again and again', () => {
  const state = researchState();
  const first = paper.evidence(floors, '/p', 'w', { get: () => state });
  const alts = data => Object.fromEntries(Object.keys(data.facts).filter(id => data.factInfo[id].scope === '同轮未采用方案')
    .map(id => [data.factInfo[id].alternative, id]));
  const before = alts(first);
  assert.equal(Object.keys(before).length, 3);
  let previous = first;
  for (let i = 0; i < 3; i++) {
    const again = paper.evidence(floors, '/p', 'w', { get: () => state }, { previousEvidence: previous });
    assert.deepEqual(alts(again), before, 'rebuild ' + (i + 1));
    for (const [title, id] of Object.entries(before)) assert.match(again.facts[id], new RegExp('「' + title + '」'));
    previous = again;
  }
  // the same through a saved factMap
  const viaMap = paper.evidence(floors, '/p', 'w', { get: () => state }, { factMap: first.factMap });
  assert.deepEqual(alts(viaMap), before);
});

test('2. a split round leaves out a direction that makes the round\'s own change, and plans that make one change are one plan', () => {
  assert.ok(tree.samePlan({ title: 'Zoo 组 n_steps 改成 128' }, { title: 'n_steps 改成 128' }));
  assert.ok(tree.samePlan({ title: 'n_steps 32 改 128' }, { title: 'n_steps 从 32 改成 128' }));
  assert.ok(!tree.samePlan({ title: 'n_steps 改成 64' }, { title: 'n_steps 改成 128' }));
  assert.ok(!tree.samePlan({ title: 'n_steps 改成 128，n_epochs 改成 10' }, { title: 'n_steps 改成 128' }));
  assert.ok(!tree.samePlan({ title: '降温' }, { title: '升温' }));
  const answer = '<<<TREE_JSON\n' + JSON.stringify({ factors: [
    { name: '采样长度', why: '更新前的样本量', directions: [{ title: 'n_steps 改成 128', what: '每个环境采 128 步再更新' }, { title: 'n_steps 改成 256', what: '更长的采样' }] },
    { name: '更新次数', why: '过拟合当前批次', directions: [{ title: 'n_epochs 改成 10', what: '每批少更新几遍' }] },
  ] }) + '\nTREE_JSON>>>';
  const out = tree.parseFactors(answer, { plan: { title: 'Zoo 组 n_steps 改成 128', what: '把 Zoo 组的 n_steps 从 32 改成 128' } });
  assert.deepEqual(out.factors.flatMap(f => f.directions.map(d => d.title)), ['n_steps 改成 256', 'n_epochs 改成 10']);
  assert.deepEqual(out.merged, ['采样长度 · n_steps 改成 128']);
  // the conclusion's own options: the same change under another title is not tried twice
  const plans = fork.plans({ rounds: [{ conclusion: { options: [{ title: 'n_steps 改成 128', what: '同上' }, { title: 'n_epochs 改成 10', what: '少更新' }] } }] },
    { plan: { title: 'Zoo 组 n_steps 改成 128', what: '改采样长度' } }, 3);
  assert.deepEqual(plans.map(p => p.title), ['Zoo 组 n_steps 改成 128', 'n_epochs 改成 10']);
});

test('3. 「和第 0 轮比」 gives the main metric\'s own change, and names the per-seed mean as such', () => {
  const cmp = protocol.compareAgainstBaseline([437, 300, 500, 450, 431], [498, 499, 410, 500, 499.75]);
  cmp.perSeedOf = 'zoo_return';
  const words = protocol.plainComparison(cmp, '最低种子回报', { own: { before: 188.36, after: 493.77 } }).words;
  assert.match(words, /^最低种子回报比第 0 轮好（188\.4 → 493\.8，约 \+162\.1%）；逐个种子比，平均好约 13\.6%/);
  assert.doesNotMatch(words, /最低种子回报看着/);
  // no per-seed stand-in: as before
  delete cmp.perSeedOf;
  assert.match(protocol.plainComparison(cmp, '平均回报', { own: { before: 1, after: 2 } }).words, /^平均回报看着比第 0 轮好（约 \+13\.6%）/);
});

test('4. a plan not taken counts thresholds, not seeds', () => {
  const metric = { key: 'zoo_min_return', label: 'Zoo 最低回报', unit: '' };
  const kids = researchState().rounds[1].fork.children;
  assert.equal(fork.result({ ...kids[1], met: 2, total: 3 }, metric), 'Zoo 最低回报 103.1 没过，3 项门槛过了 2 项');
  assert.doesNotMatch(fork.summary(kids, metric), /\d\/\d/);
});

test('6. the swarm counter says what its total counts', () => {
  assert.equal(Board.swarmSub({ swarms: 1, swarmLanes: 6, swarmDone: 5 }), '蜂群共分 6 路 · 5 路做完');
  assert.equal(Board.swarmSub({ swarms: 2, swarmLanes: 6, swarmDone: 0 }), '2 个蜂群共分 6 路');
  const floor = { steps: { steps: [{ state: 'done', lane: 1 }, { state: 'done', lane: 2 }, { state: 'doing', lane: 3 }, { state: 'todo' }] } };
  const t = Board.tallyOf([floor]);
  assert.deepEqual([t.swarmLanes, t.swarmDone, t.working], [3, 2, 1]);
});

test('7. the results table rounds its numbers and lists one number written under two names once', () => {
  const exp = { name: 'CartPole', thresholds: [], rounds: [
    { n: 0, metrics: { zoo_mean_return: 437.67, zoo_eval_mean: 437.672, zoo_seeds: 5 } },
    { n: 2, metrics: { zoo_mean_return: 439.69, zoo_eval_mean: 439.68600000000004, zoo_seeds: 5.4 } },
  ] };
  const { md } = paper.tables(exp, s => s, false);
  assert.doesNotMatch(md, /439\.6860000/);
  const rows = md.split('\n').filter(l => /^\| \d/.test(l));
  assert.equal(rows.length, 4, md);   // two rounds × (the mean once, the seed count)
  // close is not the same: 5 and 5.4 stay two numbers
  const two = paper.tables({ name: 'x', thresholds: [], rounds: [{ n: 0, metrics: { a_x: 5, a_y: 5.4 } }] }, s => s, false).md;
  assert.equal(two.split('\n').filter(l => /^\| \d/.test(l)).length, 2);
});

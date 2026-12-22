'use strict';
// 一轮的成绩单（round-card.js）：摆出来的数都来自那一轮自己的记录，比较对象选得对，好坏只听复核的。
const test = require('node:test');
const assert = require('node:assert/strict');
const { cards, dress } = require('../src/round-card');
const { cleanReport } = require('../src/research-report');
const { scaleOf } = require('../src/renderer/round-card');

const th = [{ key: 'dist', label: '刹车距离', op: '<=', target: 0.5, unit: 'm' }];
const round = (n, seeds, extra = {}) => {
  const value = seeds.reduce((a, b) => a + b, 0) / seeds.length;
  return { n, title: 't' + n, plan: { title: 't' + n }, step: 'decided', trace: { commit: 'c' + n }, change: { commit: 'c' + n },
    data: { metrics: { dist: value }, seedRuns: seeds.map((v, seed) => ({ seed, metrics: { dist: v } })) },
    verdict: [{ ...th[0], value, pass: value <= 0.5 }], ...extra };
};
const state = rounds => ({ request: 'r', roadmap: { thresholds: th }, rounds });
const lanes = c => c.metrics[0].lanes.map(l => [l.kind, l.n]);

test('a round stands beside the baseline and the best round before it, each with its own seeds', () => {
  const got = cards(state([round(0, [0.8, 0.9]), round(1, [0.6, 0.62]), round(2, [0.7, 0.7]), round(3, [0.5, 0.54])]), 3);
  assert.deepEqual(lanes(got.get(0)), [['this', 0]]);
  assert.deepEqual(lanes(got.get(1)), [['base', 0], ['this', 1]]);
  assert.deepEqual(lanes(got.get(3)), [['base', 0], ['best', 1], ['this', 3]]);
  assert.deepEqual(got.get(3).metrics[0].lanes[2].dots, [{ seed: 0, value: 0.5 }, { seed: 1, value: 0.54 }]);
  assert.equal(got.get(3).best, true);
  assert.equal(got.get(0).tone, 'first');
});
test('re-runs, repeats and ablations are never the best to beat, and other budgets are not compared', () => {
  const got = cards(state([round(0, [0.8]), round(1, [0.3], { seedOnly: true }), round(2, [0.2], { sameAs: 0 }), round(3, [0.1], { ablationId: 'A1' }), round(4, [0.6])]));
  assert.deepEqual(lanes(got.get(4)), [['base', 0], ['this', 4]]);
  assert.deepEqual([1, 2, 3].map(n => got.get(n).tone), ['rerun', 'rerun', 'ablation']);
  const other = cards(state([round(0, [0.8], { comparison: { scope: 'a' } }), round(1, [0.6], { comparison: { scope: 'b' } })]));
  assert.deepEqual(lanes(other.get(1)), [['this', 1]]);
});
test('whether it is better is only what the review found; without one nothing is claimed', () => {
  const got = cards(state([round(0, [0.8]), round(1, [0.2]), round(2, [0.3], { significance: { tone: 'unsure' } })]));
  assert.equal(got.get(1).tone, 'none');
  assert.equal(got.get(1).word, '');
  assert.equal(got.get(2).tone, 'unsure');
});
test('one value per seed; older code and a single seed draw no spread', () => {
  const r = round(1, [0.6, 0.7], { expertTrials: [{ seed: 0, commit: 'c1', metrics: { dist: 0.8 } }, { seed: 9, commit: 'old', metrics: { dist: 9 } }] });
  assert.deepEqual(cards(state([r])).get(1).metrics[0].lanes[0].dots.map(d => [d.seed, +d.value.toFixed(3)]), [[0, 0.7], [1, 0.7]]);
  assert.deepEqual(cards(state([round(0, [0.6])])).get(0).metrics[0].lanes[0].dots, []);
});
test('what changed is read from the settings the script wrote, against the round this one started from', () => {
  const set = (r, settings) => ({ ...r, data: { ...r.data, settings } });
  const s = state([set(round(0, [0.8]), { lr: { value: 0.1, label: '学习率' }, seed: { value: 1 } }), set(round(1, [0.9]), { lr: { value: 0.5, label: '学习率' } }),
    set(round(2, [0.6], { baseCommit: 'c0' }), { lr: { value: 0.2, label: '学习率' }, clip: { value: 5, unit: 'N' }, seed: { value: 2 } })]);
  const c = cards(s).get(2);
  assert.equal(c.from, 0);
  assert.deepEqual(c.changed.map(x => [x.label, x.from, x.to, x.unit]), [['学习率', 0.1, 0.2, ''], ['clip', null, 5, 'N']]);
  const kept = cleanReport(dress({ request: 'r', round: 2, metric: {}, points: [{ n: 2, value: 1 }], facts: [] }, { ...s, rounds: s.rounds.map(r => (r.n === 2 ? { ...r, significance: { tone: 'better' } } : r)) }));
  assert.equal(kept.tone, 'better');
  assert.equal(kept.changed.length, 2);
  assert.equal(cleanReport({ points: [{ n: 1, value: 1 }], tone: 'x', changed: [{ label: 'a', to: {} }] }).tone, undefined);
});
test('bets carry what the round said of them; a round not judged yet or without its number has no card', () => {
  const r = round(0, [0.8], { method: { design: { hypotheses: [{ id: 'h1', claim: '甲' }, { id: 'h2', claim: '乙' }] } }, conclusion: { text: '好。', outcomes: [{ hypothesis: 'h1', status: 'contradicted', reason: '因为' }] } });
  assert.deepEqual(cards(state([r])).get(0).bets.map(b => b.status), ['contradicted', null]);
  assert.equal(cards(state([round(0, [0.8], { verdict: null }), round(1, [0.8], { verdict: [{ ...th[0], value: null }], data: {} })])).size, 0);
  assert.equal(cards(null).size, 0);
});
test('further right is always better, whichever way the metric goes', () => {
  const low = scaleOf([0.8, 0.4], { op: '<=', target: 0.5 }), high = scaleOf([10, 20], { op: '>=', target: 15 });
  assert.ok(low.x(0.4) > low.goal && low.goal > low.x(0.8));
  assert.ok(high.x(20) > high.goal && high.goal > high.x(10));
  assert.ok(Number.isFinite(scaleOf([0, 0], { op: '>=', target: null }).x(0)));
});

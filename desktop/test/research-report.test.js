'use strict';
// 研究层的汇报卡（research-report.js）：一轮定下来，说一句带数字的话，挂一条主指标的小曲线。
const test = require('node:test');
const assert = require('node:assert/strict');
const { roundReport, cleanReport } = require('../src/research-report.js');

const NOW = 1_800_000_000_000;
const round = (n, value, extra = {}) => ({ n, title: 't' + n, step: 'decided', endedAt: NOW - (10 - n) * 60e3,
  verdict: [{ key: 'dist', value, pass: value <= 0.5 }, { key: 'jerk', value: 1, pass: true }], conclusion: { text: '第 ' + n + ' 轮的结论。还要补个对照。' }, ...extra });
const state = rounds => ({ request: 'r1', roadmap: { thresholds: [{ key: 'dist', label: '刹车距离', unit: 'm', op: '<=', target: 0.5 }] }, rounds });

test('the latest settled round: the number, against the round before and the target, with its curve and facts', () => {
  const said = roundReport(state([round(0, 0.8), round(1, 0.6), round(2, 0.52, { data: { seedRuns: [{}, {}, {}] } })]), NOW);
  assert.equal(said.round, 2);
  assert.equal(said.text, '第 2 轮做完了：刹车距离 0.52 m，比上一轮好 13%，离目标 ≤ 0.5 还差 0.02。第 2 轮的结论。还要补个对照。');
  assert.deepEqual(said.report.points, [0.8, 0.6, 0.52].map((value, n) => ({ n, value, at: NOW - (10 - n) * 60e3 })));
  assert.deepEqual(cleanReport(said.report).points, said.report.points);
  assert.deepEqual(said.report.metric, { label: '刹车距离', unit: 'm', op: '<=', target: 0.5 });
  assert.deepEqual(said.report.facts, ['第 2 轮', '目前最好', '1 / 2 项达标', '3 个种子']);
});

test('a worse round names the best one; reaching the target is said', () => {
  const worse = roundReport(state([round(1, 0.45), round(2, 0.6)]), NOW);
  assert.match(worse.text, /比上一轮差 33%，离目标/);
  assert.equal(worse.report.facts[1], '最好 0.45 m · 第 1 轮');
  assert.match(roundReport(state([round(1, 0.45)]), NOW).text, /^第 1 轮做完了：刹车距离 0.45 m，已达到目标 ≤ 0.5。/);
});

test('nothing to say: an old round (after an upgrade), a round still going, an ablation, no number, no metric', () => {
  assert.equal(roundReport(state([round(1, 0.6, { endedAt: NOW - 7 * 3600e3 })]), NOW), null);
  assert.equal(roundReport(state([round(1, 0.6, { step: 'critique' })]), NOW), null);
  assert.equal(roundReport(state([round(1, 0.6, { ablationId: 'a' })]), NOW), null);
  assert.equal(roundReport(state([round(1, 0.6, { verdict: [] })]), NOW), null);
  assert.equal(roundReport({ request: 'r', roadmap: { thresholds: [] }, rounds: [round(1, 0.6)] }, NOW), null);
});

test('compare-only roadmaps use the metric they compare; what the chat keeps is cleaned', () => {
  const s = { request: 'r', roadmap: { thresholds: [], optimization: { key: 'acc', direction: 'max' } },
    rounds: [{ n: 0, step: 'decided', endedAt: NOW - 1000, data: { metrics: { acc: 0.7 } } }, { n: 1, step: 'decided', endedAt: NOW, comparison: { mean: 0.75 } }] };
  const said = roundReport(s, NOW);
  assert.equal(said.text, '第 1 轮做完了：准确率 0.75，比上一轮好 7%。');
  assert.equal(said.report.metric.op, '>=');
  assert.equal(said.report.metric.target, null);
  assert.equal(cleanReport({ points: [] }), null);
  const kept = cleanReport({ ...said.report, extra: 'x', facts: ['a'.repeat(80)], points: [...said.report.points, { n: 2, value: 'NaN' }] });
  assert.equal(kept.extra, undefined);
  assert.equal(kept.points.length, 2);
  assert.equal(kept.facts[0].length, 40);
});

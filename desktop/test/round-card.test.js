'use strict';
// 一轮的成绩单（round-card.js）：摆出来的数都来自那一轮自己的记录，比较对象选得对，好坏只听复核的。
const test = require('node:test');
const assert = require('node:assert/strict');
const { cards, dress } = require('../src/round-card');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { cleanReport } = require('../src/research-report');
const figures = require('../src/research-figures');
const { FloorStore } = require('../src/floors');
const { LIMITS } = require('../src/room-log');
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
  assert.equal(cleanReport({ points: [{ n: 1, value: 1 }], tone: 'x' }).tone, undefined);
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

// ---- 实测图览：汇报卡带上这一轮的图
const report = n => ({ request: 'r', round: n, metric: {}, points: [{ n, value: 1 }], facts: [] });
const withFigures = (r, list) => ({ ...r, data: { ...r.data, figures: list } });
const bars = { kind: 'bars', title: '刹车距离', unit: 'm', items: [{ label: '基线', value: 0.8 }, { label: '现在', value: 0.5, main: true }] };
const shot = k => 'job1/fig-' + String(k).repeat(16) + '.png';
const images = { kind: 'images', title: '检测对比', items: [1, 2, 3, 4].map(k => ({ label: '图' + k, id: shot(k), before: shot(9) })) };

test('the report carries the drawings of its own round, three at most; a round with none has no such field', () => {
  const s = state([withFigures(round(0, [0.8]), [bars]), withFigures(round(1, [0.6]), [bars, images, bars, bars]), round(2, [0.5])]);
  const got = dress(report(1), s);
  assert.deepEqual(got.figures.map(f => f.kind), ['bars', 'images', 'bars']);
  assert.deepEqual(got.figures[0], bars);
  assert.deepEqual(got.figures[1], { kind: 'images', title: '检测对比', items: [1, 2, 3].map(k => ({ label: '图' + k, id: shot(k) })) });   // names only, never the picture
  assert.equal(dress(report(0), s).figures.length, 1, 'the baseline has its drawings too');
  for (const n of [2, 7]) assert.equal('figures' in dress(report(n), s), false);
});
test('what the chat keeps is checked again: a drawing that is wrong or a picture that is not ours is left out', () => {
  const bad = [null, 7, { kind: 'pie' }, { kind: 'bars', items: 'x' }, { kind: 'images', items: [{ id: '../../secret.png' }, { id: 'data:image/png;base64,AAAA' }, { file: 'a.png' }, null] }, { kind: 'images' }];
  assert.deepEqual(figures.forChat(bad), []);
  assert.deepEqual(figures.forChat([...bad, images]).map(f => f.items.length), [3]);
  for (const raw of [undefined, null, 'x', {}]) assert.deepEqual(figures.forChat(raw), []);
});
test('the biggest drawings come back from the chat record whole, both ends of a replay kept', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'report-figures-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const grid = n => Array.from({ length: n }, (_, i) => Array.from({ length: n }, (_, j) => i * n + j + 0.123456789));
  const ticks = Array.from({ length: 16 }, (_, i) => i);
  const big = figures.read([
    { kind: 'replay', title: '回放', x: { label: '位置', unit: 'm' }, tracks: ['甲', '乙', '丙', '丁'].map(label => ({ label, points: Array.from({ length: 5000 }, (_, i) => [i / 7, i / 3, 1 - i / 3]) })) },
    { kind: 'heat', x: { label: '温度', values: ticks }, y: { label: '用量', values: ticks }, values: grid(16) },
    { kind: 'scatter', x: { label: '用时', better: 'low' }, y: { label: '准', better: 'high' }, points: Array.from({ length: 500 }, (_, i) => ({ x: i, y: i, label: '点' + i })) }]);
  const sent = dress(report(1), state([withFigures(round(1, [0.6]), big)]));
  const store = new FloorStore(path.join(dir, 'floors.json'));
  store.add(dir, [{ template: 'research' }]);
  const [floor] = store.list(dir);
  store.say(dir, floor.id, { role: 'floor', text: '第 1 轮做完了', report: sent });
  const kept = store.floor(dir, floor.id).chat.at(-1).report;
  assert.deepEqual(kept.figures, sent.figures, 'nothing was cut off on the way');
  const ends = list => list[0].tracks.map(x => [x.points[0], x.points.at(-1)]);
  assert.deepEqual(ends(kept.figures), ends(big));
  assert.ok(JSON.stringify(kept).length < LIMITS.json);
  store.say(dir, floor.id, { role: 'floor', text: '第 2 轮做完了', report: report(2) });
  assert.equal('figures' in store.floor(dir, floor.id).chat.at(-1).report, false);
});

'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { paretoRank, diagnoseCurve } = require('../src/core/research-metrics');

const accuracy = { key: 'mAP', direction: 'max' };
const latency = { key: 'latency_ms', direction: 'min' };
const candidate = (id, mAP, latency_ms, params) => ({ id, metrics: { mAP, latency_ms, params } });
const ids = rows => rows.map(r => r.id);

test('单指标兼容最大化和最小化，平分稳定，所有最优解都上前沿', () => {
  const candidates = [candidate('a', 0.7, 9), candidate('b', 0.9, 12), candidate('c', 0.9, 10), candidate('d', 0.8, 11)];
  const before = structuredClone(candidates);
  const ranked = paretoRank(candidates, accuracy);
  assert.deepEqual(ids(ranked), ['b', 'c', 'd', 'a']);
  assert.deepEqual(ids(ranked.filter(r => r.paretoFront)), ['b', 'c']);
  assert.deepEqual(ranked.at(-1).dominatedBy, ['b', 'c', 'd']);
  assert.deepEqual(ids(paretoRank(candidates, [latency])), ['a', 'c', 'd', 'b']);
  assert.deepEqual(candidates, before);
});

test('高 mAP 低延迟支配弱方案，保留权衡和相等向量，列出全部支配者', () => {
  const candidates = [candidate('slow', 0.8, 16), candidate('accurate', 0.95, 12), candidate('fast', 0.9, 8),
    candidate('tie', 0.9, 8), candidate('equalLatency', 0.85, 8)];
  const rows = paretoRank(candidates, [accuracy, latency]);
  assert.deepEqual(ids(rows.filter(r => r.paretoFront)), ['accurate', 'fast', 'tie']);
  assert.deepEqual(rows.find(r => r.id === 'slow').dominatedBy, ['accurate', 'fast', 'tie', 'equalLatency']);
  assert.deepEqual(rows.find(r => r.id === 'equalLatency').dominatedBy, ['fast', 'tie']);
  assert.ok(rows.every(r => r.eligible));
});

test('参数量作为第三个目标可以使轻量方案进入前沿', () => {
  const rows = paretoRank([candidate('tiny', 0.8, 8, 1), candidate('big', 0.95, 7, 8), candidate('old', 0.7, 9, 9)],
    [accuracy, latency, { key: 'params', direction: 'min' }]);
  assert.deepEqual(ids(rows.filter(r => r.paretoFront)), ['tiny', 'big']);
  assert.deepEqual(rows[2].dominatedBy, ['tiny', 'big']);
});

test('所有门槛均须通过，等于边界算通过；不合格的高分方案不能压掉合格方案', () => {
  const spec = { objectives: [accuracy, latency], thresholds: [{ key: 'params', op: '<=', target: 10 }, { key: 'mAP', op: '>=', target: 0.8 }] };
  const rows = paretoRank([candidate('large', 1, 2, 11), candidate('low', 0.79, 7, 1), candidate('pass', 0.8, 12, 10),
    candidate('missingGate', 1, 2), candidate('missingAxis', 1, undefined, 4), candidate('nan', NaN, 3, 1),
    candidate('inf', 1, Infinity, 1), candidate('string', 1, 7, '5')], spec);
  assert.deepEqual(ids(rows.filter(r => r.eligible)), ['pass']);
  assert.equal(rows[0].paretoFront, true);
  assert.ok(rows.slice(1).every(r => !r.paretoFront));
  assert.ok(rows.every(r => !r.dominatedBy.length));
});

test('路线图单目标读取轮次数据，优先使用已判定的种子汇总值', () => {
  const rounds = [{ n: 1, data: { metrics: { mAP: 0.99 } }, verdict: [{ key: 'mAP', value: 0.8 }] },
    { n: 2, data: { metrics: { mAP: 0.9 } } }];
  const rows = paretoRank(rounds, { optimization: accuracy, thresholds: [{ key: 'mAP', op: '>=', target: 0.8 }] });
  assert.equal(rows[0].n, 2);
  assert.deepEqual(rows[1].dominatedBy, [2]);
});

test('拒绝空目标、错误方向和无效门槛，空候选集可比较', () => {
  assert.deepEqual(paretoRank([], accuracy), []);
  for (const spec of [[], { key: 'x', direction: 'down' }, { objectives: [accuracy], thresholds: [{ key: 'mAP', op: '>=', target: NaN }] }])
    assert.throws(() => paretoRank([], spec), TypeError);
});

const curve = (...values) => values.map((value, step) => ({ step, value }));
const losses = (...values) => values.map((loss, step) => ({ step, value: 1, loss }));

test('NaN 或无穷值不等预热，保留最佳有效点和末次异常证据', () => {
  for (const bad of [NaN, Infinity, -Infinity]) {
    const points = curve(0.6, 0.7, bad);
    assert.deepEqual(diagnoseCurve(points), { signal: 'suggest_stop', reason: 'nan_or_inf', bestPoint: points[1], lastPoint: points[2] });
    assert.equal(diagnoseCurve(losses(1, bad)).reason, 'nan_or_inf');
  }
  assert.equal(diagnoseCurve(curve(NaN)).bestPoint, null);
});

test('nanLimit 按异常检查点计数，同一步的两处异常只算一次', () => {
  const points = [{ step: 0, value: NaN, loss: Infinity }, { step: 1, value: 2 }];
  assert.equal(diagnoseCurve(points, { nanLimit: 2 }).signal, 'continue');
  assert.equal(diagnoseCurve([...points, { step: 2, value: NaN }], { nanLimit: 2 }).reason, 'nan_or_inf');
});

test('连续发散优先于平台期；单次尖峰、回落、缺测和不足倍数不算发散', () => {
  const points = losses(2, 1, 1.4, 2);
  assert.deepEqual(diagnoseCurve(points), { signal: 'suggest_stop', reason: 'diverging', bestPoint: points[0], lastPoint: points[3] });
  assert.equal(diagnoseCurve(points, { divergenceRatio: 3 }).reason, 'plateau');
  for (const history of [losses(1, 1, 1, 5), losses(1, 2, 4, 2), losses(1, 2, undefined, 5), losses(1, 1.1, 1.2, 1.3)])
    assert.equal(diagnoseCurve(history).reason, 'plateau');
});

test('连续 patience 次未超过最佳值才警告，严格改善后重新计数', () => {
  const points = curve(3, 2, 2, 2.1, 2);
  const options = { direction: 'min' };
  assert.equal(diagnoseCurve(points.slice(0, 4), options).signal, 'continue');
  assert.deepEqual(diagnoseCurve(points, options), { signal: 'warn_plateau', reason: 'plateau', bestPoint: points[1], lastPoint: points[4] });
  assert.equal(diagnoseCurve(curve(3, 2, 2, 2.1, 2, 1.9), options).reason, 'healthy');
  assert.equal(diagnoseCurve(curve(1, 1, 1), { patience: 2, minPoints: 3 }).signal, 'warn_plateau');
});

test('正常上升、预热和空曲线均继续，诊断不改写输入', () => {
  const points = curve(0.3, 0.4, 0.5, 0.6, 0.7);
  const before = structuredClone(points);
  assert.deepEqual(diagnoseCurve(points), { signal: 'continue', reason: 'healthy', bestPoint: points[4], lastPoint: points[4] });
  assert.deepEqual(points, before);
  assert.deepEqual(diagnoseCurve([]), { signal: 'continue', reason: 'healthy', bestPoint: null, lastPoint: null });
  assert.equal(diagnoseCurve(losses(1, 2, 4), { patience: 1 }).signal, 'continue');
  for (const options of [{ patience: 0 }, { minPoints: -1 }, { nanLimit: 1.5 }, { divergenceRatio: 1 }, { direction: 'up' }])
    assert.throws(() => diagnoseCurve(points, options), RangeError);
});

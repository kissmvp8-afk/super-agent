'use strict';
// The set-up numbers a method section must give (2026-12-11, a real run on the UCI heart data: 「13 个特征」「重复 5 次」「500 棵树」
// 「显著性水平 0.05」 were all refused by the evidence gate, while the reproducibility reviewer asks for exactly these). The evaluation
// script reports them as settings, the paper cites them as 实验设定 facts.
const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readMetrics } = require('../src/machine');
const paper = require('../src/paper');

test('settings: numbers and short texts are kept, labels and units too; anything else is dropped', () => {
  const data = readMetrics(JSON.stringify({ metrics: { auc: 0.91 }, settings: {
    n_features: 13, cv: { value: '5 折 × 5 次', label: '交叉验证' }, trees: { value: 500, label: '树的数量', unit: '棵' },
    alpha: 0.05, sklearn: '1.10.0', bad: { value: [1] }, inf: Infinity, link: 'https://x.y', 'bad key': 1, inject: '{{F1}}' } }));
  assert.deepEqual(data.settings, { n_features: { value: 13 }, cv: { value: '5 折 × 5 次', label: '交叉验证' },
    trees: { value: 500, label: '树的数量', unit: '棵' }, alpha: { value: 0.05 }, sklearn: { value: '1.10.0' } });
  assert.equal(readMetrics(JSON.stringify({ metrics: { auc: 1 } })).settings, undefined);
});

test('the paper cites the last accepted round\'s settings, after every other fact, and the gate lets them through', () => {
  const thresholds = [{ key: 'auc', label: 'AUC', op: '>=', target: 0.85, unit: '' }];
  const round = (n, settings) => ({ n, step: 'decided', verdict: [{ key: 'auc', pass: true }], data: { metrics: { auc: 0.9 }, ...(settings ? { settings } : {}) } });
  const state = { status: 'done', goal: '比较 LR 与 RF', roadmap: { thresholds }, rounds: [
    round(1, { trees: { value: 100, label: '树的数量', unit: '棵' } }), round(2, { trees: { value: 500, label: '树的数量', unit: '棵' }, alpha: { value: 0.05 } }), round(3, null)] };
  const data = paper.evidence({ room: () => [{ template: 'research', name: '心脏病', floor: 'r' }], floor: () => ({ requests: ['q'] }) },
    '/p', 'w', { get: () => state });
  const ids = Object.keys(data.facts);
  const settings = ids.filter(id => data.factInfo[id].type === 'setting');
  assert.deepEqual(settings.map(id => data.facts[id]), ['心脏病 · 比较 LR 与 RF的实验设定：树的数量为 500棵', '心脏病 · 比较 LR 与 RF的实验设定：alpha为 0.05']);
  assert.deepEqual(ids.slice(-2), settings, 'numbered last, so chapters already written keep their F numbers');
  assert.equal(data.factInfo[settings[0]].round, 2);
  const body = '随机森林使用{{' + settings[0] + '}}，显著性水平见{{' + settings[1] + '}}。';
  assert.equal(paper.checkBody(body, { ...data, sources: [] }), body);
  assert.throws(() => paper.checkBody('随机森林使用 500 棵树。', { ...data, sources: [] }), /实验设定/);
});

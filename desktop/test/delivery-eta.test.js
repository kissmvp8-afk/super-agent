'use strict';
// 项目栏的「预计交付」（renderer/delivery-eta.js）：只按账本里做完的事的真实用时估，没有依据就不写。
const test = require('node:test');
const assert = require('node:assert/strict');
const Eta = require('../src/renderer/delivery-eta.js');

const H = 3600e3, NOW = new Date(2026, 11, 14, 10, 0).getTime();

test('pace keeps how long finished work took and how far open work is; instant and abandoned ones are left out', () => {
  const p = Eta.pace([
    { template: 'build', startedAt: NOW - 5 * H, doneAt: NOW - 3 * H, done: true },
    { template: 'build', startedAt: NOW - 10e3, doneAt: NOW, done: true },                 // an import, not work
    { template: 'build', startedAt: NOW - 90 * 24 * H, doneAt: NOW, done: true },          // sat untouched for months
    { template: 'research', startedAt: NOW - H, running: true, level: 2, progress: 0.5 },
    { template: 'writing', level: 3, need: true },
  ]);
  assert.deepEqual(p.done, [{ t: 'build', ms: 2 * H }]);
  assert.deepEqual(p.open.map(r => [r.t, r.level, r.progress, r.running, r.need]), [['research', 2, 0.5, true, false], ['writing', 3, null, false, true]]);
});

test('no finished work of that kind anywhere: no estimate rather than a guess', () => {
  const p = Eta.pace([{ template: 'research', startedAt: NOW - H, running: true }]);
  assert.equal(Eta.estimate(p, {}, NOW), null);
  assert.equal(Eta.estimate(Eta.pace([]), {}, NOW), null);   // nothing left to do
});

test('a project borrows how long the same kind took in other projects; floors add up, a floor runs its started work side by side', () => {
  const others = Eta.history([Eta.pace([
    { template: 'survey', startedAt: 0 + 1, doneAt: 1 + H, done: true },
    { template: 'writing', startedAt: 1, doneAt: 1 + 3 * H, done: true },
  ])]);
  assert.deepEqual(others, { survey: [H], writing: [3 * H] });
  const p = Eta.pace([
    { template: 'survey', level: 1, startedAt: NOW - 0.5 * H, running: true },
    { template: 'survey', level: 1, startedAt: NOW - 0.25 * H, running: true },
    { template: 'writing', level: 2 },
  ]);
  const eta = Eta.estimate(p, others, NOW);
  // survey: the longer of the two left (45 min), then writing (3 h)
  assert.equal(eta.at, NOW + 0.75 * H + 3 * H);
  assert.equal(eta.basis, 1);
  assert.equal(eta.paused, false);
});

test('work already partly done goes at its own pace; running late still leaves some time; waiting for you is said', () => {
  const own = Eta.pace([
    { template: 'build', startedAt: NOW - 2 * H, running: true, progress: 0.25 },
  ]);
  assert.equal(Eta.estimate(own, {}, NOW).at, NOW + 6 * H);   // a quarter in two hours: six more
  const late = Eta.pace([{ template: 'build', startedAt: NOW - 5 * H, doneAt: NOW - 4 * H, done: true }, { template: 'build', startedAt: NOW - 3 * H, need: true }]);
  const eta = Eta.estimate(late, {}, NOW);
  assert.equal(eta.at, NOW + 10 * 60e3);
  assert.equal(eta.paused, true);
});

test('how the left panel says it', () => {
  assert.equal(Eta.when(NOW + 20 * 60e3, NOW), '20 分钟后');
  assert.equal(Eta.when(NOW + 3 * H, NOW), '今天 13:00');
  assert.equal(Eta.when(NOW + 8 * H, NOW), '今天晚上');
  assert.equal(Eta.when(NOW + 26 * H, NOW), '明天中午');
  assert.equal(Eta.when(NOW + 4 * 24 * H, NOW), '周五');
  assert.equal(Eta.when(NOW + 20 * 24 * H, NOW), '1月3日');
  assert.deepEqual(Eta.label({ at: NOW + 3 * H, basis: 2 }, NOW), { text: '预计今天 13:00', title: '预计今天 13:00做完。按已经做完的 2 件同类的事的用时估算。' });
  assert.equal(Eta.label({ at: NOW + 20 * 60e3, basis: 1 }, NOW).text, '预计 20 分钟后');
  assert.equal(Eta.label({ at: NOW + 50 * H, basis: 1, paused: true }, NOW).text, '回复后约 2 天');
  assert.equal(Eta.label(null), null);
});

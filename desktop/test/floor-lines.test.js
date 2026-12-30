'use strict';
// 同一层同时做着几件，每一件都交给白板（需求单 453）：floor-lines.js、renderer/line-compare.js、renderer/board-feed.js、workflow-pane.js。
const test = require('node:test');
const assert = require('node:assert/strict');
const { floorLines, scoreOf } = require('../src/floor-lines');
const compare = require('../src/renderer/line-compare');
const feed = require('../src/renderer/board-feed');
const { topology } = require('../src/renderer/workflow-pane');

const score = (best, x = {}) => ({ key: 'd', label: '距离', unit: 'm', op: '<=', target: .5, best, points: [{ n: 0, v: .8 }, { n: 1, v: best }], ...x });
const steps = (...states) => ({ steps: states.map((state, i) => ({ name: '第' + (i + 1) + '步', state })) });
const build = (rooms, lists, template = 'research') => floorLines({ template, rooms, raw: rooms.map(r => ({ id: r.id, text: r.text || r.id })), stepsOf: i => lists[i] });

test('one line of work stays as it was; two or more are each a line, the finished left out', () => {
  assert.deepEqual(build([{ id: 'a' }, { id: 'b', done: true }], [steps('doing'), steps('done')]), []);
  const lines = build([{ id: 'a', running: true }, { id: 'b', done: true }, { id: 'c', need: { words: '等你' } }, { id: 'd', paused: true }], [steps('done', 'doing'), steps('done'), steps('wait'), steps('doing')]);
  assert.deepEqual(lines.map(l => [l.request, l.state]), [['a', 'doing'], ['c', 'wait'], ['d', 'paused']]);
  assert.match(lines[0].words, /第2步/);
  assert.equal(lines[2].words, '已暂停');
});

test('only the same metric is compared; who leads follows its direction, and a tie leads nobody', () => {
  const rooms = [{ id: 'a', score: score(.6) }, { id: 'b', score: score(.5) }, { id: 'c', score: score(9, { key: 'ms', unit: 'ms' }) }];
  const lines = build(rooms, [steps('doing'), steps('doing'), steps('doing')]);
  assert.deepEqual(lines.map(l => Boolean(l.best)), [false, true, false]);
  assert.equal(lines[2].scale, undefined);
  const up = [.6, .5].map((v, i) => ({ request: String(i), score: score(v, { op: '>=' }) }));
  assert.equal(compare.leader(up), '0');
  assert.equal(compare.leader([{ request: 'x', score: score(.5) }, { request: 'y', score: score(.5) }]), null);
  assert.equal(compare.groups([rooms[0], { id: 'z', score: score(.4, { op: '>=' }) }]).length, 0);
});

test('a direction is scored by its main metric, the round it chose as best when it chose one', () => {
  const round = (n, v, x = {}) => ({ n, data: { metrics: { d: v } }, ...x });
  const state = { best: 1, roadmap: { thresholds: [{ key: 'd', label: '距离', op: '<=', target: .5, unit: 'm' }] }, rounds: [round(0, .8), round(1, .6), round(2, .55), round(3, .1, { ablationId: 'x' })] };
  assert.equal(scoreOf(state).best, .6);
  assert.deepEqual(scoreOf(state).points.map(p => p.n), [0, 1, 2]);
  assert.equal(scoreOf({ ...state, best: null }).best, .55);
  assert.equal(scoreOf({ rounds: [] }), null);
});

test('names at the line ends never lie on each other and stay inside', () => {
  for (const ys of [[50, 50, 50], [198, 199, 200], [0, 1, 180]]) {
    const out = compare.apart(ys, 24, 14, 188), sorted = [...out].sort((a, b) => a - b);
    assert.ok(sorted.every((y, i) => !i || y - sorted[i - 1] >= 23.9), String(out));
    assert.ok(sorted[0] >= 13.9 && sorted.at(-1) <= 188.1, String(out));
  }
});

const floorOf = states => ({ id: 'r', level: 1, name: '研究层', template: 'research', state: 'active', rooms: [], tickets: [], steps: { request: 'q0', ...steps('done', 'doing') },
  lines: states.map((state, i) => ({ request: 'q' + i, title: '方向' + i, state, words: '', steps: { request: 'q' + i, ...steps('done', 'doing') } })) });

test('the step tree of one of them is that one\'s own; a floor with one thing on it is left alone', () => {
  const [f] = feed.live([floorOf(['doing', 'wait'])]);
  assert.equal(feed.lineFloor(f, feed.lineOf(f, 'q1')).steps.request, 'q1');
  assert.equal(feed.lineOf(f, '没有这件').request, 'q0');
  assert.equal(feed.allSteps(f).length, 4);
  const [one] = feed.live([{ ...floorOf([]), lines: undefined }]);
  assert.equal(one.lines, undefined);
  assert.equal(feed.asSteps(one), one);
});

test('the workflow pane has someone for each of them', () => {
  const rooms = ['doing', 'wait'].map((state, i) => ({ id: 'q' + i, text: '方向' + i, running: state === 'doing', ...(state === 'wait' ? { need: { words: '等你' } } : {}), collaboration: {} }));
  const t = topology({ floors: [{ ...floorOf(['doing', 'wait']), rooms }] });
  assert.deepEqual(t.agents.map(a => [a.request, a.state]), [['q1', 'wait'], ['q0', 'working']]);
});

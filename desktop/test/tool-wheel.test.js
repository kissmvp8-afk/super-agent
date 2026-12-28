'use strict';
// 圆环菜单 (2026-12-28): where the seats are, what lies under the hand, and what is on the ring. The window itself: tool-wheel-e2e.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const Wheel = require('../src/renderer/tool-wheel');
const Tools = require('../src/renderer/wheel-tools');
const read = name => fs.readFileSync(path.join(__dirname, '../src/renderer', name), 'utf8');

const at = (r, a) => [r * Math.sin(a * Math.PI / 180), -r * Math.cos(a * Math.PI / 180)];
const under = (r, a, on = -1, widths = Array(8).fill([60, 60, 60])) => { const { seat, act } = Wheel.hit(...at(r, a), { n: 8, on, widths, tierOpen: on >= 0 && r > 160 }); return [seat, act]; };

test('the seats always close into one ring, and the one under the hand stays in its place', () => {
  for (const n of [3, 8, 9]) for (let on = -1; on < n; on++) {
    const s = Wheel.spans(n, on);
    assert.ok(Math.abs(s.reduce((sum, [a, b]) => sum + b - a, 0) - 360) < 1e-9);
    for (let i = 0; i < n; i++) { const gap = ((s[(i + 1) % n][0] - s[i][1]) % 360 + 360) % 360; assert.ok(gap < 1e-6 || gap > 360 - 1e-6, n + ' seats, on ' + on + ', after ' + i); }
    if (on < 0) continue;
    const w = s.map(([a, b]) => b - a);
    assert.ok(Math.abs((s[on][0] + s[on][1]) / 2 - (on + .5) * 360 / n) < 1e-9);
    assert.equal(Math.max(...w), w[on]);
  }
});

test('crossing into the next seat takes it, and a shaking hand does not flicker between the two', () => {
  const edge = Wheel.spans(8, 0)[0][1];
  assert.deepEqual(under(120, edge - 1, 0), [0, -1]);
  assert.deepEqual(under(120, edge + 1, 0), [1, -1]);
  assert.deepEqual(under(120, edge - 6, 1), [1, -1], 'a little way back is still the new one');
});

test('the middle is nothing, a seat is a place, further out are its actions', () => {
  assert.deepEqual(under(40, 100), [-1, -1]);
  assert.deepEqual(under(120, 100), [2, -1]);
  assert.deepEqual(under(185, 112.5, 2), [2, 1], 'straight out: the middle one of three');
  assert.deepEqual(under(320, 112.5, 2), [2, 1], 'a wide swing still lands');
  assert.deepEqual(under(185, 292, 2), [6, 1], 'round the outside to another seat: that one\'s actions');
  assert.deepEqual(under(185, 112.5, 2, Array(8).fill([])), [2, -1], 'a seat with no actions is only itself');
});

test('words are never upside down, so the lower half reads the other way round', () => {
  const upper = Wheel.tier(22.5, [60, 60]), lower = Wheel.tier(157.5, [60, 60]);
  assert.ok(upper[0][0] < upper[1][0] && lower[0][0] > lower[1][0]);
});

test('a seat too thin to draw is left out instead of drawn inside out', () => {
  assert.equal(Wheel.seatPath(92, 152, 10, 10.5), '');
  assert.match(Wheel.seatPath(92, 152, 10, 55), /^M[-\d. ]+A152 152 /);
  assert.doesNotMatch(Wheel.seatPath(92, 152, 0, 4), /NaN/);
});

test('the ring opens inside the window, wherever its button is', () => {
  assert.deepEqual(Wheel.centre(700, 450, 1440, 900), [700, 450]);
  const r = Wheel.SIZE.reach;
  assert.deepEqual(Wheel.centre(10, 890, 1440, 900), [r, 900 - r]);
  assert.deepEqual(Wheel.centre(10, 10, 300, 300), [150, 150]);
  assert.ok(2 * r <= 560, 'the smallest window (main.js minHeight) holds it');
});

// what is on the ring
const go = new Proxy({}, { get: (_, name) => (...args) => [name, ...args] });
const facts = more => ({ projects: [], project: null, waits: [], works: null, memory: null, ideas: 0, quota: null, ready: 0, ...more });
const ring = more => Object.fromEntries(Tools.items(facts(more), go).map(x => [x.id, x]));

test('an empty app says so and invents no number', () => {
  const r = ring();
  assert.deepEqual(Object.keys(r), ['home', 'waits', 'projects', 'board', 'works', 'memory', 'ai', 'settings']);
  assert.equal(r.waits.hub.small, '没有事等你');
  assert.equal(r.works.hub.big, '作品', 'not counted yet: what it is, not a zero');
  assert.equal(r.ai.hub.small, '还没有连接 AI');
  assert.deepEqual([r.waits.acts.length, r.board.acts.length, r.works.acts.length], [0, 0, 0]);
  assert.equal(ring({ works: [] }).works.hub.big, '0');
});

test('the middle says what is true now, and the actions are the real things', () => {
  const r = ring({
    projects: [{ folder: '/a', name: '记账', current: true, kind: 'work', words: '正在做' }, { folder: '/b', name: '双轮平衡机器人', kind: 'todo', words: '3 条还没做完' }, { folder: '/c', name: '旧的', away: true, kind: 'idle', words: '已归档' }],
    project: { folder: '/a', name: '记账', words: '正在做', done: 17, total: 20 },
    waits: [{ id: 'x', label: '等你验收', project: '记账' }, { id: 'disk', label: '硬盘快满了', project: '', opens: true }],
    works: [{ id: 'w1', kind: 'web', title: '番茄钟', project: '番茄钟' }], memory: { project: 4, personal: 3 }, quota: { name: 'Claude', left: 38, window: '本周' }, ready: 2, ideas: 1 });
  assert.deepEqual(r.home.hub, { big: '1', small: '个项目正在干活' });
  assert.deepEqual(r.waits.hub, { big: '2', small: '件等你处理' });
  assert.deepEqual(r.waits.acts.map(a => a.hub.small), ['等你验收'], 'what opens another program stays in its own row');
  assert.deepEqual(r.projects.acts.map(a => [a.label, a.hub.big]), [['双轮平衡机…', '双轮平衡机器人']], 'not the one you are in, not the archived one');
  assert.deepEqual(r.projects.acts[0].run(), ['project', '/b']);
  assert.equal(r.board.hub.big, '17/20');
  assert.deepEqual(r.works.acts[0].run(), ['works', 'w1']);
  assert.equal(r.memory.hub.big, '7');
  assert.deepEqual(r.ai.hub, { big: '38%', small: 'Claude 本周还剩' });
});

test('letting go only takes you somewhere: no act on the ring starts work, sends, spends or deletes', () => {
  const app = read('app.js'), from = app.indexOf('const wheelGo = {'), body = app.slice(from, app.indexOf('const toolWheel =', from));
  assert.ok(from > 0 && body.length > 200);
  assert.doesNotMatch(body, /api\.|decide|pickCard|approve|remove|submit|send|merge/i);
});

test('the capsule, its icons and its scripts are on the page', () => {
  const html = read('index.html');
  assert.match(html, /id="tool-wheel"[^>]*aria-haspopup="menu"/);
  for (const x of Tools.items(facts(), go)) assert.ok(html.includes('id="i-' + x.icon + '"'), x.icon);
  assert.ok(html.indexOf('src="tool-wheel.js"') < html.indexOf('src="app.js"') && html.indexOf('src="wheel-tools.js"') < html.indexOf('src="app.js"'));
});

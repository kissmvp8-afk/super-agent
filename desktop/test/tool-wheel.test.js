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
const facts = more => ({ project: null, waits: [], quota: null, phones: null, servers: null, ...more });
const ring = more => Object.fromEntries(Tools.items(facts(more), go).map(x => [x.id, x]));

test('an empty app says so and invents no number', () => {
  const r = ring();
  assert.deepEqual(Object.keys(r), ['waits', 'board', 'search', 'costs', 'phone', 'servers', 'team', 'browser']);
  assert.equal(r.waits.hub.small, '没有事等你');
  assert.equal(r.servers.hub.big, '服务器', 'not counted yet: what it is, not a zero');
  assert.equal(r.costs.hub.big, '额度');
  assert.deepEqual([r.waits.acts.length, r.board.acts.length], [1, 0]);
  const none = ring({ phones: 0, servers: 0 });
  assert.equal(none.servers.hub.big, '0');
  assert.match(none.phone.hub.small, /还没连/);
});

test('the middle says what is true now, and the actions are the real things', () => {
  const r = ring({ project: { folder: '/a', name: '记账', done: 17, total: 20 },
    waits: [{ id: 'x', label: '等你验收', project: '记账' }, { id: 'disk', label: '硬盘快满了', project: '', opens: true }],
    quota: { name: 'Claude', left: 38, window: '本周' }, phones: 1, servers: 2 });
  assert.deepEqual(r.waits.hub, { big: '2', small: '件等你处理' });
  assert.deepEqual(r.waits.acts.map(a => a.hub.small), ['等你验收', '哪些事已经不用再问你'], 'what opens another program stays in its own row');
  assert.deepEqual(r.waits.acts[0].run(), ['wait', 'x']);
  assert.equal(r.board.hub.big, '17/20');
  assert.deepEqual(r.board.acts[2].run(), ['board', 'team']);
  assert.deepEqual(r.costs.hub, { big: '38%', small: 'Claude 本周还剩' });
  assert.deepEqual([r.phone.hub.big, r.servers.hub.big], ['1', '2']);
  assert.deepEqual(r.servers.run(), ['part', 'servers-step']);
});

// 2026-12-28 用户：「会不会造成入口重叠？」「圆环去重」
test('nothing on the ring is already one press away in the left panel or the top bar', () => {
  const html = read('index.html'), text = part => part.replace(/<svg[\s\S]*?<\/svg>/g, '').replace(/<!--[\s\S]*?-->/g, '');
  const bar = text(html.slice(html.indexOf('<header class="bar">'), html.indexOf('</header>'))), side = text(html.slice(html.indexOf('<aside id="side-left"'), html.indexOf('</aside>')));
  // the rail's buttons are icons: their name is the aria-label
  const names = [...(bar + side).matchAll(/<button (?![^>]*id="tool-wheel")([^>]*)>([^<]*)</g)].map(m => m[2].trim() || m[1].match(/aria-label="([^"]*)"/)?.[1]).filter(Boolean);
  assert.ok(['首页', '作品', 'Memory', '设置', '排行榜'].every(x => names.includes(x)), names.join());
  const seats = Tools.items(facts({ project: { folder: '/a', name: '记账', done: 0, total: 1 } }), go);
  for (const x of seats) for (const label of [x.label, ...x.acts.map(a => a.label)]) assert.ok(!names.includes(label) && label !== '项目', label);
  assert.doesNotMatch(html.match(/class="tw-pill-name">([^<]*)</)[1], new RegExp(names.join('|')));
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

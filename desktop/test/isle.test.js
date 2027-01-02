'use strict';
// 灵动岛（2026-12-22）：微缩实况的数从哪来、画哪几件、下一轮的选项怎么进卡片、桌面上那颗什么时候出来。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const { pathToFileURL } = require('node:url');
const { roomLive, forkOf } = require('../src/isle-live');
const figure = require('../src/renderer/isle-figure');
const deskIsle = require('../src/desk-isle');
const { Settings } = require('../src/settings');
const Isle = require('../src/renderer/isle');
const pendingCards = require('../src/pending-cards');
const { districtBrief } = require('../src/neighborhood');

test('each kind of floor gives the numbers of its own small figure', () => {
  assert.deepEqual(roomLive({ template: 'build', view: { total: 9, done: 3, workerSteps: [{ module: 3 }, { module: 3 }, { module: 4 }] } }), { kind: 'cells', done: 3, total: 9, doing: 2 });
  assert.equal(roomLive({ template: 'build', view: { total: 0 } }), null, 'no outline yet: nothing to draw');
  assert.deepEqual(roomLive({ template: 'writing', document: { status: 'running', paper: { index: 1, sections: [{ body: 'x' }, { body: 'y' }, {}] } } }), { kind: 'bars', parts: [1, .5, 0] });
  const training = roomLive({ template: 'research', research: { rounds: [{ n: 1, step: 'run', run: { live: { series: { return: [[1, 10], [2, 20], [3, 40], [4, 80]] } } } }] } });
  assert.deepEqual([training.kind, training.points, training.target], ['curve', [10, 20, 40, 80], null]);
  assert.equal(roomLive({ template: 'research', research: { rounds: [] } }), null);
});

test('the capsule draws what is not in front of the person, other projects first, and long series are thinned', () => {
  const live = { kind: 'cells', done: 1, total: 2, doing: 1 }, floor = rooms => ({ floors: [{ id: 'f', level: 1, name: '开发层', rooms }] });
  const projects = [{ folder: '/a', name: 'A', current: true, brief: floor([{ id: 'a1', running: true, live }]) }, { folder: '/b', name: 'B', brief: floor([{ id: 'b1', running: true, live }, { id: 'b2', running: false, live }, { id: 'b3', running: true, live: null }]) },
    { folder: '/c', name: 'C', archived: true, brief: floor([{ id: 'c1', running: true, live }]) }];
  assert.deepEqual(figure.pick(projects).map(i => i.id), ['b1', 'a1']);
  assert.deepEqual(figure.pick(projects, { shown: '/a' }).map(i => i.id), ['b1']);
  const thin = figure.thin(Array.from({ length: 500 }, (_, i) => i));
  assert.deepEqual([thin.length, thin[0], thin.at(-1)], [24, 0, 499]);
  assert.deepEqual(figure.number({ kind: 'bars', parts: [1, .5, 0, 0] }), { n: '38', unit: '%' });
});

test('behind another program: what waits for the person first, then the project they just left, then the others', () => {
  const live = { kind: 'cells', done: 1, total: 2, doing: 1 }, run = id => ({ id, running: true, live });
  const p = (folder, waiting, ...rooms) => ({ folder, name: folder, brief: { waiting, floors: [{ id: 'f', level: 1, name: '开发层', rooms }] } });
  const other = p('/other', 0, run('o1')), here = p('/here', 0, run('h1')), asks = p('/asks', 1, run('a1'), { id: 'a2', running: false, need: { words: '等你' }, live });
  assert.deepEqual(figure.urgent([other, here], '/here').map(i => i.id), ['h1', 'o1']);
  assert.deepEqual(figure.urgent([other, here, asks], '/here').map(i => [i.id, i.need]), [['a2', true], ['a1', false], ['h1', false], ['o1', false]], 'stopped to wait for the person: still drawn, and first');
  const hereAsks = p('/here', 1, run('h1'));
  assert.deepEqual(figure.urgent([asks, hereAsks], '/here').map(i => i.id), ['h1', 'a2', 'a1'], 'both wait: the one they were looking at');
  assert.deepEqual(figure.urgent([other, { ...asks, archived: true }], null).map(i => i.id), ['o1']);
});

test('the ways on after a round are the options its conclusion wrote, only once it is decided', () => {
  const conclusion = { recommended: 1, options: [{ title: '补跑对照', what: '约 20 分钟' }, { title: '到这里为止', what: '交给写作层', stop: true }] };
  assert.deepEqual(forkOf({ rounds: [{ step: 'decided', conclusion }] }), { recommended: 1, options: [{ title: '补跑对照', what: '约 20 分钟', stop: false }, { title: '到这里为止', what: '交给写作层', stop: true }] });
  assert.equal(forkOf({ rounds: [{ step: 'analyze', conclusion }] }), null);
});

test('the desktop capsule is on until the person turns it off, and that is remembered', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'isle-')), file = path.join(dir, 'settings.json');
  try {
    assert.equal(new Settings(file).deskIsle, true);
    new Settings(file).setDeskIsle(false);
    assert.equal(new Settings(file).deskIsle, false);
    new Settings(file).setDeskIsle(true);
    assert.equal(new Settings(file).deskIsle, true);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

const PAGE = pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'desk-isle.html')).href;
function setup(asks = null) {
  const app = new Map(), page = new Map(), sent = [], made = [];
  class Win extends EventEmitter {
    constructor(options) { super(); this.options = options; this.shown = false; this.gone = false; this.bounds = null; this.told = []; this.webContents = Object.assign(new EventEmitter(), { send: (c, v) => this.told.push([c, v]) }); made.push(this); }
    setAlwaysOnTop() {} setVisibleOnAllWorkspaces() {} setIgnoreMouseEvents() {} loadFile() {}
    setBounds(b) { this.bounds = b; } showInactive() { this.shown = true; } hide() { this.shown = false; } isVisible() { return this.shown; }
    isDestroyed() { return this.gone; } destroy() { this.gone = true; this.emit('closed'); }
    isMinimized() { return this.min === true; } isFocused() { return this.key === true; } show() { this.front = true; } focus() { this.front = true; } getBounds() { return { x: 0, y: 0, width: 100, height: 100 }; }
  }
  const main = new Win({}); made.length = 0;
  const settings = { deskIsle: true, setDeskIsle(v) { this.deskIsle = v; } };
  const desk = deskIsle.register({ handle: (c, fn) => app.set(c, fn), send: (c, m) => sent.push([c, m]), getWindow: () => main, settings, asks,
    electron: { BrowserWindow: Win, ipcMain: { handle: (c, fn) => page.set(c, fn) }, screen: { getDisplayMatching: () => ({ workArea: { x: 100, y: 25, width: 1000, height: 800 } }) } } });
  desk.watch(main);
  const from = (c, ...args) => page.get(c)({ sender: made[0].webContents, senderFrame: { url: PAGE } }, ...args);
  return { app, page, sent, made, main, settings, from, desk };
}
const view = { items: [{ id: 'a', project: 'A', floorName: '开发层', level: 1, live: { kind: 'cells', done: 1, total: 2, doing: 1 } }], waits: 0, card: null };

test('the desktop capsule comes out only while the window is behind and something is going on', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup();
  s.main.emit('blur'); t.mock.timers.tick(1000);
  assert.equal(s.made.length, 0, 'nothing going on');
  s.app.get('isle:desk')(view);
  assert.equal(s.made.length, 1);
  assert.equal(s.made[0].options.focusable, false);
  s.from('desk-isle:ready');
  assert.equal(s.made[0].shown, true);
  assert.deepEqual([s.made[0].bounds.x + s.made[0].bounds.width / 2, s.made[0].bounds.y], [600, 25], 'top centre of that screen, right under its menu bar');
  s.main.emit('focus');
  assert.equal(s.made[0].shown, false);
  s.main.emit('blur'); t.mock.timers.tick(100); s.main.emit('focus'); t.mock.timers.tick(5000);
  assert.equal(s.made[0].shown, false, 'passing by another window does not bring it out');
  s.main.emit('blur'); t.mock.timers.tick(1000);
  assert.equal(s.made[0].shown, true);
  s.app.get('isle:desk-on')(false);
  assert.equal(s.made[0].shown, false);
  s.main.emit('closed');
  assert.equal(s.made[0].gone, true, 'it never keeps the app open');
});

test('minimized it stays on the desktop as long as the app has a capsule to show', t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup(), desk = s.app.get('isle:desk');
  desk({ items: [], waits: 0, card: null, rest: '托管 · 我盯着' });
  s.main.min = true;
  s.main.emit('minimize'); t.mock.timers.tick(1000);   // no blur: the system need not send one
  s.from('desk-isle:ready');
  assert.equal(s.made[0].shown, true, 'nothing going on: the quiet capsule');
  desk({ items: [], waits: 2, card: null });
  assert.equal(s.made[0].shown, true, 'things only the app can settle still show');
  assert.equal(s.made[0].told.at(-1)[1].waits, 2);
  s.main.emit('focus');
  assert.equal(s.made[0].shown, true, 'still minimized');
  s.main.min = false; s.main.key = true;
  s.main.emit('restore');
  assert.equal(s.made[0].shown, false, 'back in the app');
  s.main.emit('blur'); t.mock.timers.tick(1000);
  assert.equal(s.made[0].shown, true);
  const told = s.sent.length;
  return s.from('desk-isle:act', 'back').then(answer => {
    assert.equal(answer.how, 'done');
    assert.equal(s.main.front, true, 'a tap on it brings the app back');
    assert.equal(s.sent.length, told, 'on the page it was left on');
    desk({ items: [], waits: 0, card: null, rest: '' });
    assert.equal(s.made[0].shown, false, 'no capsule in the app: none here');
  });
});

test('a tap on it is carried out by the app\'s own page; nobody else may ask', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup();
  s.main.emit('blur'); t.mock.timers.tick(1000); s.app.get('isle:desk')(view); s.from('desk-isle:ready');
  assert.throws(() => s.page.get('desk-isle:act')({ sender: {}, senderFrame: { url: PAGE } }, 'open'), /refused/);
  assert.throws(() => s.page.get('desk-isle:act')({ sender: s.made[0].webContents, senderFrame: { url: 'https://example.com' } }, 'open'), /refused/);
  await assert.rejects(async () => s.from('desk-isle:act', 'pay', 'x', 0), /refused/);
  const picked = s.from('desk-isle:act', 'pick', 'k1', 1);
  const [channel, message] = s.sent.at(-1);
  assert.deepEqual([channel, message.act, message.id, message.option], ['isle:act', 'pick', 'k1', 1]);
  s.app.get('isle:acted')(message.token, { how: 'done' });
  assert.equal((await picked).how, 'done');
  assert.equal(s.main.front, undefined, 'settled on the spot: the app stays behind');
  const why = s.from('desk-isle:act', 'pick', 'k1', 2);
  s.app.get('isle:acted')(s.sent.at(-1)[1].token, { how: 'reason' });
  await why;
  assert.equal(s.main.front, true, 'it needs a sentence: the app comes forward');
  const lost = s.from('desk-isle:act', 'pick', 'k1', 1);
  t.mock.timers.tick(60000);
  assert.equal((await lost).how, 'error');
});

test('「请你定夺」 stands on the desktop by itself and one real tap there answers it, without the app or its page', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const inputs = [], answers = [], list = [{ id: 'f'.repeat(24), message: '删掉旧版本？', detail: '3 份', buttons: ['删除', '先不'], cancelId: 1, defaultId: 1, level: 'red' }];
  const s = setup({ list: () => list, input: where => inputs.push(where), answer: (...a) => { answers.push(a); list.length = 0; } });
  assert.equal(s.desk.showing(), false);
  s.main.emit('blur'); t.mock.timers.tick(1000);
  assert.equal(s.desk.showing(), true);
  s.from('desk-isle:ready');
  assert.equal(s.made[0].shown, true, 'nothing else going on: the question alone brings it out');
  const [card] = s.made[0].told.at(-1)[1].asks;
  assert.deepEqual([card.question, card.detail, card.red], ['删掉旧版本？', '3 份', true]);
  s.made[0].webContents.emit('input-event', {}, { type: 'mouseMove' });
  assert.deepEqual(inputs, []);
  s.made[0].webContents.emit('input-event', {}, { type: 'mouseDown' });
  assert.deepEqual(inputs, ['desk']);
  await assert.rejects(s.from('desk-isle:act', 'pick', card.id, 7), /refused/);
  assert.equal((await s.from('desk-isle:act', 'pick', card.id, 0)).how, 'done');
  assert.deepEqual(answers, [['f'.repeat(24), 0, 'desk', null]]);
  assert.equal(s.sent.length, 0, 'the page is not asked');
  assert.equal((await s.from('desk-isle:act', 'pick', card.id, 0)).how, 'error');
  assert.equal(s.main.front, undefined);
});

test('only what the capsule draws goes over to the desktop page', () => {
  const v = deskIsle.clean({ items: [{ id: 'a', folder: '/secret', live: { kind: 'cells' } }, { id: 'b', live: { kind: 'html' } }], waits: 'x', card: { id: 'k', question: 'q', options: [{ label: 'l', consequence: 'c', act: { do: 'answer' } }] } });
  assert.equal(v.items.length, 1);
  assert.equal('folder' in v.items[0], false);
  assert.deepEqual(v.card.options, [{ label: 'l', consequence: 'c', reasons: [] }]);
  assert.equal(v.waits, 0);
});

test('stopped work: the capsule on the desktop shows it by itself, and 「继续」 is carried out by the app', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup(), one = { id: 'r1', name: '资料调研', project: '向量库选型', folder: '/secret' };
  s.main.emit('blur'); t.mock.timers.tick(1000);
  s.app.get('isle:desk')({ items: [], waits: 0, card: null, held: { items: [one] } });
  s.from('desk-isle:ready');
  assert.equal(s.made[0].shown, true);
  assert.deepEqual(s.made[0].told.at(-1)[1].held, { items: [{ id: 'r1', name: '资料调研', project: '向量库选型' }] });
  const on = s.from('desk-isle:act', 'go-on', 'r1');
  assert.deepEqual([s.sent.at(-1)[1].act, s.sent.at(-1)[1].id], ['go-on', 'r1']);
  s.app.get('isle:acted')(s.sent.at(-1)[1].token, { how: 'done' });
  await on;
  assert.equal(s.main.front, undefined, 'it goes on and the app stays behind');
  const asks = s.from('desk-isle:act', 'go-on', 'r1');
  s.app.get('isle:acted')(s.sent.at(-1)[1].token, { how: 'open' });
  await asks;
  assert.equal(s.main.front, true, 'what must be agreed to first is asked in the app');
});

test('every stopped one reaches the desktop, and all of them going on has the time that many need', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const s = setup(), many = Array.from({ length: 30 }, (_, i) => ({ id: 'r' + i, name: '事' + i, project: 'P' }));
  s.main.emit('blur'); t.mock.timers.tick(1000);
  s.app.get('isle:desk')({ items: [], waits: 0, card: null, held: { items: many } });
  s.from('desk-isle:ready');
  assert.deepEqual(s.made[0].told.at(-1)[1].held.items, many);
  const all = s.from('desk-isle:act', 'go-on-all', null), { token, act, id } = s.sent.at(-1)[1];
  assert.deepEqual([act, id], ['go-on-all', null]);
  t.mock.timers.tick(60000);   // one alone would have been given up by now
  s.app.get('isle:acted')(token, { how: 'done' });
  assert.equal((await all).how, 'done');
  assert.equal(s.main.front, undefined, 'the app stays behind');
  const asks = s.from('desk-isle:act', 'go-on-all', null);
  s.app.get('isle:acted')(s.sent.at(-1)[1].token, { how: 'open' });
  await asks;
  assert.equal(s.main.front, true, 'one of them must be agreed to in the app first');
});

test('several stopped: one card asks which, and all of them is one tap too', () => {
  const list = ['a', 'b', 'c', 'd'].map(id => ({ request: id, folder: '/' + id, name: '事' + id, project: 'P' }));
  assert.equal(Isle.heldCard(list.slice(0, 1)), null);
  const card = Isle.heldCard(list);
  assert.deepEqual(card.options.map(o => o.label), ['事a', '事b', '事c', '全部继续']);
  assert.equal(card.options[3].act.list.length, 4);
  assert.notEqual(card.id, Isle.heldCard(list.slice(1)).id, 'an answer to an old card is not taken for a new one');
});

test('what stopped halfway goes on from its card, and stopped rooms reach the page', () => {
  const card = pendingCards.cardFor({ id: 'x', kind: 'stuck', label: '报告停在半路了', go: '继续这一步', request: 'r1' }, null);
  assert.deepEqual(card.options.map(o => o.act.do), ['go-on', 'open']);
  assert.equal(card.recommended, 0);
  assert.deepEqual(pendingCards.cleanCards([card])[0].options[0].act, { do: 'go-on' });
  const brief = districtBrief({ floors: [{ id: 'f', rooms: [{ id: 'a', done: true }, { id: 'b', paused: true }] }] });
  assert.deepEqual(brief.floors[0].rooms.map(r => r.id), ['b']);
});

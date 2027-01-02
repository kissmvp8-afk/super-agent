'use strict';
// 桌面灵动岛里就地展开的暂停清单（2027-01-02）：用的是软件真正加载的 desk-isle.html、isle.js 和 desk-isle.js。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { page, settled } = require('./mini-dom');
const { clean, askCard } = require('../src/desk-isle');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', name), 'utf8');
const work = n => Array.from({ length: n }, (_, i) => ({ id: 'r' + (i + 1), name: '第 ' + (i + 1) + ' 件', project: i % 2 ? '城市热岛调研' : '向量库选型' }));

// answer: what the app says to a tap; told(items): what the main process passes on then
async function island(items, { answer = () => ({ how: 'done', words: '' }), motion = null } = {}) {
  const html = read('desk-isle.html'), p = page(/<body>([\s\S]*?)<script/.exec(html)[1]), acts = [], sizes = [];
  let tell = null;
  p.window.deskIsle = { ready() {}, over() {}, size: async s => { sizes.push(s); }, onView: fn => { tell = fn; }, act: async (...a) => { acts.push(a); return answer(...a); } };
  p.window.Motion = motion;
  for (const name of ['isle-figure.js', 'isle.js', 'desk-isle.js']) { assert.ok(html.includes('src="' + name + '"')); p.run(read(name)); }
  const $ = id => p.document.getElementById(id), q = s => p.document.body.querySelector(s);
  const told = async (items, more = {}) => { tell({ ...clean({ items: [], waits: 0, card: null, held: { items }, rest: '托管 · 我盯着', ...more }), asks: more.asks || [] }); await settled(); };
  await told(items);
  return { $, q, document: p.document, told, acts, sizes, sheet: $('isle-held-sheet'), name: () => q('.isle-held-name'), go: () => q('#isle-held .isle-go'),
    rows: () => $('isle-held-list').querySelectorAll('.isle-held-row').map(r => [...r.querySelectorAll('b, small')].map(n => n.textContent)),
    row: i => $('isle-held-list').querySelectorAll('.isle-held-row')[i].querySelector('.isle-go'), foot: () => $('isle-held-foot').querySelectorAll('button') };
}
const tap = async b => { b.click(); await settled(); };

test('|| 4 件 unfolds all four where they are, one 「继续」 is that one only, and a second tap folds the list', async () => {
  const four = work(4), s = await island(four);
  assert.equal(s.name().textContent, '4 件');
  assert.equal(s.sheet.hidden, true);
  await tap(s.name());
  assert.equal(s.sheet.hidden, false);
  assert.equal(s.name().getAttribute('aria-expanded'), 'true');
  assert.deepEqual(s.rows(), four.map(i => [i.name, i.project]));
  assert.deepEqual(s.foot().map(b => b.textContent), ['全部继续', '打开软件']);
  assert.deepEqual([s.acts, s.sizes.at(-1)], [[], 'big'], 'the app stays where it is');
  await tap(s.row(2));
  assert.deepEqual(s.acts, [['go-on', 'r3']]);
  await s.told(four.filter(i => i.id !== 'r3'));
  assert.equal(s.sheet.hidden, false, 'it stays open for the others');
  assert.deepEqual(s.rows().map(r => r[0]), ['第 1 件', '第 2 件', '第 4 件']);
  assert.equal(s.name().textContent, '3 件');
  await tap(s.name());
  assert.equal(s.sheet.hidden, true);
  assert.equal(s.name().getAttribute('aria-expanded'), 'false');
  assert.deepEqual(s.acts, [['go-on', 'r3']]);
});

test('a second tap folds it while the ink is still on its way; a press beside the capsule then reaches nothing', async () => {
  const spring = () => ({ moving: true, goal: null, to() {}, stop() {} }), motion = { spring, calm: () => true, leave() {}, flow: (_nodes, change) => change(), ms: () => 0 };
  const s = await island(work(4), { motion }), behind = s.document.createElement('button'), at = { clientX: 200, clientY: 20 };
  let reached = 0;
  behind.addEventListener('click', () => { reached++; });
  s.document.body.append(behind);
  s.sheet.getBoundingClientRect = () => ({ left: 0, top: 0, right: 440, bottom: 300 });
  await tap(s.name());
  behind.click(at);
  assert.equal(reached, 0);
  s.name().click(at);
  await settled();
  assert.equal(s.sheet.hidden, true);
});

test('however many were stopped, every one is listed', async () => {
  const s = await island(work(45));
  await tap(s.name());
  assert.equal(s.rows().length, 45);
});

test('「继续」 on the capsule: one goes on at once, several open the same list', async () => {
  const one = await island(work(1));
  await tap(one.go());
  assert.deepEqual([one.acts, one.sheet.hidden], [[['go-on', 'r1']], true]);
  const two = await island(work(2));
  await tap(two.go());
  assert.deepEqual([two.acts, two.sheet.hidden, two.rows().length], [[], false, 2]);
  await tap(two.go());
  assert.equal(two.sheet.hidden, false);
});

test('a single one unfolds by its name too, and the list folds by itself once nothing is stopped', async () => {
  const s = await island(work(1));
  assert.equal(s.name().textContent, '第 1 件');
  await tap(s.name());
  assert.equal(s.rows().length, 1);
  await tap(s.foot()[0]);
  assert.deepEqual(s.acts, [['go-on-all']]);
  await s.told([]);
  assert.equal(s.sheet.hidden, true);
  assert.equal(s.$('isle-held').hidden, true);
  await s.told(work(3));
  assert.equal(s.sheet.hidden, true, 'stopped again later: it does not come out by itself');
  await tap(s.name());
  assert.ok(!s.foot()[0].classList.contains('done') && !s.row(0).classList.contains('done'), 'and can be pressed again');
});

test('「全部继续」 that left one behind can be pressed again; what went wrong is said on the capsule', async () => {
  const s = await island(work(3));
  await tap(s.name());
  await tap(s.foot()[0]);
  await s.told(work(1));
  assert.ok(!s.foot()[0].classList.contains('done') && !s.foot()[0].classList.contains('busy'));
  const bad = await island(work(2), { answer: () => ({ how: 'error', words: '还是连不上' }) });
  await tap(bad.name());
  await tap(bad.row(0));
  assert.match(bad.q('.isle-flash-text').textContent, /还是连不上/);
  assert.equal(bad.sheet.hidden, false);
});

test('a 「继续」 that is still turning keeps turning while the list is drawn again', async () => {
  const s = await island(work(3), { answer: () => new Promise(() => {}) });
  await tap(s.name());
  await tap(s.row(1));
  await s.told(work(3).slice(1));
  assert.ok(s.row(0).classList.contains('busy'));
  await tap(s.row(0));
  assert.equal(s.acts.length, 1, 'not sent twice');
});

test('「打开软件」 is the one thing in the list that brings the app', async () => {
  const s = await island(work(2));
  await tap(s.name());
  await tap(s.foot()[1]);
  assert.deepEqual([s.acts, s.sheet.hidden], [[['open']], true]);
});

test('「请你定夺」 comes in front of the list; another card waits until it is folded', async () => {
  const s = await island(work(2)), card = { id: 'k1', question: '下一轮怎么走？', recommended: 0, options: [{ label: '补跑', consequence: '' }, { label: '不跑', consequence: '' }] };
  await tap(s.name());
  await s.told(work(2), { card, waits: 1 });
  assert.deepEqual([s.sheet.hidden, s.$('isle-ask').hidden], [false, true]);
  await tap(s.name());
  assert.deepEqual([s.sheet.hidden, s.$('isle-ask').hidden], [true, false]);
  const t = await island(work(2)), red = askCard({ id: 'x', message: '删掉旧版本？', detail: '', buttons: ['删除', '先不'], cancelId: 1, defaultId: 1, level: 'red' }).card;
  await tap(t.name());
  await t.told(work(2), { asks: [red] });
  assert.deepEqual([t.sheet.hidden, t.$('isle-ask').hidden], [true, false]);
  assert.match(t.$('isle-ask').textContent, /删掉旧版本/);
});

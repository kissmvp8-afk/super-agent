'use strict';
// 汇报卡里的「实测图览」（renderer/app.js 的 roundReportCard）：样例图走 researchFigureImage，点开是大图；重画不再取；取不到不留空框；旧消息照旧。
// 在真浏览器里的样子由 result-views-e2e.js 看。
const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const { source } = require('./report-card-source');

class Node {
  constructor(tag, cls = '', text = '') { Object.assign(this, { tag, className: cls, textContent: text, children: [], hidden: false, attrs: {}, on: {}, style: { setProperty() {} } }); }
  append(...nodes) { this.children.push(...nodes.filter(n => typeof n === 'object')); }
  setAttribute(k, v) { this.attrs[k] = v; }
  addEventListener(k, fn) { this.on[k] = fn; }
  focus() { this.focused = true; }
  all(cls) { return this.children.flatMap(c => [...(c.className.split(' ').includes(cls) ? [c] : []), ...c.all(cls)]); }
}
const settle = () => new Promise(resolve => setImmediate(resolve));

function page({ load = async (request, id) => 'data:image/png;base64,' + id, seen = true } = {}) {
  const asked = [], opened = [], mounted = [], eyes = [], close = new Node('button');
  const context = { Set, Map, Promise, Math, Number, String,
    window: { Room: { spark: () => new Node('div', 'rep-viz') }, ResultFigures: { NAME: { bars: '比较' }, mount: (host, { figures }) => { if (figures[0].broken) throw new Error('bad'); mounted.push(figures[0].kind); host.append(new Node('div', 'rf')); } } },
    Image: class { async decode() { this.naturalWidth = 320; this.naturalHeight = 200; } },
    IntersectionObserver: class { constructor(fn) { this.fn = fn; } observe(node) { const look = yes => this.fn([{ isIntersecting: yes, target: node }], this); eyes.push(look); look(seen); } disconnect() {} },
    api: { researchFigureImage: (request, id) => { asked.push([request, id]); return load(request, id); } },
    openShot: (src, title) => opened.push([src, title]), ui: { shotClose: close }, requestsById: new Map(), openById() {}, addChatDraft() {},
    el: (tag, cls, text) => new Node(tag, cls || '', text), button: (label, cls, fn) => { const b = new Node('button', cls, label); b.on.click = fn; return b; } };
  const card = vm.runInNewContext(source() + '\nroundReportCard', context);
  return { asked, opened, mounted, eyes, close, draw: (figures, id = 'm1') => card({ id, text: '第 2 轮做完了。', report: { request: 'q1', round: 2, metric: { label: '刹车距离' }, points: [{ n: 2, value: 0.5 }], facts: [], ...(figures ? { figures } : {}) } }, { template: 'research' }) };
}
const bars = { kind: 'bars', title: '距离', items: [{ label: 'a', value: 1 }, { label: 'b', value: 2 }] };
const images = { kind: 'images', title: '检测对比', items: [{ label: '雨天', id: 'job/a.png' }, { id: 'job/b.png' }, { label: '夜里', id: 'job/c.png' }] };
const shown = card => card.all('rep-shot').filter(b => !b.hidden);

test('sample pictures are fetched by name, stand in the card, and a click opens the big one', async () => {
  const p = page(), card = p.draw([bars, images]);
  await settle();
  assert.deepEqual(p.asked, [['q1', 'job/a.png'], ['q1', 'job/b.png'], ['q1', 'job/c.png']]);
  assert.deepEqual(p.mounted, ['bars']);
  assert.equal(shown(card).length, 3);
  const [first, second] = shown(card);
  assert.deepEqual([first.tag, first.type, first.attrs['aria-label'], second.attrs['aria-label']], ['button', 'button', '看大图：第 2 轮，雨天', '看大图：第 2 轮，检测对比']);
  const img = first.children[0];
  assert.deepEqual([img.src, img.width, img.height], ['data:image/png;base64,job/a.png', 320, 200]);
  first.on.click();
  assert.deepEqual(p.opened, [['data:image/png;base64,job/a.png', '第 2 轮 · 雨天']]);
  assert.equal(p.close.focused, true, 'Esc closes the picture before anything behind it');
  const order = card.children.map(c => c.className);
  assert.ok(order.indexOf('rep-viz') < order.indexOf('rep-figs') && order.indexOf('rep-figs') < order.indexOf('hub-msg-text'));
});
test('a redraw puts the same pictures back at once and asks for nothing', async () => {
  const p = page();
  p.draw([images]);
  await settle();
  const again = p.draw([images]);
  assert.equal(shown(again).length, 3);
  assert.equal(again.all('rep-figs')[0].hidden, false);
  assert.equal(p.asked.length, 3);
});
test('pictures wait until the card can be seen, and two cards drawn meanwhile share one fetch', async () => {
  const p = page({ seen: false }), one = p.draw([images]), two = p.draw([images]);
  await settle();
  assert.equal(p.asked.length, 0);
  for (const look of p.eyes) look(true);
  await settle();
  assert.equal(p.asked.length, 3);
  assert.deepEqual([shown(one).length, shown(two).length], [3, 3]);
});
test('a picture that cannot be read (its experiment was deleted) leaves no empty frame; the others and the words stay', async () => {
  const p = page({ load: async (_r, id) => { if (id !== 'job/b.png') throw new Error('找不到这张图'); return 'data:b'; } }), card = p.draw([images]);
  await settle();
  assert.deepEqual(shown(card).map(b => b.children[0].src), ['data:b']);
  const none = page({ load: async () => { throw new Error('找不到这轮实验'); } }), empty = none.draw([images]);
  await settle();
  assert.equal(empty.all('rep-figs')[0].hidden, true);
  none.draw([images]);
  await settle();
  assert.equal(none.asked.length, 3, 'not asked for again at every redraw');
  assert.equal(empty.all('hub-msg-text').length, 1);
});
test('an old message without drawings looks as it did, and one that cannot be drawn does not take the card with it', () => {
  const p = page(), old = p.draw(null);
  assert.deepEqual(old.children.map(c => c.className), ['rep-head', 'rep-viz', 'hub-msg-text', 'rep-act']);
  assert.equal(p.eyes.length, 0);
  const card = p.draw([{ ...bars, broken: true }, bars]);
  assert.deepEqual([card.all('rep-chart').length, card.all('rep-act').length], [1, 1]);
});

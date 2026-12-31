'use strict';
// 「以上都不满意，我自己说」 (own-words.js): under a decision card (room.js) and under a fork of an answer (answer-blocks.js) one quiet button
// turns into a line to write in, in place; sent it is the person's own words, cancelled it is as it was.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDom } = require('./fake-dom');
const parts = require('../src/renderer/answer-parts');
const floorTalk = require('../src/floor-talk');
const LABEL = '以上都不满意，我自己说';

function page() {
  const env = createDom();
  for (const file of ['own-words', 'room', 'answer-blocks']) env.run('renderer/' + file + '.js');
  const host = env.document.createElement('div');
  env.document.body.append(host);
  return { env, host };
}
const fire = (el, type, more = {}) => { const e = { prevented: false, stopped: false, preventDefault() { this.prevented = true; }, stopPropagation() { this.stopped = true; }, ...more }; for (const fn of el.listeners[type] || []) fn(e); return e; };
const type = (host, text) => { const i = host.querySelector('.own-words input'); i.value = text; fire(i, 'input'); return i; };
const open = host => host.querySelector('.own-words-open').click();
const shut = host => host.querySelector('.own-words-line').hidden && !host.querySelector('.own-words-open').hidden;

const CHOICE = { id: 'card-1', title: '先试还是直接推广？', options: [{ label: '先试一周' }, { label: '直接推广' }], recommended: 0 };
const card = (p, more = {}) => { const el = p.env.window.Room.card({ ...CHOICE, onChoose() {}, ...more }); p.host.replaceChildren(el); return el; };

test('a decision card offers it last, opens in place, and gives it back on 取消 and Esc', () => {
  const p = page(), said = [], el = card(p, { onCustom: t => said.push(t) });
  const button = el.querySelector('.own-words-open');
  assert.equal(button.textContent, LABEL);
  assert.equal(el.querySelectorAll('.decision-option').length, 2, 'not one of the choices');
  assert.ok(shut(el));
  button.click();
  assert.ok(!shut(el));
  assert.equal(p.env.document.activeElement, el.querySelector('.own-words input'));
  type(el, '写了一半');
  el.querySelector('.own-words-back').click();
  assert.ok(shut(el));
  open(el);
  assert.equal(el.querySelector('.own-words input').value, '', 'cancelled words are gone');
  const esc = fire(type(el, 'x'), 'keydown', { key: 'Escape' });
  assert.ok(shut(el) && esc.stopped && esc.prevented, 'Esc is for this line only');
  assert.deepEqual(said, []);
});

test('发送 and Enter send the words once; nothing written and an input method\'s own Enter send nothing', () => {
  const p = page(), said = [], el = card(p, { onCustom: t => said.push(t) });
  open(el);
  assert.equal(el.querySelector('.own-words-go').disabled, true);
  fire(type(el, '   '), 'keydown', { key: 'Enter' });
  fire(type(el, '先给老客户试'), 'keydown', { key: 'Enter', isComposing: true });
  assert.deepEqual(said, []);
  fire(el.querySelector('.own-words input'), 'keydown', { key: 'Enter' });
  fire(el.querySelector('.own-words input'), 'keydown', { key: 'Enter' });
  assert.deepEqual(said, ['先给老客户试']);
  open(el); type(el, ' 再想想 ');
  el.querySelector('.own-words-go').click();
  assert.deepEqual(said, ['先给老客户试', '再想想']);
});

test('no way to answer, answered already, or being handled: no button', () => {
  const p = page();
  for (const more of [{}, { onCustom() {}, chosen: 0 }, { onCustom() {}, doneText: '已回复 · 先给老客户试' }, { onCustom() {}, busy: true }]) assert.equal(card(p, more).querySelector('.own-words'), null, JSON.stringify(more));
  assert.match(card(p, { onCustom() {}, doneText: '已回复 · 先给老客户试' }).textContent, /已回复 · 先给老客户试/);
});

test('a card drawn again while the line is open keeps the very same line, half-written words and all', () => {
  const p = page(), said = [], old = card(p, { onCustom: () => said.push('old') });
  open(old);
  const input = type(old, '先给老客');
  const next = p.env.window.Room.card({ ...CHOICE, onChoose() {}, onCustom: t => said.push(t) });
  assert.equal(next.querySelector('.own-words'), null, 'only its place, until the page swaps it in');
  p.env.window.OwnWords.place(next, [old], (slot, el) => slot.append(el));
  p.host.replaceChildren(next);
  assert.equal(next.querySelector('.own-words input'), input);
  assert.equal(input.value, '先给老客');
  fire(input, 'keydown', { key: 'Enter' });
  assert.deepEqual(said, ['先给老客'], 'sent by the card on the page now');
});

test('收回后马上又打开的那一行，卡片重画也还在；收回时焦点留在按钮上', () => {
  const p = page(), first = card(p, { onCustom() {} });
  open(first); type(first, 'x');
  const redraw = old => { const next = p.env.window.Room.card({ ...CHOICE, onChoose() {}, onCustom() {} }); p.env.window.OwnWords.place(next, [old], (slot, el) => slot.append(el)); p.host.replaceChildren(next); return next; };
  const second = redraw(first), input = second.querySelector('.own-words input');
  fire(input, 'keydown', { key: 'Escape' });
  const button = p.env.document.activeElement;
  assert.equal(button.className, 'own-words-open');
  const third = redraw(second);
  assert.equal(third.querySelector('.own-words-open'), button, 'the focused button itself is moved over');
  open(third); type(third, '再写一句');
  assert.equal(redraw(third).querySelector('.own-words input').value, '再写一句');
});

const FORK = ':::fork 接下来怎么走\n收紧限幅再跑一轮 | 20 分钟 | 补上差的一点 | 推荐：花费最小\n就到这里 | 现在 | 拿现在的结果去写\n:::';
function fork(p, ctx, whole = true) {
  const [block] = parts.read(FORK, true);
  const inst = p.env.window.AnswerBlocks.draw.fork(p.host, block, { view: { key: 'm', ctx }, at: 0, enter() {} });
  inst.update(block.items, whole);
  return { inst, block };
}

test('a fork: opens, cancels, says the words through the page, and settles', () => {
  const p = page(), said = [];
  fork(p, { choose() {}, say: t => said.push(t) });
  const own = p.host.querySelector('.own-words');
  assert.equal(own.hidden, false);
  open(p.host); type(p.host, 'x');
  p.host.querySelector('.own-words-back').click();
  assert.ok(shut(p.host));
  assert.equal(p.host.querySelector('.an-ways').classList.contains('settled'), false);
  open(p.host);
  fire(type(p.host, '先把数据补齐'), 'keydown', { key: 'Enter' });
  assert.deepEqual(said, ['先把数据补齐']);
  assert.equal(p.host.querySelector('.an-ways').classList.contains('settled'), true);
  assert.equal(p.host.querySelector('.an-own').textContent, '已回复 · 先把数据补齐');
  assert.equal(own.hidden, true);
  assert.ok(p.host.querySelectorAll('.an-way').every(b => b.disabled));
});

test('a fork: the page\'s own way to reply is used before say, and what it remembers is shown on the next drawing', () => {
  const p = page(), heard = [];
  let kept = null;
  fork(p, { choose() {}, say: () => assert.fail('said without being kept'), own: () => kept, reply: t => { kept = t; heard.push(t); } });
  open(p.host); fire(type(p.host, '先补数据'), 'keydown', { key: 'Enter' });
  assert.deepEqual(heard, ['先补数据']);
  const again = page();
  fork(again, { choose() {}, say() {}, own: () => kept });
  assert.equal(again.host.querySelector('.an-own').textContent, '已回复 · 先补数据');
});

test('a fork still being written, settled, or with nowhere to say it: no button', () => {
  for (const [ctx, whole] of [[{ choose() {}, say() {} }, false], [{ choose() {}, say() {}, chosen: () => 0 }, true], [{}, true]]) {
    const p = page(); fork(p, ctx, whole);
    assert.equal(p.host.querySelector('.own-words').hidden, true);
  }
});

test('both pages load it before the answers, and it has no colour of its own', () => {
  const read = f => fs.readFileSync(path.join(__dirname, '..', 'src', f), 'utf8');
  for (const f of ['renderer/index.html', 'mobile/index.html']) { const html = read(f); assert.ok(html.indexOf('own-words.js') > 0 && html.indexOf('own-words.js') < html.indexOf('answer-parts.js'), f); }
  assert.match(read('phone.js'), /own-words\.js/);
  const rules = [...read('renderer/answer-view.css').matchAll(/[^{}]*\.(?:own-words|an-own)[^{}]*\{([^}]*)\}/g)].map(m => m[1]).join(';');
  assert.ok(rules.length > 100);
  assert.doesNotMatch(rules, /#[0-9a-f]{3,8}\b|\brgb|accent/i);
});

test('a floor asks in choices too, and one it put in its JSON is drawn as a fork', () => {
  const prompt = floorTalk.floorPrompt({ projectName: '甲', floor: { id: 'r', name: '研究层', template: 'research' }, view: null, open: [], userMessage: '怎么样' });
  assert.match(prompt, /尽量出选择题[\s\S]*2 到 4 个具体选项[\s\S]*照原话做，不再追问/);
  const { COORD_START, COORD_END } = require('../src/coordinator');
  const choice = { question: '先跑哪个？', options: [{ label: '甲方案', consequence: '快' }, { label: '乙|方案', consequence: '准' }], recommended: 1, why: '更稳' };
  const d = floorTalk.parseFloorOutput(COORD_START + JSON.stringify({ reply: '两个都行。', action: 'answer', choice }) + COORD_END, []);
  const block = parts.read(d.reply, true).find(b => b.type === 'fork');
  assert.equal(block.title, '先跑哪个？');
  assert.deepEqual(block.items.map(x => x.text.split(' | ')[0]), ['甲方案', '乙 方案']);
  const drawn = floorTalk.parseFloorOutput(COORD_START + JSON.stringify({ reply: FORK, action: 'answer', choice }) + COORD_END, []);
  assert.equal(parts.read(drawn.reply, true).filter(b => b.type === 'fork').length, 1, 'never two');
});

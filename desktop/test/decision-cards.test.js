'use strict';
// 决定卡片 (docs/desktop-decision-cards.md): one shape for the computer, the phone and the 待你处理 board.
const test = require('node:test');
const assert = require('node:assert/strict');
const { cardView, openCards, goingNeeds, cleanAnswer } = require('../src/decision-cards');
const { requestNeeds, districtView } = require('../src/attention');
const { workView } = require('../src/phone');
const { messageFor } = require('../src/notify');

const OPTIONS = [{ label: '通过', consequence: '这个模块算完成，后面的模块接着用它。' },
  { label: '不通过，退回重做', consequence: '写一句哪里不行，退回重做。' }];
const card = (over = {}) => ({ number: 3, module: 1, kind: 'accept', question: '「按月看总数」做好了，要你看：总数一眼能看清。行不行？',
  options: OPTIONS, recommended: 0, reversible: true, why: '检查的 AI 看过，觉得都满足了', status: 'going', open: true, going: true,
  chosen: null, reason: null, ...over });

test('a card keeps only known fields, needs two options and a sane recommendation', () => {
  const view = cardView({ ...card(), secret: '/Users/x', options: [...OPTIONS, { label: '' }, { label: 'x'.repeat(99), consequence: 'y' }] });
  assert.equal(view.secret, undefined);
  assert.equal(view.options.length, 3, 'an empty option is dropped');
  assert.equal(view.options[2].label.length, 40);
  assert.equal(cardView(card({ options: [OPTIONS[0]] })), null, 'one option is no choice');
  assert.equal(cardView(card({ status: 'maybe' })), null);
  assert.equal(cardView(card({ recommended: 9 })).recommended, 0);
  assert.deepEqual(openCards({ decisions: [card(), card({ number: 4, status: 'answered' }), card({ number: 5, status: 'waiting' })] })
    .map(c => [c.number, c.going]), [[3, true], [5, false]]);
});

test('an answer other than the first needs one sentence of why', () => {
  assert.deepEqual(cleanAnswer(3, 0, 'ignored'), { card: 3, choice: 0, reason: null });
  assert.deepEqual(cleanAnswer(3, 1, '  数字太小  '), { card: 3, choice: 1, reason: '数字太小' });
  assert.throws(() => cleanAnswer(3, 1, '  '), /哪里不行/);
  assert.throws(() => cleanAnswer(3, 1, 'x'.repeat(501)), /太长/);
  assert.throws(() => cleanAnswer(0, 0), /格式/);
  assert.throws(() => cleanAnswer(3, 7), /格式/);
});

test('the 待你处理 board lists a card that went on as recommended, once, with its options', () => {
  const item = { id: 'r1', text: '记账', work: { finished: false }, decisions: [card()], waitingModules: [] };
  const needs = requestNeeds(item);
  assert.deepEqual(needs.map(n => [n.kind, n.card, n.recommended]), [['decision', 3, 0]]);
  assert.match(needs[0].words, /已按推荐「通过」先做了/);
  // with a module also waiting for acceptance, both are listed: the card first
  const both = requestNeeds({ ...item, waitingModules: [{ index: 0, name: '记一笔账', state: 'accepting' }] });
  assert.deepEqual(both.map(n => n.kind), ['decision', 'accepting']);
  // a card that waits is the module's own acceptance: not listed twice
  assert.deepEqual(requestNeeds({ ...item, decisions: [card({ status: 'waiting' })] }), []);
  const view = districtView([{ folder: '/p', name: '记账', items: [item] }], {});
  const entry = view.items.find(i => i.kind === 'decision');
  assert.equal(entry.mobile, true);
  assert.equal(entry.card, 3);
  assert.equal(entry.options.length, 2);
});

test('the phone sees the open cards; the notification says what is left to confirm', () => {
  const view = workView({ goal: 'g', modules: [], decisions: [card(), card({ number: 4, status: 'dropped' })] });
  assert.deepEqual(view.decisions.map(c => c.number), [3]);
  assert.match(messageFor('paused', { action: 'wait_person', decisions: 2 }).body, /2 个决定是按推荐先做的/);
  assert.equal(messageFor('paused', { action: 'wait_person' }).body, '有模块等你验收，回来看一眼');
});

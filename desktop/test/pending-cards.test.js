'use strict';
// 待你处理 as cards in the project assistant's conversation (pending-cards.js): each with options, what they do and a recommendation.
const test = require('node:test');
const assert = require('node:assert/strict');
const pending = require('../src/pending-cards');
const { districtView } = require('../src/attention');
const intents = require('../src/assistant-intents');

const OPTIONS = [{ label: '通过', consequence: '这个模块算完成，后面的模块接着用它。' },
  { label: '不通过，退回重做', consequence: '写一句哪里不行，退回重做。' }];
const card = (over = {}) => ({ number: 3, module: 1, kind: 'accept', question: '「按月看总数」做好了，要你看：总数一眼能看清。行不行？',
  options: OPTIONS, recommended: 0, reversible: true, why: '检查的 AI 看过，觉得都满足了', status: 'going', open: true, going: true,
  chosen: null, reason: null, ...over });

test('asking what waits for me is told apart from asking for a page that lists it', () => {
  for (const s of ['有什么要我处理的？', '待我处理的事情', '现在需要我拍板的有哪些', '我还要确认什么吗', '列一下等我验收的', '有几件事等我？', '待办'])
    assert.equal(pending.isPendingAsk(s), true, s);
  for (const s of ['做一个待我处理的列表页面', '等我确认后再开工', '把待办按钮改成蓝色', '另外采集附近气温', '']) assert.equal(pending.isPendingAsk(s), false, s);
  // no button-intent swallows the question before it gets here
  for (const s of ['有什么要我处理的？', '待我处理的事情']) assert.equal(intents.parse(s, { floors: [], here: null, hands: 'watch' }), null, s);
});

test('every waiting thing of the project becomes a card with a recommendation, read from the same list as 待你处理', () => {
  const items = [
    { id: 'r1', text: '按月看总数', work: { finished: false }, decisions: [card(), card({ number: 4, module: 2, status: 'waiting', going: false, recommended: 1, why: '检查的 AI 觉得有没满足的：数字不对' })],
      waitingModules: [{ index: 2, name: '图表', state: 'accepting' }] },
    { id: 'r2', text: '导出表格', outline: { versions: 1, approved: false } },
  ];
  const view = districtView([{ folder: '/p', name: 'p', items, brief: { floors: [] } }], { planningNow: [] });
  const cards = pending.cardsFor(view.items, items);
  const going = cards.find(c => c.kind === 'decision'), accept = cards.find(c => c.kind === 'accepting'), outline = cards.find(c => c.kind === 'outline');
  assert.equal(cards.length, 3);
  // the card that went on as recommended answers the ledger card directly; anything but the first needs a sentence
  assert.deepEqual(going.options.map(o => o.act), [{ do: 'answer', card: 3, choice: 0, why: false }, { do: 'answer', card: 3, choice: 1, why: true }]);
  assert.equal(going.recommended, 0);
  assert.match(going.why, /已经按推荐「通过」先往下做了/);
  // the module waiting for acceptance carries its waiting card's options and recommendation (here: send it back)
  assert.equal(accept.recommended, 1);
  assert.equal(accept.options[1].act.card, 4);
  assert.match(accept.why, /数字不对/);
  // starting work needs the native dialog: the card takes the person there, it does not approve
  assert.deepEqual(outline.options.map(o => o.act.do), ['open']);
  assert.equal(outline.recommended, 0);
  for (const c of cards) assert.ok(c.why, c.kind + ' says why');
  const reply = pending.replyFor(cards, view.items.length);
  assert.match(reply, /有 3 件事等你处理/);
  assert.match(reply, /推荐：不通过，退回重做/, 'the phone only sees words: the recommendation is in them too');
});

test('a split review is not pushed one way, and nothing waiting says so', () => {
  const c = pending.cardFor({ id: 'x', kind: 'review-split', label: '请决定这条意见听谁的', text: '要不要加缓存', planner: '加', critic: '不加', plannerBy: 'Claude', criticBy: 'Gemini' });
  assert.equal(c.recommended, null);
  assert.deepEqual(c.options.map(o => o.act.value), ['planner', 'critic']);
  assert.match(pending.replyFor([c]), /要你判断/);
  assert.match(pending.replyFor([]), /现在没有要你处理的事/);
});

test('what is kept in the conversation is cleaned', () => {
  const [kept] = pending.cleanCards([{ id: 'p:r1:decision:3', kind: 'decision', request: 'r1', question: 'q', why: 'w', recommended: 7, secret: '/Users/x',
    options: [{ label: '通过', consequence: 'c', act: { do: 'answer', card: 3, choice: 0, why: false, extra: 1 } },
      { label: '坏的', consequence: 'c', act: { do: 'rm -rf' } }, { label: '去看', consequence: 'c', act: { do: 'open', url: 'x' } }] }]);
  assert.equal(kept.secret, undefined);
  assert.deepEqual(kept.options.map(o => o.act), [{ do: 'answer', card: 3, choice: 0, why: false }, { do: 'open' }]);
  assert.equal(kept.recommended, null);
  assert.deepEqual(pending.cleanCards([{ id: '', options: [] }, null, 'x']), []);
  assert.equal(pending.mentionsPending('目前有 2 件事等你处理：……'), true);
  assert.equal(pending.mentionsPending('都在跑，没什么事。'), false);
});

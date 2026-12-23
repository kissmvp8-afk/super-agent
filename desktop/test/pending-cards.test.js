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

test('a long card says it in a line or two and keeps the whole of it to open (2026-12-04)', () => {
  const reason = '在公开驾驶视频上训练 YOLO 并报出高分已有直接先例。更有论文价值的问题是跨人员能否保持。\n（核对提示：调研判断中的「95.69%」在对应出处未找到可核对的实测值）';
  const suggestion = '建议题目改为《YOLO 哈欠检测的跨被试与遮挡评估》。先验收 YawDD+ 的嘴框、原视频和人员映射；固定 YOLO11n、通用预训练权重和训练预算。';
  const v = pending.cardFor({ id: 'p:r1:field-verdict:', kind: 'field-verdict', floorName: '1 楼 · 调研层', verdict: 'pivot',
    label: '读完 20 篇最新论文，建议换个角度再做，要继续吗', reason, suggestion, text: 'cut…' });
  assert.equal(v.question, '读完 20 篇最新论文，建议换个角度再做。新角度：建议题目改为《YOLO 哈欠检测的跨被试与遮挡评估》。（有 1 处数字待核对，见详情）');
  assert.equal(v.why, '在公开驾驶视频上训练 YOLO 并报出高分已有直接先例。');
  assert.match(v.detail, /评估理由：.*跨人员能否保持/s);
  assert.match(v.detail, /95\.69%/);
  assert.match(v.detail, /新角度：.*固定 YOLO11n/s);

  // a ticket in plain words: who found what, who is asked to do what, and what happens on yes; the jargon goes to the detail
  const t = pending.cardFor({ id: 'p:t1', kind: 'ticket', label: '请确认这张递单', floorName: '1 楼 · 调研层', fromName: '2 楼 · 实验层',
    ticketKind: 'check', why: '论文报的分数没给复现条件，没法比。', text: '请向申请方索取基线名称、代码版本、数据集版本与划分、硬件、种子。' });
  assert.equal(t.question, '「2 楼 · 实验层」做事时发现：论文报的分数没给复现条件，没法比。想请「1 楼 · 调研层」核对一份结果，要同意吗？');
  assert.match(t.options[0].consequence, /结果自动送回「2 楼 · 实验层」/);
  assert.match(t.detail, /^递单原文：请向申请方索取基线名称/);

  // any other long question: the first sentence on the card, the whole under the detail; the detail survives being stored
  const long = pending.cardFor({ id: 'p:x', kind: 'pivot', label: '会审建议回头', text: '第三轮的数字说明原假设不成立。' + '细节'.repeat(80) });
  assert.equal(long.question, '会审建议回头');
  assert.match(long.detail, /原假设不成立/);
  assert.equal(pending.cleanCards([long])[0].detail, long.detail);
});

test('asking about one floor only lists what waits on that floor, not the whole project', () => {
  const floors = [{ id: 'f1', level: 1, name: '调研层', template: 'survey', state: 'active' }, { id: 'f2', level: 2, name: '研究层', template: 'research', state: 'active' }];
  const ask = '研究层在等我决定什么？';
  assert.equal(pending.isPendingAsk(ask), true);
  const scope = intents.floorIn(ask, floors, null);
  assert.equal(scope.id, 'f2');
  const items = [{ id: 'a', floor: 'f1' }, { id: 'b', floor: 'f2' }, { id: 'c', floor: 'f1' }, { id: 'd', floor: null }];
  assert.deepEqual(pending.onFloor(items, scope).map(i => i.id), ['b']);
  assert.deepEqual(pending.onFloor(items, intents.floorIn('2楼有什么要我处理的', floors, null)).map(i => i.id), ['b']);
  // no floor named: still the whole project
  assert.equal(intents.floorIn('有什么要我处理的？', floors, null), null);
  assert.equal(pending.onFloor(items, null).length, 4);
  // the reply says which floor it is about
  const c = pending.cardFor({ id: 'x', kind: 'review-split', label: '请决定', text: 't', planner: 'p', critic: 'c' });
  assert.match(pending.replyFor([c], 1, '', '2 楼「研究层」'), /^2 楼「研究层」 有 1 件事等你处理/);
  assert.match(pending.replyFor([], 0, '', '2 楼「研究层」'), /2 楼「研究层」这一层现在没有要你处理的事/);
});

test('等你选下一轮 carries the round\'s own options, and stopping there ends the line', () => {
  const need = { kind: 'choose', words: '等你选下一轮方案', round: 3, fork: { recommended: 0, options: [{ title: '补跑对照', what: '约 20 分钟', stop: false }, { title: '到这里为止', what: '交给写作层', stop: true }] } };
  const view = districtView([{ folder: '/p', name: 'p', items: [], brief: { floors: [{ id: 'r', name: '研究层', template: 'research', level: 2, rooms: [{ id: 'q1', need }] }] } }], { planningNow: [] });
  const c = pending.cardsFor(view.items, []).find(x => x.kind === 'choose');
  assert.deepEqual(c.options.map(o => o.act), [{ do: 'choose', value: { pick: 0 } }, { do: 'choose', value: { end: true } }]);
  assert.equal(c.recommended, 0);
});

test('a project card that waits for the person is on the home page too, until it is confirmed (2026-12-23)', () => {
  const { projectId } = require('../src/attention');
  const at = { project: projectId('/p'), id: 'project-1', title: '疲劳检测', missing: ['怎么算成功'], prepared: true, ready: false, reply: '准确率要多少？', moveTo: null };
  const see = (card, archived = false) => {
    const raw = [{ folder: '/p', name: 'p', items: [], archived, brief: { floors: [] } }];
    const view = districtView(raw, { planningNow: [], projectCards: card ? [card] : [] });
    return pending.homeCards(view.items, raw);
  };
  const [short] = see(at);
  assert.match(short.question, /还差「怎么算成功」/);
  assert.equal(short.projectName, 'p');
  assert.deepEqual(short.options.map(o => o.act), [{ do: 'open' }]);   // confirming stays on the card itself
  assert.match(see({ ...at, missing: [], ready: true })[0].question, /整理好了，确认后/);
  assert.match(see({ ...at, prepared: false })[0].question, /还没整理好/);
  assert.match(see({ ...at, moveTo: { name: '旧课题', reason: '同一批资料' } })[0].question, /「旧课题」的延续/);
  assert.deepEqual(see(null), []);
  assert.deepEqual(see(at, true), []);
  assert.deepEqual(see({ ...at, project: 'other' }), []);
});

test('once the project is built the answer above it no longer asks for a confirmation', () => {
  const { settled } = require('../src/renderer/answer-parts');
  assert.equal(settled('好的，另起一个新项目。目前核心想法已经清楚，你可以直接在确认卡上点确认来建新项目，具体的由项目总管来拆解。'), '好的，另起一个新项目。');
  assert.equal(settled('请点卡片下方的按钮确认。'), '好，这个想法已经建成项目了。');
  assert.equal(settled('准确率先按 95% 算。\n我建议先跑基线。'), '准确率先按 95% 算。\n我建议先跑基线。');
});

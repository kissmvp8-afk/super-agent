'use strict';
// 决定卡片 (docs/desktop-decision-cards.md): one shape for the computer, the phone and the 待你处理 board.
const test = require('node:test');
const assert = require('node:assert/strict');
const { cardView, openCards, goingNeeds, cleanAnswer, exampleSpec, resultOf, nextExample, standing, exampleCard, acceptance, differences } = require('../src/decision-cards');
const { runTrials, pageMap, exampleTrials } = require('../src/browser-trials');
const { SHIPPING, PAGE } = require('./example-shipping');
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

// ---- 实例澄清 (1B): 「包邮门槛设在 100 元，优惠券也能用」 --------------------------------------------------------------------------------
const spec = exampleSpec(SHIPPING);
// ask until nothing is left to ask; person(given): what they say about one order
function ask(person, of = spec) {
  const answers = [];
  for (let given; (given = nextExample(of, answers));) { assert.ok(answers.length < 9, 'it ends'); answers.push({ given, result: person(given) }); }
  return answers;
}
const orders = () => { const out = []; for (let g = 95; g <= 105; g++) for (let c = 0; c <= 5; c++) out.push({ 商品金额: g, 优惠券: c }); return out; };

test('66 orders, 4 readings: whichever one the person has in mind, two examples tell which, and it says the same on every order', () => {
  assert.equal(orders().length, 66);
  assert.equal(spec.rules.length, 4);
  const paths = spec.rules.map(mind => {
    const answers = ask(given => resultOf(mind, given));
    assert.deepEqual(standing(spec, answers), [mind]);
    const accept = acceptance(spec, answers);
    assert.equal(accept.words, mind.text);
    for (const order of orders()) assert.equal(resultOf(accept.rule, order), resultOf(mind, order));
    // 102 with 3 off was never asked: before the coupon it is free, after it is not
    assert.equal(resultOf(accept.rule, { 商品金额: 102, 优惠券: 3 }), /用券前/.test(mind.text) ? '包邮' : '收运费');
    return answers.map(a => a.given.商品金额 + '-' + a.given.优惠券 + ' ' + a.result);
  });
  assert.deepEqual(paths, [['100-0 包邮', '100-1 包邮'], ['100-0 收运费', '101-1 包邮'], ['100-0 包邮', '100-1 收运费'], ['100-0 收运费', '101-1 收运费']]);
});

// a page that does the sum: fill, click, and the words it shows
async function play(accept, rule, words = PAGE.see) {
  const page = pageMap(accept, PAGE);
  let boxes = {}, shown = '';
  return runTrials(exampleTrials(accept, page), { reset: () => { boxes = {}; shown = '满 100 元包邮'; }, reload: async () => 'ok', perform: async step => {
    if (step.op === 'fill') boxes[step.target] = Number(step.value);
    else if (step.op === 'click') shown += words[resultOf(rule, { 商品金额: boxes['商品金额（元）'], 优惠券: boxes['优惠券（元）'] })];
    else if (step.op === 'see') return shown.includes(step.text) ? 'ok' : '找不到预期文字';
    else return shown.includes(step.text) ? '页面上还写着它' : 'ok';
    return 'ok';
  } });
}
test('what was settled plays back: the right page passes, each reading that was turned down fails, and so does a page that always says the same', async () => {
  for (const mind of spec.rules) {
    const accept = acceptance(spec, ask(given => resultOf(mind, given)));
    assert.equal(accept.cases.filter(c => c.said).length, 2, 'only two were said by the person, the rest say so');
    assert.deepEqual([...new Set(accept.cases.map(c => c.expect))].sort(), ['包邮', '收运费'].sort());
    const good = await play(accept, mind);
    assert.ok(good.length === accept.cases.length && good.every(r => r.passed), JSON.stringify(good));
    assert.match(good[0].steps.join(' → '), /在「商品金额（元）」填入「100」 → 在「优惠券（元）」填入「0」 → 点「算运费」 → 看到「.*」 → 没有「.*」/);
    for (const other of spec.rules) if (other !== mind) assert.ok((await play(accept, other)).some(r => !r.passed), other.text + ' passed as ' + mind.text);
    const both = '本单免运费，本单运费 10 元';
    assert.ok((await play(accept, mind, { 包邮: both, 收运费: both })).every(r => !r.passed));
  }
  const accept = acceptance(spec, ask(given => resultOf(spec.rules[0], given)));
  assert.throws(() => pageMap(accept, { ...PAGE, see: { 包邮: '包邮', 收运费: '不包邮' } }), /不能互相包含/);
  assert.throws(() => pageMap(accept, { ...PAGE, click: '' }), /哪个按钮/);
});

test('a clear request asks nothing: one reading, readings that never differ, or examples the request already gives', () => {
  const [before, , after] = SHIPPING.rules;
  assert.equal(nextExample(exampleSpec({ ...SHIPPING, rules: [after] })), null);
  assert.equal(acceptance(exampleSpec({ ...SHIPPING, rules: [after] })).words, after.text);
  const twice = exampleSpec({ ...SHIPPING, rules: [before, { ...before, text: '99 元以上包邮', if: [{ sum: { 商品金额: 1 }, op: '>', value: 99 }] }] });
  assert.equal(nextExample(twice), null, 'the same on every whole amount');
  assert.equal(nextExample(exampleSpec({ ...SHIPPING, rules: [before, after], known: [{ given: { 商品金额: 100, 优惠券: 1 }, result: '收运费' }] })), null);
  // two questions are what these four need, not a limit for every request
  const steps = exampleSpec({ ...SHIPPING, rules: [96, 97, 98, 99, 100, 101].map(n => ({ text: '满 ' + n, if: [{ sum: { 商品金额: 1 }, op: '>=', value: n }], result: '包邮', otherwise: '收运费' })) });
  assert.equal(ask(given => resultOf(steps.rules[2], given), steps).length, 3);
});

test('the card says the example, the results and what it is about; a choice such as 会员 is an example too', () => {
  const card = exampleCard(spec, nextExample(spec));
  assert.equal(card.message, '商品金额 100 元、优惠券 0 元：包邮还是收运费？');
  assert.deepEqual([card.buttons, card.free], [['包邮', '收运费', '都不对'], 2]);
  assert.match(card.detail, /^例子：商品金额 100 元、优惠券 0 元\n结果：选「包邮」，就是用券前满 100 就包邮，或者用券后满 100 才包邮；.*\n适用条件：普通订单；核对的范围是商品金额 95 到 105 元、优惠券 0 到 5 元$/);
  const member = exampleSpec({ ...SHIPPING, inputs: [SHIPPING.inputs[0], { name: '会员', choices: ['否', '是'] }], rules: [
    { text: '满 100 包邮', if: [{ sum: { 商品金额: 1 }, op: '>=', value: 100 }], result: '包邮', otherwise: '收运费' },
    { text: '会员才包邮', if: [{ input: '会员', value: '是' }], result: '包邮', otherwise: '收运费' }] });
  assert.equal(exampleCard(member, nextExample(member)).message, '商品金额 100 元、会员 否：包邮还是收运费？');
  assert.throws(() => pageMap(member, PAGE), /去掉 page/);
  // a ledger card may carry one, bounded like the rest
  const view = cardView({ number: 1, module: 0, question: 'q', options: OPTIONS, recommended: 0, status: 'going', example: { ...card.example, given: 'x'.repeat(999), secret: '/Users/x' } });
  assert.deepEqual(Object.keys(view.example), ['topic', 'given', 'result', 'when']);
  assert.equal(view.example.given.length, 200);
});

test('readings that do not hold together are refused with what to change', () => {
  for (const [over, words] of [[{ topic: ' ' }, /topic/], [{ results: ['包邮'] }, /两种不同的结果/], [{ results: ['包邮', '都不对'] }, /两种不同的结果/], [{ rules: [] }, /1 到 6/],
    [{ inputs: [{ name: '商品金额', from: 0, to: 99999 }] }, /范围太大/], [{ rules: [{ ...SHIPPING.rules[0], if: [{ sum: { 邮编: 1 }, op: '>=', value: 1 }] }] }, /输入的名字/],
    [{ rules: [{ ...SHIPPING.rules[0], if: [{ sum: { 商品金额: 1 }, op: 'constructor', value: 1 }] }] }, /op/], [{ known: [{ given: { 商品金额: 100 }, result: '包邮' }] }, /known/]]) {
    assert.throws(() => exampleSpec({ ...SHIPPING, ...over }), words);
  }
});

test('two decisions on one thing: where they differ, by the simplest example', () => {
  const settle = mind => acceptance(spec, ask(given => resultOf(mind, given)));
  const [before, , after] = spec.rules.map(settle);
  assert.deepEqual(differences(before, settle(spec.rules[0])), []);
  assert.deepEqual(differences(before, after)[0], { given: '商品金额 100 元、优惠券 1 元', was: '包邮', now: '收运费' });
});

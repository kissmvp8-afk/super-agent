'use strict';
// 决定账本·项目这一级（decision-log.js）: a 请你定夺 card answered in the chat is kept per project, newest first; a cancel is not a decision.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const ChatAsk = require('../src/chat-ask');
const DecisionLog = require('../src/decision-log');

test('answered asks are kept per project with the one taken and the one the card leaned to; a cancel is not kept', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlog-'));
  const file = path.join(dir, 'decisions.json');
  let t = 1000;
  const log = DecisionLog.create({ file, now: () => t });
  const dialog = { showMessageBox: async () => ({ response: 1 }) };
  const win = { isDestroyed: () => false, isFocused: () => true, flashFrame() {}, focus() {}, webContents: { id: 7, isDestroyed: () => false } };
  const ask = ChatAsk.create({ dialog, getWindow: () => win, send() {}, now: () => t, onAnswer: (v, i, via) => log.add('/p/a', v, i, via) });
  ask.ready(7);
  const first = ask.dialog.showMessageBox(win, { message: '开工吗？', buttons: ['开工', '先不了'], defaultId: 0, cancelId: 1 });
  const [card] = ask.list();
  t += 500; ask.input();
  ask.answer(card.id, 1);
  await first;
  ask.dialog.showMessageBox(win, { message: '合并吗？', buttons: ['合并', '先不了'], defaultId: 0, cancelId: 1 });
  ask.cancelAll();
  assert.deepEqual(log.list('/p/a'), [{ q: '开工吗？', options: ['开工', '先不了'], chosen: 1, rec: 0, at: 1500, no: 1 }]);
  assert.deepEqual(log.list('/p/b'), []);
  assert.deepEqual(DecisionLog.create({ file }).list('/p/a').length, 1, 'kept on disk');
  for (let i = 0; i < DecisionLog.KEEP + 5; i++) log.add('/p/a', { message: 'q' + i, buttons: ['好'], defaultId: 0 }, 0);
  assert.equal(log.list('/p/a', 99).length, DecisionLog.KEEP);
  assert.equal(log.list('/p/a')[0].q, 'q' + (DecisionLog.KEEP + 4), 'newest first');
  assert.equal(log.add('', { buttons: ['x'] }, 0), null);
  assert.equal(log.add('/p/a', { buttons: ['x'] }, 3), null);
});

// ---- 实例澄清 (1B) through the real cards: chat-ask.js, server-tools.js, lead-tools.js and this log ------------------------------------
const { ServerTools } = require('../src/server-tools');
const { LeadTools } = require('../src/lead-tools');
const { SHIPPING, PAGE } = require('./example-shipping');

function desk(t, { handsOff = () => false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dlog-ex-')), file = path.join(dir, 'decisions.json');
  let now = 1000;
  const log = DecisionLog.create({ file, now: () => now });
  const win = { isDestroyed: () => false, isFocused: () => true, flashFrame() {}, focus() {}, webContents: { id: 7, isDestroyed: () => false } };
  const ask = ChatAsk.create({ dialog: { showMessageBox: async () => assert.fail('native') }, getWindow: () => win, send() {}, now: () => now,
    onAnswer: (v, i, via, { folder, said }) => log.add(folder, v, i, via, said) });
  ask.ready(7);
  const tools = new ServerTools({ file: path.join(dir, 's.json'), dir: path.join(dir, 'bridge'), pickMs: 5000, machines: {}, store: { list: () => [], ledger: { data: () => ({ active: [], queue: [] }) } },
    pick: ChatAsk.picker(options => ask.dialog.showMessageBox(win, options)) });
  t.after(() => { tools.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const lead = new LeadTools({ on: () => true, handsOff, log }), cards = [];
  // one step of the writing AI asking about it; person(card): [index, words] on the computer, or with 'phone' on the phone
  async function step(args, person, more = {}) {
    const run = { scope: 'r1\n' + Math.random() }, one = lead.forStep({ name: '算运费', folder: '/p/shop', request: 'r1', module: 0, cwd: dir, ...more });
    let done = false;
    const answer = one.call(more.tool || 'ask_example', args, tools.door(run)).finally(() => { done = true; });
    answer.catch(() => {});
    while (!done) {
      const [card] = ask.list();
      if (!card) { await new Promise(r => setImmediate(r)); continue; }
      cards.push(card);
      now += 500; ask.input();
      const [index, words = null, via = 'page'] = person(card);
      ask.answer(card.id, index, via, null, false, words);
      await new Promise(r => setImmediate(r));
    }
    return answer;
  }
  return { dir, file, log, lead, cards, step, reload: () => DecisionLog.create({ file }) };
}
const pays = after => card => { const [, amount, coupon] = card.message.match(/商品金额 (\d+) 元、优惠券 (\d+) 元/).map(Number); return [(after ? amount - coupon : amount) >= 100 ? 0 : 1]; };

test('two clicks settle the rule: it is kept with its examples, and played back on the page of that module', async t => {
  const s = desk(t);
  const told = await s.step({ ...SHIPPING, page: PAGE }, pays(true));
  assert.deepEqual(s.cards.map(c => c.buttons), [['包邮', '收运费', '都不对', '你来定'], ['包邮', '收运费', '都不对', '你来定']]);
  assert.match(told, /按这个做：用券后满 100 才包邮（商品金额 − 优惠券 ≥ 100 → 包邮；其他 → 收运费）/);
  assert.match(told, /\* 商品金额 100 元、优惠券 1 元 → 收运费/);
  const [last, first] = s.reload().list('/p/shop', Infinity);
  assert.deepEqual(first.example, { topic: '包邮门槛', given: '商品金额 100 元、优惠券 0 元', result: '包邮', when: '普通订单；核对的范围是商品金额 95 到 105 元、优惠券 0 到 5 元' });
  assert.equal(last.rule, '用券后满 100 才包邮');
  assert.equal(s.log.list('/p/shop')[0].accept, undefined, 'a page gets the words, not the data');
  const trials = s.lead.trialsFor('/p/shop', { request: 'r1', module: 0 });
  assert.equal(trials.length, last.accept.cases.length);
  assert.deepEqual(trials[1].steps, [{ op: 'fill', target: '商品金额（元）', value: '100' }, { op: 'fill', target: '优惠券（元）', value: '1' }, { op: 'click', target: '算运费' }, { op: 'see', text: '本单运费 10 元' }, { op: 'gone', text: '本单免运费' }]);
  assert.deepEqual(s.lead.trialsFor('/p/shop', { request: 'r1', module: 1 }), []);
  // settled is settled: asked again, by another step, no card comes up; forgetting it (the memory page) opens it again
  s.cards.length = 0;
  assert.match(await s.step(SHIPPING, () => assert.fail('asked again')), /之前已经定过/);
  s.log.forget('/p/shop', last.at);
  await s.step(SHIPPING, pays(false));
  assert.equal(s.cards.length, 2);
});

test('a clear request, and one where everything was handed over, bring up no card', async t => {
  const s = desk(t), never = () => assert.fail('a card came up');
  assert.match(await s.step({ ...SHIPPING, rules: [SHIPPING.rules[2]], recommended: 1 }, never), /只有一种理解/);
  assert.deepEqual(s.log.list('/p/shop'), [], 'nothing the person did not say is put in their name');
  const free = desk(t, { handsOff: () => true });
  assert.match(await free.step(SHIPPING, never), /交给你了/);
});

test('都不对 goes back to the person\'s own words, with or without them; 你来定 goes by the recommendation and settles nothing', async t => {
  const s = desk(t);
  assert.match(await s.step(SHIPPING, () => [2, '  都不对，会员免邮 ']), /原话是：「都不对，会员免邮」。请按这句话做/);
  assert.equal(s.log.list('/p/shop')[0].said, '都不对，会员免邮');
  assert.equal(s.log.list('/p/shop')[0].example.result, '');
  assert.match(await s.step(SHIPPING, () => [2]), /没有写原因.*自己的话说一遍/);
  assert.match(await s.step(SHIPPING, () => [3]), /用户让你来定。请按「用券后满 100 才包邮」做/);
  // the first answer already turned the recommendation down: what is left of the others is taken
  let n = 0;
  assert.match(await s.step(SHIPPING, () => [n++ ? 3 : 1]), /用户让你来定。请按「用券前超过 100 才包邮」做/);
  assert.equal(s.log.standing('/p/shop', '包邮门槛'), null);
  assert.equal(s.cards.length, 5);
});

test('a decision that says something else keeps the earlier one and shows where they differ; only the person changes it', async t => {
  const s = desk(t), known = [{ given: { 商品金额: 100, 优惠券: 1 }, result: '收运费' }];
  await s.step(SHIPPING, pays(false));
  const was = s.log.standing('/p/shop', '包邮门槛'), before = s.log.list('/p/shop', Infinity);
  assert.equal(was.words, '用券前满 100 就包邮');
  s.cards.length = 0;
  // later words say 100 with 1 off is charged
  const keep = await s.step({ ...SHIPPING, known }, card => (/不一样/.test(card.message) ? [0] : pays(true)(card)));
  const clash = s.cards.at(-1);
  assert.deepEqual([clash.message, clash.buttons, clash.cancelId], ['「包邮门槛」和你之前定的不一样，要改吗？', ['保留原来的', '改成这次的'], 0]);
  assert.match(clash.detail, /^原来：用券前满 100 就包邮\n这次：用券后满 100 才包邮\n例子：商品金额 100 元、优惠券 1 元\n结果：原来 包邮，这次 收运费\n适用条件：/);
  assert.match(keep, /用户保留了原来的。\n「包邮门槛」按这个做：用券前满 100 就包邮/);
  assert.deepEqual(s.log.standing('/p/shop', '包邮门槛'), was);
  const [row, ...rest] = s.reload().list('/p/shop', Infinity);
  assert.deepEqual(row.against[0], { given: '商品金额 100 元、优惠券 1 元', was: '包邮', now: '收运费' });
  assert.deepEqual(rest.slice(-before.length), JSON.parse(JSON.stringify(before)), 'the earlier rows are as they were');
  // taking the new one adds to the log as well; forgetting it brings the earlier one back
  assert.match(await s.step({ ...SHIPPING, known }, card => (/不一样/.test(card.message) ? [1] : pays(true)(card))), /按这个做：用券后满 100 才包邮/);
  assert.equal(s.log.standing('/p/shop', '包邮门槛').words, '用券后满 100 才包邮');
  s.log.forget('/p/shop', s.log.list('/p/shop')[0].at);
  assert.equal(s.log.standing('/p/shop', '包邮门槛').words, '用券前满 100 就包邮');
});

test('a matter of taste is kept as a preference with the picture that was chosen, and nothing is made of it to check', async t => {
  const s = desk(t);
  fs.writeFileSync(path.join(s.dir, 'a.png'), 'A'); fs.writeFileSync(path.join(s.dir, 'b.png'), 'B');
  const taste = { question: '哪种卡片好看？', options: ['留白多', '紧凑'], recommended: 1, why: '更清楚', look: true, shots: ['a.png', 'b.png'] };
  assert.match(await s.step(taste, () => [1], { tool: 'ask_user' }), /用户选了「紧凑」/);
  const [row] = s.log.list('/p/shop', Infinity);
  assert.equal(row.look, true);
  assert.equal(fs.readFileSync(path.join(s.dir, 'decision-shots', row.shot), 'utf8'), 'B');
  assert.equal(row.rule ?? row.accept, undefined);
  assert.deepEqual(s.lead.trialsFor('/p/shop', { request: 'r1', module: 0 }), []);
  s.log.forget('/p/shop', row.at);
  assert.deepEqual(fs.readdirSync(path.join(s.dir, 'decision-shots')), []);
  await s.step({ ...taste, shots: ['../../etc/passwd', '/etc/hosts.png'] }, () => [0], { tool: 'ask_user' });
  assert.equal(s.log.list('/p/shop')[0].shot, undefined, 'only a picture of the step\'s own folder');
});

test('everyday answers never push out what was settled', () => {
  let at = 0;
  const log = DecisionLog.create({ now: () => ++at });
  log.add('/p', { message: '例', buttons: ['包邮', '收运费'], example: { topic: '包邮门槛', given: '100' } }, 0);
  log.settle('/p', { topic: '包邮门槛', words: '满 100' });
  for (let i = 0; i < DecisionLog.KEEP + 5; i++) log.add('/p', { message: '开工吗？', buttons: ['开工', '先不了'] }, 0);
  assert.equal(log.list('/p', Infinity).length, DecisionLog.KEEP + 1);
  assert.equal(log.standing('/p', '包邮门槛').words, '满 100');
});

test('the computer and the phone get the same card, and the phone\'s answer means the same', async t => {
  const s = desk(t);
  const viaPhone = await s.step({ ...SHIPPING, page: PAGE }, card => [pays(true)(card)[0], null, 'phone']);
  const rows = s.log.list('/p/shop', Infinity);
  const d = desk(t);
  assert.equal(await d.step({ ...SHIPPING, page: PAGE }, pays(true)), viaPhone);
  const same = ({ at: _, phone, ...row }) => row;
  assert.ok(rows.every(r => r.phone));
  assert.deepEqual(rows.map(same), d.log.list('/p/shop', Infinity).map(same));
  const plain = ({ id: _, at: __, ...card }) => card;
  assert.deepEqual(s.cards.map(plain), d.cards.map(plain));   // phone.test.js: what goes over the line to it
});

test('ask_user: the choice made, or what the person said instead, is kept; their own words are not counted as 照推荐', async t => {
  const d = desk(t), ask = { question: '导出成哪种表格？', options: ['Excel', 'CSV', 'PDF', '图片'], recommended: 1, why: '大多数人能打开' };
  const text = await d.step(ask, card => [card.free, '两种都要'], { tool: 'ask_user' });
  assert.match(text, /自己说：「两种都要」/);
  const [kept] = d.log.list('/p/shop');
  assert.equal(kept.said, '两种都要');
  assert.notEqual(kept.chosen, kept.rec);
  assert.deepEqual(kept.options.slice(0, 4), ask.options, 'the choices that were given stay readable');
  await d.step({ ...ask, question: '用哪种字体？' }, () => [1, null, 'phone'], { tool: 'ask_user' });
  assert.equal(d.log.list('/p/shop')[0].chosen, 1);
  const free = desk(t, { handsOff: () => true });
  assert.match(await free.step(ask, () => assert.fail('asked'), { tool: 'ask_user' }), /推荐的「Excel」/);
  assert.equal(free.cards.length, 0, 'nothing was put to the person');
});

'use strict';
// 对话框里的权限请求 (chat-ask.js): the questions that need the person's yes become cards in the chat box, and only a real click
// there answers them; a page that is not ready, or a test that stubs the dialog, keeps the old native dialog.
const test = require('node:test');
const assert = require('node:assert/strict');
const ChatAsk = require('../src/chat-ask');

function setup({ ready = true } = {}) {
  let t = 1000;
  const sent = [];
  const natives = [];
  const dialog = { showMessageBox: async (...args) => { natives.push(args); return { response: 1 }; }, showOpenDialog: async () => ({ canceled: true }) };
  const win = { isDestroyed: () => false, isFocused: () => true, flashFrame() {}, focus() {}, webContents: { id: 7, isDestroyed: () => false } };
  const ask = ChatAsk.create({ dialog, getWindow: () => win, send: (c, p) => sent.push([c, p]), now: () => t });
  if (ready) ask.ready(7);
  return { ask, dialog, win, sent, natives, tick: ms => { t += ms; }, now: () => t };
}

test('a question becomes a card in the chat box, and a real click answers it', async () => {
  const s = setup();
  const answer = s.ask.dialog.showMessageBox(s.win, { type: 'question', message: '开工吗？', detail: '细节', buttons: ['开工', '先不了'], defaultId: 1, cancelId: 1 });
  const [card] = s.ask.list();
  assert.equal(card.message, '开工吗？');
  assert.equal(card.level, 'ask');
  assert.deepEqual(card.buttons, ['开工', '先不了']);
  assert.equal(s.sent.at(-1)[0], 'ask:changed');
  assert.equal(s.natives.length, 0, 'no native dialog');
  s.tick(500); s.ask.input();
  assert.equal(s.ask.answer(card.id, 0), true);
  assert.deepEqual(await answer, { response: 0, checkboxChecked: false });
  assert.deepEqual(s.ask.list(), []);
  assert.throws(() => s.ask.answer(card.id, 0), /已经答过/, 'answered once only');
});

test('the page alone cannot answer: no real input, too soon, a stale input, an index out of range, an unknown id', () => {
  const s = setup();
  s.ask.dialog.showMessageBox(s.win, { message: '放进去？', buttons: ['放进去', '先不了'], cancelId: 1 });
  const [card] = s.ask.list();
  s.tick(500);
  assert.throws(() => s.ask.answer(card.id, 0), /点卡片上的按钮/, 'no click at all');
  s.ask.input();
  assert.throws(() => s.ask.answer(card.id, 2), /refused/);
  assert.throws(() => s.ask.answer(card.id, -1), /refused/);
  assert.throws(() => s.ask.answer('f'.repeat(24), 0), /不在了/);
  assert.throws(() => s.ask.answer('../x', 0), /refused/);
  s.tick(ChatAsk.INPUT_FRESH_MS + 1);
  assert.throws(() => s.ask.answer(card.id, 0), /点卡片上的按钮/, 'the click was long ago');

  const t = setup();
  t.ask.input();   // a click that was already on its way when the card appeared
  t.ask.dialog.showMessageBox(t.win, { message: '开工吗？', buttons: ['开工', '先不了'] });
  t.tick(100); t.ask.input();
  assert.throws(() => t.ask.answer(t.ask.list()[0].id, 0), /点卡片上的按钮/, 'the card must stand a moment first');
});

test('the phone answers red lines too; feishu never does', async () => {
  const s = setup();
  const back = s.ask.dialog.showMessageBox(s.win, { type: 'warning', message: '退回到上一版？', buttons: ['确认退回', '先不了'], cancelId: 1 });
  const ordinary = s.ask.dialog.showMessageBox(s.win, { message: '公开这条经验？', buttons: ['公开', '取消'], cancelId: 1 });
  const [red, ask] = s.ask.list();
  assert.equal(red.level, 'red');
  assert.throws(() => s.ask.answer(red.id, 0, 'feishu'), /电脑或手机/);
  assert.equal(s.ask.answer(red.id, 0, 'phone'), true);
  assert.equal((await back).response, 0);
  assert.equal(s.ask.answer(ask.id, 0, 'phone'), true);
  assert.equal((await ordinary).response, 0);
});

test('not ready, too many, asked for native, or a stubbed dialog: the native dialog as before', async () => {
  const s = setup({ ready: false });
  assert.equal((await s.ask.dialog.showMessageBox(s.win, { message: 'a', buttons: ['好', '不'] })).response, 1);
  assert.equal(s.natives.length, 1);
  const r = setup();
  await r.ask.dialog.showMessageBox(r.win, { message: 'b', native: true });
  assert.equal(r.natives.length, 1);
  r.dialog.showMessageBox = async () => ({ response: 0, stubbed: true });   // what the e2e tests do
  assert.equal((await r.ask.dialog.showMessageBox(r.win, { message: 'c' })).stubbed, true);
  assert.equal(r.ask.list().length, 0);
  // a dialog without a window (chrome-pane) is a card too
  const c = setup();
  c.ask.dialog.showMessageBox({ type: 'warning', message: 'AI 想在网页上付款', buttons: ['让它做', '不行'], cancelId: 1 });
  assert.equal(c.ask.list()[0].message, 'AI 想在网页上付款');
  // open/save dialogs pass straight through
  assert.deepEqual(await c.ask.dialog.showOpenDialog(c.win, {}), { canceled: true });
});

test('a reload hands the page what is waiting; closing the window answers every card with its cancel', async () => {
  const s = setup();
  const one = s.ask.dialog.showMessageBox(s.win, { message: '开工吗？', buttons: ['这个项目 7 天内', '这条需求', '2 小时', '先不了'], cancelId: 3 });
  assert.equal(s.ask.ready(7).length, 1);
  s.ask.cancelAll();
  assert.equal((await one).response, 3);
  assert.deepEqual(s.ask.list(), []);
  assert.equal(s.ask.dialog.showMessageBox(s.win, { message: 'x' }) instanceof Promise, true);
  assert.equal(s.natives.length, 1, 'after the window went away it is the native dialog again');
});

test('a share card answers with the ticked things only: never one held back, never none, and closing the window is not an answer', async () => {
  const s = setup();
  const show = () => s.ask.dialog.showMessageBox(s.win, { type: 'question', message: '分享？', buttons: ['分享', '这次不了'], cancelId: 1,
    share: { foot: '公开', items: [{ kind: '模块', name: '甲', note: '', text: '全文' }, { kind: '模块', name: '乙', note: '拿不准', held: true, text: '不该出现' }] } });
  let answer = show();
  let [card] = s.ask.list();
  assert.equal(card.share.items[0].text, '全文');
  assert.equal(card.share.items[1].text, '', 'what is held back is not sent to the page');
  s.tick(500); s.ask.input();
  for (const bad of [null, [1], [2], ['0']]) assert.throws(() => s.ask.answer(card.id, 0, 'page', bad), /refused/);
  assert.throws(() => s.ask.answer(card.id, 0, 'page', []), /先勾上/);
  s.ask.answer(card.id, 0, 'page', [0, 0]);
  assert.deepEqual(await answer, { response: 0, checkboxChecked: false, picked: [0] });
  answer = show(); s.ask.cancelAll();
  assert.equal((await answer).closed, true);
});

test('以后默认分享 comes only with a yes, and only when the card offered it', async () => {
  const s = setup();
  for (const [offered, index, expected] of [[true, 0, true], [false, 0, undefined], [true, 1, undefined]]) {
    const answer = s.ask.dialog.showMessageBox(s.win, { type: 'question', message: '分享？', buttons: ['分享', '这次不了'], cancelId: 1, share: { foot: '', always: offered, items: [{ kind: '模块', name: '甲', note: '', text: '全文' }] } });
    s.tick(500); s.ask.input();
    s.ask.answer(s.ask.list()[0].id, index, 'page', [0], true);
    assert.equal((await answer).always, expected);
  }
  assert.equal(s.ask.touched(), true); s.tick(600000); assert.equal(s.ask.touched(), false);
});

test('the capsule on the desktop answers with one real tap of its own, red lines too; a click in the other window does not count', async () => {
  const s = setup();
  const answer = s.ask.dialog.showMessageBox(s.win, { type: 'warning', message: '删掉？', buttons: ['删除', '先不'], cancelId: 1 });
  const [card] = s.ask.list();
  s.ask.input('desk');
  assert.throws(() => s.ask.answer(card.id, 0, 'desk'), /直接点/, 'it had only just appeared');
  s.tick(500); s.ask.input('page');
  assert.throws(() => s.ask.answer(card.id, 0, 'desk'), /直接点/);
  assert.throws(() => s.ask.answer(card.id, 0, 'feishu'), /电脑或手机/);
  s.ask.input('desk');
  s.ask.answer(card.id, 0, 'desk');
  assert.equal((await answer).response, 0);
});

test('expired delivery answers cancel the pending question and old ids cannot be replayed after restart', async () => {
  const s = setup();
  const proposal = { proposalId: 'a'.repeat(24), targetDigest: 'b'.repeat(64), reviewDigest: 'c'.repeat(64), expiresAt: s.now() + 1000 };
  const result = s.ask.dialog.showMessageBox({ proposal, buttons: ['放进去', '先不了'], cancelId: 1 });
  assert.throws(() => setup().ask.answer(proposal.proposalId, 0, 'phone'), /不在了/);
  s.tick(1000);
  assert.throws(() => s.ask.answer(proposal.proposalId, 0, 'phone'), /已失效/);
  assert.deepEqual(await result, { response: 1, checkboxChecked: false, expired: true });
  assert.deepEqual(s.sent.at(-1), ['ask:changed', []]);
});

test('「自己说」 pressed where nothing can be written leaves the question open and asks the app\'s own card to open its line', async () => {
  const s = setup();
  const back = ChatAsk.picker(s.ask.dialog.showMessageBox)({ message: '哪种表格？', buttons: ['Excel', 'CSV', '自己说'], recommended: 0, free: 2 });
  const [card] = s.ask.list();
  assert.equal(s.ask.write(card.id), true);
  assert.equal(s.ask.list()[0].write, true);
  assert.equal(s.ask.write('nobody'), false);
  s.tick(500); s.ask.input();
  s.ask.answer(card.id, 2, 'page', null, false, '两种都要');
  assert.deepEqual(await back, { said: '两种都要' });
  s.ask.dialog.showMessageBox(s.win, { message: '开工吗？', buttons: ['开工', '先不了'], cancelId: 1 });
  assert.equal(s.ask.write(s.ask.list()[0].id), false, 'only a card that takes words');
});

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

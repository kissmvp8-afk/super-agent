'use strict';
// Receipts are bounded ids, not a second conversation; asynchronous normal chat turns reuse only their own original user message.
const test = require('node:test'), assert = require('node:assert/strict');
const chat = require('../src/design-chat');
test('receipt cleaning rejects malformed fields, bounds disk input and never evicts an unacknowledged operation', () => {
  for (const bad of [null, {}, 'text', [null, {op: {}, id: 'c-123456789012'}]]) assert.deepEqual(chat.clean(bad), []);
  const owner = {};
  for (let n = 0; n < chat.MAX_PENDING; n++) chat.remember(owner, 'operation-' + n, 'c-123456789012');
  chat.remember(owner, 'operation-0', 'c-abcdefabcdef');
  assert.equal(chat.receipt(owner, 'operation-0').id, 'c-123456789012');
  assert.throws(() => chat.remember(owner, 'one-too-many', 'c-abcdefabcdef'), /没有同步/);
  chat.acknowledge(owner, 'operation-0');
  chat.remember(owner, 'one-too-many', 'c-abcdefabcdef');
  assert.equal(chat.clean([...owner.designReceipts, ...owner.designReceipts]).length, chat.MAX_PENDING);
});
test('concurrent normal turns reuse only the matching project and exact user text, across awaits', async () => {
  const a = {id: 'c-123456789012', text: '同一句', design: {pinId: 'dp-123'}}, b = {id: 'fc-abcdefabcdef', text: '同一句'};
  await Promise.all([['project-a', a], ['project-b', b]].map(([folder, message]) => chat.run(folder, message, async () => {
    await new Promise(setImmediate);
    assert.equal(chat.feedback(folder), message === a);
    assert.equal(chat.feedback('other'), false);
    assert.equal(chat.original(folder, {role: 'user', text: '同一句'}), message);
    assert.equal(chat.original(folder, {role: 'floor', text: '同一句'}), null);
    assert.equal(chat.original(folder, {role: 'user', text: '另句话'}), null);
    assert.equal(chat.original('other', {role: 'user', text: '同一句'}), null);
  })));
  assert.equal(chat.original('project-a', {role: 'user', text: '同一句'}), null);
});

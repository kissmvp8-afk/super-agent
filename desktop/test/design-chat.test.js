'use strict';
// Retry ids come from the operation, not a second conversation; asynchronous normal chat turns reuse only their own original user message.
const test = require('node:test'), assert = require('node:assert/strict');
const chat = require('../src/design-chat');
test('a design operation always maps to the same message id in its scope, and malformed operations are refused', () => {
  const a = chat.messageId('c', 'operation-1'), b = chat.messageId('fc', 'operation-1');
  assert.match(a, /^c-[a-f0-9]{12}$/); assert.match(b, /^fc-[a-f0-9]{12}$/);
  assert.equal(chat.messageId('c', 'operation-1'), a);
  assert.notEqual(chat.messageId('c', 'operation-2'), a);
  for (const [prefix, op] of [['x', 'operation-1'], ['c', 'short'], ['c', '../bad/op'], ['c', null]]) assert.throws(() => chat.messageId(prefix, op));
  assert.equal(chat.operation({}), null);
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

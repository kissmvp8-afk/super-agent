'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { smallTalk, COORDINATOR_DEFAULT } = require('../src/coordinator');

test('greetings and thanks are answered without an AI', () => {
  assert.match(smallTalk('你好'), /我在/);
  assert.match(smallTalk('在吗？'), /我在/);
  assert.match(smallTalk('谢谢'), /不客气/);
  assert.match(smallTalk('好的', { role: 'coordinator', kind: 'answer', text: '已经开工了。' }), /有新情况/);
  assert.match(smallTalk('收到！', null), /有新情况/);
});

test('an 「好的」 that answers the 总管\'s question goes to the AI', () => {
  assert.equal(smallTalk('好的', { role: 'coordinator', kind: 'answer', text: '要我记住这条吗？' }), null);
  assert.equal(smallTalk('可以', { role: 'coordinator', kind: 'propose', text: '我列了三条建议' }), null);
  assert.equal(smallTalk('好', { role: 'coordinator', kind: 'route-ask', text: '补进还是另起' }), null);
  // a greeting is still a greeting
  assert.match(smallTalk('你好', { role: 'coordinator', kind: 'answer', text: '要我记住这条吗？' }), /我在/);
});

test('anything with content is not small talk', () => {
  for (const s of ['好的，把按钮改成蓝色', '谢谢，再加一个导出功能', '进度怎么样', '你好，帮我查一下文献', '可以开始训练了吗', '好的吧那就这样做吧'])
    assert.equal(smallTalk(s), null, s);
});

test('routine 总管 turns think at the Low level (2026-12-05)', () => {
  assert.equal(COORDINATOR_DEFAULT.model, 'gemini-4-hydrogen-low');
});

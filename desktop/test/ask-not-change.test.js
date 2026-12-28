'use strict';
// 提问不再被当成改需求（2026-12-24 实测）：问号在句子中间、后面跟着「只回答我」，以前会出「补进还是另起」的卡片而不回答。
const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../src/coordinator');
const { floorPrompt } = require('../src/floor-talk');

const SAID = '你在论文封面图上写了什么字？只回答我，不要改计划，也不要新开任务。';
test('only a message that is nothing but a question overrules the AI', () => {
  for (const t of ['再继续吗', '登录页改好了吗？', '为什么没动？', '继续']) assert.equal(c.onlyAsks(t), true, t);
  for (const t of ['导出点了没反应，修一下，好吗？', '按钮怎么是灰的？改成蓝色行吗？', '能不能帮我把按钮改成蓝色？', '把标题改成蓝色'])
    assert.equal(c.onlyAsks(t), false, t);
});

test('with no AI an outright question is not written down as a task; a change waits to be ticked', () => {
  const at = text => c.heuristicTriage({ text, overview: { buckets: {} }, proposeFirst: false }).action;
  assert.equal(at(SAID), 'answer');
  assert.equal(at('把按钮改大一点，别动其他地方'), 'propose');
  assert.equal(at('把标题改成「今天吃什么？」'), 'propose');
});

test('both prompts ask for what the whole message wants', () => {
  assert.match(c.coordinatorPrompt({ projectName: 'p', rollingContext: '', userMessage: SAID }), /先看整段话最终想要什么/);
  assert.match(floorPrompt({ projectName: 'p', floor: { name: '写作层', template: 'writing' }, open: [], userMessage: SAID }), /先看整段话最终想要什么/);
});

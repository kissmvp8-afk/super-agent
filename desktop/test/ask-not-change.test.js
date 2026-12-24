'use strict';
// 提问不再被当成改需求（2026-12-24 实测）：问号在句子中间、后面跟着「只回答我」，以前会出「补进还是另起」的卡片而不回答。
const test = require('node:test');
const assert = require('node:assert/strict');
const c = require('../src/coordinator');
const { floorPrompt } = require('../src/floor-talk');

const SAID = '你在论文封面图上写了什么字？只回答我，不要改计划，也不要新开任务。';
const open = [{ id: 'paper', text: '把实验结果写成论文' }, { id: 'cover', text: '论文封面图' }];

test('a sentence that may be a question never takes the shortcuts nobody reads', () => {
  for (const t of [SAID, '「论文封面图」上写了什么字？只回答我。', '#cover 用的是哪个字体，告诉我就行', '说说论文封面图的配色',
    '导出用了多少时间？我记一下。', '论文封面图先不要改，讲讲你的思路']) {
    assert.equal(c.explicitTaskRoute(t, open), false, t);
    assert.equal(c.explicitTaskRoute(t, []), false, t);   // 楼层里没有在做的事时也一样
  }
});

test('a plain change still goes straight through', () => {
  for (const t of ['另外采集附近气温', '附近温度也用颜色区分', '把标题改成「今天吃什么？」', '#cover 再加上日期',
    '照着 https://example.com/a?b=1 做一个登录页']) assert.equal(c.explicitTaskRoute(t, open), true, t);
});

test('the quick look may say it is only talk, and says so in its prompt', async () => {
  let prompt;
  assert.deepEqual(await c.routeRequest('帮我看看图上的字', open, [], async p => { prompt = p; return 'talk'; }), { choice: 'talk' });
  assert.match(prompt, /talk：只想得到回答/);
  assert.match(prompt, /又问又要改的，按要改的算/);
});

test('only a message that is nothing but a question overrules the AI', () => {
  for (const t of ['再继续吗', '登录页改好了吗？', '为什么没动？', '继续']) assert.equal(c.onlyAsks(t), true, t);
  for (const t of ['导出点了没反应，修一下，好吗？', '按钮怎么是灰的？改成蓝色行吗？', '能不能帮我把按钮改成蓝色？', '把标题改成蓝色'])
    assert.equal(c.onlyAsks(t), false, t);
});

test('with no AI an outright question is not written down as a task; a change is', () => {
  const at = text => c.heuristicTriage({ text, overview: { buckets: {} }, proposeFirst: false }).action;
  assert.equal(at(SAID), 'answer');
  assert.equal(at('把按钮改大一点，别动其他地方'), 'create_request');
  assert.equal(at('把标题改成「今天吃什么？」'), 'create_request');
});

test('both prompts ask for what the whole message wants', () => {
  assert.match(c.coordinatorPrompt({ projectName: 'p', rollingContext: '', userMessage: SAID }), /先看整段话最终想要什么/);
  assert.match(floorPrompt({ projectName: 'p', floor: { name: '写作层', template: 'writing' }, open: [], userMessage: SAID }), /先看整段话最终想要什么/);
});

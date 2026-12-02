'use strict';
const test = require('node:test');
const assert = require('node:assert');
const intents = require('../src/assistant-intents');
const { neededFloor } = require('../src/floor-actions');

const floors = [
  { id: 'f1', name: '调研层', level: 1, template: 'survey', state: 'done', requests: ['a'] },
  { id: 'f2', name: '研究层', level: 2, template: 'research', state: 'active', requests: ['b'] },
  { id: 'f3', name: '写作层', level: 3, template: 'writing', state: 'shell', requests: [] },
];
const parse = text => intents.parse(text, { floors });

test('sentences that used to be buttons on the project page', () => {
  assert.deepStrictEqual(parse('加一层写作层'), { do: 'add-floor', template: 'writing', goal: '' });
  assert.deepStrictEqual(parse('加一层运营层：每周五更新实验对比表'), { do: 'add-floor', template: 'ops', goal: '每周五更新实验对比表' });
  assert.strictEqual(parse('再加一层').template, null);
  assert.deepStrictEqual(parse('再加一层开发层：把调好的刹车做成遥控器上的一个按钮'), { do: 'add-floor', template: 'build', goal: '把调好的刹车做成遥控器上的一个按钮' });
  assert.deepStrictEqual(parse('拆掉写作层'), { do: 'remove-floor', floor: 'f3' });
  assert.deepStrictEqual(parse('拆掉3楼'), { do: 'remove-floor', floor: 'f3' });
  assert.deepStrictEqual(parse('接手已有进度'), { do: 'inventory' });
  assert.deepStrictEqual(parse('叫个专家来'), { do: 'experts' });
  assert.deepStrictEqual(parse('全交给 AI'), { do: 'hands', level: 'full' });
  assert.deepStrictEqual(parse('我盯着'), { do: 'hands', level: 'watch' });
  assert.deepStrictEqual(parse('去研究层'), { do: 'floor', floor: 'f2' });
  assert.deepStrictEqual(parse('跟 2 楼说'), { do: 'floor', floor: 'f2' });
  assert.deepStrictEqual(parse('回到项目助手'), { do: 'floor', floor: null });
  assert.deepStrictEqual(parse('看看研究层办公室'), { do: 'office', floor: 'f2' });
  assert.deepStrictEqual(parse('研究课题：缩短刹车距离'), { do: 'topic', goal: '缩短刹车距离' });
  assert.deepStrictEqual(parse('导出进展页'), { do: 'export-brief' });
  assert.deepStrictEqual(parse('打开设置'), { do: 'settings' });
  assert.deepStrictEqual(parse('连接 AI'), { do: 'helpers' });
});

test('ordinary requests and questions are left to the assistant', () => {
  for (const t of ['加一个登录模块', '做一个记账软件', '请专家看看这个大纲有没有问题', '删掉没用的文件', '研究层进展怎么样了', '把按钮改成蓝色'])
    assert.strictEqual(parse(t), null, t);
});

test('only an unstarted floor can be taken down, and raising 托管 is an offer', () => {
  assert.ok(intents.removable(floors[2]));
  assert.ok(!intents.removable(floors[1]));
  assert.ok(intents.raises('watch', 'full'));
  assert.ok(!intents.raises('full', 'watch'));
});

test('the building grows the floor an ask needs, with the reason', () => {
  assert.strictEqual(neededFloor('调研一下现在有哪些记账软件，对比方案').template, 'survey');
  assert.strictEqual(neededFloor('把实验结果写成论文的摘要和引言').template, 'writing');
  assert.ok(neededFloor('调研一下竞品').why.includes('调研层'));
  assert.strictEqual(neededFloor('做一个记账小工具，能按月份看总数'), null);
});

test('开工前准备 guesses the floors and keeps only what the store allows', () => {
  const p = intents.prepFor('研究 tita 的刹车距离并写成论文', { floors: [], hands: 'watch', dispatch: 'balanced', budget: 50, githubLinked: false });
  assert.deepStrictEqual(p.floors.map(f => f.template), ['survey', 'research']);
  assert.strictEqual(p.paper, 'article', 'the 写作层 comes from the paper question');
  assert.strictEqual(p.github, false);
  assert.strictEqual(p.budget, 50);
  const app = intents.prepFor('做一个记账小工具', { floors: [], githubLinked: true });
  assert.deepStrictEqual(app.floors.map(f => f.template), ['build']);
  assert.ok(!('github' in app));
  const clean = intents.cleanPrep({ floors: [{ template: 'bogus' }, { template: 'writing', on: false }], hands: 'all', dispatch: 'x', budget: -1 });
  assert.deepStrictEqual(clean.floors.map(f => [f.template, f.on]), [['writing', false]]);
  assert.strictEqual(clean.hands, 'watch');
  assert.strictEqual(clean.budget, null);
  assert.strictEqual(intents.cleanAction({ do: 'rm -rf' }), null);
  assert.deepStrictEqual(intents.cleanAction({ do: 'remove-floor', floor: 'f-1', confirm: true, label: '拆掉写作层' }), { do: 'remove-floor', floor: 'f-1', label: '拆掉写作层', confirm: true });
});

test('「我想做一项研究」: the card asks whether it ends in a paper, and offers the survey beside it', () => {
  // by the time the card comes the research floor is already there (the building grew it for the ask)
  const built = [{ id: 'r', name: '研究层', level: 1, template: 'research', state: 'active', requests: ['x'] }];
  const p = intents.prepFor('我想做一项研究：缩短 tita 的刹车距离', { floors: built });
  assert.strictEqual(p.paper, 'none', 'not assumed: asked');
  assert.deepStrictEqual(p.floors.map(f => [f.template, f.on]), [['survey', false]]);
  const told = intents.prepFor('研究 tita 刹车距离，最后写成 IEEE 论文', { floors: built });
  assert.strictEqual(told.paper, 'ieee', 'said in the words: filled in');
  assert.deepStrictEqual(told.floors.map(f => [f.template, f.on]), [['survey', true]]);
  assert.strictEqual(intents.cleanPrep(told).paper, 'ieee');
  const writing = intents.prepFor('研究刹车距离', { floors: [...built, { template: 'writing', state: 'shell', requests: [] }] });
  assert.ok(!('paper' in writing), 'a building with a 写作层 is not asked again');
});

'use strict';
// 第十七次实测：白板「蜂群协作」的任务标题、调研摘要和模型散点图标签。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { buildingBrief } = require('../src/neighborhood');
const { requestView } = require('../src/phone');
const { collaboration } = require('../src/collaboration');
const { task } = require('../src/renderer/collaboration');
const { plain, headline } = require('../src/text-cut');

const goal = '比较实现「CartPole 上 PPO 与 DQN 的样本效率」的可行方向，给出推荐、取舍和出处。';
const card = 'CartPole 对比：PPO 和 DQN 谁在三万步内先到 475 分。\n\n背景：用户想写一篇短论文，数据用 Gymnasium 自带环境，先不做 Atari。'.repeat(3);

function survey(doc) {
  const item = { id: 's1', text: goal + '\n\n' + card };
  const floor = buildingBrief({
    floors: [{ id: 'look', level: 1, name: '调研层', state: 'active', template: 'survey', requests: ['s1'], goal: (goal + '\n\n' + card).slice(0, 300) }],
    views: [requestView(item)], document: () => doc, running: () => false,
    board: (f, raw, view) => collaboration(f, raw, view),
  }).floors[0];
  return task(floor, floor.rooms[0]);
}

test('the task title is this floor goal alone, never run on into the project card, and is cut at a clause end', () => {
  const item = survey({ status: 'running', step: 'draft' });
  assert.equal(item.title, goal);
  assert.doesNotMatch(item.title, /背景|对比：/);
  const long = collaboration({ template: 'build', state: 'active' },
    { id: 'x', text: '把导出改成按周统计，并且在每张图下面写上数据来源，另外把颜色换成项目主色，最后在设置页加一个开关让用户自己选择是否显示来源和单位说明，还要支持深色模式\n\n项目卡原话' }, {});
  assert.ok(long.title.length <= 60);
  assert.match(long.title, /…$/);
  assert.match(long.title.replace(/…$/, ''), /[^，、：]$/);
  assert.doesNotMatch(long.title, /项目卡原话/);
});

test('a survey summary drops links before it is cut, so no half address is left at the end', () => {
  const handoff = '推荐 PPO：在 CartPole 上三万步内稳定到 475 分。' + '对照 DQN 需要更多步数，回放缓冲区要调大。'.repeat(6) +
    '出处见 [https://github.com/DLR-RM/stable-baselines3](https://github.com/DLR-RM/stable-baselines3) 和 [SB3 文档](https://stable-baselines3.readthedocs.io/)。';
  const item = survey({ status: 'done', handoff });
  const summary = item.room.summary;
  assert.ok(summary.length <= 240);
  assert.doesNotMatch(summary, /https?:|\[|\]\(/);
  assert.match(summary, /^推荐 PPO/);
  assert.match(summary, /[。…]$/);
});

test('plain keeps link words, names a bare-address link 出处, and removes an address cut off at the end', () => {
  assert.equal(plain('见 [SB3 文档](https://sb3.io/a) 和 [https://github.com/x](https://github.com/x)。'), '见 SB3 文档 和 出处。');
  assert.equal(plain('原文 https://arxiv.org/abs/1707.06347 。'), '原文。');
  assert.equal(plain('末尾一句话 [https://gith'), '末尾一句话');
  assert.equal(plain('末尾一句话（https://github.com/x）'), '末尾一句话');
  assert.equal(headline('目标一句。\n\n卡片原话'), '目标一句。');
  assert.equal(headline('只有一段'), '只有一段');
});

test('a model dot near the axis puts its name above, clear of the tick numbers', () => {
  const src = fs.readFileSync(path.join(__dirname, '../src/renderer/swarm-figures.js'), 'utf8');
  assert.match(src, /const below = y \+ size \+ 15 <= AXIS_TOP;/);
  assert.match(src, /below \? size \+ 15 : -size - 7/);
});

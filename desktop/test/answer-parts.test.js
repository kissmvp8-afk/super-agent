'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const parts = require('../src/renderer/answer-parts');
const { coordinatorPrompt, parseCoordinatorOutput, COORD_START, COORD_END } = require('../src/coordinator');
const floorTalk = require('../src/floor-talk');

const SAID = '前馈**最接近**目标：\n:::curve 刹车距离 unit=米 goal=0.5\n速度前馈 | 0.82 0.61 0.54\n模型预测 | @b2\n:::\n接下来：\n:::fork 怎么走\n收紧限幅 | 20 分钟 | 补上差的一点 | 推荐：花费最小\n换种子重跑 | 40 分钟 | 看稳不稳 | /rerun 换种子\n:::';

test('an answer still being written: blocks keep their place, nothing half-written shows as text', () => {
  const max = [];
  for (let n = 1; n <= SAID.length; n++) {
    const got = parts.read(SAID.slice(0, n));
    got.forEach((b, i) => {
      if (max[i] && b.type !== 'p') assert.equal(b.type, max[i], 'block ' + i + ' changed at ' + n);
      max[i] = b.type;
      if (b.type === 'p') assert.ok(!b.text.includes(':::'), b.text);
    });
  }
  const all = parts.read(SAID, true);
  assert.deepEqual(all.map(b => b.type), ['p', 'curve', 'p', 'fork']);
  assert.deepEqual(all[1].attrs, { unit: '米', goal: '0.5' });
  assert.equal(all[1].title, '刹车距离');
  assert.equal(all[1].items.length, 2);
  assert.equal(parts.read(SAID.slice(0, SAID.indexOf('0.61') + 2))[1].items[0].whole, false, 'a line still being written says so');
});

test('unclosed blocks, unknown ones, tables, lists and code read sensibly', () => {
  assert.equal(parts.read(':::bars 用时\n甲 | 3', true)[0].closed, true);
  assert.equal(parts.read(':::wheel 转盘\n甲 | 3\n:::', true)[0].type, 'list');
  const [t] = parts.read('| 项 | 甲 |\n|---|---|\n| 快 | 是 |', true);
  assert.equal(t.type, 'compare');
  assert.deepEqual(t.items.map(i => parts.cells(i.text)), [['项', '甲'], ['快', '是']]);
  assert.deepEqual(parts.read('- 一\n2. 二', true).map(b => [b.type, b.mark, b.text]), [['li', '', '一'], ['li', '2.', '二']]);
  assert.equal(parts.read('```js\n:::curve\n```', true)[0].text, ':::curve');
  assert.equal(parts.bare('**重**点 `x*y`'), '重点 x*y');
});

test('the plain words of an answer, its choice, and numbers nobody gave the AI', () => {
  const w = parts.words(SAID);
  assert.match(w, /^前馈最接近目标：\n刹车距离：/);
  assert.ok(!/:::|\*\*/.test(w));
  assert.equal(parts.words(':::sketch 原理\n<script>1</script>\n:::'), '（画了一张图：原理）');
  const c = parts.choice(SAID);
  assert.equal(c.question, '怎么走');
  assert.deepEqual(c.options.map(o => [o.label, o.say]), [['收紧限幅', ''], ['换种子重跑', '/rerun 换种子']]);
  assert.equal(c.recommended, 0);
  assert.equal(c.why, '花费最小');
  assert.deepEqual(parts.guessed(SAID, '第 1 轮 0.82，第 2 轮 0.61，第 3 轮 0.54'), []);
  assert.deepEqual(parts.guessed(SAID, '第 1 轮 0.82'), [1]);
  assert.equal(parts.keep('就这样，没有图。'), null, 'plain words are kept once');
  assert.deepEqual(parts.keep(SAID, '0.82').guessed, [1]);
});

test('the 总管 and the floors both speak first and act after, and a fork is the choice card', () => {
  const p = coordinatorPrompt({ projectName: '甲', rollingContext: '', userMessage: '怎么样' });
  const f = floorTalk.floorPrompt({ projectName: '甲', floor: { id: 'r', name: '研究层', template: 'research' }, view: null, open: [], userMessage: '怎么样' });
  for (const x of [p, f]) { assert.match(x, /:::curve/); assert.match(x, /<<<REPLY/); assert.ok(!x.includes('回答里怎么用图')); }
  const out = '<<<REPLY\n' + SAID + '\nREPLY>>>\n' + COORD_START + '\n{"action":"answer","choice":null}\n' + COORD_END;
  const d = parseCoordinatorOutput(out);
  assert.equal(d.reply, SAID);
  assert.deepEqual(d.choice.options.map(o => o.say), ['我选「收紧限幅」', '/rerun 换种子']);
  assert.equal(floorTalk.parseFloorOutput(out, []).reply, SAID);
});

test('an answer away from its project carries the rounds, not the request number', () => {
  const s = ':::curve 刹车距离\n前馈 | @b1\n没跑过 | @b9\n手写 | 1 2\n:::\n去看 @b1';
  assert.equal(parts.pinned(s, id => (id === 'b1' ? { points: [{ n: 1, v: .8 }, { n: 2, v: .5 }], goal: .4, unit: '米' } : null)),
    ':::curve 刹车距离 goal=0.4 unit=米\n前馈 | 0.8 0.5\n手写 | 1 2\n:::\n去看 @b1');
});
test('the 小区总管 keeps its words and what grows out of them', () => {
  const guide = require('../src/idea-guide');
  const out = b => '<<<REPLY\n' + b + '\nREPLY>>>\n<<<IDEA_JSON\n{"kind":"chat"}\nIDEA_JSON>>>';
  const m = guide.parse(out('来得及。\n:::bars 用时 unit=分\n甲 | 12\n乙 | 20\n:::'));
  assert.equal(m.reply, '来得及。\n用时：甲 12；乙 20');
  assert.match(m.body, /^来得及。\n:::bars/);
  assert.deepEqual(guide.drawn(m, m.reply, '甲 12').guessed, [1]);
  assert.deepEqual(guide.drawn(m, '改过的话', ''), {});
  assert.equal(guide.parse(out('来得及。')).body, undefined);
});

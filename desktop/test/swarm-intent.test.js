'use strict';
// 跟总管直接说「第三章分头写」「蜂群都停了吧」就开/停蜂群（swarm-intent.js）。
const test = require('node:test');
const assert = require('node:assert/strict');
const si = require('../src/swarm-intent');
const intents = require('../src/assistant-intents');
const { words } = require('../src/swarm');

test('the gate only lets through sentences with swarm words, so ordinary sentences cost no extra AI call', () => {
  for (const t of ['第三章分头写', '蜂群都停了吧', '研究层开 4 路多方案', '改回一件一件做', '3 路吧', '让模块并行做']) assert.ok(si.gate(t), t);
  for (const t of ['把按钮改成蓝色', '论文写到哪了', '/swarm 3 写论文', '']) assert.ok(!si.gate(t), t);
});

test('keyword fallback: on with step, chapter and count; off; questions and things that are themselves 「并行」 are not swarm', () => {
  assert.deepEqual(si.fallback('第三章分头写'), { do: 'on', n: null, note: null, scope: 'chapters', part: '第3章', request: null, which: '', task: null });
  const four = si.fallback('研究层开 4 路多方案');
  assert.equal(four.n, 4); assert.equal(four.scope, 'forks');
  assert.equal(si.fallback('种子分三路同时复现').scope, 'seeds');
  assert.equal(si.fallback('种子分三路同时复现').n, 3);
  assert.equal(si.fallback('模块2 分头做').scope, 'modules');
  assert.equal(si.fallback('开十路蜂群').n, 6);
  assert.match(si.fallback('开十路蜂群').note, /最多 6 路/);
  assert.deepEqual(si.fallback('蜂群都停了吧'), { do: 'off', n: null, note: null, scope: null, part: null, request: null, which: '全部', task: null });
  assert.equal(si.fallback('改回一件一件做').do, 'off');
  for (const t of ['别分头了', '把蜂群关掉', '收起蜂群', '先不分头了']) assert.equal(si.fallback(t).do, 'off', t);
  assert.equal(si.fallback('关于蜂群的事我再想想'), null, '「关于」不是关，想想也不是要开');
  assert.equal(si.fallback('分头写，不要太长').do, 'on', '「不要」后面跟的是别的，不是停');
  assert.equal(si.fallback('能不能第三章分头写？').do, 'on', 'a polite ask is still an ask');
  for (const t of ['蜂群是什么？', '现在开了几路？', '蜂群开着吗', '做个能并行下载的工具', '写一个多路并行的爬虫程序']) assert.equal(si.fallback(t), null, t);
  assert.equal(si.fallback('用 3 路蜂群写一篇关于刹车的综述').task, '用 3 路蜂群写一篇关于刹车的综述', 'new work said with it goes to the usual turn');
});

test('the AI answer is read strictly; 「none」 means not swarm, unreadable falls back to keywords', () => {
  assert.equal(si.parseAnswer('{"do":"none"}', 2), null);
  assert.equal(si.parseAnswer('嗯', 2), undefined);
  assert.equal(si.parseAnswer('{"do":"maybe"}', 2), undefined);
  const on = si.parseAnswer('好的 {"do":"on","n":4,"scope":"chapters","part":"第 三 章","request":2,"which":"","new":false}', 2, '第三章分 4 路写');
  assert.deepEqual(on, { do: 'on', n: 4, note: null, scope: 'chapters', part: '第3章', request: 2, which: '', task: null });
  assert.equal(si.parseAnswer('{"do":"on","n":4,"request":9}', 2).request, null, 'a number not on the list is dropped');
  assert.equal(si.parseAnswer('{"do":"on","n":1}', 2).n, null, 'one is not a swarm: ask instead');
  assert.equal(si.parseAnswer('{"do":"on","scope":"everything"}', 2).scope, null);
  assert.equal(si.parseAnswer('{"do":"off","which":"all"}', 2).which, '全部');
  assert.equal(si.parseAnswer('{"do":"on","n":3,"new":true}', 0, '用 3 路写综述').task, '用 3 路写综述');
  assert.match(si.prompt('第三章分头写', { requests: [{ title: '写论文', floor: '3F 写作层', swarm: 3 }] }), /1\. 3F 写作层 · 写论文（正在分 3 路做）/);
});

test('which request: the one named, the only one of the step\'s floor kind, the floor talked to; several or none are said', () => {
  const open = [
    { id: 'w1', title: '把论文写完', template: 'writing', floorId: 'f3' },
    { id: 'b1', title: '导出按周统计', template: 'build', floorId: 'f1' },
    { id: 'b2', title: '登录页', template: 'build', floorId: 'f1' },
  ];
  assert.equal(si.target({ scope: 'chapters', part: '第3章' }, open).id, 'w1');
  assert.equal(si.target({ request: 3 }, open).id, 'b2');
  assert.deepEqual(si.target({ scope: 'modules' }, open).ask.map(r => r.id), ['b1', 'b2']);
  assert.equal(si.target({}, open, { here: 'f3' }).id, 'w1');
  assert.match(si.target({ scope: 'forks' }, open).why, /研究层上现在没有在做的事/);
  assert.match(si.target({}, []).why, /项目里现在没有在做的事/);
  // 「开 4 路」 right after a card for one request: that request, the card's step
  const card = si.cardOf({ id: 'm1', action: { do: 'choose', choices: [{ do: 'swarm', request: 'w1', n: 3, scope: 'chapters', part: '第3章' }] } });
  assert.deepEqual(si.target({ n: 4 }, open, { card }), { id: 'w1', scope: 'chapters', part: '第3章', card: 'm1' });
  assert.equal(si.cardOf({ action: { do: 'choose', done: '已办', choices: [{ do: 'swarm', request: 'w1', n: 3 }] } }), null);
  assert.equal(si.cardOf({ action: { do: 'choose', choices: [{ do: 'add-floor' }] } }), null);
});

test('the card: 路数 not said → 3 recommended first (the project cap if lower); request unclear → one choice per request', () => {
  const c = si.choices({ n: null }, { id: 'w1', title: '把论文写完', scope: 'chapters', part: '第3章' });
  assert.match(c.text, /「把论文写完」的「第3章」要分几路同时做？我推荐 3 路/);
  assert.deepEqual(c.action.choices.map(x => [x.n, x.label]), [[3, '分 3 路（推荐）'], [2, '分 2 路'], [4, '分 4 路']]);
  assert.ok(c.action.choices.every(x => x.do === 'swarm' && x.request === 'w1' && x.scope === 'chapters' && x.part === '第3章'));
  assert.equal(si.choices({ n: null }, { id: 'w1' }, { cap: 2 }).action.choices[0].n, 2);
  const ask = si.choices({ n: 4 }, { ask: [{ id: 'b1', title: '导出按周统计' }, { id: 'b2', title: '登录页' }], scope: 'modules' });
  assert.deepEqual(ask.action.choices.map(x => [x.request, x.n]), [['b1', 4], ['b2', 4]]);
  // the stored message keeps the card (project-store / room-log clean every action)
  assert.deepEqual(intents.cleanAction(c.action).choices[0], { do: 'swarm', label: '分 3 路（推荐）', request: 'w1', n: 3, scope: 'chapters', part: '第3章' });
  assert.equal(intents.cleanAction({ do: 'choose', choices: [{ do: 'swarm', request: 'w1', n: 9 }] }).choices.length, 0, 'a bad N never reaches the button');
});

test('the reply says the finer chapter and, said in plain words, how to stop in plain words', () => {
  const said = words({ titles: ['把论文写完'], n: 3, scope: 'chapters', part: '第3章 实验', heard: true, floors: ['writing'] });
  assert.match(said, /分 3 路同时做（只并行「论文分章」这一步，其余照常一步一步来，「第3章 实验」再拆细、分头做）/);
  assert.match(said, /跟我说「蜂群停了吧」就行/);
  assert.match(words({ titles: ['x'], n: 3 }), /\/swarm off/);
});

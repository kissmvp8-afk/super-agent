'use strict';
// 「停下」停哪一层 (2027-01-02)：一句「停掉吧」把在跑的几层全停了。点了层只停那层；没点的先看几层在跑、刚才在说哪层；还说不清就请用户点。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const words = require('../src/stop-words');
const choices = require('../src/coordinator-choice');

const floor = (id, level, name, template, active = true) => ({ id, level, name, template, active, at: [id], requests: ['r-' + id] });
const FLOORS = [floor('s', 1, '调研层', 'survey'), floor('r', 2, '实验层', 'research'), floor('w', 3, '写作层', 'writing', false)];
const ids = list => (list || []).map(f => f.id).join();
const scope = (said, talk, floors = FLOORS) => words.scope(said, floors, talk);

test('words: a floor is heard by its number, its storey and its kind', () => {
  for (const [said, level] of [['停第一层', 1], ['停 1F', 1], ['停1f', 1], ['把 1F 停了', 1], ['@1F 停下', 1], ['停一楼', 1], ['停第 2 层', 2], ['停第二层', 2], ['停二层', 2], ['第十二层停一下', 12], ['先别做第二层', 2]]) {
    assert.equal(words.hear(said)?.do, 'stop', said);
    assert.deepEqual(words.hear(said).levels, [level], said);
  }
  for (const [said, kind] of [['停调研层', 'survey'], ['只停调研', 'survey'], ['停掉调研层就行', 'survey'], ['停实验层', 'research'], ['停写作层', 'writing'], ['停开发层', 'build']]) assert.equal(words.hear(said)?.kind, kind, said);
  assert.deepEqual(words.hear('恢复1F').levels, [1]);
  assert.deepEqual(words.hear('继续第二层').levels, [2]);
  assert.deepEqual(words.hear('三层都停').levels, [], '说的是几层，不是第三层');
  for (const said of ['第一层停了', '第三章先别写了', '停第一步', '停车场管理系统', '第一层停了吗']) assert.equal(words.hear(said), null, said);
});

test('scope: the floor that was named, and no other', () => {
  for (const said of ['停第一层', '停 1F', '停调研层', '只停调研', '停调研，其他继续']) assert.equal(ids(scope(said).floors), 's', said);
  for (const said of ['停第二层', '停实验层', '停第二层的训练', '除了调研都停', '调研别停，把实验停了', '调研留着，其他都停']) assert.equal(ids(scope(said).floors), 'r', said);
  assert.equal(ids(scope('停调研和实验').floors), 's,r');
  assert.equal(scope('停第五层').none, '5F');
  assert.equal(scope('停开发层').none, '开发层');
  assert.equal(ids(scope('停写作层').floors), 'w', '没在跑也只认它，不去停别的层');
  for (const said of ['全部停下', '都停了吧', '整个项目都停下']) assert.equal(scope(said).all, true, said);
  assert.equal(ids(scope('停第一层接着做第二层').ask), 's,r', '停这个做那个说在一口气里：问');
});

test('scope: 「停掉吧」 is the one that runs, the one just talked about, or a question', () => {
  assert.equal(ids(scope('停掉吧', [], [FLOORS[0], floor('r', 2, '实验层', 'research', false)]).floors), 's');
  assert.equal(scope('停掉吧', [{ text: '卡住的那条调研怎么处理' }]).by, 'talk');
  assert.equal(ids(scope('停掉吧', [{ text: '卡住的那条调研怎么处理' }, { text: '调研可以先停掉，实验不受影响。' }]).floors), 's');
  assert.equal(ids(scope('停掉吧', [{ text: '那条怎么处理', request: 'r-r' }]).floors), 'r', '那句话挂在哪条任务上');
  assert.equal(ids(scope('停掉吧', [{ text: '调研怎么样了' }, { text: '建议把实验停掉' }]).ask), 's,r', '一人说一层：问');
  assert.equal(ids(scope('停掉吧').ask), 's,r');
  assert.equal(scope('停掉吧', [], FLOORS.map(f => ({ ...f, active: false }))).all, true);
});

test('the card: one tap per floor or all of them, and each tap is understood again', () => {
  const many = [1, 2, 3, 4].map(n => floor('f' + n, n, '调研' + n, 'survey')), { text, choice } = words.stopChoice(many);
  assert.match(text, /还没停/);
  assert.match(text, /停 4F/);
  const kept = choices.clean(choice, { own: true });
  assert.deepEqual(kept.options.map(o => o.label), ['只停 1F 调研1', '只停 2F 调研2', '只停 3F 调研3', '全部停下']);
  kept.options.slice(0, 3).forEach((o, i) => { assert.equal(words.hear(o.order).do, 'stop'); assert.equal(ids(scope(o.order, [], many).floors), many[i].id); });
  assert.equal(scope(kept.options[3].order, [], many).all, true);
});

// main.js's own lines, with the app around them stood in for
function app({ floors = FLOORS, messages = [] } = {}) {
  const source = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  const from = source.indexOf('  const justSaid = '), to = source.indexOf('  let slashActs = null;', from);
  assert.ok(from > 0 && to > from);
  const live = new Set(floors.filter(f => f.active).map(f => f.id)), said = [];
  const stopWork = { stop: async (_folder, { floor: at = null }) => {
    const hit = [...live].filter(id => !at || id === at);
    hit.forEach(id => live.delete(id));
    return hit.length ? { did: true, status: 'cancelled', text: '已停下：' + hit.join() + '。' } : { did: false, text: '这一层现在没有在跑的活，不用停。' };
  }, resume: async (_folder, { floor: at }) => { live.add(at); return { did: true, text: '接着做：' + at + '。' }; }, standing: async () => '', going: async () => live.size > 0 };
  const box = vm.createContext({ stopWords: words, stopWork, projectStore: { get: () => ({ messages }) }, floorsGoing: async () => floors.map(f => ({ ...f, active: live.has(f.id) })),
    realFloor: (_folder, id) => floors.find(f => f.id === id) || null, building: { floors: { list: () => floors } }, heldWork: { list: () => [], has: () => false }, doing: { say() {} },
    coordinator: { mayBeAsking: () => false, isPoliteRequest: () => false, isQuestion: () => false },
    stopReply: async (_project, words_, at, text, choice) => { said.push({ text, choice }); return { text, choice, at }; }, Date });
  const fns = vm.runInContext('(() => {' + source.slice(from, to) + '\nreturn { hearStop, stopDecision }; })()', box);
  return { live, hear: (text, at = null) => fns.hearStop({ folder: '/p' }, text, at), decide: (text, more = {}, at = null) => fns.stopDecision('/p', text, { action: 'stop', reply: '', ...more }, at, [{ id: 'r-s' }]) };
}
const now = text => ({ role: 'user', text, at: Date.now() });

test('said to the 总管: a named floor ends alone, and the answer says the others go on', async () => {
  const a = app();
  assert.match((await a.hear('停第一层')).text, /只停了 1F 调研层（其他层继续）/);
  assert.deepEqual([...a.live], ['r']);
  const b = app();
  await b.hear('停下', 's');
  assert.deepEqual([...b.live], ['r'], '在那一层的对话里说，就是那一层');
  const c = app();
  assert.match((await c.hear('停 5F')).text, /没有5F在跑，什么都没停/);
  assert.match((await c.hear('停写作层')).text, /没有在跑的活.*\n其他层没动/);
  assert.deepEqual([...c.live], ['s', 'r']);
  await c.hear('全部停下');
  assert.equal(c.live.size, 0);
  await c.hear('继续第二层');
  assert.deepEqual([...c.live], ['r'], '「继续第二层」也只接那一层');
});

test('「停掉吧」: nothing ends until it is clear which floor was meant', async () => {
  const a = app(), asked = await a.hear('停掉吧');
  assert.deepEqual([...a.live], ['s', 'r']);
  assert.equal(asked.choice.options.length, 3);
  await a.hear(asked.choice.options[1].order);
  assert.deepEqual([...a.live], ['s']);
  const b = app({ messages: [now('卡住的那条调研怎么处理')] });
  assert.match((await b.hear('停掉吧')).text, /只停了 1F 调研层/);
  assert.deepEqual([...b.live], ['r']);
  const old = app({ messages: [{ ...now('卡住的那条调研怎么处理'), at: Date.now() - 3600000 }] });
  assert.ok((await old.hear('停掉吧')).choice, '一小时前说的不算「刚才」');
});

test('the AI says stop without a task: the same rules, not the whole project', async () => {
  const a = app({ messages: [now('先停一停再说吧')] }), got = await a.decide('先停一停再说吧');
  assert.ok(got.choice && got.stopped);
  assert.deepEqual([...a.live], ['s', 'r']);
  await a.decide('调研这边先停一停再说吧');
  assert.deepEqual([...a.live], ['r']);
  const b = app();
  assert.ok((await b.decide('先停一停再说吧', { action: 'answer', reply: '收到，已暂停。' })).choice);
  assert.deepEqual([...b.live], ['s', 'r']);
});

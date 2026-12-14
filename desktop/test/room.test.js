'use strict';
// 项目聊天室（room.js）：句首的 @ 认出交给哪一层；@ 的改写不叠加；@ 的候选从楼顶往下列。
const test = require('node:test');
const assert = require('node:assert/strict');
const Room = require('../src/renderer/room.js');

const floors = [
  { id: 'f1', level: 1, name: '调研层', template: 'survey' },
  { id: 'f2', level: 2, name: '研究层', template: 'research' },
  { id: 'f3', level: 3, name: '写作层', template: 'writing' },
];

test('a leading @ names a floor in any of the usual ways', () => {
  for (const said of ['@2F研究层 跑几轮？', '@2F 研究层 跑几轮？', '@研究层 跑几轮？', '@2F 跑几轮？', '@2楼 跑几轮？', '＠研究层，跑几轮？', '@2f研究层 跑几轮？']) {
    assert.deepEqual([Room.parse(said, floors).floor, Room.parse(said, floors).text], ['f2', '跑几轮？'], said);
  }
  assert.equal(Room.parse('@研究层', floors).text, '');
});

test('no @, @项目总管, or an @ naming nothing here all go to the project 总管', () => {
  assert.deepEqual(Room.parse('现在到哪了？', floors), { floor: null, text: '现在到哪了？', mention: null });
  assert.deepEqual(Room.parse('@项目总管 现在到哪了？', floors), { floor: null, text: '现在到哪了？', mention: '@项目总管' });
  assert.equal(Room.parse('@总管 好', floors).text, '好');
  assert.deepEqual(Room.parse('@张三 帮个忙', floors), { floor: null, text: '@张三 帮个忙', mention: null });
  // only a leading @ routes, and only a whole name: 「@研究层的人」 is words
  assert.equal(Room.parse('问一下 @研究层 进度', floors).floor, null);
  assert.equal(Room.parse('@研究层的人在吗', floors).floor, null);
});

test('addressing replaces the leading @ instead of stacking, and null takes it away', () => {
  assert.equal(Room.address('跑几轮？', floors[1], floors), '@2F研究层 跑几轮？');
  assert.equal(Room.address('@1F调研层 跑几轮？', floors[1], floors), '@2F研究层 跑几轮？');
  assert.equal(Room.address('@2F研究层 跑几轮？', null, floors), '跑几轮？');
  assert.equal(Room.address('', floors[2], floors), '@3F写作层 ');
  assert.equal(Room.parse(Room.address('写个摘要', floors[2], floors), floors).floor, 'f3');
});

test('the picker lists the 总管 first, then the floors from the top down', () => {
  const t = Room.targets([...floors, { id: 'v', name: '虚拟', virtual: true }], f => f.id === 'f2' ? '等你' : '');
  assert.deepEqual(t.map(x => x.id), [null, 'f3', 'f2', 'f1']);
  assert.equal(t[2].label, '2F 研究层');
  assert.equal(t[2].note, '等你');
  assert.equal(t[2].token, '@2F研究层');
});

test('a round report\'s small curve: rounds left to right, the target inside, the best ringed only when it is not the latest', () => {
  const rep = { metric: { label: '刹车距离', unit: 'm', op: '<=', target: 0.5 }, points: [{ n: 0, value: 0.8 }, { n: 1, value: 0.45 }, { n: 2, value: 0.6 }] };
  const g = Room.sparkModel(rep, 300, 46);
  assert.equal(g.line.split(/[ML]/).filter(Boolean).length, 3);
  assert.ok(g.last[0] > 280 && g.last[0] <= 300);
  assert.ok(g.goal > 4 && g.goal < 42);
  assert.deepEqual(g.best, [141, g.best[1]]);
  assert.ok(g.best[1] > g.last[1]);   // lower is better and drawn lower
  assert.equal(g.goalWords, '目标 ≤ 0.5 m');
  assert.equal(Room.sparkModel({ ...rep, points: [{ n: 1, value: 0.45 }, { n: 2, value: 0.4 }] }).best, null);
  const one = Room.sparkModel({ metric: { op: '>=' }, points: [{ n: 0, value: 3 }] });
  assert.equal(one.area, '');
  assert.equal(one.goal, null);
  assert.equal(Room.sparkModel({ points: [] }), null);
});

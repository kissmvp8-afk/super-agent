'use strict';
// 手机灵动岛共用的一份「此刻什么样」（2026-12-23）：iPhone 的 PushWard 和安卓 App 的实时通知读同一份；安卓状态栏胶囊里那几个字、进度条、
// 哪些亮哪些收。
const test = require('node:test');
const assert = require('node:assert/strict');
const live = require('../src/live-rooms');
const pushward = require('../src/pushward');
const { projectId } = require('../src/attention');

const phase = { step: 2, total: 4, labels: ['规划', '开发', '验收', '完成'], label: '在写代码' };
const project = (rooms, extra = {}) => ({ folder: '/home/me/网站', name: '我的网站', brief: { floors: [{ rooms }] }, ...extra });

test('PushWard and the Android app read the same picture', () => {
  assert.equal(pushward.liveOf, live.liveOf);
  assert.equal(pushward.roomsOf, live.roomsOf);
  assert.equal(pushward.slugOf('/a', 'r1'), live.slugOf('/a', 'r1'));
});

test('the few characters in the Android chip: 等你, the number on the figure, else the stage', () => {
  const chip = room => live.chipOf(live.liveOf({ phase, running: true, ...room }));
  assert.equal(chip({}), '开发');
  assert.equal(chip({ need: { words: '等你选下一轮' } }), '等你');
  assert.equal(chip({ live: { kind: 'cells', done: 3, total: 8 } }), '3/8');
  assert.equal(chip({ live: { kind: 'bars', parts: [1, 0.5] } }), '75%');
  assert.equal(chip({ live: { kind: 'curve', points: [0.5, 0.8734], unit: '%' } }), '0.873%');
  assert.equal(chip({ live: { kind: 'curve', points: [123456.7], unit: '奖励值' } }), '123k', 'a long unit stays out of the chip');
  assert.equal(live.chipOf(live.liveOf({ phase: { ...phase, step: 4 } })), '完成');
  assert.equal(live.chipOf(live.liveOf({ phase: { ...phase, stopped: true } })), '暂停');
});

test('the progress bar: modules or chapters when drawn, else halfway through the stage; a curve has none', () => {
  const bar = room => live.barOf(live.liveOf({ phase, running: true, ...room }));
  assert.deepEqual(bar({}), { max: 100, value: 38 });
  assert.deepEqual(bar({ live: { kind: 'cells', done: 3, total: 8 } }), { max: 8, value: 3 });
  assert.equal(bar({ live: { kind: 'curve', points: [1] } }), null);
  assert.deepEqual(live.barOf(live.liveOf({ phase: { ...phase, step: 4 } })), { max: 100, value: 100 });
});

test('what the Android app shows: in progress or waiting (waiting first), at most a few; finished ones only by id', () => {
  const rooms = [
    { id: 'a', text: '做网页', phase, running: true },
    { id: 'b', text: '训练', phase, need: { words: '等你选下一轮', fork: { recommended: 1, options: [{ title: 'A' }, { title: '加大学习率' }] } } },
    { id: 'c', text: '没在动', phase },
    { id: 'd', text: '写完了', phase: { ...phase, step: 4, label: '已交付' } },
    { id: 'e', text: '暂停的', phase: { ...phase, stopped: true, label: '实验已暂停' } },
  ];
  const got = live.phoneLive([project(rooms)]);
  assert.deepEqual(got.items.map(i => i.task), ['训练', '做网页']);
  const wait = got.items[0];
  assert.equal(wait.advice, '推荐：加大学习率');
  assert.equal(wait.url, '/#open=' + projectId('/home/me/网站') + ':b', 'the same short project id the phone page uses');
  assert.equal(wait.color, live.COLOR.wait);
  assert.equal(got.items[1].stage, '开发');
  assert.match(got.items[1].id, /^sa-[0-9a-f]{20}$/);
  assert.deepEqual(got.ended.map(e => e.tone), ['done', 'stop']);
  assert.ok(!('url' in got.ended[0]) && !('project' in got.ended[0]), 'finished ones carry only what the last word needs');
  assert.ok(!JSON.stringify(got).includes('/home/me'));
  const many = Array.from({ length: 12 }, (_, i) => ({ id: 'x' + i, text: 't' + i, phase, running: true }));
  assert.equal(live.phoneLive([project(many)]).items.length, live.MAX_ITEMS);
});

test('a project whose brief could not be read this time: the app keeps what it shows; a project put away does not count', () => {
  const rooms = [{ id: 'a', text: '做网页', phase, running: true }];
  assert.equal(live.phoneLive([project(rooms)]).partial, false);
  assert.equal(live.phoneLive([project(rooms), { folder: '/b', name: 'b', brief: { unavailable: true } }]).partial, true);
  assert.equal(live.phoneLive([project(rooms), { folder: '/c', name: 'c', archived: true }]).partial, false);
  assert.deepEqual(live.phoneLive(null), { items: [], ended: [], partial: false });
});

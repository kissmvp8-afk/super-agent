'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const snooze = require('../src/request-snooze');
const { ProjectStore } = require('../src/project-store');
const coordinator = require('../src/coordinator');
const { districtView } = require('../src/attention');
const { PhoneLink } = require('../src/phone');

const LAN = { en0: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }] };

test('「先放几天」: plain words set a request aside for a number of days, and tasks about it are not taken for the command', () => {
  const cases = {
    '这条先放 3 天': { days: 3, id: null, title: null },
    '先放一放，过几天提醒我': { days: 3, id: null, title: null },
    '「导出表格」先放两天再提醒我': { days: 2, id: null, title: '导出表格' },
    '导出表格先放一周': { days: 7, id: null, title: '导出表格' },
    '明天再提醒我这条': { days: 1, id: null, title: null },
    '#r-abc 先搁置 5 天': { days: 5, id: 'r-abc', title: null },
    '过两天再说': { days: 2, id: null, title: null },
    '这条先放十五天': { days: 15, id: null, title: null },
    '把登录页先放半个月': { days: 15, id: null, title: '登录页' },
    '登录页一个月后再提醒我': { days: 30, id: null, title: '登录页' },
    '下周再看这条': { days: 7, id: null, title: null },
    '先放着吧': { days: 3, id: null, title: null },
    '这条先放 99 天': { days: 30, id: null, title: null },
    '取消「导出表格」的提醒': { cancel: true, id: null, title: '导出表格' },
    '「导出表格」不用放了': { cancel: true, id: null, title: '导出表格' },
    '取消先放': { cancel: true, id: null, title: null },
  };
  for (const [text, want] of Object.entries(cases)) assert.deepEqual(snooze.parse(text), want, text);
  for (const text of ['做一个先放几天再提醒的功能', '加一个按钮，三天后提醒', '帮我修一下导出', '最多同时跑 2 个', '进度怎么样', '先停一下',
    '这条先放 3 天\n再加个导出', '']) {
    assert.equal(snooze.parse(text), null, text);
  }
});

test('「先放几天」: the request is the one named, else the only open one, else the one talked about last; otherwise it asks', () => {
  const open = [{ id: 'r1', text: '做一个记账首页' }, { id: 'r2', text: '导出表格\n要有金额' }, { id: 'r3', text: '导出图片' }];
  assert.equal(snooze.pickTarget({ id: 'R2' }, open).request.id, 'r2');
  assert.match(snooze.pickTarget({ id: 'r9' }, open).ask, /没找到 #r9/);
  assert.equal(snooze.pickTarget({ title: '导出表格' }, open).request.id, 'r2');
  assert.match(snooze.pickTarget({ title: '导出' }, open).ask, /有 2 条需求都提到「导出」/);
  assert.match(snooze.pickTarget({ title: '登录' }, open).ask, /没找到标题里有「登录」/);
  assert.equal(snooze.pickTarget({}, [open[0]]).request.id, 'r1');
  const messages = [{ role: 'coordinator', requestId: 'r1' }, { role: 'coordinator', route: { requestId: 'r3' } }, { role: 'user', text: '这条先放 3 天' }];
  assert.equal(snooze.pickTarget({}, open, messages).request.id, 'r3');
  assert.match(snooze.pickTarget({}, open, []).ask, /要先放哪一条/);
  assert.match(snooze.pickTarget({}, [], []).ask, /没有可以先放的/);
});

test('「先放几天」: it comes back at 9 in the morning that many days on, said as a day of the week', () => {
  const now = new Date(2026, 11, 3, 23, 30).getTime();   // Thursday night
  const until = snooze.untilFor(3, now);
  const d = new Date(until);
  assert.deepEqual([d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()], [12, 6, 9, 0]);
  assert.equal(snooze.dayLabel(until), '12月6日（周日）');
  assert.equal(snooze.number('二十五'), 25);
  assert.equal(snooze.number('十'), 10);
  assert.equal(snooze.number('两'), 2);
  assert.equal(snooze.number('百'), null);
});

test('「先放几天」: the project keeps what is set aside across a restart, and each one is told once when its day comes', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snooze-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'projects.json');
  let clock = 1_000_000;
  const store = new ProjectStore(file, { now: () => clock });
  assert.throws(() => store.snooze('/p', '../x', { until: clock + 10 }), /需求编号不对/);
  assert.throws(() => store.snooze('/p', 'r1', { until: clock - 1 }), /提醒时间不对/);
  store.snooze('/p', 'r1', { until: clock + 5000, days: 3, title: '导出表格' });
  store.snooze('/p', 'r2', { until: clock + 1000, days: 1, title: '导出图片' });
  store.snooze('/q', 'r9', { until: clock + 9000, days: 5, title: '别的项目' });
  assert.deepEqual(store.get('/p').snoozes.map(s => s.id), ['r2', 'r1'], 'soonest first');
  assert.deepEqual(store.snoozedNow(), { '/p': ['r1', 'r2'], '/q': ['r9'] });

  const again = new ProjectStore(file, { now: () => clock });
  assert.deepEqual(again.get('/p').snoozes, store.get('/p').snoozes);
  assert.deepEqual(again.unsnooze('/q', 'r9').title, '别的项目');
  assert.equal(again.unsnooze('/q', 'r9'), null);

  clock += 2000;
  assert.deepEqual(again.takeDueSnoozes().map(d => [d.folder, d.id, d.days]), [['/p', 'r2', 1]]);
  assert.deepEqual(again.takeDueSnoozes(), [], 'told once');
  assert.deepEqual(again.snoozedNow(), { '/p': ['r1'] });
  assert.deepEqual(new ProjectStore(file).get('/p').snoozes.map(s => s.id), ['r1']);
});

test('「先放几天」: the overview keeps it under 先放着 until the day, unless it is running or done', () => {
  const now = new Date(2026, 11, 3, 12).getTime();
  const until = snooze.untilFor(3, now);
  const requests = [
    { id: 'r1', text: '导出表格', outline: { versions: 1, approved: false } },
    { id: 'r2', text: '导出图片', outline: { versions: 1, approved: false } },
    { id: 'r3', text: '做好的', work: { applied: true, applied_at: now / 1000, done: 1, total: 1 } },
  ];
  const view = coordinator.buildOverview(requests, { snoozed: { r1: until, r3: until }, now });
  assert.deepEqual(view.buckets.snoozed.map(x => [x.id, x.badge]), [['r1', '先放着 · 12月6日（周日）提醒你']]);
  assert.deepEqual(view.buckets.waiting.map(x => x.id), ['r2']);
  assert.deepEqual(view.buckets.done.map(x => x.id), ['r3']);
  assert.equal(view.attentionCount, 1);
  assert.equal(view.snoozedCount, 1);
  const running = coordinator.buildOverview(requests, { snoozed: { r1: until }, runningSet: new Set(['r1']), now });
  assert.deepEqual(running.buckets.working.map(x => x.id), ['r1']);
  const later = coordinator.buildOverview(requests, { snoozed: { r1: until }, now: until + 1 });
  assert.deepEqual(later.buckets.waiting.map(x => x.id), ['r1', 'r2'], 'back on its day');
});

test('「先放几天」: 待你处理 and the phone leave it out until its day, and its coming back is not pushed a second time', async (t) => {
  const folder = '/Users/someone/记账';
  const items = [
    { id: 'r1', text: '导出表格', outline: { versions: 1, approved: false } },
    { id: 'r2', text: '导出图片', outline: { versions: 1, approved: false } },
  ];
  const projects = [{ folder, name: '记账', items }];
  const state = { snoozed: { [folder]: ['r1'] } };
  const view = districtView(projects, state);
  assert.deepEqual(view.items.map(i => i.request), ['r2']);
  assert.equal(view.held.length, 1);
  assert.ok(view.ids.includes(view.held[0]), 'what was seen of it is kept while it is set aside');
  assert.deepEqual(districtView(projects, {}).items.map(i => i.request), ['r1', 'r2']);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'snooze-phone-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const sent = [];
  const push = { publicKey: 'BPUBLIC', notify: async (sub, message) => { sent.push(message); return 'sent'; } };
  const inputs = { snoozed: { [folder]: ['r1'] } };
  const link = new PhoneLink({ dataDir: dir, interfaces: LAN, push,
    actions: { listProjects: async () => projects, districtInputs: () => inputs } });
  await link.checkNow();                        // first look: learns what waits
  inputs.snoozed = {};                          // its day came: the reminder says it, not the news check
  assert.deepEqual(await link.checkNow(), []);
  items.push({ id: 'r3', text: '新的', outline: { versions: 1, approved: false } });
  assert.equal((await link.checkNow()).length, 1, 'anything else new is still told');
  assert.deepEqual(await link.remind({ title: '到日子了：导出表格', body: '记账', url: '/', tag: 'snoozer1' }), []);   // no phone has push on
});

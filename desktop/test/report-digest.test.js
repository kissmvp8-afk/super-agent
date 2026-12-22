'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, summarize, spanWords } = require('../src/report-digest');
const { ProjectStore } = require('../src/project-store');

const accepting = {
  index: 1, name: '导出表格', state: 'accepting', round: 2, reason: null, problems: [],
  criteria: [
    { index: 1, text: '金额保留两位小数', check: 'person', result: 'pending' },
    { index: 2, text: '窄屏时表头不换行', check: 'screenshot', result: 'pending' },
    { index: 3, text: '能导出 xlsx', check: 'auto', result: 'pass' },
  ],
};
const failed = { index: 0, name: '短信验证', state: 'failed', round: 5, reason: '换了一家 AI 换思路修了 2 次还是没通过，想问你：验证码有效期是 5 分钟还是 10 分钟？', problems: ['倒计时不准'], criteria: [] };

test('a wait names the request, the module and each criterion the person has to pass or fail', () => {
  const r = describe({ action: 'wait_person', request: 'r1', title: '给订单页加导出', state: { modules: [{ index: 0, name: '列表', state: 'done' }, accepting] } });
  assert.equal(r.kind, 'wait_person');
  assert.equal(r.text, '「给订单页加导出」里「导出表格」等你验收 2 项：金额保留两位小数；窄屏时表头不换行。');
  assert.equal(r.label, '去验收');
  assert.doesNotMatch(r.text, /有模块正在等你验收或拍板/);
  // the same ask again (same module, same round) is the same report; a new round is a new one
  const again = describe({ action: 'wait_person', request: 'r1', title: '给订单页加导出', state: { modules: [accepting] } });
  assert.equal(again.key, r.key);
  const next = describe({ action: 'wait_person', request: 'r1', title: '给订单页加导出', state: { modules: [{ ...accepting, round: 3 }] } });
  assert.notEqual(next.key, r.key);
});

test('several modules waiting are listed one per line', () => {
  const r = describe({ action: 'wait_person', request: 'r1', title: '订单', state: { modules: [accepting, { ...accepting, index: 2, name: '打印', criteria: [] }] } });
  assert.equal(r.text, '「订单」里有 2 个模块等你验收：\n· 「导出表格」等你验收 2 项：金额保留两位小数；窄屏时表头不换行\n· 「打印」做好了，等你验收');
});

test('a stuck module says why (with the rescuer\'s question) and that the person is asked to look', () => {
  const r = describe({ action: 'blocked', request: 'r2', title: '登录', state: { modules: [failed] } });
  assert.match(r.text, /^「登录」里「短信验证」自动试过后仍卡住：/);
  assert.match(r.text, /验证码有效期/);
  assert.match(r.text, /要你看一下怎么改/);
  // modules waiting on each other: no failed module, the reason the event carried is said
  const loop = describe({ action: 'blocked', request: 'r2', title: '登录', state: { modules: [{ index: 0, name: 'a', state: 'waiting' }] }, reason: '模块之间互相等待，没有能开始的模块' });
  assert.equal(loop.text, '「登录」卡住了：模块之间互相等待，没有能开始的模块。要你看一下怎么改。');
});

test('when the ledger cannot be read the words stay specific to the request', () => {
  assert.equal(describe({ action: 'wait_person', request: 'r', title: '导出', state: null }).text, '「导出」有模块做好了，等你验收。');
  assert.equal(describe({ action: 'finished', request: 'r', title: '导出', state: { modules: [{}, {}] } }).text,
    '「导出」的 2 个模块全部做好了，体检也过了。可以点开先试玩，满意就放进项目文件夹。');
  assert.equal(describe({ action: 'finished', request: 'r', title: '导出', state: { modules: [{}, {}], weak: ['没在手机上试过', 'b', 'c', 'd'] } }).text,
    '「导出」的 2 个模块全部做好了。可以点开先试玩，满意就放进项目文件夹。\n还弱的、没能核实的：\n· 没在手机上试过\n· b\n· c');
  assert.equal(describe({ action: 'error', request: 'r', title: '', message: '后端没响应' }).text, '一条需求执行遇到问题：后端没响应');
  assert.equal(describe({ action: 'ask_again', request: 'r' }), null);
});

test('a title with its own 「」 and a very long one stay readable', () => {
  const r = describe({ action: 'finished', request: 'r', title: '把「设置」页改成两栏，并且把所有的按钮都换成新的样式，顺便修一下深色模式', state: null });
  assert.match(r.text, /^「把“设置”页改成两栏，并且把所有的按钮都换成新…」/);
});

test('time away: reports become one summary with counts and every ask listed', () => {
  const now = Date.parse('2026-12-03T12:00:00Z');
  const held = [
    { kind: 'finished', text: '「首页」的 3 个模块全部做好了，体检也过了。可以点开先试玩，满意就放进项目文件夹。', requestId: 'a', label: '打开试玩', at: now - 3 * 3600e3 },
    { kind: 'wait_person', text: '「订单」里「导出表格」等你验收 2 项：金额保留两位小数；窄屏时表头不换行。', requestId: 'b', label: '去验收', at: now - 2 * 3600e3 },
    { kind: 'blocked', text: '「登录」里「短信验证」自动试过后仍卡住：倒计时不准。要你看一下怎么改。', requestId: 'c', label: '去看看', at: now - 3600e3 },
  ];
  const s = summarize(held, { since: now - 3 * 3600e3, now });
  assert.equal(s.kind, 'digest');
  assert.equal(s.text, [
    '你不在的这 3 小时里：做完 1 条，等你决定 1 件，卡住 1 件。',
    '',
    '做完：',
    '1. 「首页」的 3 个模块全部做好了，体检也过了。',
    '',
    '等你决定：',
    '2. 「订单」里「导出表格」等你验收 2 项：金额保留两位小数；窄屏时表头不换行。',
    '',
    '卡住：',
    '3. 「登录」里「短信验证」自动试过后仍卡住：倒计时不准。要你看一下怎么改。',
  ].join('\n'));
  assert.deepEqual(s.links.map(l => l.requestId), ['a', 'b', 'c']);
  // one kept report is said as it is
  const one = summarize([held[1]], { now });
  assert.equal(one.text, held[1].text);
  assert.equal(one.kind, 'wait_person');
  assert.equal(summarize([], { now }), null);
});

test('a long absence lists the first eight and counts the rest', () => {
  const held = Array.from({ length: 11 }, (_, i) => ({ kind: 'wait_person', text: '「需求' + i + '」等你验收。', requestId: 'r' + i, at: 0 }));
  const s = summarize(held, { since: 0, now: 26 * 3600e3 });
  assert.match(s.text, /^你不在的这 1 天里：等你决定 11 件。/);
  assert.match(s.text, /8\. 「需求7」/);
  assert.doesNotMatch(s.text, /9\. /);
  assert.match(s.text, /还有 3 件没列出/);
  assert.equal(s.links.length, 8);
  assert.equal(spanWords(90 * 60000), '1.5 小时');
  assert.equal(spanWords(20 * 1000), '1 分钟');
});

test('the store keeps one report per request and kind while away, and a said report is not said again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'held-'));
  const file = path.join(dir, 'p.json');
  let t = 1000;
  const store = new ProjectStore(file, { now: () => t });
  const folder = '/tmp/proj';
  store.holdReport(folder, { kind: 'wait_person', text: '第一次', requestId: 'r1', dedupeKey: 'wait:r1:1.1.2' });
  t += 1;
  store.holdReport(folder, { kind: 'wait_person', text: '第二次', requestId: 'r1', dedupeKey: 'wait:r1:1.2.2' });
  store.holdReport(folder, { kind: 'blocked', text: '卡住', requestId: 'r2', dedupeKey: 'blocked:r2:0.5.x' });
  assert.deepEqual(new ProjectStore(file).heldFolders(), [folder]);   // kept across a restart
  // finishing r2 drops what was kept about its stuck module
  store.holdReport(folder, { kind: 'finished', text: '做完', requestId: 'r2', dedupeKey: 'finished:r2' });
  const held = store.takeHeld(folder);
  assert.deepEqual(held.map(h => h.text), ['第二次', '做完']);
  assert.deepEqual(store.takeHeld(folder), []);
  assert.deepEqual(store.heldFolders(), []);
  // the summary covers what it said: the same report arriving later is not said a second time
  const msg = store.appendMessage(folder, { role: 'report', kind: 'digest', text: '摘要', covers: held.map(h => h.dedupeKey),
    links: [{ requestId: 'r1', label: '去验收' }, { requestId: '../bad', label: 'x' }] });
  assert.deepEqual(msg.links, [{ requestId: 'r1', label: '去验收' }]);
  assert.equal(store.appendMessage(folder, { role: 'report', text: '第二次', dedupeKey: 'wait:r1:1.2.2' }), null);
  assert.equal(store.holdReport(folder, { kind: 'finished', text: '做完', requestId: 'r2', dedupeKey: 'finished:r2' }), null);
  assert.ok(store.appendMessage(folder, { role: 'report', text: '新一轮', dedupeKey: 'wait:r1:1.3.2' }));
});

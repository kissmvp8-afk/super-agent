'use strict';
// Fewer tokens for the same work: small changes go straight to 小改动快车道, one AI run per message, and the kind of each run is
// kept so token use can be compared (docs/desktop-token-savings.md).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const coordinator = require('../src/coordinator');
const { keepQuestions } = require('../src/idea-guide');
const { purposeKind } = require('../src/budget');
const { ProjectStore } = require('../src/project-store');

test('only an obvious one-sentence small change skips the outline; anything bigger or unclear is planned as before', () => {
  for (const t of ['把首页的按钮改成蓝色', '标题字号调大一点', '修一下提示语里的错别字', '把 logo 挪到左边']) assert.equal(coordinator.smallChange(t), true, t);
  for (const t of ['把登录按钮改成蓝色', '做一个记账小工具', '所有按钮改成圆角', '把颜色改成蓝色\n再加一个页面', '按钮', '优化一下首页',
    '把支付页面的按钮改成蓝色', '把训练脚本里的颜色改成蓝色']) assert.equal(coordinator.smallChange(t), false, t);
  assert.equal(coordinator.fastAllowed('首页那个提交按钮的颜色太淡了，换深一点'), true);
  for (const text of ['把标题改成蓝色，并保证并发扣款只发生一次', '调整按钮并修改 API 的返回格式']) {
    assert.equal(coordinator.smallChange(text), false);
    assert.equal(coordinator.fastAllowed(text), false);
  }
  const team = [{ id: 'antigravity', name: 'Antigravity（Gemini）', models: [{ model: 'gemini-4-neon-high' }] }];
  assert.equal(coordinator.fastAllowed('请 Gemini 调大标题字号', team), false);
  assert.equal(coordinator.fastAllowed('让 gemini-4-neon-high 调大标题字号', team), false);
  assert.equal(coordinator.fastAllowed('调大标题字号', team), true);
  assert.equal(coordinator.fastAllowed('把按钮文字改成「用 Gemini 打开」', team), true);
  for (const t of ['给登录页换个颜色', '重构一下按钮', '', 'x'.repeat(201)]) assert.equal(coordinator.fastAllowed(t), false, t);
  assert.match(coordinator.coordinatorPrompt({ projectName: 'p', rollingContext: '', userMessage: 'x' }), /拿不准就写 "plan"/);
});

test('a reply with too many questions keeps its other sentences and only the first questions', () => {
  assert.equal(keepQuestions('好的。给谁用？成功标准是什么？第一版做多大？我先猜是你自己。', 1), '好的。给谁用？我先猜是你自己。');
  assert.equal(keepQuestions('要蓝色吗？还是绿色？', 2), '要蓝色吗？还是绿色？');
  assert.equal(keepQuestions('没有问题。', 0), '没有问题。');
  assert.equal(keepQuestions('一？二？三？', 2), '一？二？');
});

test('the kind of a run leaves out the project name and request numbers', () => {
  assert.equal(purposeKind('demo-app · 判断补充还是新需求', '/x/demo-app'), '判断补充还是新需求');
  assert.equal(purposeKind('demo-app · 拟定大纲 · r-1a2b3c4d', '/x/demo-app'), '拟定大纲');
  assert.equal(purposeKind('会审研究方向', null), '会审研究方向');
  assert.equal(purposeKind('', null), null);
});

test('a request sent to 小改动快车道 stays marked after the app restarts', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-lane-'));
  try {
    const file = path.join(dir, 'projects.json');
    const store = new ProjectStore(file);
    store.setFastLane('/tmp/demo', 'r-1');
    store.setFastLane('/tmp/demo', 'bad id!');
    const again = new ProjectStore(file);
    assert.equal(again.fastLane('/tmp/demo', 'r-1'), true);
    assert.equal(again.fastLane('/tmp/demo', 'r-2'), false);
    assert.equal(again.fastLane('/tmp/demo', 'bad id!'), false);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

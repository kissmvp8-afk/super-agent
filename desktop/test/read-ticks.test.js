'use strict';
// 已读小勾（renderer/read-ticks.js）：seen 只有 false 才是「已发出」，旧消息没有这个字段算已读；页面加载了它，两段总管对话都用上。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { read } = require('../src/renderer/read-ticks');

const src = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', name), 'utf8');

test('seen: only false means sent and not yet read', () => {
  assert.equal(read(false), false);
  assert.equal(read(true), true);
  assert.equal(read(undefined), true);
});

test('the page loads the ticks and both coordinator conversations draw them', () => {
  const page = src('index.html');
  assert.match(page, /<script src="read-ticks\.js"><\/script>/);
  assert.match(page, /<link rel="stylesheet" href="read-ticks\.css">/);
  const app = src('app.js') + src('project-hub-view.js');
  assert.equal((app.match(/ReadTicks\.node\(m\.seen\)/g) || []).length, 2);   // 小区总管, 项目总管
  assert.match(app, /seen: false/);                                           // a new home message starts as sent
  assert.match(app, /onAssistantDoing\?\.\(now => \{\s*homeDoing\?\.set\(now\); markHomeSeen\(\);/);
});

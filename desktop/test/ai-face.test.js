'use strict';
// 各家 AI 的头像（renderer/ai-face.js）：名字和 provider id 都认得；同一个位置换了人才翻面；电脑和手机都拿得到；页面上不再有字母圆片和当头像用的小人。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { nameOf, seat, MARK, FLIP } = require('../src/renderer/ai-face.js');
const { PROVIDERS } = require('../src/providers.js');
const read = f => fs.readFileSync(path.join(__dirname, '../src', f), 'utf8');

test('every AI the app can connect has its own mark', () => {
  assert.ok(PROVIDERS.length);
  for (const p of PROVIDERS) assert.ok(MARK[nameOf(p.id)]?.d.length, p.id);
  assert.equal(nameOf('antigravity'), 'Gemini');
  assert.equal(nameOf('Claude'), 'Claude');
  assert.equal(nameOf('别家'), '别家');
});

test('a face turns over only when someone else sits there, and a redraw carries on from the same moment', () => {
  assert.equal(seat('s1', 'Claude|', '', 1000), null);
  assert.equal(seat('s1', 'Claude|', '', 2000), null);
  assert.deepEqual(seat('s1', 'Codex|', '', 3000), { from: 'Claude|', gone: 0 });
  assert.deepEqual(seat('s1', 'Codex|', '', 3200), { from: 'Claude|', gone: 200 });
  assert.equal(seat('s1', 'Codex|', '', 3000 + FLIP), null);
});

test('the checker turns over from the writer when it joins, not when the page is first drawn', () => {
  seat('new', 'Claude|', '', 1000);
  assert.equal(seat('new|check', 'Codex|check', 'claude', 1000), null);
  seat('old', 'Claude|', '', 1000);
  seat('old', 'Claude|', '', 2000);
  assert.deepEqual(seat('old|check', 'Codex|check', 'claude', 2000), { from: 'Claude|', gone: 0 });
});

test('the computer and the phone both load it before what draws with it', () => {
  for (const page of ['renderer/index.html', 'mobile/index.html']) {
    const html = read(page);
    assert.ok(html.includes('href="ai-face.css"'), page);
    assert.ok(html.indexOf('src="ai-face.js"') > 0 && html.indexOf('src="ai-face.js"') < html.indexOf('src="step-flow.js"'), page);
  }
  assert.ok(read('phone.js').includes("'../renderer/ai-face.js', '../renderer/ai-face.css'"));
});

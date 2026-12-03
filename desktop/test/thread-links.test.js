'use strict';
// 新开的需求挂在总管那句话下面（renderer/thread-links.js）：弯折细线挂标题，正在做的有三个跳动的点；正文里「」提到的需求是蓝色胶囊。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { segments, listHtml, textHtml, titleOf } = require('../src/renderer/thread-links');

const requests = [
  { id: 'r1', text: '决定卡片加推荐项\n细节……' },
  { id: 'r2', text: '让定时任务能按时开工' },
  { id: 'r3', text: '让定时任务能按时提醒' },
];

test('a 「」 that names exactly one request becomes a link; a cut-short quote still counts', () => {
  const s = segments('已开「决定卡片加推荐项」和「让定时任务能按时开…」。', requests);
  assert.deepEqual(s, [
    { text: '已开' }, { id: 'r1', title: '决定卡片加推荐项' }, { text: '和' }, { id: 'r2', title: '让定时任务能按时开…' }, { text: '。' },
  ]);
});

test('an unknown or ambiguous quote stays plain text', () => {
  assert.deepEqual(segments('「别的事」', requests), [{ text: '「别的事」' }]);
  assert.deepEqual(segments('「让定时任务能按时」', requests), [{ text: '「让定时任务能按时」' }]);   // two requests start like this
  assert.deepEqual(segments('没有引号', requests), [{ text: '没有引号' }]);
  assert.deepEqual(segments('', requests), []);
});

test('the words are escaped and the pills open their request', () => {
  const html = textHtml('<b>「决定卡片加推荐项」</b>', requests);
  assert.match(html, /^&lt;b&gt;<button type="button" class="thread-pill" data-open="r1"/);
  assert.match(html, /&lt;\/b&gt;$/);
});

test('each row hangs on a bent line; only a request being worked on has the moving dots', () => {
  const html = listHtml([{ id: 'r1', title: '决定卡片加推荐项', state: 'live' }, { id: 'r2', title: '<x>', state: 'done' }, { id: 'r3', title: 'z', state: '??' }]);
  assert.equal((html.match(/class="thread-hook"/g) || []).length, 3);
  assert.equal((html.match(/thread-state live/g) || []).length, 1);
  assert.equal((html.match(/<i><\/i>/g) || []).length, 3);
  assert.match(html, /data-open="r2"[^>]*aria-label="&lt;x&gt;，已完成"/);
  assert.match(html, /is-idle/);   // an unknown state is drawn as not started
  assert.equal(listHtml([]), '');
});

test('a long title is cut to one short row', () => {
  assert.equal(titleOf('一二三四五六七八九十', 6), '一二三四五…');
  assert.equal(titleOf('第一行\n第二行'), '第一行');
  assert.equal(titleOf(''), '这条需求');
});

test('the computer and the phone both load it, and the phone is served the file', () => {
  const src = path.join(__dirname, '..', 'src');
  const read = f => fs.readFileSync(path.join(src, f), 'utf8');
  for (const page of ['renderer/index.html', 'mobile/index.html']) {
    assert.match(read(page), /thread-links\.js/);
    assert.match(read(page), /thread-links\.css/);
  }
  assert.match(read('phone.js'), /'\.\.\/renderer\/thread-links\.js', '\.\.\/renderer\/thread-links\.css'/);
  assert.match(read('renderer/app.js'), /ThreadLinks/);
  assert.match(read('mobile/app.js'), /ThreadLinks/);
});

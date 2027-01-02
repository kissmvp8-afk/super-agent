'use strict';
// 总管的思考步骤在聊天室里（doing-line.js、app.js answeringBubble）：做完的每一步有勾有用时，正在做的那步在最下面；输入框里不再放它
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createDom } = require('./fake-dom');

const read = f => fs.readFileSync(path.join(__dirname, '../src/renderer', f), 'utf8');

test('each step done keeps its tick and how long it took; the step on now has its own clock', t => {
  t.mock.timers.enable({ apis: ['Date', 'setInterval'], now: 1_000_000 });
  const dom = createDom(), old = { document: globalThis.document, window: globalThis.window };
  t.after(() => Object.assign(globalThis, old));
  globalThis.document = dom.document;
  globalThis.window = { WorkSteps: require('../src/renderer/work-steps') };
  const line = require('../src/renderer/doing-line').make({ showDraft: false });
  const rows = () => line.el.querySelectorAll('.ws-step').map(r => [r.querySelector('.ws-words').textContent, r.querySelector('.ws-dur').textContent]);
  assert.deepEqual(rows(), []);
  t.mock.timers.tick(3000);
  line.set({ words: '正在翻找相关的文件' });
  assert.equal(line.el.querySelector('.doing-time').textContent, '', 'the clock starts again with the step');
  t.mock.timers.tick(400);
  line.set({ words: '正在翻找相关的文件' });   // the same words again are the same step
  line.set({ words: '正在看文件：timetable.py' });
  t.mock.timers.tick(65_000);
  assert.deepEqual(rows(), [['理解你的意思', '3 秒'], ['翻找相关的文件', '<1 秒']]);
  assert.equal(line.el.querySelector('.doing-now').textContent, '正在看文件：timetable.py');
  assert.equal(line.el.querySelector('.doing-time').textContent, '1 分 5 秒');
  assert.deepEqual(line.work().items.map(i => i.ms), [3000, 400, 65_000]);
  line.stop();
});

test('nothing of it is put in the input box: what stays there only says that 停 has something to stop', () => {
  const app = read('app.js');
  assert.doesNotMatch(app, /doingBox\.(append|replaceChildren)/);
  assert.match(read('index.html'), /<span id="composer-doing" class="composer-doing" hidden><\/span>/);
  assert.match(read('water.css'), /#composer-doing\.composer-doing:empty \{ display: none; \}/);
});

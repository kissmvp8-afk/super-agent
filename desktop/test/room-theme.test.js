'use strict';
// 聊天室随项目类型换风格（room-theme.js）：按项目名、目标和层判断是探究型、设计型、开发型还是写作型；手动选的按项目记住。
const test = require('node:test');
const assert = require('node:assert/strict');
const T = require('../src/renderer/room-theme.js');

const floor = (template, goal = '') => ({ id: template, template, goal, level: 1, name: template });

test('a research project is a lab notebook even when its floors talk about design', () => {
  assert.equal(T.themeOf({ name: 'tita-论文', floors: [floor('survey', '算法设计调研'), floor('research', '实验设计'), floor('writing')] }), 'lab');
});

test('each kind of project gets its own style', () => {
  assert.equal(T.themeOf({ name: '品牌海报', goal: '做一套视觉设计' }), 'studio');
  assert.equal(T.themeOf({ name: 'ledger', goal: '写一个记账小程序', floors: [floor('build')] }), 'workshop');
  assert.equal(T.themeOf({ name: '长篇小说', goal: '写完第一卷书稿' }), 'press');
  assert.equal(T.themeOf({ name: '随便', floors: [floor('writing')] }), 'press');
  assert.equal(T.themeOf({ name: '随便' }), '');
});

test('latin words only count as whole words', () => {
  assert.equal(T.themeOf({ name: 'quick build' }), '');
  assert.equal(T.themeOf({ name: '做个 UI 改版' }), 'studio');
});

test('a hand-picked style is remembered per project and wins over the guess', () => {
  const store = new Map();
  global.localStorage = { getItem: k => store.get(k) ?? null, setItem: (k, v) => store.set(k, v), removeItem: k => store.delete(k) };
  const p = { name: 'tita-论文', floors: [floor('research')] };
  assert.equal(T.resolve('/a', p), 'lab');
  T.choose('/a', 'press');
  assert.equal(T.resolve('/a', p), 'press');
  assert.equal(T.resolve('/b', p), 'lab');
  T.choose('/a', 'plain');
  assert.equal(T.resolve('/a', p), '');
  T.choose('/a', 'auto');
  assert.equal(T.choice('/a'), 'auto');
  delete global.localStorage;
});

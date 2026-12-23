'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { modelLabel, strengthOf } = require('../src/drive-words');

test('the model and the thinking strength really sent, in words', () => {
  assert.equal(modelLabel('antigravity', 'gemini-4-hydrogen-high'), 'Gemini 4 Hydrogen');
  assert.equal(strengthOf('antigravity', 'gemini-4-hydrogen-high'), '高');
  assert.equal(modelLabel('claude', 'sonnet'), 'Sonnet');
  assert.equal(strengthOf('claude', 'sonnet'), '高');
  assert.equal(strengthOf('claude', 'opus', { level: 'hard' }), '高');
  assert.equal(strengthOf('claude', 'sonnet', { effort: 'xhigh' }), '很高');
  assert.equal(strengthOf('claude', 'haiku', { level: 'light' }), '不可调');
  assert.equal(modelLabel('deepseek', 'deepseek/deepseek-flash'), 'V4.1 Flash');
  assert.equal(strengthOf('deepseek', 'deepseek/deepseek-flash'), '不分档');
});

test('Codex left to itself shows its own settings, or says it follows them', () => {
  assert.equal(strengthOf('codex', null, { codex: { model: 'gpt-6', effort: 'high' } }), '高');
  assert.equal(modelLabel('codex', null), null);
  assert.equal(strengthOf('codex', null, {}), '按 Codex 自己的设置');
  assert.equal(strengthOf('codex', 'gpt-6', { level: 'normal' }), '中');
});

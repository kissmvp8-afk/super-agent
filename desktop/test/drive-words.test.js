'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { driveWords } = require('../src/drive-words');

test('the hover card names the model and the thinking strength really sent', () => {
  assert.equal(driveWords('antigravity', 'gemini-4-hydrogen-high'), 'Gemini（Gemini 4 Hydrogen · 思考强度 高）');
  assert.equal(driveWords('claude', 'sonnet'), 'Claude（Sonnet · 思考强度 高）');
  assert.equal(driveWords('claude', 'opus', { level: 'hard' }), 'Claude（Opus · 思考强度 高）');
  assert.equal(driveWords('claude', 'sonnet', { effort: 'xhigh' }), 'Claude（Sonnet · 思考强度 很高）');
  assert.equal(driveWords('claude', 'haiku', { level: 'light' }), 'Claude（Haiku · 思考强度 不可调）');
  assert.match(driveWords('deepseek', 'deepseek/deepseek-flash'), /^DeepSeek（V4\.1 Flash · 思考强度 不分档）$/);
});

test('Codex left to itself shows its own settings, or says it follows them', () => {
  assert.match(driveWords('codex', null, { codex: { model: 'gpt-6', effort: 'high' } }), /（gpt-6 · 思考强度 高）$/);
  assert.match(driveWords('codex', null, {}), /（Codex 自己的默认模型 · 思考强度 按 Codex 自己的设置）$/);
  assert.match(driveWords('codex', 'gpt-6', { level: 'normal' }), /（gpt-6 · 思考强度 中）$/);
});

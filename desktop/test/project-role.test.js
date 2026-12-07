'use strict';
// 项目总管的设定文件 src/roles/project.md：项目里的日常对话（coordinatorPrompt）带着它。
const test = require('node:test');
const assert = require('node:assert/strict');
const { role } = require('../src/roles');
const coordinator = require('../src/coordinator');

test('项目总管的设定来自 roles/project.md，项目里的日常对话带着它', () => {
  const text = role('project');
  assert.doesNotMatch(text, /<!--/);
  assert.match(text, /等你拍板/);
  const prompt = coordinator.coordinatorPrompt({ projectName: '记账本', rollingContext: '', userMessage: '进度怎么样' });
  assert.match(prompt, /你是项目「记账本」的项目总管/);
  assert.ok(prompt.includes(text));
  assert.doesNotMatch(prompt, /幕僚长/);
});

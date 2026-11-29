'use strict';
// Work goes to the floor it belongs to and to AIs that can take it (2026-11-28: a survey ask on a research building was planned
// as code and written and checked by Claude, whose quota was at 2%).
const test = require('node:test');
const assert = require('node:assert/strict');
const { floorForWords } = require('../src/floor-actions');
const { selectCritic } = require('../src/planning-review');

const floor = (id, template, state = 'active') => ({ id, template, state, requests: [] });

test('an ask said in a research building stays on its own floors, by its words', () => {
  const building = [floor('s', 'survey'), floor('r', 'research', 'shell'), floor('w', 'writing', 'shell')];
  assert.equal(floorForWords(building, '调研一下四足机器人步态的相关论文').id, 's');
  assert.equal(floorForWords(building, '把第三章的摘要写完').id, 'w');
  assert.equal(floorForWords(building, '再跑一轮训练，调一下奖励函数').id, 'r');
  // no telling words: the building has no build floor, so the active floor takes it, never a build floor made up for it
  assert.equal(floorForWords(building, '整理一下目前的进度').id, 's');
});

test('a building with a build floor keeps plain asks on it; finished floors take nothing', () => {
  const building = [floor('b', 'build'), floor('s', 'survey')];
  assert.equal(floorForWords(building, '加一个导出按钮'), null);
  assert.equal(floorForWords(building, '调研一下竞品的导出方案').id, 's');
  assert.equal(floorForWords([floor('b', 'build'), floor('s', 'survey', 'done')], '调研一下竞品'), null);
  assert.equal(floorForWords([], '调研一下竞品'), null);
});

test('research and survey are critiqued by Gemini when it is there, otherwise by another AI, never the author', () => {
  assert.equal(selectCritic('codex', { available: ['claude', 'codex', 'antigravity'], fallback: () => 'claude' }).critic, 'antigravity');
  assert.equal(selectCritic('codex', { available: ['claude', 'codex'], fallback: () => 'claude' }).critic, 'claude');
  assert.equal(selectCritic('codex', { available: ['codex'], fallback: () => 'codex' }), null);
});

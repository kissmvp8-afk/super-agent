'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { mentions } = require('../src/expert-triggers');

test('a trigger after a negation or inside another English word does not call the expert in', () => {
  for (const [text, word, yes] of [
    ['CartPole 课题，不涉及受试者、动物实验或伦理审批', '伦理', false],
    ['CartPole 课题，不涉及受试者、动物实验或伦理审批', '动物实验', false],
    ['无需 IRB', 'IRB', false], ['非临床研究', '临床', false], ['做一个 HTML 页面', 'ML', false],
    ['需要伦理审批', '伦理', true], ['用 ML 方法', 'ML', true], ['做细胞实验', '细胞', true],
    ['患者数据，不涉及伦理', '患者', true], ['不用 GPU，用细胞和动物实验', '动物实验', true],
  ]) assert.equal(mentions(text, word), yes, text + ' / ' + word);
});

test('a field answered no right after the word does not count, and RL words do not call the clinical expert in', () => {
  for (const [text, word, yes] of [
    ['伦理：不涉及', '伦理', false], ['伦理审批：无', '伦理', false], ['受试者: N/A', '受试者', false],
    ['伦理：需要审批', '伦理', true],
  ]) assert.equal(mentions(text, word), yes, text + ' / ' + word);
  // 2026-12-12 实测: a CartPole paper drew the clinical expert onto its review panel
  const { RESEARCH_EXPERT_SEEDS } = require('../src/research-experts-seeds');
  const clinical = RESEARCH_EXPERT_SEEDS.find(p => p.id === 'biomed-clinical');
  const rl = 'CartPole-v1 上用 PPO，经验回放队列，比较奖励塑形；伦理：不涉及';
  assert.equal(clinical.triggers.some(t => mentions(rl, t)), false);
  assert.equal(clinical.triggers.some(t => mentions('前瞻性队列研究的患者', t)), true);
});

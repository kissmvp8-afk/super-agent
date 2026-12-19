'use strict';
// The 10th CartPole run (main 48a90c2): the experts' names on the project card brought IRB lines into a simulation, a refuted
// hypothesis read 已验证, and the swarm card cut a metric's name and the adopted plan's title mid-word.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const triggers = require('../src/expert-triggers');
const { Experts } = require('../src/experts');
const fork = require('../src/research-fork');
const { swarmView } = require('../src/swarm-view');
const Stage = require('../src/renderer/stage.js');

const CARD = ['已定背景（小区与项目总管交接）', '课题：PPO 在 CartPole-v1 上比较 RL Zoo 超参数与默认超参数',
  '成功标准：', '- 5 个种子最低回报 ≥ 475', '楼层：调研层、研究层、写作层', '专家：强化学习研究员、伦理与AI合规审查员、论文审稿师'].join('\n');

test('1. the experts named on the project card do not make a topic involve people', () => {
  assert.equal(triggers.humanSubjects(CARD), false);
  assert.equal(triggers.mustApplies('必须：涉及人类受试者的研究须先取得伦理审批（IRB）', { goal: CARD, template: 'research' }), false);
  assert.equal(triggers.adviceApplies('知识：IACUC 动物实验伦理批件', { goal: CARD, template: 'research' }), false);
  assert.equal(triggers.mustApplies('IRB 批件号写进方法', { goal: CARD, template: 'research' }), false);
  // the user's own words still count
  assert.equal(triggers.humanSubjects(CARD.replace('课题：', '课题：用问卷收集玩家反馈，')), true);
  // the research floor's prompt: no IRB / IACUC knowledge nor the 【硬红线】 approval line for this card
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tenth-'));
  const experts = new Experts(path.join(dir, 'experts.json'));
  assert.doesNotMatch(experts.prompt(dir, 'r1', 'research', CARD), /IRB|IACUC|赫尔辛基|须先取得正式伦理审批/);
  assert.match(experts.prompt(dir, 'r1', 'research', CARD.replace('课题：', '课题：招募 30 名人类受试者，')), /IRB|伦理审批/);
  assert.equal(triggers.ownWords('课题：x\n楼层：研究层\n专家：伦理审查员'), '课题：x\n\n');
});

test('2. a finished line says where the bar stands, not that the hypothesis held', () => {
  assert.equal(Stage.claimStatus({ done: true, best: { pass: true } }), '已结束 · 达标');
  assert.equal(Stage.claimStatus({ done: true, best: { pass: false } }), '已结束 · 没达标');
});

test('3. a branch keeps its metric name whole and says a missed main bar first', () => {
  const metric = { key: 'min_ret', label: 'Zoo 参数 5 个种子最低回报', unit: '', op: '>=', target: 475 };
  const kid = { done: true, met: 2, total: 3, verdict: [{ key: 'min_ret', value: 103.1, pass: false }] };
  // (15th run) no space is left where the seed count sat next to Chinese
  assert.equal(fork.result(kid, metric), 'Zoo 参数最低回报 103.1 没过，3 项门槛过了 2 项');
  assert.equal(fork.result({ done: true, met: 2, total: 3, metrics: { min_ret: 480 } }, metric), 'Zoo 参数最低回报 480，3 项门槛过了 2 项');
  assert.equal(fork.result({ done: true, passed: true, met: 3, total: 3, metrics: { min_ret: 498 } }, metric), 'Zoo 参数最低回报 498，全部达标');
});

test('3. the adopted plan\'s title is not cut mid-sentence', () => {
  const title = 'Zoo 组 n_steps 改成 32，默认组保持不变';
  const research = { request: 'q', roadmap: { thresholds: [{ key: 'min_ret', label: '最低回报', op: '>=', target: 475 }] },
    rounds: [{ n: 2, step: 'decided', fork: { children: [{ title, done: true, chosen: true, passed: true, met: 1, total: 1 },
      { title: '加大学习率', done: true, met: 0, total: 1 }] } }] };
  const sv = swarmView({ template: 'research', swarm: 2, research, machine: { kind: 'local', slots: [{}, {}] } });
  assert.equal(sv.summary, '分叉已完成，采用「' + title + '」');
});

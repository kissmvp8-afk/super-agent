'use strict';
// The writing layer on a real run (2026-12-11, PPO on CartPole-v1 with SB3 defaults vs RL Baselines3 Zoo): every fact and the
// title carried the floor goal's whole hand-off block (local Python path included), every chapter stopped for sign-off on that
// block and on plain lead-ins before a cited fact, and the abstract was refused three times for 「CartPole-v1」「SB3」「两轮」
// with no word on where.
const test = require('node:test');
const assert = require('node:assert/strict');
const paper = require('../src/paper');
const { assess } = require('../src/paper-proof');

const handoff = '\n\nPPO 在 CartPole 上 3 万步能否达标。\n\n已定背景（小区与项目总管交接）\n资料与线索：\n- 本机 Python 环境 /home/user/venv，CPU 训练\n楼层：调研层、研究层、写作层';
const writingGoal = '根据调研出处和实测结果分章撰写论文，回答「比较 SB3 默认超参数和 RL Baselines3 Zoo 公布的调优超参数」。' + handoff;
const researchGoal = '根据调研推荐设计对照实验，验证「比较 SB3 默认超参数和 RL Baselines3 Zoo 公布的调优超参数」，记录门槛。' + handoff;
const threshold = { key: 'ret', label: '平均回报', unit: '', op: '>=', target: 475 };
const state = goal => ({ status: 'done', goal, roadmap: { thresholds: [threshold] },
  rounds: [{ n: 1, step: 'decided', verdict: [], data: { metrics: { ret: 500 }, settings: { steps: { value: 30000, label: '训练步数' } } } }] });

test('facts name the room, never the hand-off block or a local path', () => {
  const one = paper.evidence({ room: () => [{ template: 'research', name: '研究层', floor: 'r' }], floor: () => ({ requests: ['a'] }) },
    '/p', 'w', { get: () => state(researchGoal) });
  const texts = Object.values(one.facts);
  assert.ok(texts.includes('研究层第 1 轮的平均回报为 500'));
  assert.ok(texts.includes('研究层的实验设定：训练步数为 30000'));
  assert.ok(texts.every(t => !t.includes('/home/') && !t.includes('已定背景') && !t.includes('\n')), texts.join(' | '));
  assert.equal(one.experiments[0].request, 'a');
  // Two experiments in one paper keep apart by their question (cut at 40 characters).
  const two = paper.evidence({ room: () => [{ template: 'research', name: '研究层', floor: 'r' }], floor: () => ({ requests: ['a', 'b'] }) },
    '/p', 'w', { get: req => state(req === 'a' ? researchGoal : '另一个问题') });
  const names = two.experiments.map(e => e.name);
  assert.deepEqual(names, ['研究层 · 比较 SB3 默认超参数和 RL Baselines3 Zoo 公布的调优超参数', '研究层 · 另一个问题']);
  assert.equal(paper.experimentName('研究层', researchGoal, true), names[0], 'the reproducibility export finds the experiment by the same name');
});

test('the paper title is the question asked; the gate reads the goal\'s first line, not the hand-off', () => {
  assert.equal(paper.paperTitle({ goal: writingGoal, paper: {} }), '比较 SB3 默认超参数和 RL Baselines3 Zoo 公布的调优超参数');
  assert.equal(paper.paperTitle({ goal: writingGoal, paper: { title: '小预算下 PPO 超参数对照' } }), '小预算下 PPO 超参数对照');
  const heading = paper.proofHeading({ goal: writingGoal, paper: {} });
  assert.equal(heading, '根据调研出处和实测结果分章撰写论文，回答「比较 SB3 默认超参数和 RL Baselines3 Zoo 公布的调优超参数」。');
  const data = { facts: { F1: '研究层第 1 轮的平均回报为 500' }, factInfo: {}, texts: {} };
  const gate = assess({ title: '实验', body: '基线实验中，{{F1}}。' }, data, { heading });
  assert.equal(gate.decision, 'ALLOW', JSON.stringify(gate.results));
  const before = assess({ title: '实验', body: '基线实验中，{{F1}}。' }, data, { heading: writingGoal });
  assert.equal(before.decision, 'REVIEW', 'the whole goal as heading is what stopped every chapter');
});

test('a short lead-in before a cited fact passes; a comparison or a conclusion still waits for the person', () => {
  const data = { facts: { F1: '研究层第 1 轮的平均回报为 500', F2: '研究层第 2 轮的平均回报为 417' }, factInfo: {}, texts: {} };
  const decide = body => assess({ title: '实验', body }, data, {}).decision;
  for (const body of ['基线实验中，{{F1}}。', 'Zoo 组的结果是 {{F2}}。', '复现实验换用新种子后，默认组 {{F1}}。'])
    assert.equal(decide(body), 'ALLOW', body);
  for (const body of ['两次实验都没有超出预算（{{F1}}，{{F2}}）。', '默认组明显好于 Zoo 组（{{F1}}，{{F2}}）。',
    '这说明调优参数在小预算下失效（{{F2}}）。', '在 SB3 的默认设置下，{{F1}}。', '我们在这台机器上按论文里写的完整流程反复训练后得到 {{F1}}。'])
    assert.equal(decide(body), 'REVIEW', body);
});

test('environment and library names with digits pass the writing check; a refusal quotes the spot', () => {
  const data = { facts: { F1: 'x' }, factInfo: {}, sources: [] };
  const ok = '本文以 PPO 在 CartPole-v1 上训练，比较 SB3、Stable-Baselines3 与 RL Baselines3 Zoo，做了两轮实验（{{F1}}），第一轮和第二轮都用同一脚本，两轮都达标，另见 LunarLander-v2。';
  assert.equal(paper.checkBody(ok, data), ok);
  assert.throws(() => paper.checkBody('学习率为 0.0003。', data), /「学习率为 0\.0003。」里的「0\.0003」/);
  assert.throws(() => paper.checkBody('一共训练了五十轮。', data), /「五十轮」/);
  // 2026-12-15 第八次实测：指的是哪一轮，不是数了几轮
  for (const body of ['最后一轮还没有换新种子复现（{{F1}}）。', '上一轮和这一轮用同一脚本（{{F1}}）。', '同一轮里换了种子，下一轮再比较（{{F1}}）。'])
    assert.equal(paper.checkBody(body, data), body);
  assert.throws(() => paper.checkBody('最后一轮回报提高了一倍。', data), /一倍/);
  assert.throws(() => paper.checkBody('平均回报为 475。', data), /「475」/);
});

'use strict';
// The third real run (2026-12-12, PPO on CartPole-v1, SB3 defaults vs RL Baselines3 Zoo): the abstract printed
// 「研究层第 0 轮的default_min_seed_return为 498.2」 and 「在 研究层的实验设定：环境步预算为 30000步 的限制下」, the to-do card showed
// 「{{F28}}」「[[S1]]」 and a cut 「{{F25}」, and 「我们做了两轮实验」 waited for the person's sign-off.
const test = require('node:test');
const assert = require('node:assert/strict');
const paper = require('../src/paper');
const { assess, spelled } = require('../src/paper-proof');
const { readMetrics } = require('../src/machine');

const threshold = { key: 'zoo_min', label: 'Zoo 组最低种子回报', unit: '回报', op: '>=', target: 475 };
const round = n => ({ n, step: 'decided', verdict: [], data: {
  metrics: { zoo_min: 188.36, default_min: 498.2 },
  labels: { default_min: { label: '默认组最低种子回报', unit: '回报' } },
  settings: { budget: { value: 30000, label: '环境步预算', unit: '步' } } } });
const state = { status: 'done', goal: '验证「比较 SB3 默认超参数和 RL Baselines3 Zoo 公布的调优超参数」', roadmap: { thresholds: [threshold] },
  rounds: [round(0), round(1)] };
const floors = requests => ({ room: () => [{ template: 'research', name: '研究层', floor: 'r' }], floor: () => ({ requests }) });

test('a fact reads in the paper without the room name, the set-up label or the metric key', () => {
  const data = paper.evidence(floors(['a']), '/p', 'w', { get: () => state });
  const facts = Object.entries(data.facts);
  const id = text => facts.find(([, t]) => t === text)?.[0];
  // What the writer and the checks read still names the experiment.
  const f1 = id('研究层第 0 轮的默认组最低种子回报为 498.2'), setting = id('研究层的实验设定：环境步预算为 30000步');
  assert.ok(f1 && setting, facts.map(([, t]) => t).join(' | '));
  const body = '第一轮中，{{' + f1 + '}}。在 {{' + setting + '}} 的限制下训练。';
  const md = paper.readable(body, data);
  // (5th CartPole run) the unit that only repeats the metric's name is dropped, and the set-up reads as a noun phrase.
  assert.equal(md, '第一轮中，第 0 轮的默认组最低种子回报为 498.2。在环境步预算为 30000 步的限制下训练。');
  assert.ok(!/default_min|研究层|实验设定/.test(md), md);
  // A paper on two experiments keeps their names in the prose too.
  const two = paper.evidence(floors(['a', 'b']), '/p', 'w', { get: () => state });
  assert.match(paper.readable('{{F1}}', two), /^研究层 · /);
  // A paper made before keeps reading its facts as they were.
  assert.equal(paper.readable('{{F1}}', { facts: { F1: '研究层第 0 轮的平均回报为 500' } }), '研究层第 0 轮的平均回报为 500');
});

test('the evaluation script can name its metrics; only metrics it reported keep a name', () => {
  const out = readMetrics(JSON.stringify({ metrics: { a: 1, b: 2 }, labels: { a: { label: '默认组最低回报', unit: '回报' }, b: '最大步数', c: '没测', d: { label: 'https://x' } } }));
  assert.deepEqual(out.labels, { a: { label: '默认组最低回报', unit: '回报' }, b: { label: '最大步数' } });
  assert.equal(readMetrics(JSON.stringify({ metrics: { a: 1 } })).labels, undefined);
});

test('a sentence shown to the person spells its facts and sources out', () => {
  const data = { facts: { F1: '研究层第 0 轮的平均回报为 500' }, prose: { F1: '第 0 轮的平均回报为 500' } };
  assert.equal(spelled('本文以 PPO 为例（{{F1}}），比较两组超参数[[S1]]', data), '本文以 PPO 为例（第 0 轮的平均回报为 500），比较两组超参数[S1]');
  assert.equal(spelled('门槛（{{F9}}）', data), '门槛（{{F9}}）', 'a fact the evidence lacks stays visible');
});

test('a sentence that only says how many rounds ran passes when the count is right', () => {
  const data = { facts: {}, factInfo: {}, texts: {}, experiments: [{ rounds: [{ n: 0 }, { n: 1 }] }] };
  const decide = body => assess({ title: '实验', body }, data, {}).decision;
  assert.equal(decide('我们做了两轮实验。'), 'ALLOW');
  assert.equal(decide('本文共进行了 2 轮实验。'), 'ALLOW');
  assert.equal(decide('我们做了三轮实验。'), 'REVIEW', 'a wrong count still goes to the person');
  assert.equal(decide('我们做了两轮实验，都达标了。'), 'REVIEW');
});

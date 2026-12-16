'use strict';
// 第九次 CartPole 实测（2026-12-15，main e49bbb4）的五条修正：没选中的方案进成品与蜂群卡、研究层提示不带无关的伦理审批、
// 换种子复现之后的轮次和同种子的轮次比、楼号 / 截断 / 假设状态这些小问题。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const fork = require('../src/research-fork');
const { swarmView } = require('../src/swarm-view');
const { roundReport } = require('../src/research-report');
const paper = require('../src/paper');
const repro = require('../src/paper-repro');
const Stage = require('../src/renderer/stage.js');
const { Experts } = require('../src/experts');
const { adviceApplies, mustApplies, mentions } = require('../src/expert-triggers');
const { floorPrompt } = require('../src/floor-talk');
const { clause } = require('../src/text-cut');
const experience = require('../src/experience');

const T = [{ key: 'zoo_min_return', label: 'Zoo 最低回报', op: '>=', target: 475, unit: '' }, { key: 'mean', label: '平均回报', op: '>=', target: 400, unit: '' }];
const verdict = (zoo, mean) => [{ key: 'zoo_min_return', value: zoo, pass: zoo >= 475 }, { key: 'mean', value: mean, pass: mean >= 400 }];
// round 3 tried three plans; only the first passed (the 9th run: n_steps 128 / n_epochs 10 / n_envs 4)
function forkedRound() {
  return { n: 3, title: 'n_steps 128', step: 'decided', verdict: verdict(498.2, 500), passed: true, data: { metrics: { mean: 500 } },
    fork: { commit: 'a'.repeat(40), children: [
      { id: 'q-r3c0', title: 'n_steps 128', done: true, chosen: true, passed: true, met: 2, total: 2, metrics: { mean: 500 }, verdict: verdict(498.2, 500) },
      { id: 'q-r3c1', title: 'n_epochs 10', done: true, passed: false, met: 0, total: 2, metrics: { mean: 210 }, verdict: verdict(103.1, 210) },
      { id: 'q-r3c2', title: 'n_envs 4', done: true, passed: false, met: 1, total: 2, metrics: { mean: 450 }, verdict: verdict(368.2, 450) },
      { id: 'q-r3c3', title: '加大学习率', failed: '训练报错' },
    ] } };
}
const researchState = () => ({ request: 'q', folder: '/p', goal: 'PPO 在 CartPole-v1 上对比 SB3 默认与 Zoo 超参数', status: 'done',
  roadmap: { goal: 'CartPole', thresholds: T, train: 'python train.py', eval: 'python eval.py' },
  rounds: [{ n: 0, title: '基线', step: 'decided', verdict: verdict(188, 300), data: { metrics: { mean: 300 } } }, forkedRound()],
  handoff: { best: { n: 3 } } });

test('1. the plans not taken carry their main number: alternatives, the log line', () => {
  const metric = { key: 'zoo_min_return', label: 'Zoo 最低回报', unit: '' };
  const alts = fork.alternatives(forkedRound(), metric);
  assert.deepEqual(alts.map(a => [a.title, a.value ?? null, a.failed || null]),
    [['n_epochs 10', 103.1, null], ['n_envs 4', 368.2, null], ['加大学习率', null, '训练报错']]);
  // a branch recorded before this fix has only data.metrics: still read
  assert.equal(fork.valueOf({ metrics: { zoo_min_return: 9 } }, 'zoo_min_return'), 9);
  assert.match(fork.summary(forkedRound().fork.children, metric), /「n_epochs 10」：Zoo 最低回报 103\.1 没过，2 项门槛过了 0 项/);
});

test('1. the paper\'s facts and the experiment record name the plans not taken, numbered after every other fact', () => {
  const state = researchState();
  const floors = { room: () => [{ template: 'research', name: 'CartPole', floor: 'r' }], floor: () => ({ requests: ['q'] }) };
  const data = paper.evidence(floors, '/p', 'w', { get: () => state });
  const ids = Object.keys(data.facts);
  const alts = ids.filter(id => data.factInfo[id].scope === '同轮未采用方案');
  assert.deepEqual(alts.map(id => data.facts[id]), ['CartPole第 3 轮同时试的方案「n_epochs 10」（未采用）的Zoo 最低回报为 103.1',
    'CartPole第 3 轮同时试的方案「n_envs 4」（未采用）的Zoo 最低回报为 368.2']);
  assert.deepEqual(ids.slice(-2), alts, 'numbered last, so chapters already written keep their F numbers');
  assert.equal(data.factInfo[alts[0]].origin, 'machine');
  const r3 = data.experiments[0].rounds.find(r => r.n === 3);
  assert.equal(r3.alternatives.length, 3);
  const body = '另一方案只到{{' + alts[0] + '}}。';
  assert.equal(paper.checkBody(body, { ...data, sources: [] }), body);
});

test('1. the reproduction package keeps the plans not taken in that round\'s trials-raw entry', async () => {
  const snap = await repro.captureResearchRepro({ state: researchState() });
  const r3 = snap.trialsRaw.find(r => r.n === 3);
  assert.deepEqual(r3.alternatives.map(a => [a.title, a.finished, a.primary?.value ?? null]),
    [['n_epochs 10', true, 103.1], ['n_envs 4', true, 368.2], ['加大学习率', false, null]]);
  assert.equal(snap.trialsRaw.find(r => r.n === 0).alternatives, undefined);
});

test('3. the swarm card shows each plan\'s main number, not only 「2/3 达标」', () => {
  const sv = swarmView({ template: 'research', swarm: 3, research: researchState(), machine: { kind: 'local', slots: [{}, {}] } });
  const detail = label => sv.lanes.find(l => l.label === label).detail;
  assert.equal(detail('n_epochs 10'), 'Zoo 最低回报 103.1 没过，2 项门槛过了 0 项');
  assert.equal(detail('n_envs 4'), 'Zoo 最低回报 368.2 没过，2 项门槛过了 1 项');
  assert.equal(detail('n_steps 128'), '已采用 · Zoo 最低回报 498.2，全部达标');
  assert.equal(detail('加大学习率'), '未完成');
});

test('3. a branch\'s result words', () => {
  const metric = { key: 'zoo_min_return', label: 'Zoo 最低回报', unit: '' };
  const kids = forkedRound().fork.children;
  assert.equal(fork.result(kids[1], metric), 'Zoo 最低回报 103.1 没过，2 项门槛过了 0 项');
  assert.equal(fork.result(kids[2], metric), 'Zoo 最低回报 368.2 没过，2 项门槛过了 1 项');
  assert.equal(fork.result(kids[3], metric), '没做完');
  assert.equal(fork.result({ done: true, met: 1, total: 2 }, metric), '2 项门槛过了 1 项');
});

test('4. after a re-run with other seeds, the next round is compared with the round on the usual seeds, and says which way', () => {
  const L = { metric: { op: '>=' }, points: [{ n: 1, value: 200 }, { n: 2, value: 368, rerun: true }, { n: 3, value: 250 }] };
  assert.deepEqual(Stage.recDelta(L, L.points[1]), { words: '换种子重跑 · 比第 1 轮好 84%（种子起伏，不算进退）', tone: '' });
  assert.deepEqual(Stage.recDelta(L, L.points[2]), { words: '更好 25%（比第 1 轮，同一组种子）', tone: 'up' });
  assert.deepEqual(Stage.recDelta(L, L.points[0]), { words: '起点', tone: '' });
  const NOW = 1_800_000_000_000;
  const r = (n, v, extra = {}) => ({ n, title: 't', step: 'decided', endedAt: NOW - (9 - n) * 60e3, verdict: [{ key: 'zoo_min_return', value: v, pass: false }], ...extra });
  const s = rounds => ({ request: 'q', roadmap: { thresholds: [T[0]] }, rounds });
  assert.match(roundReport(s([r(1, 200), r(2, 368, { seedOnly: true })]), NOW).text, /只换了种子，比上一轮好 84%，这是种子带来的起伏/);
  assert.match(roundReport(s([r(1, 200), r(2, 368, { seedOnly: true }), r(3, 250)]), NOW).text, /比第 1 轮（同一组种子）好 25%/);
  assert.match(roundReport(s([r(1, 200), r(2, 250)]), NOW).text, /比上一轮好 25%/);
});

test('2. a simulation topic does not read the IRB / IACUC knowledge nor the ethics-approval item, however it says so', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ninth-'));
  const experts = new Experts(path.join(dir, 'experts.json'));
  for (const goal of ['CartPole 纯仿真，与伦理无关', 'CartPole，伦理审批不适用', 'PPO 在 CartPole 上超过人类水平', 'CartPole 用户数据无'])
    assert.doesNotMatch(experts.prompt(dir, 'r1', 'research', goal), /IRB|IACUC|赫尔辛基|伦理审批批件/, goal);
  for (const goal of ['招募 30 名人类受试者做问卷', '小鼠动物实验', '医院患者数据'])
    assert.match(experts.prompt(dir, 'r1', 'research', goal), /IRB|伦理审批/, goal);
  assert.equal(mentions('与伦理无关', '伦理'), false);
  assert.equal(mentions('伦理审批不适用', '伦理'), false);
  assert.equal(mentions('需要伦理审批', '伦理'), true);
  assert.equal(mustApplies('涉及人类受试者须先取得伦理审批', { goal: 'RLHF 用人类反馈训练', template: 'research' }), false);
  assert.equal(adviceApplies('涉及人类受试者须先取得伦理审批', { goal: '招募人类参与者', template: 'research' }), true);
});

test('5. the floor prompt names its level, or nothing (never 「（ 楼）」)', () => {
  const base = { projectName: 'P', view: null, open: [], userMessage: '进度？' };
  assert.match(floorPrompt({ ...base, floor: { id: 'f', name: '研究层', template: 'research' }, level: 2 }), /「研究层」（2 楼）这一层/);
  const none = floorPrompt({ ...base, floor: { id: 'f', name: '研究层', template: 'research' } });
  assert.doesNotMatch(none, /（\s*楼）/);
  assert.match(none, /「研究层」这一层/);
});

test('5. titles and lesson lines are cut at a clause end, never inside a quote', () => {
  const goal = 'PPO 在 CartPole-v1 上训 3 万步，SB3 默认超参数对比 RL Zoo 调优超参数，5 个种子，门槛是 Zoo 组最低评估回报 ≥ 475';
  assert.equal(clause(goal, 30), 'PPO 在 CartPole-v1 上训 3 万步…');
  const quoted = clause('研究「PPO 在 CartPole-v1 上训 3 万步的 SB3 默认超参数对比」的问题', 30);
  assert.ok(quoted.length <= 30);
  assert.equal((quoted.match(/「/g) || []).length, (quoted.match(/」/g) || []).length, quoted);
  assert.equal(clause('短句', 30), '短句');
  const [win] = experience.extractFromResearchRound({ goal: 'CartPole' }, { n: 3, title: 't', passed: true, step: 'decided',
    change: { summary: '把 n_steps 从 2048 调到 128，让每次策略更新更频繁，同时保持 n_epochs 为 20、gae_lambda 为 0.8、学习率线性衰减到零，以便在三万步内收敛' } });
  assert.ok(win, 'a winning round gives a lesson');
  assert.match(win.text, /^有效实验策略：把 n_steps 从 2048 调到 128[^（]*…（实测达标）$/);
  assert.doesNotMatch(win.text, /学习率线性衰减到$/);
});

test('5. a finished research line no longer says 「在验证」', () => {
  assert.equal(Stage.claimStatus({ done: false }), '在验证');
  assert.equal(Stage.claimStatus({ done: true, best: { pass: true } }), '已结束 · 达标');
  assert.equal(Stage.claimStatus({ done: true, best: { pass: false } }), '已结束 · 没达标');
  assert.equal(Stage.claimStatus({ done: true, best: null }), '已结束');
});

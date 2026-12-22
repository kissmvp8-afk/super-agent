'use strict';
// The 7th CartPole run (2026-12-14, main f6028b9): what was still left after the 6th run's fixes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readableName, groupsOfText, curveLabels } = require('../src/metric-names');
const { normalizeRoadmap, Research } = require('../src/research');
const { Experts } = require('../src/experts');
const { adviceApplies, mustApplies } = require('../src/expert-triggers');

const GOAL = 'PPO 在 CartPole-v1 上训 3 万步，SB3 默认超参数对比 RL Zoo 调优超参数，5 个种子，门槛是 Zoo 组最低评估回报 ≥ 475';
const T = [{ key: 'zoo_min_seed_return', label: 'Zoo 组最低种子回报', op: '>=', target: 475, unit: '' }];

function engineFor(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seventh-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const engine = new Research({ dir: path.join(dir, 'state'), runAI: async () => { throw new Error('stop'); }, who: () => ({ maker: 'a', checker: 'b' }),
    workspaceFor: () => ({}), machineStore: { get: () => null, list: () => [] }, machines: {} });
  const state = engine.create('r1', dir, GOAL);
  state.roadmap = { goal: GOAL, thresholds: T, train: 't', eval: 'e', notes: '' };
  return { engine, state };
}
// five seeds of both groups, the way the script wrote them: each seed's own eval and train numbers, and a few counts
const seedRuns = (seeds, zoo) => seeds.map((seed, i) => ({ seed, metrics: {
  zoo_eval_mean: zoo[i], default_eval_mean: 300 + i, zoo_train_return: 400 + i, zoo_eval_std: 0, zoo_seeds_completed: 5 } }));

test('门槛是「最低值」时，统计按它出自的逐种子指标算；种子 0 也算有效种子', async t => {
  const { engine, state } = engineFor(t);
  const zoo0 = [500, 480.5, 500, 476.25, 500], zoo1 = [500, 500, 490, 500, 500];
  state.rounds = [
    { n: 0, step: 'critique', title: '基线', plan: { title: '基线', what: 'w' }, trace: { seed: null, commit: 'c'.repeat(40) },
      data: { metrics: { zoo_min_seed_return: 476.25 }, seedRuns: seedRuns([0, 1, 2, 3, 4], zoo0) }, verdict: [{ ...T[0], value: 476.25, pass: true }],
      conclusion: { text: '结论', options: [], recommended: 0 } },
  ];
  await engine._critique(state, new AbortController().signal).catch(() => {});
  const st = state.rounds[0].statistics;
  assert.equal(st.uniqueSeeds, 5, JSON.stringify(st));
  assert.equal(st.perSeedOf, 'zoo_eval_mean');   // not the training curve, not the spread, not the count
  assert.ok(Number.isFinite(st.std) && Number.isFinite(st.ci95));
  assert.match(st.note, /5 个种子各自的Zoo 组平均评估取最小值得出/);
  assert.ok(!st.warnings.some(w => /没有每个种子各自的数值/.test(w)), JSON.stringify(st.warnings));

  // round 1 on seeds 42–46 against round 0: both sides compare the five per-seed values
  state.rounds.push({ n: 1, step: 'critique', title: '调参', plan: { title: '调参', what: 'w' }, trace: { seed: 42, commit: 'd'.repeat(40) },
    data: { metrics: { zoo_min_seed_return: 490 }, seedRuns: seedRuns([42, 43, 44, 45, 46], zoo1) }, verdict: [{ ...T[0], value: 490, pass: true }],
    conclusion: { text: '结论', options: [], recommended: 0 } });
  await engine._critique(state, new AbortController().signal).catch(() => {});
  const r1 = state.rounds[1];
  assert.equal(r1.statistics.uniqueSeeds, 5);
  assert.equal(r1.baselineComparison.zoo_min_seed_return.perSeedOf, 'zoo_eval_mean');
});

test('逐种子结果里找不到门槛出自哪个指标时，按种子数报，不说「没有每个种子各自的数值」', async t => {
  const { engine, state } = engineFor(t);
  state.rounds = [{ n: 0, step: 'critique', title: '基线', plan: { title: '基线', what: 'w' }, trace: { seed: null, commit: 'c'.repeat(40) },
    data: { metrics: { zoo_min_seed_return: 123 }, seedRuns: seedRuns([0, 1, 2, 3, 4], [500, 500, 500, 500, 500]) },
    verdict: [{ ...T[0], value: 123, pass: false }], conclusion: { text: '结论', options: [], recommended: 0 } }];
  await engine._critique(state, new AbortController().signal).catch(() => {});
  const st = state.rounds[0].statistics;
  assert.equal(st.seedsRun, 5);
  assert.ok(st.warnings.some(w => /5 个种子汇总后的一个数；每个种子写了自己的结果/.test(w)), JSON.stringify(st.warnings));
});

test('论文的表用门槛自己的值，不把最低值写成均值', () => {
  const { figures } = require('../src/paper-figures');
  const paper = require('../src/paper');
  const exp = { name: '研究层', thresholds: T, rounds: [{ n: 0, metrics: { zoo_min_seed_return: 476.25 },
    statisticsByMetric: { zoo_min_seed_return: { uniqueSeeds: 5, mean: 491.35, std: 11, ci95: 14, perSeedOf: 'zoo_eval_mean' } }, curves: {} }] };
  assert.doesNotThrow(() => figures([exp]));
  const src = fs.readFileSync(path.join(__dirname, '../src/paper-figures.js'), 'utf8');
  assert.match(src, /st\.perSeedOf && Number\.isFinite\(r\?\.metrics\?\.\[key\]\)\) return \{ center: r\.metrics\[key\]/);
  assert.equal(typeof paper.filesFor, 'function');
});

test('完成的种子数有中文名；曲线标题不多空格；研究页曲线用中文名', () => {
  assert.equal(readableName('default_seeds_completed'), '默认组完成的种子数');
  assert.equal(readableName('zoo_seeds_completed'), 'Zoo 组完成的种子数');
  const { figures } = require('../src/paper-figures');
  const out = figures([{ name: '研究层', thresholds: [], rounds: [{ n: 0, metrics: {}, curves: { default_train_return: [[0, 1], [1, 2]], loss: [[0, 1], [1, 0]] } }] }]);
  assert.deepEqual(out.map(f => f.title), ['默认组训练回报曲线', '损失曲线']);
  assert.deepEqual(curveLabels([{ data: { curves: { default_train_return: [[0, 1]], zoo_train_return: [[0, 1]], weird_xyz: [[0, 1]] } } }]),
    { default_train_return: '默认组训练回报', zoo_train_return: 'Zoo 组训练回报' });
  const charts = fs.readFileSync(path.join(__dirname, '../src/renderer/research-charts.js'), 'utf8');
  assert.match(charts, /curveChart\(name, done, curveLabels && curveLabels\[name\], request, /);
  assert.doesNotMatch(charts, /unspecified: '研究模式未声明'|m\.designIdentity \?/);
  for (const f of ['../src/renderer/research.js'])   // 手机只剩白板和聊天（2026-12-18），研究页曲线只在电脑上
    assert.match(fs.readFileSync(path.join(__dirname, f), 'utf8'), /ResearchCharts\.panel\([^)]*[cC]urveLabels, request\)/);
});

test('结果表不重复列同一个数的两个名字，不同组的同值不合并', () => {
  const { tables } = require('../src/paper');
  const exp = { name: '研究层', thresholds: T, rounds: [{ n: 0, labels: {}, metrics: {
    zoo_min_seed_return: 476, zoo_mean_return: 495, zoo_eval_mean: 495, default_mean_return: 300, default_eval_mean: 300,
    default_seeds_completed: 5, zoo_seeds_completed: 5, seeds_completed: 5 } }] };
  const md = tables(exp, x => String(x), false).md;
  assert.match(md, /Zoo 组最低种子回报/);
  assert.match(md, /Zoo 组平均回报/);
  assert.doesNotMatch(md, /Zoo 组平均评估/);
  assert.doesNotMatch(md, /默认组平均评估/);
  assert.match(md, /默认组完成的种子数/);
  assert.match(md, /Zoo 组完成的种子数/);
  assert.doesNotMatch(md, /\| 完成的种子数/);
  assert.doesNotMatch(md, /_seeds_completed|_eval_mean/);
});

test('不涉及人、动物、隐私数据的课题：研究层提示、交付建议、审稿团都不出临床伦理条目', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seventh-experts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const experts = new Experts(path.join(dir, 'experts.json'));
  for (const template of ['research', 'writing']) {
    assert.doesNotMatch(experts.prompt(dir, 'r1', template, GOAL), /IRB|IACUC|赫尔辛基|伦理批件|科技部令|CRediT/, template);
    const { advice } = experts.inspect({ folder: dir, request: 'r1', template, goal: GOAL, scope: 's', attempt: 1, evidence: {}, checks: [] });
    assert.ok(!advice.some(a => /IRB|IACUC|伦理批件|科技部令|CRediT|ICMJE/.test(a)), template + ' ' + advice.join('\n'));
  }
  // a must about human subjects is not a gate for a simulation, and still is for a questionnaire
  assert.equal(mustApplies('必须提供 IRB 伦理批号', { goal: GOAL, template: 'research' }), false);
  assert.equal(mustApplies('必须提供 IRB 伦理批号', { goal: '招募 30 名受试者做问卷', template: 'research' }), true);
  assert.equal(adviceApplies('明确列出全部作者的 CRediT 贡献角色', { goal: GOAL, template: 'writing' }), false);
  assert.equal(adviceApplies('明确列出全部作者的 CRediT 贡献角色', { goal: '投稿 NeurIPS 的论文', template: 'writing' }), true);
  assert.equal(adviceApplies('投稿双盲评审材料须彻底匿名化', { goal: 'CartPole', template: 'writing' }), true);

  const panel = require('../src/paper-review-panel');
  const { SEEDS } = require('../src/experts');
  const profiles = SEEDS.filter(p => ['research-integrity-ai', 'biomed-clinical', 'paper-standards'].includes(p.id));
  const { seats } = panel.compose(profiles, GOAL + '\n实验\n五个种子的评估回报', { goal: GOAL });
  const ethics = seats.find(s => s.id === 'ethics');
  const words = panel.brief(ethics);
  assert.doesNotMatch(words, /IRB|IACUC|赫尔辛基|伦理审批与知情同意、数据/);
  assert.match(ethics.focus, /不涉及人、动物或个人隐私数据/);
  const human = panel.compose(profiles, '问卷', { goal: '招募 30 名受试者做问卷' }).seats.find(s => s.id === 'ethics');
  assert.match(panel.brief(human), /知情同意/);
});

test('路线图没写实验组、门槛只点到一组时，从课题原话读出 default、zoo', () => {
  assert.deepEqual(groupsOfText(GOAL, ['zoo_min_seed_return']), ['default', 'zoo']);
  assert.deepEqual(groupsOfText('训练 PPO 达到 475 分'), []);
  const rm = normalizeRoadmap({ goal: '让 Zoo 组最低回报过 475', train: 't', eval: 'e', thresholds: T }, { text: GOAL });
  assert.deepEqual(rm.groups, ['default', 'zoo']);
  // groups the roadmap wrote in Chinese are not names the form accepts; the project's words still give them
  const rm2 = normalizeRoadmap({ goal: 'g', train: 't', eval: 'e', thresholds: T, groups: ['SB3 默认超参数', 'RL Zoo 调优超参数'] }, { text: GOAL });
  assert.deepEqual(rm2.groups, ['default', 'zoo']);
});

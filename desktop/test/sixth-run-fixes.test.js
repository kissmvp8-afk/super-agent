'use strict';
// The 6th CartPole run (2026-12-14), on PR 293: what was still left after the 5th run's fixes.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { readableName, groupsOfKeys } = require('../src/metric-names');
const { normalizeRoadmap, Research, MARKS } = require('../src/research');
const { Experts } = require('../src/experts');
const { adviceApplies } = require('../src/expert-triggers');

const T = [{ key: 'default_min_seed_return', label: '默认组最低种子回报', op: '>=', target: 475, unit: '' }];

test('「实验」章写自己的实测时，「结论标明出处」不再把它退回去要引用', () => {
  const paper = require('../src/paper');
  assert.equal(paper.ownWork('实验'), true);
  assert.equal(paper.ownWork('相关工作'), false);
  const work = fs.readFileSync(path.join(__dirname, '../src/paper-work.js'), 'utf8');
  assert.match(work, /ownWork: paper\.ownWork\(c\.title\)/);
  const experts = fs.readFileSync(path.join(__dirname, '../src/experts.js'), 'utf8');
  assert.match(experts, /return d\.ownWork === true \|\| \(d\.independent === true && d\.sources\?\.length > 0\);/);
});

test('第六次实测里的指标名都有中文名', () => {
  const names = Object.fromEntries(['default_seeds_passing_475', 'zoo_mean_return', 'zoo_seeds_passing_475', 'default_max_env_steps',
    'zoo_max_env_steps', 'zoo_eval_mean', 'default_train_return', 'zoo_train_return'].map(k => [k, readableName(k)]));
  assert.deepEqual(names, {
    default_seeds_passing_475: '默认组达到 475 的种子数', zoo_mean_return: 'Zoo 组平均回报', zoo_seeds_passing_475: 'Zoo 组达到 475 的种子数',
    default_max_env_steps: '默认组环境步数上限', zoo_max_env_steps: 'Zoo 组环境步数上限', zoo_eval_mean: 'Zoo 组平均评估',
    default_train_return: '默认组训练回报', zoo_train_return: 'Zoo 组训练回报' });
});

test('论文的图、表只有一个实验时不带「研究层」，尝试编号读成第几次运行', () => {
  const { figures } = require('../src/paper-figures');
  const exp = { name: '研究层', thresholds: [], rounds: [{ n: 0, metrics: {}, curves: { zoo_train_return: [[0, 1], [1, 2]] } }] };
  const out = figures([exp]);
  assert.equal(out[0].title, 'Zoo 组训练回报曲线');   // 7th run: no space before 曲线
  const src = fs.readFileSync(path.join(__dirname, '../src/paper.js'), 'utf8');
  assert.match(src, /'第 ' \+ a\.round \+ ' 轮 · 第 ' \+ i \+ ' 次运行 · '/);
  assert.match(src, /const title = many \? exp\.name : '实验结果'/);
});

test('门槛是汇总数（最低种子回报）时，统计用每个种子自己的回报', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sixth-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const machine = { id: 'm1', kind: 'local', name: '这台电脑', folder: dir, paid: false };
  const engine = new Research({ dir: path.join(dir, 'state'), runAI: async () => '', who: () => ({ maker: 'a', checker: 'b' }),
    workspaceFor: () => ({ exists: () => true, files: dir }), machineStore: { get: () => machine, list: () => [machine] }, machines: {}, handsOff: () => 'full' });
  const state = engine.create('r1', dir, 'CartPole 默认超参与 Zoo 超参比较');
  state.roadmap = { goal: state.goal, thresholds: T, train: 't', eval: 'e', notes: '' };
  const seedRuns = [42, 43, 44, 45, 46].map((seed, i) => ({ seed, metrics: { default_return: 480 + i * 5 } }));
  state.rounds = [{ n: 0, step: 'critique', title: '基线', plan: { title: '基线', what: 'w' }, trace: { seed: null, commit: 'c'.repeat(40) },
    data: { metrics: { default_min_seed_return: 480 }, seedRuns }, verdict: [{ ...T[0], value: 480, pass: true }],
    conclusion: { text: '结论', options: [], recommended: 0 } }];
  engine.runAI = async () => { throw new Error('stop'); };
  await engine._critique(state, new AbortController().signal).catch(() => {});
  const st = state.rounds[0].statistics;
  assert.equal(st.uniqueSeeds, 5, JSON.stringify(st));
  assert.equal(st.perSeedOf, 'default_return');
});

test('纯仿真课题的专家提示里没有 IRB、赫尔辛基宣言', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sixth-experts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const experts = new Experts(path.join(dir, 'experts.json'));
  const text = experts.prompt(dir, 'r1', 'research', 'CartPole 上 PPO 默认超参与 Zoo 调参超参比较');
  assert.doesNotMatch(text, /赫尔辛基|IRB|IACUC/);
  assert.equal(adviceApplies('涉人研究须在招募前获伦理委员会（IRB）正式批准', { goal: '招募 30 名受试者做问卷', template: 'research' }), true);
});

test('路线图没写实验组时，从门槛的指标名读出 default、zoo', () => {
  assert.deepEqual(groupsOfKeys(['default_min_seed_return', 'zoo_min_seed_return', 'zoo_mean_return']), ['default', 'zoo']);
  assert.deepEqual(groupsOfKeys(['score']), []);
  const rm = normalizeRoadmap({ goal: 'g', train: 't', eval: 'e', thresholds: [T[0], { ...T[0], key: 'zoo_min_seed_return', label: 'Zoo 组最低种子回报' }] });
  assert.deepEqual(rm.groups, ['default', 'zoo']);
});

test('第 0 轮说改了文件、实际一个没改，也退回重做', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sixth-round0-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const machine = { id: 'm1', kind: 'local', name: '这台电脑', folder: dir, paid: false };
  const ws = { exists: () => true, files: dir, base: () => ({ commit: 'a'.repeat(40) }), head: async () => 'a'.repeat(40), commit: async () => 'b'.repeat(40), git: async () => '' };
  const engine = new Research({ dir: path.join(dir, 'state'), runAI: async () => ({ output: MARKS.change[0] + '\n' + JSON.stringify({ summary: '加了评估脚本', files: ['super_agent_eval.py'] }) + '\n' + MARKS.change[1] }),
    who: () => ({ maker: 'a', checker: 'b' }), workspaceFor: () => ws, machineStore: { get: () => machine, list: () => [machine] }, machines: {}, handsOff: () => 'full' });
  const state = engine.create('r1', dir, 'CartPole');
  state.roadmap = { goal: 'g', thresholds: T, train: 't', eval: 'e', notes: '' };
  engine._begin(state, { n: 0, plan: { title: '基线', what: '跑基线' }, auto: true });
  await engine._change(state, new AbortController().signal);
  const r = state.rounds.at(-1);
  assert.equal(r.step, 'change');
  assert.match(r.problems[0], /一个文件都没有变/);
});

test('Scholar 空白页不当成 0 篇；后台打开的窗口不抢焦点、用完就关', () => {
  const fp = require('../src/field-papers');
  const vm = require('node:vm');
  const page = body => vm.runInNewContext('(' + fp.scholarPage.toString() + ')()', {
    document: { body: { innerText: body }, title: '', querySelector: () => null, querySelectorAll: () => [] }, location: { pathname: '/scholar', hostname: 'scholar.google.com' } });
  assert.equal(page('').empty, undefined);
  assert.equal(page('Your search - x - did not match any articles.').empty, true);
  const pane = fs.readFileSync(path.join(__dirname, '../src/browser-pane.js'), 'utf8');
  assert.match(pane, /else this\.win\.showInactive\(\);/);
});

test('GitHub 链接在任何地方读都走原文，不读网页', async () => {
  const doc = require('../src/public-document');
  const src = fs.readFileSync(path.join(__dirname, '../src/public-document.js'), 'utf8');
  assert.match(src, /readGithubCopy\(source, full, signal, url\.href\)/);
  assert.equal(typeof doc.readOfficial, 'function');
});

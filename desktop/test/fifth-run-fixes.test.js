'use strict';
// The 5th CartPole run (2026-12-13): a code step that changed nothing, a seed re-run called 「更好」, metric keys in the paper,
// a GitHub file cut before the part that mattered, unrelated experts, AI markers in tips, an empty group list.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Research, MARKS, normalizeRoadmap } = require('../src/research');
const { readableName } = require('../src/metric-names');
const { plainWords } = require('../src/plain-words');
const { readMetrics } = require('../src/machine');
const { checkBody } = require('../src/paper');
const { fileText } = require('../src/github-source');
const lit = require('../src/literature-order');
const { mentions } = require('../src/expert-triggers');
const { FloorStore } = require('../src/floors');

const T = [{ key: 'score', label: '回报', op: '>=', target: 475, unit: '' }];

function engineWith(t, ws) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fifth-run-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const machine = { id: 'm1', kind: 'local', name: '这台电脑', folder: dir, paid: false };
  const engine = new Research({ dir: path.join(dir, 'state'), runAI: async () => '', who: () => ({ maker: 'a', checker: 'b' }),
    workspaceFor: () => ws, machineStore: { get: () => machine, list: () => [machine] }, machines: {}, handsOff: () => 'full' });
  const state = engine.create('r1', dir, 'CartPole 上 PPO 调参能否稳定达标');
  Object.assign(state, { confirmed: true, machine: machine.id, status: 'running' });
  state.roadmap = { goal: state.goal, thresholds: T, train: 'python train.py', eval: 'python eval.py', notes: '' };
  state.rounds = [{ n: 0, step: 'decided', title: '基线', plan: { title: '基线', what: 'w' }, trace: { seed: 42 },
    data: { metrics: { score: 300 } }, verdict: [{ ...T[0], value: 300, pass: false }] }];
  return { engine, state };
}
function fakeWorkspace(changed = []) {
  let n = 0;
  return { exists: () => true, files: os.tmpdir(), base: () => ({ commit: 'a'.repeat(40) }), head: async () => 'a'.repeat(40),
    commit: async () => String(++n).repeat(40).slice(0, 40), git: async args => args[0] === 'diff' ? changed.join('\n') : '' };
}
const changeReport = summary => MARKS.change[0] + '\n' + JSON.stringify({ summary, files: ['ppo.yml', 'train.py'] }) + '\n' + MARKS.change[1];

test('改代码那一步说改了文件、实际一个没改：直接退回，不交给审改动', async t => {
  const { engine, state } = engineWith(t, fakeWorkspace([]));
  engine._begin(state, { n: 1, plan: { title: '调大学习率', what: '把学习率改成 3e-4' }, auto: true });
  engine.runAI = async () => ({ output: changeReport('改了 ppo.yml 和 train.py 的学习率') });
  await engine._change(state, new AbortController().signal);
  const r = state.rounds.at(-1);
  assert.equal(r.step, 'change');
  assert.equal(r.returns, 1);
  assert.match(r.problems[0], /一个文件都没有变/);
  assert.equal(r.seedOnly, undefined);
});

test('换种子重跑的一轮不再找 AI 写执行单，直接开跑，并标成重跑', async t => {
  const { engine, state } = engineWith(t, fakeWorkspace([]));
  let asked = 0;
  engine.runAI = async () => { asked++; throw new Error('不该问 AI'); };
  engine._begin(state, { n: 1, plan: { title: '换一批种子复现', what: '代码不动，换新种子再跑', newSeed: true }, auto: true });
  await engine._change(state, new AbortController().signal);
  const r = state.rounds.at(-1);
  assert.equal(asked, 0);
  assert.equal(r.step, 'run');
  assert.equal(r.seedOnly, true);
  assert.ok(Number.isInteger(r.nextSeed) && r.nextSeed !== 42);
  assert.match(r.change.summary, /换随机种子/);
});

test('只换种子的一轮不算最好一轮', () => {
  const { best } = require('../src/research');
  const rounds = [{ n: 0, step: 'decided', data: { metrics: { score: 300 } }, verdict: [{ ...T[0], value: 300, pass: false }] },
    { n: 1, step: 'decided', seedOnly: true, data: { metrics: { score: 480 } }, verdict: [{ ...T[0], value: 480, pass: true }] }];
  assert.equal(best({ roadmap: { thresholds: T }, rounds })?.n, 0);
});

test('评估脚本没写名字的指标得到中文名；有未知词时保持原名', () => {
  assert.equal(readableName('default_min_seed_return'), '默认组最低种子回报');
  assert.equal(readableName('tuned_eval_mean'), '调参组平均评估');
  assert.equal(readableName('return_std'), '回报标准差');
  assert.equal(readableName('foo_bar_return'), null);
  const data = readMetrics(JSON.stringify({ metrics: { default_min_seed_return: 188.4, tuned_min_seed_return: 500 } }));
  assert.equal(data.labels.default_min_seed_return.label, '默认组最低种子回报');
});

test('per_seed 表里的种子可以写成对象列表', () => {
  const data = readMetrics(JSON.stringify({ metrics: { eval_mean: 480 },
    per_seed_eval_mean: { default: [{ seed: 0, value: 470 }, { seed: 1, mean: 490 }] } }));
  const runs = (data.seedRuns || []).filter(r => r.group === 'default' || r.label === 'default' || true);
  assert.ok(runs.length >= 2, JSON.stringify(data.seedRuns));
});

test('给人看的话里不出现 [[S1]]、{{F2}} 和「。。」', () => {
  assert.equal(plainWords('见 [[S1]] 与 {{F2}}。。请补查。'), '见 出处 1 与 实测 2。请补查。');
  assert.equal(plainWords('补查。.请'), '补查。请');
  assert.equal(plainWords('看 [[notes/a.md]]'), '看 a.md');
});

test('「实验」「结果」这类写自己工作的章节不强求引用调研出处', () => {
  const data = { facts: { F1: { value: 1 } }, factInfo: {}, sources: [] };
  const body = '我们在 CartPole 上比较了默认设置和调参设置，调参组的表现更稳定，见 {{F1}}。';
  assert.doesNotThrow(() => checkBody(body, data, '实验'));
});

test('GitHub 长文件按链接行号或说明里的词截取，不再只给开头', () => {
  const long = Array.from({ length: 2000 }, (_, i) => i === 1500 ? 'CartPole-v1:' : 'line ' + i).join('\n');
  const byFocus = fileText(long, { title: 'ppo.yml', focus: ['CartPole-v1'] }, 2000);
  assert.match(byFocus, /CartPole-v1:/);
  assert.match(byFocus, /第 \d+–\d+ 行/);
  const byLines = fileText(long, { title: 'ppo.yml', lines: { from: 100, to: 102 } });
  assert.match(byLines, /line 100/);
  assert.doesNotMatch(byLines, /line 200\b/);
  const src = lit.openSource('https://github.com/DLR-RM/rl-baselines3-zoo/blob/master/hyperparams/ppo.yml#L10-L40');
  assert.deepEqual(src.lines, { from: 10, to: 40 });
});

test('「不涉及人类受试者、动物实验」不会把伦理、湿实验专家叫进来', () => {
  const brief = '本研究为纯仿真，不涉及人类受试者、动物实验和伦理审批。';
  assert.equal(mentions(brief, '受试者'), false);
  assert.equal(mentions(brief, '动物实验'), false);
  assert.equal(mentions('需要招募受试者', '受试者'), true);
  const reward = require('../src/research-experts-seeds').RESEARCH_EXPERT_SEEDS.find(e => (e.triggers || []).includes('奖励设计'));
  assert.ok(reward);
  for (const loose of ['reward', '奖励', '强化学习', 'RL', 'PPO']) assert.ok(!reward.triggers.includes(loose), loose);
});

test('项目卡片还没确认时，空项目的占位层不写「1F 开发层 待建」', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fifth-floors-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new FloorStore(path.join(dir, 'floors.json'));
  const [lot] = store.list(path.join(dir, 'p'), []);
  assert.equal(lot.virtual, true);
  assert.equal(lot.requests.length, 0);
  const ui = fs.readFileSync(path.join(__dirname, '../src/renderer/floors.js'), 'utf8');
  assert.match(ui, /const lot = f\.virtual && !\(f\.requests \|\| \[\]\)\.length;/);
  assert.match(ui, /if \(lot\) name\.append\(el\('b', '', '还没有楼层'\)\)/);
});

test('路线图带上要比较的实验组，界面预先填进「计划要测哪些组」', () => {
  const rm = normalizeRoadmap({ goal: 'g', thresholds: T, train: 'python train.py', eval: 'python eval.py', groups: ['default', 'tuned lr', 'default', '调参'] });
  assert.deepEqual(rm.groups, ['default', 'tuned_lr']);
  const ui = fs.readFileSync(path.join(__dirname, '../src/renderer/research.js'), 'utf8');
  assert.match(ui, /plugin\.id === 'groups' && values\.groups == null && rm\.groups/);
});

test('没配对 Gemini 会员扩展时调研不等扩展；投稿下拉默认跟论文自己的预审轨道', () => {
  const actions = fs.readFileSync(path.join(__dirname, '../src/floor-actions.js'), 'utf8');
  assert.match(actions, /settings\.surveyEngine === 'gemini-member' && !member\.status\(\)\.paired/);
  assert.match(actions, /defaultVenue: require\('\.\/paper-mock-review'\)\.venueFor\(currentDoc\)/);
  const { venueFor } = require('../src/paper-mock-review');
  assert.equal(venueFor({ paper: { format: 'article' } }), require('../src/research-mock-review').DEFAULT_VENUE);
  const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8');
  assert.match(main, /if \(openedHere && pane\.isOpen\(\) && !pane\.state\.busy\)/);
});

test('汇报卡不把「回报」当单位，结论在句号处截断；论文里实验设定读成名词短语', () => {
  const { unitOf } = require('../src/metric-names');
  assert.equal(unitOf('回报', '最低种子回报'), '');
  assert.equal(unitOf('米', '刹车距离'), '米');
  const { roundReport } = require('../src/research-report');
  const now = Date.now();
  const long = '两组设置在五个种子上都稳定达标。' + '这一句用来把结论撑长，'.repeat(30) + '最后一句。';
  const state = { request: 'r1', roadmap: { thresholds: [{ key: 'm', label: '最低种子回报', op: '>=', target: 475, unit: '回报' }] },
    rounds: [{ n: 0, step: 'decided', endedAt: now, verdict: [{ key: 'm', value: 188.36, pass: false }], conclusion: { text: long } }] };
  const out = roundReport(state, now);
  assert.doesNotMatch(out.text, /188 回报/);
  assert.match(out.text, /稳定达标。/);
  assert.doesNotMatch(out.text, /…$/);
  const { readable } = require('../src/paper');
  const data = { facts: { F3: '实验设定：环境步预算为 30000 步' }, prose: { F3: '环境步预算为 30000 步' } };
  assert.equal(readable('在 {{F3}} 的限制下', data), '在环境步预算为 30000 步的限制下');
});

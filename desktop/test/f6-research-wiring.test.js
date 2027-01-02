'use strict';
// F6 底座接进实验层：/swarm 一轮几个方案怎么分 AI（floor-actions.js pickBranchJob → core/swarm-allocator.js），
// 多指标选优（research-fork.js winner → core/research-metrics.js paretoRank），训练曲线诊断（research.js → diagnoseCurve）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const fork = require('../src/research-fork');
const { paretoRank } = require('../src/core/research-metrics');
const { Research, MARKS, better, curveDiagnosis } = require('../src/research');

const tmp = (t, name) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

// ---- 1. 多方向分配 ------------------------------------------------------------------------------------------------------------------
const PLANS = [{ title: '方案甲', what: '调学习率' }, { title: '方案乙', what: '调整批大小 batch' }, { title: '方案丙', what: '调权重衰减' }];

function building(t, { ids = ['claude', 'codex', 'antigravity'], quotas = {}, cooling = [], roles = {}, critics = [], plans = PLANS, swarm = 3 } = {}) {
  const live = { quotas, cooling };
  const reg = require('../src/floor-actions').register({
    handle() {}, send() {}, notify() {}, secretOf: () => null, dataDir: tmp(t, 'f6-floor-'), projectInfo: () => null,
    backend: () => ({ request: async () => [] }), runAI: async () => ({ tail: '' }),
    settings: { roles, critics, dispatchMode: 'balanced', handsOff: 'watch', available: ids, projects: [], notesVault: () => null, modelStore: {}, value: {} },
    agents: () => ids.map(id => ({ id })), critic: author => ids.find(id => id !== author) || author,
    quotas: () => live.quotas, coolingDown: id => live.cooling.includes(id),
    swarmFor: id => (id === 'main' ? swarm : null),
  });
  const kids = plans.map((plan, i) => ({ id: fork.childId('main', 1, i), title: plan.title, plan }));
  const parent = { request: 'main', folder: '/p', goal: '目标', status: 'running', log: [], roadmap: { thresholds: [] }, confirmed: true,
    rounds: [{ n: 0, step: 'decided', conclusion: { options: plans, recommended: 0 } }] };
  const states = kids.map(k => ({ ...fork.childState(parent, k.plan, k.id, 'c'.repeat(40), 1) }));
  for (const [i, s] of states.entries()) { s.rounds.push({ n: 1, step: 'change', title: plans[i].title, plan: plans[i], returns: 0 }); reg.research.save(s); }
  parent.rounds.push({ n: 1, step: 'fork', title: '同时试', plan: plans[0], fork: { commit: 'c'.repeat(40), children: kids } });
  reg.research.save(parent);
  const ask = (i, extra = {}) => reg.pickBranchJob({ state: states[i], round: states[i].rounds.at(-1), stepId: 'change', plan: plans[i],
    defaultJob: { provider: ids[0], model: null }, ...extra });
  const wrote = (i, provider) => { states[i].rounds.at(-1).change = { summary: '改好了', by: provider }; reg.research.save(states[i]); };
  return { reg, live, states, ask, wrote };
}

test('一轮几个方案：改的人各不相同，每个方案另派一家检查，检查那一步真的由它来做', t => {
  const { ask, wrote } = building(t);
  const jobs = PLANS.map((_, i) => ask(i));
  assert.equal(new Set(jobs.map(j => j.provider)).size, 3, JSON.stringify(jobs));
  for (const [i, j] of jobs.entries()) {
    assert.ok(j.model && j.level && j.difficulty && j.reason, '原有字段都在');
    assert.equal(j.degraded, false);
    assert.notEqual(j.checkerProvider, j.provider);
    assert.match(j.allocationReason, /轮换/);
    assert.match(j.reason, /轮换/, '蜂群卡上显示的理由里说得出为什么是它');
    wrote(i, j.provider);
  }
  assert.equal(new Set(jobs.map(j => j.checkerProvider)).size, 3, '检查也分开');
  for (const [i, j] of jobs.entries()) {
    const check = ask(i, { stepId: 'review', author: j.provider, exclude: [j.provider] });
    assert.equal(check.provider, j.checkerProvider);
    assert.equal(check.checkerProvider, j.checkerProvider);
    assert.equal(check.degraded, false);
  }
});

test('额度用完或正在冷却的让出位置，已经动手的方案不换人', t => {
  const b = building(t, { quotas: { claude: { left: 0 }, codex: { left: 80 }, antigravity: { left: 80 } } });
  const jobs = PLANS.map((_, i) => b.ask(i));
  assert.deepEqual([...new Set(jobs.map(j => j.provider))].sort(), ['antigravity', 'codex']);
  assert.ok(jobs.every(j => j.checkerProvider !== 'claude' && j.checkerProvider !== j.provider && !j.degraded));

  const c = building(t, { quotas: { claude: { left: 90 }, codex: { left: 90 }, antigravity: { left: 90 } } });
  c.wrote(0, 'codex');
  c.live.cooling = ['claude'];
  assert.equal(c.ask(1).provider, 'antigravity', '甲已经给了 ChatGPT，Claude 在冷却');
  const check = c.ask(0, { stepId: 'review', author: 'codex', exclude: ['codex'] });
  assert.equal(check.provider, 'antigravity');

  // 写完以后作者自己的额度用光，不影响另一家照常检查
  const d = building(t, { quotas: { claude: { left: 0 }, codex: { left: 80 }, antigravity: { left: 80 } } });
  d.wrote(0, 'claude');
  const late = d.ask(0, { stepId: 'review', author: 'claude', exclude: ['claude'] });
  assert.equal(late.degraded, false);
  assert.notEqual(late.provider, 'claude');
});

test('用户固定的执行员每个方案都用它；用不了时原样交回并说明，不自动改派', t => {
  const roles = { runner: { provider: 'codex', model: 'gpt-6.2-sol' } };
  const fixed = building(t, { roles });
  for (const i of [0, 1, 2]) {
    const job = fixed.ask(i, { defaultJob: { provider: 'codex', model: 'gpt-6.2-sol' } });
    assert.equal(job.provider, 'codex');
    assert.equal(job.model, 'gpt-6.2-sol');
    assert.equal(job.allocationReason, '用户指定');
    assert.notEqual(job.checkerProvider, 'codex');
    assert.equal(job.degraded, false);
  }
  for (const extra of [{ quotas: { codex: { left: 0 } } }, { cooling: ['codex'] }, { ids: ['claude', 'antigravity'] }]) {
    // 固定的人用不了时，上游给的默认人选已经换成别家，也不能跟着换
    const job = building(t, { roles, ...extra }).ask(1, { defaultJob: { provider: 'claude', model: 'sonnet' } });
    assert.equal(job.provider, 'codex', JSON.stringify(extra));
    assert.equal(job.model, 'gpt-6.2-sol');
    assert.equal(job.degraded, true);
    assert.equal(job.checkerProvider, null);
    assert.match(job.allocationReason, /用户指定的厂商或型号暂不可用，暂停等待，不自动改派/);
  }
  const critic = building(t, { critics: ['antigravity'] });
  const jobs = PLANS.map((_, i) => critic.ask(i));
  for (const j of jobs) if (j.provider !== 'antigravity') assert.equal(j.checkerProvider, 'antigravity', '用户选的评审优先');
});

test('只剩一家时标注降级；一家都没有额度时照旧兜底，不虚构检查的人', t => {
  const one = building(t, { ids: ['claude'] }).ask(0);
  assert.equal(one.provider, 'claude');
  assert.equal(one.checkerProvider, 'claude');
  assert.equal(one.degraded, true);
  assert.match(one.allocationReason, /同厂商降级盲审/);
  const none = building(t, { quotas: { claude: { left: 0 }, codex: { left: 0 }, antigravity: { left: 0 } } }).ask(0);
  assert.ok(none.provider, '和以前一样由原来的路由兜底');
  assert.equal(none.checkerProvider, null);
  assert.equal(none.degraded, true);
  assert.match(none.allocationReason, /没有符合条件且有额度的厂商/);
});

test('分方案不会把按量付费的 AI 拉进来；不分叉时返回和以前一模一样', t => {
  const b = building(t, { ids: ['claude', 'codex', 'deepseek'] });
  const jobs = PLANS.map((_, i) => b.ask(i));
  assert.ok(jobs.every(j => j.provider !== 'deepseek' && j.checkerProvider !== 'deepseek'), JSON.stringify(jobs));
  const keys = ['difficulty', 'effort', 'level', 'model', 'provider', 'reason'];
  const plain = { plan: PLANS[0], stepId: 'change', defaultJob: { provider: 'codex' } };
  assert.deepEqual(Object.keys(b.reg.pickBranchJob(plain)).sort(), keys);
  assert.deepEqual(Object.keys(b.reg.pickBranchJob({ ...plain, state: { request: 'other', rounds: [] } })).sort(), keys);
  const quiet = building(t, { swarm: null });
  assert.equal(quiet.ask(1).provider, 'claude', '没用 /swarm：还是原来那位');
  assert.equal(quiet.ask(1).allocationReason, undefined);
  for (const stepId of ['analyze', 'critique']) assert.equal(b.ask(0, { stepId }).allocationReason, undefined, '研究员的步骤不参与分配');
});

// ---- 2. 多指标选优 ------------------------------------------------------------------------------------------------------------------
const gates = [{ key: 'map', label: '精度', op: '>=', target: 0.8 }, { key: 'latency', label: '延迟', op: '<=', target: 20 }, { key: 'memory', label: '内存', op: '<=', target: 8 }];
const round = (values, thresholds = gates) => ({ n: 1, data: { metrics: values }, verdict: thresholds.map(t => {
  const value = Number.isFinite(values[t.key]) ? values[t.key] : null;
  return { ...t, value, pass: value !== null && (t.op === '<=' ? value <= t.target : value >= t.target) };
}) });
const beforeF6 = (rounds, cmp, thresholds) => rounds.reduce((top, r) => (r && (top === null || cmp(r, top, thresholds)) ? r : top), null);

test('单指标：选出来的和以前完全一样，也不带分层', () => {
  const one = [gates[0]];
  const rounds = [0.7, 0.9, 0.9, 0.85].map(map => round({ map }, one));
  assert.equal(fork.winner(rounds, better, one, { rank: paretoRank }), rounds[1], '平分时仍是先来的');
  assert.equal(fork.winner(rounds, better, one), rounds[1]);
  assert.equal(fork.paretoLayers(rounds, one, paretoRank), null);
  assert.equal(fork.winner([], better, one, { rank: paretoRank }), null);
  assert.equal(fork.winner([null, rounds[0]], better, one, { rank: paretoRank }), rounds[0]);
  const choices = [{ voi: 1 }, { voi: 3 }, { voi: 2 }];
  assert.equal(fork.winner(choices, (a, b) => a.voi > b.voi), choices[1], '2A 复验候选的用法不变');
});

test('多指标：逐层分出前沿，被全面比下去的先出局，再用原来的比较规则挑', () => {
  const rounds = [round({ map: 0.9, latency: 18, memory: 7 }), round({ map: 0.9, latency: 12, memory: 7 }),
    round({ map: 0.95, latency: 19, memory: 7.5 }), round({ map: 0.85, latency: 19, memory: 7.5 }), round({ map: 0.99, latency: 10 })];
  const layers = fork.paretoLayers(rounds, gates, paretoRank);
  assert.deepEqual(layers.map(l => l && [l.paretoFront, l.paretoRank]), [[false, 2], [true, 1], [true, 1], [false, 3], null]);
  assert.equal(fork.winner(rounds, better, gates, { rank: paretoRank }), rounds[2], '前沿里主指标最好的');
  // 只看主指标的比较规则会停在先来的甲，前沿把延迟更低的乙留下
  const mainOnly = (a, b) => a.data.metrics.map > b.data.metrics.map;
  assert.equal(beforeF6(rounds.slice(0, 2), mainOnly, gates), rounds[0]);
  assert.equal(fork.winner(rounds.slice(0, 2), mainOnly, gates, { rank: paretoRank }), rounds[1]);
  // 缺数的比不出层次，不靠分层淘汰它，原来的规则会按没过门槛算
  const gap = [round({ map: 0.9, latency: 15 }), round({ map: 0.1, latency: 90, memory: 90 })];
  assert.equal(fork.winner(gap, better, gates, { rank: paretoRank }), gap[0]);
});

test('多指标：任意一组成绩下，达标更多的方案不会因为分层落选', () => {
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let i = 0; i < 400; i++) {
    const rounds = Array.from({ length: 2 + Math.floor(next() * 5) }, () => round({
      map: Math.round(next() * 10) / 10, latency: Math.round(next() * 8) * 5, ...(next() < 0.9 ? { memory: Math.round(next() * 16) } : {}) }));
    const now = fork.winner(rounds, better, gates, { rank: paretoRank }), then = beforeF6(rounds, better, gates);
    assert.deepEqual(now.data.metrics, then.data.metrics, JSON.stringify(rounds.map(r => r.data.metrics)));
  }
});

test('快照和日志那句话带上分层，没有分层时一字不变', () => {
  assert.deepEqual(fork.snapshot({ step: 'decided' }), { step: 'decided' });
  assert.deepEqual(fork.snapshot({ step: 'decided' }, { paretoFront: true, paretoRank: 1 }), { step: 'decided', paretoFront: true, paretoRank: 1 });
  const seat = { provider: 'claude', checkerProvider: 'claude', degraded: true, reason: '同厂商降级盲审' };
  assert.deepEqual(fork.snapshot({ allocation: seat }).allocation, seat);
  const child = { title: '甲', done: true, passed: true, total: 1, met: 1 };
  assert.equal(fork.summary([child]), '「甲」：全部达标');
  assert.equal(fork.summary([{ ...child, paretoRank: 1 }, { ...child, title: '乙', paretoRank: 2 }]),
    '「甲」：全部达标，综合各指标没有被别的方案比下去；「乙」：全部达标，综合各指标排在第 2 层');
});

// ---- 3. 曲线诊断 --------------------------------------------------------------------------------------------------------------------
const pts = (...values) => values.map((v, i) => [(i + 1) * 100, v]);
const reward = [{ key: 'eval_return', op: '>=', target: 100 }];

test('曲线诊断：四种情况各归各的信号，最好的一点取真实读数', () => {
  const of = (curves, extra = {}) => curveDiagnosis(reward, { curves, ...extra });
  assert.deepEqual(of({ eval_return: pts(10, 30, 60, 80), loss: pts(4, 3, 2, 1) }),
    { signal: 'continue', reason: 'healthy', bestPoint: { step: 400, value: 80 }, lastPoint: { step: 400, value: 80 }, curve: 'eval_return' });
  const flat = of({ eval_return: pts(10, 90, 80, 85, 82) });
  assert.deepEqual([flat.signal, flat.reason, flat.bestPoint], ['warn_plateau', 'plateau', { step: 200, value: 90 }]);
  const away = of({ eval_return: pts(10, 20, 30, 40), loss: pts(1, 1.5, 2.5, 4) });
  assert.deepEqual([away.signal, away.reason, away.curve], ['suggest_stop', 'diverging', 'loss']);
  const nan = of({ eval_return: pts(10, 20), loss: pts(1, NaN) });
  assert.deepEqual([nan.signal, nan.reason, nan.lastPoint], ['suggest_stop', 'nan_or_inf', { step: 200, value: null }]);
  // 指标文件里的 NaN 读取时就丢了，日志里最后还是 NaN 的照样认得出；已经恢复的、初始的 best_loss=inf 不算
  assert.equal(of({ loss: pts(3, 2) }, { tail: 'step 300 | loss: 1.9\nstep 400 | loss: nan' }).reason, 'nan_or_inf');
  assert.equal(of({ loss: pts(3, 2) }, { tail: 'best_loss=inf\nloss: nan\nstep 400 | loss: 1.5' }).reason, 'healthy');
  // 脚本没写曲线时用日志里读到的；什么都没有就不诊断；平的损失不盖过还在涨的指标；价值损失变大不算发散
  assert.equal(curveDiagnosis(reward, { curves: {}, live: { loss: [[1, 4, 1e12], [2, 3, 1e12]] } }).curve, 'loss');
  assert.equal(curveDiagnosis(reward, { curves: {} }), null);
  assert.equal(of({ eval_return: pts(10, 20, 30, 40, 50), loss: pts(1, 1, 1, 1, 1) }).signal, 'continue');
  assert.equal(of({ eval_return: pts(10, 20, 30, 40), value_loss: pts(1, 2, 4, 8) }).signal, 'continue');
  // 越小越好的门槛按它自己的方向；密集带噪声的曲线不会每次都被说成平台期
  assert.equal(curveDiagnosis([{ key: 'brake', op: '<=', target: 1 }], { curves: { brake: pts(9, 7, 5, 3, 2) } }).signal, 'continue');
  const noisy = Array.from({ length: 240 }, (_, i) => [i, i + (i % 2 ? 6 : -6)]);
  assert.equal(of({ eval_return: noisy }).signal, 'continue');
});

const marked = (step, body) => MARKS[step][0] + '\n' + JSON.stringify(body) + '\n' + MARKS[step][1];
// A floor whose 训练 is a local script printing `files` (round by round or per VALUE), through the real machine and metrics reader.
function engineFor(t, { thresholds, evalScript, options, swarm = null }) {
  const { Workspace } = require('../src/workspace');
  const { MachineStore, Machines } = require('../src/machine');
  const root = tmp(t, 'f6-research-'), project = path.join(root, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'eval.js'), evalScript);
  const store = new MachineStore(path.join(root, 'machines.json'));
  const machine = store.put({ kind: 'local', name: '本机', folder: '' });
  const machines = new Machines({ store }), cancelled = [], prompts = [];
  const cancel = machines.cancel.bind(machines);
  machines.cancel = (...a) => { cancelled.push(a); return cancel(...a); };
  const engine = new Research({
    dir: path.join(root, 'state'), who: () => ({ maker: 'claude', checker: 'codex' }),
    workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: Workspace.discard,
    machines, machineStore: store, handsOff: () => 'easy', pollMs: 20, swarmFor: id => (id === 'f6' ? swarm : null),
    runAI: async (_p, prompt, { activity, cwd }) => {
      prompts.push({ step: activity.step, request: activity.request, round: activity.round, prompt });
      if (activity.step === 'roadmap') return marked('roadmap', { goal: '目标', thresholds, train: 'true', eval: 'node eval.js', notes: '测试' });
      if (activity.step === 'change') {
        const value = /VALUE=(\w+)/.exec(prompt)?.[1];
        if (value) fs.writeFileSync(path.join(cwd, 'value.txt'), value);
        return marked('change', { summary: value ? '改到 ' + value : '评估脚本' });
      }
      if (activity.step === 'review' || activity.step === 'critique') return marked(activity.step, { verdict: 'ok', problems: [] });
      return marked('analyze', { conclusion: '继续', recommended: 0, options });
    },
  });
  const run = async () => {
    engine.create('f6', project, '提高回报');
    await engine.start('f6');
    engine.confirm('f6', { machine: machine.id, autoRounds: 1 });
    await engine.start('f6');
    return engine.view('f6');
  };
  return { run, prompts, cancelled, engine };
}

for (const [value, reason, signal] of [['up', 'healthy', 'continue'], ['flat', 'plateau', 'warn_plateau'], ['away', 'diverging', 'suggest_stop'], ['nan', 'nan_or_inf', 'suggest_stop']]) {
  test('跑完的一轮记下曲线诊断，并带进下一轮的规划提示词，不停训练也不改判定：' + reason, { skip: process.platform === 'win32' }, async t => {
    const curves = { up: { eval_return: pts(10, 30, 60, 80) }, flat: { eval_return: pts(10, 90, 80, 85, 82) },
      away: { eval_return: pts(10, 20, 30, 40), loss: pts(1, 1.5, 2.5, 4) }, nan: { eval_return: pts(10, 20), loss: pts(1, 0.5) } }[value];
    const { run, prompts, cancelled } = engineFor(t, {
      thresholds: [{ key: 'eval_return', label: '回报', op: '>=', target: 1000 }], options: [{ title: '再试', what: '换个设置 VALUE=b' }],
      evalScript: "const fs = require('fs'); const again = fs.existsSync('value.txt');\n"
        + (value === 'nan' ? "if (!again) console.log('step 300 | loss: nan');\n" : '')
        + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { eval_return: again ? 2000 : 50 }, curves: again ? {} : " + JSON.stringify(curves) + ' }));\n',
    });
    const v = await run();
    assert.equal(v.status, 'done', JSON.stringify(v.ask) + JSON.stringify(v.log.slice(-3)));
    const [first, second] = v.rounds;
    assert.equal(first.curveDiagnosis.signal, signal);
    assert.equal(first.curveDiagnosis.reason, reason);
    assert.ok(first.curveDiagnosis.bestPoint);
    assert.equal(first.run.ok, true);
    assert.equal(first.passed, false, '诊断不碰门槛判定');
    assert.deepEqual(cancelled, [], '没有停掉任何训练');
    assert.equal(second.curveDiagnosis, undefined, '没有曲线的一轮不编诊断');
    const planning = prompts.filter(p => p.step === 'analyze');
    assert.match(planning[0].prompt, new RegExp('参考信号：曲线「\\w+」.*（' + signal + '）'), '挑下一轮方案的那次就看得到');
    assert.ok(planning[1].prompt.includes('（' + signal + '）'), '之后几轮从往轮记录里也看得到');
    assert.equal(v.log.some(l => l.text.includes('只给规划下一轮作参考')), signal !== 'continue');
  });
}

test('/swarm 一轮几个方案跑完：按多个指标分层，采用前沿里最好的，分层留在每个方案上', { skip: process.platform === 'win32' }, async t => {
  const { run } = engineFor(t, { swarm: 3,
    thresholds: [{ key: 'map', label: '精度', op: '>=', target: 0.8 }, { key: 'latency', label: '延迟', op: '<=', target: 20 }],
    options: [{ title: '慢的', what: '调参 VALUE=slow' }, { title: '准的', what: '换结构 VALUE=sharp' }, { title: '快的', what: '加数据 VALUE=fast' }],
    evalScript: "const fs = require('fs'); const v = fs.existsSync('value.txt') ? fs.readFileSync('value.txt', 'utf8') : '';\n"
      + "const m = { slow: [0.85, 19], sharp: [0.95, 15], fast: [0.9, 8] }[v] || [0.5, 30];\n"
      + "fs.writeFileSync('super_agent_metrics.json', JSON.stringify({ metrics: { map: m[0], latency: m[1] } }));\n" });
  const v = await run();
  assert.equal(v.status, 'done', JSON.stringify(v.ask) + JSON.stringify(v.log.slice(-3)));
  const kids = v.rounds[1].fork.children;
  assert.deepEqual(kids.map(c => [c.title, Boolean(c.chosen), c.paretoFront, c.paretoRank]),
    [['慢的', false, false, 2], ['准的', true, true, 1], ['快的', false, true, 1]]);
  assert.ok(v.log.some(l => /采用「准的」/.test(l.text) && /「慢的」[^；]*综合各指标排在第 2 层/.test(l.text)));
});

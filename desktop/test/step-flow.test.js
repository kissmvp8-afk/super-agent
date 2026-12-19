'use strict';
// 步骤树（2026-12-17 用户：每一步已做 / 在做 / 谁做 / 哪个模型 / 思考强度 / 下一步计划都要画出来）：floor-steps.js carries who ran each
// step with which model and effort, the next round's options, the rounds before, what a module waits for; step-flow.js draws them.
const test = require('node:test');
const assert = require('node:assert/strict');
const { floorSteps } = require('../src/floor-steps');
const StepFlow = require('../src/renderer/step-flow');

const verdict = v => [{ key: 'dist', label: '刹车距离', value: v, target: 0.5, op: '<=', pass: v <= 0.5 }];
const research = (extra = {}) => ({
  status: 'waiting', ask: { kind: 'choose' }, confirmed: true, best: 3,
  roadmap: { goal: '刹车距离 ≤ 0.5', thresholds: [{ key: 'dist', label: '刹车距离', op: '<=', target: 0.5 }] },
  rounds: [{ n: 1, title: '基线 PID', step: 'decided', verdict: verdict(0.82) }, { n: 2, title: '加前馈', step: 'decided', verdict: verdict(0.61) },
    { n: 3, title: '前馈 + 限幅', step: 'decided', verdict: verdict(0.54), change: { by: 'codex', summary: '加了限幅' },
      conclusion: { by: 'claude', text: '好了一点', recommended: 1, options: [{ title: '补跑 2 m/s', what: '约 20 分钟' }, { title: '并入 MPC' }, { title: '到此为止', stop: true }] },
      runs: { change: { step: 'change', provider: 'codex', model: 'gpt-5.5-codex', effort: 'medium' },
        analyze: { step: 'analyze', provider: 'claude', model: 'claude-opus-5-5', effort: 'high', escalated: true } },
      ...extra }],
});

test('each research step says who ran it, with which model and how hard it thought', () => {
  const out = floorSteps({ template: 'research', rooms: [{ id: 'b1', text: '速度前馈', research: research() }] });
  const by = Object.fromEntries(out.steps.map(s => [s.name, s]));
  assert.deepEqual(by['改配置'].run, { ai: 'Codex', provider: 'codex', model: 'gpt-5.5-codex', effort: 'medium' });
  assert.deepEqual(by['写结论'].run, { ai: 'Claude', provider: 'claude', model: 'claude-opus-5-5', effort: 'high', up: true });
  assert.equal(by['审改动'].run, undefined, 'a step nobody is known to have run draws no badge (nothing is guessed)');
});

test('the latest runInfo alone still counts for its own step (rounds saved before runs existed)', () => {
  const s = research({ runs: undefined, runInfo: { step: 'analyze', provider: 'claude', effort: 'low' } });
  const out = floorSteps({ template: 'research', rooms: [{ id: 'b1', text: 'x', research: s }] });
  assert.equal(out.steps.find(x => x.name === '写结论').run.effort, 'low');
  assert.equal(out.steps.find(x => x.name === '改配置').run, undefined);
});

test('定下一轮 carries the next round\'s options, the recommended one marked; the rounds before are listed', () => {
  const out = floorSteps({ template: 'research', rooms: [{ id: 'b1', text: 'x', research: research() }] });
  const last = out.steps.at(-1);
  assert.equal(last.state, 'wait');
  assert.deepEqual(last.next.map(o => [o.title, Boolean(o.rec), Boolean(o.stop)]), [['补跑 2 m/s', false, false], ['并入 MPC', true, false], ['到此为止', false, true]]);
  assert.deepEqual(out.past.map(r => [r.n, r.value, r.pass]), [[1, 0.82, false], [2, 0.61, false]]);
});

test('a module line says who wrote and checked it, how long it took, and what it waits for', () => {
  const view = { stage: 'working', total: 3, done: 1, modules: [
    { index: 0, name: '存储', state: 'done', write_run: { provider: 'codex', model: 'gpt-5.5-codex', effort: 'high' }, check_run: { provider: 'claude' }, took: 90 },
    { index: 1, name: '表单', state: 'waiting', after: [0] },
    { index: 2, name: '报表', state: 'waiting', after: [0, 1, 'x'] }] };
  const out = floorSteps({ template: 'build', rooms: [{ id: 'm1', text: '记账', view, running: true,
    workerSteps: [{ module: 1, kind: 'write', provider: 'claude', model: 'claude-sonnet-5-5', effort: 'max' }] }] });
  const [m1, m2, m3] = out.steps.filter(s => /^module:/.test(s.part || ''));
  assert.equal(m1.run.model, 'gpt-5.5-codex');
  assert.equal(m1.check.ai, 'Claude');
  assert.equal(m1.spent, 90000);
  assert.equal(m2.state, 'doing');
  assert.deepEqual(m2.run, { ai: 'Claude', provider: 'claude', model: 'claude-sonnet-5-5', effort: 'max' }, 'the live step wins while it runs');
  assert.deepEqual(m2.after, ['module:0']);
  assert.deepEqual(m3.after, ['module:0', 'module:1'], 'only real indexes');
});

test('an unknown effort is left out, not drawn as a level', () => {
  const view = { stage: 'working', total: 1, done: 0, modules: [{ index: 0, name: 'a', state: 'done', write_run: { provider: 'claude', effort: 'turbo' } }] };
  const out = floorSteps({ template: 'build', rooms: [{ id: 'm1', text: 'x', view }] });
  assert.equal(out.steps.find(s => s.part === 'module:0').run.effort, undefined);
});

test('the badge\'s words: effort levels and short model names', () => {
  assert.deepEqual(['low', 'medium', 'high', 'xhigh', 'max', 'turbo', undefined].map(StepFlow.effortLevel), [1, 2, 3, 4, 4, 0, 0]);
  assert.deepEqual(['low', 'high', 'max'].map(StepFlow.effortWord), ['低', '高', '最高']);
  assert.equal(StepFlow.shortModel('claude-opus-5-5'), 'Opus 5.5');
  assert.equal(StepFlow.shortModel('claude-sonnet-5'), 'Sonnet 5');
  assert.equal(StepFlow.shortModel('gemini-4-neon-high'), 'gemini-4-neon');
  assert.equal(StepFlow.shortModel('sonnet'), 'Sonnet');
  assert.equal(StepFlow.shortModel(''), '');
});

test('决定史: a round before keeps the options its conclusion gave, the one taken (the next plan) and the one recommended', () => {
  const s = research();
  s.rounds[0].conclusion = { options: [{ title: '加速度前馈' }, { title: '换 MPC' }], recommended: 1 };
  s.rounds[1].plan = { title: '加速度前馈' };
  const out = floorSteps({ template: 'research', rooms: [{ id: 'b1', text: 'x', research: s }] });
  assert.deepEqual(out.past[0].pick, { options: ['加速度前馈', '换 MPC'], chosen: 0, rec: 1 });
  s.rounds[1].plan = { title: '我自己的想法' };
  const own = floorSteps({ template: 'research', rooms: [{ id: 'b1', text: 'x', research: s }] });
  assert.equal(own.past[0].pick.chosen, -1);
  assert.equal(own.past[0].pick.own, '我自己的想法');
  assert.equal(out.past[1].pick, undefined, 'a round that gave no options has no pick');
});

test('决定账本: a build floor carries the cards you answered on their module; a research floor the direction taken after each round', () => {
  const view = { stage: 'working', done: 1, total: 2, modules: [{ index: 0, name: '记账页面', state: 'done' }, { index: 1, name: '导出', state: 'doing' }],
    decided: [{ number: 2, module: 1, question: '导出用 Excel 还是 CSV？', options: [{ label: 'Excel' }, { label: 'CSV' }], recommended: 0, chosen: 1, answered_at: 1700000000 },
      { number: 1, module: 0, question: '金额能不能是负数', options: [{ label: '不能' }, { label: '能' }], recommended: 0, chosen: 0, answered_at: 1690000000 },
      { number: 3, module: 1, question: '没答的', options: [{ label: 'a' }], recommended: 0, chosen: null }] };
  const out = floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '记账', running: true, view }] });
  assert.equal(out.decisions.length, 2, 'a card not answered is not a decision yet');
  assert.deepEqual(out.decisions[0], { q: '导出用 Excel 还是 CSV？', options: ['Excel', 'CSV'], chosen: 1, rec: 0, at: 1700000000000, part: 'module:1' });
  assert.ok(out.steps.some(s => s.part === 'module:1'), 'the step the pick hangs on is there');
  const s = research();
  s.rounds.unshift({ n: 0, title: '摸底', step: 'decided', conclusion: { options: [{ title: '基线 PID' }, { title: '直接 MPC' }], recommended: 1 } });
  const r = floorSteps({ template: 'research', rooms: [{ id: 'r1', text: 'x', research: s }] });
  assert.deepEqual(r.decisions[0], { q: '第 0 轮之后', options: ['基线 PID', '直接 MPC'], chosen: 0, rec: 1, part: null });
  assert.equal(floorSteps({ template: 'build', rooms: [{ id: 'b2', text: 'y', running: true, view: { ...view, decided: [] } }] }).decisions, undefined);
});

test('花费: a floor carries what each AI spent on its request, by AI, for the ring on the floor', () => {
  const view = { stage: 'working', done: 0, total: 1, modules: [{ index: 0, name: '记账页面', state: 'doing' }],
    spentAI: { runs: 7, tokens: 120000, counted: 5, ms: 900000, by: [{ provider: 'claude', runs: 4, tokens: 90000, ms: 600000 }, { provider: 'codex', runs: 3, tokens: 30000, ms: 300000 }, { provider: 'x', runs: 0 }] } };
  const out = floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '记账', running: true, view }] });
  assert.deepEqual(out.cost, { runs: 7, tokens: 120000, ms: 900000, by: [{ ai: 'Claude', runs: 4, tokens: 90000, ms: 600000 }, { ai: 'Codex', runs: 3, tokens: 30000, ms: 300000 }] });
  assert.equal(floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '记账', running: true, view: { ...view, spentAI: { runs: 0 } } }] }).cost, undefined, 'nothing run, no ring');
});

test('复核往返: a module sent back by its checker carries one bead a round, the last how it stands; a document the drafts sent back', () => {
  const view = { stage: 'working', done: 0, total: 2, modules: [
    { index: 0, name: '导出', state: 'doing', round: 3, writer: 'codex', reviewer: 'claude' },
    { index: 1, name: '页面', state: 'done', round: 1, writer: 'claude', reviewer: 'codex' }] };
  const out = floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '记账', running: true, view }] });
  const [m1, m2] = out.steps.filter(x => /^做模块/.test(x.name));
  assert.deepEqual(m1.loop, { writer: 'Codex', checker: 'Claude', rounds: ['back', 'back', 'doing'] });
  assert.equal(m2.loop, undefined, 'passed the first time: no back and forth to draw');
  const doc = floorSteps({ template: 'survey', rooms: [{ id: 'd1', text: '调研', running: true, document: { step: 'review', status: 'running', drafts: 2, author: 'gemini', reviewer: 'claude',
    reviewHistory: [{ draft: 1, note: '出处不够' }] } }] });
  assert.deepEqual(doc.steps[1].loop, { writer: 'Gemini', checker: 'Claude', notes: ['第 1 稿：出处不够'], rounds: ['back', 'doing'] });
});

test('step-flow visibility helpers: waitSummary, loopSummary, and activityItems', () => {
  const now = 1700003600000;
  assert.equal(StepFlow.waitSummary({ state: 'wait', since: now - 120 * 60000, waitReason: '等确认方案' }, now), '等你 2 小时 · 等确认方案');
  assert.equal(StepFlow.waitSummary({ state: 'stuck', stuckReason: '测试未通过' }, now), '卡住了 · 测试未通过');
  assert.equal(StepFlow.waitSummary({ state: 'done' }, now), '');
  assert.equal(StepFlow.loopSummary({ rounds: ['back', 'doing'], notes: ['第 1 稿：出处不够'] }), '第 1 稿：出处不够');
  assert.equal(StepFlow.loopSummary({ rounds: ['back', 'back', 'doing'] }), '复核退回 2 次，重修中');
  assert.equal(StepFlow.loopSummary({ rounds: ['ok'] }), '');
  assert.deepEqual(
    StepFlow.activityItems({ substeps: ['读取 a.js', { text: '修改逻辑', done: true, ms: 2400 }, { label: '运行测试', state: 'doing' }, { w: '汇总结果' }] }),
    [{ text: '修改逻辑', done: true, ms: 2400 }, { text: '运行测试', done: false, ms: null }, { text: '汇总结果', done: false, ms: null }],
  );
});

test('WorkSteps keeps per-step durations alongside legacy steps array', () => {
  const WorkSteps = require('../src/renderer/work-steps');
  const rec = WorkSteps.record(1000);
  rec.add('正在读取文件', 1000);
  rec.add('正在修改逻辑', 3500);
  rec.add('正在运行测试', 8000);
  const out = rec.list(12000);
  assert.deepEqual(out.steps, ['正在读取文件', '正在修改逻辑', '正在运行测试']);
  assert.equal(out.ms, 11000);
  assert.deepEqual(out.items, [
    { w: '正在读取文件', ms: 2500 },
    { w: '正在修改逻辑', ms: 4500 },
    { w: '正在运行测试', ms: 4000 },
  ]);
});

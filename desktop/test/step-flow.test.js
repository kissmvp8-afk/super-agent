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

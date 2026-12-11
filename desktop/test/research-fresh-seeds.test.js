'use strict';
// 2026-12-11 用 CartPole 实测时：方案写着「换种子 5–9 复现」，可普通轮次软件从不设 SUPER_AGENT_SEED，第 1 轮把第 0 轮原样重跑了一遍；
// AI 推荐「到此为止」，自动模式却把它当成新一轮去改代码，界面上也没有能结束的按钮。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Research, nextAction, parseConclusion, freshSeed, MARKS } = require('../src/research');

const T = [{ key: 'score', label: '回报', op: '>=', target: 475, unit: '' }];
const conclusion = options => MARKS.analyze[0] + '\n' + JSON.stringify({ conclusion: '结论', options, recommended: 0 }) + '\n' + MARKS.analyze[1];

function engineWith(t, machines = {}, extra = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fresh-seeds-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const machine = { id: 'm1', kind: 'local', name: '这台电脑', folder: dir, paid: false };
  const engine = new Research({ dir: path.join(dir, 'state'), runAI: async () => '', who: () => ({ maker: 'a', checker: 'b' }),
    workspaceFor: () => ({ exists: () => true, files: dir, base: () => ({ commit: 'a'.repeat(40) }), changesBetween: async () => ({ files: [] }) }),
    machineStore: { get: () => machine, list: () => [machine] }, machines, handsOff: () => 'full', ...extra });
  const state = engine.create('r1', dir, 'CartPole 上 3 万步能否达标');
  Object.assign(state, { confirmed: true, machine: machine.id, status: 'running' });
  state.roadmap = { goal: state.goal, thresholds: T, train: 'python train.py', eval: 'python eval.py', notes: '' };
  return { engine, state, machine, dir };
}

test('方案的 newSeed 和 stop 标记被保留，stop 优先', () => {
  const c = parseConclusion(conclusion([
    { title: '换种子复现', what: '代码不动，换新种子再跑', newSeed: true },
    { title: '到此为止', what: '交给写作层', stop: true, newSeed: true },
    { title: '调学习率', what: '改学习率', newSeed: 'yes' },
  ]));
  assert.deepEqual(c.options.map(o => [o.newSeed ?? false, o.stop ?? false]), [[true, false], [false, true], [false, false]]);
});

test('自动模式不会把 AI 推荐的「到此为止」当成新一轮开跑，用户选它也不会开新一轮', t => {
  const { engine, state } = engineWith(t);
  state.autoRounds = 5;
  state.rounds = [{ n: 0, step: 'decided', passed: false, title: '基线', plan: { title: '基线', what: 'w' }, verdict: judgeFail(),
    conclusion: { text: 'x', recommended: 0, options: [{ title: '到此为止', what: '交给写作层', stop: true }, { title: '再试', what: '改参数' }] } }];
  assert.deepEqual(nextAction(state, { paid: false, handsOff: 'full' }), { kind: 'ask', ask: 'choose' });
  state.rounds[0].conclusion.recommended = 1;
  assert.equal(nextAction(state, { paid: false, handsOff: 'full' }).kind, 'begin');
  engine.save(state);
  assert.throws(() => engine.choose('r1', 0), /到此为止/);
  engine.choose('r1', 1);
  assert.equal(engine.get('r1').rounds[0].next.title, '再试');
});

test('停着且有做完的一轮时，界面可以直接结束这一层', t => {
  const { engine, state } = engineWith(t);
  state.status = 'stopped';
  engine.save(state);
  assert.equal(engine.view('r1').canEnd, false);
  state.rounds = [{ n: 0, step: 'decided', passed: false, title: '基线', plan: { title: '基线', what: 'w' }, verdict: judgeFail() },
    { n: 1, step: 'change', title: '下一轮', plan: { title: '下一轮', what: 'w' } }];
  engine.save(state);
  assert.equal(engine.view('r1').canEnd, true);
  const ui = fs.readFileSync(path.join(__dirname, '../src/renderer/research.js'), 'utf8');
  assert.match(ui, /if \(v\.canEnd\) line\.append\(endButton\(\)\)/);
  assert.match(ui, /o\.stop \? api\.researchEnd\(request\)/);
});

test('freshSeed 跳过这一层用过的种子，优先用路线图里的复现种子', () => {
  const state = { roadmap: {}, rounds: [{ trace: { seed: 42 }, expertTrials: [{ seed: 137 }] }, { nextSeed: 256, attemptSeeds: { a: 512 } }] };
  assert.equal(freshSeed(state), 1024);
  state.roadmap.replicationSeeds = [7, 42];
  assert.equal(freshSeed(state), 7);
  state.rounds[0].trace.seed = 7;
  assert.equal(freshSeed(state), 42);
  const crowded = { roadmap: {}, rounds: [42, 137, 256, 512, 1024, 2048, 4096, 5000].map(seed => ({ trace: { seed } })) };
  assert.equal(freshSeed(crowded), 5001);
});

test('换种子的方案真的拿到新种子：训练机收到 SUPER_AGENT_SEED，下一次换种子不会重复', async t => {
  const starts = [];
  let reported = null;
  const machines = { claim: () => true, release() {}, async send() {},
    async start(m, { token, seed }) { starts.push(seed); return { token, folder: m.folder, dir: 'run' }; },
    status: async () => ({ done: true, alive: false, tail: '', exits: { train: 0, eval: 0 }, elapsedMs: 1000 }),
    metrics: async () => ({ metrics: { score: 500 }, curves: {}, seed: reported }) };
  const { engine, state, machine } = engineWith(t, machines);
  state.rounds = [{ n: 0, step: 'decided', title: '基线', plan: { title: '基线', what: 'w' }, trace: { seed: null }, data: { metrics: { score: 300 } }, verdict: judgeFail() }];
  engine._begin(state, { n: 1, plan: { title: '换种子复现', what: '代码不动', newSeed: true }, auto: true });
  const r = state.rounds.at(-1);
  assert.equal(r.nextSeed, 42);
  const prompts = [];
  engine.runAI = async (pid, prompt) => { prompts.push(prompt); throw new Error('stop'); };
  await engine._ai('change', '改代码', { state }).catch(() => {});
  assert.match(prompts.at(-1), /本轮是换随机种子复现：软件会设置 SUPER_AGENT_SEED=42/);
  await engine._ai('analyze', '写结论', { state }).catch(() => {});
  assert.match(prompts.at(-1), /newSeed:true[\s\S]*stop:true/);
  Object.assign(r, { step: 'run', fixes: 0, trace: { commit: 'c'.repeat(40) }, change: { commit: 'c'.repeat(40) } });
  reported = 42;
  await engine._run(state, machine, new AbortController().signal);
  assert.deepEqual(starts, [42]);
  assert.equal(r.trace.seed, 42);
  engine._begin(state, { n: 2, plan: { title: '再换一组种子', what: '代码不动', newSeed: true }, auto: true });
  assert.equal(state.rounds.at(-1).nextSeed, 137);
  engine._begin(state, { n: 3, plan: { title: '调学习率', what: '改参数' }, auto: true });
  assert.equal(state.rounds.at(-1).nextSeed, undefined);
});

test('和前一轮指标逐位相同、种子也一样时，记下这是重跑，结论步骤也会被提醒', async t => {
  const machines = { claim: () => true, release() {}, async send() {},
    async start(m, { token }) { return { token, folder: m.folder, dir: 'run' }; },
    status: async () => ({ done: true, alive: false, tail: '', exits: { train: 0, eval: 0 }, elapsedMs: 1000 }),
    metrics: async () => ({ metrics: { score: 498.2, worst: 188.36 }, curves: {}, seed: null }) };
  const prompts = [];
  const { engine, state, machine } = engineWith(t, machines);
  state.rounds = [{ n: 0, step: 'decided', title: '基线', plan: { title: '基线', what: 'w' }, trace: { seed: null },
    data: { metrics: { score: 498.2, worst: 188.36 } }, verdict: judgeFail() },
  { n: 1, step: 'run', title: '换种子复现', plan: { title: '换种子复现', what: 'w' }, fixes: 0, problems: [], trace: { commit: 'c'.repeat(40) }, change: { commit: 'c'.repeat(40) } }];
  await engine._run(state, machine, new AbortController().signal);
  const r = state.rounds[1];
  assert.equal(r.sameAs, 0);
  assert.ok(state.log.some(l => /和第 0 轮逐位相同/.test(l.text)));
  engine.runAI = async (pid, prompt) => { prompts.push(prompt); throw new Error('stop'); };
  const failure = await engine._ai('analyze', '写结论', { state }).catch(e => e);
  assert.ok(prompts.length, String(failure));
  assert.ok(prompts.some(p => /逐位相同、随机种子也一样/.test(p || '')), '结论提示要说明这是重跑');
});

function judgeFail() { return [{ ...T[0], value: 300, pass: false }]; }

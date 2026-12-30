'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  Research,
  nextAction,
  isImproving,
  independentSeedCount,
  envelopeVersion,
  envelopeValid,
  rentalQuote,
  MARKS,
} = require('../src/research');
const { Machines, MachineStore } = require('../src/machine');
const { Documents } = require('../src/documents');
const paperWork = require('../src/paper-work');
const { ResearchOffices } = require('../src/research-offices');
const { FloorStore } = require('../src/floors');
const { FloorTickets } = require('../src/floor-tickets');
const { decisionTier } = require('../src/attention');

const tmpDir = (prefix) => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('trend-aware nextAction continues improving runs under easy/full and pauses on plateau', () => {
  const mkRound = (n, val) => ({
    n,
    step: 'decided',
    passed: false,
    verdict: [{ key: 'acc', label: '准确率', op: '>=', target: 0.9, value: val, pass: val >= 0.9 }],
    conclusion: {
      text: 'still climbing',
      options: [{ title: '调学习率', what: '降一点学习率' }],
      recommended: 0,
    },
  });
  const improvingState = {
    status: 'idle',
    roadmap: { goal: 'g', thresholds: [{ key: 'acc', op: '>=', target: 0.9 }], train: 't', eval: 'e' },
    confirmed: true,
    autoRounds: 3,
    sinceUser: 3,
    rounds: [mkRound(0, 0.7), mkRound(1, 0.8), mkRound(2, 0.85)],
  };
  assert.equal(isImproving(improvingState), true);
  // Watch mode strictly stops at autoRounds.
  assert.deepEqual(nextAction(improvingState, { paid: false, handsOff: 'watch' }), { kind: 'ask', ask: 'choose' });
  // Easy and full modes keep climbing while metrics strictly improve.
  assert.equal(nextAction(improvingState, { paid: false, handsOff: 'easy' }).kind, 'begin');
  assert.equal(nextAction(improvingState, { paid: false, handsOff: 'full' }).kind, 'begin');

  // Once plateaued, even full mode pauses for human decision.
  const plateauState = { ...improvingState, rounds: [mkRound(0, 0.7), mkRound(1, 0.85), mkRound(2, 0.85)] };
  assert.equal(isImproving(plateauState), false);
  assert.deepEqual(nextAction(plateauState, { paid: false, handsOff: 'full' }), { kind: 'ask', ask: 'choose' });
});

test('bounded paid budget envelope runs multiple rounds hands-free and invalidates on any price/command change', () => {
  const dir = tmpDir('autonomy-env-');
  const store = new MachineStore(path.join(dir, 'machines.json'));
  const paidMachine = store.put({
    id: 'gpu-paid',
    name: 'A100 租机',
    kind: 'ssh',
    host: 'gpu.example',
    folder: '/work',
    paid: true,
    price: 4,
    maxHours: 1,
  });
  const engine = new Research({
    dir: path.join(dir, 'research'),
    runAI: async () => '',
    who: () => ({ maker: 'a', checker: 'b' }),
    workspaceFor: () => ({ exists: () => true, files: dir, base: () => ({ commit: 'abc' }) }),
    machines: new Machines({ store }),
    machineStore: store,
    handsOff: () => 'easy',
  });
  const s = engine.create('req1', dir, '优化准确率');
  s.roadmap = { goal: '优化准确率', thresholds: [{ key: 'acc', label: '准确率', op: '>=', target: 0.9, unit: '' }], train: 'python train.py', eval: 'python eval.py', notes: '' };
  s.confirmed = true;
  s.machine = paidMachine.id;
  s.rounds = [{ n: 0, step: 'run', title: '基线', plan: { title: '基线', what: 'baseline' }, change: { commit: 'c0', summary: 'init' }, returns: 0, critiques: 0, fixes: 0, problems: [] }];
  s.ask = { kind: 'paid', words: 'paid' };
  s.status = 'waiting';
  engine.save(s);

  // Without envelope, paid machine asks before running.
  assert.deepEqual(engine.view('req1').next, { kind: 'ask', ask: 'paid' });
  assert.equal(engine.view('req1').envelopeActive, false);

  // User explicitly approves a 3-round bounded budget envelope (maxCost ¥12).
  const quote = rentalQuote(engine.get('req1'), store.get(paidMachine.id), null);
  engine.approveRun('req1', quote.version, { rounds: 3, maxCost: 12 });
  const after = engine.get('req1');
  assert.equal(after.budgetEnvelope.maxRounds, 3);
  assert.equal(after.budgetEnvelope.remainingRounds, 2);
  assert.equal(after.budgetEnvelope.maxCost, 12);
  assert.equal(envelopeValid(after, store.get(paidMachine.id), null), true);

  // Next round on decided state auto-starts without asking choose/paid.
  after.rounds[0].step = 'decided';
  after.rounds[0].passed = false;
  after.rounds[0].verdict = [{ key: 'acc', label: '准确率', op: '>=', target: 0.9, value: 0.8, pass: false }];
  after.rounds[0].conclusion = { text: 'continue', options: [{ title: '调参', what: '调 lr' }], recommended: 0 };
  engine.save(after);
  assert.equal(engine.view('req1').next.kind, 'begin');

  // Price hike immediately invalidates the envelope -> red line protected!
  store.put({ ...paidMachine, price: 6 });
  assert.equal(envelopeValid(engine.get('req1'), store.get(paidMachine.id), null), false);
  assert.deepEqual(engine.view('req1').next, { kind: 'ask', ask: 'choose' });

  // Restore price, verify revoke works cleanly.
  store.put(paidMachine);
  assert.equal(envelopeValid(engine.get('req1'), store.get(paidMachine.id), null), true);
  engine.approveRun('req1', null, { cancelEnvelope: true });
  assert.equal(engine.get('req1').budgetEnvelope, undefined);
  assert.equal(engine.view('req1').envelopeActive, false);
});

test('autoEarlyStop and OOM self-heal back to change under easy/full autonomy, while watch halts immediately', async () => {
  const runCase = async (handsOffLevel, statusResult, autoEarlyStop = true) => {
    const dir = tmpDir('autonomy-heal-');
    const store = new MachineStore(path.join(dir, 'machines.json'));
    const m = store.put({ id: 'm1', name: 'local-gpu', kind: 'local', folder: dir, paid: false, autoEarlyStop });
    let cancelled = false;
    const fakeMachines = {
      store: null,
      claim: () => true,
      release: () => 0,
      send: async () => {},
      start: async () => ({ token: 'tok-123456', folder: dir, dir: '.super-agent-run/tok-123456' }),
      status: async () => statusResult,
      cancel: async () => { cancelled = true; return 'cancelled'; },
    };
    const fakeWs = {
      exists: () => true,
      files: dir,
      base: () => ({ commit: 'base' }),
      changesBetween: async () => ({ files: [] }),
    };
    const engine = new Research({
      dir: path.join(dir, 'research'),
      runAI: async () => '',
      who: () => ({ maker: 'a', checker: 'b' }),
      workspaceFor: () => fakeWs,
      machines: fakeMachines,
      machineStore: store,
      handsOff: () => handsOffLevel,
      lookupFailure: async () => ({ items: [{ source: 'github', title: 'Fix NaN gradient explosion', link: 'https://github.com/org/repo/issues/1' }] }),
      pollMs: 1,
    });
    const state = engine.create('r1', dir, '测试自愈');
    state.roadmap = { goal: '测试自愈', thresholds: [{ key: 'acc', label: 'acc', op: '>=', target: 0.8, unit: '' }], train: 'python train.py', eval: 'python eval.py', autoEarlyStop };
    state.confirmed = true;
    state.machine = m.id;
    state.rounds = [{ n: 0, title: '基线', plan: { title: '基线', what: 'run' }, change: { commit: 'c1', summary: 'x' }, step: 'run', fixes: 0, returns: 0, critiques: 0, problems: [] }];
    engine.save(state);
    await engine._run(state, m, new AbortController().signal);
    return { state, cancelled };
  };

  // NaN fatal divergence under easy mode -> cancels job and self-heals back to 'change' with community hint.
  const { state: healed, cancelled } = await runCase('easy', {
    done: false, alive: true, exits: {}, tail: 'step 10 loss=nan', elapsedMs: 1000,
  }, true);
  assert.equal(cancelled, true);
  assert.equal(healed.rounds[0].step, 'change');
  assert.equal(healed.rounds[0].fixes, 1);
  assert.match(healed.rounds[0].problems[0], /自动早停止损/);
  assert.match(healed.rounds[0].problems[0], /Fix NaN gradient explosion/);

  // OOM on exit under easy mode (even with autoEarlyStop off) -> self-heals back to 'change' with batch-size advice.
  const { state: oomHealed } = await runCase('easy', {
    done: true, alive: false, exits: { train: 1 }, tail: 'RuntimeError: CUDA out of memory', elapsedMs: 500,
  }, false);
  assert.equal(oomHealed.rounds[0].step, 'change');
  assert.equal(oomHealed.rounds[0].fixes, 1);
  assert.match(oomHealed.rounds[0].problems[0], /显存不够（OOM）/);

  // Watch mode still halts immediately on NaN early stop.
  await assert.rejects(
    runCase('watch', { done: false, alive: true, exits: {}, tail: 'step 10 loss=nan', elapsedMs: 1000 }, true),
    /自动早停止损/,
  );
});

test('auto multi-seed replication queues deterministic seeds and injects SUPER_AGENT_SEED in machine scripts', () => {
  const dir = tmpDir('autonomy-seeds-');
  const store = new MachineStore(path.join(dir, 'machines.json'));
  const m = store.put({ id: 'm1', name: 'local', kind: 'local', folder: dir, paid: false });
  const machines = new Machines({ store });
  const posix = machines.scripts({ ...m, os: 'linux' }, 'tok-seed-1', [{ name: 'train', command: 'python train.py' }], dir, { seed: 137 });
  assert.match(posix.files[0].data.toString('utf8'), /export SUPER_AGENT_SEED='137'/);
  const win = machines.scripts({ ...m, os: 'windows' }, 'tok-seed-2', [{ name: 'train', command: 'python train.py' }], dir, { seed: 137 });
  assert.match(win.files[0].data.toString('utf8'), /set "SUPER_AGENT_SEED=137"/);

  const engine = new Research({
    dir: path.join(dir, 'research'),
    runAI: async () => '',
    who: () => ({ maker: 'a', checker: 'b' }),
    workspaceFor: () => ({ exists: () => true, files: dir }),
    machines,
    machineStore: store,
    handsOff: () => 'full',
  });
  const state = engine.create('r-seed', dir, '多种子验证');
  state.roadmap = { goal: '多种子验证', thresholds: [{ key: 'acc', label: 'acc', op: '>=', target: 0.8, unit: '' }], train: 'python train.py', eval: 'python eval.py', targetSeeds: 3 };
  state.confirmed = true;
  state.machine = m.id;
  state.rounds = [{
    n: 1, step: 'decided', passed: true, title: '方案1', plan: { title: '方案1', what: 'w' },
    trace: { commit: 'c1', seed: 42 }, data: { metrics: { acc: 0.85 }, curves: {} },
    verdict: [{ key: 'acc', label: 'acc', op: '>=', target: 0.8, value: 0.85, pass: true }],
  }];
  assert.equal(independentSeedCount(state.rounds[0]), 1);
  assert.deepEqual(nextAction(state, { paid: false, handsOff: 'full' }), { kind: 'replicate' });

  engine._replicate(state);
  assert.equal(state.rounds[0].step, 'run');
  assert.equal(state.rounds[0].seedReplications, 1);
  assert.ok(Number.isInteger(state.rounds[0].nextSeed) && state.rounds[0].nextSeed !== 42);
  assert.equal(state.rounds[0].expertTrials.length, 1);
});

test('consensus local tune pivot auto-applies under full autonomy, while stop/dispute always pauses for human', async () => {
  const runPivot = async (handsOffLevel, verdict, reviewItems = []) => {
    const dir = tmpDir('autonomy-pivot-');
    const store = new MachineStore(path.join(dir, 'machines.json'));
    const m = store.put({ id: 'm1', name: 'local', kind: 'local', folder: dir, paid: false });
    const engine = new Research({
      dir: path.join(dir, 'research'),
      runAI: async () => '',
      who: () => ({ maker: 'a', checker: 'b' }),
      workspaceFor: () => ({ exists: () => true, files: dir }),
      machines: new Machines({ store }),
      machineStore: store,
      handsOff: () => handsOffLevel,
      manager: {
        judgePivot: async () => ({
          verdict,
          review: { planner: 'a', critic: 'b', items: reviewItems },
        }),
      },
    });
    const s = engine.create('p1', dir, '调参测试');
    s.roadmap = { goal: '调参测试', thresholds: [{ key: 'acc', label: 'acc', op: '>=', target: 0.9, unit: '' }], train: 't', eval: 'e' };
    s.confirmed = true;
    s.machine = m.id;
    s.rounds = [0, 1, 2].map(n => ({
      n, step: 'decided', passed: false, run: { ok: true },
      data: { metrics: { acc: 0.5 }, curves: {} },
      verdict: [{ key: 'acc', label: 'acc', op: '>=', target: 0.9, value: 0.5, pass: false }],
    }));
    engine.save(s);
    const paused = await engine._considerPivot(s, new AbortController().signal);
    return { s, paused };
  };

  // Full autonomy + consensus local tune -> auto-applied without interrupting human.
  const auto = await runPivot('full', { kind: 'tune', reason: '学习率偏大', question: '把学习率降到 1e-4 再试一轮' });
  assert.equal(auto.paused, false);
  assert.equal(auto.s.pivot.status, 'accepted');
  assert.equal(auto.s.rounds.at(-1).next.what, '把学习率降到 1e-4 再试一轮');

  // Full autonomy + unresolved key critic dispute -> MUST pause for human!
  const disputed = await runPivot('full', { kind: 'tune', reason: '学习率偏大', question: '降学习率' }, [
    { id: 'i1', key: true, stance: 'disagree', reply: 'reject', point: '是否该换优化器' },
  ]);
  assert.equal(disputed.paused, true);
  assert.equal(disputed.s.pivot.status, 'asked');

  // Full autonomy + strategic stop -> MUST pause for human!
  const stop = await runPivot('full', { kind: 'stop', reason: '方向不可行', question: '停下来重定目标' });
  assert.equal(stop.paused, true);
  assert.equal(stop.s.pivot.status, 'asked');

  // Watch mode + local tune -> still pauses for human.
  const watch = await runPivot('watch', { kind: 'tune', reason: '学习率偏大', question: '降学习率' });
  assert.equal(watch.paused, true);
  assert.equal(watch.s.pivot.status, 'asked');
});

test('paper-work auto-rewrites REVIEW drafts under easy/full autonomy and skips writing setup pause', async () => {
  const dir = tmpDir('autonomy-paper-');
  const evidenceData = () => ({
    sources: ['论文A'],
    texts: { S1: '在仿真中固定起始速度后测量制动距离。' },
    facts: { F1: '第 1 轮在受控条件下测得刹车距离为 0.42 米' },
    factInfo: { F1: { key: 'brake_distance', scope: '受控条件' } },
    experiments: [],
    registers: [],
  });
  let draftCalls = 0;
  const engine = {
    handsOff: () => 'easy',
    paperEvidence: async () => evidenceData(),
    context: () => '',
    manager: { context: () => '' },
    save() {},
    publish: async () => {},
    paperRoot: path.join(dir, 'papers'),
    who: (author) => ({ maker: 'a', checker: author === 'a' ? 'b' : 'a' }),
    runAI: async (pid, prompt) => {
      if (pid === 'a') {
        draftCalls++;
        // First draft includes an unsupported sentence (triggers REVIEW); second draft tightens strictly to S1 (ALLOW).
        const body = draftCalls === 1
          ? '这里有一句没有依据的背景感叹。资料指出，在仿真中固定起始速度后测量制动距离[[S1]]。'
          : '资料指出，在仿真中固定起始速度后测量制动距离[[S1]]。';
        if (draftCalls === 2) assert.match(prompt, /缺少原文或实测支持/);
        return { output: '<<<CHAPTER_JSON\n' + JSON.stringify({ body }) + '\nCHAPTER_JSON>>>' };
      }
      return {
        output: '<<<CHAPTER_JSON\n' + JSON.stringify({
          pass: true,
          note: '核对无误',
          sourceChecks: [{ id: 'S1', supported: true, evidence: '在仿真中固定起始速度后测量制动距离。' }],
          expertChecks: [],
        }) + '\nCHAPTER_JSON>>>',
      };
    },
  };
  const s = {
    goal: '制动研究',
    folder: dir,
    request: 'w1',
    paper: { format: 'markdown', sections: [{ title: '摘要', attempt: 0 }], index: 0, chapters: ['摘要'] },
  };
  await require('./paper-export-fixture').deliver(engine, s, new AbortController().signal);
  assert.equal(draftCalls, 2);
  assert.equal(s.status, 'done');
  assert.equal(s.paper.sections[0].proof.decision, 'ALLOW');

  // Documents.create skips 'setup' pause under easy/full, keeps 'setup' under watch.
  const docsEasy = new Documents({ dir: path.join(dir, 'docs-easy'), changed() {}, handsOff: () => 'easy' });
  docsEasy.create(dir, 'p-easy', 'writing', '写一篇研究论文');
  assert.equal(docsEasy.get('p-easy').status, 'idle');

  const docsWatch = new Documents({ dir: path.join(dir, 'docs-watch'), changed() {}, handsOff: () => 'watch' });
  docsWatch.create(dir, 'p-watch', 'writing', '写一篇研究论文');
  assert.equal(docsWatch.get('p-watch').status, 'setup');
});

test('survey fieldFirst auto-proceeds on single-AI worth under full mode, but always pauses on pivot/drop', async () => {
  const dir = tmpDir('autonomy-survey-');
  const makeDocs = (handsOff, fieldReview) => new Documents({
    dir: path.join(dir, 'd-' + Math.random().toString(36).slice(2)),
    changed() {},
    handsOff: () => handsOff,
    fieldReview,
  });

  const dFull = makeDocs('full', async () => ({ verdict: 'worth', singleAI: true, critic: null, by: 'a', reason: '有价值', papers: 5, read: 5, fulltext: 2, found: 5 }));
  dFull.create(dir, 's1', 'survey', '调研方向');
  const s1 = dFull.get('s1');
  assert.equal(await dFull.fieldFirst(s1, new AbortController().signal), true);
  assert.equal(s1.field.status, 'done');

  // Pivot MUST still stop even in full mode.
  const dPivot = makeDocs('full', async () => ({ verdict: 'pivot', singleAI: true, critic: null, by: 'a', reason: '已被做烂', suggestion: '换角度', papers: 5, read: 5, fulltext: 2, found: 5 }));
  dPivot.create(dir, 's2', 'survey', '调研方向');
  const s2 = dPivot.get('s2');
  assert.equal(await dPivot.fieldFirst(s2, new AbortController().signal), false);
  assert.equal(s2.field.status, 'asked');

  // 「值得做」 with no paper read is a guess: it waits for the person, marked thin.
  const dThin = makeDocs('full', async () => ({ verdict: 'worth', singleAI: true, critic: null, by: 'a', reason: '有价值', papers: 3, read: 0, fulltext: 0, found: 3 }));
  dThin.create(dir, 's3', 'survey', '调研方向');
  const s3 = dThin.get('s3');
  assert.equal(await dThin.fieldFirst(s3, new AbortController().signal), false);
  assert.equal(s3.field.status, 'asked');
  assert.equal(s3.field.thin, true);
});

test('ResearchOffices auto-starts a non-paid joint plan in full mode (a key split settled by 托管仲裁), pauses when paid', async () => {
  const dir = tmpDir('autonomy-joint-');
  const floors = new FloorStore(path.join(dir, 'floors.json'));
  const [fid] = floors.add(dir, [{ template: 'research', goal: '双方向' }]);
  floors.assign(dir, fid, 'r1');
  floors.assign(dir, fid, 'r2');
  const basePlan = { title: '联合', stages: [{ fix: 'r1', train: 'r2', room: 'r2', gate: '达标', thresholds: [{ key: 'acc', op: '>=', target: 0.8 }] }] };
  const altPlan = { title: '联合', stages: [{ fix: 'r1', train: 'r2', room: 'r2', gate: '提高门槛', thresholds: [{ key: 'acc', op: '>=', target: 0.9 }] }] };
  const runCase = async ({ handsOff, paid, disputed }) => {
    const f = floors.floor(dir, fid);
    delete f.joint;
    let woken = null;
    const offices = new ResearchOffices({
      floors,
      settings: { handsOff, roles: { plan: 'codex' }, critics: ['antigravity'] },
      agents: () => [{ id: 'codex' }, { id: 'antigravity' }],
      available: () => true,
      critic: () => 'antigravity',
      research: () => ({ get: () => ({ roadmap: { goal: 'g' }, rounds: [] }) }),
      paidRooms: () => paid,
      changed() {},
      runAI: async (pid, prompt) => {
        if (/联合实验/.test(prompt)) {
          return { output: '<<<JOINT_JSON\n' + JSON.stringify(basePlan) + '\nJOINT_JSON>>>' };
        }
        if (pid === 'antigravity') {
          const items = disputed
            ? [{ point: '门槛偏低', stance: 'disagree', reason: '应提高到0.9', topic: 'threshold', amendment: altPlan }]
            : [{ point: '可行', stance: 'agree', reason: '合理', topic: 'detail' }];
          return { output: '<<<PANEL_CRITIC_JSON\n' + JSON.stringify({ items }) + '\nPANEL_CRITIC_JSON>>>' };
        }
        return { output: '<<<PANEL_REPLY_JSON\n' + JSON.stringify({ replies: [{ n: 1, reply: 'reject', replyReason: '保持原门槛' }] }) + '\nPANEL_REPLY_JSON>>>' };
      },
      secretOf: () => null,
    });
    offices.wake = (ids) => { woken = ids; };
    const joint = await offices.propose(dir, f, ['r1', 'r2'], '验证协同效应');
    return { joint, woken };
  };

  const auto = await runCase({ handsOff: 'full', paid: false, disputed: false });
  assert.equal(auto.joint.status, 'running');
  assert.deepEqual(auto.woken, ['r1', 'r2']);

  // A threshold split: 托管 takes the stricter gate (the critic's) and goes on, instead of asking 听谁的.
  const disputedCase = await runCase({ handsOff: 'full', paid: false, disputed: true });
  assert.equal(disputedCase.joint.status, 'running');
  assert.deepEqual(disputedCase.woken, ['r1', 'r2']);
  assert.equal(disputedCase.joint.review.items[0].arbitrated, 'critic');
  assert.match(disputedCase.joint.review.items[0].replyReason, /^托管仲裁：采纳点评意见/);
  assert.equal(floors.floor(dir, fid).joint.plan.stages[0].thresholds[0].target, 0.9);

  const watchedSplit = await runCase({ handsOff: 'watch', paid: false, disputed: true });
  assert.equal(watchedSplit.joint.status, 'asked');
  assert.equal(watchedSplit.joint.review.items[0].choice, null);

  const paidCase = await runCase({ handsOff: 'full', paid: true, disputed: false });
  assert.equal(paidCase.joint.status, 'asked');
  assert.equal(paidCase.woken, null);

  const watchCase = await runCase({ handsOff: 'watch', paid: false, disputed: false });
  assert.equal(watchCase.joint.status, 'asked');
});

test('FloorTickets executes clarified non-paid ticket directly in easy/full mode without redundant confirmation', async () => {
  const dir = tmpDir('autonomy-ticket-');
  const floors = new FloorStore(path.join(dir, 'floors.json'));
  const [fSurvey, fRes] = floors.add(dir, [{ template: 'survey', goal: '调研' }, { template: 'research', goal: '实验' }]);
  floors.assign(dir, fSurvey, 's1');
  floors.assign(dir, fRes, 'r1');
  let executed = 0;
  const tickets = new FloorTickets({
    floors,
    handsOff: () => 'easy',
    offices: {
      job: () => ({ provider: 'codex', model: 'm' }),
      draft: async () => ({
        job: { provider: 'codex', model: 'm' },
        text: JSON.stringify({ status: 'accept', reason: '可以补查', steps: ['检索最新论文'], search: 'sim2real braking', limit: 3, paid: false }),
      }),
    },
    research: () => ({ get: () => null }),
    changed() {},
    dispatch: async () => { executed++; },
  });
  const to = floors.floor(dir, fSurvey);
  const t = { id: 't1', from: fRes, to: fSurvey, source: 'r1', kind: 'literature', text: '查刹车论文', why: '核对基准', clarification: '重点看2025年之后的', status: 'asked' };
  (floors.data.projects[dir].tickets ??= []).push(t);
  await tickets.prepare(dir, t, to);
  assert.equal(Boolean(t.needsUser), false);
  assert.equal(executed, 1);
});

test('attention decisionTier cleanly separates redlines, strategic directions, reviews, and notices', () => {
  assert.equal(decisionTier('paid', false), 'redline');
  assert.equal(decisionTier('budget', false), 'redline');
  assert.equal(decisionTier('roadmap', false), 'direction');
  assert.equal(decisionTier('pivot', false), 'direction');
  assert.equal(decisionTier('field-verdict', false), 'direction');
  assert.equal(decisionTier('paper-proof', false), 'review');
  assert.equal(decisionTier('stuck', false), 'review');
  assert.equal(decisionTier('patrol', true), 'notice');
  assert.equal(decisionTier('finished', false), 'notice');
});

test('a replication only counts when the training script reports the seed it was given', () => {
  const { nextAction } = require('../src/research');
  const state = { status: 'running', confirmed: true, roadmap: { targetSeeds: 3, thresholds: [] }, sinceUser: 0, autoRounds: 3,
    rounds: [{ n: 1, step: 'decided', passed: true, trace: { seed: null, commit: 'c1' }, data: { metrics: {} }, expertTrials: [], seedReplications: 1, seedIgnored: true }] };
  assert.deepEqual(nextAction(state, { paid: false }), { kind: 'ask', ask: 'stuck' });
  assert.equal(independentSeedCount(state.rounds[0]), 0);
  delete state.rounds[0].seedIgnored;
  assert.equal(nextAction(state, { paid: false }).kind, 'replicate');
});

// 层之间自己解决, at every 托管 level: a ticket the receiving floor cannot do as written goes back to the floor that asked; an
// approver that could not answer is asked again later; a ticket with steps goes ahead; only money waits for the person.
test('FloorTickets settle between floors without the person, except for money', async () => {
  const dir = tmpDir('ticket-settle-');
  const floors = new FloorStore(path.join(dir, 'floors.json'));
  const [fSurvey, fRes] = floors.add(dir, [{ template: 'survey', goal: '调研' }, { template: 'research', goal: '实验' }]);
  floors.assign(dir, fSurvey, 's1');
  floors.assign(dir, fRes, 'r1');
  let answer = null, executed = 0;
  const receipts = [];
  const tickets = new FloorTickets({
    floors,
    handsOff: () => 'watch',
    offices: {
      job: () => ({ provider: 'codex', model: 'm' }),
      draft: async () => {
        if (answer instanceof Error) throw answer;
        return { job: { provider: 'codex', model: 'm' }, text: JSON.stringify(answer) };
      },
    },
    research: () => ({ get: () => null }),
    changed() {},
    dispatch: async () => { executed++; return '查到了'; },
  });
  const realReceipt = tickets.receipt.bind(tickets);
  tickets.receipt = (folder, f, t) => { receipts.push(t.decision || t.result); realReceipt(folder, f, t); };
  const to = floors.floor(dir, fSurvey);
  const ticket = (id, extra = {}) => {
    const t = { id, from: fRes, to: fSurvey, source: 'r1', kind: 'literature', text: '查刹车论文 ' + id, why: '核对基准', status: 'asked', ...extra };
    (floors.data.projects[dir].tickets ??= []).push(t);
    return t;
  };

  answer = { status: 'unsure', reason: '缺基线名称和数据集版本', steps: [] };
  const missing = ticket('missing');
  await tickets.prepare(dir, missing, to);
  assert.equal(Boolean(missing.needsUser), false);
  assert.equal(missing.status, 'declined');
  assert.equal(missing.returned, true);
  assert.match(receipts.at(-1), /先退回来，缺基线名称和数据集版本。请补上缺的信息再递一次。/);

  answer = { status: 'unsure', reason: '不太确定范围', steps: ['检索最新论文'], search: 'braking', limit: 3 };
  const unsure = ticket('unsure');
  await tickets.prepare(dir, unsure, to);
  assert.equal(Boolean(unsure.needsUser), false);
  assert.equal(unsure.status, 'done');

  answer = { status: 'accept', reason: '要租机', steps: ['租机跑一轮'], search: 'x', limit: 1, paid: true };
  const paid = ticket('paid');
  await tickets.prepare(dir, paid, to);
  assert.equal(paid.needsUser, true);
  assert.equal(paid.status, 'asked');

  answer = new Error('暂时没有能用的 AI');
  const later = ticket('later');
  await tickets.prepare(dir, later, to);
  assert.equal(Boolean(later.needsUser), false);
  assert.ok(later.retryAt);
  answer = { status: 'accept', reason: '可以查', steps: ['检索'], search: 'braking', limit: 2 };
  await tickets.retryDue(dir, false, later.retryAt + 1);
  assert.equal(later.status, 'done');

  // Left waiting by an earlier version: one with steps goes ahead, one without goes back; the paid one still waits.
  const old = ticket('old', { needsUser: true, needsDetail: true, decision: '请补充', order: { steps: [{ text: '检索', done: false }], sources: [], limit: 2, search: 'b' } });
  const bare = ticket('bare', { needsUser: true, decision: '请向申请方索取基线名称' });
  const before = executed;
  await tickets.settleWaiting(dir);
  assert.equal(old.status, 'done');
  assert.equal(executed, before + 1);
  assert.equal(bare.status, 'declined');
  assert.equal(bare.needsUser, false);
  assert.equal(paid.needsUser, true);
});

test('02 a seed mismatch cannot become a passing measurement after automatic recovery is exhausted', async () => {
  const r = { step: 'run', nextSeed: 2, run: {}, trace: { commit: 'c' }, fixes: 0,
    expertTrials: [{ seed: 1, commit: 'c', replicated: true, metrics: { score: 0.85 } }] };
  const state = { roadmap: { targetSeeds: 3, thresholds: [{ key: 'score' }] }, rounds: [r] };
  await assert.rejects(Research.prototype._accept(state, r, {}, { seed: 1, metrics: { score: 1 } },
    { attempt: 'repeat', maxFixes: 0 }), /SUPER_AGENT_SEED/);
  assert.equal(r.run.ok, false);
  assert.equal(independentSeedCount(r), 1);
  assert.equal(independentSeedCount({ data: { metrics: {}, seedsDeclared: [1, 2, 3] } }), 0);
  assert.equal(r.nextSeed, 2);
  assert.equal(r.step, 'run');
});

test('02 a run that only lists its seeds keeps its measurement but is not credited with them', async () => {
  for (const [machine, nextSeed] of [[{}, undefined], [{ assigned: { gpu: 0 } }, undefined], [{ paid: true }, 0]]) {
    const r = { step: 'run', nextSeed, run: {}, trace: { commit: 'c' }, fixes: 0 };
    const state = { roadmap: { targetSeeds: 3, thresholds: [{ key: 'score' }] }, rounds: [r], log: [] };
    const engine = Object.assign(Object.create(Research.prototype), { now: () => 1, remind() {}, machineStore: { get: () => null } });
    await engine._accept(state, r, machine, { seed: null, seedsDeclared: [0, 1, 2], metrics: { score: 0.9 } }, { attempt: 'one', maxFixes: 2 });
    assert.equal(r.step, 'analyze');
    assert.equal(r.data.metrics.score, 0.9);
    assert.equal(independentSeedCount(r), 0);
    assert.equal(Boolean(r.seedIgnored), nextSeed === 0);
    Object.assign(r, { step: 'decided', passed: true });
    // given a seed it did not answer for: ask, instead of training again; given none: the replications start from zero
    assert.deepEqual(nextAction({ ...state, confirmed: true }), nextSeed === 0 ? { kind: 'ask', ask: 'stuck' } : { kind: 'replicate' });
  }
  const r = { step: 'decided', passed: true, seedReplications: 2, trace: { seed: 137, commit: 'c' }, data: { metrics: { score: 0.9 } },
    expertTrials: [{ seed: null, commit: 'c' }, { seed: 42, commit: 'c' }] };
  const state = { confirmed: true, roadmap: { targetSeeds: 3 }, rounds: [r] };
  assert.deepEqual(nextAction(state), { kind: 'replicate' });
  r.seedReplications = 3;
  assert.deepEqual(nextAction(state), { kind: 'ask', ask: 'stuck' });
});

test('01 incomplete parallel run retries even when the remaining valid mean falls below target', () => {
  const r = { step: 'decided', passed: false, trace: { seed: 2, commit: 'c' }, data: { metrics: { score: 0.7 } },
    expertTrials: [{ seed: 1, commit: 'c', replicated: true, metrics: { score: 0.85 } }], noBatch: true, seedReplications: 1 };
  const state = { confirmed: true, status: 'running', roadmap: { targetSeeds: 3 }, rounds: [r] };
  assert.deepEqual(nextAction(state), { kind: 'replicate' });
});

test('08 paid replication waits on the reviewed result and binds the quote to the next seed', async () => {
  const { handoff, handoffText } = require('../src/research');
  const dir = tmpDir('replication-approval-');
  const store = new MachineStore(path.join(dir, 'machines.json'));
  const machine = store.put({ id: 'm', name: '租机', kind: 'ssh', host: 'gpu.example', folder: '/work', paid: true, price: 4, maxHours: 1 });
  const engine = new Research({ dir, machineStore: store, who: () => ({}), runAI: async () => assert.fail() });
  const s = engine.create('replication', dir, '复现');
  s.machine = machine.id;
  s.confirmed = true;
  s.roadmap = { goal: '复现', train: 't', eval: 'e', thresholds: [{ key: 'score', op: '>=', target: 0.8 }], targetSeeds: 3 };
  s.rounds = [{ n: 0, title: '实验', step: 'decided', passed: true, data: { metrics: { score: 0.91 }, curves: {} },
    trace: { seed: 1, commit: 'c' }, change: { commit: 'c' }, verdict: [{ key: 'score', value: 0.91, pass: true }] }];
  assert.deepEqual(nextAction(s, { paid: true, envelopeOk: true }), { kind: 'replicate' });
  assert.deepEqual(nextAction(s, { paid: false }), { kind: 'replicate' });
  engine.save(s);
  await engine.advance(s.request, new AbortController().signal);
  const waiting = engine.view(s.request);
  assert.equal(waiting.ask.kind, 'paid');
  assert.match(waiting.ask.words, /已验证 1\/3.*种子 42/);
  assert.equal(waiting.canEnd, true);
  assert.match(handoffText(handoff(waiting)), /复现未完成.*1\/3/);
  assert.throws(() => engine.approveRun(s.request, 'stale'), /报价已变化/);
  assert.equal(engine.get(s.request).rounds[0].step, 'decided');
  engine.approveRun(s.request, waiting.quote.version);
  const approved = engine.get(s.request);
  assert.equal(approved.rounds[0].nextSeed, 42);
  assert.equal(approved.rounds[0].step, 'run');
  assert.equal(approved.rounds[0].approvedRun, rentalQuote(approved, store.get(machine.id)).version);
  assert.equal(approved.budgetEnvelope, undefined);
  assert.throws(() => engine.approveRun(s.request, waiting.quote.version), /报价已变化/);
});

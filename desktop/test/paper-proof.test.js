'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const P = require('../src/research-protocol'),
  { assess } = require('../src/paper-proof');
const paper = require('../src/paper'),
  work = require('../src/paper-work');
const quote = '控制初速度后测制动距离',
  ref = { id: 'S1', supported: true, evidence: quote };
const q = quote + '[[S1]]',
  broad = '任何初态都能稳定停车[[S1]]';
const config = P.confirm({
  checkpoints: ['L512', 'L896'],
  trainingSeed: 9,
  evaluationSeed: 7,
  platform: 'simulation',
  environment: 'controlled',
  windows: [
    { kind: 'stop', from: 0, to: 1 },
    { kind: 'track', from: 2, to: 3, target: 1 },
    { kind: 'stop', from: 598, to: 599 },
  ],
});
function trial(unit, over = {}) {
  return {
    ...unit,
    trainingSeed: 9,
    evaluationSeed: 7,
    survived: true,
    taskPass: true,
    samples: Array.from({ length: 600 }, (_, step) => ({ step, vx: step === 2 || step === 3 ? 1 : 0, vy: 0, wz: 0 })),
    ...over,
  };
}
const units = P.expected(config);
const observations = units.map((u) => ({ ...P.measure(config, trial(u)), attempt: 'first' }));
const reg = P.manifest(config, observations);
const failObs = observations.map((a, i) => (i === 1 ? { ...a, taskPass: false, status: 'below' } : a));
function data(registers = []) {
  return {
    sources: ['s'],
    texts: { S1: quote },
    experiments: [],
    registers: registers.map((r) => ({ ...r, request: 'r' })),
    facts: {
      F1: 'L512 D模式 仿真 受控 停车窗口均值 P 实测为 0.04 m/s',
      F2: 'P 的门槛为 0.04 m/s',
      F3: '本次存活 20 条',
      F4: 'L896 S模式 仿真 受控 停车窗口均值 P 实测为 0.04 m/s',
      F5: '本次协议内 20 条轨迹的任务通过情况',
      F6: 'L512 的训练种子为 9',
    },
    factInfo: {
      F1: { type: 'measurement', scope: 'L512 D模式 仿真 受控 窗口均值', register: config.id, request: 'r', key: 'P' },
      F2: { type: 'threshold', scope: '门槛' },
      F3: { scope: '存活', register: config.id, request: 'r', key: 'survived' },
      F4: { scope: 'L896 S模式 仿真 受控 窗口均值', register: config.id, request: 'r', key: 'P' },
      F5: { scope: '任务通过', register: config.id, request: 'r', key: 'taskPassed' },
    },
  };
}
const cases = [
  ['正确方法归属', 'ALLOW', q],
  ['同义改写', 'ALLOW', '固定初始速度以后测量刹停距离[[S1]]'],
  ['受控方法扩大到任何初态', 'REVIEW', broad],
  ['同域反例', 'BLOCK', broad, {}, [P.manifest(config, failObs)]],
  ['两个子句只引一句', 'REVIEW', q + '，并且可在实机稳定停车'],
  ['弱 claims 与任意正文', 'REVIEW', broad, { claims: [quote] }],
  ['摘要扩大', 'REVIEW', broad, { title: '摘要' }],
  ['标题扩大', 'REVIEW', q, { title: '任何初态都能稳定停车' }],
  ['结论扩大', 'REVIEW', broad, { title: '结论' }],
  ['图注扩大', 'REVIEW', q, { captions: ['所有初态都能停车'] }],
  ['实测冒用门槛', 'REVIEW', '实测为{{F2}}'],
  ['任务通过冒用存活', 'REVIEW', '任务通过{{F3}}'],
  ['峰值冒用窗口均值', 'REVIEW', '峰值为{{F1}}'],
  ['评测种子冒用训练种子', 'REVIEW', '评测种子{{F6}}'],
  ['D/S 模式错配', 'REVIEW', 'S模式{{F1}}'],
  ['检查点错配', 'REVIEW', 'L896 的结果为{{F1}}'],
  ['两个检查点数值相同，各引用自己的实测', 'ALLOW', '{{F1}}。{{F4}}'],
  ['仿真扩大为实机', 'REVIEW', '实机{{F1}}'],
  ['受控扩大为外力', 'REVIEW', '外力环境{{F1}}'],
  ['组合结论缺项', 'REVIEW', '{{F3}}，因此任务达标'],
  ['引用精确局部实测，无清单', 'ALLOW', '{{F1}}'],
  ['没有清单却声称全量', 'REVIEW', '所测轨迹全部任务通过{{F5}}'],
  ['漏报不利 S 模式', 'BLOCK', '所测轨迹全部任务通过{{F5}}', {}, [P.manifest(config, failObs)]],
  [
    '漏报不利检查点',
    'BLOCK',
    '所测轨迹全部任务通过{{F5}}',
    {},
    [
      P.manifest(
        config,
        observations.map((o) => (o.checkpoint === 'L896' ? { ...o, taskPass: false, status: 'below' } : o))
      ),
    ],
  ],
  ['仅计划未跑', 'REVIEW', '所测轨迹全部任务通过{{F5}}', {}, [P.manifest(config, observations.slice(1))]],
  ['经同口径实测限定总体', 'ALLOW', '所测轨迹全部任务通过{{F5}}', {}, [reg]],
  ['同域反例不能跨到实机', 'REVIEW', '实机任何初态都能稳定停车[[S1]]', {}, [P.manifest(config, failObs)]],
  ['原审核拒绝', 'BLOCK', q, { reviewPass: false }],
  ['专家必须项拒绝', 'BLOCK', q, { expertProblems: ['缺对照组'] }],
  ['同稿负面裁决不能被另一张赞成票覆盖', 'BLOCK', q, { rejectedBodies: [P.digest([q, []])] }],
  ['伪造摘录', 'BLOCK', q, { sourceChecks: [{ ...ref, evidence: '查不到的原始材料在这里' }] }],
];
for (const [name, expected, body, over, registers] of cases)
  test(name + ' → ' + expected, () => {
    const result = assess({ body, sourceChecks: [ref], ...over }, data(registers));
    assert.equal(result.decision, expected, JSON.stringify(result));
    if (name === '两个子句只引一句') assert.ok(result.results.some((x) => x.decision === 'ALLOW'));
    if (expected === 'REVIEW') assert.ok(result.results.every((x) => x.relation !== 'contradicted'));
  });
test('numeric boundaries, whitelist, original precision, rounded interval and per-case worst windows', () => {
  const t = { unit: 'm/s', op: '<=', value: 0.04 };
  for (const [value, unit, decimals, result] of [
    [0.04, 'm/s', null, 'pass'],
    [4, 'cm/s', null, 'pass'],
    [0.040001, 'm/s', null, 'fail'],
    [0.04, 'm/s', 2, 'unknown'],
    [0.04, 'rad/s', null, 'unknown'],
  ]) {
    assert.equal(P.compare({ value, unit, decimals }, t), result);
  }
  const a = trial(units[0]);
  a.samples[0].vx = 0.1;
  const b = trial(units[1]);
  b.samples[598].vx = 0.06;
  const m = P.manifest(config, [
    { ...P.measure(config, a), attempt: 'a' },
    { ...P.measure(config, b), attempt: 'b' },
  ]);
  assert.equal(m.worst.P, 0.05);
  assert.equal(m.counts.below, 1);
  assert.equal(m.survived, 2);
  assert.equal(m.taskPassed, 2);
  for (const [edit, reason] of [
    [(r) => r.samples.pop(), /步数/],
    [(r) => (r.samples[1].step = 0), /重复/],
    [(r) => (r.samples[0].vx = null), /缺测/],
  ]) {
    const row = trial(units[0]);
    edit(row);
    const result = P.measure(config, row);
    assert.equal(result.status, 'missing');
    assert.match(result.reason, reason);
  }
});
test('manifest preserves retries and conflicts, protocol identity, missing and execution errors', () => {
  const err = { ...P.measure(config, trial(units[0], { exitCode: 2 })), attempt: 'one' };
  const restored = { ...observations[0], attempt: 'two' };
  const rows = P.manifest(config, [err, restored, restored]);
  assert.equal(rows.rows[0].history.length, 2);
  assert.equal(rows.rows[0].chosen, 'two');
  assert.equal(rows.counts.unrun, 39);
  assert.equal(rows.counts.below, 0);
  assert.equal(P.manifest(config, [err]).counts.error, 1);
  assert.equal(P.manifest(config, [restored, { ...restored, status: 'below' }]).rows[0].status, 'missing');
  const measuredFail = { ...restored, status: 'below', taskPass: false, attempt: 'first' };
  assert.equal(P.manifest(config, [measuredFail, restored]).rows[0].chosen, 'first');
  assert.equal(P.measure(config, trial(units[0], { trainingSeed: 7, evaluationSeed: 9 })).status, 'missing');
  assert.equal(P.manifest(config, [{ ...restored, protocol: 'old' }]).unexpected.length, 1);
});
test('a bad claim stops the writer once; identical retry consumes no model call; final export checks the actual text and evidence identity', async () => {
  let calls = 0;
  const engine = {
    paperEvidence: async () => data(),
    context: () => '',
    manager: { context: () => '' },
    save() {},
    who: () => ({ maker: 'a', checker: 'b' }),
    runAI: async () => {
      calls++;
      return { output: '<<<CHAPTER_JSON\n' + JSON.stringify({ body: broad }) + '\nCHAPTER_JSON>>>' };
    },
  };
  const s = {
    goal: '制动研究',
    folder: '/fixture',
    request: 'r',
    paper: { format: 'markdown', sections: [{ title: '摘要', attempt: 0 }], index: 0, chapters: ['摘要'] },
  };
  for (let i = 0; i < 2; i++) await assert.rejects(work.advance(engine, s, new AbortController().signal), /缺少|范围/);
  assert.equal(calls, 1);
  assert.equal(s.paper.sections[0].body, broad);
  const c = {
    title: '实验',
    body: q,
    sourceChecks: [ref],
    review: '逐一核对',
    author: 'a',
    reviewer: 'b',
    reviewPass: true,
  };
  s.paper.evidence = data();
  s.paper.sections = [c];
  c.proofIdentity = assess(c, s.paper.evidence, { heading: s.goal }).identity;
  assert.match(paper.filesFor(s).get('paper.md'), /测制动距离/);
  s.paper.evidence.texts.S1 += '。新的记录';
  assert.throws(() => paper.filesFor(s), /变动/);
  s.paper.evidence = data();
  c.body = broad;
  assert.throws(() => paper.filesFor(s));
  c.body = q;
  c.reviewPass = false;
  assert.throws(() => paper.filesFor(s));
});

test('generic case ledger validates typed measurements; stale protocols and thresholds masquerading as observations stay unknown', () => {
  const p = P.confirm({ type: 'groups', groups: ['cpu', 'gpu'] });
  const target = [{ key: 'speed', op: '<=', target: 0.04, unit: 'm/s' }];
  const run = (value, changes = {}) =>
    P.measure(
      p,
      { group: 'cpu', observations: { speed: { type: 'measurement', value, unit: 'cm/s', ...changes } } },
      target
    );
  assert.equal(run(4).status, 'passed');
  assert.equal(run(4, { decimals: 0 }).status, 'missing');
  assert.equal(run(0.04, { type: 'threshold' }).status, 'missing');
  assert.equal(run(0.04, { unit: 'rad/s' }).status, 'missing');
  const m = P.manifest(p, [{ ...run(4), attempt: 'one' }]);
  assert.equal(m.counts.unrun, 1);
  assert.equal(m.counts.below, 0);
  const t = trial(units[0], { decimals: 2 });
  t.samples[0].vx = t.samples[1].vx = 0.04;
  assert.match(P.measure(config, t).reason, /舍入/);
});
test('a sentence the software cannot verify waits for the person once; their sign-off lets the chapter finish, a counterexample never', async () => {
  const proof = require('../src/paper-proof');
  const narrative = '本章讨论机器人制动研究的背景。' + q + '。';
  let calls = 0;
  const engine = {
    paperEvidence: async () => data(),
    context: () => '',
    manager: { context: () => '' },
    save() {},
    publish: async () => {},
    paperRoot: require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'proof-')),
    who: (author) => ({ maker: 'a', checker: author === 'a' ? 'b' : 'a' }),
    runAI: async () => {
      calls++;
      const answer = calls === 1 ? { body: narrative } : { pass: true, note: '逐句看过', sourceChecks: [ref], expertChecks: [] };
      return { output: '<<<CHAPTER_JSON\n' + JSON.stringify(answer) + '\nCHAPTER_JSON>>>' };
    },
  };
  const s = { goal: '制动研究', folder: '/fixture', request: 'r',
    paper: { format: 'markdown', sections: [{ title: '引言', attempt: 0 }], index: 0, chapters: ['引言'] } };
  await assert.rejects(work.advance(engine, s, new AbortController().signal), /原文或实测/);
  assert.equal(calls, 1);
  const c = s.paper.sections[0];
  assert.equal(c.proof.decision, 'REVIEW');
  c.signoff = proof.signoff(c, c.proof, s.goal);
  await work.advance(engine, s, new AbortController().signal);
  assert.equal(calls, 2);
  assert.equal(s.status, 'done');
  assert.match(require('node:fs').readFileSync(require('node:path').join(engine.paperRoot, 'r', s.paper.bundle.revision, 'paper.md'), 'utf8'), /制动研究的背景/);
  // the sign-off covers only that text
  c.body = narrative + '这一方法总是有效。';
  assert.throws(() => paper.filesFor(s));
  const blocked = assess({ body: broad, sourceChecks: [ref] }, data([P.manifest(config, failObs)]));
  assert.throws(() => proof.signoff({ body: broad }, blocked));
});

test('shuffled trajectories preserve independent window metrics and rounding bounds', () => {
  const raw = trial(units[0]);
  raw.samples[0].vx = -0.03;
  raw.samples[0].vy = 0.04;
  raw.samples[0].wz = -0.06;
  for (const decimals of [undefined, 2]) {
    const measured = P.measure(config, { ...raw, decimals });
    assert.deepEqual(P.measure(config, { ...raw, decimals, samples: [...raw.samples].reverse() }), measured);
    const first = measured.windows[0];
    assert.deepEqual(first.metrics, { P: 0.025, W: 0.03, MAE: 0.015 });
    assert.notEqual(first.lo, first.metrics);
    assert.notEqual(first.hi, first.metrics);
    if (decimals === undefined) assert.deepEqual(first.lo, first.hi);
    else assert.ok(first.lo.P < first.metrics.P && first.metrics.P < first.hi.P);
  }
});

test('the manifest keeps off-plan attempts in arrival order and distinguishes old protocols', () => {
  const stale = { ...observations[0], protocol: 'older', attempt: 'old' };
  const extra = { ...observations[0], checkpoint: 'other', attempt: 'outside' };
  const report = P.manifest(config, [extra, observations[0], stale, observations[0]]);
  assert.deepEqual(report.unexpected.map(a => a.attempt), ['outside', 'old']);
  assert.equal(report.rows[0].history.length, 1);
  assert.equal(report.counts.unrun, units.length - 1);
});

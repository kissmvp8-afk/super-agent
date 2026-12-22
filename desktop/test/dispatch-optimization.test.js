'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const costs = require('../src/costs');
const providers = require('../src/providers');
const { Settings } = require('../src/settings');
const { Cells } = require('../src/score-cells');
const { selectJob } = require('../src/research-roles');
const { Documents } = require('../src/documents');
const { Worker } = require('../src/worker');

const tmp = (prefix = 'sa-dispatch-') => fs.mkdtempSync(path.join(os.tmpdir(), prefix));

test('1. auto-recommended roles stay unpinned for costs.recommend while explicit role:set pins persist and lock', t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'settings.json');
  const s = new Settings(file);
  s.setAvailable(['claude', 'codex', 'deepseek']);

  // Auto-filled recommendations (providers:choose) populate roles without pinning them.
  s.setRole('write', 'claude', { pinned: false });
  s.setRole('review', 'codex', { pinned: false });
  assert.equal(s.roles.write, 'claude');
  assert.deepEqual(s.pinnedRoles, {});
  const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(saved.pinnedRoles, []);   // recorded as empty, so a restart does not read it as an old settings file

  // Explicit user selection pins only that role and survives restart.
  s.setRole('write', 'claude');
  assert.deepEqual(s.pinnedRoles, { write: true });
  const reloaded = new Settings(file);
  assert.deepEqual(reloaded.pinnedRoles, { write: true });

  // Removing the provider or clearing the role unpins cleanly.
  reloaded.setAvailable(['codex', 'deepseek']);
  assert.equal(reloaded.roles.write, null);
  assert.deepEqual(reloaded.pinnedRoles, {});
  assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')).pinnedRoles, []);

  // A settings file from before pinnedRoles keeps every role it names as the user's own choice.
  const legacy = path.join(dir, 'legacy.json');
  fs.writeFileSync(legacy, JSON.stringify({ available: ['claude', 'codex'], roles: { write: 'claude', review: 'codex' } }));
  assert.deepEqual(new Settings(legacy).pinnedRoles, { write: true, review: true });
});

test('2. score-cells keeps sonnet, opus, and haiku distinct while normalizing null/auto/default/latest', t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cells = new Cells(path.join(dir, 'cells.json'));
  const events = [];
  for (let i = 0; i < 6; i++) {
    events.push({
      index: i,
      score_kind: 'logic',
      difficulty: 'hard',
      performance: [{ provider: 'claude', model: 'opus', role: 'write', first: 'success', accepted: 'success', version: 1 }],
    });
    events.push({
      index: 100 + i,
      score_kind: 'logic',
      difficulty: 'hard',
      performance: [{ provider: 'claude', model: 'sonnet', role: 'write', first: 'failure', accepted: 'failure', version: 1 }],
    });
  }
  events.push({
    index: 200,
    score_kind: 'logic',
    difficulty: 'hard',
    performance: [{ provider: 'claude', model: 'latest', role: 'write', first: 'success', accepted: 'success', version: 1 }],
  });
  cells.observe('proj', 'req', events, () => 'logic');

  assert.equal(cells.counts({ provider: 'claude', model: 'opus', role: 'write', kind: 'logic', difficulty: 'hard' }).success, 6);
  assert.equal(cells.counts({ provider: 'claude', model: 'sonnet', role: 'write', kind: 'logic', difficulty: 'hard' }).failure, 6);
  assert.equal(cells.counts({ provider: 'claude', model: 'sonnet', role: 'write', kind: 'logic', difficulty: 'hard' }).success, 0);
  assert.equal(cells.counts({ provider: 'claude', model: 'default', role: 'write', kind: 'logic', difficulty: 'hard' }).success, 1);
});

test('3. marginal cost favors expiring subscriptions over out-of-pocket metered APIs and accounts for review rework penalty', t => {
  assert.equal(costs.rateOf('codex', 'gpt-6.3-astra'), 3.29);
  assert.equal(costs.tierOf('codex', 'gpt-6.3-astra'), 3);

  const expiring = { left: 85, hours: 3, label: '5 小时' };
  const nearlyOut = { left: 10, hours: 72, label: '本周' };
  assert.equal(costs.effectiveRate('claude', 'sonnet', expiring), 0.01);
  assert.ok(costs.effectiveRate('claude', 'sonnet', expiring) < costs.effectiveRate('glm', 'zhipuai/glm-5.3-flash'));
  assert.ok(costs.effectiveRate('claude', 'sonnet', nearlyOut) > costs.effectiveRate('deepseek', 'deepseek/deepseek-v4-pro'));

  // In save mode, an expiring subscription (¥0 marginal cash) beats paying real cash to metered deepseek.
  const helpers = ['claude', 'deepseek'].map(id => ({ provider: id, model: providers.modelFor(id, 'hard') }));
  assert.equal(costs.orderHelpers(helpers, { mode: 'save', ranking: providers.RANKING.write, quotas: { claude: expiring } })[0].provider, 'claude');

  // Consequential review penalty increases expectedCost of a noisy writer when paired with an expensive reviewer.
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cells = new Cells(path.join(dir, 'cells.json'));
  const events = [];
  for (let i = 0; i < 6; i++) {
    events.push({
      index: i,
      score_kind: 'ui',
      difficulty: 'normal',
      performance: [{ provider: 'glm', model: 'zhipuai/glm-5.3-flash', role: 'write', first: i < 3 ? 'success' : 'failure', accepted: 'success', version: 1 }],
    });
  }
  cells.observe('proj', 'req', events, () => 'ui');
  const cheapRev = costs.expectedCost(
    { provider: 'glm', model: 'zhipuai/glm-5.3-flash' },
    { kind: 'ui', difficulty: 'normal', role: 'write' },
    cells,
    'save',
    { reviewRate: 0.1 },
  );
  const priceyRev = costs.expectedCost(
    { provider: 'glm', model: 'zhipuai/glm-5.3-flash' },
    { kind: 'ui', difficulty: 'normal', role: 'write' },
    cells,
    'save',
    { reviewRate: 2.5 },
  );
  assert.ok(priceyRev > cheapRev + 0.4);
});

test('3b. recommend safely adopts a proven-cheaper writer when incumbent is cold in balanced/save, but not in quality', t => {
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cells = new Cells(path.join(dir, 'cells.json'));
  const events = [];
  for (let i = 0; i < 8; i++) {
    events.push({
      index: i,
      score_kind: 'chore',
      difficulty: 'normal',
      performance: [{ provider: 'deepseek', model: 'deepseek/deepseek-flash', role: 'write', first: 'success', accepted: 'success', version: 1 }],
    });
  }
  cells.observe('proj', 'req', events, () => 'chore');

  const mod = {
    name: '打包脚本',
    what: '整理打包配置',
    difficulty: 'normal',
    dispatch: {
      write: { provider: 'claude', model: 'opus' },
      review: { provider: 'codex', model: null },
    },
  };
  const candidates = [
    { provider: 'claude', model: 'opus' },
    { provider: 'deepseek', model: 'deepseek/deepseek-flash' },
    { provider: 'codex', model: null },
  ];

  // Unpinned balanced/save adopts proven-cheaper deepseek/flash (9/10 Bayesian mean = 0.90 >= 0.85).
  assert.equal(costs.recommend(mod, candidates, cells, 'balanced', {}).write.provider, 'deepseek');
  assert.equal(costs.recommend(mod, candidates, cells, 'save', {}).write.provider, 'deepseek');
  // Pinned write role stays on claude/opus.
  assert.equal(costs.recommend(mod, candidates, cells, 'balanced', { write: true }).write.provider, 'claude');
  // Quality mode keeps the strong cold incumbent.
  assert.equal(costs.recommend(mod, candidates, cells, 'quality', {}).write.provider, 'claude');

  // An expert supplies instructions; only a role with a fixed AI locks dispatch. Strong scores on easy
  // chores cannot earn a hard assignment or let an extra checker become the author of its own work.
  const withRole = { ...mod, roles: { write: 'designer' }, fixed_dispatch: [] };
  assert.deepEqual(costs.recommend(withRole, candidates, cells, 'balanced').write, candidates[1]);
  assert.deepEqual(costs.recommend({ ...withRole, fixed_dispatch: ['write'] }, candidates, cells, 'balanced').write, mod.dispatch.write);
  assert.deepEqual(costs.recommend({ ...withRole, difficulty: 'hard' }, candidates, cells, 'balanced').write, mod.dispatch.write);
  const withExtra = { ...mod, dispatch: { ...mod.dispatch, extra: { auditor: candidates[1] } } };
  const separate = costs.recommend(withExtra, candidates, cells, 'balanced');
  assert.deepEqual(separate.write, mod.dispatch.write);
  assert.deepEqual(separate.review, mod.dispatch.review);
});

test('when a proposed model is unavailable, fallback keeps the intended tier of each job without local samples', () => {
  const flash = { provider: 'deepseek', model: 'deepseek/deepseek-flash' };
  const strong = { provider: 'antigravity', model: 'gemini-4-neon-xhigh' };
  const opus = { provider: 'claude', model: 'opus' };
  const checker = { provider: 'codex', model: null };
  const cells = { available: true, counts: () => ({}) };
  for (const candidates of [[flash, strong, checker], [strong, flash, checker]]) {
    const hard = { difficulty: 'hard', dispatch: { write: opus, review: checker } };
    assert.deepEqual(costs.recommend(hard, candidates, cells, 'balanced').write, strong);
    const easy = { difficulty: 'normal', dispatch: { write: { provider: 'glm', model: 'zhipuai/glm-5.3-flash' }, review: checker } };
    assert.deepEqual(costs.recommend(easy, candidates, cells, 'balanced').write, flash);
    assert.deepEqual(costs.recommend({ ...hard, dispatch: { write: checker, review: opus } }, candidates, cells, 'balanced').review, strong);
  }
});

test('4 & 5. pickQuickJob, research-roles runner, and Documents obey dispatchMode, quotas, and checkerModel', async t => {
  const expiring = { left: 90, hours: 2, label: '5 小时' };
  const low = { left: 10, hours: 72, label: '本周' };

  // save mode: expiring text-mode sub beats metered; without expiring sub, metered glm wins.
  assert.equal(
    costs.pickQuickJob(['claude', 'glm', 'deepseek'], { mode: 'save', quotas: { claude: expiring }, modelFor: providers.modelFor }).provider,
    'claude',
  );
  assert.equal(
    costs.pickQuickJob(['claude', 'glm', 'deepseek'], { mode: 'save', quotas: {}, modelFor: providers.modelFor }).provider,
    'glm',
  );
  // Budget gate blocks metered glm -> falls back to feasible deepseek or text-mode sub.
  assert.equal(
    costs.pickQuickJob(['claude', 'glm'], {
      mode: 'save',
      quotas: {},
      modelFor: providers.modelFor,
      feasible: j => j.provider !== 'glm',
    }).provider,
    'claude',
  );
  // balanced mode: prefers expiring text-mode sub over low-quota sub, and falls back to antigravity/glm if no text-mode sub.
  assert.equal(
    costs.pickQuickJob(['claude', 'codex'], { mode: 'balanced', quotas: { claude: low, codex: expiring }, modelFor: providers.modelFor }).provider,
    'codex',
  );
  assert.equal(
    costs.pickQuickJob(['antigravity'], { mode: 'balanced', quotas: {}, modelFor: providers.modelFor }).provider,
    'antigravity',
  );

  // research-roles runner obeys dispatchMode and expiring subscription marginal rate.
  const baseDeps = {
    settings: { roles: { plan: 'claude' }, dispatchMode: 'balanced' },
    agents: () => ['claude', 'glm', 'deepseek'].map(id => ({ id })),
  };
  assert.equal(selectJob('runner', baseDeps).provider, 'glm');
  assert.equal(selectJob('runner', baseDeps).model, 'zhipuai/glm-5.3-flash');
  assert.equal(selectJob('runner', { ...baseDeps, quotas: { claude: expiring } }).provider, 'claude');
  // 执行员 stays on the fast level even when the dial says 质量优先 (the user: 「重点是快」).
  assert.equal(selectJob('runner', { ...baseDeps, settings: { roles: { plan: 'claude' }, dispatchMode: 'quality' } }).model, 'zhipuai/glm-5.3-flash');

  // Documents passes distinct draft model and review checkerModel to runAI.
  const dir = tmp();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const calls = [];
  const docs = new Documents({
    dir: path.join(dir, 'docs'),
    manager: { context: () => '' },
    who: () => ({ maker: 'claude', model: 'sonnet', checker: 'codex', checkerModel: 'gpt-6.2-astra' }),
    runAI: async (id, _prompt, opts) => {
      calls.push({ id, model: opts.model });
      if (calls.length === 1) {
        return { tail: '<<<DOCUMENT_JSON\n{"title":"总结","document":"正文内容","sources":["本地文件"]}\nDOCUMENT_JSON>>>' };
      }
      return { tail: '<<<DOCUMENT_JSON\n{"pass":true,"note":"核对无误"}\nDOCUMENT_JSON>>>' };
    },
    context: () => '',
    publish: async () => {},
    changed: () => {},
  });
  docs.create(dir, 'req-doc', 'writing', '写一份简短总结');
  await docs.advance('req-doc', new AbortController().signal);
  assert.deepEqual(calls, [
    { id: 'claude', model: 'sonnet' },
    { id: 'codex', model: 'gpt-6.2-astra' },
  ]);
});

test('6. same-provider escalation: a thinking level up in round 2, the hard model in round 3, within budget', async () => {
  const stagnantPrompt = '上次检查未通过。\n注意：上一轮排查后依然出现相同问题，请换思路。';

  // Round 1 normal stays normal.
  assert.equal(
    costs.escalateWriteModel({ provider: 'claude', model: 'sonnet', round: 1, prompt: '写模块' }, { modelFor: providers.modelFor, mode: 'balanced' }),
    'sonnet',
  );
  // Round 2 keeps the model (2026-12-14: think harder first, then a stronger model); the effort is raised by escalateWrite below.
  assert.equal(
    costs.escalateWriteModel({ provider: 'claude', model: 'sonnet', round: 2, prompt: stagnantPrompt }, { modelFor: providers.modelFor, mode: 'balanced' }),
    'sonnet',
  );
  const up = (step, mode = 'balanced', more = {}) => costs.escalateWrite(step, { modelFor: providers.modelFor, raiseEffort: providers.raiseEffort, mode, ...more });
  assert.deepEqual(up({ provider: 'claude', model: 'sonnet', effort: 'high', round: 1 }), { model: 'sonnet', effort: null });
  assert.deepEqual(up({ provider: 'claude', model: 'sonnet', effort: 'high', round: 2, prompt: '修' }), { model: 'sonnet', effort: 'xhigh' });
  assert.deepEqual(up({ provider: 'claude', model: 'sonnet', effort: 'high', round: 2, prompt: '修' }, 'save'), { model: 'sonnet', effort: null });
  assert.deepEqual(up({ provider: 'claude', model: 'sonnet', effort: 'high', round: 2, prompt: stagnantPrompt }, 'save'), { model: 'sonnet', effort: 'xhigh' });
  assert.deepEqual(up({ provider: 'claude', model: 'sonnet', effort: 'xhigh', round: 3 }), { model: 'opus', effort: null });
  assert.deepEqual(up({ provider: 'claude', model: 'opus', effort: 'high', round: 4 }), { model: 'opus', effort: 'xhigh' });
  // Gemini: Neon High is also its hard model, so being stuck goes to Extra (the level lives in the model id)
  assert.deepEqual(up({ provider: 'antigravity', model: 'gemini-4-neon-high', round: 2, prompt: '修' }), { model: 'gemini-4-neon-high', effort: 'xhigh' });
  assert.deepEqual(up({ provider: 'antigravity', model: 'gemini-4-neon-high', round: 3, prompt: '修' }), { model: 'gemini-4-neon-high', effort: 'xhigh' });
  // Codex on its own default model: high -> xhigh; a program that takes no effort and has nothing above: unchanged
  assert.deepEqual(up({ provider: 'codex', model: null, effort: 'high', round: 2 }), { model: null, effort: 'xhigh' });
  assert.deepEqual(up({ provider: 'deepseek', model: 'deepseek/deepseek-flash', round: 3 }), { model: 'deepseek/deepseek-flash', effort: null });
  assert.deepEqual(up({ provider: 'claude', model: 'sonnet', effort: 'high', round: 2 }, 'balanced', { feasible: () => false }), { model: 'sonnet', effort: null });
  assert.equal(
    costs.escalateWriteModel({ provider: 'claude', model: 'sonnet', round: 2, prompt: stagnantPrompt }, { modelFor: providers.modelFor, mode: 'save' }),
    'sonnet',
  );
  // Round 3 upgrades in all modes unless infeasible (budget/quota).
  assert.equal(
    costs.escalateWriteModel({ provider: 'glm', model: 'zhipuai/glm-5.3-flash', round: 3, prompt: '修 bug' }, { modelFor: providers.modelFor, mode: 'save' }),
    'zhipuai/glm-5.4',
  );
  assert.equal(
    costs.escalateWriteModel(
      { provider: 'glm', model: 'zhipuai/glm-5.3-flash', round: 3, prompt: '修 bug' },
      { modelFor: providers.modelFor, mode: 'save', feasible: () => false },
    ),
    'zhipuai/glm-5.3-flash',
  );
  // DeepSeek is V4.1 Flash only: there is nothing above it to step up to (a rescue by another AI takes over instead).
  assert.equal(
    costs.escalateWriteModel({ provider: 'deepseek', model: 'deepseek/deepseek-flash', round: 3, prompt: '修 bug' }, { modelFor: providers.modelFor, mode: 'save' }),
    'deepseek/deepseek-flash',
  );

  // Worker.perform sends the work effort, invokes escalateModel on write steps and skips it on review steps.
  const observedModels = [];
  const worker = new Worker({
    call: async () => ({ outcome: 'ok' }),
    run: async (_provider, _prompt, options) => {
      observedModels.push({ mode: options.mode, model: options.model, effort: options.effort });
      return { tail: 'ok' };
    },
    workRoot: tmp('sa-worker-'),
    secretOf: () => null,
    escalateModel: step => up(step),
    workEffort: providers.workEffort,
  });
  const ws = {
    lane: async () => os.tmpdir(),
    laneRefresh: async () => true,
    shareDeps: async () => {},
    laneHead: async () => 'head0',
    placeReuse: () => {},
    laneCommit: async () => 'head1',
    changesBetween: async () => ({ files: [] }),
    snapshot: async () => os.tmpdir(),
    diffText: async () => '',
    drop: async () => {},
  };
  const active = {
    request: 'r1',
    folder: os.tmpdir(),
    controller: new AbortController(),
    approvals: new AbortController(),
    steps: new Map([
      ['s1', { lastActivity: 0 }],
      ['s2', { lastActivity: 0 }],
    ]),
  };
  await worker.perform(ws, active, {
    step: 's1',
    module: 0,
    name: '核心模块',
    action: 'write',
    provider: 'claude',
    model: 'sonnet',
    round: 3,
    prompt: '请修复',
  });
  await worker.perform(ws, active, {
    step: 's2',
    module: 0,
    name: '核心模块',
    action: 'review',
    provider: 'claude',
    model: 'sonnet',
    round: 3,
    commit: 'head1',
    prompt: '请检查',
  });
  await worker.perform(ws, active, {
    step: 's1',
    module: 0,
    name: '核心模块',
    action: 'write',
    provider: 'claude',
    model: 'sonnet',
    round: 2,
    prompt: '请修复',
  });
  assert.deepEqual(observedModels, [
    { mode: 'write', model: 'opus', effort: 'high' },
    { mode: 'review', model: 'sonnet', effort: 'high' },
    { mode: 'write', model: 'sonnet', effort: 'high' },   // ordinary work starts at medium; sent back once it goes up one level
  ]);
});

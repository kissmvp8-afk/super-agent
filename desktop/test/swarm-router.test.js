'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const providers = require('../src/providers');
const costs = require('../src/costs');
const tuning = require('../src/request-tuning');
const { QuotaReadings, STALE_MS } = require('../src/quota-readings');
const { MonthlyBudget } = require('../src/budget');
const { Usage } = require('../src/usage');
const {
  classifyChapterDifficulty,
  classifyResearchTask,
  effectiveParallel,
  SwarmRouter,
} = require('../src/swarm-router');

test('providers: Codex three-tier presets and same-provider escalation Sol -> Astra', () => {
  assert.equal(providers.modelFor('codex', 'light'), 'gpt-6-luna');
  assert.equal(providers.modelFor('codex', 'normal'), 'gpt-6.2-sol');
  assert.equal(providers.modelFor('codex', 'hard'), 'gpt-6.3-astra');
  assert.equal(providers.hasHardModel('codex'), true);
  assert.equal(providers.modelFor('gemini', 'light'), 'gemini-4-hydrogen-low');

  const up = (step, mode = 'balanced') =>
    costs.escalateWrite(step, { modelFor: providers.modelFor, raiseEffort: providers.raiseEffort, mode });
  assert.deepEqual(up({ provider: 'codex', model: 'gpt-6.2-sol', effort: 'high', round: 2 }), {
    model: 'gpt-6.2-sol',
    effort: 'xhigh',
  });
  assert.deepEqual(up({ provider: 'codex', model: 'gpt-6.2-sol', effort: 'xhigh', round: 3 }), {
    model: 'gpt-6.3-astra',
    effort: null,
  });
});

test('providers.effortForTask: coding minimum medium, Codex hard/review xhigh, light prose low', () => {
  // Never low for code writing
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'write', difficulty: 'light' }), 'medium');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6-luna', stage: 'change', difficulty: 'light' }), 'medium');
  // Light prose / non-code tasks get low (except haiku which takes no effort)
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'draft', difficulty: 'light' }), 'low');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6-luna', stage: 'draft', difficulty: 'light' }), 'low');
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'haiku', stage: 'draft', difficulty: 'light' }), null);
  // Normal tasks
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'write', difficulty: 'normal', mode: 'balanced' }), 'medium');
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'write', difficulty: 'normal', mode: 'quality' }), 'high');
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'change', difficulty: 'normal' }), 'high');   // research code
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'write', difficulty: 'normal', mode: 'save' }), 'medium');
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'draft', difficulty: 'normal', mode: 'balanced' }), 'medium');
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'draft', difficulty: 'normal', mode: 'quality' }), 'high');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6.2-sol', stage: 'review', difficulty: 'normal', mode: 'balanced' }), 'xhigh');
  // Task type and difficulty together: at normal difficulty in balanced mode the worker keeps WORK_EFFORT (PR 300)
  for (const [id, model] of [['claude', 'sonnet'], ['codex', 'gpt-6.2-sol']]) {
    assert.equal(providers.effortForTask({ provider: id, model, stage: 'write', difficulty: 'normal' }), providers.workEffort(id, model, 'write', 'normal'));
    assert.equal(providers.effortForTask({ provider: id, model, stage: 'write', difficulty: 'hard' }), providers.workEffort(id, model, 'write', 'hard'));
    assert.equal(providers.effortForTask({ provider: id, model, stage: 'review', difficulty: 'normal' }), providers.workEffort(id, model, 'review', 'normal'));
  }
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6.2-sol', stage: 'review', difficulty: 'normal', mode: 'save' }), 'high');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6-luna', stage: 'review', difficulty: 'light' }), 'medium');
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'analyze', difficulty: 'normal' }), 'high');
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'sonnet', stage: 'draft', difficulty: 'hard' }), 'high');
  // A check never runs on the light model; other work follows its difficulty
  assert.equal(providers.levelForTask('review', 'light'), 'normal');
  assert.equal(providers.levelForTask('critique', 'light'), 'normal');
  assert.equal(providers.levelForTask('write', 'light'), 'light');
  assert.equal(providers.levelForTask('draft', 'hard'), 'hard');
  // Codex has a model per level now, so light / normal / hard work no longer all run on its default (Astra)
  assert.deepEqual(['light', 'normal', 'hard'].map(l => providers.modelFor('codex', l)), ['gpt-6-luna', 'gpt-6.2-sol', 'gpt-6.3-astra']);
  // Hard tasks
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'opus', stage: 'write', difficulty: 'hard' }), 'high');
  assert.equal(providers.effortForTask({ provider: 'claude', model: 'opus', stage: 'review', difficulty: 'hard' }), 'high');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6.3-astra', stage: 'write', difficulty: 'hard' }), 'xhigh');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6.3-astra', stage: 'change', difficulty: 'hard' }), 'xhigh');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6.3-astra', stage: 'review', difficulty: 'hard' }), 'xhigh');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6.3-astra', stage: 'critique', difficulty: 'hard' }), 'xhigh');
  assert.equal(providers.effortForTask({ provider: 'codex', model: 'gpt-6.3-astra', stage: 'analyze', difficulty: 'hard' }), 'high');
  // Providers without per-run effort flag
  assert.equal(providers.effortForTask({ provider: 'antigravity', model: 'gemini-4-neon-high', stage: 'write', difficulty: 'hard' }), null);
  assert.equal(providers.effortForTask({ provider: 'deepseek', model: 'deepseek/deepseek-flash', stage: 'write', difficulty: 'hard' }), null);
});

test('request-tuning: chapter/research review detection, excludeProviders guard, and glm -> glm-5.4', () => {
  // a chapter's 核稿 and research 审改动 / 挑毛病 are 检查 (main #316: the writer's /model does not follow them)
  assert.equal(tuning.stageOfRun({ step: '0-review', template: 'writing' }), 'check');
  assert.equal(tuning.stageOfRun({ step: '3-review', template: 'writing' }), 'check');
  assert.equal(tuning.stageOfRun({ step: 'review', template: 'research' }), 'check');
  // research 挑毛病 has its own stage since #318 (「/model 挑毛病 …」); like 检查 it is independent, so a global /model leaves it alone
  assert.equal(tuning.stageOfRun({ step: 'critique', template: 'research' }), 'critique');
  assert.ok(tuning.INDEPENDENT_STAGES.includes('critique'));
  assert.equal(tuning.stageOfRun({ step: 'change', template: 'research' }), 'experiment');
  assert.equal(tuning.stageOfRun({ step: '2-draft', template: 'writing' }), 'draft');

  // Global /model does not override chapter review or research review/critique
  const globalEntry = { model: { provider: 'claude', model: 'opus', label: 'Claude Opus' } };
  assert.equal(
    tuning.tuneRun({ id: 'codex', options: { activity: { step: '1-review' } }, entry: globalEntry, template: 'writing' }).id,
    'codex',
  );
  assert.equal(
    tuning.tuneRun({ id: 'antigravity', options: { activity: { step: 'critique' } }, entry: globalEntry, template: 'research' }).id,
    'antigravity',
  );
  assert.equal(
    tuning.tuneRun({ id: 'antigravity', options: { activity: { step: 'review' } }, entry: globalEntry, template: 'research' }).id,
    'antigravity',
  );

  // Even an explicit stage override respects options.excludeProviders (writer !== reviewer)
  const explicitReview = { models: { check: { provider: 'claude', model: 'opus', label: 'Claude Opus' } }, effort: { check: 'high' } };
  const guarded = tuning.tuneRun({
    id: 'codex',
    options: { activity: { step: '1-review' }, excludeProviders: ['claude'] },
    entry: explicitReview,
    template: 'writing',
  });
  assert.equal(guarded.id, 'codex');
  assert.equal(guarded.options.effort, 'high');

  const guardedSet = tuning.tuneRun({
    id: 'codex',
    options: { activity: { step: '1-review' }, excludeProviders: new Set(['claude']) },
    entry: explicitReview,
    template: 'writing',
  });
  assert.equal(guardedSet.id, 'codex');

  // GLM alias points to GLM-5.4 while glm-flash stays GLM-5.3 Flash
  assert.deepEqual(tuning.resolveModel('glm'), { provider: 'glm', model: 'zhipuai/glm-5.4', label: 'GLM-5.4' });
  assert.deepEqual(tuning.resolveModel('glm-flash'), { provider: 'glm', model: 'zhipuai/glm-5.3-flash', label: 'GLM-5.3 Flash' });
});

test('QuotaReadings: low() expires after STALE_MS and readFresh() beats 5-min TTL with minIntervalMs', async () => {
  let now = 1_000_000;
  let calls = 0;
  let used = 70;
  const cache = new QuotaReadings(
    async () => {
      calls += 1;
      return { status: 'ok', windows: [{ label: '5 小时', usedPercent: used, resetsAt: now + 5 * 3600_000 }] };
    },
    () => now,
  );

  await cache.readFresh('claude', 30_000);
  assert.equal(calls, 1);
  assert.equal(cache.low('claude').left, 30);

  // Within 30s -> cached
  now += 15_000;
  used = 85;
  await cache.readFresh('claude', 30_000);
  assert.equal(calls, 1);
  assert.equal(cache.low('claude').left, 30);

  // After 30s (still well inside 5 min TTL) -> forces refresh
  now += 20_000;
  await cache.readFresh('claude', 30_000);
  assert.equal(calls, 2);
  assert.equal(cache.low('claude').left, 15);

  // After STALE_MS -> low() returns null so stale readings stop locking
  now += STALE_MS + 1;
  assert.equal(cache.low('claude'), null);
  assert.deepEqual(cache.lowReadings(), []);

  // Failed readings do not spam sign-in prompts via readFresh
  let errCalls = 0;
  const failing = new QuotaReadings(async () => { errCalls += 1; return { status: 'unavailable', message: '未登录' }; }, () => now);
  await failing.readFresh('codex', 30_000);
  now += 60_000;
  await failing.readFresh('codex', 30_000);
  assert.equal(errCalls, 1);
});

test('MonthlyBudget: concurrent exceeds approvals cannot share a stale version key to pierce the cap', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-budget-swarm-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = new Date(2026, 10, 25, 12).getTime();
  const now = () => clock;
  const usage = new Usage(path.join(dir, 'usage.json'), { now });
  const b = new MonthlyBudget(path.join(dir, 'budget.json'), { now, runs: () => usage.runs });
  b.setLimit(1);
  usage.record('deepseek', null, 'write', 2 * 60000, true); // spent = 1.32 > limit 1

  const a = b.ask('路 A', 1, 60000);
  const c = b.ask('路 B', 1, 60000);
  const [pA, pB] = b.view().pending;
  assert.equal(pA.version, pB.version);

  // Approve A -> adds ¥1 reserved exposure, invalidating B's stale version even though both had exceeds=true
  b.answer(pA.id, true, pA.version);
  const chargeA = await a;
  assert.throws(() => b.answer(pB.id, true, pB.version), /预算已变化/);

  // Re-reading view gives refreshed version reflecting the new exposure; mid-run clock tick causes no rounding wobble
  const freshB = b.view().pending.find(p => p.id === pB.id);
  assert.notEqual(freshB.version, pB.version);
  clock += 30_000;
  b.answer(freshB.id, true, freshB.version);
  const chargeB = await c;
  b.finish(chargeA);
  b.finish(chargeB);
});

test('classifyChapterDifficulty: separates hard core chapters, light boilerplate, normal background, and retries', () => {
  assert.equal(classifyChapterDifficulty('第三章 方法与模型设计').level, 'hard');
  assert.equal(classifyChapterDifficulty('第三章 方法与模型设计').difficulty, '重');
  assert.equal(classifyChapterDifficulty('实验结果与消融分析').level, 'hard');
  assert.equal(classifyChapterDifficulty('核心设计与技术选型决策').level, 'hard');
  assert.equal(classifyChapterDifficulty('摘要').level, 'hard');
  assert.equal(classifyChapterDifficulty('结论与展望').level, 'hard');
  assert.equal(classifyChapterDifficulty('致谢').level, 'light');
  assert.equal(classifyChapterDifficulty('致谢').difficulty, '轻');
  assert.equal(classifyChapterDifficulty('附录 A：符号表与格式说明').level, 'light');
  assert.equal(classifyChapterDifficulty('本周周报进展').level, 'light');
  assert.equal(classifyChapterDifficulty('第一章 引言').level, 'normal');
  assert.equal(classifyChapterDifficulty('第一章 引言').difficulty, '常规');
  assert.equal(classifyChapterDifficulty('相关工作与背景目标').level, 'normal');
  assert.equal(classifyChapterDifficulty('复现说明').level, 'normal');
  // Escalations via flags / attempt
  assert.equal(classifyChapterDifficulty('第一章 引言', { attempt: 2 }).level, 'hard');
  assert.equal(classifyChapterDifficulty('全篇汇总', { isSummary: true }).level, 'hard');
  assert.equal(classifyChapterDifficulty('场景数据概览', { hasNumericFacts: true }).level, 'hard');
});

test('classifyResearchTask: separates hyperparam tweaks, core rewrites, diff size, and fork winner status', () => {
  assert.equal(classifyResearchTask('change', { plan: '把学习率从 1e-3 调到 3e-4，batch 改为 64' }).level, 'normal');
  assert.equal(classifyResearchTask('change', { plan: '把学习率从 1e-3 调到 3e-4，batch 改为 64', mode: 'save' }).level, 'light');
  assert.equal(classifyResearchTask('change', { plan: '重写奖励函数并调整网络架构' }).level, 'hard');
  assert.equal(classifyResearchTask('change', { plan: '微调 seed 和 epoch', attempt: 2 }).level, 'hard');
  assert.equal(classifyResearchTask('review', { plan: '调参 config.yaml', diffLines: 12 }).level, 'normal');
  assert.equal(classifyResearchTask('review', { plan: '调参 config.yaml', diffLines: 85 }).level, 'hard');
  assert.equal(classifyResearchTask('review', { plan: '重写损失函数', diffLines: 10 }).level, 'hard');
  assert.equal(classifyResearchTask('analyze', { isWinner: false }).level, 'normal');
  assert.equal(classifyResearchTask('critique', { isWinner: false }).level, 'normal');
  assert.equal(classifyResearchTask('analyze', { isWinner: true }).level, 'hard');
  assert.equal(classifyResearchTask('critique', {}).level, 'hard');
});

test('effectiveParallel: caps by projectCap, activeInProject, low subscription quota, and metered budget', () => {
  // Healthy multi-AI within cap
  const ok = effectiveParallel({
    asked: 3,
    projectCap: 4,
    activeInProject: 0,
    quotas: { claude: { left: 80 }, codex: { left: 90 } },
    available: ['claude', 'codex'],
    budgetRatio: 0.2,
  });
  assert.equal(ok.limit, 3);
  assert.deepEqual(ok.adjustments, []);

  // Project cap + activeInProject
  const capped = effectiveParallel({ asked: 5, projectCap: 3, activeInProject: 2, available: ['claude', 'codex'] });
  assert.equal(capped.limit, 1);
  assert.ok(capped.adjustments.some(a => a.kind === 'cap'));
  assert.ok(capped.adjustments.some(a => a.kind === 'slot'));

  // Low (<50%) with NO healthy overflow -> shrink to 1
  const soleLow = effectiveParallel({
    asked: 3,
    projectCap: 4,
    quotas: { claude: { left: 40 } },
    available: ['claude'],
  });
  assert.equal(soleLow.limit, 1);
  assert.equal(soleLow.adjustments[0].kind, 'quota');

  // Low (<50%) WITH healthy overflow -> keep parallel limit (spreading handles it)
  const canSpread = effectiveParallel({
    asked: 3,
    projectCap: 4,
    quotas: { claude: { left: 40 }, codex: { left: 85 } },
    available: ['claude', 'codex'],
  });
  assert.equal(canSpread.limit, 3);
  assert.deepEqual(canSpread.adjustments, []);

  // Critical (<15%) always emits warning; shrinks to 1 if no healthy AI
  const criticalWithPeer = effectiveParallel({
    asked: 3,
    quotas: { claude: { left: 10 }, codex: { left: 85 } },
    available: ['claude', 'codex'],
  });
  assert.equal(criticalWithPeer.limit, 3);
  assert.ok(criticalWithPeer.adjustments.some(a => a.kind === 'quota' && /15%/.test(a.text)));

  const criticalAlone = effectiveParallel({
    asked: 3,
    quotas: { claude: { left: 10 } },
    available: ['claude'],
  });
  assert.equal(criticalAlone.limit, 1);
  assert.ok(criticalAlone.adjustments.some(a => a.kind === 'quota' && /单路/.test(a.text)));

  // Budget >= 85% or budgetExceeds -> shrink to 1
  const tightBudget = effectiveParallel({ asked: 4, available: ['deepseek'], budgetRatio: 0.88 });
  assert.equal(tightBudget.limit, 1);
  assert.ok(tightBudget.adjustments.some(a => a.kind === 'budget'));

  const overBudget = effectiveParallel({ asked: 3, available: ['deepseek'], budgetExceeds: true });
  assert.equal(overBudget.limit, 1);
  assert.ok(overBudget.adjustments.some(a => a.kind === 'budget'));
});

test('SwarmRouter: maxConcurrencyFor, 4-lane dispersion across 3 AIs, quota/cooldown overflow, and strict exclude', () => {
  const router = new SwarmRouter();
  assert.equal(router.maxConcurrencyFor('claude', { left: 10 }), 0);
  assert.equal(router.maxConcurrencyFor('claude', { left: 40 }), 1);
  assert.equal(router.maxConcurrencyFor('claude', { left: 80 }), 2);
  assert.equal(router.maxConcurrencyFor('kimi', { left: 95 }), 1);

  // 4 concurrent picks across 3 healthy AIs without preferred -> evenly spread, never all on one provider
  const available = ['claude', 'codex', 'antigravity'];
  const quotas = { claude: { left: 85 }, codex: { left: 85 }, antigravity: { left: 85 } };
  const picked = [];
  for (let i = 0; i < 4; i++) {
    const res = router.pick({ role: 'write', level: 'normal', stage: 'write', available, quotas });
    assert.ok(res);
    router.acquire(res.provider);
    picked.push(res.provider);
  }
  assert.equal(new Set(picked).size, 3, 'all 3 AIs used across 4 concurrent lanes');
  assert.equal(router.activeProviders().size, 3);
  for (const id of picked) router.release(id);
  assert.equal(router.activeProviders().size, 0);

  // Preferred hits maxConc (2) -> 3rd pick overflows with spreadFrom
  const p1 = router.pick({ role: 'write', level: 'normal', stage: 'write', preferred: 'claude', available, quotas });
  router.acquire(p1.provider);
  const p2 = router.pick({ role: 'write', level: 'normal', stage: 'write', preferred: 'claude', available, quotas });
  router.acquire(p2.provider);
  const p3 = router.pick({ role: 'write', level: 'normal', stage: 'write', preferred: 'claude', available, quotas });
  assert.equal(p1.provider, 'claude');
  assert.equal(p2.provider, 'claude');
  assert.notEqual(p3.provider, 'claude');
  assert.equal(p3.spreadFrom, 'claude');
  assert.match(p3.reason, /分散/);
  router.release(p1.provider);
  router.release(p2.provider);

  // Preferred <50% capped at 1 -> 2nd pick overflows
  const lowQuotas = { claude: { left: 40 }, codex: { left: 85 }, antigravity: { left: 85 } };
  const l1 = router.pick({ role: 'write', level: 'hard', stage: 'write', preferred: 'claude', available, quotas: lowQuotas });
  assert.equal(l1.provider, 'claude');
  router.acquire(l1.provider);
  const l2 = router.pick({ role: 'write', level: 'hard', stage: 'write', preferred: 'claude', available, quotas: lowQuotas });
  assert.notEqual(l2.provider, 'claude');
  assert.equal(l2.spreadFrom, 'claude');
  router.release(l1.provider);

  // Preferred <15% -> overflows immediately even at 0 in-flight
  const critQuotas = { claude: { left: 10 }, codex: { left: 85 } };
  const c1 = router.pick({ role: 'review', level: 'hard', stage: 'review', preferred: 'claude', available: ['claude', 'codex'], quotas: critQuotas });
  assert.equal(c1.provider, 'codex');
  assert.equal(c1.model, 'gpt-6.3-astra');
  assert.equal(c1.effort, 'xhigh');
  assert.equal(c1.spreadFrom, 'claude');

  // Cooling down preferred -> overflows immediately
  const cool = router.pick({
    role: 'write',
    level: 'normal',
    stage: 'draft',
    preferred: 'claude',
    available: ['claude', 'codex'],
    coolingDown: new Set(['claude']),
  });
  assert.equal(cool.provider, 'codex');
  assert.equal(cool.spreadFrom, 'claude');
  assert.match(cool.reason, /冷却/);

  // Strict exclude guarantees writer !== reviewer
  const rev = router.pick({
    role: 'review',
    level: 'hard',
    stage: 'review',
    preferred: 'claude',
    exclude: ['claude'],
    available: ['claude', 'codex'],
  });
  assert.equal(rev.provider, 'codex');
  assert.equal(router.pick({ role: 'review', exclude: ['claude'], available: ['claude'] }), null);

  // Hard work prefers qualified strong AI over DeepSeek Flash
  const hardPick = router.pick({ role: 'write', level: 'hard', stage: 'write', available: ['deepseek', 'codex'] });
  assert.equal(hardPick.provider, 'codex');
  assert.equal(hardPick.model, 'gpt-6.3-astra');
});

test('SwarmRouter: without /swarm (spread: false) the planned AI keeps the step even when busy or cooling; only model and effort follow difficulty', () => {
  const router = new SwarmRouter();
  const available = ['claude', 'codex', 'antigravity'];
  const quotas = { claude: { left: 85 }, codex: { left: 85 }, antigravity: { left: 85 } };
  router.acquire('codex'); router.acquire('codex'); router.acquire('codex');
  const busy = router.pick({ role: 'review', level: 'normal', stage: 'review', preferred: 'codex', available, quotas, spread: false });
  assert.equal(busy.provider, 'codex');
  assert.equal(busy.model, 'gpt-6.2-sol');
  assert.equal(busy.effort, 'xhigh');
  assert.equal(busy.spreadFrom, undefined);
  const cooling = router.pick({ role: 'review', level: 'hard', stage: 'review', preferred: 'codex', available, quotas,
    coolingDown: new Set(['codex']), spread: false });
  assert.equal(cooling.provider, 'codex');
  assert.equal(cooling.model, 'gpt-6.3-astra');
  // the same busy AI under /swarm overflows to another one
  const swarm = router.pick({ role: 'review', level: 'normal', stage: 'review', preferred: 'codex', available, quotas });
  assert.notEqual(swarm.provider, 'codex');
  assert.equal(swarm.spreadFrom, 'codex');
  // an excluded planned AI (the module's writer) is never kept, spread or not
  const excluded = router.pick({ role: 'review', level: 'normal', stage: 'review', preferred: 'codex', exclude: ['codex'], available, quotas, spread: false });
  assert.notEqual(excluded.provider, 'codex');
});

test('dispatch rechecks quota and budget without changing the requested swarm or throttling local training', () => {
  const { guardedSwarm } = require('../src/swarm-router');
  let live = { available: ['deepseek'], budgetRatio: 0.84 };
  const read = guardedSwarm((id, scope) => id === 'all' || scope === 'chapters' ? 3 : null, () => live);
  assert.equal(read('all', 'chapters'), 3);
  live.budgetRatio = 0.85;
  for (const scope of ['chapters', 'forks', 'modules']) assert.equal(read('all', scope), 1);
  assert.equal(read('all', 'seeds'), 3);
  assert.equal(read('all'), 3);
  assert.equal(read('writing', 'modules'), null);
  live = { available: ['claude', 'codex'], quotas: { claude: { left: 5 }, codex: { left: 30 } } };
  assert.equal(read('all', 'modules'), 1);
  live.quotas.codex.left = 90;
  assert.equal(read('all', 'modules'), 3);
  live = { available: ['deepseek', 'claude', 'codex'], budgetExceeds: true };
  assert.equal(read('all', 'forks'), 3, 'two healthy subscriptions can share work');
});

test('research budget throttles execution without deleting comparison candidates', () => {
  const { guardedSwarm } = require('../src/swarm-router');
  const { Research } = require('../src/research');
  const fork = require('../src/research-fork');
  const ctx = { swarmFor: guardedSwarm(() => 3, () => ({ available: ['deepseek'], budgetRatio: 0.9 })), maxParallelFor: () => 2 };
  const state = { request: 'run', rounds: [{ conclusion: { options: [{ title: '组乙', what: '增加样本' }] } }] };
  const action = { kind: 'begin', auto: true, n: 2, plan: { title: '组甲', what: '降低温度' } };
  const wanted = Research.prototype._swarm.call(ctx, state, 'forks', { planning: true });
  assert.equal(wanted, 2, 'still bounded by the project cap');
  assert.ok(fork.eligible(state, action, wanted, { kind: 'local' }));
  assert.equal(fork.plans(state, action, wanted).length, 2);
  assert.equal(Research.prototype._swarm.call(ctx, state, 'forks'), 1);
});

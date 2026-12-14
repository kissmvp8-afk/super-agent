'use strict';
const { planAblationMatrix, compareAgainstBaseline, holmBonferroni, benjaminiHochberg } = require('./research-protocol');
const { safeInventoryPath } = require('./project-assets');

function validSeeds(seeds) {
  return Array.isArray(seeds) && seeds.length > 0 && seeds.length <= 5 &&
    seeds.every(Number.isSafeInteger) && new Set(seeds).size === seeds.length;
}

// A failed run, an earlier revision, and an unacknowledged seed cannot represent a variant.
function measuredSeeds(round, key) {
  const result = new Map();
  if (round?.step !== 'decided' || round.critique?.verdict !== 'ok' || round.expertProblems?.length ||
      round.contractIssues?.length || round.data?.controls?.ok === false || round.seedIgnored || !round.run?.ok || round.trace?.commit !== round.change?.commit) return result;
  // a run that trained several seeds itself counts each of them with its own number, not their mean under one seed
  const own = round.data?.seedRuns?.length > 1 ? round.data.seedRuns : [{ seed: round.trace.seed, metrics: round.data?.metrics }];
  for (const t of [...(round.expertTrials || []).filter(t => t.replicated && t.commit === round.trace.commit && t.comparable !== false), ...own]) {
    if (Number.isSafeInteger(t.seed) && Number.isFinite(t.metrics?.[key])) result.set(t.seed, t.metrics[key]);
  }
  return result;
}
function startPlan(state, { baseRound, components = state.roadmap?.components, seeds, evaluationFiles, evaluatorDigest } = {}) {
  if (state.ablation) throw Error('已有结构化消融计划');
  const base = state.rounds.find(r => r.n === baseRound);
  const objective = state.roadmap?.optimization, threshold = state.roadmap?.thresholds?.[0];
  const primaryKey = objective?.key || threshold?.key;
  const direction = objective?.direction || (threshold?.op === '<=' ? 'min' : 'max');
  if (!base || base.imported || base.sharedResult || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(base.change?.commit) ||
      !primaryKey || !(objective ? base.comparison?.result === 'confirmed' : base.passed))
    throw Error('请先完成有代码版本和独立复核的获胜轮次');
  const values = measuredSeeds(base, primaryKey);
  const locked = seeds ?? [...values.keys()].sort((a, b) => a - b);
  if (!validSeeds(locked) || locked.length !== values.size || !locked.every(seed => values.has(seed)))
    throw Error('基线必须已实测全部指定种子，且种子集合完全相同');
  if (!Array.isArray(components) || !components.length || components.length > 12 ||
      components.some(c => typeof c !== 'string' || !c.trim() || c.length > 160) ||
      new Set(components.map(c => c.trim())).size !== components.length) throw Error('请填写 1～12 个不同的消融组件');
  const files = evaluationFiles ?? objective?.evaluationFiles ?? [];
  if (!Array.isArray(files) || files.length > 8 || !files.every(safeInventoryPath)) throw Error('评估文件必须是项目内的相对路径');
  const digest = evaluatorDigest ?? base.comparison?.evaluator ?? null;
  if (files.length && !/^[a-f0-9]{64}$/.test(digest)) throw Error('找不到基线评估文件指纹');
  const variants = planAblationMatrix('Full Method', components).map(({ id, variant, disabled, role }) =>
    ({ id, variant, disabled, role, round: null, status: 'pending', metrics: null, seedValues: [] }));
  Object.assign(variants[0], { round: base.n, status: 'done', metrics: { ...base.data.metrics }, seedValues: locked.map(s => values.get(s)) });
  return state.ablation = { schema: 1, status: 'running', baseRound, baseCommit: base.change.commit,
    evaluationFiles: [...new Set(files)].sort(), evaluatorDigest: digest, seeds: [...locked], primaryKey, direction, variants };
}
function nextVariant(plan) { return plan?.variants.find(v => v.status !== 'done') || null; }
function missingVariants(plan) { return (plan?.variants || []).filter(v => v.status !== 'done'); }
function recordResult(plan, round) {
  const v = plan.variants.find(v => v.id === round.ablationId && v.round === round.n);
  if (!v || round.baseCommit !== plan.baseCommit || round.evaluatorDigest !== plan.evaluatorDigest) return false;
  const measured = measuredSeeds(round, plan.primaryKey);
  if (!plan.seeds.every(seed => measured.has(seed))) return false;
  Object.assign(v, { status: 'done', metrics: { ...round.data.metrics }, seedValues: plan.seeds.map(s => measured.get(s)) });
  if (!nextVariant(plan)) plan.status = 'done';
  return true;
}
function summaryTable(plan) {
  const missing = plan.variants.filter(v => v.status !== 'done').map(v => v.id);
  const baseline = plan.variants[0].status === 'done' ? plan.variants[0].seedValues : [];
  const rows = plan.variants.filter(v => v.status === 'done').map(v => {
    const values = v.seedValues;
    const cmp = v.role === 'full' ? null : compareAgainstBaseline(baseline, values, { lowerIsBetter: plan.direction === 'min', preciseP: true });
    return { id: v.id, variant: v.variant, disabled: v.disabled, nSeeds: values.length,
      mean: values.reduce((sum, n) => sum + n, 0) / values.length,
      deltaFromA0: cmp?.delta ?? (v.role === 'full' ? 0 : null), relPct: cmp?.relPct ?? null,
      ci95: cmp?.ci95 ?? null, pValue: cmp?.pValue ?? null };
  });
  const p = rows.map(row => row.pValue);
  const holm = holmBonferroni(p), fdr = benjaminiHochberg(p);
  return { rows: rows.map((row, i) => ({ ...row, pHolm: holm[i], pFdr: fdr[i],
    significantHolm: !missing.length && holm[i] !== null && holm[i] < 0.05 })), missing };
}
module.exports = { startPlan, nextVariant, recordResult, missingVariants, summaryTable, validSeeds, measuredSeeds };

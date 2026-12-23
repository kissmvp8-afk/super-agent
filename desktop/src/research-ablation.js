'use strict';
// 获胜版本出来以后的一组受控对比（state.ablation）。两种变体共用一套条件（同一个提交分出、同一份评估文件指纹、同样的种子和训练量）：
//   · 消融（role: ablation，A1…）：从完整方法里只去掉一个部件；
//   · 已发表方法（role: external，B1…）：把核心方法换成调研里读过的一篇论文的做法，两边在同样条件下比。
// 达标后由软件自己开（autoOptions，research.js 的 _startStudy），plan.auto 为真：某一个变体做不下去就记成 skipped 和原因，接着做下一个，
// 不停下来问人。用户自己点「启动结构化消融」开的那种照旧，卡住会停下来问。
const { planAblationMatrix, compareAgainstBaseline, holmBonferroni, benjaminiHochberg } = require('./research-protocol');
const { safeInventoryPath } = require('./project-assets');
const { sourceKey } = require('./source-link');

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
const AUTO_COMPONENTS = 4, MAX_COMPARATORS = 2;
// 调研里读过、能同场比的已发表方法：名字、论文链接、怎么实现。
function comparatorsOf(list) {
  const clean = (v, n) => (typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, n) : '');
  const out = [];
  for (const c of Array.isArray(list) ? list : []) {
    const name = clean(c?.name, 60), link = clean(c?.link, 400), how = clean(c?.how, 400);
    if (!name || !/^https?:\/\/\S+$/i.test(link) || out.some(x => x.name === name || sameWork(x.link, link))) continue;
    out.push({ name, link, ...(how ? { how } : {}) });
  }
  return out.slice(0, MAX_COMPARATORS);
}
// 同一篇论文的不同写法（arXiv 的 abs/pdf、版本号）算一篇
const sameWork = (a, b) => sourceKey(a) === sourceKey(b);
// 只留真的在调研资料里出现过的论文：AI 凭记忆写的链接不进对比
function knownOnly(list, papers) {
  return comparatorsOf(list).filter(c => (papers || []).some(p => sameWork(p.link, c.link)));
}
// 达标以后软件自己接着做的那一组：有部件可去、或有已发表方法可比，才有得做。返回 null 就直接交付。
function autoOptions(state, base) {
  const rm = state.roadmap;
  if (!rm || state.ablation || state.study || state.forkOf || state.protocol || state.jointBase || rm.collection === 'manual') return null;
  if (!base || base.imported || base.sharedResult || !base.change?.commit) return null;
  // 第 0 轮就达标时还没有加进任何部件，没有东西可去
  const components = base.n > 0 ? (rm.components || []).slice(0, AUTO_COMPONENTS) : [];
  const comparators = comparatorsOf(rm.comparators);
  if (!components.length && !comparators.length) return null;
  const seeds = measuredSeeds(base, rm.optimization?.key || rm.thresholds?.[0]?.key).size;
  if (!seeds) return null;
  return { baseRound: base.n, components, comparators, runs: (components.length + comparators.length) * seeds, seeds };
}

function startPlan(state, { baseRound, components = state.roadmap?.components, comparators = [], auto = false, seeds, evaluationFiles, evaluatorDigest } = {}) {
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
  const external = comparatorsOf(comparators);
  if (!Array.isArray(components) || (!components.length && !external.length) || components.length > 12 ||
      components.some(c => typeof c !== 'string' || !c.trim() || c.length > 160) ||
      new Set(components.map(c => c.trim())).size !== components.length) throw Error('请填写 1～12 个不同的消融组件');
  const files = evaluationFiles ?? objective?.evaluationFiles ?? [];
  if (!Array.isArray(files) || files.length > 8 || !files.every(safeInventoryPath)) throw Error('评估文件必须是项目内的相对路径');
  const digest = evaluatorDigest ?? base.comparison?.evaluator ?? null;
  if (files.length && !/^[a-f0-9]{64}$/.test(digest)) throw Error('找不到基线评估文件指纹');
  const blank = { round: null, status: 'pending', metrics: null, seedValues: [] };
  const variants = planAblationMatrix('Full Method', components).map(({ id, variant, disabled, role }) => ({ id, variant, disabled, role, ...blank, seedValues: [] }));
  // 已发表方法排在完整方法后面先跑：审稿人最先问的就是它
  variants.splice(1, 0, ...external.map((c, i) => ({ id: 'B' + (i + 1), variant: c.name, disabled: [], role: 'external', link: c.link, ...(c.how ? { how: c.how } : {}), ...blank, seedValues: [] })));
  Object.assign(variants[0], { round: base.n, status: 'done', metrics: { ...base.data.metrics }, seedValues: locked.map(s => values.get(s)) });
  return state.ablation = { schema: 1, ...(auto ? { auto: true } : {}), status: 'running', baseRound, baseCommit: base.change.commit,
    evaluationFiles: [...new Set(files)].sort(), evaluatorDigest: digest, seeds: [...locked], primaryKey, direction, variants };
}
const settled = v => v.status === 'done' || v.status === 'skipped';
function nextVariant(plan) { return plan?.variants.find(v => !settled(v)) || null; }
function missingVariants(plan) { return (plan?.variants || []).filter(v => !settled(v)); }
// 这一个变体做不下去：记下原因，不拦后面的
function skipVariant(plan, round, reason) {
  const v = plan?.variants.find(v => v.id === round?.ablationId && v.round === round.n);
  if (!v || settled(v)) return false;
  Object.assign(v, { status: 'skipped', reason: String(reason || '没有跑出可用的结果').replace(/\s+/g, ' ').trim().slice(0, 200) });
  if (!nextVariant(plan)) plan.status = 'done';
  return true;
}
// 交给改代码那一步的说明
function roundPlan(variant) {
  if (variant.role === 'external') return { title: variant.id + ' 对比「' + variant.variant + '」',
    what: '和已发表的方法「' + variant.variant + '」（' + variant.link + '）同场比。从完整方法 A0 的代码出发，把我们自己的核心方法换成这篇论文的做法'
      + (variant.how ? '：' + variant.how : '') + '。用论文推荐的设置，照它的本意完整实现，不能为了让我们的方法好看而简化或削弱它；数据、训练量、评估脚本与种子和 A0 完全相同，不额外调参。'
      + '和原论文做法不一样的地方要在汇报里逐条写明。无论结果好坏均记录。' };
  return { title: variant.id + ' ' + variant.variant, what: '从完整方法 A0 仅移除「' + variant.disabled[0] +
    '」。保持其余组件、训练量、评估脚本与种子不变，无论结果好坏均记录。' };
}
// 一行在表和事实里叫什么
const rowName = row => (row.external || row.role === 'external' ? '已发表方法「' + row.variant + '」' : row.variant);
const rowScope = row => row.id + (row.external || row.role === 'external' ? ' 对比' : ' 消融');
// 这一组测到了什么，变了才算新结果（论文据此决定要不要把结果一章重写一遍）。除完整方法外一个都没测到时是 null
function resultKey(plan) {
  const done = (plan?.variants || []).filter(v => v.status === 'done');
  if (!done.some(v => v.role !== 'full')) return null;
  return require('node:crypto').createHash('sha256').update(JSON.stringify([plan.baseCommit, plan.primaryKey, plan.status, done.map(v => [v.id, v.round, v.seedValues])])).digest('hex').slice(0, 16);
}
const published = plan => (plan?.variants || []).filter(v => v.role === 'external');
const ablated = plan => (plan?.variants || []).filter(v => v.role !== 'external' && v.role !== 'full');
// 这一组在说什么，界面和论文里共用
function planTitle(plan) {
  const has = [published(plan).length ? '和已发表方法同场比' : '', ablated(plan).length ? '逐块去掉看效果（消融）' : ''].filter(Boolean);
  return has.join(' · ') || '结构化消融';
}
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
  const missing = plan.variants.filter(v => v.status !== 'done' && v.status !== 'skipped').map(v => v.id);   // 这个函数会原样抄进独立核对脚本，不引用别的函数
  const skipped = plan.variants.filter(v => v.status === 'skipped').map(v => ({ id: v.id, variant: v.variant, reason: v.reason }));
  const baseline = plan.variants[0].status === 'done' ? plan.variants[0].seedValues : [];
  const rows = plan.variants.filter(v => v.status === 'done').map(v => {
    const values = v.seedValues;
    const cmp = v.role === 'full' ? null : compareAgainstBaseline(baseline, values, { lowerIsBetter: plan.direction === 'min', preciseP: true });
    return { id: v.id, variant: v.variant, disabled: v.disabled, ...(v.role === 'external' ? { external: true, link: v.link } : {}), nSeeds: values.length,
      mean: values.reduce((sum, n) => sum + n, 0) / values.length,
      deltaFromA0: cmp?.delta ?? (v.role === 'full' ? 0 : null), relPct: cmp?.relPct ?? null,
      ci95: cmp?.ci95 ?? null, pValue: cmp?.pValue ?? null };
  });
  const p = rows.map(row => row.pValue);
  const holm = holmBonferroni(p), fdr = benjaminiHochberg(p);
  return { rows: rows.map((row, i) => ({ ...row, pHolm: holm[i], pFdr: fdr[i],
    significantHolm: !missing.length && holm[i] !== null && holm[i] < 0.05 })), missing, ...(skipped.length ? { skipped } : {}) };
}
module.exports = { AUTO_COMPONENTS, MAX_COMPARATORS, comparatorsOf, knownOnly, sameWork, autoOptions, skipVariant, roundPlan, planTitle, rowName, rowScope, resultKey, published, ablated, startPlan, nextVariant, recordResult, missingVariants, summaryTable, validSeeds, measuredSeeds };

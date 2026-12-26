'use strict';
const cloud = require('./cloud-drivers');
// 多种子同时复现（只在这条需求用了 /swarm N 时，slash-commands.js / swarm.js）：一个方案达标后还要换几个随机种子再跑几遍（targetSeeds / 比较模式的 requiredSeeds）。原来一遍跑完、分析复核完
// 才跑下一遍；现在剩下的种子在同一份代码版本上各开一个独立训练目录，能同时跑几个就同时跑几个，全部跑完后合成一份
// 「一次跑了几个种子」的结果（data.seedRuns，machine.js readMetrics 认的同一种格式），只做一次分析和复核。
// 哪里不合适就不走这里（租的训练机要算钱、实验协议要逐条观测、消融、接着旧权重跑、短程初筛），照旧一遍一遍跑；
// 同时跑有一个种子失败，这一轮剩下的种子也改回一遍一遍跑（那条路有自动修复）。
const os = require('node:os');
const { validateMetricsContract, formatContractProblems } = require('./research-preflight');
const { splitSummary } = require('./research-method');
const { cpuSlots, MAX_CPU_SLOTS } = require('./training-slots');

const MAX_LOCAL = MAX_CPU_SLOTS;

// Whether the seeds still to run for this round can go side by side: asked for with /swarm (n >= 2), and nothing that needs one run at a time.
function eligible(state, r, machine, n) {
  return Boolean(Number.isInteger(n) && n >= 2 && machine && !machine.paid && !cloud.managed(machine) && Array.isArray(r.batchSeeds) && r.batchSeeds.length >= 2
    && !r.noBatch && !r.ablationId && !state.protocol && !state.ablation && !state.jointBase && !state.cycleResume && !state.resume
    && !(r.comparison && state.roadmap.optimization?.pilotBudget && !r.comparison.pilot) && r.change?.commit);
}

// How many seeds run at once: what /swarm asked for, as far as the machine allows. A cluster queues them itself. A machine split into
// training slots runs one per free slot (the slot ledger decides, research.js _runBatch). This computer without slots: half its cores.
// Another single machine (one card): one at a time — still one analysis for all the seeds instead of one per seed.
function capacity(machine, slots = 1, n = 2, cpus = os.cpus().length) {
  const room = machine.platform === 'slurm' ? n : slots > 1 ? slots
    : machine.kind === 'local' && machine.assigned?.gpu == null ? cpuSlots(cpus) : 1;
  return Math.max(1, Math.min(n, room));
}

// Each parallel worker is responsible for exactly its assigned seed. Never use the
// assignment itself as evidence, or average away a failed control or a wrong budget.
function merge(results, contract = {}, reject = null) {
  if (!results.length) throw new Error('没有跑完的种子');
  const accepted = [], acceptedSeeds = [], seedRuns = [];
  for (const item of results) {
    const { seed, data } = item;
    const row = data.seedRuns?.length ? data.seedRuns.find(x => x.seed === seed) : data;
    const { issues } = validateMetricsContract({ ...data, metrics: row?.metrics },
      { ...contract, expectedSeed: seed });
    if (issues.length) {
      if (!reject) throw new Error(formatContractProblems(issues));
      reject(item, issues);
      continue;
    }
    if (seedRuns.some(x => x.seed === seed)) throw new Error('重复的并行种子 ' + seed);
    accepted.push(data);
    acceptedSeeds.push(row.seed);
    seedRuns.push({ seed: row.seed, metrics: { ...row.metrics } });
  }
  if (!accepted.length) return null;
  const firstSeed = seedRuns[0].seed;
  seedRuns.sort((a, b) => a.seed - b.seed);
  const metrics = {};
  for (const k of new Set(seedRuns.flatMap(x => Object.keys(x.metrics)))) {
    const values = seedRuns.map(x => x.metrics[k]).filter(Number.isFinite);
    if (values.length === seedRuns.length) metrics[k] = values.reduce((a, b) => a + b, 0) / values.length;
  }
  const first = accepted[0];
  const controls = accepted.flatMap(d => d.controls || []);
  const splits = splitSummary(accepted.map(d => d.splits));
  const keep = ['curves', 'curveTimes', 'settings', 'labels', 'precision', 'mode', 'checkpoint', 'config', 'figures'];
  // each seed's own training curves, and their mean as the curve (2026-12-23: the paper's curve figure draws the mean and a 95% band;
  // only the first seed's curves used to be kept)
  const seedCurves = require('./curve-seeds'), curveSeeds = {}, curves = { ...(first.curves || {}) };
  accepted.forEach((d, i) => {
    for (const [k, pts] of Object.entries(d.curves || {})) {
      const c = seedCurves.clean(pts);
      if (c.length && Object.keys(curveSeeds[k] ??= {}).length < seedCurves.MAX_SEEDS) curveSeeds[k][acceptedSeeds[i]] = c;
    }
  });
  for (const k of Object.keys(curveSeeds)) {
    if (Object.keys(curveSeeds[k]).length < 2) delete curveSeeds[k];
    else curves[k] = seedCurves.meanCurve(curveSeeds[k]);
  }
  return { ...Object.fromEntries(keep.filter(k => first[k] !== undefined).map(k => [k, first[k]])), curves,
    ...(Object.keys(curveSeeds).length ? { curveSeeds } : {}),
    ...(controls.length ? { controls } : {}), ...(splits ? { splits } : {}),
    metrics, seed: firstSeed, ...(seedRuns.length > 1 ? { seedRuns } : {}) };
}

// The seeds this round still needs, after the run just measured.
function remaining(candidates, used, need) {
  return candidates.filter(seed => !used.has(seed)).slice(0, Math.max(0, need));
}

module.exports = { eligible, capacity, merge, remaining, MAX_LOCAL };

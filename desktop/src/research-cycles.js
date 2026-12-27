'use strict';

// The first confirmed threshold is the primary metric. Improvement and distance are fractions of its target.
const registry = require('./protocol-registry');
const defaults = { rounds: 3, improvement: 0.02, far: 1 };
function settings(input = {}) {
  const out = { ...defaults, ...input };
  if (!Number.isInteger(out.rounds) || out.rounds < 2 || out.rounds > 3 ||
      !Number.isFinite(out.improvement) || out.improvement <= 0 || out.improvement > 1 ||
      !Number.isFinite(out.far) || out.far <= 0 || out.far > 100) throw Error('请设连续 2～3 轮、明显改善比例（大于 0，最多 1）和差距比例（大于 0，最多 100）');
  return { rounds: out.rounds, improvement: out.improvement, far: out.far };
}
const cycleOf = r => r.imported ? 0 : r.cycle || 1;
function rejected(r) { return r.critique?.verdict === 'changes'; }
function completed(r) {
  return !r.basisChanged && !rejected(r) && r.step === 'decided' && (r.imported || r.run?.ok === true || Boolean(r.record));
}
function measured(r) {
  return completed(r) && Object.values(r.data?.metrics || {}).some(Number.isFinite);
}
// Only compare complete measurements of the same frozen population. Partial measurements remain in the individual round.
function comparable(r, protocol) {
  if (!measured(r) || r.seedOnly) return false;   // a re-run with other seeds is not a candidate for 最好
  return !protocol || covered(r, protocol);
}
// Every planned case of the confirmed protocol measured (passed or below), read from the per-case list alone: a run that only
// returned trials is complete even without a summary number.
function covered(r, protocol) {
  const batch = r.coverage;
  if (!batch || batch.protocol !== protocol.id) return false;
  // Older records may only have a protocol ID. They cannot prove complete coverage.
  const cases = registry.get(protocol.type)?.expected?.(protocol) || [];
  const planned = cases.length;
  if (!(planned > 0 && batch.planned === planned && batch.rows?.length === planned &&
      batch.counts?.passed + batch.counts?.below === planned)) return false;
  const key = row => JSON.stringify([row.checkpoint, row.initial, row.mode]);
  const measuredKeys = new Set(batch.rows.filter(row => row.chosen && ['passed', 'below'].includes(row.status)).map(key));
  return cases.every(row => measuredKeys.has(key(row)));
}
const distance = (t, value) => Math.max(0, t.op === '<=' ? value - t.target : t.target - value);
function winner(rounds, thresholds, protocol, state, cohort) {
  if (state?.roadmap?.optimization) {
    const win = require('./research-comparison').ranking(state, rounds, cohort);
    if (!win) return null;
    const metrics = win.round.data.metrics;
    return { round: win.round.n, metrics, mean: win.mean, gap: Object.fromEntries(thresholds.map(t => [t.key, distance(t, metrics[t.key])])) };
  }
  let top = null, topPassed = -1, topMiss = Infinity;
  for (const r of rounds.filter(r => comparable(r, protocol))) {
    const metrics = r.data.metrics;
    if (!thresholds.length || !thresholds.every(t => Number.isFinite(metrics[t.key]))) continue;
    const gap = Object.fromEntries(thresholds.map(t => [t.key, distance(t, metrics[t.key])]));
    const passed = thresholds.filter(t => gap[t.key] === 0).length;
    const miss = thresholds.reduce((sum, t) => sum + gap[t.key] / (Math.abs(t.target) || 1), 0);
    if (passed > topPassed || (passed === topPassed && miss < topMiss)) {
      top = { round: r.n, metrics, gap };
      topPassed = passed;
      topMiss = miss;
    }
  }
  return top;
}
function cycles(state) {
  const groups = new Map();
  for (const n of [ ...(state.rounds.some(r => r.imported) ? [0] : []), 1, ...(state.cycleStarts || []).map(c => c.n)]) {
    groups.set(n, []);
  }
  for (const r of state.rounds) (groups.get(cycleOf(r)) || []).push(r);
  const thresholds = state.roadmap?.thresholds || state.resume?.thresholds || [];
  const currentCycle = state.cycleStarts?.at(-1)?.n || 1;
  return [...groups].map(([n, rounds]) => ({
    n, rounds: rounds.map(r => r.n), best: winner(rounds, thresholds, state.protocol, state, n === currentCycle ? undefined : rounds.findLast(r => r.comparison)?.comparison.scope), reason: '', pivot: null,
    ...(state.cycleStarts || []).find(c => c.n === n),
  }));
}
function sameGroup(rounds, count, protocol) {
  if (!completed(rounds.at(-1))) return null;
  const streaks = new Map();
  for (const r of rounds) {
    const next = new Map();
    for (const row of (completed(r) && r.coverage?.protocol === protocol?.id && r.coverage?.rows) || []) {
      if (row.status !== 'below') continue;
      const key = JSON.stringify([r.coverage.protocol, row.checkpoint, row.mode, row.initial]);
      let streak = streaks.get(key) || 0;
      // manifest() already deduplicates callbacks and excludes conflicting measurements.
      for (const attempt of row.history?.length ? row.history : [row]) streak = attempt.status === 'below' ? streak + 1 : 0;
      next.set(key, streak);
      if (r === rounds.at(-1) && streak >= count) return { rule: 'same-group', key, words: '实验清单里的 ' +
          [row.checkpoint, row.mode, row.initial].filter(v => v != null).join(' / ') + ' 连续 ' + streak + ' 次实测没达标' };
    }
    streaks.clear();
    for (const [key, count] of next) streaks.set(key, count);
  }
  return null;
}
function signal(state) {
  const { rounds: count, improvement, far } = settings(state.pivotSettings);
  const current = state.rounds.at(-1);
  if (!current || current.imported || current.passed || current.step === 'stuck') return null;
  // 新资料跟进发现可能被抢先（research-horizon 的 scooped）：这一轮结束后请规划会审要不要换方向
  if (state.scoop && !state.scoop.handled && completed(current) && (!state.scoop.round || state.scoop.round <= current.n))
    return { rule: 'scooped', key: state.scoop.id, words: '跟进新资料时发现可能抢先的工作「' + state.scoop.title + '」：' + state.scoop.reason };
  const rounds = state.rounds.filter(r => cycleOf(r) === cycleOf(current));
  // A completed assessment (including a rerun required by an expert) has a stable training attempt id.
  const audits = rounds.flatMap(r => r.mustAssessments || []).slice(-count);
  if (audits.length === count && current.mustAssessments?.at(-1) === audits.at(-1)) {
    const repeated = audits[0].items.find(item => audits.every(a => a.items.includes(item)));
    if (repeated) return { rule: 'same-must', key: repeated, words: '连续 ' + count + ' 次实测都没通过专家的必须项「' + repeated + '」' };
  }
  if (!completed(current)) return null;
  const grouped = sameGroup(rounds, count, state.protocol);
  if (grouped) return grouped;
  const complete = r => comparable(r, state.protocol);
  if (!complete(current)) return null;
  const thresholds = Array.isArray(state.roadmap?.thresholds) ? state.roadmap.thresholds : [];
  const recent = rounds.slice(-count);
  for (const t of thresholds) {
    if (!t || !Number.isFinite(current.data.metrics[t.key])) continue;
    const values = recent.map(r => complete(r) ? r.data.metrics[t.key] : null);
    const scale = Math.abs(t.target) || Math.abs(values[0]) || 1;
    if (distance(t, current.data.metrics[t.key]) > 0 && recent.length === count && values.every(Number.isFinite)) {
      const gain = t.op === '<=' ? values[0] - Math.min(...values) : Math.max(...values) - values[0];
      if (gain < improvement * scale) return { rule: 'plateau', key: t.key, words: '连续 ' + count + ' 轮' + (t.label || t.key) + '没有明显改善，最近实测 ' + values.at(-1) + (t.unit || '') };
    }
    const recorded = rounds.filter(complete).map(r => r.data.metrics[t.key]).filter(Number.isFinite);
    const gap = Math.min(...recorded.map(v => distance(t, v)));
    if (t.target !== 0 && gap > Math.abs(t.target) * far) return { rule: 'far', key: t.key,
      words: '最好一次的' + (t.label || t.key) + '离门槛还差 ' + Number(gap.toPrecision(4)) + (t.unit || '') };
  }
  return null;
}
module.exports = { settings, cycles, signal, winner, rejected, comparable, covered };

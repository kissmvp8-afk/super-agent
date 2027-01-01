'use strict';

const { valueOf } = require('../research-fork');

const validDirection = direction => direction === 'max' || direction === 'min';

// Normalize all axes to larger-is-better. Equal vectors never dominate one another.
function dominates(a, b) {
  return a.every((v, i) => v >= b[i]) && a.some((v, i) => v > b[i]);
}

// Accept a single { key, direction }, an array, or { objectives, thresholds }.
// A roadmap's scalar optimization and its independent { key, op, target } gates also work.
// Keep failed rows for diagnostics, outside both sides of the dominance comparison.
function paretoRank(candidates, objectives) {
  const spec = objectives?.objectives ?? objectives?.optimization ?? objectives;
  const axes = Array.isArray(spec) ? spec : [spec];
  const thresholds = objectives?.thresholds ?? [];
  if (!axes.length || !axes.every(o => o?.key && validDirection(o.direction)))
    throw new TypeError('每个优化指标都需要 key 和 min/max 方向');
  if (!Array.isArray(thresholds) || !thresholds.every(t => t?.key && ['<=', '>='].includes(t.op) && Number.isFinite(t.target)))
    throw new TypeError('每条门槛都需要 key、<= 或 >= 和有限的 target');

  const rows = candidates.map((candidate, index) => {
    // As in research-fork, a judged value (e.g. a per-seed aggregate) takes precedence.
    const data = { verdict: candidate.verdict, metrics: candidate.metrics ?? candidate.data?.metrics };
    const values = axes.map(({ key }) => valueOf(data, key));
    const eligible = values.every(Number.isFinite) && thresholds.every(({ key, op, target }) => {
      const v = valueOf(data, key);
      return Number.isFinite(v) && (op === '<=' ? v <= target : v >= target);
    });
    const scores = values.map((v, i) => axes[i].direction === 'min' ? -v : v);
    return { candidate, id: candidate.id ?? candidate.n ?? index, eligible, scores };
  });
  const eligibleRows = rows.filter(row => row.eligible);
  for (const row of rows) {
    row.dominatedBy = row.eligible ? eligibleRows.filter(other => dominates(other.scores, row.scores)).map(other => other.id) : [];
    row.paretoFront = row.eligible && !row.dominatedBy.length;
  }
  // Stable ordering for ties and trade-offs. Only a scalar objective imposes a total order.
  rows.sort((a, b) => b.eligible - a.eligible || b.paretoFront - a.paretoFront ||
    (a.eligible && axes.length === 1 ? b.scores[0] - a.scores[0] : 0));
  return rows.map(({ candidate, eligible, paretoFront, dominatedBy }) => ({ ...candidate, eligible, paretoFront, dominatedBy }));
}

// In arrival order. Count bad checkpoints once even if both readings failed.
// Only a current run of at least two consecutive loss increases can signal divergence.
function diagnoseCurve(points, { direction = 'max', minPoints = 4, patience = 3, nanLimit = 1, divergenceRatio = 2.0 } = {}) {
  if (!validDirection(direction) || ![minPoints, patience, nanLimit].every(n => Number.isInteger(n) && n > 0) ||
      !Number.isFinite(divergenceRatio) || divergenceRatio <= 1)
    throw new RangeError('曲线方向需为 min/max，检查点数量需为正整数，发散倍数需大于 1');

  let bestPoint = null, bad = 0, stale = 0;
  let previousLoss, startLoss, rises = 0;
  for (const point of points) {
    const { value, loss } = point;
    if (!Number.isFinite(value) || (loss !== undefined && !Number.isFinite(loss))) {
      bad++;
      stale = rises = 0;
      previousLoss = undefined;
      continue;
    }
    if (!bestPoint || (direction === 'min' ? value < bestPoint.value : value > bestPoint.value)) {
      bestPoint = point;
      stale = 0;
    } else stale++;

    if (loss > previousLoss) {
      if (!rises) startLoss = previousLoss;
      rises++;
    } else rises = 0;
    previousLoss = loss;
  }
  const result = (signal, reason) => ({ signal, reason, bestPoint, lastPoint: points.at(-1) ?? null });
  if (bad >= nanLimit) return result('suggest_stop', 'nan_or_inf');
  if (points.length - bad >= minPoints) {
    if (rises >= 2 && startLoss >= 0 && previousLoss >= startLoss * divergenceRatio) return result('suggest_stop', 'diverging');
    if (stale >= patience) return result('warn_plateau', 'plateau');
  }
  return result('continue', 'healthy');
}

module.exports = { paretoRank, diagnoseCurve };

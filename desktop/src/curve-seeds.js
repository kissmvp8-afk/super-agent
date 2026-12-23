'use strict';
// Training curves written once per random seed (2026-12-23, paper figures: a training-curve figure needs the seed mean and a 95%
// band, and the evaluation script used to hand over one curve per group). The metrics file may give a curve as
// {"0": [[step, value], ...], "1": [...]} (one list per seed), or each per-seed row may carry its own "curves"; several seeds run
// side by side are merged the same way (research-seed-batch.js). The round keeps each seed's curve under curveSeeds and, under
// curves, their mean, so everything that draws or summarises one line per name still works.
const MAX_SEEDS = 20, MAX_POINTS = 120;

// Points as [x, y] with finite numbers, sorted by x, thinned evenly to at most `max` (first and last kept).
function clean(points, max = MAX_POINTS) {
  const ps = (Array.isArray(points) ? points : []).filter((p) => Array.isArray(p) && Number.isFinite(p[0]) && Number.isFinite(p[1]))
    .map(([x, y]) => [x, y]).sort((a, b) => a[0] - b[0]);
  if (ps.length <= max) return ps;
  return Array.from({ length: max }, (_, i) => ps[Math.round((i * (ps.length - 1)) / (max - 1))]);
}

// The seeds' values at each x of the seed with most points (the others interpolated inside their own range). Seeds rarely log the
// same first and last step: those ends are left out, or the mean would jump where a seed joins or stops. When a seed stopped much
// earlier (under 80% of the points shared by all), everything is kept and the caller sees fewer values there.
function align(bySeed) {
  const lines = Object.values(bySeed || {}).map((ps) => clean(ps, Infinity)).filter((ps) => ps.length);
  if (!lines.length) return [];
  const grid = [...lines].sort((a, b) => b.length - a.length)[0].map((p) => p[0]);
  const at = (ps, x) => {
    if (x < ps[0][0] || x > ps.at(-1)[0]) return null;
    for (let i = 0; i < ps.length; i++) if (x <= ps[i][0]) {
      if (!i || ps[i][0] === x) return ps[i][1];
      const [x0, y0] = ps[i - 1], [x1, y1] = ps[i];
      return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
    }
    return null;
  };
  const all = grid.map((x) => [x, lines.map((ps) => at(ps, x)).filter(Number.isFinite)]).filter(([, vals]) => vals.length);
  const shared = all.filter(([, vals]) => vals.length === lines.length);
  return shared.length >= 2 && shared.length >= all.length * 0.8 ? shared : all;
}

// The mean curve over the seeds.
function meanCurve(bySeed) {
  return align(bySeed).map(([x, vals]) => [x, vals.reduce((a, b) => a + b, 0) / vals.length]);
}

// {seed: points} from what a metrics file wrote for one curve name; null unless it is a per-seed object with two seeds or more.
function perSeed(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const out = {};
  for (const [k, ps] of Object.entries(value)) {
    const seed = Number(String(k).replace(/^seed[_-]?/i, ''));
    if (!Number.isSafeInteger(seed) || Object.keys(out).length >= MAX_SEEDS) continue;
    const c = clean(ps);
    if (c.length) out[seed] = c;
  }
  return Object.keys(out).length >= 2 ? out : null;
}

// The one list inside {"0": [[step, value, time?], ...]}: a script that writes curves per seed but trained a single one. Handed back
// as written, so it is read like any plain curve (its timestamps included); null for anything else.
function onlySeed(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const lists = Object.entries(value).filter(([k, ps]) => /^(seed[_-]?)?\d+$/i.test(k) && clean(ps).length);
  return lists.length === 1 ? lists[0][1] : null;
}

module.exports = { onlySeed, clean, align, meanCurve, perSeed, MAX_SEEDS, MAX_POINTS };

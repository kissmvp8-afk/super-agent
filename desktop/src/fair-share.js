'use strict';
// 按剩余额度轮流分 (2026-12-23, the user: 「将任务均分给他们，避免额度烧得飞快」): among the AIs that are good enough for a kind of work, the
// next piece goes to the one with more quota left and less done lately. Every floor asks here (research-roles.js, floor-actions.js who,
// the outline's modules in main.js). What the person chose themselves never comes here, and who writes and who checks stay two AIs.
const providers = require('./providers');
const costs = require('./costs');

const WINDOW = 24 * 3600 * 1000;   // how far back 「最近干了多少」 looks
const MARGIN = 1.25;   // the usual AI for the work keeps it unless another is clearly freer: no hopping for a hair's difference
const EVEN = 0.5;      // how much even hands weigh against quota: with equal quota, one that did everything halves against one that did nothing
const UNKNOWN = 60;    // quota that could not be read counts as this many percent, or as the middle of the ones that could
const ENOUGH = 3;      // the first three of the public ranking are close to each other; further down the work gets worse

// The AIs that can take this role as well as the usual one: a subscription (never the person's money without asking), with a strong model.
function suited(role, available) {
  const have = new Set((available || []).map(providers.canonical));
  return (providers.RANKING[role] || providers.RANKING.plan)
    .filter(id => providers.hasHardModel(id) && costs.billingOf(id) !== 'metered').slice(0, ENOUGH).filter(id => have.has(id));
}

// {provider: what its runs of the last day cost, in the app's price units}; a run still going counts as an average one.
function workOf(runs, { now = Date.now(), inFlight = () => 0 } = {}) {
  const out = {};
  let total = 0, n = 0;
  for (const r of runs || []) {
    if (!r || r.at < now - WINDOW || !(r.ms > 0)) continue;
    const id = providers.canonical(r.provider), cost = costs.rateOf(id, r.model) * r.ms / 60000;
    out[id] = (out[id] || 0) + cost; total += cost; n += 1;
  }
  const usual = n ? total / n : 1;
  for (const id of providers.PROVIDERS.map(p => p.id)) {
    const going = inFlight(id);
    if (going > 0) out[id] = (out[id] || 0) + going * usual;
  }
  return out;
}

// Which of these AIs takes the next piece; usual: who it would go to otherwise. Returns a provider id (usual when nothing speaks against it).
function next(usual, ids, { quotas = {}, work = {} } = {}) {
  const pool = [...new Set([usual, ...ids].filter(Boolean).map(providers.canonical))];
  if (pool.length < 2) return usual;
  const left = id => (Number.isFinite(quotas?.[id]?.left) ? quotas[id].left : null);
  const known = pool.map(left).filter(x => x !== null).sort((a, b) => a - b);
  const middle = known.length ? known[Math.floor(known.length / 2)] : UNKNOWN;
  const total = pool.reduce((sum, id) => sum + (work[id] || 0), 0);
  const room = id => (left(id) ?? middle) / 100 / (EVEN + (total > 0 ? (work[id] || 0) / total : 0));
  const best = pool.reduce((a, b) => (room(b) > room(a) ? b : a));
  return room(best) > room(providers.canonical(usual)) * MARGIN ? best : usual;
}

// The modules of a new outline: who writes and who checks each one, shared out one after another as if each were already done.
// scores: costs.recommend's rows; free(i, role): whether this module's role may be shared out at all (not fixed, no record or habit
// speaking); choices: the {provider, model} on offer; tiers: the writing model of each AI per difficulty. Returns the moves made.
function modules(list, scores, { free, choices, tiers = {}, quotas = {}, work = {}, available = [] }) {
  const load = { ...work }, moves = [];
  const day = Object.values(work).reduce((a, b) => a + b, 0);
  const weight = { light: 1, normal: 2, hard: 4 };
  const step = Math.max(1, day / 20);
  list.forEach((module, i) => {
    const sc = scores[i];
    for (const role of ['write', 'review']) {
      const current = sc?.[role] || module.dispatch?.[role];
      if (!current) continue;
      let job = current;
      if (sc && free(i, role)) {
        const other = (sc[role === 'write' ? 'review' : 'write'] || module.dispatch?.[role === 'write' ? 'review' : 'write'])?.provider;
        const kind = role === 'write' && sc.kind === 'ui' ? 'ui' : role;
        const fit = suited(kind, available).filter(id => id !== other);
        const to = fit.includes(current.provider) ? next(current.provider, fit, { quotas, work: load }) : current.provider;
        if (to !== current.provider) {
          const offered = choices.filter(c => c.provider === to);
          const tiered = role === 'write' ? tiers[to]?.[sc.difficulty] : undefined;
          const tier = costs.tierOf(current.provider, current.model);
          const near = offered.filter(c => tiered === undefined || (c.model ?? null) === (tiered ?? null))
            .sort((a, b) => Math.abs(costs.tierOf(to, a.model) - tier) - Math.abs(costs.tierOf(to, b.model) - tier))[0];
          if (near) {
            job = { provider: to, model: near.model ?? null };
            sc[role] = job;
            moves.push({ role, folder: module.folder, from: current, to: job, why: 'share', was: { n: 0, good: 0 }, now: { n: 0, good: 0 } });
          }
        }
      }
      const id = providers.canonical(job.provider);
      load[id] = (load[id] || 0) + step * (weight[sc?.difficulty] || 2);
    }
  });
  return moves;
}

module.exports = { suited, workOf, next, modules, MARGIN };

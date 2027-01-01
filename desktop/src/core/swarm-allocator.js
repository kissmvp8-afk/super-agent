'use strict';

const { canonical, modelAllowed, MODELS, LEVELS, effortForTask, hasHardModel } = require('../providers');
const { classifyResearchTask } = require('../swarm-router');
const { blindReviewer } = require('../provider-relay');
const fairShare = require('../fair-share');

// The caller supplies the authorized pool. An explicit list (strongest first) or
// { hard, normal, light } restricts the models for BOTH writing and checking.
function providerOf(entry) {
  const provider = typeof entry === 'string' ? entry : entry.id;
  if (typeof provider !== 'string' || !provider) throw new TypeError('厂商需要有效的 id');
  const id = canonical(provider);
  const custom = entry.models != null;
  const models = entry.models ?? MODELS[id] ?? {};
  const list = Array.isArray(models) ? models : [models.hard, models.normal, models.light];
  const allowed = list.filter(m => typeof m === 'string' && m && modelAllowed(id, m));
  const tiers = Array.isArray(models) ? MODELS[id] ?? {} : models;
  const strong = custom ? allowed.includes(tiers.hard) || (Array.isArray(models) && !tiers.hard) : hasHardModel(id);
  function modelFor(level) {
    if (allowed.includes(tiers[level])) return tiers[level];
    if (level === 'light') return allowed.at(-1) ?? null;
    return allowed[0] ?? null;
  }
  return { provider, id, custom, allowed, strong, modelFor };
}

// A legacy alias must not override an exhausted or blocked canonical account.
function quotasOf(state) {
  const quotas = Object.create(null);
  for (const [key, q] of Object.entries(state)) {
    if (!q) continue;
    const id = canonical(key);
    const blocked = q.coolingDown || q.cooldown || q.restricted || q.rateLimited || q.exhausted;
    const left = blocked ? 0 : Number.isFinite(q.remainingRatio) ? q.remainingRatio * 100 : q.left;
    if (Number.isFinite(left) && left < (quotas[id]?.left ?? Infinity)) quotas[id] = { left };
  }
  return quotas;
}

// Rotate before comparing quota, so even a large balance cannot monopolize a batch.
// The stable input order breaks ties. Counts belong to this call only.
function pick(pool, counts, quotas, preferStrong = false) {
  if (!pool.length) return null;
  const least = Math.min(...pool.map(p => counts.get(p.id) || 0));
  let free = pool.filter(p => (counts.get(p.id) || 0) === least);
  if (preferStrong && free.some(p => p.strong)) free = free.filter(p => p.strong);
  const ids = free.map(p => p.id);
  const id = fairShare.next(ids[0], ids, { quotas });
  return pool.find(p => p.id === id);
}

function reviewer(writer, pool, counts, quotas) {
  // Start with the next vendor so equal balances also spread the checks.
  const at = pool.findIndex(p => p.id === writer.id);
  const other = pick([...pool.slice(at + 1), ...pool.slice(0, at)], counts, quotas);
  if (other) {
    counts.set(other.id, (counts.get(other.id) || 0) + 1);
    return { checkerProvider: other.provider, degraded: false };
  }

  let checkerModel;
  if (writer.custom) {
    // blindReviewer uses the full catalog. Never reach outside a restricted model pool.
    const family = m => writer.id === 'antigravity' ? m.replace(/-(low|medium|high|xhigh)$/, '') : m;
    checkerModel = writer.allowed.find(m => family(m) !== family(writer.model));
  } else {
    try {
      checkerModel = blindReviewer({ writer, preferred: writer, available: [writer.id] }).model;
    } catch (error) {
      if (!error.reviewBlocked) throw error;
    }
  }
  if (!checkerModel) return { checkerProvider: null, degraded: true, reason: '仅剩一家，缺少不同型号，暂停等待独立盲审' };
  return { checkerProvider: writer.provider, degraded: true, reason: '同厂商降级盲审，使用 ' + checkerModel + ' 独立无历史上下文复核' };
}

// directions: ids or { id, difficulty?, highValue?, title?, what? }. fixed[id] is a
// provider or { provider, model?, effort? }. avoidSameAs[id] excludes writer provider(s).
// quotaState[provider]: left in percent (or remainingRatio in [0,1]), coolingDown,
// restricted or rateLimited. Unknown quota remains usable. A null checker means pause.
function allocateDirections({ directions, providers, quotaState = {}, fixed = {}, avoidSameAs = {} }) {
  const quotas = quotasOf(quotaState);
  const byId = new Map();
  for (const entry of providers) {
    const p = providerOf(entry);
    if (!byId.has(p.id) && (!p.custom || p.allowed.length)) byId.set(p.id, p);
  }
  const pool = [...byId.values()].filter(p => !quotas[p.id] || quotas[p.id].left > 0);

  // Reserve pinned seats first. Allocate hard work before tuning even when it
  // comes last, then restore the original direction order in the result.
  const jobs = directions.map((plan, index) => {
    const directionId = typeof plan === 'string' ? plan : plan.id;
    if (directionId == null || directionId === '') throw new TypeError('研究方向需要有效的 id');
    const choice = Object.hasOwn(fixed, directionId) ? fixed[directionId] : null;
    const pin = typeof choice === 'string' ? { provider: choice } : choice;
    const difficulty = plan.highValue ? 'hard' : LEVELS.includes(plan.difficulty) ? plan.difficulty :
      classifyResearchTask('change', { plan }).level;
    const excluded = [avoidSameAs[directionId]].flat().map(canonical);
    const options = pool.filter(p => pin ? p.id === canonical(pin.provider) : !excluded.includes(p.id));
    return { index, directionId, pin, difficulty, options };
  });
  jobs.sort((a, b) => Number(!!b.pin) - Number(!!a.pin) ||
    LEVELS.indexOf(b.difficulty) - LEVELS.indexOf(a.difficulty) || a.options.length - b.options.length);

  const writes = new Map(), checks = new Map(), results = [];
  for (const { index, directionId, pin, difficulty, options } of jobs) {
    const selected = pick(options, writes, quotas, difficulty === 'hard');
    const provider = pin?.provider ?? selected?.provider ?? null;
    const model = pin?.model !== undefined ? pin.model : selected?.modelFor(difficulty) ?? null;
    const effort = pin?.effort !== undefined ? pin.effort : selected && effortForTask({ provider, model, difficulty, stage: 'change' });
    const row = { directionId, provider, model, effort };
    if (!selected || !modelAllowed(provider, model) || (selected.custom && !selected.allowed.includes(model))) {
      results[index] = { ...row, checkerProvider: null, degraded: true,
        reason: pin ? '用户指定的厂商或型号暂不可用，暂停等待，不自动改派' : '没有符合条件且有额度的厂商，暂停等待' };
      continue;
    }
    writes.set(selected.id, (writes.get(selected.id) || 0) + 1);
    const reason = pin ? '用户指定' : difficulty === 'hard' ? '难题优先分配强模型，按额度轮换' : '多方向按额度轮换';
    const review = reviewer({ ...selected, provider, model }, pool, checks, quotas);
    results[index] = { ...row, reason, ...review };
  }
  return results;
}

module.exports = { allocateDirections };

'use strict';
// 难度打分公式 (2026-12-22, the user: 「我们做一个打分公式吧，以后就拿这个为标准」). The points are counted in super_agent/local_score.py;
// here is what they decide in the app: which model writes a module (modelTiers), and when the 「难」 threshold looks wrong (suggest).
// (Light and ordinary modules are written by the same model today, so the 「轻」 threshold has nothing to correct.) It changes only when the person agrees on a card (「按实际结果建议，你点头才改」).

const LEVELS = ['light', 'normal', 'hard'];
const DEFAULT = Object.freeze({ light: 0, hard: 4 });
const MIN_SAMPLES = 12;        // judged first tries of one level before anything is suggested
const WAIT_MS = 14 * 86400000; // 「先不改」: the same suggestion is not made again for this long

function clean(raw) {
  const ok = raw && Number.isInteger(raw.light) && Number.isInteger(raw.hard) && raw.light >= -1 && raw.light <= 0 && raw.hard >= 3 && raw.hard <= 6;
  return { ...(ok ? { light: raw.light, hard: raw.hard } : DEFAULT),
    ...(Number.isFinite(raw?.since) ? { since: raw.since } : {}), ...(Number.isFinite(raw?.asked) ? { asked: raw.asked } : {}) };
}

// {provider: {light, normal, hard: model}} for the AIs that can be given work; a model the account does not offer falls back to the
// ordinary one. 质量优先 writes one level up, as that dial says.
function modelTiers(agents, modelFor, mode = 'balanced') {
  const tiers = {};
  for (const a of agents) {
    const offered = new Set((a.models || []).map(m => m.model ?? null));
    const pick = level => { const model = modelFor(a.id, level) ?? null; return offered.has(model) ? model : undefined; };
    const normal = pick('normal');
    if (normal === undefined) continue;
    const hard = pick('hard') ?? normal;
    tiers[a.id] = mode === 'quality' ? { light: normal, normal: hard, hard } : { light: pick('light') ?? normal, normal, hard };
  }
  return tiers;
}

// rows: score-cells.js observations. Only modules counted by the formula (not set by hand) since the thresholds last changed.
function rates(rows, since = 0) {
  const out = Object.fromEntries(LEVELS.map(l => [l, { passed: 0, known: 0 }]));
  for (const r of rows) {
    if (r.role !== 'write' || !r.scored || r.at < since || !out[r.difficulty] || !['success', 'failure'].includes(r.first)) continue;
    out[r.difficulty].known++;
    if (r.first === 'success') out[r.difficulty].passed++;
  }
  return out;
}

// The one change the results call for, or null: {to, message, detail}.
function suggest(rows, current, now = Date.now()) {
  const cut = clean(current);
  if (cut.asked && now - cut.asked < WAIT_MS) return null;
  const seen = rates(rows, cut.since || 0);
  const rate = level => (seen[level].known >= MIN_SAMPLES ? seen[level].passed / seen[level].known : null);
  const said = level => '最近 ' + seen[level].known + ' 个，第一次检查就通过的有 ' + seen[level].passed + ' 个';
  const normal = rate('normal'), hard = rate('hard');
  if (normal !== null && normal < 0.5 && cut.hard > 3) {
    return { to: { light: cut.light, hard: cut.hard - 1 }, message: '常规模块经常一次做不好，要把「难」的门槛降低 1 分吗？',
      detail: '判为常规的模块，' + said('normal') + '。\n改成 ' + (cut.hard - 1) + ' 分起算难以后，会有更多模块用高档模型、想得更深，花费也会多一些。' };
  }
  if (hard !== null && hard >= 0.95 && cut.hard < 6) {
    return { to: { light: cut.light, hard: cut.hard + 1 }, message: '难模块几乎都一次做好，要把「难」的门槛提高 1 分吗？',
      detail: '判为难的模块，' + said('hard') + '。\n改成 ' + (cut.hard + 1) + ' 分起算难以后，更多模块会用普通档模型，能省一些额度。' };
  }
  return null;
}

// 1A: slim = strong model + light/normal difficulty; guarded = weaker model or hard work. Out of bounds downgrades to guarded.
function strongModel(provider, model, tiers) {
  const row = tiers && tiers[provider];
  if (!row) return false;
  if (row.hard && row.light && row.hard !== row.light) {
    if (model && row.light && model === row.light && row.light !== row.normal) return false;
    return true;
  }
  return false;
}

function leadBand({ level, provider, model, tiers } = {}) {
  const difficulty = LEVELS.includes(level) ? level : 'normal';
  const strong = strongModel(provider, model, tiers);
  if (strong && difficulty !== 'hard') return { band: 'slim', downgraded: false, reason: null, difficulty, strong };
  return { band: 'guarded', downgraded: false, reason: !strong ? 'model' : 'hard', difficulty, strong };
}

function downgradeBand(current, why) {
  if (!current || current.band !== 'slim') return current || leadBand({});
  return { ...current, band: 'guarded', downgraded: true, reason: why || 'out-of-bounds' };
}

module.exports = { LEVELS, DEFAULT, MIN_SAMPLES, clean, modelTiers, rates, suggest, strongModel, leadBand, downgradeBand };

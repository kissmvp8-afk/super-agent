'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const DAYS = 90 * 86400000;
const modelId = (m) => (!m || /^(?:auto|default|latest|opus|sonnet|haiku)$/i.test(m) ? 'default' : m);
const keyOf = ({ provider, model, role, kind, difficulty }) =>
  JSON.stringify([provider, modelId(model), role, kind, difficulty]);
const identifier = (s) => typeof s === 'string' && /^[a-zA-Z0-9._:/-]{1,96}$/.test(s) && !/^(?:sk-|gh[pousr]_)/i.test(s);
function difficulty(module) {
  const { criteria, after } = module;
  if (
    !Array.isArray(criteria) ||
    !criteria.length ||
    !Array.isArray(after) ||
    criteria.some((c) => !c || !c.check || !c.text)
  )
    return 'unknown';
  return after.length >= 2 ||
    criteria.length >= 4 ||
    new Set(criteria.map((c) => c.check)).size >= 3 ||
    (after.length && /接口|协议|\bAPI\b|\bcontract\b/i.test(module.tech || module.what || ''))
    ? 'hard'
    : 'normal';
}

// For integer Beta parameters the CDF equals a binomial tail. Sum in log space.
function quantile(success, failure, target) {
  const n = success + failure + 1;
  let lo = 0,
    hi = 1;
  for (let i = 0; i < 32; i++) {
    const x = (lo + hi) / 2;
    let logTerm = n * Math.log1p(-x),
      tail = 0;
    for (let k = 0; k <= n; k++) {
      if (k > success) tail += Math.exp(logTerm);
      logTerm += Math.log((n - k) / (k + 1)) + Math.log(x) - Math.log1p(-x);
    }
    if (tail < target) lo = x;
    else hi = x;
  }
  return (lo + hi) / 2;
}
function estimate({ success = 0, failure = 0, unknown = 0, pending = 0 }, interval = true) {
  const known = success + failure,
    mature = known + unknown;
  return {
    success,
    failure,
    unknown,
    pending,
    mean: (1 + success) / (2 + known),
    interval: interval ? [quantile(success, failure, 0.025), quantile(success, failure, 0.975)] : null,
    bounds: mature ? [success / mature, (success + unknown) / mature] : null,
    label: known < 3 ? '证据不足' : '已判定 ' + known + ' 次',
  };
}
class Cells {
  constructor(file, now = Date.now) {
    this.file = file;
    this.now = now;
    this.rows = new Map();
    this.groups = new Map();
    this.day = Math.floor(now() / 86400000);
    this.available = true;
    try {
      const rows = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(rows)) throw Error();
      for (const r of rows)
        if (r.at >= now() - DAYS && identifier(r.provider) && /^[0-9a-f]{64}$/.test(r.id)) this.rows.set(r.id, r);
    } catch (e) {
      if (e.code !== 'ENOENT') this.available = false;
    }
  }
  observe(folder, request, modules, classify) {
    if (!this.available) return;
    let changed = false;
    for (const m of modules) {
      for (const o of m.performance || []) {
        if (!identifier(o.provider) || !['write', 'review'].includes(o.role)) continue;
        const id = createHash('sha256')
          .update(JSON.stringify([folder, request, m.folder || m.index, o.role]))
          .digest('hex');
        const old = this.rows.get(id);
        if (old && old.version > o.version) continue;
        const row = {
          id,
          provider: o.provider,
          model: identifier(o.model) ? modelId(o.model) : 'default',
          role: o.role,
          kind: m.score_kind || classify(m.name, m.what),
          difficulty: m.difficulty || 'unknown',
          first: o.first,
          accepted: o.accepted,
          version: o.version,
        };
        if (old && Object.entries(row).every(([k, v]) => old[k] === v)) continue;
        this.rows.set(id, { ...row, at: this.now() });
        changed = true;
      }
    }
    if (!changed) return;
    this.groups.clear();
    this.cachedReport = null;
    for (const [id, r] of this.rows) if (r.at < this.now() - DAYS) this.rows.delete(id);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + '.new', JSON.stringify([...this.rows.values()]), { mode: 0o600 });
      fs.renameSync(this.file + '.new', this.file);
    } catch {
      this.available = false;
    }
  }
  counts(cell, metric = 'first') {
    const day = Math.floor(this.now() / 86400000);
    if (day !== this.day) {
      this.groups.clear();
      this.cachedReport = null;
      this.day = day;
    }
    const key = keyOf(cell) + '/' + metric;
    if (!this.groups.has(key)) {
      const out = { success: 0, failure: 0, pending: 0, unknown: 0 };
      for (const r of this.rows.values())
        if (keyOf(r) === keyOf(cell) && r.at >= this.now() - DAYS && Object.hasOwn(out, r[metric])) out[r[metric]]++;
      this.groups.set(key, out);
    }
    return this.groups.get(key);
  }
  report() {
    if (this.cachedReport && this.day === Math.floor(this.now() / 86400000)) return this.cachedReport;
    return (this.cachedReport = [
      ...new Map([...this.rows.values()].filter((r) => r.at >= this.now() - DAYS).map((r) => [keyOf(r), r])).values(),
    ].map((r) => {
      const { provider, model, role, kind, difficulty } = r;
      return {
        provider,
        model,
        role,
        kind,
        difficulty,
        first: estimate(this.counts(r)),
        accepted: estimate(this.counts(r, 'accepted')),
      };
    }));
  }
}
module.exports = { Cells, difficulty, estimate, keyOf };

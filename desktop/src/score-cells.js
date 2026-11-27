'use strict';
const { writeStateJson } = require('./state-json');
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
const emptyCounts = () => ({ success: 0, failure: 0, pending: 0, unknown: 0 });

class Cells {
  constructor(file, now = Date.now) {
    this.file = file;
    this.now = now;
    this.rows = new Map();
    this.index = null;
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
    this.index = null;
    for (const [id, r] of this.rows) if (r.at < this.now() - DAYS) this.rows.delete(id);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      writeStateJson(this.file, [...this.rows.values()]);
    } catch {
      this.available = false;
    }
  }
  // Dispatch and the weekly report read the same observations, including a record at the exact 90-day boundary.
  _currentIndex() {
    const now = this.now();
    if (this.index && this.index.from <= now && now <= this.index.through) return this.index;
    const groups = new Map();
    let through = Infinity;
    for (const row of this.rows.values()) {
      if (row.at < now - DAYS) continue;
      through = Math.min(through, Number(row.at) + DAYS);
      const key = keyOf(row);
      let group = groups.get(key);
      if (!group) {
        group = { first: emptyCounts(), accepted: emptyCounts() };
        groups.set(key, group);
      }
      group.row = row;
      if (Object.hasOwn(group.first, row.first)) group.first[row.first]++;
      if (Object.hasOwn(group.accepted, row.accepted)) group.accepted[row.accepted]++;
    }
    this.index = { from: now, through, groups, report: null };
    return this.index;
  }
  counts(cell, metric = 'first') {
    const group = this._currentIndex().groups.get(keyOf(cell));
    return group && (metric === 'first' || metric === 'accepted') ? group[metric] : emptyCounts();
  }
  report() {
    const index = this._currentIndex();
    if (!index.report) {
      index.report = Array.from(index.groups.values(), ({ row, first, accepted }) => {
        const { provider, model, role, kind, difficulty } = row;
        return { provider, model, role, kind, difficulty, first: estimate(first), accepted: estimate(accepted) };
      });
    }
    return index.report;
  }
}
module.exports = { Cells, difficulty, estimate, keyOf };

'use strict';
const { writeStateJson } = require('./state-json');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const DAYS = 90 * 86400000;
const modelId = (m) => (!m || /^(?:auto|default|latest)$/i.test(m) ? 'default' : m);
// Research originally used the build writer's slot for both planning and carrying out an order.
const researchRole = kind => kind === 'execution' ? 'do' : ['research', 'algorithm'].includes(kind) ? 'plan' : null;
// A cell also keeps the reasoning effort (2026-11-30): the same model asked to think harder is another candidate. Older rows (and a
// program that could not be told) say 'unknown'. A question that names no effort is answered from all efforts of that model together.
const EFFORT = /^(?:low|medium|high|xhigh)$/;
const effortId = (e) => (typeof e === 'string' && EFFORT.test(e) ? e : 'unknown');
const keyOf = ({ provider, model, role, kind, difficulty, effort }) =>
  JSON.stringify([provider, modelId(model), role, kind, difficulty, effortId(effort)]);
const familyOf = ({ provider, model, role, kind, difficulty }) => JSON.stringify([provider, modelId(model), role, kind, difficulty]);
const identifier = (s) => typeof s === 'string' && /^[a-zA-Z0-9._:/-]{1,96}$/.test(s) && !/^(?:sk-|gh[pousr]_)/i.test(s);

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

const observationId = fields => createHash('sha256').update(JSON.stringify(fields)).digest('hex');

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
      for (const r of rows) {
        if (!(r.at >= now() - DAYS) || !identifier(r.provider) || !/^[0-9a-f]{64}$/.test(r.id)) continue;
        if (r.role === 'write') r.role = researchRole(r.kind) || r.role;
        this.rows.set(r.id, r);
      }
    } catch (e) {
      if (e.code !== 'ENOENT') this.available = false;
    }
  }
  rating(key) {
    const row = this.rows.get(observationId(['rating', key, 'result', 'plan']));
    return row && row.at >= this.now() - DAYS ? row.accepted : 'unknown';
  }
  setRating({ key, kind, provider, model, first = 'unknown' }, vote) {
    this.observe('rating', key, [{ folder: 'result', score_kind: 'rating-' + kind, difficulty: 'normal',
      performance: [{ provider, model, role: 'plan', version: 1, first, accepted: vote }] }]);
  }
  observe(folder, request, modules, classify) {
    if (!this.available) return;
    let changed = false;
    for (const m of modules) {
      for (const o of m.performance || []) {
        if (!identifier(o.provider) || !['plan', 'do', 'write', 'review'].includes(o.role)) continue;
        const kind = m.score_kind || classify(m.name, m.what);
        const oldSlot = researchRole(kind);
        const role = o.role === 'write' && oldSlot ? oldSlot : o.role;
        const id = observationId([folder, request, m.folder || m.index, role === oldSlot ? 'write' : role]);
        const old = this.rows.get(id);
        if (old && old.version > o.version) continue;
        const row = {
          id,
          provider: o.provider,
          model: identifier(o.model) ? modelId(o.model) : 'default',
          role,
          kind,
          difficulty: m.difficulty || 'unknown',
          ...(m.scored ? { scored: true } : {}),   // counted by 难度打分公式, not set by hand (difficulty.js)
          effort: effortId(o.effort),
          first: o.first,
          accepted: o.accepted,
          version: o.version,
          // for track-record.js: how long and how often it wrote until it passed, and what the person did afterwards
          ...(o.minutes > 0 ? { minutes: o.minutes } : {}),
          ...(o.writes > 0 ? { writes: o.writes } : {}),
          ...(m.reactions?.rejected || (old?.rejected && old.provider === o.provider) ? { rejected: true } : {}),
          ...(m.reactions?.tweaks ? { tweaks: m.reactions.tweaks } : {}),
          ...(old?.reverted && old.provider === o.provider ? { reverted: true } : {}),
        };
        // An expired vote is no longer shown. Clicking the same choice again is a new vote.
        const expiredVote = folder === 'rating' && old && old.at < this.now() - DAYS;
        if (old && !expiredVote && Object.entries(row).every(([k, v]) => old[k] === v)) continue;
        // an old record that only gains these details keeps its date
        const detail = old && !expiredVote && ['provider', 'model', 'first', 'accepted', 'version'].every(k => old[k] === row[k]);
        this.rows.set(id, { ...row, at: detail ? old.at : this.now() });
        changed = true;
      }
    }
    if (changed) this._save();
  }
  // 退回上一版: the modules whose files were taken out again were not good enough after all.
  revert(folder, request, modules) {
    if (!this.available) return;
    let changed = false;
    for (const m of modules) for (const role of ['write', 'review']) {
      const row = this.rows.get(observationId([folder, request, m.folder || m.index, role]));
      if (row && !row.reverted) { row.reverted = true; changed = true; }
    }
    if (changed) this._save();
  }
  recent() {
    const from = this.now() - DAYS;
    return [...this.rows.values()].filter(r => r.at >= from);
  }
  _save() {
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
    const groups = new Map(), families = new Map();
    let through = Infinity;
    const add = (map, key, row) => {
      let group = map.get(key);
      if (!group) {
        group = { first: emptyCounts(), accepted: emptyCounts() };
        map.set(key, group);
      }
      group.row = row;
      if (Object.hasOwn(group.first, row.first)) group.first[row.first]++;
      if (Object.hasOwn(group.accepted, row.accepted)) group.accepted[row.accepted]++;
    };
    for (const row of this.rows.values()) {
      if (row.at < now - DAYS) continue;
      through = Math.min(through, Number(row.at) + DAYS);
      add(groups, keyOf(row), row);
      add(families, familyOf(row), row);
    }
    this.index = { from: now, through, groups, families, report: null };
    return this.index;
  }
  counts(cell, metric = 'first') {
    const index = this._currentIndex();
    const group = cell && cell.effort !== undefined && cell.effort !== null ? index.groups.get(keyOf(cell)) : index.families.get(familyOf(cell));
    return group && (metric === 'first' || metric === 'accepted') ? group[metric] : emptyCounts();
  }
  report() {
    const index = this._currentIndex();
    if (!index.report) {
      index.report = [...index.groups.values()].filter(({ row }) => !/^rating-/.test(row.kind)).map(({ row, first, accepted }) => {
        const { provider, model, role, kind, difficulty } = row;
        return { provider, model, role, kind, difficulty, effort: effortId(row.effort), first: estimate(first), accepted: estimate(accepted) };
      });
    }
    return index.report;
  }
}
module.exports = { Cells, estimate, keyOf };

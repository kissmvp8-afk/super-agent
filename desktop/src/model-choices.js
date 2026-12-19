'use strict';
// 派活顺序以你的实际选择为主 (2026-12-19). The user: "派活最开始先用我们公共的模型评价（各个用户发到网上的真实使用评价，还有各个
// 著名评测网站的评价），组成一张各个模型在各类任务下的评分表，默认就是这张表。用户在使用过程中一定会根据结果去修改每一个任务类型下
// 使用的模型，这份使用偏好就作为下一次任务所用模型的权重标准。"
//
//   table()                    the public score table: 0..100 for every AI at each job (plan / write / review / ui), read from
//                              providers.RANKING, where the public reviews and benchmarks are written down (docs/desktop-model-
//                              recommendations.md). One source of truth: when the ranking is updated, the table follows.
//   record({role, kind, from, to})   one change the user made: in an outline (another AI to write or check a module), or with /model.
//                              kind is the module's kind of task (costs.js KINDS: ui, data, test, docs, chore, logic), or null for a
//                              change that holds for every kind (/model on a whole request).
//   score(role, kind, provider)   0..1: the public table, and the user's own changes more and more with every one of them:
//                              weight n / (n + 3), so three changes on one kind of task count as much as the whole public table.
//   steer(...)                 after the planning AI has handed out a module: the AI the user's changes point to, when they clearly do
//   policyLines() / summary()  the same, as words for the planning AI and for the "AI 助手" page
const fs = require('node:fs');
const { writeStateJson } = require('./state-json');
const providers = require('./providers');
const costs = require('./costs');

const ROLES = Object.freeze(['plan', 'write', 'review', 'ui']);
const ROLE_WORDS = Object.freeze({ plan: '做规划', write: '写代码', review: '检查代码', ui: '看界面效果' });
const DAY = 24 * 3600 * 1000;
const KEEP = 400;              // changes kept, the newest
const MAX_AGE = 365 * DAY;
const HALF_LIFE = 90 * DAY;    // an old change counts half after three months: what the user prefers may move with new models
const PRIOR = 3;               // changes it takes for the user's own choices to weigh as much as the public table
const STEER_MIN = 2;           // changes on one kind of task before the app itself moves a module to the AI they point to
const STEER_MARGIN = 0.1;
const KIND_WORDS = costs.KIND_NAME;

const job = j => j && typeof j === 'object' && providers.PROVIDERS.some(p => p.id === j.provider)
  && (j.model === null || j.model === undefined || (typeof j.model === 'string' && j.model.length <= 80))
  ? { provider: j.provider, model: j.model ?? null } : null;

class ModelChoices {
  constructor(file, { now = () => Date.now(), ranking = providers.RANKING } = {}) {
    Object.assign(this, { file, now, ranking });
    this.list = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw)) this.list = raw.filter(e => e && ROLES.includes(e.role) && job(e.to) && Number.isFinite(e.at));
    } catch { /* none yet, or damaged: start again; it is only a preference */ }
  }

  // The public score table, 0..100: first place 100, last place a little above 0, the order of providers.RANKING.
  table() {
    const out = {};
    for (const role of ROLES) {
      const order = this.ranking[role] || [];
      out[role] = Object.fromEntries(providers.PROVIDERS.map(p => {
        const at = order.indexOf(p.id);
        return [p.id, at < 0 ? 0 : Math.round(100 * (1 - at / Math.max(1, order.length)))];
      }));
    }
    return out;
  }

  record({ role, kind = null, from = null, to, source = 'outline' }) {
    const target = job(to), before = job(from);
    if (!ROLES.includes(role) || !target) return false;
    if (before && before.provider === target.provider && before.model === target.model) return false;
    const entry = { at: this.now(), role, kind: KIND_WORDS[kind] ? kind : null, from: before, to: target, source: String(source).slice(0, 20) };
    this.list = [...this.list.filter(e => this.now() - e.at < MAX_AGE), entry].slice(-KEEP);
    try { writeStateJson(this.file, this.list); } catch { /* kept in memory for this session */ }
    return true;
  }

  // The changes for this job and kind of task (a change made for every kind counts for each), each with its weight by age.
  _changes(role, kind) {
    const now = this.now();
    return this.list.filter(e => e.role === role && (e.kind === null || kind === null || e.kind === kind) && now - e.at < MAX_AGE)
      .map(e => ({ e, w: Math.pow(0.5, (now - e.at) / HALF_LIFE) }));
  }

  preference(role, kind = null) {
    const net = {};
    let n = 0;
    for (const { e, w } of this._changes(role, kind)) {
      n += w;
      net[e.to.provider] = (net[e.to.provider] || 0) + w;
      if (e.from && e.from.provider !== e.to.provider) net[e.from.provider] = (net[e.from.provider] || 0) - w;
    }
    return { n, net };
  }

  score(role, kind, provider) {
    const pub = (this.table()[role]?.[provider] ?? 0) / 100;
    const { n, net } = this.preference(role, kind);
    if (!n) return pub;
    // the user's side, 0..1: where this AI stands among all of them by the user's changes (chosen up, replaced down, untouched between)
    const values = providers.PROVIDERS.map(p => net[p.id] || 0);
    const lo = Math.min(...values), hi = Math.max(...values);
    const own = hi > lo ? ((net[provider] || 0) - lo) / (hi - lo) : 0.5;
    const weight = n / (n + PRIOR);
    return (1 - weight) * pub + weight * own;
  }

  order(role, kind, ids) {
    return [...ids].map((id, i) => ({ id, i, s: this.score(role, kind, id) })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.id);
  }

  // The AI the user's own changes point to for this module's write or review, or null: only with STEER_MIN changes on it, only to an
  // AI that is clearly ahead, never the one doing the other half of the module, and at the closest price tier to what was planned.
  steer(role, kind, current, choices, opposite = null) {
    if (!current || !Array.isArray(choices) || !choices.length) return null;
    if (this.preference(role, kind).n < STEER_MIN) return null;
    const ids = [...new Set(choices.map(c => c.provider))].filter(id => id !== opposite);
    if (!ids.length) return null;
    const best = this.order(role, kind, ids)[0];
    if (best === current.provider || this.score(role, kind, best) < this.score(role, kind, current.provider) + STEER_MARGIN) return null;
    const tier = costs.tierOf(current.provider, current.model);
    const same = choices.filter(c => c.provider === best);
    return same.reduce((a, b) => Math.abs(costs.tierOf(b.provider, b.model) - tier) < Math.abs(costs.tierOf(a.provider, a.model) - tier) ? b : a);
  }

  // What the user's changes say, per job and kind of task (those with STEER_MIN changes or more), strongest first.
  summary(names = {}) {
    const cells = new Map();
    for (const e of this.list) cells.set(e.role + '/' + (e.kind || ''), { role: e.role, kind: e.kind });
    const out = [];
    for (const { role, kind } of cells.values()) {
      const { n, net } = this.preference(role, kind);
      if (n < STEER_MIN) continue;
      const ids = providers.PROVIDERS.map(p => p.id);
      const best = this.order(role, kind, ids)[0];
      if (!(net[best] > 0)) continue;
      out.push({ role, kind, best, name: names[best] || best, changes: Math.round(n * 10) / 10,
        words: (kind ? '「' + KIND_WORDS[kind] + '」类的' : '') + ROLE_WORDS[role] + '：按你的实际使用，目前最好的是 ' + (names[best] || best)
          + '（你改过 ' + Math.round(n) + ' 次）' });
    }
    return out.sort((a, b) => b.changes - a.changes);
  }

  // For the planning AI (local_planner.py policy_section): short lines, the user's changes above the public order.
  policyLines(names = {}, limit = 4) {
    return this.summary(names).slice(0, limit).map(s => '用户自己的选择优先于公共排名：' + s.words.replace('：按你的实际使用，目前最好的是 ', '优先派给 ')
      .replace(/（你改过 (\d+) 次）/, '（用户在这类任务上改过 $1 次分配）'));
  }
}

// The changes the user made to who writes and checks the modules of an outline (their own edit, compared with the version before).
function outlineChanges(before, after) {
  const out = [];
  if (!before || !after || !Array.isArray(before.modules) || !Array.isArray(after.modules)) return out;
  for (const m of after.modules) {
    const old = before.modules.find(x => (m.folder && x.folder === m.folder) || x.name === m.name);
    if (!old || !m.dispatch || !old.dispatch) continue;
    const kind = m.score_kind || costs.classify(m.name, m.what);
    for (const role of ['write', 'review']) {
      const a = job(old.dispatch[role]), b = job(m.dispatch[role]);
      if (a && b && (a.provider !== b.provider || a.model !== b.model)) out.push({ role, kind, from: a, to: b, source: 'outline' });
    }
  }
  return out;
}

// A /model said by the user: which job it changes (request-tuning.js stages), for every kind of task.
const STAGE_ROLE = Object.freeze({ plan: 'plan', code: 'write', draft: 'write', check: 'review', review: 'review', critique: 'review' });
function stageRole(stage, part = null) {
  if (typeof part === 'string' && /:check$/.test(part)) return 'review';
  if (typeof part === 'string' && /^module:/.test(part)) return 'write';
  return stage ? STAGE_ROLE[stage] || null : 'write';
}

module.exports = { ModelChoices, ROLES, ROLE_WORDS, PRIOR, STEER_MIN, outlineChanges, stageRole };

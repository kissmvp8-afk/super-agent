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
//                              weight n / (n + 1), at most 80% (2026-12-19, the user: 「用户偏爱的权重应该占大一些，我们自己搜集的
//                              默认数据权重小一点」, and on the card 「逐步加到八成封顶」): one change weighs half, four or more 80%;
//                              the public table always keeps a fifth, so a newly strong model can still climb.
//   record({role, effort})     a /effort said by the user: the thinking level they want for that job, whatever the AI.
//   leaderboard(...)           the ranking page (renderer/leaderboard.js), like Artificial Analysis' leaderboard: every model at every
//                              thinking level it takes, per job and kind of task, ranked by the public score and the user's own use
//                              together (2026-12-19: 「对各家的模型还有思考强度进行排名，根据任务类型去排名」; only on this computer).
//   effortFor(role, provider, model)   the thinking level the user's /effort changes point to (STEER_MIN of them), or null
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
const PRIOR = 1;               // changes it takes for the user's own choices to weigh as much as the public table
const OWN_CAP = 0.8;           // the most the user's own choices weigh: the public table always keeps a fifth
const STEER_MIN = 2;           // changes on one kind of task before the app itself moves a module to the AI they point to
const enough = n => n >= STEER_MIN - 0.05;   // by weight: two changes a few days apart still count as two
const STEER_MARGIN = 0.1;
const KIND_WORDS = costs.KIND_NAME;

const EFFORTS = providers.EFFORTS;
const ownWeight = n => (n > 0 ? Math.min(OWN_CAP, n / (n + PRIOR)) : 0);

const job = j => j && typeof j === 'object' && providers.PROVIDERS.some(p => p.id === j.provider)
  && (j.model === null || j.model === undefined || (typeof j.model === 'string' && j.model.length <= 80))
  ? { provider: j.provider, model: j.model ?? null } : null;

class ModelChoices {
  constructor(file, { now = () => Date.now(), ranking = providers.RANKING } = {}) {
    Object.assign(this, { file, now, ranking });
    this.list = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw)) this.list = raw.filter(e => e && ROLES.includes(e.role) && (job(e.to) || EFFORTS.includes(e.effort))
        && Number.isFinite(e.at));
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

  record({ role, kind = null, from = null, to = null, effort = null, source = 'outline' }) {
    const target = job(to), before = job(from);
    const level = EFFORTS.includes(effort) ? effort : null;
    if (!ROLES.includes(role) || (!target && !level)) return false;
    if (target && before && before.provider === target.provider && before.model === target.model) return false;
    const entry = { at: this.now(), role, kind: KIND_WORDS[kind] ? kind : null, from: target ? before : null, to: target,
      ...(level ? { effort: level } : {}), source: String(source).slice(0, 20) };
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

  lastChange(role, kind = null) { return Math.max(0, ...this._changes(role, kind).map(({ e }) => e.at)); }

  preference(role, kind = null) {
    const net = {};
    let n = 0;
    for (const { e, w } of this._changes(role, kind)) {
      n += w;
      if (!e.to) continue;
      net[e.to.provider] = (net[e.to.provider] || 0) + w;
      if (e.from && e.from.provider !== e.to.provider) net[e.from.provider] = (net[e.from.provider] || 0) - w;
    }
    return { n, net };
  }

  // The same at the finer grain of the ranking page: which model of an AI (provider|model), and which thinking level.
  _finer(role, kind) {
    const models = {}, efforts = {};
    let nEffort = 0;
    for (const { e, w } of this._changes(role, kind)) {
      if (e.to) {
        const to = e.to.provider + '|' + (e.to.model ?? '');
        models[to] = (models[to] || 0) + w;
        if (e.from) { const from = e.from.provider + '|' + (e.from.model ?? ''); if (from !== to) models[from] = (models[from] || 0) - w; }
      }
      if (e.effort) { efforts[e.effort] = (efforts[e.effort] || 0) + w; nEffort += w; }
    }
    return { models, efforts, nEffort };
  }

  // The thinking level the user's own /effort changes point to for this job, for an AI that can be told one (Claude but Haiku,
  // Codex), or null: only after STEER_MIN of them, and only a level clearly ahead of the rest.
  effortFor(role, provider, model = null, kind = null) {
    const id = providers.canonical(provider);
    if (!ROLES.includes(role) || !['claude', 'codex'].includes(id) || (id === 'claude' && model === 'haiku')) return null;
    const { efforts, nEffort } = this._finer(role, kind);
    if (!enough(nEffort)) return null;
    const ranked = Object.entries(efforts).sort((a, b) => b[1] - a[1]);
    if (!ranked.length || ranked[0][1] <= 0 || (ranked[1] && ranked[0][1] - ranked[1][1] < 0.5)) return null;
    return ranked[0][0];
  }

  score(role, kind, provider) {
    const pub = (this.table()[role]?.[provider] ?? 0) / 100;
    const { n, net } = this.preference(role, kind);
    if (!n) return pub;
    // the user's side, 0..1: where this AI stands among all of them by the user's changes (chosen up, replaced down, untouched between)
    const values = providers.PROVIDERS.map(p => net[p.id] || 0);
    const lo = Math.min(...values), hi = Math.max(...values);
    const own = hi > lo ? ((net[provider] || 0) - lo) / (hi - lo) : 0.5;
    const weight = ownWeight(n);
    return (1 - weight) * pub + weight * own;
  }

  order(role, kind, ids) {
    return [...ids].map((id, i) => ({ id, i, s: this.score(role, kind, id) })).sort((a, b) => b.s - a.s || a.i - b.i).map(x => x.id);
  }

  // The AI the user's own changes point to for this module's write or review, or null: only with STEER_MIN changes on it, only to an
  // AI that is clearly ahead, never the one doing the other half of the module, and at the closest price tier to what was planned.
  steer(role, kind, current, choices, opposite = null) {
    if (!current || !Array.isArray(choices) || !choices.length) return null;
    if (!enough(this.preference(role, kind).n)) return null;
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
      if (!enough(n)) continue;
      const ids = providers.PROVIDERS.map(p => p.id);
      const best = this.order(role, kind, ids)[0];
      if (!(net[best] > 0)) continue;
      out.push({ role, kind, best, name: names[best] || best, changes: Math.round(n * 10) / 10,
        words: (kind ? '「' + KIND_WORDS[kind] + '」类的' : '') + ROLE_WORDS[role] + '：按你的实际使用，目前最好的是 ' + (names[best] || best)
          + '（你改过 ' + Math.round(n) + ' 次）' });
    }
    return out.sort((a, b) => b.changes - a.changes);
  }

  // The Memory page (memory-page.js): every job and kind of task the user changed, from the first change on: who it was, who they
  // chose, how many times, and the share their own choices have in the ranking (0..100).
  cells(names = {}) {
    const groups = new Map();
    for (const e of this.list) {
      if (this.now() - e.at >= MAX_AGE) continue;
      const key = e.role + '/' + (e.kind || '');
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    return [...groups.values()].map(list => {
      const { role, kind } = list[0];
      const moved = list.filter(e => e.to);
      const { net } = this.preference(role, kind);
      const best = [...new Set(moved.map(e => e.to.provider))].sort((a, b) => (net[b] || 0) - (net[a] || 0))[0] || null;
      const from = moved.filter(e => e.to.provider === best && e.from && e.from.provider !== best).pop()?.from.provider || null;
      const effort = list.filter(e => e.effort).pop()?.effort || null;
      return { role, kind, words: (kind ? KIND_WORDS[kind] + ' · ' : '') + ROLE_WORDS[role], to: best, from, name: best ? names[best] || best : null,
        effort, changes: list.length, share: Math.round(100 * ownWeight(this.preference(role, kind).n)), at: list[list.length - 1].at };
    }).sort((a, b) => b.changes - a.changes || b.at - a.at);
  }

  // Forget every change made to this job and kind of task: it goes by the public table again.
  forget(role, kind = null) {
    const left = this.list.filter(e => !(e.role === role && (e.kind || null) === (kind || null)));
    if (left.length === this.list.length) return false;
    this.list = left;
    writeStateJson(this.file, this.list);
    return true;
  }

  // For the planning AI (local_planner.py policy_section): short lines, the user's changes above the public order.
  // skip(role, kind, provider): habits the person agreed to leave (track-record.js).
  policyLines(names = {}, limit = 4, skip = () => false) {
    return this.summary(names).filter(s => !skip(s.role, s.kind, s.best)).slice(0, limit).map(s => '用户自己的选择优先于公共排名：' + s.words.replace('：按你的实际使用，目前最好的是 ', '优先派给 ')
      .replace(/（你改过 (\d+) 次）/, '（用户在这类任务上改过 $1 次分配）'));
  }

  // The ranking page: for each job (plan / write / review / ui) and kind of task (null: all kinds), every model at every thinking
  // level it takes, best first. Each row: the public score (0..100), the user's own (0..100, null before any change), the weight the
  // user's side has, the score they make together, and how many changes stand behind it. `available`: the AIs connected now.
  leaderboard({ names = {}, available = null } = {}) {
    const combos = combosOf(names);
    const table = this.table();
    const boards = {};
    for (const role of ROLES) {
      for (const kind of [null, ...Object.keys(KIND_WORDS)]) {
        const { n, net } = this.preference(role, kind);
        const { models, efforts } = n ? this._finer(role, kind) : { models: {}, efforts: {} };
        const weight = ownWeight(n);
        // the user's side, 0..1 per part (which AI, which of its models, which thinking level), each spread over its own range
        const spread = (values, v) => { const lo = Math.min(0, ...values), hi = Math.max(0, ...values); return hi > lo ? (v - lo) / (hi - lo) : null; };
        const provs = providers.PROVIDERS.map(p => net[p.id] || 0);
        const mods = combos.map(c => models[c.provider + '|' + (c.model ?? '')] || 0);
        const levs = EFFORTS.map(l => efforts[l] || 0);
        const rows = combos.map(c => {
          // 0.9 * the AI's place + 8: room for its models and levels above and below, the very best at 100
          const pub = Math.max(0, Math.min(100, 0.9 * (table[role][c.provider] ?? 0) + 8 + c.modelStep + (c.effort ? EFFORT_STEP[c.effort] : 0)));
          let own = null;
          if (n) {
            const parts = [spread(provs, net[c.provider] || 0), spread(mods, models[c.provider + '|' + (c.model ?? '')] || 0),
              c.effort ? spread(levs, efforts[c.effort] || 0) : null].filter(v => v !== null);
            own = Math.round(100 * (parts.length ? parts.reduce((a, b) => a + b, 0) / parts.length : 0.5));
          }
          const score = own === null ? pub : (1 - weight) * pub + weight * own;
          return { ...c, public: Math.round(pub), own, score: Math.round(score * 10) / 10,
            available: !available || available.includes(c.provider) };
        }).sort((a, b) => b.score - a.score || b.public - a.public || a.order - b.order);
        rows.forEach((r, i) => { r.rank = i + 1; delete r.order; delete r.modelStep; });
        boards[role + '/' + (kind || '')] = { role, kind, changes: Math.round(n * 10) / 10, weight: Math.round(weight * 100) / 100, rows };
      }
    }
    return {
      roles: ROLES.map(id => ({ id, word: ROLE_WORDS[id] })),
      kinds: Object.entries(KIND_WORDS).map(([id, word]) => ({ id, word })),
      cap: OWN_CAP, boards,
    };
  }
}

// The public score of a model at a thinking level, next to its AI's place in the public ranking (providers.RANKING): the stronger
// model of an AI as listed, its everyday model a step below; a thinking level by the public benchmarks (Artificial Analysis'
// index rises with effort, flattening at the top: low clearly lower, xhigh only a little above high).
const EFFORT_STEP = Object.freeze({ low: -8, medium: -3, high: 0, xhigh: 2 });
const EFFORT_WORDS = Object.freeze({ low: '低', medium: '中', high: '高', xhigh: '很高' });
const plainLabel = label => String(label || '').replace(/（[^）]*）/g, '').trim();
function combosOf(names = {}) {
  const out = [];
  let order = 0;
  for (const p of providers.PROVIDERS) {
    const preset = providers.MODELS[p.id];
    const options = preset?.options?.length ? preset.options : [[null, '默认模型']];
    options.forEach(([model, label], i) => {
      const inId = typeof model === 'string' && (/-(low|medium|high|xhigh)$/.exec(model) || [])[1];
      const step = !inId && options.length > 1 && i < options.length - 1 ? -5 : 0;   // Neon High / Extra: one model, two levels
      const levels = (p.id === 'claude' && model !== 'haiku') || p.id === 'codex' ? EFFORTS : [inId || null];
      for (const effort of levels) {
        out.push({ key: p.id + '|' + (model ?? '') + '|' + (effort || ''), provider: p.id, name: names[p.id] || p.name || p.id,
          model, label: plainLabel(label) || names[p.id] || p.id, effort: effort || null,
          effortWord: effort ? EFFORT_WORDS[effort] : null, tunable: !inId && levels.length > 1, modelStep: step, order: order++ });
      }
    });
  }
  return out;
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

module.exports = { ModelChoices, ROLES, ROLE_WORDS, PRIOR, OWN_CAP, STEER_MIN, EFFORT_STEP, ownWeight, combosOf, outlineChanges, stageRole };

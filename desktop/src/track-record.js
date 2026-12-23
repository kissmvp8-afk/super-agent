'use strict';
// 按你的实际成绩派活 (2026-12-22). The user's four answers: 「直接换，并说明原因」「检查结果加你的反应」「听你的，差很多时提醒一次」
// 「开发层先用，其他层先记成绩」. costs.js decides who gets a module; here is what the records say about an AI, and what is told.
//
//   value(row)               0..1: how well one piece of work went. The first check, then what the person did: sent back at
//                            acceptance or rolled back is a failure; a change asked for after delivery takes a little off (they may
//                            simply have changed their mind). null: not known yet.
//   standing(cells, task, job)   what the records say about this AI on this task: its own work of this very kind and level counts in
//                            full, work alike (another level, another kind, another model of the same AI) in part and never more than
//                            BORROW together, and the public ranking weighs like PRIOR pieces of work. {mean, var, weight, n, good, minutes, writes}
//   surer(a, b, margin)      how sure it is that a does better than b by the margin (a normal approximation)
//   withReactions(state)     the modules of work.state with what the person did to each
//   TrackRecord              what is remembered beside the scores: why a module was moved (shown on its card), and which habits the
//                            person was asked about, once each
const fs = require('node:fs');
const { writeStateJson } = require('./state-json');
const { RANKING } = require('./providers');

const PRIOR = 3;
const BORROW = 3;
const TWEAK = 0.15, TWEAKS = 2;   // what one later change takes off, and how many count
const BUILD_KINDS = new Set(['ui', 'data', 'test', 'docs', 'chore', 'logic']);
const LEVEL = { light: 0, normal: 1, hard: 2 };
const modelId = m => (!m || /^(?:auto|default|latest)$/i.test(m) ? 'default' : m);

function value(row) {
  if (!['success', 'failure'].includes(row.first)) return null;
  if (row.first === 'failure' || row.rejected || row.reverted) return 0;
  return 1 - TWEAK * Math.min(TWEAKS, row.tweaks || 0);
}

// How much a piece of work says about another task. Doing well on easier work says little about harder work, and failing at harder
// work says little about easier work.
function likeness(row, v, task, model) {
  let w = modelId(row.model) === modelId(model) ? 1 : 0.3;
  if (row.kind !== task.kind) {
    if (!BUILD_KINDS.has(row.kind) || !BUILD_KINDS.has(task.kind)) return 0;
    w *= 0.25;
  }
  if (row.difficulty === task.difficulty) return w;
  const step = LEVEL[row.difficulty] - LEVEL[task.difficulty];
  if (!Number.isFinite(step)) return w * 0.5;
  return w * ((step < 0) === (v >= 0.5) ? 0.3 : 0.7);
}

function publicMean(provider, role) {
  const order = RANKING[role] || RANKING.write, at = order.indexOf(provider);
  return 0.55 + 0.2 * (at < 0 ? 0 : 1 - at / Math.max(1, order.length - 1));
}

const graded = (cells, role) => (cells?.available ? cells.recent() : []).filter(r => r.role === role && value(r) !== null);
const typicalOf = rows => {
  const list = rows.map(r => r.minutes).filter(m => m > 0).sort((a, b) => a - b);
  return list.length ? list[list.length >> 1] : null;
};

function standing(cells, task, { provider, model = null }) {
  const rows = graded(cells, task.role), typical = typicalOf(rows);
  let own = 0, ownGood = 0, near = 0, nearGood = 0, n = 0, good = 0, pace = 0, paced = 0, writes = 0, counted = 0;
  for (const row of rows) {
    if (row.provider !== provider) continue;
    const v = value(row), w = likeness(row, v, task, model);
    if (!w) continue;
    if (w === 1) { own += w; ownGood += w * v; } else { near += w; nearGood += w * v; }
    if (row.kind === task.kind && modelId(row.model) === modelId(model)) { n++; if (v >= 0.5) good++; }
    if (row.minutes > 0 && typical) { pace += w * Math.min(4, Math.max(0.25, row.minutes / typical)); paced += w; }
    if (row.writes > 0) { writes += w * row.writes; counted += w; }
  }
  const scale = near > BORROW ? BORROW / near : 1;
  const weight = own + near * scale;
  const p = publicMean(provider, task.role);
  const a = PRIOR * p + ownGood + nearGood * scale, b = PRIOR + weight - a, mean = a / (a + b);
  return {
    mean, var: mean * (1 - mean) / (a + b + 1), weight, n, good,
    minutes: (pace + PRIOR) / (paced + PRIOR),        // its own pace against the usual one, 1: as usual
    writes: (writes + PRIOR) / (counted + PRIOR),     // how many times it writes a module before it passes
  };
}

const erf = x => {   // Abramowitz & Stegun 7.1.26
  const t = 1 / (1 + 0.3275911 * Math.abs(x));
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-x * x);
  return x < 0 ? -y : y;
};
const surer = (a, b, margin = 0) => 0.5 * (1 + erf((a.mean - b.mean - margin) / Math.sqrt(2 * (a.var + b.var))));

// The person's habit is much worse here than the AI the records point to: the one case they are asked about.
const muchWorse = (habit, better) => habit.n >= 5 && better.n >= 3 && better.mean - habit.mean >= 0.2 && surer(better, habit) >= 0.95;

function withReactions(state) {
  const rejected = new Set((state.decisions || []).filter(d => d.kind === 'accept' && d.status === 'answered' && d.chosen === 1).map(d => d.module));
  return (state.modules || []).map(m => ({ ...m, reactions: {
    rejected: rejected.has(m.index), tweaks: (state.tweaks || []).filter(t => t.module === m.index).length } }));
}

const KEEP_NOTES = 200;
const sameJob = (a, b) => a.provider === b.provider && modelId(a.model) === modelId(b.model);
class TrackRecord {
  constructor(file, now = Date.now) {
    Object.assign(this, { file, now, notes: {}, habits: {} });
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (raw && typeof raw.notes === 'object' && typeof raw.habits === 'object') Object.assign(this, { notes: raw.notes || {}, habits: raw.habits || {} });
    } catch { /* none yet, or damaged: only explanations and answered questions are lost */ }
  }
  save() {
    const kept = Object.entries(this.notes).sort((a, b) => b[1].at - a[1].at).slice(0, KEEP_NOTES);
    this.notes = Object.fromEntries(kept);
    try { writeStateJson(this.file, { notes: this.notes, habits: this.habits }); } catch { /* kept for this session */ }
  }
  // moves: [{folder, role, to, from, why, was, now}] of one saved outline
  moved(request, moves) {
    if (!moves.length) return;
    const all = this.notes[request]?.modules || {};
    for (const { folder, role, ...move } of moves) all[folder] = { ...all[folder], [role]: move };
    this.notes[request] = { at: this.now(), modules: all };
    this.save();
  }
  // Only while the module is still with the AI it was moved to.
  why(request, outline) {
    const all = this.notes[request]?.modules || {}, out = {};
    for (const m of outline?.modules || []) for (const role of ['write', 'review']) {
      const move = all[m.folder]?.[role];
      if (move && m.dispatch?.[role] && sameJob(move.to, m.dispatch[role])) (out[m.folder] ??= {})[role] = move;
    }
    return out;
  }
  asked(role, kind, provider) { return Boolean(this.habits[[role, kind, provider].join('/')]); }
  // The person agreed to leave this habit; a change they make by hand later brings it back.
  left(role, kind, provider, lastChange = 0) {
    const h = this.habits[[role, kind, provider].join('/')];
    return Boolean(h && h.answer === 'switch' && h.at > lastChange);
  }
  answer(role, kind, provider, answer) {
    this.habits[[role, kind, provider].join('/')] = { answer, at: this.now() };
    this.save();
  }
}

// For the ranking page: {n, good} of each AI's model on a job and kind of work (null: every kind of the build floor).
function results(cells) {
  const out = {};
  for (const role of ['write', 'review']) for (const row of graded(cells, role)) {
    if (!BUILD_KINDS.has(row.kind)) continue;
    for (const kind of ['', row.kind]) {
      const cell = ((out[role + '/' + kind] ??= {})[row.provider + '|' + modelId(row.model)] ??= { n: 0, good: 0 });
      cell.n++;
      if (value(row) >= 0.5) cell.good++;
    }
  }
  return out;
}

module.exports = { value, standing, surer, muchWorse, withReactions, results, modelId, TrackRecord, PRIOR, BORROW };

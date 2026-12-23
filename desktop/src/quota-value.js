'use strict';
// 用掉这笔额度，重置前会少做成什么 (2026-11-30, the quota study the user handed over): the groundwork for weighing a subscription's
// quota by what it would cost the work still to come, instead of one flat "use it or lose it" price.
//
//   * QuotaUsage learns, from the app's own runs, how many percentage points of a window one run takes: a fresh reading before and a
//     fresh reading after, the same window, no reset in between and no other run of the same AI at the same time. Anything else is
//     not attributable and is not counted. Readings are whole or rounded percentages, so every estimate is a range.
//   * shadow() answers, for each candidate of one dispatch, in the units the person thinks in: new money (pay-as-you-go only, an
//     estimate), what is left of each window before and after, and which of the work already lined up for that AI would no longer fit
//     before the window comes back. When it cannot say (no reading, a stale one, no usage record yet), it says why instead.
//
// This first version only RECORDS its view next to the real choice (dispatch-shadow.jsonl); it never changes who gets the work. No
// quality weight, money-to-points rate or arrival probability is made up here: what is unknown stays unknown.

const fs = require('node:fs');
const path = require('node:path');
const { writeStateJson } = require('./state-json');

const DAY = 86400000;
const KEEP_DAYS = 60;
const MAX_OBSERVATIONS = 2000;
const MIN_OBSERVATIONS = 3;
const FRESH_MS = 15 * 60 * 1000;   // how recent the reading before a run must be
const ROUNDING = 1;            // a reading is a percentage rounded to about 1 point: each difference is known to ±1 point
// OpenAI's correction of 2026-11-26 11:08 (Malaysia time, UTC+8): from then on GPT-6.2 Astra reaches its limit 40% sooner and
// GPT-6.2 Sol 25% sooner than the week before. Only an observation made BEFORE it is scaled, once; later ones already show it.
const CORRECTED_AT = Date.UTC(2026, 10, 26, 3, 8);
const CORRECTION = Object.freeze({ 'gpt-6.2-astra': 1.40, 'gpt-6.2-sol': 1.25 });

const keyOf = ({ provider, model, effort, mode }) => [provider, model || 'default', effort || 'unknown', mode || 'plan'].join(' ');

class QuotaUsage {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.active = new Map();     // provider -> number of runs going on now
    this.list = load(file);
  }

  // Before a run: what the reading said (windows with left / resetsAt, and when it was read). Returns a token for end().
  // A reading older than FRESH_MS is not a "before": whatever else used the plan since would be counted as this run.
  begin(provider, reading) {
    const n = (this.active.get(provider) || 0) + 1;
    this.active.set(provider, n);
    const before = snapshot(reading);
    const token = { provider, startedAt: this.now(), before: before && this.now() - before.at <= FRESH_MS ? before : null, shared: n > 1 };
    // a run that started while another of the same AI was going on cannot be told apart from it, nor can that one
    if (n > 1) for (const t of this.open || []) if (t.provider === provider) t.shared = true;
    (this.open || (this.open = new Set())).add(token);
    return token;
  }

  // After the run: a reading taken after it started. Records one observation per window that can be attributed, with how long the
  // run took (finishedAt: when it ended, before the fresh reading was fetched; else now), so a run's share can be put per minute.
  end(token, reading, { model = null, effort = null, mode = 'plan', ok = true, finishedAt = null } = {}) {
    if (!token) return [];
    this.open?.delete(token);
    this.active.set(token.provider, Math.max(0, (this.active.get(token.provider) || 1) - 1));
    const after = snapshot(reading);
    if (token.shared || !ok || !token.before || !after || !(after.at > token.startedAt)) return [];
    const added = [];
    const end = Number.isFinite(finishedAt) && finishedAt >= token.startedAt ? finishedAt : this.now();
    const minutes = Math.round((end - token.startedAt) / 6000) / 10;
    for (const [label, w] of Object.entries(after.windows)) {
      const b = token.before.windows[label];
      if (!b || b.resetsAt !== w.resetsAt || (w.resetsAt && w.resetsAt <= after.at)) continue;   // reset in between: not attributable
      const used = b.left - w.left;
      if (!(used >= -ROUNDING)) continue;   // a jump up without a reset: something else happened
      added.push({ at: this.now(), provider: token.provider, model, effort, mode, label, used: Math.max(0, used), ...(minutes > 0 ? { minutes } : {}) });
    }
    if (!added.length) return [];
    const oldest = this.now() - KEEP_DAYS * DAY;
    this.list = [...this.list.filter(o => o.at >= oldest), ...added].slice(-MAX_OBSERVATIONS);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeStateJson(this.file, this.list);
    } catch { /* a help for later choices; never stops the work */ }
    return added;
  }

  // Points of `label` one run takes, as a range: { lo, hi, n } from runs of the same AI, model, effort and mode; null below
  // MIN_OBSERVATIONS. A run recorded before the 2026-11-26 correction on Astra or Sol is scaled by its factor, once.
  estimate({ provider, model = null, effort = null, mode = 'plan' }, label) {
    const key = keyOf({ provider, model, effort, mode });
    const seen = this.list.filter(o => keyOf(o) === key && o.label === label)
      .map(o => o.used * (o.at < CORRECTED_AT && CORRECTION[o.model] ? CORRECTION[o.model] : 1)).sort((a, b) => a - b);
    if (seen.length < MIN_OBSERVATIONS) return null;
    const at = q => seen[Math.min(seen.length - 1, Math.max(0, Math.round(q * (seen.length - 1))))];
    return { lo: Math.max(0, at(0.25) - ROUNDING), hi: at(0.75) + ROUNDING, n: seen.length };
  }

  // Points of a window one MINUTE of this AI and model takes, whatever the effort or mode, for dispatch (costs.js quotaBurn): the
  // middle of the runs that say how long they took, in the window that runs out fastest. null below MIN_OBSERVATIONS such runs.
  // Observations from before runs were timed carry no minutes and are left out (that includes every one the 11-26 correction scales).
  // label: that window only (quota-map.js).
  perMinute(provider, model = null, label = null) {
    const byLabel = new Map();
    for (const o of this.list) {
      if (o.provider !== provider || (o.model ?? null) !== (model ?? null) || !(o.minutes > 0) || (label && o.label !== label)) continue;
      (byLabel.get(o.label) || byLabel.set(o.label, []).get(o.label)).push(o.used / o.minutes);
    }
    let best = null;
    for (const values of byLabel.values()) {
      if (values.length < MIN_OBSERVATIONS) continue;
      values.sort((a, b) => a - b);
      const mid = values.length % 2 ? values[(values.length - 1) / 2] : (values[values.length / 2 - 1] + values[values.length / 2]) / 2;
      if (!best || mid > best.value) best = { value: mid, n: values.length };
    }
    return best;
  }

  // The AI and model pairs with a perMinute figure, for comparing them (costs.js).
  measured(label = null) {
    const seen = new Map();
    for (const o of this.list) if (o.minutes > 0) seen.set(o.provider + ' ' + (o.model ?? ''), { provider: o.provider, model: o.model ?? null });
    return [...seen.values()].map(m => ({ ...m, perMinute: this.perMinute(m.provider, m.model, label) })).filter(m => m.perMinute);
  }
}

function snapshot(reading) {
  if (!reading || reading.status !== 'ok' || !Array.isArray(reading.windows) || !Number.isFinite(reading.at)) return null;
  const windows = {};
  for (const w of reading.windows) {
    if (!w || typeof w.label !== 'string' || !Number.isFinite(w.usedPercent)) continue;
    windows[w.label] = { left: 100 - w.usedPercent, resetsAt: Number.isFinite(w.resetsAt) ? w.resetsAt : null };
  }
  return { at: reading.at, windows };
}

function load(file) {
  try {
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(v) ? v.filter(o => o && typeof o.provider === 'string' && typeof o.label === 'string' && Number.isFinite(o.used) && Number.isFinite(o.at))
      .map(o => (o.minutes === undefined || (Number.isFinite(o.minutes) && o.minutes > 0) ? o : (({ minutes, ...rest }) => rest)(o))) : [];
  } catch { return []; }
}

// ---- the shadow view of one dispatch ------------------------------------------------------------------------------------------
// candidates: [{ provider, model, effort?, mode? }]; windowsOf(provider): the live windows ([{label, left, hours}], fresh and not yet
// reset; null when unknown); usage: a QuotaUsage; queue: the work already lined up, [{ name, provider, model, effort?, mode? }],
// in the order it would run; billing(provider): 'metered' | 'subscription'; cashOf(job): estimated yuan of one run, or null.
// For each candidate: { provider, model, cash, windows: [{label, left, use, after}], displaced, unknown }.
//   displaced: the names of lined-up jobs on the same AI that fit in a window now but would not after this run ({ surely, maybe }),
//   counted once even when several windows would turn them away.
function shadow(candidates, { windowsOf = () => null, usage = null, queue = [], billing = () => 'subscription', cashOf = () => null } = {}) {
  return candidates.map(job => {
    const out = { provider: job.provider, model: job.model ?? null, effort: job.effort ?? null };
    if (billing(job.provider) === 'metered') {
      const cash = cashOf(job);
      return { ...out, cash: cash === null ? { kind: 'unknown' } : { amount: Math.round(cash * 100) / 100, currency: 'CNY', kind: 'estimate' },
        windows: [], displaced: { surely: [], maybe: [] } };
    }
    out.cash = { amount: 0, currency: 'CNY', kind: 'included' };   // inside a paid plan: no new money, only quota
    const windows = windowsOf(job.provider);
    if (!windows || !windows.length) return { ...out, windows: [], displaced: null, unknown: '没有新鲜的额度读数' };
    const lined = queue.filter(q => q.provider === job.provider);
    const surely = new Set(), maybe = new Set();
    const rows = [];
    let missing = null;
    for (const w of windows) {
      const use = usage ? usage.estimate(job, w.label) : null;
      if (!use) { missing = '还不知道它跑一次用多少额度'; rows.push({ label: w.label, left: w.left, use: null, after: null }); continue; }
      rows.push({ label: w.label, left: w.left, use: [use.lo, use.hi], after: [Math.max(0, w.left - use.hi), Math.max(0, w.left - use.lo)] });
      // The lined-up jobs that still fit with the whole window, then with what this run would leave (best and worst case).
      const needs = lined.map(q => ({ name: q.name, use: usage.estimate(q, w.label) }));
      if (needs.some(n => !n.use)) { missing = missing || '排着的活还不知道用多少额度'; continue; }
      const fits = (budget, pick) => { const ok = new Set(); let left = budget; for (const n of needs) { const u = pick(n.use); if (u <= left) { left -= u; ok.add(n.name); } } return ok; };
      const keepLo = fits(w.left, u => u.lo), keepHi = fits(w.left, u => u.hi);
      const afterBest = fits(w.left - use.lo, u => u.lo), afterWorst = fits(w.left - use.hi, u => u.hi);
      for (const name of keepHi) if (!afterBest.has(name)) surely.add(name);
      for (const name of keepLo) if (!afterWorst.has(name) && !surely.has(name)) maybe.add(name);
    }
    return { ...out, windows: rows, displaced: missing ? null : { surely: [...surely], maybe: [...maybe].filter(n => !surely.has(n)) },
      ...(missing ? { unknown: missing } : {}) };
  });
}

// One sentence for a person (or the planning AI) about one candidate's view.
function words(view, name = view.provider) {
  if (view.cash?.kind === 'estimate') return name + '：按量付费，这次约 ¥' + view.cash.amount + '。';
  if (view.cash?.kind === 'unknown') return name + '：按量付费，这次花多少还估不出来。';
  if (view.unknown) return name + '：订阅内不另花钱；' + view.unknown + '，暂时说不出会不会挤掉后面的活。';
  const d = view.displaced;
  if (!d.surely.length && !d.maybe.length) return name + '：订阅内不另花钱，重置前排着的活都还够用。';
  return name + '：订阅内不另花钱，但重置前' + (d.surely.length ? '会挤掉「' + d.surely.join('」「') + '」' : '')
    + (d.maybe.length ? (d.surely.length ? '，' : '') + '可能挤掉「' + d.maybe.join('」「') + '」' : '') + '。';
}

// Where the shadow views are kept, next to what was really chosen, to compare later (bounded, newest last).
class ShadowLog {
  constructor(file, { now = () => Date.now(), max = 500 } = {}) { Object.assign(this, { file, now, max }); }
  add(entry, chosen, views, task = null) {
    const line = { at: this.now(), entry, chosen: chosen ? { provider: chosen.provider, model: chosen.model ?? null } : null,
      ...(task ? { task } : {}), views };
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      let lines = [];
      try { lines = fs.readFileSync(this.file, 'utf8').split('\n').filter(Boolean); } catch { /* a new file */ }
      lines.push(JSON.stringify(line));
      fs.writeFileSync(this.file, lines.slice(-this.max).join('\n') + '\n', { mode: 0o600 });
    } catch { /* never stops the work */ }
    return line;
  }
}

module.exports = { QuotaUsage, ShadowLog, shadow, words, snapshot, CORRECTED_AT, CORRECTION, MIN_OBSERVATIONS };

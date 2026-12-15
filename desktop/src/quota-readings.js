'use strict';

const TTL = 5 * 60 * 1000;
const THROTTLE_BELOW = 50;
// A reading older than this is not used to weigh one AI against another (2026-11-30): it may no longer say what is left. Asking for
// work refreshes it in the background (forRouting), so the next choice has it again.
const STALE_MS = 60 * 60 * 1000;

// The windows that still say something: one whose reset time has passed has come back since it was read, so its old balance is
// dropped (it is not "nearly used up" any more) rather than believed.
function liveWindows(reading, now = Date.now()) {
  if (reading?.status !== 'ok' || !Array.isArray(reading.windows)) return [];
  return reading.windows.filter(w => w && Number.isFinite(w.usedPercent) && !(w.resetsAt && w.resetsAt <= now));
}

function tightestWindow(reading, now = Date.now()) {
  const list = liveWindows(reading, now);
  return list.length ? list.reduce((a, w) => w.usedPercent > a.usedPercent ? w : a) : null;
}

const hoursTo = (w, now) => w.resetsAt ? Math.max(0, (w.resetsAt - now) / 3600000) : null;

// { left, hours, label } of the tightest live window, as before, plus every live window ({label, left, hours}) and when it was read.
// at: when the reading was taken; older than STALE_MS -> null (unknown), never a guess.
function quotaOf(reading, now = Date.now(), at = reading?.at ?? null) {
  if (Number.isFinite(at) && now - at > STALE_MS) return null;
  const w = tightestWindow(reading, now);
  if (!w) return null;
  const windows = liveWindows(reading, now).map(x => ({ label: x.label, left: 100 - x.usedPercent, hours: hoursTo(x, now) }));
  return { left: 100 - w.usedPercent, hours: hoursTo(w, now), label: w.label, windows, ...(Number.isFinite(at) ? { at } : {}) };
}

class QuotaReadings {
  #entries = new Map();
  #notified = new Map();

  constructor(load, now = Date.now) {
    this.load = load;
    this.now = now;
  }

  read(id, force = false) {
    const entry = this.#entries.get(id) || {};
    // A failed vendor reading can open a sign-in prompt. Only an explicit refresh retries it.
    if (!force && entry.result && (entry.result.status !== 'ok' || this.now() - entry.at < TTL)) {
      return Promise.resolve(entry.result);
    }
    if (entry.pending) return entry.pending;
    this.#entries.set(id, entry);
    entry.pending = Promise.resolve().then(() => this.load(id)).then(result => {
      entry.at = this.now();
      entry.result = result;
      return result;
    }).finally(() => {
      delete entry.pending;
      if (!entry.result) this.#entries.delete(id);
    });
    return entry.pending;
  }

  readFresh(id, minIntervalMs = 30000) {
    const entry = this.#entries.get(id);
    if (entry?.pending) return entry.pending;
    if (!entry?.result) return this.read(id);
    if (entry.result.status !== 'ok') return Promise.resolve(entry.result);
    const interval = Number.isFinite(minIntervalMs) && minIntervalMs >= 0 ? minIntervalMs : 30000;
    if (this.now() - entry.at >= interval) return this.read(id, true);
    return Promise.resolve(entry.result);
  }

  forRouting(ids) {
    const out = {};
    for (const id of ids) {
      const entry = this.#entries.get(id);
      // an old good reading is refreshed in the background for the next choice; a failed one waits for the person (see read)
      if (entry?.result?.status === 'ok' && !entry.pending && this.now() - entry.at >= TTL) this.read(id).catch(() => {});
      const quota = quotaOf(entry?.result, this.now(), entry?.at);
      if (quota) out[id] = quota;
    }
    return out;
  }

  // The last reading as it is (with when it was taken), for QuotaUsage; null when there is none.
  reading(id) {
    const entry = this.#entries.get(id);
    return entry?.result && typeof entry.result === 'object' ? { ...entry.result, at: entry.at } : null;
  }

  low(id) {
    const entry = this.#entries.get(id);
    if (!entry || (Number.isFinite(entry.at) && this.now() - entry.at > STALE_MS)) return null;
    const w = tightestWindow(entry.result, this.now());
    if (!w || 100 - w.usedPercent >= THROTTLE_BELOW) return null;
    return { left: 100 - w.usedPercent, resetsAt: w.resetsAt, label: w.label };
  }

  lowReadings() {
    const out = [];
    for (const [id, entry] of this.#entries) {
      const low = this.low(id);
      if (low) out.push({ ...low, id, at: entry.at });
    }
    return out;
  }

  throttled(ids, lifted, notify) {
    const out = [];
    for (const id of ids) {
      const low = this.low(id);
      if (!low || lifted(id)) continue;
      out.push(id);
      const window = low.resetsAt || 'none';
      if (this.#notified.get(id) !== window) {
        this.#notified.set(id, window);
        notify(id, low);
      }
    }
    return out;
  }
}

module.exports = { QuotaReadings, quotaOf, liveWindows, STALE_MS };

'use strict';

const TTL = 5 * 60 * 1000;
const THROTTLE_BELOW = 50;

function tightestWindow(reading) {
  if (reading?.status !== 'ok' || !Array.isArray(reading.windows) || !reading.windows.length) return null;
  return reading.windows.reduce((a, w) => w.usedPercent > a.usedPercent ? w : a);
}

function quotaOf(reading, now = Date.now()) {
  const w = tightestWindow(reading);
  return w && { left: 100 - w.usedPercent, hours: w.resetsAt ? Math.max(0, (w.resetsAt - now) / 3600000) : null, label: w.label };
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

  forRouting(ids) {
    const out = {};
    for (const id of ids) {
      const quota = quotaOf(this.#entries.get(id)?.result, this.now());
      if (quota) out[id] = quota;
    }
    return out;
  }

  low(id) {
    const w = tightestWindow(this.#entries.get(id)?.result);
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

module.exports = { QuotaReadings, quotaOf };

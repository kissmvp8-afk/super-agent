'use strict';
// One admission queue for the desktop's swarm calls. Independent providers never wait behind
// a saturated one. A session (including its tool turns) occupies one channel until it settles.
const { MAX } = require('./swarm');
const { canonical } = require('./providers');
const { isRateOrQuotaError } = require('./provider-relay');
const { configOf } = require('./transports/http-transport');
const REST = 30_000;
const initial = id => id === 'kimi' ? 1 : 2;
const cancelled = () => Object.assign(new Error('已取消排队中的模型调用'), { aborted: true });

// Optional deployment setting. Only the port can differ. The primary's key never leaves its origin.
// Bind the opt-in to the exact primary URL, protocol and model so a later settings change disables it.
function replicaPorts(primary, setting) {
  if (!primary || !setting) return [];
  try {
    const { baseUrl, protocol, model, ports } = JSON.parse(setting);
    if (primary.baseUrl !== baseUrl || primary.model !== model || primary.protocol !== protocol || !Array.isArray(ports)) return [];
    const url = new URL(baseUrl);
    if (!['127.0.0.1', '[::1]'].includes(url.hostname)) return [];
    const port = Number(url.port || (url.protocol === 'https:' ? 443 : 80));
    return [...new Set(ports.filter(p => Number.isInteger(p) && p > 0 && p <= 65535 && p !== port))].slice(0, MAX - 1);
  } catch { return []; }
}

function replicaConfig(primary, port) {
  const url = new URL(primary.baseUrl);
  url.port = String(port);
  return configOf({ ...primary, baseUrl: url.href });
}

class ModelChannels {
  constructor({ now = Date.now } = {}) {
    this.now = now;
    this.queue = [];
    this.running = new Set();
    this.providers = new Map();
  }

  state(id) {
    let pool = this.providers.get(id);
    const now = this.now();
    if (!pool || (!pool.busy && now - pool.last >= REST)) {
      pool = { limit: initial(id), busy: 0, last: now, until: 0, resting: new Map() };
      this.providers.set(id, pool);
    }
    return pool;
  }

  capacity(provider) {
    return this.state(canonical(provider)).limit;
  }

  run({ provider, request, folder, signal, limits, replicas = [] }, execute) {
    return new Promise((resolve, reject) => {
      if (signal?.aborted) return reject(cancelled());
      const job = { id: canonical(provider), request, folder, signal, limits, replicas, execute, resolve, reject };
      job.cancel = () => {
        const i = this.queue.indexOf(job);
        if (i !== -1) this.queue.splice(i, 1);
        reject(cancelled());
      };
      signal?.addEventListener('abort', job.cancel, { once: true });
      this.queue.push(job);
      this.drain();
    });
  }

  available(job) {
    const pool = this.state(job.id);
    const limit = job.replicas.length ? job.replicas.length + 1 : pool.limit;
    if (pool.busy >= limit) return false;
    const { width, projectCap, constrained } = job.limits();
    if (pool.busy && (constrained || this.now() < pool.until)) return false;
    let project = 0, same = 0;
    const taken = new Set();
    for (const running of this.running) {
      if (running.folder === job.folder) {
        project++;
        if (running.request === job.request) same++;
      }
      if (running.id === job.id) taken.add(running.port);
    }
    if (same >= (width || 1) || (projectCap > 0 && job.folder && project >= projectCap)) return false;
    if (job.replicas.length) {
      // Each explicitly connected process has its own single execution slot.
      const free = [0, ...job.replicas].filter(p => !taken.has(p));
      const healthy = free.find(p => !(pool.resting.get(p) > this.now()));
      if (healthy == null && (pool.busy || !free.length)) return false;
      job.port = healthy ?? 0;
    } else job.port = 0;
    return true;
  }

  drain() {
    for (const job of [...this.queue]) {
      let error;
      try { if (!this.available(job)) continue; } catch (e) { error = e; }
      const index = this.queue.indexOf(job);
      if (index < 0) continue; // Cancelled while reading live limits.
      this.queue.splice(index, 1);
      job.signal?.removeEventListener('abort', job.cancel);
      if (error) { job.reject(error); continue; }
      const pool = this.state(job.id);
      this.running.add(job);
      pool.busy++;
      this.start(job, pool).then(job.resolve, job.reject);
    }
  }

  async start(job, pool) {
    try {
      await Promise.resolve(); // Complete admission before a synchronous failure can re-enter drain.
      if (job.signal?.aborted) throw cancelled();
      const result = await job.execute(job.port);
      // Grow only when successful calls fill the current capacity and more work is actually waiting.
      if (!job.replicas.length && job.id !== 'kimi' && this.now() >= pool.until && pool.busy >= pool.limit &&
          this.queue.some(q => q.id === job.id)) pool.limit = Math.min(MAX, pool.limit + 1);
      return result;
    } catch (error) {
      if (!job.signal?.aborted && !error?.aborted) {
        if (isRateOrQuotaError(error)) {
          pool.limit = 1;
          pool.until = this.now() + REST;
        }
        if (job.replicas.length) pool.resting.set(job.port, this.now() + REST);
      }
      throw error;
    } finally {
      this.running.delete(job);
      pool.busy--;
      pool.last = this.now();
      this.drain();
    }
  }
}

module.exports = { ModelChannels, replicaPorts, replicaConfig };

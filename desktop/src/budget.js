'use strict';

// Local calendar months, in yuan. Completed AI runs are already in usage.json. Reservations keep
// simultaneous approvals and a rental still running across a restart visible to the next quote.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { billingOf, rateOf } = require('./costs');

const MINUTE = 60000;
const cents = value => Math.round(value * 100);
const money = value => '¥' + Number(value.toFixed(2));
const maximum = (rate, ms) => Math.ceil(rate * ms / MINUTE * 100 - 1e-9) / 100;

class MonthlyBudget {
  constructor(file, { runs = () => [], now = Date.now, changed = () => {}, warn = () => {} } = {}) {
    Object.assign(this, { file, runs, now, changed, warn });
    this.pending = new Map();
    try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); }
    catch (error) {
      if (error.code !== 'ENOENT') throw new Error('月度账单暂时读不到，请检查账单文件再启动');
      this.data = { limit: null, warned: null, charges: [] };
    }
  }

  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }

  setLimit(value) {
    if (value !== null && (typeof value !== 'number' || value < 0 || !Number.isSafeInteger(cents(value))
      || Math.abs(cents(value) / 100 - value) > 1e-9)) throw new Error('请填以元为单位的金额，最多两位小数；留空表示不设上限');
    this.data.limit = value;
    this.save();
    this.update();
  }

  totals() {
    const now = this.now();
    const d = new Date(now);
    const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const next = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    const month = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    const overlap = (from, until) => Math.max(0, Math.min(next, until) - Math.max(start, from));
    let used = 0, reserved = 0;
    for (const run of this.runs()) {
      if (run.budgetId || billingOf(run.provider) !== 'metered' || run.at < start) continue;
      used += overlap(run.at - run.ms, run.at) / MINUTE * rateOf(run.provider, run.model);
    }
    for (const c of this.data.charges) {
      const until = c.ended ?? (c.start + c.ms);
      used += overlap(c.start, Math.min(now, until)) / MINUTE * c.rate;
      if (c.ended == null) reserved += overlap(Math.max(c.start, now), until) / MINUTE * c.rate;
    }
    const limit = this.data.limit;
    return { month, spent: cents(used) / 100, reserved: cents(reserved) / 100, limit,
      reached: limit !== null && cents(used) >= cents(limit) };
  }

  terms(amount) {
    const { month, limit, spent, reserved, reached } = this.totals();
    const exceeds = limit !== null && (reached || cents(spent + reserved + amount) > cents(limit));
    return { key: JSON.stringify([month, limit, exceeds]), exceeds, words: exceeds ? '本次可能超出本月 ' + money(limit) + ' 上限，仅这一次需要额外放行。' : '' };
  }

  view() {
    return { ...this.totals(), pending: [...this.pending.values()].map(({ id, label, amount }) => {
      const terms = this.terms(amount);
      return { id, label, amount, version: terms.key, words: terms.words };
    }) };
  }

  update() {
    const v = this.totals();
    if (v.limit > 0 && cents(v.spent) * 5 >= cents(v.limit) * 4 && this.data.warned !== v.month) {
      this.data.warned = v.month;
      this.save();
      this.warn('本月已用约 ' + money(v.spent) + '，花钱上限是 ' + money(v.limit) + '。');
    }
    this.changed();
  }

  begin(rate, ms, version) {
    if (!Number.isFinite(rate) || rate < 0 || !Number.isFinite(ms) || ms <= 0) throw new Error('请先填写价格和最长运行时间');
    if (version !== this.terms(maximum(rate, ms)).key) throw new Error('预算已变化，请重新确认这一次的费用');
    const id = randomUUID();
    const start = this.now();
    this.data.charges = this.data.charges.filter(c => (c.ended ?? c.start + c.ms) > start - 62 * 86400000);
    this.data.charges.push({ id, start, rate, ms, ended: null });
    this.save();
    this.update();
    return id;
  }

  finish(id) {
    const c = this.data.charges.find(item => item.id === id);
    if (!c || c.ended != null) return;
    c.ended = Math.min(this.now(), c.start + c.ms);
    this.save();
    this.update();
  }

  async runAI(id, prompt, options, { name, timeout, run, usage }) {
    const mode = options.mode || 'plan';
    let charge = null;
    if (billingOf(id) === 'metered') {
      const label = [options.purpose, name, options.model, '最长 ' + Number((timeout / MINUTE).toFixed(1)) + ' 分钟'].filter(Boolean).join(' · ');
      charge = await this.ask(label, rateOf(id, options.model), timeout, options.signal);
    }
    const started = this.now();
    let ok = false;
    try {
      options.onStart?.();
      const result = await run(id, prompt, options);
      ok = true;
      return result;
    } finally {
      usage.record(id, options.model ?? null, mode, this.now() - started, ok, charge);
      if (charge) this.finish(charge);
    }
  }

  ask(label, rate, ms, signal) {
    if (signal?.aborted) return Promise.reject(new Error('已取消这次付费'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const cancel = () => this.answer(id, false);
      this.pending.set(id, { id, label, rate, ms, amount: maximum(rate, ms), resolve, reject, signal, cancel });
      signal?.addEventListener('abort', cancel, { once: true });
      this.update();
    });
  }

  answer(id, allow, version) {
    const p = this.pending.get(id);
    if (!p) throw new Error('这次付费请求已结束');
    // Synchronous check and reservation. A stale screen cannot approve different terms.
    const charge = allow ? this.begin(p.rate, p.ms, version) : null;
    this.pending.delete(id);
    p.signal?.removeEventListener('abort', p.cancel);
    if (allow) p.resolve(charge);
    else p.reject(Object.assign(new Error('已取消这次付费'), { aborted: true }));
    this.changed();
  }

  cancelWaiting() { for (const id of this.pending.keys()) this.answer(id, false); }
}

module.exports = { MonthlyBudget, maximum };

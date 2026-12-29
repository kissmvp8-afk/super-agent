'use strict';
const { writeStateJson } = require('./state-json');

// Local calendar months, in yuan. Completed AI runs are already in usage.json. Reservations keep
// simultaneous approvals and a rental still running across a restart visible to the next quote.
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { billingOf, rateOf, tokenCost } = require('./costs');

const MINUTE = 60000;
const EXPOSURE = Symbol('exposure');
const cents = value => Math.round(value * 100);
const money = value => '¥' + Number(value.toFixed(2));
const maximum = (rate, ms) => Math.ceil(rate * ms / MINUTE * 100 - 1e-9) / 100;

// What kind of work a run was, for comparing token use: its purpose without the project's name or a request number.
function purposeKind(purpose, folder) {
  if (typeof purpose !== 'string' || !purpose.trim()) return null;
  const project = typeof folder === 'string' ? require('node:path').basename(folder) : null;
  const parts = purpose.split(' · ').map(p => p.trim()).filter(Boolean);
  const kept = parts.filter((p, i) => !(i === 0 && parts.length > 1 && (p === project || parts.length > 2)) && !/^(?:r-)?[0-9a-z]{6,}(?:-[0-9a-z]+)*$/i.test(p));
  return (kept.join(' · ') || parts.at(-1)).slice(0, 40);
}

class MonthlyBudget {
  constructor(file, { runs = () => [], now = Date.now, changed = () => {}, warn = () => {} } = {}) {
    Object.assign(this, { file, runs, now, changed, warn });
    this.pending = new Map();
    this.data = { limit: null, warned: null, charges: [] };
    this.error = null;
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (!Array.isArray(saved.charges) || !(saved.limit === null || (Number.isFinite(saved.limit) && saved.limit >= 0))
          || saved.charges.some(c => !c || !Number.isFinite(c.start) || !Number.isFinite(c.rate) || !Number.isFinite(c.ms))) throw new Error('invalid budget');
      this.data = saved;
    }
    catch (error) {
      if (error.code !== 'ENOENT') this.error = '月度账单暂时读不到，付费任务已暂停。请恢复账单后重新打开软件。';
    }
  }

  save(next) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    writeStateJson(this.file, next);
    this.data = next;
  }

  setLimit(value) {
    if (this.error) throw new Error(this.error);
    if (value !== null && (typeof value !== 'number' || value < 0 || !Number.isSafeInteger(cents(value))
      || Math.abs(cents(value) / 100 - value) > 1e-9)) throw new Error('请填以元为单位的金额，最多两位小数；留空表示不设上限');
    this.save({ ...this.data, limit: value });
    this.update();
  }

  totals(byProject = null) {
    const now = this.now();
    const d = new Date(now);
    const start = new Date(d.getFullYear(), d.getMonth(), 1).getTime();
    const next = new Date(d.getFullYear(), d.getMonth() + 1, 1).getTime();
    const month = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
    const overlap = (from, until) => Math.max(0, Math.min(next, until) - Math.max(start, from));
    let used = 0, reserved = 0;
    const count = (amount, project) => {
      used += amount;
      if (byProject && project) byProject.set(project, (byProject.get(project) || 0) + amount);
    };
    for (const run of this.runs()) {
      if (!Number.isFinite(run.at) || !Number.isFinite(run.ms) || run.budgetId || billingOf(run.provider) !== 'metered' || run.at < start) continue;
      if (Number.isFinite(run.tokenCost)) { if (run.at < next) count(run.tokenCost, run.project); continue; }
      count(overlap(run.at - run.ms, run.at) / MINUTE * rateOf(run.provider, run.model), run.project);
    }
    for (const c of this.data.charges) {
      if (Number.isFinite(c.tokenCost)) {
        if (c.ended >= start && c.ended < next) count(c.tokenCost, c.project);
        continue;
      }
      if (c.reserve != null && c.ended == null && now < c.start + c.ms) {
        reserved += c.reserve;
        continue;
      }
      const until = c.ended ?? (c.start + c.ms);
      count(overlap(c.start, Math.min(now, until)) / MINUTE * c.rate, c.project);
      if (c.ended == null) reserved += overlap(Math.max(c.start, now), until) / MINUTE * c.rate;
    }
    const limit = this.data.limit;
    const out = { month, spent: cents(used) / 100, reserved: cents(reserved) / 100, limit,
      reached: limit !== null && cents(used) >= cents(limit) };
    out[EXPOSURE] = cents(used + reserved);
    return out;
  }

  spendingByProject() {
    const amounts = new Map();
    this.totals(amounts);
    return id => amounts.get(id) || 0;
  }

  terms(amount, totals = this.totals()) {
    if (this.error) return { key: null, exceeds: true, words: this.error };
    const { month, limit, spent, reserved, reached } = totals;
    const exceeds = limit !== null && (reached || cents(spent + reserved + amount) > cents(limit));
    const exposure = Number.isFinite(totals[EXPOSURE]) ? totals[EXPOSURE] : cents(spent + reserved);
    return { key: JSON.stringify([month, limit, exceeds, exposure]), exceeds, words: exceeds ? '本次可能超出本月 ' + money(limit) + ' 上限，仅这一次需要额外放行。' : '' };
  }

  view() {
    const totals = this.totals();
    return { ...totals, error: this.error, pending: [...this.pending.values()].map(({ id, label, amount }) => {
      const terms = this.terms(amount, totals);
      return { id, label, amount, version: terms.key, words: terms.words };
    }) };
  }

  update() {
    const v = this.totals();
    if (v.limit > 0 && cents(v.spent) * 5 >= cents(v.limit) * 4 && this.data.warned !== v.month) {
      this.save({ ...this.data, warned: v.month });
      this.warn('本月已用约 ' + money(v.spent) + '，花钱上限是 ' + money(v.limit) + '。');
    }
    this.changed();
  }

  reserveValidation(approval, rate, ms, version, project) {
    if (!approval) throw Error('缺少复验审批');
    const key = JSON.stringify([approval, rate, ms, version, project]);
    const prior = this.data.charges.find(c => c.validation === key);
    if (prior) return { id: prior.id, created: false };
    if (this.terms(maximum(rate, ms)).exceeds) throw Error('复验费用超出预算');
    return { id: this.begin(rate, ms, version, project, null, key), created: true };
  }

  begin(rate, ms, version, project = null, reserve = null, validation = null) {
    if (this.error) throw new Error(this.error);
    if (!Number.isFinite(rate) || rate < 0 || !Number.isFinite(ms) || ms <= 0) throw new Error('请先填写价格和最长运行时间');
    if (version !== this.terms(reserve ?? maximum(rate, ms)).key) throw new Error('预算已变化，请重新确认这一次的费用');
    const id = randomUUID();
    const start = this.now();
    const charges = this.data.charges.filter(c => (c.ended ?? c.start + c.ms) > start - 62 * 86400000);
    charges.push({ id, ...(validation ? { validation } : {}), start, rate, ms, ended: null, ...(reserve != null ? { reserve } : {}), ...(project ? {project} : {}) });
    this.save({ ...this.data, charges });
    this.update();
    return id;
  }

  finish(id, elapsedMs = null, amount = null) {
    const c = this.data.charges.find(item => item.id === id);
    if (!c || c.ended != null) return;
    const ended = Math.min(this.now(), c.start + c.ms, Number.isFinite(elapsedMs) && elapsedMs >= 0 ? c.start + elapsedMs : Infinity);
    this.save({ ...this.data, charges: this.data.charges.map(item => item.id === id ? { ...item, ended, ...(amount != null ? { tokenCost: amount } : {}) } : item) });
    this.update();
  }

  async runAI(id, prompt, options, { name, timeout, run, usage }) {
    const mode = options.mode || 'plan';
    const prices = id === 'openai-compat' ? options.http?.prices : null;
    let charge = null;
    const checkCancelled = () => {
      if (!options.signal?.aborted) return;
      if (charge) this.finish(charge, 0);
      throw Object.assign(new Error('已取消'), { aborted: true });
    };
    checkCancelled();
    if (billingOf(id) === 'metered') {
      // Within the month's limit (or with none set) a metered AI works as before; only a call that could pass the limit waits for the user.
      const rate = rateOf(id, options.model);
      // Estimate one input token per request byte for approval. Settle at the reported usage, never at this reservation.
      let reserve = null;
      if (prices) {
        const { MAX_REQUEST, MAX_OUTPUT } = require('./transports/http-transport');
        const { MAX_TURNS } = require('./transports/http-agent-loop');
        const turns = ['write', 'review'].includes(mode) ? MAX_TURNS : 1;
        const input = Math.max(prices.input, prices.cached ?? 0, prices.cacheWrite ?? 0);
        reserve = Math.ceil(turns * (MAX_REQUEST * input + MAX_OUTPUT * prices.output) / 10000) / 100;
      }
      const terms = this.terms(reserve ?? maximum(rate, timeout));
      const folder = options.activity?.folder || options.folder;
      const project = folder ? require('./attention').projectId(folder) : null;
      if (!terms.exceeds) charge = this.begin(rate, timeout, terms.key, project, reserve);
      else {
        const label = [options.purpose, name, options.model, '最长 ' + Number((timeout / MINUTE).toFixed(1)) + ' 分钟'].filter(Boolean).join(' · ');
        const waiting = options.approvalSignal && options.signal
          ? AbortSignal.any([options.approvalSignal, options.signal]) : options.approvalSignal || options.signal;
        charge = await this.ask(label, rate, timeout, waiting, project, reserve);
      }
      checkCancelled();
    }
    const started = this.now();
    let ok = false, result = null, failure = null;
    try {
      options.onStart?.();
      result = await run(id, prompt, options);
      ok = true;
      return result;
    } catch (error) { failure = error; throw error; } finally {
      const tokens = result?.tokens ?? failure?.tokens ?? null;
      const amount = tokenCost(tokens, prices);
      try {
        usage.record(id, options.model ?? null, mode, this.now() - started, ok, charge, {
          tokens, tokenCost: amount, repair: options.flowRepair, promptChars: typeof prompt === 'string' ? prompt.length : null,
          kind: purposeKind(options.purpose, options.activity?.folder || options.folder),
          detail: failure && !failure.aborted ? failure.detail : null,
          effort: result?.effort || options.effortRecord || null,
          request: options.request || options.activity?.request || (usage.flowReport && options.flowRequest) || null,
        });
      } catch { /* usage statistics cannot replace a result or its error */ }
      finally { if (charge) this.finish(charge, null, amount); }
    }
  }

  ask(label, rate, ms, signal, project = null, reserve = null) {
    if (this.error) return Promise.reject(new Error(this.error));
    if (signal?.aborted) return Promise.reject(new Error('已取消这次付费'));
    const id = randomUUID();
    return new Promise((resolve, reject) => {
      const cancel = () => this.answer(id, false);
      this.pending.set(id, { id, label, rate, ms, project, reserve, amount: reserve ?? maximum(rate, ms), resolve, reject, signal, cancel });
      signal?.addEventListener('abort', cancel, { once: true });
      this.update();
    });
  }

  answer(id, allow, version) {
    const p = this.pending.get(id);
    if (!p) throw new Error('这次付费请求已结束');
    // Synchronous check and reservation. A stale screen cannot approve different terms.
    const charge = allow ? this.begin(p.rate, p.ms, version, p.project, p.reserve) : null;
    this.pending.delete(id);
    p.signal?.removeEventListener('abort', p.cancel);
    if (allow) p.resolve(charge);
    else p.reject(Object.assign(new Error('已取消这次付费'), { aborted: true }));
    this.changed();
  }

  cancelWaiting() { for (const id of this.pending.keys()) this.answer(id, false); }
}

module.exports = { MonthlyBudget, maximum, purposeKind };

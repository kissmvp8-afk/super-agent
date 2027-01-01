'use strict';
const { writeStateJson } = require('./state-json');
const { quotaOf } = require('./quota-readings');
// 派活和成本: the least money for the best result, without asking the user anything (docs/desktop-costs.md).
//
//   * the money goes into judgement: chores (config, formatting, scripts, simple pages) are written by cheap models; planning, the
//     final check and second opinions use the strongest. Cheap ones do, expensive ones check;
//   * cheap first, then up: a module whose checks keep failing is taken over by a STRONGER AI (rescue order below);
//   * two kinds of cost: a subscription's quota comes back at a set time, so one that resets soon and still has a lot left is used
//     first (and the work rotates between subscriptions); pay-as-you-go (DeepSeek, GLM) is real money but cheap, the workhorse
//     for chores;
//   * the user's own scorecard: how each AI did on each kind of work HERE (track-record.js) gradually replaces
//     the public rankings in providers.js; a kind of work nobody has a record for yet gets one try-out by an AI without a record.
//
// The user sees only a weekly bill (spent, saved, who did best) and one dial: 省钱 / 均衡 / 质量优先, default 均衡.
//
// Prices are ESTIMATES: a rough API-equivalent price per minute of an agent run, used to compare models and to show "about ¥x". The
// app never sees the real invoice; subscriptions cost nothing extra per run, only quota (and quotaBurn below counts that quota).

const fs = require('node:fs');
const path = require('node:path');

const MODES = Object.freeze(['save', 'balanced', 'quality']);
const MODE_WORDS = Object.freeze({ save: '省钱', balanced: '均衡', quality: '质量优先' });
const DEFAULT_MODE = 'balanced';

const BILLING = Object.freeze({
  claude: 'subscription', codex: 'subscription', antigravity: 'subscription', kimi: 'subscription', grok: 'subscription',
  deepseek: 'metered', glm: 'metered', 'openai-compat': 'metered',
});

// tier: 1 cheap, 2 middle, 3 strong. rate: about how many yuan one minute of an agent run costs at the official API prices.
// Recomputed 2026-12-14 from the December official prices (the user's 「模型评价核对与补全（2026-12）」): each model's cost of one task
// and minutes per task on the Artificial Analysis leaderboard (both at the official list price and the highest thinking level, read
// 2026-12-12), cost / minutes at ¥6.7 to the dollar. A minute costs about the same at every thinking level of a model (a higher
// level takes more minutes, not dearer ones), so the levels of one model share a rate. Grok 4.7 is cheap per token but spends
// many tokens: $12.43 a task against Opus 5.5's $10.04, so its minute is dearer than Opus's (the user). GLM-5.3 Flash is not on the
// leaderboard: a tenth of GLM-5.4, as its official price is (¥0.8/¥2.8 against ¥8/¥28 per million tokens). Kimi K3.1's minute is
// cheap but its plan's window empties in 10–20 minutes of work: quotaBurn counts that.
//   claude   haiku 5.5 $1.87 / 14.6 min · sonnet 5.5 $10.02 / 32.4 · opus 5.5 $10.04 / 24.8
//            (2026-12-22: the sonnet / opus aliases now run Sonnet 5.6 / Opus 5.6, released 2026-12-21 at the same price per token as
//            5.5: $2/$10 and $4/$20 a million, platform.claude.com/docs/en/about-claude/pricing. The leaderboard has no task cost or
//            minutes for them yet, so their rates stay the 5.5 ones; Anthropic says both cost less a task than 5.5 at Medium effort.)
//   codex    gpt-6-luna $0.20 / 8.4 · gpt-6.2-sol $1.01 / 12.2 · gpt-6.3-astra $6.13 / 12.5 (the program's default counts as Astra)
//   gemini   hydrogen $3.16 / 13.6 · neon $6.44 / 20.7          kimi k3.1 pro $3.68 / 40.1          grok 4.7 $12.43 / 17.4
//   deepseek v4.1 flash $0.60 / 10.9 · v4 pro $1.77 / 18.0 (its off-peak price: on weekdays 01–04 and 06–10 UTC, 9–12 and 14–18 in
//            Malaysia, DeepSeek charges double; the rate stays at the off-peak one so a choice does not change with the hour)
//   glm      5.4 $5.08 / 14.1
const { prices: PRICES, models: MODELS, handoff: HANDOFF } = require('./catalog-loader').catalog;
const UNKNOWN_PRICE = Object.freeze({ tier: 2, rate: 2.0 });
// The Claude hard preset: "saved" compares with running everything on it, and a failed first pass is priced in its minutes.
const TOP_RATE = PRICES.claude[MODELS.claude.hard].rate;

function priceOf(provider, model) {
  const table = PRICES[provider];
  if (!table) return UNKNOWN_PRICE;
  return table[model === undefined || model === null ? 'null' : model] || table.null || UNKNOWN_PRICE;
}
const tierOf = (provider, model) => priceOf(provider, model).tier;
// Per million tokens in yuan. The normalized input includes reads and cache creation.
function tokenCost(tokens, prices) {
  if (!tokens || tokens.partial || !prices) return null;
  const { input, output, cached = 0, cacheWrite = 0 } = tokens;
  if (![input, output, cached, cacheWrite].every(n => Number.isSafeInteger(n) && n >= 0) || cached + cacheWrite > input) return null;
  const total = (input - cached - cacheWrite) * prices.input + output * prices.output +
    cached * (prices.cached ?? prices.input) + cacheWrite * (prices.cacheWrite ?? prices.input);
  return Number.isFinite(total) && total >= 0 ? total / 1e6 : null;
}
// 流程对照报告 only. Exact input/output list prices quoted above (¥/million, $1 = ¥6.7).
// No per-minute fallback or default model. Unlisted cache prices cannot be inferred from input.
const CNY_PER_USD = 6.7;
const TOKEN_PRICES = new Map([
  ['claude:sonnet', { input: 13.4, output: 67 }],
  ['claude:opus', { input: 26.8, output: 134 }],
  ['glm:zhipuai/glm-5.3-flash', { input: 0.8, output: 2.8 }],
  ['glm:zhipuai/glm-5.4', { input: 8, output: 28 }],
]);
function equivalentCost(run) {
  if (Number.isFinite(run.tokenCost) && run.tokenCost >= 0) return run.tokenCost; // settled direct API price
  const prices = TOKEN_PRICES.get(run.provider + ':' + run.model);
  if (!prices || (run.tokens?.cached && prices.cached == null) || (run.tokens?.cacheWrite && prices.cacheWrite == null)) return null;
  return tokenCost(run.tokens, prices);
}
const rateOf = (provider, model) => priceOf(provider, model).rate;
const billingOf = provider => BILLING[provider] || 'subscription';

// ---- quota burn: how fast a subscription model eats its plan ------------------------------------------------------------------
// A subscription costs no new money per run, but one model can empty a window in a quarter of an hour (Kimi K3.1, 2026-12) while
// another lasts all day. The burn is points of the window per minute of work: measured once quota-value.js has MIN_OBSERVATIONS
// timed runs of that AI and model (QuotaUsage.perMinute); before that, estimated from the official API price, through "how many yuan
// of API price one point of a window is worth" taken from what is measured: the same AI's other models first, then a known figure
// for that plan (QUOTA_PRIOR), then the other subscriptions. With nothing to go on, no burn is counted.
let quotaUsage = null;
function useQuotaUsage(usage) { quotaUsage = usage || null; }
// Kimi K3.1: its 5-hour window runs out after 10–20 minutes of agent work (HN, Kimi K3.1 Pro thread; 「模型评价核对与补全」): about
// 15 minutes of its default model.
const QUOTA_PRIOR = Object.freeze({ kimi: Object.freeze({ model: null, windowMinutes: 15 }) });
const BURN_REF = 2;   // points a minute that make a subscription minute count double (a window gone in 50 minutes of work)
const MAX_BURN = 50;
const median = list => { const s = [...list].sort((a, b) => a - b); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
function quotaBurn(provider, model = null) {
  if (billingOf(provider) === 'metered') return null;
  const own = quotaUsage?.perMinute?.(provider, model ?? null);
  if (own) return { perMinute: Math.min(MAX_BURN, own.value), source: 'measured', n: own.n };
  const rate = rateOf(provider, model);
  // yuan of API price per point of a window, for each measured pair
  const worth = (quotaUsage?.measured?.() || []).filter(m => m.perMinute.value > 0)
    .map(m => ({ provider: m.provider, yuan: rateOf(m.provider, m.model) / m.perMinute.value }));
  const same = worth.filter(w => w.provider === provider);
  const prior = QUOTA_PRIOR[provider];
  const yuan = same.length ? median(same.map(w => w.yuan))
    : prior ? rateOf(provider, prior.model) * prior.windowMinutes / 100
    : worth.length ? median(worth.map(w => w.yuan)) : null;
  if (!(yuan > 0)) return null;
  return { perMinute: Math.min(MAX_BURN, rate / yuan), source: same.length ? 'same-plan' : prior ? 'prior' : 'other-plans' };
}
const burnFactor = (provider, model) => { const b = quotaBurn(provider, model); return b ? 1 + b.perMinute / BURN_REF : 1; };

// Effective marginal cost per minute for routing decisions:
//   - metered APIs cost real out-of-pocket cash at their API rate;
//   - an already-paid subscription with >=50% quota resetting within 24h has near-zero marginal cost (use it or lose it);
//   - a subscription running low is penalized to conserve scarce quota for high-judgment tasks;
//   - a subscription model that eats its plan fast (quotaBurn) counts as dearer.
function effectiveRate(provider, model, quota = null) {
  const rate = rateOf(provider, model);
  if (billingOf(provider) === 'metered') return rate;
  const urgency = quotaUrgency(quota);
  if (urgency > 0) return 0.01;
  const burn = burnFactor(provider, model);
  if (urgency === -2) return rate * 1.2 * burn;
  if (urgency === -1) return rate * 0.6 * burn;
  return rate * 0.3 * burn;
}

// ---- kinds of work ---------------------------------------------------------------------------------------------------------------
// What a module is, from its name and what it does, by plain keywords (the outline is written in Chinese, sometimes with English).
const KINDS = Object.freeze([
  { id: 'ui', name: '界面', words: /界面|页面|前端|样式|布局|按钮|弹窗|网页|组件|动画|图表|\bui\b|css|html|react|vue|frontend|screen|page/i },
  { id: 'test', name: '测试', words: /测试|单测|用例|断言|\btests?\b|e2e|spec/i },
  { id: 'data', name: '数据', words: /数据库|数据表|存储|导入|导出|统计|报表|爬|采集|清洗|迁移|\bsql\b|csv|excel|database|schema|etl/i },
  { id: 'docs', name: '文档', words: /文档|说明|教程|readme|注释|手册|docs?\b/i },
  { id: 'chore', name: '杂活', words: /配置|格式|整理|脚本|打包|部署|安装|日志|重命名|config|lint|format|script|build|deploy|ci\b/i },
  { id: 'logic', name: '功能逻辑', words: /./ },
]);
const KIND_NAME = Object.fromEntries(KINDS.map(k => [k.id, k.name]));

function classify(name, what = '') {
  const text = String(name || '') + ' ' + String(what || '');
  // the name says most about the module; what it does decides only when the name says nothing
  for (const source of [String(name || ''), text]) {
    const found = KINDS.find(k => k.id !== 'logic' && k.words.test(source));
    if (found) return found.id;
  }
  return 'logic';
}

// ---- the scorecard ------------------------------------------------------------------------------------------------------------
const KEEP_DAYS = 90;
const MAX_SAMPLES = 3000;
const DAY = 24 * 3600 * 1000;
const WRITE_KINDS = new Set(['write', 'do']);     // 'do' / 'check': the step names of the templates (做/查)
const CHECK_KINDS = new Set(['review', 'check']);

// One finished module as a sample: who wrote it (the AI it was dispatched to), what kind of work, whether its first check passed,
// how many rounds it took, whether another AI had to take it over, and the estimated cost of every step. null when it is not done.
function sampleOf(request, m, now = Date.now()) {
  if (!m || !Array.isArray(m.steps) || !['accepting', 'done'].includes(m.state)) return null;
  const writer = m.dispatch && m.dispatch.write;
  if (!writer || typeof writer.provider !== 'string') return null;
  const checks = m.steps.filter(s => CHECK_KINDS.has(s.kind) && !s.extra && ['ok', 'changes'].includes(s.outcome));
  const writes = m.steps.filter(s => WRITE_KINDS.has(s.kind));
  let minutes = 0;
  let cost = 0;
  for (const s of m.steps) {
    if (typeof s.started_at !== 'number' || typeof s.finished_at !== 'number') continue;
    const min = Math.max(0, s.finished_at - s.started_at) / 60;
    minutes += min;
    cost += min * rateOf(s.provider, s.model);
  }
  const rescued = Boolean(m.rescuer) || Number(m.rescues) > 0;
  return {
    id: String(request) + ':' + m.index, at: now, provider: writer.provider, model: writer.model === undefined ? null : writer.model,
    kind: classify(m.name, m.what), level: m.level === 'hard' ? 'hard' : 'normal',
    firstPass: !rescued && checks.length > 0 && checks[0].outcome === 'ok',
    rounds: Math.max(1, Number(m.round) || writes.length || 1), rescued,
    minutes: Math.round(minutes * 10) / 10, cost: Math.round(cost * 100) / 100,
  };
}

const { Cells } = require('./score-cells');
const { standing, surer } = require('./track-record');
const { byNameOnly } = require('./providers');

class Scorecard {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.samples = loadSamples(file);
    this.cells = new Cells(file + '.cells', now);
  }

  // A module counts once: a later sample for the same module (a tweak, another round) replaces the earlier one.
  record(sample) {
    if (!sample || typeof sample.id !== 'string' || typeof sample.provider !== 'string') return;
    const oldest = this.now() - KEEP_DAYS * DAY;
    this.samples = this.samples.filter(s => s.id !== sample.id && s.at >= oldest);
    this.samples.push(sample);
    if (this.samples.length > MAX_SAMPLES) this.samples = this.samples.slice(-MAX_SAMPLES);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeStateJson(this.file, this.samples);
    } catch { /* the scorecard is a help; it never stops the work */ }
  }

  // {n, firstPass (0..1), rounds (average), cost (average)} of one AI on one kind of work (any kind when kind is null); since: ms.
  stats(provider, kind = null, since = 0) {
    const list = this.samples.filter(s => s.provider === provider && (!kind || s.kind === kind) && s.at >= since);
    if (!list.length) return { n: 0, firstPass: null, rounds: null, cost: null };
    const sum = key => list.reduce((a, s) => a + (Number(s[key]) || 0), 0);
    return { n: list.length, firstPass: list.filter(s => s.firstPass).length / list.length, rounds: sum('rounds') / list.length,
      cost: sum('cost') / list.length };
  }

  kindsOf(provider) { return [...new Set(this.samples.filter(s => s.provider === provider).map(s => s.kind))]; }

  // The kinds of work the connected AIs have too few records on to judge (fewer than MIN_SAMPLES modules between them): worth an
  // occasional try-out. Nothing to try out with a single AI.
  untried(providerIds) {
    if (providerIds.length < 2) return [];
    return KINDS.map(k => k.id).filter(kind => providerIds.reduce((n, id) => n + this.stats(id, kind).n, 0) < MIN_SAMPLES);
  }

  // One short line for the planning AI: how this AI did here, by kind (only kinds with at least MIN_SAMPLES).
  line(provider) {
    const parts = this.kindsOf(provider).map(kind => ({ kind, ...this.stats(provider, kind) })).filter(s => s.n >= MIN_SAMPLES)
      .sort((a, b) => b.n - a.n).slice(0, 3)
      .map(s => KIND_NAME[s.kind] + ' ' + s.n + ' 个，一次过审 ' + Math.round(s.firstPass * 100) + '%，平均 ' + s.rounds.toFixed(1) + ' 轮');
    return parts.length ? '在你这里的成绩：' + parts.join('；') + '。' : '';
  }
}
const MIN_SAMPLES = 3;

function loadSamples(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(value) ? value.filter(s => s && typeof s.id === 'string' && typeof s.provider === 'string' && typeof s.at === 'number') : [];
  } catch { return []; }
}

// ---- quota: what is left of a subscription, and how soon it comes back -----------------------------------------------------------
// How much using this AI now is worth, from its quota alone: a subscription with a lot left that resets soon is "use it or lose it"
// (positive); one nearly used up is to be spared (negative); pay-as-you-go and unknown quota are neutral (0).
function quotaUrgency(q) {
  if (!q) return 0;
  if (q.left < 15) return -2;
  if (q.left < 50) return -1;
  if (q.hours !== null && q.hours <= 24 && q.left >= 50) return 1;
  return 0;
}

// ---- ordering AIs -------------------------------------------------------------------------------------------------------------
// The prior: how high the public ranking puts this AI for writing (providers.RANKING.write), 0 (last) .. 1 (first).
function prior(provider, ranking) {
  // A user-supplied model has no public quality score. Keep the scale for ranked models stable.
  if (ranking.at(-1) === 'openai-compat') ranking = ranking.slice(0, -1);
  const at = ranking.indexOf(provider);
  return at < 0 ? 0 : 1 - at / Math.max(1, ranking.length - 1);
}

// How good an AI is at writing, 0..1: the public ranking at first, the user's own first-pass rate more and more with every sample.
function quality(provider, model, { ranking = [], scorecard = null, kind = null } = {}) {
  const base = 0.6 * prior(provider, ranking) + 0.4 * (tierOf(provider, model) - 1) / 2;
  const own = scorecard ? scorecard.stats(provider, kind) : { n: 0 };
  if (!own.n) return base;
  const weight = own.n / (own.n + MIN_SAMPLES);
  return (1 - weight) * base + weight * own.firstPass;
}

// 出错先自救, cheap first then up: the AIs that may take a module over, in the order to try them. Every one is offered with its strong
// model, so taking over is always a step up. 质量优先 and 均衡 try the best first (均衡 prefers a subscription that resets soon among
// near equals); 省钱 prefers expiring-soon subscriptions (zero marginal cash) and cheap metered models first.
function orderHelpers(helpers, { mode = DEFAULT_MODE, ranking = [], scorecard = null, quotas = {} } = {}) {
  const scored = helpers.map((h, i) => {
    const q = quality(h.provider, h.model, { ranking, scorecard });
    const urgency = quotaUrgency(quotas[h.provider]);
    const rate = effectiveRate(h.provider, h.model, quotas[h.provider] || null);
    return { h, i, q, urgency, rate };
  });
  const key = mode === 'save' ? s => s.rate - s.q * 0.5 : mode === 'quality' ? s => -s.q : s => -(s.q + 0.08 * s.urgency);
  return scored.sort((a, b) => key(a) - key(b) || a.i - b.i).map(s => s.h);
}

// What a job is expected to cost on a task, in yuan per usual minute of work: its rate, at this AI's own pace and number of tries here
// (track-record.js), and what a failed first check costs (doing it over, and the independent review again), weighed by the dial.
function expectedCost(job, cell, cells, mode, { quotas = {}, reviewRate = 0, record = standing(cells, cell, job) } = {}) {
  const base = effectiveRate(job.provider, job.model, quotas[job.provider] || null) * record.minutes * record.writes;
  const rework = TOP_RATE * ({ save: 1, balanced: 3, quality: 8 }[mode] || 3);
  const reviewPenalty = cell.role === 'write' && reviewRate > 0 ? reviewRate * 0.4 : 0;
  return base + (1 - record.mean) * (rework + reviewPenalty);
}
function helperOrders(helpers, cells, mode, { quotas = {} } = {}) {
  const orders = {};
  if (!cells?.available || helpers.length < 2 || !cells.rows.size) return orders;
  for (const { id: kind } of KINDS)
    for (const difficulty of ['light', 'normal', 'hard', 'unknown'])
      for (const role of ['write', 'review']) {
        const cell = { kind, difficulty, role };
        const costs = helpers.map(h => {
          const record = standing(cells, cell, h);
          return record.weight >= MIN_SAMPLES ? expectedCost(h, cell, cells, mode, { quotas, record }) : Infinity;
        });
        // Preserve unsupported candidates' original positions (no exploration or forced cold starts).
        const supported = helpers
          .map((h, i) => ({ h, i }))
          .filter(({ i }) => Number.isFinite(costs[i]))
          .sort((a, b) => costs[a.i] - costs[b.i]);
        let picked = 0;
        if (supported.length > 1)
          orders[[kind, difficulty, role].join('/')] = helpers.map((h, i) =>
            Number.isFinite(costs[i]) ? supported[picked++].h.provider : h.provider
          );
      }
  return orders;
}
// Whether the records speak for giving the work to `other` instead (2026-12-22, the user: a clear difference only, never luck):
// 'better': almost surely better here; 'cheaper': clearly cheaper and almost surely about as good. null: leave it.
const SURE = 0.85;
function reasonToMove(incumbent, other, mode) {
  const a = incumbent.record, b = other.record;
  if (!(other.cost < incumbent.cost)) return null;
  // an AI without a record here may only step in for one that clearly fails, and not with a weaker model
  if (b.weight < 1 && tierOf(other.job.provider, other.job.model) < tierOf(incumbent.job.provider, incumbent.job.model)) return null;
  if (a.n + b.n >= MIN_SAMPLES && surer(b, a) >= SURE) return 'better';
  if (mode !== 'quality' && b.weight >= MIN_SAMPLES && other.cost < 0.85 * incumbent.cost && surer(b, a, -0.1) >= SURE) return 'cheaper';
  return null;
}
// tiers (difficulty.js modelTiers): the writer's model follows the module's level, so only that model of each AI is weighed.
// moves: {write|review: {from, to, why, was, now}} where the records moved the work, for the card and for the habits (main.js).
function recommend(module, candidates, cells, mode, pinned = {}, { quotas = {}, tiers = null } = {}) {
  const task = { kind: module.score_kind || classify(module.name, module.what), difficulty: module.difficulty || 'unknown' };
  const jobs = { ...module.dispatch };
  if (!jobs.write || !jobs.review || !cells?.available) return task;
  const moves = {};
  const extraProviders = new Set(Object.values(jobs.extra || {}).map(job => job.provider));
  for (const role of ['write', 'review']) {
    // Older ledgers return only the role id. Keep their assignment until we can tell whether it fixed a model.
    if (pinned[role] || (module.fixed_dispatch?.includes(role) ?? module.roles?.[role])) continue;
    const original = jobs[role];
    const opposite = jobs[role === 'write' ? 'review' : 'write'].provider;
    let eligible = candidates.filter(j => j.provider !== opposite && (!byNameOnly(j.provider) || j.provider === original.provider) &&
      (role !== 'write' || j.provider === original.provider || !extraProviders.has(j.provider)));
    if (role === 'write' && tiers) {
      const level = eligible.filter(j => tiers[j.provider] && (j.model ?? null) === (tiers[j.provider][task.difficulty] ?? null));
      if (level.length) eligible = level;
    }
    if (!eligible.length) continue;
    if (!eligible.some(j => j.provider === original.provider && j.model === original.model)) {
      // A budget or quota limit ruled the proposed model out. Preserve its intended tier among feasible replacements.
      const tier = tierOf(original.provider, original.model);
      const distance = job => Math.abs(tierOf(job.provider, job.model) - tier);
      jobs[role] = eligible.reduce((best, job) => distance(job) < distance(best) ? job : best);
    }
    const cell = { ...task, role };
    const reviewRate = role === 'write'
      ? effectiveRate(jobs.review.provider, jobs.review.model, quotas[jobs.review.provider] || null)
      : 0;
    const weigh = job => {
      const record = standing(cells, cell, job);
      return { job, record, cost: expectedCost(job, cell, cells, mode, { quotas, reviewRate, record }) };
    };
    const incumbent = weigh(jobs[role]);
    let best = null;
    for (const job of eligible) {
      const other = weigh(job), why = reasonToMove(incumbent, other, mode);
      if (why && (!best || other.cost < best.cost)) best = { ...other, why };
    }
    if (!best) continue;
    jobs[role] = best.job;
    const seen = ({ n, good }) => ({ n, good });
    moves[role] = { from: incumbent.job, to: best.job, why: best.why, was: seen(incumbent.record), now: seen(best.record) };
  }
  return { ...task, write: jobs.write, review: jobs.review, ...(Object.keys(moves).length ? { moves } : {}) };
}
// Short single-judgment helper (one word, phrase, or small JSON): a fast, cheap model (Haiku, Hydrogen, Flash), obeying the
// dispatch dial and live subscription quotas.
const TEXT_PROVIDERS = Object.freeze(['claude', 'codex', 'kimi']);
const LIGHT_METERED = Object.freeze(['glm', 'deepseek']);
const OTHER_SUBS = Object.freeze(['antigravity', 'grok']);
// Try the catalog's preferred substitute first, subject to the same quota and budget checks.
function pickQuickJob(availableIds, { mode = DEFAULT_MODE, quotas = {}, modelFor = () => null, feasible = () => true, fallback = null, handoffFrom = null } = {}) {
  const usable = new Set(availableIds || []);
  const jobOf = id => {
    if (!usable.has(id)) return null;
    const job = { provider: id, model: modelFor(id, 'light') };
    return feasible(job) ? job : null;
  };
  const heir = handoffFrom && HANDOFF[handoffFrom] && jobOf(HANDOFF[handoffFrom]);
  if (heir) return { ...heir, handoff: { from: handoffFrom } };
  if (mode === 'save') {
    const expiringText = TEXT_PROVIDERS.filter(id => quotaUrgency(quotas[id]) > 0).map(jobOf).find(Boolean);
    if (expiringText) return expiringText;
    const cheapMetered = LIGHT_METERED.map(jobOf).find(Boolean);
    if (cheapMetered) return cheapMetered;
    const restText = [...TEXT_PROVIDERS]
      .sort((a, b) => effectiveRate(a, modelFor(a, 'light'), quotas[a] || null) - effectiveRate(b, modelFor(b, 'light'), quotas[b] || null))
      .map(jobOf).find(Boolean);
    if (restText) return restText;
    const other = [...OTHER_SUBS]
      .sort((a, b) => effectiveRate(a, modelFor(a, 'light'), quotas[a] || null) - effectiveRate(b, modelFor(b, 'light'), quotas[b] || null))
      .map(jobOf).find(Boolean);
    return other || fallback;
  }
  const byUrgency = list => [...list]
    .map((id, i) => ({ id, i, u: quotaUrgency(quotas[id]) }))
    .sort((a, b) => b.u - a.u || a.i - b.i)
    .map(x => x.id);
  for (const group of [byUrgency(TEXT_PROVIDERS), byUrgency(OTHER_SUBS), LIGHT_METERED]) {
    const picked = group.map(jobOf).find(Boolean);
    if (picked) return picked;
  }
  return fallback;
}
// Same-provider escalation before burning all retries into an expensive cross-AI rescue: think harder first, then a stronger model
// Round 2 raises effort (in 省钱 only for a repeated problem). Round 3 switches to the hard preset if feasible,
// otherwise it tries raising effort again. A null effort means unchanged.
const STAGNANT_RE = /注意：上一轮排查后依然出现相同问题|相同体检报错已连续出现/;
function escalateWrite({ provider, model, effort = null, round = 1, prompt = '' } = {}, { modelFor, raiseEffort = null, feasible = () => true, mode = DEFAULT_MODE } = {}) {
  const same = { model, effort: null };
  if (!provider || typeof modelFor !== 'function' || round < 2) return same;
  const normal = modelFor(provider, 'normal');
  const hard = modelFor(provider, 'hard');
  const stagnant = STAGNANT_RE.test(String(prompt || ''));
  const raise = (m, e) => (typeof raiseEffort === 'function' ? raiseEffort(provider, m, e) : null);
  const upgradable = hard && hard !== normal && model === normal;
  if (round >= 3 && upgradable && feasible({ provider, model: hard })) return { model: hard, effort: null };
  if (round === 2 && mode === 'save' && !stagnant) return same;
  const once = raise(model, effort);
  const next = round >= 3 && once ? raise(model, once) || once : once;
  return next && feasible({ provider, model, effort: next }) ? { model, effort: next } : same;
}
// The model alone (older callers): only a stronger model, never a thinking level.
function escalateWriteModel(step = {}, options = {}) {
  return escalateWrite(step, { ...options, raiseEffort: null }).model;
}
// 小改动快车道: which preset level writes and which checks, by the dial. Cheap ones do, expensive ones check.
function fastLevels(mode = DEFAULT_MODE) {
  if (mode === 'save') return { write: 'normal', review: 'normal' };
  if (mode === 'quality') return { write: 'hard', review: 'hard' };
  return { write: 'normal', review: 'hard' };
}

// What the planning AI is told about an AI's cost (appended to its strengths): how it is paid for and, for a subscription, what is left.
function costNote(provider, q) {
  if (provider === 'openai-compat') return '按量计费，按服务商返回的 Token 和已填单价核算。只放在用户点名要它的位置，别的模块分给其他 AI。';
  if (billingOf(provider) === 'metered') return '费用：按量付费，便宜，适合多干杂活。';
  if (!q) return '费用：订阅制（额度用完要等重置）。';
  const back = q.hours === null ? '' : q.hours < 1 ? '，不到 1 小时后重置' : q.hours < 48 ? '，约 ' + Math.round(q.hours) + ' 小时后重置'
    : '，约 ' + Math.round(q.hours / 24) + ' 天后重置';
  const advice = quotaUrgency(q) > 0 ? '，快重置了，优先多用' : quotaUrgency(q) < 0 ? '，少派一些' : '';
  return '费用：订阅制，额度剩 ' + Math.round(q.left) + '%' + back + advice + '。';
}

// The planning AI's rules for handing modules out, by the dial; untried: kinds of work worth one try-out (Scorecard.untried).
function policy(mode = DEFAULT_MODE, { untried = [], metered = false } = {}) {
  const lines = [];
  if (mode === 'save') {
    lines.push('用户选了「省钱」：能用便宜的模型就用便宜的，按量付费的便宜模型优先写代码；只有容易出错、需要仔细设计的模块才用质量高的模型。');
    lines.push('检查（review）用质量中等以上的模型，不必用最贵的。');
  } else if (mode === 'quality') {
    lines.push('用户选了「质量优先」：写代码和检查都用质量高的模型，花费不是首要考虑。');
  } else {
    lines.push('用户选了「均衡」：钱花在判断上。杂活（改配置、整理格式、写脚本、照常见做法就能做的简单页面）用便宜的模型写；难的、容易出错的模块用质量高的模型写。');
    lines.push('便宜的干、贵的审：review 一律用质量高的模型，即使写的是便宜模型。');
  }
  lines.push('订阅制的 AI 额度会定时重置：快重置、还剩很多的优先多派；额度快用完的少派。几家订阅轮着用，不要都压在一家。');
  if (metered && mode !== 'quality') lines.push('按量付费的 AI（DeepSeek、智谱）便宜，适合当主力干杂活。');
  lines.push('软件会按每个模块的难度、工作类别和岗位核对同类成绩。证据不足时按模块需要选模型。');
  if (untried.length) {
    lines.push('这几类活还缺成绩：' + untried.map(k => KIND_NAME[k] || k).join('、') + '。这次大纲里可以挑其中一个不难的模块，交给一家还没做过这类活的 AI 写'
      + '（仍由质量高的模型检查），用来积累成绩；最多一个模块。');
  }
  return lines;
}

// ---- the weekly bill --------------------------------------------------------------------------------------------------------------
// From the runs the app counted (usage.js) and the scorecard, the last 7 days: what pay-as-you-go cost (about), how many runs went on
// subscriptions, what it would have cost on the most expensive model throughout (saved), and who did best (first-pass rate, >= 2 samples).
function weeklyBill(runs, scorecard, { now = Date.now(), names = {} } = {}) {
  const since = now - 7 * DAY;
  const week = (runs || []).filter(r => r && r.at >= since);
  let metered = 0;
  let equivalent = 0;
  let baseline = 0;
  const subs = {};
  for (const r of week) {
    const min = (Number(r.ms) || 0) / 60000;
    const cost = r.tokenCost ?? min * rateOf(r.provider, r.model);
    equivalent += cost;
    baseline += min * TOP_RATE;
    if (billingOf(r.provider) === 'metered') {
      metered += cost;
    } else {
      const s = subs[r.provider] || (subs[r.provider] = { runs: 0, minutes: 0 });
      s.runs += 1;
      s.minutes += min;
    }
  }
  let best = null;
  if (scorecard) {
    for (const id of new Set(scorecard.samples.filter(s => s.at >= since).map(s => s.provider))) {
      const s = scorecard.stats(id, null, since);
      if (s.n < 2) continue;
      if (!best || s.firstPass > best.firstPass || (s.firstPass === best.firstPass && s.n > best.n)) best = { provider: id, ...s };
    }
  }
  const round = n => Math.round(n * 100) / 100;
  return {
    runs: week.length, spent: round(metered), equivalent: round(equivalent), saved: round(Math.max(0, baseline - equivalent)),
    subscriptions: Object.entries(subs).map(([provider, s]) => ({ provider, name: names[provider] || provider, runs: s.runs, minutes: Math.round(s.minutes) })),
    best: best && { provider: best.provider, name: names[best.provider] || best.provider, modules: best.n,
      firstPass: Math.round(best.firstPass * 100), rounds: Math.round(best.rounds * 10) / 10 },
  };
}

pickQuickJob.HANDOFF = HANDOFF;
module.exports = { tokenCost, equivalentCost, MODES, MODE_WORDS, DEFAULT_MODE, BILLING, PRICES, KINDS, KIND_NAME, TOP_RATE, MIN_SAMPLES, priceOf, tierOf, rateOf, billingOf, effectiveRate,
  CNY_PER_USD, median,
  useQuotaUsage, quotaBurn, QUOTA_PRIOR, BURN_REF,
  expectedCost, helperOrders, recommend, pickQuickJob, escalateWrite, escalateWriteModel, classify, sampleOf, Scorecard, quotaOf, quotaUrgency, quality, orderHelpers, fastLevels, costNote, policy, weeklyBill };

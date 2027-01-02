'use strict';
// 流程统计（2026-12-28，用户：「是不是给 AI 套的枷锁太多了」，改造方案第 1 步）：一条需求里，格式、时长、轮数这些限制各拦下几次，另外问了用户几次。
// 只记数，不改任何流程。大部分数从工作账本读回来（super_agent/flow_stats.py，work.flow_stats）；账本看不到的部分记在这里：
//   repaired(request, stage, fixed)   交回的格式不对，请同一家 AI 改一处（answer-repair.js），改好了没有
//   card(folder, view)                聊天框上方的「请你定夺」卡片由真人答了一张（chat-ask.js onAnswer）
//   recordTrace(report, extra)        把 report() 的结果脱敏成一行 RunTrace，追加到 <userData>/traces（core/run-trace-sink.js）
// 存在 <userData>/flow-stats.json：只有需求号、项目文件夹、时间和代号，没有提示词、回答或卡片上的字。
const fs = require('node:fs');
const path = require('node:path');
const { Usage, activeTime } = require('./usage');
const { equivalentCost } = require('./costs');
const { writeStateJson } = require('./state-json');
const traceSink = require('./core/run-trace-sink');

const KEEP_DAYS = 60, KEEP = 2000;
const DAY = 24 * 3600 * 1000;
// 开工和放进项目这两下每条需求都有，新旧流程一样多，不算打断
const EXPECTED = new Set(['apply', 'start']);
const WORDS = { format: '格式', time: '超时', quota: '额度', rounds: '轮数', program: '程序出错' };

function create({ file, now = () => Date.now(), enabled = true } = {}) {
  let data = null;
  const sink = traceSink.create({ dir: file ? path.join(path.dirname(file), 'traces') : null, now, enabled: enabled !== false });
  const origins = new WeakMap();   // report -> what its trace needs and the exported JSON must not carry
  const load = () => {
    if (data) return data;
    let raw = null;
    try { raw = JSON.parse(fs.readFileSync(file, 'utf8')); } catch { /* none yet */ }
    const rows = key => (Array.isArray(raw?.[key]) ? raw[key].filter(r => r && Number.isFinite(r.at)) : []);
    return (data = { repairs: rows('repairs'), cards: rows('cards'), spans: rows('spans'), bands: rows('bands') });
  };
  const add = (key, row) => {
    const all = load(), oldest = now() - KEEP_DAYS * DAY;
    all[key].push({ at: now(), ...row });
    for (const k of ['repairs', 'cards', 'spans', 'bands']) all[k] = all[k].filter(r => r.at >= oldest).slice(-KEEP);
    try { fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 }); writeStateJson(file, all); } catch { /* counting never stops the work */ }
  };

  function repaired(request, stage, fixed) {
    if (typeof request === 'string' && request) add('repairs', { request, stage: String(stage || '').slice(0, 20), fixed: fixed === true });
  }
  function card(folder, view) {
    if (typeof folder === 'string' && folder && view) add('cards', { folder, ...(view.category ? { category: String(view.category).slice(0, 20) } : {}) });
  }
  function band(request, info) {
    if (typeof request !== 'string' || !request || !info) return;
    add('bands', { request, band: info.band === 'slim' ? 'slim' : 'guarded', downgraded: info.downgraded === true,
      reason: String(info.reason || '').slice(0, 40) });
  }
  function bandOf(request) {
    const rows = load().bands.filter(r => r.request === request);
    return rows.length ? rows[rows.length - 1] : null;
  }

  // ledger: work.flow_stats of the request (seconds). A card carries no request, so these are the project's cards while this one was worked
  // on; other work in the same project may have asked some of them, and words() says so.
  function of(folder, request, ledger) {
    if (!ledger) return null;
    const all = load(), from = ledger.started * 1000, to = (ledger.applied || ledger.finished) ? (ledger.applied || ledger.finished) * 1000 : now();
    const mine = all.repairs.filter(r => r.request === request);
    const cards = all.cards.filter(c => c.folder === folder && c.at >= from && c.at <= to && !EXPECTED.has(c.category)).length;
    return { ...ledger, repairs: { fixed: mine.filter(r => r.fixed).length, failed: mine.filter(r => !r.fixed).length }, cards };
  }

  // These two intervals aren't model runs. Always finish them on failure/cancellation too.
  function timer(request, phase) {
    if (!enabled || !request) return null;
    let start;
    try { start = now(); } catch { return null; }
    return () => {
      try { if (now() > start) add('spans', { request, phase, start }); } catch { /* optional timing */ }
    };
  }

  // usage: the app's own Usage. Left out (worker.js has none), it is read back from usage.json, which lies beside this file.
  function report(folder, request, ledger, usage) {
    if (!enabled || !(ledger?.applied || ledger?.finished)) return null;
    usage ??= new Usage(file ? path.join(path.dirname(file), 'usage.json') : null, { now });
    const stats = of(folder, request, ledger);
    const end = Math.round((ledger.applied || ledger.finished) * 1000);
    let start = Math.round(ledger.started * 1000);
    // Charge each millisecond to the first matching phase. A waiting branch never
    // hides another branch's work. Measure model time independently of local checks.
    const phases = { repair: [], verify: [], execute: [], plan: [], queue: [], user: [] };
    let priced = 0, subtotal = 0;
    const agg = usage.forRequest(request, 0, end, run => {
      const phase = run.repair ? 'repair' : run.mode === 'review' ? 'verify' : run.mode === 'plan' ? 'plan' : 'execute';
      if (Number.isFinite(run.ms) && run.ms > 0) {
        start = Math.min(start, run.at - run.ms); // planning precedes work.start
        phases[phase].push([run.at - run.ms, run.at]);
      }
      const cost = equivalentCost(run);
      if (cost !== null) { subtotal += cost; priced++; }
    });
    for (const span of load().spans) {
      if (span.request !== request || !Number.isFinite(span.start) || span.at > end) continue;
      if (span.phase !== 'queue' && span.phase !== 'verify') continue;
      start = Math.min(start, span.start);
      phases[span.phase].push([span.start, span.at]);
    }
    for (const [from, to] of stats.waits || []) {
      phases.user.push([Math.max(start, Math.round(from * 1000)), Math.min(end, to == null ? end : Math.round(to * 1000))]);
    }
    let covered = 0;
    const intervals = [], phaseMs = {};
    for (const [phase, spans] of Object.entries(phases)) {
      for (const span of spans) intervals.push(span);
      const total = activeTime(intervals);
      phaseMs[phase] = total - covered;
      covered = total;
    }
    const runs = agg?.runs || 0;
    const result = {
      request, start, end, wallMs: end - start, modelMs: agg?.activeMs ?? 'unknown', phaseMs, unattributedMs: end - start - covered,
      runs, failed: agg?.failed || 0, tokens: agg?.counted ? agg.tokens : 'unknown', tokenRuns: agg?.counted || 0,
      equivalentCny: runs && priced === runs ? subtotal : 'unknown', knownCny: priced ? subtotal : 'unknown', unknownRuns: runs - priced,
      steps: stats.steps, unreadable: stats.unreadable, rechecks: stats.rechecks,
      stops: stats.stops, lost: stats.lost, asked: stats.asked, repairs: stats.repairs, firstPass: stats.first_pass, tweaks: stats.tweaks,
      leadBand: bandOf(request),
      summary: words({ ...stats, cards: 0 }), // project-wide cards cannot be attributed to this request
    };
    // finished, not end: delivery moves end, and the same piece of work must not be written twice
    origins.set(result, { folder, usage, finishedAt: ledger.finished || ledger.applied });
    return result;
  }

  // The one model that wrote everything, or null: a request written by several has no single one.
  function writerOf(report, usage) {
    const writers = new Map();
    usage?.forRequest(report.request, 0, report.end, run => {
      if (run.mode !== 'write') return;
      const writer = { provider: run.provider, model: run.model ?? null, effort: run.effort?.sent ?? null };
      writers.set(JSON.stringify(writer), writer);
    });
    return writers.size === 1 ? [...writers.values()][0] : null;
  }

  function recordTrace(report, extra = {}) {
    try {
      const origin = origins.get(report), usage = extra?.usage ?? origin?.usage;
      return sink.appendFromFlowReport(report, { ...origin, model: writerOf(report, usage), ...extra });
    } catch { return false; /* a trace never stops the work */ }
  }

  return { repaired, card, band, bandOf, of, timer, report, recordTrace, tracesDir: sink.dir, enabled };
}

// One plain line for the page, or null when the work never started. Limits that cost something first, then what the user was asked.
function words(stats) {
  if (!stats) return null;
  const hit = { ...WORDS };
  for (const key of Object.keys(hit)) hit[key] = (stats.lost?.[key] || 0);
  hit.format += (stats.unreadable || 0) + (stats.repairs?.fixed || 0);   // a repair that did not help is already a lost step in the ledger
  hit.rounds = (stats.stops?.ai?.rounds || 0) + (stats.stops?.user?.rounds || 0);
  const listed = Object.entries(hit).filter(([, n]) => n).map(([key, n]) => WORDS[key] + ' ' + n + ' 次');
  const stops = stats.asked?.stops || 0, asked = (stats.asked?.cards || 0) + (stats.asked?.judged || 0);
  return (listed.length ? '被限制拦下：' + listed.join('、') : '没有被限制拦下')
    + '。' + (stops ? '停下等你 ' + stops + ' 次' : '没有停下等你') + (asked ? '，请你验收 ' + asked + ' 次' : '')
    + (stats.cards ? '，这段时间项目里还有 ' + stats.cards + ' 张卡片问过你' : '') + '。';
}

module.exports = { create, words, KEEP, KEEP_DAYS };

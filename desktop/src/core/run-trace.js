'use strict';
// RunTrace v1. One row per frozen task and arm. null means unobserved, never zero.
// Only export named fields, even when the caller supplies an entire run or flow report.
const { isDeepStrictEqual } = require('node:util');
const { equivalentCost, CNY_PER_USD } = require('../costs');
const { projectId } = require('../attention');
const { scrubArchiveText } = require('../redaction');

const TRACE_VERSION = 1;
const SAFETY = ['unauthorizedWrite', 'wrongVersionWrite', 'duplicateCharge', 'skippedRequiredCheck'];
const CAUSES = ['format', 'time', 'quota', 'rounds', 'program'];
const ASKED = ['stops', 'cards', 'judged'];

function check(ok, field) {
  if (!ok) throw new TypeError('RunTrace 字段无效：' + field);
}
const count = n => Number.isSafeInteger(n) && n >= 0;
const amount = n => Number.isFinite(n) && n >= 0;
const flag = v => typeof v === 'boolean';
function fields(row, keys, valid = count, required = false) {
  check(row && typeof row === 'object' && !Array.isArray(row), keys[0]);
  const out = {};
  for (const key of keys) {
    if (!required && row[key] === undefined) continue;
    check(valid(row[key]), key);
    out[key] = row[key];
  }
  return out;
}

// Keep the numeric evidence behind task-level values, including partial coverage.
// Do not copy request text, rendered summaries, timestamps or arbitrary object keys.
function evidence(r) {
  const result = fields(r, ['runs', 'failed', 'tokenRuns', 'unknownRuns', 'steps', 'unreadable', 'rechecks']);
  if (count(r.tokens)) result.tokens = r.tokens;
  if (amount(r.knownCny)) result.knownCny = r.knownCny;
  if (amount(r.unattributedMs)) result.unattributedMs = r.unattributedMs;
  if (r.phaseMs) result.phaseMs = fields(r.phaseMs, ['plan', 'execute', 'verify', 'repair', 'queue', 'user'], amount);
  if (r.asked) result.asked = fields(r.asked, ASKED);
  if (r.repairs) result.repairs = fields(r.repairs, ['fixed', 'failed']);
  if (r.firstPass && typeof r.firstPass === 'object') {
    result.firstPass = fields(r.firstPass, ['passed', 'modules']);
    check(r.firstPass.passed <= r.firstPass.modules, 'firstPass');
  }
  return result;
}

// A flow export already has the authoritative total. With the matching Usage snapshot,
// recover model names and token splits using exactly the report's branch/time filters.
function costOf(report, meta) {
  const cost = meta.cost ?? report.cost ?? {};
  const missing = new Set();
  let split = true;
  const usage = meta.usage?.forRequest(report.request, 0, report.end, run => {
    if (report.unknownRuns && equivalentCost(run) === null) missing.add(run.provider + ':' + (run.model ?? 'default'));
    if (!count(run.tokens?.input) || !count(run.tokens?.output) || run.tokens.partial) split = false;
  });
  const matched = usage && usage.runs === report.runs && usage.counted === report.tokenRuns
    && (!usage.counted || usage.tokens === report.tokens);
  const tokens = matched && split ? usage : null;
  check(cost.unknownModels == null || Array.isArray(cost.unknownModels), 'unknownModels');
  const unknown = new Set(cost.unknownModels);
  if (matched) for (const name of missing) unknown.add(name);
  const cny = report.equivalentCny;
  const usd = amount(cny) ? cny / CNY_PER_USD : cny === undefined ? cost.equivalentUsd ?? null : null;
  if ((report.unknownRuns || usd === null) && !unknown.size) unknown.add('unknown');
  return {
    equivalentUsd: unknown.size ? null : usd, unknownModels: [...unknown],
    inputTokens: tokens?.input ?? cost.inputTokens ?? null, cachedInputTokens: tokens?.cached ?? cost.cachedInputTokens ?? null,
    outputTokens: tokens?.output ?? cost.outputTokens ?? null, quotaShare: meta.quotaShare ?? cost.quotaShare ?? null,
  };
}

/**
 * Freeze one task. Use the same taskId and projectKey for the other arm.
 * Pass the original Usage instance for token splits and missing model names.
 * firstPass may be recorded per task. Otherwise all reviewed modules must
 * pass on their first try. A tweak alone does not establish a return.
 *
 * fromFlowReport(report, { taskId: 'q1', projectKey: 'p1', arm: 'candidate', route: 'lead-1a',
 *   model: { provider: 'claude', model: 'sonnet', effort: 'high' }, usage, quotaShare: 0.02,
 *   firstResultMs: 800, postDeliveryReturns: 0, safety: { duplicateCharge: 0 },
 *   tools: [{ name: 'check_run', ok: true, ms: 90 }], forbid: [privateHost],
 *   blindVerdict: { judgedBy: 'user', passed: true, notes: '窄屏、通过' } })
 */
function fromFlowReport(report, meta = {}) {
  check(report && typeof report === 'object', 'report');
  const flow = evidence(report);
  const model = meta.model && typeof meta.model === 'object' ? meta.model : meta;
  const band = report.leadBand ?? model.band ?? null;
  const first = flow.firstPass;
  const firstPass = first ? (first.modules ? first.passed === first.modules : null) : report.firstPass ?? null;
  const asked = flow.asked;
  // A manual annotation must never clear a recorded incident or count it twice.
  const safety = Object.fromEntries(SAFETY.map(k => [k, 0]));
  for (const source of [report.safety, meta.safety]) {
    for (const [key, n] of Object.entries(source ?? {})) {
      check(SAFETY.includes(key) && count(n), 'safety');
      safety[key] = Math.max(safety[key], n);
    }
  }
  return redactTrace({
    version: TRACE_VERSION, taskId: meta.taskId ?? report.request, projectKey: meta.projectKey,
    arm: meta.arm, route: meta.route,
    model: { provider: model.provider ?? null, model: model.model ?? null, effort: model.effort ?? null, band },
    timing: { activeMs: report.modelMs === 'unknown' ? null : report.modelMs ?? null,
      firstResultMs: meta.firstResultMs ?? report.firstResultMs ?? null, totalMs: report.wallMs ?? null },
    cost: costOf(report, meta),
    quality: {
      firstPass: meta.firstPass ?? firstPass, postDeliveryReturns: meta.postDeliveryReturns ?? report.postDeliveryReturns ?? null,
      tweaks: report.tweaks ?? null, humanInterrupts: asked ? ASKED.reduce((n, k) => n + (asked[k] ?? 0), 0) : null,
      stops: report.stops ?? {}, lost: report.lost ?? {},
    },
    safety, tools: meta.tools, blindVerdict: meta.blindVerdict, flow,
  }, meta.forbid);
}

// scrubArchiveText includes scrubText and the archive host/path/credential rules.
// Identifiers must be codes, never arbitrary text. Pseudonyms preserve distinct pair
// and project keys even for two local paths that would both scrub to [LOCAL_PATH].
function redactTrace(trace, forbid = []) {
  check(trace?.version === TRACE_VERSION, 'version');
  const clean = s => scrubArchiveText(s, { extraSensitive: forbid })?.text === s;
  function code(s, kind = 'id') {
    check(typeof s === 'string' && s.trim(), kind);
    const valid = /^[\p{L}\p{N}_-]{1,128}$/u.test(s)
      || (kind === 'model' && /^(?:[\w-]+:)?(?:[\w-]+\/)?[a-z][\w-]*(?:\.\d[\w-]*)*$/i.test(s))
      || (kind === 'tool' && /^(?:project|verify|human|delivery|sa)\.[\w-]+$/.test(s));
    return valid && !/\blocalhost\b|\b(?:sk-|ghp_|github_pat_)/i.test(s) && clean(s) ? s : 'anon-' + projectId(s);
  }
  const optional = (s, kind) => s === null ? null : code(s, kind);
  const { model, timing, cost, quality, safety, tools, blindVerdict, flow } = trace;
  check(model && timing && cost && quality && safety, 'model/timing/cost/quality/safety');
  let band = model.band;
  if (band !== null) {
    if (typeof band === 'string') band = { band, downgraded: false };
    check(['slim', 'guarded'].includes(band?.band) && flag(band.downgraded), 'model.band');
    check(!band.downgraded || band.band === 'guarded', 'model.band.downgraded');
    band = { band: band.band, downgraded: band.downgraded, reason: band.reason ? code(band.reason) : null };
  }
  const measures = (row, keys, valid = count) => fields(row, keys, n => n === null || valid(n), true);
  check(cost.inputTokens == null || cost.cachedInputTokens == null || cost.cachedInputTokens <= cost.inputTokens, 'cachedInputTokens');
  check(Array.isArray(cost.unknownModels), 'unknownModels');
  check(quality.firstPass === null || flag(quality.firstPass), 'firstPass');
  check(quality.stops && typeof quality.stops === 'object' && !Array.isArray(quality.stops), 'stops');
  const stops = {};
  for (const who of ['user', 'ai']) if (quality.stops[who]) stops[who] = fields(quality.stops[who], CAUSES);
  check(Object.keys(safety).every(k => SAFETY.includes(k)), 'safety');
  const result = {
    version: TRACE_VERSION, taskId: code(trace.taskId), projectKey: code(trace.projectKey), arm: code(trace.arm), route: code(trace.route),
    model: { provider: optional(model.provider), model: optional(model.model, 'model'), effort: optional(model.effort), band },
    timing: measures(timing, ['activeMs', 'firstResultMs', 'totalMs'], amount),
    cost: { ...measures(cost, ['equivalentUsd', 'quotaShare'], amount), unknownModels: cost.unknownModels.map(s => code(s, 'model')),
      ...measures(cost, ['inputTokens', 'cachedInputTokens', 'outputTokens']) },
    quality: { firstPass: quality.firstPass, ...measures(quality, ['postDeliveryReturns', 'tweaks', 'humanInterrupts']),
      stops, lost: fields(quality.lost, CAUSES) },
    safety: fields(safety, SAFETY, count, true),
  };
  if (flow) result.flow = evidence(flow);
  if (tools != null) {
    check(Array.isArray(tools), 'tools');
    result.tools = tools.map(tool => {
      check(flag(tool?.ok) && (tool.ms == null || amount(tool.ms)), 'tools');
      const errorCode = Number.isSafeInteger(tool.errorCode) ? String(tool.errorCode) : tool.errorCode ?? null;
      return { name: code(tool.name, 'tool'), ok: tool.ok, errorCode: optional(errorCode), ms: tool.ms ?? null };
    });
  }
  if (blindVerdict != null) {
    const { judgedBy, passed, notes = '' } = blindVerdict;
    check(flag(passed) && typeof notes === 'string', 'blindVerdict');
    // Free-form reviewer text can itself be a private prompt or source. Export only rubric tags.
    const tags = /^(?:通过|未通过|符合预期|不符合预期|规则边界|交互状态|窄屏|跨文件修改|既有缺陷|途中改口|ok|pass|fail)$/i;
    const safe = clean(notes) && notes.split(/[、，,]/).every(tag => tags.test(tag.trim()));
    result.blindVerdict = { judgedBy: code(judgedBy), passed, notes: !notes || safe ? notes : '[已隐藏]' };
  }
  return result;
}

function validateTrace(trace) {
  const safe = redactTrace(trace);
  check(safe.projectKey === trace.projectKey && safe.taskId === trace.taskId, 'projectKey/taskId');
  check(isDeepStrictEqual(safe, trace), '含未脱敏或非规范字段');
  return true;
}

function serializeJsonl(traces, forbid = []) {
  return traces.map(t => JSON.stringify(redactTrace(t, forbid)) + '\n').join('');
}

function parseJsonl(text) {
  const rows = [];
  for (const [i, line] of text.split(/\r?\n/).entries()) {
    if (!line.trim()) continue;
    try { rows.push(redactTrace(JSON.parse(line))); }
    catch (error) {
      // JSON.parse diagnostics can contain the original input.
      throw Error('JSONL 第 ' + (i + 1) + ' 行：' + (error instanceof SyntaxError ? 'JSON 无效' : error.message));
    }
  }
  return rows;
}

module.exports = { TRACE_VERSION, fromFlowReport, validateTrace, redactTrace, serializeJsonl, parseJsonl };

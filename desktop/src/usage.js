'use strict';
const { writeStateJson } = require('./state-json');
// How much the app has used each AI (docs/desktop.md): every run the app starts (planning, writing, checking, desensitizing) is
// counted with its provider, model, purpose and duration, in <userData>/usage.json, kept for 60 days. Only counts and times:
// never a prompt, an answer or a credential. Where the AI's program reports it (Claude exactly, Codex its total) the tokens of the run
// are kept too, with the length of what was sent and the kind of work, so token use can be compared over time. This is what the APP used; the vendor's own quota (what is left of a subscription)
// is shown by the vendor's program where it offers that (quota below).

const fs = require('node:fs');
const path = require('node:path');

const KEEP_DAYS = 60;
const DAY = 24 * 3600 * 1000;
const MODES = new Set(['plan', 'write', 'review', 'text', 'search']);

// Union of AI-call intervals. Parallel calls overlap, gaps (queueing, user input, training) are excluded.
function activeTime(intervals) {
  let total = 0, until = -Infinity;
  for (const [start, end] of intervals.sort((a, b) => a[0] - b[0])) {
    total += Math.max(0, end - Math.max(start, until));
    until = Math.max(until, end);
  }
  return total;
}

class Usage {
  constructor(file, { now = () => Date.now(), flowReport = true } = {}) {
    this.flowReport = flowReport;
    this.file = file;
    this.now = now;
    this.runs = load(file);
  }

  record(provider, model, mode, ms, ok, budgetId = null, { tokens = null, tokenCost = null, promptChars = null, kind = null, detail = null, effort = null, request = null, repair = false } = {}) {
    if (typeof provider !== 'string' || !MODES.has(mode)) return;
    const used = tokenCount(tokens);
    this.runs.push({ at: this.now(), provider, model: typeof model === 'string' ? model : null, mode,
      ms: Math.max(0, Math.round(Number(ms) || 0)), ok: ok === true, ...(budgetId ? { budgetId } : {}),
      ...(typeof request === 'string' && request ? { request: request.slice(0, 100) } : {}),
      ...(this.flowReport && repair === true ? { repair: true } : {}),
      ...(Number.isFinite(tokenCost) && tokenCost >= 0 ? { tokenCost } : {}),
      ...(used ? { tokens: used } : {}), ...(Number.isFinite(promptChars) && promptChars >= 0 ? { promptChars: Math.round(promptChars) } : {}),
      ...(typeof kind === 'string' && kind ? { kind: kind.slice(0, 40) } : {}),
      // the reasoning effort asked for and what was really sent (planner.effortOf); 'inherit' / 'unsupported' are kept as such
      ...(effort && typeof effort.how === 'string' ? { effort: { requested: effort.requested || null, sent: effort.sent || null, how: effort.how } } : {}),
      // what the program itself said when it failed (planner.rawDetail: last lines, keys blanked)
      ...(!ok && typeof detail === 'string' && detail ? { detail: detail.slice(0, 400) } : {}) });
    const oldest = this.now() - KEEP_DAYS * DAY;
    this.runs = this.runs.filter(r => r.at >= oldest);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      writeStateJson(this.file, this.runs);
    } catch { /* counting is a convenience; it never stops the work */ }
  }

  // Aggregated AI usage for one request (including any research fork branches `<request>-r<n>c<i>`).
  // since: count only runs from then on (the moment /swarm was turned on, swarm.js SwarmStore.since), so every place that shows
  // a swarm's cost counts the same runs.
  forRequest(request, since = 0, until = Infinity, visit = null) {
    if (typeof request !== 'string' || !request) return null;
    const prefix = request.slice(0, 64) + '-r'; // research-fork.childId truncates the parent
    const intervals = [];
    let failed = 0, tokenCost = 0, costCounted = 0, promptChars = 0, promptCounted = 0;
    let runs = 0, tokens = 0, input = 0, output = 0, cached = 0, counted = 0, ms = 0;
    const byProvider = {};
    for (const r of this.runs) {
      if (r.request !== request && !(typeof r.request === 'string' && r.request.startsWith(prefix) && /^\d+c\d+$/.test(r.request.slice(prefix.length)))) continue;
      if (r.at < since || r.at > until) continue;
      visit?.(r);   // 流程对照报告 shares the exact same branch and time filters
      runs += 1;
      ms += r.ms || 0;
      if (r.ok === false) failed++;
      if (Number.isFinite(r.ms) && r.ms > 0) intervals.push([Math.max(since || -Infinity, r.at - r.ms), r.at]);
      if (Number.isFinite(r.tokenCost)) { tokenCost += r.tokenCost; costCounted++; }
      if (Number.isFinite(r.promptChars)) { promptChars += r.promptChars; promptCounted++; }
      const p = byProvider[r.provider] || (byProvider[r.provider] = { runs: 0, tokens: 0, counted: 0, ms: 0 });
      p.runs += 1;
      p.ms += r.ms || 0;
      if (r.tokens && r.tokens.total > 0) {
        tokens += r.tokens.total;
        input += r.tokens.input || 0;
        output += r.tokens.output || 0;
        cached += r.tokens.cached || 0;
        counted += 1;
        p.tokens += r.tokens.total;
        p.counted += 1;
      }
    }
    // Preserve aggregate service time (ms) and report coverage so unknown cost is never read as free.
    return runs ? { runs, failed, tokens, input, output, cached, counted, ms, activeMs: activeTime(intervals), byProvider,
      tokenCost: costCounted ? tokenCost : null, costCounted, promptChars: promptCounted ? promptChars : null, promptCounted } : null;
  }

  // The last 7 days by kind of work: runs, tokens where known (and how many runs they cover), most tokens first.
  kinds(limit = 8) {
    const since = this.now() - 7 * DAY, out = new Map();
    for (const r of this.runs) {
      if (r.at < since) continue;
      const key = r.kind || ({ write: '写代码', review: '检查', text: '整理文字' }[r.mode] || '规划和对话');
      const k = out.get(key) || { kind: key, runs: 0, counted: 0, tokens: 0 };
      k.runs += 1;
      if (r.tokens) { k.counted += 1; k.tokens += r.tokens.total; }
      out.set(key, k);
    }
    return [...out.values()].sort((a, b) => b.tokens - a.tokens || b.runs - a.runs).slice(0, limit);
  }

  // Per provider: today, the last 7 days and the last 30 days ({runs, minutes, tokens, counted}), and the last 7 days by model.
  summary() {
    const now = this.now();
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const out = {};
    for (const r of this.runs) {
      const bucket = () => ({ runs: 0, minutes: 0, tokens: 0, counted: 0 });
      const p = out[r.provider] || (out[r.provider] = { today: bucket(), week: bucket(), month: bucket(), models: {} });
      const add = b => {
        b.runs += 1; b.minutes += r.ms / 60000;
        if (r.tokens) { b.tokens += r.tokens.total; b.counted += 1; }
      };
      if (r.at >= start.getTime()) add(p.today);
      if (r.at >= now - 7 * DAY) {
        add(p.week);
        if (r.provider === 'openai-compat') {
          if (Number.isFinite(r.tokenCost)) p.week.tokenCost = (p.week.tokenCost || 0) + r.tokenCost;
          else p.week.estimatedRuns = (p.week.estimatedRuns || 0) + 1;
        }
        const key = r.model || '默认模型';
        p.models[key] = (p.models[key] || 0) + 1;
      }
      if (r.at >= now - 30 * DAY) add(p.month);
    }
    for (const p of Object.values(out)) for (const b of [p.today, p.week, p.month]) b.minutes = Math.round(b.minutes);
    return out;
  }
}

// {input, output, cached, total} from what the program reported ({input, output, cached} or only {total}); null when unknown.
function tokenCount(tokens) {
  if (!tokens || typeof tokens !== 'object') return null;
  const n = v => Number.isFinite(v) && v >= 0 ? Math.round(v) : null;
  const input = n(tokens.input), output = n(tokens.output), cached = n(tokens.cached);
  const total = n(tokens.total) ?? ((input ?? 0) + (output ?? 0));
  if (!total) return null;
  return { ...(input !== null ? { input } : {}), ...(output !== null ? { output } : {}), ...(cached ? { cached } : {}),
    ...(n(tokens.cacheWrite) ? { cacheWrite: n(tokens.cacheWrite) } : {}), ...(tokens.partial === true ? { partial: true } : {}), total };
}

function load(file) {
  try {
    const value = JSON.parse(fs.readFileSync(file, 'utf8'));
    return Array.isArray(value) ? value.filter(r => r && typeof r.at === 'number' && typeof r.provider === 'string') : [];
  } catch { return []; }
}

// The vendor's own view of the quota, where its program can print it without a session (each verified from its --help):
//   grok     `grok usage --json`  your plan's usage limit (needs Grok's background service)
//   OpenCode `opencode stats --days 30 --models`  tokens and cost used through OpenCode (DeepSeek, GLM) in the last 30 days
// Claude, Codex and Antigravity: what is left is read directly (quota.js) and shown as bars. Kimi has no such command: the app opens
// its own program, where the quota is shown in a session.
const QUOTA = Object.freeze({
  grok: { args: ['usage', '--json'], what: 'Grok 套餐的用量上限' },
  deepseek: { args: ['stats', '--days', '30', '--models'], what: '最近 30 天经 OpenCode 用掉的 token 和费用（DeepSeek、智谱合计）' },
  glm: { args: ['stats', '--days', '30', '--models'], what: '最近 30 天经 OpenCode 用掉的 token 和费用（DeepSeek、智谱合计）' },
});
const IN_SESSION = Object.freeze({
  claude: '在下面的窗口里输入 /usage 回车，可以看到订阅的用量和剩余额度。',
  codex: '在下面的窗口里输入 /status 回车，可以看到用量和限额。',
  antigravity: '在下面的窗口里输入 /usage 回车，可以看到用量和剩余额度。',
  kimi: '在下面的窗口里输入 /help 回车，找到查看用量的命令。',
});

module.exports = { Usage, activeTime, QUOTA, IN_SESSION, KEEP_DAYS };

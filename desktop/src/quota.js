'use strict';
// What is left of each vendor's own subscription quota (docs/desktop.md), read the way the vendor's program reads it, without opening
// a session and without spending a turn:
//
//   claude       the sign-in Claude Code keeps (macOS keychain item "Claude Code-credentials", else <config>/.credentials.json),
//                sent only to Anthropic's own usage endpoint: the 5-hour and weekly windows, per-model weekly windows, extra usage.
//   codex        the sign-in Codex keeps in <CODEX_HOME>/auth.json, sent only to ChatGPT's own usage endpoint: the 5-hour and weekly
//                windows (or the monthly one on Free/Go plans).
//   antigravity  `agy -p /usage --output-format json`: agy reads its own quota (it alone can use its Google sign-in). agy older than
//                1.1.11 answers /usage as a prompt and spends quota, so it is never asked then.
//
// The idea (which file, which endpoint, which fields) follows the open-source Orca (stablyai/orca) and T3 Code (pingdotgg/t3code),
// both MIT; this is our own code. The credential is read in the main process for this one request: it is never stored, logged, refreshed
// or handed to the page. An expired sign-in is left for the vendor's program to refresh (refreshing here would rotate its token).

const crypto = require('node:crypto');
const os = require('node:os');
const path = require('node:path');

const LIVE = Object.freeze(['claude', 'codex', 'antigravity']);
const TIMEOUT_MS = 10000;
const CLAUDE_URL = 'https://api.anthropic.com/api/oauth/usage';
const CODEX_URL = 'https://chatgpt.com/backend-api/wham/usage';
const AGY_ARGS = Object.freeze(['-p', '/usage', '--output-format', 'json', '--print-timeout', '20s']);
const AGY_MIN_VERSION = '1.1.11';
const AGY_ENV = Object.freeze({ AGY_CLI_DISABLE_AUTO_UPDATE: 'true' });   // no self-update while being asked

const HOUR = 60;
const DAY = 24 * HOUR;

// ---- shared shape --------------------------------------------------------------------------------------------------------------
// {status: 'ok', plan, windows: [{label, usedPercent, resetsAt}]} | {status: 'unavailable' | 'error', message}
function ok(windows, plan = null) {
  return { status: 'ok', plan, windows: windows.filter(Boolean) };
}
function unavailable(message) { return { status: 'unavailable', message }; }
function failed(message) { return { status: 'error', message }; }

function clamp(n) { return Math.min(100, Math.max(0, Math.round(n))); }

// Seconds, milliseconds or an ISO string → epoch ms (1e10 splits plausible seconds from milliseconds).
function toMs(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value > 1e10 ? value : value * 1000;
  if (typeof value === 'string' && value.trim()) {
    const n = Number(value);
    if (Number.isFinite(n)) return toMs(n);
    const t = Date.parse(value);
    return Number.isNaN(t) ? null : t;
  }
  return null;
}

function labelFor(minutes) {
  if (!Number.isFinite(minutes) || minutes <= 0) return '额度';
  if (Math.abs(minutes - 5 * HOUR) <= 1) return '5 小时';
  if (Math.abs(minutes - 7 * DAY) <= 1) return '本周';
  if (minutes >= 28 * DAY) return '本月';
  if (minutes % DAY === 0) return minutes / DAY + ' 天';
  if (minutes % HOUR === 0) return minutes / HOUR + ' 小时';
  return minutes + ' 分钟';
}

function win(label, usedPercent, resetsAt) {
  if (typeof usedPercent !== 'number' || !Number.isFinite(usedPercent)) return null;
  return { label, usedPercent: clamp(usedPercent), resetsAt: toMs(resetsAt) };
}

function httpError(status, who) {
  if (status === 401 || status === 403) return failed(`${who} 的登录已过期：点“重新登录”，或在 ${who} 里随便用一次，再回来刷新`);
  if (status === 429) return failed('查询太频繁，过几分钟再刷新');
  return failed(`${who} 暂时读不到额度（服务器返回 ${status}）`);
}

function networkError(who) {
  return failed(`连不上 ${who} 的服务器。如果你平时用代理，确认代理开着再刷新`);
}

async function getJson(fetchImpl, url, headers) {
  const res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) return { status: res.status };
  return { status: res.status, data: await res.json() };
}

// ---- Claude ------------------------------------------------------------------------------------------------------------------
function claudeConfigDir(env, home) {
  return env.CLAUDE_CONFIG_DIR || path.join(home, '.claude');
}

// Claude Code names its keychain item "Claude Code-credentials", with a hash of the folder when CLAUDE_CONFIG_DIR is set.
function claudeKeychainService(env) {
  if (!env.CLAUDE_CONFIG_DIR) return 'Claude Code-credentials';
  return 'Claude Code-credentials-' + crypto.createHash('sha256').update(env.CLAUDE_CONFIG_DIR.normalize('NFC')).digest('hex').slice(0, 8);
}

function parseClaudeCredentials(raw) {
  try {
    const o = JSON.parse(raw).claudeAiOauth;
    if (!o || typeof o.accessToken !== 'string' || !o.accessToken) return null;
    return {
      token: o.accessToken,
      plan: typeof o.subscriptionType === 'string' ? o.subscriptionType : null,
      refreshToken: typeof o.refreshToken === 'string' && o.refreshToken ? o.refreshToken : null,
      expiresAt: toMs(o.expiresAt),
    };
  } catch { return null; }
}

async function readClaudeCredentials({ env, home, platform, readFile, readKeychain }) {
  if (platform === 'darwin') {
    const fromKeychain = parseClaudeCredentials(await readKeychain(claudeKeychainService(env)).catch(() => null) || '');
    if (fromKeychain) return fromKeychain;
  }
  return parseClaudeCredentials(await readFile(path.join(claudeConfigDir(env, home), '.credentials.json')).catch(() => '') || '');
}

const CLAUDE_MODEL_WINDOWS = Object.freeze([['seven_day_opus', '本周 · Opus'], ['seven_day_sonnet', '本周 · Sonnet']]);

function claudeWindows(data) {
  const pct = w => (w && typeof w.utilization === 'number' ? w.utilization : w && typeof w.used_percentage === 'number' ? w.used_percentage : null);
  const out = [win('5 小时', pct(data.five_hour), data.five_hour && data.five_hour.resets_at),
    win('本周', pct(data.seven_day), data.seven_day && data.seven_day.resets_at)];
  const seen = new Set();
  for (const [key, label] of CLAUDE_MODEL_WINDOWS) {
    const w = data[key];
    if (w && pct(w) !== null) { out.push(win(label, pct(w), w.resets_at)); seen.add(label); }
  }
  for (const l of Array.isArray(data.limits) ? data.limits : []) {
    const name = l && l.scope && l.scope.model && l.scope.model.display_name;
    if (!l || l.kind !== 'weekly_scoped' || typeof name !== 'string' || !name.trim()) continue;
    const label = '本周 · ' + name.trim();
    if (!seen.has(label)) { out.push(win(label, l.percent, l.resets_at)); seen.add(label); }
  }
  const extra = data.extra_usage;
  if (extra && extra.is_enabled === true && typeof extra.used_credits === 'number' && typeof extra.monthly_limit === 'number' && extra.monthly_limit > 0) {
    out.push(win('额外用量（本月）', extra.used_credits / extra.monthly_limit * 100, null));
  }
  return out.filter(Boolean);
}

async function claude(deps) {
  let creds = await readClaudeCredentials(deps);
  if (!creds) return unavailable('没有找到 Claude 的订阅登录。用 API Key 登录的没有订阅额度；用订阅的话先点“连接”登录一次');
  const query = token => getJson(deps.fetch, CLAUDE_URL, {
    Authorization: 'Bearer ' + token, 'anthropic-beta': 'oauth-2025-04-20',
    'User-Agent': 'claude-code/2.1.0', Accept: 'application/json',
  });
  const tryRefresh = async () => {
    if (!creds.refreshToken || typeof deps.refreshClaude !== 'function') return false;
    if (!(await deps.refreshClaude().catch(() => false))) return false;
    const next = await readClaudeCredentials(deps);
    if (!next || !next.token) return false;
    creds = next;
    return true;
  };
  if (creds.expiresAt && creds.expiresAt <= Date.now() + 60000) await tryRefresh();
  let r;
  try { r = await query(creds.token); } catch { return networkError('Claude'); }
  if (!r.data && (r.status === 401 || r.status === 403) && await tryRefresh()) {
    try { r = await query(creds.token); } catch { return networkError('Claude'); }
  }
  if (!r.data) return httpError(r.status, 'Claude');
  const windows = claudeWindows(r.data);
  return windows.length ? ok(windows, creds.plan) : unavailable('这个账号没有订阅额度（按用量付费的账号没有 5 小时和每周限额）');
}

// ---- Codex -------------------------------------------------------------------------------------------------------------------
async function readCodexAuth({ env, home, readFile }) {
  try {
    const auth = JSON.parse(await readFile(path.join(env.CODEX_HOME || path.join(home, '.codex'), 'auth.json')));
    const t = auth && auth.tokens;
    if (!t || typeof t.access_token !== 'string' || !t.access_token) return { apiKey: Boolean(auth && auth.OPENAI_API_KEY) };
    return { token: t.access_token, account: typeof t.account_id === 'string' ? t.account_id : null };
  } catch { return null; }
}

function codexWindows(data) {
  const rl = data.rate_limit || {};
  const monthlyPlan = data.plan_type === 'free' || data.plan_type === 'go';
  const one = (w, fallback) => {
    if (!w) return null;
    const minutes = typeof w.limit_window_seconds === 'number' && w.limit_window_seconds > 0 ? Math.ceil(w.limit_window_seconds / 60) : fallback;
    return win(labelFor(minutes), w.used_percent, w.reset_at);
  };
  const out = [one(rl.primary_window, monthlyPlan ? 30 * DAY : 5 * HOUR), one(rl.secondary_window, 7 * DAY)].filter(Boolean);
  const seat = data.spend_control && data.spend_control.individual_limit;
  if (!out.length && seat && typeof seat.remaining_percent === 'number') out.push(win('本月', 100 - seat.remaining_percent, seat.reset_at));
  return out;
}

async function codex(deps) {
  const auth = await readCodexAuth(deps);
  if (!auth) return unavailable('没有找到 Codex 的 ChatGPT 登录。点“连接”登录一次；如果登录存在系统钥匙串里，可以在 Codex 里输入 /status 查看');
  if (!auth.token) return unavailable(auth.apiKey ? 'Codex 用的是 API Key，按用量付费，没有订阅额度' : '没有找到 Codex 的 ChatGPT 登录');
  const headers = { Authorization: 'Bearer ' + auth.token, 'User-Agent': 'codex-cli', 'OpenAI-Beta': 'codex-1', originator: 'Codex Desktop',
    Accept: 'application/json' };
  if (auth.account) headers['ChatGPT-Account-Id'] = auth.account;
  let r;
  try { r = await getJson(deps.fetch, CODEX_URL, headers); } catch { return networkError('ChatGPT'); }
  if (!r.data) return httpError(r.status, 'Codex');
  const windows = codexWindows(r.data);
  return windows.length ? ok(windows, typeof r.data.plan_type === 'string' ? r.data.plan_type : null)
    : unavailable('这个账号没有返回额度信息');
}

// ---- Antigravity -------------------------------------------------------------------------------------------------------------
function versionAtLeast(text, min) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  if (!m) return false;
  const a = m.slice(1).map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] > b[i];
  return true;
}

// agy prints one JSON envelope; the quota is in command.data.groups[].buckets[] (remaining_fraction 0-1, window "5h" | "weekly").
function parseAgyUsage(stdout) {
  const lines = String(stdout || '').split(/\r?\n/).map(s => s.trim()).filter(s => s.startsWith('{'));
  for (const line of lines.reverse()) {
    let v;
    try { v = JSON.parse(line); } catch { continue; }
    if (!v || v.status !== 'SUCCESS' || !v.command || v.command.name !== 'usage') continue;
    const groups = v.command.data && Array.isArray(v.command.data.groups) ? v.command.data.groups : null;
    if (!groups) continue;
    const out = [];
    for (const g of groups) {
      if (!g || typeof g.name !== 'string' || !Array.isArray(g.buckets)) continue;
      const buckets = g.buckets.filter(b => b && b.disabled !== true && typeof b.remaining_fraction === 'number');
      for (const b of buckets) {
        const when = b.window === 'weekly' ? '本周' : b.window === '5h' ? '5 小时' : (typeof b.name === 'string' ? b.name : '');
        const w = win(when ? g.name + ' · ' + when : g.name, (1 - b.remaining_fraction) * 100, b.reset_time);
        if (w) out.push({ ...w, group: g.name });   // agy's pools (one per group of models) each get their own ring
      }
    }
    return out.filter(Boolean);
  }
  return null;
}

async function antigravity({ runAgy }) {
  const version = await runAgy(['--version'], 5000);
  if (!version) return unavailable('没有找到 Antigravity 的程序');
  if (!versionAtLeast(version.stdout, AGY_MIN_VERSION)) {
    return unavailable('这个版本的 Antigravity 查额度会用掉一次额度，所以没有查。点“更新”后再刷新');
  }
  const r = await runAgy(AGY_ARGS, 30000);
  if (!r) return failed('Antigravity 没有回应');
  const windows = parseAgyUsage(r.stdout);
  if (windows && windows.length) return ok(windows);
  if (windows) return unavailable('这个账号没有返回额度信息');
  if (/sign.?in|log.?in|auth/i.test(r.stderr || '')) return failed('Antigravity 需要先登录：点“连接”登录一次，再刷新');
  return failed('没能读出 Antigravity 的额度');
}

// ---- entry -------------------------------------------------------------------------------------------------------------------
// deps: fetch, readFile(path) → text, readKeychain(service) → text | null (macOS), runAgy(args, timeoutMs) → {stdout, stderr} | null,
//       env, home, platform. All injected so the main process decides how (Electron's network stack, the user's PATH).
async function read(id, deps) {
  if (!LIVE.includes(id)) throw new Error('unknown provider');
  const full = { env: process.env, home: os.homedir(), platform: process.platform, ...deps };
  try {
    if (id === 'claude') return await claude(full);
    if (id === 'codex') return await codex(full);
    return await antigravity(full);
  } catch {
    return failed('读取额度时出错了');
  }
}

module.exports = { LIVE, read, readClaudeCredentials, readCodexAuth, parseAgyUsage, claudeWindows, codexWindows, claudeKeychainService, versionAtLeast, labelFor, AGY_ARGS, AGY_ENV };

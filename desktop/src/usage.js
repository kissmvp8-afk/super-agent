'use strict';
// How much the app has used each AI (docs/desktop.md): every run the app starts (planning, writing, checking, desensitizing) is
// counted with its provider, model, purpose and duration, in <userData>/usage.json, kept for 60 days. Only counts and times:
// never a prompt, an answer or a credential. This is what the APP used; the vendor's own quota (what is left of a subscription)
// is shown by the vendor's program where it offers that (quota below).

const fs = require('node:fs');
const path = require('node:path');

const KEEP_DAYS = 60;
const DAY = 24 * 3600 * 1000;
const MODES = new Set(['plan', 'write', 'review']);

class Usage {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.runs = load(file);
  }

  record(provider, model, mode, ms, ok, budgetId = null) {
    if (typeof provider !== 'string' || !MODES.has(mode)) return;
    this.runs.push({ at: this.now(), provider, model: typeof model === 'string' ? model : null, mode,
      ms: Math.max(0, Math.round(Number(ms) || 0)), ok: ok === true, ...(budgetId ? { budgetId } : {}) });
    const oldest = this.now() - KEEP_DAYS * DAY;
    this.runs = this.runs.filter(r => r.at >= oldest);
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file + '.new', JSON.stringify(this.runs), { mode: 0o600 });
      fs.renameSync(this.file + '.new', this.file);
    } catch { /* counting is a convenience; it never stops the work */ }
  }

  // Per provider: today, the last 7 days and the last 30 days ({runs, minutes}), and the last 7 days by model.
  summary() {
    const now = this.now();
    const start = new Date(now);
    start.setHours(0, 0, 0, 0);
    const out = {};
    for (const r of this.runs) {
      const p = out[r.provider] || (out[r.provider] = { today: { runs: 0, minutes: 0 }, week: { runs: 0, minutes: 0 }, month: { runs: 0, minutes: 0 }, models: {} });
      const add = bucket => { bucket.runs += 1; bucket.minutes += r.ms / 60000; };
      if (r.at >= start.getTime()) add(p.today);
      if (r.at >= now - 7 * DAY) {
        add(p.week);
        const key = r.model || '默认模型';
        p.models[key] = (p.models[key] || 0) + 1;
      }
      if (r.at >= now - 30 * DAY) add(p.month);
    }
    for (const p of Object.values(out)) for (const b of [p.today, p.week, p.month]) b.minutes = Math.round(b.minutes);
    return out;
  }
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

module.exports = { Usage, QUOTA, IN_SESSION, KEEP_DAYS };

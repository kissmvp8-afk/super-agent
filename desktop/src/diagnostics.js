'use strict';
// Local crash guards, bounded rolling JSONL logs, and one-click redacted diagnostic zip export.
// Nothing here touches the network. Every message, stack line, and metadata field passes through redaction.js so API keys,
// private keys, passwords, emails, IPs, and user project paths never hit disk or leave the computer in a bundle.

const fs = require('node:fs');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { SingleFlight } = require('./single-flight');
const path = require('node:path');
const { scrubText, lessonText, blockingKinds } = require('./redaction');
const { createZip } = require('./zip');

const MAX_LOG_BYTES = 512 * 1024;
const MAX_MEMORY_ENTRIES = 250;
const CLIENT_WINDOW_MS = 60 * 1000;
const CLIENT_MAX_PER_WINDOW = 20;
const RELOAD_COOLDOWN_MS = 10 * 1000;
const CRASH_KINDS = new Set([
  'uncaughtException',
  'unhandledRejection',
  'render-process-gone',
  'child-process-gone',
  'renderer_error',
  'renderer_rejection',
]);

// Preserves Super Agent's own source filename:line as [app:src:foo.js:12] while letting lessonText mask user folders/files.
function markAppFrames(text) {
  return String(text || '').replace(
    /(?:file:\/\/)?[^\s()"']*?[\\/](?:desktop|app\.asar)[\\/]src[\\/]((?:(?:renderer|mobile|core|transports|ipc|cloud-drivers)[\\/])?[\w.-]+\.js):(\d+)(?::\d+)?/g,
    (_m, rel, line) => `[app:src:${rel.replace(/[\\/]/g, ':')}:${line}]`,
  );
}

// redaction.js leaves e-mail addresses and phone numbers alone; diagnostics promise to hide them too.
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const PHONE = /(?<![\w.:])(?:\+\d{1,3}[ -]?)?(?:1[3-9]\d{9}|\d{3,4}[ -]\d{3,4}[ -]\d{4})(?![\w.:])/g;
function hidePersonal(text) {
  return String(text || '').replace(EMAIL, '[邮箱]').replace(PHONE, '[手机号]');
}

function cleanLine(raw, limit = 300) {
  const marked = hidePersonal(markAppFrames(raw));
  const scrubbed = lessonText(marked, limit);
  if (!scrubbed) return '';
  if (blockingKinds(scrubbed).length > 0) return '[已脱敏内容]';
  return scrubbed;
}

function cleanStack(raw, maxLines = 8) {
  if (!raw) return '';
  return String(raw)
    .split(/\r?\n/)
    .slice(0, maxLines)
    .map(line => cleanLine(line, 240))
    .filter(Boolean)
    .join('\n');
}

function cleanMeta(meta) {
  if (!meta || typeof meta !== 'object') return undefined;
  const out = {};
  for (const [k, v] of Object.entries(meta).slice(0, 10)) {
    const key = String(k).replace(/[^\w.-]/g, '').slice(0, 32);
    if (!key || /key|token|secret|password|auth/i.test(key)) continue;
    if (typeof v === 'number' && Number.isFinite(v)) out[key] = v;
    else if (typeof v === 'boolean') out[key] = v;
    else if (typeof v === 'string') out[key] = cleanLine(v, 160);
  }
  return Object.keys(out).length ? out : undefined;
}

class DiagnosticLog {
  constructor(dir, { maxBytes = MAX_LOG_BYTES, maxMemory = MAX_MEMORY_ENTRIES, now = () => new Date() } = {}) {
    this.dir = dir;
    this.file = dir ? path.join(dir, 'diagnostics.jsonl') : null;
    this.rotatedFile = dir ? path.join(dir, 'diagnostics.1.jsonl') : null;
    this.maxBytes = maxBytes;
    this.maxMemory = maxMemory;
    this.now = now;
    this.entries = [];
    this.redactionCount = 0;
    this._hydrate();
  }

  _hydrate() {
    if (!this.file) return;
    try {
      if (!fs.existsSync(this.file)) return;
      const raw = fs.readFileSync(this.file, 'utf8');
      const lines = raw.split(/\r?\n/).filter(Boolean).slice(-this.maxMemory);
      for (const line of lines) {
        try {
          const parsed = JSON.parse(line);
          if (parsed && typeof parsed === 'object' && typeof parsed.kind === 'string') this.entries.push(parsed);
        } catch { /* ignore truncated tail line */ }
      }
    } catch { /* unreadable log dir never blocks startup */ }
  }

  record(kind, detail = {}) {
    const safeKind = String(kind || 'event').replace(/[^\w.:-]/g, '').slice(0, 48) || 'event';
    const err = detail instanceof Error ? detail : detail?.error;
    const rawMsg = detail?.message || err?.message || (typeof detail === 'string' ? detail : '');
    const rawStack = detail?.stack || err?.stack || '';
    const checkScrub = scrubText(String(rawMsg) + '\n' + String(rawStack));
    if (checkScrub && checkScrub.redactions.length) {
      for (const r of checkScrub.redactions) this.redactionCount += r.count;
    }
    const entry = {
      at: this.now().toISOString(),
      kind: safeKind,
      message: cleanLine(rawMsg, 320),
      ...(rawStack ? { stack: cleanStack(rawStack) } : {}),
      ...(detail && typeof detail === 'object' && !Array.isArray(detail) ? { meta: cleanMeta(detail.meta || detail) } : {}),
    };
    if (entry.meta) {
      delete entry.meta.message;
      delete entry.meta.stack;
      delete entry.meta.error;
      if (!Object.keys(entry.meta).length) delete entry.meta;
    }
    this.entries.push(entry);
    if (this.entries.length > this.maxMemory) this.entries.splice(0, this.entries.length - this.maxMemory);
    this._appendDisk(entry);
    return entry;
  }

  _appendDisk(entry) {
    if (!this.file) return;
    try {
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      try {
        const st = fs.statSync(this.file, { throwIfNoEntry: false });
        if (st && st.size >= this.maxBytes) {
          fs.renameSync(this.file, this.rotatedFile);
        }
      } catch { /* rotation race is harmless */ }
      fs.appendFileSync(this.file, JSON.stringify(entry) + '\n', { encoding: 'utf8', mode: 0o600 });
    } catch { /* read-only disk must never crash the app */ }
  }

  readDiskLines(maxLines = 500) {
    const out = [];
    for (const f of [this.rotatedFile, this.file]) {
      if (!f) continue;
      try {
        if (!fs.existsSync(f)) continue;
        const lines = fs.readFileSync(f, 'utf8').split(/\r?\n/).filter(Boolean);
        for (const line of lines) {
          const scrubbed = scrubText(line);
          if (!scrubbed || blockingKinds(scrubbed.text).length > 0) continue;
          out.push(scrubbed.text);
        }
      } catch { /* skip unreadable file */ }
    }
    if (!out.length && this.entries.length) {
      for (const e of this.entries) out.push(JSON.stringify(e));
    }
    return out.slice(-maxLines);
  }

  status() {
    let crashes = 0;
    let lastCrashAt = null;
    for (const e of this.entries) {
      if (CRASH_KINDS.has(e.kind)) {
        crashes += 1;
        lastCrashAt = e.at;
      }
    }
    return {
      entries: this.entries.length,
      crashes,
      lastCrashAt,
      redactions: this.redactionCount,
    };
  }
}

function installCrashGuards({ log, processObj = process, app, getWindow, send, now = Date.now } = {}) {
  let lastReloadAt = 0;
  const onUncaught = err => {
    const entry = log.record('uncaughtException', { error: err });
    try { send?.('diagnostics:notice', { kind: 'uncaughtException', message: entry.message || '后台遇到未预期异常，已自动拦截并记入诊断日志' }); } catch {}
  };
  const onRejection = reason => {
    const err = reason instanceof Error ? reason : new Error(String(reason ?? 'unhandled rejection'));
    log.record('unhandledRejection', { error: err });
  };
  processObj.on('uncaughtException', onUncaught);
  processObj.on('unhandledRejection', onRejection);

  if (app && typeof app.on === 'function') {
    app.on('render-process-gone', (_event, webContents, details) => {
      const reason = String(details?.reason || 'unknown');
      if (reason === 'clean-exit') return;
      log.record('render-process-gone', {
        message: '页面渲染进程异常退出：' + reason,
        meta: { reason, exitCode: Number(details?.exitCode ?? -1) },
      });
      const win = getWindow?.();
      if (win && !win.isDestroyed() && win.webContents === webContents && reason !== 'killed') {
        const ts = now();
        if (ts - lastReloadAt >= RELOAD_COOLDOWN_MS) {
          lastReloadAt = ts;
          try { webContents.reload(); } catch {}
        }
      }
    });
    app.on('child-process-gone', (_event, details) => {
      const reason = String(details?.reason || 'unknown');
      if (reason === 'clean-exit' || reason === 'killed') return;
      log.record('child-process-gone', {
        message: '子进程异常退出：' + String(details?.type || 'process') + ' (' + reason + ')',
        meta: { type: String(details?.type || ''), reason, exitCode: Number(details?.exitCode ?? -1) },
      });
    });
  }

  return () => {
    processObj.removeListener('uncaughtException', onUncaught);
    processObj.removeListener('unhandledRejection', onRejection);
  };
}

function stampOf(date) {
  const pad = n => String(n).padStart(2, '0');
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
    '-',
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join('');
}

function buildBundle({
  log,
  appVersion = '0.0.0',
  platform = process.platform,
  arch = process.arch,
  versions = process.versions,
  uptimeSeconds = Math.round(process.uptime()),
  snapshot = {},
  now = new Date(),
} = {}) {
  const stats = log.status();
  const providers = Array.isArray(snapshot.providers)
    ? snapshot.providers.slice(0, 16).map(p => ({
        id: String(p?.id || '').slice(0, 24),
        connected: Boolean(p?.connected),
      }))
    : [];
  const summary = {
    generatedAt: now.toISOString(),
    appVersion: String(appVersion),
    platform: String(platform),
    arch: String(arch),
    electron: String(versions?.electron || ''),
    node: String(versions?.node || ''),
    uptimeSeconds: Number(uptimeSeconds) || 0,
    offline: Boolean(snapshot.offline),
    backendAlive: Boolean(snapshot.backendAlive),
    activeWorkCount: Number(snapshot.activeWorkCount) || 0,
    providers,
    diagnostics: stats,
  };
  const logLines = log.readDiskLines(500);
  const readme = [
    'Super Agent 脱敏诊断包',
    '======================',
    '生成时间：' + summary.generatedAt,
    '软件版本：' + summary.appVersion + ' (' + summary.platform + '/' + summary.arch + ')',
    '',
    '隐私说明：',
    '1. 本压缩包仅包含运行环境概况（summary.json）与最近运行异常摘要（recent-logs.jsonl）。',
    '2. 所有 API Key、私钥、密码、口令、邮箱、手机号、IP 地址以及本地项目路径均已自动隐藏，且不包含任何项目源码或对话正文。',
    '3. 发送给维护者前，你也可以先解压查看确认。',
    '',
  ].join('\n');

  const filename = `super-agent-diagnostics-${stampOf(now)}.zip`;
  const buffer = createZip([
    { name: 'README.txt', data: readme },
    { name: 'summary.json', data: JSON.stringify(summary, null, 2) + '\n' },
    { name: 'recent-logs.jsonl', data: logLines.length ? logLines.join('\n') + '\n' : '' },
  ], { now });
  return { filename, buffer, summary };
}

// Probe only the programs used by the installed Mac app. Never pass output or paths
// back to the page. Python must be the interpreter actually selected at startup.
async function checkEnvironment({ platform = process.platform, python, run = promisify(execFile) } = {}) {
  if (platform !== 'darwin') return [];
  const checks = [
    { name: 'Python', file: python?.file, args: [...(python?.args || []), '-I', '-c',
        'import sys, sqlite3; print(".".join(map(str, sys.version_info[:3])))'],
      pattern: /^(\d{1,3}\.\d{1,3}\.\d{1,3})$/, min: [3, 10],
      hint: '安装带 SQLite 的 Python 3.10 或更新版本，然后重启应用。' },
    { name: 'Git', file: 'git', pattern: /^git version (\d{1,3}\.\d{1,3}\.\d{1,3})\b/,
      hint: '在终端运行 xcode-select --install 安装命令行工具，然后重启应用。' },
    { name: 'Node.js', file: 'node', pattern: /^v(\d{1,3}\.\d{1,3}\.\d{1,3})$/, min: [24, 0],
      hint: '安装 Node.js 24 或更新版本，然后重启应用。' },
    { name: 'npm', file: 'npm', pattern: /^(\d{1,3}\.\d{1,3}\.\d{1,3})$/,
      hint: '检查 Node.js 安装和终端 PATH，确认 npm --version 可以运行。' },
  ];
  return Promise.all(checks.map(async ({ name, file, args, pattern, min, hint }) => {
    let version = null;
    if (file) {
      try {
        const { stdout } = await run(file, args || ['--version'], { timeout: 4000, maxBuffer: 16384, killSignal: 'SIGKILL' });
        version = pattern.exec(stdout.trim())?.[1] || null;
      } catch { /* A missing or stalled command must not prevent the other checks. */ }
    }
    const [major, minor] = (version || '').split('.').map(Number);
    const ok = Boolean(version && (!min || major > min[0] || (major === min[0] && minor >= min[1])));
    return { name, version, ok, hint: ok ? '' : hint };
  }));
}

function register({ log, handle, dialog, shell, getWindow, appVersion, getSnapshot, getPython, now = () => new Date() }) {
  let windowStart = 0;
  let windowCount = 0;

  handle('diagnostics:report', (kind, message, stack) => {
    const ts = now().getTime();
    if (ts - windowStart >= CLIENT_WINDOW_MS) {
      windowStart = ts;
      windowCount = 0;
    }
    if (windowCount >= CLIENT_MAX_PER_WINDOW) return { recorded: false };
    windowCount += 1;
    const allowedKind = kind === 'renderer_rejection' ? 'renderer_rejection' : 'renderer_error';
    log.record(allowedKind, {
      message: String(message || '').slice(0, 500),
      stack: String(stack || '').slice(0, 2000),
    });
    return { recorded: true };
  });

  handle('diagnostics:status', () => log.status());
  const checks = new SingleFlight();
  handle('diagnostics:environment', () => checks.run('mac', () => checkEnvironment({ python: getPython?.() })));

  handle('diagnostics:export', async () => {
    const currentNow = now();
    const bundle = buildBundle({
      log,
      appVersion,
      snapshot: typeof getSnapshot === 'function' ? getSnapshot() : {},
      now: currentNow,
    });
    const pick = await dialog.showSaveDialog(getWindow?.() || undefined, {
      title: '导出脱敏诊断包',
      defaultPath: bundle.filename,
      filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }],
    });
    if (!pick || pick.canceled || !pick.filePath) return { saved: false };
    fs.writeFileSync(pick.filePath, bundle.buffer);
    try { shell?.showItemInFolder?.(pick.filePath); } catch {}
    return {
      saved: true,
      file: path.basename(pick.filePath),
      entries: bundle.summary.diagnostics.entries,
      crashes: bundle.summary.diagnostics.crashes,
    };
  });
}

module.exports = {
  DiagnosticLog,
  checkEnvironment,
  installCrashGuards,
  buildBundle,
  register,
  cleanLine,
  cleanStack,
};

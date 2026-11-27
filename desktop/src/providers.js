'use strict';
// The AI services a user may have, and how the app connects each one (docs/desktop.md, docs/desktop-model-recommendations.md).
//
// Two ways in:
//   'login'  the vendor's own coding program; the user signs in inside it with their own account (the program keeps the credential);
//   'apikey' an API key the user pastes once; the app keeps it in the system keychain (secrets.js) and hands it only to OpenCode, an
//            open-source multi-vendor coding program, through that one process's environment.
// Everything here is constant: the page can only name a provider id, never a command.

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const OPENCODE = Object.freeze({ command: 'opencode', package: 'opencode-ai', install: 'npm install -g --allow-scripts=opencode-ai opencode-ai@latest' });

const PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'claude', name: 'Claude', vendor: 'Anthropic', account: 'Claude 订阅（Pro / Max）或 Anthropic 账号', method: 'login',
    command: 'claude', install: 'npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest', vision: true, package: '@anthropic-ai/claude-code',
  }),
  Object.freeze({
    id: 'codex', name: 'ChatGPT（Codex）', vendor: 'OpenAI', account: 'ChatGPT 订阅或 OpenAI 账号', method: 'login',
    command: 'codex', install: 'npm install -g @openai/codex@latest', vision: true, package: '@openai/codex',
  }),
  // Google's Antigravity CLI (agy) replaced Gemini CLI for personal Google accounts on 18 June 2026; Gemini CLI no longer serves
  // them. agy is a single native program, not an npm package: Google's own installer puts it in ~/.local/bin (Unix) and updates it
  // with `agy update`.
  Object.freeze({
    id: 'antigravity', name: 'Antigravity（Gemini）', vendor: 'Google', account: 'Google 账号（个人账号免费可用）', method: 'login',
    command: 'agy', npm: false, vision: true,
    install: Object.freeze({
      posix: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
      win32: 'powershell -NoProfile -ExecutionPolicy Bypass -Command "irm https://antigravity.google/cli/install.ps1 | iex"',
    }),
    update: 'agy update',
    note: '原来的 Gemini CLI 已不再支持个人 Google 账号，改用 Google 的 Antigravity CLI（命令 agy）',
  }),
  Object.freeze({
    id: 'kimi', name: 'Kimi', vendor: 'Moonshot AI', account: 'Kimi 账号或 Moonshot API Key（在程序里登录时二选一）', method: 'login',
    command: 'kimi', install: 'npm install -g --allow-scripts=@moonshot-ai/kimi-code @moonshot-ai/kimi-code@latest', vision: true, package: '@moonshot-ai/kimi-code',
    note: 'Windows 上需要先安装 Git for Windows',
  }),
  Object.freeze({
    id: 'grok', name: 'Grok', vendor: 'xAI', account: 'SuperGrok 订阅（Grok Build 目前是测试版）', method: 'login',
    command: 'grok', install: 'npm install -g --allow-scripts=@xai-official/grok @xai-official/grok@latest', vision: true, package: '@xai-official/grok',
  }),
  Object.freeze({
    id: 'deepseek', name: 'DeepSeek', vendor: 'DeepSeek', account: 'DeepSeek 开放平台 API Key', method: 'apikey',
    keyVar: 'DEEPSEEK_API_KEY', vision: null,
  }),
  Object.freeze({
    id: 'glm', name: '智谱 GLM', vendor: 'Zhipu AI', account: '智谱开放平台 API Key（含 Coding Plan）', method: 'apikey',
    keyVar: 'ZHIPU_API_KEY', vision: null,
  }),
]);

const ROLES = Object.freeze([
  Object.freeze({ id: 'plan', name: '做规划' }),
  Object.freeze({ id: 'write', name: '写代码' }),
  Object.freeze({ id: 'review', name: '检查代码' }),
  Object.freeze({ id: 'ui', name: '看界面效果' }),
]);

// Recommendation order per role, from public rankings of Sep-Nov 2026 (docs/desktop-model-recommendations.md). The top coding models
// score within a few points of each other, so this is a hint, never a rule; the user decides.
const RANKING = Object.freeze({
  plan: ['claude', 'codex', 'antigravity', 'deepseek', 'glm', 'kimi', 'grok'],
  // writing: Gemini 4 Neon (High) through Antigravity first, as the user chose (2026-11-25)
  write: ['antigravity', 'claude', 'codex', 'deepseek', 'grok', 'glm', 'kimi'],
  review: ['codex', 'claude', 'antigravity', 'grok', 'deepseek', 'glm', 'kimi'],
  ui: ['antigravity', 'claude', 'codex', 'kimi', 'grok', 'deepseek', 'glm'],
});

const REASONS = Object.freeze({
  plan: {
    claude: '理解需求、拆分模块、写清验收标准，在近期公开排名里最强',
    codex: '推理和写代码的公开排名紧随第一',
    antigravity: '推理能力强',
    deepseek: '推理能力强，费用低',
    glm: '推理能力强，费用低',
  },
  write: {
    antigravity: 'Gemini 4 Neon（High）写代码能力强，你定的开发室默认',
    claude: '在近期写代码和做网页的公开排名里都在最前面',
    codex: '写代码的公开排名紧随第一',
    deepseek: '写代码分数接近第一梯队，费用低',
    grok: '写代码分数接近第一梯队',
    glm: '写代码分数接近第一梯队，费用低',
  },
  review: {
    codex: '检查代码时常能发现别的模型漏掉的安全问题',
    claude: '检查代码时擅长发现逻辑错误',
    other: '用和写代码不同的模型来检查，更容易发现问题',
  },
  ui: {
    antigravity: '看图、理解截图的公开排名在最前面',
    claude: '看图能力强',
    codex: '看图能力强',
    kimi: '看图能力强',
  },
});

// Two models per provider: "普通" modules use the first (saves quota or money), "难" modules and planning use the second
// (docs/desktop-model-recommendations.md). Only names verified for that program are offered; null means the program's own default
// model. Claude Code takes the aliases sonnet / opus (its --help: an alias for the latest model). The planning AI hands modules out among
// these (docs/desktop-planning-design.md).
const MODELS = Object.freeze({
  claude: Object.freeze({ normal: 'sonnet', hard: 'opus',
    options: Object.freeze([['sonnet', 'Sonnet（省额度）'], ['opus', 'Opus（质量高）']]) }),
  deepseek: Object.freeze({ normal: 'deepseek/deepseek-v4-flash', hard: 'deepseek/deepseek-v4-pro',
    options: Object.freeze([['deepseek/deepseek-v4-flash', 'V4 Flash（便宜）'], ['deepseek/deepseek-v4-pro', 'V4 Pro（质量高）']]) }),
  // Antigravity: Gemini 4 Neon at the High thinking level (the level is part of the id; antigravity.google/docs/models, `agy models`);
  // 难 modules use the Extra level. Neon needs a paid Google plan.
  antigravity: Object.freeze({ normal: 'gemini-4-neon-high', hard: 'gemini-4-neon-xhigh',
    options: Object.freeze([['gemini-4-neon-high', 'Gemini 4 Neon High'], ['gemini-4-neon-xhigh', 'Gemini 4 Neon Extra（质量最高）']]) }),
  glm: Object.freeze({ normal: 'zhipuai/glm-5.3-flash', hard: 'zhipuai/glm-5.3',
    options: Object.freeze([['zhipuai/glm-5.3-flash', 'GLM-5.3 Flash（便宜）'], ['zhipuai/glm-5.3', 'GLM-5.3（质量高）']]) }),
});
const LEVELS = Object.freeze(['normal', 'hard']);

// The preset model for this provider and level ('normal': saves quota, 'hard': higher quality; null: the program's own default).
function modelFor(id, level) {
  provider(id);
  if (!LEVELS.includes(level)) throw new Error('unknown level');
  return MODELS[id] ? MODELS[id][level] : null;
}

// What a provider is good at, in a sentence, for the planning AI deciding who does which module.
function strengths(id) {
  provider(id);
  const parts = [REASONS.write[id] && '写代码：' + REASONS.write[id], REASONS.review[id] && '检查：' + REASONS.review[id],
    REASONS.ui[id] && '看图：' + REASONS.ui[id]].filter(Boolean);
  return parts.length ? parts.join('；') + '。' : '';
}

const BY_ID = new Map(PROVIDERS.map(p => [p.id, p]));
const ROLE_IDS = new Set(ROLES.map(r => r.id));

// Old settings and outlines may still name 'gemini' (Gemini CLI, retired for personal accounts): it now means Antigravity.
const ALIASES = Object.freeze({ gemini: 'antigravity' });
function canonical(id) { return Object.prototype.hasOwnProperty.call(ALIASES, id) ? ALIASES[id] : id; }

function provider(id) {
  const found = BY_ID.get(canonical(id));
  if (!found) throw new Error('unknown provider');
  return found;
}

function role(id) {
  if (!ROLE_IDS.has(id)) throw new Error('unknown role');
  return id;
}

// For each role, the recommended provider among those the user has, and why. Checking code prefers a different provider than the one
// writing it. Looking at screens is only recommended for a provider known to see images.
function recommend(available) {
  const have = PROVIDERS.map(p => p.id).filter(id => available.includes(id));
  const pick = (ranking, ok) => ranking.find(id => have.includes(id) && ok(id)) || null;
  const write = pick(RANKING.write, () => true);
  let review = pick(RANKING.review, id => id !== write);
  let reviewReason = review ? (REASONS.review[review] || REASONS.review.other) : null;
  if (!review && write) {
    review = write;
    reviewReason = '你只有这一个，所以它会检查自己写的代码；有第二个时建议换成另一个';
  }
  const ui = pick(RANKING.ui, id => provider(id).vision === true);
  const plan = pick(RANKING.plan, () => true);
  return {
    plan: plan && { provider: plan, reason: REASONS.plan[plan] || '在你已有的里面最适合做规划' },
    write: write && { provider: write, reason: REASONS.write[write] || '在你已有的里面最适合写代码' },
    review: review && { provider: review, reason: reviewReason },
    ui: ui ? { provider: ui, reason: REASONS.ui[ui] || '能看图' }
      : { provider: null, reason: '你已有的里面没有确定能看图的，这一项可以先空着' },
  };
}

// ---- running the programs ---------------------------------------------------------------------------------------------------
const MARKER = '__SUPER_AGENT__';
const DETECT_TIMEOUT_MS = 15000;

// The user's login shell. An app opened from the Finder may have no SHELL: then the account's own shell (macOS: zsh), not bash,
// whose startup files would not set the PATH the user's programs are on.
function shellOf(env = process.env, platform = process.platform) {
  if (env.SHELL) return env.SHELL;
  try { const s = os.userInfo().shell; if (s && path.isAbsolute(s)) return s; } catch { /* no account entry */ }
  return platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

function shellFor(commandLine, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', commandLine] };
  return { file: shellOf(env, platform), args: ['-ilc', commandLine] };
}

function commandOf(id) {
  const p = provider(id);
  return p.method === 'apikey' ? OPENCODE.command : p.command;
}

// The command that installs (or, run again, brings up to date) this provider's program on this platform.
function installOf(id, platform = process.platform) {
  const p = provider(id);
  const line = p.method === 'apikey' ? OPENCODE.install : p.install;
  return typeof line === 'string' ? line : (platform === 'win32' ? line.win32 : line.posix);
}

// Updating: the program's own updater where it has one (agy update), otherwise installing the latest version again.
function updateOf(id, platform = process.platform) {
  const p = provider(id);
  return p.method === 'login' && p.update ? p.update : installOf(id, platform);
}

// Does installing it need npm? (Antigravity has its own installer.)
function needsNpm(id) {
  const p = provider(id);
  return p.method === 'apikey' || p.npm !== false;
}

// The first a.b.c in a program's --version output, as numbers; null when there is none.
function parseVersion(text) {
  const m = /(\d+)\.(\d+)\.(\d+)/.exec(String(text || ''));
  return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

// True when the installed version is older than the newest one published (as --version and npm print them).
function outdated(version, latest) {
  const have = parseVersion(version);
  const want = parseVersion(latest);
  if (!have || !want) return false;
  for (let i = 0; i < 3; i++) if (have[i] !== want[i]) return have[i] < want[i];
  return false;
}

// The npm package of this provider's program (null for Antigravity, which updates itself with `agy update`).
function packageOf(id) {
  const p = provider(id);
  if (p.method === 'apikey') return OPENCODE.package;
  return p.package || null;
}

// stdin is closed: an interactive login shell whose startup files ask a question (an oh-my-zsh update prompt) would otherwise wait
// for an answer until the time runs out, and the program would look missing.
function run(file, args, { env = process.env, timeout = DETECT_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    let out = '';
    let done = false;
    const finish = ok => { if (!done) { done = true; clearTimeout(timer); resolve({ ok, stdout: out }); } };
    let child;
    try { child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { resolve({ ok: false, stdout: '' }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(false); }, timeout);
    child.stdout.on('data', d => { if (out.length < 1024 * 1024) out += d; });
    child.on('error', () => finish(false));
    child.on('close', code => finish(code === 0));
  });
}

// The program found straight in PATH (Unix): the first executable file of that name, as a shell would run it. The app's PATH starts
// with the login shell's (shell-env.js), so this is the copy a terminal runs, found without starting a shell.
async function direct(command, options = {}) {
  const env = options.env || process.env;
  for (const dir of String(env.PATH || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, command);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (!fs.statSync(file).isFile()) continue;
    } catch { continue; }
    const { stdout } = await run(file, ['--version'], { env, timeout: 10000 });
    const version = stdout.split(/\r?\n/).map(l => l.trim()).find(Boolean) || null;
    return { installed: true, version: version ? version.slice(0, 80) : null, path: file.slice(0, 300), pathVariable: env.PATH };
  }
  return null;
}

async function probe(command, options = {}) {
  const platform = options.platform || process.platform;
  if (platform !== 'win32') {
    const found = await direct(command, options);
    if (found) return found;
  }
  const line = platform === 'win32'
    ? `where ${command} >nul 2>nul && (echo ${MARKER}found & ${command} --version)`
    : `command -v ${command} >/dev/null 2>&1 && printf '%s\\n' '${MARKER}found' "${MARKER}at$(command -v ${command})" "${MARKER}path$PATH" && ${command} --version`;
  const { file, args } = shellFor(line, options);
  const { stdout } = await run(file, args, options);
  const at = stdout.indexOf(MARKER + 'found');
  if (at < 0) return { installed: false, version: null, path: null, pathVariable: null };
  const lines = stdout.slice(at + MARKER.length + 5).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  // Which copy the login shell runs (Unix): a computer can have several, and only the first on PATH is used.
  const where = lines.find(l => l.startsWith(MARKER + 'at'));
  const pathLine = lines.find(l => l.startsWith(MARKER + 'path'));
  const after = lines.filter(l => !l.startsWith(MARKER));
  return { installed: true, version: (after[0] || '').slice(0, 80) || null, path: where ? where.slice(MARKER.length + 2).slice(0, 300) || null : null,
    pathVariable: pathLine ? pathLine.slice(MARKER.length + 4) : null };
}

const PACKAGE = /^(@[a-z0-9-]+\/)?[a-z0-9-]+$/;

// The newest published version of its npm package, asked of npm (needs the network); null when unknown or offline.
async function latestOf(id, options = {}) {
  // Antigravity is not on npm: its newest version is in the manifest its own updater reads (progress.agyManifest).
  if (provider(id).id === 'antigravity') {
    const found = options.fetch ? await require('./progress').agyManifest(options.fetch, options) : null;
    return found && found.version;
  }
  const pkg = packageOf(id);
  if (!pkg || !PACKAGE.test(pkg)) return null;
  const platform = options.platform || process.platform;
  const line = platform === 'win32' ? `echo ${MARKER}& npm view ${pkg} version` : `printf '%s' '${MARKER}' && npm view ${pkg} version`;
  const { file, args } = shellFor(line, options);
  const { stdout } = await run(file, args, options);
  const at = stdout.indexOf(MARKER);
  const v = at < 0 ? null : parseVersion(stdout.slice(at + MARKER.length));
  return v ? v.join('.') : null;
}

// ---- the system proxy ----------------------------------------------------------------------------------------------------------
// Installers (curl, npm, agy) read only the proxy variables, so a proxy set only in the system's network settings is never used by
// them: in a terminal the app opens for an install or update, the variables are filled in from the system settings, unless the
// person already set their own. macOS only (`scutil --proxy`); elsewhere the installers find the system proxy themselves.
const PROXY_HOST = /^[A-Za-z0-9._\-]+$/;

function parseScutil(text) {
  const out = {};
  for (const line of String(text || '').split(/\r?\n/)) {
    const m = /^\s*(\w+)\s*:\s*(\S+)\s*$/.exec(line);
    if (m) out[m[1]] = m[2];
  }
  return out;
}

function proxyEnv(env, scutilText) {
  if (Object.keys(env).some(k => /^(https?|all)_proxy$/i.test(k) && env[k])) return {};   // the person's own setting wins
  const s = parseScutil(scutilText);
  const url = (scheme, host, port) => (PROXY_HOST.test(host || '') && /^\d{1,5}$/.test(port || '') ? `${scheme}://${host}:${port}` : null);
  const out = {};
  const https = s.HTTPSEnable === '1' ? url('http', s.HTTPSProxy, s.HTTPSPort) : null;
  const http = s.HTTPEnable === '1' ? url('http', s.HTTPProxy, s.HTTPPort) : null;
  const socks = s.SOCKSEnable === '1' ? url('socks5h', s.SOCKSProxy, s.SOCKSPort) : null;
  if (https || http) {
    out.https_proxy = out.HTTPS_PROXY = https || http;
    out.http_proxy = out.HTTP_PROXY = http || https;
  } else if (socks) {
    out.all_proxy = out.ALL_PROXY = socks;
  }
  return out;
}

async function systemProxyEnv({ platform = process.platform, env = process.env } = {}) {
  if (platform !== 'darwin') return {};
  const { stdout } = await run('/usr/sbin/scutil', ['--proxy'], { env, timeout: 3000 });
  return proxyEnv(env, stdout);
}

// ---- more than one copy -------------------------------------------------------------------------------------------------------
// A computer can have the same program twice (say one in ~/.local/bin and one from Homebrew): only the first on PATH runs, so an
// update that lands in the other one changes nothing. Copies are looked for in the PATH the user's login shell has (Unix only).
function sameVersion(a, b) { const x = parseVersion(a), y = parseVersion(b); return Boolean(x && y && x.every((n, i) => n === y[i])); }

async function copiesOf(command, pathVariable, options = {}) {
  if ((options.platform || process.platform) === 'win32' || !pathVariable) return [];
  const seen = new Set();
  const found = [];
  for (const dir of pathVariable.split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, command);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (!fs.statSync(file).isFile()) continue;
      const real = fs.realpathSync(file);
      if (seen.has(real)) continue;   // the same program reached by two names
      seen.add(real);
      found.push(file);
    } catch { /* not here */ }
  }
  const versions = await Promise.all(found.map(file => new Promise(resolve => {
    execFile(file, ['--version'], { env: options.env || process.env, timeout: 8000, windowsHide: true, maxBuffer: 65536 },
      (error, stdout) => resolve(error ? null : (parseVersion(stdout) || []).join('.') || null));
  })));
  return found.map((file, i) => ({ path: file, version: versions[i] }));
}

// Copies that are older than the newest copy of the same program and that sit in the user's own home folder (never a system or
// package-manager folder such as /usr or /opt/homebrew): the ones the app may offer to delete.
function removable(copies, home = os.homedir()) {
  const known = copies.filter(c => c.version).map(c => parseVersion(c.version));
  if (copies.length < 2 || !known.length) return [];
  const newest = known.reduce((a, b) => (outdated(a.join('.'), b.join('.')) ? b : a));
  return copies.filter(c => c.version && outdated(c.version, newest.join('.')) && path.resolve(c.path).startsWith(path.resolve(home) + path.sep));
}

// If this program file was installed by npm, where: its npm folder (the --prefix) and package, read from the real path of the file
// (<prefix>/lib/node_modules/<package>/...). null for anything else, such as a program with its own installer.
function npmInstallOf(file) {
  let real;
  try { real = fs.realpathSync(file); } catch { return null; }
  const m = /^(.+?)\/lib\/node_modules\/((?:@[a-z0-9-]+\/)?[a-z0-9-]+)\//.exec(real);
  return m && !/['"\\\n\r$`]/.test(m[1]) ? { prefix: m[1], package: m[2] } : null;
}

const quote = text => "'" + text + "'";   // npmInstallOf has refused any prefix with a quote or other shell character

// The update command that puts the new version where the copy that RUNS lives: an update into npm's default folder would leave an
// older copy earlier on PATH in charge (and add a second one). Falls back to the plain command.
function updateLine(id, inUsePath, platform = process.platform) {
  const p = provider(id);
  if (p.method === 'login' && p.update) return p.update;
  const found = platform !== 'win32' && inUsePath ? npmInstallOf(inUsePath) : null;
  if (found && found.package === packageOf(p.id)) return `npm install -g --prefix ${quote(found.prefix)} ${found.package}@latest`;
  return updateOf(id, platform);
}

// The command that removes an older copy: npm's own uninstall for an npm-installed one, otherwise null (the file itself is removed).
function removeLine(id, file) {
  const found = npmInstallOf(file);
  return found && found.package === packageOf(id) ? `npm uninstall -g --prefix ${quote(found.prefix)} ${found.package}` : null;
}

// What an update leaves beside the program: Antigravity keeps the version it replaced as agy.<number>.old (about 200 MB). Only a plain
// file with exactly that name, in the same folder as the copy that runs, inside the user's home folder.
function backupsOf(command, inUsePath, home = os.homedir()) {
  if (!inUsePath || !path.isAbsolute(inUsePath)) return [];
  const dir = path.dirname(inUsePath);
  if (!path.resolve(dir).startsWith(path.resolve(home) + path.sep)) return [];
  const name = new RegExp('^' + command.replace(/[^A-Za-z0-9]/g, '\\$&') + '\\.\\d+\\.old$');
  let names = [];
  try { names = fs.readdirSync(dir); } catch { return []; }
  const found = [];
  for (const entry of names.filter(n => name.test(n))) {
    const file = path.join(dir, entry);
    try { const info = fs.lstatSync(file); if (info.isFile()) found.push({ path: file, bytes: info.size }); } catch { /* gone */ }
  }
  return found;
}

// Is the program this provider needs there, and is a newer version out? Never starts it interactively, never touches a sign-in.
async function detect(id, options = {}) {
  const p = provider(id);
  const [found, latest] = await Promise.all([probe(commandOf(p.id), options), latestOf(p.id, options).catch(() => null)]);
  const copies = found.installed ? await copiesOf(commandOf(p.id), found.pathVariable, options) : [];
  const { pathVariable, ...rest } = found;
  return { id: p.id, ...rest, latest, outdated: found.installed ? outdated(found.version, latest) : false, copies,
    removable: removable(copies).map(c => c.path), leftovers: found.installed ? backupsOf(commandOf(p.id), found.path) : [] };
}

async function detectNpm(options = {}) {
  return (await probe('npm', options)).installed;
}

// What a terminal for this provider runs. 'connect' starts the coding program; for an API-key provider that is OpenCode with only
// this provider's key in its environment (`secret`, from the keychain; never written anywhere).
// The environment for this provider's program: every provider's key removed, then only this one's added (API-key providers).
function childEnv(id, secret, env = process.env) {
  const p = provider(id);
  const result = { ...env };
  for (const other of PROVIDERS) if (other.keyVar) delete result[other.keyVar];   // only the chosen key, never a stray one
  if (p.method === 'apikey') {
    if (typeof secret !== 'string' || !secret) throw new Error('missing key');
    result[p.keyVar] = secret;
  }
  return result;
}

function launch(id, kind, { secret = null, env = process.env, platform = process.platform, line = null } = {}) {
  provider(id);
  if (kind === 'install') return { ...shellFor(installOf(id, platform), { platform, env }), env: { ...env } };
  if (kind === 'update') return { ...shellFor(line || updateOf(id, platform), { platform, env }), env: { ...env } };
  if (kind !== 'connect') throw new Error('unknown terminal kind');
  return { ...shellFor(commandOf(id), { platform, env }), env: childEnv(id, secret, env) };
}

module.exports = { PROVIDERS, ROLES, RANKING, OPENCODE, MODELS, LEVELS, modelFor, strengths, provider, role, recommend, detect, detectNpm, launch, childEnv, shellFor, commandOf,
  installOf, updateOf, needsNpm, parseVersion, outdated, canonical, packageOf, latestOf, copiesOf, removable, backupsOf, npmInstallOf, updateLine, removeLine, parseScutil, proxyEnv, systemProxyEnv };

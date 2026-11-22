'use strict';
// The AI services a user may have, and how the app connects each one (docs/desktop.md, docs/desktop-model-recommendations.md).
//
// Two ways in:
//   'login'  the vendor's own coding program; the user signs in inside it with their own account (the program keeps the credential);
//   'apikey' an API key the user pastes once; the app keeps it in the system keychain (secrets.js) and hands it only to OpenCode, an
//            open-source multi-vendor coding program, through that one process's environment.
// Everything here is constant: the page can only name a provider id, never a command.

const { execFile } = require('node:child_process');

const OPENCODE = Object.freeze({ command: 'opencode', install: 'npm install -g --allow-scripts=opencode-ai opencode-ai' });

const PROVIDERS = Object.freeze([
  Object.freeze({
    id: 'claude', name: 'Claude', vendor: 'Anthropic', account: 'Claude 订阅（Pro / Max）或 Anthropic 账号', method: 'login',
    command: 'claude', install: 'npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code', vision: true,
  }),
  Object.freeze({
    id: 'codex', name: 'ChatGPT（Codex）', vendor: 'OpenAI', account: 'ChatGPT 订阅或 OpenAI 账号', method: 'login',
    command: 'codex', install: 'npm install -g @openai/codex', vision: true,
  }),
  Object.freeze({
    id: 'gemini', name: 'Gemini', vendor: 'Google', account: 'Google 账号', method: 'login',
    command: 'gemini', install: 'npm install -g @google/gemini-cli', vision: true,
  }),
  Object.freeze({
    id: 'kimi', name: 'Kimi', vendor: 'Moonshot AI', account: 'Kimi 账号或 Moonshot API Key（在程序里登录时二选一）', method: 'login',
    command: 'kimi', install: 'npm install -g --allow-scripts=@moonshot-ai/kimi-code @moonshot-ai/kimi-code', vision: true,
    note: 'Windows 上需要先安装 Git for Windows',
  }),
  Object.freeze({
    id: 'grok', name: 'Grok', vendor: 'xAI', account: 'SuperGrok 订阅（Grok Build 目前是测试版）', method: 'login',
    command: 'grok', install: 'npm install -g --allow-scripts=@xai-official/grok @xai-official/grok', vision: true,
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
  Object.freeze({ id: 'write', name: '写代码' }),
  Object.freeze({ id: 'review', name: '检查代码' }),
  Object.freeze({ id: 'ui', name: '看界面效果' }),
]);

// Recommendation order per role, from public rankings of Sep-Nov 2026 (docs/desktop-model-recommendations.md). The top coding models
// score within a few points of each other, so this is a hint, never a rule; the user decides.
const RANKING = Object.freeze({
  write: ['claude', 'codex', 'deepseek', 'grok', 'glm', 'kimi', 'gemini'],
  review: ['codex', 'claude', 'gemini', 'grok', 'deepseek', 'glm', 'kimi'],
  ui: ['gemini', 'claude', 'codex', 'kimi', 'grok', 'deepseek', 'glm'],
});

const REASONS = Object.freeze({
  write: {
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
    gemini: '看图、理解截图的公开排名在最前面',
    claude: '看图能力强',
    codex: '看图能力强',
    kimi: '看图能力强',
  },
});

const BY_ID = new Map(PROVIDERS.map(p => [p.id, p]));
const ROLE_IDS = new Set(ROLES.map(r => r.id));

function provider(id) {
  const found = BY_ID.get(id);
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
  return {
    write: write && { provider: write, reason: REASONS.write[write] || '在你已有的里面最适合写代码' },
    review: review && { provider: review, reason: reviewReason },
    ui: ui ? { provider: ui, reason: REASONS.ui[ui] || '能看图' }
      : { provider: null, reason: '你已有的里面没有确定能看图的，这一项可以先空着' },
  };
}

// ---- running the programs ---------------------------------------------------------------------------------------------------
const MARKER = '__SUPER_AGENT__';
const DETECT_TIMEOUT_MS = 15000;

function shellFor(commandLine, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', commandLine] };
  return { file: env.SHELL || '/bin/bash', args: ['-ilc', commandLine] };
}

function commandOf(id) {
  const p = provider(id);
  return p.method === 'apikey' ? OPENCODE.command : p.command;
}

function installOf(id) {
  const p = provider(id);
  return p.method === 'apikey' ? OPENCODE.install : p.install;
}

function run(file, args, { env = process.env, timeout = DETECT_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    execFile(file, args, { env, timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      resolve({ ok: !error, stdout: String(stdout || '') });
    });
  });
}

async function probe(command, options = {}) {
  const platform = options.platform || process.platform;
  const line = platform === 'win32'
    ? `where ${command} >nul 2>nul && (echo ${MARKER}found & ${command} --version)`
    : `command -v ${command} >/dev/null 2>&1 && printf '%s\\n' '${MARKER}found' && ${command} --version`;
  const { file, args } = shellFor(line, options);
  const { stdout } = await run(file, args, options);
  const at = stdout.indexOf(MARKER + 'found');
  if (at < 0) return { installed: false, version: null };
  const after = stdout.slice(at + MARKER.length + 5).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return { installed: true, version: (after[0] || '').slice(0, 80) || null };
}

// Is the program this provider needs there? Never starts it interactively, never touches a sign-in.
async function detect(id, options = {}) {
  return { id, ...(await probe(commandOf(id), options)) };
}

async function detectNpm(options = {}) {
  return (await probe('npm', options)).installed;
}

// What a terminal for this provider runs. 'connect' starts the coding program; for an API-key provider that is OpenCode with only
// this provider's key in its environment (`secret`, from the keychain; never written anywhere).
function launch(id, kind, { secret = null, env = process.env, platform = process.platform } = {}) {
  const p = provider(id);
  if (kind === 'install') return { ...shellFor(installOf(id), { platform, env }), env: { ...env } };
  if (kind !== 'connect') throw new Error('unknown terminal kind');
  const childEnv = { ...env };
  for (const other of PROVIDERS) if (other.keyVar) delete childEnv[other.keyVar];   // only the chosen key, never a stray one
  if (p.method === 'apikey') {
    if (typeof secret !== 'string' || !secret) throw new Error('missing key');
    childEnv[p.keyVar] = secret;
  }
  return { ...shellFor(commandOf(id), { platform, env }), env: childEnv };
}

module.exports = { PROVIDERS, ROLES, RANKING, OPENCODE, provider, role, recommend, detect, detectNpm, launch, shellFor, commandOf, installOf };

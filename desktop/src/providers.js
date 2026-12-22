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
const { userShell, executablesOnPath, resolveProgram } = require('./shell-env');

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

// Recommendation order per role (docs/desktop-model-recommendations.md). Since 2026-12-19 the order leans on real users' reports
// (HN, Reddit, X, 知乎, 掘金, Linux.do) with public benchmarks only as a cross-check, and on the user's own results once the scorecard
// has enough of them (costs.quality). It is a hint, never a rule; the user decides.
const RANKING = Object.freeze({
  // planning: Gemini 4 Neon (High) through Antigravity first, as the user chose (2026-12-19: it plans best in their own use and covers
  // many sides). coordinator.js picks its strong (deep-turn) coordinator from this list too, so Neon now comes before Claude there.
  plan: ['antigravity', 'claude', 'codex', 'deepseek', 'glm', 'kimi', 'grok'],
  // writing: Claude first (2026-12-19 user decision, replacing the 2026-11-25 Neon-first order): users report it runs longest unattended
  // and is quick and cheap on small fixes; Codex tops public coding rankings but often refuses security code; Neon is third.
  write: ['claude', 'codex', 'antigravity', 'deepseek', 'glm', 'grok', 'kimi'],
  review: ['codex', 'claude', 'deepseek', 'antigravity', 'glm', 'grok', 'kimi'],
  ui: ['antigravity', 'claude', 'codex', 'kimi', 'grok', 'deepseek', 'glm'],
});

const REASONS = Object.freeze({
  plan: {
    antigravity: 'Gemini 4 Neon（High）擅长把需求拆成多方面的计划，乱编少；你实际用下来规划最好',
    claude: '理解需求、拆分模块、写清验收标准都稳，适合复杂、跨文件的规划',
    codex: '推理强，但用户反映容易偷懒、计划偏保守',
    deepseek: '推理能力强，费用低',
    glm: '推理能力强，费用低',
  },
  write: {
    claude: '写代码最稳，能长时间无人看管连续干活；小改动又快又省',
    codex: '写网页和游戏的公开排名第一，但遇到安全相关代码常拒绝，长时间无人看管不够稳',
    antigravity: '写代码正确率接近第一梯队，读大代码库便宜；小改动比 Claude 慢',
    deepseek: '写代码分数接近第一梯队，费用最低',
    glm: '写完整应用接近第一梯队，费用低，连接偶尔不稳',
    grok: '写代码接近第一梯队，但很费 token，额度掉得快',
  },
  review: {
    codex: '检查时误报最少；注意提示词别写"对抗""攻击"之类的词，否则容易拒绝',
    claude: '擅长发现逻辑错误',
    deepseek: '找出的问题最多、最便宜，但误报也多，适合当第二个检查的',
    other: '用和写代码不同的模型来检查，更容易发现问题',
  },
  ui: {
    antigravity: '看设计稿和截图判断最准，盲评设计任务得分最高，乱编最少',
    claude: '看图能力强',
    codex: '看图能力强',
    kimi: '看图能力强',
  },
});

// Two models per provider: "普通" modules use the first (saves quota or money), "难" modules and planning use the second
// (docs/desktop-model-recommendations.md). Only names verified for that program are offered; null means the program's own default
// model. Claude Code takes the aliases sonnet / opus (its --help: an alias for the latest model). The planning AI hands modules out among
// these (docs/desktop-planning-design.md).
// light: work that needs speed more than deep reasoning (gathering material, running an order, tidying notes, a one-word judgment).
// A provider without its own light model uses its normal one.
const DEEPSEEK_FLASH = 'deepseek/deepseek-flash';
const MODELS = Object.freeze({
  claude: Object.freeze({ light: 'haiku', normal: 'sonnet', hard: 'opus',
    options: Object.freeze([['sonnet', 'Sonnet（省额度）'], ['opus', 'Opus（质量高）']]) }),
  // Codex: three verified tiers priced in costs.js (Luna fast/cheap, Sol everyday, Astra strong). ModelCatalog.choose maps to
  // the closest id Codex lists on the user's machine and falls back cleanly when unlisted.
  codex: Object.freeze({ light: 'gpt-6-luna', normal: 'gpt-6.2-sol', hard: 'gpt-6.3-astra',
    options: Object.freeze([['gpt-6.2-sol', 'GPT-6.2 Sol（省额度）'], ['gpt-6.3-astra', 'GPT-6.3 Astra（质量高）']]) }),
  // DeepSeek: V4.1 Flash only, at every level (2026-11-30, the user). Hard work goes to another qualified strong model instead.
  deepseek: Object.freeze({ light: DEEPSEEK_FLASH, normal: DEEPSEEK_FLASH, hard: DEEPSEEK_FLASH,
    options: Object.freeze([[DEEPSEEK_FLASH, 'V4.1 Flash（便宜）']]) }),
  // Antigravity: Gemini 4 Neon at the High thinking level (the level is part of the id; antigravity.google/docs/models, `agy models`).
  // 难 modules too (2026-12-14, the user): on FrontierCode High scores 46.2% and Extra 44.8%, Extra costs about 75% more a run and
  // takes half as long again, and Google calls High the default for most tasks. A module stuck in review still gets Extra
  // (costs.escalateWrite raises the thinking level). Neon needs a paid Google plan.
  // light: Gemini 4 Hydrogen (fast, on every Google plan; model-catalog.js swaps to the closest id agy lists)
  antigravity: Object.freeze({ light: 'gemini-4-hydrogen-low', normal: 'gemini-4-neon-high', hard: 'gemini-4-neon-high',
    options: Object.freeze([['gemini-4-neon-high', 'Gemini 4 Neon High'], ['gemini-4-neon-xhigh', 'Gemini 4 Neon Extra（最慢最贵）']]) }),
  // 智谱: GLM-5.4 for hard work (2026-12-14, the user). There is no GLM-5.4 Flash (models.dev's zhipuai list, the one OpenCode reads,
  // checked 2026-12-14), so light and normal work stays on GLM-5.3 Flash, a tenth of 5.4's price.
  glm: Object.freeze({ light: 'zhipuai/glm-5.3-flash', normal: 'zhipuai/glm-5.3-flash', hard: 'zhipuai/glm-5.4',
    options: Object.freeze([['zhipuai/glm-5.3-flash', 'GLM-5.3 Flash（便宜）'], ['zhipuai/glm-5.4', 'GLM-5.4（质量高）']]) }),
});
const LEVELS = Object.freeze(['light', 'normal', 'hard']);

// ---- models the user allows -------------------------------------------------------------------------------------------------------
// A hard rule checked before anything is sent (planner.argsFor, cleaner's direct HTTP call) and wherever a saved choice is read back:
// DeepSeek is used only as V4.1 Flash, through OpenCode ('deepseek/deepseek-flash') or its own API ('deepseek-flash'). An empty model,
// an old 'V4 Pro' role or outline, a catalog that only lists Pro: all become Flash, never Pro. Old bills and scores keep what they say.
const ALLOWED_MODELS = Object.freeze({ deepseek: Object.freeze([DEEPSEEK_FLASH]) });
const API_MODEL = Object.freeze({ deepseek: 'deepseek-flash' });
function allowedModel(id, model) {
  const list = ALLOWED_MODELS[canonical(id)];
  if (!list) return { model, replaced: false };
  if (list.includes(model)) return { model, replaced: false };
  return { model: list[0], replaced: model !== null && model !== undefined && model !== '' };
}
function modelAllowed(id, model) {
  const list = ALLOWED_MODELS[canonical(id)];
  return !list || list.includes(model);
}

// ---- how hard a model thinks ------------------------------------------------------------------------------------------------------
// The model and its reasoning effort are two separate choices. light / normal / hard describe the work; the effort actually asked of
// the program is set per run here, and what was really sent is kept with the run (planner.effortOf). A program that cannot be told
// says so ('unsupported'); nothing is assumed about what it then used.
const EFFORTS = Object.freeze(['low', 'medium', 'high', 'xhigh']);
const LEVEL_EFFORT = Object.freeze({ light: 'low', normal: 'medium', hard: 'high' });
function effortFor(id, level, model = null) {
  id = canonical(id);
  if (!LEVELS.includes(level)) return null;
  if (id === 'claude') return model === 'haiku' ? null : LEVEL_EFFORT[level];
  if (id === 'codex') return LEVEL_EFFORT[level];
  return null;   // Antigravity: the level is part of the model id; the others take no effort per run
}

// How hard the main work flow (worker.js: writing and checking modules) asks a model to think (2026-12-14, the user agreed to the
// effort study in 「子代理分工调研」): Claude writes hard modules and checks at high. An ordinary module it writes at medium since
// 2026-12-22 (the user, after Anthropic's Opus 5.6 guide: start at medium, a level does not carry over from 5.5); a module sent back
// goes up a level by itself (costs.escalateWrite).
// Codex writes at high, a hard module at xhigh, and checks at xhigh (GPT-6.2 Sol at high or xhigh comes
// close to Astra for about a quarter of the cost; OpenAI lists code review as the place for xhigh). Code is never written at low.
// Antigravity's level is in its model id; Haiku and the OpenCode / Kimi / Grok programs take none. null: nothing sent.
const WORK_EFFORT = Object.freeze({
  claude: Object.freeze({ write: 'medium', hard: 'high', review: 'high' }),
  codex: Object.freeze({ write: 'high', hard: 'xhigh', review: 'xhigh' }),
});
// The planning AI says a module is hard by giving it the hard model (the outline carries no difficulty), so Opus counts as hard work.
const hardClaude = model => /opus/.test(String(model || ''));
function workEffort(id, model, action, level = 'normal') {
  const table = WORK_EFFORT[canonical(id)];
  if (!table || (canonical(id) === 'claude' && model === 'haiku')) return null;
  if (action === 'write') return level === 'hard' || (canonical(id) === 'claude' && hardClaude(model)) ? table.hard : table.write;
  return table.review;
}
// How hard a model thinks, by task type and difficulty together (2026-12-16, the user: 「根据难易程度选择不同的模型和不同的思考强度，
// 还有任务类型」). The type is what the step does: writing code, checking work, planning / analysing, or prose and chores. At normal
// difficulty in the balanced mode this is WORK_EFFORT: Claude checks at high, Codex writes at high and checks at
// xhigh; an ordinary module Claude writes thinks at medium (2026-12-22). Code and checks never go below medium; a light piece of prose thinks at low. 'save' takes one step off code and checks at
// normal difficulty; 'quality' lifts normal prose to high. Antigravity's level is in its model id; Haiku and the others take none.
const TASK_TYPE = Object.freeze({ write: 'code', code: 'code', change: 'code', review: 'check', check: 'check', critique: 'check',
  plan: 'plan', analyze: 'plan', roadmap: 'plan', pivot: 'plan', experiment: 'plan', draft: 'prose' });
const TASK_EFFORT = Object.freeze({
  code: Object.freeze({ light: 'medium', normal: 'high', hard: 'high' }),
  check: Object.freeze({ light: 'medium', normal: 'high', hard: 'high' }),
  plan: Object.freeze({ light: 'medium', normal: 'high', hard: 'high' }),
  prose: Object.freeze({ light: 'low', normal: 'medium', hard: 'high' }),
});
// Codex is told one step more where OpenAI points xhigh: checking at any but light difficulty, and hard code.
const CODEX_XHIGH = Object.freeze({ code: ['hard'], check: ['normal', 'hard'] });
const taskTypeOf = stage => TASK_TYPE[typeof stage === 'string' ? stage.toLowerCase() : ''] || 'prose';
function effortForTask({ provider: id, model = null, stage = 'write', difficulty = 'normal', mode = 'balanced' } = {}) {
  const canon = canonical(id);
  if (canon !== 'claude' && canon !== 'codex') return null;
  if (canon === 'claude' && model === 'haiku') return null;
  const diff = LEVELS.includes(difficulty) ? difficulty : 'normal';
  const type = taskTypeOf(stage);
  let effort = TASK_EFFORT[type][diff];
  if (canon === 'codex' && CODEX_XHIGH[type]?.includes(diff)) effort = 'xhigh';
  if (diff === 'normal' && (type === 'code' || type === 'check')) {
    if (mode === 'save') effort = EFFORTS[Math.max(EFFORTS.indexOf('medium'), EFFORTS.indexOf(effort) - 1)];
    if (canon === 'claude' && stage === 'write' && !hardClaude(model) && mode !== 'quality') effort = 'medium';   // a module; research code changes stay high
  } else if (diff === 'normal' && type === 'prose' && mode === 'quality') effort = 'high';
  return effort;
}
// The model level a task runs at: its difficulty, except that a check is never done by the light model (a weak checker lets through
// what it should catch), whatever the piece of work it checks.
function levelForTask(stage, difficulty = 'normal') {
  const diff = LEVELS.includes(difficulty) ? difficulty : 'normal';
  return taskTypeOf(stage) === 'check' && diff === 'light' ? 'normal' : diff;
}
// One thinking level up from `effort` (null when it is already at the top or the program takes none). Antigravity's level is read
// from its model id when no effort is given.
const LEVELED_ID = /^(gemini-[0-9][a-z0-9.]*-[a-z]+)-(low|medium|high|xhigh)$/;
function raiseEffort(id, model, effort = null) {
  id = canonical(id);
  let now = EFFORTS.includes(effort) ? effort : null;
  if (!now && id === 'antigravity') now = (typeof model === 'string' && model.match(LEVELED_ID) || [])[2] || null;
  if (!now || (id === 'claude' && model === 'haiku') || !['claude', 'codex', 'antigravity'].includes(id)) return null;
  const at = EFFORTS.indexOf(now);
  return at < EFFORTS.length - 1 ? EFFORTS[at + 1] : null;
}

// The preset model for this provider and level ('normal': saves quota, 'hard': higher quality; null: the program's own default).
function modelFor(id, level) {
  const p = provider(id);
  if (!LEVELS.includes(level)) throw new Error('unknown level');
  return MODELS[p.id] ? MODELS[p.id][level] ?? MODELS[p.id].normal : null;
}

// Whether this AI has a strong model for hard work, above its light one. DeepSeek (V4.1 Flash only) has not: hard judgments, rescues
// and independent hard reviews go to another qualified strong model; an AI on its program's own default (unknown) counts. Gemini
// does: its hard work is Neon High, the same model as its ordinary work, which is no light model.
function hasHardModel(id) {
  const m = MODELS[canonical(id)];
  return !m || m.hard !== m.light;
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
  if (!found) throw new Error('软件不认识这个 AI（unknown provider）');
  return found;
}

function role(id) {
  if (!ROLE_IDS.has(id)) throw new Error('unknown role');
  return id;
}

// For each role, the recommended provider among those the user has, and why. Checking code prefers a different provider than the one
// writing it. Looking at screens is only recommended for a provider known to see images.
// A provider whose program was looked for and not found on this computer (missing) is passed over while one that is there fits; it is
// recommended only when none of the user's others fits (2.0 release check: Neon tops planning, but an Antigravity not installed yet
// must not become the planner by default).
function recommend(available, { missing = [] } = {}) {
  const have = PROVIDERS.map(p => p.id).filter(id => available.includes(id));
  const absent = new Set(missing);
  const pick = (ranking, ok) => ranking.find(id => have.includes(id) && !absent.has(id) && ok(id))
    || ranking.find(id => have.includes(id) && ok(id)) || null;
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

function shellFor(commandLine, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', commandLine] };
  return { file: env.SHELL || userShell(env, platform), args: ['-ilc', commandLine] };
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
    const finish = (ok, code = null, signal = null, timedOut = false) => {
      if (!done) { done = true; clearTimeout(timer); resolve({ ok, stdout: out, code, signal, timedOut }); }
    };
    let child;
    try { child = spawn(file, args, { env, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }); } catch { resolve({ ok: false, stdout: '', code: null, signal: null, timedOut: false }); return; }
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(false, null, null, true); }, timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', d => { if (out.length < 1024 * 1024) out += d; });
    child.on('error', () => finish(false));
    child.on('close', (code, signal) => finish(code === 0, code, signal));
  });
}

// A program that is there but cannot run: found on PATH, yet `--version` was killed at once or ended with an error and printed no
// version. This is what an install cut off half way leaves (a native program only partly downloaded: macOS refuses to start a file
// whose signature does not match and kills it), and what an npm package whose setup step never ran leaves (a stand-in that only
// prints instructions). A version check that simply took too long (a slow login shell) is not counted: that says nothing.
// 'killed': stopped by the system the moment it started; 'failed': started but ended with an error. null: it runs.
function brokenOf(result) {
  if (!result || result.ok || result.timedOut) return null;
  if (parseVersion(result.stdout)) return null;
  if (result.signal || (Number.isInteger(result.code) && result.code >= 128)) return 'killed';   // through a shell: 128 + the signal
  if (Number.isInteger(result.code) && result.code !== 0) return 'failed';
  return null;
}

async function probe(command, options = {}) {
  const location = await resolveProgram(command, options);
  if (!location) return null;
  const env = { ...(options.env || process.env), PATH: location.path };
  const program = location.shell ? shellFor(command + ' --version', { ...options, env }) : { file: location.file, args: ['--version'] };
  const result = await run(program.file, program.args, { env, timeout: 10000 });
  const { ok, stdout } = result;
  const broken = brokenOf(result);
  const firstLine = broken ? null : stdout.split(/\r?\n/).map(line => line.trim()).find(Boolean);
  const numeric = ok ? parseVersion(stdout) : null;
  return { location, version: firstLine?.slice(0, 80) || null, numeric: numeric?.join('.') || null, broken };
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

async function copiesOf(command, pathVariable, options = {}, primary = null) {
  if ((options.platform || process.platform) === 'win32' || !pathVariable) return [];
  const seen = new Set();
  const found = [];
  for (const file of executablesOnPath(command, pathVariable)) {
    try {
      const real = fs.realpathSync(file);
      if (seen.has(real)) continue;   // the same program reached by two names
      seen.add(real);
      found.push(file);
    } catch { /* not here */ }
  }
  const versions = await Promise.all(found.map(file => {
    if (primary && file === primary.location.file) return primary.numeric;
    return new Promise(resolve => {
      execFile(file, ['--version'], { env: options.env || process.env, timeout: 8000, windowsHide: true, maxBuffer: 65536 },
        (error, stdout) => resolve(error ? null : (parseVersion(stdout) || []).join('.') || null));
    });
  }));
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
  if (found && found.package === packageOf(p.id)) return `npm install -g --prefix ${quote(found.prefix)}${scriptsOf(p.id)} ${found.package}@latest`;
  return updateOf(id, platform);
}

// The `--allow-scripts=…` part of the install command (with a space before it), or ''. Claude's npm package puts its real program in
// place in a setup step that npm runs only when allowed: an update without it would leave a stand-in that cannot start.
function scriptsOf(id) {
  const m = /\s(--allow-scripts=\S+)/.exec(installOf(id, 'posix'));
  return m ? ' ' + m[1] : '';
}

// Putting back a program that is there but cannot run (brokenOf): removed first, then installed again fresh, in the same place as
// the broken copy, with its optional packages asked for (Codex's real program is one: an npm set to leave them out installs a Codex
// that says "Missing optional dependency"). A plain install of the same version would keep the half-downloaded files npm thinks it already has. A program
// npm did not install (Antigravity's own installer) is simply installed again.
function reinstallLine(id, inUsePath, platform = process.platform) {
  const p = provider(id);
  const pkg = packageOf(p.id);
  if (!pkg || !needsNpm(p.id)) return installOf(id, platform);
  const found = platform !== 'win32' && inUsePath ? npmInstallOf(inUsePath) : null;
  if (found && found.package === pkg) {
    return `npm uninstall -g --prefix ${quote(found.prefix)} ${pkg} && npm install -g --prefix ${quote(found.prefix)} --include=optional${scriptsOf(p.id)} ${pkg}@latest`;
  }
  return `npm uninstall -g ${pkg} && ` + installOf(id, platform).replace(/^npm install -g /, 'npm install -g --include=optional ');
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
  const command = commandOf(p.id);
  const [found, latest] = await Promise.all([probe(command, options), options.latest === false ? null : latestOf(p.id, options).catch(() => null)]);
  const version = found?.version || null;
  const activePath = found && (options.platform || process.platform) !== 'win32' ? found.location.file.slice(0, 300) : null;
  const copies = found ? await copiesOf(command, found.location.path, options, found) : [];
  return { id: p.id, installed: Boolean(found), version, path: activePath, latest, outdated: outdated(version, latest),
    broken: found ? found.broken : null, copies, removable: removable(copies).map(c => c.path), leftovers: found ? backupsOf(command, activePath) : [] };
}

async function detectNpm(options = {}) {
  return Boolean(await resolveProgram('npm', options));
}

// What a terminal for this provider runs. 'connect' starts the coding program; for an API-key provider that is OpenCode with only
// this provider's key in its environment (`secret`, from the keychain; never written anywhere).
// The environment for this provider's program: every provider's key removed, then only this one's added (API-key providers).
function childEnv(id, secret, env = process.env) {
  const p = provider(id);
  const result = { ...env };
  for (const other of PROVIDERS) if (other.keyVar) delete result[other.keyVar];   // only the chosen key, never a stray one
  if (result.ANTHROPIC_API_KEY === '') delete result.ANTHROPIC_API_KEY;
  if (result.OPENAI_API_KEY === '') delete result.OPENAI_API_KEY;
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

module.exports = { PROVIDERS, ROLES, RANKING, OPENCODE, MODELS, LEVELS, DEEPSEEK_FLASH, ALLOWED_MODELS, API_MODEL, allowedModel, modelAllowed, hasHardModel, EFFORTS, effortFor, workEffort, effortForTask, levelForTask, taskTypeOf, raiseEffort, WORK_EFFORT, modelFor, strengths, provider, role, recommend, detect, detectNpm, launch, childEnv, shellFor, commandOf,
  installOf, updateOf, needsNpm, parseVersion, outdated, canonical, packageOf, latestOf, copiesOf, removable, backupsOf, npmInstallOf, updateLine, reinstallLine, brokenOf, removeLine, parseScutil, proxyEnv, systemProxyEnv };

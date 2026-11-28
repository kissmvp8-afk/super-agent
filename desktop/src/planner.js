'use strict';
// Runs the chosen AI's own program non-interactively (docs/desktop-planning-design.md). Three modes:
//   plan    write or check an outline, in a NEW EMPTY temporary folder (never the project folder), read only;
//   write   develop one module, in the app's work copy of the project (workspace.js), never the user's own folder;
//   review  check one fixed version, in a throwaway copy of exactly that version, read only where the program supports it.
//
// Safety by construction:
//   * the command line is constant per provider and mode (MODES below); the user's words never appear in it: the prompt goes in
//     through standard input or a file in the working folder; the few instruction arguments are Chinese without spaces, so even
//     Windows' cmd.exe cannot split or misread them; the only variable part is a model name, checked against MODEL (letters, digits
//     and . _ : / - only) and, for an API-key provider, required to be that provider's own model;
//   * only this provider's API key is in its environment (providers.childEnv), output is bounded, the run has a time limit and can
//     be cancelled, and the task file (or, in plan mode, the whole temporary folder) is removed afterwards.

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const providers = require('./providers');
const { resolveProgram } = require('./shell-env');
const { CLAUDE_EFFORT } = require('./model-info');
const { captureExecution } = require('./execution-capture');
const { scrubExecutionOutput } = require('./redaction');

class PlannerError extends Error {}

function stoppedError(message, aborted = false) {
  return Object.assign(new PlannerError(message), { aborted });
}

const PROMPT_FILE = 'request.md';
const TASK_FILE = '.super-agent-task.md';   // write and review: a hidden name that cannot clash with a project's own request.md
const READ_FILE = '请阅读当前文件夹中的request.md，严格按照其中的要求作答，只输出要求的内容。';
const READ_ATTACHED = '请严格按照附件request.md中的要求作答，只输出要求的内容。';
const WRITE_FILE = '请阅读当前文件夹中的.super-agent-task.md，按照其中的要求完成工作，最后按要求汇报。';
const WRITE_ATTACHED = '请按照附件.super-agent-task.md中的要求完成工作，最后按要求汇报。';
const CHECK_FILE = '请阅读当前文件夹中的.super-agent-task.md，按照其中的要求检查，不要修改任何文件，只输出要求的内容。';
const CHECK_ATTACHED = '请按照附件.super-agent-task.md中的要求检查，不要修改任何文件，只输出要求的内容。';

// Claude prints its answer as a stream of JSON events, so the app can show its progress as before and read how many tokens the run
// used (the last event). The answer itself is the same text as without these switches.
const CLAUDE_STREAM = Object.freeze(['--output-format', 'stream-json', '--verbose']);

const HEADLESS = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--permission-mode', 'plan'], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'read-only', '-'], input: 'stdin' },
  antigravity: { args: ['--mode', 'plan', '-p', READ_FILE], input: 'file' },
  kimi: { args: ['-p', READ_FILE], input: 'file' },
  grok: { args: ['--prompt-file', PROMPT_FILE, '--permission-mode', 'plan'], input: 'file' },
  deepseek: { args: ['run', '-m', 'deepseek/deepseek-v4-pro', '-f', PROMPT_FILE, READ_ATTACHED], input: 'file' },
  glm: { args: ['run', '-m', 'zhipuai/glm-5.3', '-f', PROMPT_FILE, READ_ATTACHED], input: 'file' },
});

// Writing a module: allowed to change files in the working folder (each program's own "accept edits" mode); Codex additionally
// confines the commands it runs to that folder with its sandbox. Nothing here allows bypassing every permission check.
const WRITE = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--permission-mode', 'acceptEdits'], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'workspace-write', '-'], input: 'stdin' },
  antigravity: { args: ['--mode', 'accept-edits', '-p', WRITE_FILE], input: 'file' },
  kimi: { args: ['-y', '-p', WRITE_FILE], input: 'file' },
  grok: { args: ['--prompt-file', TASK_FILE, '--permission-mode', 'acceptEdits'], input: 'file' },
  deepseek: { args: ['run', '-m', 'deepseek/deepseek-v4-pro', '-f', TASK_FILE, WRITE_ATTACHED], input: 'file' },
  glm: { args: ['run', '-m', 'zhipuai/glm-5.3', '-f', TASK_FILE, WRITE_ATTACHED], input: 'file' },
});

// Checking a version: read-only modes where the program has one; it always runs on a throwaway copy, so even a program without a
// read-only mode cannot change the work copy or the project.
const REVIEW = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--permission-mode', 'plan'], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'read-only', '-'], input: 'stdin' },
  antigravity: { args: ['--mode', 'plan', '-p', CHECK_FILE], input: 'file' },
  kimi: { args: ['-p', CHECK_FILE], input: 'file' },
  grok: { args: ['--prompt-file', TASK_FILE, '--permission-mode', 'plan'], input: 'file' },
  deepseek: { args: ['run', '-m', 'deepseek/deepseek-v4-pro', '-f', TASK_FILE, CHECK_ATTACHED], input: 'file' },
  glm: { args: ['run', '-m', 'zhipuai/glm-5.3', '-f', TASK_FILE, CHECK_ATTACHED], input: 'file' },
});

// For memory maintenance the input is text, with no project, shell, plugins or model tools.
const TEXT = Object.freeze({
  claude: { args: ['-p', ...CLAUDE_STREAM, '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'], input: 'stdin' },
  codex: { args: ['exec', '--ignore-user-config', '--ignore-rules', '--ephemeral', '--skip-git-repo-check', '-s', 'read-only',
    ...['shell_tool','unified_exec','apps','plugins','view_image','image_generation','multi_agent','code_mode_host'].flatMap(feature => ['--disable',feature]),
    '-c', 'web_search="disabled"', '-'], input: 'stdin' },
  kimi: { args: ['--print', '--agent-file', 'agent.yaml'], input: 'stdin' },
});
const MODES = Object.freeze({ plan: HEADLESS, write: WRITE, review: REVIEW, text: TEXT });
const MODEL = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,79}$/;
const OPENCODE_PREFIX = Object.freeze({ deepseek: 'deepseek/', glm: 'zhipuai/' });

// The constant command line with the chosen model (null: the program's own default). Throws for a model that is not allowed.
function argsFor(id, mode, model = null) {
  id = providers.canonical(id);
  const table = MODES[mode];
  const spec = table && table[id];
  if (!spec) return null;
  if (model === null || model === undefined) return [...spec.args];
  if (typeof model !== 'string' || !MODEL.test(model)) throw new PlannerError('模型名称只能用字母、数字和 . _ : / -，不能有空格');
  const args = [...spec.args];
  if (OPENCODE_PREFIX[id]) {
    if (!model.startsWith(OPENCODE_PREFIX[id])) throw new PlannerError('这一家的模型名称要以 ' + OPENCODE_PREFIX[id] + ' 开头');
    args[args.indexOf('-m') + 1] = model;
    return args;
  }
  if (id === 'claude') {   // the app also sets how hard Claude thinks (model-info.js): shown to the user as is
    const effort = CLAUDE_EFFORT[model];
    return ['--model', model, ...(effort ? ['--effort', effort] : []), ...args];
  }
  if (id === 'codex') return [args[0], '-m', model, ...args.slice(1)];
  if (id === 'antigravity') return ['--model', model, ...args];
  return ['-m', model, ...args];   // kimi, grok
}

const MAX_OUTPUT = 2 * 1024 * 1024;
const SEND_TAIL = 120 * 1024;   // what goes to the backend: the end of the output, where the marked answer is
const TIMEOUT_MS = 15 * 60 * 1000;
const WRITE_TIMEOUT_MS = 45 * 60 * 1000;
const timeoutFor = (mode, timeout) => timeout || (mode === 'write' ? WRITE_TIMEOUT_MS : TIMEOUT_MS);

// Claude's event stream (CLAUDE_STREAM) turned back into text: what it says along the way (for the progress view), its final answer
// and the tokens of the run. A line that is not one of its events is kept as plain text, so an older program still works.
function claudeStream() {
  let pending = '', result = null, usage = null, failed = false;
  const line = text => {
    const trimmed = text.trim();
    if (!trimmed) return '';
    let event = null;
    if (trimmed[0] === '{') try { event = JSON.parse(trimmed); } catch { event = null; }
    if (!event || typeof event.type !== 'string') return text + '\n';
    if (event.type === 'assistant' && Array.isArray(event.message?.content)) {
      return event.message.content.map(part => part?.type === 'text' && typeof part.text === 'string' ? part.text + '\n'
        : part?.type === 'tool_use' && typeof part.name === 'string' ? '（' + part.name + '）\n' : '').join('');
    }
    if (event.type === 'result') {
      if (typeof event.result === 'string') result = event.result;
      if (event.usage && typeof event.usage === 'object') usage = event.usage;
      failed = event.is_error === true;
    }
    return '';
  };
  return {
    push(chunk) {
      pending += chunk;
      const lines = pending.split('\n');
      pending = lines.pop();
      return lines.map(line).join('');
    },
    end() {
      const rest = line(pending);
      pending = '';
      return { rest, result, failed, tokens: tokensOf(usage) };
    },
  };
}

// Tokens of one run as {input, output, cached} (input includes what was read from the program's cache), or null when unknown.
function tokensOf(usage) {
  if (!usage) return null;
  const n = v => Number.isFinite(v) && v >= 0 ? Math.round(v) : 0;
  const cached = n(usage.cache_read_input_tokens);
  const input = n(usage.input_tokens) + n(usage.cache_creation_input_tokens) + cached;
  const output = n(usage.output_tokens);
  return input || output ? { input, output, cached } : null;
}

// Codex prints the run's total at the end ("tokens used 12,345"); only the total is known.
function codexTokens(text) {
  const all = [...String(text || '').matchAll(/tokens used\D{0,4}([\d,]+)/gi)];
  const total = all.length ? Number(all.at(-1)[1].replace(/,/g, '')) : NaN;
  return Number.isFinite(total) && total > 0 ? { total } : null;
}

function killTree(child, platform) {
  try {
    if (platform === 'win32') execFile('taskkill', ['/pid', String(child.pid), '/T', '/F'], { windowsHide: true }, () => {});
    else process.kill(-child.pid, 'SIGTERM');
  } catch {
    try { child.kill(); } catch { /* gone */ }
  }
}

// Why a program ended badly, in plain words, when its own output says so (the page turns these into one sentence and a "帮我解决"
// button: renderer/friendly.js). Quota first: a used-up quota is often reported with an HTTP status that looks like a sign-in problem.
const QUOTA_SIGNS = /usage limit|rate.?limit|quota|too many requests|\b429\b|credit balance|limit reached|resource.?exhausted|insufficient.?quota/i;
const LOGIN_SIGNS = /not logged in|log ?in again|please (run )?\/?log ?in|login required|unauthori[sz]ed|\b401\b|invalid api key|authentication (failed|error|required)|token (has )?expired/i;
const OFFLINE_SIGNS = /service (?:temporarily )?unavailable|bad gateway|gateway timeout|connection (?:refused|reset|failed)|ECONN(?:REFUSED|RESET)|EAI_AGAIN|ENETUNREACH|\b(?:502|503|504)\b/i;
function failureWords(name, said) {
  if (QUOTA_SIGNS.test(said)) return name + ' 的额度用完了';
  if (LOGIN_SIGNS.test(said)) return name + ' 需要重新登录';
  if (OFFLINE_SIGNS.test(said)) return name + ' 的服务暂时连不上';
  return name + ' 没有正常完成（可能需要重新登录，或额度用完了）';
}

// Run once. Returns capture metadata only, after the broker records the receipt.
async function run(id, prompt, { mode = 'plan', cwd = null, model = null, secret = null, env = process.env, platform = process.platform,
  timeout = null, onProgress = () => {}, onExecuted = null, signal = null, stageRefs = null,
  broker = null, authority = null, captureRoot = null, importEvidence = null } = {}) {
  if (!broker || typeof broker.launch !== 'function' || typeof broker.receipt !== 'function') {
    throw new PlannerError('缺少执行代理');
  }
  if (!authority || typeof authority !== 'object' || Array.isArray(authority) ||
      Object.getPrototypeOf(authority) === Object.prototype || Object.getPrototypeOf(authority) === null) {
    throw new PlannerError('缺少有效执行授权');
  }
  if (typeof captureRoot !== 'string' || !captureRoot) throw new PlannerError('缺少受保护的输出目录');
  if (typeof importEvidence !== 'function') throw new PlannerError('缺少证据导入功能');
  id = providers.canonical(id);
  const spec = MODES[mode] && MODES[mode][id];
  if (!spec) throw new PlannerError(mode === 'plan' ? '这一家暂时不能用来做规划，请在“AI 助手”里换一家' : '这一家暂时不能用来写代码或检查');
  const args = argsFor(id, mode, model);
  if (typeof prompt !== 'string' || !prompt) throw new PlannerError('没有要发给 AI 的内容');
  const isolated = mode === 'plan' || mode === 'text';
  if (!isolated && (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())) throw new PlannerError('工作文件夹不对');
  const checkCancelled = () => { if (signal?.aborted) throw stoppedError('已取消', true); };
  checkCancelled();
  const where = await resolveProgram(providers.commandOf(id), { platform, env });
  checkCancelled();
  if (!where) throw new PlannerError('没有找到 ' + providers.provider(id).name + ' 的程序，请先在“AI 助手”里安装');
  const childEnv = { ...providers.childEnv(id, secret, env), PATH: where.path || env.PATH || '' };
  const dir = isolated ? fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-plan-')) : cwd;
  const file = path.join(dir, mode === 'plan' ? PROMPT_FILE : TASK_FILE);
  const limit = timeoutFor(mode, timeout);
  let stagingPrompt = false;
  let child = null;
  const abort = () => {
    if (child) killTree(child, platform);
  };
  try {
    let finalPrompt = prompt;
    if (typeof stageRefs === 'function') {
      const add = stageRefs(dir);
      checkCancelled();
      if (typeof add === 'string' && add) finalPrompt += add;
    }
    if (mode !== 'text') {
      stagingPrompt = true;
      fs.writeFileSync(file, finalPrompt, { mode: 0o600 });
    }
    if (mode === 'text' && id === 'kimi') {
      fs.writeFileSync(path.join(dir,'agent.yaml'), 'version: 1\nagent:\n  name: cleaner\n  system_prompt_path: ./system.md\n  tools: []\n  subagents: {}\n');
      fs.writeFileSync(path.join(dir,'system.md'), '只整理输入的文字，按要求返回结果。');
    }
    checkCancelled();
    signal?.addEventListener('abort', abort, { once: true });
    const launched = await broker.launch(authority, ({ action, profile }) => {
      checkCancelled();
      if (action.provider !== id || action.kind !== mode ||
          (typeof model === 'string' && model !== action.model)) {
        throw new PlannerError('执行授权不匹配');
      }
      if (!['text', 'report', 'workspace-change', 'patch'].includes(action.expected_output_class)) {
        throw new PlannerError('输出类别无效');
      }
      // Its own process group (Unix), so stopping it also stops whatever it started (a test run, a dev server).
      child = spawn(where.file, args, {
        cwd: dir, env: childEnv, shell: where.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32',
      });
      if(onExecuted) child.once('spawn',onExecuted);
      child.stdin.on('error', () => {});   // a program that does not read its input must not crash the app
      if (spec.input === 'stdin') child.stdin.end(finalPrompt);
      else child.stdin.end();
      const capture = captureExecution(child, {
        root: captureRoot,
        maxBytes: MAX_OUTPUT,
        timeoutMs: limit,
        stop: () => killTree(child, platform),
        onProgress: meta => onProgress(meta),
        scrubText: text => {
          const r = scrubExecutionOutput(text, typeof secret === 'string' && secret ? [secret] : []);
          if (typeof r !== 'string') throw new Error('sanitizer failed');
          return r;
        },
        secrets: typeof secret === 'string' && secret ? [secret] : [],
        outputClass: action.expected_output_class,
        importEvidence,
      });
      return { child, capture };
    });
    const captured = await launched.capture;
    await broker.receipt(authority, {
      outcome: captured.outcome,
      raw_artifact_digest: captured.raw_artifact_digest,
      sanitized_artifact_digest: captured.sanitized_artifact_digest,
      truncated: captured.truncated,
    });
    if (captured.exit_code !== null && captured.exit_code !== 0) {
      throw new PlannerError('没有正常完成');
    }
    return Object.freeze({
      outcome: captured.outcome,
      exit_code: captured.exit_code,
      captured_bytes: captured.captured_bytes,
      truncated: captured.truncated,
      sanitization: captured.sanitization,
      raw_artifact_digest: captured.raw_artifact_digest,
      sanitized_artifact_digest: captured.sanitized_artifact_digest,
      tokens: null,
      promptChars: finalPrompt.length,
    });
  } finally {
    signal?.removeEventListener('abort', abort);
    if (isolated) fs.rmSync(dir, { recursive: true, force: true });
    else if (stagingPrompt) fs.rmSync(file, { force: true });
  }
}

module.exports = { claudeStream, tokensOf, codexTokens, failureWords, HEADLESS, WRITE, REVIEW, MODES, MODEL, PROMPT_FILE, TASK_FILE, argsFor, timeoutFor, run, resolve: resolveProgram, PlannerError };

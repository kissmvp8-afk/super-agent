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
const { CLAUDE_EFFORT } = require('./model-info');

class PlannerError extends Error {}

const PROMPT_FILE = 'request.md';
const TASK_FILE = '.super-agent-task.md';   // write and review: a hidden name that cannot clash with a project's own request.md
const READ_FILE = '请阅读当前文件夹中的request.md，严格按照其中的要求作答，只输出要求的内容。';
const READ_ATTACHED = '请严格按照附件request.md中的要求作答，只输出要求的内容。';
const WRITE_FILE = '请阅读当前文件夹中的.super-agent-task.md，按照其中的要求完成工作，最后按要求汇报。';
const WRITE_ATTACHED = '请按照附件.super-agent-task.md中的要求完成工作，最后按要求汇报。';
const CHECK_FILE = '请阅读当前文件夹中的.super-agent-task.md，按照其中的要求检查，不要修改任何文件，只输出要求的内容。';
const CHECK_ATTACHED = '请按照附件.super-agent-task.md中的要求检查，不要修改任何文件，只输出要求的内容。';

const HEADLESS = Object.freeze({
  claude: { args: ['-p', '--permission-mode', 'plan'], input: 'stdin' },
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
  claude: { args: ['-p', '--permission-mode', 'acceptEdits'], input: 'stdin' },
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
  claude: { args: ['-p', '--permission-mode', 'plan'], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'read-only', '-'], input: 'stdin' },
  antigravity: { args: ['--mode', 'plan', '-p', CHECK_FILE], input: 'file' },
  kimi: { args: ['-p', CHECK_FILE], input: 'file' },
  grok: { args: ['--prompt-file', TASK_FILE, '--permission-mode', 'plan'], input: 'file' },
  deepseek: { args: ['run', '-m', 'deepseek/deepseek-v4-pro', '-f', TASK_FILE, CHECK_ATTACHED], input: 'file' },
  glm: { args: ['run', '-m', 'zhipuai/glm-5.3', '-f', TASK_FILE, CHECK_ATTACHED], input: 'file' },
});

// For memory maintenance the input is text, with no project, shell, plugins or model tools.
const TEXT = Object.freeze({
  claude: { args: ['-p', '--tools', '', '--strict-mcp-config', '--mcp-config', '{"mcpServers":{}}', '--setting-sources', '', '--disable-slash-commands', '--no-session-persistence'], input: 'stdin' },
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
const MARKER = '__SUPER_AGENT_PATH__';


function capture(file, args, { env, timeout = 15000 } = {}) {
  return new Promise(resolve => {
    execFile(file, args, { env, timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => resolve(String(stdout || '')));
  });
}

// Where the program is and the PATH it needs, as the user's own login shell sees them (Unix), or `where` (Windows).
async function resolve(command, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    const found = (await capture('where', [command], { env })).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const exe = found.find(f => /\.(exe|cmd|bat)$/i.test(f));
    return exe ? { file: exe, shell: /\.(cmd|bat)$/i.test(exe), path: env.PATH || env.Path || '' } : null;
  }
  const shell = env.SHELL || '/bin/bash';
  const out = await capture(shell, ['-ilc', `printf '%s\\n' "${MARKER}$(command -v ${command})" "${MARKER}$PATH"`], { env });
  const lines = out.split('\n').filter(l => l.startsWith(MARKER)).map(l => l.slice(MARKER.length));
  if (lines.length < 2 || !lines[0] || !path.isAbsolute(lines[0])) return null;
  return { file: lines[0], shell: false, path: lines[1] };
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

// Run once. Returns {output, tail} (tail: what to hand to the backend). PlannerError with a plain message otherwise; `aborted` is
// true on it when the run was cancelled (signal), so the caller can tell a stop from a failure.
async function run(id, prompt, { mode = 'plan', cwd = null, model = null, secret = null, env = process.env, platform = process.platform,
  timeout = null, onProgress = () => {}, onExecuted = null, signal = null, stageRefs = null } = {}) {
  id = providers.canonical(id);
  const spec = MODES[mode] && MODES[mode][id];
  if (!spec) throw new PlannerError(mode === 'plan' ? '这一家暂时不能用来做规划，请在“AI 助手”里换一家' : '这一家暂时不能用来写代码或检查');
  const args = argsFor(id, mode, model);
  if (typeof prompt !== 'string' || !prompt) throw new PlannerError('没有要发给 AI 的内容');
  const isolated = mode === 'plan' || mode === 'text';
  if (!isolated && (typeof cwd !== 'string' || !path.isAbsolute(cwd) || !fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory())) throw new PlannerError('工作文件夹不对');
  const where = await resolve(providers.commandOf(id), { platform, env });
  if (!where) throw new PlannerError('没有找到 ' + providers.provider(id).name + ' 的程序，请先在“AI 助手”里安装');
  const childEnv = { ...providers.childEnv(id, secret, env), PATH: where.path || env.PATH || '' };
  const dir = isolated ? fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-plan-')) : cwd;
  const file = path.join(dir, mode === 'plan' ? PROMPT_FILE : TASK_FILE);
  const limit = timeoutFor(mode, timeout);
  try {
    let finalPrompt = prompt;
    if (typeof stageRefs === 'function') {
      const add = stageRefs(dir);
      if (typeof add === 'string' && add) finalPrompt += add;
    }
    if (mode !== 'text') fs.writeFileSync(file, finalPrompt, { mode: 0o600 });
    if (mode === 'text' && id === 'kimi') {
      fs.writeFileSync(path.join(dir,'agent.yaml'), 'version: 1\nagent:\n  name: cleaner\n  system_prompt_path: ./system.md\n  tools: []\n  subagents: {}\n');
      fs.writeFileSync(path.join(dir,'system.md'), '只整理输入的文字，按要求返回结果。');
    }
    return await new Promise((resolvePromise, reject) => {
      // Its own process group (Unix), so stopping it also stops whatever it started (a test run, a dev server).
      const child = spawn(where.file, args, {
        cwd: dir, env: childEnv, shell: where.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], detached: platform !== 'win32',
      });
      let output = '';
      let errors = '';     // the end of what it said on stderr: why it failed, when it says so
      let tooLong = false;
      let finished = false;
      const timer = setTimeout(() => stop('AI 太久没有完成（超过 ' + Math.round(limit / 60000) + ' 分钟），已停止'), limit);
      const abort = () => stop('已取消', true);
      if (signal) {
        if (signal.aborted) { abort(); return; }
        signal.addEventListener('abort', abort, { once: true });
      }
      function stop(message, aborted = false) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        killTree(child, platform);
        const error = new PlannerError(message);
        error.aborted = aborted;
        reject(error);
      }
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        output += chunk;
        if (output.length > MAX_OUTPUT && !tooLong) { tooLong = true; stop('AI 返回的内容太长了'); }
        onProgress(chunk);
      });
      child.stderr.on('data', chunk => { errors = (errors + chunk).slice(-4000); onProgress(chunk); });
      child.stdin.on('error', () => {});   // a program that does not read its input must not crash the app
      if(onExecuted) child.once('spawn',onExecuted);
      child.on('error', () => stop('没能启动 ' + providers.provider(id).name + ' 的程序'));
      child.on('close', code => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', abort);
        if (code !== 0) {
          reject(new PlannerError(failureWords(providers.provider(id).name, output.slice(-600) + '\n' + errors)));
          return;
        }
        resolvePromise({ output, tail: output.slice(-SEND_TAIL) });
      });
      if (spec.input === 'stdin') child.stdin.end(finalPrompt);
      else child.stdin.end();
    });
  } finally {
    if (isolated) fs.rmSync(dir, { recursive: true, force: true });
    else fs.rmSync(file, { force: true });
  }
}

module.exports = { failureWords, HEADLESS, WRITE, REVIEW, MODES, MODEL, PROMPT_FILE, TASK_FILE, argsFor, timeoutFor, run, resolve, PlannerError };

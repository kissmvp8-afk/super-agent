'use strict';
// Runs the chosen AI's own program non-interactively to write or check an outline (docs/desktop-planning-design.md).
//
// Safety by construction:
//   * it runs in a NEW EMPTY temporary folder, never the project folder, so planning cannot change a project file;
//   * the command line is constant per provider (HEADLESS below); the user's words never appear in it: the prompt goes in through
//     standard input or a file named request.md in that temporary folder; the few instruction arguments are Chinese without spaces,
//     so even Windows' cmd.exe cannot split or misread them;
//   * only this provider's API key is in its environment (providers.childEnv), output is bounded, the run has a time limit and can
//     be cancelled, and the temporary folder is removed afterwards.

const { execFile, spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const providers = require('./providers');

const PROMPT_FILE = 'request.md';
const READ_STDIN = '请严格按照标准输入中的要求作答，只输出要求的内容。';
const READ_FILE = '请阅读当前文件夹中的request.md，严格按照其中的要求作答，只输出要求的内容。';
const READ_ATTACHED = '请严格按照附件request.md中的要求作答，只输出要求的内容。';

const HEADLESS = Object.freeze({
  claude: { args: ['-p', '--permission-mode', 'plan'], input: 'stdin' },
  codex: { args: ['exec', '--skip-git-repo-check', '-s', 'read-only', '-'], input: 'stdin' },
  gemini: { args: ['-p', READ_STDIN, '--approval-mode', 'plan'], input: 'stdin' },
  kimi: { args: ['-p', READ_FILE], input: 'file' },
  grok: { args: ['--prompt-file', PROMPT_FILE, '--permission-mode', 'plan'], input: 'file' },
  deepseek: { args: ['run', '-m', 'deepseek/deepseek-v4-pro', '-f', PROMPT_FILE, READ_ATTACHED], input: 'file' },
  glm: { args: ['run', '-m', 'zhipuai/glm-5.3', '-f', PROMPT_FILE, READ_ATTACHED], input: 'file' },
});

const MAX_OUTPUT = 2 * 1024 * 1024;
const SEND_TAIL = 120 * 1024;   // what goes to the backend: the end of the output, where the marked answer is
const TIMEOUT_MS = 15 * 60 * 1000;
const MARKER = '__SUPER_AGENT_PATH__';

class PlannerError extends Error {}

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

// Run once. Returns {output, tail} (tail: what to hand to the backend). PlannerError with a plain message otherwise.
async function run(id, prompt, { secret = null, env = process.env, platform = process.platform, timeout = TIMEOUT_MS,
  onProgress = () => {}, signal = null } = {}) {
  const spec = HEADLESS[id];
  if (!spec) throw new PlannerError('这一家暂时不能用来做规划，请在“AI 助手”里换一家');
  if (typeof prompt !== 'string' || !prompt) throw new PlannerError('没有要发给 AI 的内容');
  const where = await resolve(providers.commandOf(id), { platform, env });
  if (!where) throw new PlannerError('没有找到 ' + providers.provider(id).name + ' 的程序，请先在“AI 助手”里安装');
  const childEnv = { ...providers.childEnv(id, secret, env), PATH: where.path || env.PATH || '' };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-plan-'));
  try {
    fs.writeFileSync(path.join(dir, PROMPT_FILE), prompt, { mode: 0o600 });
    return await new Promise((resolvePromise, reject) => {
      const child = spawn(where.file, spec.args, {
        cwd: dir, env: childEnv, shell: where.shell, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      });
      let output = '';
      let tooLong = false;
      let finished = false;
      const timer = setTimeout(() => stop('AI 太久没有完成（超过 ' + Math.round(timeout / 60000) + ' 分钟），已停止'), timeout);
      const abort = () => stop('已取消');
      if (signal) signal.addEventListener('abort', abort, { once: true });
      function stop(message) {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        try { child.kill(); } catch { /* gone */ }
        reject(new PlannerError(message));
      }
      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      child.stdout.on('data', chunk => {
        output += chunk;
        if (output.length > MAX_OUTPUT && !tooLong) { tooLong = true; stop('AI 返回的内容太长了'); }
        onProgress(chunk);
      });
      child.stderr.on('data', chunk => onProgress(chunk));
      child.stdin.on('error', () => {});   // a program that does not read its input must not crash the app
      child.on('error', () => stop('没能启动 ' + providers.provider(id).name + ' 的程序'));
      child.on('close', code => {
        if (finished) return;
        finished = true;
        clearTimeout(timer);
        if (signal) signal.removeEventListener('abort', abort);
        if (code !== 0) {
          reject(new PlannerError(providers.provider(id).name + ' 没有正常完成（可能需要重新登录，或额度用完了）'));
          return;
        }
        resolvePromise({ output, tail: output.slice(-SEND_TAIL) });
      });
      if (spec.input === 'stdin') child.stdin.end(prompt);
      else child.stdin.end();
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { HEADLESS, PROMPT_FILE, run, resolve, PlannerError };

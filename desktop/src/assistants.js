'use strict';
// The three AI assistants the app connects (docs/desktop.md). Each is the vendor's own command-line program, installed and signed in
// by the user in a visible terminal inside the app. The app never reads, copies or stores their credentials: it only checks whether
// the program is installed, and remembers that the user said they finished signing in.

const { execFile } = require('node:child_process');

const ASSISTANTS = Object.freeze([
  Object.freeze({
    id: 'claude', name: 'Claude', role: '负责写代码', command: 'claude',
    package: '@anthropic-ai/claude-code',
    // Claude Code needs its own postinstall step; npm 11 skips dependency install scripts unless they are allowed by name.
    install: 'npm install -g --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code',
  }),
  Object.freeze({
    id: 'codex', name: 'Codex', role: '负责检查代码', command: 'codex',
    package: '@openai/codex', install: 'npm install -g @openai/codex',
  }),
  Object.freeze({
    id: 'gemini', name: 'Gemini', role: '负责看界面效果', command: 'gemini',
    package: '@google/gemini-cli', install: 'npm install -g @google/gemini-cli',
  }),
]);

const BY_ID = new Map(ASSISTANTS.map(a => [a.id, a]));
const MARKER = '__SUPER_AGENT__';
const DETECT_TIMEOUT_MS = 15000;

function assistant(id) {
  const found = BY_ID.get(id);
  if (!found) throw new Error('unknown assistant');
  return found;
}

// How to run a fixed command line as the user would in their own terminal: through their login shell on macOS and Linux (so PATH
// includes what nvm, Homebrew or npm added), through cmd.exe on Windows (npm installs .cmd shims there). The command text always comes
// from the constants above, never from the window.
function shellFor(commandLine, { platform = process.platform, env = process.env } = {}) {
  if (platform === 'win32') {
    return { file: env.ComSpec || 'cmd.exe', args: ['/d', '/s', '/c', commandLine] };
  }
  return { file: env.SHELL || '/bin/bash', args: ['-ilc', commandLine] };
}

function run(file, args, { env = process.env, timeout = DETECT_TIMEOUT_MS } = {}) {
  return new Promise(resolve => {
    execFile(file, args, { env, timeout, windowsHide: true, maxBuffer: 1024 * 1024 }, (error, stdout) => {
      resolve({ ok: !error, stdout: String(stdout || '') });
    });
  });
}

// Is the program there, and which version? Never starts it interactively and never touches its sign-in.
async function detect(id, options = {}) {
  const { command } = assistant(id);
  const platform = options.platform || process.platform;
  const probe = platform === 'win32'
    ? `where ${command} >nul 2>nul && (echo ${MARKER}found & ${command} --version)`
    : `command -v ${command} >/dev/null 2>&1 && printf '%s\\n' '${MARKER}found' && ${command} --version`;
  const { file, args } = shellFor(probe, options);
  const { stdout } = await run(file, args, options);
  const at = stdout.indexOf(MARKER + 'found');
  if (at < 0) return { id, installed: false, version: null };
  const after = stdout.slice(at + MARKER.length + 5).split(/\r?\n/).map(s => s.trim()).filter(Boolean);
  return { id, installed: true, version: (after[0] || '').slice(0, 80) || null };
}

async function detectNpm(options = {}) {
  const platform = options.platform || process.platform;
  const probe = platform === 'win32' ? `where npm >nul 2>nul && echo ${MARKER}found`
    : `command -v npm >/dev/null 2>&1 && printf '%s\\n' '${MARKER}found'`;
  const { file, args } = shellFor(probe, options);
  return (await run(file, args, options)).stdout.includes(MARKER + 'found');
}

// What a terminal opened for this assistant runs: 'connect' starts the program itself (it asks the user to sign in the first time),
// 'install' runs its npm install command.
function launch(id, kind, options = {}) {
  const a = assistant(id);
  if (kind === 'connect') return shellFor(a.command, options);
  if (kind === 'install') return shellFor(a.install, options);
  throw new Error('unknown terminal kind');
}

module.exports = { ASSISTANTS, assistant, detect, detectNpm, launch, shellFor, MARKER };

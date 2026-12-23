'use strict';
// An app opened from the Finder (or the Dock) on macOS does not get the PATH a terminal has: launchd gives it only
// /usr/bin:/bin:/usr/sbin:/sbin, and often no SHELL either. The AI programs the user installed (Claude Code in ~/.local/bin or an nvm
// folder, Codex from Homebrew or npm, agy in ~/.local/bin, ...) are then "not installed" to the app, while their sign-ins and quota
// files are plainly there. So, once at start, the app asks the user's own login shell for its PATH and puts it first, adds the usual
// install folders that exist (in case the shell does not answer), and remembers which shell the user has.
//
// The shell runs its own startup files and reports only PATH.

const { spawn, execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const MARK = '__SUPER_AGENT_ENV__';
const TIMEOUT_MS = 6000;
const PROGRAM_NAME = /^[a-zA-Z0-9][a-zA-Z0-9._-]*$/;

// The user's login shell: $SHELL when the app has it, else the one in the user's account (macOS: /bin/zsh by default).
function userShell(env = process.env, platform = process.platform) {
  if (env.SHELL && path.isAbsolute(env.SHELL)) return env.SHELL;
  try { const s = os.userInfo().shell; if (s && path.isAbsolute(s) && fs.existsSync(s)) return s; } catch { /* no account entry */ }
  return platform === 'darwin' ? '/bin/zsh' : '/bin/bash';
}

// Folders AI programs are commonly installed to, newest nvm/fnm Node first. Only the ones that exist on this computer.
function usualFolders(home = os.homedir(), platform = process.platform) {
  const nodeVersions = dir => {
    try {
      return fs.readdirSync(dir).filter(n => /^v?\d+/.test(n))
        .sort((a, b) => b.replace(/^v/, '').localeCompare(a.replace(/^v/, ''), undefined, { numeric: true }))
        .map(n => path.join(dir, n, 'bin'));
    } catch { return []; }
  };
  const list = [
    path.join(home, '.local', 'bin'),
    path.join(home, '.claude', 'local'),
    path.join(home, '.npm-global', 'bin'),
    path.join(home, '.volta', 'bin'),
    path.join(home, '.bun', 'bin'),
    path.join(home, '.asdf', 'shims'),
    path.join(home, '.local', 'share', 'mise', 'shims'),
    ...(platform === 'darwin' ? [path.join(home, 'Library', 'pnpm'), '/opt/homebrew/bin', '/opt/homebrew/sbin'] : [path.join(home, '.local', 'share', 'pnpm')]),
    '/usr/local/bin',
    ...nodeVersions(path.join(home, '.nvm', 'versions', 'node')),
    ...nodeVersions(path.join(home, '.local', 'share', 'fnm', 'node-versions')).map(d => d.replace(/bin$/, path.join('installation', 'bin'))),
  ];
  return list.filter(d => { try { return fs.statSync(d).isDirectory(); } catch { return false; } });
}

// `env` output between two marks -> { NAME: value }. Values with newlines are rare and not needed (only PATH is used).
function parseEnv(text) {
  const s = String(text || '');
  const a = s.indexOf(MARK), b = s.lastIndexOf(MARK);
  if (a < 0 || b <= a) return null;
  const out = {};
  for (const line of s.slice(a + MARK.length, b).split('\n')) {
    const at = line.indexOf('=');
    if (at > 0 && /^[A-Za-z_][A-Za-z0-9_]*$/.test(line.slice(0, at))) out[line.slice(0, at)] = line.slice(at + 1);
  }
  return out;
}

const PROXY_VARS = Object.freeze(['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'NO_PROXY', 'http_proxy', 'https_proxy', 'all_proxy', 'no_proxy']);

// The login shell's environment, or null if it did not answer in time. stdin is closed so a startup file that asks a question
// (an "update oh-my-zsh? [Y/n]" prompt) cannot hold it.
function readLoginEnv(shell, env = process.env, timeout = TIMEOUT_MS) {
  return new Promise(resolve => {
    let out = '';
    let done = false;
    let child, timer;
    const finish = value => { if (!done) { done = true; clearTimeout(timer); resolve(value); } };
    const vars = ['PATH', 'CLAUDE_CONFIG_DIR', 'CODEX_HOME', ...PROXY_VARS];
    const fmt = vars.map(k => `${k}=%s\\n`).join('');
    const args = vars.map(k => `"\${${k}:-}"`).join(' ');
    try {
      child = spawn(shell, ['-ilc', `printf '%s${fmt}%s' '${MARK}' ${args} '${MARK}'`], {
        env: { ...env, DISABLE_AUTO_UPDATE: 'true', ZSH_TMUX_AUTOSTART: 'false', ZSH_TMUX_AUTOSTARTED: 'true' },
        stdio: ['ignore', 'pipe', 'ignore'], detached: false, windowsHide: true,
      });
    } catch { finish(null); return; }
    timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* gone */ } finish(parseEnv(out)); }, timeout);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => {
      if (done) return;
      out += chunk;
      if (out.length > 1024 * 1024) {
        child.kill('SIGKILL');
        finish(null);
      }
    });
    child.on('error', () => finish(null));
    child.on('close', () => finish(parseEnv(out)));
  });
}

// PATH entries in order, each once.
function mergePath(...lists) {
  const seen = new Set();
  const out = [];
  for (const list of lists) for (const dir of String(list || '').split(path.delimiter)) {
    if (!dir || seen.has(dir)) continue;
    seen.add(dir);
    out.push(dir);
  }
  return out.join(path.delimiter);
}

// The usual install folders at the end of PATH, at once: enough to find Python while the login shell is still answering.
function addUsualFolders({ env = process.env, platform = process.platform, home = os.homedir() } = {}) {
  env.PATH = mergePath(env.PATH, usualFolders(home, platform).join(path.delimiter));
}

// Changes `env` (process.env by default) in place: the login shell's PATH first, then the usual folders, then what the app had.
// Also carries over CLAUDE_CONFIG_DIR / CODEX_HOME and proxy variables if set in the login shell, so Finder-launched apps match
// the terminal's CLI and network state. Windows: nothing to do (apps get the user's PATH/env there). Returns what it did, for the log.
async function adoptLoginEnv({ env = process.env, platform = process.platform, home = os.homedir(), timeout = TIMEOUT_MS } = {}) {
  if (platform === 'win32') return { changed: false };
  const shell = userShell(env, platform);
  if (!env.SHELL) env.SHELL = shell;
  const login = await readLoginEnv(shell, env, timeout);
  const before = env.PATH || '';
  const beforeClaudeDir = env.CLAUDE_CONFIG_DIR;
  const beforeCodexHome = env.CODEX_HOME;
  env.PATH = mergePath(login && login.PATH, usualFolders(home, platform).join(path.delimiter), before);
  if (!env.CLAUDE_CONFIG_DIR && login?.CLAUDE_CONFIG_DIR && path.isAbsolute(login.CLAUDE_CONFIG_DIR)) env.CLAUDE_CONFIG_DIR = login.CLAUDE_CONFIG_DIR;
  if (!env.CODEX_HOME && login?.CODEX_HOME && path.isAbsolute(login.CODEX_HOME)) env.CODEX_HOME = login.CODEX_HOME;
  let proxyChanged = false;
  for (const key of PROXY_VARS) {
    const val = login && login[key];
    if (!env[key] && typeof val === 'string' && val.length > 0 && val.length <= 512 && !/[\r\n\u0000-\u001f]/.test(val)) {
      env[key] = val;
      proxyChanged = true;
    }
  }
  return {
    changed: env.PATH !== before || env.CLAUDE_CONFIG_DIR !== beforeClaudeDir || env.CODEX_HOME !== beforeCodexHome || proxyChanged,
    shell,
    answered: Boolean(login && login.PATH),
  };
}

// Executable files in Unix search order. Keep the selected path, even when it is a symlink to the installed program.
function* executablesOnPath(command, searchPath) {
  if (typeof command !== 'string' || !PROGRAM_NAME.test(command)) return;
  for (const dir of String(searchPath || '').split(path.delimiter)) {
    if (!path.isAbsolute(dir)) continue;
    const file = path.join(dir, command);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      if (fs.statSync(file).isFile()) yield file;
    } catch { /* unreadable or absent from this directory */ }
  }
}

async function resolveProgram(command, { platform = process.platform, env = process.env, timeout = 15000 } = {}) {
  if (typeof command !== 'string' || !PROGRAM_NAME.test(command)) return null;
  if (platform === 'win32') {
    const listing = await new Promise(resolve => {
      execFile('where', [command], { env, timeout, windowsHide: true }, (_, stdout) => resolve(String(stdout || '')));
    });
    const file = listing.split(/\r?\n/).map(s => s.trim()).find(s => path.win32.isAbsolute(s) && /\.(exe|cmd|bat)$/i.test(s));
    return file ? { file, shell: /\.(cmd|bat)$/i.test(file), path: env.PATH || env.Path || '' } : null;
  }
  const first = executablesOnPath(command, env.PATH).next().value;
  if (first) return { file: first, shell: false, path: env.PATH };
  const login = await readLoginEnv(userShell(env, platform), env, timeout);
  const file = login?.PATH && executablesOnPath(command, login.PATH).next().value;
  return file ? { file, shell: false, path: login.PATH } : null;
}

module.exports = { adoptLoginEnv, addUsualFolders, userShell, usualFolders, parseEnv, mergePath, readLoginEnv, executablesOnPath, resolveProgram, PROXY_VARS };

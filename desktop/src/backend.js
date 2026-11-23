'use strict';
// The app's connection to its Python backend (super_agent/local_backend.py): one child process, JSON lines over its stdio pipes, no
// port. Requests time out; if the process ends, every waiting request fails with a plain message and the next request restarts it.

const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');

const REQUEST_TIMEOUT_MS = 30000;
const GONE = '后台程序停止了，请重试';

// Python 3.10 or newer: SUPER_AGENT_PYTHON if set, else the usual names for this system.
function findPython({ env = process.env, platform = process.platform, check = probe } = {}) {
  // On macOS an app opened from the Finder gets a short PATH without Homebrew, and /usr/bin/python3 may be too old: Homebrew's
  // Pythons are tried by their full paths too.
  const homebrew = platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin'].flatMap(dir =>
    ['python3', 'python3.13', 'python3.12', 'python3.11', 'python3.10'].map(name => [dir + '/' + name, []])) : [];
  const candidates = env.SUPER_AGENT_PYTHON ? [[env.SUPER_AGENT_PYTHON, []]]
    : platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []], ...homebrew];
  for (const [file, args] of candidates) {
    if (check(file, args)) return { file, args };
  }
  return null;
}

function probe(file, args) {
  try {
    execFileSync(file, [...args, '-c', 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else 1)'],
      { stdio: 'ignore', timeout: 10000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

class Backend {
  constructor({ python, repository, dataDir, env = process.env }) {
    this.python = python;
    this.repository = repository;
    this.dataDir = dataDir;
    this.env = env;
    this.child = null;
    this.pending = new Map();
    this.nextId = 1;
    this.buffer = '';
  }

  start() {
    if (this.child) return;
    const child = spawn(this.python.file, [...this.python.args, '-m', 'super_agent.local_backend', '--data-dir', this.dataDir], {
      cwd: this.repository, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...this.env, PYTHONPATH: this.repository, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' },
    });
    this.child = child;
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => this._read(chunk));
    child.stderr.on('data', () => {});   // diagnostics only; never shown or stored
    child.on('exit', () => this._gone(child));
    child.on('error', () => this._gone(child));
    child.stdin.on('error', () => this._gone(child));   // EPIPE when the process died: fail the waiting requests, never crash the app
  }

  request(method, params = {}, { timeout = REQUEST_TIMEOUT_MS } = {}) {
    if (this.child && (this.child.exitCode !== null || this.child.signalCode !== null)) this._gone(this.child);
    this.start();
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('后台程序没有回应，请重试'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      this.child.stdin.write(JSON.stringify({ id, method, params }) + '\n');
    });
  }

  stop() {
    if (this.child) {
      this.child.stdin.end();
      const child = this.child;
      setTimeout(() => { if (child.exitCode === null) child.kill(); }, 3000).unref();
    }
  }

  _read(chunk) {
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      let reply;
      try { reply = JSON.parse(line); } catch { continue; }
      const waiting = this.pending.get(reply.id);
      if (!waiting) continue;
      this.pending.delete(reply.id);
      clearTimeout(waiting.timer);
      if (reply.error) waiting.reject(new Error(String(reply.error.message || GONE)));
      else waiting.resolve(reply.result);
    }
  }

  _gone(child) {
    if (this.child !== child) return;
    this.child = null;
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error(GONE));
      this.pending.delete(id);
    }
  }
}

function repositoryRoot() {
  return path.resolve(__dirname, '..', '..');
}

module.exports = { Backend, findPython, repositoryRoot, REQUEST_TIMEOUT_MS };

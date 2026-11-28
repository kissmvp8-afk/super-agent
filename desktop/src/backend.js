'use strict';
// The app's connection to its Python backend (super_agent/local_backend.py): one child process, JSON lines over its stdio pipes, no
// port. Requests time out; if the process ends, every waiting request fails with a plain message and the next request restarts it.

const { spawn, execFileSync } = require('node:child_process');
const path = require('node:path');
const { EventEmitter } = require('node:events');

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

class Backend extends EventEmitter {
  constructor({ python, repository, dataDir, env = process.env }) {
    super();
    this.on('error', () => {});
    this.python = python;
    this.repository = repository;
    this.dataDir = dataDir;
    this.env = env;
    this.child = null;
    this.keyPipe = null;
    this.restart = false;
    this.pending = new Map();
    this.nextId = 1;
    this.buffer = '';
  }

  start() {
    // Start the backend before constructing the broker: PrivateSession writes its key immediately.
    if (this.child) return;
    if (this.keyPipe) {
      try { this.keyPipe.destroy(); } catch {}
      this.keyPipe = null;
    }
    const child = spawn(this.python.file, [...this.python.args, '-m', 'super_agent.local_backend', '--data-dir', this.dataDir, '--execution-key-fd', '3'], {
      cwd: this.repository, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe', 'pipe'],
      env: { ...this.env, PYTHONPATH: this.repository, PYTHONDONTWRITEBYTECODE: '1', PYTHONIOENCODING: 'utf-8' },
    });
    this.child = child;
    this.keyPipe = child.stdio[3];
    this.buffer = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { if (this.child === child) this._read(chunk); });
    child.stderr.on('data', () => {});   // diagnostics only; never shown or stored
    // 'close' follows the last stdout chunk. A graceful stop can still deliver replies for writes already in the pipe.
    this.closed = new Promise(resolve => child.once('close', () => { this._gone(child); resolve(); }));
    child.on('error', error => { this._gone(child); this.emit('error', error); });
    child.stdin.on('error', () => this._gone(child));   // EPIPE when the process died: fail the waiting requests, never crash the app
    if (this.restart) this.emit('restart');
    this.restart = true;
  }

  async request(method, params = {}, { timeout = REQUEST_TIMEOUT_MS } = {}) {
    const id = this.nextId++;
    let frame;
    try { frame = JSON.stringify({ id, method, params }) + '\n'; }
    catch { throw new Error('请求格式不对'); }
    const child = this.child;
    if (child && (child.stdin.writableEnded || child.exitCode !== null || child.signalCode !== null)) await this.closed;
    this.start();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('后台程序没有回应，请重试'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.child.stdin.write(frame); }
      catch { this._gone(this.child); }
    });
  }

  async requestRaw(line, { timeout = REQUEST_TIMEOUT_MS } = {}) {
    if (typeof line !== 'string') throw new Error('请求格式不对');
    const id = -this.nextId++;
    const child = this.child;
    if (child && (child.stdin.writableEnded || child.exitCode !== null || child.signalCode !== null)) await this.closed;
    this.start();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('后台程序没有回应，请重试'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try { this.child.stdin.write(line + '\n'); }
      catch { this._gone(this.child); }
    });
  }

  close() {
    for (const [id, waiting] of this.pending) {
      if (id >= 0) continue;
      clearTimeout(waiting.timer);
      waiting.reject(new Error(GONE));
      this.pending.delete(id);
    }
  }

  stop() {
    if (this.keyPipe) {
      try { this.keyPipe.destroy(); } catch {}
    }
    this.keyPipe = null;
    if (this.child && !this.child.stdin.writableEnded) {
      const child = this.child;
      child.stdin.end();
      const timer = setTimeout(() => { if (child.exitCode === null && child.signalCode === null) child.kill(); }, 3000);
      timer.unref();
      child.once('close', () => clearTimeout(timer));
    }
  }

  _read(chunk) {
    this.buffer += chunk;
    let at;
    while ((at = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, at);
      this.buffer = this.buffer.slice(at + 1);
      let reply;
      try { reply = JSON.parse(line); } catch {}
      if (!reply || typeof reply.id !== 'number') {
        for (const [id, waiting] of this.pending) {
          if (id >= 0) continue;
          this.pending.delete(id);
          clearTimeout(waiting.timer);
          waiting.resolve(line);
          break;
        }
        continue;
      }
      if (reply.id <= 0) continue;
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
    if (this.keyPipe) {
      try { this.keyPipe.destroy(); } catch {}
    }
    this.keyPipe = null;
    for (const [id, waiting] of this.pending) {
      clearTimeout(waiting.timer);
      waiting.reject(new Error(GONE));
      this.pending.delete(id);
    }
    this.emit('disconnect');
  }
}

function repositoryRoot() {
  return path.resolve(__dirname, '..', '..');
}

module.exports = { Backend, findPython, repositoryRoot, REQUEST_TIMEOUT_MS };

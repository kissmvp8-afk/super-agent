'use strict';
// 训练机 (docs/desktop-floors-research.md "训练机"): where a research floor's training runs. Two kinds:
//   local  this computer: the commands run in a folder here (empty folder = the floor's own work copy);
//   ssh    another computer reached with `ssh -o BatchMode=yes` (a Tailscale machine name works too), with the user's own SSH key:
//          the app never stores a password or a key. The other computer may be Linux/macOS or Windows (OpenSSH server).
// WebShell pages cannot be driven automatically and are not supported.
//
// The two commands (train, eval) are what the user confirmed on the floor's roadmap; they run exactly as written, the AI cannot
// change them. Only the files this round changed are sent (scp), into the machine's folder. After eval the metrics file
// (super_agent_metrics.json) is brought back. One training at a time per machine. A machine marked paid (a rented cloud server)
// is asked about before every round (research.js), and the user is reminded to shut it down afterwards.

const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

class MachineError extends Error {}

const METRICS_FILE = 'super_agent_metrics.json';
const HOST = /^[A-Za-z0-9_][A-Za-z0-9._@-]{0,252}$/;   // user@host or a host alias; never starts with "-" (an ssh option)
const MAX_TAIL = 8000;
const MAX_METRICS_BYTES = 2 * 1024 * 1024;
const MAX_POINTS = 240;   // points kept per curve (enough for a chart; long runs are thinned evenly)

function clean(text, limit, what, { allowEmpty = false } = {}) {
  if (text === undefined || text === null) text = '';
  if (typeof text !== 'string') throw new MachineError(what + '必须是文字');
  const value = text.trim();
  if (!value && !allowEmpty) throw new MachineError(what + '不能是空的');
  if (value.length > limit) throw new MachineError(what + '太长了');
  if (/[\u0000-\u001f\u007f]/.test(value)) throw new MachineError(what + '里不能有换行或控制字符');
  return value;
}

// One machine as the user set it up: { id, name, kind, host, port, os, folder, paid }.
function normalize(input) {
  if (!input || typeof input !== 'object') throw new MachineError('训练机写得不对');
  const kind = input.kind === 'ssh' ? 'ssh' : input.kind === 'local' ? 'local' : null;
  if (!kind) throw new MachineError('训练机只能是「这台电脑」或「用 SSH 连的电脑」');
  const name = clean(input.name, 30, '训练机的名字');
  const out = { id: typeof input.id === 'string' && /^m-[0-9a-f]{12}$/.test(input.id) ? input.id : 'm-' + crypto.randomBytes(6).toString('hex'),
    name, kind, host: null, port: null, os: null, folder: '', paid: input.paid === true };
  if (kind === 'ssh') {
    const host = clean(input.host, 253, '地址');
    if (!HOST.test(host)) throw new MachineError('地址只能写成 用户名@机器名 或 机器名（Tailscale 的机器名也行）');
    out.host = host;
    if (input.port !== undefined && input.port !== null && input.port !== '') {
      const port = Number(input.port);
      if (!Number.isInteger(port) || port < 1 || port > 65535) throw new MachineError('端口不对');
      out.port = port;
    }
    out.os = input.os === 'windows' ? 'windows' : 'unix';
    out.folder = clean(input.folder, 400, '训练项目在那台电脑上的文件夹');
  } else {
    out.os = process.platform === 'win32' ? 'windows' : 'unix';
    out.folder = clean(input.folder, 400, '文件夹', { allowEmpty: true });
    if (out.folder && !path.isAbsolute(out.folder)) throw new MachineError('文件夹要写完整路径');
  }
  if (out.os === 'windows' && /["%^&|<>]/.test(out.folder)) throw new MachineError('文件夹路径里不能有 " % ^ & | < > 这些符号');
  return out;
}

// The command line run on the machine, in its folder: the user's command exactly as confirmed, after a cd into the folder.
function remoteLine(machine, command) {
  const folder = machine.folder;
  if (machine.os === 'windows') return 'cd /d "' + folder.replace(/\//g, '\\') + '" && ' + command;
  return "cd '" + folder.replace(/'/g, "'\\''") + "' && " + command;
}

function sshArgs(machine) {
  const args = ['-o', 'BatchMode=yes', '-o', 'ServerAliveInterval=30', '-o', 'ServerAliveCountMax=6', '-o', 'ConnectTimeout=20'];
  if (machine.port) args.push('-p', String(machine.port));
  return args;
}
function scpArgs(machine) {
  const args = ['-q', '-o', 'BatchMode=yes', '-o', 'ConnectTimeout=20'];
  if (machine.port) args.push('-P', String(machine.port));
  return args;
}
// A path on the machine for scp: forward slashes (Windows' OpenSSH takes C:/x/y).
function remotePath(machine, rel) {
  const base = machine.folder.replace(/\\/g, '/').replace(/\/+$/, '');
  return machine.host + ':' + (rel ? base + '/' + rel : base);
}

function safeRel(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 400) throw new MachineError('文件路径不对');
  const parts = rel.split('/');
  if (rel.startsWith('/') || /^[A-Za-z]:/.test(rel) || parts.some(p => !p || p === '.' || p === '..' || /[\u0000-\u001f\\:*?"<>|]/.test(p))) {
    throw new MachineError('文件路径不对：' + rel.slice(0, 80));
  }
  return parts;
}

// Thin a curve to at most MAX_POINTS points, keeping the first and the last.
function thin(points) {
  if (points.length <= MAX_POINTS) return points;
  const out = [];
  const step = (points.length - 1) / (MAX_POINTS - 1);
  for (let i = 0; i < MAX_POINTS; i++) out.push(points[Math.round(i * step)]);
  return out;
}

// The metrics file the evaluation script writes: {"metrics": {key: number}, "curves": {name: [[step, value], ...]}}. Anything else
// in it is dropped; numbers only.
function readMetrics(text) {
  let raw;
  try { raw = JSON.parse(text); } catch { throw new MachineError(METRICS_FILE + ' 不是正确的 JSON'); }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new MachineError(METRICS_FILE + ' 的格式不对');
  const key = k => typeof k === 'string' && /^[A-Za-z0-9_.\-/]{1,60}$/.test(k);
  const metrics = {};
  for (const [k, v] of Object.entries(raw.metrics && typeof raw.metrics === 'object' ? raw.metrics : {}).slice(0, 60)) {
    if (key(k) && typeof v === 'number' && Number.isFinite(v)) metrics[k] = v;
  }
  const curves = {};
  for (const [k, v] of Object.entries(raw.curves && typeof raw.curves === 'object' ? raw.curves : {}).slice(0, 12)) {
    if (!key(k) || !Array.isArray(v)) continue;
    const points = v.filter(p => Array.isArray(p) && p.length >= 2 && Number.isFinite(p[0]) && Number.isFinite(p[1])).map(p => [p[0], p[1]]);
    if (points.length) curves[k] = thin(points);
  }
  if (!Object.keys(metrics).length && !Object.keys(curves).length) throw new MachineError(METRICS_FILE + ' 里没有指标数据');
  return { metrics, curves };
}

class MachineStore {
  constructor(file) {
    this.file = file;
    this.items = [];
    try {
      const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (Array.isArray(raw.machines)) this.items = raw.machines.map(m => { try { return normalize(m); } catch { return null; } }).filter(Boolean);
    } catch { /* none yet */ }
  }
  save() {
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    fs.writeFileSync(this.file + '.tmp', JSON.stringify({ machines: this.items }, null, 1), { mode: 0o600 });
    fs.renameSync(this.file + '.tmp', this.file);
  }
  list() { return this.items.map(m => ({ ...m })); }
  get(id) { const m = this.items.find(x => x.id === id); return m ? { ...m } : null; }
  put(input) {
    const m = normalize(input);
    const at = this.items.findIndex(x => x.id === m.id);
    if (at >= 0) this.items[at] = m; else this.items.push(m);
    if (this.items.length > 20) throw new MachineError('训练机最多 20 台');
    this.save();
    return { ...m };
  }
  remove(id) { this.items = this.items.filter(x => x.id !== id); this.save(); }
}

// Runs programs; injectable so tests need no ssh. spawnFn(file, args, options) -> ChildProcess-like.
class Machines {
  constructor({ spawnFn = spawn, platform = process.platform } = {}) {
    this.spawnFn = spawnFn;
    this.platform = platform;
    this.busy = new Map();   // machine id -> request id running on it
  }

  // Run one program; resolves {code, tail}; rejects only when it could not start or was cancelled.
  exec(file, args, { cwd, shell = false, signal = null, onOutput = () => {} } = {}) {
    return new Promise((resolve, reject) => {
      let child;
      try {
        child = this.spawnFn(file, args, { cwd, shell, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: this.platform !== 'win32' });
      } catch (error) { reject(new MachineError('没能启动：' + error.message)); return; }
      let tail = '';
      const add = chunk => { const s = String(chunk); tail = (tail + s).slice(-MAX_TAIL); onOutput(s); };
      if (child.stdout) child.stdout.on('data', add);
      if (child.stderr) child.stderr.on('data', add);
      let done = false;
      const abort = () => {
        if (done) return;
        try { if (this.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill(); } catch { try { child.kill(); } catch { /* gone */ } }
      };
      if (signal) { if (signal.aborted) abort(); else signal.addEventListener('abort', abort, { once: true }); }
      child.on('error', error => { if (done) return; done = true; reject(new MachineError(error.code === 'ENOENT' ? '这台电脑上没有找到 ' + file + '（要先装好 OpenSSH）' : error.message)); });
      child.on('close', code => {
        if (done) return;
        done = true;
        if (signal && signal.aborted) { const e = new MachineError('已停止'); e.aborted = true; reject(e); return; }
        resolve({ code: code === null ? -1 : code, tail });
      });
    });
  }

  // Run a confirmed command in the machine's folder (local: here; ssh: over ssh). workCopy: the folder for a local machine without one.
  run(machine, command, { workCopy, signal, onOutput } = {}) {
    if (typeof command !== 'string' || !command.trim()) throw new MachineError('还没有确认要跑的命令');
    if (machine.kind === 'local') {
      const cwd = machine.folder || workCopy;
      if (!cwd || !fs.existsSync(cwd)) throw new MachineError('训练文件夹不存在：' + cwd);
      return this.exec(command, [], { cwd, shell: true, signal, onOutput });
    }
    return this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, command)], { signal, onOutput });
  }

  // Can we reach it? {ok, words}
  async check(machine, { workCopy } = {}) {
    if (machine.kind === 'local') {
      const cwd = machine.folder || workCopy;
      return cwd && fs.existsSync(cwd) ? { ok: true, words: '这台电脑，文件夹找到了' } : { ok: false, words: '文件夹不存在：' + cwd };
    }
    try {
      const r = await this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, 'echo ok')]);
      if (r.code === 0 && /ok/.test(r.tail)) return { ok: true, words: '连上了，文件夹也在' };
      return { ok: false, words: sshWords(r.tail) };
    } catch (error) { return { ok: false, words: error.message }; }
  }

  // Send the changed files: [{path, data: Buffer}] into the machine's folder.
  async send(machine, files, { workCopy, signal } = {}) {
    if (!files.length) return;
    if (machine.kind === 'local') {
      const root = machine.folder || workCopy;
      if (root === workCopy) return;   // the commands run in the work copy itself: nothing to send
      for (const f of files) {
        const target = path.join(root, ...safeRel(f.path));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, f.data);
      }
      return;
    }
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-send-'));
    try {
      const dirs = new Set();
      for (const f of files) {
        const parts = safeRel(f.path);
        fs.mkdirSync(path.join(stage, ...parts.slice(0, -1)), { recursive: true });
        fs.writeFileSync(path.join(stage, ...parts), f.data);
        if (parts.length > 1) dirs.add(parts.slice(0, -1).join('/'));
      }
      if (dirs.size) {
        const make = machine.os === 'windows'
          ? [...dirs].map(d => 'if not exist "' + d.replace(/\//g, '\\') + '" mkdir "' + d.replace(/\//g, '\\') + '"').join(' & ')
          : 'mkdir -p ' + [...dirs].map(d => "'" + d.replace(/'/g, "'\\''") + "'").join(' ');
        const r = await this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, make)], { signal });
        if (r.code !== 0) throw new MachineError('没能在训练机上建文件夹：' + sshWords(r.tail));
      }
      for (const f of files) {
        const r = await this.exec('scp', [...scpArgs(machine), path.join(stage, ...safeRel(f.path)), remotePath(machine, f.path)], { signal });
        if (r.code !== 0) throw new MachineError('没能把 ' + f.path + ' 传到训练机：' + sshWords(r.tail));
      }
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }

  // Bring back the metrics file and read it.
  async metrics(machine, { workCopy, signal } = {}) {
    if (machine.kind === 'local') {
      const file = path.join(machine.folder || workCopy, METRICS_FILE);
      if (!fs.existsSync(file)) throw new MachineError('评估跑完了，但没找到 ' + METRICS_FILE);
      if (fs.statSync(file).size > MAX_METRICS_BYTES) throw new MachineError(METRICS_FILE + ' 太大了');
      return readMetrics(fs.readFileSync(file, 'utf8'));
    }
    const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-fetch-'));
    try {
      const local = path.join(stage, METRICS_FILE);
      const r = await this.exec('scp', [...scpArgs(machine), remotePath(machine, METRICS_FILE), local], { signal });
      if (r.code !== 0 || !fs.existsSync(local)) throw new MachineError('没能从训练机取回 ' + METRICS_FILE + '：' + sshWords(r.tail));
      if (fs.statSync(local).size > MAX_METRICS_BYTES) throw new MachineError(METRICS_FILE + ' 太大了');
      return readMetrics(fs.readFileSync(local, 'utf8'));
    } finally { fs.rmSync(stage, { recursive: true, force: true }); }
  }

  // Remove the last round's metrics file before a run, so a run that writes none is noticed.
  async clearMetrics(machine, { workCopy, signal } = {}) {
    if (machine.kind === 'local') { fs.rmSync(path.join(machine.folder || workCopy, METRICS_FILE), { force: true }); return; }
    const line = machine.os === 'windows' ? 'if exist ' + METRICS_FILE + ' del /q ' + METRICS_FILE : 'rm -f ' + METRICS_FILE;
    const r = await this.exec('ssh', [...sshArgs(machine), machine.host, remoteLine(machine, line)], { signal });
    if (r.code !== 0) throw new MachineError('连不上训练机：' + sshWords(r.tail));
  }

  claim(machine, request) {
    const holder = this.busy.get(machine.id);
    if (holder && holder !== request) return false;
    this.busy.set(machine.id, request);
    return true;
  }
  release(machine, request) { if (this.busy.get(machine.id) === request) this.busy.delete(machine.id); }
}

// What an ssh failure means, in plain words.
function sshWords(tail) {
  const t = String(tail || '');
  if (/Permission denied/i.test(t)) return '登录被拒绝：这台电脑的 SSH 钥匙还没加到训练机上（BatchMode 不会问密码）';
  if (/Could not resolve hostname|Name or service not known/i.test(t)) return '找不到这台机器：检查地址，或者 Tailscale 有没有连上';
  if (/Connection timed out|Operation timed out|No route to host/i.test(t)) return '连不上训练机：它可能关机了或不在网络里';
  if (/Host key verification failed/i.test(t)) return '还没信任过这台机器：先在终端里手动 ssh 连一次，确认它的指纹';
  if (/Connection refused/i.test(t)) return '训练机没有开 SSH 服务';
  return t.trim().split('\n').slice(-3).join(' ').slice(0, 300) || '出错了';
}

module.exports = { Machines, MachineStore, MachineError, normalize, remoteLine, readMetrics, sshWords, METRICS_FILE };

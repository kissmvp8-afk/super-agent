'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const cp = require('node:child_process');

const LOCK = '.desktop-owner.sqlite';
const MARKS = '.desktop-writers';
const CONTROLS = '.desktop-writer-control';
const CONTROL_FILE = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:ran|stop|missing)$/;
const BUSY = '上一个窗口或它的写入程序还在收尾，工作文件已保留。';
const LEGACY = '上一版还有未结束的步骤。请先正常退出旧版。若它已异常退出，请重启电脑后再打开，工作文件已保留。';
const UNCERTAIN = '上一次的写入程序异常退出，无法确认它已停止。请重启电脑后再打开，工作文件已保留。';

class OwnershipError extends Error {}

function directory(dir) {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return fs.realpathSync.native(dir);
}

function legacySteps(root) {
  const file = path.join(root, 'work.sqlite');
  if (!fs.existsSync(file)) return false;
  const ledger = new DatabaseSync(file, { readOnly: true });
  try {
    const table = ledger.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='work_steps'").get();
    return Boolean(table && ledger.prepare('SELECT 1 FROM work_steps WHERE outcome IS NULL LIMIT 1').get());
  } finally { ledger.close(); }
}

function lock(root, id, checkMarks, data) {
  const file = path.join(root, LOCK);
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && !stat.isFile()) throw new OwnershipError('私有目录的所有权文件不能是链接或目录');
  const db = new DatabaseSync(file);
  try {
    // EXCLUSIVE also excludes read transactions held by children of a former desktop.
    if (db.prepare('PRAGMA journal_mode').get().journal_mode !== 'delete') throw new OwnershipError('无法核实私有目录的所有权');
    db.exec('BEGIN EXCLUSIVE');
    const marks = path.join(root, MARKS);
    if (fs.existsSync(marks) && fs.readdirSync(marks).length) checkMarks(root);
    const controls = path.join(root, CONTROLS);
    const controlDir = fs.lstatSync(controls, { throwIfNoEntry: false });
    if (controlDir && !controlDir.isDirectory()) throw new OwnershipError(UNCERTAIN);
    if (controlDir) {
      for (const entry of fs.readdirSync(controls, { withFileTypes: true })) {
        if (entry.isFile() && CONTROL_FILE.test(entry.name)) fs.unlinkSync(path.join(controls, entry.name));
      }
    }
    const prior = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='desktop_session'").get();
    if (!prior && data && legacySteps(root)) checkMarks(root, 'legacy');
    db.exec('CREATE TABLE IF NOT EXISTS desktop_session (singleton INTEGER PRIMARY KEY CHECK(singleton=1), id TEXT NOT NULL)');
    db.prepare('INSERT OR REPLACE INTO desktop_session VALUES (1, ?)').run(id);
    db.exec('COMMIT');
    // A lifetime RESERVED lock admits this session's children as readers. If we
    // lost the race during the downgrade, never enter any writable initializer.
    db.exec('BEGIN IMMEDIATE');
    if (db.prepare('SELECT id FROM desktop_session WHERE singleton=1').get()?.id !== id) throw new OwnershipError(BUSY);
    return db;
  } catch (error) {
    db.close();
    if ([5, 6].includes(error.errcode & 255)) throw new OwnershipError(BUSY);
    throw error;
  }
}

class PrivateOwner {
  constructor(profile, { checkMarks = () => { throw new OwnershipError(UNCERTAIN); } } = {}) {
    this.profile = directory(profile);
    this.work = directory(path.join(this.profile, 'work'));
    const data = path.join(this.profile, 'data');
    if (fs.lstatSync(data, { throwIfNoEntry: false })?.isSymbolicLink()) throw new OwnershipError('数据目录不能是链接');
    this.data = directory(data);
    this.id = randomUUID();
    this.locks = new Map();
    try {
      for (const root of new Set([this.profile, this.data, this.work])) this.locks.set(root, lock(root, this.id, checkMarks, root === this.data));
    } catch (error) {
      this.close();
      throw error;
    }
  }

  assertWork(root) {
    if (this.uncertain) throw new OwnershipError(UNCERTAIN);
    if (!this.locks.has(this.work) || fs.realpathSync.native(root) !== this.work) throw new OwnershipError(BUSY);
  }

  retire() {
    if (process.platform !== 'darwin' || this.uncertain) return;
    try {
      if (legacySteps(this.data)) return;
      for (const root of this.locks.keys()) {
        const marks = path.join(root, MARKS);
        if (!fs.existsSync(marks)) continue;
        for (const entry of fs.readdirSync(marks, { withFileTypes: true })) {
          if (entry.isFile() && entry.name.endsWith('.' + this.id)) fs.unlinkSync(path.join(marks, entry.name));
        }
      }
    } catch { /* any doubt leaves the session receipt for the next startup */ }
  }

  close() {
    for (const db of this.locks.values()) db.close();
    this.locks.clear();
  }
}

// Only receipts from an abruptly killed command need this probe. A normal launch
// does not start a helper, wait on a PID, or look at the age of a lock file.
function checkWriterMarks(root, python, helper, mode = 'check') {
  if (!python) throw new OwnershipError(UNCERTAIN);
  const result = cp.spawnSync(python.file, [...python.args, '-I', helper, mode, root], { windowsHide: true, timeout: 10000 });
  if (result.status !== 0) throw new OwnershipError(mode === 'legacy' ? LEGACY : UNCERTAIN);
}

// Used by subprocesses that operate on the desktop's persistent working copy.
// Planning in throwaway folders and training on independent machines keep their own lifetimes.
let runtime = null;
function configure(owner, python, helper) { runtime = owner ? { owner, python, helper } : null; }

function command(file, args, options, resource = null, onExecuted = null) {
  if (!runtime) return { file, args, options };
  const { owner, python, helper } = runtime;
  if (!resource && options.cwd) {
    const cwd = fs.realpathSync.native(options.cwd);
    for (const root of [owner.work, owner.data, owner.profile]) {
      const rel = path.relative(root, cwd);
      if (rel === '' || (rel !== '..' && !rel.startsWith('..' + path.sep) && !path.isAbsolute(rel))) { resource = root; break; }
    }
  }
  if (!resource) return { file, args, options };
  if (owner.uncertain) throw new OwnershipError(UNCERTAIN);
  if (!owner.locks.has(resource) || !python) throw new OwnershipError('无法启动受保护的写入程序，工作文件已保留');
  const ticket = randomUUID();
  const dir = path.join(resource, CONTROLS);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(dir).isDirectory()) throw new OwnershipError(UNCERTAIN);
  return { file: python.file, args: [...python.args, '-I', helper, 'run', resource, owner.id, String(process.pid), ticket,
    onExecuted ? 'notify' : 'quiet', options.shell ? 'shell' : 'exec', file, ...args], options: { ...options, shell: false },
    control: path.join(dir, ticket), owner, marks: path.join(resource, MARKS), ticket };
}

function unfinished(cmd) {
  if (!cmd.control) return null;
  try {
    if (!fs.existsSync(cmd.marks) || !fs.readdirSync(cmd.marks).some(name => name.endsWith('.' + cmd.ticket))) return null;
  } catch { /* an unreadable receipt cannot prove the writer has finished */ }
  cmd.owner.uncertain = true;
  return new OwnershipError(UNCERTAIN);
}

function clearControls(cmd) {
  for (const suffix of ['.stop', '.ran', '.missing']) {
    try { fs.rmSync(cmd.control + suffix, { force: true }); } catch { /* next exclusive startup can clear this control */ }
  }
}

function observe(child, cmd, onExecuted) {
  if (!cmd.control) {
    if (onExecuted) child.once('spawn', onExecuted);
    return child;
  }
  let reported = false;
  const report = () => {
    if (onExecuted && !reported && fs.existsSync(cmd.control + '.ran')) { reported = true; onExecuted(); }
  };
  const timer = onExecuted && setInterval(report, 100).unref();
  // execFile timeouts, preview stops and planner cancellation all let the
  // supervisor drain the complete command tree before Node receives 'close'.
  child.stopOwned = child.kill = () => {
    if (!child.pid || child.exitCode !== null || child.signalCode !== null) return false;
    fs.writeFileSync(cmd.control + '.stop', '', { mode: 0o600 });
    child.killed = true;
    return true;
  };
  child.prependOnceListener('close', () => {
    clearInterval(timer);
    report();
    child.ownershipError = unfinished(cmd);
    child.programMissing = fs.existsSync(cmd.control + '.missing');
    clearControls(cmd);
  });
  return child;
}

function spawn(file, args, options, resource, onExecuted = null) {
  const cmd = command(file, args, options, resource, onExecuted);
  return observe(cp.spawn(cmd.file, cmd.args, cmd.options), cmd, onExecuted);
}
function execFile(file, args, options, callback) {
  const cmd = command(file, args, options);
  const child = cp.execFile(cmd.file, cmd.args, cmd.options, (error, stdout, stderr) => {
    if (error && child.programMissing) error.code = 'ENOENT';
    callback(child.ownershipError || error, stdout, stderr);
  });
  return observe(child, cmd);
}

// Packaged Windows installs AI tools in the profile's private npm prefix.
function spawnPty(pty, file, args, options, resource) {
  if (!resource) return pty.spawn(file, args, options);
  const cmd = command(file, args, options, resource);
  const child = pty.spawn(cmd.file, cmd.args, cmd.options);
  if (cmd.control) {
    child.kill = () => fs.writeFileSync(cmd.control + '.stop', '', { mode: 0o600 });
    child.onExit(() => { unfinished(cmd); clearControls(cmd); });
  }
  return child;
}

module.exports = { PrivateOwner, OwnershipError, BUSY, UNCERTAIN, directory, checkWriterMarks, configure, spawn, execFile, spawnPty };

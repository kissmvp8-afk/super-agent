'use strict';
// The app's own work copy of a project, one per request (docs/desktop-planning-design.md, step 5). The writing AI works here, never in
// the user's folder; the user's folder changes only when the user confirms "放进我的项目文件夹" at the end (apply below).
//
//   <root>/files   the work copy (the writing AI's working folder)
//   <root>/git     git's own records, OUTSIDE the work copy: the AI cannot edit the configuration or hooks the app's git calls use
//   <root>/hooks   an empty folder: no hook ever runs
//   <root>/gitconfig  an empty file used as git's "global" configuration (the null device is not accepted by Git for Windows)
//   <root>/base.json  what each copied project file was (sha256), to notice changes the user made in the meantime
//
// Every git call: no user or system configuration (GIT_CONFIG_GLOBAL = <root>/gitconfig, empty; GIT_CONFIG_NOSYSTEM), no prompts, no hooks,
// no signing, a fixed identity. A version for checking is exported from git's records into a new temporary folder (snapshot), so the
// checking AI sees exactly that version. Applying reads file contents from git's records, never through the work copy (no link
// is ever followed), checks every target path, refuses when the user changed one of those files since the copy, and backs up every
// file it replaces or deletes.

const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.super-agent']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
const EXCLUDE = ['/.super-agent-task.md', '/.super-agent-reuse/', 'node_modules/', '.venv/', 'venv/', '__pycache__/', '.DS_Store'];
const MAX_FILES = 20000;
const MAX_BYTES = 500 * 1024 * 1024;
const IDENTITY = ['-c', 'user.name=Super Agent', '-c', 'user.email=super-agent@localhost', '-c', 'commit.gpgsign=false',
  '-c', 'core.autocrlf=false', '-c', 'core.fsmonitor=false', '-c', 'core.symlinks=false'];

class WorkspaceError extends Error {}

function sha256(buffer) { return crypto.createHash('sha256').update(buffer).digest('hex'); }

function key(requestId) { return crypto.createHash('sha256').update(String(requestId)).digest('hex').slice(0, 24); }

// A path from git (always '/'-separated) that stays inside its folder: no absolute path, drive, '..', '.', empty part or backslash.
function safeRelative(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 1000 || rel.includes('\\') || rel.includes('\0') || rel.startsWith('/')) return null;
  const parts = rel.split('/');
  if (parts.some(p => !p || p === '.' || p === '..' || /^[A-Za-z]:/.test(p) || /[<>:"|?*]/.test(p))) return null;
  return parts;
}

class Workspace {
  constructor(root, { env = process.env, gitPath = 'git' } = {}) {
    this.root = root;
    this.files = path.join(root, 'files');
    this.gitDir = path.join(root, 'git');
    this.hooks = path.join(root, 'hooks');
    this.gitConfig = path.join(root, 'gitconfig');
    this.gitPath = gitPath;
    this.env = { ...env, GIT_CONFIG_GLOBAL: this.gitConfig, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
      LC_ALL: 'C' };
    delete this.env.GIT_DIR;
    delete this.env.GIT_WORK_TREE;
    delete this.env.GIT_INDEX_FILE;
  }

  static for(dataRoot, requestId, options) { return new Workspace(path.join(dataRoot, key(requestId)), options); }

  exists() { return fs.existsSync(path.join(this.root, 'base.json')); }

  git(args, { env = {}, buffer = false } = {}) {
    fs.mkdirSync(this.hooks, { recursive: true, mode: 0o700 });
    fs.writeFileSync(this.gitConfig, '', { mode: 0o600 });   // always empty, whatever was there
    const full = ['--git-dir=' + this.gitDir, '--work-tree=' + this.files, '-c', 'core.hooksPath=' + this.hooks, ...IDENTITY, ...args];
    return new Promise((resolve, reject) => {
      execFile(this.gitPath, full, { env: { ...this.env, ...env }, cwd: this.root, windowsHide: true, maxBuffer: 256 * 1024 * 1024,
        encoding: buffer ? 'buffer' : 'utf8', timeout: 5 * 60 * 1000 }, (error, stdout, stderr) => {
        if (error) {
          const e = new WorkspaceError(error.code === 'ENOENT' ? '没有找到 Git，请先安装 Git（git-scm.com，免费）' : '保存工作副本时出错了');
          e.detail = String(stderr || '').slice(0, 2000);
          reject(e);
        } else resolve(stdout);
      });
    });
  }

  // Copy the project (no links followed, nothing hidden by SKIP_DIRS) and record the first version. Once per request.
  async create(project) {
    if (this.exists()) return this.head();
    if (!path.isAbsolute(project) || !fs.statSync(project).isDirectory()) throw new WorkspaceError('项目文件夹不对');
    fs.rmSync(this.root, { recursive: true, force: true });
    fs.mkdirSync(this.files, { recursive: true, mode: 0o700 });
    fs.mkdirSync(this.hooks, { recursive: true, mode: 0o700 });
    const base = {};
    let count = 0;
    let bytes = 0;
    const walk = rel => {
      for (const entry of fs.readdirSync(path.join(project, ...rel), { withFileTypes: true })) {
        const parts = [...rel, entry.name];
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) { fs.mkdirSync(path.join(this.files, ...parts), { recursive: true }); walk(parts); }
        } else if (entry.isFile() && !SKIP_FILES.has(entry.name)) {
          const data = fs.readFileSync(path.join(project, ...parts));
          count += 1;
          bytes += data.length;
          if (count > MAX_FILES || bytes > MAX_BYTES) throw new WorkspaceError('项目文件太多或太大（最多 2 万个文件、500 MB），暂时不能自动开发');
          fs.writeFileSync(path.join(this.files, ...parts), data, { mode: 0o600 });
          base[parts.join('/')] = sha256(data);
        }   // links, devices and the like are not copied, so the work never reaches outside the project through them
      }
    };
    try {
      walk([]);
      await this.git(['init', '-q']);
      fs.mkdirSync(path.join(this.gitDir, 'info'), { recursive: true });
      fs.writeFileSync(path.join(this.gitDir, 'info', 'exclude'), EXCLUDE.join('\n') + '\n');
      const first = await this.commit('开始之前（你的项目原样）');
      fs.writeFileSync(path.join(this.root, 'base.json'), JSON.stringify({ commit: first, files: base }));
      return first;
    } catch (error) {
      fs.rmSync(this.root, { recursive: true, force: true });
      throw error;
    }
  }

  base() { return JSON.parse(fs.readFileSync(path.join(this.root, 'base.json'), 'utf8')); }

  async head() { return (await this.git(['rev-parse', 'HEAD'])).trim(); }

  // Record the work copy as it is now; returns the commit id.
  async commit(message) {
    await this.git(['add', '-A']);
    await this.git(['commit', '-q', '--allow-empty', '--no-verify', '-m', message]);
    return this.head();
  }

  // Throw away what a stopped step left behind: back to the last recorded version (installed dependencies are kept).
  async reset() {
    await this.git(['reset', '-q', '--hard', 'HEAD']);
    await this.git(['clean', '-q', '-f', '-d']);
  }

  // Exactly the files of one version, in a new temporary folder (for the checking AI). The caller removes it with discard().
  async snapshot(commit) {
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(commit))) throw new WorkspaceError('要检查的版本不对');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-check-'));
    const index = path.join(dir, '..', path.basename(dir) + '.index');
    try {
      await this.git(['read-tree', commit], { env: { GIT_INDEX_FILE: index } });
      await this.git(['checkout-index', '-a', '-f', '--prefix=' + dir + path.sep], { env: { GIT_INDEX_FILE: index } });
      return dir;
    } catch (error) {
      fs.rmSync(dir, { recursive: true, force: true });
      throw error;
    } finally {
      fs.rmSync(index, { force: true });
    }
  }

  // Put the files of reused modules where the writing AI can read them (never recorded, never applied: see EXCLUDE).
  placeReuse(packages) {
    const root = path.join(this.files, '.super-agent-reuse');
    fs.rmSync(root, { recursive: true, force: true });
    for (const pkg of packages) {
      for (const [rel, data] of Object.entries(pkg.files)) {
        const target = path.join(root, pkg.id, ...safeRelative(rel));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(data, 'base64'), { mode: 0o600 });
      }
    }
  }

  static discard(dir) {
    if (typeof dir === 'string' && path.basename(dir).startsWith('super-agent-check-')) fs.rmSync(dir, { recursive: true, force: true });
  }

  // What changed between the copy of the project and the last recorded version: [{status: 'A'|'M'|'D', path}], links refused.
  async changes() {
    return this.changesBetween(this.base().commit, await this.head());
  }

  // The contents of one file in one recorded version (a Buffer).
  async blob(commit, rel) {
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(commit)) || !safeRelative(rel)) throw new WorkspaceError('文件不对');
    return this.git(['cat-file', 'blob', commit + ':' + rel], { buffer: true });
  }

  // The changes to one file between two recorded versions, as a unified diff (text).
  async diff(first, head, rel) {
    for (const c of [first, head]) if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(c))) throw new WorkspaceError('版本不对');
    if (!safeRelative(rel)) throw new WorkspaceError('文件不对');
    return this.git(['diff', '--no-color', '--no-ext-diff', '--no-renames', first, head, '--', rel]);
  }

  // What changed between two recorded versions (for example: what one module did).
  async changesBetween(first, head) {
    for (const c of [first, head]) if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(c))) throw new WorkspaceError('版本不对');
    const raw = await this.git(['diff', '--no-renames', '--name-status', '-z', first, head]);
    const items = raw.split('\0').filter(Boolean);
    const list = [];
    for (let i = 0; i + 1 < items.length; i += 2) list.push({ status: items[i][0], path: items[i + 1] });
    const tree = await this.git(['ls-tree', '-r', '-z', head]);
    const modes = new Map(tree.split('\0').filter(Boolean).map(line => {
      const tab = line.indexOf('\t');
      return [line.slice(tab + 1), line.split(' ')[0]];
    }));
    for (const item of list) {
      if (!['A', 'M', 'D'].includes(item.status) || !safeRelative(item.path)) throw new WorkspaceError('有一个文件名不安全：' + item.path);
      if (item.status !== 'D' && !['100644', '100755'].includes(modes.get(item.path))) {
        throw new WorkspaceError('做出来的东西里有链接或特殊文件（' + item.path + '），不能自动放进你的项目');
      }
    }
    return { head, files: list };
  }

  // Copy the changes into the project folder. Refused, changing nothing, if the user changed any of these files since the copy, or
  // if a target path goes through a link. Every replaced or deleted file is first copied to `backupRoot`.
  async apply(project, backupRoot) {
    const { head, files } = await this.changes();
    const { files: base } = this.base();
    const conflicts = [];
    const targets = [];
    for (const item of files) {
      const parts = safeRelative(item.path);
      let dir = project;
      for (const part of parts.slice(0, -1)) {   // no link anywhere on the way
        dir = path.join(dir, part);
        if (fs.existsSync(dir) && (fs.lstatSync(dir).isSymbolicLink() || !fs.lstatSync(dir).isDirectory())) {
          throw new WorkspaceError('你的项目里 ' + parts.slice(0, -1).join('/') + ' 不是普通文件夹，不能自动放进去');
        }
      }
      const target = path.join(project, ...parts);
      const now = fs.existsSync(target) ? fs.lstatSync(target) : null;
      if (now && !now.isFile()) throw new WorkspaceError('你的项目里 ' + item.path + ' 不是普通文件，不能自动替换');
      const was = Object.prototype.hasOwnProperty.call(base, item.path) ? base[item.path] : null;
      const is = now ? sha256(fs.readFileSync(target)) : null;
      if (was !== is) conflicts.push(item.path);
      targets.push({ ...item, target, exists: Boolean(now) });
    }
    if (conflicts.length) {
      const e = new WorkspaceError('在 AI 开发期间，你的项目文件夹里有 ' + conflicts.length + ' 个相关文件被改过（' +
        conflicts.slice(0, 5).join('、') + (conflicts.length > 5 ? ' 等' : '') + '），为了不覆盖你的修改，这次没有放进去');
      e.conflicts = conflicts;
      throw e;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const backup = path.join(backupRoot, stamp);
    for (const t of targets) {
      if (t.exists) {
        const copy = path.join(backup, ...safeRelative(t.path));
        fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
        fs.copyFileSync(t.target, copy);
      }
    }
    for (const t of targets) {
      if (t.status === 'D') { fs.rmSync(t.target, { force: true }); continue; }
      const data = await this.blob(head, t.path);
      fs.mkdirSync(path.dirname(t.target), { recursive: true });
      const temporary = t.target + '.super-agent-new';
      fs.writeFileSync(temporary, data);
      fs.renameSync(temporary, t.target);
    }
    return { files: targets.map(t => t.path), backup: targets.some(t => t.exists) ? backup : null };
  }
}

module.exports = { Workspace, WorkspaceError, key, safeRelative, SKIP_DIRS };

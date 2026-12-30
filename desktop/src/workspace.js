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

const { assetPath, largeProjectFile } = require('./project-assets');
const { writeStateJson } = require('./state-json');
const { execFile } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { globMatch } = require('./context-rules');
const { sha256, digest, codeTarget } = require('./target-digest');
const { isSensitivePath } = require('./risk-classifier');

const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', '.super-agent']);
const SKIP_FILES = new Set(['.DS_Store', 'Thumbs.db', 'desktop.ini']);
const EXCLUDE = ['*.pt','*.pth','*.ckpt','*.safetensors','*.onnx','*.npz','*.mp4','datasets/','checkpoints/','/.super-agent-run/', '/super_agent_metrics.json', '/super_agent_figures/', '/.super-agent-task.md', '/.super-agent-board/', '/.super-agent-reuse/', '/.super-agent-refs/', '/.super-agent-preview/', '/.super-agent-context/', 'node_modules', '.venv', 'venv', '__pycache__/', '.DS_Store'];
const SHAREABLE_DEPS = Object.freeze(['node_modules', '.venv', 'venv']);
const MAX_INCLUDE_FILE_BYTES = 10 * 1024 * 1024;
const MAX_INCLUDE_TOTAL_BYTES = 30 * 1024 * 1024;
const MAX_INCLUDE_FILES = 40;
const BACKUP_MANIFEST = '.super-agent-backup.json';
const MAX_FILES = 20000;
const MAX_BYTES = 500 * 1024 * 1024;
const IDENTITY = ['-c', 'user.name=Super Agent', '-c', 'user.email=super-agent@localhost', '-c', 'commit.gpgsign=false',
  '-c', 'core.autocrlf=false', '-c', 'core.fsmonitor=false', '-c', 'core.symlinks=false'];

class WorkspaceError extends Error {}

function laneNumber(module) {
  if (!Number.isInteger(module) || module < 0 || module > 99) throw new WorkspaceError('模块编号不对');
  return module;
}

function staleProposal() {
  return Object.assign(new WorkspaceError('交付提案已失效，请重新查看差异并确认'), { code: 'STALE_PROPOSAL' });
}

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

  // Run git on this work copy (or, with workTree, on a module's lane). raw: resolve {code, stdout} instead of failing on a non-zero exit
  // (merge-tree says "conflict" that way).
  git(args, { env = {}, buffer = false, workTree = this.files, raw = false, maxBuffer = 256 * 1024 * 1024 } = {}) {
    if (!fs.existsSync(this.hooks)) fs.mkdirSync(this.hooks, { recursive: true, mode: 0o700 });
    if (!fs.existsSync(this.gitConfig)) {
      try { fs.writeFileSync(this.gitConfig, '', { mode: 0o600, flag: 'wx' }); }
      catch (e) { if (e?.code !== 'EEXIST') throw e; }
    }
    const full = ['--git-dir=' + this.gitDir, '--work-tree=' + workTree, '-c', 'core.hooksPath=' + this.hooks, ...IDENTITY, ...args];
    return new Promise((resolve, reject) => {
      execFile(this.gitPath, full, { env: { ...this.env, ...env }, cwd: this.root, windowsHide: true, maxBuffer,
        encoding: buffer ? 'buffer' : 'utf8', timeout: 5 * 60 * 1000 }, (error, stdout, stderr) => {
        if (raw && error && typeof error.code === 'number') { resolve({ code: error.code, stdout, stderr }); return; }
        if (raw && !error) { resolve({ code: 0, stdout, stderr }); return; }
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
    try {
      const { files: base } = this.copyProject(project, this.files);
      await this.git(['init', '-q']);
      fs.mkdirSync(path.join(this.gitDir, 'info'), { recursive: true });
      fs.writeFileSync(path.join(this.gitDir, 'info', 'exclude'), EXCLUDE.join('\n') + '\n');
      const first = await this.commit('开始之前（你的项目原样）');
      const projectHead = await this.projectHead(project);   // a project on GitHub: the version its change is put on top of (github.js)
      fs.writeFileSync(path.join(this.root, 'base.json'), JSON.stringify({ commit: first, files: base, ...(projectHead ? { projectHead } : {}) }));
      return first;
    } catch (error) {
      fs.rmSync(this.root, { recursive: true, force: true });
      throw error;
    }
  }

  copyProject(project, destination) {
    const base = {};
    let count = 0;
    let bytes = 0;
    const walk = rel => {
      for (const entry of fs.readdirSync(path.join(project, ...rel), { withFileTypes: true })) {
        const parts = [...rel, entry.name];
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) { fs.mkdirSync(path.join(destination, ...parts), { recursive: true }); walk(parts); }
        } else if (entry.isFile() && !SKIP_FILES.has(entry.name)) {
          if (isSensitivePath(parts.join('/')) || assetPath(parts.join('/')) || largeProjectFile(fs.statSync(path.join(project,...parts)).size)) continue;
          const data = fs.readFileSync(path.join(project, ...parts));
          count += 1;
          bytes += data.length;
          if (count > MAX_FILES || bytes > MAX_BYTES) throw new WorkspaceError('项目文件太多或太大（最多 2 万个文件、500 MB），暂时不能自动开发');
          fs.writeFileSync(path.join(destination, ...parts), data, { mode: 0o600 });
          base[parts.join('/')] = sha256(data);
        }   // links, devices and the like are not copied, so the work never reaches outside the project through them
      }
    };
    walk([]);
    return { files: base, bytes };
  }

  base() { return JSON.parse(fs.readFileSync(path.join(this.root, 'base.json'), 'utf8')); }

  // ---- forks: a research round that tries several plans side by side (research-fork.js) -------------------------------------------
  // Bring `commit` of another work copy's records into this one and move the work copy there (ignored files such as datasets stay).
  async takeFrom(source, commit) {
    await this.fetchVersion(source, commit);
    await this.git(['reset', '-q', '--hard', commit]);
    return commit;
  }

  async fetchVersion(source, commit) {
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(commit))) throw new WorkspaceError('要接过来的版本不对');
    const ref = 'refs/super-agent/fork-' + crypto.randomBytes(4).toString('hex');
    await source.git(['update-ref', ref, commit]);
    try {
      await this.git(['fetch', '-q', '--no-tags', source.gitDir, ref]);
    } finally {
      await source.git(['update-ref', '-d', ref]).catch(() => {});
    }
  }

  // A new work copy for one of several plans tried side by side: copied from the project like any other (so the ignored data and
  // weights are there too), then at `commit` of the main work copy with the same history, so commit ids mean the same in both.
  async forkFrom(project, source, commit) {
    if (this.exists()) return this.head();
    await this.create(project);
    try {
      await this.takeFrom(source, commit);
      fs.writeFileSync(path.join(this.root, 'base.json'), JSON.stringify(source.base()));
    } catch (error) {
      fs.rmSync(this.root, { recursive: true, force: true });
      throw error;
    }
    return commit;
  }

  remove() { fs.rmSync(this.root, { recursive: true, force: true }); }

  // The version the project's own git is at (a project kept in git, for example on GitHub), or null. Read only: no hook runs.
  async projectHead(project) {
    if (!fs.existsSync(path.join(project, '.git'))) return null;
    const out = await new Promise(resolve => execFile(this.gitPath, ['--git-dir=' + path.join(project, '.git'), 'rev-parse', '-q', '--verify', 'HEAD^{commit}'],
      { env: this.env, cwd: this.root, windowsHide: true, timeout: 30000 }, (error, stdout) => resolve(error ? '' : String(stdout).trim())));
    return /^[0-9a-f]{40}([0-9a-f]{24})?$/.test(out) ? out : null;
  }

  // What this request changed, with each file's contents and mode, for putting it on a branch of the project's repository
  // (github.js deliver). { head, base: the project's version it was made from (or null), files: [{status, path, mode, data}] }.
  async deliverable() {
    const { head, files } = await this.changes();
    const tree = await this.git(['ls-tree', '-r', '-z', head]);
    const modes = new Map(tree.split('\0').filter(Boolean).map(line => [line.slice(line.indexOf('\t') + 1), line.split(' ')[0]]));
    const out = [];
    for (const f of files) out.push({ ...f, mode: modes.get(f.path) || null, data: f.status === 'D' ? null : await this.blob(head, f.path) });
    return { head, base: this.base().projectHead || null, files: out };
  }

  // The change went into the project another way (merged on GitHub and brought down into the folder): later changes of this
  // request (说一句话就能改) start from here, as after apply.
  async markDelivered(project, head, projectHead = null) {
    const before = this.base();
    // What other requests had put into the project meanwhile was taken in after that version was sent: both are what is there now.
    if ((await this.git(['merge-base', '--is-ancestor', before.commit, head], { raw: true })).code !== 0) {
      const both = await this.git(['merge-tree', '--write-tree', '--no-messages', head, before.commit], { raw: true });
      if (both.code === 0) head = (await this.git(['commit-tree', both.stdout.split('\n')[0].trim(), '-p', head, '-p', before.commit, '-m', '已合并的版本'])).trim();
    }
    const now = { ...before.files };
    for (const item of (await this.changesBetween(before.commit, head)).files) {
      const target = path.join(project, ...safeRelative(item.path));
      if (fs.existsSync(target) && fs.lstatSync(target).isFile()) now[item.path] = sha256(fs.readFileSync(target));
      else delete now[item.path];
    }
    fs.writeFileSync(path.join(this.root, 'base.json'), JSON.stringify({ commit: head, files: now, first: before.first || before.commit,
      ...(projectHead || before.projectHead ? { projectHead: projectHead || before.projectHead } : {}) }));
  }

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

  // ---- lanes: each module is developed in a work copy of its own, so several modules can be worked on side by side ------------------
  // <root>/lanes/<module>       the module's work copy (the writing AI's working folder)
  // <root>/lanes/<module>.index its own git index; its versions are on refs/lanes/<module> in the same git records (outside every work copy)
  // A lane starts from the main work copy as it is then; before each write it takes in what other modules merged since (when that merges
  // cleanly); a finished module is merged into the main work copy (integrate), which only ever changes there, one merge at a time.
  laneDir(module) { return path.join(this.root, 'lanes', String(laneNumber(module))); }

  laneGit(module, args, options = {}) {
    return this.git(args, { ...options, workTree: this.laneDir(module),
      env: { ...(options.env || {}), GIT_INDEX_FILE: path.join(this.root, 'lanes', laneNumber(module) + '.index') } });
  }

  async laneHead(module) {
    const r = await this.git(['rev-parse', '-q', '--verify', 'refs/lanes/' + laneNumber(module) + '^{commit}'], { raw: true });
    return r.code === 0 ? r.stdout.trim() : null;
  }

  // The module's lane, made from the main work copy the first time. Returns its folder.
  async lane(module) {
    const dir = this.laneDir(module);
    let head = await this.laneHead(module);
    if (!head || !fs.existsSync(dir)) {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      if (!head) {
        head = await this.head();
        await this.git(['update-ref', 'refs/lanes/' + laneNumber(module), head]);
      }
      await this.laneGit(module, ['read-tree', '--reset', '-u', head]);
    }
    return dir;
  }

  // Record the lane as it is now; returns the commit id.
  async laneCommit(module, message) {
    const parent = await this.laneHead(module);
    await this.laneGit(module, ['add', '-A']);
    const tree = (await this.laneGit(module, ['write-tree'])).trim();
    const commit = (await this.git(['commit-tree', tree, '-p', parent, '-m', message])).trim();
    await this.git(['update-ref', 'refs/lanes/' + laneNumber(module), commit, parent]);
    return commit;
  }

  // What a step has changed so far, recorded or not (check_run in lead-tools.js). The lane's own version stays where it is.
  async laneTouched(module, since) {
    const head = await this.laneHead(module);
    await this.laneGit(module, ['add', '-A']);
    const tree = (await this.laneGit(module, ['write-tree'])).trim();
    const commit = (await this.git(['commit-tree', tree, '-p', head, '-m', '自测'])).trim();
    return { commit, files: (await this.changesBetween(since, commit)).files.map(f => f.path) };
  }

  // Throw away what a stopped step left in the lane: back to its last recorded version (ignored files such as installed dependencies stay).
  async laneReset(module) {
    const head = await this.laneHead(module);
    if (!head || !fs.existsSync(this.laneDir(module))) return;
    await this.laneGit(module, ['read-tree', '--reset', '-u', head]);
    await this.laneGit(module, ['clean', '-q', '-f', '-d']);
  }

  // Back to an earlier version of this lane (worker.js lookAtOwn): what came after it is dropped from the lane.
  async laneRewind(module, commit) {
    await this.git(['update-ref', 'refs/lanes/' + laneNumber(module), commit]);
    await this.laneReset(module);
  }

  // Take what other modules merged into the main work copy since into the lane (only when it merges cleanly; a conflict is left for
  // the merge of this module, where its writer resolves it). The lane must have nothing unrecorded (no step running in it).
  async laneRefresh(module) {
    const lane = await this.laneHead(module);
    const main = await this.head();
    if (!lane || (await this.git(['merge-base', '--is-ancestor', main, lane], { raw: true })).code === 0) return false;
    const merged = await this.git(['merge-tree', '--write-tree', lane, main], { raw: true });
    if (merged.code !== 0) return false;
    const commit = (await this.git(['commit-tree', merged.stdout.split('\n')[0].trim(), '-p', lane, '-p', main, '-m', '接上别的模块的新进展'])).trim();
    await this.git(['update-ref', 'refs/lanes/' + laneNumber(module), commit, lane]);
    await this.laneGit(module, ['read-tree', '--reset', '-u', commit]);
    return true;
  }

  // Merge a finished module into the main work copy. {commit}: the main work copy's new version; or {conflict, files}: the lane now holds
  // both sides with conflict marks in those files (a version of the lane, for its writer to resolve), and the main work copy is unchanged.
  async integrate(module, message) {
    const lane = await this.laneHead(module);
    const main = await this.head();
    if (!lane) throw new WorkspaceError('这个模块还没有自己的工作副本');
    let commit;
    if ((await this.git(['merge-base', '--is-ancestor', main, lane], { raw: true })).code === 0) {
      commit = lane;   // nothing new in the main work copy since the lane began (or took it in): the module's version as it is
    } else {
      const merged = await this.git(['merge-tree', '--write-tree', '--name-only', '--no-messages', lane, main], { raw: true });
      if (merged.code > 1) throw new WorkspaceError('合并模块时出错了（需要 Git 2.38 或更新的版本）');
      const lines = merged.stdout.split('\n');
      const tree = lines[0].trim();
      if (merged.code === 1) {
        const files = lines.slice(1).map(l => l.trim()).filter(Boolean).filter((f, i, all) => all.indexOf(f) === i);
        const conflict = (await this.git(['commit-tree', tree, '-p', lane, '-p', main, '-m', '并入时和别的模块冲突，待处理'])).trim();
        await this.git(['update-ref', 'refs/lanes/' + laneNumber(module), conflict, lane]);
        await this.laneReset(module);
        return { conflict, files: files.length ? files : ['（未知文件）'] };
      }
      commit = (await this.git(['commit-tree', tree, '-p', main, '-p', lane, '-m', message])).trim();
    }
    await this.git(['reset', '-q', '--hard', commit]);
    await this.settleOutside();
    return { commit };
  }

  // ---- what changed in the project while this request was being worked on (align.js) --------------------------------------------
  // Another request was delivered, merged or rolled back: its files are noted here (<root>/outside.json, so a restart keeps it) and
  // taken into the main work copy at the next moment no merge runs (worker.js takeOutside). since: the project version this work copy
  // was made from, when the project's git moved on.
  noteOutside({ files = [], since = null, what = '' } = {}) {
    const was = this.outside();
    writeStateJson(path.join(this.root, 'outside.json'), { files: [...new Set([...(was?.files || []), ...files.filter(f => safeRelative(f))])],
      since: was?.since || since || null, what: String(what || was?.what || '').slice(0, 120) });
  }

  outside() {
    try { return JSON.parse(fs.readFileSync(path.join(this.root, 'outside.json'), 'utf8')); } catch { return null; }
  }

  clearOutside() { fs.rmSync(path.join(this.root, 'outside.json'), { force: true }); }

  async contains(commit) {
    return (await this.git(['merge-base', '--is-ancestor', commit, await this.head()], { raw: true })).code === 0;
  }

  // The project's file as create() would copy it: a Buffer; null when it is gone; undefined when it is not one the work copy holds.
  _projectFile(project, rel) {
    const parts = safeRelative(rel);
    if (!parts || parts.slice(0, -1).some(p => SKIP_DIRS.has(p)) || SKIP_FILES.has(parts.at(-1)) || isSensitivePath(rel) || assetPath(rel)) return undefined;
    let at = project;
    for (const [i, part] of parts.entries()) {
      at = path.join(at, part);
      const st = fs.lstatSync(at, { throwIfNoEntry: false });
      if (!st) return null;
      if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return undefined;
      if (i === parts.length - 1 && largeProjectFile(st.size)) return undefined;
    }
    return fs.readFileSync(at);
  }

  async mergeTrees(left, right) {
    const merged = await this.git(['-c', 'core.quotePath=false', 'merge-tree', '--write-tree', '--name-only', '--no-messages', left, right], { raw: true });
    if (merged.code > 1) throw new WorkspaceError('接上项目的新改动时出错了（需要 Git 2.38 或更新的版本）');
    return { merged, lines: merged.stdout.split('\n') };
  }

  // Fresh copy of today's parent. Give both trees the historical ancestor, projecting only
  // selected branch paths onto it. The actual delivery base remains today's whole project.
  async selectFrom(source, base, head, paths) {
    const parent = this.base().commit;
    await this.fetchVersion(source, head);
    const project = (await this.git(['commit-tree', parent + '^{tree}', '-p', base, '-m', '当前主线'])).trim();
    const env = { GIT_INDEX_FILE: path.join(this.root, 'selected.index') };
    await this.git(['read-tree', base], { env });
    await this.git(['--literal-pathspecs', 'restore', '--staged', '--source=' + head, '--', ...paths], { env });
    const tree = (await this.git(['write-tree'], { env })).trim();
    const branch = (await this.git(['commit-tree', tree, '-p', base, '-m', '选中的改动'])).trim();
    const { merged, lines } = await this.mergeTrees(project, branch);
    if (merged.code) {
      const conflicts = lines.slice(1).filter(Boolean);
      return conflicts.length ? conflicts : ['（未知文件）'];
    }
    const next = (await this.git(['commit-tree', lines[0], '-p', parent, '-m', '待验收的合回结果'])).trim();
    await this.git(['reset', '-q', '--hard', next]);
    return [];
  }

  // The project's present version of `files` (and of everything its git changed since `since`) merged into the main work copy, so
  // that this request goes on from it and only its own changes are delivered. Returns
  //   {state: 'same'}                     nothing new
  //   {state: 'later'}                    an earlier conflict is still being resolved: ask again afterwards
  //   {state: 'clean', files, both}       taken in; both: files this request had changed too, merged by itself
  //   {state: 'conflict', files, commit}  the same lines were changed: nothing moved yet; commit holds both sides with conflict marks,
  //                                       for holdConflict() to hand to a module's writer
  async takeIn(project, files = [], { since = null } = {}) {
    await this.settleOutside();
    const base = this.base();
    if (base.pending) return { state: 'later' };
    const head = await this.head();
    const now = await this.projectHead(project);
    const from = since || base.projectHead;
    let projectHead = base.projectHead || null;
    const names = new Set(files);
    if (now && from && now !== from) {
      const listed = await new Promise(resolve => execFile(this.gitPath, ['--git-dir=' + path.join(project, '.git'), 'diff', '--no-renames', '--name-only', '-z', from, now],
        { env: this.env, cwd: this.root, windowsHide: true, timeout: 60000, maxBuffer: 64 * 1024 * 1024 }, (error, stdout) => resolve(error ? null : String(stdout).split('\0').filter(Boolean))));
      if (listed) { for (const f of listed) names.add(f); projectHead = now; }   // not listed: stay on the older version, GitHub then says what conflicts
    }
    const tree = new Map((await this.git(['ls-tree', '-r', '-z', base.commit])).split('\0').filter(Boolean).map(line => {
      const [mode, , id] = line.split(/\s/, 3);
      return [line.slice(line.indexOf('\t') + 1), { mode, id }];
    }));
    const hashes = { ...base.files };
    const index = path.join(this.root, 'outside-' + crypto.randomBytes(4).toString('hex') + '.index');
    const env = { GIT_INDEX_FILE: index };
    const taken = [];
    let next;
    try {
      await this.git(['read-tree', base.commit], { env });
      for (const rel of names) {
        const data = this._projectFile(project, rel);
        if (data === undefined) continue;
        const was = tree.get(rel);
        if (data === null) {
          delete hashes[rel];
          if (!was) continue;
          await this.git(['update-index', '--force-remove', '--', rel], { env });
        } else {
          hashes[rel] = sha256(data);
          const id = (await this.git(['hash-object', '-w', '--path=' + rel, path.join(project, ...safeRelative(rel))])).trim();
          if (was?.id === id) continue;
          await this.git(['update-index', '--add', '--cacheinfo', (was?.mode || '100644') + ',' + id + ',' + rel], { env });
        }
        taken.push(rel);
      }
      if (taken.length) next = (await this.git(['write-tree'], { env })).trim();
    } finally {
      fs.rmSync(index, { force: true });
    }
    const fresh = commit => ({ commit, files: hashes, ...(base.first ? { first: base.first } : {}), ...(projectHead ? { projectHead } : {}) });
    if (!taken.length) {
      this._writeBase(fresh(base.commit));
      return { state: 'same' };
    }
    const own = new Set((await this.git(['diff', '--no-renames', '--name-only', '-z', base.commit, head])).split('\0').filter(Boolean));
    const project2 = (await this.git(['commit-tree', next, '-p', base.commit, '-m', '项目里别处新放进来的改动'])).trim();
    const { merged, lines } = await this.mergeTrees(head, project2);
    const commit = (await this.git(['commit-tree', lines[0].trim(), '-p', head, '-p', project2, '-m', '接上项目的新改动'])).trim();
    if (merged.code === 1) {
      const clash = [...new Set(lines.slice(1).map(l => l.trim()).filter(Boolean))];
      return { state: 'conflict', commit, files: clash.length ? clash : ['（未知文件）'], pending: fresh(project2) };
    }
    await this.git(['reset', '-q', '--hard', commit]);
    this._writeBase(fresh(project2));
    return { state: 'clean', files: taken, both: taken.filter(f => own.has(f)) };
  }

  _writeBase(value) { writeStateJson(path.join(this.root, 'base.json'), value); }

  // A conflict from takeIn goes into the lane of a finished module, for its writer. What this request started from only moves on once
  // that lane is merged (settleOutside): until then the main work copy is as it was.
  async holdConflict(module, { commit, pending }) {
    await this.lane(module);
    await this.git(['update-ref', 'refs/lanes/' + laneNumber(module), commit]);
    await this.laneReset(module);
    this._writeBase({ ...this.base(), pending });
  }

  async settleOutside() {
    const { pending } = this.base();
    if (pending && await this.contains(pending.commit)) this._writeBase(pending);
  }

  // Every lane back to its last recorded version (after the app closed or crashed mid-step).
  async resetLanes() {
    const dir = path.join(this.root, 'lanes');
    if (!fs.existsSync(dir)) return;
    for (const name of fs.readdirSync(dir)) if (/^\d+$/.test(name)) await this.laneReset(Number(name));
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

  // Put the files of reused modules where the writing AI can read them (never recorded, never applied: see EXCLUDE). folder: the lane
  // the AI works in (the main work copy when left out).
  placeReuse(packages, folder = this.files) {
    const root = path.join(folder, '.super-agent-reuse');
    fs.rmSync(root, { recursive: true, force: true });
    for (const pkg of packages) {
      for (const [rel, data] of Object.entries(pkg.files)) {
        const target = path.join(root, pkg.id, ...safeRelative(rel));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(data, 'base64'), { mode: 0o600 });
      }
    }
  }

  // The project's notice board and the step's inbox (work.next / work.live `board`, `inbox`), where a writing AI reads them while it
  // works; rewritten whenever another step finishes or a message arrives. Never recorded (EXCLUDE; added to a work copy made before
  // it was there) and never applied.
  placeBoard(folder, live) {
    if (!live || typeof live.board !== 'string' || typeof live.inbox !== 'string') return;
    if (!this._boardExcluded) {
      const exclude = path.join(this.gitDir, 'info', 'exclude');
      try {
        const raw = fs.readFileSync(exclude, 'utf8');
        const lines = raw.split(/\r?\n/);
        if (!lines.includes('/.super-agent-board/')) {
          const prefix = raw.length && !raw.endsWith('\n') ? '\n' : '';
          fs.appendFileSync(exclude, prefix + '/.super-agent-board/\n');
        }
        this._boardExcluded = true;
      } catch { /* made with EXCLUDE already, or no work copy yet */ }
    }
    const root = path.join(folder, '.super-agent-board');
    fs.mkdirSync(root, { recursive: true });
    if (!fs.lstatSync(root).isDirectory()) throw Error('公告板必须在当前工作副本内');
    // Always replace the old snapshot, including after a reopen or a downgrade of the ledger.
    const accepted = typeof live.accepted === 'string' ? live.accepted : '';
    for (const [name, text] of [['accepted.md', accepted], ['board.md', live.board], ['inbox.md', live.inbox]]) {
      const target = path.join(root, name);
      const temp = target + '.' + process.pid + '.' + crypto.randomBytes(4).toString('hex') + '.tmp';
      fs.writeFileSync(temp, text, { flag: 'wx', mode: name === 'accepted.md' && process.platform !== 'win32' ? 0o400 : 0o600 });
      fs.renameSync(temp, target);   // the AI never reads half a file
    }
  }

  static discard(dir) {
    if (typeof dir === 'string' && path.basename(dir).startsWith('super-agent-check-')) fs.rmSync(dir, { recursive: true, force: true });
  }

  // What changed between the copy of the project and the last recorded version: [{status: 'A'|'M'|'D', path}], links refused.
  async changes() {
    return this.changesBetween(this.base().commit, await this.head());
  }

  // Measure the entire candidate, including earlier rounds. Never infer size from the clipped prompt diff.
  async reviewDiff(commit) {
    const base = this.base().commit;
    const { files } = await this.changesBetween(base, commit);
    let changedLines = null;
    if (files.length === 1 && files[0].status === 'M') {
      const stat = await this.git(['diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--numstat', '-z', base, commit]);
      const counts = /^(\d+)\t(\d+)\t/.exec(stat);
      if (counts) changedLines = Number(counts[1]) + Number(counts[2]);
    }
    return { files, changedLines, text: await this.diffText(base, commit) };
  }

  // The contents of one file in one recorded version (a Buffer).
  async blob(commit, rel) {
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(commit)) || !safeRelative(rel)) throw new WorkspaceError('文件不对');
    return this.git(['cat-file', 'blob', commit + ':' + rel], { buffer: true });
  }

  // The changes to one file between two recorded versions, as a unified diff (text).
  async diff(first, head, rel, options) {
    for (const c of [first, head]) if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(c))) throw new WorkspaceError('版本不对');
    if (!safeRelative(rel)) throw new WorkspaceError('文件不对');
    return this.git(['diff', '--no-color', '--no-ext-diff', '--no-renames', first, head, '--', rel], options);
  }

  // The whole change between two recorded versions as text, cut at `max` characters (what a checker needs to see on a recheck).
  async diffText(first, head, max = 12000) {
    for (const c of [first, head]) if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(c))) throw new WorkspaceError('版本不对');
    const text = await this.git(['diff', '--no-color', '--no-ext-diff', '--no-renames', first, head]);
    return text.length > max ? text.slice(0, max) + '\n……（改动太长，后面省略；请直接看文件）' : text;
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

  // Share existing project dependencies (node_modules, .venv, venv) into a lane or snapshot via directory symlink/junction so tests
  // and previews run without copying gigabytes. Ignored by git (EXCLUDE) and strictly refused by apply().
  // The project's installed dependencies, so checks and previews run without installing again. A folder an AI writes in (a lane, an
  // arena candidate) gets its own copy (a cheap clone where the disk supports it): a link there would let the AI change or delete
  // the user's real node_modules or .venv, with no backup. Read-only places (a review snapshot, a preview) get a link.
  shareDeps(project, targetDir = this.files, { copy = false } = {}) {
    if (!project || !targetDir || !fs.existsSync(project) || !fs.existsSync(targetDir)) return copy ? Promise.resolve([]) : [];
    const type = process.platform === 'win32' ? 'junction' : 'dir';
    const wanted = [];
    for (const name of SHAREABLE_DEPS) {
      const src = path.join(project, name);
      const dst = path.join(targetDir, name);
      try {
        const st = fs.lstatSync(src);
        if (!st.isDirectory() || st.isSymbolicLink()) continue;
        let there = null;
        try { there = fs.lstatSync(dst); } catch { /* not there yet */ }
        if (there && copy && there.isSymbolicLink()) { fs.unlinkSync(dst); there = null; }   // an old link to the real folder: replace it
        if (there) continue;
        wanted.push([name, src, dst]);
      } catch { /* sharing deps is a convenience; never blocks work */ }
    }
    if (!copy) {
      const linked = [];
      for (const [name, src, dst] of wanted) {
        try { fs.symlinkSync(src, dst, type); linked.push(name); } catch { /* convenience only */ }
      }
      return linked;
    }
    return (async () => {   // async, so a large node_modules does not freeze the window
      const copied = [];
      for (const [name, src, dst] of wanted) {
        try {
          await fs.promises.cp(src, dst, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
          copied.push(name);
        } catch { fs.rmSync(dst, { recursive: true, force: true }); }   // half a copy is worse than none
      }
      return copied;
    })();
  }

  // Copy local gitignored files listed in `.worktreeinclude` into a lane or preview copy (#19).
  // Safety invariants: ALWAYS copies (never symlinks to the user's real folder), dynamically adds copied paths to
  // `<gitDir>/info/exclude` so git never commits or applies them back, and never copies keys or passwords (.env*, *.pem, *secret*):
  // the AI that works in the copy sends what it reads to its provider.
  syncLocalIncludes(project, targetDir = this.files) {
    if (!project || !targetDir || !fs.existsSync(project) || !fs.existsSync(targetDir)) {
      return { copied: [], skippedSensitive: [] };
    }
    const patterns = parseWorktreeInclude(project);
    if (!patterns.length) return { copied: [], skippedSensitive: [] };
    const candidates = [];
    const walk = (dir, prefix, depth) => {
      if (depth > 4 || candidates.length >= 2000) return;
      let entries;
      try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
      for (const e of entries) {
        const rel = prefix ? prefix + '/' + e.name : e.name;
        if (assetPath(rel) || e.isSymbolicLink() || SKIP_DIRS.has(e.name) || SKIP_FILES.has(e.name)) continue;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) walk(full, rel, depth + 1);
        else if (e.isFile() && patterns.some(p => globMatch(p, rel))) candidates.push({ rel, full });
      }
    };
    walk(project, '', 0);

    const copied = [];
    const skippedSensitive = [];
    let totalBytes = 0;
    for (const c of candidates) {
      if (copied.length >= MAX_INCLUDE_FILES) break;
      const parts = safeRelative(c.rel);
      if (!parts) continue;
      if (isSensitivePath(c.rel)) {
        skippedSensitive.push(c.rel);
        continue;
      }
      let st;
      try { st = fs.lstatSync(c.full); } catch { continue; }
      if (!st.isFile() || st.isSymbolicLink() || st.size > MAX_INCLUDE_FILE_BYTES || totalBytes + st.size > MAX_INCLUDE_TOTAL_BYTES) continue;
      const dst = path.join(targetDir, ...parts);
      if (fs.existsSync(dst)) continue;   // never overwrite a tracked project file already in the work copy
      try {
        fs.mkdirSync(path.dirname(dst), { recursive: true, mode: 0o700 });
        fs.copyFileSync(c.full, dst);
        copied.push(c.rel);
        totalBytes += st.size;
      } catch { /* best-effort */ }
    }
    if (copied.length && fs.existsSync(path.join(this.gitDir, 'info', 'exclude'))) {
      const excludeFile = path.join(this.gitDir, 'info', 'exclude');
      try {
        const existing = new Set(fs.readFileSync(excludeFile, 'utf8').split(/\r?\n/).filter(Boolean));
        const toAdd = copied.map(rel => '/' + rel).filter(line => !existing.has(line));
        if (toAdd.length) fs.appendFileSync(excludeFile, toAdd.join('\n') + '\n');
      } catch { /* ignore */ }
    }
    return { copied, skippedSensitive };
  }

  // ---- candidate lanes for Best-of-N arena (arena.js) ---------------------------------------------------------------------------
  candidateKey(module, tag) {
    const n = laneNumber(module);
    if (typeof tag !== 'string' || !/^[a-z0-9]{1,8}$/.test(tag)) throw new WorkspaceError('候选编号不对');
    return n + '-' + tag;
  }

  candidateDir(module, tag) { return path.join(this.root, 'candidates', this.candidateKey(module, tag)); }

  candidateGit(module, tag, args, options = {}) {
    const k = this.candidateKey(module, tag);
    return this.git(args, { ...options, workTree: this.candidateDir(module, tag),
      env: { ...(options.env || {}), GIT_INDEX_FILE: path.join(this.root, 'candidates', k + '.index') } });
  }

  async candidateLane(module, tag, baseCommit = null) {
    const k = this.candidateKey(module, tag);
    const dir = this.candidateDir(module, tag);
    const base = baseCommit || (await this.laneHead(module)) || (await this.head());
    fs.rmSync(dir, { recursive: true, force: true });
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    await this.git(['update-ref', 'refs/candidates/' + k, base]);
    await this.candidateGit(module, tag, ['read-tree', '--reset', '-u', base]);
    return dir;
  }

  async candidateCommit(module, tag, message) {
    const k = this.candidateKey(module, tag);
    const parent = (await this.git(['rev-parse', 'refs/candidates/' + k])).trim();
    await this.candidateGit(module, tag, ['add', '-A']);
    const tree = (await this.candidateGit(module, tag, ['write-tree'])).trim();
    const commit = (await this.git(['commit-tree', tree, '-p', parent, '-m', message])).trim();
    await this.git(['update-ref', 'refs/candidates/' + k, commit, parent]);
    return commit;
  }

  // Adopt a winning candidate commit into the module's real lane.
  async adoptCandidate(module, commit) {
    if (!/^[0-9a-f]{40}([0-9a-f]{24})?$/.test(String(commit))) throw new WorkspaceError('候选版本不对');
    const dir = this.laneDir(module);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    await this.git(['update-ref', 'refs/lanes/' + laneNumber(module), commit]);
    await this.laneGit(module, ['read-tree', '--reset', '-u', commit]);
    await this.laneGit(module, ['clean', '-q', '-f', '-d']);
    return commit;
  }

  // Only the issuing main process holds this capability. The two screens get its id, never a writable file list.
  #pendingDelivery;

  async propose(project, readReview = () => null) {
    const base = this.base(), head = await this.head();
    const { files } = await this.changesBetween(base.commit, head);
    if (files.length > MAX_FILES) throw new WorkspaceError('交付文件过多，请分批交付');
    const proposal = Object.freeze({
      proposalId: crypto.randomBytes(12).toString('hex'), targetDigest: codeTarget(base.commit, head),
      baseCommit: base.commit, headCommit: head, files: Object.freeze(files.map(Object.freeze)),
      reviewDigest: digest(await readReview()), expiresAt: Date.now() + 15 * 60 * 1000,
    });
    this.#pendingDelivery = { project, proposal, readReview, baseDigest: digest(base) };
    return proposal;
  }

  // Copy the changes into the project folder. Refused, changing nothing, if the user changed any of these files since the copy, or
  // if a target path goes through a link. Every replaced or deleted file is first copied to `backupRoot`, and a manifest is written
  // so the user can roll back any delivery (including newly added files) with one click.
  async apply(project, backupRoot, { proposal, label = '放进项目' } = {}) {
    const pending = this.#pendingDelivery;
    if (!pending || pending.proposal !== proposal || pending.project !== project) throw staleProposal();
    this.#pendingDelivery = null;   // consume before the first await, even if the write later fails
    const { headCommit: head, files, expiresAt, targetDigest, reviewDigest, proposalId } = proposal;
    if (Date.now() >= expiresAt || await this.head() !== head) throw staleProposal();

    // Fetch only pinned blobs, before the final conflict check. No awaits between checking the originals and writing.
    const contents = new Map();
    let bytes = 0;
    for (const item of files) {
      if (item.status === 'D') continue;
      const data = await this.blob(head, item.path);
      bytes += data.length;
      if (bytes > MAX_BYTES) throw new WorkspaceError('交付文件超过工作副本的大小上限，请分批交付');
      contents.set(item.path, data);
    }
    const review = digest(await pending.readReview());
    const current = await this.head(), before = this.base();
    if (Date.now() >= expiresAt || review !== reviewDigest || digest(before) !== pending.baseDigest ||
        codeTarget(before.commit, current) !== targetDigest) throw staleProposal();
    const { files: base } = before;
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
      targets.push({ ...item, target, exists: Boolean(now), prevSha256: was });
    }
    if (conflicts.length) {
      const e = new WorkspaceError('在 AI 开发期间，你的项目文件夹里有 ' + conflicts.length + ' 个相关文件被改过（' +
        conflicts.slice(0, 5).join('、') + (conflicts.length > 5 ? ' 等' : '') + '），为了不覆盖你的修改，这次没有放进去');
      e.conflicts = conflicts;
      throw e;
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-') + '-' + crypto.randomBytes(2).toString('hex');
    const backup = path.join(backupRoot, stamp);
    for (const t of targets) {
      if (t.exists) {
        const copy = path.join(backup, ...safeRelative(t.path));
        fs.mkdirSync(path.dirname(copy), { recursive: true, mode: 0o700 });
        fs.copyFileSync(t.target, copy);
      }
    }
    const now = { ...base };   // what the project folder holds of these files from now on
    const manifestFiles = [];
    for (const t of targets) {
      if (t.status === 'D') {
        fs.rmSync(t.target, { force: true });
        delete now[t.path];
        manifestFiles.push({ path: t.path, status: 'D', existed: true, prevSha256: t.prevSha256, appliedSha256: null });
        continue;
      }
      const data = contents.get(t.path);
      fs.mkdirSync(path.dirname(t.target), { recursive: true });
      const temporary = t.target + '.super-agent-new-' + proposalId;
      fs.writeFileSync(temporary, data, { flag: 'wx' });
      fs.renameSync(temporary, t.target);
      const nextHash = sha256(data);
      now[t.path] = nextHash;
      manifestFiles.push({ path: t.path, status: t.status, existed: t.exists, prevSha256: t.prevSha256, appliedSha256: nextHash });
    }
    if (targets.length) {
      fs.mkdirSync(backup, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(backup, BACKUP_MANIFEST), JSON.stringify({
        id: stamp, at: Date.now(), label: String(label || '放进项目').slice(0, 120),
        proposalId, targetDigest, reviewDigest, expiresAt, prevCommit: before.commit, appliedCommit: head, files: manifestFiles,
      }, null, 2), { mode: 0o600 });
    }
    // 说一句话就能改: a later change to this request starts from what was just put there, so applying it again only carries what changed
    // and only stops for files the user changed since. `first` stays the version before any work.
    fs.writeFileSync(path.join(this.root, 'base.json'), JSON.stringify({ commit: head, files: now, first: before.first || before.commit,
      ...(before.projectHead ? { projectHead: before.projectHead } : {}) }));
    return { files: targets.map(t => t.path), backup: targets.some(t => t.exists) ? backup : null, restoreId: targets.length ? stamp : null };
  }

  // List available rollback checkpoints for a request, newest first.
  static listBackups(backupRoot) {
    if (!backupRoot || !fs.existsSync(backupRoot)) return [];
    const out = [];
    for (const entry of fs.readdirSync(backupRoot, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = path.join(backupRoot, entry.name, BACKUP_MANIFEST);
      if (!fs.existsSync(manifestPath)) continue;
      try {
        const m = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
        if (!m || !Array.isArray(m.files)) continue;
        out.push({
          id: entry.name, at: Number(m.at) || 0, label: String(m.label || '放进项目'),
          fileCount: m.files.length,
          restoredCount: m.files.filter(f => f.existed).length,
          removedCount: m.files.filter(f => !f.existed).length,
          files: m.files.map(f => f.path).slice(0, 20),
          rolledBackAt: m.rolledBackAt || null,
        });
      } catch { /* ignore unreadable manifest */ }
    }
    return out.sort((a, b) => b.at - a.at);
  }

  // Safely roll back a previous apply (GitButler-inspired undo): checks every target path for symlinks and user hand-edits since
  // that apply, saves a safety snapshot before restoring, restores replaced/deleted files, removes newly added files, and updates base.json.
  async rollback(project, backupRoot, backupId) {
    if (typeof backupId !== 'string' || !/^[A-Za-z0-9_.-]{4,80}$/.test(backupId)) throw new WorkspaceError('要退回的版本不对');
    const dir = path.join(backupRoot, backupId);
    const manifestPath = path.join(dir, BACKUP_MANIFEST);
    if (!fs.existsSync(manifestPath)) throw new WorkspaceError('找不到这个版本的备份记录');
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    if (!manifest || !Array.isArray(manifest.files)) throw new WorkspaceError('备份记录格式不对');
    const conflicts = [];
    const plan = [];
    for (const item of manifest.files) {
      const parts = safeRelative(item.path);
      if (!parts) throw new WorkspaceError('备份里有不安全的路径');
      let cur = project;
      for (const part of parts.slice(0, -1)) {
        cur = path.join(cur, part);
        if (fs.existsSync(cur) && (fs.lstatSync(cur).isSymbolicLink() || !fs.lstatSync(cur).isDirectory())) {
          throw new WorkspaceError('项目里 ' + parts.slice(0, -1).join('/') + ' 不是普通文件夹，不能自动退回');
        }
      }
      const target = path.join(project, ...parts);
      const now = fs.existsSync(target) ? fs.lstatSync(target) : null;
      if (now && !now.isFile()) throw new WorkspaceError('项目里 ' + item.path + ' 不是普通文件，不能自动退回');
      const curHash = now ? sha256(fs.readFileSync(target)) : null;
      if (item.appliedSha256 !== curHash) conflicts.push(item.path);
      const src = item.existed ? path.join(dir, ...parts) : null;
      if (item.existed && !fs.existsSync(src)) throw new WorkspaceError('备份文件不完整，缺少：' + item.path);
      plan.push({ ...item, target, src, parts });
    }
    if (conflicts.length) {
      throw new WorkspaceError('放进项目以后，你有手动改过 ' + conflicts.length + ' 个文件（' + conflicts.slice(0, 5).join('、') +
        (conflicts.length > 5 ? ' 等' : '') + '），为了不覆盖你的修改，没有自动退回');
    }
    const base = this.exists() ? this.base() : { commit: manifest.prevCommit, files: {}, first: manifest.prevCommit };
    const nextFiles = { ...(base.files || {}) };
    const restored = [];
    const removed = [];
    for (const p of plan) {
      if (p.existed) {
        const data = fs.readFileSync(p.src);
        fs.mkdirSync(path.dirname(p.target), { recursive: true });
        const tmp = p.target + '.super-agent-new';
        fs.writeFileSync(tmp, data);
        fs.renameSync(tmp, p.target);
        nextFiles[p.path] = sha256(data);
        restored.push(p.path);
      } else {
        fs.rmSync(p.target, { force: true });
        delete nextFiles[p.path];
        removed.push(p.path);
        // Clean up empty parent directories we created, staying strictly inside project
        let parent = path.dirname(p.target);
        const rootResolved = path.resolve(project);
        while (parent.startsWith(rootResolved + path.sep)) {
          try {
            if (fs.readdirSync(parent).length === 0) { fs.rmdirSync(parent); parent = path.dirname(parent); }
            else break;
          } catch { break; }
        }
      }
    }
    manifest.rolledBackAt = Date.now();
    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { mode: 0o600 });
    if (this.exists()) {
      fs.writeFileSync(path.join(this.root, 'base.json'), JSON.stringify({
        commit: manifest.prevCommit || base.commit, files: nextFiles, first: base.first || base.commit,
      }));
    }
    return { restored, removed, id: backupId, label: manifest.label };
  }
}

// Parse project-root `.worktreeinclude` (one relative path or glob per line; ignores comments `#` and unsafe `..` escapes).
function parseWorktreeInclude(project) {
  if (!project || typeof project !== 'string') return [];
  const file = path.join(project, '.worktreeinclude');
  try {
    const st = fs.lstatSync(file);
    if (!st.isFile() || st.isSymbolicLink() || st.size > 32 * 1024) return [];
    const lines = fs.readFileSync(file, 'utf8').split(/\r?\n/);
    const out = [];
    for (const raw of lines) {
      const line = raw.trim().replace(/\\/g, '/').replace(/^\/+/, '');
      if (!line || line.startsWith('#') || line.includes('..') || line.length > 160) continue;
      out.push(line);
      if (out.length >= 60) break;
    }
    return out;
  } catch {
    return [];
  }
}

module.exports = { Workspace, WorkspaceError, key, safeRelative, parseWorktreeInclude, SKIP_DIRS, SHAREABLE_DEPS, BACKUP_MANIFEST };

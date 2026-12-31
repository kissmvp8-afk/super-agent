'use strict';
const { writeStateJson } = require('./state-json');
// The module library (docs/desktop-module-library.md): finished modules that later requests can reuse.
//
//   your library     on this computer only (<userData>/modules), filled automatically with every module you accepted;
//   public library   a GitHub repository of the owner (PUBLIC below), shared by every user, read only: an index.json lists the
//                    modules, each with the sha256 of its file; a downloaded module is used only if its bytes match. Modules get in
//                    there only through sharing (share.js): desensitized, reviewed by the user, then reviewed again by the owner.
//
// A module package is one JSON file: {format, id, name, summary, tags, criteria, files: {path: base64}}. Its id is computed from
// its content (so a changed package is a different module), its paths are checked like the work copy's (no '..', no absolute
// path, no link), and it is bounded in size. The planning AI sees only names and summaries; the writing AI gets the files of the
// modules the approved outline reuses, as read-only reference in its work copy (workspace.placeReuse).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { safeRelative } = require('./workspace');
const customRoles = require('./custom-roles');
const submission = require('./public-submission');
const { assertReference } = require('./paper-integrity');
const { LOCK_FILE, TRUST, readLock, writeLock, pinEntry, verifyContent } = require('./core/yugong-lock');
const official = require('./data/yugong-official.json').sha256;

const FORMAT = 1;
const ID = /^m-[0-9a-f]{16}$/;
const LIMITS = Object.freeze({ files: 200, bytes: 2 * 1024 * 1024, name: 60, summary: 300, tags: 8, tag: 20, criteria: 10, criterion: 300 });
const PUBLIC = Object.freeze({ owner: 'kissmvp8-afk', repo: 'Yu-Gong', branch: 'main' });
const RAW = `https://raw.githubusercontent.com/${PUBLIC.owner}/${PUBLIC.repo}/${PUBLIC.branch}/`;
const INDEX_URL = RAW + 'index.json';
const PACKAGE_PATH = /^modules\/m-[0-9a-f]{16}\.json$/;
const ROLE_PATH = /^roles\/r-[0-9a-f]{16}\.json$/;
const LESSON_PATH = /^lessons\/[0-9a-f]{20}\.md$/;
const MAX_ROLE_BYTES = 64 * 1024;
const FETCH_TIMEOUT_MS = 10000;
const REFRESH_MS = 60 * 60 * 1000;

class LibraryError extends Error {}

function digestMismatch(message) {
  return Object.assign(new LibraryError(message), { trust: TRUST.UNTRUSTED, mismatch: true });
}

// Only after the catalog's bytes, content ID and submission checks have passed.
const catalogTrust = (asset, digest) => official[asset] === digest ? TRUST.OFFICIAL : TRUST.REVIEWED;

// A repository name, a self-described author or a digest supplied by a caller confer no trust.
function inspectAsset(asset) {
  if (typeof asset === 'string') return assertReference(asset);
  const { files, ...fields } = asset;
  assertReference(fields);
  for (const [name, data] of Object.entries(files || {})) {
    assertReference(name);
    assertReference(Buffer.from(data, 'base64').toString('utf8'));
  }
}

// JSON with sorted keys, so the same content always gives the same id.
function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') {
    return '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}';
  }
  return JSON.stringify(value);
}

const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

function idOf(pkg) {
  const { format, name, summary, tags, criteria, files } = pkg;
  return 'm-' + sha256(canonical({ format, name, summary, tags, criteria, files })).slice(0, 16);
}

function text(value, limit, what, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > limit || (!allowEmpty && !value.trim()) || /[\u0000-\u0008\u000b-\u001f]/.test(value)) {
    throw new LibraryError('模块的' + what + '不对');
  }
  return value.trim();
}

// The package in its one checked shape, or LibraryError. withId: the id must be present and match the content.
function validatePackage(pkg, { withId = true } = {}) {
  const keys = ['format', 'name', 'summary', 'tags', 'criteria', 'files'].concat(withId ? ['id'] : []);
  if (!pkg || typeof pkg !== 'object' || Array.isArray(pkg) || Object.keys(pkg).sort().join() !== keys.sort().join() || pkg.format !== FORMAT) {
    throw new LibraryError('模块文件的格式不对');
  }
  const clean = {
    format: FORMAT, name: text(pkg.name, LIMITS.name, '名称'), summary: text(pkg.summary, LIMITS.summary, '说明'),
    tags: Array.isArray(pkg.tags) && pkg.tags.length <= LIMITS.tags ? pkg.tags.map(t => text(t, LIMITS.tag, '标签')) : null,
    criteria: Array.isArray(pkg.criteria) && pkg.criteria.length <= LIMITS.criteria ? pkg.criteria.map(c => text(c, LIMITS.criterion, '验收标准')) : null,
    files: {},
  };
  if (!clean.tags || !clean.criteria) throw new LibraryError('模块文件的格式不对');
  if (!pkg.files || typeof pkg.files !== 'object' || Array.isArray(pkg.files)) throw new LibraryError('模块文件的格式不对');
  const names = Object.keys(pkg.files);
  if (!names.length || names.length > LIMITS.files) throw new LibraryError('模块的文件数量不对（1 到 200 个）');
  let total = 0;
  for (const rel of names.sort()) {
    const data = pkg.files[rel];
    if (!safeRelative(rel) || typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4) {
      throw new LibraryError('模块里有一个文件名或内容不对：' + String(rel).slice(0, 80));
    }
    total += Buffer.from(data, 'base64').length;
    if (total > LIMITS.bytes) throw new LibraryError('模块太大了（最多 2 MB）');
    clean.files[rel] = data;
  }
  inspectAsset(clean);
  const id = idOf(clean);
  if (withId && pkg.id !== id) throw new LibraryError('模块的编号和内容对不上');
  return { id, ...clean };
}

// A package from what one module of a request did in the work copy: the files it added or changed between two versions.
async function packageFromModule(ws, from, to, module) {
  const { files } = await ws.changesBetween(from, to);
  let chosen = files.filter(f => f.status !== 'D');
  const own = module.folder ? 'modules/' + module.folder + '/' : null;   // a module with its own folder is that folder, not the wiring
  if (own && chosen.some(f => f.path.startsWith(own))) chosen = chosen.filter(f => f.path.startsWith(own));
  if (!chosen.length) throw new LibraryError('这个模块没有改动任何文件');
  const pkg = { format: FORMAT, name: module.name.slice(0, LIMITS.name), summary: module.what.slice(0, LIMITS.summary), tags: [],
    criteria: module.criteria.slice(0, LIMITS.criteria).map(c => c.text.slice(0, LIMITS.criterion)), files: {} };
  for (const f of chosen.slice(0, LIMITS.files)) pkg.files[f.path] = (await ws.blob(to, f.path)).toString('base64');
  return validatePackage(pkg, { withId: false });
}

class LocalLibrary {
  constructor(dir) { this.dir = dir; }

  file(id) {
    if (!ID.test(id)) throw new LibraryError('模块编号不对');
    return path.join(this.dir, id + '.json');
  }

  // Keep a package; meta says where it came from ({request, module}) and whether it was shared.
  save(pkg, meta = {}) {
    const clean = validatePackage(pkg);
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const record = { package: clean, meta: { saved_at: new Date().toISOString(), request: meta.request || null,
      module: Number.isInteger(meta.module) ? meta.module : null, shared: null } };
    writeStateJson(this.file(clean.id), record);
    return clean;
  }

  records() {
    if (!fs.existsSync(this.dir)) return [];
    const out = [];
    for (const name of fs.readdirSync(this.dir).filter(n => /^m-[0-9a-f]{16}\.json$/.test(n)).sort()) {
      try {
        const record = JSON.parse(fs.readFileSync(path.join(this.dir, name), 'utf8'));
        out.push({ package: validatePackage(record.package), meta: record.meta || {} });
      } catch { /* a damaged file is skipped, never trusted */ }
    }
    return out;
  }

  list() {
    return this.records().map(r => ({ id: r.package.id, name: r.package.name, summary: r.package.summary, tags: r.package.tags,
      source: 'local', meta: r.meta }));
  }

  find(request, module) { return this.list().find(e => e.meta.request === request && e.meta.module === module) || null; }

  get(id) {
    const record = this.records().find(r => r.package.id === id);
    return record ? record.package : null;
  }

  markShared(id, url) {
    const file = this.file(id);
    const record = JSON.parse(fs.readFileSync(file, 'utf8'));
    record.meta.shared = { url, at: new Date().toISOString() };
    writeStateJson(file, record);
  }
}

// A shared role as the public library keeps it: {format, id, name, summary, steps, prompt, ai: null}; the id is its content's
// (custom-roles.js idOf). A shared role never fixes an AI: who does it is for each user to choose.
function validateRole(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.format !== FORMAT
      || Object.keys(value).sort().join() !== 'ai,format,id,name,prompt,steps,summary' || value.ai !== null) {
    throw new LibraryError('角色文件的格式不对');
  }
  let role;
  try { role = customRoles.normalize(value); } catch (error) { throw new LibraryError('角色文件的格式不对：' + error.message); }
  if (role.id !== value.id) throw new LibraryError('角色的编号和内容对不上');
  return role;
}

function roleFile(role) {
  const clean = customRoles.normalize({ ...role, ai: null, parts: null });   // a shared role is not split: who does it is each user's
  return { format: FORMAT, ...clean };
}

function validateRoleIndex(index) {
  if (index.roles === undefined) return [];   // an index written before roles existed
  if (!Array.isArray(index.roles) || index.roles.length > 5000) throw new LibraryError('公共模块库的目录格式不对');
  return index.roles.map(r => {
    if (!r || typeof r !== 'object' || !customRoles.ROLE_ID.test(r.id) || !ROLE_PATH.test(r.path) || r.path !== 'roles/' + r.id + '.json'
        || !/^[0-9a-f]{64}$/.test(r.sha256) || !Array.isArray(r.steps) || !r.steps.length || r.steps.some(x => !customRoles.STEPS.includes(x))) {
      throw new LibraryError('公共模块库的目录格式不对');
    }
    return { id: r.id, name: text(r.name, customRoles.LIMITS.name, '角色名称'), summary: text(r.summary, customRoles.LIMITS.summary, '角色说明'),
      steps: customRoles.STEPS.filter(x => r.steps.includes(x)), path: r.path, sha256: r.sha256, source: 'public',
      ...searchFields(r, { description: 300 }), templates: words(r.templates, 5, 20) };
  });
}

// What the directory adds for a planning AI to find a role or a lesson by (Yu-Gong build-index.mjs, 2026-12-19): a role's
// description, a lesson's when, and their tags; a role's templates (the layers it suits). All optional: an older directory has none,
// and a field that is not as expected is left out rather than refusing the directory.
function words(value, count, length) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.filter(t => typeof t === 'string' && t.trim() && t.trim().length <= length && !/[\u0000-\u001f]/.test(t))
    .map(t => t.trim()))].slice(0, count);
}
function searchFields(entry, longText) {
  const out = { tags: words(entry.tags, LIMITS.tags, LIMITS.tag) };
  for (const [key, limit] of Object.entries(longText)) {
    const value = entry[key];
    out[key] = typeof value === 'string' && !/[\u0000-\u0008\u000b-\u001f]/.test(value) ? [...value.trim()].slice(0, limit).join('') : '';
  }
  return out;
}

function validateLessonIndex(index) {
  if (!Array.isArray(index.lessons) || index.lessons.length > 5000) throw new LibraryError('公共经验目录格式不对');
  return index.lessons.map(l => {
    if (!/^[0-9a-f]{20}$/.test(l.id) || l.path !== 'lessons/' + l.id + '.md' || !/^[0-9a-f]{64}$/.test(l.sha256)) throw new LibraryError('公共经验目录格式不对');
    return { id: l.id, name: text(l.name, 60, '经验名称'), summary: text(l.summary, 300, '经验说明'), path: l.path,
      sha256: l.sha256, submission: submission.validate(l.submission, 'lesson'), ...searchFields(l, { when: 200 }) };
  });
}

function validateIndex(index) {
  if (!index || index.format !== FORMAT || !Array.isArray(index.modules) || index.modules.length > 5000) throw new LibraryError('公共模块库的目录格式不对');
  validateRoleIndex(index);
  validateLessonIndex(index);
  return index.modules.map(m => {
    if (!m || typeof m !== 'object' || !ID.test(m.id) || !PACKAGE_PATH.test(m.path) || m.path !== 'modules/' + m.id + '.json'
        || !/^[0-9a-f]{64}$/.test(m.sha256) || !Array.isArray(m.tags)) {
      throw new LibraryError('公共模块库的目录格式不对');
    }
    return { id: m.id, name: text(m.name, LIMITS.name, '名称'), summary: text(m.summary, LIMITS.summary, '说明'),
      tags: m.tags.slice(0, LIMITS.tags).map(t => text(t, LIMITS.tag, '标签')), path: m.path, sha256: m.sha256, source: 'public' };
  });
}

// The public library: its index and packages are downloaded from GitHub, checked, and cached in `dir`. Nothing is ever sent.
class PublicCatalog {
  constructor(dir, { fetch = globalThis.fetch, now = () => Date.now() } = {}) {
    Object.assign(this, { dir, fetch, now });
    const cached = path.join(dir, 'index.json');
    if (fs.existsSync(cached)) {
      const index = JSON.parse(fs.readFileSync(cached, 'utf8'));
      if (!Object.hasOwn(index, 'lessons')) {
        // The old cache schema predates lessons; preserve it for diagnostics and fetch the new directory next time.
        fs.renameSync(cached, path.join(dir, 'index-before-submissions.json'));
      }
    }
  }

  async download(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await this.fetch(url, { signal: controller.signal, redirect: 'error' });
      if (!response.ok) throw new LibraryError('公共模块库暂时连不上');
      const data = Buffer.from(await response.arrayBuffer());
      if (data.length > LIMITS.bytes * 2) throw new LibraryError('下载的内容太大了');
      return data;
    } catch (error) {
      throw error instanceof LibraryError ? error : new LibraryError('公共模块库暂时连不上');
    } finally {
      clearTimeout(timer);
    }
  }

  // Refresh the cached index at most once an hour; a failure keeps the old one (or none) and is reported, never fatal.
  async refresh({ force = false } = {}) {
    const file = path.join(this.dir, 'index.json');
    if (!force && fs.existsSync(file) && this.now() - fs.statSync(file).mtimeMs < REFRESH_MS) return { refreshed: false };
    try {
      const data = await this.download(INDEX_URL);
      validateIndex(JSON.parse(data.toString('utf8')));
      fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
      fs.writeFileSync(file + '.new', data, { mode: 0o600 });
      fs.renameSync(file + '.new', file);
      return { refreshed: true };
    } catch (error) {
      return { refreshed: false, error: error instanceof LibraryError ? error.message : '公共模块库暂时连不上' };
    }
  }

  list() {
    try { return validateIndex(JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8'))); } catch { return []; }
  }

  roles() {
    try { return validateRoleIndex(JSON.parse(fs.readFileSync(path.join(this.dir, 'index.json'), 'utf8'))); } catch { return []; }
  }

  lessons() {
    const file = path.join(this.dir, 'index.json');
    if (!fs.existsSync(file)) return [];
    return validateLessonIndex(JSON.parse(fs.readFileSync(file, 'utf8')));
  }

  // A project lock lives in private app data, outside the checkout and all AI work copies.
  // The immutable bytes survive a catalog update, even if an entry disappears from main.
  projectLockFile(project) {
    return path.join(this.dir, 'projects', sha256(path.resolve(project)), LOCK_FILE);
  }

  lockFile(project, asset) {
    if (!project) return null;
    if (![PACKAGE_PATH, ROLE_PATH, LESSON_PATH].some(re => re.test(asset))) throw new LibraryError('资产路径不对');
    return path.join(path.dirname(this.projectLockFile(project)), asset + '.lock');
  }

  frozen(project, asset) {
    const lock = this.lockFile(project, asset);
    if (!lock) return null;
    const snapshot = readLock(this.projectLockFile(project));
    const pin = snapshot.entries[asset];
    const legacy = fs.existsSync(lock);
    if (!pin && !legacy) return null;
    const digest = legacy ? fs.readFileSync(lock, 'utf8').trim() : pin.sha256;
    if (!/^[0-9a-f]{64}$/.test(digest) || (pin && pin.sha256 !== digest)) throw digestMismatch('项目冻结校验码损坏');
    const bytes = fs.readFileSync(path.join(this.dir, 'frozen', digest));
    const value = this.verify(asset, digest, bytes, pin);
    // Backfill old per-asset locks only after checking the frozen bytes.
    if (!pin) this.recordPin(project, asset, digest, value.trust, fs.statSync(lock).mtimeMs);
    return value;
  }

  verify(asset, digest, bytes, pin) {
    if (!verifyContent({ sha256: digest }, bytes).ok || (Object.hasOwn(official, asset) && official[asset] !== digest))
      throw digestMismatch('内容和冻结版本或目录里的校验码对不上，没有使用');
    const [kind, name] = asset.split('/');
    const id = name.split('.')[0];
    if (kind !== 'modules' && bytes.length > MAX_ROLE_BYTES) throw new LibraryError('文件太大');
    let value;
    if (kind === 'lessons') {
      value = submission.readLesson(bytes.toString('utf8'));
      submission.validate(value.submission, 'lesson');
      if (sha256(value.text).slice(0, 20) !== id) throw new LibraryError('经验的编号和内容对不上');
      assertReference(value);
    } else {
      const { submission: info, ...payload } = JSON.parse(bytes.toString('utf8'));
      submission.validate(info, kind === 'roles' ? 'role' : 'module');
      assertReference(info);
      value = kind === 'roles' ? validateRole(payload) : validatePackage(payload);
      if (value.id !== id) throw new LibraryError('编号和目录对不上');
    }
    // Keep the existing on-wire objects and content IDs unchanged.
    const trust = catalogTrust(asset, digest);
    if (pin?.trust === TRUST.OFFICIAL && trust !== TRUST.OFFICIAL) throw new LibraryError('项目冻结版本缺少官方校验码');
    Object.defineProperty(value, 'trust', { value: pin?.trust ?? trust });
    return value;
  }

  recordPin(project, asset, sha256, trust, fetchedAt) {
    const [kind, name] = asset.split('/');
    const lock = { format: 1, entries: {} };
    pinEntry(lock, { kind, id: name.split('.')[0], sha256, trust, fetchedAt });
    writeLock(this.projectLockFile(project), lock);
  }

  freeze(project, asset, digest, bytes) {
    const lock = this.lockFile(project, asset);
    if (!lock) return;
    const blob = path.join(this.dir, 'frozen', digest);
    fs.mkdirSync(path.dirname(blob), { recursive: true, mode: 0o700 });
    fs.mkdirSync(path.dirname(lock), { recursive: true, mode: 0o700 });
    if (!fs.existsSync(blob)) fs.writeFileSync(blob, bytes, { flag: 'wx', mode: 0o600 });
    if (!fs.existsSync(lock)) fs.writeFileSync(lock, digest, { flag: 'wx', mode: 0o600 });
    // Two simultaneous downloads or projects must never replace an existing pin.
    if (fs.readFileSync(lock, 'utf8') !== digest || sha256(fs.readFileSync(blob)) !== digest)
      throw digestMismatch('项目冻结校验码对不上');
    this.recordPin(project, asset, digest, catalogTrust(asset, digest), this.now());
  }

  // Synchronous check at the point the planner takes an adopted role from the user's team.
  projectRole(role, project) {
    if (!role || !project) return role;
    const asset = 'roles/' + role.id + '.json';
    if (!ROLE_PATH.test(asset)) throw new LibraryError('角色编号不对');
    const kept = this.frozen(project, asset);
    if (kept) return kept;
    const cached = path.join(this.dir, asset);
    if (!fs.existsSync(cached)) return role;
    const entry = this.roles().find(e => e.id === role.id);
    if (!entry) return role;
    const bytes = fs.readFileSync(cached);
    const value = this.verify(asset, entry.sha256, bytes);
    this.freeze(project, asset, entry.sha256, bytes);
    return value;
  }

  // Rebuild model-facing text only from the bytes checked against this shelf's catalog entry.
  cached(kind, entry) {
    const asset = kind + '/' + entry.id + (kind === 'lessons' ? '.md' : '.json');
    if (!PACKAGE_PATH.test(asset) && !LESSON_PATH.test(asset)) throw new LibraryError('资产路径不对');
    return this.verify(asset, entry.sha256, fs.readFileSync(path.join(this.dir, asset)));
  }

  async asset(asset, project) {
    const kept = this.frozen(project, asset);
    if (kept) return kept;
    const list = ROLE_PATH.test(asset) ? this.roles() : LESSON_PATH.test(asset) ? this.lessons() : this.list();
    const entry = list.find(e => e.path === asset);
    if (!entry) return null;
    const file = path.join(this.dir, asset);
    const cached = fs.existsSync(file);
    const bytes = cached ? fs.readFileSync(file) : await this.download(RAW + asset);
    const value = this.verify(asset, entry.sha256, bytes);
    if (!cached) {
      fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(file, bytes, { mode: 0o600 });
    }
    this.freeze(project, asset, entry.sha256, bytes);
    return value;
  }

  async getLesson(id, project) {
    const asset = 'lessons/' + id + '.md';
    const result = LESSON_PATH.test(asset) && await this.asset(asset, project);
    if (!result) throw new LibraryError('公共库里没有这条经验');
    return result;
  }
  async getRole(id, project) {
    return customRoles.ROLE_ID.test(id) ? this.asset('roles/' + id + '.json', project) : null;
  }
  async get(id, project) {
    return ID.test(id) ? this.asset('modules/' + id + '.json', project) : null;
  }
}

module.exports = { FORMAT, PUBLIC, INDEX_URL, RAW, LIMITS, LibraryError, LocalLibrary, PublicCatalog, canonical, idOf, packageFromModule,
  roleFile, sha256, inspectAsset, validateIndex, validatePackage, validateRole, validateRoleIndex, validateLessonIndex };

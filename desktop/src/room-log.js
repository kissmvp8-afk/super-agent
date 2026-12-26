'use strict';
// One append-only project timeline in private userData. No imports from stores or UI modules:
// both stores use this leaf service. Synchronous transactions serialize the Electron main
// process; the per-project lock also protects recovery tools / two store instances.
// Legacy messages/chat remain frozen on disk until a future explicit migration (not v1).
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { isDeepStrictEqual } = require('node:util');
const { DatabaseSync } = require('node:sqlite');
const { writeStateJson } = require('./state-json');
const { DiagnosticLog } = require('./diagnostics');
const { cleanAction, cleanPrep } = require('./assistant-intents');
const { cleanCards } = require('./pending-cards');
const { cleanAcross } = require('./ask-across');
const doing = require('./doing');

const LIMITS = Object.freeze({ active: 2000, protected: 4000, block: 250, archives: 512,
  page: 200, text: 20000, fields: 80, depth: 8, list: 100, json: 60000, file: 64 * 1024 * 1024,
  legacy: 20000, folder: 4096, lockTimeout: 2000, lockBytes: 1024 * 1024,
  directoryEntries: 100000, physicalArchives: 1536 });
const ID = /^[A-Za-z0-9][A-Za-z0-9:_-]{0,119}$/;
const FLOOR = /^floor:f-[A-Za-z0-9-]{1,80}$/;
const PATCH = new Set(['text', 'at', 'route', 'routeAsk', 'routeFloor', 'routeAnswered', 'creatingRequest',
  'action', 'prep', 'suggestions', 'needs', 'memoryOffer', 'memoryKept', 'links', 'covers', 'design',
  'chosen', 'answered', 'done', 'swarmPending', 'choiceAnswered', 'halt']);
const own = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const plain = o => o && typeof o === 'object' && !Array.isArray(o);
const copy = o => JSON.parse(JSON.stringify(o));
const hash = s => crypto.createHash('sha256').update(s).digest('hex');
const compare = (a, b) => a.at - b.at || a.seq - b.seq || a.id.localeCompare(b.id);
const validId = id => typeof id === 'string' && ID.test(id);
class RoomLogError extends Error {}

function bounded(value, depth = 0, budget = { left: LIMITS.json }) {
  if (depth > LIMITS.depth || budget.left <= 0) return null;
  if (typeof value === 'string') { const s = value.slice(0, Math.min(LIMITS.text, budget.left)); budget.left -= s.length; return s; }
  if (value === null || typeof value === 'boolean' || typeof value === 'number' && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.slice(0, LIMITS.list).map(v => bounded(v, depth + 1, budget));
  if (!plain(value)) return null;
  const out = {};
  for (const k of Object.keys(value).slice(0, LIMITS.fields)) {
    if (['__proto__', 'prototype', 'constructor'].includes(k) || k.length > 80) continue;
    out[k] = bounded(value[k], depth + 1, budget);
  }
  return out;
}
function cleanEntry(raw, fallbackAt = 0) {
  if (!plain(raw) || typeof raw.text !== 'string' || !validId(raw.id)) return null;
  const v = bounded(raw);
  v.id = raw.id;
  v.at = Number.isFinite(raw.at) && raw.at >= 0 && raw.at <= 8640000000000000 ? raw.at : fallbackAt;
  v.from = ['user', 'coord', 'system'].includes(raw.from) || FLOOR.test(raw.from || '') ? raw.from : raw.role === 'user' ? 'user' : 'coord';
  v.to = raw.to == null ? null : FLOOR.test(raw.to) ? raw.to : null;
  v.kind = typeof raw.kind === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(raw.kind) ? raw.kind : 'message';
  v.text = raw.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, ' ').slice(0, LIMITS.text);
  v.seq = Number.isSafeInteger(raw.seq) && raw.seq >= 0 ? raw.seq : 0;
  // Disk metadata is as untrusted as the message text. Reuse the same card
  // validators as new messages so one malformed legacy card cannot break the
  // complete room. Unknown, bounded metadata (e.g. design references) survives.
  if (own(v, 'action')) v.action = cleanAction(v.action);
  if (own(v, 'prep')) v.prep = cleanPrep(v.prep);
  if (own(v, 'needs')) v.needs = cleanCards(v.needs);
  for (const k of ['suggestions', 'links']) if (own(v, k)) v[k] = (Array.isArray(v[k]) ? v[k] : []).filter(plain);
  if (own(v, 'tuningApplied')) v.tuningApplied = (Array.isArray(v.tuningApplied) ? v.tuningApplied : []).filter(x => typeof x === 'string');
  if (own(v, 'across')) v.across = cleanAcross(v.across);
  if (own(v, 'covers')) v.covers = (Array.isArray(v.covers) ? v.covers : []).filter(x => typeof x === 'string');
  for (const k of ['route', 'routeAsk', 'githubOffer', 'halt', 'landed']) if (own(v, k) && !plain(v[k])) delete v[k];
  if (own(v, 'projectCard') && typeof v.projectCard !== 'string') delete v.projectCard;
  v.role = ['user', 'coordinator', 'report', 'floor'].includes(raw.role) ? raw.role : v.from === 'user' ? 'user' : v.to ? 'floor' : 'coordinator';
  return v;
}
function protectedIds(entries) {
  const ids = new Set();
  for (const m of entries) {
    const pending = (m.routeAsk && !m.routeAnswered) || (m.action && !m.action.done) || (m.prep && !m.prep.done)
      || (Array.isArray(m.suggestions) && m.suggestions.some(s => s && !s.launched)) || (Array.isArray(m.needs) && m.needs.length) || m.projectCard
      || (m.kind === 'card' && m.chosen == null && !m.answered && !m.done) || Boolean(m.swarmPending);
    if (pending) { ids.add(m.id); if (validId(m.routeAsk?.message)) ids.add(m.routeAsk.message); }
  }
  return ids;
}
function pageOptions(raw = {}) {
  if (!plain(raw)) throw new RoomLogError('聊天翻页参数不对');
  const { before = null, limit = 60, filter = null } = raw;
  if (before !== null && !validId(before)) throw new RoomLogError('消息编号不对');
  if (!Number.isInteger(limit) || limit < 1 || limit > LIMITS.page) throw new RoomLogError('每次最多读取 200 条消息');
  if (filter !== null && (!plain(filter) || Object.keys(filter).some(k => !['to', 'from', 'kind', 'ids'].includes(k))
      || own(filter, 'to') && filter.to !== null && !FLOOR.test(filter.to)
      || own(filter, 'from') && !['user', 'coord', 'system'].includes(filter.from) && !FLOOR.test(filter.from)
      || own(filter, 'kind') && (typeof filter.kind !== 'string' || !/^[a-z][a-z0-9-]{0,39}$/.test(filter.kind))
      || own(filter, 'ids') && (!Array.isArray(filter.ids) || filter.ids.length > LIMITS.page || filter.ids.some(id => !validId(id)))))
    throw new RoomLogError('聊天筛选条件不对');
  return { before, limit, filter };
}
function eventEntries(project) {
  const rows = [];
  for (const t of (Array.isArray(project?.tickets) ? project.tickets : []).slice(0, LIMITS.legacy)) {
    if (!validId(t?.id) || !validId('ticket:' + t.id) || !FLOOR.test('floor:' + t?.to) || t.from === t.to && !t.needsUser) continue;
    rows.push({ id: 'ticket:' + t.id, at: t.at, from: 'system', to: 'floor:' + t.to, kind: 'ticket',
      text: typeof t.text === 'string' ? t.text : '层间递单', ticketId: t.id });
  }
  for (const f of (Array.isArray(project?.floors) ? project.floors : []).slice(0, 100)) {
    if (!validId(f?.id)) continue;
    for (const j of [...(Array.isArray(f.jointHistory) ? f.jointHistory.slice(-100) : []), f.joint]) {
      if (!validId(j?.id) || !validId('joint:' + j.id)) continue;
      rows.push({ id: 'joint:' + j.id, at: j.at, from: 'system', to: 'floor:' + f.id, kind: 'joint',
        text: typeof j.why === 'string' ? j.why : '联合方案', jointId: j.id });
    }
  }
  return rows;
}

class RoomLog {
  constructor(userData, { projectFile, floorFile, now = () => Date.now(), active = LIMITS.active, block = LIMITS.block } = {}) {
    this.root = path.resolve(userData);
    this.dir = path.join(this.root, 'rooms');
    this.projectFile = projectFile || path.join(this.root, 'projects-coord.json');
    this.floorFile = floorFile || path.join(this.root, 'floors.json');
    this.now = now;
    this.active = Number.isInteger(active) && active > 0 && active <= LIMITS.active ? active : LIMITS.active;
    this.block = Number.isInteger(block) && block > 0 && block <= LIMITS.block ? block : LIMITS.block;
    this.log = new DiagnosticLog(path.join(this.root, 'logs'));
  }
  key(folder) {
    if (typeof folder !== 'string' || !folder.trim() || folder.length > LIMITS.folder || folder.includes('\0')) throw new RoomLogError('请先选择一个项目');
    return hash(folder);
  }
  _safe(file) {
    fs.mkdirSync(this.root, { recursive: true, mode: 0o700 });
    if (fs.existsSync(this.dir) && fs.lstatSync(this.dir).isSymbolicLink()) throw new RoomLogError('聊天存档目录不安全');
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    if (path.dirname(file) !== this.dir || (fs.existsSync(file) && fs.lstatSync(file).isSymbolicLink())) throw new RoomLogError('聊天存档路径不安全');
    return file;
  }
  file(folder) { return this._safe(path.join(this.dir, this.key(folder) + '.json')); }
  _read(file) {
    if (!fs.existsSync(file)) return null;
    if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > LIMITS.file) throw new Error('聊天文件过大或路径不安全');
    const v = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!plain(v)) throw new Error('聊天文件格式不对');
    return v;
  }
  _corrupt(file) {
    this.log.record('room.corrupt', { message: '聊天记录损坏，已保留原文件并尝试恢复' });
    try { if (fs.existsSync(file) && !fs.lstatSync(file).isSymbolicLink()) fs.renameSync(file, file + '.corrupt-' + this.now() + '-' + crypto.randomBytes(3).toString('hex')); }
    catch { throw new RoomLogError('损坏的聊天记录还没能备份，请检查磁盘后重试'); }
  }
  _state(file) {
    let raw;
    try { raw = this._read(file); if (raw && (!Array.isArray(raw.entries) || raw.format !== 1)) throw new Error('format'); }
    catch {
      this._corrupt(file);
      try { raw = this._read(this._safe(file + '.bak')); }
      catch { this._corrupt(file + '.bak'); raw = null; }
      if (raw?.format === 1 && Array.isArray(raw.entries)) writeStateJson(file, raw, 1);
    }
    if (!raw || !Array.isArray(raw.entries) || raw.format !== 1) return { format: 1, version: 0, nextSeq: 1, entries: [], archives: [], migrated: false };
    return { format: 1, version: Number.isSafeInteger(raw.version) && raw.version >= 0 ? raw.version : 0,
      nextSeq: Number.isSafeInteger(raw.nextSeq) && raw.nextSeq > 0 ? raw.nextSeq : 1,
      migrated: raw.migrated === true, entries: raw.entries.slice(0, LIMITS.protected + this.active).map(v => cleanEntry(v)).filter(Boolean),
      archives: (Array.isArray(raw.archives) ? raw.archives : []).filter(n => typeof n === 'string' && /^[a-f0-9]{64}\.archive-[a-f0-9]{32}\.json$/.test(n) && n.startsWith(path.basename(file, '.json') + '.')).slice(0, LIMITS.archives) };
  }
  _lock(file, fn) {
    const lock = this._safe(file + '.lock.sqlite');
    // SQLite supplies an OS-backed transaction lock, released even on SIGKILL.
    // The database stores no messages or business state. Never unlink a stale
    // lock: check-then-unlink can remove another process's newly acquired lock.
    let db;
    try {
      for (const suffix of ['-journal', '-wal', '-shm']) this._safe(lock + suffix);
      try { fs.closeSync(fs.openSync(lock, 'wx', 0o600)); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      const stat = fs.lstatSync(this._safe(lock));
      if (!stat.isFile() || stat.size > LIMITS.lockBytes) throw new Error('lock size');
      db = new DatabaseSync(lock);
      db.exec('PRAGMA busy_timeout=' + LIMITS.lockTimeout);
      db.exec('PRAGMA journal_mode=MEMORY');
      db.exec('BEGIN IMMEDIATE');
    } catch {
      db?.close();
      this.log.record('room.lock-failed', { message: '聊天记录未能取得写入锁，原记录未改动' });
      throw new RoomLogError('聊天记录暂时无法读写，请稍后重试；仍不行时请重启应用并检查存储目录');
    }
    try { return fn(); }
    finally { try { db.exec('ROLLBACK'); } finally { db.close(); } }
  }
  _legacy(file) {
    const backup = file + '.bak-room-v1';
    if (fs.existsSync(file) && !fs.existsSync(backup)) {
      if (fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).size > LIMITS.file) throw new RoomLogError('旧聊天文件无法安全备份');
      const staged = backup + '.staged-' + crypto.randomBytes(8).toString('hex');
      try {
        fs.copyFileSync(file, staged, fs.constants.COPYFILE_EXCL);
        // The final backup name becomes visible only after every original byte
        // is copied, and a concurrent migration can never overwrite it.
        try { fs.linkSync(staged, backup); } catch (e) { if (e.code !== 'EEXIST') throw e; }
      } finally { if (fs.existsSync(staged)) fs.unlinkSync(staged); }
    }
    try { return this._read(backup) || {}; } catch { this.log.record('room.legacy-corrupt', { message: '旧聊天文件损坏，原样备份已保留' }); return {}; }
  }
  preserveLegacy() {
    // A settings/floor mutation can precede opening the first room. Preserve
    // the original bytes before that old store writes its non-chat fields too.
    for (const file of [this.projectFile, this.floorFile]) if (!fs.existsSync(file + '.bak-room-v1')) this._legacy(file);
  }
  _migrate(folder, file, state) {
    if (state.migrated) return state;
    const coord = this._legacy(this.projectFile), floors = this._legacy(this.floorFile);
    const project = plain(floors.projects) ? floors.projects[folder] : null;
    const sources = [Array.isArray(coord[folder]?.messages) ? coord[folder].messages : []];
    for (const f of (Array.isArray(project?.floors) ? project.floors : []).slice(0, 100)) {
      if (!validId(f?.id)) continue;
      sources.push((Array.isArray(f.chat) ? f.chat : []).slice(0, LIMITS.legacy).map(m => ({ ...m, from: m?.role === 'user' ? 'user' : 'floor:' + f.id, to: 'floor:' + f.id })));
    }
    sources.push(eventEntries(project));
    const byId = new Map(this._all(state).map(m => [m.id, m]));
    for (const [s, source] of sources.entries()) {
      for (const [i, raw] of source.slice(0, LIMITS.legacy).entries()) {
        if (!plain(raw) || typeof raw.text !== 'string') continue;
        const id = validId(raw.id) ? raw.id : 'c-' + hash(s + ':' + i + ':' + JSON.stringify(raw)).slice(0, 12);
        // No date: retain source order at the beginning, never invent "now".
        const m = cleanEntry({ ...raw, id }, i);
        if (!m) continue;
        if (byId.has(id)) {
          const old = { ...byId.get(id), seq: 0 }, next = { ...m, seq: 0 };
          if (isDeepStrictEqual(old, next)) continue;
          m.originalId = id;
          m.id = 'c-' + hash(s + ':' + i + ':' + JSON.stringify(next)).slice(0, 12);
          if (byId.has(m.id)) continue;
        }
        m.seq = state.nextSeq++; byId.set(m.id, m); state.entries.push(m);
      }
    }
    state.entries.sort(compare);
    // First publish data, then publish its marker. Rerunning either boundary deduplicates.
    this._commit(file, state);
    state.migrated = true;
    this._commit(file, state);
    return state;
  }
  _commit(file, state) {
    const protectedSet = protectedIds(state.entries);
    const excess = Math.max(0, state.entries.length - this.active);
    const moving = excess ? state.entries.filter(m => !protectedSet.has(m.id)).slice(0, Math.max(this.block, excess)) : [];
    const moved = new Set(moving.map(m => m.id));
    let remaining = state.entries.filter(m => !moved.has(m.id));
    // A message can carry bounded metadata as well as text; enforce bytes too,
    // so a file written here can always be read by our own bounded reader.
    let bytes = Buffer.byteLength(JSON.stringify({ ...state, entries: remaining }));
    for (const m of remaining) {
      if (bytes <= LIMITS.file - 1024 * 1024) break;
      if (protectedSet.has(m.id)) continue;
      moving.push(m); moved.add(m.id); bytes -= Buffer.byteLength(JSON.stringify(m)) + 1;
    }
    if (bytes > LIMITS.file - 1024 * 1024) throw new RoomLogError('待处理卡片内容太多，请先处理一些再发话');
    if (state.entries.length - moving.length > LIMITS.protected) throw new RoomLogError('待处理卡片太多，请先处理一些再发话');
    if (state.archives.length + Math.ceil(moving.length / this.block) > LIMITS.archives) throw new RoomLogError('聊天存档已满，请先导出历史记录');
    const created = [];
    if (moving.length) this._collectArchives(file, state, Math.ceil(moving.length / this.block));
    try {
      for (let n = 0; n < moving.length; n += this.block) {
        const name = path.basename(file, '.json') + '.archive-' + crypto.randomUUID().replaceAll('-', '') + '.json';
        created.push(name);
        writeStateJson(this._safe(path.join(this.dir, name)), { entries: moving.slice(n, n + this.block) }, 1);
        state.archives.push(name);
      }
      const removed = new Set(moving.map(m => m.id));
      state.entries = state.entries.filter(m => !removed.has(m.id)).sort(compare);
      state.version++;
      if (fs.existsSync(file)) writeStateJson(this._safe(file + '.bak'), this._read(file), 1);
      writeStateJson(file, state, 1);
    } catch (error) {
      // An ordinary publication failure must not leak newly written chunks.
      // Re-read the published index before deleting: never remove a block that
      // a completed rename may already have made visible.
      try {
        const live = this._read(file), referenced = new Set(live?.archives || []);
        for (const name of created) if (!referenced.has(name)) fs.rmSync(this._safe(path.join(this.dir, name)), { force: true });
      } catch { /* keep uncertain files; the next archiving transaction rechecks them */ }
      throw error;
    }
  }
  _collectArchives(file, state, adding) {
    // Runs only while holding the SQLite transaction. A killed writer can leave
    // unpublished blocks, but cannot leave another writer concurrently publishing
    // a reference while this bounded sweep decides which files are unreachable.
    const keep = new Set(state.archives), prefix = path.basename(file, '.json') + '.archive-';
    let mayRemove = true;
    for (const source of [file, this._safe(file + '.bak')]) {
      try {
        const raw = this._read(source);
        if (!raw) continue;
        if (raw.format !== 1 || !Array.isArray(raw.archives) || raw.archives.length > LIMITS.archives) throw new Error('uncertain references');
        for (const name of raw.archives) keep.add(name);
      } catch { mayRemove = false; }
    }
    const dir = fs.opendirSync(this.dir);
    let seen = 0, retained = 0;
    try {
      for (let entry; (entry = dir.readSync());) {
        if (++seen > LIMITS.directoryEntries) throw new RoomLogError('聊天存档文件太多，请先整理存储目录');
        const name = entry.name;
        if (!name.startsWith(prefix) || !/^[a-f0-9]{64}\.archive-[a-f0-9]{32}\.json$/.test(name)) continue;
        if (mayRemove && !keep.has(name)) fs.unlinkSync(this._safe(path.join(this.dir, name)));
        else retained++;
      }
    } finally { dir.closeSync(); }
    if (retained + adding > LIMITS.physicalArchives) throw new RoomLogError('聊天存档需要整理，请先恢复损坏的索引再继续');
  }
  _scan(state, visit) {
    // New overlays win without materialising the whole archive. Memory is one
    // block plus a bounded ID set, irrespective of how long the history is.
    const seen = new Set();
    const each = rows => {
      for (const m of rows) {
        if (seen.has(m.id)) continue;
        seen.add(m.id);
        if (visit(m) === false) return false;
      }
      return true;
    };
    if (!each(state.entries)) return;
    for (const name of [...state.archives].reverse()) {
      const file = this._safe(path.join(this.dir, name));
      let v;
      try { v = this._read(file); }
      catch { this._corrupt(file); continue; }
      if (!each((Array.isArray(v?.entries) ? v.entries : []).slice(0, LIMITS.block).map(x => cleanEntry(x)).filter(Boolean))) return;
    }
  }
  _all(state) {
    const rows = [];
    this._scan(state, m => { rows.push(m); });
    return rows.sort(compare);
  }
  _findState(state, id) {
    let row = null;
    this._scan(state, m => { if (m.id === id) { row = m; return false; } });
    return row;
  }
  _select(state, limit, matches) {
    let rows = [], count = 0;
    this._scan(state, m => {
      if (!matches(m)) return;
      count++; rows.push(m);
      if (rows.length > limit * 2) rows = rows.sort(compare).slice(-limit);
    });
    return { rows: rows.sort(compare).slice(-limit), count };
  }
  _with(folder, fn) {
    const file = this.file(folder);
    return this._lock(file, () => fn(this._migrate(folder, file, this._state(file)), file));
  }
  page(folder, options = {}) {
    const { before, limit, filter } = pageOptions(options);
    return this._with(folder, state => {
      const cursor = before ? this._findState(state, before) : null;
      if (before && !cursor) throw new RoomLogError('这条消息不属于当前项目');
      const ids = filter && own(filter, 'ids') ? new Set(filter.ids) : null, found = new Set();
      const { rows: selected, count } = this._select(state, limit, m => {
        if (ids?.has(m.id)) found.add(m.id);
        return (!cursor || compare(m, cursor) < 0) && (!ids || ids.has(m.id))
          && (!filter || Object.entries(filter).every(([k, v]) => k === 'ids' || m[k] === v));
      });
      if (ids && found.size !== ids.size) throw new RoomLogError('这条消息不属于当前项目');
      return { entries: copy(selected), before: selected[0]?.id || null, hasMore: count > limit, version: state.version };
    });
  }
  recent(folder, { to = null, limit = 60 } = {}) {
    pageOptions({ limit, filter: { to } });
    return this._with(folder, state => copy(this._select(state, limit, m => m.to === to && !['ticket', 'joint'].includes(m.kind)).rows));
  }
  // Compatibility projection for business logic: the old 60-message window plus
  // unanswered cards and their source messages. This never deletes room history.
  projection(folder, to = null, limit = 60) {
    return this._with(folder, state => {
      const active = state.entries.filter(m => m.to === to && !['ticket', 'joint'].includes(m.kind));
      const keep = protectedIds(active);
      const rows = this._select(state, limit, m => m.to === to && !['ticket', 'joint'].includes(m.kind)).rows;
      return copy([...new Map([...active.filter(m => keep.has(m.id)), ...rows].map(m => [m.id, m])).values()].sort(compare));
    });
  }
  find(folder, id) {
    if (!validId(id)) throw new RoomLogError('消息编号不对');
    return this._with(folder, state => copy(this._findState(state, id)));
  }
  append(folder, raw) {
    const entry = cleanEntry(raw, this.now()), asked = doing.since();
    if (entry?.role === 'user' && asked && !entry.askedAt) entry.askedAt = asked;   // at: when it was answered. Which came first, these words or a run (run-card.js standsAt)
    if (!entry) throw new RoomLogError('聊天内容格式不对');
    return this._with(folder, (state, file) => {
      const existing = this._findState(state, entry.id);
      if (existing) return copy(existing);
      entry.seq = state.nextSeq++;
      state.entries.push(entry); this._commit(file, state); return copy(entry);
    });
  }
  // Only fields changed from a caller's snapshot are written. A stale writer cannot
  // overwrite another device's decision. Archived edits become active overlays.
  reconcile(folder, rows, previous = []) {
    const baseline = new Map(previous.map(m => [m.id, m]));
    return this._with(folder, (state, file) => {
      const wanted = new Set(rows.map(m => m.id)), all = new Map();
      this._scan(state, m => { if (wanted.has(m.id)) all.set(m.id, m); });
      let changed = false;
      for (const raw of rows) {
        const m = cleanEntry(raw); if (!m) continue;
        const old = baseline.get(m.id), live = all.get(m.id);
        if (!live) { m.seq = state.nextSeq++; state.entries.push(m); all.set(m.id, m); changed = true; continue; }
        if (!old) continue;
        const patch = {};
        for (const k of PATCH) {
          if (JSON.stringify(m[k]) === JSON.stringify(old[k])) continue;
          if (JSON.stringify(live[k]) !== JSON.stringify(old[k]) && JSON.stringify(live[k]) !== JSON.stringify(m[k])) throw new RoomLogError('这条消息刚刚更新过，请刷新后再试');
          patch[k] = m[k];
        }
        if (!Object.keys(patch).length) continue;
        const next = { ...live, ...patch };
        for (const k of Object.keys(patch)) if (patch[k] === undefined) delete next[k];
        state.entries = state.entries.filter(x => x.id !== next.id); state.entries.push(next);
        all.set(next.id, next); changed = true;
      }
      if (changed) this._commit(file, state);
      return state.version;
    });
  }
  update(folder, id, patch) {
    if (!plain(patch) || Object.keys(patch).some(k => !PATCH.has(k))) throw new RoomLogError('不能修改这些消息字段');
    const old = this.find(folder, id); if (!old) return null;
    const next = { ...old, ...bounded(patch) };
    if (['ticket', 'joint'].includes(old.kind)) next.at = old.at;
    this.reconcile(folder, [next], [old]); return this.find(folder, id);
  }
}
module.exports = { RoomLog, RoomLogError, LIMITS, PATCH, cleanEntry, pageOptions, protectedIds, eventEntries, validId };

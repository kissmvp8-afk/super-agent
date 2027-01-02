'use strict';
// 「3A 平行世界」的跨层底座：谁从谁分出来（ForkRegistry）、引用有没有串用（validateCrossBranchRefs）、挑哪几条合回去
// （planSelectiveMerge）、合过没有（recordMerge）。只有数据契约、一个 JSON 文件和纯函数，现在没有任何界面或楼层在用它。
//
// 和 parallel-worlds.js 的 Worlds 怎么分工：Worlds 管代码文件，私有副本、按文件三方合回、真人验收、写回项目都在它那里。这里管代码
// 以外的三层（调研、研究、写作）的条目，以及一条分叉连着哪几层、合回过哪些。以后接入时，两边用同一条分叉：Worlds 的 baseCommit
// 填进 createFork，文件照旧走 Worlds.merge，条目走这里。这里只算出结果，不写项目、不问人、不执行任何动作；重新验收由接入的一方负责。
const fs = require('node:fs');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { isDeepStrictEqual } = require('node:util');
const { writeStateJson } = require('../state-json');
const { digest } = require('../target-digest');

const FORK_VERSION = 1;
const STATUSES = ['active', 'merged', 'abandoned'];
const LAYERS = { survey: ['requestId', 'snapshotHash'], research: ['requestId', 'branch'], writing: ['requestId', 'draftHash'] };
const RECORD = ['id', 'projectKey', 'label', 'parentForkId', 'baseCommit', 'branch', 'createdAt', 'status', 'layers', 'merges'];
const RECEIPT = ['mergeKey', 'sourceForkId', 'targetForkId', 'pickIds', 'sourceHeadHash', 'applied', 'stripped', 'complete'];

const text = value => typeof value === 'string' && value.isWellFormed() && value.trim().length > 0;
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, keys) => plain(value) && Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
const timestamp = value => Number.isSafeInteger(value) && value >= 0;
const commit = value => typeof value === 'string' && /^[a-f0-9]{7,64}$/i.test(value);
const idList = value => Array.isArray(value) && value.every(text) && isDeepStrictEqual(value, [...new Set(value)].sort());

// What is kept or returned must read back exactly the same, and never be the caller's own object.
function copy(value) {
  const out = JSON.parse(JSON.stringify(value));
  if (!isDeepStrictEqual(value, out)) throw new TypeError('分叉数据只接受可无损保存的 JSON');
  return out;
}

// ---- 1. 分叉谱系

// 各段先各自编码再拼（digest 对整个数组取 JSON），所以 ['ab','c'] 和 ['a','bc'] 不会撞成同一个键。targetForkId 为 null 就是主线。
const mergeKeyOf = ({ sourceForkId, targetForkId, pickIds, sourceHeadHash }) =>
  digest(sourceForkId, targetForkId, [...new Set(pickIds)].sort(), sourceHeadHash);

const validLayer = (layer, info) => Object.hasOwn(LAYERS, layer) && exact(info, LAYERS[layer]) && Object.values(info).every(text);

function validReceipt(r) {
  return exact(r, RECEIPT) && text(r.sourceForkId) && (r.targetForkId === null || text(r.targetForkId)) && r.sourceForkId !== r.targetForkId &&
    text(r.sourceHeadHash) && idList(r.pickIds) && r.pickIds.length > 0 && typeof r.complete === 'boolean' &&
    [r.applied, r.stripped].every(ids => idList(ids) && ids.every(id => r.pickIds.includes(id))) &&
    !r.applied.some(id => r.stripped.includes(id)) && r.mergeKey === mergeKeyOf(r);
}

function validStored({ mergedAt, ...receipt }, fork) {
  return timestamp(mergedAt) && validReceipt(receipt) && receipt.sourceForkId === fork.id;
}

// `earlier`: the forks before this one in the file. A parent is always written first, so a lineage can never loop.
function validFork(f, earlier) {
  if (!exact(f, RECORD) || ![f.id, f.projectKey, f.label, f.branch].every(text) || !commit(f.baseCommit) || !timestamp(f.createdAt) ||
      !STATUSES.includes(f.status) || !plain(f.layers) || !Array.isArray(f.merges)) return false;
  if (f.parentForkId !== null && !earlier.some(p => p.id === f.parentForkId && p.projectKey === f.projectKey)) return false;
  return Object.entries(f.layers).every(([layer, info]) => validLayer(layer, info)) &&
    f.merges.every(r => plain(r) && validStored(r, f)) && new Set(f.merges.map(r => r.mergeKey)).size === f.merges.length;
}

class ForkRegistry {
  constructor(file, { now = Date.now } = {}) {
    this.file = path.resolve(file);
    this.now = now;
  }

  get #lock() { return this.file + '.lock.sqlite'; }

  #load() {
    try { return fs.readFileSync(this.file, 'utf8'); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }

  // The lock file remembers that records were once saved. Without it a deleted ledger would look like a project that never forked.
  #written() {
    if (!fs.existsSync(this.#lock)) return false;
    const db = new DatabaseSync(this.#lock, { readOnly: true, timeout: 5000 });
    try { return db.prepare('PRAGMA user_version').get().user_version > 0; } finally { db.close(); }
  }

  // Read the last complete rename every time. A file that is damaged, gone or from a newer version is an error, never an empty list:
  // every write goes through here first, so none of them can replace records it could not read.
  #read() {
    let raw = this.#load();
    if (raw === null) {
      if (!this.#written()) return [];
      raw = this.#load();   // the first write may have landed between the two looks
      if (raw === null) throw new Error('FORKS_MISSING · 分叉记录文件不见了，先找回 ' + path.basename(this.file) + '，没有当成空的');
    }
    let data;
    try { data = JSON.parse(raw); } catch { throw new Error('FORKS_DAMAGED · 分叉记录文件读不懂，原文件没有动'); }
    if (Number.isInteger(data?.version) && data.version !== FORK_VERSION)
      throw new Error('FORKS_VERSION · 分叉记录是另一个版本的软件写的（' + data.version + '），原文件没有动');
    const forks = data?.forks;
    if (data?.version !== FORK_VERSION || !Array.isArray(forks) || !forks.every((f, i) => validFork(f, forks.slice(0, i))) ||
        new Set(forks.map(f => f.id)).size !== forks.length) throw new Error('FORKS_DAMAGED · 分叉记录文件内容不对，原文件没有动');
    return forks;
  }

  // Like checkpoint.js, SQLite is only the lock that a crash releases. All records live in the private JSON file.
  #update(change) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    fs.closeSync(fs.openSync(this.#lock, 'a', 0o600));
    const db = new DatabaseSync(this.#lock, { timeout: 5000 });
    try {
      db.exec('BEGIN IMMEDIATE');
      const { result, forks } = change(this.#read());
      if (forks) {
        writeStateJson(this.file, { version: FORK_VERSION, forks });
        db.exec('PRAGMA user_version = 1');
      }
      db.exec('COMMIT');
      return result;
    } finally {
      db.close();
    }
  }

  #one(forks, id) {
    const fork = forks.find(f => f.id === id);
    if (!fork) throw new Error('FORK_NOT_FOUND · 找不到这条分叉');
    return fork;
  }

  // A git branch is the one thing in a record that keeps moving, so two live forks may not share it. Compared without case: on
  // Windows and macOS two names that differ only in case are the same branch.
  #free(forks, projectKey, branch, self) {
    const same = name => name?.toLowerCase() === branch.toLowerCase();
    if (forks.some(f => f.id !== self && f.projectKey === projectKey && f.status === 'active' && (same(f.branch) || same(f.layers.research?.branch))))
      throw new Error('FORK_BRANCH_TAKEN · 另一条分叉正在用分支 ' + branch);
  }

  createFork({ projectKey, label, parentForkId = null, baseCommit, branch, layers = {} }) {
    const fork = copy({ id: 'fork-' + randomUUID(), projectKey, label, parentForkId, baseCommit, branch, createdAt: this.now(),
      status: 'active', layers, merges: [] });
    return this.#update(forks => {
      if (parentForkId !== null) {
        const parent = this.#one(forks, parentForkId);
        if (parent.projectKey !== projectKey) throw new Error('FORK_PROJECT · 上一级分叉不在这个项目里');
        if (parent.status === 'abandoned') throw new Error('FORK_CLOSED · 不能从已放弃的分叉再分');
      }
      if (!validFork(fork, forks)) throw new TypeError('分叉的项目、名称、基线、分支或各层信息不对');
      this.#free(forks, projectKey, fork.branch, fork.id);
      if (fork.layers.research) this.#free(forks, projectKey, fork.layers.research.branch, fork.id);
      forks.push(fork);
      return { result: copy(fork), forks };
    });
  }

  getFork(id) { return this.#read().find(f => f.id === id) ?? null; }

  listForks({ projectKey, status, parentForkId } = {}) {
    return this.#read().filter(f => (projectKey === undefined || f.projectKey === projectKey) && (status === undefined || f.status === status) &&
      (parentForkId === undefined || f.parentForkId === parentForkId));
  }

  // One layer of this fork only. Attaching the layer again replaces it, since a draft or a snapshot moves on.
  attachLayer(id, layer, info) {
    if (!validLayer(layer, info)) throw new TypeError('这一层的信息不对，只能是 survey、research、writing 各自的字段');
    const saved = copy(info);
    return this.#update(forks => {
      const fork = this.#one(forks, id);
      if (fork.status !== 'active') throw new Error('FORK_CLOSED · 这条分叉已经' + (fork.status === 'merged' ? '合回' : '放弃'));
      if (layer === 'research') this.#free(forks, fork.projectKey, saved.branch, id);
      fork.layers[layer] = saved;
      return { result: copy(fork), forks };
    });
  }

  // Only the record closes. Code copies and evidence belong to Worlds.cancel, which keeps what others still cite.
  abandonFork(id) {
    return this.#update(forks => {
      const fork = this.#one(forks, id);
      if (fork.status === 'merged') throw new Error('FORK_CLOSED · 这条分叉已经合回，不能再放弃');
      if (fork.status === 'abandoned') return { result: copy(fork) };
      fork.status = 'abandoned';
      return { result: copy(fork), forks };
    });
  }

  // Call it after the merged items are really stored. The receipt is kept on the fork it came from, because the main line has no record
  // of its own. If the app stops in between, planning again finds both sides equal and hands out the same receipt.
  // The fork closes as `merged` only when nothing is left to bring back to where it came from; after a partial merge it stays open.
  recordMerge(id, receipt) {
    if (!validReceipt(receipt) || receipt.sourceForkId !== id) throw new TypeError('合回回执不对，或者不是这条分叉的');
    const saved = copy(receipt);
    return this.#update(forks => {
      const fork = this.#one(forks, id);
      if (fork.merges.some(r => r.mergeKey === saved.mergeKey)) return { result: { alreadyApplied: true, noop: true } };
      if (fork.status === 'abandoned') throw new Error('FORK_CLOSED · 这条分叉已经放弃');
      if (saved.targetForkId !== null && this.#one(forks, saved.targetForkId).projectKey !== fork.projectKey)
        throw new Error('FORK_PROJECT · 两条分叉不在同一个项目');
      const mergedAt = this.now();
      if (!timestamp(mergedAt)) throw new TypeError('合回时间不对');
      const stored = { ...saved, mergedAt };
      fork.merges.push(stored);
      if (saved.complete && saved.targetForkId === fork.parentForkId) fork.status = 'merged';
      return { result: { alreadyApplied: false, noop: false, receipt: copy(stored) }, forks };
    });
  }
}

// ---- 2. 引用

// One spelling for one reference. The code writes S1 and F12 (claim-links.js) and M- with 8 hex digits (research-records.js);
// people also write S-01. null when it is none of these.
function normalizeRef(value) {
  if (typeof value !== 'string') return null;
  const ref = value.normalize('NFKC').replace(/[\u2010-\u2015\u2212]/g, '-').trim();
  const numbered = /^([SF])-?0*([1-9]\d{0,8})$/i.exec(ref);
  if (numbered) return numbered[1].toUpperCase() + numbered[2];
  const record = /^M-([0-9a-f]{8})$/i.exec(ref);
  return record ? 'M-' + record[1].toLowerCase() : null;
}

// { 'S1': 身份 } → Map. S1 and F12 count from one in every request, so a number alone proves nothing: each registration says what it
// stands for, for example the sourceKey of a paper, or the record and value of a measurement.
function registryOf(refs, owner) {
  const out = new Map();
  if (refs === undefined) return out;
  if (!plain(refs)) throw new TypeError(owner + '的引用登记须为「编号 → 它指的是什么」');
  for (const [name, identity] of Object.entries(refs)) {
    const ref = normalizeRef(name);
    if (!ref || !text(identity)) throw new TypeError(owner + '的引用登记认不出来：' + name);
    if (out.has(ref) && out.get(ref) !== identity) throw new Error('REF_AMBIGUOUS · ' + owner + '里 ' + ref + ' 登记成了两样东西');
    out.set(ref, identity);
  }
  return out;
}

const forkIdOf = (fork, owner) => {
  if (!plain(fork) || !(fork.id === null || text(fork.id))) throw new TypeError(owner + '须写明分叉编号，主线写 null');
  return fork.id;
};

// targetFork / sourceFork: { id, refs: { 'S1': 身份 } }. sourceFork.carried lists the source's registrations that go along in this
//   merge. One that is registered in the source but stays behind would dangle in the target, so it is reported too.
// incomingRefs: 'S1', or { ref, forkId?, identity? } when the entry says which fork it was copied from or what it stands for.
// Returns { ok, missingRefs, foreignRefs }, each row { ref, reason }. Anything that cannot be confirmed blocks.
function validateCrossBranchRefs(targetFork, incomingRefs, sourceFork) {
  const targetId = forkIdOf(targetFork, '目标'), sourceId = forkIdOf(sourceFork, '来源');
  if (!Array.isArray(incomingRefs) || !Array.isArray(sourceFork.carried ?? [])) throw new TypeError('引用清单须为列表');
  const target = registryOf(targetFork.refs, '目标'), source = registryOf(sourceFork.refs, '来源');
  const carried = new Set((sourceFork.carried ?? []).map(normalizeRef));
  const missing = new Map(), foreign = new Map();
  for (const entry of incomingRefs) {
    const { ref: raw, forkId, identity } = plain(entry) ? entry : { ref: entry };
    const ref = normalizeRef(raw);
    if (!ref) { const shown = typeof raw === 'string' ? raw : JSON.stringify(raw) ?? String(raw); missing.set(shown, '认不出的引用写法'); continue; }
    if (forkId !== undefined && forkId !== sourceId && forkId !== targetId) { foreign.set(ref, '来自另一条分叉'); continue; }
    const here = [target.get(ref), carried.has(ref) ? source.get(ref) : undefined].filter(Boolean);
    if (!here.length) { missing.set(ref, source.has(ref) ? '来源里登记过，但这次没有一并合回' : '目标和来源都没有登记'); continue; }
    const meant = identity ?? (forkId !== undefined && forkId === targetId ? target : source).get(ref);
    if (!meant) missing.set(ref, '只有编号对得上，说不清指的是哪一份');
    else if (here.some(registered => registered !== meant)) foreign.set(ref, '编号相同，指的不是同一份');
  }
  const rows = found => [...found].map(([ref, reason]) => ({ ref, reason }));
  return { ok: !missing.size && !foreign.size, missingRefs: rows(missing), foreignRefs: rows(foreign) };
}

// References written inside an item's own words: [[S1]], {{F12}}, 〔S1〕 and M- records. A bare "S3" or "F1" in a sentence is left alone
// (a bucket, a score): an item that means a reference there lists it in `refs`. A marker or an M- number that only looks right is
// passed on as it is, so that the check above refuses it.
function refsInside(value, out = []) {
  if (typeof value === 'string') {
    for (const [, a, b, c] of value.matchAll(/\[\[([^[\]]{1,200})\]\]|\{\{([^{}]{1,200})\}\}|〔([^〔〕]{1,200})〕/g))
      for (const part of (a ?? b ?? c).split(/[,，、;；]/)) if (/^\s*(?:[SF][\s\p{Pd}_]*\d|M\p{Pd})/iu.test(part.normalize('NFKC'))) out.push(part.trim());
    for (const [token, body] of value.matchAll(/(?<![\w-])M-([\w-]+)/gi))
      if (/^[0-9a-f]{8}$/i.test(body) || (body.length >= 6 && /\d/.test(body))) out.push(token);
  } else if (value && typeof value === 'object') for (const [name, v] of Object.entries(value)) {
    if (!Array.isArray(value)) refsInside(name, out);
    refsInside(v, out);
  }
  return out;
}

// ---- 3. 外部副作用

const squash = value => value.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
const EXTERNAL = new Set(['github_pr', 'payment', 'external_mcp_write'].map(squash));
const TYPE_KEYS = new Set(['type', 'kind', 'action', 'actiontype']);

// Why an item counts as something already done outside (or to be done there), or ''. The item's own word is not enough: a known action
// type counts without the flag, at any depth, and a flag that is anything but plainly `false` counts as set.
function externalEffect(node) {
  if (!node || typeof node !== 'object') return '';
  for (const [name, value] of Object.entries(node)) {
    if (!Array.isArray(node)) {
      const key = squash(name);
      if (/^sideeffects?$/.test(key) && value !== false && !(Array.isArray(value) && !value.length)) return '标了外部副作用';
      if (TYPE_KEYS.has(key) && [value].flat(Infinity).some(v => typeof v === 'string' && EXTERNAL.has(squash(v)))) return '外部动作 ' + [value].flat(Infinity).join('、');
    }
    const inner = externalEffect(value);
    if (inner) return inner;
  }
  return '';
}

// ---- 4. 挑着合回

// A snapshot of one side: { forkId, headHash, items: { 'writing/第3节': { value, refs?, registers? } } }. An item id starts with its layer.
//   refs       what the item cites without writing a marker, as in incomingRefs above
//   registers  what the item itself registers, { 'S3': 身份 }, usually a survey source or a research record
function side(snapshot, owner) {
  if (!plain(snapshot) || !plain(snapshot.items)) throw new TypeError(owner + '的快照须有 items');
  const items = new Map(Object.entries(copy(snapshot.items)));
  for (const [id, item] of items) {
    const at = id.indexOf('/');
    if (!Object.hasOwn(LAYERS, id.slice(0, Math.max(at, 0))) || !text(id.slice(at + 1)) || !plain(item) || !Array.isArray(item.refs ?? []))
      throw new TypeError(owner + '的条目不对：' + id);
  }
  return items;
}

const registered = (items, owner) => {
  const out = new Map();
  for (const item of items) for (const [ref, identity] of registryOf(item.registers, owner)) {
    if (out.has(ref) && out.get(ref) !== identity) throw new Error('REF_AMBIGUOUS · ' + owner + '里 ' + ref + ' 登记成了两样东西');
    out.set(ref, identity);
  }
  return Object.fromEntries(out);
};
const cited = ({ registers, refs = [], ...rest }) => [...refs, ...refsInside(rest)];

// Works out a selective merge. Nothing is written and nothing is run. All or nothing: with a conflict or a reference that does not hold,
// `ok` is false, `items` is the target as it was and there is no receipt. `changes` then still lists what could go in, so that the
// user can pick again. A receipt for half a merge would make the retry after solving the conflict look already done.
//   items          the target after the merge
//   changes        [{ id, op: 'add' | 'update' | 'delete' }]
//   conflicts      [{ id, base, target, source }], null where that side has no such item
//   sideEffects    [{ id, reason }] picked, but never merged or replayed
//   complete       nothing that the source changed is left behind (side effects do not count)
function planSelectiveMerge({ base, target, source, picks, existingReceipts = [] }) {
  const sourceForkId = source?.forkId, targetForkId = target?.forkId, sourceHeadHash = source?.headHash;
  if (!text(sourceForkId) || !(targetForkId === null || text(targetForkId)) || sourceForkId === targetForkId || !text(sourceHeadHash))
    throw new TypeError('合回须写明来源分叉、来源版本和目标（主线写 null），来源和目标不能是同一条');
  if (!Array.isArray(picks) || !picks.length || !picks.every(text) || !Array.isArray(existingReceipts)) throw new TypeError('请先挑出要合回的条目');
  const pickIds = [...new Set(picks)].sort();
  const mergeKey = mergeKeyOf({ sourceForkId, targetForkId, pickIds, sourceHeadHash });
  // First of all: the target may well have moved on since, and that must not turn a finished merge into a conflict.
  if (existingReceipts.some(r => r?.mergeKey === mergeKey)) return { alreadyApplied: true, noop: true };

  const before = side(base, '基线'), ours = side(target, '目标'), theirs = side(source, '来源');
  const unknown = pickIds.filter(id => !before.has(id) && !theirs.has(id));
  if (unknown.length) throw new TypeError('来源里没有这些条目：' + unknown.join('、'));
  const same = (a, b) => isDeepStrictEqual(a, b);   // both undefined counts: the item is gone on both sides
  const effectOf = id => [theirs, ours, before].map(items => externalEffect(items.get(id))).find(Boolean) || '';

  const changes = [], conflicts = [], sideEffects = [], merged = new Map(ours);
  for (const id of pickIds) {
    const [was, mine, yours] = [before, ours, theirs].map(items => items.get(id));
    const reason = effectOf(id);
    if (reason) { sideEffects.push({ id, reason }); continue; }
    if (same(was, yours) || same(mine, yours)) continue;
    if (!same(was, mine)) { conflicts.push({ id, base: was ?? null, target: mine ?? null, source: yours ?? null }); continue; }
    changes.push({ id, op: yours === undefined ? 'delete' : mine === undefined ? 'add' : 'update' });
    if (yours === undefined) merged.delete(id); else merged.set(id, yours);
  }

  const moved = new Set(changes.map(c => c.id));
  const incoming = changes.map(c => theirs.get(c.id)).filter(Boolean), kept = [...ours].filter(([id]) => !moved.has(id)).map(([, item]) => item);
  const keptRefs = registered(kept, '目标'), incomingRegistry = registered(incoming, '来源'), targetRegistry = registered(ours.values(), '目标');
  const carried = Object.keys(incomingRegistry);
  const arriving = validateCrossBranchRefs({ id: targetForkId, refs: keptRefs }, [...incoming.flatMap(cited), ...carried],
    { id: sourceForkId, refs: registered(theirs.values(), '来源'), carried });
  // The other way round: a merged change or removal of a registration must not pull it away under what the target already cites.
  const staying = kept.flatMap(cited).map(r => normalizeRef(plain(r) ? r.ref : r)).filter(ref => ref && Object.hasOwn(targetRegistry, ref))
    .map(ref => ({ ref, identity: targetRegistry[ref] }));
  const left = validateCrossBranchRefs({ id: targetForkId, refs: keptRefs }, staying, { id: sourceForkId, refs: incomingRegistry, carried });
  const join = key => [...arriving[key], ...left[key].filter(r => !arriving[key].some(x => x.ref === r.ref))
    .map(r => ({ ref: r.ref, reason: '目标里还有条目在引用，合回后' + (key === 'missingRefs' ? '就没有登记了' : '会指向另一份') }))];
  const missingRefs = join('missingRefs'), foreignRefs = join('foreignRefs');

  const ok = !conflicts.length && !missingRefs.length && !foreignRefs.length;
  const complete = ok && [...new Set([...before.keys(), ...theirs.keys()])]
    .every(id => effectOf(id) || same(before.get(id), theirs.get(id)) || same(merged.get(id), theirs.get(id)));
  const receipt = ok ? { mergeKey, sourceForkId, targetForkId, pickIds, sourceHeadHash, applied: changes.map(c => c.id),
    stripped: sideEffects.map(s => s.id), complete } : null;
  return copy({ alreadyApplied: false, noop: ok && !changes.length, ok, mergeKey, items: Object.fromEntries(ok ? merged : ours),
    changes, conflicts, sideEffects, missingRefs, foreignRefs, complete, receipt });
}

module.exports = { FORK_VERSION, ForkRegistry, mergeKeyOf, normalizeRef, validateCrossBranchRefs, planSelectiveMerge };

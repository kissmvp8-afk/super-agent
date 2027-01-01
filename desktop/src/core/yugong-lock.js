'use strict';
// Only the application supplies the allowlist, review decision and project lock.
// A catalog's own author, source or trust string cannot authenticate an asset.
const fs = require('node:fs');
const path = require('node:path');
const { sha256: digest } = require('../target-digest');
const { assertReference, untrustedData } = require('../paper-integrity');
const { writeStateJson } = require('../state-json');
const bundled = require('../data/yugong-official.json').sha256;

const TRUST = Object.freeze({ OFFICIAL: 'official', REVIEWED: 'reviewed', UNTRUSTED: 'untrusted' });
const LOCK_FILE = 'yugong.lock.json';
const validSha = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const validId = id => typeof id === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(id);

// Use the same keys as the bundled official digest list. Never take a path from an entry.
function assetKey(kind, id) {
  if (!validId(id)) return null;
  if (kind === 'role' || kind === 'roles' || kind === 'expert') return 'roles/' + id + '.json';
  if (kind === 'module' || kind === 'modules') return 'modules/' + id + '.json';
  if (kind === 'lesson' || kind === 'lessons') return 'lessons/' + id + '.md';
  return null;
}

function lookup(map, key) {
  if (map instanceof Map) return map.get(key);
  return map && Object.hasOwn(map, key) ? map[key] : undefined;
}

function classifyTrust(entry, { officialIds, officialShaMap, lock } = {}) {
  const { kind, id, sha256 } = entry || {};
  // PublicCatalog's index entries carry a path instead of a separate kind.
  const key = assetKey(kind ?? (typeof entry?.path === 'string' && entry.path.split('/')[0]), id);
  const pinned = key && lock?.entries[key];
  const listed = officialIds instanceof Set ? officialIds.has(id) : Array.isArray(officialIds) && officialIds.includes(id);
  const expected = (key && lookup(officialShaMap, key)) ?? lookup(officialShaMap, id);
  const official = pinned ? bundled[key] : undefined;
  const mismatch = entry?.mismatch === true || (sha256 !== undefined && !validSha(sha256))
    || (expected !== undefined && (!validSha(expected) || expected !== sha256))
    || (official !== undefined && official !== sha256)
    || Boolean(pinned && pinned.sha256 !== sha256);
  const rejected = { trust: TRUST.UNTRUSTED, mismatch };
  if (mismatch || !validId(id) || !validSha(sha256)) return rejected;
  if (!pinned && !listed && entry.reviewed !== true) return rejected;
  try { assertReference(entry); } catch { return rejected; }
  // A pin caps trust. Its label alone cannot replace an independent official digest.
  if (pinned && pinned.trust !== TRUST.OFFICIAL)
    return pinned.trust === TRUST.REVIEWED ? { trust: TRUST.REVIEWED, mismatch: false } : rejected;
  if ((listed && expected === sha256) || official === sha256) return { trust: TRUST.OFFICIAL, mismatch: false };
  return !pinned && entry.reviewed === true ? { trust: TRUST.REVIEWED, mismatch: false } : rejected;
}

// Direct use means reusing a verified pin. No level authorizes actions or joins a role to the team.
function trustPolicy(level) {
  if (level === TRUST.OFFICIAL) return {
    adoption: 'locked', wrap(text) {
      assertReference(text);
      return '来源：Yu-Gong（官方锁定版）\n' + text;
    },
  };
  if (level === TRUST.REVIEWED) return { adoption: 'confirm', wrap: untrustedData };
  return { adoption: 'read-only', wrap: untrustedData };
}

function verifyContent(locked, rawText) {
  const expectedSha = locked?.sha256 ?? null;
  const actualSha = typeof rawText === 'string' || rawText instanceof Uint8Array ? digest(rawText) : null;
  const reason = !validSha(expectedSha) ? 'invalid_sha256' : !actualSha ? 'missing_content'
    : actualSha !== expectedSha ? 'sha256_mismatch' : null;
  return { ok: reason === null, actualSha, expectedSha, reason };
}

// Append to the caller's snapshot and return the immutable pin. Retrying keeps the original fetch time.
function pinEntry(lock, { kind, id, sha256, trust, fetchedAt = new Date().toISOString() }) {
  const key = assetKey(kind, id);
  if (!key || !validSha(sha256) || !Object.values(TRUST).includes(trust)
      || !(Number.isFinite(fetchedAt) || (typeof fetchedAt === 'string' && Number.isFinite(Date.parse(fetchedAt)))))
    throw new Error('愚公项目锁的资产记录无效');
  const previous = lock.entries[key];
  if (previous) {
    if (previous.sha256 !== sha256 || previous.trust !== trust) throw new Error('项目已冻结其他版本或信任档');
    return previous;
  }
  const pin = Object.freeze({ kind: key.split('/')[0], id, sha256, trust, fetchedAt });
  lock.entries[key] = pin;
  return pin;
}

function checkedLock(value) {
  if (value?.format !== 1 || !value.entries || typeof value.entries !== 'object' || Array.isArray(value.entries))
    throw new Error('愚公项目锁格式无效');
  const lock = { format: 1, entries: {} };
  for (const [key, entry] of Object.entries(value.entries)) {
    if (key !== assetKey(entry?.kind, entry?.id) || entry.fetchedAt === undefined) throw new Error('愚公项目锁的资产记录无效');
    pinEntry(lock, entry);
  }
  return lock;
}

function readLock(file) {
  try { return checkedLock(JSON.parse(fs.readFileSync(file, 'utf8'))); }
  catch (error) {
    if (error.code === 'ENOENT') return { format: 1, entries: {} };
    throw error; // a damaged lock must never be silently reset
  }
}

function writeLock(file, lock) {
  // A stale snapshot cannot discard another pin or replace an already chosen version.
  const current = readLock(file);
  for (const entry of Object.values(checkedLock(lock).entries)) pinEntry(current, entry);
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  writeStateJson(file, current, 2);
}

function reproManifest(lock) {
  const { entries } = checkedLock(lock);
  const fingerprints = Object.keys(entries).sort().map(key => {
    const { kind, id, sha256, trust } = entries[key];
    return Object.freeze({ kind, id, sha256, trust });
  });
  return Object.freeze({ format: 1, entries: Object.freeze(fingerprints) });
}

module.exports = { TRUST, LOCK_FILE, assetKey, classifyTrust, trustPolicy, readLock, writeLock, pinEntry, verifyContent, reproManifest };

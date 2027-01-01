'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');
const { isDeepStrictEqual } = require('node:util');
const { writeStateJson } = require('../state-json');

const text = value => typeof value === 'string' && value.trim().length > 0;
const optionalKey = value => value === null || text(value);
const timestamp = value => Number.isSafeInteger(value) && value >= 0;

// A retry after a restart must see exactly what the first caller received.
function snapshot(value) {
  const copy = JSON.parse(JSON.stringify(value));
  if (!isDeepStrictEqual(value, copy)) throw new TypeError('检查点只接受可无损保存的 JSON 数据');
  return copy;
}

function valid(c) {
  if (!c || ![c.token, c.key, c.waitKind, c.targetDigest].every(text) || !optionalKey(c.idempotencyKey) ||
      !Object.hasOwn(c, 'payload') || !timestamp(c.createdAt) || !timestamp(c.expiresAt) || c.expiresAt <= c.createdAt) return false;
  const inTime = at => timestamp(at) && at >= c.createdAt && at < c.expiresAt;
  const hasWake = 'resumedAt' in c || 'resumeKey' in c || 'response' in c;
  const hasCancel = 'cancelledAt' in c || 'reason' in c;
  if (c.status === 'resumed') return !hasCancel && inTime(c.resumedAt) && optionalKey(c.resumeKey) && Object.hasOwn(c, 'response');
  if (c.status === 'cancelled') return !hasWake && inTime(c.cancelledAt) && typeof c.reason === 'string';
  return c.status === 'pending' && !hasWake && !hasCancel;
}

function active(rows, token, now) {
  const c = rows.find(row => row.token === token);
  if (!c) throw new Error('CHECKPOINT_NOT_FOUND · 找不到检查点');
  if (!timestamp(now) || now < c.createdAt) throw new TypeError('检查点时间无效');
  if (now >= c.expiresAt) throw new Error('CHECKPOINT_EXPIRED · 检查点已过期');
  if (c.status === 'cancelled') throw new Error('CHECKPOINT_CANCELLED · 检查点已取消');
  return c;
}

class CheckpointStore {
  constructor(file, { now = Date.now } = {}) {
    this.file = path.resolve(file);
    this.now = now;
  }

  // Read the last complete rename every time. Never replace a damaged ledger with an empty one.
  #read() {
    let data;
    try { data = JSON.parse(fs.readFileSync(this.file, 'utf8')); }
    catch (error) {
      if (error.code === 'ENOENT') return [];
      if (error instanceof SyntaxError) throw new Error('检查点文件格式无效');
      throw error;
    }
    const rows = data?.checkpoints;
    if (data?.version !== 1 || !Array.isArray(rows) || !rows.every(valid) || new Set(rows.map(c => c.token)).size !== rows.length)
      throw new Error('检查点文件格式无效');
    return rows;
  }

  // Like room-log, use SQLite only for its crash-released process lock. All state,
  // including the first response, lives in the private JSON file (mode 0600).
  #update(change) {
    fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const lock = this.file + '.lock.sqlite';
    fs.closeSync(fs.openSync(lock, 'a', 0o600));
    const db = new DatabaseSync(lock, { timeout: 5000 });
    try {
      db.exec('BEGIN IMMEDIATE');
      const { result, checkpoints } = change(this.#read());
      if (checkpoints) writeStateJson(this.file, { version: 1, checkpoints });
      return result;
    } finally {
      db.close();
    }
  }

  suspend({ key, waitKind, targetDigest, payload = null, ttlMs, idempotencyKey = null }) {
    if (![key, waitKind, targetDigest].every(text) || !optionalKey(idempotencyKey) || !Number.isSafeInteger(ttlMs) || ttlMs <= 0)
      throw new TypeError('检查点的任务、等待类型、目标摘要、有效期或幂等键无效');
    const saved = snapshot(payload);
    return this.#update(rows => {
      const createdAt = this.now(), expiresAt = createdAt + ttlMs;
      if (!timestamp(createdAt) || !timestamp(expiresAt)) throw new TypeError('检查点有效期无效');
      // Suspending and waking are separate operations with separate idempotency keys.
      const existing = idempotencyKey && rows.find(c => c.key === key && c.idempotencyKey === idempotencyKey && createdAt < c.expiresAt);
      if (existing) {
        if (existing.waitKind !== waitKind || existing.targetDigest !== targetDigest ||
            existing.expiresAt - existing.createdAt !== ttlMs || !isDeepStrictEqual(existing.payload, saved))
          throw new Error('CHECKPOINT_CONFLICT · 挂起幂等键已绑定其他内容');
        return { result: existing };
      }
      const checkpoint = { token: randomBytes(32).toString('base64url'), key, waitKind, targetDigest,
        payload: saved, idempotencyKey, createdAt, expiresAt, status: 'pending' };
      rows.push(checkpoint);
      return { result: checkpoint, checkpoints: rows };
    });
  }

  // Only duplicate:false may advance the workflow. Publish the receipt before returning it.
  resume(token, { response = null, idempotencyKey = null, now } = {}) {
    if (!optionalKey(idempotencyKey)) throw new TypeError('唤醒幂等键无效');
    return this.#update(rows => {
      const at = now === undefined ? this.now() : now;
      const checkpoint = active(rows, token, at);
      const duplicate = checkpoint.status === 'resumed';
      if (duplicate) {
        if (!idempotencyKey || checkpoint.resumeKey !== idempotencyKey)
          throw new Error('CHECKPOINT_RESUMED · 检查点已唤醒');
      } else {
        Object.assign(checkpoint, { status: 'resumed', resumedAt: at, resumeKey: idempotencyKey, response: snapshot(response) });
      }
      return { result: { checkpoint, response: checkpoint.response, duplicate }, checkpoints: duplicate ? null : rows };
    });
  }

  cancel(token, reason = '') {
    if (typeof reason !== 'string') throw new TypeError('取消原因须为文字');
    return this.#update(rows => {
      const at = this.now();
      const checkpoint = active(rows, token, at);
      if (checkpoint.status === 'resumed') throw new Error('CHECKPOINT_RESUMED · 检查点已唤醒');
      Object.assign(checkpoint, { status: 'cancelled', cancelledAt: at, reason });
      return { result: checkpoint, checkpoints: rows };
    });
  }

  listPending({ key, waitKind, targetDigest, now = this.now() } = {}) {
    if (!timestamp(now)) throw new TypeError('检查点时间无效');
    return this.#read().filter(c => c.status === 'pending' && now < c.expiresAt &&
      (key === undefined || key === c.key) && (waitKind === undefined || waitKind === c.waitKind) &&
      (targetDigest === undefined || targetDigest === c.targetDigest));
  }

  pruneExpired(now = this.now()) {
    if (!timestamp(now)) throw new TypeError('检查点时间无效');
    return this.#update(rows => {
      const keep = rows.filter(c => c.expiresAt > now);
      const count = rows.length - keep.length;
      return { result: count, checkpoints: count ? keep : null };
    });
  }
}

module.exports = { CheckpointStore };

'use strict';
const { createHash } = require('node:crypto');
const { blockingKinds } = require('../redaction');

// 领域事件沿用 board:changed、floors:changed、research:changed、coordinator:changed、
// work:event 等名字。type 只能是事件名，不能把任意文本或路径当频道。
const TYPE = /^[a-zA-Z][\w:.-]*$/;
const SECRET = /(?:^(?:key|auth|pwd)$|password|passwd|secret|token$|authorization|cookie|credential|(?:api|private|access)[_-]?key)/i;
const PRIVATE_TEXT = /(?:^|[\s"'(=：:])(?:\/(?!\/)|[a-z]:[\\/]|\\\\|file:\/)|^\/\/|\bbearer\s+|(?:token|password|secret|api[_-]?key)\s*[:=]/i;
const HIDDEN = '[redacted]';

function safeText(value) {
  if (typeof value !== 'string') return value;
  return PRIVATE_TEXT.test(value) || blockingKinds(value).length ? HIDDEN : value;
}

// 绝对路径只保留可关联的项目标识。浅脱敏不能替代发布者对嵌套业务数据的筛选。
function folderId(folder) {
  if (typeof folder !== 'string') return null;
  return safeText(folder) === HIDDEN ? 'project-' + createHash('sha256').update(folder).digest('hex').slice(0, 16) : folder;
}

// 发布者和监听器都不能改写回放内容，包括嵌套的数组和记录。
function freezeSnapshot(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeSnapshot(child);
  }
  return value;
}

function clean(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new TypeError('payload 必须是对象');
  const entries = Object.entries(payload).map(([key, value]) => {
    if (SECRET.test(key)) return [key, HIDDEN];
    if (key === 'folder') return [key, folderId(value)];
    return [key, safeText(value)];
  });
  return freezeSnapshot(structuredClone(Object.fromEntries(entries)));
}

function createEventBus({ capacity = 200, onError = () => {} } = {}) {
  if (!Number.isSafeInteger(capacity) || capacity < 1) throw new RangeError('capacity 必须是正整数');
  if (typeof onError !== 'function') throw new TypeError('onError 必须是函数');
  const listeners = new Set();
  const history = new Array(capacity);
  const pending = [];
  let seq = 0;

  function subscribe(pattern, handler, once) {
    if (typeof pattern !== 'string' || (pattern !== '*' && !TYPE.test(pattern))) throw new TypeError('无效的事件名');
    if (typeof handler !== 'function') throw new TypeError('handler 必须是函数');
    const listener = { pattern, handler, once };
    listeners.add(listener);
    return function unsubscribe() { return listeners.delete(listener); };
  }

  async function notify({ handler }, event) {
    try { await handler(event); }
    catch (error) {
      try { await onError(error, event); } catch { /* 错误上报也不能中断派发 */ }
    }
  }

  function emit(type, payload = {}, meta = {}) {
    if (typeof type !== 'string' || !TYPE.test(type)) throw new TypeError('无效的事件名');
    const data = clean(payload);
    const folder = folderId(meta.folder ?? data.folder);
    const id = meta.requestId ?? meta.request ?? data.requestId ?? data.request;
    const requestId = typeof id === 'string' ? safeText(id) : null;
    const event = Object.freeze({ seq: ++seq, type, folder, requestId, payload: data, at: Date.now() });
    history[(seq - 1) % capacity] = event;

    // 监听器再次 emit 时，先让所有订阅者收完上一条。异步处理器只保证调用顺序。
    pending.push(event);
    if (pending.length === 1) {
      for (const current of pending) {
        for (const listener of [...listeners]) {
          if (listener.pattern !== '*' && listener.pattern !== current.type) continue;
          if (listener.once) listeners.delete(listener);
          void notify(listener, current);
        }
      }
      pending.length = 0;
    }
    return event;
  }

  // 先按谓词筛选再取最后 limit 条，按 seq 从小到大返回。
  function recent(limit = capacity, filter = () => true) {
    if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('limit 必须是非负整数');
    const result = [];
    const oldest = Math.max(1, seq - capacity + 1);
    for (let n = seq; n >= oldest && result.length < limit; n--) {
      const event = history[(n - 1) % capacity];
      if (filter(event)) result.push(event);
    }
    return result.reverse();
  }

  return {
    emit, recent,
    on: (pattern, handler) => subscribe(pattern, handler, false),
    once: (pattern, handler) => subscribe(pattern, handler, true),
  };
}

// 白名单取快照，默认不推送。渲染进程保持原有的 send(channel, payload) 接口。
function bridgeToIpc(bus, send, allowedTypes = []) {
  if (typeof send !== 'function') throw new TypeError('send 必须是函数');
  if (!Array.isArray(allowedTypes) && !(allowedTypes instanceof Set)) throw new TypeError('allowedTypes 必须是数组或 Set');
  const allowed = new Set(allowedTypes);
  return bus.on('*', event => {
    if (allowed.has(event.type)) return send(event.type, event.payload);
  });
}

module.exports = { createEventBus, bridgeToIpc };

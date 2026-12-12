// Pure projection of the one room timeline. Shared IDs/order are never rebuilt
// from floor conversations; tickets/joints resolve their live business state.
(function (root) {
  'use strict';
  const LIMIT = 4000;
  const REFRESH_BATCH = 200;
  function merge(older, current) {
    const map = new Map();
    for (const list of [older, current]) for (const m of Array.isArray(list) ? list.slice(-LIMIT) : []) {
      if (m && typeof m.id === 'string' && /^[A-Za-z0-9][A-Za-z0-9:_-]{0,119}$/.test(m.id) && typeof m.text === 'string') map.set(m.id, m);
    }
    return [...map.values()].sort((a, b) => (Number.isFinite(a.at) ? a.at : 0) - (Number.isFinite(b.at) ? b.at : 0)
      || (Number.isSafeInteger(a.seq) ? a.seq : 0) - (Number.isSafeInteger(b.seq) ? b.seq : 0) || a.id.localeCompare(b.id)).slice(0, LIMIT);
  }
  function floorEntry(m, floors) {
    if (!m || typeof m.to !== 'string' || !m.to.startsWith('floor:')) return null;
    const id = m.to.slice(6);
    const f = (Array.isArray(floors) ? floors : []).find(f => f.id === id) || { id, name: '已移除的层', template: 'build' };
    const base = { at: m.at, seq: m.seq, key: m.id, floor: f };
    if (m.kind === 'ticket') {
      const t = (Array.isArray(f.tickets) ? f.tickets : []).find(t => t.id === m.ticketId);
      if (t) return { ...base, ...(t.needsUser ? { ticket: t } : { handoff: t }) };
    }
    if (m.kind === 'joint') {
      const j = f.joint?.id === m.jointId ? f.joint : null;
      if (j?.status === 'asked') return { ...base, joint: j };
      return { ...base, said: { ...m, role: 'floor', text: m.text + (j ? '（' + ({ running: '正在进行', done: '已完成', declined: '已取消', stopped: '已停止' }[j.status] || '准备中') + '）' : '（方案已归档）') } };
    }
    return { ...base, said: { ...m, role: m.from === 'user' ? 'user' : 'floor' } };
  }
  // Refresh only IDs already on screen: at most twenty bounded reads, without
  // changing the earlier-page cursor or fetching an unbounded history range.
  async function refresh(rows, read, valid = () => true) {
    const saved = merge([], rows), ids = saved.map(m => m.id), fresh = [];
    for (let n = 0; n < ids.length; n += REFRESH_BATCH) {
      if (!valid()) return null;
      const batch = ids.slice(n, n + REFRESH_BATCH), wanted = new Set(batch);
      const page = await read({ limit: REFRESH_BATCH, filter: { ids: batch } });
      if (!valid()) return null;
      fresh.push(...merge([], page?.entries).filter(m => wanted.has(m.id)));
    }
    return merge(saved, fresh);
  }
  const api = { LIMIT, REFRESH_BATCH, merge, floorEntry, refresh };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RoomRecords = api;
})(typeof window !== 'undefined' ? window : globalThis);

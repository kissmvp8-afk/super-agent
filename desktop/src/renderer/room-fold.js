// 聊天室主线瘦身（2026-12-16，用户：「去看看别人是怎么做聊天室的」，参考 t3code 的活动记录折叠和「禅模式」）。
// 主线只留人要看的：你说的话、总管的话、等你定的卡片、研究汇报卡，和每一层一段话里的最后一句（它的结论）。
// 同一层连着说的过程话、幕后来往折成一行「2F 研究层 · 12 分钟 · 4 句 · 幕后 1 段」，点开再看。
// 层间递单和层与层互问各占安静的一行，不折（2027-01-02 用户：「在默认精简模式下也直接可见」）。
// 三档：all 全部照旧；brief 精简（默认）；result 只看结果（折起来的那一行、递单和互问也不显示）。纯函数，页面和测试共用。
(function (root) {
  'use strict';
  const MODES = ['all', 'brief', 'result'];
  const LABELS = { all: '全部', brief: '精简', result: '只看结果' };
  // what stays on the main line whatever the mode
  const kept = e => !e || !e.floor || e.coord || e.ticket || e.joint || between(e) || (e.said && (e.said.role === 'user' || e.said.report || e.said.halt || e.said.landed));
  const isSaid = e => Boolean(e.said && e.said.role !== 'user');
  // what passes between floors: a 递单, or one floor asking another (2026-12-26 用户「聊天里也留一行吧」)
  const between = e => Boolean(e?.handoff || e?.backstage?.kind === 'ask');
  // entries: the room in order, as app.js builds it ({ coord } | { floor, said|handoff|backstage|ticket|joint }).
  // Returns the same entries, with folded runs replaced by { fold: { key, floor, entries, from, to, said, backstage, handoffs } }.
  function fold(entries, mode = 'brief') {
    const all = Array.isArray(entries) ? entries : [], list = mode === 'result' ? all.filter(e => !between(e)) : all;
    if (mode === 'all' || !MODES.includes(mode)) return list.slice();
    const out = [];
    let stretch = [];   // the quiet stretch between two things that stay; grouped per floor, in the order each floor first spoke
    const flush = () => {
      const byFloor = new Map();
      for (const e of stretch) { if (!byFloor.has(e.floor.id)) byFloor.set(e.floor.id, []); byFloor.get(e.floor.id).push(e); }
      for (const run of byFloor.values()) {
        const lastSaid = isSaid(run[run.length - 1]) ? run[run.length - 1] : null;
        const hidden = lastSaid ? run.slice(0, -1) : run;
        if (hidden.length > 1) out.push(summary(hidden));
        else if (hidden.length === 1) out.push(hidden[0]);   // one line alone is already one line: nothing to fold
        if (lastSaid) out.push(lastSaid);
      }
      stretch = [];
    };
    for (const e of list) {
      if (kept(e)) { flush(); out.push(e); continue; }
      stretch.push(e);
    }
    flush();
    return mode === 'result' ? out.filter(x => !x.fold) : out;
  }
  function summary(entries) {
    const at = entries.map(e => e.at).filter(Number.isFinite);
    return { fold: {
      key: 'fold:' + entries[0].key, floor: entries[0].floor, entries,
      from: at.length ? Math.min(...at) : 0, to: at.length ? Math.max(...at) : 0,
      said: entries.filter(isSaid).length, backstage: entries.filter(e => e.backstage).length, handoffs: entries.filter(e => e.handoff).length,
    } };
  }
  // 「干了 12 分钟 · 4 句 · 幕后 1 段 · 递单 1 张」
  function words(f) {
    const span = Math.round(Math.max(0, (f.to || 0) - (f.from || 0)) / 60e3);
    const parts = [];
    if (span >= 1) parts.push(span >= 60 ? '干了 ' + Math.floor(span / 60) + ' 小时' + (span % 60 ? ' ' + (span % 60) + ' 分' : '') : '干了 ' + span + ' 分钟');
    if (f.said) parts.push(f.said + ' 句');
    if (f.backstage) parts.push('幕后 ' + f.backstage + ' 段');
    if (f.handoffs) parts.push('递单 ' + f.handoffs + ' 张');
    return parts.join(' · ');
  }
  const api = { MODES, LABELS, fold, words };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.RoomFold = api;
})(typeof window !== 'undefined' ? window : globalThis);

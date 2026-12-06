'use strict';
// 插话（2026-12-05，用户）：小区总管、项目总管还在想上一句时，用户接着说的话不能被吞掉。
// 像 Claude Code 那样：后来的话先排队、马上显示在对话里（标「等总管说完」），上一句答完就按顺序接着问，一句也不丢。
// 只管顺序和排队，不碰界面：app.js 给一个 run(item) 去真正发出去，每次排队变了调 onChange 重画。
(function () {
  function make(run, onChange = () => {}) {
    const waiting = [];
    let current = null;
    let seq = 0;
    const prefix = 'q' + crypto.randomUUID() + ':';   // a queued sentence keeps its identity when it starts, also after reload
    async function pump() {
      if (current || !waiting.length) return;
      current = waiting.shift();
      onChange();
      try { await run(current.item, current.id); }
      catch { /* run 自己把错误说给用户；这里只保证队伍继续往下走 */ }
      current = null;
      onChange();
      pump();
    }
    return {
      // 排进去；没有在想的就立刻发
      push(item) {
        const entry = { id: prefix + (++seq), item };
        waiting.push(entry);
        if (current) onChange();
        pump();
        return entry.id;
      },
      // 还没发出去的那几句可以撤回
      drop(id) {
        const i = waiting.findIndex(e => e.id === id);
        if (i < 0) return null;
        const [e] = waiting.splice(i, 1);
        onChange();
        return e.item;
      },
      busy: () => Boolean(current),
      current: () => (current ? current.item : null),
      currentEntry: () => (current ? { id: current.id, item: current.item } : null),
      waiting: () => waiting.map(e => ({ id: e.id, item: e.item })),
    };
  }

  const api = { make };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.TalkQueue = api;
})();

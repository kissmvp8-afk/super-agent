'use strict';
// 停住了说一声（2026-12-24 用户：「软件并没有及时给我这个反馈」）：聊天里一行，左边一小段线，右边一句话加一行小字。
// 同一件事只有这一行：断开 → 光点在试 → 接上打勾，原地变，不再往下加新的。什么时候写、写哪一层由主进程 halt-notes.js 管，这里只有字和图。
//
//   HaltLine.words(h) -> { say, foot }     主进程也用它写消息的文字版
//   HaltLine.node(id, h) -> <div>          同一个 id 的样子变了，从上次的样子过渡过来
//   h: { state, step, why, who?, quote?, to?, n?, at?, mending? }
//     state: handed 那家 AI 自己停下了，换人 / retry 等着再试 / again 正在再做 / needs 要你点一下 / on 接上了 / stopped 你叫停了 / past 软件重开过
(root => {
  const STATES = ['handed', 'retry', 'again', 'needs', 'on', 'stopped', 'past'];
  const clock = at => { const d = new Date(at); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };
  const t = (v, n) => { const a = Array.from(String(v ?? '').replace(/\s+/g, ' ').trim()); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };

  function words(h = {}) {
    const step = h.step ? '「' + t(h.step, 24) + '」' : '这一步', why = t(h.why, 80).replace(/[。；;，,]+$/, '');
    const reason = h.quote ? t(h.who, 20) + ' 自己停下了，说「' + t(h.quote, 40) + '」' : why;
    const stopped = step + (h.state === 'handed' || h.quote ? '停住了' : '没做成') + (reason ? '：' + reason : '');
    const times = h.n > 1 ? '第 ' + h.n + ' 次，' : '';
    const foot = {
      handed: times + (h.to ? '已换 ' + t(h.to, 20) + ' 接着做，不用你动手' : '正在换别的 AI 接手，不用你动手'),
      retry: times + (h.mending ? 'AI 在找原因，修好就接着做，不用你动手' : (h.at ? clock(h.at) + ' ' : '过一会儿') + '自动再试，不用你动手'),
      again: times + '正在再做一遍，不用你动手',
      needs: '软件自己没修好，要你在卡片上点一下',
      stopped: '已按你说的停下，说「继续」就接着做',
      past: '软件重开过，之后的进度看白板',
    };
    if (h.state === 'on') return { say: step + '接上了' + (h.to ? '，' + t(h.to, 20) + ' 在接着做' : ''), foot: reason ? '刚才' + (h.quote ? '' : '没做成：') + reason : '' };
    return { say: stopped, foot: foot[h.state] || '' };
  }
  const text = h => { const w = words(h); return w.say + '。' + (w.foot ? w.foot + '。' : ''); };

  const api = { words, text, STATES };
  if (typeof document === 'undefined') { module.exports = api; return; }

  const NS = 'http://www.w3.org/2000/svg';
  const s = (tag, attrs) => { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; };
  const el = (tag, cls, words) => { const e = document.createElement(tag); if (cls) e.className = cls; if (words != null) e.textContent = words; return e; };
  const shown = new Map();   // id -> the state it was last drawn in

  function figure() {
    const svg = s('svg', { class: 'halt-fig', viewBox: '0 0 76 24', 'aria-hidden': 'true' });
    svg.append(s('circle', { class: 'halt-end', cx: 7, cy: 12, r: 4 }), s('path', { class: 'halt-wire', d: 'M13 12H27' }), s('path', { class: 'halt-gap', d: 'M27 12H61', pathLength: 100 }),
      s('path', { class: 'halt-wire halt-off', d: 'M49 12H61' }), s('path', { class: 'halt-cut', d: 'M34 8l8 8M42 8l-8 8' }), s('circle', { class: 'halt-far', cx: 67, cy: 12, r: 5 }),
      s('path', { class: 'halt-tick', d: 'M64.5 12l2 2 3.5-4', pathLength: 100 }), s('circle', { class: 'halt-dot', cx: 13, cy: 12, r: 2.6 }));
    return svg;
  }
  function node(id, h) {
    const state = STATES.includes(h?.state) ? h.state : 'past', was = shown.get(id), w = words({ ...h, state });
    const box = el('div', 'halt-line'), said = el('div', 'halt-words');
    said.append(el('span', 'halt-say', w.say), ...(w.foot ? [el('span', 'halt-foot', w.foot)] : []));
    box.append(figure(), said);
    box.dataset.state = was || state;
    if (was && was !== state) {   // the page draws the room anew each time: start from how it stood, then let it change
      box.classList.add('is-turning');
      requestAnimationFrame(() => requestAnimationFrame(() => { box.dataset.state = state; }));
    }
    shown.set(id, state);
    if (shown.size > 200) shown.delete(shown.keys().next().value);
    return box;
  }
  root.HaltLine = { ...api, node };
})(typeof window === 'undefined' ? globalThis : window);

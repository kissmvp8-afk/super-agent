'use strict';
// 对话气泡：短距离发出、轻轻停稳。文字先显现，位移稍后结束；历史消息一起让位。
//
// 用法（每处对话列表重画时各调一次）：
//   const before = TalkIn.snap(list);          // 重画前：记下每个气泡（带 data-id 的直接子元素）在屏幕上的位置
//   ... replaceChildren(...)、滚到底 ...
//   TalkIn.play(list, before, scope);          // 重画后：老气泡从原位置滑到新位置，新气泡展开
// scope 是这段对话是谁的（如 'home'、'hub:<文件夹>'）：同一个 scope 第一次画出来的都是老话（刚打开、切项目），一句也不动；
// 之后才出现的 id 才算新的一句。重画时把原动画转交给新节点，保留进度，不重放、不突然变亮。
// 只用 Web Animations（不是 CSS 动画），settle.js 不会把它当成重画的入场去提前结束；系统要求「减少动态效果」时全部不动。
(function () {
  const seenByScope = new Map();   // scope -> Set(id)
  const active = new Set();
  const EASE = 'cubic-bezier(.22, .8, .24, 1)';
  const owned = a => a.id === 'talk-in' || a.id === 'talk-shift';
  const live = a => a.playState !== 'finished' && a.playState !== 'idle';

  // 哪些 id 是新的一句：这个 scope 第一次见 → 全是老话；之后没见过的才是新的（纯函数，单测用）
  function freshIds(scope, ids) {
    let seen = seenByScope.get(scope);
    const first = !seen;
    if (!seen) seenByScope.set(scope, seen = new Set());
    const fresh = [];
    for (const id of ids) {
      if (!id) continue;
      if (!seen.has(id) && !first) fresh.push(id);
      seen.add(id);
    }
    return fresh;
  }

  const calm = () => typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const bubbles = list => (list ? [...list.children].filter(n => n.dataset && n.dataset.id) : []);
  // 每个直接子元素的名字：气泡用 data-id；分界线这类没有 id 的用它的样子和字（同一时间的线不会有两条）
  const keyOf = n => (n.dataset && n.dataset.id) || '~' + n.className + '|' + n.textContent;
  const lists = x => (Array.isArray(x) ? x : [x]).filter(Boolean);
  const children = x => [...new Set(lists(x).flatMap(l => [...l.children]))];

  // 重画前记下位置；可以一次记几张列表（同一个滚动区里上下挨着的，比如需求列表和项目总管的对话）
  function snap(list) {
    const at = new Map();
    for (const n of children(list)) at.set(keyOf(n), {
      top: n.getBoundingClientRect().top,
      animations: n.getAnimations().filter(a => owned(a) && live(a)),
    });
    return at;
  }

  function animate(n, frames, options) {
    const a = n.animate(frames, options);
    active.add(a);
    const release = () => active.delete(a);
    a.addEventListener('finish', release, { once: true });
    a.addEventListener('cancel', release, { once: true });
  }
  function stop() { for (const a of active) a.cancel(); active.clear(); }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => { if (document.hidden) stop(); });
    window.matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', e => { if (e.matches) stop(); });
    window.addEventListener('pagehide', stop);
  }

  // 气泡的小尾巴在哪个角：你说的在右边，其余在左边
  const mine = n => n.classList.contains('me') || n.classList.contains('user') || n.classList.contains('message');

  // list 里没见过的 id 是新的一句；also（同一滚动区里的别的列表）里的只跟着滑，不算新话
  function play(list, before, scope, also = [], viewport = list) {
    const all = new Set(bubbles(list));
    const fresh = new Set(freshIds(scope, [...all].map(n => n.dataset.id)));
    const nodes = children([list, ...lists(also)]);
    if (calm() || document.hidden || !list?.isConnected || list.closest('[hidden]') || !Element.prototype.animate) {
      for (const old of before?.values() || []) for (const a of old.animations) a.cancel();
      for (const n of nodes) for (const a of n.getAnimations()) if (owned(a)) a.cancel();
      return [...fresh];
    }
    // Transfer first, measure the whole list once, then animate. No per-bubble read/write layout loop.
    const retained = new Set();
    for (const n of nodes) for (const a of before?.get(keyOf(n))?.animations || []) {
      if (!live(a)) continue;
      a.effect.target = n;
      retained.add(a);
    }
    for (const old of before?.values() || []) for (const a of old.animations) if (!retained.has(a)) a.cancel();
    const clip = viewport.getBoundingClientRect();
    const top = Math.max(0, clip.top), bottom = Math.min(window.innerHeight, clip.bottom);
    const measured = nodes.map(n => {
      const r = n.getBoundingClientRect(), old = before?.get(keyOf(n));
      const style = getComputedStyle(n);
      return { n, r, animations: n.getAnimations().filter(owned), dy: old ? old.top - r.top : 0,
        y: parseFloat(style.translate.split(' ')[1]) || 0, opacity: Number(style.opacity) };
    });
    let incoming = 0;
    for (const { n, r, animations, dy, y, opacity } of measured) {
      // A hidden/offscreen reply is still recorded as seen; coming back must not replay a backlog.
      if (!r.height || bottom <= top || r.bottom + Math.max(dy, 0) < top || r.top + Math.min(dy, 0) > bottom) {
        for (const a of animations) a.cancel();
        continue;
      }
      if (fresh.has(n.dataset.id) && all.has(n)) {
        const sent = mine(n), delay = sent ? 0 : Math.min(incoming++ * 30, 60);
        const origin = sent ? '100% 100%' : '0 100%';
        animate(n, [
          { transform: sent ? 'translateY(28px) scale(.985)' : 'translateY(12px)', transformOrigin: origin },
          { transform: 'none', transformOrigin: origin },
        ], { duration: sent ? 360 : 280, delay, easing: EASE, fill: 'backwards', id: 'talk-in' });
        // Keep queued bubbles' subdued opacity. Long replies don't shrink the text while it is being read.
        animate(n, [{ opacity: 0 }, { opacity }], { duration: 130, delay, easing: 'ease-out', fill: 'backwards', id: 'talk-in' });
      } else if (Math.abs(dy) > .5) {
        for (const a of animations) if (a.id === 'talk-shift') a.cancel();
        // Separate translate from the entrance transform: a reply arriving mid-send can't interrupt the send.
        animate(n, [{ translate: '0 ' + (y + dy) + 'px' }, { translate: '0 0' }],
          { duration: 320, easing: EASE, id: 'talk-shift' });
      }
    }
    return [...fresh];
  }

  // 列表换了人（比如关掉再开）时可以忘掉，下次当第一次
  function forget(scope) { seenByScope.delete(scope); }

  const api = { snap, play, freshIds, forget };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.TalkIn = api;
})();

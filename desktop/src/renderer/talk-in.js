'use strict';
// 对话气泡展开（2026-12-05）：和小区总管、项目总管、某一层说话时，新的一句不再「蹦」出来，而是像 WhatsApp 发消息那样：
// 上面的话一起往上让出位置，新气泡从它的小尾巴那个角（你的话在右下、总管的话在左下）轻轻放大、淡入。
//
// 用法（每处对话列表重画时各调一次）：
//   const before = TalkIn.snap(list);          // 重画前：记下每个气泡（带 data-id 的直接子元素）在屏幕上的位置
//   ... replaceChildren(...)、滚到底 ...
//   TalkIn.play(list, before, scope);          // 重画后：老气泡从原位置滑到新位置，新气泡展开
// scope 是这段对话是谁的（如 'home'、'hub:<文件夹>'）：同一个 scope 第一次画出来的都是老话（刚打开、切项目），一句也不动；
// 之后才出现的 id 才算新的一句。重画（settle.js 也管的那种）不是新的一句，不重放。
// 只用 Web Animations（不是 CSS 动画），settle.js 不会把它当成重画的入场去提前结束；系统要求「减少动态效果」时全部不动。
(function () {
  const seenByScope = new Map();   // scope -> Set(id)
  const SPEED = 320;               // ms，和 --motion-slow 差不多；气泡比整页的变化轻一点
  const EASE = 'cubic-bezier(.16, 1, .3, 1)';   // --ease-out：来得快、落得稳，不弹
  const STAGGER = 110;             // 同时来了几句（你的话和回答一起到）：一句接一句，不一起冒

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

  // 重画前记下位置；可以一次记几张列表（同一个滚动区里上下挨着的，比如需求列表和项目总管的对话）
  function snap(list) {
    const at = new Map();
    for (const l of lists(list)) for (const n of l.children) at.set(keyOf(n), n.getBoundingClientRect().top);
    return at;
  }

  // 气泡的小尾巴在哪个角：你说的在右边，其余在左边
  const mine = n => n.classList.contains('me') || n.classList.contains('user') || n.classList.contains('message');

  // list 里没见过的 id 是新的一句；also（同一滚动区里的别的列表）里的只跟着滑，不算新话
  function play(list, before, scope, also = []) {
    const all = bubbles(list);
    const fresh = new Set(freshIds(scope, all.map(n => n.dataset.id)));
    if (calm() || !list || !list.isConnected || typeof Element === 'undefined' || !Element.prototype.animate) return [...fresh];
    const view = window.innerHeight || 0;
    // 老气泡（连同分界线）：从原来的位置滑到现在的位置（滚到底时整串话一起往上让）
    let shift = 0;
    for (const n of lists([list, ...lists(also)]).flatMap(l => [...l.children])) {
      const key = keyOf(n);
      if (fresh.has(key) || !before || !before.has(key)) continue;
      const r = n.getBoundingClientRect();
      const dy = before.get(key) - r.top;
      if (Math.abs(dy) < 1 || r.bottom + Math.max(dy, 0) < 0 || r.top + Math.min(dy, 0) > view) continue;   // 看不见的不动
      shift = dy;
      for (const a of n.getAnimations()) if (a.id === 'talk-in') a.cancel();
      n.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: SPEED, easing: EASE, id: 'talk-in' });
    }
    // 新气泡：跟着整串话一起上来，同时从小尾巴那个角展开
    let i = 0;
    for (const n of all) {
      if (!fresh.has(n.dataset.id)) continue;
      const rise = Math.max(8, Math.min(shift > 0 ? shift : 14, 60));
      n.animate([
        { opacity: 0, transform: 'translateY(' + rise + 'px) scale(.9)', transformOrigin: mine(n) ? '100% 100%' : '0 100%' },
        { opacity: 1, transform: 'none', transformOrigin: mine(n) ? '100% 100%' : '0 100%' },
      ], { duration: SPEED, delay: i * STAGGER, easing: EASE, fill: 'backwards', id: 'talk-in' });
      i += 1;
    }
    return [...fresh];
  }

  // 列表换了人（比如关掉再开）时可以忘掉，下次当第一次
  function forget(scope) { seenByScope.delete(scope); }

  const api = { snap, play, freshIds, forget };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.TalkIn = api;
})();

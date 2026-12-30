'use strict';
// Blocks that stand one under another (the parts of a settings page, the cards of a task): when one of them grows, shrinks, comes or goes, the
// ones after it glide to their new places and the one that grew opens downwards with them. Nobody has to say so: each such column is watched, the
// page is laid out at once, and before that is painted what moved starts from where it was (motion.js, the same spring as everything else).
// Left alone: a change of width (the window), what already changes its height by an animation of its own
// (a fold, Motion.size), and steps too small to be seen as a jump (text coming in line by line).
(function () {
  const COLUMNS = ['.cr-page, .cr-col, .cr-sec, .cr-line, .cost-part, .servers-body, .permits-body',        // 设置
    '.leaf-page, .rs-ask, .rr, .rr-panel, .machine-form, .rs-rounds, .rs-round, .rs-round-body, .rc-more, .rs-plan, .doc-revise',   // 研究和论文
    '.eo-body, .eo-list, .eo-card-body, .fl-intake, .fl-intake-group',                                   // 专家公寓、立项
    '.ap-body, .ap-rows, .ap-more, .wbd, .wp-side',                                                     // 右侧的工作流和成果
    '.projects-list, .recents-list'].join(', ');
  const SMALL = 14;
  const on = new Map();   // column → what stood where when it was last painted

  const kids = box => [...box.children].filter(n => n.offsetParent && !n.classList.contains('is-leaving') && n.offsetHeight);
  function now(box) {
    const own = kids(box)[0]?.offsetParent === box || !box.offsetParent, base = own ? 0 : box.offsetTop, side = own ? 0 : box.offsetLeft, seen = new Map(), at = new Map();
    for (const n of kids(box)) {
      let key = n.id || n.dataset.id || n.dataset.key || n.localName + '.' + (n.classList[0] || '');
      const same = seen.get(key) || 0;
      seen.set(key, same + 1);
      if (same) key += '#' + same;
      at.set(key, { n, top: n.offsetTop - base, h: n.offsetHeight, x: n.offsetLeft - side });
    }
    return { at, wide: box.offsetWidth, tall: 0 };
  }
  // The page may also be scrolled by the change itself (it got shorter than where it was scrolled to, or the browser keeps in place what is being
  // read). The outermost column in a scrolled box counts that in; the ones inside it are carried along.
  const scrollerOf = box => { for (let n = box; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowY)) return n; return null; };
  const outermost = (box, scroller) => { const up = box === scroller ? null : box.parentElement?.closest(COLUMNS); return !up || !scroller?.contains(up); };
  // its height is on its way already
  const growing = n => n.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect && (/height|size|grid-template|margin|padding/.test(a.transitionProperty || '') || (a.id === 'spring' && a.effect.getKeyframes()[0]?.height)));

  // A page drawn anew holds new columns: each goes on from the one that stood in its place, taken out in the same turn
  const nameOf = box => { let s = ''; for (let n = box; n && !n.id; n = n.parentElement) s += '/' + (n.dataset.id || n.dataset.key || n.dataset.page || n.classList[0] || n.localName); return (box.closest('[id]')?.id || '') + s; };
  const lately = new Map();
  function forget(box, it) {
    it.sizes.disconnect(); it.kids.disconnect(); on.delete(box);
    if (it.was) { lately.set(it.name, it.was); requestAnimationFrame(() => requestAnimationFrame(() => lately.delete(it.name))); }
  }
  function look(box) {
    const it = on.get(box);
    if (!it) return;
    if (!box.isConnected) { forget(box, it); return; }
    const was = it.was, is = now(box);
    it.was = is;
    it.scroller ??= scrollerOf(box);
    is.scroll = it.scroller?.scrollTop || 0;
    is.tall = it.scroller?.scrollHeight;
    for (const { n } of is.at.values()) if (!it.known.has(n)) { it.known.add(n); it.sizes.observe(n); }
    if (!was || !was.at.size || !is.at.size || was.wide !== is.wide || window.Motion.calm()) return;
    const left = it.way?.moving ? it.way.now().at.d / it.far : 0;   // still on the way from the last time: it goes on from where it is seen
    const slid = outermost(box, it.scroller) ? is.scroll - was.scroll : 0;
    if (Math.abs(slid) > innerHeight / 2) return;   // sent to another place on purpose
    const move = [], fresh = [];
    let far = 0;
    for (const [key, b] of is.at) {
      const a = was.at.get(key);
      if (!a) { fresh.push([key, b]); continue; }
      if (a.x !== b.x) continue;
      const dy = a.top - b.top + slid + (it.off.get(key)?.dy || 0) * left, dh = Math.max(0, b.h - a.h + (it.off.get(key)?.dh || 0) * left);
      if (Math.abs(b.h - a.h) > 1 && growing(b.n)) return;
      if (Math.abs(dy) < 1 && dh < 1) continue;
      far = Math.max(far, Math.abs(dy), dh);
      move.push([key, b.n, dy, dh]);
    }
    if (far < SMALL || far > innerHeight * 2) return;
    for (const [key, b] of fresh) { far = Math.max(far, b.h); move.push([key, b.n, 0, b.h]); }   // what is new opens downwards too
    if (move.some(([, n]) => n.getAnimations().some(a => a.id === 'spring' && a !== it.way && !it.mine.has(n)))) return;   // somebody moves them already
    const way = window.Motion.spring('move', v => {
      const k = v.d / far, out = [];
      for (const [, n, dy, dh] of move) {
        const f = {};
        if (dy) f.transform = 'translateY(' + dy * k + 'px)';
        if (dh) f.clipPath = 'inset(-60px -60px ' + (dh * k - 60 * (1 - k)) + 'px -60px)';
        out.push([n, f]);
      }
      return out;
    });
    it.way?.stop();
    Object.assign(it, { way, far, off: new Map(move.map(([key, , dy, dh]) => [key, { dy, dh }])), mine: new WeakSet(move.map(m => m[1])) });
    way.to({ d: 0 }, { start: { d: far } });
    for (const [, { n }] of fresh) if (!n.getAnimations().some(a => a.id !== 'spring')) window.Motion.animate(n, [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', easing: 'out' });
  }

  function watch(box) {
    if (on.has(box)) return;
    let due = 0;
    const name = nameOf(box);
    for (const [old, it] of on) if (!old.isConnected) forget(old, it);
    const it = { name, was: lately.get(name) || null, off: new Map(), known: new WeakSet(), mine: new WeakSet(), way: null, far: 1,
      sizes: new ResizeObserver(() => look(box)),
      kids: new MutationObserver(() => { if (!due) due = requestAnimationFrame(() => { due = 0; look(box); }); }) };
    on.set(box, it);
    it.kids.observe(box, { childList: true });
    it.sizes.observe(box);
    for (const n of box.children) { it.known.add(n); it.sizes.observe(n); }
  }
  const find = root => { if (root.nodeType !== 1) return; if (root.matches(COLUMNS)) watch(root); for (const n of root.querySelectorAll(COLUMNS)) watch(n); };
  find(document.documentElement);
  new MutationObserver(list => { for (const m of list) for (const n of m.addedNodes) find(n); }).observe(document.documentElement, { subtree: true, childList: true });
  // scrolled by the person, or by a jump to a part: that is no change of the page. One that has just got shorter was scrolled by that, and is looked at in a moment
  document.addEventListener('scroll', e => { if (e.target.nodeType === 1) for (const it of on.values()) if (it.was && it.scroller === e.target && it.was.tall === e.target.scrollHeight) it.was.scroll = e.target.scrollTop; }, { capture: true, passive: true });
  window.Steady = { watching: () => on.size };
})();

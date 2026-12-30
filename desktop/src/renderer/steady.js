'use strict';
// Blocks that stand one under another (the parts of a settings page, the cards of a task): when one of them grows, shrinks, comes or goes, the
// ones after it glide to their new places and the one that grew opens downwards with them. Nobody has to say so: each such column is watched, the
// page is laid out at once, and before that is painted what moved starts from where it was (motion.js, the same spring as everything else).
// Left alone: a change of width (the window), a column that is itself scrolled or moved, what already changes its height by an animation of its own
// (a fold, Motion.size), and steps too small to be seen as a jump (text coming in line by line).
(function () {
  const COLUMNS = '.cr-page, .cr-col, .cr-sec, .cr-line, .cost-part, .servers-body, .permits-body';
  const SMALL = 14;
  const on = new Map();   // column → what stood where when it was last painted

  const kids = box => [...box.children].filter(n => n.offsetParent && !n.classList.contains('is-leaving') && n.offsetHeight);
  function now(box) {
    const base = box.children[0]?.offsetParent === box || !box.offsetParent ? 0 : box.offsetTop, seen = new Map(), at = new Map();
    for (const n of kids(box)) {
      let key = n.id || n.dataset.id || n.dataset.key || n.localName + '.' + (n.classList[0] || '');
      const same = seen.get(key) || 0;
      seen.set(key, same + 1);
      if (same) key += '#' + same;
      at.set(key, { n, top: n.offsetTop - base, h: n.offsetHeight, x: n.offsetLeft });
    }
    return { at, wide: box.offsetWidth, y: box.getBoundingClientRect().top };
  }
  // its height is on its way already
  const growing = n => n.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect && (/height|size|grid-template|margin|padding/.test(a.transitionProperty || '') || (a.id === 'spring' && a.effect.getKeyframes()[0]?.height)));

  function look(box) {
    const it = on.get(box);
    if (!it) return;
    if (!box.isConnected) { it.sizes.disconnect(); it.kids.disconnect(); on.delete(box); return; }
    const was = it.was, is = now(box);
    it.was = is;
    for (const { n } of is.at.values()) if (!it.known.has(n)) { it.known.add(n); it.sizes.observe(n); }
    if (!was || !was.at.size || !is.at.size || was.wide !== is.wide || Math.abs(was.y - is.y) > 1 || window.Motion.calm()) return;
    const left = it.way?.moving ? it.way.now().at.d / it.far : 0;   // still on the way from the last time: it goes on from where it is seen
    const move = [], open = [], fresh = [];
    let far = 0;
    for (const [key, b] of is.at) {
      const a = was.at.get(key);
      if (!a) { fresh.push([key, b]); continue; }
      if (a.x !== b.x) continue;
      const dy = a.top - b.top + (it.off.get(key)?.dy || 0) * left, dh = Math.max(0, b.h - a.h + (it.off.get(key)?.dh || 0) * left);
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
    const it = { was: null, off: new Map(), known: new WeakSet(), mine: new WeakSet(), way: null, far: 1,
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
  // a page scrolled in the meantime stands somewhere else: what it is compared with next time is where it stands then
  document.addEventListener('scroll', e => { if (e.target.nodeType === 1) for (const [box, it] of on) if (it.was && e.target.contains(box)) it.was.y = box.getBoundingClientRect().top; }, { capture: true, passive: true });
  window.Steady = { watching: () => on.size };
})();

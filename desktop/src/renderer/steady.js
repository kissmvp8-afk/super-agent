'use strict';
// Blocks that stand one under another (the parts of a settings page, the cards of a task): when one of them grows, shrinks, comes or goes, the
// ones after it glide to their new places and the one that grew opens downwards with them. Nobody has to say so: each such column is watched, the
// page is laid out at once, and before that is painted what moved starts from where it was (motion.js, the same spring as everything else).
// Left alone: a change of width (the window), what already changes its height by an animation of its own
// (a fold, Motion.size), and steps too small to be seen as a jump (text coming in line by line).
(function () {
  const COLUMNS = ['.cr-page, .cr-col, .cr-sec, .cr-line, .cost-part, .servers-body, .permits-body, #papers-settings, #papers-member-help',        // 设置
    '.rs, .rs-top, .rs-cmds, .rr-slot, .leaf-page, .rs-ask, .rr, .rr-panel, .machine-form, .rs-rounds, .rs-round, .rs-round-body, .rc-more, .rs-plan, .doc-revise, .doc-shell, .doc-sections, .doc-people',   // 研究和论文
    '.eo-body, .eo-list, .eo-card-body, .fl-intake, .fl-intake-group',                                   // 专家公寓、立项
    '.ap-body, .ap-rows, .ap-more, .wbd, .wp-side',                                                     // 右侧的工作流和成果
    '.projects-list, .recents-list',
    '#team-card, .office-wrap, #outline-body, #module-detail, #decisions, #work-team, #role-detail, #helper-list, #custom-role-form, #custom-roles-step, .dw-body',   // 任务页、帮手
    '.mem-inner, .mem-main, .mem-summary',                                                               // 记忆
    '.rn-sheet, .rn-box'].join(', ');                                                                    // 并行过程卡
  const ROWS = '.project-bar, .ref-strip', TALK = '.hub-stream, #chat-scroll';   // ROWS: one beside another, the same thing sideways. TALK: talk-in.js moves the bubbles when the room is drawn again; here only a card in it that opens or shuts
  const WATCHED = [COLUMNS, ROWS, TALK].join(', '), SMALL = 14, PASSAGE = 40;   // an answer being written grows by lines: left alone
  const STATE = /^(is-|has-|entering|changed|arriv|open$|on$|done$|fresh|busy|still|settled|folded)/;   // what a block is in at the moment, not which one it is
  const on = new Map();   // column → what stood where when it was last painted

  const kids = box => [...box.children].filter(n => n.offsetParent && !n.classList.contains('is-leaving') && n.offsetHeight);
  function now(box) {
    const own = kids(box)[0]?.offsetParent === box || !box.offsetParent, base = own ? 0 : box.offsetTop, side = own ? 0 : box.offsetLeft, seen = new Map(), at = new Map();
    for (const n of kids(box)) {
      let key = n.id || n.dataset.id || n.dataset.key || n.dataset.folder || n.dataset.entry || n.localName + '.' + [...n.classList].filter(c => !STATE.test(c)).slice(0, 2).join('.');
      const same = seen.get(key) || 0;
      seen.set(key, same + 1);
      if (same) key += '#' + same;
      at.set(key, { n, top: n.offsetTop - base, h: n.offsetHeight, x: n.offsetLeft - side, at: [n.offsetLeft, n.offsetTop, n.offsetWidth] });
    }
    return { at, wide: box.offsetWidth, tall: 0 };
  }
  // The page may also be scrolled by the change itself (it got shorter than where it was scrolled to, or the browser keeps in place what is being
  // read). The outermost column in a scrolled box counts that in; the ones inside it are carried along.
  const scrollerOf = box => { for (let n = box; n; n = n.parentElement) if (/auto|scroll/.test(getComputedStyle(n).overflowY)) return n; return null; };
  const outermost = (box, scroller) => { const up = box === scroller ? null : box.parentElement?.closest(COLUMNS + ', .hub-stream'); return !up || !scroller?.contains(up); };
  // its height is on its way already. A fold's own opening (::details-content) is in no list of animations, so it is known by when it was opened or shut
  const folds = new Map();
  new MutationObserver(list => { for (const m of list) { const f = m.target; folds.set(f, performance.now() + window.Motion.ms('base') + 60); setTimeout(() => { if (folds.get(f) <= performance.now()) folds.delete(f); }, window.Motion.ms('base') + 90); } })
    .observe(document.documentElement, { subtree: true, attributes: true, attributeFilter: ['open'] });
  const folding = n => { for (const [f, end] of folds) if (n.contains(f) && end > performance.now()) return true; return false; };
  const growing = n => folding(n) || n.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect && (/^(height|(min|max)-height|block-size|grid-template-rows|margin|padding)/.test(a.transitionProperty || '') || (a.id === 'spring' && a.effect.getKeyframes()[0]?.height)));

  // A page drawn anew holds new columns: each goes on from the one that stood in its place, taken out in the same turn
  const nameOf = box => { let s = ''; for (let n = box; n && !n.id; n = n.parentElement) s += '/' + (n.dataset.id || n.dataset.key || n.dataset.page || n.classList[0] || n.localName); return (box.closest('[id]')?.id || '') + s; };
  const lately = new Map();
  function forget(box, it) {
    it.sizes.disconnect(); it.kids.disconnect(); on.delete(box);
    if (it.was) { lately.set(it.name, it.was); requestAnimationFrame(() => requestAnimationFrame(() => lately.delete(it.name))); }
  }
  const arrive = n => { if (!n.getAnimations().some(a => a.id !== 'spring')) window.Motion.animate(n, [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', easing: 'out' }); };
  // what was taken out fades where it stood, while the ones after it close up
  function fade(box, { n, h, at: [x, y, w] }, slid, scroller) {
    const copy = window.Motion.still(n);
    Object.assign(copy.style, { position: 'absolute', left: x + 'px', top: y + slid + 'px', width: w + 'px', height: h + 'px', margin: 0, boxSizing: 'border-box', pointerEvents: 'none' });
    box.append(copy);
    if (copy.offsetLeft !== x || copy.offsetTop !== Math.round(y + slid)) Object.assign(copy.style, { left: 2 * x - copy.offsetLeft + 'px', top: 2 * (y + slid) - copy.offsetTop + 'px' });   // inside a fold, absolute is measured from the fold
    // out of the scrolled page: a room that follows its last line must not take the copy for something still there
    const seen = copy.getBoundingClientRect(), clip = scroller?.getBoundingClientRect();
    Object.assign(copy.style, { position: 'fixed', left: seen.left + 'px', top: seen.top + 'px' });
    const now = copy.getBoundingClientRect();   // under something that is itself moving, fixed is measured from that
    Object.assign(copy.style, { left: 2 * seen.left - now.left + 'px', top: 2 * seen.top - now.top + 'px' });
    if (clip) copy.style.clipPath = 'inset(' + Math.max(0, clip.top - seen.top) + 'px 0 ' + Math.max(0, seen.bottom - clip.bottom) + 'px)';
    window.Motion.animate(copy, [{ opacity: 1 }, { opacity: 0 }], { duration: 'press', easing: 'out', fill: 'forwards' }).finished.then(() => copy.remove(), () => copy.remove());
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
    const sent = Math.abs(slid) > innerHeight / 2;   // to another place on purpose: nothing glides that far
    const move = [], fresh = [], row = box.matches(ROWS), talk = box.matches(TALK), past = new Map([...was.at.values()].map(a => [a.n, a])), kept = new Set();
    let far = 0;
    for (const [key, b] of is.at) {
      const same = was.at.get(key), a = past.get(b.n) || (same && !same.n.isConnected ? same : null);   // the same one, or the one that was drawn anew in its place
      if (!a) { fresh.push([key, b]); continue; }
      kept.add(a);
      if (row) {
        const dx = a.x - b.x + (it.off.get(b.n)?.dx || 0) * left;
        if (Math.abs(a.top - b.top) < 4 && Math.abs(dx) >= 1) { far = Math.max(far, Math.abs(dx)); move.push([b.n, 0, 0, dx]); }
        continue;
      }
      if (a.x !== b.x) continue;
      const off = it.off.get(b.n) || it.off.get(key);
      const dy = a.top - b.top + slid + (off?.dy || 0) * left, own = Math.abs(b.h - a.h) > 1 && growing(b.n);
      if (own && a.n === b.n) return;   // it opens by itself, step by step
      const dh = own ? 0 : Math.max(0, b.h - a.h + (off?.dh || 0) * left);
      if (Math.abs(dy) < 1 && dh < 1) continue;
      far = Math.max(far, Math.abs(dy), dh);
      move.push([b.n, dy, dh, 0, key]);
    }
    if (box.id === 'chat-scroll' && [...past.values()].some(a => a.n.id === 'project-hub' && Math.abs(a.h - a.n.offsetHeight) > 1)) return;   // the talk itself has grown: it has its own way
    if (talk && (fresh.length || kept.size < was.at.size || [...past.keys()].some(n => n.getAnimations().some(a => /^talk-/.test(a.id))))) return;
    // drawn anew where it stood, in another state (the best round so far): the same one, not one gone and one new
    for (let i = fresh.length; i--;) {
      const b = fresh[i][1], a = [...was.at.values()].find(a => !kept.has(a) && !a.n.isConnected && a.n.localName === b.n.localName && a.n.classList[0] === b.n.classList[0] && Math.abs(a.top - b.top) < SMALL);
      if (a) { kept.add(a); fresh.splice(i, 1); }
    }
    for (const a of was.at.values()) if (!kept.has(a) && !a.n.isConnected && a.h >= SMALL * 2) fade(box, a, slid, it.scroller);
    if (!row && (far < SMALL || sent) && was.at.size) for (const [, b] of fresh) if (b.h >= SMALL * 2) arrive(b.n);
    if (sent || far < (talk ? PASSAGE : SMALL) || far > innerHeight * 2) return;
    if (!row) for (const [key, b] of fresh) { far = Math.max(far, b.h); move.push([b.n, 0, b.h, 0, key]); }   // what is new opens downwards too
    if (move.some(([n]) => n.getAnimations().some(a => a.id === 'spring' && a !== it.way && !it.mine.has(n)))) return;   // somebody moves them already
    const way = window.Motion.spring('move', v => {
      const k = v.d / far, out = [];
      for (const [n, dy, dh, dx] of move) {
        const f = {};
        if (dy || dx) f.transform = 'translate(' + dx * k + 'px, ' + dy * k + 'px)';
        if (dh) f.clipPath = 'inset(-60px -60px ' + (dh * k - 60 * (1 - k)) + 'px -60px)';
        out.push([n, f]);
      }
      return out;
    });
    it.way?.stop();
    Object.assign(it, { way, far, off: new Map(move.flatMap(([n, dy, dh, dx, key]) => { const o = { dy, dh, dx }; return key ? [[n, o], [key, o]] : [[n, o]]; })), mine: new WeakSet(move.map(m => m[0])) });
    way.to({ d: 0 }, { start: { d: far } });
    for (const [, { n }] of fresh) arrive(n);
  }

  function watch(box) {
    if (on.has(box)) return;
    let due = 0;
    const name = nameOf(box);
    for (const [old, it] of on) if (!old.isConnected) forget(old, it);
    const it = { name, was: (!box.matches(TALK) && lately.get(name)) || null, off: new Map(), known: new WeakSet(), mine: new WeakSet(), way: null, far: 1,
      sizes: new ResizeObserver(() => look(box)),
      kids: new MutationObserver(() => { if (!due) due = requestAnimationFrame(() => { due = 0; look(box); }); }) };
    on.set(box, it);
    it.kids.observe(box, { childList: true });
    it.sizes.observe(box);
    for (const n of box.children) { it.known.add(n); it.sizes.observe(n); }
  }
  const find = root => { if (root.nodeType !== 1) return; if (root.matches(WATCHED)) watch(root); for (const n of root.querySelectorAll(WATCHED)) watch(n); };
  find(document.documentElement);
  new MutationObserver(list => { for (const m of list) for (const n of m.addedNodes) find(n); }).observe(document.documentElement, { subtree: true, childList: true });
  // scrolled by the person, or by a jump to a part: that is no change of the page. One that has just got shorter was scrolled by that, and is looked at in a moment
  document.addEventListener('scroll', e => { if (e.target.nodeType === 1) for (const it of on.values()) {
    if (!it.was || it.scroller !== e.target) continue;
    if (it.was.tall === e.target.scrollHeight) { it.was.scroll = e.target.scrollTop; continue; }
    requestAnimationFrame(() => requestAnimationFrame(() => { if (it.was) { it.was.scroll = e.target.scrollTop; it.was.tall = e.target.scrollHeight; } }));   // something else in the page grew: from now on this is where it stands
  } }, { capture: true, passive: true });
  window.Steady = { watching: () => on.size };
})();

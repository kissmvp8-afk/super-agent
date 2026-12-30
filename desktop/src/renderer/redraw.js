'use strict';
// A redraw keeps the screen still (2026-11-24, motion.css has the rest of the motion language).
//
// The app draws most of its lists by throwing the old elements away and building new ones (replaceChildren). Left alone, every
// redraw would replay every entrance: the tree's trunk growing again, ticks popping again, cards rising again, rings refilling
// from zero. So, before the new elements are painted, each one is matched with the element it replaces (same place, same kind,
// same data-index / data-id ...) and for a match:
//   - its entrance is skipped (finished at once): it was already on screen;
//   - what changed on it is animated instead: it starts with the old element's class, style, hidden and SVG values, and is then
//     given its own, so its CSS transitions carry it from the old state to the new one (a branch turning green, a ring filling
//     up, a card moving to its new place on the whiteboard, a part folding away);
//   - a short text that changed (a number, a status word) plays a small "swap" (class .changed); a running clock (「12 秒」 to
//     「13 秒」) does not: it changes every second, and fading each time reads as blinking (2026-12-24);
// and the endless loops (something "breathing" while it is worked on) keep their rhythm across redraws instead of restarting.
// An element without a match is new and arrives normally. Nothing here runs when the system asks for less motion: motion.css
// switches the motion off and a match is then simply left as it is.
window.Settle = {};
// What is being opened now: its last filling was put away with it, so what it holds comes in as new. Said in the turn that fills it.
const opening = new Set();
window.Settle.anew = box => { if (box) opening.add(box); };
// Only the time in it moved on: the same words around a duration (「已用 1 分 59 秒」 to 「已用 2 分」, 「00:09」 to 「00:10」). A bare 「72 分」 is a score.
window.Settle.ticked = (was, now) => {
  const TIME = /\d+:\d\d|\d+\s*(?:秒|分钟?|小时|天)/g, SURE = /\d+:\d\d|\d\s*(?:秒|分钟|小时)/;
  const rest = t => t.replace(TIME, '').replace(/\s+/g, '');
  return (SURE.test(was) || SURE.test(now)) && /\d/.test(was) && /\d/.test(now) && rest(was) === rest(now);
};
window.Settle.observe = function ({ ownSelector, skipHidden, restoreStyle }) {
  const ignoredTarget = skipHidden ? ownSelector + ', [hidden]' : ownSelector;
  const put = (node, attr, value) => {
    if (attr === 'style' && restoreStyle) restoreStyle(node, value);
    else if (value === null) node.removeAttribute(attr);
    else node.setAttribute(attr, value);
  };
  const KEYS = ['id', 'key', 'index', 'ai', 'criterion', 'provider', 'role', 'step', 'request', 'pool', 'folder', 'version', 'line'];
  const CARRY = ['class', 'style', 'hidden', 'stroke-dashoffset', 'd', 'aria-pressed', 'aria-expanded', 'aria-selected'];   // what a match starts from, so the change is animated
  const SHORT = 40;                                      // a text up to this long that changes plays the swap

  const kind = n => {
    let k = n.localName + '.' + (n.classList[0] || '');
    for (const key of KEYS) if (n.dataset && n.dataset[key] !== undefined) { k += '@' + key + '=' + n.dataset[key]; break; }
    return k;
  };
  // Where an element sits under the redrawn parent: its kind and its ancestors' kinds, plus how many of the same came before.
  const walk = (roots, visit) => {
    const seen = new Map();
    const go = (n, path) => {
      if (n.nodeType !== 1) return;
      const p = path + '>' + kind(n);
      const i = seen.get(p) || 0;
      seen.set(p, i + 1);
      visit(n, p + '#' + i);
      if (n.matches(ownSelector)) return;
      for (const c of n.children) go(c, p);
    };
    for (const r of roots) go(r, '');
  };
  const finite = a => a.effect && a.effect.getTiming().iterations !== Infinity;
  const css = a => a instanceof CSSAnimation || a instanceof CSSTransition;   // never the figures' own frame animations
  // every animation under these elements, each once
  const moving = roots => {
    const all = new Set();
    for (const r of new Set(roots)) if (r.nodeType === 1 && r.isConnected) for (const a of r.getAnimations({ subtree: true })) if (a.effect) all.add(a);
    return all;
  };
  const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  const leaf = n => n.children.length === 0 && n.textContent.length <= SHORT;
  const swap = nodes => {
    if (nodes.some(n => n.classList.contains('changed'))) {
      for (const n of nodes) n.classList.remove('changed');
      void document.body.offsetWidth;                    // restart the swaps still playing: one measuring for all of them
    }
    for (const n of nodes) n.classList.add('changed');
  };
  document.addEventListener('animationend', e => { if ((e.animationName === 'swap' || e.animationName === 'swap-soft')) e.target.classList.remove('changed'); });

  // Endless loops in step with the clock: the same breath on every redraw, and every "working" thing breathing together.
  const keepRhythm = roots => {
    for (const a of moving(roots)) {
      // one that is paused stays so: giving it a start time would set it going again
      if (a instanceof CSSAnimation && !finite(a) && a.playState !== 'paused' && a.startTime !== 0) a.startTime = 0;
    }
  };

  const settle = records => {
    const fresh = [...opening];
    opening.clear();
    if (!document.body) return;
    const byParent = new Map();
    for (const r of records) {
      if (r.type !== 'childList' || !r.target.isConnected) continue;
      if (r.target.nodeType === 1 && r.target.closest(ignoredTarget)) continue;
      if (fresh.some(box => box.contains(r.target))) continue;
      let g = byParent.get(r.target);
      if (!g) byParent.set(r.target, g = { removed: [], added: [] });
      g.removed.push(...r.removedNodes);
      g.added.push(...r.addedNodes);
    }
    if (!byParent.size) return;
    const quiet = calm();
    const pairs = [];
    const changedText = [];
    for (const [parent, g] of byParent) {
      const added = g.added.filter(n => n.isConnected);
      if (!added.length) continue;
      // a text that changed in place (textContent = ...): a number ticking, a status word changing
      if (parent.nodeType === 1 && !g.removed.some(n => n.nodeType === 1) && !added.some(n => n.nodeType === 1)) {
        const before = g.removed.map(n => n.textContent).join('');
        if (before && before !== parent.textContent && leaf(parent) && !window.Settle.ticked(before, parent.textContent)) changedText.push(parent);
        continue;
      }
      const old = new Map();
      walk(g.removed, (n, key) => old.set(key, n));
      if (!old.size) continue;
      walk(added, (n, key) => { const o = old.get(key); if (o) pairs.push([n, o]); });
    }
    if (quiet) { pairs.length = 0; }
    const restore = [];
    for (const [n, o] of pairs) {
      const mine = {};
      let differs = false;
      for (const attr of CARRY) {
        const now = n.getAttribute(attr), was = o.getAttribute(attr);
        if (now !== was) { mine[attr] = now; differs = true; put(n, attr, was); }
      }
      if (differs) restore.push([n, mine]);
      if (leaf(n) && o.children.length === 0 && o.textContent && o.textContent !== n.textContent && !window.Settle.ticked(o.textContent, n.textContent)) changedText.push(n);
    }
    if (pairs.length) {
      void document.body.offsetWidth;                    // the matches now stand as the old ones did
      // asked once per redrawn tree: asking every matched element for its own made a big redraw cost the square of its size and
      // froze the page's transition for as long (2026-12-23)
      const matched = new Set(pairs.map(([n]) => n));
      for (const a of moving([...byParent.values()].flatMap(g => g.added))) if (matched.has(a.effect.target) && css(a) && finite(a)) a.finish();
      for (const [n, mine] of restore) {
        for (const [attr, value] of Object.entries(mine)) put(n, attr, value);
      }
    }
    if (!quiet) swap(changedText);
    keepRhythm([...byParent.values()].flatMap(g => g.added));
  };

  const start = () => new MutationObserver(settle).observe(document.body, { childList: true, subtree: true });
  if (document.body) start(); else document.addEventListener('DOMContentLoaded', start);
  window.Settle.kind = kind;
};

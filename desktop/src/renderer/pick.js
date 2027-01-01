'use strict';
// One of a few side by side is picked (tabs, a switch between two views, the target load): the patch behind the picked one slides from the old
// to the new instead of going out here and lighting up there. Each group keeps its own look: a still copy of the new one's own patch travels,
// and the new one shows its own again once that has landed. A group drawn anew counts as the same group, by its place in the page.
(function () {
  const GROUPS = '.sload-targets, .mem-tabs, .rf-tabs, .wk-tabs, .wk-seg, .ap-tabs, .stage-tabs, .dw-toolbar, .dw-compare-tabs, .mem-filters, .eo-filters';
  const ON = '[aria-pressed="true"], [aria-selected="true"]';
  const last = new Map();   // group → where its picked one lies in it, and which one that is
  const PATCH = ['backgroundColor', 'backgroundImage', 'borderTopLeftRadius', 'borderTopRightRadius', 'borderBottomLeftRadius', 'borderBottomRightRadius', 'boxShadow',
    'borderTopWidth', 'borderTopStyle', 'borderTopColor', 'borderRightWidth', 'borderRightStyle', 'borderRightColor', 'borderBottomWidth', 'borderBottomStyle', 'borderBottomColor', 'borderLeftWidth', 'borderLeftStyle', 'borderLeftColor'];

  const nameOf = box => (box.closest('[id]')?.id || '') + '/' + box.className;
  function look(box) {
    const on = box.querySelector(ON);
    if (!on || !on.offsetWidth) return null;
    return { on, word: on.textContent, x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth, h: on.offsetHeight };
  }
  function slide(box, was, now) {
    const { on } = now;
    for (const b of on.parentElement.children) for (const a of b.getAnimations()) if (a instanceof CSSTransition) a.finish();
    const css = getComputedStyle(on), patch = document.createElement('i');
    patch.className = 'pick-patch';
    patch.setAttribute('aria-hidden', 'true');
    for (const k of PATCH) patch.style[k] = css[k];
    Object.assign(patch.style, { left: now.x + 'px', top: now.y + 'px', width: now.w + 'px', height: now.h + 'px' });
    box.querySelector('.pick-patch')?.remove();
    box.append(patch);
    const sx = was.w / now.w, sy = was.h / now.h;
    const run = window.Motion.animate(patch, [{ transform: `translate(${was.x - now.x}px, ${was.y - now.y}px) scale(${sx}, ${sy})` }, { transform: 'none' }], { duration: 'base', easing: 'ease' });
    if (!run) { patch.remove(); return; }
    const own = on.animate({ backgroundColor: 'transparent', backgroundImage: 'none', borderColor: 'transparent', boxShadow: 'none' }, { duration: window.Motion.ms('base') });
    run.finished.then(() => patch.remove(), () => { patch.remove(); own.cancel(); });
  }
  function check(box) {
    const key = nameOf(box), was = last.get(key), now = look(box);
    if (!now) { if (box.isConnected && !box.offsetWidth) last.delete(key); return; }
    last.set(key, { word: now.word, x: now.x, y: now.y, w: now.w, h: now.h });
    if (!was || was.word === now.word || (was.x === now.x && was.y === now.y) || window.Motion.calm()) return;
    slide(box, was, now);
  }

  const due = new Set();
  const seen = list => {
    for (const m of list) {
      if (m.type === 'attributes') { const box = m.target.parentElement?.closest(GROUPS); if (box) due.add(box); continue; }
      for (const n of m.addedNodes) {
        if (n.nodeType !== 1 || n.classList.contains('pick-patch')) continue;
        if (n.matches(GROUPS)) due.add(n); else { const up = n.closest(GROUPS); if (up) due.add(up); for (const b of n.querySelectorAll(GROUPS)) due.add(b); }
      }
    }
    for (const box of due) if (box.isConnected) check(box);
    due.clear();
  };
  new MutationObserver(seen).observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['aria-pressed', 'aria-selected'] });
  // where the picked one lies is read again on the way in: the window may have been resized since, or the group was still put away when it was drawn
  document.addEventListener('pointerdown', e => { const box = e.target.closest?.(GROUPS); if (box) check(box); }, true);
  document.addEventListener('keydown', e => { const box = e.key !== 'Tab' && document.activeElement?.closest?.(GROUPS); if (box) check(box); }, true);
})();

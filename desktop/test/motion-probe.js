'use strict';
// A motion audit for the e2e walk-through (SUPER_AGENT_E2E_MOTION=<file>): every CSS animation and transition that starts, which
// element it ran on, and whether that same piece of the screen played its entrance again (a re-render replaying it); plus frames
// that took longer than one refresh (dropped frames) while something moved.
module.exports = {
  install: page => page.evaluate(() => {
    const log = window.__motion = { starts: [], frames: [] };
    const who = e => {
      const parts = [];
      for (let n = e; n && n !== document.body && parts.length < 4; n = n.parentElement) {
        parts.unshift(n.tagName.toLowerCase() + (n.id ? '#' + n.id : '') + (n.classList.length ? '.' + [...n.classList].join('.') : ''));
        if (n.id) break;
      }
      return parts.join(' > ') + ' "' + (e.textContent || '').trim().slice(0, 18) + '"';
    };
    // what actually moved on screen: an animation or transition seen running in a frame (one finished before its first frame
    // because a redraw only replaced the element is not counted)
    const seen = new WeakSet();
    const look = () => {
      for (const a of document.getAnimations()) {
        if (seen.has(a) || !a.effect || a.playState !== 'running' || !(a instanceof CSSAnimation || a instanceof CSSTransition)) continue;
        seen.add(a);
        log.starts.push({ t: Math.round(performance.now()), type: a instanceof CSSAnimation ? 'animation' : 'transition',
          name: a.animationName || a.transitionProperty, who: who(a.effect.target), pseudo: a.effect.pseudoElement || '' });
      }
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
    let last = performance.now();
    const tick = now => { const gap = now - last; if (gap > 34) log.frames.push({ t: Math.round(now), gap: Math.round(gap) }); last = now; requestAnimationFrame(tick); };
    requestAnimationFrame(tick);
  }),
  dump: async (page, file) => require('node:fs').writeFileSync(file, JSON.stringify(await page.evaluate(() => window.__motion), null, 1)),
};
// Frame times while the screen changes: each step clicks something, then the frames of the next `ms` are timed (rAF gaps).
module.exports.bench = (page, steps, ms = 700) => page.evaluate(async ({ steps, ms }) => {
  const out = [];
  const frames = () => new Promise(done => {
    const gaps = []; let last = performance.now(); const end = last + ms;
    const tick = now => { gaps.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else done(gaps); };
    requestAnimationFrame(tick);
  });
  for (const [label, selector] of steps) {
    if (selector) document.querySelector(selector).click();
    const gaps = (await frames()).sort((a, b) => a - b);
    out.push({ label, frames: gaps.length, p50: Math.round(gaps[gaps.length >> 1]), p95: Math.round(gaps[Math.floor(gaps.length * .95)]),
      worst: Math.round(gaps[gaps.length - 1]), over20: gaps.filter(g => g > 20).length });
  }
  return out;
}, { steps, ms });

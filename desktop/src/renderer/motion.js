'use strict';
// 动效变量给脚本用（2026-12-11）：Web Animations 的时长和曲线从 tokens.css（手机页是 mobile/style.css）读，不在脚本里各写各的。
//
//   Motion.ms('slow')            → 400（--motion-slow 的毫秒数）；Motion.ms('slow', 1.2) 乘个倍数
//   Motion.ease('out')           → 'cubic-bezier(...)'（--ease-out）；Motion.ease() 是 --ease
//   Motion.calm()                → 系统要求「减少动态效果」时为 true：这时脚本不放动画，直接到终点
//   Motion.animate(el, frames, { duration: 'slow', easing: 'out', delay: 'stagger' * n ... })
//                                → 和 el.animate 一样，只是 duration/delay 可以写变量名、easing 可以写曲线名；
//                                  减少动态效果时不动，返回 null
// 读不到变量（老页面、测试里没有样式表）时用下面的默认值，和 tokens.css 一致。
(function () {
  const FALLBACK = {
    ms: { press: 100, fast: 180, base: 280, slow: 400, exit: 260, tide: 2400, stagger: 40, float: 560, draw: 700 },
    ease: { '': 'cubic-bezier(.35, .1, .2, 1)', out: 'cubic-bezier(.33, 1, .68, 1)', in: 'cubic-bezier(.4, 0, .8, .4)',
      flow: 'cubic-bezier(.45, .05, .55, .95)', spring: 'cubic-bezier(.33, 1, .68, 1)' },
  };
  const cache = new Map();
  const root = () => (typeof document !== 'undefined' && document.documentElement) || null;
  function read(name) {
    if (cache.has(name)) return cache.get(name);
    const el = root();
    const raw = el && typeof getComputedStyle === 'function' ? getComputedStyle(el).getPropertyValue(name).trim() : '';
    if (raw) cache.set(name, raw);   // only a real value is kept: before the stylesheet loads, ask again next time
    return raw;
  }
  // '400ms' → 400, '2.4s' → 2400
  function toMs(text) {
    const m = /^(-?[\d.]+)(ms|s)$/.exec(String(text || '').trim());
    if (!m) return NaN;
    return Number(m[1]) * (m[2] === 's' ? 1000 : 1);
  }
  function ms(name, times = 1) {
    if (typeof name === 'number') return name * times;
    const key = String(name);
    const v = toMs(read(key === 'stagger' ? '--stagger' : '--motion-' + key));
    const base = Number.isFinite(v) ? v : FALLBACK.ms[key];
    return Math.round((Number.isFinite(base) ? base : 0) * times);
  }
  function ease(name = '') {
    const key = String(name);
    if (/[(]/.test(key) || key === 'linear') return key;   // already a curve
    const v = read(key ? '--ease-' + key : '--ease');
    // a linear() curve (the spring) works in CSS but some engines reject it in Web Animations: fall back to its cubic cousin
    if (v && (!/^linear\(/.test(v) || supportsLinear())) return v;
    return FALLBACK.ease[key] || FALLBACK.ease[''];
  }
  let linearOk = null;
  function supportsLinear() {
    if (linearOk !== null) return linearOk;
    try { linearOk = typeof CSS !== 'undefined' && CSS.supports('transition-timing-function', 'linear(0, 1)'); } catch { linearOk = false; }
    return linearOk;
  }
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  function animate(el, frames, options = {}) {
    if (!el || typeof el.animate !== 'function' || calm()) return null;
    const o = { ...options };
    if (o.duration !== undefined) o.duration = ms(o.duration);
    if (o.delay !== undefined) o.delay = ms(o.delay);
    if (o.easing !== undefined) o.easing = ease(o.easing);
    return el.animate(frames, o);
  }
  if (typeof matchMedia === 'function') {
    try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => cache.clear()); } catch { /* old engine */ }
  }
  const api = { ms, ease, calm, animate, toMs };
  if (typeof window !== 'undefined') window.Motion = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

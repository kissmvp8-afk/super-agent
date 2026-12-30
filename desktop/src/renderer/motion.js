'use strict';
// 动效变量给脚本用（2026-12-11）：Web Animations 的时长和曲线从 tokens.css（手机页是 mobile/style.css）读，不在脚本里各写各的。
//
//   Motion.ms('slow')            → 400（--motion-slow 的毫秒数）；Motion.ms('slow', 1.2) 乘个倍数
//   Motion.ease('out')           → 'cubic-bezier(...)'（--ease-out）；Motion.ease() 是 --ease
//   Motion.calm()                → 系统要求「减少动态效果」时为 true：这时脚本不放动画，直接到终点
//   Motion.animate(el, frames, { duration: 'slow', easing: 'out', delay: 'stagger' * n ... })
//                                → 和 el.animate 一样，只是 duration/delay 可以写变量名、easing 可以写曲线名；
//                                  减少动态效果时不动，返回 null
//   Motion.spring('open')        → { to(target), now(), stop() }：几个数一起走的弹簧（灵动岛的宽高圆角、换位置的卡片）。走到一半改主意，
//                                  从眼下的位置和速度接着走，不会先停一下再动
//   Motion.flow(nodes, change)   → change() 之后换了位置的元素从原来的地方滑过去（只动 transform，版面只排一次）；keyOf 认重画出来的那一个
//   Motion.size(card, change)    → 一张卡变高变矮：边框弹过去，里面的字已经在终点
//   Motion.gone(node)            → 已经关上的对话框：等它自己的退场（motion.css）走完再从页面里拿掉
//   Motion.leave(node)           → 马上要拿走的元素：原地留一份不占版面的影子淡掉，页面自己立刻往下走
// 读不到变量（老页面、测试里没有样式表）时用下面的默认值，和 tokens.css 一致。
(function () {
  const FALLBACK = {
    ms: { press: 100, fast: 180, base: 280, slow: 400, exit: 260, tide: 2400, stagger: 40, float: 560, draw: 700, turn: 1000 },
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
  // ---- springs ----
  // [response in seconds, damping]: 「open」 lets something grow with a hair of overshoot, the other two come to rest without one.
  const SPRINGS = { open: [.4, .88], move: [.34, 1], close: [.27, 1] };
  // how far from its goal something is after t seconds, and how fast it goes, from distance d and speed v
  function swing([response, damping], d, v, t) {
    const w = 2 * Math.PI / response, fade = Math.exp(-damping * w * t);
    if (damping >= 1) { const c = v + w * d; return [(d + c * t) * fade, (v - w * c * t) * fade]; }
    const wd = w * Math.sqrt(1 - damping * damping), c = (v + damping * w * d) / wd, cos = Math.cos(wd * t), sin = Math.sin(wd * t);
    return [(d * cos + c * sin) * fade, ((c * wd - damping * w * d) * cos - (d * wd + damping * w * c) * sin) * fade];
  }
  const FRAME = 1 / 60, NEAR = .2, SLOW = 6, LONGEST = 1.2;   // px, px per second, seconds
  // draw(values) → [[element, keyframe], …]: what each element looks like at those values. The page is given the goal at once; the way there is one
  // Web Animation per element, worked out ahead, so nothing runs per frame here.
  function spring(kind, draw) {
    let from = null, speed = null, goal = null, way = null, began = 0, runs = [];
    const clock = () => (typeof document !== 'undefined' && document.timeline?.currentTime) ?? performance.now();
    function now() {
      if (!goal || !runs.length) return { at: goal, speed: null };
      const t = Math.max(0, (clock() - began) / 1000), at = {}, v = {};
      for (const k in goal) { const [d, s] = swing(way, from[k] - goal[k], speed[k] || 0, t); at[k] = goal[k] + d; v[k] = s; }
      return { at, speed: v };
    }
    function stop() { const old = runs; runs = []; for (const a of old) a.cancel(); }
    // start: where it is, and push how fast it goes, when that is not where it was last sent (something shown for the first time)
    function to(next, { as = kind, start = null, push = null } = {}) {
      const was = now(), first = start || was.at;
      const still = goal && Object.keys(next).every(k => Math.abs(goal[k] - next[k]) < .5);
      if (still && !start) return null;
      goal = { ...next };
      const old = runs;
      runs = [];
      if (first && !calm()) {
        from = {}; speed = {}; way = SPRINGS[as] || SPRINGS.move;
        for (const k in goal) { from[k] = first[k] ?? goal[k]; speed[k] = (start ? push : was.speed)?.[k] || 0; }
        const tracks = new Map();
        let t = 0, moving = Object.keys(goal).some(k => Math.abs(from[k] - goal[k]) > NEAR || Math.abs(speed[k]) > SLOW);
        for (; moving && t < LONGEST; t += FRAME) {
          const at = {};
          let far = false;
          for (const k in goal) { const [d, v] = swing(way, from[k] - goal[k], speed[k], t); at[k] = goal[k] + d; if (Math.abs(d) > NEAR || Math.abs(v) > SLOW) far = true; }
          for (const [el, frame] of draw(at)) { if (!tracks.has(el)) tracks.set(el, []); tracks.get(el).push(frame); }
          if (!far) break;
        }
        if (tracks.size) {
          for (const [el, frame] of draw(goal)) tracks.get(el)?.push(frame);
          began = clock();
          for (const [el, frames] of tracks) runs.push(el.animate(frames, { duration: Math.max(1, (frames.length - 1) * FRAME * 1000), easing: 'linear', id: 'spring' }));
          const mine = runs;
          mine[0].finished.then(() => { if (runs === mine) runs = []; }, () => {});
        }
      }
      for (const a of old) a.cancel();   // after the new ones stand: no frame in between shows the goal
      return runs[0] || null;
    }
    return { to, now, stop, get goal() { return goal; }, get moving() { return runs.length > 0; } };
  }
  // Things that end up somewhere else after a change glide there. nodes: elements, or a function that gives them (asked before and after, when a
  // redraw makes new ones; keyOf then says which is which). What is on its way already goes on from where it is.
  const gliding = new WeakMap();
  function flow(nodes, change, { keyOf = n => n, as = 'move', axis = 'xy', by = 'start', within = null } = {}) {
    const list = () => [...(typeof nodes === 'function' ? nodes() : nodes)].filter(n => n?.isConnected);
    if (calm()) { change(); return []; }
    const before = new Map(), stood = within?.getBoundingClientRect();   // within: a box that moves by itself meanwhile; only what happens inside it counts
    for (const n of list()) { const r = n.getBoundingClientRect(); if (r.width || r.height) before.set(keyOf(n), { r, speed: gliding.get(n)?.now().speed || null }); }
    change();
    const moved = [], after = list();
    for (const n of after) gliding.get(n)?.stop();
    const at = after.map(n => [n, before.get(keyOf(n)), n.getBoundingClientRect()]);   // measured together, then moved
    const box = within?.getBoundingClientRect(), dx = box ? box.left - stood.left : 0, dy = box ? box.top - stood.top : 0;
    const off = new Map();   // one inside another that moves too goes only its own way
    for (const [n, was, r] of at) {
      if (!was || !(r.width || r.height)) continue;
      const foot = by === 'foot';   // something that also changes size: seen from the middle of its foot, not from its top left corner
      const whole = { x: !axis.includes('x') ? 0 : foot ? (was.r.left + was.r.right - r.left - r.right) / 2 : was.r.left - r.left + dx, y: !axis.includes('y') ? 0 : foot ? was.r.bottom - r.bottom : was.r.top - r.top + dy };
      off.set(n, whole);
      let up = n.parentElement;
      while (up && !off.has(up)) up = up.parentElement;
      const x = whole.x - (up ? off.get(up).x : 0), y = whole.y - (up ? off.get(up).y : 0);
      if (Math.abs(x) < .5 && Math.abs(y) < .5) continue;
      if (Math.min(was.r.bottom, r.bottom) > innerHeight * 2 || Math.max(was.r.bottom, r.bottom) < -innerHeight) continue;   // both ends far out of sight
      const s = spring(as, v => [[n, { transform: 'translate(' + v.x + 'px, ' + v.y + 'px)' }]]);
      gliding.set(n, s);
      s.to({ x: 0, y: 0 }, { start: { x, y }, push: was.speed });
      moved.push(n);
    }
    return moved;
  }
  // A card that gets taller or shorter: its edge goes there on a spring while what is inside stands as it will. again: the card after the change, when
  // it was drawn anew. For one card that stands by itself; a long list folds with <details>.
  const sizing = new WeakMap();
  function size(card, change, again = () => card) {
    const old = sizing.get(card), was = card?.isConnected ? card.offsetHeight : 0, push = old?.now().speed;
    change();
    const now = again();
    if (calm() || !was || !now?.isConnected) return;
    old?.stop();
    const h = now.offsetHeight, css = getComputedStyle(now);
    if (Math.abs(h - was) < 1) return;
    const own = css.boxSizing === 'border-box' ? 0 : ['paddingTop', 'paddingBottom', 'borderTopWidth', 'borderBottomWidth'].reduce((n, k) => n + parseFloat(css[k]), 0);
    const s = spring('move', v => [[now, { height: Math.max(0, v.h - own) + 'px', overflow: 'clip' }]]);
    sizing.set(now, s);
    s.to({ h }, { start: { h: was }, push });
  }
  // A still copy of something on its way out: seen, but nobody finds it by its name and it takes no click.
  const NAMES = ['id', 'data-entry', 'data-folder', 'data-key', 'data-card'];
  function still(node) {
    const copy = node.cloneNode(true);
    for (const n of [copy, ...copy.querySelectorAll(NAMES.map(x => '[' + x + ']').join(', '))]) for (const x of NAMES) n.removeAttribute(x);
    copy.inert = true;
    copy.setAttribute('aria-hidden', 'true');
    copy.classList.add('is-leaving', 'is-still');   // is-still (motion.css): nothing in it comes in or breathes again
    return copy;
  }
  // Something about to be taken out of the page: a still copy lies in its place, out of the layout, and fades. The page itself goes on at once.
  function leave(node, { duration = 'press' } = {}) {
    if (calm() || !node?.isConnected || !node.offsetWidth || !node.offsetParent) return null;
    const copy = still(node);
    Object.assign(copy.style, { position: 'absolute', left: node.offsetLeft + 'px', top: node.offsetTop + 'px', width: node.offsetWidth + 'px', height: node.offsetHeight + 'px', margin: 0, boxSizing: 'border-box', pointerEvents: 'none' });
    const all = n => [n, ...n.querySelectorAll('*')], rolled = all(node).map((n, i) => [i, n.scrollLeft, n.scrollTop]).filter(([, x, y]) => x || y);
    node.after(copy);
    if (rolled.length) { const its = all(copy); for (const [i, x, y] of rolled) its[i].scrollTo(x, y); }   // read halfway down, it goes halfway down
    const run = animate(copy, [{ opacity: getComputedStyle(node).opacity }, { opacity: 0 }], { duration, easing: 'out', fill: 'forwards' });
    run.finished.then(() => copy.remove(), () => copy.remove());
    return copy;
  }
  // A list drawn anew (a row pinned, forgotten, added, another filter): a row that is still there glides to its new place, a new one fades in, one
  // that is gone fades where it stood. rows: a selector inside box; keyOf: which row is which across the redraw; also: what stands below and moves along.
  function list(box, rows, change, { keyOf = n => n.dataset.id || n.dataset.key || n.textContent, also = () => [], within = null } = {}) {
    const mine = new WeakSet(), get = () => [...box.querySelectorAll(rows)].filter(n => !n.closest('.is-leaving') && mine.add(n));   // asked of the box, so rows may begin with :scope
    if (calm() || !box?.isConnected || !box.offsetWidth) { change(); return; }
    const old = new Map(get().map(n => [keyOf(n), [n, n.getBoundingClientRect()]]));
    flow(() => [...get(), ...also()], change, { keyOf: n => (mine.has(n) ? keyOf(n) : n), axis: 'y', within });
    if (!old.size) return;
    const kept = new Set(), late = [];
    for (const n of get()) { const k = keyOf(n); if (old.has(k)) kept.add(k); else late.push(n); }
    late.slice(0, 12).forEach((n, i) => animate(n, [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', easing: 'out', delay: ms('press') + ms('stagger') * Math.min(i, 6), fill: 'backwards' }));   // once the others have begun to make room
    if (getComputedStyle(box).position === 'static') box.style.position = 'relative';
    const at = box.getBoundingClientRect();
    for (const [k, [n, r]] of old) {
      if (kept.has(k) || !r.height || r.bottom < 0 || r.top > innerHeight || n.isConnected) continue;
      const copy = still(n);
      Object.assign(copy.style, { position: 'absolute', left: r.left - at.left - box.clientLeft + box.scrollLeft + 'px', top: r.top - at.top - box.clientTop + box.scrollTop + 'px', width: r.width + 'px', height: r.height + 'px', margin: 0, boxSizing: 'border-box', pointerEvents: 'none' });
      box.append(copy);
      const run = animate(copy, [{ opacity: 1 }, { opacity: 0 }], { duration: 'press', easing: 'out', fill: 'forwards' });
      run.finished.then(() => copy.remove(), () => copy.remove());
    }
  }
  // Taken out of the page once its own way out (motion.css) has been walked: a dialog that has closed, a menu that is put away.
  function gone(node) {
    if (!node) return;
    const runs = calm() || !node.isConnected ? [] : node.getAnimations().filter(a => a.effect.getTiming().iterations !== Infinity);
    if (!runs.length) { node.remove(); return; }
    node.inert = true;
    Promise.allSettled(runs.map(a => a.finished)).then(() => node.remove());
  }
  if (typeof matchMedia === 'function') {
    try { matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => cache.clear()); } catch { /* old engine */ }
  }
  const api = { ms, ease, calm, animate, toMs, spring, flow, size, still, leave, list, gone, swing, SPRINGS };
  if (typeof window !== 'undefined') window.Motion = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})();

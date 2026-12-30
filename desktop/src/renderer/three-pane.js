'use strict';
// 三框工作台（UI-4，2026-12-30）：主区「聚焦 | 三框」两种摆法。这里只管摆法本身：偏好、窄窗退回、两根分隔条、换摆法时聊天停在原处。
// 三个框里的东西都不归它管：上框 WorkflowPane、左下 ArtifactsPane 由 app.js 的 placePanes 挪进来，右下就是原来那个 #chat，从不搬动也不重建。
//
//   const view = ThreePane.mount({ main, switcher, scroller, toast, onChange });
//   view.on         想要三框，而且窗口放得下（≥ 1180）
//   view.tight      放得下三框、但不够再摆一条常驻列表栏（< 1440）
//   view.set(mode) / view.toggle()     'focus' | 'three'，记在 localStorage
//   view.show(yes)  三框此刻在不在眼前（打开完整任务页时不在）；只动 main 的类名和两个容器
// onChange：偏好或窗口宽窄变了，页面自己重画一遍（在它前后量一次聊天，保持原来的位置）。
(() => {
  const KEY = { mode: 'ui.viewMode', row: 'ui.three.row', col: 'ui.three.col' };
  const WIDE = 1180, ROOMY = 1440;
  const SPLIT = { row: { least: .24, most: .62, usual: .38 }, col: { least: .30, most: .70, usual: .50 } };
  const modeOf = v => (v === 'three' ? 'three' : 'focus');
  // a share kept from last time, or dragged to: inside its limits, the usual one when it is no number
  function share(axis, v) {
    const s = SPLIT[axis], n = v === null || v === '' ? NaN : Number(v);
    return Number.isFinite(n) ? Math.round(Math.min(s.most, Math.max(s.least, n)) * 1000) / 1000 : s.usual;
  }
  const pure = { KEY, WIDE, ROOMY, SPLIT, modeOf, share };
  if (typeof module !== 'undefined' && module.exports) module.exports = pure;
  if (typeof window !== 'undefined') window.ThreePane = { mount, ...pure };

  function mount({ main, switcher, scroller, toast, onChange }) {
    const read = key => { try { return localStorage.getItem(key); } catch { return null; } };
    const write = (key, value) => { try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, String(value)); } catch { /* only a convenience */ } };
    const wide = window.matchMedia('(min-width: ' + WIDE + 'px)'), roomy = window.matchMedia('(min-width: ' + ROOMY + 'px)');
    const hosts = main.querySelectorAll(':scope > .tp-host');
    let mode = modeOf(read(KEY.mode)), last = null, watch = null;
    const on = () => mode === 'three' && wide.matches;

    // Where the conversation stands: at its end, or at the first thing said that is in sight. Returns how to stand there again.
    function standing() {
      const s = scroller, top = s.scrollTop;
      if (!s.clientHeight) return () => {};
      if (last && last.three !== on() && Math.abs(top - last.put) < 2) {   // not moved since the other layout: exactly where it was there
        const back = last.top;
        return () => { s.scrollTop = back; };
      }
      if (s.scrollHeight - top - s.clientHeight < 4) return () => { s.scrollTop = s.scrollHeight; };
      if (top < 4) return () => { s.scrollTop = 0; };
      const edge = s.getBoundingClientRect().top, first = [...s.querySelectorAll('[data-id]')].find(n => n.getBoundingClientRect().bottom > edge + 1);
      if (!first) return () => { s.scrollTop = top; };
      const off = first.getBoundingClientRect().top - edge;
      return () => { if (first.isConnected) s.scrollTop += first.getBoundingClientRect().top - s.getBoundingClientRect().top - off; };
    }
    // The list pane beside it folds over a few frames, so the chat's width goes on changing for a moment: it is held until that is done,
    // or until the person scrolls.
    function holding(change, was) {
      const top = scroller.scrollTop, stand = standing();
      watch?.();
      change();
      stand();
      const stop = () => { seen.disconnect(); clearTimeout(timer); for (const t of ['wheel', 'pointerdown', 'keydown']) scroller.removeEventListener(t, stop); watch = null; };
      const seen = new ResizeObserver(() => { stand(); if (last) last.put = scroller.scrollTop; });
      const timer = setTimeout(stop, 700);
      seen.observe(scroller);
      for (const t of ['wheel', 'pointerdown', 'keydown']) scroller.addEventListener(t, stop, { passive: true });
      watch = stop;
      last = { three: was, top, put: scroller.scrollTop };
    }

    function mark() { for (const b of switcher.querySelectorAll('[data-mode]')) b.setAttribute('aria-pressed', String((b.dataset.mode === 'three') === on())); }
    function set(next) {
      const was = on(), wanted = modeOf(next);
      if (wanted === 'three' && !wide.matches) toast('窗口宽度需达到 ' + WIDE + 'px 以上以展开三框工作台');   // kept: it opens once there is room
      const change = () => { mode = wanted; write(KEY.mode, mode); mark(); if (on() !== was) onChange(); };
      if ((wanted === 'three' && wide.matches) === was) change(); else holding(change, was);
    }
    for (const b of switcher.querySelectorAll('[data-mode]')) b.addEventListener('click', () => set(b.dataset.mode));
    // the media query has already turned by the time it says so
    wide.addEventListener('change', () => { mark(); if (mode === 'three') { last = null; holding(onChange, !on()); } });
    roomy.addEventListener('change', () => { if (on()) onChange(); });

    // ---- the two dividers ----
    const grips = {};
    function apply(axis, value) {
      main.style.setProperty('--tp-' + axis, value);
      grips[axis].setAttribute('aria-valuenow', String(Math.round(value * 100)));
      grips[axis]._at = value;
    }
    for (const axis of ['row', 'col']) {
      const s = SPLIT[axis], grip = document.createElement('div');
      grip.className = 'tp-grip is-' + axis;
      grip.tabIndex = 0;
      grip.title = '拖动调整大小，双击还原';
      for (const [k, v] of Object.entries({ role: 'separator', 'aria-orientation': axis === 'row' ? 'horizontal' : 'vertical', 'aria-label': axis === 'row' ? '上框和下面两框的分界' : '左下框和右下框的分界',
        'aria-valuemin': s.least * 100, 'aria-valuemax': s.most * 100 })) grip.setAttribute(k, v);
      grips[axis] = grip;
      main.append(grip);
      apply(axis, share(axis, read(KEY[axis])));
      const move = value => { const stand = standing(); apply(axis, share(axis, value)); stand(); };
      const reset = () => { move(s.usual); write(KEY[axis], null); };
      grip.addEventListener('pointerdown', e => {
        if (e.button !== 0) return;
        e.preventDefault();
        grip.setPointerCapture(e.pointerId);
        const from = axis === 'row' ? e.clientY : e.clientX, start = grip._at, size = (axis === 'row' ? main.clientHeight : main.clientWidth) - 30;   // two margins and the gap
        let moved = false;
        main.classList.add('is-tp-dragging');
        const drag = ev => { const d = (axis === 'row' ? ev.clientY : ev.clientX) - from; if (d || moved) { moved = true; move(start + d / size); } };
        const up = () => {
          main.classList.remove('is-tp-dragging');
          for (const [t, f] of [['pointermove', drag], ['pointerup', up], ['pointercancel', up]]) grip.removeEventListener(t, f);
          if (moved) write(KEY[axis], grip._at);
        };
        for (const [t, f] of [['pointermove', drag], ['pointerup', up], ['pointercancel', up]]) grip.addEventListener(t, f);
      });
      grip.addEventListener('dblclick', reset);
      grip.addEventListener('keydown', e => {
        const d = { ArrowUp: -.02, ArrowLeft: -.02, ArrowDown: .02, ArrowRight: .02 }[e.key];
        if (e.key === 'Home') { e.preventDefault(); reset(); } else if (d) { e.preventDefault(); move(grip._at + d); write(KEY[axis], grip._at); }
      });
    }

    function show(yes) {
      // the two frames fade where they stood (three-pane.css): the layout they stood in is gone by then
      if (!yes) for (const n of hosts) if (!n.hidden && n.offsetWidth) for (const [k, v] of Object.entries({ x: n.offsetLeft, y: n.offsetTop, w: n.offsetWidth, h: n.offsetHeight })) n.style.setProperty('--was-' + k, v + 'px');
      // a page opened over all three: the chat has lost its frame too, so it is simply gone while the two fade
      const chat = main.querySelector(':scope > #chat');
      chat?.classList.toggle('at-once', !yes && chat.hidden && main.classList.contains('is-three-pane'));
      main.classList.toggle('is-three-pane', yes);
      for (const n of [...hosts, ...Object.values(grips)]) n.hidden = !yes;
    }
    show(false);
    mark();
    return { set, show, toggle: () => set(on() ? 'focus' : 'three'), get on() { return on(); }, get tight() { return on() && !roomy.matches; }, get mode() { return mode; } };
  }
})();

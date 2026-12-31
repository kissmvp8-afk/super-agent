'use strict';
// 控制室（2026-12-22）：设置、AI 助手、授权记录、手机四个旧抽屉合成的一页，盖在主区上，从左下角的「设置」按钮里长出来。
// 这里只管这一页的开合、左边目录和滚动位置；各部分的内容仍由 app.js、permits-drawer.js、phone-drawer.js 画。
//   ControlRoom.mount({ root, opener, over, onOpen, onClose }) → { open(part), close(), isOpen, go(part), whenSeen(part, run) }

window.ControlRoom = (() => {
  function mount({ root, opener, over, onOpen, onClose }) {
    const body = root.querySelector('.cr-body'), nav = root.querySelector('.cr-nav');
    const tabs = [...nav.querySelectorAll('[data-to]')];
    const part = id => root.querySelector('#' + id);
    const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
    let seen = null, holding = 0, back = null;
    const waiting = new Map();   // part → what to run the first time it is on screen after the page opens

    // it lies exactly over the main area, whatever the left panel does
    function fit() {
      const r = over.getBoundingClientRect();
      Object.assign(root.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' });
    }
    new ResizeObserver(() => { if (!root.hidden) fit(); }).observe(over);

    function mark(id) {
      if (seen === id) return;
      seen = id;
      for (const t of tabs) t.toggleAttribute('aria-current', t.dataset.to === id);
      const on = tabs.find(t => t.dataset.to === id);
      if (on) { nav.style.setProperty('--at', on.offsetTop + 'px'); nav.style.setProperty('--tall', on.offsetHeight + 'px'); }
    }
    // the part whose heading is nearest the top of the page is the one you are reading; at the very end it is the last one
    function spy() {
      if (Date.now() < holding) return;
      const top = body.getBoundingClientRect().top + 90;
      const list = tabs.map(t => part(t.dataset.to)).filter(n => n && !n.hidden).map(n => ({ id: n.id, y: n.getBoundingClientRect().top }));
      if (!list.length) return;
      if (body.scrollHeight - body.scrollTop - body.clientHeight < 4 && body.scrollTop > 0) { mark(list.at(-1).id); return; }
      const passed = list.filter(n => n.y <= top);
      const y = passed.length ? Math.max(...passed.map(n => n.y)) : null;
      mark(y === null ? list[0].id : (passed.find(n => n.id === seen && Math.abs(n.y - y) < 60) || passed.find(n => n.y === y)).id);
    }
    body.addEventListener('scroll', spy, { passive: true });

    const eye = new IntersectionObserver(found => {
      for (const e of found) if (e.isIntersecting) runNow(e.target.id);
    }, { root: body, threshold: .15 });
    function runNow(id) { const run = waiting.get(id); if (run) { waiting.delete(id); run(); } }
    function whenSeen(id, run) { waiting.set(id, run); const n = part(id); eye.unobserve(n); eye.observe(n); }

    // The parts above are still being read as the page opens, and grow: the part asked for is kept at the top until they settle or the person moves the page.
    let kept = null;   // { id, until }
    const letGo = () => { kept = null; };
    for (const type of ['wheel', 'touchstart', 'pointerdown', 'keydown']) body.addEventListener(type, letGo, { passive: true });
    const growth = new ResizeObserver(() => { if (kept && Date.now() < kept.until && !root.hidden) scrollTo(kept.id, true); });
    for (const t of tabs) { const n = part(t.dataset.to); if (n) growth.observe(n); }

    function scrollTo(id, jump) {
      holding = Date.now() + 700;
      const y = part(id).getBoundingClientRect().top - body.getBoundingClientRect().top + body.scrollTop - 26;
      body.scrollTo({ top: Math.max(0, y), behavior: jump || calm() ? 'instant' : 'smooth' });
    }
    function go(id, jump = false) {
      const n = part(id);
      if (!n || n.hidden) return;
      mark(id);
      kept = { id, until: Date.now() + 5000 };
      scrollTo(id, jump);
      runNow(id);   // asked for by name: read now, not once it happens to be on screen
      if (!jump) { n.classList.remove('is-called'); void n.offsetWidth; n.classList.add('is-called'); }
    }
    function open(id = null) {
      const was = !root.hidden;
      if (!was) {
        back = document.activeElement;
        fit();
        root.hidden = false;
        opener.classList.add('on');
        body.scrollTop = 0; seen = null; spy();
        onOpen?.();
      }
      if (id) go(id, !was); else if (!was) mark('helpers');
    }
    function close() {
      if (root.hidden) return;
      root.hidden = true;
      waiting.clear();
      kept = null;
      opener.classList.remove('on');
      if (root.contains(document.activeElement) || document.activeElement === document.body) (back?.isConnected ? back : opener).focus?.({ preventScroll: true });
      onClose?.();
    }
    for (const t of tabs) t.addEventListener('click', () => go(t.dataset.to));
    return { open, close, go, whenSeen, get isOpen() { return !root.hidden; } };
  }
  return { mount };
})();

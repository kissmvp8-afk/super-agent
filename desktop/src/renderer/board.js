// 白板（2026-12-11 用户：要一块可以自由拖动的协调白板；做一个入口，一点开可以自由放大）. Opened from the 白板 entry beside 现场,
// over the whole window: the board pans (drag the empty space) and zooms (wheel around the pointer, ＋/－, 0 for 100%). Whatever you
// pin from the chat room (a floor's words, the 总管's, a decision card) lands here as a small card you can drag anywhere, plus two cards that
// are always live — 进度 (each floor and where it stands) and 谁在干活 — and, for every floor that has work on hand, its 步骤 card
// (2026-12-15 用户：「某个模块的问题也应该应用到白板上，尽量让过程可视化」): the same step list as the room's 现场 (floor-steps.js),
// one row per module / chapter / research step, its state, who is on it, the /model /effort said for that step only, and the
// /swarm lanes running side by side. Positions and pins are kept per project folder in
// localStorage ('board.<folder>'); nothing goes to the main process. Dragging works with the mouse and with the arrow keys.
(function () {
  const STEP = 12;            // arrow keys move a card this far (Shift: four times)
  const W = 228;              // a card's width on the board
  const WS = 300;             // a floor's 步骤 card: wider, the rows carry a name and a tag
  const MAX_STEP_CARDS = 6, MAX_ROWS = 24;
  const MAX_PINS = 40;
  const ZMIN = 0.4, ZMAX = 2.5;
  const zoomOf = s => Math.min(ZMAX, Math.max(ZMIN, Math.round(Number(s) * 100) / 100 || 1));

  const keyOf = folder => 'board.' + (folder || '');
  function load(store, folder) {
    try {
      const v = JSON.parse(store?.getItem(keyOf(folder)) || '{}');
      const view = v.view && Number.isFinite(v.view.s) ? { x: Number(v.view.x) || 0, y: Number(v.view.y) || 0, s: zoomOf(v.view.s) } : null;
      return { pins: Array.isArray(v.pins) ? v.pins.filter(p => p && typeof p.id === 'string').slice(-MAX_PINS) : [], at: v.at && typeof v.at === 'object' ? v.at : {}, view };
    } catch { return { pins: [], at: {}, view: null }; }
  }
  function save(store, folder, board) {
    try { store?.setItem(keyOf(folder), JSON.stringify({ pins: board.pins.slice(-MAX_PINS), at: board.at, view: board.view || null })); } catch { /* only a convenience */ }
  }
  // a new pin replaces an older one with the same id (pinning twice moves nothing and keeps one card)
  function pin(board, item) {
    const clean = { id: String(item.id), kind: item.kind || 'note', title: String(item.title || '').slice(0, 60),
      text: String(item.text || '').slice(0, 600), tone: item.tone || '', ref: item.ref || null, at: item.at || Date.now() };
    return { ...board, pins: [...board.pins.filter(p => p.id !== clean.id), clean].slice(-MAX_PINS) };
  }
  const unpin = (board, id) => {
    const at = { ...board.at }; delete at[id];
    return { ...board, pins: board.pins.filter(p => p.id !== id), at };
  };
  const clamp = (x, y) => ({ x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) });
  // where a card without a place goes: the two live cards on top, pins in a column under them
  // the floors' 步骤 cards in a row under them, pins in a column below
  function placeOf(board, id, index, steps = 0) {
    if (board.at[id]) return board.at[id];
    if (id === 'live:progress') return { x: 12, y: 12 };
    if (id === 'live:who') return { x: 12 + W + 24, y: 12 };
    if (id.startsWith('live:steps:')) return { x: 12 + index * (WS + 24), y: 180 };
    return { x: 12 + (index % 3) * (W + 24), y: (steps ? 780 : 180) + Math.floor(index / 3) * 150 };
  }

  const icon = (name, glyph) => (typeof window !== 'undefined' && window.Icon ? window.Icon(name) : document.createTextNode(glyph));
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function mount(host, { store = (typeof localStorage !== 'undefined' ? localStorage : null), onOpen = () => {}, onZoom = () => {} } = {}) {
    let folder = null, board = { pins: [], at: {}, view: null }, live = { floors: [], working: [] };
    let view = { x: 40, y: 40, s: 1 };
    let dragging = false, stale = false;   // a redraw while a card is held would drop it: wait for the hand to let go
    const root = el('div', 'wb');
    root.setAttribute('aria-label', '白板：钉上来的卡片可以自由拖动');
    const canvas = el('div', 'wb-canvas');
    const empty = el('p', 'wb-empty', '在聊天里点消息旁边的 📌，就能把它钉到这里，再随手摆放。');
    root.append(canvas);
    host.append(root);

    // the view: where the board sits under the window and how large; kept with the board
    function paint() {
      canvas.style.transform = 'translate(' + Math.round(view.x) + 'px,' + Math.round(view.y) + 'px) scale(' + view.s + ')';
      root.style.backgroundSize = (18 * view.s) + 'px ' + (18 * view.s) + 'px';
      root.style.backgroundPosition = Math.round(view.x) + 'px ' + Math.round(view.y) + 'px';
      onZoom(view.s);
    }
    let keepTimer = null;
    function keepView() { clearTimeout(keepTimer); keepTimer = setTimeout(() => { board = { ...board, view }; save(store, folder, board); }, 250); }
    function zoomAt(next, cx, cy) {   // zoom around a point of the window (the pointer, or the middle)
      const r = root.getBoundingClientRect();
      const px = (cx ?? r.left + r.width / 2) - r.left, py = (cy ?? r.top + r.height / 2) - r.top;
      const s = zoomOf(next), k = s / view.s;
      view = { x: px - (px - view.x) * k, y: py - (py - view.y) * k, s };
      paint(); keepView();
    }
    function fit() {
      const cards = [...canvas.querySelectorAll('.wb-card')];
      if (!cards.length) { view = { x: 40, y: 40, s: 1 }; paint(); keepView(); return; }
      let x0 = Infinity, y0 = Infinity, x1 = 0, y1 = 0;
      for (const c of cards) { x0 = Math.min(x0, c.offsetLeft); y0 = Math.min(y0, c.offsetTop); x1 = Math.max(x1, c.offsetLeft + c.offsetWidth); y1 = Math.max(y1, c.offsetTop + c.offsetHeight); }
      const r = root.getBoundingClientRect(), pad = 48;
      const s = zoomOf(Math.min(1.25, (r.width - pad * 2) / Math.max(1, x1 - x0), (r.height - pad * 2) / Math.max(1, y1 - y0)));
      view = { x: (r.width - (x1 - x0) * s) / 2 - x0 * s, y: (r.height - (y1 - y0) * s) / 2 - y0 * s, s };
      paint(); keepView();
    }
    root.addEventListener('wheel', e => {
      e.preventDefault();
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) zoomAt(view.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
      else { view = { ...view, x: view.x - e.deltaX }; paint(); keepView(); }
    }, { passive: false });
    root.addEventListener('pointerdown', e => {   // drag the empty space: the whole board moves
      if (e.button !== 0 || e.target.closest('.wb-card')) return;
      e.preventDefault();
      const start = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
      root.setPointerCapture?.(e.pointerId);
      root.classList.add('is-panning');
      const move = ev => { view = { ...view, x: start.vx + ev.clientX - start.x, y: start.vy + ev.clientY - start.y }; paint(); };
      const up = () => { root.classList.remove('is-panning'); root.removeEventListener('pointermove', move); root.removeEventListener('pointerup', up); root.removeEventListener('pointercancel', up); keepView(); };
      root.addEventListener('pointermove', move); root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up);
    });
    root.tabIndex = -1;
    root.addEventListener('keydown', e => {
      if (e.target.closest('.wb-card') && e.key.startsWith('Arrow')) return;
      if (e.key === '+' || e.key === '=') { zoomAt(view.s * 1.2); e.preventDefault(); }
      else if (e.key === '-' || e.key === '_') { zoomAt(view.s / 1.2); e.preventDefault(); }
      else if (e.key === '0') { zoomAt(1); e.preventDefault(); }
    });

    function liveCards() {
      const prog = { id: 'live:progress', kind: 'live', title: '进度' };
      const body = el('div', 'wb-progress');
      for (const f of [...live.floors].filter(f => !f.virtual)) {
        const chip = el('span', 'wb-step t-' + (f.template || 'build') + ' ' + (f.tone || ''));
        chip.append(el('b', null, f.name), el('span', null, f.words || ''));
        body.append(chip);
      }
      if (!body.childElementCount) body.append(el('span', 'note', '还没有楼层'));
      const who = { id: 'live:who', kind: 'live', title: '谁在干活' };
      const list = el('div', 'wb-who');
      const busy = live.working || [];
      if (!busy.length) list.append(el('span', 'note', '现在没有人在干活'));
      for (const w of busy.slice(0, 4)) list.append(el('div', 'wb-who-row', w));
      return [[prog, body], [who, list], ...stepCards()];
    }
    // One card per floor with work on hand: the title of the request, the step it is on, one row per step.
    const STATE = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
    function stepCards() {
      return (live.floors || []).filter(f => f.id && f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length).slice(0, MAX_STEP_CARDS).map(f => {
        const st = f.steps;
        const item = { id: 'live:steps:' + f.id, kind: 'live', wide: true, title: (f.name || '') + (st.title ? ' · ' + st.title : '') };
        const body = el('div', 'wb-steps t-' + (f.template || 'build'));
        if (st.lead) body.append(el('p', 'wb-steps-lead', st.lead));
        if (st.swarm) body.append(el('p', 'wb-steps-swarm', st.swarm));
        const rows = el('ol', 'wb-steps-list');
        const shown = st.steps.slice(0, MAX_ROWS);
        for (const s of shown) {
          const state = STATE[s.state] ? s.state : 'todo';
          const row = el('li', 'wb-step-row ' + state + (s.part ? ' is-part' : ''));
          row.title = s.name + '：' + STATE[state] + (s.tag ? '，只给这一步的设定 ' + s.tag : '');
          row.append(el('span', 'wb-step-dot'), el('span', 'wb-step-name', s.name));
          const meta = [s.who, s.progressLabel && state === 'doing' ? s.progressLabel : ''].filter(Boolean).join(' · ');
          if (meta || s.tag) {   // under the name: who is on it, then the setting said for this step only
            const sub = el('span', 'wb-step-sub');
            if (meta) sub.append(el('span', 'wb-step-who', meta));
            if (s.tag) sub.append(el('span', 'wb-step-tag', s.tag));
            row.append(sub);
          }
          rows.append(row);
        }
        if (st.steps.length > shown.length) rows.append(el('li', 'wb-step-row more', '还有 ' + (st.steps.length - shown.length) + ' 步'));
        body.append(rows);
        if (st.tuning) body.append(el('p', 'wb-steps-tune', '整条需求：' + st.tuning));
        return [item, body];
      });
    }

    function card(item, body, index, steps = 0) {
      const c = el('article', 'wb-card' + (item.kind === 'live' ? ' is-live' : '') + (item.kind === 'decision' ? ' is-decision' : '') + (item.tone ? ' ' + item.tone : ''));
      c.dataset.id = item.id;
      c.tabIndex = 0;
      c.setAttribute('aria-roledescription', '可拖动的卡片');
      c.setAttribute('aria-label', (item.title || '卡片') + '，按方向键挪动');
      const p = placeOf(board, item.id, index, steps);
      c.style.left = p.x + 'px'; c.style.top = p.y + 'px'; c.style.width = (item.wide ? WS : W) + 'px';
      if (item.wide) c.classList.add('is-steps');
      const head = el('header', 'wb-card-head');
      head.append(el('span', 'wb-card-title', item.title || ''));
      if (item.kind !== 'live') {
        if (item.ref) {
          const go = el('button', 'wb-card-act');
          go.append(icon('arrow-up-right', '↗'));
          go.type = 'button'; go.title = '在聊天里看'; go.setAttribute('aria-label', '在聊天里看这条');
          go.addEventListener('click', e => { e.stopPropagation(); onOpen(item); });
          head.append(go);
        }
        const x = el('button', 'wb-card-act');
        x.append(icon('x', '×'));
        x.type = 'button'; x.title = '从白板上取下'; x.setAttribute('aria-label', '从白板上取下');
        x.addEventListener('click', e => { e.stopPropagation(); remove(item.id, c); });
        head.append(x);
      }
      c.append(head, body || el('p', 'wb-card-text', item.text || ''));
      drag(c, item.id);
      return c;
    }

    function remove(id, node) {
      board = unpin(board, id); save(store, folder, board);
      if (node && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
        node.classList.add('is-leaving');
        setTimeout(render, 200);
      } else render();
    }

    function place(id, x, y) {
      board = { ...board, at: { ...board.at, [id]: clamp(x, y) } };
      save(store, folder, board);
    }

    function drag(c, id) {
      c.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button, a, input')) return;
        e.preventDefault();
        const start = { x: e.clientX, y: e.clientY, left: c.offsetLeft, top: c.offsetTop };
        c.setPointerCapture?.(e.pointerId);
        c.classList.add('is-dragging');
        dragging = true;
        canvas.append(c);   // on top of the others while it moves
        const move = ev => {
          const p = clamp(start.left + (ev.clientX - start.x) / view.s, start.top + (ev.clientY - start.y) / view.s);
          c.style.left = p.x + 'px'; c.style.top = p.y + 'px';
        };
        const up = () => {
          c.removeEventListener('pointermove', move);
          c.removeEventListener('pointerup', up);
          c.removeEventListener('pointercancel', up);
          c.classList.remove('is-dragging');
          dragging = false;
          c.classList.add('is-landing');
          setTimeout(() => c.classList.remove('is-landing'), 260);
          place(id, c.offsetLeft, c.offsetTop);
          c.focus({ preventScroll: true });
          if (stale) { stale = false; render(); root.querySelector('.wb-card[data-id="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true }); }
        };
        c.addEventListener('pointermove', move);
        c.addEventListener('pointerup', up);
        c.addEventListener('pointercancel', up);
      });
      c.addEventListener('keydown', e => {
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!d) return;
        e.preventDefault();
        const s = STEP * (e.shiftKey ? 4 : 1);
        const p = clamp(c.offsetLeft + d[0] * s, c.offsetTop + d[1] * s);
        c.style.left = p.x + 'px'; c.style.top = p.y + 'px';
        place(id, p.x, p.y);
      });
    }

    let fresh = null;   // the pin that just landed: it settles in once
    function render() {
      if (dragging) { stale = true; return; }
      const live = liveCards();
      const stepsShown = live.filter(([item]) => item.id.startsWith('live:steps:')).length;
      let k = 0;
      const nodes = live.map(([item, body], i) => card(item, body, item.id.startsWith('live:steps:') ? k++ : i));
      board.pins.forEach((p, i) => {
        const n = card(p, null, i, stepsShown);
        if (p.id === fresh) n.classList.add('is-arriving');
        nodes.push(n);
      });
      fresh = null;
      empty.classList.toggle('below-steps', stepsShown > 0);   // the hint sits under the floors' 步骤 cards, not across them
      canvas.replaceChildren(...nodes, ...(board.pins.length ? [] : [empty]));
      paint();
    }

    return {
      update(nextFolder, nextLive) {
        if (nextFolder !== folder) { folder = nextFolder; board = load(store, folder); view = board.view || { x: 40, y: 40, s: 1 }; }
        const sig = JSON.stringify(nextLive);
        if (sig === JSON.stringify(live) && canvas.childElementCount) return;
        live = nextLive || { floors: [], working: [] };
        render();
      },
      pin(item) {
        board = pin(board, item);
        save(store, folder, board);
        fresh = String(item.id);
        render();
      },
      has: id => board.pins.some(p => p.id === id),
      zoomBy: k => zoomAt(view.s * k),
      zoomTo: s => zoomAt(s),
      fit,
      focus: () => root.focus({ preventScroll: true }),
      get zoom() { return view.s; },
      get pins() { return board.pins.slice(); },
    };
  }

  const api = { mount, load, save, pin, unpin, clamp, placeOf, keyOf, zoomOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Board = api;
})();

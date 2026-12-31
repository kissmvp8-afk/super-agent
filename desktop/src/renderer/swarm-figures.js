'use strict';
// Interactive figures are projections. They never start work, re-run a model, or feed the paper.
// Class prefix is `sw-`: step-flow.css already owns `.sf`, `.sf-bar` and `.sf-now`.
// A refresh of the same task and view keeps what is on screen and changes it in place, so a value moves
// instead of being redrawn; only a new view or a new task plays the entrance. The 任务关系 figure stays the same
// elements all along (map's update): a branch coming back is seen to come back.
(() => {
  const labels = { stream: '实时动态', map: '任务关系', replay: '执行回放', claims: '证据追溯' };
  const words = { done: '完成', returned: '已交回', working: '执行中', doing: '执行中', failed: '未交回', stuck: '受阻',
    wait: '等你处理', todo: '待开始', queued: '排队', cancelled: '已取消', unknown: '未回报', waiting: '待汇总', pending: '等回单' };
  const palette = { returned: 'green', done: 'green', failed: 'red', stuck: 'red', cancelled: 'red', wait: 'gold', working: 'blue', doing: 'blue' };
  const glyphs = {
    stream: 'M5 4v16 M12 8v12 M19 5v10 M5 9h7 M12 13h7',
    map: 'M3 9h6v6H3z M15 3h6v6h-6z M15 15h6v6h-6z M9 12h3V6h3 M12 12v6h3',
    replay: 'M4 6v5h5 M4 11a8.4 8.4 0 1 1 1.5 6 M12 8v5l3 2',
    claims: 'M5 3h10l4 4v5M5 3v18h7 M9 8h4 M9 12h2 M20 17a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M19 20l3 3',
    field: 'M3 3v18h18 M10 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M21 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M17 15a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
    worker: 'M3 7h18v13H3z M12 3v4 M8 12v2 M16 12v2 M10 17h4',
    merge: 'M3 5h4c6 0 4 7 10 7h4 M3 19h4c6 0 4-7 10-7 M17 8l4 4-4 4',
    doc: 'M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6 M9 16h5',
    code: 'M7 7l-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
    lab: 'M9 3h6 M10 3v7L4 20h16l-6-10V3 M8 14h8',
    ok: 'M4 12l5 5L20 6',
    bad: 'M12 5.5v8 M12 18v.2',
    play: 'M8 5.5v13l10.5-6.5z',
    pause: 'M8 5v14 M16 5v14',
    back: 'M15 5l-7 7 7 7',
    next: 'M9 5l7 7-7 7',
  };
  // Same curves as tokens.css (--ease-out, --ease-spring); the Web Animations API cannot read custom properties.
  const EASE = 'cubic-bezier(.33, 1, .68, 1)';
  const SPRING = 'linear(0, .041, .14, .266, .4, .528, .642, .74, .82, .883, .931, .965, .989, 1.005, 1.014, 1.019, 1.02, 1.019, 1.017, 1.015, 1.012, 1.01, 1.007, 1.005, 1)';
  const calm = () => typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches;
  function play(n, frames, opts = {}) {
    if (!n?.animate || calm()) return null;
    return n.animate(frames, { duration: 280, easing: EASE, fill: 'backwards', ...opts });
  }

  function html(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svg(parent, tag, attrs = {}, text) {
    const n = document.createElementNS('http://www.w3.org/2000/svg', tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    if (text != null) n.textContent = text;
    parent.append(n);
    return n;
  }
  function icon(parent, kind, x, y, scale = 1) {
    return svg(parent, 'path', { transform: 'translate(' + x + ' ' + y + ') scale(' + scale + ')', d: glyphs[kind],
      fill: kind === 'play' ? 'currentColor' : 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  }
  function glyph(kind, size = 16) {
    const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    s.setAttribute('viewBox', '0 0 24 24');
    s.setAttribute('width', size);
    s.setAttribute('height', size);
    s.setAttribute('aria-hidden', 'true');
    icon(s, kind, 0, 0);
    return s;
  }
  function button(label, action, active, cls = 'sw-button') {
    const n = html('button', cls, label);
    n.type = 'button';
    if (active != null) n.setAttribute('aria-pressed', String(active));
    n.onclick = action;
    return n;
  }
  // A segmented control whose white pill glides to the chosen segment. `memory` keeps where the pill
  // was, so a control rebuilt by a refresh starts from its old place instead of jumping in.
  function segmented(items, current, pick, memory, key, cls = '') {
    const box = html('div', 'sw-seg ' + cls);
    const pill = html('span', 'sw-pill');
    pill.setAttribute('aria-hidden', 'true');
    box.append(pill);
    const buttons = items.map(([id, label, symbol]) => {
      const b = button('', () => {
        if (id === current) return;
        current = id;
        pick(id);
        if (box.isConnected) place(true);
      }, id === current);
      if (symbol) b.append(glyph(symbol, 16));
      b.append(html('span', '', label));
      b.setAttribute('aria-label', label);
      b.dataset.id = id;
      box.append(b);
      return b;
    });
    function place(animate) {
      const b = buttons.find(x => x.dataset.id === current);
      for (const x of buttons) x.setAttribute('aria-pressed', String(x === b));
      if (!b || !box.isConnected) return;
      const to = { x: b.offsetLeft, w: b.offsetWidth };
      const from = memory[key];
      pill.style.width = to.w + 'px';
      pill.style.transform = 'translateX(' + to.x + 'px)';
      pill.style.opacity = '1';
      if (from && (animate || from.x !== to.x) && (from.x !== to.x || from.w !== to.w))
        play(pill, [{ transform: 'translateX(' + from.x + 'px) scaleX(' + (from.w / to.w) + ')' }, { transform: 'translateX(' + to.x + 'px)' }],
          { duration: 420, easing: SPRING, fill: 'none' });
      memory[key] = to;
    }
    requestAnimationFrame(() => place(false));
    if (typeof ResizeObserver === 'function') {
      const ro = new ResizeObserver(() => {
        if (!box.isConnected) { ro.disconnect(); return; }
        delete memory[key];
        place(false);
      });
      ro.observe(box);
    }
    return box;
  }
  let defSeq = 0;
  function picture(parent, height, label) {
    const wrap = html('div', 'sw-scroll');
    parent.append(wrap);
    return svg(wrap, 'svg', { viewBox: '0 0 720 ' + height, class: 'sw-chart', role: 'group', 'aria-label': label });
  }
  function setDim(el, opacity) {
    if (!el) return;
    el.style.opacity = String(opacity);
  }
  function modelDefs(g) {
    const id = 'sw-' + (++defSeq);
    const defs = svg(g, 'defs', {});
    const spec = svg(defs, 'radialGradient', { id: id + '-spec', cx: '32%', cy: '28%', r: '70%' });
    svg(spec, 'stop', { offset: '0%', 'stop-color': '#fff', 'stop-opacity': '.55' });
    svg(spec, 'stop', { offset: '48%', 'stop-color': '#fff', 'stop-opacity': '.12' });
    svg(spec, 'stop', { offset: '100%', 'stop-color': '#000', 'stop-opacity': '.16' });
    const shadow = svg(defs, 'filter', { id: id + '-dot', x: '-45%', y: '-45%', width: '190%', height: '190%' });
    svg(shadow, 'feDropShadow', { dx: 0, dy: 2, stdDeviation: 2.6, 'flood-color': '#000', 'flood-opacity': '.18' });
    const glow = svg(defs, 'filter', { id: id + '-ring', x: '-30%', y: '-30%', width: '160%', height: '160%' });
    svg(glow, 'feDropShadow', { dx: 0, dy: 1.5, stdDeviation: 3, 'flood-color': '#34c759', 'flood-opacity': '.28' });
    const ringGrad = svg(defs, 'linearGradient', { id: id + '-arc', x1: '0%', y1: '0%', x2: '100%', y2: '100%' });
    svg(ringGrad, 'stop', { offset: '0%', style: 'stop-color: var(--sw-green)' });
    svg(ringGrad, 'stop', { offset: '100%', style: 'stop-color: color-mix(in srgb, var(--sw-green) 76%, #fff)' });
    return { spec: 'url(#' + id + '-spec)', dotShadow: 'url(#' + id + '-dot)', ringGlow: 'url(#' + id + '-ring)', arcGrad: 'url(#' + id + '-arc)' };
  }
  function modelsSkeleton(parent) {
    const wrap = html('div', 'sw-scroll');
    wrap.style.minHeight = '282px';
    wrap.setAttribute('aria-hidden', 'true');
    const g = svg(wrap, 'svg', { viewBox: '0 0 720 282', class: 'sw-chart' });
    for (let n = 0; n <= 4; n++) rule(g, 69, 46 + n * 37, 436, 46 + n * 37, 'sw-rule is-faint');
    rule(g, 506, 24, 506, 258, 'sw-rule is-faint');
    const faint = 'fill: var(--sw-fill);';
    [[148, 128, 16], [268, 92, 12], [358, 162, 14]].forEach(([cx, cy, r]) => {
      svg(g, 'circle', { cx, cy, r, style: faint });
      svg(g, 'rect', { x: cx - 22, y: cy + r + 8, width: 44, height: 6, rx: 3, style: faint });
    });
    svg(g, 'rect', { x: 565, y: 30, width: 96, height: 10, rx: 5, style: faint });
    svg(g, 'circle', { cx: 613, cy: 118, r: 50, class: 'sw-ring-track' });
    svg(g, 'rect', { x: 583, y: 110, width: 60, height: 16, rx: 8, style: faint });
    svg(g, 'rect', { x: 571, y: 196, width: 84, height: 7, rx: 3.5, style: faint });
    svg(g, 'rect', { x: 561, y: 224, width: 104, height: 9, rx: 4.5, style: faint });
    parent.append(wrap);
  }
  function pick(g, name, fn, active) {
    g.setAttribute('tabindex', '0');
    g.setAttribute('role', 'button');
    g.setAttribute('aria-label', name);
    g.setAttribute('aria-pressed', String(active));
    svg(g, 'title', {}, name);
    g.onclick = fn;
    g.onkeydown = e => { if (['Enter', ' '].includes(e.key)) { e.preventDefault(); fn(); } };
  }
  function short(str, units) {
    let text = '', n = 0;
    for (const ch of String(str || '')) {
      n += ch.charCodeAt(0) < 128 ? 0.56 : 1;
      if (n > units) return text + '…';
      text += ch;
    }
    return text;
  }
  const txt = (g, x, y, s, cls = '', anchor = 'start') => svg(g, 'text', { x, y, class: cls, 'text-anchor': anchor }, s);
  const rule = (g, x1, y1, x2, y2, cls = 'sw-rule') => svg(g, 'line', { x1, y1, x2, y2, class: cls });
  // Wires: a finished hand-over is drawn in one stroke, along a running one a light travels, a queued one stays dotted.
  const wireKind = (tone, dotted) => (dotted ? 'is-dotted' : tone === 'blue' ? 'is-live' : 'is-solid');
  function wire(g, x, y, xx, yy, tone, dotted, i = 0) {
    const mid = (x + xx) / 2;
    const kind = wireKind(tone, dotted), d = 'M' + x + ' ' + y + ' C' + mid + ' ' + y + ' ' + mid + ' ' + yy + ' ' + (xx - 6) + ' ' + yy;
    const line = svg(g, 'g', { class: 'sw-wire sw-' + tone + ' ' + kind, style: '--i:' + i });
    svg(line, 'path', { d, ...(kind === 'is-solid' ? { pathLength: 1 } : {}) });
    svg(line, 'path', { d: 'M' + (xx - 6) + ' ' + (yy - 3.5) + 'l6 3.5-6 3.5z', class: 'sw-tip' });
    svg(line, 'path', { d, class: 'sw-comet', pathLength: 1 });
    return line;
  }
  // The same wire in another state, without taking it off the page. A finished one draws itself over the old line.
  function rewire(line, tone, dotted, delay = 0) {
    const kind = wireKind(tone, dotted), next = 'sw-wire sw-' + tone + ' ' + kind;
    if (!line || line.getAttribute('class') === next) return;
    const path = line.firstChild, wasDotted = line.classList.contains('is-dotted');
    line.setAttribute('class', next);
    if (kind === 'is-solid') path.setAttribute('pathLength', 1); else path.removeAttribute('pathLength');
    if (!wasDotted || kind !== 'is-solid') return;   // a line already there only takes its new colour
    play(path, [{ strokeDasharray: '1 1', strokeDashoffset: 1 }, { strokeDasharray: '1 1', strokeDashoffset: 0 }], { duration: 620, delay });
    play(line.querySelector('.sw-tip'), [{ opacity: 0 }, { opacity: 0, offset: .8 }, { opacity: 1 }], { duration: 620, delay });
    play(line.querySelector('.sw-comet'), [{ opacity: 1, strokeDashoffset: .16 }, { opacity: 1, strokeDashoffset: -1 }], { duration: 620, delay, fill: 'none' });
  }
  // Words that changed: they rise into place. Only a number in them moved on: it simply reads the new one.
  function reword(n, text) {
    const was = n.firstChild?.data ?? '';
    if (was === text) return;
    if (n.firstChild) n.firstChild.data = text; else n.append(text);
    const bare = t => t.replace(/[\d.]+/g, '');
    if (bare(was) !== bare(text)) play(n, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }]);
  }
  function node(g, x, y, w, title, sub, symbol, tone, fn, active = false, opts = {}) {
    const n = svg(g, 'g', { class: 'sw-node sw-' + tone, transform: 'translate(' + x + ' ' + (y - 26) + ')', style: '--i:' + (opts.i || 0) });
    if (opts.state) n.dataset.state = opts.state;
    if (opts.key != null) n.dataset.key = opts.key;
    const card = svg(n, 'g', { class: 'sw-card' });
    svg(card, 'rect', { x: -3, y: -3, width: w + 6, height: 58, rx: 15, class: 'sw-halo' });
    svg(card, 'rect', { width: w, height: 52, rx: 12, class: 'sw-surface' });
    svg(card, 'circle', { cx: 25, cy: 26, r: 16, class: 'sw-badge' });
    svg(card, 'circle', { cx: 25, cy: 26, r: 16, class: 'sw-spin', pathLength: 1 });
    icon(svg(card, 'g', { class: 'sw-glyph' }), symbol, 16, 17, .75);
    n.dataset.symbol = symbol;
    txt(card, 50, 23, short(title, (w - 62) / 13.5), 'sw-strong');
    svg(card, 'circle', { cx: 53, cy: 36.5, r: 2.6, class: 'sw-pip' });
    txt(card, 60, 40, short(sub, (w - 70) / 12), 'sw-sub');
    if (fn) pick(n, title + ' · ' + sub, fn, active);
    else svg(n, 'title', {}, title + ' · ' + sub);
    return n;
  }
  // The same card in another state: its colour carries over (CSS), its mark changes, and a card that came back or failed says so once.
  function restate(n, w, { title, sub, symbol, tone, state }) {
    const card = n.querySelector('.sw-card'), was = n.dataset.state;
    n.setAttribute('class', 'sw-node sw-' + tone);
    if (state) n.dataset.state = state; else delete n.dataset.state;
    reword(card.querySelector('.sw-strong'), short(title, (w - 62) / 13.5));
    reword(card.querySelector('.sw-sub'), short(sub, (w - 70) / 12));
    const full = title + ' · ' + sub;
    n.querySelector(':scope > title').textContent = full;
    if (n.hasAttribute('aria-label')) n.setAttribute('aria-label', full);
    if (n.dataset.symbol !== symbol) {
      n.dataset.symbol = symbol;
      const mark = card.querySelector('.sw-glyph');
      mark.replaceChildren();
      const path = icon(mark, symbol, 16, 17, .75);
      if (symbol === 'ok' && !calm()) {
        path.setAttribute('pathLength', 1);
        play(path, [{ strokeDasharray: '1 1', strokeDashoffset: 1 }, { strokeDasharray: '1 1', strokeDashoffset: 0 }], { duration: 360, delay: 80 });
      }
      play(mark, [{ transform: 'scale(.6)', opacity: 0 }, { transform: 'scale(1)', opacity: 1 }], { duration: 420, easing: SPRING });
    }
    if (was === state) return false;
    if (['returned', 'done'].includes(state)) {
      play(card, [{ transform: 'scale(1)' }, { transform: 'scale(1.03)', offset: .35 }, { transform: 'scale(1)' }], { duration: 520 });
      if (n.getAttribute('aria-pressed') !== 'true') play(card.querySelector('.sw-halo'), [{ opacity: .9, transform: 'scale(1)' }, { opacity: 0, transform: 'scale(1.035)' }], { duration: 760, fill: 'none' });
    } else if (['failed', 'stuck'].includes(state))
      play(card, [0, -4, 3.5, -2.5, 1.5, 0].map(x => ({ transform: 'translateX(' + x + 'px)' })), { duration: 440 });
    return true;
  }
  // The quiet line under a figure. Only what the figure itself cannot show goes here.
  function info(p, title, desc) {
    const line = html('div', 'sw-info');
    p.append(line);
    setInfo(line, title, desc, false);
    return line;
  }
  function setInfo(line, title, desc, animate = true) {
    const extra = [...line.querySelectorAll(':scope > .sw-button')];
    line.replaceChildren(html('b', '', title), html('span', '', desc || ''), ...extra);
    if (animate) play(line, [{ opacity: .35, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 220 });
  }
  function choose(g, selector, match) {
    for (const n of g.querySelectorAll(selector)) n.setAttribute('aria-pressed', String(match(n)));
  }
  const time = ms => ms < 1000 ? '< 1 秒' : (ms < 60000 ? Math.round(ms / 1000) + ' 秒' : (ms / 60000).toFixed(1) + ' 分钟');

  function dependencies(p, steps, state) {
    const g = picture(p, 56 + steps.length * 68, '模块依赖关系，箭头指向依赖该模块的后续任务');
    txt(g, 18, 28, '模块依赖', 'sw-title');
    txt(g, 700, 28, steps.length + ' 项  ·  箭头指向后续任务', 'sw-sub', 'end');
    const chosen = Math.min(state.node || 0, steps.length - 1);
    const y = i => 74 + i * 68, index = new Map(steps.map((s, i) => [s.part, i]));
    const edges = [];
    for (const [i, s] of steps.entries()) for (const key of s.after || []) {
      const j = index.get(key);
      if (j == null) continue;
      const x = Math.max(10, 136 - Math.abs(i - j) * 22);
      const edge = svg(g, 'g', { class: 'sw-edge', 'data-ends': i + ' ' + j });
      svg(edge, 'path', { d: 'M180 ' + y(j) + ' C' + x + ' ' + y(j) + ' ' + x + ' ' + y(i) + ' 174 ' + y(i),
        'stroke-dasharray': steps[j].state === 'done' ? 'none' : '4 3' });
      svg(edge, 'path', { d: 'M173 ' + (y(i) - 3.5) + 'l7 3.5-7 3.5z', class: 'sw-tip' });
      edges.push(edge);
    }
    const box = info(p, '', '');
    const nodes = [];
    const applySpotlight = k => {
      const related = new Set([k]);
      for (const e of edges) {
        const ends = e.dataset.ends.split(' ').map(Number);
        const on = ends.includes(k);
        e.classList.toggle('is-on', on);
        if (on) for (const idx of ends) related.add(idx);
        setDim(e, on ? 1 : 0.22);
      }
      nodes.forEach((n, idx) => setDim(n, related.has(idx) ? 1 : 0.48));
    };
    const focus = (k, animate) => {
      state.node = k;
      choose(g, '.sw-node', n => Number(n.dataset.key) === k);
      applySpotlight(k);
      const s = steps[k];
      setInfo(box, s.name, s.after?.length ? '依赖 ' + s.after.map(key => steps[index.get(key)]?.name || '未列出模块').join('、') : '无前置模块', animate);
    };
    steps.forEach((s, i) => {
      const n = node(g, 180, y(i), 365, s.name, [s.who, words[s.state]].filter(Boolean).join(' · '), 'code', palette[s.state] || 'gray',
        () => focus(i, true), i === chosen, { i, key: i, state: s.state });
      n.onpointerenter = () => applySpotlight(i);
      n.onpointerleave = () => applySpotlight(state.node);
      nodes.push(n);
      txt(g, 567, y(i) + 4, s.after?.length ? '依赖 ' + s.after.length + ' 个模块' : '无前置模块', 'sw-sub');
    });
    focus(chosen, false);
  }
  // What the 任务关系 figure shows of a task right now; null: nothing is divided yet.
  const after = [['find', '核验去重', '核对来源'], ['read', '读原文', '正在读'], ['judge', '综合判断', '权衡证据'], ['collision', '撞车检查', '比对前作']];
  function relations(item, who) {
    const { data, steps } = item, sv = item.plan?.swarmView;
    const review = data.review, search = data.search?.length;
    const lanes = sv?.lanes?.filter(x => x.label !== '空闲槽位');
    const children = review?.branches || (search ? data.search : lanes?.length ? lanes : data.calls);
    const parallel = children?.length > 0;
    const rows = (parallel ? children : steps).map(r => {
      const s = r.detail === '排队中' ? 'queued' : r.status || r.state || 'working';
      const by = r.who || (r.provider ? who(r) : r.output ? who(r.output) : r.run?.ai || '');
      const count = Number.isInteger(r.count) ? r.count + (review ? ' 条意见' : ' 条线索') : '';
      const off = s === 'cancelled' && !review && search;   // you stopped the survey: not a failure
      return { state: s, tone: off ? 'gray' : palette[s] || 'gray', title: [r.group, r.name || r.label || r.task].filter(Boolean).join(' · '),
        sub: [off ? '已停下' : words[s], by, r.best && '优选'].filter(Boolean).join(' · '),
        symbol: ['returned', 'done'].includes(s) ? 'ok' : ['failed', 'stuck'].includes(s) ? 'bad' : parallel ? 'worker' : 'doc',
        more: [r.previous && who({ provider: r.previous }) + ' 未交回，已转派', r.detail !== '排队中' && r.detail, count,
          r.elapsed != null && '用时 ' + time(r.elapsed), r.focus, r.summary, r.output?.detail, sv?.capReason].filter(Boolean).join(' · ')
          || [off ? '已停下' : words[s], by].filter(Boolean).join(' · ') };
    });
    const complete = rows.filter(r => ['returned', 'done'].includes(r.state)).length;
    const running = rows.filter(r => ['doing', 'working'].includes(r.state)).length;
    // Where the branches meet. For a survey it goes on by itself: checked, read, judged, compared with earlier work.
    const g = !review && search ? data.gather : null;
    const leg = after.find(x => x[0] === g?.stage) || after[0];
    const right = review ? review.editor.status : g ? g.status : item.room.done || sv?.status === 'done' ? 'done' : 'waiting';
    const title = review ? '责任编辑' : g ? (right === 'wait' ? '综合判断' : leg[1]) : search ? '核验去重' : sv?.scope?.includes('方案') ? '选取方案' : '交回本层';
    const sub = review?.status === 'completed' && right !== 'returned' ? '软件合并'
      : g && right === 'working' ? (g.stage === 'read' && g.total ? '已读 ' + (g.read || 0) + ' / ' + g.total : leg[2])
      : g && right === 'done' ? '已汇总' : g && right === 'cancelled' ? '已停下' : words[right] || '待汇总';
    return { parallel, rows, legs: g && { at: g.at, red: right === 'failed', now: right === 'working' },
      group: review ? '专家审稿' : search ? '联网检索' : sv?.scope || (parallel ? '正在执行' : '步骤顺序'),
      tally: [complete + ' 已交回', running && running + ' 执行中', rows.length + (parallel ? ' 项任务' : ' 个步骤')].filter(Boolean).join('  ·  '),
      gather: { title, sub, state: right, tone: g && right === 'cancelled' ? 'gray' : palette[right] || 'purple', symbol: ['returned', 'done'].includes(right) ? 'ok' : right === 'failed' ? 'bad' : 'merge' } };
  }
  // Returns update(item): true when the change was made on what is already drawn, false when it has to be drawn again.
  function map(p, item, state, who) {
    const modules = item.steps.filter(s => s.part?.startsWith('module:'));
    if (modules.length) { dependencies(p, modules, state); return null; }
    let view = relations(item, who);
    const { parallel, rows } = view;
    if (!rows.length) { info(p, '等待分工', '任务启动后，协调者、执行者和汇总去向会连在这里。'); return null; }
    const shape = v => JSON.stringify([v.parallel, v.group, Boolean(v.legs), v.rows.map(r => r.title)]);
    const drawn = shape(view);
    const picked = () => (state.node == null ? null : Math.min(state.node, view.rows.length - 1));
    const gap = 66, h = 50 + Math.max(3, rows.length) * gap, center = (h + 28) / 2;
    const y = i => center + (i - (rows.length - 1) / 2) * gap;
    const g = picture(p, h, view.group + '关系图');
    txt(g, 20, 28, view.group, 'sw-title');
    const tally = txt(g, 700, 28, view.tally, 'sw-sub', 'end');
    // Columns: coordinator 12–148, workers 200–500, gathering 552–708.
    const outTone = r => (r.tone === 'green' ? 'green' : 'gray');
    const rowWires = rows.map((r, i) => [
      (parallel || !i) ? wire(g, 148, center, 200, y(i), r.tone, r.tone === 'gray', i) : null,
      (parallel || i === rows.length - 1) ? wire(g, 500, y(i), 552, center, outTone(r), r.tone !== 'green', i + 2) : null,
    ]);
    if (!parallel) {
      // Vertical links point down, independently of the left-to-right fork connectors.
      for (let i = 1; i < rows.length; i++) {
        const yy = y(i) - 26;
        rule(g, 350, yy - 14, 350, yy - 3);
        svg(g, 'path', { d: 'M346.5 ' + (yy - 6) + 'l3.5 5 3.5-5z', class: 'sw-tip sw-muted' });
      }
    }
    node(g, 12, center, 136, parallel ? '协调者' : '起点', item.f.name, 'map', 'purple', null, false, { i: 0 });
    const meet = node(g, 552, center, 156, view.gather.title, view.gather.sub, view.gather.symbol, view.gather.tone, null, false, { i: rows.length + 1, state: view.gather.state });
    // The four steps after the search, as four short bars under the card.
    const legs = view.legs ? after.map(([, name], i) => {
      const bar = svg(g, 'rect', { x: 556 + i * 38, y: center + 33, width: 34, height: 3, rx: 1.5 });
      svg(bar, 'title', {}, name);
      return bar;
    }) : [];
    const pace = v => legs.forEach((bar, i) => bar.setAttribute('class', 'sw-leg' + (i < v.legs.at ? ' is-done' : i > v.legs.at ? '' : v.legs.red ? ' is-red' : v.legs.now ? ' is-now' : '')));
    pace(view);
    const box = info(p, '', '');
    const rowNodes = [];
    // Nobody picked one: all of them are lit, so whichever moves is seen. What is running never goes dark.
    const applySpotlight = k => {
      if (!parallel || rows.length < 2) return;
      view.rows.forEach((r, i) => {
        const on = k == null || i === k, busy = r.tone === 'blue';
        for (const w of rowWires[i]) setDim(w, on ? 1 : busy ? 0.6 : 0.24);
        setDim(rowNodes[i], on ? 1 : busy ? 0.8 : 0.56);
      });
    };
    const tell = animate => { const r = view.rows[picked() ?? 0]; setInfo(box, r.title, r.more, animate); };
    rows.forEach((r, i) => {
      const n = node(g, 200, y(i), 300, r.title, r.sub, r.symbol, r.tone, () => {
        state.node = i;
        choose(g, '.sw-node[role=button]', x => x === n);
        applySpotlight(i);
        tell(true);
      }, i === (picked() ?? 0), { i: i + 1, key: i, state: r.state });
      n.onpointerenter = () => applySpotlight(i);
      n.onpointerleave = () => applySpotlight(picked());
      rowNodes.push(n);
    });
    applySpotlight(picked());
    tell(false);
    return next => {
      if (!g.isConnected || next.steps.some(s => s.part?.startsWith('module:'))) return false;
      const now = relations(next, who);
      if (shape(now) !== drawn) return false;
      const before = view, chosen = picked() ?? 0;
      view = now;
      let landed = false;
      now.rows.forEach((r, i) => {
        const changed = restate(rowNodes[i], 300, r);
        rewire(rowWires[i][0], r.tone, r.tone === 'gray');
        rewire(rowWires[i][1], outTone(r), r.tone !== 'green', 180);
        if (changed && r.tone === 'green' && rowWires[i][1]) landed = true;
      });
      const turned = restate(meet, 156, now.gather);
      // the light of what just came back reaches the meeting point: it gives a little
      if (landed && !turned) play(meet.querySelector('.sw-card'), [{ transform: 'scale(1)' }, { transform: 'scale(1.035)', offset: .4 }, { transform: 'scale(1)' }], { duration: 420, delay: 760 });
      if (now.legs) pace(now);
      reword(tally, now.tally);
      if (before.rows[chosen].more !== now.rows[chosen].more) tell(before.rows[chosen].state !== now.rows[chosen].state);
      applySpotlight(g.querySelector('.sw-node[role=button]:hover') ? rowNodes.findIndex(n => n.matches(':hover')) : picked());
      return true;
    };
  }

  // Who did it, in the narrow column beside a track. The model is never cut off: the program's name shortens first, then goes
  // (the full words are in the box below the tracks).
  function brief(r, who, state) {
    const all = who(r) + ' · ' + state;
    if (!r.provider || !r.model) return short(all, 15);
    const model = r.model.split('/').pop(), app = who({ provider: r.provider });
    const inside = (app.match(/（(.+)）/) || [])[1];
    const names = [app, app.replace(/（.*）/, ''), inside].filter(Boolean).map(n => n + ' · ' + model + ' · ' + state);
    return names.find(n => short(n, 15) === n) || short(model, 14.5 - state.length) + ' · ' + state;
  }

  function replay(p, item, state, who) {
    const rows = item.data.history || [];
    if (!rows.length) return info(p, '没有可回放的调用', '开始任务后会保留最近 60 天的执行记录。较早版本没有记录的时间不会补猜。');
    if (item.data.historyUnavailable) p.append(html('p', 'sw-note', '本机回放文件不可用，当前记录可能无法保存。'));
    const events = [];
    rows.forEach((r, i) => {
      events.push({ i, at: r.queued, label: '派发' });
      if (r.start != null) events.push({ i, at: r.start, label: '开始' });
      for (const a of r.actions) events.push({ i, at: a.at, label: window.ToolWords.wordOf(a.name) + (a.count > 1 ? ' × ' + a.count : '') });
      if (r.end != null) events.push({ i, at: r.end, label: words[r.status] });
    });
    events.sort((a, b) => a.at - b.at);
    const lastAt = events[events.length - 1].at;
    const bar = html('div', 'sw-player');
    const toggle = html('button', 'sw-round');
    toggle.type = 'button';
    const face = playing => {
      toggle.replaceChildren(glyph(playing ? 'pause' : 'play', 18));
      toggle.setAttribute('aria-label', playing ? '暂停' : '播放');
      toggle.classList.toggle('is-playing', playing);
    };
    face(false);
    state.face = face;
    toggle.onclick = () => {
      if (state.playing) { state.stop(); return; }
      if (Number(cursor.value) >= events.length - 1) seek(0);
      state.playing = true;
      face(true);
      state.timer = setInterval(() => {
        if (!p.isConnected || p.closest('[hidden]') || Number(cursor.value) >= events.length - 1) state.stop();
        else seek(Number(cursor.value) + 1);
      }, 850);
    };
    const step = (kind, label, by) => {
      const b = html('button', 'sw-icon');
      b.type = 'button';
      b.setAttribute('aria-label', label);
      b.title = label;
      b.append(glyph(kind, 16));
      b.onclick = () => seek(+cursor.value + by);
      return b;
    };
    const cursor = html('input', 'sw-cursor');
    cursor.type = 'range'; cursor.min = '0'; cursor.max = String(events.length - 1); cursor.setAttribute('aria-label', '按事件回放');
    const stamp = html('span', 'sw-count');
    const draw = html('div', 'sw-frames');
    bar.append(toggle, step('back', '上一步', -1), step('next', '下一步', 1), cursor, stamp);
    p.append(bar, draw);
    let view = null;
    // One drawing per window of eight calls; moving the cursor only moves things inside it.
    function build(offset) {
      const left = draw.querySelector('.sw-scroll')?.scrollLeft || 0;
      draw.replaceChildren();
      const slice = rows.slice(offset, offset + 8);
      const first = Math.min(...slice.map(r => r.queued));
      const last = Math.max(first + 1, ...slice.map(r => r.end ?? lastAt));
      const pos = t => 226 + 466 * ((t - first) / (last - first));
      const bottom = 50 + slice.length * 50;
      const g = picture(draw, bottom + 14, '按开始和结束时间排列的执行轨道');
      const rpId = 'sw-rp-' + (++defSeq);
      const defs = svg(g, 'defs', {});
      const sheen = svg(defs, 'linearGradient', { id: rpId + '-sheen', x1: '0%', y1: '0%', x2: '0%', y2: '100%' });
      svg(sheen, 'stop', { offset: '0%', 'stop-color': '#fff', 'stop-opacity': '.28' });
      svg(sheen, 'stop', { offset: '55%', 'stop-color': '#fff', 'stop-opacity': '.04' });
      svg(sheen, 'stop', { offset: '100%', 'stop-color': '#000', 'stop-opacity': '.12' });
      const hGlow = svg(defs, 'filter', { id: rpId + '-glow', x: '-60%', y: '-20%', width: '220%', height: '140%' });
      svg(hGlow, 'feDropShadow', { dx: 0, dy: 1, stdDeviation: 2.2, 'flood-color': '#000', 'flood-opacity': '.18' });
      g.parentElement.scrollLeft = left;
      const ticks = [];
      for (let i = 0; i <= 4; i++) {
        const t = first + i * (last - first) / 4;
        const tx = pos(t);
        rule(g, tx, 40, tx, bottom, 'sw-rule is-faint');
        ticks.push({ x: tx, el: txt(g, tx, 26, new Date(t).toLocaleTimeString('zh-CN', { hour12: false }), 'sw-sub sw-tick', i === 4 ? 'end' : i === 0 ? 'start' : 'middle') });
      }
      txt(g, 16, 26, '调用 ' + (offset + 1) + '–' + (offset + slice.length) + ' / ' + rows.length, 'sw-sub');
      const lanes = slice.map((r, i) => {
        const n = offset + i, y = 66 + i * 50;
        const row = svg(g, 'g', { class: 'sw-lane', style: '--i:' + i });
        if (i % 2 === 0) svg(row, 'rect', { x: 6, y: y - 22, width: 708, height: 46, rx: 10, 'pointer-events': 'none',
          style: 'fill: var(--sw-fill); opacity: .34;' });
        svg(row, 'rect', { x: 6, y: y - 22, width: 708, height: 46, rx: 10, class: 'sw-lane-bg' });
        txt(row, 18, y - 3, short(r.name, 12.5), 'sw-strong');
        svg(row, 'circle', { cx: 21, cy: y + 11.5, r: 2.6, class: 'sw-pip' });
        const sub = txt(row, 28, y + 15, '', 'sw-sub');
        const x = pos(r.start ?? r.end ?? r.queued), end = pos(r.end ?? (r.status !== 'working' ? r.start ?? r.queued : last));
        const bw = Math.max(6, end - x);
        svg(row, 'rect', { x: pos(r.queued), y: y - 1, width: Math.max(2, x - pos(r.queued)), height: 2, rx: 1, class: 'sw-wait' });
        svg(row, 'rect', { x, y: y - 7, width: bw, height: 14, rx: 7, class: 'sw-plan' });
        const fill = svg(row, 'rect', { x, y: y - 7, width: bw, height: 14, rx: 7, class: 'sw-fill' });
        svg(row, 'rect', { x, y: y - 7, width: bw, height: 14, rx: 7, fill: 'url(#' + rpId + '-sheen)', 'pointer-events': 'none' });
        for (const a of r.actions) svg(row, 'circle', { cx: pos(a.at), cy: y, r: 2.8, class: 'sw-call' });
        pick(row, r.name + ' · ' + who(r), () => seek(events.findLastIndex(a => a.i === n)), false);
        return { r, n, row, sub, fill, x, end };
      });
      const head = svg(g, 'g', { class: 'sw-head' });
      svg(head, 'line', { x1: 0, y1: 40, x2: 0, y2: bottom, class: 'sw-head-line', style: 'filter: url(#' + rpId + '-glow)' });
      svg(head, 'circle', { cx: 0, cy: 40, r: 4.5, class: 'sw-head-knob' });
      const headPill = svg(head, 'g', { 'pointer-events': 'none' });
      svg(headPill, 'rect', { x: -30, y: 12, width: 60, height: 18, rx: 9,
        style: 'fill: var(--sw-label); filter: url(#' + rpId + '-glow);' });
      const headLabel = svg(headPill, 'text', { x: 0, y: 24.5, 'text-anchor': 'middle', class: 'sw-tick',
        style: 'fill: var(--sw-card); font-weight: 600;' }, '');
      const svgX = e => {
        const rect = g.getBoundingClientRect();
        return rect.width ? (e.clientX - rect.left) * (720 / rect.width) : 0;
      };
      const seekByX = sx => {
        const t = first + Math.max(0, Math.min(1, (sx - 226) / 466)) * (last - first);
        let best = 0, bestDist = Infinity;
        for (let idx = 0; idx < events.length; idx++) {
          const d = Math.abs(events[idx].at - t);
          if (d < bestDist) { bestDist = d; best = idx; }
        }
        seek(best, false);
      };
      let dragging = false, moved = false, lastDrag = false, downX = 0;
      g.style.touchAction = 'none';
      g.addEventListener('pointerdown', e => {
        const sx = svgX(e);
        lastDrag = false;
        if (sx < 226 || sx > 704) return;
        dragging = true;
        moved = false;
        downX = sx;
      });
      g.addEventListener('pointermove', e => {
        const sx = svgX(e);
        if (!dragging) { g.style.cursor = sx >= 226 && sx <= 704 ? 'ew-resize' : ''; return; }
        if (!moved && Math.abs(sx - downX) > 4) {
          moved = true;
          g.setPointerCapture?.(e.pointerId);
          head.style.transition = 'none';
        }
        if (moved) seekByX(sx);
      });
      const stopDrag = e => {
        if (!dragging) return;
        const wasMoved = moved;
        dragging = false;
        moved = false;
        lastDrag = wasMoved;
        if (wasMoved) {
          g.releasePointerCapture?.(e.pointerId);
          if (!calm()) head.style.transition = 'transform 240ms ' + EASE;
        } else if (!e.target.closest?.('.sw-lane')) {
          seekByX(svgX(e));
        }
      };
      g.addEventListener('pointerup', stopDrag);
      g.addEventListener('pointercancel', stopDrag);
      g.addEventListener('click', e => {
        if (lastDrag) { lastDrag = false; e.stopPropagation(); }
      }, true);
      return { offset, g, lanes, ticks, head, headPill, headLabel, pos, isDragging: () => dragging && moved };
    }
    const box = info(draw, '', '');
    function seek(index, animate = true) {
      const at = Math.max(0, Math.min(events.length - 1, index)), event = events[at];
      cursor.value = String(at);
      cursor.style.setProperty('--p', events.length > 1 ? at / (events.length - 1) : 1);
      state.cursor = at === events.length - 1 ? null : at;
      stamp.textContent = (at + 1) + ' / ' + events.length;
      const offset = Math.max(0, Math.min(event.i - 3, rows.length - 8));
      if (!view || view.offset !== offset) {
        const fresh = !!view;
        view = build(offset);
        draw.append(box);
        if (fresh) play(view.g, [{ opacity: 0 }, { opacity: 1 }], { duration: 200 });
        animate = false;
      }
      const reached = new Map();
      for (let i = 0; i <= at; i++) reached.set(events[i].i, events[i]);
      for (const { r, n, row, sub, fill, x, end } of view.lanes) {
        const current = reached.get(n);
        const final = current && current.at === r.end && current.label === words[r.status];
        const started = current && current.label !== '派发' && r.start != null;
        const s = final || (current && r.end == null && !['working', 'queued'].includes(r.status)) ? r.status : started ? 'working' : current ? 'queued' : 'todo';
        const isNow = event.i === n;
        row.setAttribute('class', 'sw-lane sw-' + (palette[s] || 'gray') + (isNow ? ' is-now' : ''));
        row.setAttribute('aria-pressed', String(isNow));
        sub.textContent = brief(r, who, words[s]);
        const ratio = started ? Math.max(0, Math.min(1, (Math.min(view.pos(event.at), end) - x) / Math.max(1, end - x))) : 0;
        fill.style.transform = 'scaleX(' + ratio + ')';
        fill.style.opacity = isNow ? '1' : '.86';
      }
      const hx = view.pos(event.at);
      if (!animate || view.isDragging() || calm()) view.head.style.transition = 'none';
      else view.head.style.transition = 'transform 240ms ' + EASE;
      view.head.style.transform = 'translateX(' + hx + 'px)';
      const pillShift = Math.max(256 - hx, Math.min(684 - hx, 0));
      view.headPill.setAttribute('transform', 'translate(' + pillShift + ' 0)');
      view.headLabel.textContent = new Date(event.at).toLocaleTimeString('zh-CN', { hour12: false });
      const clampedPx = hx + pillShift;
      for (const { x, el } of view.ticks) el.style.opacity = Math.abs(x - clampedPx) < 34 ? '.15' : '';
      if (!animate) for (const n of view.g.querySelectorAll('.sw-fill, .sw-head')) n.classList.add('is-still');
      else for (const n of view.g.querySelectorAll('.is-still')) n.classList.remove('is-still');
      const r = rows[event.i];
      setInfo(box, new Date(event.at).toLocaleString('zh-CN') + '  ·  ' + event.label,
        [r.name, who(r), r.end != null && r.end <= event.at && r.start != null && '用时 ' + time(r.end - r.start),
          r.more && '另有 ' + r.more + ' 个未展开的动作'].filter(Boolean).join(' ｜ '), animate);
    }
    cursor.oninput = () => seek(+cursor.value);
    seek(state.cursor ?? events.length - 1, false);
    if (state.resume && state.cursor != null) toggle.click();
    state.resume = false;
    p.append(html('p', 'sw-note', '轨道长度按实际耗时绘制，圆点是工具调用。「已交回」表示模型已返回，内容仍需核查。'));
  }

  // The state of what is shown, top right of a figure.
  function stamp(g, tone, words) {
    const pw = Math.max(64, [...words].reduce((n, ch) => n + (ch.charCodeAt(0) < 128 || ch === '·' ? 7 : 13), 22));
    const badge = svg(g, 'g', { class: 'sw-' + tone, 'pointer-events': 'none' });
    svg(badge, 'rect', { x: 708 - pw, y: 14, width: pw, height: 22, rx: 11,
      style: 'fill: color-mix(in srgb, var(--tone) 14%, transparent); stroke: color-mix(in srgb, var(--tone) 38%, transparent); stroke-width: 1;' });
    svg(badge, 'circle', { cx: 708 - pw + 11, cy: 25, r: 3, style: 'fill: var(--tone);' });
    svg(badge, 'text', { x: 708 - pw + 19, y: 28.5, class: 'sw-tick',
      style: 'fill: var(--ink); font-weight: 600;' }, words);
  }
  // 证据追溯, both ways: from a sentence to what it rests on, and from a source or a measurement to every sentence that cites it.
  function claims(p, item, state, redraw, open, floors) {
    const all = item.data.claims || [], index = item.data.evidence;
    if (index?.entries.length || index?.unknown.missing.length) {
      const bar = html('div', 'sw-bar');
      bar.append(segmented([['sentence', '从原句查依据'], ['evidence', '从依据查原句']], state.from || 'sentence', id => { state.from = id; redraw(true); }, state.pills, 'from'));
      p.append(bar);
      if (state.from === 'evidence') return cited(p, all, index, state, redraw, open, floors);
    }
    if (!all.length) return info(p, '本任务没有正文核查记录', '选择已核查的论文章节所在任务，即可从原句追溯到引用和实测记录。');
    const idx = Math.min(state.claim || 0, all.length - 1), c = all[idx];
    const field = html('label', 'sw-select');
    const picker = html('select', 'sw-picker');
    picker.setAttribute('aria-label', '选择需要追溯的论断');
    all.forEach((v, i) => picker.append(html('option', '', (i + 1) + ' · ' + v.chapter + ' ／ ' + short(v.text, 40))));
    picker.selectedIndex = idx;
    picker.onchange = () => { state.claim = picker.selectedIndex; state.link = 0; redraw(true); };
    field.append(picker, glyph('next', 14));
    p.append(field);
    const links = c.links.length ? c.links : [{ id: '缺失', title: '未标注证据编号', type: '待补证据', missing: true }];
    const selected = Math.min(state.link || 0, links.length - 1);
    const gap = 80, h = Math.max(254, 70 + links.length * gap), g = picture(p, h, '论文原句到来源、实测与版本的证据链');
    ['正文论断', '引用与实测', '原始依据'].forEach((s, i) => txt(g, [20, 262, 512][i], 30, s, 'sw-caption'));
    [229, 480].forEach(vx => {
      const sep = rule(g, vx, 42, vx, h - 18, 'sw-rule is-faint');
      sep.style.opacity = '.45';
    });
    const center = (h + 36) / 2;
    const statusTone = c.decision === 'BLOCK' ? 'red' : c.verified ? 'green' : 'gold';
    const decision = ({ BLOCK: '核查未通过', REVIEW: '需人工复核', ALLOW: c.verified ? '有核查记录' : '待确认版本' })[c.decision] || '待核查';
    stamp(g, statusTone, decision);
    const y = i => center + (i - (links.length - 1) / 2) * gap;
    const box = html('div', 'sw-info');
    const chains = [];
    const applySpotlight = k => {
      chains.forEach(([w1, w2, n1, n2], idx) => {
        const on = idx === k;
        if (links.length > 1) {
          [w1, w2, n1, n2].forEach(el => setDim(el, on ? 1 : 0.28));
        }
        for (const w of [w1, w2]) {
          const path = w?.querySelector('path');
          if (path) path.style.strokeWidth = on ? '2.2' : '1.4';
        }
      });
    };
    const focus = (k, animate) => {
      state.link = k;
      choose(g, '.sw-node[role=button]', n => Number(n.dataset.key) === k);
      applySpotlight(k);
      const v = links[k];
      box.replaceChildren();
      setInfo(box, v.id + ' · ' + v.type, [v.title, v.excerpt, v.version].filter(Boolean).join(' ｜ '), animate);
      if (v.request && floors.some(f => f.template === 'research' && f.rooms.some(r => r.id === v.request)))
        box.append(button('打开实验', () => open(v.request), null, 'sw-button sw-link'));
      if (index?.entries.some(e => e.direct > 1 && e.ids.includes(v.id)))
        box.append(button('还有哪些原句用到它', () => { state.from = 'evidence'; state.evidence = v.id; state.hit = 0; redraw(true); }, null, 'sw-button sw-link'));
    };
    links.forEach((v, i) => {
      const ref = v.id.startsWith('S'), tone = v.missing ? 'red' : ref ? 'blue' : 'green';
      const w1 = wire(g, 200, center, 258, y(i), tone === 'blue' ? 'blue-still' : tone, v.missing, i);
      const w2 = wire(g, 452, y(i), 508, y(i), tone === 'blue' ? 'blue-still' : tone, v.missing || (!ref && !v.version), i + 1);
      const n1 = node(g, 258, y(i), 194, v.id + ' · ' + v.type, v.title, ref ? 'doc' : 'lab', tone, () => focus(i, true), selected === i, { i: i + 1, key: i });
      const tail = ref ? v.excerpt || '缺少核对引文' : v.version || '未记录版本';
      const n2 = node(g, 508, y(i), 200, ref ? '核对引文' : '版本或记录编号', tail, ref ? 'claims' : 'code',
        !v.version && !ref ? 'gray' : tone, () => focus(i, true), selected === i, { i: i + 2, key: i });
      for (const n of [n1, n2]) {
        n.onpointerenter = () => applySpotlight(i);
        n.onpointerleave = () => applySpotlight(state.link);
      }
      chains.push([w1, w2, n1, n2]);
    });
    node(g, 12, center, 188, c.chapter, decision, 'doc', statusTone, null, false, { i: 0 });
    const quote = html('blockquote', 'sw-quote sw-' + statusTone);
    quote.style.borderLeft = '3px solid var(--tone)';
    quote.append(html('b', '', decision), html('span', '', c.text + (c.reason ? ' · ' + c.reason : '')));
    p.append(quote, box);
    focus(selected, false);
  }

  const chapterOf = c => '第 ' + c.section + ' 章 · ' + c.chapter;
  function cited(p, all, index, state, redraw, open, floors) {
    const { entries, unknown } = index;
    const toSentence = i => { state.from = 'sentence'; state.claim = i; state.link = 0; redraw(true); };
    const at = entries.findIndex(e => e.ids.includes(state.evidence));
    const e = entries[at] || entries.find(x => x.direct) || entries[0];
    if (e) {
      const field = html('label', 'sw-select');
      const picker = html('select', 'sw-picker');
      picker.setAttribute('aria-label', '选择要反查的文献或实测');
      for (const [kind, label] of [['source', '文献'], ['fact', '实测'], ['record', '实测记录']]) {
        const rows = entries.filter(x => x.kind === kind);
        if (!rows.length) continue;
        const group = html('optgroup');
        group.label = label;
        for (const x of rows) {
          const o = html('option', '', x.ids.join('、') + ' · ' + short(x.title, 34) + '（' + (x.direct ? x.direct + ' 句' : x.tables.length ? '只在表里' : '没用到') + '）');
          o.value = x.id;
          group.append(o);
        }
        picker.append(group);
      }
      picker.value = e.id;
      picker.onchange = () => { state.evidence = picker.value; state.hit = 0; redraw(true); };
      field.append(picker, glyph('next', 14));
      p.append(field);
      // The sentences, then the result tables that print this number.
      const rows = [...e.hits.map(h => ({ claim: h.claim, c: all[h.claim], where: h.where })), ...e.tables.map(place => ({ place, where: [place] }))];
      const gap = 66, h = Math.max(190, 60 + Math.max(1, rows.length) * gap), center = (h + 36) / 2, y = i => center + (i - (rows.length - 1) / 2) * gap;
      const g = picture(p, h, '从一条依据到引用它的每一句');
      ['选定的依据', '受影响的原句', '出处'].forEach((t, i) => txt(g, [20, 262, 512][i], 30, t, 'sw-caption'));
      [229, 480].forEach(x => { rule(g, x, 42, x, h - 18, 'sw-rule is-faint').style.opacity = '.45'; });
      stamp(g, e.direct ? 'gold' : 'gray', e.direct ? e.direct + ' 句 · ' + e.chapters + '/' + index.total + ' 章' : '没有用到');
      const tone = e.kind === 'source' ? 'blue' : 'green';
      const quote = html('blockquote', 'sw-quote sw-' + tone);
      quote.style.borderLeft = '3px solid var(--tone)';
      const box = html('div', 'sw-info');
      const focus = (k, animate) => {
        state.hit = k;
        choose(g, '.sw-node[role=button]', n => Number(n.dataset.key) === k);
        const r = rows[k];
        quote.hidden = !r;
        quote.replaceChildren(...(r ? [html('b', '', r.c ? chapterOf(r.c) : '结果表'), html('span', '', r.c ? r.c.text : r.place)] : []));
        setInfo(box, e.ids.join('、') + ' · ' + e.type, [e.title, e.bare && '只有网址，没有题名', r?.where.join('、')].filter(Boolean).join(' ｜ '), animate);
        for (const b of box.querySelectorAll('.sw-button')) b.remove();
        if (r?.c) box.append(button('看这一句的全部依据', () => toSentence(r.claim), null, 'sw-button sw-link'));
        if (e.request && floors.some(f => f.template === 'research' && f.rooms.some(room => room.id === e.request)))
          box.append(button('打开实验', () => open(e.request), null, 'sw-button sw-link'));
      };
      const chosen = Math.min(state.hit || 0, Math.max(0, rows.length - 1));
      rows.forEach((r, i) => {
        const spot = r.where.join('、') || (e.kind === 'source' ? '没写页码、表号或图号' : e.version || '未记录版本');
        const found = r.where.length || (e.kind !== 'source' && e.version);
        const wireTone = tone === 'blue' ? 'blue-still' : tone;
        wire(g, 200, center, 258, y(i), wireTone, false, i);
        wire(g, 452, y(i), 508, y(i), wireTone, !found, i + 1);
        node(g, 258, y(i), 194, r.c ? chapterOf(r.c) : '结果表', r.c ? r.c.text.replace(/〔[SF]\d+〕/g, '') : r.place, 'doc', r.c?.decision === 'BLOCK' ? 'red' : 'gold', () => focus(i, true), i === chosen, { i: i + 1, key: i });
        node(g, 508, y(i), 200, e.kind === 'source' ? '页、表、图' : r.where.length ? '原始记录' : '版本或记录编号', spot, e.kind === 'source' ? 'claims' : 'code', found ? tone : 'gray', () => focus(i, true), i === chosen, { i: i + 2, key: i });
      });
      node(g, 12, center, 188, e.ids.join('、') + ' · ' + e.type, e.title, e.kind === 'source' ? 'doc' : 'lab', tone, null, false, { i: 0 });
      p.append(quote, box);
      focus(chosen, false);
    }
    // What this figure cannot answer for is said, not left out.
    const chapters = list => '第 ' + list.map(c => c.section).join('、') + ' 章';
    const lines = [
      ...unknown.missing.map(m => [m.id + ' 没有登记，' + m.claims.length + ' 句在引用', m.claims[0]]),
      ...unknown.unregistered.map(i => [chapterOf(all[i]) + '：「' + short(all[i].text, 40) + '」没标依据编号', i]),
      ...(unknown.unchecked.length ? [[chapters(unknown.unchecked) + '的最新正文还没核查完，只按编号列出']] : []),
      ...(unknown.unwritten.length ? [[chapters(unknown.unwritten) + '还没有正文']] : []),
    ];
    if (!lines.length) return;
    const rest = html('details', 'co-thread');
    rest.open = Boolean(state.unknown);
    rest.ontoggle = () => { state.unknown = rest.open; };
    rest.append(html('summary', '', '说不准的 ' + lines.length + ' 处'));
    for (const [words, claim] of lines) {
      const line = html('div', 'sw-info');
      line.append(html('span', '', words));
      if (claim != null) line.append(button('看原句', () => toSentence(claim), null, 'sw-button sw-link'));
      rest.append(line);
    }
    p.append(rest);
  }

  const tasks = { research: '路线图', coder: '实验代码', analysis: '结果分析' };
  const dotColors = ['blue', 'green', 'purple', 'gold', 'pink'];
  function models(p, state, redraw, who, samples) {
    const controls = html('div', 'sw-bar');
    p.append(controls);
    const report = state.report;
    state.showReport = () => { if (p.isConnected) redraw(true); };
    async function action(op) {
      if (state.loading) return;
      state.loading = true;
      try {
        state.report = await samples(op);
        if (op !== 'view') state.community = op === 'community';
        if (op !== 'view') state.peers = op === 'import' && state.report.count > 0;
        state.error = '';
      } catch (e) { state.error = e.message; }
      finally { state.loading = false; state.showReport(); }
    }
    if (!report && !state.error) {
      controls.append(html('span', 'sw-note sw-loading', '正在读取本机统计…'));
      modelsSkeleton(p);
      void action('view');
      return;
    }
    if (state.error) {
      const retry = button(state.loading ? '读取中…' : '重新读取', () => {
        if (state.loading) return;
        retry.disabled = true;
        retry.textContent = '读取中…';
        void action('view');
      }, null, 'sw-button sw-link');
      retry.disabled = !!state.loading;
      info(p, '读取或交换未完成', state.error).append(retry);
    }
    if (!report) return;
    const source = state.community ? report.community || [] : state.peers ? report.others : report.mine;
    const kind = state.kind || source[0]?.kind || 'research';
    controls.append(segmented(Object.entries(tasks), kind, id => { state.kind = id; state.model = 0; redraw(); }, state.pills, 'kind'),
      html('span', 'sw-space'),
      segmented([['mine', '本机'], ['peers', '同伴 · ' + report.count], ['community', '社区 · ' + (report.community?.length || 0)]], state.community ? 'community' : state.peers ? 'peers' : 'mine',
        id => { state.community = id === 'community'; state.peers = id === 'peers'; state.model = 0; redraw(); }, state.pills, 'source'));
    const rows = source.filter(x => x.kind === kind);
    const i = Math.min(state.model || 0, rows.length - 1), current = rows[i];
    const keyOf = r => r.provider + '|' + r.model;
    const g = picture(p, 282, '横轴为平均调用时间，纵轴为用户满意率，圆面积反映评价数');
    const defs = modelDefs(g);
    const max = Math.max(10, ...rows.map(r => Math.ceil(r.ms / (r.runs || 1) / 10000) * 10));
    const maxVotes = Math.max(1, ...rows.map(r => r.votes));
    const px = r => r.runs ? 69 + 367 * r.ms / r.runs / 1000 / max : 470;
    const py = r => r.votes ? 46 + 148 * (1 - r.positive / r.votes) : 226;
    const AXIS_TOP = 236;   // baseline of the lowest label that still clears the tick numbers drawn at y 250
    // Spread bubbles that fall on the same or very close coordinate so dots and labels do not stack.
    const pos = rows.map(r => ({ x: px(r), y: py(r) }));
    const buckets = new Map();
    pos.forEach((pt, j) => {
      const bkey = Math.round(pt.x / 18) + ',' + Math.round(pt.y / 18);
      if (!buckets.has(bkey)) buckets.set(bkey, []);
      buckets.get(bkey).push(j);
    });
    for (const group of buckets.values()) {
      if (group.length < 2) continue;
      group.forEach((j, k) => {
        const pt = pos[j];
        if (pt.y >= 200) {
          // Near the bottom axis, stagger upward so labels do not collide on flip.
          const dy = k === 0 ? 0 : k === 1 ? -22 : -64 - (k - 2) * 32;
          pt.y = Math.max(46, pt.y + dy);
        } else if (pt.x > 420) {
          // Right-edge column stays inside the divider; stagger vertically.
          const mid = (group.length - 1) / 2;
          pt.y = Math.min(226, Math.max(46, pt.y + (k - mid) * 32));
        } else {
          const mid = (group.length - 1) / 2;
          const dx = (k - mid) * 24;
          const dy = (k % 2 ? -1 : 1) * Math.min(16, Math.abs(k - mid) * 14);
          pt.x = Math.min(488, Math.max(69, pt.x + dx));
          pt.y = Math.min(226, Math.max(46, pt.y + dy));
        }
      });
    }
    const curPos = current ? pos[i] : null;
    const hideY = yy => curPos && current.votes && Math.abs(yy - curPos.y) < 14;
    const hideX = xx => curPos && current.runs && Math.abs(xx - curPos.x) < 24;
    const yTicks = [], xTicks = [];
    txt(g, 18, 24, '满意率', 'sw-title');
    txt(g, 436, 270, '平均调用耗时（秒）', 'sw-sub', 'end');
    for (let n = 0; n <= 4; n++) {
      const yy = 46 + n * 37, x = 69 + 367 * n / 4;
      rule(g, 69, yy, 436, yy, 'sw-rule is-faint');
      const ty = txt(g, 56, yy + 4, (100 - n * 25) + '%', 'sw-sub sw-tick', 'end');
      if (hideY(yy)) ty.style.opacity = '.15';
      yTicks.push({ v: yy, el: ty });
      const tx = txt(g, x, 250, String(max * n / 4), 'sw-sub sw-tick', 'middle');
      if (hideX(x)) tx.style.opacity = '.15';
      xTicks.push({ v: x, el: tx });
    }
    const unrated = txt(g, 56, 230, '未评', 'sw-sub sw-tick', 'end');
    if (hideY(226)) unrated.style.opacity = '.15';
    yTicks.push({ v: 226, el: unrated });
    const unknown = txt(g, 470, 250, '未知', 'sw-sub sw-tick', 'middle');
    if (hideX(470)) unknown.style.opacity = '.15';
    xTicks.push({ v: 470, el: unknown });
    rule(g, 506, 24, 506, 258, 'sw-rule is-faint');
    // Arriving at this view sweeps the ring from zero and lets the bubbles land; a later change moves them from where they were.
    const arriving = p.classList.contains('sw-enter');
    const before = arriving ? {} : state.dots || {};
    const prior = arriving ? 0 : state.ring;
    const guide = current ? svg(g, 'path', { d: 'M69 ' + pos[i].y + 'H' + pos[i].x + 'V236', class: 'sw-guide' }) : null;
    const makePill = () => {
      const grp = svg(g, 'g', { 'pointer-events': 'none', style: 'display: none;' });
      if (!calm()) grp.style.transition = 'opacity 180ms ' + EASE;
      const rect = svg(grp, 'rect', { y: -8.5, height: 17, rx: 8.5, style: 'fill: var(--sw-label); opacity: .9;' });
      const label = svg(grp, 'text', { x: 0, y: 3.5, 'text-anchor': 'middle', class: 'sw-tick',
        style: 'fill: var(--sw-card); font-weight: 600;' }, '');
      return { grp, rect, label };
    };
    const updatePill = (pl, cx, cy, text) => {
      if (!text) { pl.grp.style.display = 'none'; return; }
      const w = Math.max(30, text.length * 6.8 + 10);
      pl.rect.setAttribute('x', String(-w / 2));
      pl.rect.setAttribute('width', String(w));
      pl.label.textContent = text;
      pl.grp.setAttribute('transform', 'translate(' + cx + ' ' + cy + ')');
      pl.grp.style.display = '';
    };
    const yPill = current ? makePill() : null;
    const xPill = current ? makePill() : null;
    if (current) {
      if (current.votes) updatePill(yPill, 42, pos[i].y, Math.round(100 * current.positive / current.votes) + '%');
      if (current.runs) updatePill(xPill, pos[i].x, 246, (current.ms / current.runs / 1000).toFixed(1) + 's');
      txt(g, 613, 40, short(who(current), 14), 'sw-strong sw-big-name', 'middle');
      const ratio = current.checks ? current.passed / current.checks : null;
      svg(g, 'circle', { cx: 613, cy: 118, r: 50, class: 'sw-ring-track' });
      const value = txt(g, 613, 124, ratio == null ? '暂无' : Math.round(100 * ratio) + '%', 'sw-value', 'middle');
      if (ratio != null) {
        const arc = svg(g, 'circle', { cx: 613, cy: 118, r: 50, pathLength: 100, class: 'sw-ring', transform: 'rotate(-90 613 118)',
          'stroke-dasharray': '100 100', 'stroke-dashoffset': String(100 - 100 * ratio),
          style: 'stroke: ' + defs.arcGrad + '; filter: ' + defs.ringGlow });
        const from = prior == null ? 0 : prior;
        if (from !== ratio) {
          play(arc, [{ strokeDashoffset: 100 - 100 * from }, { strokeDashoffset: 100 - 100 * ratio }], { duration: 640, easing: EASE, fill: 'none' });
          if (!calm()) {
            const t0 = performance.now();
            const tick = now => {
              const k = Math.min(1, (now - t0) / 640), e = 1 - Math.pow(1 - k, 3);
              if (!value.isConnected) return;
              value.textContent = Math.round(100 * (from + (ratio - from) * e)) + '%';
              if (k < 1) requestAnimationFrame(tick);
            };
            requestAnimationFrame(tick);
          }
        }
      }
      state.ring = ratio;
      txt(g, 613, 144, '复核通过', 'sw-sub', 'middle');
      txt(g, 613, 204, '复核记录 ' + current.checks + ' 份', 'sw-sub', 'middle');
      txt(g, 613, 234, current.runs ? '约 ¥' + (current.cents / current.runs / 100).toFixed(2) + ' / 次' : '暂无耗时与估算', 'sw-strong', 'middle');
    } else { state.ring = null; txt(g, 249, 120, '尚无这类记录', 'sw-strong', 'middle'); }
    const pickModel = j => { state.model = j; redraw(); };
    const after = {};
    const layer = svg(g, 'g', {});
    const labelLayer = svg(g, 'g', { 'pointer-events': 'none' });
    const dotRefs = [];
    const preview = target => {
      if (!current || !rows[target]) return;
      const r = rows[target], pt = pos[target];
      guide.setAttribute('d', 'M69 ' + pt.y + 'H' + pt.x + 'V236');
      updatePill(yPill, 42, pt.y, r.votes ? Math.round(100 * r.positive / r.votes) + '%' : '');
      updatePill(xPill, pt.x, 246, r.runs ? (r.ms / r.runs / 1000).toFixed(1) + 's' : '');
      for (const t of yTicks) t.el.style.opacity = r.votes && Math.abs(t.v - pt.y) < 14 ? '.15' : '';
      for (const t of xTicks) t.el.style.opacity = r.runs && Math.abs(t.v - pt.x) < 24 ? '.15' : '';
      for (const ref of dotRefs) {
        const on = ref.j === target;
        ref.ring.style.opacity = on ? '1' : '0';
        ref.ring.style.fill = on ? 'color-mix(in srgb, var(--tone) 14%, transparent)' : '';
        ref.ring.style.transform = on && !calm() ? 'scale(1.06)' : '';
        ref.fill.style.opacity = on ? '1' : '.86';
        ref.lbl.style.fill = on ? 'var(--sw-label)' : '';
        ref.lbl.style.fontWeight = on ? '600' : '';
      }
    };
    const order = rows.map((r, j) => j).sort((a, b) => (a === i) - (b === i));
    for (const j of order) {
      const r = rows[j], key = keyOf(r), color = dotColors[j % dotColors.length];
      const { x, y } = pos[j], size = 9 + 11 * Math.sqrt(r.votes / maxVotes);
      const active = i === j;
      const dot = svg(layer, 'g', { class: 'sw-dot sw-' + color, style: 'transform: translate(' + x + 'px, ' + y + 'px)' });
      dot.dataset.key = key;
      const ring = svg(dot, 'circle', { r: size + 5, class: 'sw-dot-ring',
        style: active ? 'opacity: 1; fill: color-mix(in srgb, var(--tone) 14%, transparent)' : '' });
      if (!calm()) ring.style.transition = 'opacity 180ms ' + EASE + ', transform 220ms ' + SPRING;
      const fill = svg(dot, 'circle', { r: size, class: 'sw-dot-fill', style: 'filter: ' + defs.dotShadow + (active ? '; opacity: 1' : '; opacity: .86') });
      svg(dot, 'circle', { r: size, fill: defs.spec, 'pointer-events': 'none' });
      // The name sits under its bubble, so neighbours on one row never write over each other. Near the axis (the 未评 row, a
      // low score) it goes above instead: at 1280 wide 「ChatGPT（Codex）…」 sat on the 2.5 tick (17th run). Ticks start at y 240.
      const below = y + size + 15 <= AXIS_TOP;
      const nearRight = x > 420;
      const lx = nearRight ? -size - 4 : 0;
      const ly = below ? size + 15 : -size - 7;
      const lbl = txt(labelLayer, x + lx, y + ly, short(who(r), 10), 'sw-dot-label', nearRight ? 'end' : 'middle');
      lbl.setAttribute('style', 'paint-order: stroke; stroke: var(--sw-bg); stroke-width: 3px; stroke-linejoin: round;' +
        (active ? ' fill: var(--sw-label); font-weight: 600;' : ''));
      dotRefs.push({ j, ring, fill, lbl });
      dot.onpointerenter = () => preview(j);
      dot.onpointerleave = () => preview(i);
      pick(dot, who(r), () => pickModel(j), active);
      after[key] = { x, y };
      const was = before[key];
      if (was && (was.x !== x || was.y !== y))
        play(dot, [{ transform: 'translate(' + was.x + 'px, ' + was.y + 'px)' }, { transform: 'translate(' + x + 'px, ' + y + 'px)' }],
          { duration: 560, easing: SPRING, fill: 'none' });
      else if (!was) play(dot, [{ opacity: 0, transform: 'translate(' + x + 'px, ' + y + 'px) scale(.4)' }, { opacity: 1, transform: 'translate(' + x + 'px, ' + y + 'px)' }],
        { duration: 420, easing: SPRING, delay: j * 40 });
      if (i === j && state.picked !== key) play(ring, [{ opacity: 0, transform: 'scale(.7)' }, { opacity: 1, transform: 'none' }], { duration: 420, easing: SPRING });
    }
    state.dots = after;
    state.picked = current && keyOf(current);
    if (current) info(p, who(current), [current.sources && current.sources + ' 份汇总', current.votes ? current.positive + ' / ' + current.votes + ' 次满意' : '还没有评价',
      current.runs && current.runs + ' 次调用，平均 ' + time(current.ms / current.runs), current.votes < 3 && '样本不足'].filter(Boolean).join(' ｜ '));
    p.append(html('p', 'sw-note', '圆越大，评价越多。复核只统计评价时已有独立复核的成果，费用按配置单价估算。' +
      (state.community ? '社区榜只展示至少 3 个来源的分组，仅供比较。' : state.peers ? '同伴数据来自自愿分享的快照，只供比较，不参与自动派活。' : '这里是本机近 60 天数据，个人派活另按 90 天计算。')));
    const share = html('div', 'sw-bar sw-share');
    share.append(button('导出我的汇总', () => action('export'), null, 'sw-button sw-link'), button('导入同伴汇总', () => action('import'), null, 'sw-button sw-link'));
    if (report.count) share.append(button('清除导入', () => action('clear'), null, 'sw-button sw-link is-quiet'));
    if (report.enabled) share.append(button('刷新社区榜', () => action('community'), null, 'sw-button sw-link'),
      button('分享本机汇总', () => action('contribute'), null, 'sw-button sw-link'));
    share.append(html('span', 'sw-note', '只在确认后分享本机汇总，不转发同伴数据。'));
    p.append(share);
  }

  // 研究实测（2026-12-26 从「蜂群协作」移到顶栏「排行榜」）：跨项目的模型体验不属于哪一条任务，所以单独挂。每次挂上都重新读一遍。
  function field(host, { who, samples }) {
    const state = { pills: {} }, body = html('div', 'sw-body');
    host.replaceChildren(body);
    function draw(enter = false) {
      const active = body.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
      body.replaceChildren();
      body.classList.toggle('sw-enter', enter && !calm());
      models(body, state, draw, who, samples);
      for (const wrap of body.querySelectorAll('.sw-scroll')) if (wrap.scrollWidth > wrap.clientWidth + 2) wrap.after(html('p', 'sw-note', '左右滑动查看全图'));
      if (enter) play(body, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 400 });
      if (active) [...body.querySelectorAll('[aria-label]')].find(n => n.getAttribute('aria-label') === active)?.focus({ preventScroll: true });
    }
    draw();
  }

  // tabs: which of the four figures this place shows, the first one first (artifacts-pane.js 回放, workflow-pane.js 证据链)
  function create({ who, open, onPick, onDrop, notify, tabs = Object.keys(labels) }) {
    let state = {};
    function stop() {
      clearInterval(state.timer);
      state.face?.(false);
      state.playing = false;
      state.streamView?.stop?.();
      state.streamView = null;
    }
    function stream(p, item) {
      if (!window.CollabStream?.mount) {
        info(p, '实时动态未就绪', '可切换「任务关系」或「执行回放」查看进度。');
        return null;
      }
      const view = window.CollabStream.mount(p, { who, open, onPick, onDrop, notify });
      state.streamView = view;
      view.sync(item);
      return next => {
        if (!p.isConnected || state.streamView !== view) return false;
        view.sync(next);
        return true;
      };
    }
    // The same task in the same place is told what is new; anything else is drawn afresh.
    function show(parent, item, floors) {
      state.resume = state.playing;
      if (state.id === item.room.id && state.host === parent && parent.firstChild) return state.renew(item, floors);
      stop();
      if (state.id !== item.room.id) state = { id: item.room.id, tab: tabs[0], stop, pills: state.pills || {} };
      state.pills ||= {};
      const panel = html('div', 'sw');
      parent.replaceChildren(panel);
      state.host = parent;
      state.figure = null;
      state.renew = (next, levels) => {
        item = next; floors = levels;
        if ((state.tab === 'stream' || state.tab === 'map') && state.figure?.(item)) { body.classList.remove('sw-enter'); return; }
        draw();
      };
      const bar = tabs.length > 1 && segmented(tabs.map(id => [id, labels[id], id]), state.tab, id => {
        state.tab = id;
        draw(true);
      }, state.pills, 'tab', 'sw-tabs');
      const body = html('div', 'sw-body');
      panel.append(...(bar ? [bar] : []), body);
      function draw(enter = false) {
        stop();
        const active = body.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
        const scenery = state.tab + '|' + item.room.id;
        const fresh = enter || state.seen !== scenery;
        state.seen = scenery;
        const unfolded = fresh ? [] : [...body.querySelectorAll('details')].map(d => d.open);
        if (fresh && body.firstChild) window.Motion?.leave(body);
        body.replaceChildren();
        body.classList.toggle('sw-enter', fresh && !calm());
        state.figure = state.tab === 'stream' ? stream(body, item) : state.tab === 'map' ? map(body, item, state, who) : null;
        if (state.tab === 'replay') replay(body, item, state, who);
        if (state.tab === 'claims') claims(body, item, state, draw, open, floors);
        if (unfolded.length) body.querySelectorAll('details').forEach((d, i) => { if (unfolded[i]) d.open = true; });
        for (const wrap of body.querySelectorAll('.sw-scroll')) {
          if (wrap.scrollWidth > wrap.clientWidth + 2) {
            wrap.after(html('p', 'sw-note', '左右滑动查看全图'));
            if (state.tab === 'map') wrap.scrollLeft = (wrap.scrollWidth - wrap.clientWidth) / 2;
          }
        }
        if (fresh) play(body, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 400 });
        if (active) [...body.querySelectorAll('[aria-label]')].find(n => n.getAttribute('aria-label') === active)?.focus({ preventScroll: true });
      }
      draw();
    }
    return { show, stop };
  }
  window.SwarmFigures = { create, field };
})();

'use strict';
// Interactive figures are projections. They never start work, re-run a model, or feed the paper.
// Class prefix is `sw-`: step-flow.css already owns `.sf`, `.sf-bar` and `.sf-now`.
// A refresh of the same task and view keeps what is on screen and changes it in place, so a value moves
// instead of being redrawn; only a new view or a new task plays the entrance.
(() => {
  const labels = { map: '任务关系', replay: '执行回放', claims: '证据追溯', models: '模型体验' };
  const words = { done: '完成', returned: '已交回', working: '执行中', doing: '执行中', failed: '未交回', stuck: '受阻',
    wait: '等你处理', todo: '待开始', queued: '排队', cancelled: '已取消', unknown: '未回报', waiting: '待汇总', pending: '等回单' };
  const palette = { returned: 'green', done: 'green', failed: 'red', stuck: 'red', cancelled: 'red', wait: 'gold', working: 'blue', doing: 'blue' };
  const glyphs = {
    map: 'M3 9h6v6H3z M15 3h6v6h-6z M15 15h6v6h-6z M9 12h3V6h3 M12 12v6h3',
    replay: 'M4 6v5h5 M4 11a8.4 8.4 0 1 1 1.5 6 M12 8v5l3 2',
    claims: 'M5 3h10l4 4v5M5 3v18h7 M9 8h4 M9 12h2 M20 17a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0 M19 20l3 3',
    models: 'M3 3v18h18 M10 9a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M21 6a3 3 0 1 1-6 0 3 3 0 0 1 6 0 M17 15a2 2 0 1 1-4 0 2 2 0 0 1 4 0',
    worker: 'M3 7h18v13H3z M12 3v4 M8 12v2 M16 12v2 M10 17h4',
    merge: 'M3 5h4c6 0 4 7 10 7h4 M3 19h4c6 0 4-7 10-7 M17 8l4 4-4 4',
    doc: 'M5 3h10l4 4v14H5z M14 3v5h5 M9 12h6 M9 16h5',
    code: 'M7 7l-5 5 5 5 M17 7l5 5-5 5 M14 4l-4 16',
    lab: 'M9 3h6 M10 3v7L4 20h16l-6-10V3 M8 14h8',
    ok: 'M4 12l5 5L20 6',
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
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => { if (box.isConnected) { delete memory[key]; place(false); } }).observe(box);
    return box;
  }
  function picture(parent, height, label) {
    const wrap = html('div', 'sw-scroll');
    parent.append(wrap);
    return svg(wrap, 'svg', { viewBox: '0 0 720 ' + height, class: 'sw-chart', role: 'group', 'aria-label': label });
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
  // Wires: a finished hand-over is drawn in one stroke, a running one flows, a queued one stays dotted.
  function wire(g, x, y, xx, yy, tone, dotted, i = 0) {
    const mid = (x + xx) / 2;
    const kind = dotted ? 'is-dotted' : tone === 'blue' ? 'is-live' : 'is-solid';
    const line = svg(g, 'g', { class: 'sw-wire sw-' + tone + ' ' + kind, style: '--i:' + i });
    svg(line, 'path', { d: 'M' + x + ' ' + y + ' C' + mid + ' ' + y + ' ' + mid + ' ' + yy + ' ' + (xx - 6) + ' ' + yy, ...(kind === 'is-solid' ? { pathLength: 1 } : {}) });
    svg(line, 'path', { d: 'M' + (xx - 6) + ' ' + (yy - 3.5) + 'l6 3.5-6 3.5z', class: 'sw-tip' });
    return line;
  }
  function node(g, x, y, w, title, sub, symbol, tone, fn, active = false, opts = {}) {
    const n = svg(g, 'g', { class: 'sw-node sw-' + tone, transform: 'translate(' + x + ' ' + (y - 26) + ')', style: '--i:' + (opts.i || 0) });
    if (opts.state) n.dataset.state = opts.state;
    if (opts.key != null) n.dataset.key = opts.key;
    const card = svg(n, 'g', { class: 'sw-card' });
    svg(card, 'rect', { x: -3, y: -3, width: w + 6, height: 58, rx: 15, class: 'sw-halo' });
    svg(card, 'rect', { width: w, height: 52, rx: 12, class: 'sw-surface' });
    svg(card, 'circle', { cx: 25, cy: 26, r: 16, class: 'sw-badge' });
    icon(card, symbol, 16, 17, .75);
    txt(card, 50, 23, short(title, (w - 62) / 13.5), 'sw-strong');
    svg(card, 'circle', { cx: 53, cy: 36.5, r: 2.6, class: 'sw-pip' });
    txt(card, 60, 40, short(sub, (w - 70) / 12), 'sw-sub');
    if (fn) pick(n, title + ' · ' + sub, fn, active);
    else svg(n, 'title', {}, title + ' · ' + sub);
    return n;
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
    const focus = (k, animate) => {
      state.node = k;
      choose(g, '.sw-node', n => Number(n.dataset.key) === k);
      for (const e of edges) e.classList.toggle('is-on', e.dataset.ends.split(' ').map(Number).includes(k));
      const s = steps[k];
      setInfo(box, s.name, s.after?.length ? '依赖 ' + s.after.map(key => steps[index.get(key)]?.name || '未列出模块').join('、') : '无前置模块', animate);
    };
    steps.forEach((s, i) => {
      node(g, 180, y(i), 365, s.name, [s.who, words[s.state]].filter(Boolean).join(' · '), 'code', palette[s.state] || 'gray',
        () => focus(i, true), i === chosen, { i, key: i, state: s.state });
      txt(g, 567, y(i) + 4, s.after?.length ? '依赖 ' + s.after.length + ' 个模块' : '无前置模块', 'sw-sub');
    });
    focus(chosen, false);
  }
  function map(p, item, state, who) {
    const { data, steps } = item, sv = item.plan?.swarmView;
    const review = data.review, search = data.search?.length;
    const lanes = sv?.lanes?.filter(x => x.label !== '空闲槽位');
    const children = review?.branches || (search ? data.search : lanes?.length ? lanes : data.calls);
    const modules = steps.filter(s => s.part?.startsWith('module:'));
    if (modules.length) return dependencies(p, modules, state);
    const parallel = children?.length > 0;
    const rows = parallel ? children : steps;
    if (!rows.length) return info(p, '等待分工', '任务启动后，协调者、执行者和汇总去向会连在这里。');
    const selected = Math.min(state.node || 0, rows.length - 1);
    const status = r => r.detail === '排队中' ? 'queued' : r.status || r.state || 'working';
    const name = r => [r.group, r.name || r.label || r.task].filter(Boolean).join(' · ');
    const whoOf = r => r.who || (r.provider ? who(r) : r.output ? who(r.output) : r.run?.ai || '');
    const group = review ? '专家审稿' : search ? '联网检索' : sv?.scope || (parallel ? '正在执行' : '步骤顺序');
    const complete = rows.filter(r => ['returned', 'done'].includes(status(r))).length;
    const running = rows.filter(r => ['doing', 'working'].includes(status(r))).length;
    const gathering = review ? '责任编辑' : search ? '核验去重' : sv?.scope?.includes('方案') ? '选取方案' : '交回本层';
    const right = review ? review.editor.status : item.room.done || sv?.status === 'done' ? 'done' : 'waiting';
    const gap = 66, h = 50 + Math.max(3, rows.length) * gap, center = (h + 28) / 2;
    const y = i => center + (i - (rows.length - 1) / 2) * gap;
    const g = picture(p, h, group + '关系图');
    txt(g, 20, 28, group, 'sw-title');
    txt(g, 700, 28, [complete + ' 已交回', running && running + ' 执行中', rows.length + (parallel ? ' 项任务' : ' 个步骤')].filter(Boolean).join('  ·  '), 'sw-sub', 'end');
    // Columns: coordinator 12–148, workers 200–500, gathering 552–708.
    rows.forEach((r, i) => {
      const color = palette[status(r)] || 'gray';
      if (parallel || !i) wire(g, 148, center, 200, y(i), color, color === 'gray', i);
      if (parallel || i === rows.length - 1) wire(g, 500, y(i), 552, center, color === 'green' ? 'green' : 'gray', color !== 'green', i + 2);
    });
    if (!parallel) {
      // Vertical links point down, independently of the left-to-right fork connectors.
      for (let i = 1; i < rows.length; i++) {
        const yy = y(i) - 26;
        rule(g, 350, yy - 14, 350, yy - 3);
        svg(g, 'path', { d: 'M346.5 ' + (yy - 6) + 'l3.5 5 3.5-5z', class: 'sw-tip sw-muted' });
      }
    }
    node(g, 12, center, 136, parallel ? '协调者' : '起点', item.f.name, 'map', 'purple', null, false, { i: 0 });
    node(g, 552, center, 156, gathering, review?.status === 'completed' && right !== 'returned' ? '软件合并' : words[right] || '待汇总', 'merge',
      palette[right] || 'purple', null, false, { i: rows.length + 1 });
    const box = info(p, '', '');
    const focus = (k, animate) => {
      state.node = k;
      choose(g, '.sw-node[role=button]', n => Number(n.dataset.key) === k);
      const r = rows[k];
      const count = Number.isInteger(r.count) ? r.count + (review ? ' 条意见' : ' 条线索') : '';
      setInfo(box, name(r), [r.previous && who({ provider: r.previous }) + ' 未交回，已转派', r.detail !== '排队中' && r.detail, count,
        r.elapsed != null && '用时 ' + time(r.elapsed), r.focus, r.summary, r.output?.detail, sv?.capReason].filter(Boolean).join(' · ')
        || [words[status(r)], whoOf(r)].filter(Boolean).join(' · '), animate);
    };
    rows.forEach((r, i) => {
      const s = status(r);
      node(g, 200, y(i), 300, name(r), [words[s], whoOf(r), r.best && '优选'].filter(Boolean).join(' · '),
        s === 'returned' || s === 'done' ? 'ok' : parallel ? 'worker' : 'doc', palette[s] || 'gray', () => focus(i, true), i === selected,
        { i: i + 1, key: i, state: s });
    });
    focus(selected, false);
  }

  function replay(p, item, state, who) {
    const rows = item.data.history || [];
    if (!rows.length) return info(p, '没有可回放的调用', '开始任务后会保留最近 60 天的执行记录。较早版本没有记录的时间不会补猜。');
    if (item.data.historyUnavailable) p.append(html('p', 'sw-note', '本机回放文件不可用，当前记录可能无法保存。'));
    const events = [];
    const tool = { agent: '派生帮手', task: '委派任务', websearch: '联网检索', web_search: '联网检索', search: '检索',
      webfetch: '读取网页', fetch: '读取网页', edit: '编辑', multiedit: '批量编辑', write: '写入', read: '读取', grep: '检索内容',
      glob: '查找文件', shell: '运行命令', bash: '运行命令', exec: '执行', todowrite: '更新计划' };
    rows.forEach((r, i) => {
      events.push({ i, at: r.queued, label: '派发' });
      if (r.start != null) events.push({ i, at: r.start, label: '开始' });
      for (const a of r.actions) events.push({ i, at: a.at, label: (tool[a.name] || '使用工具') + (a.count > 1 ? ' × ' + a.count : '') });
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
      g.parentElement.scrollLeft = left;
      for (let i = 0; i <= 4; i++) {
        const t = first + i * (last - first) / 4;
        rule(g, pos(t), 40, pos(t), bottom, 'sw-rule is-faint');
        txt(g, pos(t), 26, new Date(t).toLocaleTimeString('zh-CN', { hour12: false }), 'sw-sub sw-tick', i === 4 ? 'end' : i === 0 ? 'start' : 'middle');
      }
      txt(g, 16, 26, '调用 ' + (offset + 1) + '–' + (offset + slice.length) + ' / ' + rows.length, 'sw-sub');
      const lanes = slice.map((r, i) => {
        const n = offset + i, y = 66 + i * 50;
        const row = svg(g, 'g', { class: 'sw-lane', style: '--i:' + i });
        svg(row, 'rect', { x: 6, y: y - 22, width: 708, height: 46, rx: 10, class: 'sw-lane-bg' });
        txt(row, 18, y - 3, short(r.name, 12.5), 'sw-strong');
        svg(row, 'circle', { cx: 21, cy: y + 11.5, r: 2.6, class: 'sw-pip' });
        const sub = txt(row, 28, y + 15, '', 'sw-sub');
        const x = pos(r.start ?? r.end ?? r.queued), end = pos(r.end ?? (r.status !== 'working' ? r.start ?? r.queued : last));
        svg(row, 'rect', { x: pos(r.queued), y: y - 1, width: Math.max(2, x - pos(r.queued)), height: 2, rx: 1, class: 'sw-wait' });
        svg(row, 'rect', { x, y: y - 7, width: Math.max(6, end - x), height: 14, rx: 7, class: 'sw-plan' });
        const fill = svg(row, 'rect', { x, y: y - 7, width: Math.max(6, end - x), height: 14, rx: 7, class: 'sw-fill' });
        for (const a of r.actions) svg(row, 'circle', { cx: pos(a.at), cy: y, r: 2.6, class: 'sw-call' });
        pick(row, r.name + ' · ' + who(r), () => seek(events.findLastIndex(a => a.i === n)), false);
        return { r, n, row, sub, fill, x, end };
      });
      const head = svg(g, 'g', { class: 'sw-head' });
      svg(head, 'line', { x1: 0, y1: 40, x2: 0, y2: bottom, class: 'sw-head-line' });
      svg(head, 'circle', { cx: 0, cy: 40, r: 4.5, class: 'sw-head-knob' });
      return { offset, g, lanes, head, pos };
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
        row.setAttribute('class', 'sw-lane sw-' + (palette[s] || 'gray') + (event.i === n ? ' is-now' : ''));
        row.setAttribute('aria-pressed', String(event.i === n));
        sub.textContent = short(who(r) + ' · ' + words[s], 15);
        const ratio = started ? Math.max(0, Math.min(1, (Math.min(view.pos(event.at), end) - x) / Math.max(1, end - x))) : 0;
        fill.style.transform = 'scaleX(' + ratio + ')';
      }
      view.head.style.transform = 'translateX(' + view.pos(event.at) + 'px)';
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

  function claims(p, item, state, redraw, open, floors) {
    const all = item.data.claims || [];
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
    const center = (h + 36) / 2;
    const decision = ({ BLOCK: '核查未通过', REVIEW: '需人工复核', ALLOW: c.verified ? '有核查记录' : '待确认版本' })[c.decision] || '待核查';
    const y = i => center + (i - (links.length - 1) / 2) * gap;
    const box = html('div', 'sw-info');
    const focus = (k, animate) => {
      state.link = k;
      choose(g, '.sw-node[role=button]', n => Number(n.dataset.key) === k);
      const v = links[k];
      box.replaceChildren();
      setInfo(box, v.id + ' · ' + v.type, [v.title, v.excerpt, v.version].filter(Boolean).join(' ｜ '), animate);
      if (v.request && floors.some(f => f.template === 'research' && f.rooms.some(r => r.id === v.request)))
        box.append(button('打开实验', () => open(v.request), null, 'sw-button sw-link'));
    };
    links.forEach((v, i) => {
      const ref = v.id.startsWith('S'), tone = v.missing ? 'red' : ref ? 'blue' : 'green';
      wire(g, 200, center, 258, y(i), tone === 'blue' ? 'blue-still' : tone, v.missing, i);
      wire(g, 452, y(i), 508, y(i), tone === 'blue' ? 'blue-still' : tone, v.missing || (!ref && !v.version), i + 1);
      node(g, 258, y(i), 194, v.id + ' · ' + v.type, v.title, ref ? 'doc' : 'lab', tone, () => focus(i, true), selected === i, { i: i + 1, key: i });
      const tail = ref ? v.excerpt || '缺少核对引文' : v.version || '未记录版本';
      node(g, 508, y(i), 200, ref ? '核对引文' : '版本或记录编号', tail, ref ? 'claims' : 'code',
        !v.version && !ref ? 'gray' : tone, () => focus(i, true), selected === i, { i: i + 2, key: i });
    });
    node(g, 12, center, 188, c.chapter, decision, 'doc', c.decision === 'BLOCK' ? 'red' : c.verified ? 'green' : 'gold', null, false, { i: 0 });
    const quote = html('blockquote', 'sw-quote sw-' + (c.decision === 'BLOCK' ? 'red' : c.verified ? 'green' : 'gold'));
    quote.append(html('b', '', decision), html('span', '', c.text + (c.reason ? ' · ' + c.reason : '')));
    p.append(quote, box);
    focus(selected, false);
  }

  const tasks = { research: '路线图', coder: '实验代码', analysis: '结果分析' };
  const dotColors = ['blue', 'green', 'purple', 'gold', 'pink'];
  function models(p, state, redraw, who, samples) {
    const controls = html('div', 'sw-bar');
    p.append(controls);
    const report = state.report;
    state.showReport = () => { if (p.isConnected && state.tab === 'models') redraw(true); };
    async function action(op) {
      if (state.loading) return;
      state.loading = true;
      try {
        state.report = await samples(op);
        if (op !== 'view') state.peers = op === 'import' && state.report.count > 0;
        state.error = '';
      } catch (e) { state.error = e.message; }
      finally { state.loading = false; state.showReport(); }
    }
    if (!report && !state.error) {
      controls.append(html('span', 'sw-note sw-loading', '正在读取本机统计…'));
      void action('view');
      return;
    }
    if (state.error) info(p, '读取或交换未完成', state.error).append(button('重新读取', () => action('view'), null, 'sw-button sw-link'));
    if (!report) return;
    const source = state.peers ? report.others : report.mine;
    const kind = state.kind || source[0]?.kind || 'research';
    controls.append(segmented(Object.entries(tasks), kind, id => { state.kind = id; state.model = 0; redraw(); }, state.pills, 'kind'),
      html('span', 'sw-space'),
      segmented([['mine', '本机'], ['peers', '同伴 · ' + report.count]], state.peers ? 'peers' : 'mine',
        id => { state.peers = id === 'peers'; state.model = 0; redraw(); }, state.pills, 'source'));
    const rows = source.filter(x => x.kind === kind);
    const i = Math.min(state.model || 0, rows.length - 1), current = rows[i];
    const keyOf = r => r.provider + '|' + r.model;
    const g = picture(p, 282, '横轴为平均调用时间，纵轴为用户满意率，圆面积反映评价数');
    const max = Math.max(10, ...rows.map(r => Math.ceil(r.ms / (r.runs || 1) / 10000) * 10));
    const maxVotes = Math.max(1, ...rows.map(r => r.votes));
    const px = r => r.runs ? 69 + 367 * r.ms / r.runs / 1000 / max : 470;
    const py = r => r.votes ? 46 + 148 * (1 - r.positive / r.votes) : 226;
    const AXIS_TOP = 236;   // baseline of the lowest label that still clears the tick numbers drawn at y 250
    txt(g, 18, 24, '满意率', 'sw-title');
    txt(g, 436, 270, '平均调用耗时（秒）', 'sw-sub', 'end');
    for (let n = 0; n <= 4; n++) {
      const yy = 46 + n * 37, x = 69 + 367 * n / 4;
      rule(g, 69, yy, 436, yy, 'sw-rule is-faint');
      txt(g, 56, yy + 4, (100 - n * 25) + '%', 'sw-sub sw-tick', 'end');
      txt(g, x, 250, String(max * n / 4), 'sw-sub sw-tick', 'middle');
    }
    txt(g, 56, 230, '未评', 'sw-sub sw-tick', 'end');
    txt(g, 470, 250, '未知', 'sw-sub sw-tick', 'middle');
    rule(g, 506, 24, 506, 258, 'sw-rule is-faint');
    // Arriving at this view sweeps the ring from zero and lets the bubbles land; a later change moves them from where they were.
    const arriving = p.classList.contains('sw-enter');
    const before = arriving ? {} : state.dots || {};
    const prior = arriving ? 0 : state.ring;
    if (current) {
      const x = px(current), y = py(current);
      svg(g, 'path', { d: 'M69 ' + y + 'H' + x + 'V236', class: 'sw-guide' });
      txt(g, 613, 40, short(who(current), 14), 'sw-strong sw-big-name', 'middle');
      const ratio = current.checks ? current.passed / current.checks : null;
      svg(g, 'circle', { cx: 613, cy: 118, r: 50, class: 'sw-ring-track' });
      const value = txt(g, 613, 124, ratio == null ? '暂无' : Math.round(100 * ratio) + '%', 'sw-value', 'middle');
      if (ratio != null) {
        const arc = svg(g, 'circle', { cx: 613, cy: 118, r: 50, pathLength: 100, class: 'sw-ring', transform: 'rotate(-90 613 118)',
          'stroke-dasharray': '100 100', 'stroke-dashoffset': String(100 - 100 * ratio) });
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
    const order = rows.map((r, j) => j).sort((a, b) => (a === i) - (b === i));
    for (const j of order) {
      const r = rows[j], key = keyOf(r), color = dotColors[j % dotColors.length];
      const x = px(r), y = py(r), size = 9 + 11 * Math.sqrt(r.votes / maxVotes);
      const dot = svg(layer, 'g', { class: 'sw-dot sw-' + color, style: 'transform: translate(' + x + 'px, ' + y + 'px)' });
      dot.dataset.key = key;
      const ring = svg(dot, 'circle', { r: size + 5, class: 'sw-dot-ring' });
      svg(dot, 'circle', { r: size, class: 'sw-dot-fill' });
      // The name sits under its bubble, so neighbours on one row never write over each other. Near the axis (the 未评 row, a
      // low score) it goes above instead: at 1280 wide 「ChatGPT（Codex）…」 sat on the 2.5 tick (17th run). Ticks start at y 240.
      const below = y + size + 15 <= AXIS_TOP;
      txt(dot, 0, below ? size + 15 : -size - 7, short(who(r), 10), 'sw-dot-label', 'middle');
      pick(dot, who(r), () => pickModel(j), i === j);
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
      (state.peers ? '同伴数据来自自愿分享的快照，只供比较，不参与自动派活。' : '这里是本机近 60 天数据，个人派活另按 90 天计算。')));
    const share = html('div', 'sw-bar sw-share');
    share.append(button('导出我的汇总', () => action('export'), null, 'sw-button sw-link'), button('导入同伴汇总', () => action('import'), null, 'sw-button sw-link'));
    if (report.count) share.append(button('清除导入', () => action('clear'), null, 'sw-button sw-link is-quiet'));
    share.append(html('span', 'sw-note', '只手动交换文件，不会上传或转发他人的数据。'));
    p.append(share);
  }

  function create({ who, open, samples }) {
    let state = {};
    function stop() {
      clearInterval(state.timer);
      state.face?.(false);
      state.playing = false;
    }
    function show(parent, item, floors) {
      state.resume = state.playing;
      stop();
      if (state.id !== item.room.id) state = { id: item.room.id, tab: 'map', stop, pills: state.pills || {} };
      state.pills ||= {};
      const panel = html('div', 'sw');
      parent.append(panel);
      const tabs = segmented(Object.entries(labels).map(([id, label]) => [id, label, id]), state.tab, id => {
        state.tab = id;
        if (id === 'models') state.report = null;
        draw(true);
      }, state.pills, 'tab', 'sw-tabs');
      const body = html('div', 'sw-body');
      panel.append(tabs, body);
      function draw(enter = false) {
        stop();
        const active = body.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
        const scenery = state.tab + '|' + item.room.id;
        const fresh = enter || state.seen !== scenery;
        state.seen = scenery;
        body.replaceChildren();
        body.classList.toggle('sw-enter', fresh && !calm());
        if (state.tab === 'map') map(body, item, state, who);
        if (state.tab === 'replay') replay(body, item, state, who);
        if (state.tab === 'claims') claims(body, item, state, draw, open, floors);
        if (state.tab === 'models') models(body, state, draw, who, samples);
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
    return { show, stop, refresh: () => { state.report = null; } };
  }
  window.SwarmFigures = { create };
})();

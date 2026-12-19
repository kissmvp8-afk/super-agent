'use strict';
// Interactive figures are projections. They never start work, re-run a model, or feed the paper.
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
  };
  function html(tag, cls, text) {
    const n = document.createElement(tag);
    n.className = cls;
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
    svg(parent, 'path', { transform: 'translate(' + x + ' ' + y + ') scale(' + scale + ')', d: glyphs[kind],
      fill: 'none', stroke: 'currentColor', 'stroke-width': 1.75, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' });
  }
  function button(label, action, active) {
    const n = html('button', 'sf-button', label);
    n.type = 'button';
    if (active != null) n.setAttribute('aria-pressed', String(active));
    n.onclick = action;
    return n;
  }
  function picture(parent, height, label) {
    const wrap = html('div', 'sf-scroll');
    parent.append(wrap);
    const chart = svg(wrap, 'svg', { viewBox: '0 0 720 ' + height, class: 'sf-chart', role: 'group', 'aria-label': label });
    return chart;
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
      n += ch.charCodeAt(0) < 128 ? 0.58 : 1;
      if (n > units) return text + '…';
      text += ch;
    }
    return text;
  }
  const txt = (g, x, y, s, cls = '', anchor = 'start') => svg(g, 'text', { x, y, class: cls, 'text-anchor': anchor }, s);
  const rule = (g, x1, y1, x2, y2, cls = 'sf-rule') => svg(g, 'line', { x1, y1, x2, y2, class: cls });
  function wire(g, x, y, xx, yy, tone, dotted) {
    const mid = (x + xx) / 2;
    const line = svg(g, 'g', { class: 'sf-' + tone });
    svg(line, 'path', { d: 'M' + x + ' ' + y + ' C' + mid + ' ' + y + ' ' + mid + ' ' + yy + ' ' + (xx - 6) + ' ' + yy,
      stroke: 'currentColor', fill: 'none', 'stroke-width': 2, opacity: .68, 'stroke-dasharray': dotted ? '4 4' : 'none' });
    svg(line, 'path', { d: 'M' + (xx - 7) + ' ' + (yy - 4) + 'l7 4-7 4z', fill: 'currentColor' });
  }
  function node(g, x, y, w, title, sub, symbol, tone, fn, active = false) {
    const n = svg(g, 'g', { class: 'sf-node sf-' + tone, transform: 'translate(' + x + ' ' + (y - 26) + ')' });
    svg(n, 'rect', { width: w, height: 52, rx: 12, class: 'sf-surface' });
    svg(n, 'circle', { cx: 25, cy: 26, r: 16, fill: 'currentColor', opacity: .12 });
    icon(n, symbol, 16, 17, .75);
    txt(n, 49, 22, short(title, (w - 66) / 14), 'sf-strong');
    txt(n, 49, 40, short(sub, (w - 62) / 12), 'sf-colored');
    if (fn) pick(n, title + ' · ' + sub, fn, active);
    else svg(n, 'title', {}, title + ' · ' + sub);
  }
  function info(p, title, desc) {
    const line = html('div', 'sf-info');
    line.append(html('b', '', title), html('span', '', desc));
    p.append(line);
    return line;
  }
  const time = ms => ms < 1000 ? '< 1 秒' : (ms < 60000 ? Math.round(ms / 1000) + ' 秒' : (ms / 60000).toFixed(1) + ' 分钟');
  function dependencies(p, steps, state, redraw) {
    const g = picture(p, 56 + steps.length * 68, '模块依赖关系，箭头指向依赖该模块的后续任务');
    txt(g, 18, 27, '模块依赖  /  ' + steps.length + ' 项', 'sf-strong');
    txt(g, 700, 27, '箭头指向后续任务', 'sf-sub', 'end');
    const chosen = Math.min(state.node || 0, steps.length - 1);
    const y = i => 74 + i * 68, index = new Map(steps.map((s, i) => [s.part, i]));
    for (const [i, s] of steps.entries()) for (const key of s.after || []) {
      const j = index.get(key);
      if (j == null) continue;
      const x = Math.max(10, 136 - Math.abs(i - j) * 22);
      const edge = svg(g, 'g', { class: [i, j].includes(chosen) ? 'sf-purple' : 'sf-gray' });
      svg(edge, 'path', { d: 'M180 ' + y(j) + ' C' + x + ' ' + y(j) + ' ' + x + ' ' + y(i) + ' 174 ' + y(i),
        stroke: 'currentColor', 'stroke-width': 2, fill: 'none', 'stroke-dasharray': steps[j].state === 'done' ? 'none' : '4 3' });
      svg(edge, 'path', { d: 'M172 ' + (y(i) - 4) + 'l8 4-8 4z', fill: 'currentColor' });
    }
    steps.forEach((s, i) => {
      node(g, 180, y(i), 365, s.name, [s.who, words[s.state]].filter(Boolean).join(' · '), 'code', palette[s.state] || 'gray', () => {
        state.node = i; redraw();
      }, i === chosen);
      txt(g, 567, y(i) + 4, s.after?.length ? '依赖 ' + s.after.length + ' 个模块' : '无前置模块', 'sf-sub');
    });
    const s = steps[chosen];
    info(p, s.name, s.after?.length ? '依赖 ' + s.after.map(k => steps[index.get(k)]?.name || '未列出模块').join('、') : '无前置模块');
  }
  function map(p, item, state, redraw, who) {
    const { data, steps } = item, sv = item.plan?.swarmView;
    const review = data.review, search = data.search?.length;
    const lanes = sv?.lanes?.filter(x => x.label !== '空闲槽位');
    const children = review?.branches || (search ? data.search : lanes?.length ? lanes : data.calls);
    const modules = steps.filter(s => s.part?.startsWith('module:'));
    if (modules.length) return dependencies(p, modules, state, redraw);
    const parallel = children?.length > 0;
    const rows = parallel ? children : steps;
    if (!rows.length) return info(p, '等待分工', '任务启动后，协调者、执行者和汇总去向会连在这里。');
    const selected = Math.min(state.node || 0, rows.length - 1);
    const status = r => r.detail === '排队中' ? 'queued' : r.status || r.state || 'working';
    const name = r => [r.group, r.name || r.label || r.task].filter(Boolean).join(' · ');
    const whoOf = r => r.who || (r.provider ? who(r) : r.output ? who(r.output) : r.run?.ai || '');
    const group = review ? '专家审稿' : search ? '联网检索' : sv?.scope || (parallel ? '正在执行' : '步骤顺序');
    const complete = rows.filter(r => ['returned', 'done'].includes(status(r))).length;
    const gathering = review ? '责任编辑' : search ? '核验去重' : sv?.scope?.includes('方案') ? '选取方案' : '交回本层';
    const right = review ? review.editor.status : item.room.done || sv?.status === 'done' ? 'done' : 'waiting';
    const h = 44 + Math.max(3, rows.length) * 66, y = i => (h + 25) / 2 + (i - (rows.length - 1) / 2) * 66;
    const center = (h + 25) / 2, g = picture(p, h, group + '关系图');
    txt(g, 20, 25, group + '  /  ' + rows.length + (parallel ? ' 项任务' : ' 个步骤'), 'sf-strong');
    txt(g, 700, 25, complete + ' 已交回  ·  ' + rows.filter(r => ['doing', 'working'].includes(status(r))).length + ' 执行中', 'sf-sub', 'end');
    rows.forEach((r, i) => {
      const color = palette[status(r)] || 'gray';
      if (parallel || !i) wire(g, 166, center, 228, y(i), color, color === 'gray');
      if (parallel || i === rows.length - 1) wire(g, 492, y(i), 554, center, color === 'green' ? 'green' : 'gray', color !== 'green');
    });
    if (!parallel) {
      // Vertical links point down, independently of the left-to-right fork connectors.
      for (let i = 1; i < rows.length; i++) {
        const yy = y(i) - 26;
        rule(g, 360, yy - 14, 360, yy - 3);
        svg(g, 'path', { d: 'M356 ' + (yy - 6) + 'l4 6 4-6z', fill: 'var(--muted)' });
      }
    }
    node(g, 16, center, 150, parallel ? '协调者' : '起点', item.f.name, 'map', 'purple');
    node(g, 554, center, 150, gathering, review?.status === 'completed' && right !== 'returned' ? '软件合并' : words[right] || '待汇总', 'merge', palette[right] || 'purple');
    rows.forEach((r, i) => {
      const s = status(r);
      node(g, 228, y(i), 264, name(r), [words[s], whoOf(r), r.best && '优选'].filter(Boolean).join(' · '),
        s === 'returned' || s === 'done' ? 'ok' : parallel ? 'worker' : 'doc', palette[s] || 'gray', () => { state.node = i; redraw(); }, i === selected);
    });
    const r = rows[selected];
    info(p, name(r), [r.previous && who({ provider: r.previous }) + ' 未交回，已转派', whoOf(r), words[status(r)], r.detail,
      r.focus, r.summary, r.output?.detail, r.elapsed != null && time(r.elapsed), sv?.capReason].filter(Boolean).join(' · '));
  }
  function replay(p, item, state, who) {
    const rows = item.data.history || [];
    if (!rows.length) return info(p, '没有可回放的调用', '开始任务后会保留最近 60 天的执行记录。较早版本没有记录的时间不会补猜。');
    if (item.data.historyUnavailable) p.append(html('p', 'sf-note', '本机回放文件不可用，当前记录可能无法保存。'));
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
    const bar = html('div', 'sf-bar');
    const play = button('播放', () => {
      if (state.playing) { state.stop(); return; }
      if (Number(cursor.value) >= events.length - 1) seek(0);
      state.playing = true;
      state.playButton = play;
      play.textContent = '暂停';
      state.timer = setInterval(() => {
        if (!p.isConnected || p.closest('[hidden]') || Number(cursor.value) >= events.length - 1) { state.stop(); play.textContent = '播放'; }
        else seek(Number(cursor.value) + 1);
      }, 850);
    });
    const cursor = html('input', 'sf-cursor');
    cursor.type = 'range'; cursor.min = '0'; cursor.max = String(events.length - 1); cursor.setAttribute('aria-label', '按事件回放');
    const stamp = html('span', 'sf-note');
    const draw = html('div', 'sf-frames');
    bar.append(play, button('上一步', () => seek(+cursor.value - 1)), cursor, button('下一步', () => seek(+cursor.value + 1)), stamp);
    p.append(bar, draw);
    function seek(index) {
      const at = Math.max(0, Math.min(events.length - 1, index)), event = events[at];
      cursor.value = String(at);
      state.cursor = at === events.length - 1 ? null : at;
      stamp.textContent = (at + 1) + ' / ' + events.length;
      const left = draw.querySelector('.sf-scroll')?.scrollLeft || 0;
      draw.replaceChildren();
      const offset = Math.max(0, Math.min(event.i - 3, rows.length - 8)), slice = rows.slice(offset, offset + 8);
      const first = Math.min(...slice.map(r => r.queued));
      const last = Math.max(first + 1, ...slice.map(r => r.end ?? Math.max(event.at, r.start ?? r.queued)));
      const pos = t => 226 + 470 * ((t - first) / (last - first));
      const g = picture(draw, 67 + 48 * slice.length, '按开始和结束时间排列的执行轨道');
      g.parentElement.scrollLeft = left;
      for (let i = 0; i <= 4; i++) {
        const t = first + i * (last - first) / 4;
        rule(g, pos(t), 38, pos(t), 45 + slice.length * 48);
        txt(g, pos(t), 26, new Date(t).toLocaleTimeString('zh-CN', { hour12: false }), 'sf-sub', i === 4 ? 'end' : i === 0 ? 'start' : 'middle');
      }
      txt(g, 16, 26, '调用  ' + (offset + 1) + '–' + (offset + slice.length) + ' / ' + rows.length, 'sf-sub');
      const reached = new Map();
      for (let i = 0; i <= at; i++) reached.set(events[i].i, events[i]);
      slice.forEach((r, i) => {
        const n = offset + i, y = 61 + i * 48, current = reached.get(n);
        const final = current && current.at === r.end && current.label === words[r.status];
        const started = current && current.label !== '派发' && r.start != null;
        const s = final || (current && r.end == null && !['working', 'queued'].includes(r.status)) ? r.status : started ? 'working' : current ? 'queued' : 'todo';
        const row = svg(g, 'g', { class: 'sf-lane sf-' + (palette[s] || 'gray') });
        svg(row, 'rect', { x: 6, y: y - 21, width: 708, height: 44, rx: 8, fill: 'currentColor', opacity: event.i === n ? .095 : 0 });
        txt(row, 17, y - 2, short(r.name, 13), 'sf-strong');
        txt(row, 17, y + 15, short(who(r) + ' · ' + words[s], 15), 'sf-colored');
        const x = pos(r.start ?? r.end ?? r.queued), end = pos(r.end ?? (r.status !== 'working' ? r.start ?? r.queued : Math.max(last, r.queued)));
        svg(row, 'rect', { x: pos(r.queued), y: y - 3, width: Math.max(2, x - pos(r.queued)), height: 6, fill: 'var(--muted)', opacity: .5 });
        svg(row, 'rect', { x, y: y - 8, width: Math.max(4, end - x), height: 16, rx: 6, fill: 'currentColor', opacity: .15 });
        if (started) svg(row, 'rect', { x, y: y - 8, width: Math.max(4, Math.min(pos(event.at), end) - x), height: 16, rx: 6, fill: 'currentColor' });
        for (const a of r.actions) svg(row, 'circle', { cx: pos(a.at), cy: y, r: 3, fill: 'var(--panel)', stroke: 'currentColor' });
        pick(row, r.name + ' · ' + who(r), () => seek(events.findLastIndex(a => a.i === n)), event.i === n);
      });
      rule(g, pos(event.at), 34, pos(event.at), 45 + slice.length * 48, 'sf-now');
      svg(g, 'circle', { cx: pos(event.at), cy: 37, r: 4, fill: 'var(--accent)' });
      const r = rows[event.i];
      info(draw, new Date(event.at).toLocaleString('zh-CN') + '  ·  ' + event.label,
        [r.name, who(r), r.end != null && r.end <= event.at && r.start != null && '用时 ' + time(r.end - r.start),
          r.more && '另有 ' + r.more + ' 个未展开的动作'].filter(Boolean).join(' ｜ '));
    }
    cursor.oninput = () => seek(+cursor.value);
    seek(state.cursor ?? events.length - 1);
    if (state.resume && state.cursor != null) play.click();
    state.resume = false;
    p.append(html('p', 'sf-note', '按事件逐步播放，轨道长度按实际耗时绘制。圆点表示工具调用，交回表示模型已返回，内容仍需核查。'));
  }

  function claims(p, item, state, redraw, open, floors) {
    const all = item.data.claims || [];
    if (!all.length) return info(p, '本任务没有正文核查记录', '选择已核查的论文章节所在任务，即可从原句追溯到引用和实测记录。');
    const idx = Math.min(state.claim || 0, all.length - 1), c = all[idx];
    const picker = html('select', 'sf-picker');
    picker.setAttribute('aria-label', '选择需要追溯的论断');
    all.forEach((v, i) => {
      const opt = html('option', '', (i + 1) + ' · ' + v.chapter + ' ／ ' + short(v.text, 32));
      picker.append(opt);
    });
    picker.selectedIndex = idx;
    picker.onchange = () => { state.claim = picker.selectedIndex; state.link = 0; redraw(); };
    p.append(picker);
    const links = c.links.length ? c.links : [{ id: '缺失', title: '未标注证据编号', type: '待补证据', missing: true }];
    const selected = Math.min(state.link || 0, links.length - 1);
    const h = Math.max(254, 66 + links.length * 86), g = picture(p, h, '论文原句到来源、实测与版本的证据链');
    ['正文论断', '引用与实测', '原始依据'].forEach((s, i) => txt(g, [22, 263, 511][i], 30, s, 'sf-sub'));
    const center = (h + 36) / 2;
    const decision = ({ BLOCK: '核查未通过', REVIEW: '需人工复核', ALLOW: c.verified ? '有核查记录' : '待确认版本' })[c.decision] || '待核查';
    const y = i => center + (i - (links.length - 1) / 2) * 86;
    links.forEach((v, i) => {
      const ref = v.id.startsWith('S'), tone = v.missing ? 'red' : ref ? 'blue' : 'green';
      wire(g, 202, center, 259, y(i), tone, v.missing);
      wire(g, 451, y(i), 508, y(i), tone, v.missing || (!ref && !v.version));
      const choose = () => { state.link = i; redraw(); };
      node(g, 259, y(i), 192, v.id + ' · ' + v.type, v.title, ref ? 'doc' : 'lab', tone, choose, selected === i);
      const tail = ref ? v.excerpt || '缺少核对引文' : v.version || '未记录版本';
      node(g, 508, y(i), 194, ref ? '核对引文' : '版本或记录编号', tail, ref ? 'claims' : 'code',
        !v.version && !ref ? 'gray' : tone, choose, selected === i);
    });
    node(g, 17, center, 185, c.chapter, decision, 'doc', c.decision === 'BLOCK' ? 'red' : c.verified ? 'green' : 'gold');
    const v = links[selected];
    info(p, decision, c.text + (c.reason ? ' · ' + c.reason : ''));
    const box = info(p, v.id + ' · ' + v.type, [v.title, v.excerpt, v.version].filter(Boolean).join(' ｜ '));
    if (v.request && floors.some(f => f.template === 'research' && f.rooms.some(r => r.id === v.request)))
      box.append(button('打开实验', () => open(v.request)));
  }
  const tasks = { research: '路线图', coder: '实验代码', analysis: '结果分析' };
  function models(p, state, redraw, who, samples) {
    const controls = html('div', 'sf-bar');
    p.append(controls);
    const report = state.report;
    state.showReport = () => { if (p.isConnected && state.tab === 'models') redraw(); };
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
      controls.append(html('span', 'sf-note', '正在读取本机统计…'));
      void action('view');
      return;
    }
    if (state.error) info(p, '读取或交换未完成', state.error).append(button('重新读取', () => action('view')));
    if (!report) return;
    const source = state.peers ? report.others : report.mine;
    const kind = state.kind || source[0]?.kind || 'research';
    for (const [id, name] of Object.entries(tasks)) controls.append(button(name, () => { state.kind = id; state.model = 0; redraw(); }, id === kind));
    controls.append(html('span', 'sf-space'), button('本机', () => { state.peers = false; state.model = 0; redraw(); }, !state.peers),
      button('同伴 · ' + report.count, () => { state.peers = true; state.model = 0; redraw(); }, !!state.peers));
    const rows = source.filter(x => x.kind === kind);
    const i = Math.min(state.model || 0, rows.length - 1), current = rows[i];
    const pickModel = j => { state.model = j; redraw(); };
    const g = picture(p, 282, '横轴为平均调用时间，纵轴为用户满意率，圆面积反映评价数');
    const max = Math.max(10, ...rows.map(r => Math.ceil(r.ms / (r.runs || 1) / 10000) * 10));
    const maxVotes = Math.max(1, ...rows.map(r => r.votes));
    const px = r => r.runs ? 69 + 367 * r.ms / r.runs / 1000 / max : 475;
    const py = r => r.votes ? 44 + 150 * (1 - r.positive / r.votes) : 225;
    txt(g, 18, 22, '满意率', 'sf-strong');
    txt(g, 437, 269, '平均调用耗时（秒）', 'sf-sub', 'end');
    for (let n = 0; n <= 4; n++) {
      const x = 69 + 367 * n / 4, y = 44 + n * 37.5;
      rule(g, 69, y, 436, y);
      rule(g, x, 44, x, 194);
      txt(g, 53, y + 4, (100 - n * 25) + '%', 'sf-sub', 'end');
      txt(g, x, 250, String(max * n / 4), 'sf-sub', 'middle');
    }
    txt(g, 53, 229, '未评', 'sf-sub', 'end');
    txt(g, 475, 250, '未知', 'sf-sub', 'middle');
    rule(g, 506, 22, 506, 259);
    if (current) {
      const x = px(current), y = py(current);
      svg(g, 'path', { d: 'M69 ' + y + 'H' + x + 'V234', stroke: 'var(--muted)', 'stroke-dasharray': '4 4', fill: 'none' });
      txt(g, 613, 37, short(who(current), 13), 'sf-strong', 'middle');
      const ratio = current.checks ? current.passed / current.checks : null;
      for (const track of [true, false]) {
        if (!track && ratio == null) continue;
        svg(g, 'circle', { cx: 613, cy: 118, r: 53, fill: 'none', stroke: track ? 'var(--line)' : 'var(--sf-teal)', 'stroke-width': 11,
          transform: 'rotate(-90 613 118)', 'stroke-dasharray': track ? 'none' : (333 * ratio) + ' 334' });
      }
      txt(g, 613, 115, ratio == null ? '暂无' : Math.round(100 * ratio) + '%', 'sf-value', 'middle');
      txt(g, 613, 137, '复核通过', 'sf-sub', 'middle');
      txt(g, 613, 203, '有复核记录 ' + current.checks + ' 份', 'sf-sub', 'middle');
      txt(g, 613, 233, current.runs ? '约 ¥' + (current.cents / current.runs / 100).toFixed(2) + ' / 次' : '暂无耗时与估算', 'sf-strong', 'middle');
    } else txt(g, 249, 112, '尚无这类记录', 'sf-strong', 'middle');
    const keys = html('div', 'sf-bar sf-keys');
    const colors = ['blue', 'green', 'purple', 'gold', 'red'];
    const points = rows.map((r, j) => {
      const color = colors[j % colors.length];
      const key = button((j + 1) + ' · ' + who(r), () => pickModel(j), i === j);
      key.classList.add('sf-' + color); keys.append(key);
      return () => {
        const dot = svg(g, 'g', { class: 'sf-dot sf-' + color });
        const x = px(r), y = py(r), size = 10 + 12 * Math.sqrt(r.votes / maxVotes);
        if (j === i) svg(dot, 'circle', { cx: x, cy: y, r: size + 5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5 });
        svg(dot, 'circle', { cx: x, cy: y, r: size, fill: 'currentColor', opacity: .9 });
        txt(dot, x, y + 4, j + 1, 'sf-index', 'middle');
        pick(dot, who(r), () => pickModel(j), i === j);
      };
    });
    points.forEach((draw, j) => { if (j !== i) draw(); });
    points[i]?.();
    p.append(keys);
    if (current) info(p, who(current), [current.sources && current.sources + ' 份汇总', current.votes ? current.positive + ' / ' + current.votes + ' 次满意' : '还没有评价',
      current.runs && current.runs + ' 次调用，平均 ' + time(current.ms / current.runs), current.votes < 3 && '样本不足'].filter(Boolean).join(' ｜ '));
    p.append(html('p', 'sf-note', '圆越大，评价越多。复核仅统计评价时已有独立复核的成果。费用按配置单价估算。' +
      (state.peers ? '同伴数据来自自愿分享的快照，仅供比较，不参与自动派活。' : '展示本机近 60 天数据，个人派活另按 90 天计算。')));
    const share = html('div', 'sf-bar');
    share.append(button('导出我的汇总', () => action('export')), button('导入同伴汇总', () => action('import')));
    if (report.count) share.append(button('清除导入', () => action('clear')));
    p.append(share, html('p', 'sf-note', '仅手动交换文件。导出包含随机去重编号、日期和至少 3 次评价的已知型号汇总。不会上传或转发他人的数据。'));
  }

  function create({ who, open, samples }) {
    let state = {};
    function stop() {
      clearInterval(state.timer);
      if (state.playButton) state.playButton.textContent = '播放';
      state.playButton = null;
      state.playing = false;
    }
    function show(parent, item, floors) {
      state.resume = state.playing;
      stop();
      if (state.id !== item.room.id) state = { id: item.room.id, tab: 'map', stop };
      const panel = html('div', 'sf');
      parent.append(panel);
      function draw() {
        stop();
        const active = panel.contains(document.activeElement) && document.activeElement.getAttribute('aria-label');
        const group = html('div', 'sf-tabs');
        panel.replaceChildren(group);
        for (const [id, label] of Object.entries(labels)) {
          const b = button('', () => { state.tab = id; if (id === 'models') state.report = null; draw(); }, state.tab === id);
          const img = svg(b, 'svg', { viewBox: '0 0 24 24', width: 17, height: 17, 'aria-hidden': true });
          icon(img, id, 0, 0);
          b.setAttribute('aria-label', label);
          b.append(label);
          group.append(b);
        }
        if (state.tab === 'map') map(panel, item, state, draw, who);
        if (state.tab === 'replay') replay(panel, item, state, who);
        if (state.tab === 'claims') claims(panel, item, state, draw, open, floors);
        if (state.tab === 'models') models(panel, state, draw, who, samples);
        for (const wrap of panel.querySelectorAll('.sf-scroll')) {
          if (wrap.scrollWidth > wrap.clientWidth + 2) {
            wrap.after(html('p', 'sf-note', '左右滑动查看全图'));
            if (state.tab === 'map') wrap.scrollLeft = (wrap.scrollWidth - wrap.clientWidth) / 2;
          }
        }
        if (active) [...panel.querySelectorAll('[aria-label]')].find(n => n.getAttribute('aria-label') === active)?.focus({ preventScroll: true });
      }
      draw();
    }
    return { show, stop, refresh: () => { state.report = null; } };
  }
  window.SwarmFigures = { create };
})();

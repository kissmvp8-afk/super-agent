'use strict';
// 模型排行榜（2026-12-19，用户：「做一个排行榜，就像 AA 那个排行榜一样，对各家的模型还有思考强度进行排名，根据任务类型去排名」）。
// 顶栏「排行榜」打开一整页：上面按岗位（做规划/写代码/检查代码/看界面效果）切换，下面按任务类别（全部/界面/数据…）筛；
// 每一行是一个「模型 · 思考强度」组合，一根横条分两段：淡色是公共评分（各地真实使用评价 + 评测网站）占的份，
// 酒红是你自己的使用（你改模型、改强度）占的份，两段加起来就是总分。你的偏好改得越多占得越重，最多八成。
// 数据只在本机（model-choices.js leaderboard），这里只管画：切换时行按 FLIP 滑到新名次，横条依次长出来。
// 「研究实测」页签（2026-12-26 从「蜂群协作」移来）：各项目科研任务里每个模型的满意率、耗时、复核和费用，图是 swarm-figures.js 的 field；
// 只作比较，不进综合排名。「重置个人偏好」不在这里动数据，跳到 Memory「派活你爱用谁」，在那里一条条忘掉。
//   open(api, from, { page: 'rank' | 'field', nameOf, onReset })
(function () {
  const EFFORT_BARS = { low: 1, medium: 2, high: 3, xhigh: 4 };
  let data = null, options = {}, page = 'rank', role = 'write', kind = '', sortBy = 'score', expandedKey = '', compareKeys = [], root = null, opener = null, closing = 0;

  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ms = (name, k = 1) => (window.Motion ? window.Motion.ms(name, k) : 300 * k);
  const ease = name => (window.Motion ? window.Motion.ease(name) : 'ease-out');

  // the orders to choose from; before the person has changed anything there is only the public score, nothing to choose
  const SORTS = [{ id: 'score', word: '综合' }, { id: 'public', word: '公共评分' }, { id: 'own', word: '我的偏好' }, { id: 'real', word: '实际成绩' }];

  // one segmented control: the buttons, the one picked, and a pill that slides under it
  function segments(cls, items, picked, onPick) {
    const bar = make('div', 'lb-seg ' + cls);
    bar.setAttribute('role', 'tablist');
    const pill = make('span', 'lb-seg-pill');
    pill.setAttribute('aria-hidden', 'true');
    bar.append(pill);
    for (const it of items) {
      const b = make('button', 'lb-seg-btn' + (it.id === picked ? ' on' : ''), it.word);
      b.type = 'button';
      b.dataset.id = it.id;
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', String(it.id === picked));
      b.addEventListener('click', () => { if (it.id !== picked) onPick(it.id); });
      bar.append(b);
    }
    requestAnimationFrame(() => placePill(bar));
    return bar;
  }
  function placePill(bar) {
    const on = bar.querySelector('.lb-seg-btn.on'), pill = bar.querySelector('.lb-seg-pill');
    if (!on || !pill) return;
    pill.style.width = on.offsetWidth + 'px';
    pill.style.transform = 'translateX(' + on.offsetLeft + 'px)';
  }

  // the ring at the top right: how much of the score is yours on this board
  function ring(weight, cap) {
    const box = make('div', 'lb-ring');
    const pct = Math.round(weight * 100);
    box.title = pct ? '这一栏你的使用占 ' + pct + '%，公共评分占 ' + (100 - pct) + '%；改得越多你占得越重，最多 ' + Math.round(cap * 100) + '%'
      : '你还没在这类任务上改过模型或强度，现在全按公共评分';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 36 36');
    svg.setAttribute('aria-hidden', 'true');
    const track = document.createElementNS(svg.namespaceURI, 'circle');
    const arc = document.createElementNS(svg.namespaceURI, 'circle');
    for (const c of [track, arc]) { c.setAttribute('cx', '18'); c.setAttribute('cy', '18'); c.setAttribute('r', '15'); }
    track.setAttribute('class', 'lb-ring-track');
    arc.setAttribute('class', 'lb-ring-arc');
    arc.setAttribute('pathLength', '100');
    arc.style.strokeDasharray = '0 100';
    if (!pct) arc.style.opacity = '0';
    svg.append(track, arc);
    requestAnimationFrame(() => requestAnimationFrame(() => { arc.style.strokeDasharray = pct + ' 100'; }));
    const num = make('b', 'lb-ring-num', pct + '%');
    box.append(svg, num, make('span', 'lb-ring-word', '你的偏好'));
    return box;
  }

  function effortChip(row) {
    const chip = make('span', 'lb-effort' + (row.effort ? '' : ' none'));
    if (!row.effort) { chip.textContent = '不分档'; chip.title = '这家的程序不让软件指定思考强度'; return chip; }
    const bars = make('span', 'lb-bars');
    bars.setAttribute('aria-hidden', 'true');
    for (let i = 1; i <= 4; i++) bars.append(make('i', i <= EFFORT_BARS[row.effort] ? 'on' : ''));
    chip.append(bars, make('span', '', row.effortWord));
    chip.title = '思考强度：' + row.effortWord;
    return chip;
  }

  // 实际成绩 (track-record.js): how many pieces of this work the model did in your projects, and how many went well at the first try
  const realOf = row => data.results?.[role + '/' + kind]?.[row.provider + '|' + (row.model || 'default')] || null;
  const rateOf = r => (r ? (r.good + 1) / (r.n + 2) : -1);   // two of two is not above nineteen of twenty
  function realCell(row) {
    const r = realOf(row), box = make('span', 'lb-real' + (r ? '' : ' none'));
    if (!r) { box.textContent = '—'; box.title = '在你的项目里还没做过这类活'; return box; }
    const track = make('span', 'lb-real-bar'), fill = make('i');
    fill.style.setProperty('--w', Math.round(100 * r.good / r.n) + '%');
    track.append(fill);
    box.append(make('b', '', r.good + '/' + r.n), track);
    box.title = '在你的项目里做过 ' + r.n + ' 次，做好 ' + r.good + ' 次';
    return box;
  }

  function renderCompare(rows) {
    const box = root.querySelector('.lb-compare');
    if (!box) return;
    const picked = compareKeys.map(k => rows.find(r => r.key === k)).filter(Boolean);
    compareKeys = picked.map(r => r.key);
    if (picked.length < 2) {
      box.hidden = true;
      box.replaceChildren();
      return;
    }
    const [a, b] = picked;
    const diff = a.score - b.score;
    const lead = diff >= 0 ? a : b;
    // the same model at two efforts is two rows: the names say which is which
    const nameOf = r => r.label + (a.label === b.label && r.effort ? ' · ' + r.effortWord : '');
    const head = make('div', 'lb-compare-head');
    head.append(
      make('b', '', 'A vs B 对比'),
      make('span', 'lb-compare-delta', Math.abs(diff) < 0.05 ? '两项综合分持平' : nameOf(lead) + ' 领先 +' + Math.abs(diff).toFixed(1) + ' 分'),
    );
    const clear = make('button', 'lb-compare-clear', '清除对比');
    clear.type = 'button';
    clear.addEventListener('click', () => { compareKeys = []; move(paint); });
    head.append(clear);

    const grid = make('div', 'lb-compare-grid');
    for (const [tag, r] of [['A', a], ['B', b]]) {
      const col = make('div', 'lb-compare-col');
      const top = make('div', 'lb-compare-name');
      top.append(make('span', 'lb-compare-tag', tag), make('b', '', nameOf(r)), make('span', 'lb-compare-score', r.score.toFixed(1)));
      const track = make('div', 'lb-bar');
      const fill = make('span', 'lb-bar-own');
      fill.style.setProperty('--w', Math.max(4, Math.min(100, r.score)).toFixed(1) + '%');
      fill.style.width = fill.style.getPropertyValue('--w');
      track.append(fill);
      const sub = make('div', 'lb-compare-sub', '公共 ' + r.public + ' · 偏好 ' + (r.own === null ? '暂无' : r.own));
      col.append(top, track, sub);
      grid.append(col);
    }
    box.replaceChildren(head, grid);
    box.hidden = false;
  }

  function detailDrawer(row, topScore, board) {
    const wrap = make('div', 'lb-detail');
    const gap = row.score - topScore;
    const grid = make('div', 'lb-detail-grid');
    const meter = (label, val, cls) => {
      const item = make('div', 'lb-detail-item');
      const line = make('div', 'lb-detail-line');
      line.append(make('span', '', label), make('b', '', val === null ? '暂无' : val.toFixed(1)));
      const track = make('div', 'lb-bar');
      const fill = make('span', cls);
      const w = val === null ? 0 : Math.max(0, Math.min(100, val));
      fill.style.width = w.toFixed(1) + '%';
      track.append(fill);
      item.append(line, track);
      return item;
    };
    grid.append(
      meter('综合得分', row.score, 'lb-bar-own'),
      meter('公共评分（占 ' + Math.round((1 - board.weight) * 100) + '%）', row.public, 'lb-bar-pub'),
      meter('你的使用（占 ' + Math.round(board.weight * 100) + '%）', row.own === null ? null : Number(row.own), 'lb-bar-own'),
    );
    const meta = make('div', 'lb-detail-meta');
    meta.append(
      make('span', 'lb-delta-pill' + (Math.abs(gap) < 0.05 ? ' is-top' : ''),
        Math.abs(gap) < 0.05 ? '当前榜首 ★' : '距榜首 ' + gap.toFixed(1) + ' 分'),
      make('span', '', row.available ? '已连接' : '未连接'),
    );
    const cmpOn = compareKeys.includes(row.key);
    const cmpBtn = make('button', 'lb-cmp-btn' + (cmpOn ? ' on' : ''), cmpOn ? '已加入对比' : '加入 A/B 对比');
    cmpBtn.type = 'button';
    cmpBtn.addEventListener('click', () => {
      if (compareKeys.includes(row.key)) compareKeys = compareKeys.filter(k => k !== row.key);
      else {
        compareKeys = [...compareKeys.slice(-1), row.key];
      }
      move(paint);
    });
    meta.append(cmpBtn);
    wrap.append(grid, meta);
    wrap.addEventListener('click', e => e.stopPropagation());   // the row opens and closes on its own line, not in here
    return wrap;
  }

  function rowNode(row, board, i, topScore) {
    const isExpanded = expandedKey === row.key;
    const isCompared = compareKeys.includes(row.key);
    const li = make('li', 'lb-row' + (row.available ? '' : ' off') + (i < 3 ? ' top top-' + (i + 1) : '') + (isExpanded ? ' is-open' : '') + (isCompared ? ' is-cmp' : ''));
    li.dataset.key = li.dataset.id = row.key;   // id: a redraw knows it as the same row (redraw.js), so its bars go on from where they were
    li.style.setProperty('--i', String(i));
    li.setAttribute('role', 'button');
    li.setAttribute('tabindex', '0');
    li.setAttribute('aria-expanded', String(isExpanded));
    const pub = (1 - board.weight) * row.public, own = row.own === null ? 0 : board.weight * row.own;
    const who = make('div', 'lb-who');
    who.append(make('b', 'lb-model', row.label), make('span', 'lb-maker', row.name + (row.available ? '' : ' · 没连上')));
    const bar = make('div', 'lb-bar');
    bar.setAttribute('role', 'img');
    bar.setAttribute('aria-label', '总分 ' + row.score + '：公共 ' + row.public + (row.own === null ? '' : '，你的使用 ' + row.own));
    const a = make('span', 'lb-bar-pub'), b = make('span', 'lb-bar-own');
    a.style.setProperty('--w', pub.toFixed(1) + '%');
    b.style.setProperty('--w', own.toFixed(1) + '%');
    bar.append(a, b);
    bar.title = '公共评分 ' + row.public + ' 分' + (row.own === null ? '' : '，你的使用 ' + row.own + ' 分') + '，合计 ' + row.score;
    li.append(make('span', 'lb-rank', String(i + 1)), who, effortChip(row), realCell(row), bar, make('span', 'lb-score', String(Math.round(row.score))));
    if (isExpanded) li.append(detailDrawer(row, topScore, board));
    const toggle = () => {
      // the one that opens and the one that shuts change their height; the rows after them go along
      const shut = expandedKey, find = key => root.querySelector('.lb-row[data-key="' + CSS.escape(key) + '"]');
      expandedKey = shut === row.key ? '' : row.key;
      const draw = () => paint();
      const one = () => window.Motion.size(find(row.key), draw, () => find(row.key));
      if (shut && shut !== row.key && find(shut)) window.Motion.size(find(shut), one, () => find(shut)); else one();
    };
    li.addEventListener('click', toggle);
    li.addEventListener('keydown', e => {
      if (e.target === li && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggle(); }
    });
    return li;
  }

  const PAGES = [{ id: 'rank', word: '派活排名' }, { id: 'field', word: '研究实测' }];
  const SUBS = { rank: '公共评分打底，你的使用说了算', field: '各项目科研任务的实际表现，只作比较，不进综合排名' };
  const nameOf = id => options.nameOf?.(id) || Object.values(data?.boards || {}).flatMap(b => b.rows).find(r => r.provider === id)?.name || id;
  // which of the two pages is up; the ranking stays as it was left while the other one shows
  function turn() {
    const has = Boolean(options.samples && window.SwarmFigures);
    if (!has) page = 'rank';
    root.querySelector('.lb-pages').replaceWith(segments('lb-pages', PAGES, page, id => {
      page = id;
      window.Motion.size(root.querySelector('.lb-panel'), turn);
      for (const n of root.querySelectorAll(page === 'field' ? '.lb-field' : '.lb-roles, .lb-controls, .lb-legend, .lb-compare, .lb-cols, .lb-list, .lb-ring')) window.Motion.animate(n, [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', easing: 'out' });
      root.querySelector('.lb-pages [data-id="' + id + '"]').focus({ preventScroll: true }); }));
    root.querySelector('.lb-pages').hidden = !has;
    root.querySelector('.lb-sub').textContent = SUBS[page];
    root.querySelector('.lb-panel').dataset.page = page;
    const field = root.querySelector('.lb-field');
    field.hidden = page !== 'field';
    if (page === 'field') window.SwarmFigures.field(field, { samples: options.samples, who: a => [nameOf(a.provider), a.model].filter(Boolean).join(' · ') });
    else { field.replaceChildren(); if (data) paint(); }
  }

  // painting makes every button and row anew: the one the keyboard was on gets the focus back
  function heldFocus() {
    const on = document.activeElement;
    const seg = on.closest('.lb-seg'), row = on.closest('.lb-row');
    const find = seg ? '.' + seg.classList[1] + ' [data-id="' + CSS.escape(on.dataset.id) + '"]'
      : row ? '.lb-row[data-key="' + CSS.escape(row.dataset.key) + '"]' + (on === row ? '' : ' .lb-cmp-btn') : '';
    return () => { if (find) root.querySelector(find)?.focus({ preventScroll: true }); };
  }

  // Rows glide to their new places, new ones fade in, and the sheet takes its new height on one spring
  function move(change) {
    const panel = root.querySelector('.lb-panel');
    window.Motion.size(panel, () => window.Motion.list(root.querySelector('.lb-list'), '.lb-row', change, { keyOf: n => n.dataset.key, within: panel, also: () => [root.querySelector('.lb-cols')] }));
  }
  function paint() {
    if (!root || !data) return;
    const board = data.boards[role + '/' + kind];
    const list = root.querySelector('.lb-list');
    const again = heldFocus();
    const own = board.rows.some(r => r.own !== null);
    const real = board.rows.some(realOf);
    if ((!own && sortBy === 'own') || (!real && sortBy === 'real') || (!own && !real)) sortBy = 'score';
    root.querySelector('.lb-roles').replaceWith(segments('lb-roles', data.roles, role, id => { role = id; move(paint); }));
    root.querySelector('.lb-kinds').replaceWith(segments('lb-kinds small', [{ id: '', word: '全部类别' }, ...data.kinds], kind, id => { kind = id; move(paint); }));
    root.querySelector('.lb-sorts').replaceWith(segments('lb-sorts small', SORTS.filter(s => (own || s.id !== 'own') && (real || s.id !== 'real')), sortBy, id => { sortBy = id; move(paint); }));
    root.querySelector('.lb-sorts').hidden = !own && !real;
    root.querySelector('.lb-ring').replaceWith(ring(board.weight, data.cap));
    root.querySelector('.lb-note').textContent = board.changes
      ? '这一栏你改过 ' + Math.round(board.changes) + ' 次模型或强度，排名里你的使用占 ' + Math.round(board.weight * 100) + '%。'
      : '你还没在这类任务上改过模型或强度，现在全按公共评分排；在大纲里改派或用 /model /effort，这里就跟着你变。';
    root.querySelector('.lb-reset').hidden = !options.onReset || !Object.values(data.boards).some(b => b.changes);
    const sorted = [...board.rows].sort((a, b) => (sortBy === 'real' ? rateOf(realOf(b)) - rateOf(realOf(a)) : b[sortBy] - a[sortBy]) || a.rank - b.rank);
    const topScore = Math.max(...board.rows.map(r => r.score));
    renderCompare(sorted);
    const rows = sorted.map((r, i) => rowNode(r, board, i, topScore));
    list.replaceChildren(...rows);
    again();
    // the first time the bars grow in, one after another (lb-grow in leaderboard.css); after that each goes on from the length it had
    if (!list.classList.contains('grown')) { void list.offsetWidth; list.classList.add('grown'); }
  }

  function close() {
    if (!root || root.hidden || closing) return;
    root.classList.remove('open');
    root.classList.add('closing');
    closing = setTimeout(() => {
      closing = 0;
      root.hidden = true;
      root.classList.remove('closing');
      opener?.setAttribute('aria-expanded', 'false');
      opener?.focus();
    }, calm() ? 0 : ms('exit'));
  }

  function build() {
    root = document.getElementById('rank-sheet');
    if (!root || root.dataset.built) return root;
    root.dataset.built = '1';
    const panel = make('div', 'lb-panel');
    const head = make('header', 'lb-head');
    const titles = make('div', 'lb-titles');
    titles.append(make('h2', 'lb-title', '模型排行榜'), make('p', 'lb-sub', '公共评分打底，你的使用说了算'));
    const x = make('button', 'icon-btn page-close lb-close');
    x.type = 'button';
    x.setAttribute('aria-label', '关上排行榜');
    x.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-x"/></svg>';
    x.addEventListener('click', close);
    head.append(titles, make('div', 'lb-pages'), make('div', 'lb-ring'), x);
    const controls = make('div', 'lb-controls');
    controls.append(make('div', 'lb-kinds'), make('div', 'lb-sorts'));
    const legend = make('div', 'lb-legend');
    legend.append(make('span', 'lb-key pub', '公共评分'), make('span', 'lb-key own', '你的使用'), make('span', 'lb-note muted'));
    const compare = make('div', 'lb-compare');
    compare.hidden = true;
    const cols = make('div', 'lb-cols');
    cols.append(make('span', '', '#'), make('span', '', '模型'), make('span', '', '思考强度'), make('span', '', '实际成绩'), make('span', '', '公共评分 + 你的使用'), make('span', 'lb-col-score', '总分'));
    const reset = make('button', 'lb-reset link', '重置个人偏好 ›');
    reset.type = 'button';
    reset.title = '到 Memory「派活你爱用谁」，点 × 忘掉一类，那一类就重新按公共评分派';
    reset.hidden = true;
    reset.addEventListener('click', () => { const go = options.onReset; opener = null; close(); go(); });
    legend.append(reset);
    const field = make('div', 'lb-field sw sw-ground');
    field.hidden = true;
    panel.append(head, make('div', 'lb-roles'), controls, legend, compare, cols, make('ol', 'lb-list'), field);
    root.append(make('div', 'lb-scrim'), panel);
    root.querySelector('.lb-scrim').addEventListener('click', close);
    root.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    window.addEventListener('resize', () => root && !root.hidden && root.querySelectorAll('.lb-seg').forEach(placePill));
    return root;
  }

  async function open(api, from, more = {}) {
    if (!build()) return;
    options = { samples: api.modelSamples, ...more };
    page = more.page || 'rank';
    opener = from || null;
    if (closing) { clearTimeout(closing); closing = 0; root.classList.remove('closing'); }
    // the sheet grows out of the button that opened it
    if (from) {
      const r = from.getBoundingClientRect();
      root.style.setProperty('--from-x', (r.width ? r.left + r.width / 2 : window.innerWidth / 2) + 'px');
      root.style.setProperty('--from-y', (r.height ? r.top + r.height / 2 : window.innerHeight / 2) + 'px');
    }
    root.hidden = false;
    from?.setAttribute('aria-expanded', 'true');
    void root.offsetWidth;
    root.classList.add('open');
    data = null;
    turn();
    const asked = performance.now();
    try { data = await api.modelLeaderboard(); } catch { data = null; }
    if (!data) {
      root.querySelector('.lb-list').replaceChildren(make('li', 'lb-empty muted', '排行榜还没准备好，稍后再打开看看。'));
      return;
    }
    root.querySelector('.lb-list').classList.remove('grown');
    // there at once: it comes with the sheet; later than that, the sheet grows to hold it
    if (page === 'rank') { if (performance.now() - asked < ms('press')) paint(); else move(paint); }
    root.querySelector('.lb-close').focus({ preventScroll: true });
  }

  window.Leaderboard = { open, close };
})();

'use strict';
// 模型排行榜（2026-12-19，用户：「做一个排行榜，就像 AA 那个排行榜一样，对各家的模型还有思考强度进行排名，根据任务类型去排名」）。
// 顶栏「排行榜」打开一整页：上面按岗位（做规划/写代码/检查代码/看界面效果）切换，下面按任务类别（全部/界面/数据…）筛；
// 每一行是一个「模型 · 思考强度」组合，一根横条分两段：淡色是公共评分（各地真实使用评价 + 评测网站）占的份，
// 酒红是你自己的使用（你改模型、改强度）占的份，两段加起来就是总分。你的偏好改得越多占得越重，最多八成。
// 数据只在本机（model-choices.js leaderboard），这里只管画：切换时行按 FLIP 滑到新名次，横条依次长出来。
(function () {
  const EFFORT_BARS = { low: 1, medium: 2, high: 3, xhigh: 4 };
  let data = null, role = 'write', kind = '', root = null, opener = null, closing = 0;

  const make = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const ms = (name, k = 1) => (window.Motion ? window.Motion.ms(name, k) : 300 * k);
  const ease = name => (window.Motion ? window.Motion.ease(name) : 'ease-out');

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

  function rowNode(row, board, i) {
    const li = make('li', 'lb-row' + (row.available ? '' : ' off') + (i < 3 ? ' top top-' + (i + 1) : ''));
    li.dataset.key = row.key;
    li.style.setProperty('--i', String(i));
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
    li.append(make('span', 'lb-rank', String(row.rank)), who, effortChip(row), bar, make('span', 'lb-score', String(Math.round(row.score))));
    return li;
  }

  function paint(animate = true) {
    if (!root || !data) return;
    const board = data.boards[role + '/' + kind];
    if (!board) return;
    const list = root.querySelector('.lb-list');
    // FLIP: where each row was, so it can slide to its new place
    const before = new Map([...list.children].map(n => [n.dataset.key, n.getBoundingClientRect().top]));
    root.querySelector('.lb-roles').replaceWith(segments('lb-roles', data.roles, role, id => { role = id; paint(); }));
    root.querySelector('.lb-kinds').replaceWith(segments('lb-kinds small', [{ id: '', word: '全部类别' }, ...data.kinds], kind, id => { kind = id; paint(); }));
    root.querySelector('.lb-ring').replaceWith(ring(board.weight, data.cap));
    root.querySelector('.lb-note').textContent = board.changes
      ? '这一栏你改过 ' + Math.round(board.changes) + ' 次模型或强度，排名里你的使用占 ' + Math.round(board.weight * 100) + '%。'
      : '你还没在这类任务上改过模型或强度，现在全按公共评分排；在大纲里改派或用 /model /effort，这里就跟着你变。';
    const rows = board.rows.map((r, i) => rowNode(r, board, i));
    list.replaceChildren(...rows);
    const moving = animate && !calm();
    for (const n of rows) {
      const was = before.get(n.dataset.key);
      if (moving && was !== undefined) {
        const dy = was - n.getBoundingClientRect().top;
        if (Math.abs(dy) > 1) n.animate([{ transform: 'translateY(' + dy + 'px)' }, { transform: 'none' }], { duration: ms('slow'), easing: ease('spring') });
      }
    }
    // the bars grow in, one after another (lb-grow in leaderboard.css)
    list.classList.remove('grown');
    void list.offsetWidth;
    list.classList.add('grown');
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
    const x = make('button', 'lb-close');
    x.type = 'button';
    x.setAttribute('aria-label', '关上排行榜');
    x.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-x"/></svg>';
    x.addEventListener('click', close);
    head.append(titles, make('div', 'lb-ring'), x);
    const legend = make('div', 'lb-legend');
    legend.append(make('span', 'lb-key pub', '公共评分'), make('span', 'lb-key own', '你的使用'), make('span', 'lb-note muted'));
    const cols = make('div', 'lb-cols');
    cols.append(make('span', '', '#'), make('span', '', '模型'), make('span', '', '思考强度'), make('span', '', '公共评分 + 你的使用'), make('span', 'lb-col-score', '总分'));
    panel.append(head, make('div', 'lb-roles'), make('div', 'lb-kinds'), legend, cols, make('ol', 'lb-list'));
    root.append(make('div', 'lb-scrim'), panel);
    root.querySelector('.lb-scrim').addEventListener('click', close);
    root.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
    window.addEventListener('resize', () => root && !root.hidden && root.querySelectorAll('.lb-seg').forEach(placePill));
    return root;
  }

  async function open(api, from) {
    if (!build()) return;
    opener = from || null;
    if (closing) { clearTimeout(closing); closing = 0; root.classList.remove('closing'); }
    // the sheet grows out of the button that opened it
    if (from) {
      const r = from.getBoundingClientRect();
      root.style.setProperty('--from-x', (r.left + r.width / 2) + 'px');
      root.style.setProperty('--from-y', (r.top + r.height / 2) + 'px');
    }
    root.hidden = false;
    from?.setAttribute('aria-expanded', 'true');
    requestAnimationFrame(() => root.classList.add('open'));
    try { data = await api.modelLeaderboard(); } catch { data = null; }
    if (!data) {
      root.querySelector('.lb-list').replaceChildren(make('li', 'lb-empty muted', '排行榜还没准备好，稍后再打开看看。'));
      return;
    }
    paint(false);
    root.querySelector('.lb-close').focus({ preventScroll: true });
  }

  window.Leaderboard = { open, close };
})();

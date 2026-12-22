'use strict';
// Memory 页（2026-12-22，左栏「设置」上面的「Memory」）：软件记下的你的喜好，一页看全，每一条都能忘掉。
//   做东西的样子   一件小样品，照你喜欢的配色、风格、平台画出来（窗口、手机、海报、稿纸），旁边牵线标出是哪几条；
//                 学到过「做海报时」这类场合的，上面多几个签，点一个，样品跟着换。样品背后一团淡淡的霞雾，全页只有这一处
//   你常说的       一笔是一次的「正」字；已经定成规矩的是酒红，还在数的是淡金
//   派活你爱用谁   原来是谁 → 你换成了谁，横条是你的选择在排名里占的份
//   你拍过的板     一次一颗菱形，实心是答应，空心是没答应；点开看是哪件事
//   不用再问你     连续同意三次后自动放行的事
// 数据和忘掉都在 src/memory-page.js（主进程），这里只管画。
(function () {
  const COLOURS = [[/蓝/, '#2f6db5'], [/绿/, '#3f8f6c'], [/红/, '#b8404a'], [/紫/, '#7d5fb0'], [/橙|橘/, '#d8803a'], [/粉/, '#d9799a'], [/黄|金/, '#c99a2e'],
    [/黑白|灰/, '#4a4d54'], [/米|奶油|暖/, '#b98a5a']];
  const BARS = [34, 55, 42, 70, 40, 96, 60];
  // 「正」的五笔，按笔顺
  const STROKES = ['M4 4H28', 'M16 4V28', 'M16 15H26', 'M8 14V28', 'M2 28H30'];
  const EFFORT = { low: '低', medium: '中', high: '高', xhigh: '最高' };
  let api = null, root = null, opener = null, onToggle = () => {}, colour = null, data = null, scene = '', picked = '', closing = 0;

  const make = (tag, cls, ...kids) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.append(...kids.filter(k => k !== null && k !== undefined && k !== ''));
    return n;
  };
  function svg(box, paths, cls) {
    const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', box);
    s.setAttribute('aria-hidden', 'true');
    if (cls) s.setAttribute('class', cls);
    for (const [d, c] of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); if (c) p.setAttribute('class', c); s.append(p); }
    return s;
  }

  // ---- the sample, drawn from the words ---------------------------------------------------------------------------------------
  // words → what it looks like; anything the words do not say stays plain.
  function styleOf(items) {
    const t = items.map(i => i.text).join(' ');
    const hue = COLOURS.find(([re]) => re.test(t));
    return { hue: hue ? hue[1] : '', dark: /深色|暗色/.test(t), round: /可爱|卡通|活泼/.test(t), serif: /正式|沉稳|学术/.test(t), big: /字大|大字/.test(t),
      airy: /简洁|简约|极简|留白|克制/.test(t), bold: /大胆|鲜艳|高对比/.test(t), phone: /手机|小程序/.test(t) };
  }
  function shapeOf(name) {
    if (/海报|宣传|主视觉/.test(name)) return 'poster';
    return /论文|写作|稿/.test(name) ? 'paper' : 'app';
  }
  function screen(cls, look) {
    const bars = make('div', 'mem-bars', ...BARS.map((v, i) => {
      const b = make('i', i === 5 ? 'top' : '');
      b.style.height = v + '%';
      return b;
    }));
    return make('div', cls, make('div', 'mem-in', make('small', '', '十二月'), make('strong', '', '¥2,486'), bars, look.airy ? null : make('div', 'mem-lines', make('i'), make('i')),
      cls === 'mem-phone' ? make('u') : null));
  }
  function sample(shape, look) {
    const box = make('div', 'mem-sample is-' + shape + ['dark', 'round', 'serif', 'big', 'bold'].filter(k => look[k]).map(k => ' ' + k).join(''));
    box.setAttribute('aria-hidden', 'true');
    if (look.hue) box.style.setProperty('--hue', look.hue);
    if (shape === 'poster') box.append(make('div', 'mem-poster', make('i'), make('strong', '', '春日市集'), make('small', '', '周六 · 河边广场')));
    else if (shape === 'paper') box.append(make('div', 'mem-paper', make('strong', '', '摘要'), ...[96, 100, 92, 98, 64].map(w => { const l = make('i'); l.style.width = w + '%'; return l; }),
      make('div', 'mem-plot', svg('0 0 200 60', [['M2 54C40 50 60 34 92 30S150 12 198 6'], ['M2 56C50 54 90 46 120 42S170 34 198 30', 'b']]))));
    else {
      box.append(screen('mem-window', look));
      if (look.phone) box.append(screen('mem-phone', look));
    }
    return box;
  }

  // ---- forgetting ---------------------------------------------------------------------------------------------------------------
  function forgetButton(row, item, label) {
    const b = make('button', 'mem-x', svg('0 0 24 24', [['M6 6l12 12M18 6L6 18']]));
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const next = await api.memoryForget(item);
        await leave(row);
        data = next;
        paint();
      } catch {
        b.disabled = false;
        note('没能忘掉，请再试一次');
      }
    });
    return b;
  }
  // the row fades to mist, then the rest closes up
  async function leave(row) {
    const go = window.Motion.animate(row, [{ opacity: 1, filter: 'blur(0)', translate: '0 0' }, { opacity: 0, filter: 'blur(6px)', translate: '14px 0' }], { duration: 'exit', easing: 'in', fill: 'forwards' });
    if (go) await go.finished.catch(() => {});
  }
  const note = words => { root.querySelector('.mem-note').textContent = words; };

  // ---- the parts ----------------------------------------------------------------------------------------------------------------
  function section(name, aside, cls, ...body) {
    return make('section', 'mem-part ' + cls, make('h3', '', name, aside ? make('small', '', aside) : null), ...body);
  }
  function looks() {
    const names = ['', ...new Set(data.scenes.map(s => s.scene))];
    if (!names.includes(scene)) scene = '';
    const items = scene ? data.scenes.filter(s => s.scene === scene).map(s => ({ ...s, item: { type: 'scene', scene: s.scene, text: s.text } }))
      : data.looks.map(l => ({ ...l, item: { type: 'look', text: l.text } }));
    const style = styleOf(items);
    const tabs = names.length > 1 ? make('div', 'mem-tabs', ...names.map(n => {
      const b = make('button', n === scene ? 'on' : '', n || '平时');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(n === scene));
      b.addEventListener('click', () => { if (n !== scene) { scene = n; paint(); arrive(root.querySelector('.mem-stage')); } });
      return b;
    })) : null;
    const tags = make('ul', 'mem-tags', ...items.map(l => {
      const swatch = COLOURS.find(([re]) => re.test(l.text));
      const dot = swatch && (scene || l.kind === 'colour') ? make('i', 'mem-dot') : null;
      if (dot) dot.style.background = swatch[1];
      const li = make('li', '', dot, make('span', '', l.text));
      li.title = scene ? '来自 ' + l.projects.join('、') : { request: '从你的需求里听到的', answer: '你回答问题时说的', project: '从你的项目里看到的' }[l.source] || '';
      li.append(forgetButton(li, l.item, '忘掉「' + l.text + '」'));
      return li;
    }));
    const empty = items.length ? null : make('p', 'mem-empty', '说过喜欢什么颜色、什么样子，这里就会照着画出来。');
    return section('做东西的样子', items.length ? '新项目默认照这样' : '', 'mem-looks', tabs, make('div', 'mem-stage' + (items.length ? '' : ' none'), sample(shapeOf(scene), style), empty || tags));
  }
  function said() {
    if (!data.said.length) return section('你常说的', '', 'mem-said', make('p', 'mem-empty', '你退回或修改时说的话，会在这里一笔一笔记着。'));
    return section('你常说的', '一笔是一次', 'mem-said', make('ul', 'mem-rows', ...data.said.map(s => {
      const n = Math.min(5, s.times);
      const li = make('li', s.rule ? 'rule' : 'wait', svg('0 0 32 32', STROKES.map((d, i) => [d, i < n ? 'ink' : '']), 'mem-tally'), make('span', 'mem-words', s.text),
        make('small', '', s.rule ? '已是规矩' : s.times >= 2 ? '等你定成规矩' : '再说一次就问你'));
      li.querySelector('svg').setAttribute('aria-hidden', 'false');
      li.querySelector('svg').setAttribute('role', 'img');
      li.querySelector('svg').setAttribute('aria-label', s.times ? '说过 ' + s.times + ' 次' : '你直接定的');
      li.title = s.times > 5 ? '说过 ' + s.times + ' 次' : '';
      li.append(forgetButton(li, { type: 'said', text: s.text }, '忘掉「' + s.text + '」'));
      return li;
    })));
  }
  function face(id) {
    const f = make('span', 'mem-face');
    f.style.setProperty('--bird', colour(id));
    const pic = window.Mascots.picture(id, 'front');
    if (pic) f.append(pic);
    return f;
  }
  function choices() {
    if (!data.choices.length) return null;
    return section('派活你爱用谁', '横条是你的选择占的份', 'mem-who', make('ul', 'mem-rows', ...data.choices.map(c => {
      const bar = make('i');
      bar.style.setProperty('--w', c.share + '%');
      const li = make('li', '', make('span', 'mem-words', c.words), make('span', 'mem-move', c.from ? face(c.from) : null, c.to ? face(c.to) : null,
        c.effort ? make('em', '', '强度' + EFFORT[c.effort]) : null), make('span', 'mem-share', bar), make('small', '', '改过 ' + c.changes + ' 次'));
      li.title = (c.name ? '你换成了 ' + c.name + '，' : '') + '你的选择占 ' + c.share + '%';
      li.append(forgetButton(li, { type: 'choice', role: c.role, kind: c.kind }, '忘掉「' + c.words + '」的选择，重新按公共评分派'));
      return li;
    })));
  }
  const day = at => { const d = new Date(at); return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日'; };
  const keyOf = d => d.folder + '\n' + d.at;
  function decisions() {
    if (!data.decisions.length) return null;
    const yes = data.decisions.filter(d => d.yes).length;
    const now = data.decisions.find(d => keyOf(d) === picked);
    const row = make('div', 'mem-gems', ...[...data.decisions].reverse().map(d => {
      const b = make('button', (d.yes ? 'yes' : 'no') + (d === now ? ' on' : ''), make('i'));
      b.type = 'button';
      b.title = d.q + ' ' + d.answer;
      b.setAttribute('aria-label', d.q + '：' + d.answer);
      b.setAttribute('aria-pressed', String(d === now));
      b.addEventListener('click', () => { picked = d === now ? '' : keyOf(d); paint(); arrive(root.querySelector('.mem-said-yes')); });
      return b;
    }));
    let foot;
    if (now) {
      foot = make('div', 'mem-said-yes one', make('b', '', now.answer), make('span', 'mem-words', now.q), make('small', '', now.project + ' · ' + day(now.at)));
      foot.append(forgetButton(foot, { type: 'decision', folder: now.folder, at: now.at }, '忘掉这一次'));
    } else {
      foot = make('div', 'mem-said-yes', make('span', '', make('b', '', String(yes)), '答应了'), make('span', '', make('b', '', String(data.decisions.length - yes)), '没答应'));
    }
    return section('你拍过的板', '最近 ' + data.decisions.length + ' 次', 'mem-calls', row, foot);
  }
  function allows() {
    if (!data.allows.length) return null;
    return section('不用再问你', '连续同意 3 次后学到的', 'mem-allow', make('ul', 'mem-rows', ...data.allows.map(a => {
      const li = make('li', '', make('span', 'mem-words', a.words), make('small', '', a.project + (a.uses ? ' · 替你点过 ' + a.uses + ' 次' : '')));
      li.append(forgetButton(li, { type: 'allow', id: a.id }, '以后还是先问我'));
      return li;
    })));
  }

  function paint() {
    const top = root.scrollTop;
    note('');
    root.querySelector('.mem-grid').replaceChildren(make('div', 'mem-col', looks(), decisions() || ''), make('div', 'mem-col', said(), choices() || '', allows() || ''));
    root.scrollTop = top;
  }
  const arrive = el => window.Motion.animate(el, [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], { duration: 'base', easing: 'out' });

  // ---- coming and going -----------------------------------------------------------------------------------------------------------
  const isOpen = () => Boolean(root) && !root.hidden && !closing;
  async function load() {
    data = await api.memoryPage();
    paint();
  }
  async function open() {
    if (isOpen()) return;
    clearTimeout(closing);
    closing = 0;
    root.classList.remove('closing');
    root.hidden = false;
    // the page grows out of the line in the left panel that opened it
    const r = opener.getBoundingClientRect(), m = root.getBoundingClientRect();
    root.style.setProperty('--from-y', Math.max(0, r.top + r.height / 2 - m.top) + 'px');
    void root.offsetWidth;
    root.classList.add('open');
    onToggle();
    try { await load(); } catch { note('Memory 还没准备好，稍后再打开看看。'); return; }
    [...root.querySelectorAll('.mem-part')].forEach((p, i) => window.Motion.animate(p, [{ opacity: 0, translate: '0 14px' }, { opacity: 1, translate: '0 0' }],
      { duration: 'slow', easing: 'out', delay: window.Motion.ms('stagger') * (i + 1), fill: 'backwards' }));
  }
  function close() {
    if (!isOpen()) return;
    root.classList.remove('open');
    root.classList.add('closing');
    closing = setTimeout(() => { closing = 0; root.hidden = true; root.classList.remove('closing'); }, window.Motion.calm() ? 0 : window.Motion.ms('exit'));
    onToggle();
  }
  // something new was learned while the page is open: it appears here too
  const refresh = () => { if (isOpen()) load().catch(() => {}); };

  function mount(options) {
    ({ api, root, opener, onToggle, colour } = options);
    root.replaceChildren(make('div', 'mem-inner', make('header', 'mem-head', make('h2', '', 'Memory'), make('small', '', '只存在这台电脑，点 × 就忘掉'),
      Object.assign(make('span', 'mem-note'), { role: 'status' })), make('div', 'mem-grid')));
    opener.addEventListener('click', () => (isOpen() ? close() : open()));
  }

  const out = { mount, open, close, isOpen, refresh, styleOf, shapeOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.MemoryPage = out;
})();

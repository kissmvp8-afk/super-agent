'use strict';
// The module card of the outline as a picture (2026-12-22 用户：「文字太多了，不直观」，在三版样张里选了「圆环」): the AI that writes, the
// ring of the difficulty score, the AI that checks, in one row; and a question's options as cards with a drawing. What a part of
// the picture means is said in one line under it when the mouse or the keyboard rests on it (.mf-say), never all the time.
//
//   ModuleFigure.arcs({ points, items }) -> [{ id, from, to, cut }], span   （纯函数，node 里可测）
//   ModuleFigure.row({ writer, checker, extras, score, level, onLevel, action, fresh })
//   ModuleFigure.options({ options, icons, answer, locked, onChoose })
(function () {
  const LEVELS = [['light', '轻'], ['normal', '常规'], ['hard', '难']];
  const POINTS = { base: '每个模块的起点', reason: '需要推理或设计算法', risk: '出错代价大', shared: '和别的模块共用接口', after: '要等别的模块先做完',
    criteria: '验收标准有 4 条以上', parts: '组成部分有 4 个以上', reuse: '用了现成模块', chore: '只是文档、配置或整理' };
  const signed = n => (n > 0 ? '+' : '−') + Math.abs(n);

  // Where each reason lies on the ring, in points. What adds comes one after another from the start; what takes away (cut) lies
  // over the end of it. span: how many points the whole ring stands for.
  function arcs(score) {
    const list = [{ id: 'base', points: 1, why: '' }, ...((score && score.items) || [])];
    const out = [];
    let at = 0;
    for (const i of list) if (i.points > 0) { out.push({ ...i, from: at, to: at + i.points, cut: false }); at += i.points; }
    const span = Math.max(8, at);
    for (const i of list) if (i.points < 0) { const from = Math.max(0, at + i.points); if (from < at) out.push({ ...i, from, to: at, cut: true }); at = from; }
    return { list: out, span };
  }

  // The drawings the planning AI may name for an option (super_agent/outline_plans.py OPTION_ICONS; the two lists are the same).
  const ICONS = {
    computer: 'M5 5h14v10H5zM2.5 19h19',
    phone: 'M8 3h8v18H8zM11 18h2',
    sync: 'M2 6h11v8H2zM1 17h13M17.5 5h5v14h-5zM19.5 16.500h1',
    cloud: 'M7 18a4 4 0 0 1-.5-8 5.5 5.5 0 0 1 10.7 1A3.5 3.5 0 0 1 17 18z',
    lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3M12 14.500v2',
    person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4.5 20.500c.5-4 3.5-6 7.5-6s7 2 7.5 6',
    people: 'M9 11.500a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7zM2.5 19.500c.4-3.5 2.9-5.2 6.5-5.200s6.1 1.7 6.5 5.200M16 5a3.3 3.3 0 0 1 0 6.300M18 14.800c2 .7 3.2 2.3 3.5 4.7',
    table: 'M4 5h16v14H4zM4 10h16M4 14.500h16M10 5v14',
    chart: 'M4 4v16h16M8 16v-4M12 16V8M16 16v-6',
    calendar: 'M4 6h16v14H4zM4 10.500h16M8.5 3.500V8M15.5 3.500V8',
    bell: 'M6 16.500V11a6 6 0 0 1 12 0v5.500l1.5 1.500h-15zM10.5 20.500h3',
    picture: 'M4 5h16v14H4zM4 16l5-5 4 4 2.5-2.500L20 17M15.5 9h.01',
    file: 'M6 3h8l4 4v14H6zM14 3v4h4M9 12h6M9 16h6',
    money: 'M12 20.500a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM9 8l3 4 3-4M9 12.500h6M9 15h6M12 12v5',
    speed: 'M4 18a9 9 0 1 1 16 0M12 14.500l4-5',
    shield: 'M12 3l7.5 3v5.500c0 4.5-3 7.5-7.5 9.5-4.5-2-7.5-5-7.5-9.500V6zM9 12l2.2 2.200L15.5 10',
    palette: 'M12 3.500a8.5 8.5 0 0 0 0 17c1.8 0 2-1.2 1.4-2.2-.7-1.3.1-2.5 1.6-2.500h2.500c2 0 3-1.5 3-3.8 0-5-4-8.5-8.5-8.500zM7.5 12h.01M9.5 8h.01M14.5 8h.01',
    globe: 'M12 20.500a8.5 8.5 0 1 0 0-17 8.5 8.5 0 0 0 0 17zM3.5 12h17M12 3.500c-5 5-5 12 0 17M12 3.500c5 5 5 12 0 17',
  };
  // Why the records moved this work here (track-record.js): { text, words }. was / now: how many of this kind each did, how many went well.
  function proof({ why, was, now }, kind, from) {
    if (why === 'share') return { text: '轮到它', brief: '轮着分的：它额度更宽裕、最近干得更少', words: '几家都能胜任，按剩余额度和最近干的活轮着分：原定 ' + from + '，这块轮到它' };
    const did = r => '做过 ' + r.n + ' 次、做好 ' + r.good + ' 次';
    const mine = now.n ? '它在你这里' + did(now) : '它在你这里还没做过，先试试';
    const old = was.n ? '原定的 ' + from + ' ' + did(was) : '原定的 ' + from + ' 还没有记录';
    const short = r => (r.n ? ' ' + r.n + ' 次成 ' + r.good : ' 还没做过');
    return { text: now.n ? now.n + ' 次成 ' + now.good : '换人试试', brief: '按成绩换的：它' + short(now) + '，' + from + short(was),
      words: kind + '类的活，按成绩换的：' + mine + '，' + old + (why === 'cheaper' ? '；做得差不多，更省' : '') };
  }

  if (typeof document === 'undefined') { if (typeof module !== 'undefined') module.exports = { arcs, proof, ICONS: Object.keys(ICONS), POINTS }; return; }

  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function svg(tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }
  function icon(d, box = 16, cls = 'mf-icon') { const s = svg('svg', { viewBox: `0 0 ${box} ${box}`, class: cls, 'aria-hidden': 'true' }); s.append(svg('path', { d })); return s; }
  const GLYPH = {
    write: 'M3 13l1-3.2 6.6-6.600a1.3 1.3 0 0 1 1.9 0l.3.3a1.3 1.3 0 0 1 0 1.900L6.2 12z',
    check: 'M7 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM10 10l3.5 3.5',
    auto: 'M3 8.500l3.2 3.200L13 4.8',
    screenshot: 'M2.5 3.500h11v9h-11zM2.5 10.500l3-3 2.5 2.5 1.5-1.5 4 3.5',
    person: 'M5.5 8.500V3.800a1 1 0 0 1 2 0V7m0-1.200a1 1 0 0 1 2 0V7m0-.3a1 1 0 0 1 2 0v3.300c0 2.3-1.4 4-3.5 4-1.8 0-2.6-.8-3.5-2.200L3.2 9.500c-.5-.9.8-1.7 1.5-.8l.8 1',
    base: 'M8 9.500a1.5 1.5 0 1 0 0-3 1.5 1.5 0 0 0 0 3z',
    reason: 'M5.8 11.300C4.2 10.3 3.3 9 3.3 7a4.7 4.7 0 0 1 9.4 0c0 2-.9 3.3-2.5 4.300v1.500H5.800zM6.5 14.600h3',
    risk: 'M8 2.500l6 10.500H2zM8 6.500v3M8 11.200v.1',
    shared: 'M6.5 9.500l3-3M7 4.500l1.2-1.200a2.5 2.5 0 0 1 3.5 3.500L10.5 8M5.5 8L4.3 9.200a2.5 2.5 0 0 0 3.5 3.500L9 11.5',
    after: 'M4 2.500h8M4 13.500h8M5 2.500c0 3 6 4 6 5.500s-6 2.5-6 5.500M11 2.500c0 3-6 4-6 5.500s6 2.5 6 5.5',
    criteria: 'M3 4l1 1 1.5-2M3 8l1 1 1.5-2M3 12l1 1 1.5-2M8 4.300h5M8 8.300h5M8 12.300h5',
    parts: 'M2.5 2.500h4.500v4.500H2.500zM9 2.500h4.500v4.500H9zM2.5 9h4.500v4.500H2.500zM9 9h4.500v4.500H9z',
    reuse: 'M3 7.500a5 5 0 0 1 9-2.500M12.5 2.500V5H10M13 8.500a5 5 0 0 1-9 2.500M3.5 13.500V11H6',
    chore: 'M4 2.500h5.500L12 5v8.500H4zM6 7h4M6 9.500h4',
  };
  const glyph = name => icon(GLYPH[name] || GLYPH.base);

  // One line under the picture: what the thing under the mouse (or the keyboard) is. It keeps its height, so nothing jumps.
  function speaker(box) {
    const line = el('div', 'mf-say');
    line.setAttribute('aria-hidden', 'true');   // every part says the same words as its own label
    const tell = (node, words) => {
      node.setAttribute('aria-label', words);
      const on = () => { line.textContent = words; box.classList.add('is-saying'); };
      const off = () => box.classList.remove('is-saying');
      node.addEventListener('pointerenter', on);
      node.addEventListener('pointerleave', off);
      node.addEventListener('focus', on);
      node.addEventListener('blur', off);
    };
    return { line, tell };
  }

  function person(who, kind, tell) {
    const box = el('span', 'mf-who' + (who.small ? ' is-small' : ''));
    box.tabIndex = 0;
    box.setAttribute('role', 'img');
    const face = window.AiFace.fill(el('span', 'sf-face'), who.ai, { check: kind === 'check' });
    const seat = el('span', 'mf-face');
    const mark = el('i', 'mf-mark');
    mark.append(glyph(kind));
    seat.append(face, mark);
    box.append(seat, el('b', null, who.name));
    if (who.effort) {
      const bars = el('span', 'mf-bars');
      for (let i = 1; i <= 4; i++) bars.append(el('i', i <= who.effort ? 'on' : ''));
      box.append(bars);
    }
    if (who.proof) {
      const chip = el('span', 'mf-proof');
      chip.append(glyph('criteria'), el('span', null, who.proof.text));
      box.append(chip);
    }
    tell(box, who.words + (who.proof ? '。' + who.proof.words : ''));
    return box;
  }

  const R = 40, ROUND = 2 * Math.PI * R, SWEEP = ROUND * .75;
  function ring(score, level, tell, fresh) {
    const word = (LEVELS.find(l => l[0] === level) || [])[1] || '';
    const box = el('span', 'mf-ring' + (fresh ? ' is-fresh' : ''));
    const s = svg('svg', { viewBox: '0 0 100 100' });
    const track = svg('circle', { class: 'mf-track', cx: 50, cy: 50, r: R, 'stroke-dasharray': SWEEP + ' ' + ROUND });
    s.append(track);
    const { list, span } = arcs(score), unit = SWEEP / span, bows = new Map();
    list.forEach((a, n) => {
      const c = svg('circle', { class: 'mf-arc' + (a.cut ? ' is-cut' : ''), 'data-id': a.id, cx: 50, cy: 50, r: R,
        'stroke-dasharray': Math.max(1, (a.to - a.from) * unit - 2) + ' ' + ROUND, 'stroke-dashoffset': -a.from * unit });
      c.style.setProperty('--n', n);
      bows.set(a.id, c);
      s.append(c);
    });
    const number = svg('text', { class: 'mf-number', x: 50, y: 58 });
    number.textContent = String(score.points).replace('-', '−');
    const name = svg('text', { class: 'mf-level', x: 50, y: 91 });
    name.textContent = word;
    s.append(number, name);
    box.append(s);
    box.tabIndex = 0;
    box.setAttribute('role', 'img');
    tell(box, '难度 ' + score.points + ' 分，' + word + (score.set ? '（你定的）' : ''));
    return { box, bows };
  }

  function row({ writer, checker, extras = [], score = null, level = null, onLevel = null, action = null, fresh = false, label = '' }) {
    const box = el('div', 'mf');
    const { line, tell } = speaker(box);
    const top = el('div', 'mf-row');
    top.setAttribute('role', 'group');
    if (label) top.setAttribute('aria-label', label);
    const dial = score && ring(score, level, tell, fresh);
    top.append(person(writer, 'write', tell), dial ? dial.box : el('span', 'mf-wire'), person(checker, 'check', tell));
    for (const x of extras) top.append(person({ ...x, small: true }, x.kind, tell));
    if (action) top.append(action);
    box.append(top);
    if (score) {
      const under = el('div', 'mf-under');
      const why = el('div', 'mf-why');
      for (const i of score.items) {
        const chip = el('span', 'mf-point');
        chip.dataset.id = i.id;
        chip.tabIndex = 0;
        chip.setAttribute('role', 'img');
        chip.append(glyph(i.id), el('span', null, signed(i.points)));
        tell(chip, (POINTS[i.id] || i.id) + (i.why ? '：' + i.why : ''));
        const bow = dial.bows.get(i.id);
        const light = on => () => { dial.box.classList.toggle('is-lit', on); if (bow) bow.classList.toggle('on', on); };
        for (const e of ['pointerenter', 'focus']) chip.addEventListener(e, light(true));
        for (const e of ['pointerleave', 'blur']) chip.addEventListener(e, light(false));
        why.append(chip);
      }
      const dots = el('div', 'mf-dots');
      dots.setAttribute('role', 'group');
      dots.setAttribute('aria-label', '难度档位');
      for (const [value, word] of LEVELS) {
        const b = el('button', 'mf-dot'), on = value === level, mine = score.set === value;
        b.type = 'button';
        b.dataset.level = value;
        b.disabled = !onLevel;
        b.setAttribute('aria-pressed', String(on));
        if (mine) b.classList.add('is-mine');
        tell(b, mine ? word + '，你定的；再点一次按分数算' : on ? word + '，按分数算的；点一下定住' : '改成' + word);
        b.addEventListener('click', () => onLevel(mine ? null : value));
        dots.append(b);
      }
      under.append(why, dots);
      box.append(under);
    }
    box.append(line);
    return box;
  }

  // how a criterion is checked: a small sign after its words
  function check(kind, words) {
    const s = el('span', 'mf-check');
    s.dataset.kind = kind;
    s.setAttribute('role', 'img');
    s.setAttribute('aria-label', words);
    s.title = words;
    s.append(glyph(kind));
    return s;
  }

  // The options of a question: a card each (the first is the one the planning AI recommends), and a pencil that opens into a line to write on.
  function options({ options: list, icons = null, answer = null, locked = false, onChoose }) {
    const box = el('div', 'mf-options');
    const own = answer !== null && !list.includes(answer);
    list.forEach((words, n) => {
      const b = el('button', 'mf-option' + (answer === words ? ' on' : ''));
      b.type = 'button';
      b.disabled = locked;
      b.setAttribute('aria-pressed', String(answer === words));
      b.setAttribute('aria-label', words);
      const d = icons && ICONS[icons[n]];
      b.append(d ? icon(d, 24, 'mf-draw') : el('i', 'mf-roman', ['I', 'II', 'III', 'IV', 'V'][n]), el('b', null, words));
      if (n === 0) { const seal = el('span', 'mf-seal', '荐'); seal.title = '规划 AI 推荐'; b.append(seal); }
      b.addEventListener('click', () => { if (answer !== words) onChoose(words); });
      box.append(b);
    });
    if (locked && !own) return box;
    const mine = el('div', 'mf-own' + (own ? ' on' : ''));
    const open = el('button', 'mf-pen');
    open.type = 'button';
    open.disabled = locked;
    open.title = '自己写';
    open.setAttribute('aria-label', '自己写');
    open.append(glyph('write'));
    if (own) open.append(el('b', null, answer));
    const form = el('form', 'mf-write');
    form.hidden = true;
    const input = el('input');
    input.placeholder = '写你想要的';
    input.setAttribute('aria-label', '自己写');
    if (own) input.value = answer;
    const ok = el('button', 'mf-ok');
    ok.type = 'submit';
    ok.setAttribute('aria-label', '用这个回答');
    ok.append(glyph('auto'));
    form.append(input, ok);
    open.addEventListener('click', () => { mine.classList.add('is-open'); open.hidden = true; form.hidden = false; input.focus(); });
    input.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); mine.classList.remove('is-open'); form.hidden = true; open.hidden = false; open.focus(); } });
    form.addEventListener('submit', e => { e.preventDefault(); if (input.value.trim()) onChoose(input.value.trim()); });
    mine.append(open, form);
    box.append(mine);
    return box;
  }

  window.ModuleFigure = { arcs, proof, row, check, options, icon: glyph };
})();

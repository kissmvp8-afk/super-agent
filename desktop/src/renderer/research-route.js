'use strict';
// 开跑前那一页的路线（2026-12-25 用户选「一条路线」）：数据 → 基线 → 改进 ⇄ 达标 → 复现 → 同场比，画成一张图。每样设置长在它自己那一站，点哪一站，
// 图下面就换成那一站；要用户答的那一站亮着。这里只管画和换，每一站放什么、现在是什么样由 research.js 的 roadmapCard 给。
//   ResearchRoute.build({ claim, goal, state, numbers, stops, loop, ground, panels, pick }) -> { node, paint, open }
//   numbers() [{ sign, value, unit, label }]   stops() [{ key, name, words, need, off }]   loop() 回头那道弧上的字   ground() 训练机 { name, need } | null
//   pick() 没点过时自己停在哪一站（null = 都齐了）   state 记在草稿上：station 点了哪一站，was 上次哪几站亮着，shown 上次画的是哪一站
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const NS = 'http://www.w3.org/2000/svg';
  const MARK = {
    data: 'M5 6a8 3 0 0 0 16 0a8 3 0 0 0-16 0v13c0 1.700 3.600 3 8 3s8-1.300 8-3V6M5 12.500c0 1.700 3.600 3 8 3s8-1.300 8-3',
    base: 'M4 20h18M7 20v-6M13 20v-9M19 20v-5',
    loop: 'M21 13a8 8 0 1 1-2.500-5.800M19 3v5h-5',
    gate: 'M6 23V4M6 5h13l-3.500 4L19 13H6',
    seed: 'M3 13a3 3 0 0 0 6 0a3 3 0 0 0-6 0M10 13a3 3 0 0 0 6 0a3 3 0 0 0-6 0M17 13a3 3 0 0 0 6 0a3 3 0 0 0-6 0',
    versus: 'M4 6h17M4 13h11M4 20h7',
  };
  function drawing(box, d, cls) {
    const svg = document.createElementNS(NS, 'svg'), path = document.createElementNS(NS, 'path');
    svg.setAttribute('viewBox', box); svg.setAttribute('aria-hidden', 'true'); svg.setAttribute('class', cls);
    path.setAttribute('d', d); svg.append(path);
    return svg;
  }
  const say = (node, text) => { if (node.textContent !== text) node.textContent = text; };

  function build({ claim, goal, state, numbers, stops, loop, ground, panels, pick }) {
    const node = el('div', 'rr'), head = el('div', 'rr-head'), title = el('div', 'rr-title'), figures = el('div', 'rr-numbers');
    title.append(el('h3', 'rs-goal', claim));
    title.firstChild.title = claim;
    if (goal) title.append(el('p', 'note', goal));
    head.append(title, figures);
    const map = el('div', 'rr-map'), slot = el('div', 'rr-slot');
    const made = new Map(), first = stops();
    map.style.setProperty('--stops', first.length);
    first.forEach(s => {
      const b = el('button', 'rr-stop'), ring = el('span', 'rr-ring'), words = el('span', 'rr-words');
      b.type = 'button'; b.dataset.stop = s.key;
      ring.append(drawing('0 0 26 26', MARK[s.key], 'rr-mark'));
      b.append(ring, el('b', '', s.name), words);
      if (s.key === 'loop') {   // 没达标就回来：从「达标」弯回「改进」
        const back = el('span', 'rr-back'), text = el('span', 'rr-back-words'), arc = drawing('0 0 100 44', 'M100 44C100 -8 0 -8 0 40', 'rr-arc');
        arc.setAttribute('preserveAspectRatio', 'none');
        back.append(text, arc); b.append(back);
      }
      b.addEventListener('click', () => open(s.key));
      map.append(b);
      made.set(s.key, { b, words });
    });
    const floor = el('button', 'rr-ground'); floor.type = 'button'; floor.dataset.stop = 'machine';
    floor.append(el('i'), el('span', ''));
    floor.addEventListener('click', () => open('machine'));
    for (const [key, panel] of Object.entries(panels)) { panel.classList.add('rr-panel'); panel.dataset.panel = key; slot.append(panel); }
    const ready = el('div', 'rr-panel');
    ready.dataset.panel = 'ready';
    ready.append(el('p', 'rr-q', '都齐了，可以开跑'), el('p', 'note', '点图上任何一站都能改'));
    slot.append(ready);
    node.append(head, map, floor, slot);

    const now = () => (state.station && panels[state.station] ? state.station : pick() || 'ready');
    function show() {
      const key = now(), at = first.findIndex(s => s.key === key);
      for (const p of slot.children) p.hidden = p.dataset.panel !== key;
      for (const [k, m] of made) { m.b.classList.toggle('on', k === key); m.b.setAttribute('aria-pressed', String(k === key)); }
      floor.classList.toggle('on', key === 'machine'); floor.setAttribute('aria-pressed', String(key === 'machine'));
      slot.classList.toggle('has-notch', at >= 0 || key === 'machine');
      slot.style.setProperty('--at', (at >= 0 ? (at + .5) / first.length : .5 + .5 / first.length) * 100 + '%');
      if (state.shown !== key) {   // 换了一站才动一下；训练日志、后台刷新重画时不动
        state.shown = key;
        slot.classList.remove('is-in'); void slot.offsetWidth; slot.classList.add('is-in');
      }
    }
    function open(key) { state.station = key; paint(); }
    function paint() {
      figures.replaceChildren(...numbers().map(n => {
        const b = el('button', 'rr-number'), big = el('b');
        b.type = 'button';
        big.append(el('i', '', n.sign), document.createTextNode(n.value), ...(n.unit ? [el('u', '', n.unit)] : []));
        b.append(big, el('span', '', n.label));
        b.addEventListener('click', () => open('gate'));
        return b;
      }));
      const was = state.was || {}, is = {};
      for (const s of stops()) {
        const m = made.get(s.key);
        if (!m) continue;
        say(m.words, s.words);
        m.b.classList.toggle('need', Boolean(s.need)); m.b.classList.toggle('off', Boolean(s.off));
        if (was[s.key] && !s.need) m.b.classList.add('is-settled');   // 刚答完：这一站落定，线接上
        is[s.key] = Boolean(s.need);
      }
      state.was = is;
      const back = map.querySelector('.rr-back-words');
      if (back) say(back, loop());
      const g = ground();
      floor.hidden = !g;
      if (g) { say(floor.lastChild, g.name); floor.classList.toggle('need', Boolean(g.need)); }
      show();
    }
    paint();
    return { node, paint, open };
  }
  // 连跑几轮：一排珠子，底下是一根真的滑杆（能拖、能用方向键，能调到 0）
  function beads({ max, value, label, onChange }) {
    const box = el('span', 'rr-beads'), input = el('input');
    const dots = Array.from({ length: max }, () => el('i'));
    Object.assign(input, { type: 'range', min: '0', max: String(max), step: '1' });
    input.value = String(value);
    input.setAttribute('aria-label', label);
    const paint = () => dots.forEach((d, i) => d.classList.toggle('on', i < Number(input.value)));
    input.addEventListener('input', () => { onChange(Number(input.value)); paint(); });
    paint();
    box.style.setProperty('--beads', max);
    box.append(...dots, input);
    return box;
  }
  window.ResearchRoute = { build, beads };
})();

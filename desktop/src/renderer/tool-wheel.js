'use strict';
// 圆环菜单（2026-12-28 用户发来一段录屏：「把这个做到里面」）：左栏一颗胶囊，按住就铺开成一圈，拖到哪一格就去哪，继续往外拖是那一格的几个动作，
// 松手即选中，圆环收回成胶囊。这里只管圆环怎么算、怎么画、怎么接鼠标、手指和键盘；圈里放什么、各写什么字在 wheel-tools.js。
//
//   ToolWheel.mount({ pill, items, onOpen }) → { open(how), close(), refresh(), isOpen }
//     pill    那颗胶囊按钮（里面有 .tw-pill-icon、.tw-pill-name，可以有 .tw-pill-key）
//     items() 每次打开时现取：[{ id, label, icon, hub: { big, small }, run, acts: [{ label, hub, run }] }]；icon 是 #i-w-… 的名字
//     refresh() 数来晚了：圆环还开着就换上新的字
//
// 三种开法：按住拖，松手选中；点一下（或读屏的「按下」）开着不收，再点一格；键盘 Ctrl/⌘ + J 或焦点不在输入框时的空格，按住移动鼠标再松开，
// 或轻按一下之后用方向键。圈里的动作只带人过去，不开工、不花钱、不删东西（wheel-tools.js 开头写了为什么）。
//
// 动起来的都是弹簧（临界阻尼，不回弹），快慢取自 tokens.css 的动效时长；系统要求减少动态效果时直接到终点。
(() => {
  // ---- geometry (no DOM: tool-wheel.test.js) ----------------------------------------------------------------------------------------
  // Angles are degrees, clockwise, 0 at the top.
  const SIZE = { hub: 87, in: 92, out: 152, bulge: 8, gap: 5, corner: 11, tierIn: 165, tier: 34, tick: 14, reach: 202, paper: 190 };
  const WEIGHT = [1.78, 1.12, .86, .64, .52];   // how wide a seat is by how far it is from the one under the hand
  const TICKS = 9;                              // per seat
  const rad = a => a * Math.PI / 180, mod = a => ((a % 360) + 360) % 360;
  const at = (r, a) => [r * Math.sin(rad(a)), -r * Math.cos(rad(a))];
  const near = (a, to) => a + 360 * Math.round((to - a) / 360);   // the same direction, written as close to `to` as it can be
  const turnedOver = a => { const m = mod(a); return m > 90 && m < 270; };   // the lower half is read the other way round, so no word stands on its head

  // where each of n seats begins and ends; the one under the hand stays where it was and the others make room
  function spans(n, on = -1) {
    const step = 360 / n;
    if (on < 0) return Array.from({ length: n }, (_, i) => [i * step, (i + 1) * step]);
    const dist = i => { const d = Math.abs(i - on); return Math.min(d, n - d); };
    const w = Array.from({ length: n }, (_, i) => WEIGHT[Math.min(dist(i), WEIGHT.length - 1)]), sum = w.reduce((a, b) => a + b, 0), out = Array(n);
    let a = (on + .5) * step - w[on] / sum * 180;
    for (let k = 0; k < n; k++) { const i = (on + k) % n, b = a + w[i] / sum * 360; out[i] = i < on ? [a - 360, b - 360] : [a, b]; a = b; }
    return out;
  }
  // the small seats outside one seat, each as wide as its word, in reading order
  function tier(mid, widths) {
    const r = SIZE.tierIn + SIZE.tier / 2, deg = widths.map(w => w / r * 180 / Math.PI), total = deg.reduce((a, b) => a + b, 0), over = turnedOver(mid);
    let a = mid + (over ? total / 2 : -total / 2);
    return deg.map(d => { const s = over ? [a - d, a] : [a, a + d]; a += over ? -d : d; return s; });
  }
  const inside = (a, [s, e]) => { const x = near(a, (s + e) / 2); return x >= s && x < e; };
  const seatAt = (a, list) => { const i = list.findIndex(s => inside(a, s)); return i < 0 ? 0 : i; };
  // what lies under the point (x, y) seen from the middle: nothing (the hub), a seat, or an action outside it
  function hit(x, y, { n, on, widths, tierOpen }) {
    const r = Math.hypot(x, y), a = mod(Math.atan2(x, -y) * 180 / Math.PI);
    if (r < SIZE.hub + 2) return { seat: -1, act: -1, r, a };
    const list = spans(n, on), mid = i => (i + .5) * 360 / n;
    const out = r > (tierOpen ? SIZE.tierIn - 5 : SIZE.out + 3);
    let seat = seatAt(a, list);
    if (!out) return { seat, act: -1, r, a };
    if (on >= 0 && widths[on].length) {   // along the outer ring the open actions keep the hand until it is really past them
      const t = tier(mid(on), widths[on]), lo = Math.min(...t.map(s => s[0])) - 4, hi = Math.max(...t.map(s => s[1])) + 4;
      if (inside(a, [lo, hi])) seat = on;
    }
    const t = tier(mid(seat), widths[seat]);
    if (!t.length) return { seat, act: -1, r, a };
    let act = t.findIndex(s => inside(a, s));
    if (act < 0) { const off = t.map(s => Math.abs(near(a, (s[0] + s[1]) / 2) - (s[0] + s[1]) / 2)); act = off.indexOf(Math.min(...off)); }
    return { seat, act, r, a };
  }
  // a seat: a piece of a ring with round corners and straight, parallel gaps beside it
  function seatPath(r, R, a0, a1, { gap = SIZE.gap, corner = SIZE.corner } = {}) {
    const deg = 180 / Math.PI, half = q => Math.asin(Math.min(1, gap / 2 / q)) * deg;
    const o0 = a0 + half(R), o1 = a1 - half(R), i0 = a0 + half(r), i1 = a1 - half(r);
    if (o1 - o0 < .2 || R - r < .5) return '';
    const c = Math.min(corner, rad(o1 - o0) * R / 2, (R - r) / 2), k = Math.max(0, Math.min(corner * .8, rad(Math.max(0, i1 - i0)) * r / 2, (R - r) / 2));
    const p = ([x, y]) => x.toFixed(2) + ' ' + y.toFixed(2), to = (q, w, d) => { const l = Math.hypot(w[0] - q[0], w[1] - q[1]) || 1; return [q[0] + (w[0] - q[0]) * d / l, q[1] + (w[1] - q[1]) * d / l]; };
    const O0 = at(R, o0), O1 = at(R, o1), I0 = at(r, Math.min(i0, (a0 + a1) / 2)), I1 = at(r, Math.max(i1, (a0 + a1) / 2)), co = c / R * deg, ci = k / r * deg;
    const wide = o1 - o0 - 2 * co > 180 ? 1 : 0, wideIn = i1 - i0 - 2 * ci > 180 ? 1 : 0;
    return 'M' + p(at(R, o0 + co)) + 'A' + R + ' ' + R + ' 0 ' + wide + ' 1 ' + p(at(R, o1 - co)) + 'Q' + p(O1) + ' ' + p(to(O1, I1, c)) + 'L' + p(to(I1, O1, k)) + 'Q' + p(I1) + ' ' + p(at(r, Math.max(i1, (a0 + a1) / 2) - ci))
      + 'A' + r + ' ' + r + ' 0 ' + wideIn + ' 0 ' + p(at(r, Math.min(i0, (a0 + a1) / 2) + ci)) + 'Q' + p(I0) + ' ' + p(to(I0, O0, k)) + 'L' + p(to(O0, I0, c)) + 'Q' + p(O0) + ' ' + p(at(R, o0 + co)) + 'Z';
  }
  // a plain slice of a ring, for clipping
  function slicePath(r, R, a0, a1) {
    if (a1 - a0 < .05) return 'M0 0Z';
    const b = Math.min(a1, a0 + 359.9), big = b - a0 > 180 ? 1 : 0, p = q => q.map(v => v.toFixed(2)).join(' ');
    return 'M' + p(at(R, a0)) + 'A' + R + ' ' + R + ' 0 ' + big + ' 1 ' + p(at(R, b)) + 'L' + p(at(r, b)) + 'A' + r + ' ' + r + ' 0 ' + big + ' 0 ' + p(at(r, a0)) + 'Z';
  }
  // the middle of the wheel: as close to the button as leaves the whole ring in the window
  const centre = (x, y, w, h, reach = SIZE.reach) => [w < 2 * reach ? w / 2 : Math.min(w - reach, Math.max(reach, x)), h < 2 * reach ? h / 2 : Math.min(h - reach, Math.max(reach, y))];

  // ---- the wheel itself -------------------------------------------------------------------------------------------------------------
  const NS = 'http://www.w3.org/2000/svg';
  const svg = (tag, attrs = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); n.append(...kids); return n; };
  const set = (n, name, value) => { if (n['_' + name] !== value) { n['_' + name] = value; n.setAttribute(name, value); } };
  const spring = (v = 0) => ({ v, d: 0, to: v });
  const HOLD = 420;   // a press shorter than this, that goes nowhere, is a click: the wheel stays open

  function mount({ pill, items: read, onOpen = () => {} }) {
    const Motion = window.Motion, calm = () => Motion.calm();
    let items = [], n = 0, mode = null;             // null | 'drag' | 'key' | 'stay' | 'closing'
    let seat = -1, act = -1, armed = true, visited = false, pressed = null, start = 0, back = null, from = null, mid = [0, 0];
    let ui = null, raf = 0, last = 0, mouse = null, hand = 0, picked = null, swallow = false, byKeys = false;
    const move = { open: spring(), hubW: spring(), near: spring(), seats: [], bulge: [], words: [], tiers: [], hl: null, tierHl: [] };
    let layers = [];

    // ---- drawing board ----
    function build() {
      const root = document.createElement('div');
      root.className = 'tw';
      root.hidden = true;
      const pic = svg('svg', { class: 'tw-pic', 'aria-hidden': 'true' }), world = svg('g'), defs = svg('defs');
      const hlClip = svg('path'), hubClip = svg('rect');
      defs.append(svg('clipPath', { id: 'tw-hl' }, hlClip), svg('clipPath', { id: 'tw-hub' }, hubClip));
      const ticks = svg('g', { class: 'tw-ticks' }), tiers = svg('g'), base = svg('g', { class: 'tw-base' }), dark = svg('g', { class: 'tw-dark', 'clip-path': 'url(#tw-hl)' });
      const hub = svg('rect', { class: 'tw-hub' }), text = svg('g', { 'clip-path': 'url(#tw-hub)' });
      world.append(defs, ticks, tiers, base, dark, hub, text);
      pic.append(world);
      const menu = document.createElement('div');
      Object.assign(menu, { className: 'tw-menu', tabIndex: -1 });
      menu.setAttribute('role', 'menu');
      menu.setAttribute('aria-label', '圆环菜单');
      root.append(pic, menu);
      document.body.append(root);
      ui = { root, pic, world, defs, hlClip, hubClip, ticks, tiers, base, dark, hub, text, menu, seats: [], lines: [] };
      root.addEventListener('pointermove', e => { if (mode === 'stay') track(e.clientX, e.clientY); });
      root.addEventListener('pointerdown', e => { if (mode === 'stay') { e.preventDefault(); track(e.clientX, e.clientY, true); pressed = { id: e.pointerId }; } });
      root.addEventListener('pointerup', e => { if (mode === 'stay' && pressed) { pressed = null; track(e.clientX, e.clientY, true); choose(); } });
      root.addEventListener('contextmenu', e => { e.preventDefault(); close(); });
      const probe = document.createElement('canvas').getContext('2d');
      ui.measure = (words, css) => { probe.font = css; return probe.measureText(words).width; };
    }
    const fontOf = (size, weight) => { const s = getComputedStyle(ui.root); return weight + ' ' + s.getPropertyValue(size).trim() + ' ' + s.fontFamily; };

    // one seat is drawn twice, plain and dark; the dark one only shows through the highlight, which slides over the seats
    function lay() {
      n = items.length;
      for (const g of [ui.base, ui.dark, ui.tiers, ui.ticks]) g.replaceChildren();
      ui.defs.querySelectorAll('.tw-own').forEach(x => x.remove());
      ui.menu.replaceChildren();
      const word = fontOf('--fs-s', 600), small = fontOf('--fs-xs', 600);
      ui.seats = items.map((item, i) => {
        const arc = svg('path', { id: 'tw-arc-' + i, class: 'tw-own' });
        ui.defs.append(arc);
        const half = parent => {
          const shape = svg('path', { class: 'tw-seat' }), icon = svg('g', { class: 'tw-icon' }, svg('use', { href: '#i-' + item.icon, x: -11, y: -11, width: 22, height: 22 })), tag = svg('text', { class: 'tw-tag', dy: '.35em' }, item.label);   // tag: its name under the icon, until the hand is on it
          const label = svg('text', { class: 'tw-word' }, svg('textPath', { href: '#tw-arc-' + i }, item.label)), g = svg('g', { 'data-seat': item.id }, shape, icon, tag, label);
          parent.append(g);
          return { shape, icon, tag, label };
        };
        const row = document.createElement('div');
        row.id = 'tw-item-' + i;
        row.setAttribute('role', 'menuitem');
        ui.menu.append(row);
        const tierBox = svg('g', { class: 'tw-tier' }), clip = svg('path');
        ui.defs.append(svg('clipPath', { id: 'tw-tier-' + i, class: 'tw-own' }, clip));
        const plain = svg('g', { class: 'tw-base' }), lit = svg('g', { class: 'tw-dark', 'clip-path': 'url(#tw-tier-' + i + ')' });
        tierBox.append(plain, lit);
        ui.tiers.append(tierBox);
        const acts = item.acts.map((x, j) => {
          const path = svg('path', { id: 'tw-arc-' + i + '-' + j, class: 'tw-own' });
          ui.defs.append(path);
          const chip = parent => { const shape = svg('path', { class: 'tw-seat' }), label = svg('text', { class: 'tw-act' }, svg('textPath', { href: '#tw-arc-' + i + '-' + j, startOffset: '50%' }, x.label)); parent.append(shape, label); return { shape, label }; };
          const line = document.createElement('div');
          line.id = row.id + '-' + j;
          line.setAttribute('role', 'menuitem');
          ui.menu.append(line);
          return { arc: path, halves: [chip(plain), chip(lit)], width: Math.max(44, ui.measure(x.label, small) + 24), row: line };
        });
        return { arc, halves: [half(ui.base), half(ui.dark)], width: ui.measure(item.label, word), row, tierBox, clip, acts, widths: acts.map(a => a.width) };
      });
      ui.lines = Array.from({ length: n * TICKS }, (_, i) => { const l = svg('line', i % TICKS ? {} : { class: 'is-major' }); ui.ticks.append(l); return l; });
      tell();
      const flat = spans(n);
      move.seats = flat.map(s => s.map(spring)); move.bulge = flat.map(() => spring()); move.words = flat.map(() => spring()); move.tiers = flat.map(() => spring()); move.tierHl = flat.map(() => null);
      move.hl = null;
    }
    // what a screen reader says of each
    function tell() {
      const say = h => [h?.big, h?.small].filter(Boolean).join(' ');
      items.forEach((item, i) => {
        const s = ui.seats[i];
        s.row.setAttribute('aria-label', item.label + '，' + say(item.hub) + (item.acts.length ? '，按上箭头看它的 ' + item.acts.length + ' 个动作' : ''));
        item.acts.forEach((x, j) => s.acts[j].row.setAttribute('aria-label', item.label + '：' + x.label + '，' + say(x.hub)));
      });
    }

    // ---- the words in the middle: they ride on a large wheel, the old ones roll out on one side as the new ones roll in ----
    const RIDE = 34, AXLE = 236;
    function layerOf(content) {
      const g = svg('g', { class: 'tw-say' });
      if (content.pill) {   // the capsule's own icon, name and key, where they stand on the button
        const box = pill.getBoundingClientRect(), cx = box.left + box.width / 2, cy = box.top + box.height / 2;
        for (const [name, cls] of [['.tw-pill-icon', ''], ['.tw-pill-name', 'tw-pill-word'], ['.tw-pill-key', 'tw-key']]) {
          const el = pill.querySelector(name), r = el?.getBoundingClientRect();
          if (!r?.width) continue;
          const x = r.left - cx, y = r.top + r.height / 2 - cy;
          if (!cls) g.append(svg('use', { href: el.querySelector('use').getAttribute('href'), x, y: y - r.height / 2, width: r.width, height: r.height }));
          else {
            if (cls === 'tw-key') g.append(svg('rect', { class: 'tw-key-cap', x, y: y - r.height / 2, width: r.width, height: r.height, rx: r.height / 2 }));
            const t = svg('text', { class: cls, x: x + r.width / 2, y, dy: '.35em' }); t.textContent = el.textContent; g.append(t);
          }
        }
        return g;
      }
      const room = 146, wide = ui.measure(content.big, fontOf('--fs-hero', 650)) * 1.14, put = (cls, words, y, size = 1) => { const t = svg('text', { class: cls, dy: '.35em', transform: 'translate(0 ' + y + ') scale(' + size.toFixed(3) + ')' }); t.textContent = words; g.append(t); };
      if (!content.small) put('tw-big tw-ask', content.big, 0);
      else if (room / wide > .55) put('tw-big', content.big, -8, Math.min(1, room / wide));
      else fold(content.big, 136, fontOf('--fs-m', 650)).forEach((words, k, all) => put('tw-big tw-long', words, (all.length > 1 ? -22 : -10) + k * 20));   // a long name: two lines, still larger than the note under it
      if (content.small) {
        const lines = fold(content.small, 122, fontOf('--fs-xs', 400));
        lines.forEach((words, i) => { const t = svg('text', { class: 'tw-small', y: 25 + i * 16, dy: '.35em' }); t.textContent = words; g.append(t); });
      }
      return g;
    }
    function fold(words, room, css) {   // two lines at most
      if (ui.measure(words, css) <= room) return [words];
      let k = words.length; while (k > 1 && ui.measure(words.slice(0, k), css) > room) k--;
      const gap = words.lastIndexOf(' ', k), cut = gap > k * .5 ? gap : k;
      let rest = words.slice(cut).trim();
      if (ui.measure(rest, css) > room * .86) { while (rest.length > 1 && ui.measure(rest + '…', css) > room * .86) rest = rest.slice(0, -1); rest += '…'; }
      return [words.slice(0, cut).trim(), rest];
    }
    const sayOf = (i, j) => (i < 0 ? { big: '去哪儿？' } : j < 0 ? items[i].hub : items[i].acts[j].hub);
    function speak(content, way = 1, still = false) {
      const key = JSON.stringify(content), top = layers.at(-1);
      if (top?.key === key) return;
      const g = layerOf(content);
      ui.text.append(g);
      if (still && top) { top.g.remove(); layers.pop(); layers.push({ g, key, a: { ...top.a } }); return; }
      for (const l of layers) l.a.to = -RIDE * way;
      const a = spring(layers.length ? RIDE * way : 0);
      a.to = 0;
      layers.push({ g, key, a });
    }

    // ---- what is under the hand ----
    function point(i, j = -1, { angle = null } = {}) {
      if (i === seat && j === act) return;
      const step = 360 / n, was = seat;
      let way = 1;
      if (i >= 0 && was >= 0 && i !== was) way = near((i - was) * step, 0) >= 0 ? 1 : -1;
      else if (i === was && j !== act && act >= 0 && j >= 0) way = (j > act) === !turnedOver((i + .5) * step) ? 1 : -1;
      else if (i < 0 || j < act) way = -1;
      seat = i; act = j;
      const list = spans(n, seat);
      list.forEach((s, k) => { const [a, b] = move.seats[k]; const off = near(s[0], a.v) - s[0]; a.to = s[0] + off; b.to = s[1] + off; });
      items.forEach((_, k) => { move.bulge[k].to = k === seat ? 1 : 0; move.words[k].to = k === seat ? 1 : 0; move.tiers[k].to = k === seat && act >= 0 ? 1 : 0; });
      // the highlight: slides from seat to seat, grows out of where the hand came in, folds up when the hand goes back to the middle
      if (seat >= 0) {
        const [s, e] = list[seat];
        if (!move.hl) { const m = Math.min(e, Math.max(s, angle === null ? (s + e) / 2 : near(angle, (s + e) / 2))); move.hl = [spring(m), spring(m)]; }
        const c = (move.hl[0].v + move.hl[1].v) / 2, m = near((s + e) / 2, c), h = (e - s) / 2;
        move.hl[0].to = m - h; move.hl[1].to = m + h;
      } else if (move.hl) { const m = (move.hl[0].to + move.hl[1].to) / 2; move.hl[0].to = move.hl[1].to = m; }
      if (act >= 0) {
        const [s, e] = tier((seat + .5) * step, ui.seats[seat].widths)[act], m = Math.min(e, Math.max(s, angle === null ? (s + e) / 2 : near(angle, (s + e) / 2)));
        const h = move.tierHl[seat] || (move.tierHl[seat] = [spring(m), spring(m)]);
        h[0].to = s; h[1].to = e;
      }
      if (was >= 0 && (was !== seat || act < 0) && move.tierHl[was]) { const h = move.tierHl[was], m = (h[0].to + h[1].to) / 2; if (was !== seat) h[0].to = h[1].to = m; }
      if (seat >= 0) visited = true;
      const row = seat < 0 ? null : act < 0 ? ui.seats[seat].row : ui.seats[seat].acts[act].row;
      if (row) ui.menu.setAttribute('aria-activedescendant', row.id); else ui.menu.removeAttribute('aria-activedescendant');
      speak(sayOf(seat, act), way);
      ui.root.dataset.on = seat < 0 ? '' : items[seat].id + (act < 0 ? '' : ':' + act);
      wake();
    }
    function track(px, py, click = false) {
      const x = px - mid[0], y = py - mid[1], h = hit(x, y, { n, on: seat, widths: ui.seats.map(s => s.widths), tierOpen: act >= 0 });
      if (!armed) { if (h.r > SIZE.out) return; armed = true; }   // pressed from a corner, the hand first comes in from outside: nothing is chosen on the way
      byKeys = false;
      hand = near(h.a, hand);
      move.near.to = h.r > SIZE.hub * .6 ? 1 : 0;
      if (mode === 'stay' && h.r > SIZE.tierIn + SIZE.tier + 26) { if (click) point(-1); return; }   // beside the wheel: a click there puts it away
      point(h.seat, h.act, { angle: h.a });
      wake();
    }

    // ---- every frame ----
    const RATE = { open: ['slow', 6600], hand: ['base', 6800], words: ['slow', 6600] };
    function step(s, kind, dt) {
      if (calm()) { s.v = s.to; s.d = 0; return false; }
      const [name, k] = RATE[kind], w = k / Motion.ms(name);
      for (let left = dt; left > 0; left -= .006) { const h = Math.min(.006, left); s.d += (w * w * (s.to - s.v) - 2 * w * s.d) * h; s.v += s.d * h; }
      if (Math.abs(s.to - s.v) < .002 && Math.abs(s.d) < .02) { s.v = s.to; s.d = 0; return false; }
      return true;
    }
    function wake() { if (!raf && ui && !ui.root.hidden) { last = performance.now(); raf = requestAnimationFrame(frame); } }
    function frame(now) {
      raf = 0;
      const dt = Math.min(.05, Math.max(.001, (now - last) / 1000));
      last = now;
      let busy = step(move.open, 'open', dt);
      const go = (s, kind) => { if (step(s, kind, dt)) busy = true; };
      go(move.near, 'hand');
      for (const s of move.seats) { go(s[0], 'hand'); go(s[1], 'hand'); }
      for (const list of [move.bulge, move.words, move.tiers]) for (const s of list) go(s, 'hand');
      for (const h of [move.hl, ...move.tierHl]) if (h) { go(h[0], 'hand'); go(h[1], 'hand'); }
      if (move.hl && seat < 0 && move.hl[1].v - move.hl[0].v < .4) move.hl = null;
      for (const l of layers) go(l.a, 'words');
      layers = layers.filter(l => { const gone = l.a.to !== 0 && Math.abs(l.a.v - l.a.to) < 1.2; if (gone) l.g.remove(); return !gone; });
      if (mode === 'closing' && move.open.v < .012) { finish(); return; }
      draw();
      if (busy) raf = requestAnimationFrame(frame); else last = 0;
    }
    const mix = (a, b, t) => a + (b - a) * t;
    function draw() {
      const p = Math.max(0, move.open.v), q = Math.min(1, p);
      let own = from && pill.isConnected ? pill.getBoundingClientRect() : null;
      if (own && (!own.width || Math.hypot(own.left - from.left, own.top - from.top) > 30)) own = from;   // the page it went to moved the button (left panel folded): it folds up where it was
      const c0 = own ? [own.left + own.width / 2, own.top + own.height / 2] : mid, c = [mix(c0[0], mid[0], q), mix(c0[1], mid[1], q)];
      set(ui.world, 'transform', 'translate(' + c[0].toFixed(2) + ' ' + c[1].toFixed(2) + ')');
      ui.root.style.setProperty('--tw-x', c[0].toFixed(1) + 'px'); ui.root.style.setProperty('--tw-y', c[1].toFixed(1) + 'px'); ui.root.style.setProperty('--tw-on', q.toFixed(3));
      // the hub: a capsule that rises into a disc
      const w = mix(own ? own.width : 24, SIZE.hub * 2, q), h = mix(own ? own.height : 24, SIZE.hub * 2, q);
      for (const r of [ui.hub, ui.hubClip]) { set(r, 'x', (-w / 2).toFixed(2)); set(r, 'y', (-h / 2).toFixed(2)); set(r, 'width', w.toFixed(2)); set(r, 'height', h.toFixed(2)); set(r, 'rx', (Math.min(w, h) / 2).toFixed(2)); }
      for (const l of layers) set(l.g, 'transform', 'rotate(' + l.a.v.toFixed(2) + ' 0 ' + AXLE + ')');
      const spread = Math.max(0, ...move.tiers.map(t => t.v));
      ui.root.style.setProperty('--tw-r', mix(h / 2 - 1, SIZE.paper + spread * 34, q).toFixed(1) + 'px');
      // the ring unrolls clockwise from the top while it grows out from behind the hub
      const inR = mix(SIZE.in * .62, SIZE.in, q), outR = mix(SIZE.out * .66, SIZE.out, q), sweep = a => a * q, faint = Math.min(1, Math.max(0, (q - .28) / .3));
      ui.root.style.setProperty('--tw-faint', faint.toFixed(3)); ui.root.style.setProperty('--tw-seat-in', Math.min(1, q / .2).toFixed(3));
      const flat = [];
      ui.seats.forEach((s, i) => {
        const a0 = sweep(move.seats[i][0].v), a1 = sweep(move.seats[i][1].v), m = (a0 + a1) / 2, bulge = move.bulge[i].v * SIZE.bulge * q, R = outR + bulge, on = move.words[i].v;
        flat.push([a0, a1]);
        const d = seatPath(inR, R, a0, a1, { gap: SIZE.gap * Math.min(1, .4 + q * .6) }), over = turnedOver(m), r = (inR + R) / 2, side = over ? -1 : 1, L = 20 + 7 + s.width, deg = 180 / Math.PI / r;
        const icon = at(r, m - side * (L / 2 - 10) * deg * on), size = Math.min(1, Math.max(.3, rad(a1 - a0) * r / 30)) * (1 + .06 * on), rest = 1 - Math.min(1, Math.max(0, on));
        for (const half of s.halves) {
          set(half.shape, 'd', d);
          set(half.icon, 'transform', 'translate(' + icon[0].toFixed(2) + ' ' + (icon[1] - 8 * rest).toFixed(2) + ') scale(' + size.toFixed(3) + ')');
          set(half.tag, 'transform', 'translate(' + icon[0].toFixed(2) + ' ' + (icon[1] + 13).toFixed(2) + ')');
          set(half.tag, 'opacity', Math.max(0, rest * 1.8 - .8).toFixed(2));
          set(half.label, 'opacity', Math.max(0, on * 1.6 - .6).toFixed(2));
        }
        if (on > .02) {   // the word runs along the seat
          const base = r + (over ? 4.6 : -4.6), b0 = m - side * (L / 2 - 27) * deg, b1 = m + side * (L / 2 + 14) * deg, A = at(base, b0), B = at(base, b1);
          set(s.arc, 'd', 'M' + A.map(v => v.toFixed(2)).join(' ') + 'A' + base + ' ' + base + ' 0 0 ' + (over ? 0 : 1) + ' ' + B.map(v => v.toFixed(2)).join(' '));
        }
        drawTier(s, i, m, q);
      });
      set(ui.hlClip, 'd', move.hl ? slicePath(inR - 8, outR + 24, sweep(move.hl[0].v), sweep(move.hl[1].v)) : 'M0 0Z');
      drawTicks(flat, outR, q);
    }
    function drawTier(s, i, m, q) {
      const t = move.tiers[i].v * q, show = t > .015 && s.acts.length;
      set(s.tierBox, 'visibility', show ? 'visible' : 'hidden');
      if (!show) return;
      const list = tier(m, s.widths), r = SIZE.tierIn * mix(.66, 1, q), R = r + SIZE.tier * t, soft = Math.max(0, t * 2 - 1).toFixed(2);
      s.acts.forEach((x, j) => {
        const [a0, a1] = list[j], d = seatPath(r, R, a0, a1, { gap: 4, corner: 10 }), over = turnedOver(m), base = (r + R) / 2 + (over ? 4.2 : -4.2), A = at(base, over ? a1 + 10 : a0 - 10), B = at(base, over ? a0 - 10 : a1 + 10);
        set(x.arc, 'd', 'M' + A.map(v => v.toFixed(2)).join(' ') + 'A' + base + ' ' + base + ' 0 0 ' + (over ? 0 : 1) + ' ' + B.map(v => v.toFixed(2)).join(' '));
        for (const half of x.halves) { set(half.shape, 'd', d); set(half.label, 'opacity', soft); }
      });
      const h = move.tierHl[i];
      set(s.clip, 'd', h ? slicePath(r - 6, r + SIZE.tier + 8, h[0].v, h[1].v) : 'M0 0Z');
    }
    // the fine scale around it: denser where the seats are narrow, longer near the hand, and it makes room for the actions
    function drawTicks(flat, outR, q) {
      const pull = move.near.v * q;
      let push = null;
      ui.seats.forEach((s, i) => { const t = move.tiers[i].v * q; if (t > .01 && s.acts.length) { const l = tier((flat[i][0] + flat[i][1]) / 2, s.widths); push = [...(push || []), { t, c: (flat[i][0] + flat[i][1]) / 2, h: (Math.max(...l.map(x => x[1])) - Math.min(...l.map(x => x[0]))) / 2 }]; } });
      ui.lines.forEach((line, k) => {
        const i = Math.floor(k / TICKS), [a0, a1] = flat[i], a = a0 + (a1 - a0) * (k % TICKS) / TICKS, away = near(a, hand) - hand, close = Math.exp(-((away / 24) ** 2)) * pull;
        let r = outR + SIZE.tick + move.bulge[i].v * SIZE.bulge * .8 * q;
        for (const x of push || []) { const off = Math.abs(near(a, x.c) - x.c) - x.h, e = Math.min(1, Math.max(0, 1 - off / 12)); r = Math.max(r, mix(r, SIZE.tierIn + SIZE.tier + 12, x.t * e * e * (3 - 2 * e))); }
        const len = (k % TICKS ? 3.6 : 7) + close * 7, A = at(r, a), B = at(r + len, a);
        set(line, 'x1', A[0].toFixed(2)); set(line, 'y1', A[1].toFixed(2)); set(line, 'x2', B[0].toFixed(2)); set(line, 'y2', B[1].toFixed(2));
        set(line, 'opacity', (.38 + close * .6).toFixed(2));
      });
    }

    // ---- opening, choosing, closing ----
    function open(how, spot = null) {
      if (mode && mode !== 'closing') return;
      if (!ui) build();
      const again = mode === 'closing' && !ui.root.hidden;
      mode = how; picked = null;
      if (!again) {
        items = read();
        const r = pill.getBoundingClientRect();
        from = !spot && r.width ? r : null;
        const [x, y] = spot || (r.width ? [r.left + r.width / 2, r.top + r.height / 2] : [innerWidth / 2, innerHeight / 2]);
        mid = centre(x, y, innerWidth, innerHeight);
        ui.root.hidden = false;
        lay();
        for (const l of layers) l.g.remove();
        layers = []; move.open = spring(); move.near = spring();
        if (from) { speak({ pill: true }); pill.classList.add('tw-away'); }
        back = document.activeElement === document.body ? null : document.activeElement;
      }
      seat = act = -1; visited = false; armed = true; byKeys = false; start = performance.now();
      ui.root.dataset.on = '';
      ui.menu.removeAttribute('aria-activedescendant');
      move.open.to = 1;
      speak({ big: '去哪儿？' });
      pill.setAttribute('aria-expanded', 'true');
      ui.root.classList.toggle('is-stay', how === 'stay');
      ui.menu.focus({ preventScroll: true });
      onOpen();
      wake();
    }
    function stay() { mode = 'stay'; ui.root.classList.add('is-stay'); }
    function choose() {
      if (!mode || mode === 'closing') return;
      const item = items[seat], what = act >= 0 ? item?.acts[act] : item;
      close(what ? { item, what } : null);
    }
    function close(choice = null) {
      if (!mode || mode === 'closing') return;
      mode = 'closing'; pressed = null; picked = choice;
      ui.root.classList.remove('is-stay');
      move.open.to = 0; move.near.to = 0;
      for (const t of move.tiers) t.to = 0;
      if (from) speak({ pill: true, id: choice?.item.id || '' }, -1);
      pill.setAttribute('aria-expanded', 'false');
      if (back?.isConnected) back.focus({ preventScroll: true }); else ui.menu.blur();
      if (choice) setTimeout(() => choice.what.run(), Motion.ms('press'));   // once the ring has begun to fold: the page's own redraw does not hold it up
      wake();
    }
    function finish() {
      cancelAnimationFrame(raf); raf = 0;
      ui.root.hidden = true;
      mode = null; move.hl = null;
      for (const l of layers) l.g.remove();
      layers = [];
      pill.classList.remove('tw-away');
    }
    function refresh() {
      if (!mode || mode === 'closing') return;
      const shape = list => JSON.stringify(list.map(x => [x.id, x.label, x.acts.map(a => a.label)])), next = read();
      if (shape(next) !== shape(items)) {
        const where = [seat, act, move.open];
        items = next; lay(); move.open = where[2]; seat = act = -1;
        point(where[0], Math.min(where[1], (items[where[0]]?.acts.length || 0) - 1));
        return;
      }
      items = next; tell(); speak(sayOf(seat, act), 1, true); wake();
    }

    // ---- the hand on the capsule ----
    pill.addEventListener('pointerdown', e => {
      if (e.button !== 0 || (mode && mode !== 'closing')) return;
      e.preventDefault();
      swallow = true;
      open('drag');
      pressed = { id: e.pointerId, x: e.clientX, y: e.clientY, moved: false };
      armed = Math.hypot(e.clientX - mid[0], e.clientY - mid[1]) < SIZE.hub + 2;
    });
    // followed on the window, not on the button: the button is under the ring by now
    addEventListener('pointermove', e => {
      if (mode !== 'drag' || pressed?.id !== e.pointerId) return;
      if (!pressed.moved && Math.hypot(e.clientX - pressed.x, e.clientY - pressed.y) < 5) return;
      pressed.moved = true;
      track(e.clientX, e.clientY);
    });
    addEventListener('pointerup', e => {
      if (mode !== 'drag' || pressed?.id !== e.pointerId) return;
      const quick = !visited && (!pressed.moved || performance.now() - start < HOLD);
      pressed = null;
      if (quick) stay(); else choose();   // back in the middle: nothing is chosen, it folds up
    });
    addEventListener('pointercancel', () => { if (mode === 'drag') close(); });
    pill.addEventListener('click', e => {   // the keyboard's Enter and a screen reader's press; the mouse has already done its part
      if (swallow && e.detail) { swallow = false; return; }
      swallow = false;
      open('stay');
    });
    addEventListener('pointermove', e => { mouse = [e.clientX, e.clientY]; if (mode === 'key') track(e.clientX, e.clientY); }, { passive: true });

    // ---- the keyboard ----
    const typing = t => Boolean(t && (t.isContentEditable || t.matches?.('input, textarea, select') || t.closest?.('.terminal')));
    let held = '';
    const hot = e => (e.metaKey !== e.ctrlKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 'j';
    function around(way) {
      byKeys = true; move.near.to = 1;
      if (act >= 0) { const k = items[seat].acts.length, dir = turnedOver((seat + .5) * 360 / n) ? -way : way; point(seat, (act + dir + k) % k); }
      else point(seat < 0 ? (way > 0 ? 0 : n - 1) : (seat + way + n) % n);
      const s = act >= 0 ? tier((seat + .5) * 360 / n, ui.seats[seat].widths)[act] : spans(n, seat)[seat];
      hand = near((s[0] + s[1]) / 2, hand);
    }
    const KEYS = {
      ArrowRight: () => around(1), ArrowLeft: () => around(-1), Tab: e => around(e.shiftKey ? -1 : 1),
      ArrowUp: () => { if (seat < 0) around(1); else if (act < 0 && items[seat].acts.length) point(seat, 0); },
      ArrowDown: () => { if (act >= 0) point(seat, -1); else if (seat >= 0) point(-1); },
      Home: () => { seat = -1; act = -1; around(1); }, End: () => { seat = -1; act = -1; around(-1); },
      Escape: () => close(), Enter: () => choose(),
    };
    addEventListener('keydown', e => {
      if (e.isComposing) return;
      if (mode && mode !== 'closing') {   // while it is open every key is its own
        if (e.key === 'Meta' || e.key === 'Control') return;
        e.preventDefault(); e.stopImmediatePropagation();
        if (hot(e)) { if (!e.repeat && mode === 'stay') close(); return; }
        if (e.key === ' ') { if (!e.repeat && mode === 'stay') choose(); return; }
        if (/^[1-9]$/.test(e.key) && +e.key <= n) { byKeys = true; seat = -1; point(+e.key - 1); return; }
        KEYS[e.key]?.(e);
        return;
      }
      if (e.repeat || e.defaultPrevented) return;
      const target = e.target, space = e.key === ' ' && !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
      if (hot(e) ? target?.closest?.('.terminal') : !space || typing(target) || (target !== document.body && target !== pill)) return;
      if (document.querySelector('[aria-modal="true"]:not([hidden])')?.checkVisibility()) return;   // something else asks first
      e.preventDefault(); e.stopImmediatePropagation();
      held = space ? ' ' : 'j';
      open('key', target === pill || !mouse ? null : mouse);
    }, true);
    addEventListener('keyup', e => {
      if (mode !== 'key') { if (e.key === ' ' && mode) e.preventDefault(); return; }
      const up = held === ' ' ? e.key === ' ' : e.key.toLowerCase() === 'j' || e.key === 'Meta' || e.key === 'Control';   // a Mac never reports J going up while ⌘ is down
      if (!up) return;
      e.preventDefault(); e.stopImmediatePropagation();
      if (seat >= 0 && !(byKeys && held === ' ')) choose(); else stay();
    }, true);
    addEventListener('blur', () => { if (mode === 'key' || mode === 'drag') close(); });
    addEventListener('resize', () => close());

    return { open: () => open('stay'), close: () => close(), refresh, get isOpen() { return Boolean(mode) && mode !== 'closing'; }, get picked() { return picked?.item.id || null; } };
  }

  const api = { mount, spans, tier, hit, seatPath, slicePath, centre, turnedOver, SIZE };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.ToolWheel = api;
})();

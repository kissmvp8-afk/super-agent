'use strict';
// 一轮实验的图（2026-12-23 用户：「六种都补，按课题自动挑」，再加柱状图和饼图）：一个课题只有一两张，电脑的研究页和手机的实验页同一份画法。
// 每次打开从头长出来；鼠标停、手指拖、方向键都能一个一个读数。数由 src/research-figures.js 校验过，这里只画。
//   ResultFigures.mount(host, { figures, load, onRead })  ->  { play(), show(i), get kind }
//     figures   [{ kind: 'curve' | 'bars' | 'share' | 'matrix' | 'heat' | 'scatter' | 'pairs' | 'replay' | 'images', title, … }]
//     load(id)  样例图的 data URL（Promise）
//     onRead({ kind, text, value, unit, index })  正在读的那个数；给了就不画自带的那一行（手机把它写成大数字）
// 每种图是一个函数，画完交回 { count, start, pick(x, y), set(i), grow(k) }：一共几格能读、先停在哪、手指落在哪一格、读第几格、长到几成。
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const NAME = { curve: '曲线', bars: '比较', share: '占比', matrix: '对错', heat: '参数', scatter: '取舍', pairs: '个体', replay: '回放', images: '样例' };
  const ICON = {
    curve: 'M3 4v14h20M6 14l5-5 4 3 7-8', bars: 'M4 19h18M7 15V9M13 15V4M19 15v-4', share: 'M13 3a8 8 0 1 0 8 8h-8zM17 2a8 8 0 0 1 5 5h-5z',
    matrix: 'M4 3h18v16H4zM10 3v16M16 3v16M4 8.300h18M4 13.600h18', heat: 'M4 3h18v16H4zM13 8a3 3 0 1 0 .1 0M7 7h.1M7 15h.1M19 15h.1',
    scatter: 'M3 3v16h20M7 15h.1M10 9h.1M16 7h.1M20 5h.1M14 13h.1', pairs: 'M6 15 20 6M6 9l14-5M6 18l14-6M6 3v16M20 3v16',
    replay: 'M4 18h18M9 5v9l8-4.500z', images: 'M4 3h18v16H4zM13 3v16M17 8l2 2',
  };
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v)), lerp = (a, b, t) => a + (b - a) * t;
  const flow = t => (t < .5 ? 2 * t * t : 1 - Math.pow(2 - 2 * t, 2.4) / 2), out = t => 1 - (1 - t) ** 3;
  const num = v => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : Math.abs(v) >= 100 ? String(+v.toFixed(1)) : String(+(+v).toPrecision(3)));
  const S = (tag, attrs = {}, to = null) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); to?.append(n); return n; };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const at = (n, attrs) => { for (const k in attrs) n.setAttribute(k, attrs[k]); };
  // words on the drawing; past `max` pixels they are cut short
  const T = (to, x, y, text, attrs = {}, max = Infinity) => {
    const n = S('text', { x, y, ...attrs }, to);
    n.textContent = text;
    for (let k = String(text).length - 1; k > 0 && n.getComputedTextLength() > max; k--) n.textContent = String(text).slice(0, k) + '…';
    return n;
  };
  const range = (vs, room = 0) => { let lo = Math.min(...vs), hi = Math.max(...vs); if (lo === hi) { const d = Math.abs(lo) * .1 || 1; lo -= d; hi += d; } const p = (hi - lo) * room; return [lo - p, hi + p]; };
  const smooth = q => q.slice(1).reduce((d, b, i) => { const a = q[i], m = (a[0] + b[0]) / 2; return d + `C${m} ${a[1]} ${m} ${b[1]} ${b[0]} ${b[1]}`; }, `M${q[0][0]} ${q[0][1]}`);
  const straight = q => 'M' + q.map(p => p.join(' ')).join('L');
  const nearest = (q, x, y) => q.reduce((m, p, i) => { const d = Math.hypot(p[0] - x, p[1] - y); return d < m[0] ? [d, i] : m; }, [Infinity, 0])[1];
  const axisWords = a => a.label + (a.unit ? '（' + a.unit + '）' : '');
  const mean = q => q.reduce((a, b) => a + b, 0) / q.length;
  let made = 0;

  const DRAW = {
    // 每一轮的主指标：虚线是目标，小点是各个种子
    curve({ s, w, h, f, say }) {
      const v = f.points.map(p => p.value), goal = typeof f.target === 'number' ? f.target : null, id = 'rf-' + (++made);
      const [lo, hi] = range([...v, ...f.points.flatMap(p => p.dots || []), ...(goal === null ? [] : [goal])], .08), L = 16, R = w - 22, A = 26, B = h - 32;
      const x = i => (v.length < 2 ? (L + R) / 2 : lerp(L, R, i / (v.length - 1))), y = q => lerp(B, A, (q - lo) / (hi - lo)), q = v.map((a, i) => [x(i), y(a)]);
      const defs = S('defs', {}, s), g = S('linearGradient', { id: id + 'f', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
      S('stop', { offset: 0, 'stop-color': 'var(--rf-c)', 'stop-opacity': .24 }, g); S('stop', { offset: 1, 'stop-color': 'var(--rf-c)', 'stop-opacity': 0 }, g);
      const wipe = S('rect', { x: 0, y: 0, width: 0, height: h }, S('clipPath', { id: id + 'w' }, defs));
      if (goal !== null) {
        S('line', { class: 'rf-goal', x1: 0, x2: w, y1: y(goal), y2: y(goal) }, s);
        T(s, 2, y(goal) + (y(goal) < 34 ? 17 : -7), num(goal));
      }
      const rule = S('line', { class: 'rf-rule', y1: A - 14, y2: B + 6 }, s), d = smooth(q);
      if (v.length > 1) S('path', { d: d + `L${R} ${B}L${L} ${B}Z`, fill: `url(#${id}f)`, 'clip-path': `url(#${id}w)` }, s);
      const line = S('path', { class: 'rf-line', d }, s), len = line.getTotalLength();
      const seeds = f.points.map((p, i) => (p.dots || []).map((o, k, all) => S('circle', { class: 'rf-seed', cx: x(i) + (k - (all.length - 1) / 2) * 3, cy: y(o), r: 2.5 }, s)));
      const dots = q.map(([a, b]) => S('circle', { class: 'rf-dot', cx: a, cy: b, r: 4.5 }, s));
      const every = Math.ceil(v.length / Math.max(1, Math.floor(w / 34))), labels = f.points.map((p, i) => (i % every && i !== v.length - 1 ? null : T(s, x(i), h - 7, String(p.n), { 'text-anchor': 'middle' })));
      const halo = S('circle', { class: 'rf-halo', r: 15 }, s), tip = S('circle', { class: 'rf-tip', r: 8 }, s);
      const move = (a, b) => { for (const c of [tip, halo]) at(c, { cx: a, cy: b }); at(rule, { x1: a, x2: a }); };
      line.style.strokeDasharray = len;
      return { count: v.length, start: v.length - 1, pick: a => Math.round((a - L) / (R - L || 1) * (v.length - 1)),
        set(i) { move(...q[i]); labels.forEach((n, k) => n?.classList.toggle('on', k === i)); const p = f.points[i]; say((p.n ? '第 ' + p.n + ' 轮' : '基线') + (f.title ? ' · ' + f.title : ''), p.value, f.unit); },
        grow(k) {
          line.style.strokeDashoffset = len * (1 - k);
          const c = v.length > 1 ? line.getPointAtLength(len * k) : { x: q[0][0], y: q[0][1] };
          at(wipe, { width: Math.max(0, c.x) }); move(c.x, c.y);
          q.forEach(([a], i) => { const on = Number(a <= c.x + 1); at(dots[i], { opacity: on }); seeds[i].forEach(n => at(n, { opacity: on * .6 })); });
        } };
    },
    bars({ s, w, h, f, say }) {
      const D = f.items, n = D.length, z = (h - 22) / n, main = Math.max(0, D.findIndex(d => d.main)), goal = typeof f.target === 'number' ? f.target : null;
      const lo = Math.min(0, ...D.map(d => d.value - (d.err || 0)), goal ?? 0), hi = Math.max(0, ...D.map(d => d.value + (d.err || 0)), goal ?? 0) || (lo ? 0 : 1);
      const L = lo < 0 ? 46 : 3, R = w - 54, x = v => lerp(L, R, (v - lo) / (hi - lo)), wide = Math.min(32, z * .46), named = z >= 30;
      const rows = D.map((d, i) => {
        const y = 6 + z * i, top = named ? y + 19 : y + (z - wide) / 2;
        if (named) T(s, L, y + 13, d.label, {}, R - L);
        return { d, y: top, r: S('rect', { class: 'rf-bar' + (i === main ? ' is-main' : ''), y: top, height: wide, rx: Math.min(6, wide / 2) }, s), k: S('path', { class: 'rf-err' }, s), q: T(s, 0, top + wide / 2 + 5, '', { class: 'on' }) };
      });
      if (goal !== null) { S('line', { class: 'rf-goal is-ink', x1: x(goal), x2: x(goal), y1: 2, y2: h - 17 }, s); T(s, clamp(x(goal), 14, w - 14), h - 3, num(goal), { 'text-anchor': 'middle' }); }
      const put = (o, k) => {
        const a = x(0), b = lerp(a, x(o.d.value), k), c = o.y + wide / 2, e1 = x(o.d.value - (o.d.err || 0)), e2 = x(o.d.value + (o.d.err || 0));
        at(o.r, { x: Math.min(a, b), width: Math.max(1, Math.abs(b - a)) });
        at(o.k, { d: k < 1 || !o.d.err ? '' : `M${e1} ${c}H${e2}M${e1} ${c - 5}v10M${e2} ${c - 5}v10` });
        const left = o.d.value < 0;
        at(o.q, { x: left ? Math.min(b, k < 1 ? w : e1) - 7 : Math.max(b, k < 1 ? 0 : e2) + 7, 'text-anchor': left ? 'end' : 'start' });
        o.q.textContent = num(o.d.value * k);
      };
      return { count: n, start: main, pick: (a, c) => Math.floor((c - 4) / z),
        set(i) { rows.forEach((o, k) => { put(o, 1); at(o.r, { opacity: k === i ? 1 : .6 }); }); say(D[i].label, D[i].value, f.unit); },
        grow(k) { rows.forEach((o, i) => { at(o.r, { opacity: 1 }); put(o, out(clamp(k * 1.5 - i * .5 / n, 0, 1))); }); } };
    },
    share({ s, w, h, f, say }) {
      const D = f.items, sum = D.reduce((a, d) => a + d.value, 0), cx = w / 2, cy = h / 2, R = Math.min(w * .27, h * .34), W = R * .42, O = [1, .68, .46, .3, .18], TAU = Math.PI * 2;
      const on = (a, r) => [cx + Math.sin(a * TAU) * r, cy - Math.cos(a * TAU) * r];
      let from = 0;
      const parts = D.map((d, i) => {
        const o = { d, a: from, b: from += d.value / sum, p: S('path', { class: 'rf-slice', 'stroke-opacity': O[i] }, s) };
        const [X, Y] = on((o.a + o.b) / 2, R + W / 2 + 14), side = X < cx - 8 ? 'end' : X > cx + 8 ? 'start' : 'middle';
        o.n = T(s, X, Y + 5, d.label, { 'text-anchor': side }, side === 'end' ? X - 2 : side === 'start' ? w - X - 2 : w * .5);
        return o;
      });
      const big = T(s, cx, cy + R * .16, '', { 'text-anchor': 'middle', class: 'on' });
      big.style.fontSize = Math.round(R * .44) + 'px';
      const arc = (o, k, up) => {
        const a = o.a * k + .003, b = Math.max(a + .0005, o.b * k - .003), r = R + (up ? 3 : 0), [x1, y1] = on(a, r), [x2, y2] = on(b, r);
        at(o.p, { d: `M${x1} ${y1}A${r} ${r} 0 ${b - a > .5 ? 1 : 0} 1 ${x2} ${y2}`, 'stroke-width': W + (up ? 6 : 0) });
      };
      const pct = d => Math.round(d.value / sum * 100);
      return { count: D.length, start: 0, pick(x, y) { let a = Math.atan2(x - cx, cy - y) / TAU; if (a < 0) a += 1; return Math.max(0, parts.findIndex(o => a < o.b)); },
        set(i) { parts.forEach((o, k) => { arc(o, 1, k === i); at(o.n, { opacity: 1 }); o.n.classList.toggle('on', k === i); }); big.textContent = pct(D[i]) + '%'; say(D[i].label + (f.title ? ' · ' + f.title : ''), D[i].value, f.unit); },
        grow(k) { parts.forEach(o => { arc(o, k); at(o.n, { opacity: clamp(k * 8 - 7, 0, 1) }); }); big.textContent = Math.round(k * pct(D[0])) + '%'; } };
    },
    // 对错：一行是真实的一类，一列是认成的一类；对角线是认对的
    matrix({ s, w, h, f, say }) {
      const N = f.labels, n = N.length, L = Math.min(76, w * .2), z = Math.min((w - L) / n, (h - 24) / n), X0 = L + (w - L - z * n) / 2, Y0 = (h - 22 - z * n) / 2, gap = z > 30 ? 2.5 : 1;
      const rows = f.values.map(r => r.reduce((a, b) => a + b, 0) || 1);
      const cells = f.values.flatMap((r, i) => r.map((v, j) => {
        const g = S('g', {}, s), p = v / rows[i], hit = i === j;
        const box = S('rect', { class: 'rf-cell' + (hit ? ' is-hit' : ''), x: -z / 2 + gap, y: -z / 2 + gap, width: z - 2 * gap, height: z - 2 * gap, rx: Math.min(11, z * .2), 'fill-opacity': hit ? .3 + p * .7 : p ? .05 + p * .85 : .035 }, g);
        if (z >= 24) { const t = T(g, 0, Math.min(18, z * .32) * .36, num(v), { 'text-anchor': 'middle', class: hit && p > .4 ? 'is-in' : 'on' }, z - 6); t.style.fontSize = Math.min(18, z * .32) + 'px'; }
        return { g, box, i, j, p, cx: X0 + z * (j + .5), cy: Y0 + z * (i + .5) };
      }));
      const ys = N.map((t, i) => T(s, X0 - 8, Y0 + z * (i + .5) + 5, t, { 'text-anchor': 'end' }, X0 - 10)), xs = N.map((t, i) => T(s, X0 + z * (i + .5), Y0 + z * n + 17, t, { 'text-anchor': 'middle' }, z - 4));
      const put = (c, k) => at(c.g, { transform: `translate(${c.cx} ${c.cy}) scale(${k})` });
      const worst = cells.reduce((m, c, k) => (c.i !== c.j && c.p > m[0] ? [c.p, k] : m), [0, 0])[1];   // 先指给你看错得最多的一格
      return { count: n * n, start: worst, pick: (x, y) => clamp(Math.floor((y - Y0) / z), 0, n - 1) * n + clamp(Math.floor((x - X0) / z), 0, n - 1),
        set(i) {
          const c = cells[i];
          cells.forEach((o, k) => { put(o, 1); o.box.classList.toggle('on', k === i); });
          ys.forEach((t, k) => t.classList.toggle('on', k === c.i)); xs.forEach((t, k) => t.classList.toggle('on', k === c.j));
          say(c.i === c.j ? N[c.i] + ' 认对' : N[c.i] + ' 认成 ' + N[c.j], c.p * 100, '%');
        },
        grow(k) { cells.forEach(c => { const q = clamp(k * 2.2 - (c.i + c.j) * 1.2 / (2 * n - 2), 0, 1); put(c, Math.max(.001, q * (1 + .1 * Math.sin(q * Math.PI)))); }); } };
    },
    heat({ s, w, h, f, say }) {
      const nx = f.x.values.length, ny = f.y.values.length, L = 26, z = (w - L) / nx, q = Math.min((h - 26) / ny, z * 1.2), Y0 = (h - 24 - q * ny) / 2, low = f.better === 'low', gap = Math.min(z, q) > 18 ? 2 : .8;
      const all = f.values.flat().filter(v => v !== null), [lo, hi] = range(all), good = v => (low ? (hi - v) : (v - lo)) / (hi - lo);
      const cells = f.values.flatMap((r, j) => r.map((v, i) => ({ v, i, j, o: v === null ? 0 : .06 + .94 * good(v) ** 1.6,
        n: S('rect', { class: 'rf-heat' + (v === null ? ' is-none' : ''), x: L + i * z + gap, y: Y0 + j * q + gap, width: Math.max(1, z - 2 * gap), height: Math.max(1, q - 2 * gap), rx: Math.min(8, q * .2) }, s) })));
      const best = cells.filter(c => c.v !== null).reduce((a, c) => (good(c.v) > good(a.v) ? c : a)), far = Math.max(1, ...cells.map(c => Math.hypot(c.i - best.i, c.j - best.j)));
      cells.forEach((c, k) => { c.t = .35 * ((k * 37 % 11) / 11) + .65 * (1 - Math.hypot(c.i - best.i, c.j - best.j) / far); });   // 从四周往最好的那格收
      const ring = S('rect', { class: 'rf-ring', width: z, height: q, rx: Math.min(10, q * .25) }, s), over = c => at(ring, { x: L + c.i * z, y: Y0 + c.j * q });
      T(s, L + (w - L) / 2, Y0 + ny * q + 18, axisWords(f.x) + ' →', { 'text-anchor': 'middle' }, w - L);
      T(s, 0, 0, axisWords(f.y), { 'text-anchor': 'middle', transform: `translate(14 ${Y0 + ny * q / 2}) rotate(-90)` }, ny * q);
      return { count: cells.length, start: cells.indexOf(best), pick: (x, y) => clamp(Math.floor((y - Y0) / q), 0, ny - 1) * nx + clamp(Math.floor((x - L) / z), 0, nx - 1),
        set(k) { const c = cells[k]; cells.forEach(o => at(o.n, { opacity: o.v === null ? 1 : o.o })); at(ring, { opacity: 1 }); over(c);
          say(f.x.label + ' ' + f.x.values[c.i] + (f.x.unit || '') + ' · ' + f.y.label + ' ' + f.y.values[c.j] + (f.y.unit || ''), c.v, f.unit); },
        grow(k) { over(best); at(ring, { opacity: k > .95 ? 1 : 0 }); cells.forEach(c => at(c.n, { opacity: (c.v === null ? 1 : c.o) * clamp((k * 1.25 - c.t) * 5, 0, 1) })); } };
    },
    // 取舍：没有别的点两边都不比它差的那些，连成一条线
    scatter({ s, w, h, f, say }) {
      const D = f.points, front = f.front || [], [xl, xh] = range(D.map(p => p.x), .06), [yl, yh] = range(D.map(p => p.y), .08);
      const q = D.map(p => [lerp(22, w - 18, (p.x - xl) / (xh - xl)), lerp(h - 40, 30, (p.y - yl) / (yh - yl))]);
      S('path', { class: 'rf-axis', d: `M8 12V${h - 28}H${w - 4}` }, s);
      T(s, w - 6, h - 9, axisWords(f.x) + ' →', { 'text-anchor': 'end' }, w - 20); T(s, 16, 17, '↑ ' + axisWords(f.y), {}, w - 30);
      const line = front.length ? S('path', { class: 'rf-line is-soft', d: straight(front.map(i => q[i])) }, s) : null, len = line ? line.getTotalLength() : 0;
      if (line) line.style.strokeDasharray = len;
      const size = D.length > 40 ? 5 : 7, cs = q.map(([x, y], i) => S('circle', { class: 'rf-point' + (front.includes(i) || !front.length ? ' is-front' : ''), cx: x, cy: y }, s)), ring = S('circle', { class: 'rf-ring', r: size + 7 }, s);
      return { count: D.length, start: front.length ? front[Math.floor(front.length / 2)] : 0, pick: (x, y) => nearest(q, x, y),
        set(i) { cs.forEach(c => at(c, { r: size })); if (line) line.style.strokeDashoffset = 0; at(ring, { opacity: 1, cx: q[i][0], cy: q[i][1] });
          const p = D[i]; say((p.label ? p.label + ' · ' : '') + f.x.label + ' ' + num(p.x) + (f.x.unit ? ' ' + f.x.unit : ''), p.y, f.y.unit); },
        grow(k) { at(ring, { opacity: 0 }); cs.forEach((c, i) => at(c, { r: size * clamp((k * 2 - i / D.length) * 3, 0, 1) })); if (line) line.style.strokeDashoffset = len * (1 - clamp(k * 2 - 1, 0, 1)); } };
    },
    // 个体：一条线是一个对象；粗的是平均，和大家反着走的那几条颜色深
    pairs({ s, w, h, f, say }) {
      const D = f.items, goal = typeof f.target === 'number' ? f.target : null, [lo, hi] = range([...D.flatMap(d => [d.a, d.b]), ...(goal === null ? [] : [goal])], .05), y = v => lerp(h - 34, 14, (v - lo) / (hi - lo)), x0 = 46, x1 = w - 46;
      const m = [mean(D.map(d => d.a)), mean(D.map(d => d.b))], dir = Math.sign(m[1] - m[0]);
      T(s, x0, h - 8, f.from, { 'text-anchor': 'middle' }); T(s, x1, h - 8, f.to, { 'text-anchor': 'middle' });
      if (goal !== null) { S('line', { class: 'rf-goal', x1: x0 - 20, x2: x1 + 20, y1: y(goal), y2: y(goal) }, s); T(s, w / 2, y(goal) + 16, num(goal), { 'text-anchor': 'middle' }); }
      const ls = D.map(d => { const g = S('g', { class: 'rf-pair' + (dir && Math.sign(d.b - d.a) === -dir ? ' is-against' : '') }, s);
        S('circle', { cx: x0, cy: y(d.a), r: 4.5 }, g);
        return { l: S('line', { x1: x0, y1: y(d.a) }, g), b: S('circle', { r: 4.5 }, g), y0: y(d.a), y1: y(d.b) }; });
      const avg = S('line', { class: 'rf-mean', x1: x0, y1: y(m[0]) }, s), hot = S('g', { class: 'rf-hot' }, s), hl = S('line', { x1: x0, x2: x1 }, hot), ha = T(hot, x0 - 11, 0, '', { 'text-anchor': 'end', class: 'on' }), hb = T(hot, x1 + 11, 0, '', { class: 'on' });
      const go = (n, a, b, k) => at(n, { x2: lerp(x0, x1, k), y2: lerp(a, b, k) }), order = D.map((d, i) => i).sort((i, j) => D[j].b - D[i].b);
      const all = k => { ls.forEach((o, i) => { const q = clamp(k * 1.5 - i * .5 / D.length, 0, 1); go(o.l, o.y0, o.y1, q); at(o.b, { cx: lerp(x0, x1, q), cy: lerp(o.y0, o.y1, q) }); }); go(avg, y(m[0]), y(m[1]), clamp(k * 1.6 - .6, 0, 1)); };
      return { count: D.length + 1, start: D.length,
        pick(x, yy) { const u = clamp((x - x0) / (x1 - x0), 0, 1); let g = [Math.abs(lerp(y(m[0]), y(m[1]), u) - yy), D.length]; order.forEach((i, k) => { const d = Math.abs(lerp(ls[i].y0, ls[i].y1, u) - yy); if (d < g[0]) g = [d, k]; }); return g[1]; },
        set(k) { all(1); const i = order[k], one = i !== undefined, [a, b] = one ? [D[i].a, D[i].b] : m;
          at(hot, { opacity: 1 }); at(hl, { y1: y(a), y2: y(b), opacity: one ? 1 : 0 }); at(ha, { y: y(a) + 5 }); at(hb, { y: y(b) + 5 }); ha.textContent = num(a); hb.textContent = num(b);
          say(one ? D[i].label || '第 ' + (i + 1) + ' 个' : D.length + ' 个的平均', b, f.unit); },
        grow(k) { at(hot, { opacity: 0 }); all(k); } };
    },
    // 回放：上半是各条在路上走，下半是位置随时间；在平面上走的就画平面
    replay({ s, w, h, f, say }) {
      const R = f.tracks, plane = R[0].points[0].length === 3, end = Math.max(...R.map(t => t.points.at(-1)[0])), t0 = Math.min(...R.map(t => t.points[0][0])), N = 120, last = R.length - 1, main = i => (i === last ? ' is-main' : '');
      const when = i => t0 + (end - t0) * i / N;
      const pos = (p, t) => { let i = p.findIndex(q => q[0] >= t); if (i < 0) return p.at(-1).slice(1); if (!i) return p[0].slice(1); const [a, b] = [p[i - 1], p[i]], u = (t - a[0]) / (b[0] - a[0] || 1); return a.slice(1).map((v, k) => lerp(v, b[k + 1], u)); };
      const until = (t, k) => [...t.points.filter(p => p[0] < k), [k, ...pos(t.points, k)]].filter(p => p[0] <= t.points.at(-1)[0] || p[0] === k);
      const clock = T(s, w - 4, h - 4, '', { 'text-anchor': 'end' });
      let to;
      if (plane) {
        const [xl, xh] = range(R.flatMap(t => t.points.map(p => p[1])), .04), [yl, yh] = range(R.flatMap(t => t.points.map(p => p[2])), .04), k = Math.min((w - 30) / (xh - xl), (h - 44) / (yh - yl));
        const P = ([x, y]) => [w / 2 + (x - (xl + xh) / 2) * k, (h - 18) / 2 - (y - (yl + yh) / 2) * k];
        const trails = R.map((t, i) => S('path', { class: 'rf-trail' + main(i) }, s)), heads = R.map((t, i) => S('circle', { class: 'rf-mover' + main(i), r: 8 }, s));
        R.forEach((t, i) => T(s, 4 + i * (w / R.length), 14, t.label, { class: i === last ? 'on' : '' }, w / R.length - 8));
        to = i => R.forEach((t, j) => { const q = until(t, when(i)).map(p => P(p.slice(1))); at(trails[j], { d: straight(q.length > 1 ? q : [q[0], q[0]]) }); at(heads[j], { cx: q.at(-1)[0], cy: q.at(-1)[1] }); });
      } else {
        const mark = typeof f.mark === 'number' ? f.mark : null, vs = R.flatMap(t => t.points.map(p => p[1])), [lo, hi] = range([...vs, ...(mark === null ? [] : [mark])]), X = v => lerp(14, w - 14, (v - lo) / (hi - lo));
        const top = h * .5, gap = (top - 24) / R.length, C0 = top + 26, C1 = h - 24, tx = t => lerp(4, w - 4, (t - t0) / (end - t0 || 1)), vy = v => lerp(C1, C0, (v - lo) / (hi - lo));
        if (mark !== null) { S('line', { class: 'rf-goal is-ink', x1: X(mark), x2: X(mark), y1: 8, y2: top - 4 }, s); T(s, clamp(X(mark), 16, w - 16), top + 12, num(mark) + (f.x.unit ? ' ' + f.x.unit : ''), { 'text-anchor': 'middle' }); }
        S('line', { class: 'rf-axis', x1: 4, x2: w - 4, y1: C1, y2: C1 }, s); T(s, 4, h - 4, f.x.label || '位置');
        const lanes = R.map((t, i) => { const y = 8 + gap * (i + .62), g = S('g', {}, s); S('line', { class: 'rf-axis', x1: 4, x2: w - 4, y1: y, y2: y }, g); T(g, 4, y - 12, t.label, { class: i === last ? 'on' : '' }, w * .4);
          return { y, trail: S('line', { class: 'rf-trail' + main(i), x1: X(t.points[0][1]), y1: y, y2: y }, g), head: S('circle', { class: 'rf-mover' + main(i), r: 8, cy: y }, g), c: S('path', { class: 'rf-trail is-thin' + main(i) }, s) }; });
        to = i => R.forEach((t, j) => { const q = until(t, when(i)), x = X(q.at(-1)[1]); at(lanes[j].trail, { x2: x }); at(lanes[j].head, { cx: x }); at(lanes[j].c, { d: straight((q.length > 1 ? q : [q[0], q[0]]).map(p => [tx(p[0]), vy(p[1])])) }); });
      }
      const tell = i => { to(i); clock.textContent = num(when(i)) + ' 秒'; };
      return { count: N + 1, start: N, scrub: true, linear: true, pick: x => Math.round((x - 4) / (w - 8) * N),
        set(i) { tell(i); const p = pos(R[last].points, when(i)); say(R[last].label + ' · ' + num(when(i)) + ' 秒', plane ? undefined : p[0], f.x.unit); }, grow(k) { tell(k * N); } };
    },
    // 样例：真实的图。有「处理前」的，中间一条竖线左右拖着比；有几个样例时下面一排点换
    images({ stage, w, f, say, load, memo }) {
      const box = el('div', 'rf-photo'), after = el('img', 'rf-img'), before = el('img', 'rf-img is-before'), bar = el('span', 'rf-split'), dots = el('div', 'rf-dots'), many = f.items.length > 1, compare = f.items.some(i => i.before);
      after.alt = before.alt = ''; after.draggable = before.draggable = false;
      box.append(after, before, bar, el('span', 'rf-tag', '之前'), el('span', 'rf-tag is-after', '之后'));
      stage.append(box, ...(many ? [dots] : []));
      const fill = (img, id) => { img.removeAttribute('src'); if (id) Promise.resolve(load(id)).then(src => { if (img.dataset.id === id) img.src = src; }).catch(() => box.classList.add('is-gone')); };
      const put = x => { box.style.setProperty('--at', clamp(x, 0, 100) + '%'); };
      const choose = i => {
        memo.item = i;
        const it = f.items[i];
        box.classList.remove('is-gone'); box.classList.toggle('is-pair', Boolean(it.before));
        after.dataset.id = it.id; before.dataset.id = it.before || ''; fill(after, it.id); fill(before, it.before);
        [...dots.children].forEach((d, k) => d.setAttribute('aria-pressed', String(k === i)));
        say(it.label || (many ? '第 ' + (i + 1) + ' 个样例' : f.title || '样例'), null, '');
      };
      f.items.forEach((it, i) => { const b = el('button', 'rf-dot-btn'); b.type = 'button'; b.setAttribute('aria-label', it.label || '第 ' + (i + 1) + ' 个样例'); b.addEventListener('click', () => choose(i)); dots.append(b); });
      choose(memo.item || 0);
      return compare ? { count: 101, start: 50, scrub: true, pick: x => Math.round(x / w * 100), set: put, grow: k => put(lerp(96, 50, k)) }
        : { count: f.items.length, start: memo.item || 0, scrub: true, pick: x => Math.floor(x / w * f.items.length), set: i => { if (memo.item !== i) choose(i); }, grow: k => { box.style.opacity = k; } };
    },
  };

  function mount(host, { figures, load = () => Promise.reject(new Error('没有图')), onRead = null }) {
    const M = window.Motion, calm = () => !M || M.calm();
    const root = el('div', 'rf'), read = el('div', 'rf-read'), words = el('span', 'rf-words'), value = el('b', 'rf-value'), stage = el('div', 'rf-stage'), tabs = el('div', 'rf-tabs');
    read.append(words, value);
    root.append(...(onRead ? [] : [read]), stage, ...(figures.length > 1 ? [tabs] : []));
    host.append(root);
    stage.tabIndex = 0;
    stage.setAttribute('role', 'slider');
    stage.setAttribute('aria-valuemin', '0');
    tabs.setAttribute('role', 'tablist');
    let now = 0, cur = null, index = 0, frame = 0, wait = 0, grown = 1, size = [0, 0], due = false;
    const memo = figures.map(() => ({}));
    const say = (text, v, unit) => {
      const shown = typeof v === 'number' ? num(v) : v === null && figures[now].kind === 'heat' ? '没测' : '';
      words.textContent = text; value.textContent = shown;
      if (shown && unit) value.append(el('small', '', unit));
      stage.setAttribute('aria-valuetext', text + (shown ? ' ' + shown + (unit || '') : ''));
      onRead?.({ kind: figures[now].kind, text, value: typeof v === 'number' ? v : null, unit: unit || '', index });
    };
    const halt = () => { cancelAnimationFrame(frame); clearTimeout(wait); frame = wait = 0; };
    const growTo = k => { grown = k; cur.grow(cur.linear ? k : flow(k)); };
    const set = i => { index = i; cur.set(i); stage.setAttribute('aria-valuenow', String(i)); };
    function draw() {
      const f = figures[now], [w, h] = size = [stage.clientWidth, stage.clientHeight];
      cur = null;
      if (w < 40 || h < 40) return false;
      stage.replaceChildren();
      const s = f.kind === 'images' ? null : S('svg', { viewBox: `0 0 ${w} ${h}`, 'aria-hidden': 'true' }, stage);
      cur = DRAW[f.kind]({ s, stage, w, h, f, say, load, memo: memo[now] });
      stage.setAttribute('aria-label', NAME[f.kind] + (f.title ? '：' + f.title : ''));
      stage.setAttribute('aria-valuemax', String(cur.count - 1));
      return true;
    }
    // grow from nothing to where it rests; `delay` lets the page finish arriving
    function play(delay = 0) {
      halt();
      if (!draw()) { due = true; return; }
      due = false;
      set(cur.start);
      if (calm()) return;
      growTo(0);
      const ms = M.ms('draw', cur.linear ? 3.4 : 2);
      wait = setTimeout(() => {
        wait = 0;
        let t0 = 0;
        const step = t => { frame = 0; if (!cur) return; t0 ||= t; const k = clamp((t - t0) / ms, 0, 1); growTo(k); if (k < 1) frame = requestAnimationFrame(step); else cur.set(index); };
        frame = requestAnimationFrame(step);
      }, delay);
    }
    function show(i) {
      const dir = i < now ? -1 : 1;
      now = i;
      [...tabs.children].forEach((b, k) => b.setAttribute('aria-selected', String(k === i)));
      play();
      M?.animate(stage, [{ opacity: 0, transform: 'translateX(' + dir * 22 + 'px)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', easing: 'out' });
    }
    function pick(i) {
      if (!cur) return;
      const to = clamp(i, 0, cur.count - 1), growing = frame || wait;
      if (growing) { halt(); cur.grow(1); } else if (to === index) return;
      set(to);
    }
    const xy = e => { const r = stage.getBoundingClientRect(); return [(e.clientX - r.left) * stage.clientWidth / (r.width || 1), (e.clientY - r.top) * stage.clientHeight / (r.height || 1)]; };
    stage.addEventListener('pointerdown', e => { if (!cur || e.button || e.target.closest('button')) return; stage.setPointerCapture(e.pointerId); pick(cur.pick(...xy(e))); });
    stage.addEventListener('pointermove', e => { if (cur && (stage.hasPointerCapture(e.pointerId) || (e.pointerType === 'mouse' && !cur.scrub && !frame && !wait))) pick(cur.pick(...xy(e))); });
    stage.addEventListener('pointerleave', e => { if (e.pointerType === 'mouse' && cur && !cur.scrub && !frame && !wait) pick(cur.start); });
    stage.addEventListener('touchstart', e => e.stopPropagation(), { passive: true });   // a finger on the drawing reads it; it does not pull the sheet around it
    stage.addEventListener('keydown', e => {
      const d = { ArrowLeft: -1, ArrowRight: 1, ArrowDown: -1, ArrowUp: 1 }[e.key];
      if (!d || !cur || e.target !== stage) return;
      e.preventDefault(); e.stopPropagation(); pick(index + d);
    });
    figures.forEach((f, i) => {
      const b = el('button', 'rf-tab'), icon = S('svg', { viewBox: '0 0 26 22', 'aria-hidden': 'true' });
      b.type = 'button'; b.dataset.kind = f.kind; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(i === 0)); if (f.title) b.title = f.title;
      S('path', { d: ICON[f.kind] }, icon);
      b.append(icon, el('span', '', NAME[f.kind]));
      b.addEventListener('click', () => { if (i !== now) show(i); else play(); });
      tabs.append(b);
    });
    // drawn to the size it has; a page that is not laid out yet draws when it is
    new ResizeObserver(() => {
      if (Math.abs(stage.clientWidth - size[0]) < 1 && Math.abs(stage.clientHeight - size[1]) < 1) return;
      if (due) return play();
      const i = index, had = Boolean(cur);
      if (frame || wait) { if (draw()) growTo(grown); else { halt(); due = true; } return; }   // still growing (the phone's page is only just arriving): it goes on from where it was
      if (draw()) { cur.grow(1); set(had ? clamp(i, 0, cur.count - 1) : cur.start); }
    }).observe(stage);
    return { root, play, show, get kind() { return figures[now].kind; } };
  }

  window.ResultFigures = { mount, NAME };
})();

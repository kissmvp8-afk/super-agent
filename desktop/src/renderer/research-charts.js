// Identical read-only plots on the desktop and the paired phone.
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
  const num = n => (typeof n !== 'number' ? '—' : Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(4))));
  const op = o => (o === '<=' ? '≤' : '≥');
  // One threshold across the rounds: a dot per round (filled when it passed), a line through them, the threshold as a dashed line.
  function thresholdChart(t, rounds) {
    const pts = rounds.filter(r => r.verdict).map(r => ({ n: r.n, title: r.title, v: (r.verdict.find(x => x.key === t.key) || {}).value }))
      .filter(p => typeof p.v === 'number');
    const box = el('figure', 'rs-chart');
    const cap = el('figcaption', 'rs-chart-title');
    cap.append(el('b', '', t.label), el('span', 'muted', '　门槛 ' + op(t.op) + ' ' + num(t.target) + (t.unit ? ' ' + t.unit : '')));
    box.append(cap);
    if (!pts.length) { box.append(el('p', 'muted rs-chart-empty', '还没有数据')); return box; }
    const W = 300, H = 120, L = 34, R = 10, T = 10, B = 22;
    const vals = [...pts.map(p => p.v), t.target];
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
    const n0 = pts[0].n, n1 = Math.max(pts[pts.length - 1].n, n0 + 1);
    const x = n => L + (n - n0) / (n1 - n0) * (W - L - R);
    const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rs-svg', role: 'img', 'aria-label': t.label + ' 每一轮的数值' });
    s.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'rs-axis' }));
    for (const v of [lo + pad, hi - pad]) {
      const lab = svg('text', { x: L - 4, y: y(v) + 3, class: 'rs-tick', 'text-anchor': 'end' }); lab.textContent = num(v); s.append(lab);
    }
    s.append(svg('line', { x1: L, x2: W - R, y1: y(t.target), y2: y(t.target), class: 'rs-target' }));
    if (pts.length > 1) {
      const polyPts = pts.map(p => x(p.n) + ',' + y(p.v)).join(' ');
      const areaPts = `${x(pts[0].n)},${H - B} ${polyPts} ${x(pts[pts.length - 1].n)},${H - B}`;
      s.append(svg('polygon', { points: areaPts, class: 'rs-area', fill: 'var(--rs-s1)' }));
      s.append(svg('polyline', { points: polyPts, class: 'rs-line' }));
    }
    for (const p of pts) {
      const pass = t.op === '<=' ? p.v <= t.target : p.v >= t.target;
      const g = svg('g', { class: 'rs-pt' });
      g.append(svg('circle', { cx: x(p.n), cy: y(p.v), r: 12, class: 'rs-hit' }), svg('circle', { cx: x(p.n), cy: y(p.v), r: 4.5, class: pass ? 'rs-dot pass' : 'rs-dot' }));
      const tip = svg('title'); tip.textContent = '第 ' + p.n + ' 轮「' + p.title + '」：' + num(p.v) + (t.unit ? ' ' + t.unit : '') + (pass ? '，过了' : '，没过');
      g.append(tip);
      const lab = svg('text', { x: x(p.n), y: H - 6, class: 'rs-tick', 'text-anchor': 'middle' }); lab.textContent = String(p.n);
      s.append(g, lab);
    }
    const last = pts[pts.length - 1];   // the latest value, labelled directly
    const lv = svg('text', { x: Math.min(x(last.n) + 7, W - R), y: y(last.v) - 7, class: 'rs-value', 'text-anchor': x(last.n) > W - 50 ? 'end' : 'start' });
    lv.textContent = num(last.v);
    s.append(lv);
    box.append(s);
    return box;
  }

  // One curve (reward...) of the last few rounds over each other: at most four rounds, a fixed colour per round slot.
  function curveChart(name, rounds) {
    const series = rounds.filter(r => r.data && r.data.curves && r.data.curves[name]?.length).slice(-4).map((r, i) => ({ r, i, pts: r.data.curves[name] }));
    if (!series.length) return null;
    const box = el('figure', 'rs-chart rs-curve');
    box.append(el('figcaption', 'rs-chart-title', name));
    const W = 300, H = 140, L = 34, R = 10, T = 10, B = 22;
    const xs = series.flatMap(s => s.pts.map(p => p[0])), ys = series.flatMap(s => s.pts.map(p => p[1]));
    const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
    let lo = Math.min(...ys), hi = Math.max(...ys); if (lo === hi) { lo -= 1; hi += 1; }
    const x = v => L + (v - x0) / ((x1 - x0) || 1) * (W - L - R);
    const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rs-svg', role: 'img', 'aria-label': name + ' 曲线，最近几轮叠在一起' });
    s.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'rs-axis' }));
    for (const v of [lo, hi]) { const lab = svg('text', { x: L - 4, y: y(v) + 3, class: 'rs-tick', 'text-anchor': 'end' }); lab.textContent = num(v); s.append(lab); }
    const end = svg('text', { x: W - R, y: H - 6, class: 'rs-tick', 'text-anchor': 'end' }); end.textContent = num(x1) + ' 步'; s.append(end);
    for (const se of series) {
      const line = svg('polyline', { points: se.pts.map(p => x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join(' '), class: 'rs-series s' + (se.i + 1) });
      const tip = svg('title'); tip.textContent = '第 ' + se.r.n + ' 轮：最后 ' + num(se.pts[se.pts.length - 1][1]); line.append(tip);
      s.append(line);
    }
    box.append(s);
    if (series.length > 1) {
      const legend = el('div', 'rs-legend');
      for (const se of series) { const k = el('span', 'rs-key'); k.append(el('i', 'rs-swatch s' + (se.i + 1)), document.createTextNode('第 ' + se.r.n + ' 轮')); legend.append(k); }
      box.append(legend);
    }
    return box;
  }

  function panel(thresholds, rounds) {
    const done = rounds.filter(r => r.verdict);
    if (!done.length) return null;
    const charts = el('section', 'rs-charts');
    for (const t of thresholds) charts.append(thresholdChart(t, done));
    const names = [...new Set(done.flatMap(r => Object.keys(r.data?.curves || {})))].slice(0, 2);
    for (const name of names) {
      const curve = curveChart(name, done);
      if (curve) charts.append(curve);
    }
    return charts.childElementCount ? charts : null;
  }

  window.ResearchCharts = { panel, thresholdChart, curveChart };
})();

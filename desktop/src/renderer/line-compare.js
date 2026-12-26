'use strict';
// 同一层几件同时做的事放在一起比（2026-12-26 用户选「一个方向一排」「切换加一张对照图」）：谁和谁能比、谁领先、画成线。
// 只有同一个指标（键、单位、越大还是越小越好都一样）的才放在一起，指标不同的各画各的，不硬比。
// score（floor-lines.js scoreOf）: { key, label, unit, op: '>=' | '<=', target, best, points: [{ n, v }] }
//
//   LineCompare.groups(list)            -> [[line…]…]  能互相比的几组（两条以上才算一组），list 的每一项带 { request, score }
//   LineCompare.leader(group)           -> 领先的那条的 request；并列第一时 null
//   LineCompare.scale(group)            -> { lo, hi, last }  一组共用的纵轴和最后一轮
//   LineCompare.spark(score, scale)     -> <svg> 一排里的小线
//   LineCompare.chart(group, current, onPick) -> 对照图：一条一色，端点写名字和最好成绩，门槛是虚线
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.LineCompare = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const num = v => typeof v === 'number' && Number.isFinite(v);
  const scored = x => Boolean(x && x.score && num(x.score.best) && Array.isArray(x.score.points) && x.score.points.length);
  function groups(list) {
    const by = new Map();
    for (const x of Array.isArray(list) ? list : []) {
      if (!scored(x)) continue;
      const k = JSON.stringify([x.score.key, x.score.unit || '', x.score.op]);
      by.set(k, [...(by.get(k) || []), x]);
    }
    return [...by.values()].filter(g => g.length > 1);
  }
  function leader(group) {
    const up = group[0]?.score.op === '>=', sorted = [...group].sort((a, b) => (up ? b.score.best - a.score.best : a.score.best - b.score.best));
    return sorted.length > 1 && sorted[0].score.best !== sorted[1].score.best ? sorted[0].request : null;
  }
  function scale(group, goal = false) {
    const all = group.flatMap(x => x.score.points), v = all.map(p => p.v);
    if (goal) for (const x of group) if (num(x.score.target)) v.push(x.score.target);
    const lo = Math.min(...v), hi = Math.max(...v), first = Math.min(...all.map(p => p.n));
    return { lo, hi, first, last: Math.max(first + 1, ...all.map(p => p.n)) };
  }
  // where a point sits in a box of w × h with `pad` around it; all alike: along the middle
  const place = (s, w, h, pad) => p => [pad + (p.n - s.first) / (s.last - s.first) * (w - pad * 2), s.hi > s.lo ? h - pad - (p.v - s.lo) / (s.hi - s.lo) * (h - pad * 2) : h / 2];
  const path = pts => pts.map(([x, y], i) => (i ? 'L' : 'M') + x.toFixed(1) + ' ' + y.toFixed(1)).join('');
  // the names at the line ends must not lie on each other: pushed apart, kept inside
  function apart(ys, gap, lo, hi) {
    const at = ys.map((y, i) => [y, i]).sort((a, b) => a[0] - b[0]), out = [];
    let last = -Infinity;
    for (const a of at) { a[0] = last = Math.max(a[0], last + gap, lo); }
    let next = hi + gap;
    for (const a of at.reverse()) { a[0] = next = Math.min(a[0], next - gap); out[a[1]] = a[0]; }
    return out;
  }

  const NS = 'http://www.w3.org/2000/svg';
  const s = (tag, at, ...kids) => { const n = document.createElementNS(NS, tag); for (const k in at) n.setAttribute(k, String(at[k])); n.append(...kids); return n; };
  const show = v => String(Math.abs(v) >= 1000 ? Math.round(v) : Number(v.toPrecision(3)));
  const worth = score => show(score.best) + (score.unit ? (/^[%‰°]/.test(score.unit) ? '' : ' ') + score.unit : '');
  function spark(score, sc) {
    const pts = score.points.map(place(sc || scale([{ score }]), 84, 28, 5)), end = pts[pts.length - 1];
    return s('svg', { class: 'lc-spark', viewBox: '0 0 84 28', 'aria-hidden': 'true' }, s('path', { d: path(pts) }), s('circle', { cx: end[0].toFixed(1), cy: end[1].toFixed(1), r: 3 }));
  }
  function chart(group, current, onPick) {
    const W = 1000, H = 200, room = 230, sc = scale(group, true), at = place(sc, W - room, H, 18), best = leader(group);
    const svg = s('svg', { class: 'lc-chart', viewBox: '0 0 ' + W + ' ' + H, role: 'group', 'aria-label': group[0].score.label + ' 对照：' + group.map(x => x.title + ' ' + worth(x.score)).join('，') });
    for (const t of new Set(group.map(x => x.score.target).filter(num))) {
      const y = at({ n: sc.first, v: t })[1];
      svg.append(s('path', { class: 'lc-goal', d: 'M8 ' + y.toFixed(1) + 'H' + (W - room + 6) }), s('text', { class: 'lc-goal-t', x: 10, y: (y < 22 ? y + 16 : y - 6).toFixed(1) }, '要求 ' + show(t)));
    }
    const lines = group.map(x => x.score.points.map(at)), ys = apart(lines.map(l => l[l.length - 1][1]), 24, 14, H - 12);
    group.forEach((x, i) => {
      const pts = lines[i], end = pts[pts.length - 1], tx = W - room + 26;
      const g = s('g', { class: 'lc-line c' + (i % 6) + (x.request === current ? ' is-on' : '') + (x.request === best ? ' is-best' : ''), 'data-request': x.request, role: 'button', tabindex: 0, 'aria-label': '看「' + x.title + '」，最好 ' + worth(x.score) },
        s('path', { class: 'lc-hit', d: path(pts) }), s('path', { class: 'lc-path', d: path(pts), pathLength: 1 }),
        ...pts.map(([cx, cy], j) => s('circle', { cx: cx.toFixed(1), cy: cy.toFixed(1), r: j === pts.length - 1 ? 5 : 3 })),
        s('path', { class: 'lc-lead', d: 'M' + (end[0] + 8).toFixed(1) + ' ' + end[1].toFixed(1) + 'L' + (tx - 6) + ' ' + ys[i].toFixed(1) }),
        s('text', { x: tx, y: (ys[i] + 5).toFixed(1) }, String(x.title).slice(0, 10) + '　', s('tspan', { class: 'lc-v' }, worth(x.score))));
      const go = () => onPick?.(x.request);
      g.addEventListener('click', go);
      g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
      svg.append(g);
    });
    return svg;
  }
  return { groups, leader, scale, spark, chart, worth, apart };
});

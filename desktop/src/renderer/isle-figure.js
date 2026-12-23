'use strict';
// 灵动岛里的小图（2026-12-22）：胶囊、展开的面板和桌面悬浮的那颗共用。数据是 isle-live.js 给每条活的 `live`。
//   IsleFigure.pick(projects, { shown }) -> 正在做、画得出图的活，别的项目在前；shown 是眼前已经画着它的那个项目，不重复画
//   IsleFigure.urgent(projects, here) -> 切到别的软件后桌面那颗画的：等你拿主意的项目在前（停下来等你的那件也画），再是刚才在看的 here，再到其他
//   IsleFigure.draw(live, 'small' | 'wide') -> 一张图；number(live) -> { n, unit } 图旁边那个数
//   IsleFigure.ring(share, label, tone) -> 进度环；fork(live, 路数, 推荐第几条) -> 走到这里、往下分几条路
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const node = (tag, at = {}, ...kids) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) n.setAttribute(k, String(v)); n.append(...kids); return n; };
  const svg = (w, h, cls, ...kids) => node('svg', { viewBox: `0 0 ${w} ${h}`, width: w, height: h, class: 'if ' + cls, 'aria-hidden': 'true' }, ...kids);
  const round = v => +v.toFixed(1);
  const say = v => (Math.abs(v) >= 100 ? String(Math.round(v)) : String(+v.toFixed(Math.abs(v) >= 10 ? 1 : 2)));

  // the numbers a training run is printing right now (live-metrics.js): its first series, thinned to what a small line can show
  const MAX_POINTS = 24;
  function thin(list) {
    if (list.length <= MAX_POINTS) return list;
    const step = (list.length - 1) / (MAX_POINTS - 1);
    return Array.from({ length: MAX_POINTS }, (_, i) => list[Math.round(i * step)]);
  }
  function training(series) {
    for (const [label, pts] of Object.entries(series || {})) {
      const points = (Array.isArray(pts) ? pts : []).map(p => p?.[1]).filter(Number.isFinite);
      if (points.length >= 4) return { kind: 'curve', points: thin(points), target: null, unit: '', label };
    }
    return null;
  }

  function number(live) {
    if (!live) return null;
    if (live.kind === 'curve') return { n: say(live.points.at(-1)), unit: live.unit || '' };
    if (live.kind === 'cells') return { n: String(live.done), unit: '/ ' + live.total };
    return { n: String(Math.round(live.parts.reduce((a, b) => a + b, 0) / live.parts.length * 100)), unit: '%' };
  }

  function scale(points, target, w, h) {
    const all = target === null ? points : [...points, target], lo = Math.min(...all), hi = Math.max(...all), span = hi - lo || 1;
    return { x: i => (points.length > 1 ? i * w / (points.length - 1) : w), y: v => (hi === lo ? h / 2 : h - (v - lo) / span * h) };
  }
  function curve(live, w, h) {
    const { points } = live, target = live.target ?? null, at = scale(points, target, w, h), pad = 4;
    const out = svg(w + pad * 2, h + pad * 2, 'k-curve'), g = node('g', { transform: `translate(${pad} ${pad})` });
    if (target !== null) g.append(node('line', { class: 'if-goal', x1: 0, x2: w, y1: round(at.y(target)), y2: round(at.y(target)) }));
    if (points.length > 1) g.append(node('polyline', { class: 'if-line', pathLength: 1, points: points.map((v, i) => round(at.x(i)) + ',' + round(at.y(v))).join(' ') }));
    g.append(node('circle', { class: 'if-now', cx: round(at.x(points.length - 1)), cy: round(at.y(points.at(-1))), r: 2.8 }));
    out.append(g);
    return out;
  }
  function cells(live, size) {
    const gap = 3, out = svg(live.total * (size + gap) - gap, size, 'k-cells');
    for (let i = 0; i < live.total; i++) out.append(node('rect', { x: i * (size + gap), y: 0, width: size, height: size, rx: size / 3.6,
      class: 'if-cell' + (i < live.done ? ' done' : i < live.done + live.doing ? ' doing' : '') }));
    return out;
  }
  function bars(live, w) {
    const gap = 3, h = 4, out = svg(live.parts.length * (w + gap) - gap, h, 'k-bars');
    live.parts.forEach((v, i) => {
      out.append(node('rect', { x: i * (w + gap), y: 0, width: w, height: h, rx: 2, class: 'if-cell' }));
      if (v) out.append(node('rect', { x: i * (w + gap), y: 0, width: round(w * v), height: h, rx: 2, class: 'if-cell done' + (v < 1 ? ' doing' : '') }));
    });
    return out;
  }
  // many modules or chapters: smaller marks, so the capsule never grows past its place
  const fit = (n, room, most) => Math.max(2, Math.min(most, Math.floor(room / n) - 3));
  function draw(live, size = 'small') {
    if (!live) return null;
    const wide = size === 'wide';
    if (live.kind === 'curve') return curve(live, wide ? 96 : 60, wide ? 24 : 15);
    if (live.kind === 'cells') return cells(live, fit(live.total, wide ? 170 : 130, wide ? 12 : 9));
    return bars(live, fit(live.parts.length, wide ? 170 : 100, wide ? 18 : 11));
  }

  function ring(share, label, tone = '') {
    const r = 18.5, out = svg(40, 40, 'k-ring' + (tone ? ' t-' + tone : ''));
    out.append(node('circle', { class: 'if-track', cx: 20, cy: 20, r }),
      node('circle', { class: 'if-arc', cx: 20, cy: 20, r, pathLength: 1, 'stroke-dasharray': round(Math.max(0, Math.min(1, share)) * 100) / 100 + ' 1', transform: 'rotate(-90 20 20)' }));
    if (label) { const t = node('text', { x: 20, y: 24.5, 'text-anchor': 'middle' }); t.textContent = label; out.append(t); }
    return out;
  }

  // where the rounds have got to, and one dashed way on for each option: the recommended one leads. The ways only fan out; how
  // each will turn out is not known, so none is drawn as better.
  function fork(live, count, recommended) {
    if (live?.kind !== 'curve' || count < 2) return null;
    const W = 412, w = 214, h = 46, top = 20, { points } = live, target = live.target ?? null, at = scale(points, target, w, h);
    const out = svg(W, h + top + 12, 'k-fork'), g = node('g', { transform: `translate(6 ${top})` });
    if (target !== null) {
      const y = round(at.y(target)), t = node('text', { class: 'if-goal-word', x: W - 12, y: y > h / 2 ? y + 11 : y - 6, 'text-anchor': 'end' });
      t.textContent = '目标 ' + say(target);
      g.append(node('line', { class: 'if-goal', x1: 0, x2: W - 12, y1: y, y2: y }), t);
    }
    const ex = round(at.x(points.length - 1)), ey = round(at.y(points.at(-1)));
    for (let i = count - 1; i >= 0; i--) {
      const y = round(count === 1 ? ey : 2 + i * (h - 4) / (count - 1)), rec = i === recommended;
      g.append(node('path', { class: 'if-way' + (rec ? ' rec' : ''), d: `M${ex} ${ey}C${ex + 44} ${ey} ${ex + 50} ${y} ${ex + 92} ${y}` }),
        node('circle', { class: 'if-way-end' + (rec ? ' rec' : ''), cx: ex + 96, cy: y, r: rec ? 4 : 2.8 }));
    }
    if (points.length > 1) g.append(node('polyline', { class: 'if-line', pathLength: 1, points: points.map((v, i) => round(at.x(i)) + ',' + round(at.y(v))).join(' ') }));
    points.forEach((v, i) => {
      const last = i === points.length - 1;
      if (points.length <= 8 || last) g.append(node('circle', { class: 'if-dot', cx: round(at.x(i)), cy: round(at.y(v)), r: 3.4 }));
      if (i === 0 || last || points.length <= 4) { const t = node('text', { x: round(at.x(i)) + (last ? -2 : 2), y: round(at.y(v)) - 8, 'text-anchor': last ? 'middle' : 'start' }); t.textContent = say(v); g.append(t); }
    });
    out.append(g);
    return out;
  }

  const drawable = projects => (projects || []).filter(p => !p.archived && !p.error).flatMap(p => (p.brief?.floors || []).flatMap(f => (f.rooms || []).filter(r => r.live).map(r => ({ p, f, r }))));
  const item = ({ p, f, r }) => ({ id: r.id, folder: p.folder, project: p.name, floor: f.id, level: f.level || null, floorName: f.name, live: r.live, current: Boolean(p.current) });
  function pick(projects, { shown = null } = {}) {
    return drawable(projects).filter(({ p, r }) => r.running && p.folder !== shown).map(item).sort((a, b) => Number(a.current) - Number(b.current));
  }
  // (2026-12-22 用户选「最紧急的项目」) behind another program nothing is in front of the person, so the project they just left is not held back
  function urgent(projects, here = null) {
    const rank = ({ p, r }) => (p.brief.waiting ? 0 : 4) + (p.folder === here ? 0 : 2) + (r.need ? 0 : 1);
    return drawable(projects).filter(({ r }) => r.running || r.need).sort((a, b) => rank(a) - rank(b)).map(x => ({ ...item(x), need: Boolean(x.r.need) }));
  }

  const api = { pick, urgent, thin, training, number, draw, ring, fork };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.IsleFigure = api;
})();

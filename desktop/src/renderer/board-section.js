'use strict';
// 白板的「剖面」（2026-12-22 用户：「白板你可以升级一下，不止改配色，你可以改排版什么的，什么都可以改」）: the project drawn as the section of a
// Chinese timber tower, the way 营造学社 drew them. A floor of the project is a storey, a step is a room, read left to right; the ground
// floor is the bottom one. A finished room is lit and narrow, the one being worked on is wide with its lamp on, one that waits for you has a
// red lantern, one not begun is only a dashed outline; a floor not begun is scaffolding. A swarm's lanes share one hall, a split step opens
// an inner room beside it, and 递单 go up and down the shaft on the right. The gold on each beam is how far that floor has come.
//
// 同一层同时做着几件（研究层几个方向…，2026-12-26 用户选「一个方向一排」）: f.lines (board-feed.js), each a row: its name, how far it has come,
// what it is doing, its number. A click opens that one's rooms under its row; past four the rest wait behind 「还有 n 个」.
//
//   BoardSection.layout(floors, root, { fold?, focus? }) -> null | { tower, nodes, edges, bands, storeys, frame, width, height, center }   (pure)
//   BoardSection.frame(lay)          -> <svg>  the timber: columns, beams, eaves, roof, terrace
//   BoardSection.room(button, node, kit)       a room's furniture (board.js mapNode hands over its own small parts in kit)
(function () {
  const T = { plate: 176, minW: 1120, maxW: 1760, taper: 20, side: 112, top: 6, roof: 128, eave: 32, h: 142, shellH: 78, base: 50, foot: 18, lane: 42, laneW: 214, head: 34, cell: 34, cellW: 168, pad: 10,
    now: 268, nowMin: 196, done: 140, todo: 124, thin: 54, cap: 330, wide: 104, shaft: 74, row: 44, rowGap: 6, rows: 4 };
  const STATE = new Set(['done', 'doing', 'wait', 'stuck', 'todo']);
  const st = s => (STATE.has(s) ? s : 'todo');
  const toneOf = l => (l.some(s => s.state === 'stuck') ? 'stuck' : l.some(s => s.state === 'wait') ? 'wait' : l.some(s => s.state === 'doing') ? 'doing' : l.length && l.every(s => s.state === 'done') ? 'done' : 'todo');
  const hot = s => s === 'doing' || s === 'wait' || s === 'stuck';
  const live = l => (l || []).some(x => x && (hot(x.state) || live(x.children)));
  const kidsOf = x => (Array.isArray(x?.tree) ? x.tree : Array.isArray(x?.children) ? x.children : []).filter(c => c && c.label).slice(0, 12);
  const MARK = ['', '①', '②', '③', '④', '⑤', '⑥'];

  // what stands side by side on one floor: rooms, halls (a swarm) and inner rooms (a split step that is open)
  // what a floor's keys start with: with one of several lines open, that line's own (two lines may have steps of the same name)
  const own = f => f.id + (f.line ? '~' + f.line : '');
  function baysOf(f, fold) {
    const steps = f.steps.steps.slice(0, 24);
    const others = (Array.isArray(f.steps.swarmList) ? f.steps.swarmList : []).filter(x => x && !x.current && Array.isArray(x.lanes) && x.lanes.length > 1).slice(0, 4);
    const swarm = steps.filter(s => s.lane > 0).length > 1, fid = own(f), numbered = (swarm ? 1 : 0) + others.length > 1;
    const open = (key, kids) => (fold['tree:' + key] !== undefined ? Boolean(fold['tree:' + key]) : live(kids));
    const bays = [];
    const inner = (step, key, parent, kids) => {
      const cells = [];
      const walk = (list, base, depth, up) => list.forEach((c, i) => {
        const k = base + '/' + (c.key || i), grand = kidsOf(c), on = grand.length > 0 && depth < 2 && open(k, grand);
        cells.push({ c, key: k, depth, parent: up, kids: grand.length, open: on });
        if (on) walk(grand, k, depth + 1, k);
      });
      walk(kids, key, 1, key);
      bays.push({ kind: 'inner', step, key, leaf: parent, cells: cells.slice(0, 24) });
    };
    let hall = null;
    steps.forEach((s, i) => {
      const key = 'f:' + fid + '|' + (s.part || s.name), id = 'l:' + fid + ':' + i, kids = kidsOf(s), on = kids.length > 0 && open(key, kids);
      const room = { step: s, key, id, kids, open: on };
      if (swarm && s.lane > 0) {
        if (!hall) { hall = { kind: 'hall', group: 1, rooms: [], after: [], numbered }; bays.push(hall); }
        hall.rooms.push(room);
        if (on) hall.after.push(room);
      } else {
        if (hall) { for (const r of hall.after) inner(r.step, r.key, r.id, r.kids); hall = null; }
        bays.push({ kind: 'room', ...room });
        if (on) inner(s, key, id, kids);
      }
    });
    if (hall) for (const r of hall.after) inner(r.step, r.key, r.id, r.kids);
    others.forEach((x, g) => bays.push({ kind: 'hall', group: g + (swarm ? 2 : 1), numbered, swarm: x, rooms: x.lanes.slice(0, 8).map((l, i) => ({
      step: { name: l.label || '第 ' + (i + 1) + ' 路', state: st(l.state), lane: i + 1, virtual: true, ...(l.detail ? { value: l.detail } : {}), ...(l.who ? { who: l.who } : {}), ...(l.best ? { best: true } : {}) },
      key: 'f:' + fid + '|sw:' + (g + 2) + ':' + (i + 1), id: 'l:' + fid + ':' + (steps.length + g * 8 + i), kids: [], open: false })) }));
    return bays;
  }
  const rowsIn = n => Math.min(4, Math.max(2, n > 4 ? Math.ceil(n / 2) : n));   // a hall's lanes: up to four to a column
  function heightOf(bays) {
    let h = T.h;
    for (const b of bays) if (b.kind === 'hall') h = Math.max(h, T.head + rowsIn(b.rooms.length) * T.lane + T.pad * 2);
    return h;
  }
  // how wide each bay wants to be, and how little it can live with
  function sizes(bays, h) {
    return bays.map(b => {
      if (b.kind === 'room') { const s = st(b.step.state); return hot(s) ? [T.nowMin, T.now, T.cap] : s === 'done' ? [T.thin, T.done, 210] : [T.thin, T.todo, 190]; }
      if (b.kind === 'hall') { const cols = Math.ceil(b.rooms.length / rowsIn(b.rooms.length)); const w = cols * T.laneW + (cols - 1) * 8 + T.pad * 2; return [w, w + cols * 34, w + cols * 110]; }
      const per = Math.max(2, Math.floor((h - T.head - T.pad) / T.cell)), cols = Math.ceil(b.cells.length / per);
      const w = cols * T.cellW + (cols - 1) * 8 + T.pad * 2;
      b.per = per;
      return [w, w, w + cols * 40];
    });
  }
  // Widths that fill `room` exactly where they can: from the least towards what each wants, then towards the most it may take.
  function share(sz, room) {
    const sum = i => sz.reduce((n, s) => n + s[i], 0);
    const mix = (a, b) => { const lo = sum(a), hi = sum(b), k = hi > lo ? Math.max(0, Math.min(1, (room - lo) / (hi - lo))) : 0; return sz.map(s => s[a] + (s[b] - s[a]) * k); };
    if (room >= sum(1)) return mix(1, 2);
    // the finished and the unbegun rooms give way first, all of them alike, so no name is squeezed to half a word
    return mix(0, 1);
  }

  const feed = () => (typeof window !== 'undefined' && window.BoardFeed) || require('./board-feed');
  function layout(floors, root = {}, opts = {}) {
    const known = (floors || []).filter(f => f && f.id);
    const withSteps = known.filter(f => f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length);
    if (!withSteps.length) return null;
    const list = (opts.focus && withSteps.some(f => f.id === opts.focus) ? known.filter(f => f.id === opts.focus) : known).slice(0, 8);
    const level = f => Number((/^(\d+)F/.exec(f.name || '') || [])[1]) || 0;
    // the ground floor at the bottom: by the storey in its name, else as they come (the feed gives the ground floor first)
    const order = list.map((f, i) => [f, level(f) || i + 1, i]).sort((a, b) => b[1] - a[1] || b[2] - a[2]).map(x => x[0]);
    const fold = opts.fold || {};
    const plan = order.map(f => {
      if (!withSteps.includes(f)) return { f, shell: true, h: T.shellH, bays: [], sz: [] };
      if (f.lines?.length) {
        const { shown, rest, spread } = feed().pick(f.lines, T.rows, Boolean(fold['lines:' + f.id]));
        const rows = shown.map(line => {
          const on = Boolean(fold['line:' + f.id + '|' + line.request]);
          if (!on) return { line, h: T.row };
          const lf = feed().lineFloor(f, line), bays = baysOf(lf, fold), bh = heightOf(bays);
          return { line, h: T.row + bh, open: { f: lf, bays, h: bh, sz: sizes(bays, bh) } };
        });
        const more = rest > 0 || spread ? { rest, spread } : null;
        const h = Math.max(T.h, T.pad * 2 + rows.reduce((a, r) => a + r.h + T.rowGap, -T.rowGap) + (more ? 30 : 0));
        return { f, rows, more, h, bays: [], sz: rows.flatMap(r => (r.open ? [[r.open.sz.reduce((a, s) => a + s[0], T.pad * 2)]] : [])).sort((a, b) => b[0] - a[0]).slice(0, 1) };
      }
      const bays = baysOf(f, fold), h = heightOf(bays);
      return { f, bays, h, sz: sizes(bays, h) };
    });
    const n = plan.length;
    // the window is wide and the tower grows upwards: it takes the width the window has at that height (opts.aspect), its rooms with it
    const tall = T.top + T.roof + plan.reduce((a, p) => a + p.h, 0) + (n - 1) * T.eave + T.base + T.foot;
    const roomy = opts.aspect > 0 ? Math.min(T.maxW, Math.round(tall * opts.aspect) - T.side * 2) : 0;
    const W = Math.max(T.minW, roomy, ...plan.map((p, i) => T.plate + p.sz.reduce((a, s) => a + s[0], 0) + (n - 1 - i) * -2 * T.taper + (n - 1) * 2 * T.taper));
    const width = W + T.side * 2, cx = width / 2;
    const nodes = [], edges = [], bands = [], storeys = [], bays = [];
    // the rooms of one line of work, side by side from x0, `w` wide in all; wall(x) for each partition. Returns where they end and how far the gold goes.
    const place = (p, x0, y, w, h, up, wall) => {
      const f = p.f, mid = y + h / 2;
      let gold = 0;
      const ws = share(p.sz, w);
      let x = x0;
      p.bays.forEach((b, k) => {
        const bw = ws[k];
        wall(x);
        if (b.kind === 'room') {
          const s = st(b.step.state);
          nodes.push({ id: b.id, key: b.key, parent: 'f:' + f.id, kind: 'leaf', room: hot(s) ? 'now' : bw < T.wide ? 'thin' : 'plain', x, y: mid, w: bw, h, up, state: s, step: b.step, floor: f,
            ...(b.kids.length ? { treeKids: b.kids, treeOpen: b.open, foldKey: 'tree:' + b.key } : {}) });
          if (s === 'done' || hot(s)) gold = Math.max(gold, s === 'done' ? x + bw : x + bw / 2);
        } else if (b.kind === 'hall') {
          const rows = rowsIn(b.rooms.length), cols = Math.ceil(b.rooms.length / rows), cw = (bw - T.pad * 2 - (cols - 1) * 8) / cols, v = b.swarm;
          const states = b.rooms.map(r => st(r.step.state)), on = v ? Boolean(v.live) : Boolean(f.steps.swarmLive);
          bands.push({ hall: true, x: x + 4, y: y + 6, w: bw - 8, h: h - 12, up, lanes: b.rooms.length, live: on, floor: f, done: states.every(q => q === 'done') || (!v && Boolean(f.steps.swarmDone)),
            scope: v ? v.scope || '' : f.steps.swarmScope || '', run: v ? v.run || null : f.steps.swarmRun || null, title: v ? v.title || '' : '', ...(b.numbered ? { mark: MARK[b.group] || String(b.group) } : {}),
            roles: !v && Array.isArray(f.steps.swarmRoles) ? f.steps.swarmRoles : [], other: Boolean(v) });
          const block = rows * T.lane, y0 = y + T.head + (h - T.head - T.pad - block) / 2;
          b.rooms.forEach((r, j) => {
            const c = Math.floor(j / rows), q = j % rows, s = states[j];
            nodes.push({ id: r.id, key: r.key, parent: 'f:' + f.id, kind: 'leaf', room: 'lane', x: x + T.pad + c * (cw + 8), y: y0 + q * T.lane + T.lane / 2, w: cw, h: T.lane - 6, up, state: s, step: r.step, floor: f,
              lane: r.step.lane, laneTag: (b.numbered ? MARK[b.group] || '' : '') + r.step.lane, ...(r.kids.length ? { treeKids: r.kids, treeOpen: r.open, foldKey: 'tree:' + r.key } : {}), ...(r.step.virtual ? { virtual: true } : {}) });
          });
          if (!v && states.some(s => s !== 'todo')) gold = Math.max(gold, x + (states.every(s => s === 'done') ? bw : bw / 2));
        } else {
          const cols = Math.ceil(b.cells.length / b.per), cw = (bw - T.pad * 2 - (cols - 1) * 8) / cols;
          bays.push({ x: x + 4, y: y + 6, w: bw - 8, h: h - 12, up, id: f.id, title: b.step.name });
          b.cells.forEach((c, j) => {
            const col = Math.floor(j / b.per), q = j % b.per, dx = (c.depth - 1) * 16;
            nodes.push({ id: 't:' + c.key, key: c.key, parent: c.parent, kind: 'sub', twig: true, room: 'twig', x: x + T.pad + col * (cw + 8) + dx, y: y + T.head + q * T.cell + T.cell / 2, w: cw - dx, h: T.cell - 5, up,
              state: st(c.c.state), node: c.c, depth: c.depth, floor: f, step: b.step, leaf: b.leaf, kids: c.kids, open: c.open, foldKey: 'tree:' + c.key, ...(c.c.best ? { best: true } : {}) });
          });
        }
        x += bw;
      });
      return { x, gold };
    };
    let y = T.top + T.roof;
    plan.forEach((p, i) => {
      const f = p.f, w = W - (n - 1 - i) * 2 * T.taper, x0 = cx - w / 2, h = p.h, mid = y + h / 2, up = n - 1 - i;
      const all = p.shell ? [] : p.rows ? f.lines.flatMap(l => l.steps.steps) : f.steps.steps, done = all.filter(s => s.state === 'done').length, state = p.shell ? (f.tone === 'done' ? 'done' : 'todo') : toneOf(all);
      const storey = { id: f.id, x: x0, y, w, h, state, shell: Boolean(p.shell), up, walls: [], parts: [], gold: 0, no: level(f) || up + 1 };
      storeys.push(storey);
      const plate = { x: x0, y: mid, w: T.plate, h, floor: f, up };
      if (p.shell) nodes.push({ id: 's:' + f.id, key: 'f:' + f.id, parent: 'root', kind: 'shell', room: 'shell', state, ...plate, w });
      else {
        nodes.push({ id: 'f:' + f.id, key: 'f:' + f.id, parent: 'root', kind: 'floor', state, done, total: all.length, ...plate, ...(p.rows ? { floor: feed().asSteps(f) } : {}), ...(!p.rows && all.filter(s => s.lane > 0).length > 1 ? { swarm: all.filter(s => s.lane > 0).length } : {}) });
        if (p.rows) {   // one row a line; an open one has its rooms under it
          const x = x0 + T.plate + 10, rw = w - T.plate - 20;
          storey.walls.push(x0 + T.plate);
          const tall = p.rows.reduce((a, r) => a + r.h + T.rowGap, -T.rowGap) + (p.more ? 30 : 0);
          let ry = y + (h - tall) / 2;
          for (const r of p.rows) {
            nodes.push({ id: 'n:' + f.id + ':' + r.line.request, key: 'f:' + f.id + '|line:' + r.line.request, parent: 'f:' + f.id, kind: 'line', room: 'line', x, y: ry + T.row / 2, w: rw, h: T.row, up, state: st(r.line.state), line: r.line, floor: f,
              open: Boolean(r.open), foldKey: 'line:' + f.id + '|' + r.line.request });
            if (r.open) {
              const top = ry + T.row;
              storey.parts.push({ box: [x, top, rw, r.open.h] });
              place(r.open, x, top, rw, r.open.h, up, wx => { if (wx > x + 1) storey.parts.push({ x: wx, y: top, h: r.open.h }); });
            }
            ry += r.h + T.rowGap;
          }
          if (p.more) nodes.push({ id: 'm:' + f.id, key: 'm:' + f.id, parent: 'f:' + f.id, kind: 'lines', room: 'lines', x, y: ry + 12, w: rw, h: 24, up, state: 'todo', floor: f, more: p.more, foldKey: 'lines:' + f.id });
          storey.end = x0 + w;
          storey.gold = all.length ? (w * done) / all.length : 0;
        } else {
          const { x, gold } = place(p, x0 + T.plate, y, w - T.plate, h, up, wx => storey.walls.push(wx));
          storey.end = x;
          storey.gold = Math.max(0, gold - x0);
        }
        if (state === 'done') storey.gold = w;
      }
      y += h + (i < n - 1 ? T.eave : 0);
    });
    // 递单: down (or up) the shaft outside the right wall, one rail a pair of floors
    const at = new Map(storeys.map(s => [s.id, s])), pairs = new Map(), names = new Map(order.map(f => [f.id, f.name]));
    for (const p of plan) for (const t of Array.isArray(p.f.handoffs) ? p.f.handoffs : []) {
      if (!t || !at.has(t.to) || t.to === p.f.id) continue;
      const k = p.f.id + '>' + t.to, q = pairs.get(k) || { from: p.f.id, to: t.to, list: [] };
      q.list.push(t); pairs.set(k, q);
    }
    let h = 0;
    for (const p of pairs.values()) {
      const a = at.get(p.from), b = at.get(p.to), ax = a.x + a.w + 5, bx = b.x + b.w + 5, off = 16 * (h % 3), ay = a.y + a.h / 2 + off, by = b.y + b.h / 2 - off;
      const sx = cx + W / 2 + T.shaft + off, r = 12, dn = by > ay ? 1 : -1;
      const ask = p.list.some(t => t.needsUser), run = p.list.some(t => t.status === 'running'), back = p.list.every(t => t.answer);
      edges.push({ d: 'M' + ax + ' ' + ay + ' H' + (sx - r) + ' Q' + sx + ' ' + ay + ' ' + sx + ' ' + (ay + r * dn) + ' V' + (by - r * dn) + ' Q' + sx + ' ' + by + ' ' + (sx - r) + ' ' + by + ' H' + bx,
        state: ask ? 'wait' : run ? 'doing' : 'todo', hand: true, ...(back ? { back: true } : {}), n: p.list.length, delay: h, ends: [ax, ay, bx, by], fl: p.from + ' ' + p.to, from: p.from, to: 'f:' + p.to,
        talk: { from: names.get(p.from), to: names.get(p.to), items: p.list.map(t => ({ text: t.text || '', kind: t.kind || '', status: t.status || '', ...(t.why ? { why: t.why } : {}), ...(t.answer ? { answer: t.answer } : {}), ...(t.needsUser ? { needsUser: true } : {}) })) } });
      h++;
    }
    const all = withSteps.flatMap(feed().allSteps), topped = storeys.every(s => s.state === 'done');
    let len = 0; for (const c of String(root?.name || '这个项目')) len += c.charCodeAt(0) > 0x2e7f ? 24 : 13;
    const rootW = Math.round(Math.min(460, Math.max(210, len + 72)));
    nodes.unshift({ id: 'root', key: 'root', kind: 'root', room: 'plaque', x: cx - rootW / 2, y: T.top + T.roof - 52, w: rootW, h: 74, state: toneOf(all), root, up: n, topped });
    return { tower: true, web: true, nodes, edges, bands, storeys, frame: { cx, W, topped, ground: y, bays, top: T.top + T.roof }, center: [cx, y / 2], width, height: y + T.base + T.foot };
  }

  if (typeof document === 'undefined') { module.exports = { layout, share }; return; }

  // ---- 大木作 ------------------------------------------------------------------------------------------------------------------
  const NS = 'http://www.w3.org/2000/svg';
  const s = (tag, at, ...kids) => { const n = document.createElementNS(NS, tag); for (const k in at) if (at[k] !== undefined) n.setAttribute(k, String(at[k])); n.append(...kids); return n; };
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  // an eave over a storey: a shallow tiled slope whose two corners sweep up
  function eave(x0, x1, y, h, lip = 44) {
    const inn = 26;
    return 'M' + (x0 + inn) + ' ' + y + ' H' + (x1 - inn) + ' C' + (x1 - 4) + ' ' + (y + h * .55) + ' ' + (x1 + lip * .45) + ' ' + (y + h * .8) + ' ' + (x1 + lip) + ' ' + (y + h * .28)
      + ' C' + (x1 + lip * .6) + ' ' + (y + h * 1.12) + ' ' + (x1 + 12) + ' ' + (y + h) + ' ' + (x1 - 8) + ' ' + (y + h) + ' H' + (x0 + 8)
      + ' C' + (x0 - 12) + ' ' + (y + h) + ' ' + (x0 - lip * .6) + ' ' + (y + h * 1.12) + ' ' + (x0 - lip) + ' ' + (y + h * .28) + ' C' + (x0 - lip * .45) + ' ' + (y + h * .8) + ' ' + (x0 + 4) + ' ' + (y + h * .55) + ' ' + (x0 + inn) + ' ' + y + ' Z';
  }
  function tiles(x0, x1, y, h, inn, lean) {   // the tile rows, leaning out towards the corners
    let d = '';
    const n = Math.round((x1 - x0) / 15);
    for (let i = 1; i < n; i++) { const k = i / n, b = x0 + (x1 - x0) * k, a = x0 + inn + (x1 - x0 - inn * 2) * k; d += 'M' + a.toFixed(1) + ' ' + (y + 2) + ' Q' + (a + (b - a) * lean).toFixed(1) + ' ' + (y + h * .6).toFixed(1) + ' ' + b.toFixed(1) + ' ' + (y + h - 4); }
    return d;
  }
  // 斗拱 at a column's head: two short arms, each a little wider
  const bracket = (x, y) => 'M' + (x - 13) + ' ' + y + ' h26 v3 l-4 3 h-18 l-4 -3 Z M' + (x - 8) + ' ' + (y + 6) + ' h16 v3 l-3 3 h-10 l-3 -3 Z';
  function frame(lay) {
    const { cx, W, ground, top, topped, bays } = lay.frame, S = lay.storeys, last = S[S.length - 1], first = S[0];
    const svg = s('svg', { class: 'tw-frame', width: lay.width, height: lay.height, 'aria-hidden': 'true' });
    // the paper's ruling: the levels, as on a drawing
    const rule = s('g', { class: 'tw-rule' });
    for (const f of S) rule.append(s('path', { d: 'M4 ' + (f.y + f.h) + ' H' + (f.x - 54) }), s('path', { class: 'tw-mark', d: 'M16 ' + (f.y + f.h - 1) + ' l-6 -9 h12 Z' }));
    rule.append(s('path', { d: 'M16 ' + first.y + ' V' + ground }));
    svg.append(rule);
    // 台基 and the ground
    const bx = cx - W / 2 - 34, bw = W + 68, g = s('g', { class: 'tw-base' });
    g.append(s('rect', { x: bx, y: ground, width: bw, height: 10, rx: 2 }), s('rect', { x: bx + 12, y: ground + 10, width: bw - 24, height: 20 }), s('rect', { x: bx - 6, y: ground + 30, width: bw + 12, height: 10, rx: 2 }),
      s('path', { class: 'tw-fine', d: Array.from({ length: 23 }, (_, i) => 'M' + (bx + 12 + ((bw - 24) * (i + 1)) / 24).toFixed(1) + ' ' + (ground + 11) + ' v18').join('') }),
      s('path', { class: 'tw-stairs', d: [0, 1, 2, 3, 4].map(i => 'M' + (cx - 74 - i * 5) + ' ' + (ground + i * 8) + ' h' + (148 + i * 10) + ' v8 h-' + (148 + i * 10) + ' Z').join('') }),
      s('path', { class: 'tw-ground', d: 'M0 ' + (ground + 41) + ' H' + lay.width }));
    svg.append(g);
    [...S].reverse().forEach(f => {
      const g2 = s('g', { class: 'tw-storey ' + f.state + (f.shell && f.state !== 'done' ? ' is-shell' : ''), 'data-fl': f.id, style: '--up:' + f.up });
      const x1 = f.x + f.w, foot = f.y + f.h;
      g2.append(s('rect', { class: 'tw-wall', x: f.x, y: f.y, width: f.w, height: f.h }));
      if (!f.shell && f.end < x1 - 2) {   // nothing planned there yet: an open gallery with its railing
        const gx = f.end + 5, gw = x1 - f.end - 10, ry = foot - 44;
        let d = 'M' + gx + ' ' + ry + ' h' + gw + ' M' + gx + ' ' + (ry + 12) + ' h' + gw;
        const m = Math.max(1, Math.round(gw / 44));
        for (let i = 0; i <= m; i++) d += 'M' + (gx + (gw * i) / m) + ' ' + (ry - 5) + ' V' + foot;
        for (let i = 0; i < m; i++) { const a = gx + (gw * i) / m, b = gx + (gw * (i + 1)) / m; d += 'M' + a + ' ' + (ry + 12) + ' L' + b + ' ' + foot + ' M' + b + ' ' + (ry + 12) + ' L' + a + ' ' + foot; }
        g2.append(s('path', { class: 'tw-rail', d }));
      }
      const posts = [f.x, ...(f.shell ? [f.x + f.w / 4, f.x + f.w / 2, f.x + (f.w * 3) / 4] : f.walls), ...(!f.shell && f.end < x1 - 2 ? [f.end] : []), x1];
      if (f.shell && f.state !== 'done') {   // scaffolding: poles tied crosswise
        let d = '';
        for (let i = 0; i < 8; i++) { const a = f.x + (f.w * i) / 8, b = f.x + (f.w * (i + 1)) / 8; d += 'M' + a + ' ' + foot + ' L' + b + ' ' + f.y; }
        g2.append(s('path', { class: 'tw-pole', d }));
      } else for (const p of posts) g2.append(s('rect', { class: 'tw-post' + (p === f.x || p === x1 ? ' is-end' : ''), x: p - (p === f.x || p === x1 ? 5 : 2.5), y: f.y, width: p === f.x || p === x1 ? 10 : 5, height: f.h }));
      for (const q of f.parts || []) g2.append(q.box ? s('rect', { class: 'tw-openrow', x: q.box[0], y: q.box[1], width: q.box[2], height: q.box[3] - 2, rx: 4 }) : s('rect', { class: 'tw-post', x: q.x - 1.5, y: q.y, width: 3, height: q.h - 2 }));
      // the beam under the floor, inlaid with gold as far as the work has come
      g2.append(s('rect', { class: 'tw-beam', x: f.x - 9, y: foot - 3, width: f.w + 18, height: 7, rx: 1.5 }));
      if (f.gold > 0) g2.append(s('rect', { class: 'tw-gold', x: f.x, y: foot - 1.5, width: Math.min(f.w, f.gold), height: 4, rx: 1, style: 'transform-origin:' + f.x + 'px 0' }));
      if (f !== first) {   // its own eave, on brackets
        const above = S[S.indexOf(f) - 1], ey = above.y + above.h + 5, eh = f.y - ey - 7;
        g2.append(s('path', { class: 'tw-eave', d: eave(f.x, x1, ey, eh) }), s('path', { class: 'tw-tile', d: tiles(f.x + 4, x1 - 4, ey, eh, 24, .7) }));
        g2.append(s('path', { class: 'tw-dou', d: posts.filter((p, i) => i === 0 || p - posts[i - 1] > 44).map(p => bracket(p, f.y - 6)).join('') }));
      }
      svg.append(g2);
    });
    // 庑殿顶: the ridge with its two 鸱吻, the slope hollowed the way 举折 hollows it
    const x0 = first.x, x1 = first.x + first.w, rw = first.w * .25, y0 = 14, yb = top - 8, r = s('g', { class: 'tw-roof' + (topped ? ' is-topped' : ''), style: '--up:' + S.length });
    const side = (sx, e) => ' C' + (cx + sx * (rw + first.w * .07)) + ' ' + (y0 + (yb - y0) * .56) + ' ' + (e - sx * first.w * .06) + ' ' + (yb - 14) + ' ' + (e + sx * 56) + ' ' + (yb - 20);
    r.append(s('path', { class: 'tw-eave', d: 'M' + (cx - rw) + ' ' + y0 + ' H' + (cx + rw) + side(1, x1) + ' C' + (x1 + 30) + ' ' + (yb + 3) + ' ' + (x1 + 8) + ' ' + yb + ' ' + (x1 - 10) + ' ' + yb + ' H' + (x0 + 10)
      + ' C' + (x0 - 8) + ' ' + yb + ' ' + (x0 - 30) + ' ' + (yb + 3) + ' ' + (x0 - 56) + ' ' + (yb - 20) + ' C' + (x0 + first.w * .06) + ' ' + (yb - 14) + ' ' + (cx - rw - first.w * .07) + ' ' + (y0 + (yb - y0) * .56) + ' ' + (cx - rw) + ' ' + y0 + ' Z' }),
      s('path', { class: 'tw-tile', d: tiles(x0 + 16, x1 - 16, y0 + 6, yb - y0 - 6, first.w / 2 - rw - 8, .24) }),
      s('rect', { class: 'tw-ridge', x: cx - rw - 4, y: y0 - 7, width: rw * 2 + 8, height: 9, rx: 1.5 }));
    for (const k of [-1, 1]) r.append(s('path', { class: 'tw-owl', d: 'M0 0 v-13 c0 -9 7 -12 13 -9 c-5 1 -6 5 -3 8 c4 4 4 9 1 14 Z', transform: 'translate(' + (cx + k * (rw + 5)) + ' ' + (y0 + 2) + ') scale(' + -k * 1.15 + ' 1.15)' }));
    r.append(s('path', { class: 'tw-dou', d: [first.x, ...(first.shell ? [] : first.walls), x1].filter((p, i, a) => i === 0 || p - a[i - 1] > 44).map(p => bracket(p, first.y - 6)).join('') }));
    svg.append(r);
    for (const b of bays) svg.append(s('rect', { class: 'tw-inner', x: b.x, y: b.y, width: b.w, height: b.h, rx: 4, 'data-fl': b.id, style: '--up:' + b.up }), s('text', { class: 'tw-inner-t', x: b.x + 10, y: b.y + 19, 'data-fl': b.id }, String(b.title || '').slice(0, 16)));
    for (const f of S) svg.append(s('text', { class: 'tw-no', x: 26, y: f.y + f.h - 8 }, f.no + 'F'));
    return svg;
  }

  // ---- 屋里 --------------------------------------------------------------------------------------------------------------------
  const lamp = () => { const l = el('span', 'tw-lamp'); l.append(s('svg', { viewBox: '0 0 36 30', 'aria-hidden': 'true' }, s('path', { class: 'c', d: 'M18 0 V11' }), s('path', { class: 's', d: 'M9 21 Q10 11 18 11 Q26 11 27 21 Z' }), s('circle', { class: 'b', cx: 18, cy: 22.5, r: 2.6 }))); return l; };
  const lantern = () => { const l = el('span', 'tw-lantern'); l.append(s('svg', { viewBox: '0 0 34 56', 'aria-hidden': 'true' }, s('path', { class: 'c', d: 'M17 0 V10' }), s('rect', { class: 'k', x: 11, y: 9.5, width: 12, height: 3.5, rx: 1 }),
    s('path', { class: 's', d: 'M10 13 H24 C32 17 32 30 24 34 H10 C2 30 2 17 10 13 Z' }), s('path', { class: 'r', d: 'M17 13 V34 M12.5 13 C8 18 8 29 12.5 34 M21.5 13 C26 18 26 29 21.5 34' }), s('rect', { class: 'k', x: 11, y: 33.5, width: 12, height: 3, rx: 1 }),
    s('path', { class: 't', d: 'M17 36.5 V41 M14.5 41 V52 M17 41 V54 M19.5 41 V52' }))); return l; };
  const LIVE_FACT_KEYS = new Set(['当前子步', '判断依据', '查证依据']);
  const liveOf = x => {
    const lv = x && x.live && typeof x.live === 'object' ? x.live : null;
    if (!lv) return null;
    const step = typeof lv.step === 'string' ? lv.step.trim() : '';
    const basis = typeof lv.basis === 'string' ? lv.basis.trim() : '';
    const action = typeof lv.action === 'string' && lv.action.trim() && lv.action.trim() !== step ? lv.action.trim() : '';
    const who = typeof lv.who === 'string' ? lv.who.trim() : '';
    if (!step && !basis && !action) return null;
    return { step, basis, action, who };
  };
  const factOf = (x, skipLive = false) => (x.value !== x.name && x.value)
    || (Array.isArray(x.facts) && x.facts.find(f => f && f.v && (!skipLive || !LIVE_FACT_KEYS.has(f.k)))?.v) || '';
  // 小人（2026-12-23 用户选「搬进白板」）: the AI at work stands in the room it works in, in its own colour (mascots.js); while the room waits
  // for you or is stuck it stands still and looks out. Resting the pointer on the room lifts it a little; its model is the badge below.
  const COLOURS = { claude: '#d97757', codex: '#10a37f', antigravity: 'var(--ai-antigravity, #4285f4)', deepseek: 'var(--ai-deepseek, #7c5cff)', kimi: 'var(--ai-kimi, #5b6b8a)', grok: '#5a554e', glm: 'var(--ai-glm, #2e6fd8)' };
  function figure(x, state, atWork) {
    const rounds = Array.isArray(x.loop?.rounds) ? x.loop.rounds : [], checking = state === 'doing' && rounds[rounds.length - 1] === 'doing';   // as step-flow.js stepBadges
    const run = checking ? x.check || x.run : x.run || x.check, id = run?.provider || (state === 'doing' ? atWork : '');
    if (!COLOURS[id] || !window.Mascots) return null;
    const f = el('span', 'tw-fig bird' + (state === 'doing' ? ' active' : ''));
    f.style.setProperty('--bird', COLOURS[id]);
    f.setAttribute('aria-hidden', 'true');
    f.append(window.Mascots.picture(id, state === 'doing' ? 'side' : 'front'));
    return f;
  }
  function room(b, n, kit) {
    const F = window.StepFlow;
    b.classList.add('r-' + n.room);
    b.style.setProperty('--up', String(n.up || 0));
    if (n.room === 'shell') { b.append(el('span', 'wb-node-name', n.floor.name.replace(/^\d+F\s*/, '')), el('span', 'wb-node-sub', n.state === 'done' ? '做完了' : '待建')); return; }
    if (n.room === 'lines') {
      b.append(el('span', 'wb-node-name', n.more.rest ? '还有 ' + n.more.rest + (n.floor.template === 'research' ? ' 个方向' : ' 件') : '收起'));
      return;
    }
    if (n.room === 'line') {   // 一个方向一排: name · how far · what now · its number
      const l = n.line, C = window.LineCompare, dots = el('span', 'tw-dots');
      b.classList.add('is-' + l.state);
      if (l.best) b.classList.add('is-lead');
      const steps = l.steps.steps, at = Math.max(0, Math.min(steps.findIndex(x => x.state !== 'done') - 4, steps.length - 9));
      for (const x of steps.slice(at, at + 9)) { const d = el('i', st(x.state)); d.title = x.name; dots.append(d); }
      dots.setAttribute('role', 'img');
      dots.setAttribute('aria-label', steps.filter(x => x.state === 'done').length + ' / ' + steps.length + ' 步做完');
      const run = steps.find(x => hot(x.state) && x.run), tail = el('span', 'tw-line-end');
      if (l.steps.swarmShort) tail.append(el('span', 'tw-aside' + (l.steps.swarmLive ? ' is-live' : ''), '⬢ ' + (l.steps.swarmRun || []).filter(Boolean).join('/')));
      if (run && F) { const r = el('span', 'wb-node-run'); r.append(...F.stepBadges(run, 'tower|' + n.floor.id + '|' + l.request, { small: true })); tail.append(r); }
      if (l.score && C) { tail.append(C.spark(l.score, l.scale)); const v = el('span', 'tw-score', C.worth(l.score)); v.title = l.score.label; tail.append(v); }
      b.append(el('span', 'tw-chev'), el('span', 'wb-node-name', l.title), dots, el('span', 'tw-now', l.words), tail);
      b.title = [l.title, l.words, l.score ? l.score.label + ' ' + C?.worth(l.score) : ''].filter(Boolean).join('\n');
      return;
    }
    if (n.room === 'twig') {
      b.append(n.kids && !n.open ? kit.beads(n.node.children, n.foldKey) : el('span', 'wb-node-dot'), el('span', 'wb-node-name', n.node.label));
      const sub = n.node.detail || n.node.who;
      if (sub) b.append(el('span', 'tw-aside', sub));
      if (n.kids && n.open) b.append(kit.fold(n.foldKey, true, n.kids));
      b.title = [n.node.label, n.node.who, n.node.detail].filter(Boolean).join(' · ');
      return;
    }
    const x = n.step, lv = hot(n.state) ? liveOf(x) : null;
    const badge = () => {
      const r = el('span', 'wb-node-run');
      if (F) r.append(...F.stepBadges(x, 'tower|' + (n.floor?.id || '') + '|' + (x.part || x.name), { small: true }));
      const whoFallback = lv?.who || x.who;
      if (!x.run && whoFallback) r.append(el('span', 'tw-aside', whoFallback));
      return r.childElementCount ? r : null;
    };
    const split = () => { if (!n.treeKids) return null; const r = el('span', 'wb-twig-row'); r.append(kit.fold(n.foldKey, n.treeOpen, n.treeKids.length)); if (!n.treeOpen) r.append(kit.beads(n.treeKids, n.foldKey)); return r; };
    if (n.room === 'lane') {
      const who = kit.member;
      const stepText = lv?.step || (hot(n.state) && typeof x.progressLabel === 'string' ? x.progressLabel.trim() : '');
      const actionText = lv?.action && lv.action !== stepText ? lv.action : '';
      b.append(el('span', 'tw-lane-no', n.laneTag), el('span', 'wb-node-name', x.name));
      const t = split(); if (t) b.append(t);
      const r = who ? kit.avatar(who) : badge();
      if (r) b.append(r);
      const who2 = n.state === 'doing' ? figure(x, 'doing', n.floor?.atWork) : null;
      if (who2) b.append(who2);
      b.title = [x.name, stepText, actionText, lv?.basis || ''].filter(Boolean).join('\n');
      return;
    }
    if (n.room === 'thin') { b.append(el('span', 'wb-node-dot'), el('span', 'wb-node-name', x.name)); b.title = x.name; const t = split(); if (t) b.append(t); return; }
    if (n.room === 'plain') {
      b.append(el('span', 'wb-node-dot'), el('span', 'wb-node-name', x.name));
      const v = n.state === 'done' ? factOf(x) : ''; if (v) b.append(el('span', 'tw-fact', v));
      const t = split(); if (t) b.append(t);
      return;
    }
    const fig = figure(x, n.state, n.floor?.atWork);
    if (fig) { b.classList.add('has-fig'); b.append(fig); }
    const stepText = lv?.step || (typeof x.progressLabel === 'string' ? x.progressLabel.trim() : '');
    const actionText = lv?.action && lv.action !== stepText ? lv.action : '';
    const basisText = lv?.basis || '';
    const activeWords = [stepText, actionText].filter(Boolean).join(' · ');
    const words = activeWords || (n.state === 'doing' ? '' : factOf(x, Boolean(basisText)));
    b.append(n.state === 'doing' ? lamp() : lantern(), el('span', 'wb-node-name', x.name));
    if (words) b.append(el('span', 'tw-fact', words));
    if (basisText) b.append(el('span', 'tw-basis', basisText));
    const tip = [x.name, stepText, actionText, basisText].filter(Boolean).join('\n');
    if (tip !== x.name) b.title = tip;
    const foot = el('span', 'tw-foot'), r = badge(), t = split(), w = F?.waitedWords?.(x);
    if (r) foot.append(r); if (t) foot.append(t); if (w) foot.append(el('span', 'tw-aside', (n.state === 'stuck' ? '卡了 ' : '等了 ') + w));
    if (foot.childElementCount) b.append(foot);
  }
  window.BoardSection = { layout, frame, room, share };
})();

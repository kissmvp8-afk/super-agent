// 白板（2026-12-11 用户：要一块可以自由拖动的协调白板；做一个入口，一点开可以自由放大）. Opened from the round button at the bottom right,
// as a window over the chat: the board pans (drag the empty space) and zooms (wheel around the pointer, ＋/－, 0 for 100%). It draws the
// 导图 of the work (2026-12-15 用户：「某个模块的问题也应该应用到白板上，尽量让过程可视化」「做成那种思维导图一样的形式吧，然后点开能看详情」)
// in one of two looks: the 古楼 (board-section.js layout, a storey a floor) or the 蛛网 (webLayout here). Each floor with work on hand has a
// node for each step of its request — module by module, chapter by chapter, the research round's steps (floor-steps.js) — and, under a
// research step, one per plan tried side by side. Nodes and lines take the colour of their state. Clicking a step opens its 详情 on the
// right, a floor its 步骤树 (step-flow.js); a step that can be named on its own has buttons that write 「@层 /model 模块2 」 into the chat
// box (onCommand). Whatever you pin from the chat room (a floor's words, the 总管's, a decision card) stands beside the drawing as a small
// card you can drag anywhere. Positions and pins are kept per project folder in localStorage ('board.<folder>'); nothing goes to the main
// process. Dragging works with the mouse and with the arrow keys.
(function () {
  const STEP = 12;            // arrow keys move a card this far (Shift: four times)
  const W = 228;              // a card's width on the board
  const MAP_PAD = 12;         // the drawing sits this far in from the board's corner
  const MAX_MAP_FLOORS = 8, MAX_LEAVES = 24;
  const STATE = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
  // A floor's tone from its steps: stuck or waiting wins, then working, then done.
  const toneOf = steps => (steps.some(s => s.state === 'stuck') ? 'stuck' : steps.some(s => s.state === 'wait') ? 'wait'
    : steps.some(s => s.state === 'doing') ? 'doing' : steps.length && steps.every(s => s.state === 'done') ? 'done' : 'todo');
  const MAX_FOLDS = 400;      // how many branches opened or folded by hand are remembered (board.fold)
  const LIVE = new Set(['doing', 'wait', 'stuck']);
  const LIVE_FACT_KEYS = new Set(['当前子步', '判断依据', '查证依据']);
  function liveOf(st) {
    const lv = st && st.live && typeof st.live === 'object' ? st.live : null;
    if (!lv) return null;
    const step = typeof lv.step === 'string' ? lv.step.trim() : '';
    const basis = typeof lv.basis === 'string' ? lv.basis.trim() : '';
    const action = typeof lv.action === 'string' && lv.action.trim() && lv.action.trim() !== step ? lv.action.trim() : '';
    const who = typeof lv.who === 'string' ? lv.who.trim() : '';
    const trail = Array.isArray(lv.trail) ? lv.trail.filter(x => x && x.label) : [];
    if (!step && !basis && !action && !trail.length) return null;
    return { step, basis, action, who, trail };
  }
  function liveSubtitle(st) {
    if (!LIVE.has(st?.state)) return '';
    const lv = liveOf(st);
    const step = lv?.step || (typeof st.progressLabel === 'string' ? st.progressLabel.trim() : '');
    return step || lv?.action || '';
  }
  function liveBasisOf(st) {
    if (!LIVE.has(st?.state)) return '';
    const lv = liveOf(st);
    if (!lv) return '';
    if (lv.basis) return lv.basis;
    const step = lv.step || (typeof st.progressLabel === 'string' ? st.progressLabel.trim() : '');
    return step && lv.action && lv.action !== step ? lv.action : '';
  }
  // The floors in sight: one floor when the board is focused on it (Esc or 「回到全部」 to see them all).
  const inFocus = (list, focus) => (focus && list.some(f => f.id === focus) ? list.filter(f => f.id === focus) : list);

  // 蛛网（2026-12-17 用户：「白板可以做成蛛网样式的」「这样的话总图就可以完整展现出来」，又说「不是让你完整的把蛛网抄下来」）: only
  // the radial shape of a web, no drawn cobweb: the project in the middle, its floors in a ring around it, each floor's steps fanned out
  // on the outer ring in that floor's slice, threaded one after another. The threads take their state's colour: middle → floor,
  // floor → step, and step → next step along the ring (green once the earlier one is done).
  // 蜂群（「蜂群去哪了」）: the steps a /swarm runs at once leave their floor through one knot, the swarm's hub — 「蜂群 2 / 3」 with a pip a
  // lane and its crew (协 / 执 / 检) — and fan out from there to their lanes; the threads of the lanes that are running flow.
  const WEB = { rootW: 176, floorW: 164, leafW: 172, hubW: 150, twigW: 128, twigR: 150, r1: 190, gapR: 210, per: 178, pad: 60, rx: 1.22, ry: 0.74 };   // an oval: the window is wide
  // (15th CartPole run) the project's plate in the middle of the web is as wide as its name needs (15px a Chinese character, about
  // 9 a Latin one, 36 of padding), up to 260; a longer name takes two lines
  function webRootW(name) {
    const text = String(name || '这个项目');
    let w = 36 + 6;
    for (const ch of text) w += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 15.5 : 9;
    return Math.round(Math.min(260, Math.max(WEB.rootW, w)));
  }
  const feed = () => (typeof window !== 'undefined' && window.BoardFeed) || require('./board-feed');
  function webLayout(floors, root = {}, opts = {}) {
    // 同时做着几件的一层：一件一颗，它的步骤收成一串珠，点开往外长（board-feed.js asSteps）
    const list = inFocus((floors || []).map(f => (f?.lines?.length ? feed().asSteps(f) : f)).filter(f => f && f.id && f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length), opts.focus).slice(0, MAX_MAP_FLOORS);
    if (!list.length) return null;
    // 多级蜂群（2026-12-18 用户：「蛛网能否实现多级蜂群显示」）: besides the steps, a floor's other swarms (swarmList, not the one on hand)
    // come in as lanes of their own, each group with its own knot ①②; a step split further (step.tree: 章 → 小节, 一轮 → 因素 → 方向)
    // grows a ring further out when it is open (running opens it, the chevron or the beads open and close it: opts.fold 'tree:'+key)
    const GROUP_MARK = ['', '①', '②', '③', '④', '⑤', '⑥'];
    const stepsOf = list.map(f => {
      const own = f.steps.steps.slice(0, MAX_LEAVES);
      const others = (Array.isArray(f.steps.swarmList) ? f.steps.swarmList : []).filter(x => x && !x.current && Array.isArray(x.lanes) && x.lanes.length > 1).slice(0, 4);
      const many = others.length > 0 && own.some(s => s.lane > 0);
      const out = own.map(s => (s.lane > 0 ? { ...s, group: 1 } : s));
      others.forEach((x, gi) => {
        for (const [li, l] of x.lanes.slice(0, 8).entries()) out.push({ name: l.label || '第 ' + (li + 1) + ' 路', state: l.state || 'todo', lane: li + 1, group: gi + (many ? 2 : 1),
          virtual: true, ...(l.detail ? { value: l.detail } : {}), ...(l.who ? { who: l.who } : {}), ...(l.best ? { best: true } : {}), swarmOf: x });
      });
      return out;
    });
    const openKeys = opts.fold || {};
    const liveTree = list2 => (list2 || []).some(x => x && (x.state === 'doing' || x.state === 'wait' || x.state === 'stuck' || liveTree(x.children)));
    const treeOpen = (key, kids) => (openKeys['tree:' + key] !== undefined ? Boolean(openKeys['tree:' + key]) : !/\|line:[^/]*$/.test(key) && liveTree(kids));
    const kidsOf = x => (Array.isArray(x?.tree) ? x.tree : Array.isArray(x?.children) ? x.children : []).filter(c => c && c.label).slice(0, 12);
    // how wide a step's slot is: 1, or as wide as its open tree needs
    const weightOf = (x, key, depth = 1) => {
      const kids = kidsOf(x);
      if (!kids.length || depth > 2 || !treeOpen(key, kids)) return 1;
      return Math.max(1, kids.reduce((s, c, i) => s + weightOf(c, key + '/' + (c.key || i), depth + 1), 0) * 0.62);
    };
    const keyOf = (f, st) => 'f:' + f.id + '|' + (st.virtual ? 'sw:' + st.group + ':' + st.lane : st.part || st.name);
    const weights = list.map((f, k) => stepsOf[k].map(st => weightOf(st, keyOf(f, st))));
    const depthOf = (x, key, depth = 1) => { const kids = kidsOf(x); return kids.length && depth <= 2 && treeOpen(key, kids) ? Math.max(...kids.map((c, i) => depthOf(c, key + '/' + (c.key || i), depth + 1))) : depth - 1; };
    const deepest = Math.max(0, ...list.flatMap((f, k) => stepsOf[k].map(st => depthOf(st, keyOf(f, st)))));
    const total = weights.flat().reduce((n, x) => n + x, 0);
    const r1 = WEB.r1, r2 = Math.max(r1 + WEB.gapR, (total * WEB.per) / (2 * Math.PI)), rMax = r2 + deepest * WEB.twigR;
    const half = rMax * WEB.rx + WEB.leafW / 2 + WEB.pad, cx = half, cy = rMax * WEB.ry + 60 + WEB.pad + (list.length === 1 ? 50 : 0);
    const at = (r, a) => [cx + r * WEB.rx * Math.cos(a), cy + r * WEB.ry * Math.sin(a)];
    const nodes = [], edges = [], bands = [];
    // a soft fan from radius rIn to rOut between two angles: the patch a swarm (or a split step) covers
    const fan = (rIn, rOut, a1, a2) => {
      const pts = [], N = 24;
      for (let j = 0; j <= N; j++) pts.push(at(rOut, a1 + ((a2 - a1) * j) / N));
      for (let j = N; j >= 0; j--) pts.push(at(rIn + (rOut - rIn) * 0.08 * Math.sin((Math.PI * j) / N), a1 + ((a2 - a1) * j) / N));
      return 'M' + pts.map(([x, y]) => x.toFixed(1) + ' ' + y.toFixed(1)).join(' L') + ' Z';
    };
    // one level of a split step, out from its parent between angles a1..a2
    const twigs = (f, st, parent, kids, key, a1, a2, depth, lane) => {
      const r = r2 + depth * WEB.twigR, ws = kids.map((c, i) => weightOf(c, key + '/' + (c.key || i), depth + 1)), wsum = ws.reduce((s, x) => s + x, 0) || 1;
      edges.unshift({ d: fan(r - WEB.twigR * 0.55, r + 40, a1, a2), state: toneOf(kids), zone: true, depth, live: liveTree(kids), to: key });
      let b0 = a1;
      kids.forEach((c, i) => {
        const b1 = b0 + ((a2 - a1) * ws[i]) / wsum, a = (b0 + b1) / 2, [x, y] = at(r, a), ckey = key + '/' + (c.key || i), cs = STATE[c.state] ? c.state : 'todo';
        const grand = kidsOf(c), open = grand.length && depth < 2 && treeOpen(ckey, grand);
        nodes.push({ id: 't:' + ckey, key: ckey, parent: parent.key, kind: 'sub', twig: true, x: x - WEB.twigW / 2, y, w: WEB.twigW, state: cs, node: c, depth, floor: f, step: st,
          leaf: parent.id, kids: grand.length, open: Boolean(open), foldKey: 'tree:' + ckey, ...(c.best ? { best: true } : {}), ...(lane ? { lane: true } : {}) });
        const [qx, qy] = at(r - WEB.twigR / 2, a);
        edges.push({ d: 'M' + parent.px + ' ' + parent.py + ' Q' + qx + ' ' + qy + ' ' + x + ' ' + y, state: cs, swarm: lane, live: cs === 'doing', best: Boolean(c.best), twig: true, to: ckey });
        if (open) twigs(f, st, { id: 't:' + ckey, key: ckey, px: x, py: y }, grand, ckey, b0, b1, depth + 1, lane);
        b0 = b1;
      });
    };
    // each floor a slice of the circle as wide as its steps (a floor with one step still gets a fair slice), starting at the top
    const share = weights.map(x => Math.max(x.reduce((s, v) => s + v, 0), 1.6));
    const sum = share.reduce((a, b) => a + b, 0);
    // one floor: it takes the middle (the project sits above it, its thread down to the floor), its steps go round from the top
    const solo = list.length === 1, slices = [];
    let a0 = solo ? -Math.PI / 2 : -Math.PI / 2 - (share[0] / sum) * Math.PI;
    list.forEach((f, k) => {
      const steps = stepsOf[k], span = (share[k] / sum) * 2 * Math.PI, mid = a0 + span / 2;
      const [fx, fy] = solo ? [cx, cy] : at(r1, mid), state = toneOf(f.steps.steps);
      const wsum = weights[k].reduce((s, v) => s + v, 0) || 1;
      const slots = [];
      { let b = a0; for (const w of weights[k]) { const e = b + (span * w) / wsum; slots.push([b, e]); b = e; } }
      const angle = i => (slots[i][0] + slots[i][1]) / 2;
      const groups = new Map();
      steps.forEach((st, i) => { if (st.lane > 0) { const g = st.group || 1; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(i); } });
      for (const [g, idx] of [...groups]) if (idx.length < 2) groups.delete(g);
      const numbered = groups.size > 1;
      const allLanes = steps.filter(s => s.lane > 0 && !s.virtual).length;
      nodes.push({ id: 'f:' + f.id, key: 'f:' + f.id, parent: 'root', kind: 'floor', x: fx - WEB.floorW / 2, y: fy, w: WEB.floorW, state, floor: f,
        done: f.steps.steps.filter(s => s.state === 'done').length, total: f.steps.steps.length, ...(allLanes > 1 ? { swarm: allLanes } : {}) });
      if (!solo) edges.push({ d: 'M' + cx + ' ' + cy + ' L' + fx + ' ' + fy, state, trunk: true, to: 'f:' + f.id });
      // each swarm's hub: between the floor and its lanes, at their middle angle; behind it a soft fan over its lanes
      const hubs = new Map();
      for (const [g, lanes] of groups) {
        const ha = lanes.reduce((s, i) => s + angle(i), 0) / lanes.length;
        const [hx, hy] = solo ? at(r2 * 0.5, ha) : at((r1 + r2) / 2, (mid + ha) / 2);
        const virt = steps[lanes[0]].swarmOf || null;
        const laneSteps = lanes.map(i => steps[i]), laneStates = laneSteps.map(s => (STATE[s.state] ? s.state : 'todo'));
        const live = virt ? Boolean(virt.live) : Boolean(f.steps.swarmLive);
        const hub = { x: hx, y: hy, state: toneOf(laneSteps) };
        hubs.set(g, hub);
        bands.push({ id: 'b:' + f.id + ':' + g, hub: true, x: hx - WEB.hubW / 2, y: hy, w: WEB.hubW, cx: hx, cy: hy, lanes: lanes.length, live, floor: f, laneSteps,
          ...(numbered ? { mark: GROUP_MARK[g] || String(g), title: virt ? virt.title || '' : '' } : {}),
          scope: virt ? virt.scope || '' : f.steps.swarmScope || '', run: virt ? virt.run || null : f.steps.swarmRun || null,
          done: laneStates.every(s => s === 'done') || (!virt && Boolean(f.steps.swarmDone)),
          roles: !virt && Array.isArray(f.steps.swarmRoles) ? f.steps.swarmRoles : [] });
        edges.push({ d: 'M' + fx + ' ' + fy + ' L' + hx + ' ' + hy, state: hub.state, swarm: true, live: live && laneStates.includes('doing'), to: 'b:' + f.id + ':' + g });
        // 蜂群的地盘（2026-12-18 用户：「蛛网里的蜂群可以再做的明显一点」）: a soft indigo fan from the hub out over its lanes
        const a1 = slots[lanes[0]][0] + (slots[lanes[0]][1] - slots[lanes[0]][0]) * 0.05, a2 = slots[lanes[lanes.length - 1]][1] - (slots[lanes[lanes.length - 1]][1] - slots[lanes[lanes.length - 1]][0]) * 0.05;
        edges.unshift({ d: fan(Math.hypot((hx - cx) / WEB.rx, (hy - cy) / WEB.ry) - 18, r2 + 58, a1, a2), state: hub.state, zone: true, depth: 0, live: live && laneStates.includes('doing'), to: 'b:' + f.id + ':' + g });
      }
      let prev = null;
      steps.forEach((st, i) => {
        const a = angle(i), [lx, ly] = at(r2, a), ls = STATE[st.state] ? st.state : 'todo';
        const lkey = keyOf(f, st), hub = st.lane > 0 ? hubs.get(st.group || 1) : null;
        const kids = kidsOf(st), open = kids.length > 0 && treeOpen(lkey, kids);
        nodes.push({ id: 'l:' + f.id + ':' + i, key: lkey, parent: 'f:' + f.id, kind: 'leaf', x: lx - WEB.leafW / 2, y: ly, w: WEB.leafW, state: ls, step: st, floor: f,
          ...(st.lane > 0 && hub ? { lane: st.lane, laneTag: (numbered ? GROUP_MARK[st.group] || '' : '⬢') + st.lane } : {}),
          ...(kids.length ? { treeKids: kids, treeOpen: open, foldKey: 'tree:' + lkey } : {}), ...(st.virtual ? { virtual: true } : {}) });
        if (hub) {   // a lane: from its swarm's hub
          const [qx, qy] = at((Math.hypot((hub.x - cx) / WEB.rx, (hub.y - cy) / WEB.ry) + r2) / 2, a);
          edges.push({ d: 'M' + hub.x + ' ' + hub.y + ' Q' + qx + ' ' + qy + ' ' + lx + ' ' + ly, state: ls, to: lkey, swarm: true, live: ls === 'doing' && (st.virtual ? Boolean(st.swarmOf?.live) : Boolean(f.steps.swarmLive)) });
        } else {   // floor → step: bowed along the floor's direction, so the slice reads as one fan
          const [qx, qy] = solo ? at(r2 / 2, a) : at((r1 + r2) / 2, (mid + a) / 2);
          edges.push({ d: 'M' + fx + ' ' + fy + ' Q' + qx + ' ' + qy + ' ' + lx + ' ' + ly, state: ls, to: lkey });
        }
        if (open) twigs(f, st, { id: 'l:' + f.id + ':' + i, key: lkey, px: lx, py: ly }, kids, lkey, slots[i][0] + (slots[i][1] - slots[i][0]) * 0.04, slots[i][1] - (slots[i][1] - slots[i][0]) * 0.04, 1, Boolean(hub));
        // step → next step: a thread along the ring, in the order the work goes (another swarm's lanes are not in this order)
        if (st.virtual) return;
        if (prev) edges.push({ d: 'M' + prev.x + ' ' + prev.y + ' A' + (r2 * WEB.rx) + ' ' + (r2 * WEB.ry) + ' 0 0 1 ' + lx + ' ' + ly, state: prev.state === 'done' ? (ls === 'todo' ? 'done' : ls === 'done' ? 'done' : ls) : 'todo', thin: true, rail: true });
        prev = { x: lx, y: ly, state: ls };
      });
      for (const e of edges) if (e.fl === undefined) e.fl = f.id;   // which floor a thread belongs to: hovering a floor lights its own
      slices.push({ id: f.id, a0, a1: a0 + span });
      a0 += span;
    });
    // 层间递单: a thread from the floor that asked to the floor that does it, along the ring the floors sit on (inside the fans of
    // steps, outside the project's trunks, so it never crosses a step); several between one pair are one thread. It draws
    // itself slowly from the asking floor, stays a moment and fades (board-float.css), over and over while the handoff is open.
    const where = new Map(nodes.filter(n => n.kind === 'floor').map(n => [n.floor.id, n]));
    const pairs = new Map();
    for (const f of list) for (const t of Array.isArray(f.handoffs) ? f.handoffs : []) {
      if (!t || !where.has(t.to) || t.to === f.id) continue;
      const k = f.id + '>' + t.to, p = pairs.get(k) || { from: f.id, to: t.to, list: [] };
      p.list.push(t); pairs.set(k, p);
    }
    let h = 0;
    for (const p of pairs.values()) {
      const a = where.get(p.from), b = where.get(p.to);
      const [ax, ay] = [a.x + a.w / 2, a.y], [bx, by] = [b.x + b.w / 2, b.y];
      const ta = Math.atan2((ay - cy) / WEB.ry, (ax - cx) / WEB.rx), tb = Math.atan2((by - cy) / WEB.ry, (bx - cx) / WEB.rx);
      let d = tb - ta; while (d > Math.PI) d -= 2 * Math.PI; while (d < -Math.PI) d += 2 * Math.PI;
      // along the floors' own orbit, the short way round; a second thread sits a little flatter so the two never lie on each other
      const k = 1 + 0.08 * (h % 4), sweep = d > 0 ? 1 : 0;
      const ask = p.list.some(t => t.needsUser), run = p.list.some(t => t.status === 'running'), back = p.list.every(t => t.answer);
      edges.push({ d: 'M' + ax + ' ' + ay + ' A' + (r1 * WEB.rx * k).toFixed(1) + ' ' + (r1 * WEB.ry * k).toFixed(1) + ' 0 0 ' + sweep + ' ' + bx + ' ' + by,
        state: ask ? 'wait' : run ? 'doing' : 'todo', hand: true, ...(back ? { back: true } : {}), n: p.list.length, delay: h, ends: [ax, ay, bx, by], fl: p.from + ' ' + p.to,
        from: p.from, to: 'f:' + p.to,
        // what the two floors are passing each other, for the card that comes up on hover
        talk: { from: a.floor.name, to: b.floor.name, items: p.list.map(t => ({ text: t.text || '', kind: t.kind || '', status: t.status || '', ...(t.why ? { why: t.why } : {}), ...(t.answer ? { answer: t.answer } : {}), ...(t.needsUser ? { needsUser: true } : {}) })) } });
      h++;
    }
    const all = list.flatMap(f => f.steps.steps);
    const ry = solo ? WEB.pad / 2 + 24 : cy;   // one floor: the project's plate above it, a thread down to its floor
    if (solo) edges.push({ d: 'M' + cx + ' ' + ry + ' L' + cx + ' ' + cy, state: toneOf(all), trunk: true, to: 'f:' + list[0].id, fl: list[0].id });
    const rootW = webRootW(root && root.name);
    nodes.unshift({ id: 'root', key: 'root', kind: 'root', x: cx - rootW / 2, y: ry, w: rootW, state: toneOf(all), root });
    return { nodes, edges, bands, web: true, center: [cx, cy], slices, rIn: solo ? 0 : r1 * 0.55, rOut: rMax + 70, width: half * 2, height: cy + rMax * WEB.ry + 60 + WEB.pad };
  }

  const MAX_PINS = 40;
  const ZMIN = 0.25, ZMAX = 2.5;   // 0.25: the whole 导图 of a busy project still fits the main area
  const zoomOf = s => Math.min(ZMAX, Math.max(ZMIN, Math.round(Number(s) * 100) / 100 || 1));

  const keyOf = folder => 'board.' + (folder || '');
  function load(store, folder) {
    try {
      const v = JSON.parse(store?.getItem(keyOf(folder)) || '{}');
      const view = v.view && Number.isFinite(v.view.s) ? { x: Number(v.view.x) || 0, y: Number(v.view.y) || 0, s: zoomOf(v.view.s) } : null;
      const flags = o => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([k, b]) => typeof b === 'boolean' && k.length <= 300).slice(-MAX_FOLDS)) : {});
      return { pins: Array.isArray(v.pins) ? v.pins.filter(p => p && typeof p.id === 'string').slice(-MAX_PINS) : [], at: v.at && typeof v.at === 'object' ? v.at : {}, view,
        fold: flags(v.fold), focus: typeof v.focus === 'string' ? v.focus : null };
    } catch { return { pins: [], at: {}, view: null, fold: {}, focus: null }; }
  }
  function save(store, folder, board) {
    try { store?.setItem(keyOf(folder), JSON.stringify({ pins: board.pins.slice(-MAX_PINS), at: board.at, view: board.view || null,
      fold: board.fold || {}, focus: board.focus || null })); } catch { /* only a convenience */ }
  }
  // a new pin replaces an older one with the same id (pinning twice moves nothing and keeps one card)
  function pin(board, item) {
    const clean = { id: String(item.id), kind: item.kind || 'note', title: String(item.title || '').slice(0, 60),
      text: String(item.text || '').slice(0, 600), tone: item.tone || '', ref: item.ref || null, at: item.at || Date.now() };
    return { ...board, pins: [...board.pins.filter(p => p.id !== clean.id), clean].slice(-MAX_PINS) };
  }
  const unpin = (board, id) => {
    const at = { ...board.at }; delete at[id];
    return { ...board, pins: board.pins.filter(p => p.id !== id), at };
  };
  const clamp = (x, y) => ({ x: Math.max(0, Math.round(x)), y: Math.max(0, Math.round(y)) });
  // where a pinned card without a place goes: cols abreast, beside the 导图
  // ox: how far right the 导图 reaches (the cards start beside it, not over it); oy: how far down they start
  function placeOf(board, id, index, ox = 0, oy = 0, cols = 3) {
    if (board.at[id]) return board.at[id];
    const x0 = 12 + (ox ? ox + 48 : 0), gap = oy ? 12 : 24;
    return { x: x0 + (index % cols) * (W + gap), y: (oy || 12) + Math.floor(index / cols) * 150 };
  }

  const icon = (name, glyph) => (typeof window !== 'undefined' && window.Icon ? window.Icon(name) : document.createTextNode(glyph));
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  // 蜂群分工（swarm-team.js）: a floor's 协调者, 执行者 and 检查者, as small round avatars (协 / 执 / 检)
  const GLYPH = { coordinator: '协', worker: '执', checker: '检' };
  const teamOf = f => (Array.isArray(f?.steps?.team?.members) ? f.steps.team.members.filter(m => m && GLYPH[m.role]) : []);
  function avatar(m) {
    const a = el('span', 'wb-av r-' + m.role + ' st-' + (m.state || 'todo'), GLYPH[m.role]);
    a.title = m.name + (m.who ? '（' + m.who + '）' : '') + (m.task || m.doing ? '：' + [m.task, m.doing].filter(Boolean).join(' · ') : '');
    return a;
  }
  // The member on a step's lane: the step names what the member works on (「做模块 2「导出 Excel」」 ↔ 导出 Excel, 「试「加长预测视野」」).
  function memberOf(f, st) {
    if (!st?.lane) return null;
    return teamOf(f).find(m => m.role !== 'coordinator' && m.task && m.task !== '待命' && m.task !== '空闲槽位'
      && String(st.name || '').includes(String(m.task).replace(/…$/, ''))) || null;
  }
  const mapHasBand = f => (f?.steps?.steps || []).some(s => s && s.lane);
  // every swarm of a floor: one per request sent with /swarm (several 实验方向 → several swarms, each with its own 协调者)
  const swarmsOf = f => (Array.isArray(f?.steps?.teams) && f.steps.teams.length ? f.steps.teams
    : teamOf(f).length ? [{ request: '', title: '', current: true, team: f.steps.team }] : []);
  // The board keeps itself under 'side.board.<folder>' (it was the side panel's first); the pins, their places and the folds of the two
  // older boards ('board.<folder>', 'map2.board.<folder>') come along the first time.
  function sideStore(real) {
    return {
      getItem: k => {
        const own = real.getItem('side.' + k);
        if (own) return own;
        try {
          const full = JSON.parse(real.getItem(k) || '{}'), map = JSON.parse(real.getItem('map2.' + k) || '{}');
          if (!full.pins && !map.fold) return null;
          return JSON.stringify({ pins: full.pins || [], at: full.at || {}, fold: map.fold || {}, focus: map.focus || null });
        } catch { return null; }
      },
      setItem: (k, v) => real.setItem('side.' + k, v),
    };
  }
  function mount(host, { store = (typeof localStorage !== 'undefined' ? localStorage : null), onOpen = () => {}, onZoom = () => {}, onCommand = null, onRequest = null, onSwarm = null, look = 'web' } = {}) {
    // look: how the board is drawn, 'tower' (剖面, board-section.js) or 'web' (蛛网, webLayout above)
    const WEBMAP = ':is(.wb-map.is-web, .wb-map.is-tower)';
    if (store) store = sideStore(store);
    let folder = null, board = { pins: [], at: {}, view: null }, live = { floors: [] };
    let view = { x: 40, y: 40, s: 1 };
    let dragging = false, stale = false;   // a redraw while a card is held would drop it: wait for the hand to let go
    const root = el('div', 'wb');
    root.setAttribute('aria-label', '白板：钉上来的卡片可以自由拖动');
    const canvas = el('div', 'wb-canvas');
    root.append(canvas);
    host.append(root);

    // the view: where the board sits under the window and how large; kept with the board
    function paint() {
      canvas.style.transform = 'translate(' + Math.round(view.x) + 'px,' + Math.round(view.y) + 'px) scale(' + view.s + ')';
      root.style.backgroundSize = (18 * view.s) + 'px ' + (18 * view.s) + 'px';
      root.style.backgroundPosition = Math.round(view.x) + 'px ' + Math.round(view.y) + 'px';
      onZoom(view.s);
      zoomLook();
    }
    let handSeq = 0;
    // 远近两种看法（2026-12-18 用户在四个蛛网升级里都选了，先做这个）: on the web, under 0.62 the board is read from afar, the way a map
    // app does it: the project, the floors and the swarm knots keep their size on screen (scaled back up by --inv) and every step
    // shrinks to a dot in its colour; zooming in brings the cards back. The switch fades (board-float.css), the size follows the wheel.
    const FAR = 0.62;
    function zoomLook() {
      root.style.setProperty('--inv', Math.max(1, Math.min(2.6, FAR / view.s)).toFixed(3));
      const lv = view.s < (look === 'tower' ? 0.5 : FAR) ? 'far' : 'near';
      if (root.dataset.zoom !== lv) root.dataset.zoom = lv;
    }
    // 聚焦一层（同一次）: the pointer on a floor, its knot or one of its steps lights that floor's whole slice and the rest of the web steps
    // back (fainter, a little out of focus); a click on the empty part of a slice flies the view in on it and keeps it lit, until the
    // chip's 回到全部, Esc, or a click on the middle or outside the web flies back out.
    let hotFl = null, hotTimer = 0, lockFl = null, flying = 0;
    function lightFloor() {
      const map = canvas.querySelector(WEBMAP);
      if (!map) return;
      const on = hotFl || lockFl;
      map.classList.toggle('floor-hot', Boolean(on));
      for (const x of map.querySelectorAll('[data-fl]')) x.classList.toggle('is-hot-floor', Boolean(on) && x.dataset.fl.split(' ').includes(on));
    }
    function hoverFloor(id) {
      clearTimeout(hotTimer);
      if (id === hotFl) return;
      hotTimer = setTimeout(() => { hotFl = id; lightFloor(); }, id ? 90 : 240);
    }
    // the view glides to where it should be: an ease-out the length of a slow move, the scale geometric so the zoom feels even
    function flyTo(target) {
      cancelAnimationFrame(flying);
      const M = window.Motion;
      if (!M || M.calm()) { view = target; paint(); keepView(); return; }
      const from = { ...view }, t0 = performance.now(), dur = M.ms('slow') * 1.6;
      const step = now => {
        const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 4);
        const sc = from.s * Math.pow(target.s / from.s, e);
        view = { x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e, s: sc };
        paint();
        if (k < 1) flying = requestAnimationFrame(step); else { flying = 0; keepView(); }
      };
      flying = requestAnimationFrame(step);
    }
    function boxTarget(x0, y0, x1, y1, most = 1.1, least = ZMIN) {
      const r = root.getBoundingClientRect(), pad = look === 'tower' ? 14 : 48;
      const k = zoomOf(Math.max(least, Math.min(most, (r.width - pad * 2) / Math.max(1, x1 - x0), (r.height - pad * 2) / Math.max(1, y1 - y0))));
      return { x: (r.width - (x1 - x0) * k) / 2 - x0 * k, y: (r.height - (y1 - y0) * k) / 2 - y0 * k, s: k };
    }
    function sliceBox(id) {
      const map = canvas.querySelector(WEBMAP);
      if (!map) return null;
      let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
      for (const x of map.querySelectorAll('.wb-node[data-fl], .wb-hub[data-fl]')) {
        if (!x.dataset.fl.split(' ').includes(id)) continue;
        const l = map.offsetLeft + x.offsetLeft, t = map.offsetTop + x.offsetTop - x.offsetHeight / 2;
        x0 = Math.min(x0, l); y0 = Math.min(y0, t); x1 = Math.max(x1, l + x.offsetWidth); y1 = Math.max(y1, t + x.offsetHeight);
      }
      return x0 < Infinity ? [x0 - 24, y0 - 24, x1 + 24, y1 + 24] : null;
    }
    function lockFloor(id) {
      lockFl = id || null;
      root.focus({ preventScroll: true });   // so Esc reaches the board (a press on the empty board does not focus it)
      lightFloor();
      paintFocus();
      if (lockFl) { const b = sliceBox(lockFl); if (b) flyTo(boxTarget(...b, 1.1, 0.5)); }
      else { const map = canvas.querySelector(WEBMAP); if (map) flyTo(boxTarget(map.offsetLeft, map.offsetTop, map.offsetLeft + map.offsetWidth, map.offsetTop + map.offsetHeight, 1.1)); }
    }
    // which floor's slice a point of the window is in (null: the middle, or outside the web)
    function sliceAt(cx, cy) {
      const map = canvas.querySelector(WEBMAP), lay = map?._layout;
      const r = root.getBoundingClientRect();
      if (lay && lay.tower) {   // 剖面: the storey the pointer is in (null: outside the tower)
        const x = (cx - r.left - view.x) / view.s - map.offsetLeft, y = (cy - r.top - view.y) / view.s - map.offsetTop;
        return lay.storeys.find(f => !f.shell && x >= f.x && x <= f.x + f.w && y >= f.y && y <= f.y + f.h)?.id || null;
      }
      if (!lay || !lay.slices) return undefined;
      const px = (cx - r.left - view.x) / view.s - map.offsetLeft - lay.center[0], py = (cy - r.top - view.y) / view.s - map.offsetTop - lay.center[1];
      const rr = Math.hypot(px / WEB.rx, py / WEB.ry);
      if (rr < lay.rIn || rr > lay.rOut) return null;
      let a = Math.atan2(py / WEB.ry, px / WEB.rx);
      const first = lay.slices[0].a0;
      while (a < first) a += 2 * Math.PI;
      while (a >= first + 2 * Math.PI) a -= 2 * Math.PI;
      const hit = lay.slices.find(x => a >= x.a0 && a < x.a1);
      return hit ? hit.id : null;
    }
    // (2026-12-17) no 概览 / 标准 / 细节 buttons on the board any more: the wheel and the +/− buttons already move between those levels
    // (semantic zoom above), so they were a second set of zoom buttons.
    let keepTimer = null;
    function keepView() { clearTimeout(keepTimer); keepTimer = setTimeout(() => { board = { ...board, view }; save(store, folder, board); }, 250); }
    function zoomAt(next, cx, cy) {   // zoom around a point of the window (the pointer, or the middle)
      const r = root.getBoundingClientRect();
      const px = (cx ?? r.left + r.width / 2) - r.left, py = (cy ?? r.top + r.height / 2) - r.top;
      const s = zoomOf(next), k = s / view.s;
      view = { x: px - (px - view.x) * k, y: py - (py - view.y) * k, s };
      paint(); keepView();
    }
    function fit() {
      if (look === 'tower' && root.clientHeight && aspectOf() !== drawnAspect) render();   // the tower takes the window's own proportions
      const cards = [...canvas.querySelectorAll('.wb-card, .wb-map')];
      if (!cards.length) { view = { x: 40, y: 40, s: 1 }; paint(); keepView(); return; }
      let x0 = Infinity, y0 = Infinity, x1 = 0, y1 = 0;
      for (const c of cards) { x0 = Math.min(x0, c.offsetLeft); y0 = Math.min(y0, c.offsetTop); x1 = Math.max(x1, c.offsetLeft + c.offsetWidth); y1 = Math.max(y1, c.offsetTop + c.offsetHeight); }
      view = boxTarget(x0, y0, x1, y1);
      view.fit = true;   // still 全部看见: a new size of the window, or a floor more, fits again; a pan or a zoom of your own ends it
      paint(); keepView();
    }
    root.addEventListener('wheel', e => {
      e.preventDefault();
      // 滚轮缩放（2026-12-15 用户）：主区和铺满的白板一样，滚轮围着指针放大缩小；横向滑动是平移
      if (e.ctrlKey || e.metaKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) zoomAt(view.s * Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.0015)), e.clientX, e.clientY);
      else { view = { s: view.s, y: view.y, x: view.x - e.deltaX }; paint(); keepView(); }
    }, { passive: false });
    root.addEventListener('pointerdown', e => {   // drag the empty space: the whole board moves
      if (e.button !== 0 || e.isPrimary === false || e.target.closest('.wb-card')) return;
      e.preventDefault();
      let start = { x: e.clientX, y: e.clientY, vx: view.x, vy: view.y };
      root.setPointerCapture?.(e.pointerId);
      root.classList.add('is-panning');
      cancelAnimationFrame(flying);
      let moved = false;
      const move = ev => {
        if (pinch) { start = null; moved = true; return; }   // two fingers: the pinch below has the board; one finger left goes on from where it is
        if (!start) start = { x: ev.clientX, y: ev.clientY, vx: view.x, vy: view.y };
        if (Math.abs(ev.clientX - start.x) + Math.abs(ev.clientY - start.y) > 4) moved = true;
        view = { s: view.s, x: start.vx + ev.clientX - start.x, y: start.vy + ev.clientY - start.y }; paint();
      };
      const up = ev => {
        if (!moved && ev.type === 'pointerup') {   // a click on the empty part of a slice: in on that floor; on the middle or outside: back out
          const id = sliceAt(ev.clientX, ev.clientY);
          if (id !== undefined && (id || lockFl)) lockFloor(id && id !== lockFl ? id : null);
        }
        root.classList.remove('is-panning'); root.removeEventListener('pointermove', move); root.removeEventListener('pointerup', up); root.removeEventListener('pointercancel', up); keepView(); };
      root.addEventListener('pointermove', move); root.addEventListener('pointerup', up); root.addEventListener('pointercancel', up);
    });
    // 两指捏合缩放（2026-12-18 手机白板）：围着两指中间放大缩小，和滚轮一样
    let pinch = null;
    const mid = t => ({ x: (t[0].clientX + t[1].clientX) / 2, y: (t[0].clientY + t[1].clientY) / 2, d: Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY) || 1 });
    root.addEventListener('touchstart', e => { if (e.touches.length === 2) pinch = { ...mid(e.touches), s: view.s }; }, { passive: true });
    root.addEventListener('touchmove', e => {
      if (!pinch || e.touches.length !== 2) return;
      e.preventDefault();
      const m = mid(e.touches);
      zoomAt(pinch.s * m.d / pinch.d, m.x, m.y);
    }, { passive: false });
    const unpinch = e => { if (e.touches.length < 2) pinch = null; };
    root.addEventListener('touchend', unpinch, { passive: true });
    root.addEventListener('touchcancel', unpinch, { passive: true });
    root.tabIndex = -1;
    root.addEventListener('keydown', e => {
      if (e.target.closest('.wb-card') && e.key.startsWith('Arrow')) return;
      if (e.key === '+' || e.key === '=') { zoomAt(view.s * 1.2); e.preventDefault(); }
      else if (e.key === '-' || e.key === '_') { zoomAt(view.s / 1.2); e.preventDefault(); }
      else if (e.key === '0') { zoomAt(1); e.preventDefault(); }
    });

    // ---- 导图 ---------------------------------------------------------------------------------------------------------------------
    let opened = null;   // the node whose 详情 is open (its id), kept across redraws
    const detail = el('aside', 'wb-detail');
    detail.hidden = true;
    detail.setAttribute('role', 'dialog');
    detail.setAttribute('aria-label', '详情');
    detail.addEventListener('pointerdown', e => e.stopPropagation());   // a press inside the 详情 is not a pan of the board (its buttons keep their click)
    detail.addEventListener('wheel', e => e.stopPropagation());   // and its own scroll is not a zoom
    root.append(detail);
    let drawnAspect = 0;
    const aspectOf = () => (root.clientHeight > 80 ? Math.round(((root.clientWidth - 28) / (root.clientHeight - 28)) * 100) / 100 : 0);
    if (typeof ResizeObserver === 'function') new ResizeObserver(() => {
      const w = root.clientWidth;
      if (look === 'tower' && w > 0 && aspectOf() !== drawnAspect && canvas.childElementCount) { render(); if (view.fit || !board.view) fit(); }
      else if (w > 0 && !board.view && !fitted && canvas.childElementCount) { fitted = true; fit(); }
    }).observe(root);
    function mindMap() {
      const lay = look === 'tower' && window.BoardSection ? window.BoardSection.layout(live.floors, live.root || {}, { focus: board.focus || null, fold: board.fold || {}, aspect: (drawnAspect = aspectOf()) })
        : webLayout(live.floors, live.root || {}, { focus: board.focus || null, fold: board.fold || {} });
      if (!lay) return null;
      const box = el('div', 'wb-map ' + (lay.tower ? 'is-tower' : 'is-web'));
      box.style.left = MAP_PAD + 'px'; box.style.top = MAP_PAD + 'px';
      box.style.width = lay.width + 'px'; box.style.height = lay.height + 'px';
      const NS = 'http://www.w3.org/2000/svg';
      const svg = document.createElementNS(NS, 'svg');
      svg.setAttribute('class', 'wb-map-lines');
      svg.setAttribute('width', String(lay.width)); svg.setAttribute('height', String(lay.height));
      svg.setAttribute('aria-hidden', 'true');
      const beads = [];
      if (lay.tower) box.append(window.BoardSection.frame(lay));
      for (const e of lay.edges) {
        const path = document.createElementNS(NS, 'path');
        path.setAttribute('d', e.d);
        if (e.to) path.dataset.to = e.to;
        if (e.fl) path.dataset.fl = e.fl;
        path.setAttribute('class', 'wb-edge ' + e.state + (e.thin ? ' thin' : '') + (e.trunk ? ' trunk' : '') + (e.swarm ? ' swarm' : '') + (e.live ? ' live' : '') + (e.best ? ' best' : '') + (e.rail ? ' rail' : '') + (e.back ? ' back' : '') + (e.hand ? ' hand' : '') + (e.zone ? ' zone z' + (e.depth || 0) : '') + (e.twig ? ' twig' : ''));
        let hit = null;
        if (e.hand) {   // 递单: a dotted route under it, a comet of light that draws itself on top and a bead carried along; its length counted as 1 so the CSS can draw it
          const track = path.cloneNode();
          track.setAttribute('class', 'wb-edge hand-track ' + e.state);
          svg.append(track);
          hit = path.cloneNode();   // a wide invisible stroke to hover: the thin line alone is too hard to find
          hit.setAttribute('class', 'wb-hand-hit');
          path.setAttribute('pathLength', '1');
          path.style.setProperty('--d', String(e.delay || 0));
          if (Array.isArray(e.ends)) {   // the comet: clear at the asking floor, full colour where it lands
            const g = document.createElementNS(NS, 'linearGradient'), gid = 'wbh-' + (++handSeq);
            g.setAttribute('id', gid); g.setAttribute('gradientUnits', 'userSpaceOnUse');
            g.setAttribute('class', 'wb-hand-grad ' + e.state);
            g.setAttribute('x1', String(e.ends[0])); g.setAttribute('y1', String(e.ends[1])); g.setAttribute('x2', String(e.ends[2])); g.setAttribute('y2', String(e.ends[3]));
            for (const [o, a] of [[0, 0], [0.5, 0.7], [1, 1]]) { const st = document.createElementNS(NS, 'stop'); st.setAttribute('offset', String(o)); st.style.setProperty('--a', String(a)); g.append(st); }
            svg.append(g);
            path.style.stroke = 'url(#' + gid + ')';
            const bead = el('span', 'wb-hand-bead ' + e.state + (e.back ? ' back' : ''));   // the message itself, carried from one floor to the other
            bead.style.offsetPath = "path('" + e.d + "')";
            bead.style.setProperty('--d', String(e.delay || 0));
            if (e.fl) bead.dataset.fl = e.fl;
            if (e.n > 1) bead.textContent = String(e.n);
            beads.push(bead);
          }
          if (e.talk) handHover(hit, e.talk, path);
          for (const end of [0, 1]) {   // the asking floor's end and the receiving end: a small dot each, the receiving one lands when the thread arrives
            if (!Array.isArray(e.ends)) break;
            const c = document.createElementNS(NS, 'circle');
            c.setAttribute('cx', String(e.ends[end * 2])); c.setAttribute('cy', String(e.ends[end * 2 + 1])); c.setAttribute('r', end ? '4.5' : '3.5');
            c.setAttribute('class', 'wb-hand-end ' + (end ? 'to ' : 'from ') + e.state + (e.back ? ' back' : ''));
            c.style.setProperty('--d', String(e.delay || 0));
            svg.append(c);
          }
        }
        svg.append(path);
        if (hit) svg.append(hit);
      }
      for (const band of lay.bands || []) {   // behind the lines and the nodes
        if (band.hub) continue;   // 蛛网里蜂群的结：画在线上面，见 swarmHub
        const z = el('div', 'wb-band' + (band.live ? ' live' : '') + (band.hall ? ' is-hall' : '') + (band.done && !band.live ? ' done' : ''));
        if (band.hall) { z.dataset.fl = band.floor.id; z.style.setProperty('--up', String(band.up)); }
        z.dataset.floor = 'f:' + band.floor.id;
        z.style.left = band.x + 'px'; z.style.top = band.y + 'px'; z.style.width = band.w + 'px'; z.style.height = band.h + 'px';
        const [on, cap] = band.run || [0, 0];
        z.append(el('span', 'wb-band-tag', (band.mark ? band.mark + ' ' : '') + (band.title ? '「' + band.title + '」' : '') + bandTag(band)));
        // 蜂群分工（swarm-team.js）：框右上角一排小头像，协调者在前（听本层的），再是执行者、检查者
        const crewOf = band.other ? [] : teamOf(band.floor);
        if (crewOf.length) {
          const crew = el('span', 'wb-band-roles');
          for (const m of crewOf.slice(0, 8)) crew.append(avatar(m));
          z.append(crew);
        } else if (Array.isArray(band.roles) && band.roles.length) {
          const crew = el('span', 'wb-band-roles');
          for (const r of band.roles.slice(0, 6)) { const a = el('span', 'wb-band-role', String(r.name || r.role || '?').slice(0, 1)); a.title = [r.role, r.name].filter(Boolean).join(' · '); crew.append(a); }
          z.append(crew);
        }
        z.title = '这 ' + band.lanes + ' 项由蜂群分路去做' + (cap ? '，最多 ' + cap + ' 路同时' : '') + '；亮着的是正在跑的那几路';
        box.append(z);
      }
      box.append(svg, ...beads);
      box.style.setProperty('--cx', lay.center[0] + 'px'); box.style.setProperty('--cy', lay.center[1] + 'px');
      box.addEventListener('pointerover', e => { if (!e.target.closest('.wb-hand-hit')) hoverFloor(e.target.closest('.wb-node[data-fl], .wb-hub[data-fl]')?.dataset.fl || null); });
      box.addEventListener('pointerleave', () => hoverFloor(null));
      for (const band of lay.bands || []) if (band.hub) box.append(swarmHub(band));
      for (const n of lay.nodes) box.append(mapNode(n));
      box._layout = lay;
      return box;
    }
    // 递单线悬停（2026-12-18 用户：「鼠标移上去要显示层与层之间在交流什么信息」）：一张玻璃小卡跟着鼠标，
    // 上面是 问的那层 → 办的那层，下面一单一行：什么单（数据 / 文献 / 实验 / 核对）、说了什么、为什么、办到哪了；这条线停下来亮着，别的线淡下去
    const HAND_KIND = { data: '要数据', literature: '查文献', experiment: '跑实验', check: '核对', ask: '问一句' };
    const HAND_STATE = { asked: '刚递过去', accepted: '接了', running: '在办', done: '答了', none: '记录里没有', failed: '没答上' };
    let handTip = null;
    function handHover(hit, talk, line) {
      const show = ev => {
        if (!handTip) { handTip = el('div', 'wb-hand-tip'); handTip.setAttribute('role', 'tooltip'); root.append(handTip); }
        handTip.replaceChildren();
        const head = el('div', 'wb-hand-tip-head');
        head.append(el('b', null, talk.from), el('i', 'wb-hand-tip-arrow'), el('b', null, talk.to));
        handTip.append(head);
        for (const t of talk.items.slice(0, 4)) {
          const row = el('div', 'wb-hand-tip-row' + (t.needsUser ? ' wait' : t.status === 'running' ? ' run' : ''));
          const top = el('div', 'wb-hand-tip-top');
          top.append(el('span', 'wb-hand-tip-kind', HAND_KIND[t.kind] || '递单'), el('span', 'wb-hand-tip-state', t.needsUser ? '等你点头' : (t.kind === 'ask' && t.status === 'running' ? '在翻记录' : HAND_STATE[t.status]) || ''));
          row.append(top, el('div', 'wb-hand-tip-text', t.text));
          if (t.why) row.append(el('div', 'wb-hand-tip-why', t.why));
          if (t.answer) row.append(el('div', 'wb-hand-tip-answer', t.answer));
          handTip.append(row);
        }
        if (talk.items.length > 4) handTip.append(el('div', 'wb-hand-tip-more', '还有 ' + (talk.items.length - 4) + ' 单'));
        handTip.classList.add('on');
        line.closest('.wb-map')?.classList.add('hand-hot');
        line.classList.add('is-hot');
        move(ev);
      };
      const move = ev => {
        if (!handTip) return;
        const r = root.getBoundingClientRect(), w = handTip.offsetWidth, h = handTip.offsetHeight;
        let x = ev.clientX - r.left + 16, y = ev.clientY - r.top + 16;
        if (x + w > r.width - 8) x = ev.clientX - r.left - w - 16;
        if (y + h > r.height - 8) y = ev.clientY - r.top - h - 16;
        handTip.style.left = Math.max(8, x) + 'px'; handTip.style.top = Math.max(8, y) + 'px';
      };
      const hide = () => {
        handTip?.classList.remove('on');
        line.closest('.wb-map')?.classList.remove('hand-hot');
        line.classList.remove('is-hot');
      };
      hit.addEventListener('pointerenter', show);
      hit.addEventListener('pointermove', move);
      hit.addEventListener('pointerleave', hide);
    }
    // 蛛网里一个蜂群的结：⬢ + 一路一颗珠（亮着的在跑）+ 「2 / 3」，下面一排分工头像；点它打开这一层的步骤树
    function swarmHub(band) {
      const [on, cap] = band.run || [0, 0];
      const lanes = Array.isArray(band.laneSteps) ? band.laneSteps : band.floor.steps.steps.filter(s => s.lane > 0);
      const running = band.live ? (cap ? on : lanes.filter(s => s.state === 'doing').length) : 0;
      const z = el('button', 'wb-hub' + (band.live && running ? ' live' : '') + (band.done && !band.live ? ' done' : ''));
      z.type = 'button';
      z.dataset.floor = 'f:' + band.floor.id;
      z.dataset.fl = band.floor.id;
      z.style.left = band.x + 'px'; z.style.top = band.y + 'px'; z.style.width = band.w + 'px';
      const top = el('span', 'wb-hub-top');
      const pips = el('span', 'wb-hub-pips');
      const n = Math.min(Math.max(cap, lanes.length), 8);
      for (let i = 0; i < n; i++) {
        const st = lanes[i];
        pips.append(el('i', band.live ? (i < running ? 'on' : st && st.state === 'done' ? 'ok' : '') : st && st.state === 'done' ? 'ok' : ''));
      }
      top.append(el('span', 'wb-hub-glyph', band.mark || '⬢'), pips, el('b', 'wb-hub-num', band.done && !band.live ? '✓' : band.live ? running + '/' + (cap || lanes.length) : String(lanes.length)));
      z.append(top);
      const crew = teamOf(band.floor);
      if (crew.length) { const row = el('span', 'wb-hub-crew'); for (const m of crew.slice(0, 7)) row.append(avatar(m)); z.append(row); }
      z.title = (band.title ? '「' + band.title + '」' : '') + bandTag(band);
      z.setAttribute('aria-label', bandTag(band));
      z.addEventListener('pointerdown', ev => ev.stopPropagation());   // a click on the knot is not a pan of the board
      z.addEventListener('click', ev => { ev.stopPropagation(); const node = host.querySelector('.wb-node[data-node="f:' + band.floor.id + '"]'); node?.click(); });
      return z;
    }
    // 决定账本：这一层你拍过的板，一个一颗小菱形，最早的在左。实心 = 照推荐，空心橙边 = 没照推荐，铅笔 = 你自己的主意；悬停看问了什么、你选了哪个
    function decisionDots(list) {
      const all = (Array.isArray(list) ? list : []).filter(d => d && Array.isArray(d.options));
      if (!all.length) return null;
      const row = el('span', 'wb-picks');
      for (const d of all.slice(0, 10).reverse()) {
        const own = d.chosen < 0 && d.own, kind = own ? 'own' : d.chosen === d.rec ? 'rec' : 'off';
        const i = el('i', 'wb-pick ' + kind);
        i.style.setProperty('--k', String(row.childElementCount));
        i.title = (d.q ? d.q + '：' : '') + (own ? d.own + '（你的主意）' : (d.options[d.chosen] || '') + (kind === 'rec' ? '（照推荐）' : '（推荐的是' + (d.options[d.rec] || '—') + '）'))
          // 实例澄清: the example it was about, what was settled, and where it differs from an earlier decision that was kept
          + (d.example ? ['', '例子：' + d.example.given, d.example.result && '结果：' + d.example.result, '适用条件：' + d.example.when, d.said && '你说：' + d.said, d.rule && '定下：' + d.rule,
            d.against?.length && !d.rule && '原来的决定没有改'].filter((x, n) => x || !n).join('\n') : '');
        row.append(i);
      }
      if (all.length > 10) row.append(el('span', 'wb-picks-more', '+' + (all.length - 10)));
      row.setAttribute('aria-label', '拍过 ' + all.length + ' 次板，照推荐 ' + all.filter(d => d.chosen === d.rec).length + ' 次');
      return row;
    }
    function mapNode(n) {
      const b = el('button', 'wb-node k-' + n.kind + ' ' + n.state + (n.floor ? ' t-' + (n.floor.template || 'build') : '') + (opened === n.id ? ' is-open' : '') + (n.swarm ? ' is-swarm' : '') + (n.swarm && n.floor.steps.swarmLive ? ' live' : '') + (n.kind === 'leaf' && n.step.line ? ' is-line' : ''));
      if (n.kind === 'leaf' && n.step.line) b.dataset.title = n.step.name;
      b.type = 'button';
      b.dataset.node = n.id;
      if (n.key) b.dataset.key = n.key;
      if (n.floor) b.dataset.fl = n.floor.id;
      b.style.left = n.x + 'px'; b.style.top = n.y + 'px'; b.style.width = n.w + 'px';
      if (n.room || look === 'tower') { if (n.h) b.style.height = n.h + 'px'; b.style.setProperty('--up', String(n.up || 0)); }
      // 最好的那一路（或那一支）是金色的，剖面和蛛网都是
      const best = Boolean(n.best || (n.kind === 'leaf' && n.step.virtual && n.step.best));
      if (best) b.classList.add('is-best');
      if (n.room && n.kind !== 'root') window.BoardSection.room(b, n, { avatar, member: n.kind === 'leaf' ? memberOf(n.floor, n.step) : null, fold, beads: treeBeads });
      else if (n.kind === 'root') {
        const all = (live.floors || []).flatMap(window.BoardFeed.allSteps);
        b.append(el('span', 'wb-node-name', (live.root && live.root.name) || '这个项目'), el('span', 'wb-node-sub', all.filter(s => s.state === 'done').length + ' / ' + all.length + ' 步做完'));
        const spent = window.StepFlow?.costRing?.(window.BoardFeed.sumCost((live.floors || []).map(f => window.BoardFeed.asSteps(f).steps?.cost)), { size: 'small' });   // 整个项目的花费
        if (spent) b.append(spent);
        const asked = decisionDots(live.root && live.root.decisions);   // 聊天里答过的请你定夺（开工、合并、公开…）
        if (asked) b.append(asked);
        if (n.topped && window.Seal) b.append(window.Seal.make('cheng', { pressed: true }));   // 落成: every floor done, the seal goes on
      } else if (n.kind === 'floor') {
        b.append(el('span', 'wb-node-name', n.floor.name), el('span', 'wb-node-sub', (n.floor.steps.title ? n.floor.steps.title + ' · ' : '') + n.done + ' / ' + n.total));
        if (window.StepFlow) { b.classList.add('has-flow'); b.title = '步骤树'; }
        const ring = window.StepFlow?.costRing?.(n.floor.steps.cost, { size: 'small' });   // 这一层花了多少：一家 AI 一段
        if (ring) b.append(ring);
        const picks = decisionDots(n.floor.steps.decisions);
        if (picks) b.append(picks);
        if (n.floor.steps.swarmShort) b.append(el('span', 'wb-node-swarm' + (n.floor.steps.swarmLive ? ' live' : ''), n.floor.steps.swarmShort));
        if (swarmsOf(n.floor).length > 1) b.append(el('span', 'wb-node-swarm', '共 ' + swarmsOf(n.floor).length + ' 个蜂群，各有协调者'));
        if (n.floor.steps.swarmShort && !mapHasBand(n.floor)) {   // no 蜂群框 to carry the avatars: they go on the floor
          const crew = teamOf(n.floor);
          if (crew.length) { const row = el('span', 'wb-node-team'); for (const m of crew.slice(0, 8)) row.append(avatar(m)); b.append(row); }
        }
      } else if (n.kind === 'sub') {
        const x = n.node;
        b.classList.add('d-' + n.depth);
        if (n.kids) b.append(fold(n.foldKey, n.open, n.kids));
        b.classList.add('is-twig');
        if (n.kids && !n.open) b.append(treeBeads(n.node.children, n.foldKey));
        else b.append(el('span', 'wb-node-dot'));
        b.append(el('span', 'wb-node-name', x.label));
        const sub = [x.who, x.detail].filter(Boolean).join(' · ');
        if (sub) b.append(el('span', 'wb-sub-detail', sub));
        if (n.best) b.append(el('span', 'wb-best', x.chosen ? '采用' : '最好'));
      } else {
        const st = n.step;
        const m = memberOf(n.floor, st);
        b.append(m ? avatar(m) : el('span', 'wb-node-dot'), el('span', 'wb-node-name', st.name));
        if (n.lane) {
          b.classList.add('is-lane');
          const live = n.state === 'doing' && n.floor.steps.swarmLive;
          if (live || n.state === 'done') b.append(el('span', 'wb-lane' + (live ? ' live' : ''), live ? '⬢ 并行中' : '✓'));
          if (n.laneTag) b.append(el('span', 'wb-lane-no' + (live ? ' live' : ''), n.laneTag));   // 蛛网：第几路（几个蜂群时 ①② 打头），一个靛蓝小角标
        }
        const isActive = LIVE.has(st.state), lv = isActive ? liveOf(st) : null;
        const liveStep = liveSubtitle(st), liveBasis = liveBasisOf(st);
        const whoText = st.run && window.StepFlow ? '' : (lv?.who || st.who);
        const sub = [whoText, liveStep || st.words].filter(Boolean).join(' · ');
        // who runs it, with which model and how hard it thinks (step-flow.js), instead of only the AI's name
        if (st.run && window.StepFlow) { const r = el('span', 'wb-node-run'); r.append(...window.StepFlow.stepBadges(st, 'web|' + (n.floor?.id || '') + '|' + (st.part || st.name), { small: true })); b.append(r); }
        if (sub) b.append(el('span', 'wb-node-sub', sub));
        if (liveBasis) b.append(el('span', 'wb-node-basis', liveBasis));
        if (isActive && (liveStep || lv?.action || liveBasis)) {
          b.title = [st.name, liveStep, lv?.action && lv.action !== liveStep ? lv.action : '', liveBasis].filter(Boolean).join('\n');
        }
        if (n.treeKids) {   // 蛛网：拆得更细的一步，收着时一串小珠（一节一颗，最好的金色），点珠或箭头往外长出下一圈
          const row = el('span', 'wb-twig-row');
          row.append(fold(n.foldKey, n.treeOpen, n.treeKids.length));
          if (!n.treeOpen) row.append(treeBeads(n.treeKids, n.foldKey));
          else row.append(el('span', 'wb-twig-n', n.treeKids.length + ' 支'));
          b.append(row);
        }
        if (st.tag) {
          const tags = el('span', 'wb-node-tags');
          tags.append(el('span', 'wb-node-tag', st.tag));
          b.append(tags);
        }
      }
      b.setAttribute('aria-label', b.textContent + (n.kind === 'leaf' || n.kind === 'sub' ? '，' + STATE[n.state] : '') + (best && !b.querySelector('.wb-best') ? '，最好的一路' : '') + (n.kind === 'shell' ? '' : n.kind === 'line' ? '，' + (n.open ? '点一下收起' : '点开看每一步') : n.kind === 'lines' ? '' : '，点开看详情'));
      b.setAttribute('aria-expanded', String(n.kind === 'line' ? n.open : opened === n.id));
      if (n.kind === 'shell') b.disabled = true;
      else {
        b.addEventListener('pointerdown', e => e.stopPropagation());   // a click on a node is not a pan of the board
        b.addEventListener('click', e => {
          e.stopPropagation();
          const chev = e.target.closest('.wb-fold, .wb-tree-beads');
          if (chev) { setFold(chev.dataset.key, chev.getAttribute('aria-expanded') !== 'true'); return; }
          if (n.kind === 'line') { setFold(n.foldKey, !n.open); return; }
          if (n.kind === 'lines') { setFold(n.foldKey, !n.more.spread); return; }
          toggle(n, b);
        });
      }
      return b;
    }
    // the chevron of a branch: ▸ folded, ▾ open (a span, the node itself is the button)
    // the split a node folds away: one bead a part, in its state's colour, the best one gold; a click opens it (the same as the chevron)
    function treeBeads(list, key) {
      const row = el('span', 'wb-tree-beads');
      row.dataset.key = key;
      row.setAttribute('role', 'button');
      row.setAttribute('aria-expanded', 'false');
      const kids = (Array.isArray(list) ? list : []).filter(Boolean);
      for (const [i, c] of kids.slice(0, 12).entries()) { const d = el('i', (STATE[c.state] ? c.state : 'todo') + (c.best ? ' best' : '')); d.style.setProperty('--i', String(i)); row.append(d); }
      row.title = kids.map(c => c.label + '：' + (STATE[c.state] || '')).join('\n');
      return row;
    }
    function fold(key, open, count) {
      const c = el('span', 'wb-fold' + (open ? ' is-open' : ''));
      c.dataset.key = key;
      c.setAttribute('role', 'button');
      c.setAttribute('aria-expanded', String(Boolean(open)));
      c.title = open ? '收起' : '展开 ' + count + ' 项';
      return c;
    }
    function setFold(key, open) {
      if (!key) return;
      board = { ...board, fold: { ...(board.fold || {}), [key]: open } };
      save(store, folder, board);
      render();
    }
    // 聚焦：只看一层；Esc 或「回到全部」回来
    const focusChip = el('div', 'wb-focus');
    focusChip.hidden = true;
    root.append(focusChip);
    function setFocus(id) {
      board = { ...board, focus: id || null };
      save(store, folder, board);
      close();
      render();
      requestAnimationFrame(() => root.isConnected && fit());
    }
    function paintFocus() {
      const locked = lockFl && (live.floors || []).find(x => x.id === lockFl);
      const f = locked || (board.focus && (live.floors || []).find(x => x.id === board.focus));
      focusChip.hidden = !f;
      if (!f) return;
      const back = el('button', 'wb-focus-back', '回到全部');
      back.type = 'button';
      back.addEventListener('click', () => (locked ? lockFloor(null) : setFocus(null)));
      back.addEventListener('pointerdown', e => e.stopPropagation());
      focusChip.replaceChildren(el('span', null, '只看「' + f.name + '」'), back);
    }
    root.addEventListener('keydown', e => {
      if (e.key === 'Escape' && detail.hidden && lockFl) { lockFloor(null); e.stopPropagation(); return; }
      if (e.key === 'Escape' && detail.hidden && board.focus) { setFocus(null); e.stopPropagation(); }
    });
    function toggle(n, b) {
      // a floor opens its 步骤树 (step-flow.js): every step as a card, who did it with which model and effort, what came of it, what is next
      // (2026-12-17 用户：「总图和蛛网图是不是重复了」「合吧」「展开的过程要自然，类似于苹果的灵动岛展开一样的流畅」) the web is the
      // overview; a floor grows its step tree out of its own pill, in place, and shrinks back into it
      if (n.kind === 'floor') { close(); if (window.StepFlow) openFlow(n.floor.id, null, b); return; }
      if (n.kind === 'leaf' && n.step.line && window.StepFlow) { close(); openFlow(n.floor.id, null, b, n.step.line); return; }
      if (n.kind === 'root') { close(); return; }
      if (opened === n.id) { close(); return; }
      opened = n.id;
      for (const x of canvas.querySelectorAll('.wb-node.is-open')) { x.classList.remove('is-open'); x.setAttribute('aria-expanded', 'false'); }
      b.classList.add('is-open'); b.setAttribute('aria-expanded', 'true');
      showDetail(n, b);
    }
    // 步骤树（2026-12-17）：over the 白板, its own sheet, grown out of the floor's pill like the Dynamic Island (morph below).
    // On top a segmented control, one segment per floor; under it the floor's flow (StepFlow.render) with the clicked step's 详情.
    let flowLine = null, flowOf = null, flowStep = null, flowSheet = null, flowSeg = null;
    const flowFloors = () => (live.floors || []).filter(f => f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length)
      .map((f, i) => [f, i]).sort((a, b) => (a[0].level ?? a[1]) - (b[0].level ?? b[1]) || a[1] - b[1]).map(([f]) => f);   // in the order the work flows: 调研 → 研究 → 写作
    function openFlow(id, step = null, from = null, line = null) {
      const was = flowOf, opening = !flowSheet;
      if (id !== was || line) flowLine = line;
      flowOf = id; flowStep = step;
      paintFlow(opening ? 'open' : was === id ? false : 'switch', was);
      if (opening && flowSheet) morph(flowSheet, from || pillOf(id), true);
    }
    const pillOf = id => canvas.querySelector('.wb-node.k-floor[data-node="f:' + CSS.escape(String(id)) + '"]');
    // 灵动岛式展开：the sheet is clipped to the pill's own rounded box and opens out to the whole board on a spring (the clip
    // and a slight scale of the content), the words fading in just behind the shape; closing runs it back into the pill
    // of the floor on show, quicker, and the pill gives a small bounce as it takes the sheet back.
    function morph(sheet, pill, open, done = () => {}) {
      const M = window.Motion;
      const box = pill && pill.isConnected && pill.getBoundingClientRect(), frame = root.getBoundingClientRect();
      if (!M || M.calm() || !box || !box.width || !frame.width) { done(); return; }
      const t = Math.max(0, box.top - frame.top), l = Math.max(0, box.left - frame.left);
      const r = Math.max(0, frame.right - box.right), b = Math.max(0, frame.bottom - box.bottom);
      const corner = parseFloat(getComputedStyle(root).borderTopLeftRadius) || 14;
      const small = 'inset(' + t + 'px ' + r + 'px ' + b + 'px ' + l + 'px round ' + box.height / 2 + 'px)', big = 'inset(0px 0px 0px 0px round ' + corner + 'px)';
      const origin = (l + box.width / 2) + 'px ' + (t + box.height / 2) + 'px';
      sheet.classList.add('is-morph');
      const shape = sheet.animate(open ? [{ clipPath: small }, { clipPath: big }] : [{ clipPath: big }, { clipPath: small }],
        { duration: M.ms(open ? 'slow' : 'exit', open ? 1.7 : 1.3), easing: M.ease(open ? 'spring' : 'in'), fill: 'both' });
      const kids = [...sheet.children];
      for (const k of kids) {
        k.style.transformOrigin = origin;
        k.animate(open ? [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }] : [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(.94)' }],
          { duration: M.ms(open ? 'slow' : 'exit'), delay: open ? M.ms('fast', 0.5) : 0, easing: M.ease(open ? 'spring' : 'in'), fill: 'both' });
      }
      shape.finished.then(() => {
        sheet.style.animation = 'none';   // or the sheet's own rise would replay once the morph class goes
        sheet.classList.remove('is-morph');
        if (open) { shape.cancel(); for (const k of kids) k.getAnimations().forEach(a => a.cancel()); }
        else pill.animate([{ transform: 'translateY(-50%) scale(1.08)' }, { transform: 'translateY(-50%) scale(1)' }], { duration: M.ms('slow'), easing: M.ease('spring') });
        done();
      }, done);
    }
    function closeFlow() {
      const sheet = flowSheet, id = flowOf;
      flowOf = null; flowStep = null; flowSheet = null; flowSeg = null;
      if (!sheet) return;
      const pill = pillOf(id);
      if (pill && window.Motion && !window.Motion.calm()) morph(sheet, pill, false, () => sheet.remove());
      else if (window.Motion && !window.Motion.calm()) { sheet.classList.add('leaving'); setTimeout(() => sheet.remove(), window.Motion.ms('exit')); } else sheet.remove();
      root.focus({ preventScroll: true });
    }
    // the segmented control: one thumb that slides (clip-path, so its pill ends never stretch) under the segment picked
    function segmented(list) {
      const seg = el('div', 'sf-seg');
      seg.setAttribute('role', 'tablist');
      const thumb = el('span', 'sf-seg-thumb');
      thumb.setAttribute('aria-hidden', 'true');
      seg.append(thumb);
      for (const [id, word] of list.map(f => [f.id, f.name])) {
        const b = el('button', 'sf-seg-i' + (id === flowOf ? ' on' : ''), word);
        b.type = 'button';
        b.dataset.id = id;
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(id === flowOf));
        b.addEventListener('click', () => { if (id !== flowOf) openFlow(id); });
        seg.append(b);
      }
      return seg;
    }
    function placeThumb(seg, from) {
      const thumb = seg.querySelector('.sf-seg-thumb'), on = seg.querySelector('.sf-seg-i.on');
      if (!thumb || !on) return;
      const at = b => { const w = seg.clientWidth; return 'inset(3px ' + Math.max(0, w - b.offsetLeft - b.offsetWidth) + 'px 3px ' + b.offsetLeft + 'px round 999px)'; };
      const old = from && seg.querySelector('.sf-seg-i[data-id="' + CSS.escape(from) + '"]');
      if (old && old !== on) { thumb.style.transition = 'none'; thumb.style.clipPath = at(old); thumb.getBoundingClientRect(); thumb.style.transition = ''; }
      thumb.style.clipPath = at(on);
    }
    function paintFlow(mode = false, from = null) {
      const list = flowFloors();
      const whole = list.find(x => x.id === flowOf), line = whole?.lines?.length ? feed().lineOf(whole, flowLine) : null;
      const f = line ? feed().lineFloor(whole, line) : whole;
      if (!f) { if (flowSheet) closeFlow(); return; }
      const sheet = flowSheet || el('div', 'sf-sheet');
      if (!flowSheet) {
        sheet.setAttribute('role', 'dialog');
        for (const ev of ['pointerdown', 'wheel', 'dblclick']) sheet.addEventListener(ev, e => e.stopPropagation(), { passive: true });
        sheet.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); closeFlow(); } });
        root.append(sheet);
        flowSheet = sheet;
      }
      if (root.scrollLeft || root.scrollTop) root.scrollTo(0, 0);   // a focus may have nudged the board; the sheet covers it at 0, 0
      sheet.setAttribute('aria-label', f.name + ' 的步骤树');
      const scroll = sheet.querySelector('.sf-sheet-body')?.scrollTop || 0;
      const head = el('header', 'sf-sheet-head');
      const back = el('button', 'sf-back');
      back.type = 'button';
      back.title = '回到白板';
      back.setAttribute('aria-label', '回到白板');
      back.append(window.Icon ? window.Icon('x') : '×');   // not icon(): inside mount that name draws a path
      back.addEventListener('click', closeFlow);
      const seg = segmented(list);
      head.append(seg, back);
      const body = el('div', 'sf-sheet-body');
      if (line) {   // 同时做着的几件：上面再分一排，点哪件看哪件的步骤树
        flowLine = line.request;
        const row = el('div', 'sf-lines');
        row.setAttribute('role', 'tablist');
        for (const l of whole.lines) {
          const b = el('button', 'sf-line-i is-' + l.state + (l === line ? ' on' : '') + (l.best ? ' is-lead' : ''));
          b.type = 'button';
          b.setAttribute('role', 'tab');
          b.setAttribute('aria-selected', String(l === line));
          b.title = l.words;
          b.append(el('i'), el('span', null, l.title), ...(l.score ? [el('b', null, window.LineCompare.worth(l.score))] : []));
          b.addEventListener('click', () => { if (l.request === flowLine) return; const ids = whole.lines.map(x => x.request), right = ids.indexOf(l.request) > ids.indexOf(flowLine); flowLine = l.request; flowStep = null; paintFlow('line', right); });
          row.append(b);
        }
        head.append(row);
        head.classList.add('has-lines');
      }
      {
        const swarms = window.FloorSteps?.swarmCard && Array.isArray(f.steps.swarmCards) ? f.steps.swarmCards : [];
        const cards = swarms.map((x, i) => window.FloorSteps.swarmCard(x.view, { request: x.request, onSet: onSwarm,
          name: swarms.length > 1 ? '蜂群 ' + (i + 1) + '「' + x.title + '」' : '' })).filter(Boolean);
        if (cards.length) { const row = el('div', 'sf-sheet-swarms'); row.append(...cards); body.append(row); }
        const flow = window.StepFlow.render(f, { onStep: (st, i) => { flowStep = flowStep === i ? null : i; paintFlow(); } });
        body.append(flow);
        if (Number.isInteger(flowStep) && f.steps.steps[flowStep] && window.BoardDetail) {
          const st = f.steps.steps[flowStep];
          flow.querySelector('.sf-card[data-i="' + flowStep + '"]')?.classList.add('is-open');
          const n = { kind: 'leaf', id: 'l:' + f.id + ':' + flowStep, state: STATE[st.state] ? st.state : 'todo', step: st, floor: f };
          const when = st.state === 'done' && st.took != null ? '用了 ' + took(st.took) : st.since ? '从 ' + new Date(st.since).toTimeString().slice(0, 5) + ' 开始' : '';
          const box = el('section', 'sf-sheet-step');
          box.append(window.BoardDetail.render(n, { live, when }));
          const acts = el('div', 'wb-detail-acts');
          requestAct(acts, f.steps.request, st.state === 'wait' || st.state === 'stuck' ? '去处理' : '在聊天里看');
          if (acts.childElementCount) box.append(acts);
          body.append(box);
        }
        // the swarm's crew (协 / 执 / 检) sits on the swarm's own frame in the tree (step-flow.js swarmHead), not in a card of words under it
      }
      // switching segments: the new page slides in from the side of the segment it came from
      if (mode === 'switch') {
        const ids = list.map(x => x.id);
        body.classList.add(ids.indexOf(flowOf) > ids.indexOf(from) ? 'from-right' : 'from-left');
      }
      if (mode === 'line') body.classList.add(from ? 'from-right' : 'from-left');
      sheet.replaceChildren(head, body);
      requestAnimationFrame(() => placeThumb(seg, mode === 'switch' ? from : null));
      flowSeg = seg;
      // a redraw (new data every few seconds) does not replay the cards coming in: only opening and switching do
      if (!mode) { body.scrollTop = scroll; sheet.style.animation = 'none'; body.firstElementChild?.classList.add('settled'); }
      if (mode === 'open') seg.querySelector('.sf-seg-i.on')?.focus({ preventScroll: true });
      if (Number.isInteger(flowStep) && mode) requestAnimationFrame(() => body.querySelector('.sf-sheet-step')?.scrollIntoView({ block: 'nearest' }));
    }
    function close() {
      opened = null;
      detail.hidden = true;
      for (const x of canvas.querySelectorAll('.wb-node.is-open')) { x.classList.remove('is-open'); x.setAttribute('aria-expanded', 'false'); }
    }
    const row = (k, v) => { if (!v) return null; const r = el('div', 'wb-detail-row'); r.append(el('span', 'wb-detail-k', k), el('span', 'wb-detail-v', v)); return r; };
    const took = ms => (ms >= 3600000 ? Math.round(ms / 360000) / 10 + ' 小时' : ms >= 60000 ? Math.round(ms / 60000) + ' 分钟' : '不到 1 分钟');
    // what the step checklist did on a click (2026-12-15, the checklist went): bring the step's request into view in the chat
    function requestAct(acts, request, word) {
      if (!request || typeof onRequest !== 'function') return;
      const go = el('button', 'wb-detail-go is-request', word);
      go.type = 'button';
      go.addEventListener('click', () => onRequest(request));
      acts.prepend(go);
    }
    // the buttons under a step's 详情
    function detailActs(n) {
      const st = n.step, acts = el('div', 'wb-detail-acts');
      if (st.value && typeof onCommand === 'function') {   // 「模块2」: named in the chat box, the command picker goes on from there
        for (const [word, cmd] of [['给这一步换模型', 'model'], ['调思考强度', 'effort']]) {
          const go = el('button', 'wb-detail-go', word);
          go.type = 'button';
          go.addEventListener('click', () => onCommand((n.floor.token ? n.floor.token + ' ' : '') + '/' + cmd + ' ' + st.value + ' '));
          acts.append(go);
        }
      }
      // 层层细分：再分细一点，或收回去不再分（写进聊天框「@层 /swarm 细分 温度」，你按发送才算）
      const splittable = n.sub || Array.isArray(n.step.tree) || (n.floor.steps.swarm && /^chapter:/.test(n.step.part || ''));
      const word = n.sub ? n.step.name : n.step.factor || (splittable ? String(n.step.name).replace(/^(?:写|试)「|」.*$/g, '') : '');
      if (word && typeof onCommand === 'function' && splittable) {
        for (const [label, verb] of [['再细分', '细分'], ['不再细分', '不细分']]) {
          const go = el('button', 'wb-detail-go is-split', label);
          go.type = 'button';
          go.title = '写进聊天框：/swarm ' + verb + ' ' + word + '，下一次拆分（下一章、下一轮）起生效';
          go.addEventListener('click', () => onCommand((n.floor.token ? n.floor.token + ' ' : '') + '/swarm ' + verb + ' ' + word));
          acts.append(go);
        }
      }
      requestAct(acts, n.floor.steps.request, n.state === 'wait' || n.state === 'stuck' ? '去处理' : '在聊天里看');
      return acts;
    }
    // a step's 详情 in plain rows (only without board-detail.js)
    function detailRows(n, when) {
      const st = n.step, lv = liveOf(st), isActive = LIVE.has(st.state), body = el('div', 'wb-detail-body');
      const liveBox = lv ? (() => {
        const box = el('div', 'wb-detail-live' + (st.state === 'done' ? ' is-done' : ''));
        if (lv.step || lv.who || lv.action) {
          const top = el('div', 'wb-detail-live-head');
          if (lv.step) top.append(el('b', 'wb-detail-live-step', lv.step));
          if (lv.who) top.append(el('span', 'wb-detail-live-who', lv.who));
          if (lv.action) top.append(el('span', 'wb-detail-live-action', lv.action));
          box.append(top);
        }
        if (lv.basis) box.append(el('p', 'wb-detail-live-basis', lv.basis));
        if (lv.trail.length) {
          const list = el('div', 'wb-detail-live-trail');
          for (const item of lv.trail) {
            const s = ['done', 'doing', 'todo'].includes(item.state) ? item.state : 'todo';
            const tr = el('div', 'wb-detail-live-sub s-' + s);
            const tb = el('div', 'wb-detail-live-sub-body');
            tb.append(el('span', 'wb-detail-live-sub-label', item.label + (item.who ? ' · ' + item.who : '')));
            if (item.basis) tb.append(el('span', 'wb-detail-live-sub-basis', item.basis));
            tr.append(el('i', 'wb-detail-live-dot'), tb);
            list.append(tr);
          }
          box.append(list);
        }
        return box;
      })() : null;
      const detailFacts = Array.isArray(st?.facts) ? st.facts.filter(f => f && f.v && (!liveBox || !LIVE_FACT_KEYS.has(f.k))) : [];
      body.append(...[row('层', n.floor.name), row('谁在做', st.who), !liveBox ? row('正在', isActive ? st.progressLabel : '') : null, liveBox, row('时间', when),
        ...detailFacts.map(f => row(f.k, f.full || f.v)), row('专用设定', st.tag), n.lane ? row('蜂群', (n.floor.steps.swarmScope || '分路做') + (n.floor.steps.swarmLive && n.state === 'doing' ? '，和别的几路同时在跑'
          : n.state === 'done' ? '，这一路做完了' : '，排队等空出的一路')) : null].filter(Boolean));
      return body;
    }
    function showDetail(n, b) {
      // a row of a step's tree reads like a step of its own: its name, who, where it stands, what it holds
      if (n.kind === 'sub') {
        const x = n.node;
        n = { ...n, kind: 'leaf', sub: n, ...(n.step?.line ? { floor: feed().lineFloor((live.floors || []).find(f => f.id === n.floor.id) || n.floor, n.floor.lines.find(l => l.request === n.step.line)) } : {}), step: { name: x.label, state: n.state, who: x.who, progressLabel: x.detail, facts: Array.isArray(x.facts) ? x.facts : [], tree: x.children, best: x.best } };
      }
      const head = el('header', 'wb-detail-head');
      const x = el('button', 'wb-card-act');
      x.type = 'button'; x.title = '关上'; x.setAttribute('aria-label', '关上详情');
      x.append(icon('x', '×'));
      x.addEventListener('click', close);
      const st = n.step;
      head.append(el('span', 'wb-detail-state ' + n.state, window.BoardFeed.stepWord({ ...st, state: n.state })), el('b', null, st.name));
      const when = st.state === 'done' && st.took != null ? '用了 ' + took(st.took) : st.since ? '从 ' + new Date(st.since).toTimeString().slice(0, 5) + ' 开始' : '';
      const acts = detailActs(n);
      let body;
      if (!window.BoardDetail) body = detailRows(n, when);   // a page without board-detail.js: plain rows
      else {   // drawn, not written
        body = window.BoardDetail.render(n, { live, when });
        body.classList.add('wb-detail-body');
        if (window.StepFlow && (st.run || st.check)) {   // 谁做 · 哪个模型 · 思考强度, drawn
          const r = el('div', 'wb-detail-run');
          r.append(...window.StepFlow.stepBadges(st, ''));
          body.prepend(r);
        }
        const branches = branchList(n);
        if (branches) body.append(branches);
      }
      if (acts.childElementCount) body.append(acts);
      head.append(x);
      detail.replaceChildren(head, body);
      detail.className = 'wb-detail k-' + n.kind;
      detail.hidden = false;
      // beside the node, inside the window
      const r = root.getBoundingClientRect(), nb = b.getBoundingClientRect();
      // (12th CartPole run) in a narrow window the 详情 was cut on the left: placed by the board's own box, not the part of it you see.
      // The part you see is the board inside every box around it that clips and inside the window; the 详情 keeps within it, narrower
      // when it has to be.
      const seen = visibleBox(root, r);
      const w = Math.max(200, Math.min(window.BoardDetail ? 380 : 300, seen.right - seen.left - 16));
      detail.style.width = w + 'px';
      // drawn 详情 sit as a drawer on the right edge, so the 导图 beside it stays in sight; the plain rows sit by the node
      if (window.BoardDetail) { detail.style.left = Math.max(seen.left - r.left + 8, seen.right - r.left - w - 16) + 'px'; detail.style.top = Math.max(16, seen.top - r.top + 16) + 'px'; return; }
      const left = nb.right + 12 + w < seen.right ? nb.right - r.left + 12 : Math.max(seen.left - r.left + 8, nb.left - r.left - w - 12);
      detail.style.left = left + 'px';
      detail.style.top = Math.max(8, Math.min(nb.top - r.top - 8, r.height - Math.min(detail.offsetHeight || 320, r.height - 16) - 8)) + 'px';
    }
    // The part of the board on screen: its box cut by every box around it that hides what overflows, and by the window.
    function visibleBox(node, r) {
      const box = { left: Math.max(r.left, 0), top: Math.max(r.top, 0), right: Math.min(r.right, window.innerWidth), bottom: Math.min(r.bottom, window.innerHeight) };
      for (let p = node.parentElement; p && p !== document.body; p = p.parentElement) {
        const cs = getComputedStyle(p);
        if (cs.overflowX === 'visible' && cs.overflowY === 'visible') continue;
        const q = p.getBoundingClientRect();
        box.left = Math.max(box.left, q.left); box.top = Math.max(box.top, q.top); box.right = Math.min(box.right, q.right); box.bottom = Math.min(box.bottom, q.bottom);
      }
      return box.right - box.left >= 120 ? box : { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
    }
    // the branches under a step or a row of its tree: each with its state and what it is at; the best one in gold. A click opens it on
    // the 导图 (unfolding its branch) and shows its own 详情.
    function branchList(n) {
      const list = n.kind === 'leaf' && Array.isArray(n.step?.tree) ? n.step.tree : null;
      if (!list || !list.length) return null;
      const base = n.sub ? n.sub.key : n.key;
      const box = el('section', 'wb-branches');
      box.append(el('h4', null, '分成了 ' + list.length + ' 支'));
      for (const x of list) {
        const r = el('button', 'wb-branch ' + (STATE[x.state] ? x.state : 'todo') + (x.best ? ' is-best' : ''));
        r.type = 'button';
        r.append(el('span', 'wb-node-dot'), el('span', 'wb-branch-name', x.label), el('span', 'wb-branch-sub', [x.who, x.detail].filter(Boolean).join(' · ') || STATE[x.state] || ''));
        if (Array.isArray(x.children) && x.children.length) r.append(el('span', 'wb-branch-more', x.children.length + ' 支'));
        r.addEventListener('click', () => {
          const key = base + '|' + x.key;
          board = { ...board, fold: { ...(board.fold || {}), [base]: true } };
          save(store, folder, board);
          opened = 's:' + key;
          render();
        });
        box.append(r);
      }
      return box;
    }
    root.addEventListener('keydown', e => { if (e.key === 'Escape' && !detail.hidden) { close(); e.stopPropagation(); } }, true);
    root.addEventListener('pointerdown', e => { if (!detail.hidden && !e.target.closest('.wb-detail, .wb-node')) close(); });

    function card(item, index, ox, oy, cols) {
      const c = el('article', 'wb-card' + (item.kind === 'decision' ? ' is-decision' : '') + (item.tone ? ' ' + item.tone : ''));
      c.dataset.id = item.id;
      c.tabIndex = 0;
      c.setAttribute('aria-roledescription', '可拖动的卡片');
      c.setAttribute('aria-label', (item.title || '卡片') + '，按方向键挪动');
      const p = placeOf(board, item.id, index, ox, oy, cols);
      c.style.left = p.x + 'px'; c.style.top = p.y + 'px'; c.style.width = W + 'px';
      const head = el('header', 'wb-card-head');
      head.append(el('span', 'wb-card-title', item.title || ''));
      if (item.kind !== 'live') {
        if (item.ref) {
          const go = el('button', 'wb-card-act');
          go.append(icon('arrow-up-right', '↗'));
          go.type = 'button'; go.title = '在聊天里看'; go.setAttribute('aria-label', '在聊天里看这条');
          go.addEventListener('click', e => { e.stopPropagation(); onOpen(item); });
          head.append(go);
        }
        const x = el('button', 'wb-card-act');
        x.append(icon('x', '×'));
        x.type = 'button'; x.title = '从白板上取下'; x.setAttribute('aria-label', '从白板上取下');
        x.addEventListener('click', e => { e.stopPropagation(); remove(item.id, c); });
        head.append(x);
      }
      c.append(head, el('p', 'wb-card-text', item.text || ''));
      drag(c, item.id);
      return c;
    }

    function remove(id, node) {
      board = unpin(board, id); save(store, folder, board);
      if (node && !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches) {
        node.classList.add('is-leaving');
        setTimeout(render, 200);
      } else render();
    }

    function place(id, x, y) {
      board = { ...board, at: { ...board.at, [id]: clamp(x, y) } };
      save(store, folder, board);
    }

    function drag(c, id) {
      c.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button, a, input')) return;
        e.preventDefault();
        const start = { x: e.clientX, y: e.clientY, left: c.offsetLeft, top: c.offsetTop };
        c.classList.add('is-dragging');
        dragging = true;
        canvas.append(c);   // on top of the others while it moves
        c.setPointerCapture?.(e.pointerId);   // after the move in the tree: moving it drops a capture taken before, and a small card loses the pointer
        const move = ev => {
          const p = clamp(start.left + (ev.clientX - start.x) / view.s, start.top + (ev.clientY - start.y) / view.s);
          c.style.left = p.x + 'px'; c.style.top = p.y + 'px';
        };
        const up = () => {
          c.removeEventListener('pointermove', move);
          c.removeEventListener('pointerup', up);
          c.removeEventListener('pointercancel', up);
          c.classList.remove('is-dragging');
          dragging = false;
          c.classList.add('is-landing');
          setTimeout(() => c.classList.remove('is-landing'), 260);
          place(id, c.offsetLeft, c.offsetTop);
          c.focus({ preventScroll: true });
          if (stale) { stale = false; render(); root.querySelector('.wb-card[data-id="' + CSS.escape(id) + '"]')?.focus({ preventScroll: true }); }
        };
        c.addEventListener('pointermove', move);
        c.addEventListener('pointerup', up);
        c.addEventListener('pointercancel', up);
      });
      c.addEventListener('keydown', e => {
        const d = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] }[e.key];
        if (!d) return;
        e.preventDefault();
        const s = STEP * (e.shiftKey ? 4 : 1);
        const p = clamp(c.offsetLeft + d[0] * s, c.offsetTop + d[1] * s);
        c.style.left = p.x + 'px'; c.style.top = p.y + 'px';
        place(id, p.x, p.y);
      });
    }

    let fresh = null;   // the pin that just landed: it settles in once
    // ---- 自然生长（2026-12-15 用户：「建层、加层、建模块、加模块的时候，这个思维导图应该是一个自然生长的动画」）------------------
    // Each redraw is compared with the last one by node key: a node that is new grows out of its parent (the branch draws first, then
    // the node unfolds from the parent's edge), several new ones one after another, a layer before its steps; a node that moved
    // glides to its new place (the others making room); a step that just got done lights up once. The first look at a project grows
    // the whole tree in quickly. Only transform / opacity and the branch's dash; nothing moves under 减少动态效果.
    let seen = new Map(), seenFolder = null, lastBands = new Set();
    const slowMs = () => (window.Motion ? window.Motion.ms('slow') : 400);
    function grow(map) {
      lightFloor();
      const lay = map._layout, M = window.Motion;
      const calm = !M || M.calm() || typeof map.animate !== 'function';
      const first = seenFolder !== folder;
      const before = seen, now = new Map(lay.nodes.map(n => [n.key, n]));
      seen = new Map(lay.nodes.map(n => [n.key, { x: n.x, y: n.y, w: n.w, state: n.state }]));
      seenFolder = folder;
      const bandsSeen = lastBands;
      lastBands = new Set([...map.querySelectorAll('.wb-band')].map(z => z.dataset.floor));
      if (calm) return;
      if (lay.tower && first) {   // 剖面: the tower goes up storey by storey, then the furniture of each (board-section.css)
        map.classList.add('is-rising');
        setTimeout(() => map.classList.remove('is-rising'), M.ms('slow') * 4 + lay.storeys.length * M.ms('base'));
        return;
      }
      // something grew where it can't be seen: the view eases out to take it in
      if (!first) {
        const r = root.getBoundingClientRect();
        const out = lay.nodes.some(n => !before.has(n.key) && (() => { const y = MAP_PAD + n.y, x = MAP_PAD + n.x; const sx = view.x + x * view.s, sy = view.y + y * view.s;
          const half = ((n.h || 36) * view.s) / 2;
          return sx < 0 || sy - half < 0 || sx + n.w * view.s > r.width || sy + half > r.height - 8; })());
        if (out) { canvas.classList.add('is-easing'); fit(); setTimeout(() => canvas.classList.remove('is-easing'), slowMs()); }
      }
      const DEPTH = { root: 0, floor: 1 };   // everything under a floor: 2
      const base = M.ms('base'), slow = M.ms('slow');
      const at = new Map();   // how many new nodes of each depth already started: they follow one another
      for (const n of lay.nodes) {
        const node = map.querySelector('.wb-node[data-key="' + CSS.escape(n.key) + '"]');
        if (!node) continue;
        const was = before.get(n.key);
        if (was && !first) {
          const dx = was.x - n.x, dy = was.y - n.y;
          if (Math.abs(dx) + Math.abs(dy) > 1) node.animate([{ translate: dx + 'px ' + dy + 'px' }, { translate: '0 0' }], { duration: slow, easing: M.ease('spring') });
          if (was.state !== 'done' && n.state === 'done') node.classList.add('just-done');
          continue;
        }
        const d = DEPTH[n.kind] ?? 2, k = at.get(d) || 0;
        at.set(d, k + 1);
        // a first look grows level by level, quickly; a node added later waits for nothing but the ones added with it
        const delay = first ? d * base * 0.7 + Math.min(k * 24, 360) : Math.min(k * base * 0.45, slow * 2);
        const p = now.get(n.parent) || (n.parent && before.get(n.parent));
        const branch = map.querySelector('.wb-edge[data-to="' + CSS.escape(n.key) + '"]');
        if (branch && typeof branch.getTotalLength === 'function') {
          const len = Math.ceil(branch.getTotalLength());
          branch.animate([{ strokeDasharray: len + ' ' + len, strokeDashoffset: len }, { strokeDasharray: len + ' ' + len, strokeDashoffset: 0 }],
            { duration: base, delay, easing: M.ease('out'), fill: 'backwards' });
        }
        const from = p ? (p.x + p.w) - n.x - 12 : 0, fromY = p ? p.y - n.y : 0;
        node.animate([{ opacity: 0, translate: from + 'px ' + fromY + 'px', scale: 0.4 }, { opacity: 1, translate: '0 0', scale: 1 }],
          { duration: slow, delay: delay + (branch ? base * 0.55 : 0), easing: M.ease('spring'), fill: 'backwards' });
      }
      // a swarm box that was not there fades in around its lanes (first looks grow the box with the tree)
      for (const z of map.querySelectorAll('.wb-band')) if (first || !bandsSeen.has(z.dataset.floor)) z.animate([{ opacity: 0, scale: 0.96 }, { opacity: 1, scale: 1 }], { duration: slow, delay: first ? base * 1.4 : 0, easing: M.ease('out'), fill: 'backwards' });
    }

    function render() {
      if (dragging) { stale = true; return; }
      const real = live;
      let map;
      try { map = mindMap(); } finally { live = real; }
      paintFocus();
      // the pinned cards stand in a column to the drawing's right; with nothing drawn yet, two abreast from the top (or a line on how it starts)
      const ox = map ? MAP_PAD + map._layout.width + 40 : 0, oy = map ? MAP_PAD + 40 : 12;
      const nodes = [];
      if (board.pins.length) {
        const hd = el('p', 'wb-pins-h', '钉 上 来 的 · ' + board.pins.length);
        hd.style.top = (oy - 34) + 'px';
        if (map) hd.style.left = ox + 'px';
        nodes.push(hd);
      }
      board.pins.forEach((p, i) => {
        const n = card(p, i, ox, oy, map ? 1 : 2);
        if (p.id === fresh) n.classList.add('is-arriving');
        nodes.push(n);
      });
      fresh = null;
      const hint = map || board.pins.length ? [] : [el('p', 'wb-empty is-under', '各层开工后，这里会长出每一层、每一步；聊天里点 📌 钉上来的也在这里。')];
      canvas.replaceChildren(...(map ? [map] : []), ...nodes, ...hint);
      if (map) grow(map); else fitted = false;
      reopen(map);
      paint();
      // fitted once it is on screen (it is drawn while it waits outside the page too)
      if (!board.view && (map || board.pins.length) && !fitted && root.isConnected && root.clientWidth) { fitted = true; requestAnimationFrame(() => root.isConnected && fit()); }
    }
    let fitted = false;
    function reopen(map) {
      if (!opened) return;   // the 详情 stays open on the same node, with what it says now
      const b = canvas.querySelector('.wb-node[data-node="' + CSS.escape(opened) + '"]');
      const n = b && map?._layout.nodes.find(x => x.id === opened);
      if (n) showDetail(n, b); else close();
    }

    return {
      update(nextFolder, nextLive) {
        const changed = nextFolder !== folder;
        if (changed) { clearTimeout(keepTimer); folder = nextFolder; board = load(store, folder); view = board.view || { x: 40, y: 40, s: 1 }; fitted = false; lockFl = null; hotFl = null; }
        const sig = JSON.stringify(nextLive);
        if (!changed && sig === JSON.stringify(live) && canvas.childElementCount) return;
        live = nextLive || { floors: [] };
        const was = canvas.querySelector('.wb-map.is-tower')?.offsetHeight;
        render();
        if (was && view.fit && canvas.querySelector('.wb-map.is-tower')?.offsetHeight !== was) fit();   // the tower grew: still all of it in sight
        if (flowOf) paintFlow();
      },
      pin(item) {
        board = pin(board, item);
        save(store, folder, board);
        fresh = String(item.id);
        render();
      },
      has: id => board.pins.some(p => p.id === id),
      // 剖面 / 蛛网: the other drawing of the same floors; it fades across and is fitted anew
      get look() { return look; },
      setLook(next) {
        if (next === look) return;
        look = next === 'tower' ? 'tower' : 'web'; lockFl = null; hotFl = null; seenFolder = null;
        close(); render(); fit();
      },
      shut: () => close(),   // the window goes: the 详情 goes with it
      zoomBy: k => zoomAt(view.s * k),
      zoomTo: s => zoomAt(s),
      // 点开某一层的步骤树（手机聊天里点汇报图上的一层，2026-12-18）：和点蛛网上那颗胶囊一样从胶囊里长出来
      openFloor: id => { const pill = pillOf(id); if (pill && window.StepFlow && flowFloors().some(f => f.id === id)) openFlow(id, null, pill); return Boolean(pill); },
      fit,
      focus: () => root.focus({ preventScroll: true }),
      get zoom() { return view.s; },
      get pins() { return board.pins.slice(); },
    };
  }

  // The tag over a swarm's band. (11th CartPole run) a floor whose swarm is done read 「蜂群 · 多种子复现 · 3 路待命」 after the research
  // floor had finished, as if it were about to start; it says 「蜂群完成」.
  function bandTag(band) {
    const [on, cap] = band.run || [0, 0];
    if (band.done && !band.live) return '蜂群完成' + (band.scope ? ' · ' + band.scope : '');
    return '蜂群' + (band.scope ? ' · ' + band.scope : '') + ' · ' + (band.live && cap ? on + ' / ' + cap + (band.hall ? ' 路' : ' 路同时在跑') : cap ? cap + ' 路待命' : band.lanes + ' 项');
  }

  const api = { sideStore, webLayout, mount, load, save, pin, unpin, clamp, placeOf, keyOf, zoomOf, bandTag };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Board = api;
})();

// 白板（2026-12-11 用户：要一块可以自由拖动的协调白板；做一个入口，一点开可以自由放大）. Opened from the round button at the bottom right,
// over the whole window: the board pans (drag the empty space) and zooms (wheel around the pointer, ＋/－, 0 for 100%). Whatever you
// pin from the chat room (a floor's words, the 总管's, a decision card) lands here as a small card you can drag anywhere, plus two cards that
// are always live — 进度 (each floor and where it stands) and 谁在干活 — and, on the left, the 导图 of the work
// (2026-12-15 用户：「某个模块的问题也应该应用到白板上，尽量让过程可视化」「做成那种思维导图一样的形式吧，然后点开能看详情」):
// the project at the left, a branch for each floor with work on hand, a leaf for each step of that floor's request — module by
// module, chapter by chapter, the research round's steps (floor-steps.js) — and, under a research
// step, a leaf per plan tried side by side (what it changes, its settings, seeds and result). Nodes and branches take the colour of
// their state. Clicking a node opens its 详情 beside it; a step that can be named on its own has buttons that write
// 「@层 /model 模块2 」 into the chat box (onCommand). Positions and pins are kept per project folder in
// localStorage ('board.<folder>'); nothing goes to the main process. Dragging works with the mouse and with the arrow keys.
(function () {
  const STEP = 12;            // arrow keys move a card this far (Shift: four times)
  const W = 228;              // a card's width on the board
  // the 导图: four columns (project, floors, steps, what a step did), one row per step; a step with facts takes as many fact rows
  const MAP = { rootW: 168, floorW: 200, leafW: 240, factW: 270, gapX: 52, rowH: 46, factH: 30, gapY: 18, pad: 12, lineH: 17, gapLeaf: 6, bandPad: 8, bandGap: 18 };
  const MAX_MAP_FLOORS = 8, MAX_LEAVES = 24, MAX_FACTS = 4;
  const STATE = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
  // A floor's tone from its steps: stuck or waiting wins, then working, then done.
  const toneOf = steps => (steps.some(s => s.state === 'stuck') ? 'stuck' : steps.some(s => s.state === 'wait') ? 'wait'
    : steps.some(s => s.state === 'doing') ? 'doing' : steps.length && steps.every(s => s.state === 'done') ? 'done' : 'todo');
  const factsOf = st => (Array.isArray(st?.facts) ? st.facts.filter(f => f && f.v).slice(0, MAX_FACTS) : []);
  // ---- 层层细分（2026-12-15 用户：「会显得非常拥挤……看看有哪些能折叠。当然，它们需要能被发现、能被看见」）-------------------------------
  // A step may carry a tree (floor-steps.js: a chapter's small sections, a research round's 影响因素 → 方向). Folded by default into one
  // line of summary on the step (「3 路 · 2 在跑 · 最好：降温」 and a hairline of progress); a branch with something going on, waiting for
  // you or stuck opens by itself, a finished one folds; the chevron folds and unfolds by hand (kept in board.fold). More than PILE nodes
  // under one branch stack into a pile 「+N」 that fans out on a click (board.pile). The best direction and its branch are drawn in gold.
  const PILE = 4, MAX_FOLDS = 400;
  const SUB = { rowH: 38, indent: 18, mapIndent: 16 };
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
  const hasSubLine = st => Boolean(st.who || liveSubtitle(st) || (LIVE.has(st?.state) && liveOf(st)?.who));
  const busyIn = n => LIVE.has(n.state) || (Array.isArray(n.children) && n.children.some(busyIn));
  // all: 放大到「细节」一档时，没手动收起的分支都打开
  const isOpen = (key, n, fold, all = false) => (fold && Object.prototype.hasOwnProperty.call(fold, key) ? fold[key] : all || busyIn(n));
  const treeLeaves = list => (list || []).flatMap(n => (Array.isArray(n.children) && n.children.length ? treeLeaves(n.children) : [n]));
  const pileState = list => (list.some(x => x.state === 'stuck') ? 'stuck' : list.some(x => x.state === 'wait') ? 'wait' : list.some(x => x.state === 'doing') ? 'doing'
    : list.every(x => x.state === 'done') ? 'done' : 'todo');
  // One line for a folded tree: how many ways, how many going, the best so far.
  function treeSummary(tree) {
    const all = treeLeaves(tree), going = all.filter(n => n.state === 'doing').length, done = all.filter(n => n.state === 'done').length;
    const best = all.find(n => n.best);
    return { text: all.length + ' 路' + (going ? ' · ' + going + ' 在跑' : '') + (done && done < all.length ? ' · ' + done + ' 做完' : done === all.length ? ' · 都做完了' : '')
      + (best ? ' · 最好：' + best.label : ''), done, total: all.length };
  }
  // The rows of a step's tree that are in sight: [{ key, depth, node, parent, open, kids } | { key, depth, pile: N, of, parent, node }].
  function treeRows(tree, base, opts = {}) {
    const rows = [];
    const walk = (list, depth, parentKey) => {
      const piled = list.length > PILE && !(opts.pile || {})[parentKey];
      const shown = piled ? list.slice(0, PILE - 1) : list;
      for (const n of shown) {
        const key = base + '|' + n.key, kids = Array.isArray(n.children) && n.children.length ? n.children.length : 0;
        const open = Boolean(kids) && isOpen(key, n, opts.fold, opts.all);
        rows.push({ key, depth, node: n, parent: parentKey, open, kids });
        if (open) walk(n.children, depth + 1, key);
      }
      if (piled) { const rest = list.slice(shown.length); rows.push({ key: parentKey + '|pile', depth, pile: rest.length, of: parentKey, parent: parentKey, node: { state: pileState(rest), label: rest.map(x => x.label).join('、') } }); }
    };
    walk(tree, 1, base);
    return rows;
  }
  // A step's tree, open or not: { open, rows, summary } (rows empty when folded).
  function stepTree(st, key, opts) {
    if (!Array.isArray(st?.tree) || !st.tree.length) return null;
    const open = isOpen(key, { state: st.state, children: st.tree }, opts.fold, opts.all);
    return { open, rows: open ? treeRows(st.tree, key, opts) : [], summary: treeSummary(st.tree) };
  }
  // The floors in sight: one floor when the board is focused on it (双击 a floor; Esc or 「回到全部」 to see them all).
  const inFocus = (list, focus) => (focus && list.some(f => f.id === focus) ? list.filter(f => f.id === focus) : list);

  // Where every node of the 导图 goes (no DOM): { nodes: [{ id, kind: root|floor|leaf|fact|more, x, y, w, state, ... }], edges, width, height }.
  // y is the middle of a node; a floor sits in the middle of its steps, the project in the middle of its floors.
  function mapLayout(floors, root = {}, opts = {}) {
    const list = inFocus((floors || []).filter(f => f && f.id && f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length), opts.focus).slice(0, MAX_MAP_FLOORS);
    if (!list.length) return null;
    const xF = MAP.rootW + MAP.gapX, xL = xF + MAP.floorW + MAP.gapX, xT = xL + MAP.leafW + MAP.gapX;
    const nodes = [], edges = [], bands = [];
    let y = MAP.pad, facts = false;
    const mids = [];
    for (const f of list) {
      const steps = f.steps.steps.slice(0, MAX_LEAVES);
      const more = f.steps.steps.length - steps.length;
      const top = y;
      const leaves = [];
      const lastLane = steps.reduce((k, st, i) => (st.lane > 0 ? i : k), -1);
      for (const [i, st] of steps.entries()) {
        if (st.lane > 0 && !steps.slice(0, i).some(x => x.lane > 0)) y += MAP.bandGap;   // room for the band's tag above its first lane
        // key: what a step is called, so the same step is matched across redraws even when one is put in before it (growth, board-motion)
        const lkey = 'f:' + f.id + '|' + (st.part || st.name);
        const tr = stepTree(st, lkey, opts);
        const fs = tr && tr.open ? [] : factsOf(st);   // an open tree takes the facts' column (the facts stay in the 详情)
        const lines = 1 + (hasSubLine(st) ? 1 : 0) + (liveBasisOf(st) ? 1 : 0) + (st.tag || tr ? 1 : 0);
        const h = Math.max(MAP.rowH, lines * MAP.lineH + 16 + (tr ? 6 : 0), fs.length * MAP.factH + 6, tr ? tr.rows.length * SUB.rowH + 6 : 0) + MAP.gapLeaf;
        const ly = y + h / 2, state = STATE[st.state] ? st.state : 'todo';
        const leaf = { id: 'l:' + f.id + ':' + i, key: lkey, parent: 'f:' + f.id, kind: 'leaf', x: xL, y: ly, w: MAP.leafW, h, state, step: st, floor: f,
          ...(st.lane > 0 ? { lane: st.lane } : {}), ...(tr ? { tree: tr } : {}) };
        leaves.push(leaf);
        if (tr && tr.rows.length) {
          const top = ly - (tr.rows.length * SUB.rowH) / 2;
          const at = new Map([[lkey, { x: xL, y: ly, w: MAP.leafW, h }]]);
          tr.rows.forEach((r, k) => {
            const ry = top + k * SUB.rowH + SUB.rowH / 2, rx = xT + (r.depth - 1) * SUB.mapIndent, rw = MAP.factW - (r.depth - 1) * SUB.mapIndent;
            const n = subNode(r, leaf, rx, ry, rw, f, st);
            nodes.push(n);
            at.set(r.key, n);
            const p = at.get(r.parent);
            edges.push(r.depth === 1 ? { x1: xL + MAP.leafW, y1: ly, x2: rx, y2: ry, state: n.state, thin: true, to: r.key, ...(r.node.best ? { best: true } : {}) }
              : { d: 'M' + (p.x + 10) + ' ' + (p.y + SUB.rowH / 2 - 8) + ' V' + ry + ' H' + rx, state: n.state, thin: true, sub: true, to: r.key, ...(r.node.best ? { best: true } : {}) });
          });
          facts = true;
        }
        fs.forEach((fact, k) => {
          const fy = ly - ((fs.length - 1) * MAP.factH) / 2 + k * MAP.factH;
          nodes.push({ id: leaf.id + ':' + k, key: leaf.key + '|' + fact.k, parent: leaf.key, kind: 'fact', x: xT, y: fy, w: MAP.factW, state, fact, step: st, floor: f, leaf: leaf.id });
          edges.push({ x1: xL + MAP.leafW, y1: ly, x2: xT, y2: fy, state, thin: true, to: leaf.key + '|' + fact.k });
          facts = true;
        });
        y += h;
        if (i === lastLane) y += MAP.bandPad;
      }
      if (more > 0) { leaves.push({ id: 'l:' + f.id + ':more', key: 'f:' + f.id + '|more', parent: 'f:' + f.id, kind: 'more', x: xL, y: y + MAP.rowH / 2, w: MAP.leafW, state: 'todo', more, floor: f }); y += MAP.rowH; }
      const mid = (top + y) / 2;
      const state = toneOf(f.steps.steps);
      // 蜂群：/swarm 管的那几路框成一组（bands），连到它们的线标 swarm，在跑的那几路标 live
      const lanes = leaves.filter(l => l.lane);
      if (lanes.length) bands.push({ id: 'b:' + f.id, x: xL - MAP.bandPad, y: lanes[0].y - lanes[0].h / 2 + MAP.gapLeaf / 2 - MAP.bandPad,
        w: MAP.leafW + MAP.bandPad * 2, h: lanes.at(-1).y + lanes.at(-1).h / 2 - lanes[0].y + lanes[0].h / 2 - MAP.gapLeaf + MAP.bandPad * 2,
        lanes: lanes.length, live: Boolean(f.steps.swarmLive), scope: f.steps.swarmScope || '', run: f.steps.swarmRun || null, done: Boolean(f.steps.swarmDone), roles: Array.isArray(f.steps.swarmRoles) ? f.steps.swarmRoles : [], floor: f });
      nodes.push({ id: 'f:' + f.id, key: 'f:' + f.id, parent: 'root', kind: 'floor', x: xF, y: mid, w: MAP.floorW, state, floor: f, ...(lanes.length ? { swarm: lanes.length } : {}),
        done: f.steps.steps.filter(s => s.state === 'done').length, total: f.steps.steps.length });
      for (const l of leaves) {
        nodes.push(l);
        edges.push({ x1: xF + MAP.floorW, y1: mid, x2: xL, y2: l.y, state: l.state, to: l.key, ...(l.lane ? { swarm: true, live: Boolean(f.steps.swarmLive) && l.state === 'doing' } : {}) });
      }
      mids.push([mid, state, f.id]);
      y += MAP.gapY;
    }
    const height = y - MAP.gapY + MAP.pad;
    const rootY = (mids[0][0] + mids.at(-1)[0]) / 2;
    nodes.unshift({ id: 'root', key: 'root', kind: 'root', x: 0, y: rootY, w: MAP.rootW, state: toneOf(list.flatMap(f => f.steps.steps)), root });
    for (const [mid, state, id] of mids) edges.push({ x1: MAP.rootW, y1: rootY, x2: xF, y2: mid, state, to: 'f:' + id });
    return { nodes, edges, bands, width: (facts ? xT + MAP.factW : xL + MAP.leafW) + MAP.pad, height };
  }
  // A node for one row of a step's tree.
  function subNode(r, leaf, x, y, w, f, st) {
    const id = 's:' + r.key;
    if (r.pile) return { id, key: r.key, parent: r.parent, kind: 'pile', x, y, w, h: SUB.rowH - 6, state: r.node.state, pile: r.pile, of: r.of, names: r.node.label, floor: f, depth: r.depth };
    return { id, key: r.key, parent: r.parent, kind: 'sub', x, y, w, h: SUB.rowH - 6, state: STATE[r.node.state] ? r.node.state : 'todo', node: r.node, open: r.open, kids: r.kids,
      depth: r.depth, floor: f, step: st, leaf: leaf.id, ...(r.node.best ? { best: true } : {}) };
  }
  // The main area's 白板 (2026-12-15 用户：「把白板的样式改的好看一些」): the same tree read top-down, like a book's contents —
  // the project as a title plate at the top, each floor a column under it (a chapter), its steps listed down that column on a spine,
  // so a wide main area is filled across and the map stays tall enough to read without zooming out. What a step did is not a column
  // of its own here: its count sits on the step, its pictures open in the 详情 (board-detail.js).
  const COL = { w: 252, gap: 44, rootH: 58, floorH: 66, gapY: 46, indent: 22, rowH: 44, lineH: 17, gapLeaf: 8, pad: 16, bandPad: 8, bandGap: 30, radius: 10 };
  function columnLayout(floors, root = {}, opts = {}) {
    const list = inFocus((floors || []).filter(f => f && f.id && f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length), opts.focus).slice(0, MAX_MAP_FLOORS);
    if (!list.length) return null;
    const width = COL.pad * 2 + list.length * COL.w + (list.length - 1) * COL.gap;
    const rootW = Math.min(340, Math.max(220, width * 0.4));
    const rootX = (width - rootW) / 2, rootY = COL.pad + COL.rootH / 2, rootBottom = COL.pad + COL.rootH;
    const floorTop = rootBottom + COL.gapY;
    const nodes = [{ id: 'root', key: 'root', kind: 'root', x: rootX, y: rootY, w: rootW, state: toneOf(list.flatMap(f => f.steps.steps)), root }];
    const edges = [], bands = [];
    let bottom = floorTop + COL.floorH;
    list.forEach((f, c) => {
      const x = COL.pad + c * (COL.w + COL.gap), state = toneOf(f.steps.steps);
      const fy = floorTop + COL.floorH / 2, fb = floorTop + COL.floorH;
      const steps = f.steps.steps.slice(0, MAX_LEAVES), more = f.steps.steps.length - steps.length;
      const leaves = [];
      const lx = x + COL.indent, lw = COL.w - COL.indent, spine = x + COL.indent / 2;
      const subs = [], subEdges = [];
      let y = fb + 14;
      const lastLane = steps.reduce((k, st, i) => (st.lane > 0 ? i : k), -1);
      for (const [i, st] of steps.entries()) {
        if (st.lane > 0 && !steps.slice(0, i).some(z => z.lane > 0)) y += COL.bandGap;
        const lkey = 'f:' + f.id + '|' + (st.part || st.name);
        const tr = stepTree(st, lkey, opts);
        const lines = 1 + (hasSubLine(st) ? 1 : 0) + (liveBasisOf(st) ? 1 : 0) + (st.tag || factsOf(st).length || tr ? 1 : 0);
        const h = Math.max(COL.rowH, lines * COL.lineH + 14 + (tr ? 6 : 0)) + COL.gapLeaf;
        const ly = y + h / 2, ls = STATE[st.state] ? st.state : 'todo';
        const leaf = { id: 'l:' + f.id + ':' + i, key: lkey, parent: 'f:' + f.id, kind: 'leaf', x: lx, y: ly, w: lw, h, state: ls, step: st, floor: f,
          facts: factsOf(st).length, ...(st.lane > 0 ? { lane: st.lane } : {}), ...(tr ? { tree: tr } : {}) };
        leaves.push(leaf);
        y += h;
        if (tr && tr.rows.length) {   // the tree hangs under its step, each level a little further in, on a thin spine of its own
          const at = new Map([[lkey, { x: lx, y: ly, h: h - COL.gapLeaf }]]);
          for (const r of tr.rows) {
            const ry = y + SUB.rowH / 2, rx = lx + r.depth * SUB.indent, rw = lw - r.depth * SUB.indent;
            const n = subNode(r, leaf, rx, ry, rw, f, st);
            subs.push(n);
            at.set(r.key, n);
            const p = at.get(r.parent), px = p.x + 10, py = p.y + (p.h || SUB.rowH - 6) / 2;
            subEdges.push({ d: 'M' + px + ' ' + py + ' V' + (ry - 6) + ' Q' + px + ' ' + ry + ',' + (px + 6) + ' ' + ry + ' H' + rx, state: n.state, thin: true, sub: true, to: r.key,
              ...(r.node.best ? { best: true } : {}) });
            y += SUB.rowH;
          }
          y += 4;
        }
        if (i === lastLane) y += COL.bandPad;
      }
      if (more > 0) { leaves.push({ id: 'l:' + f.id + ':more', key: 'f:' + f.id + '|more', parent: 'f:' + f.id, kind: 'more', x: lx, y: y + COL.rowH / 2, w: lw, state: 'todo', more, floor: f }); y += COL.rowH; }
      const lanes = leaves.filter(l => l.lane);
      if (lanes.length) bands.push({ id: 'b:' + f.id, x: lx - COL.bandPad, y: lanes[0].y - lanes[0].h / 2 + COL.gapLeaf / 2 - COL.bandPad,
        w: lw + COL.bandPad * 2, h: lanes.at(-1).y + lanes.at(-1).h / 2 - lanes[0].y + lanes[0].h / 2 - COL.gapLeaf + COL.bandPad * 2,
        lanes: lanes.length, live: Boolean(f.steps.swarmLive), scope: f.steps.swarmScope || '', run: f.steps.swarmRun || null, done: Boolean(f.steps.swarmDone), roles: Array.isArray(f.steps.swarmRoles) ? f.steps.swarmRoles : [], floor: f });
      nodes.push({ id: 'f:' + f.id, key: 'f:' + f.id, parent: 'root', kind: 'floor', x, y: fy, w: COL.w, state, floor: f, ...(lanes.length ? { swarm: lanes.length } : {}),
        done: f.steps.steps.filter(st => st.state === 'done').length, total: f.steps.steps.length, column: true });
      // the root's branch drops into the top of the column; a floor's steps hang off a spine down its left edge
      const cx = x + COL.w / 2, k = COL.gapY / 2;
      edges.push({ d: 'M' + (width / 2) + ' ' + rootBottom + ' C' + (width / 2) + ' ' + (rootBottom + k) + ',' + cx + ' ' + (floorTop - k) + ',' + cx + ' ' + floorTop, state, to: 'f:' + f.id, trunk: true });
      for (const l of leaves) {
        nodes.push(l);
        const r = Math.min(COL.radius, l.y - fb);
        edges.push({ d: 'M' + spine + ' ' + fb + ' V' + (l.y - r) + ' Q' + spine + ' ' + l.y + ',' + (spine + r) + ' ' + l.y + ' H' + lx, state: l.state, to: l.key,
          ...(l.lane ? { swarm: true, live: Boolean(f.steps.swarmLive) && l.state === 'doing' } : {}) });
      }
      nodes.push(...subs); edges.push(...subEdges);
      bottom = Math.max(bottom, y);
    });
    return { nodes, edges, bands, width, height: bottom + COL.pad, columns: true };
  }
  // ---- 横向泳道（2026-12-15 用户：「还是太挤了，信息太多看不过来，不够直观……让用户一眼能看出来哪些在干活，哪些在蜂群，
  // 在做什么，还有什么等待做，还有几步要做」「或许横着来放会好一点」「缩小到一定程度细小模块自动隐藏，放大到一定程度再展示出来」）.
  // The main area's 白板 reads like a departure board: on top, four big numbers (几层在干活 · 蜂群几路在跑 · 几件等你 · 还剩几步);
  // under them a row per floor, read left to right in the order of the work: 做完了 → 正在干活 → 等你拍板 → 还要做. Done and
  // to-do steps are small chips (more than three stack into 「+N」); what is being worked on is a card saying who and what; a swarm is one
  // framed group in 正在干活 with a cell per lane. How much shows depends on the zoom (semantic zoom, levelOf):
  //   far  (< 60%)  each floor is one segmented bar (a segment per step, in its state's colour) and the one thing it is on;
  //   mid           the board above, every branch folded into its one-line summary;
  //   near (≥ 125%) every branch opens under its card or lane, done and to-do piles fan out.
  const LANE = { pad: 16, headW: 196, gap: 24, tallyH: 84, labelH: 30, rowGap: 18, rowPad: 10, headH: 64, mini: 34, card: 60, sumH: 20, cell: 54,
    bandTop: 26, bandPad: 8, pile: 3, trackW: 720, farH: 120, farHeadW: 340, farTally: 160, W: { done: 172, now: 316, wait: 252, todo: 176 }, nearNow: 392 };
  // narrow (the 白板 in the side panel, 2026-12-16): each floor reads down instead of across: its name on top, then 等你拍板,
  // 正在干活, 还要做, 做完了, each a small label over its cards, all one width (fullW), a little in from the floor's left edge (indent)
  const LANE_NARROW = { fullW: 404, indent: 14, secGap: 6 };
  const NARROW_ORDER = ['wait', 'now', 'todo', 'done'];
  const COLS = [['done', '做完了'], ['now', '正在干活'], ['wait', '等你拍板'], ['todo', '还要做']];
  const levelOf = s => (s < 0.6 ? 'far' : s >= 1.25 ? 'near' : 'mid');
  // how tall a card or a lane comes out: its name, who and how far, the one-line summary of its split, its own setting
  const cardH = st => 14 + 16 * (1 + (hasSubLine(st) ? 1 : 0) + (liveBasisOf(st) ? 1 : 0) + (Array.isArray(st.tree) && st.tree.length ? 1 : 0) + (st.tag ? 1 : 0))
    + (Array.isArray(st.tree) && st.tree.length ? 8 : 0) + (st.run || st.check ? 26 : 0);   // the 头像 · 模型 · 强度 row (step-flow.js)
  const colOf = st => (st.state === 'done' ? 'done' : st.state === 'doing' ? 'now' : st.state === 'wait' || st.state === 'stuck' ? 'wait' : 'todo');
  // The line under 「路蜂群在跑」: how many lanes the swarms split the work into, how many are done (「蜂群共分 6 路 · 5 路做完」).
  function swarmSub(t) {
    return (t.swarms > 1 ? t.swarms + ' 个蜂群共分 ' : '蜂群共分 ') + t.swarmLanes + ' 路' + (t.swarmDone ? ' · ' + t.swarmDone + ' 路做完' : '');
  }
  // what the whole project is at, counted once for the numbers on top
  function tallyOf(list) {
    const steps = list.flatMap(f => f.steps.steps);
    const working = list.filter(f => f.steps.steps.some(s => s.state === 'doing')).length;
    const lanes = list.flatMap(f => f.steps.steps.filter(s => s.lane > 0));
    const others = list.flatMap(f => (Array.isArray(f.steps.swarmList) ? f.steps.swarmList : []).filter(x => !x.current && x.live && Array.isArray(x.lanes)));
    const swarms = list.reduce((k, f) => k + (f.steps.steps.some(s => s.lane > 0) ? 1 : 0), 0) + others.length;
    // 在跑的路数和每组蜂群头上写的「3 / 4 路在跑」是同一个数（蜂群自己报的），不是数在做的步骤
    const running = list.reduce((k, f) => k + (f.steps.swarmLive && Array.isArray(f.steps.swarmRun) ? f.steps.swarmRun[0] || 0 : f.steps.steps.filter(s => s.lane > 0 && s.state === 'doing').length), 0);
    return { working, floors: list.length, swarms, lanes: running + others.reduce((k, x) => k + (Array.isArray(x.run) ? x.run[0] || 0 : x.lanes.filter(l => l.state === 'doing').length), 0),
      swarmLanes: lanes.length + others.reduce((k, x) => k + x.lanes.length, 0),
      swarmDone: lanes.filter(l => l.state === 'done').length + others.reduce((k, x) => k + x.lanes.filter(l => l.state === 'done').length, 0),
      wait: steps.filter(s => s.state === 'wait' || s.state === 'stuck').length, left: steps.filter(s => s.state !== 'done').length,
      done: steps.filter(s => s.state === 'done').length, total: steps.length,
      waitOn: (steps.find(s => s.state === 'wait' || s.state === 'stuck') || {}).name || '' };
  }
  function laneLayout(floors, root = {}, opts = {}) {
    const level = opts.level || 'mid';
    // narrow: the 白板 in the side panel (2026-12-16), slimmer columns so 正在干活 and 等你拍板 are in view beside the floor's name
    const narrow = Boolean(opts.narrow);
    const L = narrow ? { ...LANE, ...LANE_NARROW, headW: LANE_NARROW.fullW + LANE_NARROW.indent, W: { done: LANE_NARROW.fullW, now: LANE_NARROW.fullW, wait: LANE_NARROW.fullW, todo: LANE_NARROW.fullW }, nearNow: LANE_NARROW.fullW } : LANE;
    const list = inFocus((floors || []).filter(f => f && f.id && f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length), opts.focus).slice(0, MAX_MAP_FLOORS);
    if (!list.length) return null;
    const near = level === 'near', topY = L.pad + L.tallyH;
    const nodes = [], edges = [], bands = [], rows = [];
    const tally = tallyOf(list);
    const headX = L.pad, firstX = narrow ? L.pad + L.indent : L.pad + L.headW + L.gap;
    if (level === 'far') {
      let y = L.pad + L.farTally;
      const fx = L.pad + L.farHeadW + L.gap * 2;
      for (const f of list) {
        const steps = f.steps.steps, state = toneOf(steps), mid = y + L.farH / 2;
        const on = steps.find(s => s.state === 'wait' || s.state === 'stuck') || steps.find(s => s.state === 'doing') || steps.find(s => s.state === 'todo');
        rows.push({ y, h: L.farH, floor: f });
        nodes.push({ id: 'f:' + f.id, key: 'f:' + f.id, parent: 'root', kind: 'floor', x: headX, y: mid, w: L.farHeadW, state, floor: f, column: true,
          done: steps.filter(s => s.state === 'done').length, total: steps.length, ...(steps.some(s => s.lane > 0) ? { swarm: steps.filter(s => s.lane > 0).length } : {}) });
        nodes.push({ id: 't:' + f.id, key: 't:' + f.id, parent: 'f:' + f.id, kind: 'track', x: fx, y: mid, w: L.trackW, state, floor: f,
          segs: steps.map(s => ({ state: STATE[s.state] ? s.state : 'todo', lane: s.lane > 0, name: s.name })), on });
        y += L.farH + L.rowGap;
      }
      return { nodes, edges, bands, rows, labels: [], tally, level, lanes: true, width: fx + L.trackW + L.pad, height: y - L.rowGap + L.pad };
    }
    // the columns any floor has something in (an empty one takes no room)
    const sorted = list.map(f => {
      const steps = f.steps.steps.slice(0, MAX_LEAVES);
      const swarmOn = steps.some(s => s.lane > 0 && LIVE.has(s.state));
      const col = { done: [], now: [], wait: [], todo: [] }, swarm = [];
      steps.forEach((st, i) => { if (st.lane > 0 && swarmOn) swarm.push([st, i]); else col[colOf(st)].push([st, i]); });
      // the floor's other swarms that are running (each /swarm request is its own swarm, with its own lanes)
      const list = Array.isArray(f.steps.swarmList) ? f.steps.swarmList : [];
      const others = list.filter(x => !x.current && x.live && Array.isArray(x.lanes) && x.lanes.length);
      return { f, steps, col, swarm, others, many: (swarm.length ? 1 : 0) + others.length, current: list.find(x => x.current) || null,
        more: f.steps.steps.length - steps.length };
    });
    const widthOf = c => (c === 'now' && near ? L.nearNow : L.W[c]);
    const present = COLS.filter(([c]) => sorted.some(r => r.col[c].length || (c === 'now' && r.swarm.length) || (c === 'todo' && r.more > 0)));
    const colX = {};
    let x = firstX;
    for (const [c] of present) { colX[c] = x; if (!narrow) x += widthOf(c) + L.gap; }
    const width = narrow ? L.pad * 2 + L.indent + L.fullW : x - L.gap + L.pad;
    const all = list.flatMap(f => f.steps.steps);
    const nameOf = Object.fromEntries(COLS);
    // across: one row of column names over every floor; down: each floor's sections carry their own (with that floor's count)
    const labels = narrow ? [] : present.map(([c, text]) => ({ col: c, x: colX[c], w: widthOf(c), text, n: all.filter(s => colOf(s) === c).length }));
    let y = topY + (narrow ? 4 : L.labelH);
    for (const { f, steps, col, swarm, others, many, current, more } of sorted) {
      const top = y + L.rowPad, placed = [], extra = [];
      const leafOf = (st, i, c, cx, cy, w, h, more2 = {}) => {
        const lkey = 'f:' + f.id + '|' + (st.part || st.name);
        const tr = stepTree(st, lkey, { ...opts, all: near });
        const leaf = { id: 'l:' + f.id + ':' + i, key: lkey, parent: 'f:' + f.id, kind: 'leaf', x: cx, y: cy, w, h, state: STATE[st.state] ? st.state : 'todo', step: st, floor: f,
          facts: factsOf(st).length, col: c, ...(st.lane > 0 ? { lane: st.lane } : {}), ...(tr ? { tree: tr } : {}), ...more2 };
        placed.push([i, leaf]);
        return leaf;
      };
      // the tree under a card or a lane, only at 细节: one row per open branch, each level a little further in
      const hang = (leaf, x0, w0, yy) => {
        if (!near || !leaf.tree || !leaf.tree.rows.length) return yy;
        const at = new Map([[leaf.key, { x: x0, y: leaf.y, h: leaf.h }]]);
        for (const r of leaf.tree.rows) {
          const ry = yy + SUB.rowH / 2, rx = x0 + r.depth * SUB.indent, rw = w0 - r.depth * SUB.indent;
          const n = subNode(r, leaf, rx, ry, rw, f, leaf.step);
          extra.push(n); at.set(r.key, n);
          const p = at.get(r.parent), px = p.x + 10, py = p.y + (p.h || SUB.rowH - 6) / 2;
          edges.push({ d: 'M' + px + ' ' + py + ' V' + (ry - 6) + ' Q' + px + ' ' + ry + ',' + (px + 6) + ' ' + ry + ' H' + rx, state: n.state, thin: true, sub: true, to: r.key,
            ...(r.node.best ? { best: true } : {}) });
          yy += SUB.rowH;
        }
        return yy + 4;
      };
      const ends = [top + L.headH];
      // down (narrow): the sections follow one another under the floor's name, each opening with its label
      let cursor = top + L.headH + L.secGap;
      const startOf = c => { if (!narrow) return top; labels.push({ col: c, x: colX[c], y: cursor, w: L.fullW, text: nameOf[c], n: countIn(c) }); return cursor + L.labelH - 6; };
      const endOf = yy => { if (narrow) cursor = yy + L.secGap; };
      const countIn = c => (c === 'now' ? col.now.length + swarm.length : col[c].length) + (c === 'todo' ? Math.max(0, more) : 0);
      const has = c => Boolean(colX[c]) && (!narrow || countIn(c) > 0 || (c === 'now' && others.length > 0));
      // 做完了 / 还要做: small chips; more than three stack into 「+N」 (the oldest done ones, the farthest to-do ones)
      const chips = c => {
        const items = col[c], pk = c + ':' + f.id, w = L.W[c];
        const piled = items.length > L.pile && !near && !(opts.pile || {})[pk];
        const keep = piled ? (c === 'done' ? items.slice(-(L.pile - 1)) : items.slice(0, L.pile - 1)) : items;
        const rest = piled ? items.filter(it => !keep.includes(it)) : [];
        let yy = startOf(c);
        const pile = () => {
          extra.push({ id: 's:' + pk + '|pile', key: pk + '|pile', parent: 'f:' + f.id, kind: 'pile', x: colX[c], y: yy + L.mini / 2, w, h: L.mini - 6,
            state: c === 'done' ? 'done' : 'todo', pile: rest.length, of: pk, names: rest.map(([st]) => st.name).join('、'), floor: f, depth: 1, col: c });
          yy += L.mini;
        };
        if (piled && c === 'done') pile();
        for (const [st, i] of keep) { leafOf(st, i, c, colX[c], yy + L.mini / 2, w, L.mini - 6, { mini: true }); yy += L.mini; }
        if (piled && c === 'todo') pile();
        if (c === 'todo' && more > 0) { extra.push({ id: 'l:' + f.id + ':more', key: 'f:' + f.id + '|more', parent: 'f:' + f.id, kind: 'more', x: colX[c], y: yy + L.mini / 2, w, state: 'todo', more, floor: f }); yy += L.mini; }
        ends.push(yy); endOf(yy);
      };
      // 正在干活 / 等你拍板: a card each — what it is, who is on it, how far; a split step adds its one-line summary
      const cards = c => {
        const w = widthOf(c);
        let yy = startOf(c);
        // 蜂群：一个蜂群一组，一路一行；一层几个蜂群就叠几组（在看的这条在前），各自写明是哪一条、几路在跑
        const group = (n, title, scope, live, run, rows) => {
          const t0 = yy;
          yy += L.bandTop;
          const cw = w - L.bandPad * 2, cx = colX[c] + L.bandPad;
          rows(cx, cw);
          yy += L.bandPad;
          bands.push({ id: 'b:' + f.id + ':' + n, x: colX[c], y: t0, w, h: yy - t0, lanes: 0, live, scope, run, roles: [], floor: f, flat: true,
            index: n, count: many, title });
          yy += 12;
        };
        if (c === 'now' && swarm.length) group(0, current?.title || '', f.steps.swarmScope || '', Boolean(f.steps.swarmLive), f.steps.swarmRun || null, (cx, cw) => {
          for (const [st, i] of swarm) {
            const h = cardH(st) + 4;
            const leaf = leafOf(st, i, colOf(st), cx, yy + h / 2, cw, h - 4, { cell: true });
            yy = hang(leaf, cx, cw, yy + h);
          }
        });
        if (c === 'now') others.forEach((sw, k) => group(k + 1, sw.title, sw.scope, true, sw.run, (cx, cw) => {
          for (const l of sw.lanes.filter(x => x.label !== '空闲槽位')) {
            const r = { key: 'sw:' + f.id + ':' + (sw.request || k) + '|' + l.key, depth: 1, node: l, parent: 'f:' + f.id, open: false, kids: 0 };
            const h = 14 + 16 * (l.who || l.detail ? 2 : 1) + 4;
            const n = subNode(r, { id: 'f:' + f.id }, cx, yy + h / 2, cw, f, { name: l.label, state: l.state });
            extra.push({ ...n, h: h - 4, lane: true, cell: true, col: colOf(l) });
            yy += h;
          }
        }));
        for (const [st, i] of col[c]) {
          const h = cardH(st) + 10;
          const leaf = leafOf(st, i, c, colX[c], yy + h / 2, w, h - 8);
          yy = hang(leaf, colX[c], w, yy + h);
        }
        ends.push(yy); endOf(yy);
      };
      for (const c of narrow ? NARROW_ORDER : ['done', 'todo', 'now', 'wait']) if (has(c)) (c === 'done' || c === 'todo' ? chips : cards)(c);
      const h = Math.max(...ends) - y + L.rowPad;
      const state = toneOf(f.steps.steps), hy = top + L.headH / 2;
      rows.push({ y, h, floor: f });
      nodes.push({ id: 'f:' + f.id, key: 'f:' + f.id, parent: 'root', kind: 'floor', x: headX, y: hy, w: L.headW, state, floor: f, column: true,
        done: f.steps.steps.filter(s => s.state === 'done').length, total: f.steps.steps.length, ...(swarm.length ? { swarm: swarm.length } : {}), ...(many > 1 ? { swarms: many } : {}) });
      // the thread the row is read along: from the floor to its last column, done part drawn solid
      if (narrow) edges.push({ d: 'M' + (headX + 4) + ' ' + (top + L.headH - 4) + ' V' + (Math.max(...ends) - 4), state: 'todo', rail: true });
      else edges.push({ d: 'M' + (headX + L.headW) + ' ' + hy + ' H' + (width - L.pad), state: 'todo', rail: true });
      if (!narrow && colX.done && col.done.length) edges.push({ d: 'M' + (headX + L.headW) + ' ' + hy + ' H' + colX.done, state: 'done', rail: true });
      // leaves in the order of the work (the chat's step list, the e2e tests), then the piles and the branches
      nodes.push(...placed.sort((a, b) => a[0] - b[0]).map(p => p[1]), ...extra);
      y += h + L.rowGap;
    }
    return { nodes, edges, bands, rows, labels, tally, level, lanes: true, ...(narrow ? { narrow: true } : {}), width, height: y - L.rowGap + L.pad };
  }
  // A branch: a smooth S from the right edge of one node to the left edge of the next (a column map gives its own path).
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
  function webLayout(floors, root = {}, opts = {}) {
    const list = inFocus((floors || []).filter(f => f && f.id && f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length), opts.focus).slice(0, MAX_MAP_FLOORS);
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
    const treeOpen = (key, kids) => (openKeys['tree:' + key] !== undefined ? Boolean(openKeys['tree:' + key]) : liveTree(kids));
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
      const ask = p.list.some(t => t.needsUser), run = p.list.some(t => t.status === 'running');
      edges.push({ d: 'M' + ax + ' ' + ay + ' A' + (r1 * WEB.rx * k).toFixed(1) + ' ' + (r1 * WEB.ry * k).toFixed(1) + ' 0 0 ' + sweep + ' ' + bx + ' ' + by,
        state: ask ? 'wait' : run ? 'doing' : 'todo', hand: true, n: p.list.length, delay: h, ends: [ax, ay, bx, by], fl: p.from + ' ' + p.to,
        from: p.from, to: 'f:' + p.to,
        // what the two floors are passing each other, for the card that comes up on hover
        talk: { from: a.floor.name, to: b.floor.name, items: p.list.map(t => ({ text: t.text || '', kind: t.kind || '', status: t.status || '', ...(t.why ? { why: t.why } : {}), ...(t.needsUser ? { needsUser: true } : {}) })) } });
      h++;
    }
    const all = list.flatMap(f => f.steps.steps);
    const ry = solo ? WEB.pad / 2 + 24 : cy;   // one floor: the project's plate above it, a thread down to its floor
    if (solo) edges.push({ d: 'M' + cx + ' ' + ry + ' L' + cx + ' ' + cy, state: toneOf(all), trunk: true, to: 'f:' + list[0].id, fl: list[0].id });
    const rootW = webRootW(root && root.name);
    nodes.unshift({ id: 'root', key: 'root', kind: 'root', x: cx - rootW / 2, y: ry, w: rootW, state: toneOf(all), root });
    return { nodes, edges, bands, web: true, center: [cx, cy], slices, rIn: solo ? 0 : r1 * 0.55, rOut: rMax + 70, width: half * 2, height: cy + rMax * WEB.ry + 60 + WEB.pad };
  }
  const curve = e => { if (e.d) return e.d; const k = (e.x2 - e.x1) / 2; return 'M' + e.x1 + ' ' + e.y1 + ' C' + (e.x1 + k) + ' ' + e.y1 + ',' + (e.x2 - k) + ' ' + e.y2 + ',' + e.x2 + ' ' + e.y2; };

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
        fold: flags(v.fold), pile: flags(v.pile), focus: typeof v.focus === 'string' ? v.focus : null };
    } catch { return { pins: [], at: {}, view: null, fold: {}, pile: {}, focus: null }; }
  }
  function save(store, folder, board) {
    try { store?.setItem(keyOf(folder), JSON.stringify({ pins: board.pins.slice(-MAX_PINS), at: board.at, view: board.view || null,
      fold: board.fold || {}, pile: board.pile || {}, focus: board.focus || null })); } catch { /* only a convenience */ }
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
  // where a pinned card without a place goes: three abreast beside the 导图 (2026-12-15: the 进度 / 谁在干活 cards went, the map says it)
  // ox: how far right the 导图 reaches (the cards start beside it, not over it)
  // oy (the 白板 in the side panel, 2026-12-16): the cards go under the lanes instead, cols abreast, so a narrow panel reads down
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
  // The 蜂群分工 of one swarm, shown in the floor's 详情: the floor on top (it is the boss), its 协调者 under it, then a row per 执行者 and 检查者.
  function teamCard(f, i, sw = null) {
    const g = sw && sw.team ? { ...f, steps: { ...f.steps, team: sw.team } } : f;
    const members = teamOf(g);
    const boss = members.find(m => m.role === 'coordinator');
    if (!boss) return null;
    const body = el('div', 'wb-team');
    const top = el('div', 'wb-team-floor');
    top.append(el('b', null, f.name + (sw?.title ? ' ·「' + sw.title + '」' : '')), el('span', null, '上级 · ' + (g.steps.team.lead?.says || '')));
    const co = el('div', 'wb-team-boss');
    const coText = el('span', 'wb-team-text');
    coText.append(el('b', null, '协调者 · 听本层的'), el('span', null, boss.doing || ''));
    co.append(avatar(boss), coText);
    const crew = el('ul', 'wb-team-crew');
    for (const m of members) {
      if (m.role === 'coordinator') continue;
      const li = el('li', 'wb-team-m st-' + (m.state || 'todo'));
      const t = el('span', 'wb-team-text');
      t.append(el('b', null, m.name + (m.who ? ' · ' + m.who : '')), el('span', null, [m.task, m.doing].filter(Boolean).join(' · ')));
      li.append(avatar(m), t);
      crew.append(li);
    }
    body.append(top, co, crew);
    return [{ id: 'live:team:' + f.id + (sw?.request ? ':' + sw.request : ''), kind: 'live', title: '蜂群分工 · ' + f.name + (sw?.title ? ' · ' + sw.title : ''), team: i }, body];
  }

  // mapOnly: only the 导图 (the project's main area shows it first, stage.js), its view kept apart from the full board's ('map.board.<folder>')
  // withPins (2026-12-16 用户：「主区和白板是不是重复了」「合并之后做成侧栏」): the one 白板 of the side panel — the lanes and, under
  // them, what was pinned from the chat. It opens over the whole window from its 「铺满」 as the same board, not a second one.
  // Its view is kept apart ('side.board.<folder>'); the pins, their places and the folds of the two old boards come along the first time.
  function sideStore(real) {
    return {
      getItem: k => {
        const own = real.getItem('side.' + k);
        if (own) return own;
        try {
          const full = JSON.parse(real.getItem(k) || '{}'), map = JSON.parse(real.getItem('map2.' + k) || '{}');
          if (!full.pins && !map.fold) return null;
          return JSON.stringify({ pins: full.pins || [], at: full.at || {}, fold: map.fold || {}, pile: map.pile || {}, focus: map.focus || null });
        } catch { return null; }
      },
      setItem: (k, v) => real.setItem('side.' + k, v),
    };
  }
  function mount(host, { store = (typeof localStorage !== 'undefined' ? localStorage : null), onOpen = () => {}, onZoom = () => {}, onCommand = null, onRequest = null, onSwarm = null, mapOnly = false, withPins = false, web = false, minFit = 0, look = 'web' } = {}) {
    // look: how the web board is drawn, 'tower' (剖面, board-section.js: the computer) or 'web' (蛛网: the phone, and the computer when picked)
    const WEBMAP = ':is(.wb-map.is-web, .wb-map.is-tower)';
    if (mapOnly && store) { const real = store; store = withPins ? sideStore(real) : { getItem: k => real.getItem('map2.' + k), setItem: (k, v) => real.setItem('map2.' + k, v) }; }
    let folder = null, board = { pins: [], at: {}, view: null }, live = { floors: [] };
    let view = { x: 40, y: 40, s: 1 };
    let dragging = false, stale = false;   // a redraw while a card is held would drop it: wait for the hand to let go
    const root = el('div', 'wb');
    root.setAttribute('aria-label', '白板：钉上来的卡片可以自由拖动');
    const canvas = el('div', 'wb-canvas');
    const empty = el('p', 'wb-empty', '在聊天里点消息旁边的 📌，就能把它钉到这里，再随手摆放。');
    root.append(canvas);
    host.append(root);

    // the view: where the board sits under the window and how large; kept with the board
    function paint() {
      canvas.style.transform = 'translate(' + Math.round(view.x) + 'px,' + Math.round(view.y) + 'px) scale(' + view.s + ')';
      root.style.backgroundSize = (18 * view.s) + 'px ' + (18 * view.s) + 'px';
      root.style.backgroundPosition = Math.round(view.x) + 'px ' + Math.round(view.y) + 'px';
      onZoom(view.s);
      zoomLook();
      // 语义缩放：跨过一档就换一种画法（概览 / 标准 / 细节），旧的淡出、新的淡入
      if (mapOnly && !web && shown && levelOf(view.s) !== shown && !relevel) relevel = requestAnimationFrame(() => { relevel = 0; if (root.isConnected) { shifting = true; render(); } });
    }
    let shown = null, relevel = 0, shifting = false, handSeq = 0;
    // 远近两种看法（2026-12-18 用户在四个蛛网升级里都选了，先做这个）: on the web, under 0.62 the board is read from afar, the way a map
    // app does it: the project, the floors and the swarm knots keep their size on screen (scaled back up by --inv) and every step
    // shrinks to a dot in its colour; zooming in brings the cards back. The switch fades (board-float.css), the size follows the wheel.
    const FAR = 0.62;
    function zoomLook() {
      if (!web) return;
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
      else { const map = canvas.querySelector(WEBMAP); if (map) flyTo(boxTarget(map.offsetLeft, map.offsetTop, map.offsetLeft + map.offsetWidth, map.offsetTop + map.offsetHeight, 1.1, Math.max(ZMIN, minFit))); }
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
      if (look === 'tower' && web && root.clientHeight && aspectOf() !== drawnAspect) render();   // the tower takes the window's own proportions
      const cards = [...canvas.querySelectorAll('.wb-card, .wb-map')];
      if (!cards.length) { view = { x: 40, y: 40, s: 1 }; paint(); keepView(); return; }
      let x0 = Infinity, y0 = Infinity, x1 = 0, y1 = 0;
      for (const c of cards) { x0 = Math.min(x0, c.offsetLeft); y0 = Math.min(y0, c.offsetTop); x1 = Math.max(x1, c.offsetLeft + c.offsetWidth); y1 = Math.max(y1, c.offsetTop + c.offsetHeight); }
      const r = root.getBoundingClientRect(), pad = mapOnly ? 28 : 48;
      const sw = (r.width - pad * 2) / Math.max(1, x1 - x0), sh = (r.height - pad * 2) / Math.max(1, y1 - y0);
      // the main area's map: across first, and never so small it cannot be read (a long one scrolls down instead)
      // 主区的白板「全部看见」停在「标准」一档（不小于 0.62）：一层层、一步步都在；更小的概览要自己缩或点「概览」
      if (web) {   // the web: all of it, in the middle of the window
        view = boxTarget(x0, y0, x1, y1, 1.1, Math.max(ZMIN, minFit));   // minFit: a phone keeps it readable and lets you pan to the rest
        // held at minFit (it does not all fit): the project itself in the middle, the floors around it a pan away
        const natural = Math.min(1.1, (r.width - pad * 2) / Math.max(1, x1 - x0), (r.height - pad * 2) / Math.max(1, y1 - y0));
        const hub = minFit && view.s > natural && canvas.querySelector('.wb-node.k-root');
        if (hub) {
          let hx = hub.offsetLeft + hub.offsetWidth / 2, hy = hub.offsetTop + hub.offsetHeight / 2;
          for (let p = hub.offsetParent; p && p !== canvas && canvas.contains(p); p = p.offsetParent) { hx += p.offsetLeft; hy += p.offsetTop; }
          view = { x: r.width / 2 - hx * view.s, y: r.height / 2 - hy * view.s, s: view.s };
        }
        view.fit = true;   // still 全部看见: a new size of the window, or a floor more, fits again; a pan or a zoom of your own ends it
        paint(); keepView(); return;
      }
      const s = zoomOf(mapOnly ? Math.max(narrowNow ? 0.6 : 0.62, Math.min(1.1, sw, Math.max(sh, Math.min(sw, 0.8)))) : Math.min(1.25, sw, sh));
      const tall = (y1 - y0) * s > r.height - pad * 2;
      const wide = (x1 - x0) * s > r.width - pad * 2;   // a board wider than the area starts at its left edge, where each row is named
      view = { x: wide && mapOnly ? pad - x0 * s : (r.width - (x1 - x0) * s) / 2 - x0 * s, y: tall || mapOnly ? pad - y0 * s : (r.height - (y1 - y0) * s) / 2 - y0 * s, s };   // the main area's map reads from the top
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
        if (web && !moved && ev.type === 'pointerup') {   // a click on the empty part of a slice: in on that floor; on the middle or outside: back out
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
    // the side panel is narrow, the window wide: the lanes slim down in the one and widen in the other, and change when it is resized
    const NARROW_BELOW = 900;
    let narrowNow = false, drawnAspect = 0;
    const aspectOf = () => (root.clientHeight > 80 ? Math.round(((root.clientWidth - 28) / (root.clientHeight - 28)) * 100) / 100 : 0);
    if (withPins && typeof ResizeObserver === 'function') new ResizeObserver(() => {
      const w = root.clientWidth;
      if (web && look === 'tower' && w > 0 && aspectOf() !== drawnAspect && canvas.childElementCount) { render(); if (view.fit || !board.view) fit(); }
      else if (w > 0 && (w < NARROW_BELOW) !== narrowNow) render();
      else if (w > 0 && !board.view && !fitted && canvas.childElementCount) { fitted = true; fit(); }
    }).observe(root);
    function mindMap() {
      // 横向泳道（PR 314，用户在「层层细分」讨论串要的横向、一眼看清）；2026-12-16 用户选「统一用横向泳道」：铺满的白板也用它。
      // mapLayout（横着长的导图）和 columnLayout（书目录式竖排，PR 310）留着不用
      shown = levelOf(view.s);
      narrowNow = withPins && root.clientWidth > 0 && root.clientWidth < NARROW_BELOW;
      // (2026-12-17 用户：「白板可以做成蛛网样式的」) the floating 白板 draws the web; laneLayout stays for anything that asks for lanes
      const lay = web && look === 'tower' && window.BoardSection ? window.BoardSection.layout(live.floors, live.root || {}, { focus: board.focus || null, fold: board.fold || {}, aspect: (drawnAspect = aspectOf()) })
        : web ? webLayout(live.floors, live.root || {}, { focus: board.focus || null, fold: board.fold || {} })
        : laneLayout(live.floors, live.root || {}, { fold: board.fold || {}, pile: board.pile || {}, focus: board.focus || null, level: shown, narrow: narrowNow });
      if (!lay) return null;
      const box = el('div', 'wb-map' + (lay.tower ? ' is-tower' : lay.web ? ' is-web' : '') + (lay.columns ? ' is-columns' : '') + (lay.lanes ? ' is-lanes lv-' + lay.level : '') + (lay.narrow ? ' is-narrow' : ''));
      box.style.left = MAP.pad + 'px'; box.style.top = MAP.pad + 'px';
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
        path.setAttribute('d', curve(e));
        if (e.to) path.dataset.to = e.to;
        if (e.fl) path.dataset.fl = e.fl;
        path.setAttribute('class', 'wb-edge ' + e.state + (e.thin ? ' thin' : '') + (e.trunk ? ' trunk' : '') + (e.swarm ? ' swarm' : '') + (e.live ? ' live' : '') + (e.sub ? ' sub' : '') + (e.best ? ' best' : '') + (e.rail ? ' rail' : '') + (e.hand ? ' hand' : '') + (e.zone ? ' zone z' + (e.depth || 0) : '') + (e.twig ? ' twig' : ''));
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
            const bead = el('span', 'wb-hand-bead ' + e.state);   // the message itself, carried from one floor to the other
            bead.style.offsetPath = "path('" + curve(e) + "')";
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
            c.setAttribute('class', 'wb-hand-end ' + (end ? 'to ' : 'from ') + e.state);
            c.style.setProperty('--d', String(e.delay || 0));
            svg.append(c);
          }
        }
        svg.append(path);
        if (hit) svg.append(hit);
      }
      for (const r of lay.rows || []) {   // 泳道：每层一行，底下一条浅色的道
        const z = el('div', 'wb-row t-' + (r.floor.template || 'build'));
        z.style.top = r.y + 'px'; z.style.height = r.h + 'px'; z.style.width = lay.width + 'px';
        box.append(z);
      }
      if (lay.tally) box.append(tallyStrip(lay));
      for (const l of lay.labels || []) {
        const z = el('div', 'wb-col-label c-' + l.col);
        z.style.left = l.x + 'px'; z.style.top = (l.y ?? LANE.pad + LANE.tallyH) + 'px'; z.style.width = l.w + 'px';
        z.append(el('span', null, l.text), el('b', null, String(l.n)));
        box.append(z);
      }
      for (const band of lay.bands || []) {   // behind the lines and the nodes
        if (band.hub) continue;   // 蛛网里蜂群的结：画在线上面，见 swarmHub
        const z = el('div', 'wb-band' + (band.live ? ' live' : '') + (band.hall ? ' is-hall' : '') + (band.done && !band.live ? ' done' : ''));
        if (band.hall) { z.dataset.fl = band.floor.id; z.style.setProperty('--up', String(band.up)); }
        z.dataset.floor = 'f:' + band.floor.id;
        z.style.left = band.x + 'px'; z.style.top = band.y + 'px'; z.style.width = band.w + 'px'; z.style.height = band.h + 'px';
        const [on, cap] = band.run || [0, 0];
        if (band.flat) {   // 横向泳道里的一组：左边「蜂群 ①「是哪一条」· 怎么分」，右边一排小格「3 / 4 路在跑」
          const head = el('span', 'wb-swarm-head');
          const name = el('span', 'wb-swarm-name');
          name.append(el('b', null, '蜂群' + (band.count > 1 ? ' ' + '①②③④⑤⑥'[band.index] : '')), ...(band.title ? [el('span', 'wb-swarm-title', '「' + band.title + '」')] : []),
            ...(band.scope ? [el('span', 'wb-swarm-scope', band.scope)] : []));
          const run = el('span', 'wb-swarm-run');
          const pips = el('span', 'wb-swarm-pips');
          for (let i = 0; i < Math.min(cap, 8); i++) pips.append(el('i', i < on ? 'on' : ''));
          run.append(pips, el('span', null, band.live && cap ? on + ' / ' + cap + ' 路在跑' : band.done ? '蜂群完成' : '待命'));
          head.append(name, run);
          z.append(head);
          z.classList.add('is-flat');
          z.title = (band.title ? '「' + band.title + '」' : '这条需求') + '的蜂群' + (cap ? '，最多 ' + cap + ' 路同时' : '') + '；一路一行，亮着的在跑';
          box.append(z);
          continue;
        }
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
      if (lay.web) {
        box.style.setProperty('--cx', lay.center[0] + 'px'); box.style.setProperty('--cy', lay.center[1] + 'px');
        box.addEventListener('pointerover', e => { if (!e.target.closest('.wb-hand-hit')) hoverFloor(e.target.closest('.wb-node[data-fl], .wb-hub[data-fl]')?.dataset.fl || null); });
        box.addEventListener('pointerleave', () => hoverFloor(null));
      }
      for (const band of lay.bands || []) if (band.hub) box.append(swarmHub(band));
      for (const n of lay.nodes) box.append(mapNode(n));
      box._width = lay.width;
      box._layout = lay;
      return box;
    }
    // 递单线悬停（2026-12-18 用户：「鼠标移上去要显示层与层之间在交流什么信息」）：一张玻璃小卡跟着鼠标，
    // 上面是 问的那层 → 办的那层，下面一单一行：什么单（数据 / 文献 / 实验 / 核对）、说了什么、为什么、办到哪了；这条线停下来亮着，别的线淡下去
    const HAND_KIND = { data: '要数据', literature: '查文献', experiment: '跑实验', check: '核对' };
    const HAND_STATE = { asked: '刚递过去', accepted: '接了', running: '在办' };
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
          top.append(el('span', 'wb-hand-tip-kind', HAND_KIND[t.kind] || '递单'), el('span', 'wb-hand-tip-state', t.needsUser ? '等你点头' : HAND_STATE[t.status] || ''));
          row.append(top, el('div', 'wb-hand-tip-text', t.text));
          if (t.why) row.append(el('div', 'wb-hand-tip-why', t.why));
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
    // the four numbers on top: what the whole project is at, before reading a single card
    function tallyStrip(lay) {
      const t = lay.tally, strip = el('div', 'wb-tally');
      strip.style.left = LANE.pad + 'px'; strip.style.top = LANE.pad + 'px'; strip.style.width = (lay.width - LANE.pad * 2) + 'px';
      const items = [
        ['doing', t.working, '层在干活', t.floors > 1 ? '共 ' + t.floors + ' 层' : ''],
        // (12th CartPole run) 「共 6 路」 did not say of what: the lanes the swarms split the work into, and how many of them are done
        ...(t.swarmLanes ? [['swarm', t.lanes, '路蜂群在跑', swarmSub(t)]] : []),
        ['wait', t.wait, '件等你', t.wait ? t.waitOn + (t.wait > 1 ? ' 等' : '') : '没有要你管的'],
        ['todo', t.left, '步还没做完', '已做完 ' + t.done + ' / ' + t.total],
      ];
      for (const [k, num, word, sub] of items) {
        const it = el('div', 'wb-tally-item k-' + k + (num ? ' on' : ''));
        const big = el('span', 'wb-tally-num', String(num));
        if (k === 'swarm' && num) { const dots = el('span', 'wb-tally-dots'); for (let i = 0; i < Math.min(num, 8); i++) dots.append(el('i')); big.append(dots); }
        it.append(big, el('span', 'wb-tally-word', word), el('span', 'wb-tally-sub', sub));
        strip.append(it);
      }
      const bar = el('span', 'wb-tally-bar');
      bar.style.setProperty('--p', String(t.total ? t.done / t.total : 0));
      strip.append(bar);
      return strip;
    }
    // 花费：几层加起来，同一家 AI 合成一段
    function sumCost(list) {
      const out = { runs: 0, tokens: 0, ms: 0, by: [] }, by = new Map();
      for (const c of list) {
        if (!c || !c.runs) continue;
        out.runs += c.runs; out.tokens += c.tokens || 0; out.ms += c.ms || 0;
        for (const b of c.by || []) { const x = by.get(b.ai) || { ai: b.ai, runs: 0, tokens: 0, ms: 0 }; x.runs += b.runs; x.tokens += b.tokens || 0; x.ms += b.ms || 0; by.set(b.ai, x); }
      }
      out.by = [...by.values()].sort((a, b) => (b.tokens - a.tokens) || (b.runs - a.runs)).slice(0, 6);
      return out.runs ? out : null;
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
        i.title = (d.q ? d.q + '：' : '') + (own ? d.own + '（你的主意）' : (d.options[d.chosen] || '') + (kind === 'rec' ? '（照推荐）' : '（推荐的是' + (d.options[d.rec] || '—') + '）'));
        row.append(i);
      }
      if (all.length > 10) row.append(el('span', 'wb-picks-more', '+' + (all.length - 10)));
      row.setAttribute('aria-label', '拍过 ' + all.length + ' 次板，照推荐 ' + all.filter(d => d.chosen === d.rec).length + ' 次');
      return row;
    }
    function mapNode(n) {
      const b = el('button', 'wb-node k-' + n.kind + ' ' + n.state + (n.floor ? ' t-' + (n.floor.template || 'build') : '') + (opened === n.id ? ' is-open' : '') + (n.swarm ? ' is-swarm' : '') + (n.swarm && n.floor.steps.swarmLive ? ' live' : ''));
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
        const all = (live.floors || []).flatMap(f => f.steps?.steps || []);
        b.append(el('span', 'wb-node-name', (live.root && live.root.name) || '这个项目'), el('span', 'wb-node-sub', all.filter(s => s.state === 'done').length + ' / ' + all.length + ' 步做完'));
        const spent = window.StepFlow?.costRing?.(sumCost((live.floors || []).map(f => f.steps?.cost)), { size: 'small' });   // 整个项目的花费
        if (spent) b.append(spent);
        const asked = decisionDots(live.root && live.root.decisions);   // 聊天里答过的请你定夺（开工、合并、公开…）
        if (asked) b.append(asked);
        if (n.topped && window.Seal) b.append(window.Seal.make('cheng', { pressed: true }));   // 落成: every floor done, the seal goes on
      } else if (n.kind === 'floor') {
        b.append(el('span', 'wb-node-name', n.floor.name), el('span', 'wb-node-sub', (n.floor.steps.title ? n.floor.steps.title + ' · ' : '') + n.done + ' / ' + n.total));
        if (window.StepFlow) { b.classList.add('has-flow'); b.title = '步骤树'; }
        if (n.column) {   // a chapter plate: its share done as a hairline along the bottom
          const bar = el('span', 'wb-node-bar');
          bar.style.setProperty('--p', String(n.total ? n.done / n.total : 0));
          b.append(bar);
        }
        const ring = window.StepFlow?.costRing?.(n.floor.steps.cost, { size: 'small' });   // 这一层花了多少：一家 AI 一段
        if (ring) b.append(ring);
        const picks = decisionDots(n.floor.steps.decisions);
        if (picks) b.append(picks);
        if (n.swarms > 1) b.append(el('span', 'wb-node-swarm many live', n.swarms + ' 个蜂群在跑'));   // 横向泳道：一层几个蜂群，各自在「正在干活」里一组
        else {
          if (n.floor.steps.swarmShort) b.append(el('span', 'wb-node-swarm' + (n.floor.steps.swarmLive ? ' live' : ''), n.floor.steps.swarmShort));
          if (swarmsOf(n.floor).length > 1) b.append(el('span', 'wb-node-swarm', '共 ' + swarmsOf(n.floor).length + ' 个蜂群，各有协调者'));
        }
        if (n.floor.steps.swarmShort && !mapHasBand(n.floor)) {   // no 蜂群框 to carry the avatars: they go on the floor
          const crew = teamOf(n.floor);
          if (crew.length) { const row = el('span', 'wb-node-team'); for (const m of crew.slice(0, 8)) row.append(avatar(m)); b.append(row); }
        }
      } else if (n.kind === 'sub') {
        const x = n.node;
        if (n.cell) b.classList.add('is-cell', 'c-' + n.col);
        b.classList.add('d-' + n.depth);
        if (n.kids) b.append(fold(n.foldKey || n.key, n.open, n.kids));
        if (n.twig) b.classList.add('is-twig');
        if (n.twig && n.kids && !n.open) b.append(treeBeads(n.node.children, n.foldKey));
        else b.append(el('span', 'wb-node-dot'));
        b.append(el('span', 'wb-node-name', x.label));
        const sub = [x.who, x.detail].filter(Boolean).join(' · ');
        if (sub) b.append(el('span', 'wb-sub-detail', sub));
        if (n.best) b.append(el('span', 'wb-best', x.chosen ? '采用' : '最好'));
      } else if (n.kind === 'pile') {
        b.append(el('span', 'wb-pile-cards'), el('span', 'wb-node-name', '+' + n.pile + ' 个'), el('span', 'wb-sub-detail', n.names));
        b.title = '还有 ' + n.pile + ' 个：' + n.names + '。点一下全部展开';
      } else if (n.kind === 'track') {   // 概览：一层一条分段的条，一段一步；后面一句话：它在做什么
        const bar = el('span', 'wb-track');
        for (const g of n.segs) { const seg = el('i', g.state + (g.lane ? ' lane' : '')); seg.title = g.name + '：' + STATE[g.state]; bar.append(seg); }
        const on = n.on;
        b.append(bar, el('span', 'wb-node-name wb-track-on', on ? (on.state === 'doing' ? '在做 · ' : on.state === 'todo' ? '下一步 · ' : '等你 · ') + on.name : '都做完了'));
        b.title = '点一下放大看这一层';
      } else if (n.kind === 'more') {
        b.append(el('span', 'wb-node-name', '还有 ' + n.more + ' 步'));
        b.disabled = true;
      } else if (n.kind === 'fact') {
        b.append(el('span', 'wb-fact-k', n.fact.k || ''), el('span', 'wb-fact-v', n.fact.v));
      } else {
        const st = n.step;
        if (n.mini) b.classList.add('is-mini');
        if (n.cell) b.classList.add('is-cell');
        if (n.col) b.classList.add('c-' + n.col);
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
        const whoText = st.run && window.StepFlow && !n.mini ? '' : (lv?.who || st.who);
        const sub = [whoText, liveStep].filter(Boolean).join(' · ');
        // who runs it, with which model and how hard it thinks (step-flow.js), instead of only the AI's name
        if (st.run && window.StepFlow && !n.mini) { const r = el('span', 'wb-node-run'); r.append(...window.StepFlow.stepBadges(st, 'web|' + (n.floor?.id || '') + '|' + (st.part || st.name), { small: true })); b.append(r); }
        if (sub) b.append(el('span', 'wb-node-sub', sub));
        if (liveBasis && !n.mini) b.append(el('span', 'wb-node-basis', liveBasis));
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
        if (n.tree) {   // a step split up: one line of summary, a hairline of progress, and the chevron that unfolds it
          const t = el('span', 'wb-tree-sum');
          t.append(fold(n.key, n.tree.open, n.tree.summary.total), el('span', 'wb-tree-text', n.tree.summary.text));
          const bar = el('span', 'wb-tree-bar');
          bar.style.setProperty('--p', String(n.tree.summary.total ? n.tree.summary.done / n.tree.summary.total : 0));
          t.append(bar);
          b.append(t);
        }
        if (st.tag || n.facts) {
          const tags = el('span', 'wb-node-tags');
          if (n.facts) tags.append(el('span', 'wb-node-facts', n.facts + ' 条细节'));
          if (st.tag) tags.append(el('span', 'wb-node-tag', st.tag));
          b.append(tags);
        }
      }
      b.setAttribute('aria-label', b.textContent + (n.kind === 'leaf' || n.kind === 'sub' ? '，' + STATE[n.state] : '') + (best && !b.querySelector('.wb-best') ? '，最好的一路' : '') + (n.kind === 'shell' ? '' : n.kind === 'pile' ? '，点开全部展开' : '，点开看详情'));
      b.setAttribute('aria-expanded', String(opened === n.id));
      if (n.kind === 'shell') b.disabled = true;
      else if (n.kind !== 'more') {
        b.addEventListener('pointerdown', e => e.stopPropagation());   // a click on a node is not a pan of the board
        b.addEventListener('click', e => {
          e.stopPropagation();
          const chev = e.target.closest('.wb-fold, .wb-tree-beads');
          if (chev) { setFold(chev.dataset.key, chev.getAttribute('aria-expanded') !== 'true'); return; }
          if (n.kind === 'track') { zoomAt(0.9, e.clientX, e.clientY); return; }
          if (n.kind === 'pile') { board = { ...board, pile: { ...(board.pile || {}), [n.of]: true } }; save(store, folder, board); render(); return; }
          toggle(n, b);
        });
        if (n.kind === 'floor' && !web) b.addEventListener('dblclick', e => { e.stopPropagation(); setFocus(board.focus === n.floor.id ? null : n.floor.id); });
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
      if (!open) for (const k of Object.keys(board.pile || {})) if (k.startsWith(key)) { board.pile = { ...board.pile }; delete board.pile[k]; }   // a fold puts its piles back
      save(store, folder, board);
      render();
    }
    // 聚焦：只看一层（双击层，或详情里的「只看这一层」）；Esc 或「回到全部」回来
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
      if (n.kind === 'floor' && window.StepFlow) { close(); openFlow(n.floor.id, null, b); return; }
      if (n.kind === 'root' && window.StepFlow) { close(); return; }
      const target = n.kind === 'fact' ? n.leaf : n.id;   // a fact opens its step's 详情 (a row of a tree opens its own)
      if (opened === target) { close(); return; }
      opened = target;
      const nb = canvas.querySelector('.wb-node[data-node="' + CSS.escape(target) + '"]') || b;
      for (const x of canvas.querySelectorAll('.wb-node.is-open')) { x.classList.remove('is-open'); x.setAttribute('aria-expanded', 'false'); }
      nb.classList.add('is-open'); nb.setAttribute('aria-expanded', 'true');
      const node = n.kind === 'fact' ? canvas.querySelector('.wb-map')?._layout.nodes.find(x => x.id === target) : n;
      if (node) showDetail(node, nb);
    }
    // 步骤树（2026-12-17）：over the 白板, its own sheet, grown out of the floor's pill like the Dynamic Island (morph below).
    // On top a segmented control, one segment per floor; under it the floor's flow (StepFlow.render) with the clicked step's 详情.
    let flowOf = null, flowStep = null, flowSheet = null, flowSeg = null;
    const flowFloors = () => (live.floors || []).filter(f => f.steps && Array.isArray(f.steps.steps) && f.steps.steps.length)
      .map((f, i) => [f, i]).sort((a, b) => (a[0].level ?? a[1]) - (b[0].level ?? b[1]) || a[1] - b[1]).map(([f]) => f);   // in the order the work flows: 调研 → 研究 → 写作
    function openFlow(id, step = null, from = null) {
      const was = flowOf, opening = !flowSheet;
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
      const f = list.find(x => x.id === flowOf);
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
    function showDetail(n, b) {
      // a row of a step's tree reads like a step of its own: its name, who, where it stands, what it holds
      if (n.kind === 'sub') {
        const x = n.node;
        n = { ...n, kind: 'leaf', sub: n, step: { name: x.label, state: n.state, who: x.who, progressLabel: x.detail, facts: Array.isArray(x.facts) ? x.facts : [], tree: x.children, best: x.best } };
      }
      const head = el('header', 'wb-detail-head');
      const x = el('button', 'wb-card-act');
      x.type = 'button'; x.title = '关上'; x.setAttribute('aria-label', '关上详情');
      x.append(icon('x', '×'));
      x.addEventListener('click', close);
      let body = el('div', 'wb-detail-body');
      const about = st => (Array.isArray(st?.about) ? st.about : []).map(a => row(a.k, a.full || a.v));
      if (n.kind === 'root') {
        head.append(el('b', null, (live.root && live.root.name) || '这个项目'));
        for (const f of live.floors || []) body.append(...[row(f.name, f.steps?.lead || f.words || '')].filter(Boolean));
      } else if (n.kind === 'floor') {
        const st = n.floor.steps;
        head.append(el('b', null, n.floor.name + (st.title ? ' · ' + st.title : '')));
        body.append(...[row('现在', st.lead), row('进度', n.done + ' / ' + n.total + ' 步'), ...about(st), row('并行', st.swarm),
          ...(swarmsOf(n.floor).length > 1
            ? swarmsOf(n.floor).map((sw, k) => row('蜂群 ' + (k + 1), '「' + sw.title + '」' + (sw.current ? '（在看的这条）' : '') + '：' + (sw.team.members || []).map(m => m.name + (m.who ? '·' + m.who : '')).join('、')))
            : teamOf(n.floor).map(m => row(m.name, [m.who, m.task, m.doing].filter(Boolean).join(' · ')))), row('整条设定', st.tuning)].filter(Boolean));
      } else {
        const st = n.step, lv = liveOf(st), isActive = LIVE.has(st.state);
        head.append(el('span', 'wb-detail-state ' + n.state, STATE[n.state]), el('b', null, st.name));
        const when = st.state === 'done' && st.took != null ? '用了 ' + took(st.took) : st.since ? '从 ' + new Date(st.since).toTimeString().slice(0, 5) + ' 开始' : '';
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
        const acts = el('div', 'wb-detail-acts');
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
        if (acts.childElementCount) body.append(acts);
      }
      if (n.kind === 'floor') {
        const acts = el('div', 'wb-detail-acts');
        requestAct(acts, n.floor.steps.request, '在聊天里看');
        if (acts.childElementCount) body.append(acts);
      }
      // drawn, not written (board-detail.js); the rows above stay for a page without it
      if (window.BoardDetail) {
        const acts = body.querySelector('.wb-detail-acts');
        const when = n.kind === 'leaf' ? (n.step.state === 'done' && n.step.took != null ? '用了 ' + took(n.step.took) : n.step.since ? '从 ' + new Date(n.step.since).toTimeString().slice(0, 5) + ' 开始' : '') : '';
        body = window.BoardDetail.render(n, { live, when });
        body.classList.add('wb-detail-body');
        if (n.kind === 'leaf' && window.StepFlow && (n.step.run || n.step.check)) {   // 谁做 · 哪个模型 · 思考强度, drawn
          const r = el('div', 'wb-detail-run');
          r.append(...window.StepFlow.stepBadges(n.step, ''));
          body.prepend(r);
        }
        // 蜂群分工：每个蜂群一张小树，层（上级）→ 协调者 → 执行者、检查者（swarm-team.js）
        if (n.kind === 'floor') for (const [k, sw] of swarmsOf(n.floor).entries()) { const c = teamCard(n.floor, k, sw); if (c) body.append(c[1]); }
        const branches = branchList(n);
        if (branches) body.append(branches);
        if (acts) body.append(acts);
      }
      if (n.kind === 'floor') head.prepend(el('span', 'wb-detail-state ' + n.state, STATE[n.state] || ''));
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
      const w = Math.max(200, Math.min(window.BoardDetail ? (n.kind === 'floor' ? 420 : 380) : 300, seen.right - seen.left - 16));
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

    function card(item, body, index, ox = 0, oy = 0, cols = 3) {
      const c = el('article', 'wb-card' + (item.kind === 'decision' ? ' is-decision' : '') + (item.tone ? ' ' + item.tone : ''));
      c.dataset.id = item.id;
      c.tabIndex = 0;
      c.setAttribute('aria-roledescription', '可拖动的卡片');
      c.setAttribute('aria-label', (item.title || '卡片') + '，按方向键挪动');
      const p = placeOf(board, item.id, item.team ?? index, ox, oy, cols);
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
      c.append(head, body || el('p', 'wb-card-text', item.text || ''));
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
      if (web) lightFloor();
      const lay = map._layout, M = window.Motion;
      const calm = !M || M.calm() || typeof map.animate !== 'function';
      const first = seenFolder !== folder;
      const before = seen, now = new Map(lay.nodes.map(n => [n.key, n]));
      seen = new Map(lay.nodes.map(n => [n.key, { x: n.x, y: n.y, w: n.w, state: n.state }]));
      seenFolder = folder;
      const bandsSeen = lastBands;
      lastBands = new Set([...map.querySelectorAll('.wb-band')].map(z => z.dataset.floor));
      if (calm) { shifting = false; return; }
      if (shifting) { shifting = false; map.animate([{ opacity: 0, scale: 0.985 }, { opacity: 1, scale: 1 }], { duration: M.ms('base'), easing: M.ease('out') }); return; }
      if (lay.tower && first) {   // 剖面: the tower goes up storey by storey, then the furniture of each (board-section.css)
        map.classList.add('is-rising');
        setTimeout(() => map.classList.remove('is-rising'), M.ms('slow') * 4 + lay.storeys.length * M.ms('base'));
        return;
      }
      // something grew where it can't be seen: the view eases out to take it in (only on the main area's map, which has nothing else)
      if (!first && mapOnly) {
        const r = root.getBoundingClientRect();
        const out = lay.nodes.some(n => !before.has(n.key) && (() => { const y = MAP.pad + n.y, x = MAP.pad + n.x; const sx = view.x + x * view.s, sy = view.y + y * view.s;
          const half = ((n.h || 36) * view.s) / 2;
          return sx < 0 || sy - half < 0 || sx + n.w * view.s > r.width || sy + half > r.height - 8; })());
        if (out) { canvas.classList.add('is-easing'); fit(); setTimeout(() => canvas.classList.remove('is-easing'), slowMs()); }
      }
      const DEPTH = { root: 0, floor: 1, leaf: 2, more: 2, fact: 3 };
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
        const delay = first ? d * base * 0.7 + Math.min(k * 24, 360) : Math.min(k * base * 0.45, slow * 2) + (d >= 3 ? base * 0.5 : 0);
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
      if (replay) live = asOf(replay.i);   // 时间回放: the web as it was then (the rest of the board keeps the present)
      let map;
      try { map = mindMap(); } finally { live = real; }
      paintFocus();
      if (mapOnly && withPins) {
        // the lanes on top; under them a small 「钉上来的」 heading and the pinned cards, two abreast (or a line on how to pin)
        // the web is round: the pinned cards stand in a column to its right, not under it
        const side = Boolean(map && map._layout.web);
        const ox = side ? MAP.pad + map._layout.width + 40 : 0, oy = side ? MAP.pad + 40 : map ? MAP.pad + map._layout.height + 64 : 12;
        const nodes = [];
        if (board.pins.length || (map && !side)) {
          const hd = el('p', 'wb-pins-h', board.pins.length ? '钉 上 来 的 · ' + board.pins.length : '钉 上 来 的');
          hd.style.top = (oy - 34) + 'px';
          if (side) hd.style.left = ox + 'px';
          nodes.push(hd);
        }
        board.pins.forEach((p, i) => {
          const n = card(p, null, i, ox, oy, side ? 1 : 2);
          if (p.id === fresh) n.classList.add('is-arriving');
          nodes.push(n);
        });
        fresh = null;
        const hint = el('p', 'wb-empty is-under', map ? '在聊天里点消息旁边的 📌，就能把它钉到这里，再随手摆放。' : '各层开工后，这里会长出每一层、每一步；聊天里点 📌 钉上来的也在这里。');
        if (map) { hint.style.top = oy + 'px'; hint.style.left = '12px'; hint.style.right = 'auto'; hint.style.width = '468px'; }
        canvas.replaceChildren(...(map ? [map] : []), ...nodes, ...(board.pins.length || side ? [] : [hint]));
        if (map) grow(map); else fitted = false;
        reopen(map);
        paint();
        // fitted once it is on screen (it is drawn while it waits outside the page too)
        if (!board.view && (map || board.pins.length) && !fitted && root.isConnected && root.clientWidth) { fitted = true; requestAnimationFrame(() => root.isConnected && fit()); }
        return;
      }
      if (mapOnly) {
        canvas.replaceChildren(...(map ? [map] : [el('p', 'wb-empty', '各层开工后，这里会长出每一层、每一步。')]));
        if (map) grow(map); else fitted = false;   // the next map that grows gets fitted again
        reopen(map);
        paint();
        if (!board.view && map && !fitted) { fitted = true; requestAnimationFrame(() => root.isConnected && fit()); }
        return;
      }
      const ox = map ? map._width : 0;
      const nodes = [];
      board.pins.forEach((p, i) => {
        const n = card(p, null, i, ox);
        if (p.id === fresh) n.classList.add('is-arriving');
        nodes.push(n);
      });
      fresh = null;
      empty.style.left = (12 + (ox ? ox + 48 : 0)) + 'px';   // the hint sits beside the 导图, not across it
      canvas.replaceChildren(...(map ? [map] : []), ...nodes, ...(board.pins.length ? [] : [empty]));
      if (map) grow(map);
      reopen(map);
      paint();
    }
    // ---- 时间回放（2026-12-18 用户选的第四项）--------------------------------------------------------------------------------------------
    // The board keeps, per project, a short film of what the web looked like each time something changed (the steps and their
    // states, which swarms ran, which handoffs were open), the last 300 changes. A bar along the bottom of the board plays it back:
    // ▶ grows the web again from the first frame to now (new steps grow out of their floors as they did, grow() above), or drag the
    // knob to any moment. Ticks mark when a swarm started (indigo), a handoff went out (teal) and you decided something (a diamond).
    const HIST_MAX = 300;
    let hist = [], replay = null, playing = 0;
    const histKey = () => 'hist.' + (folder || '');
    const stepKey = st => String(st.part || st.name || '');
    function loadHist() {
      try { const v = JSON.parse(store?.getItem(histKey()) || '[]'); hist = Array.isArray(v) ? v.filter(x => x && Number.isFinite(x.t) && Array.isArray(x.f)).slice(-HIST_MAX) : []; } catch { hist = []; }
      replay = null; stopPlay(); ticksOf = null; paintReplay();
    }
    function frameOf(floors) {
      return (floors || []).filter(f => f && f.id && f.steps && Array.isArray(f.steps.steps)).map(f => [f.id, f.steps.steps.map(st => [stepKey(st), st.state]), f.steps.swarmLive ? 1 : 0,
        (Array.isArray(f.steps.swarmList) ? f.steps.swarmList : []).filter(x => x && !x.current && x.live).map(x => String(x.request || x.title || '')),
        (Array.isArray(f.handoffs) ? f.handoffs : []).map(t => t && t.to).filter(Boolean)]);
    }
    function record() {
      if (!web || !folder) return;
      const f = frameOf(live.floors);
      if (!f.length) return;
      const last = hist[hist.length - 1];
      if (last && JSON.stringify(last.f) === JSON.stringify(f)) return;
      hist.push({ t: Date.now(), f });
      if (hist.length > HIST_MAX) hist = hist.slice(-HIST_MAX);
      ticksOf = null;
      try { store?.setItem(histKey(), JSON.stringify(hist)); } catch { /* only a convenience */ }
      paintReplay();
    }
    function asOf(i) {   // the floors as they were at frame i
      const fr = hist[i];
      if (!fr) return live;
      const by = new Map(fr.f.map(x => [x[0], x])), seen = d => !Number.isFinite(d?.at) || d.at <= fr.t;
      const floors = (live.floors || []).filter(f => by.has(f.id)).map(f => {
        const [, steps, swarm, others, hands] = by.get(f.id), states = new Map(steps);
        const kept = (f.steps.steps || []).filter(st => states.has(stepKey(st))).map(st => {
          const state = states.get(stepKey(st)), out = { ...st, state };
          if (state === 'todo') { delete out.tree; delete out.children; }
          return out;
        });
        return { ...f, handoffs: (Array.isArray(f.handoffs) ? f.handoffs : []).filter(t => (hands || []).includes(t.to)),
          steps: { ...f.steps, steps: kept, swarmLive: Boolean(swarm), decisions: (f.steps.decisions || []).filter(seen),
            swarmList: (Array.isArray(f.steps.swarmList) ? f.steps.swarmList : []).filter(x => x && (x.current || (others || []).includes(String(x.request || x.title || '')))) } };
      });
      return { ...live, floors, root: { ...(live.root || {}), decisions: ((live.root || {}).decisions || []).filter(seen) } };
    }
    const NS_SVG = 'http://www.w3.org/2000/svg';
    const icon = d => { const g = document.createElementNS(NS_SVG, 'svg'); g.setAttribute('viewBox', '0 0 16 16'); g.setAttribute('aria-hidden', 'true'); const p = document.createElementNS(NS_SVG, 'path'); p.setAttribute('d', d); g.append(p); return g; };
    const reBar = el('div', 'wb-replay');
    reBar.hidden = true;
    const rePlay = el('button', 'wb-replay-play');
    rePlay.type = 'button';
    rePlay.setAttribute('aria-label', '回放这张网是怎么长出来的');
    rePlay.append(icon('M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z'), icon('M4.5 3h2.2v10H4.5zM9.3 3h2.2v10H9.3z'));
    const reTrack = el('div', 'wb-replay-track'), reTicks = el('div', 'wb-replay-ticks'), reFill = el('i', 'wb-replay-fill'), reKnob = el('span', 'wb-replay-knob');
    reTrack.append(reTicks, reFill, reKnob);
    reTrack.setAttribute('role', 'slider'); reTrack.setAttribute('aria-label', '回到哪一刻'); reTrack.tabIndex = 0;
    const reWhen = el('span', 'wb-replay-when');
    reBar.append(rePlay, reTrack, reWhen);
    reBar.addEventListener('pointerdown', e => e.stopPropagation());
    reBar.addEventListener('wheel', e => e.stopPropagation());
    root.append(reBar);
    let ticksOf = null;
    const clock = t => { const d = new Date(t), now = new Date(), p = n => String(n).padStart(2, '0');
      return (d.toDateString() === now.toDateString() ? '' : (d.getMonth() + 1) + '-' + d.getDate() + ' ') + p(d.getHours()) + ':' + p(d.getMinutes()); };
    function paintTicks() {
      const n = hist.length, out = [];
      for (let i = 1; i < n; i++) {
        const a = new Map(hist[i - 1].f.map(x => [x[0], x])), b = hist[i].f;
        let swarm = false, hand = false;
        for (const x of b) {
          const y = a.get(x[0]);
          if (x[2] && !(y && y[2])) swarm = true;
          if ((x[3] || []).some(r => !(y ? y[3] || [] : []).includes(r))) swarm = true;
          if ((x[4] || []).some(r => !(y ? y[4] || [] : []).includes(r))) hand = true;
        }
        if (swarm) out.push(['swarm', i]);
        if (hand) out.push(['hand', i]);
      }
      const ds = [...((live.root || {}).decisions || []), ...(live.floors || []).flatMap(f => f.steps?.decisions || [])].filter(d => Number.isFinite(d?.at) && d.at >= hist[0].t);
      for (const d of ds) { let i = 0; while (i + 1 < n && hist[i + 1].t <= d.at) i++; out.push(['pick', i]); }
      reTicks.replaceChildren(...out.map(([k, i]) => { const t = el('i', 'wb-tick ' + k); t.style.left = (100 * i / Math.max(1, n - 1)) + '%'; return t; }));
      ticksOf = n;
    }
    function paintReplay() {
      const n = hist.length;
      reBar.hidden = !web || n < 2;
      if (reBar.hidden) return;
      if (ticksOf !== n) paintTicks();
      const p = replay ? replay.i / (n - 1) : 1;
      reBar.style.setProperty('--p', p.toFixed(4));
      reWhen.textContent = replay ? clock(hist[replay.i].t) : '现在';
      reTrack.setAttribute('aria-valuetext', reWhen.textContent);
      reBar.classList.toggle('is-past', Boolean(replay));
      rePlay.classList.toggle('is-playing', Boolean(playing));
      root.classList.toggle('is-replay', Boolean(replay));
    }
    function goTo(i) {
      const n = hist.length, j = Math.max(0, Math.min(n - 1, Math.round(i)));
      const next = j >= n - 1 ? null : { i: j };
      if ((next && replay && next.i === replay.i) || (!next && !replay)) return;
      replay = next;
      render();
      paintReplay();
    }
    function stopPlay() { clearInterval(playing); playing = 0; rePlay.classList.remove('is-playing'); }
    rePlay.addEventListener('click', () => {
      if (playing) { stopPlay(); return; }
      const n = hist.length;
      if (n < 2) return;
      let i = replay ? replay.i : 0;
      if (!replay) goTo(0);
      const every = Math.max(260, Math.min(900, 9000 / n));
      playing = setInterval(() => { i++; goTo(i); if (i >= n - 1) stopPlay(); }, every);
      paintReplay();
    });
    reTrack.addEventListener('pointerdown', e => {
      stopPlay();
      const at = ev => { const r = reTrack.getBoundingClientRect(); goTo(((ev.clientX - r.left) / Math.max(1, r.width)) * (hist.length - 1)); };
      reTrack.setPointerCapture?.(e.pointerId);
      reBar.classList.add('is-scrubbing');
      at(e);
      const up = () => { reBar.classList.remove('is-scrubbing'); reTrack.removeEventListener('pointermove', at); reTrack.removeEventListener('pointerup', up); reTrack.removeEventListener('pointercancel', up); };
      reTrack.addEventListener('pointermove', at); reTrack.addEventListener('pointerup', up); reTrack.addEventListener('pointercancel', up);
    });
    reTrack.addEventListener('keydown', e => {
      const d = { ArrowLeft: -1, ArrowRight: 1 }[e.key];
      if (!d) return;
      e.preventDefault(); e.stopPropagation(); stopPlay();
      goTo((replay ? replay.i : hist.length - 1) + d);
    });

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
        if (changed) { clearTimeout(keepTimer); folder = nextFolder; board = load(store, folder); view = board.view || { x: 40, y: 40, s: 1 }; fitted = false; lockFl = null; hotFl = null; if (web) loadHist(); }
        const sig = JSON.stringify(nextLive);
        if (!changed && sig === JSON.stringify(live) && canvas.childElementCount) return;
        live = nextLive || { floors: [] };
        record();
        const was = canvas.querySelector('.wb-map.is-tower')?.offsetHeight;
        render();
        if (was && view.fit && canvas.querySelector('.wb-map.is-tower')?.offsetHeight !== was) fit();   // the tower grew: still all of it in sight
        paintReplay();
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
        if (!web || next === look) return;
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

  const api = { sideStore, webLayout, laneLayout, levelOf, tallyOf, treeRows, treeSummary, stepTree, columnLayout, mount, load, save, pin, unpin, clamp, placeOf, keyOf, zoomOf, mapLayout, bandTag };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Board = api;
  api.swarmSub = swarmSub;   // (kept off the line above, which other changes touch)
})();

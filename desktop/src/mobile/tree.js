'use strict';
// 手机白板：一个项目一棵树（2026-12-22 用户看过平面格子的楼「这个太丑了」、斜看的楼板「太普通了，要不树桩图？因为这个显示不出来蜂群」，按树状图画）。
// 树干从地里长起来，一层一根枝，1F 在最下面，左右错开；枝上一步一片叶：做完的是叶子，在做的是一颗亮着的果子（写着谁在做），
// 没开始的是小芽。蜂群从枝上同一点分出几根细枝，一路一根，在跑的那几根有光往上走；拆得更细的一路，枝头再分一次。
// 字在枝的下面，一层几行。整棵树只上下滑，不用拖、不用缩放。点一层或一片叶，步骤树从那一层里展开。
//
// 同一层同时做着几件（几个方向…，2026-12-26）：一件一根细枝，枝头是它的步骤；字里一件一行，点哪件开哪件的步骤树。
//
//   PhoneTree.layout(steps, more)  -> 一根枝上依次长什么：[{ kind: 'step' | 'swarm', t: 0..1, rooms: [{ step, i, state }] }]（纯函数，node 里可测）
//   PhoneTree.mount(host, { onWait(floorId) }) -> { update(id, data), openFloor(id), close() }
//     data: 动作 board 给的 { floors, root }（renderer/board-feed.js，和电脑同一份喂法）
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PhoneTree = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const STATES = new Set(['done', 'doing', 'wait', 'stuck', 'todo']);
  const WORDS = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
  const st = s => (STATES.has(s) ? s : 'todo');
  const ROWS = 4;   // 一层先露几件，其余收成「还有 n 个」
  const feed = () => window.BoardFeed;
  // a floor with several lines of work, as the bough draws it: each line a lane, its steps (those around where it is) at the lane's end
  function asLanes(floor) {
    if (!floor?.lines?.length) return floor;
    const f = feed().asSteps(floor);
    return { ...f, steps: { ...f.steps, steps: f.steps.steps.map((s, i) => { const at = Math.max(0, Math.min(s.tree.findIndex(k => k.state !== 'done') - 2, s.tree.length - 5)); return { ...s, lane: i + 1, tree: s.tree.slice(at, at + 5) }; }) } };
  }
  const MAX = 12, LANES = 8;   // more than this on one bough: the ones around where the work is are drawn (every step is still in the step tree)

  // What grows on a floor's bough, from the trunk outward, in the order it is done. Lanes of one swarm that stand side by side spring
  // from one point; `more` are the floor's other swarms ({ lanes }), which have no steps of their own here.
  function layout(steps, more = []) {
    let out = [];
    const list = (Array.isArray(steps) ? steps : []).map((step, i) => ({ step, i, state: st(step.state) }));
    const swarm = list.filter(r => r.step.lane > 0).length > 1;
    for (const r of list) {
      const last = out[out.length - 1];
      if (swarm && r.step.lane > 0 && last && last.kind === 'swarm') last.rooms.push(r);
      else out.push({ kind: swarm && r.step.lane > 0 ? 'swarm' : 'step', rooms: [r] });
    }
    for (const x of more) out.push({ kind: 'swarm', rooms: x.lanes.map(l => ({ step: l, i: -1, state: st(l.state) })) });
    if (out.length > MAX) {
      const live = out.findIndex(s => s.rooms.some(r => r.state !== 'done'));
      const from = Math.max(0, Math.min(live < 0 ? out.length : live - 4, out.length - MAX));
      out = out.slice(from, from + MAX);
    }
    const n = out.length;
    out.forEach((s, k) => {
      const t = n === 1 ? .72 : .26 + .72 * k / (n - 1);
      s.t = s.kind === 'swarm' ? Math.max(.4, Math.min(.6, t)) : t;   // a fan needs air on both sides
    });
    // steps that a swarm was moved past keep their order around it
    out.forEach((s, k) => { if (s.kind === 'step') { const before = out.slice(0, k).filter(x => x.kind === 'swarm').at(-1), after = out.slice(k).find(x => x.kind === 'swarm'); if (before) s.t = Math.max(s.t, before.t + .1); if (after) s.t = Math.min(s.t, after.t - .06 * (out.indexOf(after) - k)); } });
    return out;
  }
  // the lamp over a floor: what needs you first, then what is stuck, then what is being done
  function toneOf(floor) {
    const s = (floor.steps?.steps || []).map(x => st(x.state));
    if (floor.tone === 'ask' || s.includes('wait')) return 'wait';
    if (s.includes('stuck')) return 'stuck';
    if (s.includes('doing')) return 'doing';
    return s.length && s.every(x => x === 'done') ? 'done' : 'todo';
  }

  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = String(text); return n; };
  const NS = 'http://www.w3.org/2000/svg';
  function draw(d, cls, box = '0 0 24 24') {
    const s = document.createElementNS(NS, 'svg'), p = document.createElementNS(NS, 'path');
    s.setAttribute('viewBox', box); s.setAttribute('aria-hidden', 'true'); s.setAttribute('class', cls);
    p.setAttribute('d', d); s.append(p);
    return s;
  }
  const part = (tag, cls) => { const n = document.createElementNS(NS, tag); n.setAttribute('class', cls); return n; };
  const F = n => Math.round(n * 10) / 10;
  const cubic = (p, t) => { const u = 1 - t; return [0, 1].map(k => u * u * u * p[0][k] + 3 * u * u * t * p[1][k] + 3 * u * t * t * p[2][k] + t * t * t * p[3][k]); };
  // a branch: a line that gets thinner, drawn as the shape it is
  function limb(at, wide, cls, n = 26) {
    const left = [], right = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n, [x, y] = at(t), [ax, ay] = at(Math.max(0, t - .02)), [bx, by] = at(Math.min(1, t + .02)), l = Math.hypot(bx - ax, by - ay) || 1, w = wide(t) / 2;
      left.push(F(x - (by - ay) / l * w) + ' ' + F(y + (bx - ax) / l * w));
      right.push(F(x + (by - ay) / l * w) + ' ' + F(y - (bx - ax) / l * w));
    }
    const p = part('path', cls);
    p.setAttribute('d', 'M' + left.join('L') + 'L' + right.reverse().join('L') + 'Z');
    return p;
  }
  const line = (p, cls) => { const n = part('path', cls); n.setAttribute('d', 'M' + p[0].map(F).join(' ') + 'C' + p.slice(1).map(q => q.map(F).join(' ')).join(' ')); return n; };
  const disc = ([x, y], r, cls) => { const c = part('circle', cls); c.setAttribute('cx', F(x)); c.setAttribute('cy', F(y)); c.setAttribute('r', r); return c; };
  // a leaf with its stalk at [x, y], pointing along `a` (0 = right, a quarter turn = up)
  function leaf([x, y], a, len, cls) {
    const c = Math.cos(a), s = -Math.sin(a), at = (u, v) => F(x + c * u - s * v) + ' ' + F(y + s * u + c * v), p = part('path', cls);
    p.setAttribute('d', 'M' + at(0, 0) + 'C' + at(len * .3, -len * .42) + ' ' + at(len * .72, -len * .36) + ' ' + at(len, 0) + 'C' + at(len * .72, len * .3) + ' ' + at(len * .3, len * .36) + ' ' + at(0, 0) + 'Z');
    return p;
  }
  const UP = 'M12 19V5M6 11l6-6 6 6', DOWN = 'M12 5v14M6 13l6 6 6-6';

  // topOf(floor): a node of the page's own above a floor's steps (the experiment's number and curve: lab.js), or null
  function mount(host, { onWait = null, topOf = null } = {}) {
    const M = window.Motion;
    const tree = el('div', 'tw');
    host.append(tree);
    let shown = null, data = null, seen = new Map(), flow = null;

    // ---- one step: a leaf, a fruit or a bud at the end of its stalk ----
    function leafOf(r, floor, at, a, size) {
      const s = r.step, g = part('g', 'tw-room is-' + r.state + (s.best ? ' is-best' : ''));
      const own = r.i >= 0;
      if (own) {
        g.dataset.key = floor.id + '|' + r.i + '|' + (s.part || s.name);
        g.dataset.state = r.state;
      }
      g.setAttribute('role', 'button');
      g.setAttribute('tabindex', '0');
      g.setAttribute('aria-label', (s.name || '蜂群的一路') + '，' + WORDS[r.state] + (s.run ? '，' + s.run.ai : ''));
      const tip = [at[0] + Math.cos(a) * size * .8, at[1] - Math.sin(a) * size * .8];
      g.append(disc(tip, 13, 'tw-hit'));
      if (r.state === 'done') g.append(leaf(at, a, size * 1.9, 'tw-leaf'));
      else if (r.state === 'todo') g.append(disc(tip, F(size * .36), 'tw-bud'));
      else {
        // the fruit is the AI at work: its own mark (ai-face.js), a plain fruit when nobody is written down or it is too small to read
        const face = s.run && size > 7.5 ? window.AiFace?.svg(s.run.ai) : null, r = face ? size * 1.35 : size;
        g.append(disc(tip, F(r * 1.45), 'tw-glow'));
        if (face) {
          for (const [k, v] of [['x', tip[0] - r], ['y', tip[1] - r], ['width', 2 * r], ['height', 2 * r]]) face.setAttribute(k, F(v));
          face.style.width = face.style.height = F(2 * r) + 'px';   // the page's own size for icons would win over the attributes
          face.classList.add('tw-face');
          g.append(face);
        } else g.append(disc(tip, size, 'tw-fruit'));
      }
      const go = e => { e.stopPropagation(); if (s.line) openFlow(floor.id, null, s.line); else openFlow(floor.id, own ? r.i : null); };
      g.addEventListener('click', go);
      g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } });
      return g;
    }
    // ---- a swarm: twigs out of one point of the bough, a lane each; a lane split finer splits again at its end ----
    function fanOf(slot, floor, from, side, reach) {
      const g = part('g', 'tw-fan'), lanes = slot.rooms.slice(0, LANES), k = lanes.length;
      const wide = Math.min(2.3, .52 * (k - 1)), mid = Math.PI / 2 - side * .12, len = k > 5 ? 74 : 64;
      lanes.forEach((r, i) => {
        const a = mid + side * (wide / 2 - (k > 1 ? wide * i / (k - 1) : 0)), l = len * (k > 3 && i % 2 ? .8 : 1);
        const end = [from[0] + Math.cos(a) * l, from[1] - Math.sin(a) * l];
        end[0] = Math.max(reach[0], Math.min(reach[1], end[0]));
        const p = [from, [from[0] + side * 5, from[1] - l * .32], [end[0] - Math.cos(a) * l * .3, end[1] + Math.sin(a) * l * .34], end];
        g.append(limb(t => cubic(p, t), t => 2.8 - 1.5 * t, 'tw-wood', 14));
        if (r.state === 'doing') g.append(line(p, 'tw-sap'));
        const kids = (Array.isArray(r.step.tree) ? r.step.tree : []).slice(0, 5);
        kids.forEach((kid, j) => {
          const b = a + (kids.length > 1 ? .9 - 1.8 * j / (kids.length - 1) : .5), q = [end[0] + Math.cos(b) * 22, end[1] - Math.sin(b) * 22];
          g.append(line([end, end, [(end[0] + q[0]) / 2, (end[1] + q[1]) / 2], q], 'tw-thread'), disc(q, 3.2, 'tw-kid is-' + st(kid.state) + (kid.best ? ' is-best' : '')));
        });
        g.append(leafOf(r, floor, end, a, k > 5 ? 7 : 10));
      });
      return g;
    }
    // what the floor is on: the step that needs you, is stuck or is being done; else the next one, or that all of it is done
    function nowOf(floor, tone) {
      const steps = floor.steps?.steps || [], box = el('div', 'tw-now');
      const live = steps.filter(x => ['wait', 'stuck', 'doing'].includes(st(x.state)));
      const s = live.find(x => x.state === 'wait') || live.find(x => x.state === 'stuck') || live[0];
      if (!s) {
        const next = steps.find(x => st(x.state) === 'todo');
        box.append(el('span', 'tw-next', !steps.length ? floor.words || '待建' : tone === 'done' || !next ? '都做完了' : '接着 ' + next.name));
        return box;
      }
      box.append(el('span', 'tw-name', s.name));
      const liveStep = s.live?.step || s.progressLabel || '';
      const liveBasis = s.live?.basis || '';
      if (s.state === 'stuck') box.append(el('span', 'tw-lamp is-stuck', '卡住了'));
      else if (s.state === 'doing' && s.trouble?.quiet) box.append(el('span', 'tw-lamp', '重试中'));
      if (liveStep) box.append(el('span', 'tw-who', liveStep));
      if (liveBasis && liveBasis !== liveStep) box.append(el('span', 'tw-who', liveBasis));
      if (s.state !== 'stuck' && s.run) box.append(el('span', 'tw-who', [s.run.ai, s.run.model].filter(Boolean).join(' · ')));
      else if (s.state !== 'stuck' && !s.run && s.live?.who) box.append(el('span', 'tw-who', s.live.who));
      const more = live.length - 1;
      if (more > 0) box.append(el('span', 'tw-who', '另有 ' + more + ' 路同时在做'));
      return box;
    }
    // 一件一行：状态、名字、成绩（领先的是主色）；下面小字是走到哪一步
    const spread = new Set();
    const linesOf = floor => feed().pick(floor.lines, ROWS, spread.has(floor.id));
    function rowsOf(floor) {
      const box = el('div', 'tw-lines'), { shown, rest, spread: open } = linesOf(floor);
      for (const l of shown) {
        const b = el('button', 'tw-line is-' + l.state + (l.best ? ' is-lead' : ''));
        b.type = 'button';
        b.dataset.request = l.request;
        b.append(el('i'), el('span', 'tw-line-n', l.title), ...(l.score ? [el('b', '', window.LineCompare.worth(l.score))] : []), el('span', 'tw-line-w', [l.words, l.steps.swarmShort].filter(Boolean).join(' · ')));
        b.addEventListener('click', e => { e.stopPropagation(); openFlow(floor.id, null, l.request); });
        box.append(b);
      }
      if (rest || open) {
        const b = el('button', 'tw-more', rest ? '还有 ' + rest + (floor.template === 'research' ? ' 个方向' : ' 件') : '收起');
        b.type = 'button';
        b.addEventListener('click', e => { e.stopPropagation(); if (rest) spread.add(floor.id); else spread.delete(floor.id); paint(false); });
        box.append(b);
      }
      return box;
    }
    // how much lower the next bough starts, so the rows have their room
    const extra = floor => { if (!floor.lines?.length) return 0; const { shown, rest, spread: open } = linesOf(floor); return shown.length * 40 + (rest || open ? 28 : 0) - 24; };
    function floorOf(whole, floors) {
      const floor = asLanes(whole), all = whole.lines?.length ? feed().allSteps(whole) : null;
      const steps = floor.steps?.steps || [], tone = toneOf(floor);
      const box = el('section', 'tw-floor is-' + tone + (steps.length ? '' : ' is-shell'));
      box.dataset.floor = floor.id;
      box.addEventListener('click', () => openFlow(floor.id));
      const words = el('div', 'tw-words');
      const head = el('button', 'tw-head');
      head.type = 'button';
      head.disabled = !steps.length;
      const [, no, name] = /^(\d+F)\s*(.*)$/.exec(floor.name) || [null, '', floor.name];
      if (no) head.append(el('span', 'tw-no', no));
      head.append(el('b', null, name || floor.name));
      if (steps.length) head.append(el('span', 'tw-count', (all || steps).filter(x => x.state === 'done').length + '/' + (all || steps).length));
      words.append(head, all ? rowsOf(whole) : nowOf(floor, tone));
      const row = el('div', 'tw-extra');
      if (tone === 'wait') {
        const ask = el('button', 'tw-ask', '等你拿主意');
        ask.type = 'button';
        ask.setAttribute('aria-label', floor.name + '有事等你拿主意');
        ask.addEventListener('click', e => { e.stopPropagation(); onWait?.(floor.id); });
        row.append(ask);
      }
      // 你在这一层拍过的板：一颗一颗小菱形（实心 = 照推荐，空心 = 你另选的）
      const picks = (floor.steps?.decisions || []).slice(-6);
      if (picks.length) {
        const line = el('span', 'tw-picks');
        line.setAttribute('role', 'img');
        line.setAttribute('aria-label', '你在这一层拍过 ' + floor.steps.decisions.length + ' 次板');
        for (const d of picks) line.append(el('i', d.chosen === d.rec ? '' : 'is-own'));
        row.append(line);
      }
      // 层间递单：往哪一层递，等你点头的橙色
      for (const t of (floor.handoffs || []).slice(-2)) {
        const to = floors.findIndex(f => f.id === t.to), from = floors.indexOf(whole);
        if (to < 0) continue;
        const chip = el('span', 'tw-hand' + (t.needsUser ? ' is-wait' : ''));
        chip.append(draw(to < from ? UP : DOWN, 'tw-hand-i'), document.createTextNode((/^\d+F/.exec(floors[to].name) || [floors[to].name])[0]));
        chip.setAttribute('aria-label', '递单给' + floors[to].name + (t.text ? '：' + t.text : ''));
        row.append(chip);
      }
      // 蜂群：在跑几路，共几路（每个蜂群一枚）
      const swarms = (floor.steps?.swarmList || []).filter(x => x && Array.isArray(x.lanes) && x.lanes.length > 1).slice(0, 3);
      for (const x of swarms) row.append(el('span', 'tw-swarm' + (x.live ? ' is-live' : ''), '⬢ ' + (x.live ? x.run[0] + '/' : '') + (x.run[1] || x.lanes.length) + ' 路'));
      if (!swarms.length && floor.steps?.swarmRun?.[1] > 1) row.append(el('span', 'tw-swarm' + (floor.steps.swarmLive ? ' is-live' : ''), '⬢ ' + (floor.steps.swarmLive ? floor.steps.swarmRun[0] + '/' : '') + floor.steps.swarmRun[1] + ' 路'));
      const cost = window.StepFlow?.costRing(floor.steps?.cost);
      if (cost) { const c = el('span', 'wb-node-run'); c.append(cost); row.append(c); }
      if (row.childElementCount) words.append(row);
      box.append(words);
      return box;
    }

    // ---- the tree: a trunk, a bough for each floor from the ground up, right and left in turn; each floor's words hang under its bough ----
    const GAP = 128, CROWN = 156, ROOT = 126;
    function treeOf(floors) {
      const W = Math.max(280, Math.min(420, host.clientWidth || 340)), n = floors.length, up = floors.slice().reverse(), more = up.map(extra), H = CROWN + ROOT + GAP * Math.max(0, n - 1) + more.reduce((a, b) => a + b, 0), foot = H - 14;
      const svg = part('svg', 'tw-tree');
      svg.setAttribute('viewBox', '0 0 ' + W + ' ' + H);
      const cx = n > 1 ? W / 2 : W * .3, rise = k => H - ROOT - GAP * k - more.slice(0, k + 1).reduce((a, b) => a + b, 0), top = rise(Math.max(0, n - 1)) - 40;
      const sway = y => cx + 5 * Math.sin((foot - y) / 84) + (n % 2 ? -1 : 1) * 16 * ((foot - y) / (foot - top)) ** 9;   // where the trunk is at a height; its tip leans away from the last bough
      const shade = part('ellipse', 'tw-ground');
      for (const [k, v] of [['cx', cx], ['cy', foot + 1], ['rx', 74], ['ry', 5]]) shade.setAttribute(k, v);
      const trunk = limb(t => { const y = foot + (top - foot) * t; return [sway(y), y]; }, t => 14 * (1 - t) + .8 + 15 * Math.exp(-t * (foot - top) / 11), 'tw-wood tw-trunk', 60);
      svg.append(shade);
      const boughs = [], tall = [];
      up.forEach((whole, k) => {
        const floor = asLanes(whole), side = k % 2 ? -1 : 1, y = rise(k), x = sway(y), long = (side > 0 ? W - x : x) - 20;
        const p = [[x, y + 7], [x + side * long * .22, y - 8], [x + side * long * .5, y - 50], [x + side * long, y - 56]];
        const steps = floor.steps?.steps || [], swarms = (floor.steps?.swarmList || []).filter(s => s && !s.current && Array.isArray(s.lanes) && s.lanes.length > 1).slice(0, 2);
        const slots = layout(steps, swarms), g = part('g', 'tw-bough is-' + toneOf(floor) + (steps.length ? '' : ' is-shell'));
        g.dataset.floor = floor.id;
        g.style.transformOrigin = F(x) + 'px ' + F(y) + 'px';
        g.append(line(p, 'tw-reach'), limb(t => cubic(p, t), t => 7.5 - 5.6 * t, 'tw-wood'));
        const reach = side > 0 ? [x + 20, W - 14] : [14, x - 20];
        slots.forEach((slot, j) => {
          const at = cubic(p, slot.t);
          if (slot.kind === 'swarm') { g.append(fanOf(slot, floor, at, side, reach)); return; }
          const r = slot.rooms[0], up = j % 2 === 0 || slot.t < .34 || !['done', 'todo'].includes(r.state), last = slot.t > .95;
          const a = last ? (side > 0 ? .25 : Math.PI - .25) : (up ? 1 : -1) * (side > 0 ? 1 : Math.PI - 1);
          const stalk = [at[0] + Math.cos(a) * (last ? 0 : 7), at[1] - Math.sin(a) * (last ? 0 : 7)];
          if (!last) { const to = [at[0] + Math.cos(a) * 12, at[1] - Math.sin(a) * 12]; g.append(line([at, at, to, to], 'tw-thread')); }
          g.append(leafOf(r, floor, stalk, a, slots.length > 8 ? 7.5 : 10));
        });
        g.addEventListener('click', () => openFlow(floor.id));
        boughs.push(g);
        const box = floorOf(whole, floors);
        box.classList.add(side > 0 ? 'on-right' : 'on-left');
        box.style.top = F(y + 6) + 'px';
        box.style.width = F((side > 0 ? W - x : x) - 18) + 'px';
        tall.push(box);
      });
      svg.append(...boughs, trunk);
      const pot = el('div', 'tw-stand');
      pot.style.width = W + 'px'; pot.style.height = H + 'px';
      pot.append(svg, ...tall);
      return { pot, trunk, boughs, words: tall, foot, cx };
    }

    function paint(first) {
      const top = host.scrollTop, before = seen, { pot, trunk, boughs, words, foot, cx } = treeOf(data.floors || []);
      tree.replaceChildren(pot);
      seen = new Map([...tree.querySelectorAll('.tw-room[data-key]')].map(b => [b.dataset.key, b.dataset.state]));
      if (first) {   // it grows: the trunk out of the ground, then bough after bough, then the leaves; the floor being worked on is in sight
        const hot = words.find(s => s.matches('.is-wait')) || words.find(s => s.matches('.is-stuck')) || words.find(s => s.matches('.is-doing'));
        host.scrollTop = hot ? Math.max(0, hot.offsetTop + hot.offsetHeight - host.clientHeight + 40) : host.scrollHeight;
        if (!M) return;
        const step = M.ms('stagger', 2.4);
        trunk.style.transformOrigin = F(cx) + 'px ' + foot + 'px';
        M.animate(trunk, [{ transform: 'scale(.6, 0)' }, { transform: 'none' }], { duration: 'slow', easing: 'out', fill: 'backwards' });
        boughs.forEach((g, i) => {
          M.animate(g, [{ opacity: 0, transform: 'scale(.3)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', delay: step * (i + 1), easing: 'spring', fill: 'backwards' });
          M.animate(words[i], [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', delay: step * (i + 1.6), easing: 'out', fill: 'backwards' });
        });
        return;
      }
      host.scrollTop = top;
      for (const b of tree.querySelectorAll('.tw-room[data-key]')) {   // a step that moved on opens: bud to fruit, fruit to leaf; the rest stands still
        if (before.get(b.dataset.key) === b.dataset.state) continue;
        M?.animate(b, [{ opacity: .2, transform: 'scale(.3)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', easing: 'spring' });
      }
    }

    // ---- 步骤树: grown out of the floor it belongs to (a clip that opens from that floor's box), and back into it ----
    const storey = id => tree.querySelector('.tw-floor[data-floor="' + CSS.escape(String(id)) + '"]');
    const withSteps = () => (data?.floors || []).filter(f => f.steps?.steps?.length).slice().reverse();   // 1F first
    function morph(sheet, id, open, done = () => {}) {
      const from = storey(id)?.getBoundingClientRect(), box = sheet.getBoundingClientRect();
      if (!M || M.calm() || !from || !box.height) return done();
      const clip = (t, b, r) => 'inset(' + t + 'px 0px ' + b + 'px 0px round ' + r + 'px)';
      const small = clip(Math.max(0, from.top - box.top), Math.max(0, box.bottom - from.bottom), 12), big = clip(0, 0, 22);
      sheet.classList.add('is-morph');
      const a = sheet.animate(open ? [{ clipPath: small, opacity: .4 }, { opacity: 1, offset: .3 }, { clipPath: big, opacity: 1 }] : [{ clipPath: big, opacity: 1 }, { opacity: 1, offset: .6 }, { clipPath: small, opacity: 0 }],
        { duration: M.ms(open ? 'slow' : 'exit', open ? 1.4 : 1.1), easing: M.ease(open ? 'spring' : 'in'), fill: 'both' });
      a.finished.then(() => { sheet.style.animation = 'none'; sheet.classList.remove('is-morph'); if (open) a.cancel(); done(); }, done);
    }
    function openFlow(id, step = null, line = null) {
      if (!withSteps().some(f => f.id === id) || !window.StepFlow) return false;
      const was = flow;
      if (was) { if (was.id !== id || line) was.line = line; was.id = id; was.step = step; paintFlow(); return true; }
      const sheet = el('div', 'sf-sheet tw-sheet');
      sheet.setAttribute('role', 'dialog');
      sheet.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
      host.parentNode.append(sheet);
      flow = { id, step, line, sheet };
      paintFlow();
      morph(sheet, id, true);
      return true;
    }
    function paintFlow() {
      const list = withSteps(), whole = list.find(x => x.id === flow.id);
      if (!whole) return close();
      const line = whole.lines?.length ? feed().lineOf(whole, flow.line) : null, f = line ? feed().lineFloor(whole, line) : whole;
      const { sheet } = flow, scroll = sheet.querySelector('.sf-sheet-body')?.scrollTop || 0;
      const at = f.id + (line ? '|' + line.request : ''), moved = sheet.dataset.at !== at, slid = moved && sheet.dataset.floor === f.id && line;
      const right = slid && whole.lines.findIndex(l => sheet.dataset.at === f.id + '|' + l.request) < whole.lines.indexOf(line);
      sheet.dataset.at = at;
      sheet.dataset.floor = f.id;
      sheet.setAttribute('aria-label', f.name + ' 的步骤树');
      const head = el('header', 'sf-sheet-head'), seg = el('div', 'tw-seg');
      seg.setAttribute('role', 'tablist');
      for (const x of list) {
        const b = el('button', 'tw-seg-i' + (x === whole ? ' is-on' : ''), x.name);
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(x === whole));
        b.addEventListener('click', () => { if (x.id !== flow.id) openFlow(x.id); });
        seg.append(b);
      }
      const back = el('button', 'sf-back tw-back');
      back.type = 'button';
      back.setAttribute('aria-label', '回到整棵树');
      back.append(draw('M6 6l12 12M18 6 6 18', 'tw-x'));
      back.addEventListener('click', close);
      head.append(seg, back);
      if (line) {   // 同时做着的几件：再分一排
        const row = el('div', 'sf-lines');
        row.setAttribute('role', 'tablist');
        for (const l of whole.lines) {
          const b = el('button', 'sf-line-i is-' + l.state + (l === line ? ' on' : '') + (l.best ? ' is-lead' : ''));
          b.type = 'button';
          b.setAttribute('role', 'tab');
          b.setAttribute('aria-selected', String(l === line));
          b.append(el('i'), el('span', '', l.title), ...(l.score ? [el('b', '', window.LineCompare.worth(l.score))] : []));
          b.addEventListener('click', () => { if (l !== line) openFlow(f.id, null, l.request); });
          row.append(b);
        }
        head.classList.add('has-lines');
        head.append(row);
        requestAnimationFrame(() => { const on = row.querySelector('.on'); row.scrollLeft = Math.max(0, on.offsetLeft - (row.clientWidth - on.offsetWidth) / 2); });
      }
      const body = el('div', 'sf-sheet-body' + (slid ? right ? ' from-right' : ' from-left' : ''));
      const tree = window.StepFlow.render(f, { onStep: (s, i) => { flow.step = flow.step === i ? null : i; paintFlow(); } });
      const top = topOf?.(f);
      body.append(...(top ? [top] : []), tree);
      const s = Number.isInteger(flow.step) ? f.steps.steps[flow.step] : null;
      let detail = null;
      if (s && window.BoardDetail) {
        const card = tree.querySelector('.sf-card[data-i="' + flow.step + '"]');
        card?.classList.add('is-open');
        detail = el('section', 'sf-sheet-step');
        detail.append(window.BoardDetail.render({ kind: 'leaf', id: 'l:' + f.id + ':' + flow.step, state: st(s.state), step: s, floor: f }, { live: data }));
        body.append(detail);
      }
      sheet.replaceChildren(head, body);
      body.scrollTop = moved ? 0 : scroll;
      const on = seg.querySelector('.is-on');
      seg.scrollLeft = Math.max(0, on.offsetLeft - (seg.clientWidth - on.offsetWidth) / 2);
      if (detail && (moved || flow.told !== flow.step)) requestAnimationFrame(() => detail.scrollIntoView({ block: 'nearest', behavior: !M || M.calm() ? 'instant' : 'smooth' }));
      flow.told = flow.step;
    }
    function close() {
      if (!flow) return;
      const { sheet, id } = flow;
      flow = null;
      morph(sheet, id, false, () => sheet.remove());
    }

    return {
      update(id, next) {
        const first = id !== shown, sig = JSON.stringify(next);
        if (!first && sig === JSON.stringify(data)) return;
        if (first && flow) { flow.sheet.remove(); flow = null; }
        shown = id; data = next;
        if (first) seen = new Map();
        paint(first);
        if (flow) paintFlow();
      },
      openFloor: id => (storey(id) ? openFlow(id) : false),
      close,
      get open() { return Boolean(flow); },
    };
  }

  return { layout, toneOf, mount };
});

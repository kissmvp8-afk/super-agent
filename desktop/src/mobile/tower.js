'use strict';
// 手机白板（2026-12-22 用户选「一栋楼，上下看」，代替蛛网：窄屏上蛛网左右出屏、字太小）：一个项目一栋楼，从斜上方看，楼板一层层分开
// （同日用户看了平面格子版：「这个太丑了，再改改」）。一块楼板是一层，上面一个方块是一步：做完的矮，在做的高、有颜色，没开始的只在
// 楼板上画出位置；字都在楼板右边，方块上不写字。整栋楼只上下滑，不用拖、不用缩放。点一层或一个方块，步骤树从那一层里展开。
//
//   PhoneTower.layout(steps)  -> 一层楼里每一步站在哪：[{ room: { step, i, state }, at: { x, y, w, d } }]（纯函数，node 里可测）
//   PhoneTower.mount(host, { onWait(floorId) }) -> { update(id, data), openFloor(id), close() }
//     data: 动作 board 给的 { floors, root }（renderer/board-feed.js，和电脑同一份喂法）
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PhoneTower = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const STATES = new Set(['done', 'doing', 'wait', 'stuck', 'todo']);
  const WORDS = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
  const st = s => (STATES.has(s) ? s : 'todo');
  const MAX = 12;   // more steps than this on one floor: the ones around where the work is are drawn (every step is still in the step tree)

  // The floor plate, in its own units, and where a point of it stands in the drawing (two to one, seen from the front corner).
  const SIZE = { w: 3.3, d: 2.3 }, PLATE = { w: 204, h: 142 }, X = 35.5, Y = 17;
  const iso = (x, y, z = 0) => [Math.round((SIZE.d * X + 2.5 + (x - y) * X) * 10) / 10, Math.round((PLATE.h - 10 - (SIZE.w + SIZE.d - x - y) * Y - z) * 10) / 10];
  const TALL = { done: 9, doing: 27, wait: 27, stuck: 27, todo: 0 };

  // What stands on a floor: every step has its own place, in the order it is done, from the back corner to the front.
  function layout(steps) {
    let list = (Array.isArray(steps) ? steps : []).map((step, i) => ({ step, i, state: st(step.state) }));
    if (list.length > MAX) {
      const live = list.findIndex(r => r.state !== 'done');
      const from = Math.max(0, Math.min(live < 0 ? list.length : live - 4, list.length - MAX));
      list = list.slice(from, from + MAX);
    }
    const n = list.length, rows = n <= 3 ? 1 : n <= 8 ? 2 : 3, cols = Math.ceil(n / rows) || 1;
    const pad = .28, gap = rows > 1 ? .24 : .36, w = (SIZE.w - pad * 2 - gap * (cols - 1)) / cols, d = (SIZE.d - pad * 2 - gap * (rows - 1)) / rows;
    return list.map((room, k) => {
      const c = k % cols, r = Math.floor(k / cols), side = Math.min(w, 1.25), deep = Math.min(d, 1.35);
      return { room, at: { x: pad + c * (w + gap) + (w - side) / 2, y: pad + r * (d + gap) + (d - deep) / 2, w: side, d: deep } };
    });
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
  const face = (points, cls) => { const p = part('polygon', cls); p.setAttribute('points', points.map(q => q.join(',')).join(' ')); return p; };
  // a box standing on the plate (or, with a height below nought, hanging under it): its two sides towards you and its top
  function box({ x, y, w, d }, tall, cls = 'tw-block') {
    const top = Math.max(0, tall), low = Math.min(0, tall), a = [x + w, y], b = [x + w, y + d], c = [x, y + d];
    const out = [face([iso(x, y, top), iso(...a, top), iso(...b, top), iso(...c, top)], cls + ' is-top')];
    if (tall) out.unshift(face([iso(...c, top), iso(...b, top), iso(...b, low), iso(...c, low)], cls + ' is-left'), face([iso(...b, top), iso(...a, top), iso(...a, low), iso(...b, low)], cls + ' is-right'));
    return out;
  }
  const UP = 'M12 19V5M6 11l6-6 6 6', DOWN = 'M12 5v14M6 13l6 6 6-6';

  function mount(host, { onWait = null } = {}) {
    const M = window.Motion;
    const tower = el('div', 'tw');
    host.append(tower);
    let shown = null, data = null, seen = new Map(), flow = null;

    // ---- one floor: a plate seen from above, a block on it for each step; its words stand beside it ----
    function blockOf(r, floor, at) {   // 做完的矮，在做的高、有颜色，没开始的只在地板上画出位置
      const s = r.step, g = part('g', 'tw-room is-' + r.state);
      g.dataset.key = floor.id + '|' + r.i + '|' + (s.part || s.name);
      g.dataset.state = r.state;
      g.setAttribute('role', 'button');
      g.setAttribute('tabindex', '0');
      g.setAttribute('aria-label', s.name + '，' + WORDS[r.state] + (s.run ? '，' + s.run.ai : ''));
      if (r.state === 'doing' || r.state === 'wait') g.append(face([[at.x - .16, at.y - .16], [at.x + at.w + .16, at.y - .16], [at.x + at.w + .16, at.y + at.d + .16], [at.x - .16, at.y + at.d + .16]].map(([x, y]) => iso(x, y)), 'tw-glow'));
      if (TALL[r.state]) {   // the shadow falls to the right, longer the taller the block
        const l = TALL[r.state] / 48, { x, y, w, d } = at;
        g.append(face([[x + w, y], [x + w + l, y + l * .35], [x + w + l, y + d + l * .35], [x + l, y + d + l * .35], [x, y + d]].map(([a, b]) => iso(Math.min(a, SIZE.w), Math.min(b, SIZE.d))), 'tw-shade'));
      }
      g.append(...box(at, TALL[r.state]));
      const go = e => { e.stopPropagation(); openFlow(floor.id, r.i); };
      g.addEventListener('click', go);
      g.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(e); } });
      return g;
    }
    function plateOf(floor, top) {
      const svg = part('svg', 'tw-plate');
      svg.setAttribute('viewBox', '0 0 ' + PLATE.w + ' ' + PLATE.h);
      const corners = [[0, 0], [SIZE.w, 0], [SIZE.w, SIZE.d], [0, SIZE.d]];
      const post = ([x, y]) => { const [a, b] = iso(x, y), l = part('path', 'tw-post'); l.setAttribute('d', 'M' + a + ' ' + b + 'v' + -(PLATE.h - 9)); return l; };
      // the floor above stands on the posts at the back and the sides; the front stays open, so nothing crosses the blocks
      if (!top) svg.append(...[corners[0], corners[1], corners[3]].map(post));
      svg.append(...box({ x: 0, y: 0, w: SIZE.w, d: SIZE.d }, -5, 'tw-slab'));
      for (const { room, at } of layout(floor.steps?.steps)) svg.append(blockOf(room, floor, at));
      return svg;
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
      if (s.state === 'stuck') box.append(el('span', 'tw-lamp is-stuck', '卡住了'));
      else if (s.run) box.append(el('span', 'tw-who', [s.run.ai, s.run.model].filter(Boolean).join(' · ')));
      else if (s.progressLabel) box.append(el('span', 'tw-who', s.progressLabel));
      const more = live.length - 1;
      if (more > 0) box.append(el('span', 'tw-who', '另有 ' + more + ' 路同时在做'));
      return box;
    }
    function floorOf(floor, floors) {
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
      if (steps.length) head.append(el('span', 'tw-count', steps.filter(x => x.state === 'done').length + '/' + steps.length));
      words.append(head, nowOf(floor, tone));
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
        const to = floors.findIndex(f => f.id === t.to), from = floors.indexOf(floor);
        if (to < 0) continue;
        const chip = el('span', 'tw-hand' + (t.needsUser ? ' is-wait' : ''));
        chip.append(draw(to < from ? UP : DOWN, 'tw-hand-i'), document.createTextNode((/^\d+F/.exec(floors[to].name) || [floors[to].name])[0]));
        chip.setAttribute('aria-label', '递单给' + floors[to].name + (t.text ? '：' + t.text : ''));
        row.append(chip);
      }
      // 蜂群：在跑几路，共几路（每个蜂群一枚）
      const swarms = (floor.steps?.swarmList || []).filter(x => x && Array.isArray(x.lanes) && x.lanes.length > 1).slice(0, 3);
      for (const x of swarms) row.append(el('span', 'tw-swarm' + (x.live ? ' is-live' : ''), '⬢ ' + x.run[0] + '/' + (x.run[1] || x.lanes.length)));
      const cost = window.StepFlow?.costRing(floor.steps?.cost);
      if (cost) { const c = el('span', 'wb-node-run'); c.append(cost); row.append(c); }
      if (row.childElementCount) words.append(row);
      box.append(plateOf(floor, floors[0] === floor), words);
      return box;
    }

    function paint(first) {
      const floors = data.floors || [], top = host.scrollTop, before = seen;
      const storeys = floors.map(f => floorOf(f, floors));
      storeys.forEach((n, i) => { n.style.zIndex = String(storeys.length - i); });   // a floor hides what is behind it on the floor below
      tower.replaceChildren(...storeys);
      seen = new Map([...tower.querySelectorAll('.tw-room[data-key]')].map(b => [b.dataset.key, b.dataset.state]));
      if (first) {   // the building goes up from the ground floor; the floor being worked on is in sight
        const hot = storeys.find(s => s.matches('.is-wait')) || storeys.find(s => s.matches('.is-stuck')) || storeys.find(s => s.matches('.is-doing'));
        host.scrollTop = hot ? Math.max(0, hot.offsetTop + hot.offsetHeight - host.clientHeight + 40) : host.scrollHeight;
        [...storeys].reverse().forEach((n, i) => M?.animate(n, [{ opacity: 0, transform: 'translateY(-26px)' }, { opacity: 1, transform: 'none' }],
          { duration: 'slow', delay: i * M.ms('stagger', 2), easing: 'spring', fill: 'backwards' }));
        return;
      }
      host.scrollTop = top;
      for (const b of tower.querySelectorAll('.tw-room[data-key]')) {   // a step that moved on grows out of its floor; the rest stands still
        if (before.get(b.dataset.key) === b.dataset.state) continue;
        M?.animate(b, [{ opacity: .2, transform: 'scaleY(.3)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', easing: 'spring' });
      }
    }

    // ---- 步骤树: grown out of the floor it belongs to (a clip that opens from that floor's box), and back into it ----
    const storey = id => tower.querySelector('.tw-floor[data-floor="' + CSS.escape(String(id)) + '"]');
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
    function openFlow(id, step = null) {
      if (!withSteps().some(f => f.id === id) || !window.StepFlow) return false;
      const was = flow;
      if (was) { was.id = id; was.step = step; paintFlow(); return true; }
      const sheet = el('div', 'sf-sheet tw-sheet');
      sheet.setAttribute('role', 'dialog');
      sheet.addEventListener('keydown', e => { if (e.key === 'Escape') { e.stopPropagation(); close(); } });
      host.parentNode.append(sheet);
      flow = { id, step, sheet };
      paintFlow();
      morph(sheet, id, true);
      return true;
    }
    function paintFlow() {
      const list = withSteps(), f = list.find(x => x.id === flow.id);
      if (!f) return close();
      const { sheet } = flow, scroll = sheet.querySelector('.sf-sheet-body')?.scrollTop || 0;
      const moved = sheet.dataset.floor !== f.id;
      sheet.dataset.floor = f.id;
      sheet.setAttribute('aria-label', f.name + ' 的步骤树');
      const head = el('header', 'sf-sheet-head'), seg = el('div', 'tw-seg');
      seg.setAttribute('role', 'tablist');
      for (const x of list) {
        const b = el('button', 'tw-seg-i' + (x === f ? ' is-on' : ''), x.name);
        b.type = 'button';
        b.setAttribute('role', 'tab');
        b.setAttribute('aria-selected', String(x === f));
        b.addEventListener('click', () => { if (x.id !== flow.id) openFlow(x.id); });
        seg.append(b);
      }
      const back = el('button', 'sf-back tw-back');
      back.type = 'button';
      back.setAttribute('aria-label', '回到整栋楼');
      back.append(draw('M6 6l12 12M18 6 6 18', 'tw-x'));
      back.addEventListener('click', close);
      head.append(seg, back);
      const body = el('div', 'sf-sheet-body');
      const tree = window.StepFlow.render(f, { onStep: (s, i) => { flow.step = flow.step === i ? null : i; paintFlow(); } });
      body.append(tree);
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

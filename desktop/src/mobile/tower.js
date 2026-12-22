'use strict';
// 手机白板（2026-12-22 用户选「一栋楼，上下看」，代替蛛网：窄屏上蛛网左右出屏、字太小）：一个项目一栋楼，和电脑的剖面白板
// （renderer/board-section.js）同一个意思，照手机的宽度重画：一层楼一排房间，一间是一步。做完的亮着灯、窄；在做的最宽最亮，写着谁在做；
// 等你的挂橙灯；没开始的只有虚线。房间放不下就折到下一排，整栋楼只上下滑，不用拖、不用缩放。点一层或一间，步骤树从那一层里展开。
//
//   PhoneTower.rooms(steps)  -> 一层楼里摆什么：{ kind: 'room' | 'hall' | 'pile', ... }（纯函数，node 里可测）
//   PhoneTower.mount(host, { onWait(floorId) }) -> { update(id, data), openFloor(id), close() }
//     data: 动作 board 给的 { floors, root }（renderer/board-feed.js，和电脑同一份喂法）
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.PhoneTower = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const STATES = new Set(['done', 'doing', 'wait', 'stuck', 'todo']);
  const WORDS = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
  const st = s => (STATES.has(s) ? s : 'todo');
  const MAX = 10;   // more rooms than this on one floor: the finished ones at the front and the far ones at the end each stand as one pile

  // What stands on a floor, in the order it is done. Lanes of one swarm that stand side by side share a hall; a long floor keeps the
  // rooms around where the work is and piles up the rest (every step is still in the step tree).
  function rooms(steps) {
    const list = (Array.isArray(steps) ? steps : []).map((step, i) => ({ kind: 'room', step, i, state: st(step.state) }));
    const lanes = list.filter(r => r.step.lane > 0).length > 1;
    const out = [];
    for (const r of list) {
      const last = out[out.length - 1];
      if (lanes && r.step.lane > 0) {
        if (last && last.kind === 'hall') last.rooms.push(r); else out.push({ kind: 'hall', rooms: [r] });
      } else out.push(r);
    }
    if (out.length <= MAX) return out;
    const live = out.findIndex(r => (r.kind === 'hall' ? r.rooms.some(x => x.state !== 'done') : r.state !== 'done'));
    const from = Math.max(0, Math.min(live < 0 ? out.length : live - 2, out.length - (MAX - 2)));
    const to = Math.min(out.length, from + MAX - 2);
    const pile = (part, state) => (part.length ? [{ kind: 'pile', state, n: part.reduce((n, r) => n + (r.kind === 'hall' ? r.rooms.length : 1), 0) }] : []);
    return [...pile(out.slice(0, from), 'done'), ...out.slice(from, to), ...pile(out.slice(to), 'todo')];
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
  const TICK = 'm5 12.5 4.5 4.5L19 7.5', UP = 'M12 19V5M6 11l6-6 6 6', DOWN = 'M12 5v14M6 13l6 6 6-6';

  function mount(host, { onWait = null } = {}) {
    const M = window.Motion;
    const tower = el('div', 'tw');
    host.append(tower);
    let shown = null, data = null, seen = new Map(), flow = null;

    // ---- one room ----
    function roomOf(r, floor) {
      const s = r.step, b = el('button', 'tw-room is-' + r.state);
      b.type = 'button';
      b.dataset.key = floor.id + '|' + (s.part || s.name);
      b.dataset.state = r.state;
      b.setAttribute('aria-label', s.name + '，' + WORDS[r.state] + (s.run ? '，' + s.run.ai : ''));
      b.append(el('span', 'tw-name', s.name));
      const kids = Array.isArray(s.tree) ? s.tree : [];
      if (kids.length) {   // 拆得更细的一步：一小节一颗珠
        const beads = el('span', 'tw-beads');
        for (const k of kids.slice(0, 12)) beads.append(el('i', 'is-' + st(k.state) + (k.best ? ' is-best' : '')));
        b.append(beads);
      }
      const foot = el('span', 'tw-foot');
      if (r.state === 'done') { foot.append(draw(TICK, 'tw-tick')); if (s.value) foot.append(el('span', 'tw-value', s.value)); }
      else if (r.state === 'wait') foot.append(el('span', 'tw-lamp', '等你'));
      else if (r.state === 'stuck') foot.append(el('span', 'tw-lamp is-stuck', '卡住了'));
      else if (r.state === 'doing') {
        if (s.run && window.StepFlow) { const run = el('span', 'wb-node-run'); run.append(window.StepFlow.runBadge(s.run, { small: true })); foot.append(run); }
        else if (s.progressLabel) foot.append(el('span', 'tw-value', s.progressLabel));
      }
      if (foot.childElementCount) b.append(foot);
      b.addEventListener('click', () => openFlow(floor.id, r.i));
      return b;
    }
    function hallOf(lanes, floor, { live = false, run = null } = {}) {   // 蜂群：几路并排，一个框
      const box = el('div', 'tw-hall' + (live ? ' is-live' : ''));
      const [on, cap] = run || [lanes.filter(r => r.state === 'doing').length, lanes.length];
      const head = el('div', 'tw-hall-head', '⬢ ' + on + '/' + (cap || lanes.length));
      head.setAttribute('aria-label', '蜂群，' + on + ' 路在跑，共 ' + (cap || lanes.length) + ' 路');
      const row = el('div', 'tw-rooms');
      for (const r of lanes) row.append(roomOf(r, floor));
      box.append(head, row);
      return box;
    }

    // ---- one floor ----
    function floorOf(floor, floors) {
      const steps = floor.steps?.steps || [], tone = toneOf(floor);
      const box = el('section', 'tw-floor is-' + tone + (steps.length ? '' : ' is-shell'));
      box.dataset.floor = floor.id;
      const row = el('div', 'tw-head-row');
      const head = el('button', 'tw-head');
      head.type = 'button';
      head.disabled = !steps.length;
      head.append(el('i', 'tw-dot'), el('b', null, floor.name));
      if (steps.length) head.append(el('span', 'tw-count', steps.filter(x => x.state === 'done').length + '/' + steps.length));
      else head.append(el('span', 'tw-count', floor.words || '待建'));
      head.addEventListener('click', () => openFlow(floor.id));
      row.append(head);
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
      const cost = window.StepFlow?.costRing(floor.steps?.cost);
      if (cost) { const c = el('span', 'wb-node-run'); c.append(cost); row.append(c); }
      if (tone === 'wait') {
        const ask = el('button', 'tw-ask', '等你');
        ask.type = 'button';
        ask.setAttribute('aria-label', floor.name + '有事等你拿主意');
        ask.addEventListener('click', () => onWait?.(floor.id));
        row.append(ask);
      }
      box.append(row);
      if (steps.length) {
        const line = el('div', 'tw-rooms');
        for (const r of rooms(steps)) {
          if (r.kind === 'hall') line.append(hallOf(r.rooms, floor, { live: Boolean(floor.steps.swarmLive), run: floor.steps.swarmRun }));
          else if (r.kind === 'pile') {
            const b = el('button', 'tw-room tw-pile is-' + r.state, (r.state === 'done' ? '✓ ' : '+') + r.n);
            b.type = 'button';
            b.setAttribute('aria-label', (r.state === 'done' ? '前面做完的 ' : '后面还有 ') + r.n + ' 步');
            b.addEventListener('click', () => openFlow(floor.id));
            line.append(b);
          } else line.append(roomOf(r, floor));
        }
        box.append(line);
        // 这一层别的蜂群（不在看的那几个）
        for (const x of (floor.steps.swarmList || []).filter(x => x && !x.current && Array.isArray(x.lanes) && x.lanes.length > 1).slice(0, 4)) {
          const hall = el('button', 'tw-hall tw-hall-side' + (x.live ? ' is-live' : ''));
          hall.type = 'button';
          hall.append(el('span', 'tw-hall-head', '⬢ ' + x.run[0] + '/' + (x.run[1] || x.lanes.length)), el('span', 'tw-hall-title', x.title || x.scope || '蜂群'));
          const beads = el('span', 'tw-beads');
          for (const l of x.lanes) beads.append(el('i', 'is-' + st(l.state) + (l.best ? ' is-best' : '')));
          hall.append(beads);
          hall.addEventListener('click', () => openFlow(floor.id));
          box.append(hall);
        }
      }
      return box;
    }

    function paint(first) {
      const floors = data.floors || [], top = host.scrollTop, before = seen;
      const roof = el('div', 'tw-roof');
      roof.append(draw('M0 30C40 26 62 12 78 2H282C298 12 320 26 360 30Z', 'tw-roof-i', '0 0 360 30'));
      roof.querySelector('svg').setAttribute('preserveAspectRatio', 'none');
      const storeys = floors.map(f => floorOf(f, floors));
      tower.replaceChildren(roof, ...storeys, el('div', 'tw-ground'));
      seen = new Map([...tower.querySelectorAll('.tw-room[data-key]')].map(b => [b.dataset.key, b.dataset.state]));
      if (first) {   // the building goes up from the ground floor, the roof settles last; the floor being worked on is in sight
        const hot = storeys.find(s => s.matches('.is-wait, .is-stuck')) || storeys.find(s => s.matches('.is-doing'));
        host.scrollTop = hot ? Math.max(0, hot.offsetTop + hot.offsetHeight - host.clientHeight + 40) : host.scrollHeight;
        [...storeys].reverse().concat(roof).forEach((n, i) => M?.animate(n, [{ opacity: 0, transform: 'translateY(-14px)' }, { opacity: 1, transform: 'none' }],
          { duration: 'slow', delay: i * M.ms('stagger', 1.5), easing: 'spring', fill: 'backwards' }));
        return;
      }
      host.scrollTop = top;
      for (const b of tower.querySelectorAll('.tw-room[data-key]')) {   // a step that moved on answers for itself; the rest stands still
        const was = before.get(b.dataset.key);
        if (was === b.dataset.state) continue;
        M?.animate(b, was ? [{ transform: 'scale(.94)' }, { transform: 'none' }] : [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', easing: 'spring' });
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

  return { rooms, toneOf, mount };
});

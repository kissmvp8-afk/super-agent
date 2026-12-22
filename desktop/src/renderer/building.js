// The office building of one request (2026-11-26, the user's design; docs/desktop-roles.md "模块办公室"): a room for each module with
// the AIs that work on it, a room where the user's experts sit, and the front door, where the project assistant keeps the gate. It
// takes the place of the progress tree: a lamp by each room's name says how far the module is (grey not started, yellow being worked
// on, blue waiting for the user, green done, red needs a look), a thin bar under it how much of the way it went, and a dashed arrow
// along the corridor who waits for whom. Before the request is split into modules there is one meeting room.
//
// It moves only when something happens, and each movement says what happened:
//   - an AI starts a job it does for one of the user's experts: it walks to the experts' room, knocks, is let in, asks, comes back;
//   - a module waits for the user: its AI walks to the gate and tells the gatekeeper, who gets a "!" over the head;
//   - a module is done: a paper plane goes along the corridor to each room that waited for it (and one for each message between
//     modules, docs/desktop-roles.md "模块之间传消息");
//   - the meeting room is split into the module rooms when the plan is approved.
// With "reduce motion" nothing walks or flies; the state is still drawn. Everything is built from constant markup and text.
//
// The same code draws the computer's request page and the phone's (desktop/src/mobile, served by phone.js): the building is laid out
// at one size and scaled to the width it has. On a phone (zoomable) it is small, so a tap on a room zooms into it; 「看全楼」 goes back.
//
//   Building.model(work, { assistant, experts, planning, selected }) -> the model (a pure function of the work state)
//   const view = Building.mount(host, { picture, zoomable, onRoom(index), onGate(), info(figure) -> [nodes] | null })
//   view.update(model); view.destroy()
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const W = 868, PAD = 16, GAP = 12, ROOM_H = 168, HALL = 44, LOW_H = 156, SPEED = 110;
  const COLOURS = { claude: '#d97757', codex: '#10a37f', antigravity: 'var(--ai-antigravity, #4285f4)', deepseek: 'var(--ai-deepseek, #7c5cff)', kimi: 'var(--ai-kimi, #5b6b8a)', grok: '#5a554e', glm: 'var(--ai-glm, #2e6fd8)' };
  const NAMES = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Gemini', deepseek: 'DeepSeek', kimi: 'Kimi', grok: 'Grok', glm: 'GLM' };
  const calm = () => Boolean(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  // times and curves come from the shared motion tokens (motion.js); a page without it still moves, on the same defaults
  const motionMs = (name, k = 1) => (window.Motion ? window.Motion.ms(name, k) : Math.round(({ fast: 180, base: 280, slow: 400, stagger: 40 }[name] || 0) * k));
  const motionEase = name => (window.Motion ? window.Motion.ease(name) : 'cubic-bezier(.33, 1, .68, 1)');
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const sleep = ms => new Promise(r => setTimeout(r, ms));
  const aiName = p => NAMES[p] || p || 'AI';

  // ---- the model -------------------------------------------------------------------------------------------------------------
  const STATE = m => m.done || m.state === 'done' ? 'done' : m.state === 'accepting' ? 'ask' : m.state === 'failed' ? 'failed' : m.working ? 'working' : 'todo';
  function floorModule(room, index) {
    const team = (room.team || []).filter(t => t?.provider && t.job).map(t => ({
      provider: t.provider, job: t.job, working: Boolean(t.working),
      kind: t.job === '规划' || t.job === '算法' ? 'plan' : ['检查', '点评'].includes(t.job) ? 'review' : 'do',
    }));
    const working = Boolean(room.running) || room.state === 'working' || team.some(t => t.working);
    const text = String(room.text || '一条需求');
    return { index, request: room.id, name: text.length > 12 ? text.slice(0, 11) + '…' : text, team, working,
      state: room.state || (room.done ? 'done' : room.need ? 'accepting' : working ? 'working' : 'waiting') };
  }

  function moduleTeam(m, mine) {
    const writer = m.rescuer || (m.dispatch && m.dispatch.write) || (m.who && m.who.write) || null;
    const checker = m.rescue_reviewer || (m.dispatch && m.dispatch.review) || (m.who && m.who.review) || null;
    const roles = m.roles || {};
    const team = [];
    if (writer && writer.provider) team.push({ provider: writer.provider, job: writer.job || '写代码', kind: 'write', role: roles.write || null });
    for (const x of (m.extras || []).filter(x => x.kind === 'act')) team.push({ provider: x.provider, job: '补充', kind: 'write', role: x.name, extra: true });
    if (checker && checker.provider) team.push({ provider: checker.provider, job: checker.job || '检查', kind: 'review', role: roles.review || null });
    for (const x of (m.extras || []).filter(x => x.kind === 'check')) team.push({ provider: x.provider, job: '复查', kind: 'review', role: x.name, extra: true });
    for (const t of team) {
      // who works now: a run of this kind by this AI (an extra job runs as its own AI); with no run known, the writer while working
      const run = mine.find(r => (r.kind === 'write') === (t.kind === 'write') && r.provider === t.provider)
        || (!t.extra && mine.find(r => (r.kind === 'write') === (t.kind === 'write') && !team.some(o => o.extra && o.kind === t.kind && o.provider === r.provider)));
      t.working = Boolean(run) || (!mine.length && m.working && t.kind === 'write' && !t.extra && team.indexOf(t) === 0);
    }
    return team;
  }

  function model(work, { assistant = null, experts = [], planning = null, selected = null } = {}) {
    const modules = (work && work.modules) || [];
    const runs = (work && (work.runs || (work.running ? [work.running] : []))) || [];
    const byName = new Map(modules.map(m => [m.name, m.index]));
    const out = { modules: [], experts: [], runs: [], messages: [], selected, planning: null,
      gate: { provider: assistant || 'antigravity', alert: false, words: '' } };
    if (!modules.length && planning) out.planning = { planner: planning.planner || null, critics: (planning.critics || []).slice(0, 3) };
    const expertUse = new Map();
    const useRole = (role, index) => { if (!role) return; if (!expertUse.has(role)) expertUse.set(role, new Set()); expertUse.get(role).add(index); };
    for (const m of modules) {
      const st = STATE(m);
      const mine = runs.filter(r => r.module === m.index);
      const steps = m.steps || [];
      const team = m.team || moduleTeam(m, mine);
      for (const t of team) {
        t.key = m.index + ':' + t.kind + ':' + t.provider + ':' + (t.role || '');
        if (t.working) out.runs.push(t.key);
        useRole(t.role, m.index);
      }
      const wrote = steps.some(s => s.kind === 'write' && s.outcome && s.outcome !== 'failed');
      const checking = mine.some(r => r.kind !== 'write') || m.state === 'reviewing';
      const progress = st === 'done' ? 100 : st === 'ask' ? 90 : checking ? 72 : wrote ? 55 : st === 'working' ? 25 : st === 'failed' ? 40 : 0;
      const waits = (m.waiting_for || []).filter(n => byName.has(n));
      const words = st === 'done' ? '做完了' : st === 'ask' ? '等你验收' : st === 'failed' ? '要你看一下'
        : st === 'working' ? (m.team ? (team.find(t => t.working)?.job || '进行中') : checking ? '在检查' : '在写') : waits.length ? '等「' + waits[0] + '」' : '还没开始';
      out.modules.push({ index: m.index, name: String(m.name || ''), state: st, progress, words, team,
        after: (m.after || []).map(n => byName.get(n)).filter(i => i !== undefined) });
    }
    const names = [...new Set([...expertUse.keys(), ...experts.filter(Boolean)])].slice(0, 12);
    out.experts = names.map(name => ({ key: 'expert:' + name, name, modules: [...(expertUse.get(name) || [])].sort((a, b) => a - b) }));
    const waiting = out.modules.filter(m => m.state === 'ask' || m.state === 'failed');
    const finished = work && work.finished && !work.applied;
    out.gate.alert = waiting.length > 0 || Boolean(finished);
    out.gate.words = waiting.length ? waiting.length + ' 处等你：' + waiting.map(m => '「' + m.name + '」' + (m.state === 'ask' ? '等你验收' : '要你看一下')).join('，')
      : finished ? '全部做好了，等你放进项目文件夹' : '没有要你处理的事';
    out.messages = ((work && work.messages) || []).map(x => ({ number: x.number, from: x.from, to: x.to }));
    return out;
  }

  // ---- layout: one size, scaled to the host -----------------------------------------------------------------------------------
  function layout(m) {
    const n = m.planning ? 0 : m.modules.length;
    const cols = Math.max(1, Math.min(4, n || 1));
    const rows = m.planning ? 1 : Math.max(1, Math.ceil(n / cols));
    const roomW = (W - 2 * PAD - GAP * (cols - 1)) / cols;
    const rooms = m.modules.map((x, i) => ({ x: PAD + (i % cols) * (roomW + GAP), y: PAD + Math.floor(i / cols) * (ROOM_H + HALL), w: roomW, h: ROOM_H, row: Math.floor(i / cols) }));
    const lowY = PAD + rows * (ROOM_H + HALL);
    const half = (W - 2 * PAD - GAP) / 2;
    return { cols, rows, rooms, H: lowY + LOW_H + PAD,
      lobby: { x: PAD, y: lowY, w: half, h: LOW_H }, experts: { x: PAD + half + GAP, y: lowY, w: half, h: LOW_H },
      meeting: { x: PAD, y: PAD, w: W - 2 * PAD, h: ROOM_H },
      hall: row => PAD + row * (ROOM_H + HALL) + ROOM_H + HALL / 2,   // the corridor under a row of rooms
      side: W - PAD / 2 };                                              // the passage down the right side, between corridors
  }

  // ---- drawing bits ----------------------------------------------------------------------------------------------------------
  const SHIRTS = ['#c0674a', '#4f7a5a', 'var(--art-blue, #3f7fd0)', 'var(--art-violet, #8a64c0)', '#c49a4a', '#3d9a7a', '#b5583a', 'var(--art-blue-2, #6d87a6)'];
  const HAIR = ['#3b2f26', '#6b4a2f', '#1f1d1a', '#8a6a4a', '#4a453f'];
  function hash(text) { let h = 7; for (const c of String(text)) h = (h * 31 + c.codePointAt(0)) >>> 0; return h; }
  function person(name) {   // the same seated person the team office draws for an expert role, coloured from the name
    const h = hash(name), fill = { H: HAIR[(h >>> 4) % HAIR.length], S: '#f1c9a5', E: '#1f1d1a', C: SHIRTS[h % SHIRTS.length] };
    const rows = ['....HHHH....', '...HHHHHH...', '...HSSSSH...', '...SSSSSS...', '...SESSES...', '...SSSSSS...', '....SSSS....',
      '..CCCCCCCC..', '.CCCCCCCCCC.', '.CCCCCCCCCC.', '.SCCCCCCCCS.', '.SCCCCCCCCS.', '..CCCCCCCC..', '..CCCCCCCC..'];
    const paths = {};
    rows.forEach((row, y) => [...row].forEach((c, x) => { if (fill[c]) (paths[c] = paths[c] || []).push('M' + x + ' ' + y + 'h1v1h-1z'); }));
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 12 14');
    pic.setAttribute('class', 'bd-person');
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    for (const [c, d] of Object.entries(paths)) {
      const p = document.createElementNS(SVG, 'path');
      p.setAttribute('d', d.join(''));
      p.setAttribute('fill', fill[c]);
      pic.append(p);
    }
    return pic;
  }
  function plane() {
    const pic = document.createElementNS(SVG, 'svg');
    pic.setAttribute('viewBox', '0 0 10 8');
    pic.setAttribute('class', 'bd-plane');
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    pic.innerHTML = '<path class="plane-w" d="M0 3h1v1h-1zM1 3h1v1h-1zM2 2h1v2h-1zM3 2h1v2h-1zM4 1h1v3h-1zM5 1h1v3h-1zM6 0h1v4h-1zM7 0h1v3h-1zM8 0h1v2h-1zM9 0h1v1h-1z"/>'
      + '<path class="plane-d" d="M3 4h1v1h-1zM4 4h1v2h-1zM5 4h1v3h-1zM6 4h1v2h-1z"/>';
    return pic;
  }

  function mount(host, opts = {}) {
    const picture = opts.picture || (p => (window.Mascots ? window.Mascots.picture(p) : null));
    const root = el('div', 'bd-wrap' + (opts.zoomable ? ' zoomable' : ''));
    const viewport = el('div', 'bd-view');
    const bld = el('div', 'bd');
    const chips = el('div', 'bd-chips');
    const back = el('button', 'bd-chip', '看全楼');
    const openRoom = el('button', 'bd-chip main', '打开这个模块');
    back.type = openRoom.type = 'button';
    back.hidden = openRoom.hidden = true;
    chips.append(back, openRoom);
    const info = el('div', 'bd-info');
    info.hidden = true;
    viewport.append(bld, chips);
    root.append(viewport, info);
    host.replaceChildren(root);
    let view = null;

    let current = null, shape = '', geo = null, refs = null, scale = 1, zoom = null, picked = null, alive = true;
    let busy = 0;               // walkers out now (at most two at once; more would be noise)
    const away = new Set();     // figures out of their room
    let gen = 0;                // a rebuild ends whatever was moving

    // -- what a click says
    function show(f) {
      picked = picked && f && picked.key === f.key ? null : f;
      draw();
    }
    function draw() {
      bld.querySelectorAll('.bd-fig.picked').forEach(x => x.classList.remove('picked'));
      bld.querySelectorAll('.bd-room.lit').forEach(x => x.classList.remove('lit'));
      if (!picked) { info.hidden = true; info.replaceChildren(); return; }
      const node = bld.querySelector('.bd-fig[data-key="' + CSS.escape(picked.key) + '"]');
      if (node) node.classList.add('picked');
      for (const i of picked.modules || []) { const r = refs && refs.rooms[i]; if (r) r.room.classList.add('lit'); }
      const custom = opts.info ? opts.info(picked) : null;
      info.replaceChildren(...(custom && custom.length ? custom : [el('div', 'bd-info-text', picked.text || picked.name)]));
      info.hidden = false;
    }

    function figure(f, body) {
      const b = el('button', 'bd-fig' + (f.working ? ' working' : ''));
      b.type = 'button';
      b.dataset.key = f.key;
      b.setAttribute('aria-label', f.label || f.name);
      b.append(body, el('span', 'bd-tag', f.name));
      b.addEventListener('click', event => {
        if (zoomedOut()) return;   // on a phone the first tap zooms into the room
        event.stopPropagation();
        show(f);
        if (f.gate && opts.onGate) opts.onGate();
      });
      return b;
    }
    function aiBody(provider, working) {
      const body = el('span', 'bird bd-body' + (working ? ' active' : ''));
      body.style.setProperty('--bird', COLOURS[provider] || 'var(--muted)');
      const pic = picture(provider);
      if (pic) body.append(pic); else body.append(person(aiName(provider)));
      return body;
    }
    function desk(fig, body) {
      const d = el('div', 'bd-desk');
      const f = figure(fig, body);
      d.append(f, el('span', 'bd-slab'));
      return d;
    }
    function head(name, words, lamp) {
      const h = el('div', 'bd-head');
      const l = el('i', 'bd-lamp');
      if (lamp) l.dataset.state = lamp; else l.hidden = true;
      const n = el('b', null, name), w = el('span', 'bd-words', words || '');
      h.append(l, n, w);
      return { h, l, w };
    }

  const PAL = { g: '#4f9a62', G: '#86c48f', V: '#c8775a', v: '#9d553c', F: '#f2c14e', P: '#e58aa6', p: '#c9617f',
    B: 'var(--art-water, #8fc3e8)', b: 'var(--art-water-2, #d4ecfa)', W: '#f1ede6', w: '#d3cbbf', k: '#6b645b', K: '#4a453f', r: '#d9604a', u: 'var(--art-blue, #4a86c8)',
    o: '#a77f5b', O: '#7d5d40', R: '#c0674a', Y: '#e0b44c', N: '#4f7a5a', L: 'var(--art-blue-2, #6d87a6)', S: '#b9a184', s: '#9a8266',
    C: '#c8b49a', c: '#a8937a', M: 'var(--art-metal, #8a99ad)', m: 'var(--art-metal-2, #5d6b7d)', T: '#e9e4da' };
  const ART = {
    plant: ['..g.G.g..', '.gGgGgGg.', 'gGgGgGgGg', '.gGg.gGg.', 'g.gGgGg.g', '..gGgGg..', '...ggg...', '..VVVVV..', '..vVVVv..', '..vVVVv..', '..vVVVv..', '...vvv...'],
    vase: ['.P.F.P.', 'PpFFPpP', '.PgPgP.', '..gGg..', '...g...', '..VVV..', '.vVVVv.', '.vVVVv.', '..vvv..'],
    cooler: ['..BBBB..', '.BbBBBB.', '.BbBBBB.', '.BBBBBB.', '..BBBB..', '..kkkk..', '.WWWWWW.', '.WrWWuW.', '.WWWWWW.', '.WKKKKW.', '.WWWWWW.',
      '.WwwwwW.', '.WWWWWW.', '.WwwwwW.', '.WWWWWW.', '.kkkkkk.'],
    shelf: ['OOOOOOOOOOOOOOOO', 'ORRYNNLoLLRYYNRO', 'ORRYNNLoLLRYYNRO', 'ORRYNNLoLLRYYNRO', 'OOOOOOOOOOOOOOOO', 'OYLLRoNNRRoYLNNO', 'OYLLRoNNRRoYLNNO',
      'OYLLRoNNRRoYLNNO', 'OOOOOOOOOOOOOOOO'],
    cabinet: ['MMMMMMMM', 'MmmmmmmM', 'MMMkkMMM', 'MMMMMMMM', 'MmmmmmmM', 'MMMkkMMM', 'MMMMMMMM', 'MmmmmmmM', 'MMMkkMMM', 'MMMMMMMM', '.m....m.'],
    printer: ['..TTTTT...', '.kkkkkkkk.', 'kKKKKKKKKk', 'kKKKKKKgKk', 'kKKKKKKKKk', 'kkTTTTTTkk', '.kkkkkkkk.'],
    sofa: ['.SSSSSSSSSSSSSSSSSS.', 'SsSSSSSSSSSSSSSSSSsS', 'SsCCCCCCCCcCCCCCCCsS', 'SsCCCCCCCCcCCCCCCCsS', 'SsccccccccccccccccsS', 'SSSSSSSSSSSSSSSSSSSS', '.s................s.'],
    boxes: ['.TTTTTT.....', '.TwwwwT.....', '.TTTTTT.....', 'CCCCCCCCCC..', 'CcccccccccC.', 'CCCCCCCCCC..', 'CcccCCccccC.', 'CCCCCCCCCC..'],
  };
  function sprite(name, cls) {
    const rows = ART[name], d = {};
    rows.forEach((row, y) => [...row].forEach((c, x) => { if (PAL[c]) (d[c] = d[c] || []).push('M' + x + ' ' + y + 'h1v1h-1z'); }));
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('class', 'bd-deco ' + name + (cls ? ' ' + cls : ''));
    svg.setAttribute('viewBox', '0 0 ' + rows[0].length + ' ' + rows.length);
    const k = cls && cls.includes('small') ? 3 : 4;
    svg.setAttribute('width', String(rows[0].length * k)); svg.setAttribute('height', String(rows.length * k));
    svg.style.width = rows[0].length * k + 'px'; svg.style.height = rows.length * k + 'px';
    svg.setAttribute('shape-rendering', 'crispEdges'); svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = Object.keys(d).map(c => '<path fill="' + PAL[c] + '" d="' + d[c].join('') + '"/>').join('');
    return svg;
  }
  // 每间房摆什么：按房间序号轮换，免得每间都一样
  const SETS = [['plant bl', 'cooler tr', 'cabinet br small'], ['plant br', 'shelf tl', 'printer tr'], ['cabinet tl', 'plant bl', 'boxes br small'], ['cooler tr', 'plant tl', 'shelf br small']];
  function furnish(room, i) {
    for (const item of SETS[i % SETS.length]) { const [n, at] = item.split(' '); room.append(sprite(n, at)); }
  }
    function box(cls, r) {
      const d = el('div', cls);
      d.style.left = r.x + 'px'; d.style.top = r.y + 'px'; d.style.width = r.w + 'px'; d.style.height = r.h + 'px';
      return d;
    }

    // -- the building: drawn again only when its shape changes (rooms, who sits where, the experts); otherwise updated in place
    function build(m) {
      gen++;
      away.clear();
      busy = 0;
      geo = layout(m);
      bld.replaceChildren();
      bld.style.height = geo.H + 'px';
      refs = { rooms: {}, desks: {}, experts: {}, gate: null, lobby: null, expertRoom: null, meeting: null };
      const label = el('div', 'bd-hall-name', '走廊');
      label.style.top = (geo.hall(geo.rows - 1) - 8) + 'px';
      bld.append(label);
      // who waits for whom: a dashed arrow along the corridor between rooms on one row
      const links = document.createElementNS(SVG, 'svg');
      links.setAttribute('class', 'bd-links');
      links.setAttribute('viewBox', '0 0 ' + W + ' ' + geo.H);
      links.setAttribute('width', String(W));
      links.setAttribute('height', String(geo.H));
      links.style.width = W + 'px';
      links.style.height = geo.H + 'px';
      let paths = '';
      for (const mod of m.modules) {
        const b = geo.rooms[m.modules.indexOf(mod)];
        for (const from of mod.after) {
          const ai = m.modules.findIndex(x => x.index === from), a = geo.rooms[ai];
          if (!a || a.row !== b.row) continue;
          const y = a.y + a.h + 8, x1 = a.x + a.w / 2 + 24, x2 = b.x + b.w / 2 - 24, dip = Math.min(18, HALL / 2 - 4);
          const c1 = x1 + (x2 - x1) * 0.25, c2 = x2 - (x2 - x1) * 0.25;
          paths += '<path d="M' + x1.toFixed(1) + ' ' + y + ' C ' + c1.toFixed(1) + ' ' + (y + dip) + ', ' + c2.toFixed(1) + ' ' + (y + dip) + ', ' + x2.toFixed(1) + ' ' + y + '"/>'
            + '<path class="head" d="M' + (x2 + (x2 > x1 ? 0 : 0)).toFixed(1) + ' ' + (y - 4) + ' l' + (x2 > x1 ? 5 : -5) + ' 4 l' + (x2 > x1 ? -6 : 6) + ' 3 z"/>';
        }
      }
      links.innerHTML = paths;
      bld.append(links);
      if (m.planning) {
        const r = box('bd-room bd-meeting', geo.meeting);
        const { h } = head('会议室', '先商量怎么拆', 'working');
        const table = el('div', 'bd-table');
        const top = el('div', 'bd-seats top'), bottom = el('div', 'bd-seats bottom');
        if (m.planning.planner) {
          const f = { key: 'planner', name: aiName(m.planning.planner) + '·规划', text: aiName(m.planning.planner) + ' 在会议室写大纲：拆成几个模块，每块谁来做', provider: m.planning.planner, working: true };
          top.append(figure(f, aiBody(f.provider, true)));
        }
        for (const p of m.planning.critics) {
          const f = { key: 'critic:' + p, name: aiName(p) + '·点评', text: aiName(p) + ' 坐在会议桌旁，每写完一版大纲就挑毛病', provider: p };
          bottom.append(figure(f, aiBody(p, false)));
        }
        r.append(h, top, table, bottom, sprite('plant', 'bl'), sprite('cooler', 'tr'), sprite('shelf', 'tl'), sprite('plant', 'br'));
        bld.append(r);
        refs.meeting = r;
      }
      m.modules.forEach((mod, i) => {
        const g = geo.rooms[i];
        const r = box('bd-room' + (mod.team.length > 2 ? ' crowded' : ''), g);
        r.dataset.index = String(mod.index);
        const { h, l, w } = head(mod.name, mod.words, mod.state);
        const bar = el('div', 'bd-bar'), fill = el('i');
        bar.append(fill);
        const floor = el('div', 'bd-floor');
        for (const t of mod.team) {
          const f = { key: t.key, name: aiName(t.provider) + '·' + t.job, provider: t.provider, role: t.role, module: mod.index, working: t.working,
            text: aiName(t.provider) + ' 在「' + mod.name + '」' + t.job + (t.role ? '，照专家「' + t.role + '」的要求' : '') };
          const d = desk(f, aiBody(t.provider, t.working));
          refs.desks[t.key] = { node: d, fig: f, module: mod.index };
          floor.append(d);
        }
        const door = el('div', 'bd-door bottom');
        r.append(h, bar, floor, door);
        furnish(r, i);
        r.addEventListener('click', () => {
          if (zoomedOut()) { zoomTo('m' + mod.index); return; }
          if (opts.onRoom) opts.onRoom(mod.index);
        });
        bld.append(r);
        refs.rooms[mod.index] = { room: r, lamp: l, words: w, fill, door, geo: g };
      });
      // the front door: the gatekeeper is the project assistant
      const lobby = box('bd-room bd-lobby', geo.lobby);
      lobby.append(head('一楼大堂', '门卫 · 项目助手').h);
      const lf = el('div', 'bd-floor'); lf.style.width = geo.lobby.w + 'px';
      const gf = { key: 'gate', gate: true, name: '门卫·项目助手', provider: m.gate.provider,
        text: '门卫是这个项目的项目助手（' + aiName(m.gate.provider) + '）。要你批准或决定的事，它头上会冒出感叹号来问你。' };
      const gd = desk(gf, aiBody(m.gate.provider, false));
      refs.gate = { node: gd, fig: gf };
      lf.append(gd);
      const exit = el('div', 'bd-exit'), exitName = el('span', 'bd-exit-name', '你从这里进来');
      lobby.append(el('div', 'bd-rug'), lf, el('div', 'bd-door top plain'), exit, exitName, sprite('sofa', 'bl'), sprite('plant', 'tl'), sprite('cooler', 'lobby-cooler'), sprite('vase', 'lobby-vase small'));
      lobby.addEventListener('click', () => { if (zoomedOut()) zoomTo('lobby'); });
      bld.append(lobby);
      refs.lobby = lobby;
      // the experts' room
      const ex = box('bd-experts bd-lobby-desks', geo.experts);
      ex.append(head('大堂专家席', m.experts.length ? '按本楼的工作入席' : '开工时按需入席').h);
      const ef = el('div', 'bd-floor' + (m.experts.length > 4 ? ' crowded' : ''));
      for (const x of m.experts) {
        const body = el('span', 'bd-body');
        body.append(person(x.name));
        const f = { key: x.key, name: x.name, role: x.name, modules: x.modules, expert: true,
          text: '「' + x.name + '」是你的专家。' + (x.modules.length ? '这次在 ' + x.modules.length + ' 个模块里用到它（亮起来的房间）。' : '这次还没有模块用到它。') };
        const d = desk(f, body);
        refs.experts[x.name] = { node: d, fig: f };
        ef.append(d);
      }
      if (!m.experts.length) ef.append(el('span', 'bd-empty', '层主管会从专家公寓请合适的专家入席'));
      const exDoor = el('div', 'bd-door top');
      ex.append(ef, exDoor, sprite('shelf', 'tl'), sprite('shelf', 'tr'), sprite('plant', 'bl'), sprite('vase', 'br'));
      ex.addEventListener('click', () => { if (zoomedOut()) zoomTo('experts'); });
      bld.append(ex);
      refs.expertRoom = { room: ex, door: exDoor };
      if (picked) {   // keep what was open, if it is still there
        const again = Object.values(refs.desks).concat(Object.values(refs.experts), [refs.gate]).find(d => d.fig.key === picked.key);
        picked = null;
        if (again) show(again.fig); else show(null);
      }
    }

    function shapeOf(m) {
      return JSON.stringify([m.planning ? [m.planning.planner, m.planning.critics] : null, m.modules.map(x => [x.index, x.name, x.after, x.team.map(t => t.key)]),
        m.experts.map(x => x.name), m.gate.provider]);
    }

    // -- in-place updates: lamps, bars, who types, the gatekeeper's "!", the picked room
    function paint(m) {
      for (const mod of m.modules) {
        const r = refs.rooms[mod.index];
        if (!r) continue;
        r.lamp.dataset.state = mod.state;
        r.words.textContent = mod.words;
        r.fill.style.width = mod.progress + '%';
        r.room.dataset.state = mod.state;
        r.room.classList.toggle('picked', m.selected === mod.index);
        for (const t of mod.team) {
          const d = refs.desks[t.key];
          if (!d) continue;
          d.fig.working = t.working;
          d.node.querySelector('.bd-fig').classList.toggle('working', t.working);
          d.node.querySelector('.bd-body').classList.toggle('active', t.working);
        }
      }
      const body = refs.gate.node.querySelector('.bd-body');
      const had = body.querySelector('.bd-alert');
      if (m.gate.alert && !had) body.append(el('span', 'bd-alert', '!'));
      if (!m.gate.alert && had) had.remove();
      refs.gate.fig.text = '门卫是这个项目的项目助手（' + aiName(m.gate.provider) + '）。' + (m.gate.alert ? m.gate.words + '。' : '现在没有要你处理的事。');
      refs.gate.node.querySelector('.bd-fig').setAttribute('aria-label', '门卫·项目助手' + (m.gate.alert ? '，' + m.gate.words : ''));
      if (picked) {   // what is open says what is true now
        const now = picked.gate ? refs.gate : refs.desks[picked.key] || refs.experts[picked.name];
        if (now) picked = now.fig;
        draw();
      }
    }

    // -- scale and zoom
    const zoomedOut = () => Boolean(opts.zoomable) && !zoom;
    function frame(instant) {
      if (!geo) return;
      const w = viewport.clientWidth || host.clientWidth || W;
      let s = Math.min(opts.zoomable ? 1 : 1.12, w / W), tx = 0, ty = 0, h = geo.H * s;
      if (zoom) {
        const r = zoom === 'lobby' ? geo.lobby : zoom === 'experts' ? geo.experts : refs.rooms[+zoom.slice(1)] && refs.rooms[+zoom.slice(1)].geo;
        if (r) { s = w / (r.w + 16); tx = -(r.x - 8) * s; ty = -(r.y - 8) * s; h = (r.h + 16) * s; } else zoom = null;
      }
      scale = s;
      const still = instant || calm();
      bld.classList.toggle('instant', still);
      viewport.classList.toggle('instant', still);
      bld.style.transform = 'translate(' + tx.toFixed(1) + 'px,' + ty.toFixed(1) + 'px) scale(' + s.toFixed(4) + ')';
      viewport.style.height = h.toFixed(1) + 'px';
      back.hidden = !zoom;
      openRoom.hidden = !(zoom && zoom[0] === 'm' && opts.onRoom);
      root.classList.toggle('zoomed', Boolean(zoom));
    }
    function zoomTo(which) { zoom = which; frame(false); }
    back.addEventListener('click', event => { event.stopPropagation(); zoom = null; show(null); frame(false); });
    openRoom.addEventListener('click', event => { event.stopPropagation(); if (zoom && zoom[0] === 'm' && opts.onRoom) opts.onRoom(+zoom.slice(1)); });
    const watch = typeof ResizeObserver === 'function' ? new ResizeObserver(() => frame(true)) : null;
    if (watch) watch.observe(viewport);

    // -- movement
    function posOf(node) {
      const b = bld.getBoundingClientRect(), r = node.getBoundingClientRect();
      return { x: (r.left - b.left + r.width / 2) / scale, y: (r.bottom - b.top) / scale, top: (r.top - b.top) / scale };
    }
    const doorOf = which => {
      if (which === 'experts') return { x: geo.experts.x + geo.experts.w / 2, y: geo.experts.y, row: geo.rows - 1, top: true };
      if (which === 'lobby') return { x: geo.lobby.x + geo.lobby.w / 2, y: geo.lobby.y, row: geo.rows - 1, top: true };
      const r = refs.rooms[which].geo;
      return { x: r.x + r.w / 2, y: r.y + r.h, row: r.row, top: false };
    };
    // the way from one door to another: out into the corridor, along it (down the side passage when the rows differ), in
    function route(a, b) {
      const pts = [];
      const ya = geo.hall(a.row), yb = geo.hall(b.row);
      pts.push({ x: a.x, y: ya });
      if (ya !== yb) pts.push({ x: geo.side, y: ya }, { x: geo.side, y: yb });
      pts.push({ x: b.x, y: yb });
      return pts;
    }
    function walker(provider, at) {
      const w = el('div', 'bd-walker'), flip = el('span', 'bd-flip');
      flip.append(aiBody(provider, true));
      w.append(flip);
      w.style.transform = 'translate(' + (at.x - 24).toFixed(1) + 'px,' + (at.y - 38).toFixed(1) + 'px)';
      w.at = { x: at.x, y: at.y };
      bld.append(w);
      return w;
    }
    async function walk(w, points, g) {
      for (const p of points) {
        const dx = p.x - w.at.x, dist = Math.hypot(dx, p.y - w.at.y);
        if (Math.abs(dx) > 1) w.firstChild.style.transform = dx < 0 ? 'scaleX(-1)' : '';
        const from = w.style.transform, to = 'translate(' + (p.x - 24).toFixed(1) + 'px,' + (p.y - 38).toFixed(1) + 'px)';
        w.style.transform = to;
        w.at = { x: p.x, y: p.y };
        if (dist < 1) continue;
        await g(w.animate([{ transform: from }, { transform: to }], { duration: dist / SPEED * 1000, easing: 'linear' }).finished);
      }
    }
    function bubble(x, y, text, cls) {
      const b = el('div', 'bd-bubble' + (cls ? ' ' + cls : ''), text);
      b.style.left = Math.max(90, Math.min(W - 90, x)).toFixed(1) + 'px';
      b.style.top = y.toFixed(1) + 'px';
      bld.append(b);
      return b;
    }
    async function say(x, y, text, ms, g, cls) {
      const b = bubble(x, y, text, cls);
      try { await g(sleep(ms)); } finally { b.classList.add('out'); setTimeout(() => b.remove(), 220); }
    }
    async function fly(a, b, g) {
      const pl = plane();
      bld.append(pl);
      const lift = Math.min(60, Math.hypot(b.x - a.x, b.y - a.y) / 3 + 12);
      const frames = [];
      for (let i = 0; i <= 18; i++) {
        const t = i / 18;   // not turned: a pixel drawing stays crisp only upright
        const x = a.x + (b.x - a.x) * t, y = a.y + (b.y - a.y) * t - Math.sin(Math.PI * t) * lift;
        frames.push({ offset: t, transform: 'translate(' + x.toFixed(1) + 'px,' + y.toFixed(1) + 'px) scale(' + (t < 0.12 ? 0.6 + t / 0.12 * 0.4 : 1) + ')',
          opacity: t < 0.08 ? t / 0.08 : t > 0.9 ? (1 - t) / 0.1 : 1 });
      }
      try { await g(pl.animate(frames, { duration: 1100, easing: 'cubic-bezier(.45, .05, .55, .95)', fill: 'both' }).finished); } finally { pl.remove(); }
    }
    // one movement at a time per figure, at most two out at once; a rebuild (gen) stops them where they are
    async function outing(key, provider, fn) {
      if (calm() || !alive || away.has(key) || busy >= 2) return;
      const d = refs.desks[key];
      if (!d) return;
      const mine = gen, g = async p => { await p; if (mine !== gen || !alive) throw OUT; };
      away.add(key);
      busy++;
      d.node.classList.add('away');
      const w = walker(provider, posOf(d.node.querySelector('.bd-body')));
      try { await fn(w, g, d); } catch (e) { if (e !== OUT) throw e; } finally {
        if (mine === gen) { busy--; away.delete(key); d.node.classList.remove('away'); }
        w.remove();
      }
    }
    const OUT = Symbol('out');

    function visitExpert(key, provider, role) {
      const ex = refs.experts[role];
      if (!ex) return;
      return outing(key, provider, async (w, g, d) => {
        const from = doorOf(d.module), to = doorOf('experts'), start = { ...w.at };
        await walk(w, [{ x: start.x, y: from.y - 6 }, { x: from.x, y: from.y - 6 }, ...route(from, to), { x: to.x, y: to.y - 4 }], g);
        refs.expertRoom.door.classList.add('knock');
        await say(to.x, to.y - 38, '咚咚', 1000, g, 'knock');
        refs.expertRoom.door.classList.remove('knock');
        const p = posOf(ex.node.querySelector('.bd-body'));
        await say(p.x, p.top - 6, '请进', 700, g);
        refs.expertRoom.door.classList.add('open');
        const stand = { x: Math.min(geo.experts.x + geo.experts.w - 24, p.x + 34), y: p.y - 4 };
        await walk(w, [{ x: to.x, y: to.y + 30 }, { x: stand.x, y: to.y + 30 }, stand], g);
        refs.expertRoom.door.classList.remove('open');
        w.firstChild.style.transform = 'scaleX(-1)';
        await say(stand.x, stand.y - 46, '「' + role + '」，这块我照你的要求来', 1700, g);
        await say(p.x, p.top - 6, '好，按我说的做', 1200, g);
        refs.expertRoom.door.classList.add('open');
        await walk(w, [{ x: stand.x, y: to.y + 30 }, { x: to.x, y: to.y + 30 }, { x: to.x, y: to.y - 4 }], g);
        refs.expertRoom.door.classList.remove('open');
        await walk(w, [...route(to, from).slice(0), { x: from.x, y: from.y - 6 }, { x: start.x, y: from.y - 6 }, start], g);
      });
    }
    function tellGate(key, provider, words) {
      return outing(key, provider, async (w, g, d) => {
        const from = doorOf(d.module), to = doorOf('lobby'), start = { ...w.at };
        const gp = posOf(refs.gate.node.querySelector('.bd-body'));
        const stand = { x: gp.x - 54, y: gp.y };
        await walk(w, [{ x: start.x, y: from.y - 6 }, { x: from.x, y: from.y - 6 }, ...route(from, to), { x: to.x, y: to.y + 26 }, stand], g);
        await say(stand.x, stand.y - 46, words, 1700, g);
        await say(gp.x, gp.top - 8, '好，我去问用户', 1000, g);
        await walk(w, [{ x: to.x, y: to.y + 26 }, ...route(to, from), { x: from.x, y: from.y - 6 }, { x: start.x, y: from.y - 6 }, start], g);
      });
    }
    function sendPlane(fromIndex, toIndex) {
      if (calm() || !refs.rooms[fromIndex] || !refs.rooms[toIndex]) return;
      const mine = gen, g = async p => { await p; if (mine !== gen || !alive) throw OUT; };
      const a = doorOf(fromIndex), b = doorOf(toIndex);
      fly({ x: a.x, y: a.y + 10 }, { x: b.x, y: b.y + 10 }, g).catch(e => { if (e !== OUT) throw e; });
    }
    async function split(m) {
      if (calm()) return;
      const rooms = m.modules.map(x => refs.rooms[x.index].room);
      rooms.forEach((r, i) => r.animate([{ opacity: 0, transform: 'translateY(6px) scale(.98)' }, { opacity: 1, transform: 'none' }],
        { duration: motionMs('slow', 1.1), delay: motionMs('fast') / 2 + i * motionMs('stagger', 1.5), easing: motionEase('out'), fill: 'backwards' }));
    }

    // what changed since the last picture of the same request, acted out
    function act(before, m) {
      if (!before) return;
      if (before.planning && !m.planning && m.modules.length) { split(m); return; }
      const was = new Map(before.modules.map(x => [x.index, x]));
      for (const key of m.runs) {
        if (before.runs.includes(key)) continue;
        const d = refs.desks[key];
        if (d && d.fig.role && refs.experts[d.fig.role]) visitExpert(key, d.fig.provider, d.fig.role);
      }
      for (const mod of m.modules) {
        const old = was.get(mod.index);
        if (!old || old.state === mod.state) continue;
        if ((mod.state === 'ask' || mod.state === 'failed') && mod.team[0]) {
          tellGate(mod.team[0].key, mod.team[0].provider, '「' + mod.name + '」' + (mod.state === 'ask' ? '做好了，要用户验收' : '卡住了，要用户看一下'));
        }
        if (mod.state === 'done') for (const next of m.modules.filter(x => x.after.includes(mod.index))) sendPlane(mod.index, next.index);
      }
      const seen = new Set(before.messages.map(x => x.number));
      m.messages.filter(x => !seen.has(x.number)).slice(-3).forEach((x, i) => setTimeout(() => sendPlane(x.from, x.to), i * 180));
    }

    view = {
      update(m, { key = null } = {}) {
        if (!alive) return;
        const same = current && current.key === key;
        const s = shapeOf(m);
        const before = same ? current.model : null;
        if (s !== shape) {
          shape = s;
          if (!same) zoom = null;
          build(m);
        }
        paint(m);
        frame(!same || !before);
        if (same) act(before, m);
        current = { key, model: m };
      },
      unpick() { picked = null; draw(); },
      current() { return current; },   // for the end-to-end test: what was drawn last
      destroy() { alive = false; gen++; if (watch) watch.disconnect(); host.replaceChildren(); },
    };
    host.buildingView = view;
    return view;
  }

  window.Building = Object.freeze({ model, mount, layout, floorModule });
})();

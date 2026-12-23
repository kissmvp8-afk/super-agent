// The meeting room of one request while it is being planned (2026-11-26, the user's design; docs/desktop-roles.md "模块办公室"): the
// planning AI at the table, the AIs that pick at each version across from it, the user's experts in their room and the project
// assistant at the door. Once the request is split into modules, who does what is on the board and on the lanes (work-lanes.js);
// the rooms per module that used to be drawn here said the same and are gone (2026-12-23).
// Everything is built from constant markup and text, laid out at one size and scaled to the width it has.
//
//   const view = Building.mount(host, { picture, info(figure) -> [nodes] })
//   view.update({ planner, critics, experts, assistant }); view.unpick()
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const W = 868, PAD = 16, GAP = 12, ROOM_H = 168, HALL = 44, LOW_H = 156;
  const COLOURS = { claude: '#d97757', codex: '#10a37f', antigravity: 'var(--ai-antigravity, #4285f4)', deepseek: 'var(--ai-deepseek, #7c5cff)', kimi: 'var(--ai-kimi, #5b6b8a)', grok: '#5a554e', glm: 'var(--ai-glm, #2e6fd8)' };
  const NAMES = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Gemini', deepseek: 'DeepSeek', kimi: 'Kimi', grok: 'Grok', glm: 'GLM' };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const aiName = p => NAMES[p] || p || 'AI';

  const LOW_Y = PAD + ROOM_H + HALL, H = LOW_Y + LOW_H + PAD, HALF = (W - 2 * PAD - GAP) / 2;
  const ROOMS = { meeting: { x: PAD, y: PAD, w: W - 2 * PAD, h: ROOM_H }, lobby: { x: PAD, y: LOW_Y, w: HALF, h: LOW_H }, experts: { x: PAD + HALF + GAP, y: LOW_Y, w: HALF, h: LOW_H } };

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

  function mount(host, opts = {}) {
    const picture = opts.picture || (p => (window.Mascots ? window.Mascots.picture(p) : null));
    const root = el('div', 'bd-wrap'), viewport = el('div', 'bd-view'), bld = el('div', 'bd'), info = el('div', 'bd-info');
    info.hidden = true;
    viewport.append(bld);
    root.append(viewport, info);
    host.replaceChildren(root);
    let shape = '', picked = null, figures = new Map();

    // -- what a click says
    function draw() {
      for (const [key, { node }] of figures) node.classList.toggle('picked', picked === key);
      const f = picked && figures.get(picked)?.fig;
      info.hidden = !f;
      info.replaceChildren(...(f ? (opts.info ? opts.info(f) : [el('div', 'bd-info-text', f.text)]) : []));
    }

    function figure(f, body) {
      const b = el('button', 'bd-fig' + (f.working ? ' working' : ''));
      b.type = 'button';
      b.dataset.key = f.key;
      b.setAttribute('aria-label', f.name);
      b.append(body, el('span', 'bd-tag', f.name));
      b.addEventListener('click', () => { picked = picked === f.key ? null : f.key; draw(); });
      figures.set(f.key, { node: b, fig: f });
      return b;
    }
    function aiBody(provider, working) {
      const body = el('span', 'bird bd-body' + (working ? ' active' : ''));
      body.style.setProperty('--bird', COLOURS[provider] || 'var(--muted)');
      body.append(picture(provider) || person(aiName(provider)));
      return body;
    }
    function desk(fig, body) {
      const d = el('div', 'bd-desk');
      d.append(figure(fig, body), el('span', 'bd-slab'));
      return d;
    }
    function head(name, words, working) {
      const h = el('div', 'bd-head');
      if (working) h.append(el('i', 'bd-lamp'));
      h.append(el('b', null, name), el('span', 'bd-words', words));
      return h;
    }
    function box(cls, r) {
      const d = el('div', cls);
      d.style.left = r.x + 'px'; d.style.top = r.y + 'px'; d.style.width = r.w + 'px'; d.style.height = r.h + 'px';
      return d;
    }

    function build({ planner, critics, experts, assistant }) {
      figures = new Map();
      bld.style.height = H + 'px';
      const hall = el('div', 'bd-hall-name', '走廊');
      hall.style.top = (PAD + ROOM_H + HALL / 2 - 8) + 'px';

      const meeting = box('bd-room bd-meeting', ROOMS.meeting), top = el('div', 'bd-seats top'), bottom = el('div', 'bd-seats bottom');
      if (planner) top.append(figure({ key: 'planner', name: aiName(planner) + '·规划', text: aiName(planner) + ' 在会议室写大纲：拆成几个模块，每块谁来做', provider: planner, working: true }, aiBody(planner, true)));
      for (const p of critics) bottom.append(figure({ key: 'critic:' + p, name: aiName(p) + '·点评', text: aiName(p) + ' 坐在会议桌旁，每写完一版大纲就挑毛病', provider: p }, aiBody(p, false)));
      meeting.append(head('会议室', '先商量怎么拆', true), top, el('div', 'bd-table'), bottom, sprite('plant', 'bl'), sprite('cooler', 'tr'), sprite('shelf', 'tl'), sprite('plant', 'br'));

      // the front door: the gatekeeper is the project assistant
      const lobby = box('bd-room bd-lobby', ROOMS.lobby), lf = el('div', 'bd-floor');
      lf.style.width = ROOMS.lobby.w + 'px';
      lf.append(desk({ key: 'gate', name: '门卫·项目助手', text: '门卫是这个项目的项目助手（' + aiName(assistant) + '）。要你批准或决定的事，它会来问你。' }, aiBody(assistant, false)));
      lobby.append(head('一楼大堂', '门卫 · 项目助手'), el('div', 'bd-rug'), lf, el('div', 'bd-door top plain'), el('div', 'bd-exit'), el('span', 'bd-exit-name', '你从这里进来'),
        sprite('sofa', 'bl'), sprite('plant', 'tl'), sprite('cooler', 'lobby-cooler'), sprite('vase', 'lobby-vase small'));

      const ex = box('bd-experts bd-lobby-desks', ROOMS.experts), ef = el('div', 'bd-floor' + (experts.length > 4 ? ' crowded' : ''));
      for (const name of experts) {
        const body = el('span', 'bd-body');
        body.append(person(name));
        ef.append(desk({ key: 'expert:' + name, name, expert: true, text: '「' + name + '」是你的专家。' }, body));
      }
      if (!experts.length) ef.append(el('span', 'bd-empty', '层主管会从专家公寓请合适的专家入席'));
      ex.append(head('大堂专家席', experts.length ? '按本楼的工作入席' : '开工时按需入席'), ef, el('div', 'bd-door top'), sprite('shelf', 'tl'), sprite('shelf', 'tr'), sprite('plant', 'bl'), sprite('vase', 'br'));

      bld.replaceChildren(hall, meeting, lobby, ex);
      if (!figures.has(picked)) picked = null;   // keep what was open, if it is still there
      draw();
    }

    function frame() {
      const s = Math.min(1.12, (viewport.clientWidth || host.clientWidth || W) / W);
      bld.style.transform = 'scale(' + s.toFixed(4) + ')';
      viewport.style.height = (H * s).toFixed(1) + 'px';
    }
    new ResizeObserver(frame).observe(viewport);

    return {
      update({ planner = null, critics = [], experts = [], assistant = null }) {
        const now = { planner, critics: critics.slice(0, 3), experts: [...new Set(experts)].slice(0, 12), assistant: assistant || 'antigravity' }, s = JSON.stringify(now);
        if (s !== shape) { shape = s; build(now); }
        frame();
      },
      unpick() { picked = null; draw(); },
    };
  }

  window.Building = Object.freeze({ mount });
})();

'use strict';
// 首页：天际线 + 今日牌桌（2026-12-11 用户：小区做首页主角；大胆精美，要抓眼球、显得高级；动效多一点但克制舒服）。
//
//   上半屏是天际线：每个项目一栋楼，一层一排窗。亮灯 = 这一层正在干活；窗口呼吸着橙光 = 这一层在等你；脚手架 = 还没开工的层；
//   楼顶的小铃铛写着几件事等你；交付完的楼顶插一面小旗。天色跟着当地时间走（清晨、白天、傍晚、夜里），深色模式是夜景。
//   很久没动的项目退到后排，小一号、淡一些。鼠标停在楼上，楼微微升起，旁边浮出各层的状态；点楼进项目，点某一层直接进那层。
//
//   下半屏是「等你拿主意」的牌：一叠卡片，最上面一张摊开（问题、推荐和理由、每个选项选了会怎样）。
//   点选项 → 选项旁的圆环转起来，答案落定后收拢成对勾（和聊天室的决定卡片同一套动作）→ 卡片飞回它那栋楼的铃铛里。
//   往右甩 = 照推荐办，往左甩 = 稍后再说（放到这叠的最底下）；键盘 → ← 一样，↓ 展开详情，Esc 收起。
//   「展开」时卡片从原地长大成一张大卡（FLIP），背后的天际线虚化，只有它那栋楼亮着。
//   谁在干活只看天际线的亮灯和左栏（2026-12-17 删掉了右边重复的「正在干活」卡片，牌桌只放等你拿主意的事）。
//
//   HomeSky.mount(host, { onVisit(project, floor), onDecide(card, option, reason) → Promise<'done'|'reason'|void>, onOpen(card),
//                         onLater(card) })
//     .update({ projects, cards })     projects：projects:list 的项目（带 brief）；cards：pending-cards.js 的卡片（带 project、projectName）
//
// 数据都是现成的（projects:list 带上 cards）；这里只画、只把点击交回 app.js。减少动态效果时：云不飘、窗不闪、卡片不飞，直接到终点。
window.HomeSky = (() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const M = () => window.Motion;
  const calm = () => !window.Motion || window.Motion.calm();
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined && text !== null) n.textContent = text; return n; };
  const sv = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(SVG, tag);
    for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) n.setAttribute(k, v);
    if (parent) parent.append(n);
    return n;
  };
  const hashOf = text => { let h = 2166136261; for (const c of String(text)) { h ^= c.codePointAt(0); h = Math.imul(h, 16777619) >>> 0; } return h; };
  // a little deterministic dice for one building: the same project always gets the same windows left dark
  const dice = seed => () => { seed = (Math.imul(seed ^ (seed >>> 15), 2246822507) + 0x9e3779b9) >>> 0; return seed / 4294967296; };

  // ---- one building ------------------------------------------------------------------------------------------------------
  const STYLES = ['brick', 'glass', 'deco', 'white'];
  const styleOf = name => STYLES[Math.imul(hashOf(name), 2654435761) >>> 30];
  const BAND = 30, LOBBY = 40, SIDE = 16, SCALE = 1.3;
  function floorState(f) {
    if (f.state === 'shell') return 'shell';
    const rooms = f.rooms || [];
    if (rooms.some(r => r.need)) return 'wait';
    if (rooms.some(r => r.running || r.retrying || r.fetching)) return 'lit';
    if (f.state === 'done') return 'done';
    return 'off';
  }
  // the bands from the ground up; a project with no floors yet still stands as a one-storey lobby with scaffolding
  function building(p, back = false) {
    const b = p.brief || { floors: [] };
    const h = hashOf(p.name);
    const style = styleOf(p.name);
    const floors = [...(b.floors || [])].sort((x, y) => (x.level || 0) - (y.level || 0));
    const bands = floors.length ? floors : [{ id: null, level: 1, name: '', state: 'shell', rooms: [] }];
    const W = style === 'glass' ? 104 + (h >> 4) % 22 : style === 'white' ? 132 + (h >> 4) % 26 : style === 'deco' ? 112 + (h >> 4) % 18 : 118 + (h >> 4) % 22;
    const crown = { brick: 34, glass: 46, deco: 58, white: 26 }[style];
    const roll = dice(h);
    const bodyH = bands.length * BAND + LOBBY;
    const H = bodyH + crown;
    const svg = sv('svg', { viewBox: `-6 0 ${W + SIDE + 12} ${H}`, width: Math.round((W + SIDE + 12) * SCALE), height: Math.round(H * SCALE), class: 'sky-svg', 'aria-hidden': 'true' });
    const top = crown;   // y where the body starts
    const defs = sv('defs', {}, svg);
    const gid = 'g' + h.toString(36) + (back ? 'b' : '');
    const grad = sv('linearGradient', { id: gid, x1: 0, y1: 0, x2: 1, y2: 1 }, defs);
    sv('stop', { offset: 0, style: 'stop-color:var(--hs-' + style + '-hi)' }, grad);
    sv('stop', { offset: 1, style: 'stop-color:var(--hs-' + style + ')' }, grad);
    // the side: a narrower, darker face on the right gives the building its depth
    sv('path', { d: `M${W} ${top} L${W + SIDE} ${top + 6} L${W + SIDE} ${H} L${W} ${H} Z`, class: 'sk-side', style: `fill:var(--hs-${style}-side)` }, svg);
    sv('rect', { x: 0, y: top, width: W, height: bodyH, class: 'sk-face', fill: `url(#${gid})` }, svg);
    // a thin highlight along the left edge where the light comes from
    sv('rect', { x: 0, y: top, width: 2, height: bodyH, class: 'sk-rim' }, svg);
    // shade gathers towards the street (drawn over the facade, under the windows)
    const ao = sv('linearGradient', { id: gid + 'a', x1: 0, y1: 0, x2: 0, y2: 1 }, defs);
    sv('stop', { offset: 0, 'stop-color': '#000', 'stop-opacity': 0 }, ao);
    sv('stop', { offset: .7, 'stop-color': '#000', 'stop-opacity': 0 }, ao);
    sv('stop', { offset: 1, 'stop-color': '#000', 'stop-opacity': .22 }, ao);
    sv('rect', { x: 0, y: top, width: W + SIDE, height: bodyH, fill: `url(#${gid}a)`, class: 'sk-ao' }, svg);
    const out = { svg, W, H: H * SCALE, style, bands: [], tint: ((h >> 11) % 17) - 8 };
    // ---- the floors: one band each, from the lobby upwards ----
    bands.forEach((f, i) => {
      const y = top + (bands.length - 1 - i) * BAND;
      const state = floorState(f);
      const g = sv('g', { class: 'sk-band st-' + state }, svg);
      if (f.id) g.dataset.floor = f.id;
      sv('rect', { x: 0, y, width: W + SIDE, height: BAND, class: 'sk-hit' }, g);
      if (state === 'shell') { scaffold(g, W, y); out.bands.push({ f, y, state }); return; }
      // floor line
      sv('rect', { x: 0, y: y + BAND - 2, width: W, height: 2, class: 'sk-slab' }, g);
      windows(g, style, W, y, state, roll);
      // the side face gets a few windows too, narrower, in perspective
      for (let k = 0; k < 2; k++) {
        const lit = state === 'lit' || state === 'wait' ? roll() > .25 : state === 'done' && roll() > .7;
        sv('path', { d: `M${W + 3 + k * 7} ${y + 8 + k} l5 1 v14 l-5 -1 z`, class: 'sk-win side' + (lit ? ' on' : '') + (state === 'wait' && lit ? ' wait' : '') }, g);
      }
      out.bands.push({ f, y, state });
    });
    lobby(svg, style, W, top + bands.length * BAND, b.working > 0, h);
    roof(svg, style, W, top, b, h, bands[bands.length - 1]?.state === 'shell' || floors.some(f => f.state === 'shell'));
    return out;
  }
  function windows(g, style, W, y, state, roll) {
    const lit = state === 'lit' || state === 'wait';
    const cls = on => 'sk-win' + (on ? ' on' : '') + (on && state === 'wait' ? ' wait' : '') + (on && state === 'done' ? ' soft' : '');
    const pick = () => lit ? roll() > .14 : state === 'done' ? roll() > .72 : roll() > .93;
    const flick = n => n;
    if (style === 'glass') {
      // a ribbon of glass across the band, cut by mullions; lit panes glow behind the glass
      const n = Math.max(4, Math.floor((W - 10) / 14));
      const w = (W - 10) / n;
      for (let k = 0; k < n; k++) flick(sv('rect', { x: 5 + k * w + .8, y: y + 6, width: w - 1.6, height: BAND - 11, class: cls(pick()) + ' pane' }, g));
      sv('rect', { x: 4, y: y + 5, width: W - 8, height: 1.2, class: 'sk-trim' }, g);
    } else if (style === 'white') {
      // ribbon windows over a balcony rail
      const n = Math.max(3, Math.floor((W - 16) / 26));
      const w = (W - 16) / n;
      for (let k = 0; k < n; k++) flick(sv('rect', { x: 8 + k * w + 2, y: y + 5, width: w - 4, height: 14, rx: 1.5, class: cls(pick()) }, g));
      sv('rect', { x: 5, y: y + 21, width: W - 10, height: 1.4, class: 'sk-rail' }, g);
      for (let x = 8; x < W - 6; x += 6) sv('rect', { x, y: y + 21, width: .9, height: 6, class: 'sk-rail' }, g);
    } else if (style === 'deco') {
      // tall narrow windows in pairs between pilasters
      const n = Math.max(3, Math.floor((W - 12) / 24));
      const w = (W - 12) / n;
      for (let k = 0; k < n; k++) {
        const x = 6 + k * w;
        sv('rect', { x: x - 1, y, width: 2.4, height: BAND, class: 'sk-trim' }, g);
        flick(sv('rect', { x: x + 4, y: y + 5, width: (w - 11) / 2, height: 19, class: cls(pick()) }, g));
        flick(sv('rect', { x: x + 5.5 + (w - 11) / 2, y: y + 5, width: (w - 11) / 2, height: 19, class: cls(pick()) }, g));
      }
    } else {
      // brick: square windows with a sill and a lintel
      const n = Math.max(3, Math.floor((W - 14) / 22));
      const w = (W - 14) / n;
      for (let k = 0; k < n; k++) {
        const x = 7 + k * w + (w - 12) / 2;
        sv('rect', { x: x - 1, y: y + 4, width: 14, height: 2, class: 'sk-trim' }, g);
        flick(sv('rect', { x, y: y + 6, width: 12, height: 15, rx: .8, class: cls(pick()) }, g));
        sv('rect', { x: x - 1.5, y: y + 21, width: 15, height: 1.8, class: 'sk-trim' }, g);
      }
    }
  }
  function scaffold(g, W, y) {
    sv('rect', { x: 2, y: y + 2, width: W - 4, height: BAND - 2, class: 'sk-net' }, g);
    for (let x = 2; x <= W - 1; x += (W - 4) / 3) sv('rect', { x: x - .8, y, width: 1.6, height: BAND, class: 'sk-pole' }, g);
    sv('rect', { x: 0, y: y + BAND - 2, width: W, height: 2, class: 'sk-pole' }, g);
    const step = (W - 4) / 3;
    for (let k = 0; k < 3; k++) sv('path', { d: `M${2 + k * step} ${y + BAND - 2} L${2 + (k + 1) * step} ${y + 2}`, class: 'sk-brace' }, g);
  }
  function lobby(svg, style, W, y, working, h) {
    sv('rect', { x: -3, y, width: W + 6, height: 4, class: 'sk-cornice' }, svg);
    const dw = Math.min(30, W * .26), dx = (W - dw) / 2;
    sv('rect', { x: dx, y: y + 12, width: dw, height: LOBBY - 12, class: 'sk-door' + (working ? ' on' : '') }, svg);
    sv('rect', { x: dx + dw / 2 - .6, y: y + 12, width: 1.2, height: LOBBY - 12, class: 'sk-trim' }, svg);
    // the awning, in the building's own colour
    const hue = ['var(--hs-awn-1)', 'var(--hs-awn-2)', 'var(--hs-awn-3)', 'var(--hs-awn-4)'][(h >> 7) % 4];
    sv('path', { d: `M${dx - 8} ${y + 8} h${dw + 16} l-4 7 h${-(dw + 8)} z`, style: 'fill:' + hue, class: 'sk-awning' }, svg);
    // shop windows either side of the door
    for (const sx of [8, W - 8 - Math.max(16, dx - 18)]) sv('rect', { x: sx, y: y + 14, width: Math.max(16, dx - 18), height: 16, rx: 1, class: 'sk-win shop' + (working ? ' on soft' : '') }, svg);
    // two small planters
    for (const px of [dx - 12, dx + dw + 5]) { sv('rect', { x: px, y: y + LOBBY - 6, width: 7, height: 6, class: 'sk-pot' }, svg); sv('circle', { cx: px + 3.5, cy: y + LOBBY - 9, r: 4.5, class: 'sk-leaf' }, svg); }
  }
  function roof(svg, style, W, top, b, h, building) {
    const g = sv('g', { class: 'sk-roof' }, svg);
    if (style === 'brick') {
      sv('rect', { x: -3, y: top - 4, width: W + 6, height: 5, class: 'sk-cornice' }, g);
      // a water tower on legs
      const x = W * .62;
      for (const lx of [x + 2, x + 16]) sv('rect', { x: lx, y: top - 14, width: 1.6, height: 10, class: 'sk-pole' }, g);
      sv('rect', { x, y: top - 30, width: 20, height: 16, rx: 2, class: 'sk-tank' }, g);
      sv('path', { d: `M${x - 2} ${top - 30} L${x + 10} ${top - 36} L${x + 22} ${top - 30} Z`, class: 'sk-tank-top' }, g);
      sv('rect', { x: W * .18, y: top - 10, width: 14, height: 6, class: 'sk-vent' }, g);
    } else if (style === 'glass') {
      // a slanted crown and a mast with a beacon
      sv('path', { d: `M0 ${top} L0 ${top - 14} L${W} ${top - 28} L${W} ${top} Z`, class: 'sk-crown' }, g);
      sv('path', { d: `M${W} ${top - 28} L${W + SIDE} ${top - 22} L${W + SIDE} ${top + 6} L${W} ${top} Z`, class: 'sk-side', style: 'fill:var(--hs-glass-side)' }, g);
      sv('rect', { x: W * .72, y: top - 46, width: 1.6, height: 22, class: 'sk-pole' }, g);
      sv('circle', { cx: W * .72 + .8, cy: top - 46, r: 2.2, class: 'sk-beacon' }, g);
    } else if (style === 'deco') {
      // stepped crown and a spire
      sv('rect', { x: 10, y: top - 12, width: W - 20, height: 12, class: 'sk-crown' }, g);
      sv('rect', { x: 22, y: top - 24, width: W - 44, height: 12, class: 'sk-crown' }, g);
      sv('rect', { x: W / 2 - 10, y: top - 34, width: 20, height: 10, class: 'sk-crown' }, g);
      sv('path', { d: `M${W / 2 - 3} ${top - 34} L${W / 2} ${top - 58} L${W / 2 + 3} ${top - 34} Z`, class: 'sk-spire' }, g);
      for (const x of [16, W - 18]) sv('rect', { x, y: top - 11, width: 2, height: 11, class: 'sk-trim' }, g);
    } else {
      // a roof garden and solar panels
      sv('rect', { x: -2, y: top - 3, width: W + 4, height: 3, class: 'sk-cornice' }, g);
      for (let k = 0; k < 3; k++) sv('path', { d: `M${10 + k * 16} ${top - 3} l4 -9 h10 l-4 9 z`, class: 'sk-solar' }, g);
      for (const [x, r] of [[W - 34, 7], [W - 22, 9], [W - 10, 6]]) { sv('rect', { x: x - .7, y: top - 8, width: 1.4, height: 6, class: 'sk-pole' }, g); sv('circle', { cx: x, cy: top - 8 - r * .8, r, class: 'sk-leaf' }, g); }
    }
    if (building) {
      // something is still being built: a small tower crane leans over the roof
      const x = style === 'white' ? W * .35 : W * .28;
      sv('rect', { x, y: top - 52, width: 3, height: 52, class: 'sk-crane' }, g);
      sv('rect', { x: x - 22, y: top - 54, width: 64, height: 3, class: 'sk-crane' }, g);
      sv('path', { d: `M${x + 1.5} ${top - 66} L${x - 20} ${top - 54} M${x + 1.5} ${top - 66} L${x + 40} ${top - 54}`, class: 'sk-cable' }, g);
      sv('rect', { x: x + 36, y: top - 51, width: .8, height: 16, class: 'sk-cable' }, g);
      sv('rect', { x: x + 33, y: top - 35, width: 7, height: 5, class: 'sk-hook' }, g);
    }
    if (b.complete) {
      // delivered: a pennant on the roof
      const x = style === 'deco' ? W / 2 + 7 : W * .2;
      const y0 = style === 'deco' ? top - 40 : top - 4;
      sv('rect', { x, y: y0 - 26, width: 1.4, height: 26, class: 'sk-pole' }, g);
      sv('path', { d: `M${x + 1.4} ${y0 - 26} q7 2 14 0 q-3 5 0 10 q-7 2 -14 0 z`, class: 'sk-flag' }, g);
    }
  }

  // ---- the sky -----------------------------------------------------------------------------------------------------------
  // the hour sets the light: dawn, day, dusk or night (dark mode is always the night city)
  function phaseOf(date = new Date()) {
    const hr = date.getHours() + date.getMinutes() / 60;
    return hr >= 5 && hr < 8 ? 'dawn' : hr >= 8 && hr < 16.5 ? 'day' : hr >= 16.5 && hr < 19.5 ? 'dusk' : 'night';
  }
  function farCity(seed, cls, count, maxH) {
    const svg = sv('svg', { class: 'sky-far ' + cls, viewBox: '0 0 1600 200', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const r = dice(seed);
    let x = -10, d = 'M0 200';
    for (let i = 0; i < count && x < 1610; i++) {
      const w = 28 + r() * 70, hh = 30 + r() * maxH;
      d += ` L${x} ${200 - hh} L${x + w} ${200 - hh}`;
      if (r() > .7) d += ` L${x + w / 2 - 2} ${200 - hh} L${x + w / 2} ${200 - hh - 18} L${x + w / 2 + 2} ${200 - hh}`;
      x += w + r() * 6;
    }
    d += ' L1600 200 Z';
    sv('path', { d, class: 'far-shape' }, svg);
    // a few far windows, lit only at night (CSS)
    for (let i = 0; i < 70; i++) sv('rect', { x: r() * 1600, y: 200 - r() * maxH * .8, width: 2.2, height: 2.6, class: 'far-win' }, svg);
    return svg;
  }
  function skyLayers() {
    const sky = el('div', 'sky-air');
    const stars = el('div', 'sky-stars');
    const r = dice(20261211);
    for (let i = 0; i < 70; i++) {
      const s = el('i');
      s.style.left = (r() * 100).toFixed(2) + '%'; s.style.top = (r() * 70).toFixed(2) + '%';
      s.style.setProperty('--d', Math.round(r() * 6000) + 'ms'); s.style.setProperty('--s', (0.6 + r() * 1.4).toFixed(2));
      stars.append(s);
    }
    const orb = el('div', 'sky-orb');
    const clouds = el('div', 'sky-clouds');
    for (let i = 0; i < 4; i++) { const c = el('i'); c.style.setProperty('--i', i); clouds.append(c); }
    return { sky, stars, orb, clouds };
  }

  // ---- the decision card: the same language as the chat room's (room.js card): option in bold, what happens under it, 推荐 and why ---
  function mark() {
    const svg = sv('svg', { viewBox: '0 0 24 24', class: 'dk-mark', 'aria-hidden': 'true' });
    sv('circle', { cx: 12, cy: 12, r: 10, pathLength: 100, class: 'dm-ring' }, svg);
    sv('path', { d: 'M7.4 12.3l3.1 3.1 6.1-6.5', pathLength: 100, class: 'dm-tick' }, svg);
    return svg;
  }
  const actOpens = o => !o || !o.act || o.act.do === 'open';

  function mount(host, hooks = {}) {
    const root = el('div', 'hs');
    // the sky stage
    const stage = el('div', 'hs-stage');
    const { sky, stars, orb, clouds } = skyLayers();
    const far1 = farCity(7, 'f1', 60, 120), far2 = farCity(31, 'f2', 50, 80);
    const back = el('div', 'hs-row back'), front = el('div', 'hs-row front'), mist = el('div', 'hs-mist');
    const ground = el('div', 'hs-ground');
    const lamps = el('div', 'hs-lamps');
    for (let i = 0; i < 12; i++) { const l = el('i'); l.style.left = (4 + i * 8.4) + '%'; lamps.append(l); }
    const peek = el('div', 'hs-peek'); peek.hidden = true; peek.setAttribute('role', 'tooltip');
    const head = el('div', 'hs-head');
    const when = el('div', 'hs-when');
    const title = el('h1', 'hs-title');
    const sub = el('p', 'hs-sub');
    const tools = el('div', 'hs-tools');
    head.append(when, title, sub, tools);
    stage.append(sky, stars, orb, clouds, far2, far1, mist, back, front, ground, lamps, head, peek);
    // the table below: the deck of decisions and what is being worked on
    const table = el('div', 'hs-table');
    const deckZone = el('section', 'hs-deckzone'); deckZone.setAttribute('aria-label', '等你拿主意的事');
    const deckHead = el('div', 'hs-zone-head');
    const deckTitle = el('h2', '', '等你拿主意'), deckCount = el('span', 'hs-count'), keys = el('span', 'hs-keys');
    keys.innerHTML = '<kbd>↑</kbd> 打出＝照推荐办 <kbd>↓</kbd> 稍后 <kbd>←</kbd><kbd>→</kbd> 换一张 点牌看详情';
    deckHead.append(deckTitle, deckCount);
    const deck = el('div', 'hs-deck hs-hand'); deck.tabIndex = 0;
    deckZone.append(deckHead, deck, keys);
    // 2026-12-17: the 「正在干活」 cards beside the deck are gone — the skyline's lit windows and the left panel already say who is
    // at work, so the table holds only what waits for you.
    table.append(deckZone);
    root.append(stage, table);
    host.append(root);
    const home = host.closest('.home') || host;
    // while you talk the hand is gathered into one pile right above the box you type in (2026-12-23 用户：「卡牌貌似不见了」)
    const pile = el('div', 'hs-pile'); pile.hidden = true;
    pile.setAttribute('role', 'group'); pile.setAttribute('aria-label', '等你拿主意的事');
    const form = home.querySelector('.assistant-form');
    if (form) form.before(pile);
    const talkingNow = () => home.classList.contains('talking');

    let projects = [], cards = [], order = [], later = new Set(), answered = new Map(), busy = new Map(), drafts = new Map();
    let sig = '', cardSig = '', sheet = null, flying = false, stash = null;
    const ghosts = new Map();   // a card being answered stays until it has flown home, even once the data no longer has it
    let lots = [];                 // the order of the front row, kept between drawings
    const rang = new Map();        // project id → how many waited there when its bell last rang
    const byProject = new Map();   // project id → { node, bell, bands }
    const theme = matchMedia('(prefers-color-scheme: dark)');
    function paintSky() {
      const ph = theme.matches ? 'night' : phaseOf();
      root.dataset.phase = home.dataset.phase = ph;
      const d = new Date();
      const hr = d.getHours();
      const hello = hr < 5 ? '夜深了' : hr < 11 ? '早上好' : hr < 13 ? '中午好' : hr < 18 ? '下午好' : '晚上好';
      when.textContent = d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }) + '　' + hello;
    }
    const onSkyVis = () => { if (!document.hidden) paintSky(); };
    theme.addEventListener('change', paintSky);
    document.addEventListener('visibilitychange', onSkyVis);
    paintSky();
    setInterval(() => { if (!document.hidden) paintSky(); }, 5 * 60000);   // asleep: skip; back: repaint at once (onSkyVis)

    // the lights, stars and clouds stand still while another app is in front (a frame in the page taking the focus is still us)
    const rest = () => root.classList.toggle('resting', !document.hasFocus());
    window.addEventListener('blur', rest);
    window.addEventListener('focus', rest);
    // and for the moment something large opens, closes or changes places: one lit window that moves makes the whole city be painted
    // again in every frame, just when the page's own motion needs them (2026-12-23: 22 of 60 frames a second, 60 when it holds)
    const LARGE = '.home, .chat, .outline, .research-page, .side-panel, #settings, #attention-pop, #isle-ask, .mem, .wk';
    let holding = 0;
    const hold = () => {
      root.classList.add('holding');
      clearTimeout(holding);
      holding = setTimeout(() => root.classList.remove('holding'), M() ? M().ms('slow', 1.25) : 500);
    };
    document.addEventListener('transitionrun', e => { if (e.target.matches?.(LARGE)) hold(); });

    // ---- skyline ----
    function idOf(p) { return p.cityId || p.id || p.folder; }
    function drawCity() {
      byProject.clear();
      const list = projects.filter(p => p.brief);
      // a narrow window (a phone) keeps the busiest buildings in front at a size you can tap; the rest step back
      const room = Math.max(3, Math.floor((stage.clientWidth || 1200) / 128));
      const weight = p => (p.brief.waiting ? 1000 : 0) + (p.brief.working ? 100 : 0) + (p.brief.floors?.length || 0);
      const lively = list.filter(p => !p.brief.dim).sort((a, b) => weight(b) - weight(a) || a.name.localeCompare(b.name, 'zh-CN'));
      const fronts = lively.slice(0, room), backs = [...lively.slice(room), ...list.filter(p => p.brief.dim)];
      // most floors in the middle, the low ones towards the edges: a skyline rises and falls
      // how tall it looks, crane and bell included
      const looks = p => Math.max(1, p.brief.floors?.length || 0) * BAND + LOBBY + { brick: 34, glass: 46, deco: 58, white: 26 }[styleOf(p.name)]
        + ((p.brief.floors || []).some(f => f.state === 'shell') || !p.brief.floors?.length ? 66 : 0) + (p.brief.waiting ? 30 : 0);
      const ranked = [...fronts].sort((a, b) => looks(b) - looks(a) || a.name.localeCompare(b.name, 'zh-CN'));
      // rising from the left (under the head line) to the tallest about two thirds across, then one step down at the right
      let arranged = [...ranked].reverse();
      if (arranged.length >= 3) arranged.push(arranged.splice(arranged.length - 2, 1)[0]);
      // once placed, a building keeps its lot: a bell going quiet must not shuffle the street. A new or gone project re-plans it.
      const ids = arranged.map(idOf);
      if (lots.length === ids.length && ids.every(id => lots.includes(id))) arranged = lots.map(id => arranged.find(p => idOf(p) === id));
      lots = arranged.map(idOf);
      front.replaceChildren(...arranged.map((p, i) => tower(p, false, i, arranged.length)));
      back.replaceChildren(...backs.map((p, i) => tower(p, true, i, backs.length)));
      if (!list.length) {
        const lot = el('div', 'hs-lot'); lot.append(el('span', '', '空地 · 等你的第一栋楼'));
        front.replaceChildren(lot);
      }
      lightTop();
      fit();
      // the city rises once, on the first drawing; later drawings (new data) only change what changed
      if (list.length) requestAnimationFrame(() => setTimeout(() => { root.classList.add('risen'); dodge(); }, 1600));
    }
    // more buildings than fit: the whole row steps back a little (smaller), never off the edge
    // a bell that would sit on the headline moves down beside its roof instead
    function dodge() {
      const words = [title, sub, tools].map(n => n.getBoundingClientRect()).filter(r => r.width);
      for (const t of byProject.values()) {
        const b = t.bell; if (!b) continue;
        b.classList.remove('beside'); b.style.bottom = (t.g.H + 10) + 'px';
        const r = b.getBoundingClientRect();
        if (words.some(w => r.left < w.right + 8 && r.right > w.left - 8 && r.top < w.bottom + 6 && r.bottom > w.top - 6)) {
          b.classList.add('beside'); b.style.bottom = Math.max(20, t.g.H - 40) + 'px';
        }
      }
    }
    // where the street runs, how large the cards on it are, and how large the buildings can be over it. With nothing waiting the
    // street lies just above the box you type in and the buildings stand taller; while you talk the whole city is a strip on top.
    const FULL = 346;            // a hand of cards at its own size
    let dk = 1;                  // the size the hand is drawn at: what moves inside it is measured on the screen and divided by this
    const clamp = (n, a, b) => Math.max(a, Math.min(b, n));
    function fit() {
      const H = home.clientHeight, W = root.clientWidth;
      if (!H || !W) return;
      const talking = home.classList.contains('talking');
      const foot = talking ? 0 : (home.querySelector('.home-bottom')?.offsetHeight || 130) + 4;
      const dealt = !talking && visible().length > 0;
      if (!talking) { dk = clamp((H * .345) / FULL, .74, 1.05); root.style.setProperty('--dk', dk.toFixed(3)); root.style.setProperty('--foot', foot + 'px'); }
      const street = talking ? 24 : dealt ? Math.min(foot + FULL * dk, H * .55) : foot + clamp(H * .1, 58, 110);
      root.style.setProperty('--street', Math.round(street) + 'px');
      const top = talking ? 132 : H;
      const hr = { half: Math.max(title.offsetWidth, tools.offsetWidth, sub.offsetWidth) / 2 + 12, bottom: head.offsetTop + head.offsetHeight + 8 };
      for (const row of [front, back]) {
        const cs = getComputedStyle(row), pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight), small = row === back ? .7 : 1;
        let need = 0;
        for (const n of row.children) { const m = getComputedStyle(n); need += n.offsetWidth + parseFloat(m.marginLeft) + parseFloat(m.marginRight); }
        need += Math.max(0, row.children.length - 1) * (parseFloat(cs.columnGap) || 0);
        const room = row.clientWidth - pad;
        let k = Math.min(talking ? .8 : 1.6, need && room > 0 ? room / (need * small) : 1);
        // every building, with its bell, stays in the sky, and those under the headline stay clear of its words
        const mid = row.clientWidth / 2;
        for (const n of row.children) {
          const svg = n.querySelector('svg.sky-svg'); if (!svg) continue;
          const tall = (Number(svg.getAttribute('height')) + (n.querySelector('.hs-bell') ? 44 : 12)) * small;
          const near = Math.max(0, Math.abs(n.offsetLeft + n.offsetWidth / 2 - mid) - n.offsetWidth / 2) * small;   // how close it comes to the middle
          const free = (top - street - 14) / tall, under = (top - street - hr.bottom) / tall;
          k = Math.min(k, free);
          if (!talking && near * k < hr.half) k = Math.min(k, Math.max(under, .5, hr.half / Math.max(near, 1) <= free ? Math.min(hr.half / Math.max(near, 1), k) : 0));
        }
        row.style.setProperty('--k', Math.max(.2, k).toFixed(3));
      }
      if (root.classList.contains('risen') && !talking) setTimeout(dodge, M() ? M().ms('slow', 1.5) : 0);
    }
    let lastRoom = 0;
    new ResizeObserver(() => {
      const r = Math.max(3, Math.floor(stage.clientWidth / 128));
      if (r !== lastRoom && lastRoom) { lastRoom = r; drawCity(); } else { lastRoom = r; fit(); }
    }).observe(home);
    function tower(p, isBack, i, n) {
      const g = building(p, isBack);
      const node = el('button', 'hs-b s-' + g.style + (isBack ? ' back' : '') + (p.brief.waiting ? ' waits' : '') + (p.brief.folderMissing ? ' gone' : ''));
      node.type = 'button';
      node.dataset.project = idOf(p);
      node.style.setProperty('--i', i);
      node.style.setProperty('--n', n);
      node.style.setProperty('--tint', g.tint + 'deg');
      node.style.setProperty('--gap', (8 + (hashOf(p.name) >> 3) % 22) + 'px');
      node.setAttribute('aria-label', p.name + (p.brief.waiting ? '，' + p.brief.waiting + ' 件事等你' : '') + (p.brief.working ? '，' + p.brief.working + ' 处正在干活' : ''));
      const halo = el('span', 'hs-halo');
      node.append(halo, g.svg);
      const plate = el('span', 'hs-plate', p.name);
      node.append(plate);
      let bell = null;
      if (p.brief.waiting) {
        bell = el('span', 'hs-bell');
        bell.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 16V11a6 6 0 0 1 12 0v5l1.5 2h-15z"/><path d="M10 20a2 2 0 0 0 4 0"/></svg>';
        bell.append(el('b', '', String(p.brief.waiting)));
        bell.style.bottom = (g.H + 10) + 'px';
        if ((rang.get(idOf(p)) || 0) < p.brief.waiting) bell.classList.add('fresh');   // rings when something new waits there
        node.append(bell);
      }
      node.addEventListener('click', e => {
        const band = e.target.closest?.('[data-floor]');
        const f = band ? p.brief.floors.find(x => x.id === band.dataset.floor) : null;
        hooks.onVisit?.(p, f || null);
      });
      node.addEventListener('pointerenter', () => showPeek(p, node, g));
      node.addEventListener('focus', () => showPeek(p, node, g));
      node.addEventListener('pointerleave', hidePeek);
      node.addEventListener('blur', hidePeek);
      node.addEventListener('pointermove', e => {
        const band = e.target.closest?.('[data-floor]');
        for (const r of peek.querySelectorAll('[data-floor]')) r.classList.toggle('on', Boolean(band) && r.dataset.floor === band.dataset.floor);
        for (const b of node.querySelectorAll('.sk-band')) b.classList.toggle('hover', b === band);
      });
      rang.set(idOf(p), p.brief.waiting || 0);
      byProject.set(idOf(p), { node, bell, g });
      return node;
    }
    const STATE_WORDS = { shell: '待开工', wait: '等你拿主意', lit: '正在干活', done: '做完了', off: '歇着' };
    function showPeek(p, node, g) {
      if (sheet || home.classList.contains('talking')) return;
      const rows = [...g.bands].reverse().map(({ f, state }) => {
        const row = el('div', 'pk-row st-' + state);
        if (f.id) row.dataset.floor = f.id;
        const need = (f.rooms || []).find(r => r.need)?.need?.words;
        row.append(el('span', 'pk-lv', f.level ? f.level + 'F' : ''), el('span', 'pk-name', f.name || '还没有层'), el('span', 'pk-st', need || STATE_WORDS[state]));
        // 谁在干活（2026-12-18）：亮着的这一层，正在做的那几步是谁、哪个模型、多大思考强度，和步骤树卡片上同一个头像
        const runs = state === 'lit' ? (f.steps?.steps || []).filter(x => x.state === 'doing' && x.run?.ai) : [];
        if (runs.length && window.StepFlow?.runBadge) {
          const crew = el('span', 'pk-crew');
          const seen = new Set();
          for (const x of runs) { const k = x.run.ai + '|' + x.run.model; if (seen.has(k) || seen.size >= 3) continue; seen.add(k); crew.append(window.StepFlow.runBadge(x.run, { small: true, live: true })); }
          row.append(crew);
        }
        return row;
      });
      const headLine = el('div', 'pk-head'); headLine.append(el('b', '', p.name));
      if (p.brief.goal) headLine.append(el('span', '', p.brief.goal));
      peek.replaceChildren(headLine, ...rows, el('div', 'pk-foot', '点楼进项目，点某一层直接进那一层'));
      const sr = stage.getBoundingClientRect(), nr = node.getBoundingClientRect();
      peek.hidden = false;
      const pw = peek.offsetWidth, ph = peek.offsetHeight;
      const right = nr.right - sr.left + 14;
      const x = right + pw < sr.width - 8 ? right : Math.max(8, nr.left - sr.left - pw - 14);
      const y = Math.max(12, Math.min(sr.height - ph - 50, nr.bottom - sr.top - g.H - 10));
      peek.style.left = x + 'px'; peek.style.top = y + 'px';
      peek.style.transformOrigin = (x > nr.left - sr.left ? 'left' : 'right') + ' center';
      root.classList.add('peeking'); node.classList.add('lifted');
    }
    function hidePeek() {
      peek.hidden = true; root.classList.remove('peeking');
      for (const n of front.querySelectorAll('.lifted')) n.classList.remove('lifted');
      for (const n of back.querySelectorAll('.lifted')) n.classList.remove('lifted');
      for (const b of root.querySelectorAll('.sk-band.hover')) b.classList.remove('hover');
    }

    // ---- the head line ----
    function words() {
      const n = visible().length;
      const floorsAtWork = projects.reduce((s, p) => s + (p.brief?.floors || []).filter(f => (f.rooms || []).some(r => r.running)).length, 0);
      if (!projects.length) return ['有什么新想法？', '小区还是一片空地。随口说一句，我陪你把它想清楚，盖起第一栋楼。'];
      if (n && floorsAtWork) return [n + ' 件事等你拿主意，' + floorsAtWork + ' 层楼正在干活。', '每件事我都写好了推荐，照推荐办只要一下。'];
      if (n) return [n + ' 件事等你拿主意。', '每件事我都写好了推荐，照推荐办只要一下。'];
      if (floorsAtWork) return ['没有要你操心的事，' + floorsAtWork + ' 层楼正在干活。', '有新想法随时跟我说，我把它想清楚再盖楼。'];
      return ['小区今天很安静。', '有新想法随时跟我说，我把它想清楚再盖楼。'];
    }
    function drawHead() {
      const [t, s] = words();
      if (title.textContent !== t) {
        title.textContent = t;
        M()?.animate(title, [{ opacity: 0, transform: 'translateY(6px)', filter: 'blur(4px)' }, { opacity: 1, transform: 'none', filter: 'none' }], { duration: 'slow', easing: 'out' });
      }
      sub.textContent = s;
    }

    // ---- the deck ----
    function visible() {
      const ids = new Set(cards.map(c => c.id));
      for (const id of answered.keys()) if (!ids.has(id)) answered.delete(id);
      return order.map(id => cards.find(c => c.id === id)).filter(c => c && !answered.has(c.id));
    }
    function syncOrder() {
      const ids = cards.map(c => c.id);
      order = [...order.filter(id => ids.includes(id) && !later.has(id)), ...ids.filter(id => !order.includes(id) && !later.has(id)), ...[...later].filter(id => ids.includes(id))];
      for (const id of [...later]) if (!ids.includes(id)) later.delete(id);
    }
    // the opened card: the big card on top, its options dealt out under it like a hand of their own
    function sheetNodes(c) {
      const t = byProject.get(c.project);
      const big = el('article', 'dk-big s-' + (t?.g.style || 'brick'));
      big.append(art(c, t, true));
      const body = el('div', 'dk-big-body');
      const tag = el('div', 'dk-tag');
      tag.append(el('b', '', c.projectName || ''), el('span', '', c.where || ''));
      const foot = el('div', 'dk-foot');
      const laterBtn = el('button', 'dk-later', '稍后再说'); laterBtn.type = 'button'; laterBtn.addEventListener('click', () => putLater(c));
      const close = el('button', 'dk-close', '收起'); close.type = 'button'; close.addEventListener('click', () => closeSheet());
      foot.append(laterBtn, close);
      tag.append(foot);
      body.append(tag, el('h3', 'dk-q', c.question));
      const rec = Number.isInteger(c.recommended) && c.options[c.recommended] ? c.recommended : null;
      const why = el('div', 'dk-why');
      if (rec !== null) why.append(el('b', '', '推荐「' + c.options[rec].label + '」'), document.createTextNode(c.why ? '：' + c.why : ''));
      else why.textContent = c.why || '这件事要你判断，我不替你推荐。';
      if (!c.trouble) body.append(why);
      if (c.detail) body.append(el('div', 'dk-detail', c.detail));
      const state = busy.get(c.id);
      if (state?.error) body.append(el('div', 'dk-error', state.error));
      big.append(body);
      const fan = el('div', 'dk-fan');
      const n = c.options.length;
      fan.style.setProperty('--n', n);
      c.options.forEach((o, i) => {
        const row = el('div', 'dk-opt' + (i === rec ? ' recommended' : '') + (state?.i === i ? ' ' + state.phase : '') + (state?.phase === 'chosen' && state.i !== i ? ' faded' : ''));
        row.style.setProperty('--r', ((i - (n - 1) / 2) * 2.2).toFixed(2) + 'deg');
        row.style.setProperty('--i', i);
        const b = el('button', 'dk-pick'); b.type = 'button';
        b.disabled = Boolean(state) && state.phase !== 'error';
        const w = el('span', 'dk-words');
        if (i === rec) w.append(el('span', 'dk-badge', '推荐'));
        w.append(el('span', 'dk-label', o.label));
        if (o.consequence) w.append(el('span', 'dk-cons', o.consequence));
        const tick = el('span', 'dk-tick'); tick.append(mark());
        b.append(w, tick);
        b.setAttribute('aria-label', o.label + (i === rec ? '（推荐）' : '') + (o.consequence ? '：' + o.consequence : ''));
        b.addEventListener('click', () => choose(c, i));
        row.append(b);
        const d = drafts.get(c.id);
        if (d && d.i === i) {
          const form = el('div', 'dk-draft');
          const input = el('input'); input.placeholder = '哪里不行？说一句就好'; input.maxLength = 500; input.value = d.text;
          input.addEventListener('input', () => { d.text = input.value; });
          input.addEventListener('keydown', e => { if (e.key === 'Enter' && input.value.trim()) choose(c, i); });
          const go = el('button', 'dk-go', '退回'); go.type = 'button'; go.addEventListener('click', () => choose(c, i));
          const why = (o.reasons || []).map(r => { const n = el('button', 'dk-go dk-why-pick', r); n.type = 'button'; n.addEventListener('click', () => { d.text = r; choose(c, i); }); return n; });
          if (why.length) { const quick = el('div', 'dk-draft dk-why-row'); quick.append(...why); row.append(quick); }
          form.append(input, go); row.append(form);
          requestAnimationFrame(() => input.focus());
        }
        fan.append(row);
      });
      return [big, fan];
    }
    // ---- the hand: every decision is a playing card, fanned out on the table (2026-12-11 用户：卡牌，不是列表) ----
    // A card's face: whose it is (the building's colour and floor, in two corners like a playing card), the question, and the
    // recommended answer as the one thing to play. Tap the card to open it (every option, what each does, the whole story).
    let sel = 0;
    // the card's picture: the building it is about, standing in its own little dusk, the floor that asks lit up
    function art(c, t, big = false) {
      const a = el('div', 'dk-art');
      if (c.trouble && window.TroubleFigure) { a.classList.add('dk-art-trouble'); a.append(window.TroubleFigure.figure(c.trouble)); return a; }   // 断在哪
      a.append(el('i', 'dk-art-glow'), el('i', 'dk-art-stars'));
      if (t?.g?.svg) {
        const pic = t.g.svg.cloneNode(true);
        pic.removeAttribute('width'); pic.removeAttribute('height');
        pic.classList.add('dk-art-b');
        const lv = Number((/(\d+)F/.exec(c.where || '') || [])[1]);
        const band = Number.isFinite(lv) ? t.g.bands.find(b => b.f.level === lv) : null;
        if (band?.f.id) pic.querySelector(`[data-floor="${CSS.escape(band.f.id)}"]`)?.classList.add('asked');
        a.append(pic);
      }
      const idx = (/\d+F/.exec(c.where || '') || [''])[0];
      if (idx) { a.append(el('b', 'dk-idx', idx)); if (!big) a.append(el('b', 'dk-idx flip', idx)); }
      a.append(el('i', 'dk-foil'));
      return a;
    }
    function faceNode(c, i, n) {
      const t = byProject.get(c.project);
      const node = el('article', 'dk-face s-' + (t?.g.style || 'brick') + (i === sel ? ' sel' : ''));
      node.dataset.card = c.id;
      const off = i - (n - 1) / 2;
      node.style.setProperty('--off', off);
      node.style.setProperty('--abs', Math.abs(off));
      node.style.setProperty('--z', i === sel ? 50 : 20 - Math.round(Math.abs(off) * 2));
      const who = el('div', 'dk-face-who');
      who.append(el('b', '', c.projectName || ''), el('span', '', String(c.where || '').replace(/^\d+F\s*/, '')));
      const q = el('h3', 'dk-face-q', c.question);
      node.append(art(c, t), who, q);
      const rec = Number.isInteger(c.recommended) && c.options[c.recommended] ? c.recommended : null;
      const state = busy.get(c.id);
      const play = el('div', 'dk-opt dk-play-row' + (rec !== null ? ' recommended' : '') + (state && state.i === rec ? ' ' + state.phase : ''));
      const b = el('button', 'dk-play'); b.type = 'button';
      b.disabled = Boolean(state) && state.phase !== 'error';
      const words = el('span', 'dk-play-words');
      if (rec !== null) words.append(el('small', '', '推荐'), el('b', '', c.options[rec].label));
      else words.append(el('small', '', '要你判断'), el('b', '', '看看各个选项'));
      const tick = el('span', 'dk-tick'); tick.append(mark());
      b.append(words, tick);
      b.setAttribute('aria-label', rec !== null ? '照推荐办：' + c.options[rec].label : '打开看选项');
      b.addEventListener('click', e => { e.stopPropagation(); if (rec !== null) choose(c, rec); else expand(c); });
      play.append(b);
      node.append(play);
      if (state?.error) node.append(el('div', 'dk-error', state.error));
      node.addEventListener('click', () => { if (!node.classList.contains('dragged')) expand(c); });
      node.addEventListener('pointerenter', () => { if (sel !== i && !flying) { sel = i; markSel(); } });
      grab(node, c);
      return node;
    }
    function markSel() {
      [...deck.querySelectorAll('.dk-face')].forEach((n, i) => {
        n.classList.toggle('sel', i === sel);
        n.style.setProperty('--z', i === sel ? 50 : 20 - Math.round(Math.abs(Number(n.style.getPropertyValue('--off'))) * 2));
      });
      lightTop();
    }
    // the pile: up to three small cards one behind the other, the top one's question, and its recommended answer to play
    let pileLeaving = null;
    function drawPile() {
      const all = visible(), list = all.slice(0, 7), up = talkingNow() && list.length > 0;
      if (!up) {
        if (pile.hidden || pileLeaving) return;
        if (calm()) { pile.hidden = true; return; }
        pile.classList.add('leaving');   // out of the flow at once, so the street is measured without it
        pileLeaving = pile.animate([{ opacity: 1, translate: '0 0' }, { opacity: 0, translate: '0 14px' }], { duration: M().ms('exit'), easing: M().ease('in'), fill: 'forwards' });
        pileLeaving.onfinish = () => { pileLeaving.cancel(); pileLeaving = null; pile.classList.remove('leaving'); pile.hidden = true; };
        return;
      }
      if (pileLeaving) { pileLeaving.cancel(); pileLeaving = null; pile.classList.remove('leaving'); pile.hidden = true; }
      const arriving = pile.hidden, was = pile.dataset.card, held = pile.contains(document.activeElement) ? document.activeElement.className : '';
      sel = Math.min(sel, list.length - 1);
      const c = list[sel], state = busy.get(c.id), rec = Number.isInteger(c.recommended) && c.options[c.recommended] ? c.recommended : null;
      pile.dataset.card = c.id;
      const minis = el('span', 'pl-stack');
      [0, 1, 2].slice(0, Math.min(3, list.length)).reverse().forEach(back => {
        const x = list[(sel + back) % list.length], t = byProject.get(x.project);
        const m = el('span', 'pl-mini s-' + (t?.g.style || 'brick'));
        m.style.setProperty('--back', back);
        m.append(art(x, t, true));
        minis.append(m);
      });
      const open = el('button', 'pl-open'); open.type = 'button';
      const words = el('span', 'pl-words');
      words.append(el('small', '', (c.projectName ? c.projectName + ' · ' : '') + (all.length > 1 ? all.length + ' 件事等你拿主意' : '等你拿主意')), el('b', '', c.question));
      open.append(minis, words);
      open.setAttribute('aria-label', '打开这张牌：' + c.question);
      open.addEventListener('click', () => expand(c));
      const kids = [open];
      if (list.length > 1) {
        const next = el('button', 'pl-next'); next.type = 'button';
        next.setAttribute('aria-label', '换一张'); next.title = '换一张';
        next.append(window.Icon ? window.Icon('chevrons-right') : document.createTextNode('›'));
        next.addEventListener('click', () => { sel = (sel + 1) % list.length; markSel(); drawPile(); });
        kids.push(next);
      }
      const play = el('div', 'dk-opt dk-play-row pl-play' + (rec !== null ? ' recommended' : '') + (state && state.i === rec ? ' ' + state.phase : ''));
      const b = el('button', 'dk-play'); b.type = 'button';
      b.disabled = Boolean(state) && state.phase !== 'error';
      const say = el('span', 'dk-play-words'), tick = el('span', 'dk-tick');
      say.append(el('b', '', rec !== null ? c.options[rec].label : '看看各个选项'));
      tick.append(mark()); b.append(say, tick);
      b.addEventListener('click', () => { if (rec !== null) choose(c, rec); else expand(c); });
      play.append(b); kids.push(play);
      if (state?.error) kids.push(el('div', 'dk-error', state.error));
      pile.replaceChildren(...kids);
      pile.hidden = false;
      if (held) pile.getElementsByClassName(held)[0]?.focus({ preventScroll: true });
      if (calm()) return;
      if (arriving) {   // the hand comes down from the street and is squared up into the pile
        pile.animate([{ opacity: 0, translate: '0 -34px' }, { opacity: 1, translate: '0 0' }], { duration: M().ms('slow', 1.3), easing: M().ease('spring') });
        minis.querySelectorAll('.pl-mini').forEach((m, i) => m.animate([{ translate: (i - 1) * 46 + 'px -30px', rotate: (i - 1) * 16 + 'deg' }, {}], { duration: M().ms('slow', 1.5), easing: M().ease('spring') }));
      } else if (was !== c.id) {
        words.animate([{ opacity: 0, translate: '0 6px' }, { opacity: 1, translate: '0 0' }], { duration: M().ms('base'), easing: M().ease('out') });
        minis.lastChild.animate([{ translate: '-16px -8px', rotate: '-14deg', opacity: .3 }, { opacity: 1 }], { duration: M().ms('slow'), easing: M().ease('spring') });
      }
    }
    // the card on the screen: the small one on top of the pile while you talk, the one in the hand otherwise
    const cardOnScreen = id => (talkingNow() ? (pile.hidden ? null : pile.querySelector('.pl-mini:last-child')) : deck.querySelector(`[data-card="${CSS.escape(id)}"]`));
    function drawDeck(entering = false) {
      drawPile();
      const list = visible().slice(0, 7);
      deckCount.textContent = visible().length ? visible().length + ' 张' : '';
      root.classList.toggle('bare', !list.length);
      deck.tabIndex = list.length ? 0 : -1;
      if (!list.length) {
        deck.replaceChildren();
        lightTop(); fit();
        return;
      }
      sel = Math.min(sel, list.length - 1);
      const before = new Map([...deck.querySelectorAll('.dk-face')].map(n => [n.dataset.card, n.getBoundingClientRect()]));
      deck.style.setProperty('--n', list.length);
      deck.replaceChildren(...list.map((c, i) => faceNode(c, i, list.length)));
      if (!before.size) fit();
      if (sheet) {   // the opened card stands in for its place in the hand
        const here = cardOnScreen(sheet.id);
        if (here) { here.style.visibility = 'hidden'; sheet.from = here; }
      }
      // the hand closes up: each card glides from where it was; a card new to the hand is dealt in from below
      if (!calm()) [...deck.querySelectorAll('.dk-face')].forEach((n, i) => {
        const was = before.get(n.dataset.card), now = n.getBoundingClientRect();
        if (was) {
          const dx = was.left - now.left, dy = was.top - now.top;
          if (Math.abs(dx) + Math.abs(dy) > 1) n.animate([{ translate: `${dx / dk}px ${dy / dk}px` }, { translate: '0 0' }], { duration: M().ms('slow', 1.2), easing: M().ease('spring') });
        } else if (before.size) {   // one new card joins the hand
          n.animate([{ opacity: 0, translate: '0 60px', rotate: '6deg' }, { opacity: 1, translate: '0 0', rotate: getComputedStyle(n).rotate }],
            { duration: M().ms('slow', 1.4), easing: M().ease('spring'), fill: 'backwards' });
        } else if (entering) {      // the hand is dealt: the cards come up as one squared stack, then spread into a fan
          const dx = deck.clientWidth / 2 - (n.offsetLeft + n.offsetWidth / 2);
          n.animate([
            { opacity: 0, translate: `${dx}px 90px`, rotate: '0deg', offset: 0 },
            { opacity: 1, translate: `${dx}px 0px`, rotate: '0deg', offset: .38 },
            { opacity: 1, translate: '0 0', rotate: getComputedStyle(n).rotate, offset: 1 },
          ], { duration: M().ms('slow', 2.6), delay: M().ms('slow') + i * M().ms('stagger'), easing: M().ease('flow'), fill: 'backwards' });
        }
      });
      lightTop();
    }
    // the building of the card in hand gets a soft light: this is the one the card is about
    function lightTop() {
      const top = visible()[sel];
      for (const [id, t] of byProject) t.node.classList.toggle('asked', Boolean(top) && id === top.project);
    }

    async function choose(c, i, viaSwipe = false) {
      const o = c.options[i];
      if (!o || (busy.has(c.id) && busy.get(c.id).phase !== 'error')) return;
      if (actOpens(o)) { if (sheet) closeSheet(true); await hooks.onDecide?.(c, i, null); return; }   // the page it leads to is not left under this card
      const d = drafts.get(c.id);
      const reason = d && d.i === i ? d.text.trim() : null;
      if (o.act?.why && !reason) { drafts.set(c.id, { i, text: d?.text || '' }); redraw(); return; }
      ghosts.set(c.id, c);
      busy.set(c.id, { i, phase: 'picking' }); redraw();
      let res;
      try { res = await hooks.onDecide?.(c, i, reason); }
      catch (error) { ghosts.delete(c.id); busy.set(c.id, { i, phase: 'error', error: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); redraw(); busy.delete(c.id); return; }
      if (res === 'asked') { ghosts.delete(c.id); busy.delete(c.id); drafts.delete(c.id); if (sheet) closeSheet(true); redraw(); return; }   // the last word is asked for in its own card; this one stays until it is given
      if (res === 'reason') { ghosts.delete(c.id); busy.delete(c.id); drafts.set(c.id, { i, text: '' }); redraw(); return; }
      drafts.delete(c.id);
      busy.set(c.id, { i, phase: 'chosen landing' }); redraw();
      flying = true;   // from here until it has flown home, a redraw would restart the tick: new data waits (stash)
      await wait(calm() ? 0 : 1150);
      await flyHome(c);
      flying = false;
      answered.set(c.id, Date.now()); busy.delete(c.id); ghosts.delete(c.id);
      if (sheet) closeSheet(true);
      redraw(true);
      drawHead();
      if (stash) { const next = stash; stash = null; update(next); }
    }
    const wait = ms => new Promise(r => setTimeout(r, ms));
    function redraw(entering = false) { if (sheet) fillSheet(); drawDeck(entering); }
    // the card goes home: it shrinks into the bell of its building, the bell rings once
    async function flyHome(c) {
      const node = (sheet && sheet.box) || (talkingNow() ? pile : cardOnScreen(c.id));
      const t = byProject.get(c.project);
      if (!node || calm()) return;
      if (sheet) {   // the city comes back into focus first, so the card is seen landing on its roof
        root.classList.remove('sheeted');
        veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: M().ms('base'), easing: M().ease('out'), fill: 'forwards' });
      }
      const from = node.getBoundingClientRect(), z = sheet || talkingNow() ? 1 : dk;
      const target = (t?.bell || t?.node)?.getBoundingClientRect();
      if (target) {
        const dx = target.left + target.width / 2 - (from.left + from.width / 2), dy = target.top + target.height / 2 - (from.top + from.height / 2);
        const a = node.animate([
          { transform: 'none', opacity: 1, offset: 0 },
          { transform: `translate(${dx * .35 / z}px, ${(dy * .55 - 40) / z}px) scale(.55) rotate(-4deg)`, opacity: .9, offset: .45 },
          { transform: `translate(${dx / z}px, ${dy / z}px) scale(.04)`, opacity: 0, offset: 1 },
        ], { duration: M().ms('slow', 1.5), easing: M().ease('flow'), fill: 'forwards' });
        await a.finished.catch(() => {});
        if (t?.bell) t.bell.animate([{ transform: 'scale(1) rotate(0)' }, { transform: 'scale(1.3) rotate(-14deg)' }, { transform: 'scale(1.1) rotate(10deg)' }, { transform: 'scale(1) rotate(0)' }], { duration: M().ms('slow', 1.4), easing: M().ease('out') });
        if (t) t.node.animate([{ filter: 'brightness(1)' }, { filter: 'brightness(1.25)' }, { filter: 'brightness(1)' }], { duration: M().ms('slow', 2), easing: M().ease('flow') });
      } else {
        await node.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-20px) scale(.95)' }], { duration: M().ms('exit'), easing: M().ease('in'), fill: 'forwards' }).finished.catch(() => {});
      }
    }
    async function putLater(c) {
      const node = cardOnScreen(c.id);
      if (node && !calm()) await node.animate([{ translate: '0 0', opacity: 1 }, { translate: '0 90px', opacity: 0 }], { duration: M().ms('exit'), easing: M().ease('in'), fill: 'forwards' }).finished.catch(() => {});
      later.add(c.id); order = order.filter(id => id !== c.id); order.push(c.id);
      hooks.onLater?.(c);
      drawDeck(true);
    }
    // drag a card: up out of the hand plays it (the recommended answer), down puts it to the back for later.
    // It follows the finger 1:1; let go, and the distance or a flick decides.
    function grab(node, c) {
      let sx = 0, sy = 0, dy = 0, id = null, lastY = 0, lastT = 0, v = 0, on = false;
      node.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button, input, a')) return;
        sx = e.clientX; sy = e.clientY; dy = 0; v = 0; lastY = e.clientY; lastT = e.timeStamp; id = e.pointerId; on = true; node.classList.remove('dragged');
        node.setPointerCapture(id);
      });
      node.addEventListener('pointermove', e => {
        if (!on || e.pointerId !== id) return;
        dy = e.clientY - sy;
        const dx = e.clientX - sx;
        if (e.timeStamp > lastT) { v = (e.clientY - lastY) / (e.timeStamp - lastT); lastY = e.clientY; lastT = e.timeStamp; }
        if (Math.abs(dy) + Math.abs(dx) > 6) node.classList.add('dragging', 'dragged');
        node.style.translate = `${dx / dk}px ${dy / dk}px`;
      });
      const end = e => {
        if (!on || e.pointerId !== id) return;
        on = false; node.classList.remove('dragging');
        const rec = Number.isInteger(c.recommended) ? c.recommended : null;
        const from = node.style.translate; node.style.translate = '';
        if ((dy < -110 || (dy < -40 && v < -.6)) && rec !== null) { choose(c, rec, true); return; }
        if (dy > 90 || (dy > 30 && v > .6)) { putLater(c); return; }
        if (from) M()?.animate(node, [{ translate: from }, { translate: '0 0' }], { duration: 'slow', easing: 'spring' });
        setTimeout(() => node.classList.remove('dragged'), 0);
      };
      node.addEventListener('pointerup', end);
      node.addEventListener('pointercancel', end);
    }
    deck.addEventListener('keydown', e => {
      const list = visible().slice(0, 7), c = list[sel];
      if (!c || e.target.closest('input')) return;
      const rec = Number.isInteger(c.recommended) ? c.recommended : null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); sel = (sel + (e.key === 'ArrowRight' ? 1 : -1) + list.length) % list.length; markSel(); }
      else if (e.key === 'ArrowUp' && rec !== null) { e.preventDefault(); choose(c, rec); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); putLater(c); }
      else if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); expand(c); }
    });

    // ---- the card opened up: it grows from where it lies into a large card; the city behind goes soft ----
    const veil = el('div', 'hs-veil'); veil.hidden = true;
    veil.addEventListener('click', () => closeSheet());
    document.body.append(veil);
    function fillSheet() {
      if (!sheet) return;
      const c = cards.find(x => x.id === sheet.id);
      if (!c) { closeSheet(true); return; }
      sheet.box.replaceChildren(...sheetNodes(c));
      sheet.box.dataset.card = c.id;
    }
    const P = 'perspective(1600px) ';
    const centre = r => [r.left + r.width / 2, r.top + r.height / 2];
    // open a card the way a card is turned over: it lifts out of the hand, turns as it travels to the middle and grows,
    // and comes face up as the big card; then its options are dealt out from under it
    async function expand(c) {
      if (sheet || flying) return;
      const from = cardOnScreen(c.id), small = talkingNow();
      const box = el('div', 'dk-sheet'); box.dataset.phase = root.dataset.phase;
      box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', c.question);
      sheet = { id: c.id, box, from };
      fillSheet();
      document.body.append(box);
      box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSheet(); } });
      veil.hidden = false; root.classList.add('sheeted');
      for (const [id, t] of byProject) t.node.classList.toggle('focus', id === c.project);
      box.tabIndex = -1; box.focus({ preventScroll: true });
      if (!from || calm()) { if (from) from.style.visibility = 'hidden'; return; }
      const big = box.querySelector('.dk-big'), opts = [...box.querySelectorAll('.dk-fan > .dk-opt')];
      veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: M().ms('slow'), easing: M().ease('out') });
      // the card in hand becomes a loose card in the air
      // (from the pile the small card grows into the one it stands for, which waits unseen in the hand)
      const face = small ? deck.querySelector(`[data-card="${CSS.escape(c.id)}"]`) || from : from;
      const a = from.getBoundingClientRect(), w = face.offsetWidth, h = face.offsetHeight, cs = getComputedStyle(from);
      const fly = face.cloneNode(true);
      fly.classList.add('dk-flyer'); fly.dataset.phase = root.dataset.phase; fly.classList.remove('sel');
      const [ax, ay] = centre(a);
      Object.assign(fly.style, { left: ax - w / 2 + 'px', top: ay - h / 2 + 'px', width: w + 'px', height: h + 'px', rotate: '0deg', translate: '0 0', scale: '1' });
      document.body.append(fly);
      from.style.visibility = 'hidden';
      big.style.visibility = 'hidden'; opts.forEach(o => { o.style.visibility = 'hidden'; });
      const bb = big.getBoundingClientRect(), [bx, by] = centre(bb), k = bb.height / h;
      const r0 = cs.rotate === 'none' ? '0deg' : cs.rotate, s0 = small ? from.offsetHeight / h : (cs.scale === 'none' ? 1 : Number(cs.scale) || 1) * dk;
      const turn = M().ms('slow', 1.7);
      await fly.animate([
        { transform: `${P}translate(0, ${small ? 0 : -26}px) rotate(${r0}) scale(${s0})`, offset: 0 },
        { transform: `${P}translate(0, -70px) rotate(0deg) scale(${s0 * 1.08})`, offset: .32 },
        { transform: `${P}translate(${bx - ax}px, ${by - ay}px) rotateY(90deg) scale(${k})`, offset: 1 },
      ], { duration: turn, easing: M().ease('flow'), fill: 'forwards' }).finished.catch(() => {});
      fly.remove();
      if (sheet?.box !== box) return;
      const bigNow = box.querySelector('.dk-big'); bigNow.style.visibility = '';
      bigNow.animate([{ transform: `${P}rotateY(-90deg)` }, { transform: `${P}rotateY(0deg)` }], { duration: M().ms('slow', 1.5), easing: M().ease('spring') });
      bigNow.querySelector('.dk-foil')?.animate([{ translate: '-120% 0', opacity: 1 }, { translate: '220% 0', opacity: 1 }], { duration: M().ms('slow', 2), delay: M().ms('base'), easing: M().ease('out'), fill: 'backwards' });
      // the options fan out from under the big card, one after another
      const bc = bigNow.getBoundingClientRect();
      [...box.querySelectorAll('.dk-fan > .dk-opt')].forEach((o, i) => {
        o.style.visibility = '';
        const r = o.getBoundingClientRect(), [ox, oy] = centre(r);
        o.animate([{ translate: `${bc.left + bc.width / 2 - ox}px ${bc.bottom - 60 - oy}px`, rotate: '0deg', scale: .8, opacity: 0 },
          { translate: '0 0', rotate: getComputedStyle(o).rotate, scale: 1, opacity: 1 }],
        { duration: M().ms('slow', 1.3), delay: M().ms('base', .6) + i * M().ms('stagger') * 2, easing: M().ease('spring'), fill: 'backwards' });
      });
    }
    async function closeSheet(now = false) {
      if (!sheet) return;
      const { box, from } = sheet;
      sheet = null;
      root.classList.remove('sheeted');
      for (const t of byProject.values()) t.node.classList.remove('focus');
      const target = cardOnScreen(box.dataset.card || '') || from, z = talkingNow() ? 1 : dk;
      if (!now && !calm() && target && target.isConnected) {
        // the reverse: options gathered up, the card turns face down, and drops back into its place in the hand
        const big = box.querySelector('.dk-big');
        veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: M().ms('slow'), easing: M().ease('in'), fill: 'forwards' });
        const bc = big.getBoundingClientRect();
        [...box.querySelectorAll('.dk-fan > .dk-opt')].forEach(o => {
          const [ox, oy] = centre(o.getBoundingClientRect());
          o.animate([{ opacity: 1 }, { translate: `${bc.left + bc.width / 2 - ox}px ${bc.bottom - 60 - oy}px`, rotate: '0deg', scale: .8, opacity: 0 }], { duration: M().ms('exit'), easing: M().ease('in'), fill: 'forwards' });
        });
        await big.animate([{ transform: `${P}rotateY(0deg)` }, { transform: `${P}rotateY(90deg)` }], { duration: M().ms('exit'), delay: M().ms('fast'), easing: M().ease('in'), fill: 'forwards' }).finished.catch(() => {});
        const [bx, by] = centre(bc), [tx, ty] = centre(target.getBoundingClientRect()), k = bc.height / target.offsetHeight;
        box.remove();
        target.style.visibility = '';
        target.animate([{ transform: `${P}translate(${(bx - tx) / z}px, ${(by - ty) / z}px) rotateY(-90deg) scale(${k / z})` }, { transform: `${P}translate(0, 0) rotateY(0deg) scale(1)` }],
          { duration: M().ms('slow', 1.2), easing: M().ease('out') });
      }
      box.remove(); veil.hidden = true;
      for (const a of veil.getAnimations()) a.cancel();
      if (target) target.style.visibility = '';
      (talkingNow() ? pile.querySelector('.pl-open') : deck)?.focus({ preventScroll: true });
    }

    // what only says when something was looked at or how long it takes: different at every reading, and not drawn here
    const CLOCK = new Set(['eta', 'pace', 'observedAt', 'since', 'fresh', 'changed']);
    function update(args = {}) {
      if (flying) { stash = args; return; }
      const { projects: list = [], cards: next = [] } = args;
      const s = JSON.stringify(list.map(p => [idOf(p), p.name, p.brief]), (k, v) => (CLOCK.has(k) ? undefined : v));
      if (s !== sig) { sig = s; projects = list; drawCity(); }
      const cs = JSON.stringify(next);
      if (cs !== cardSig) {
        const fresh = !cardSig;
        cardSig = cs; cards = next.filter(c => c && c.id && Array.isArray(c.options) && c.options.length);
        for (const [id, c] of ghosts) if (!cards.some(x => x.id === id)) cards.push(c);
        syncOrder();
        for (const id of busy.keys()) if (!cards.some(c => c.id === id)) busy.delete(id);
        redraw(fresh);
      }
      drawHead();
    }
    return { update, tools, root, place: () => { drawPile(); fit(); }, close: () => closeSheet(true), get open() { return Boolean(sheet); } };
  }
  return { mount, building, phaseOf };
})();

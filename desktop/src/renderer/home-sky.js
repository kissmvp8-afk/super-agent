'use strict';
// 首页：天际线 + 今日牌桌（2026-12-11 用户：小区做首页主角；大胆精美，要抓眼球、显得高级；动效多一点但克制舒服）。
//
//   上半屏是天际线：每个项目一栋楼，一层一排窗。亮灯 = 这一层正在干活；窗口呼吸着橙光 = 这一层在等你；脚手架 = 还没开工的层；
//   楼顶的小铃铛写着几件事等你；交付完的楼顶插一面小旗。天色跟着当地时间走（清晨、白天、傍晚、夜里），深色模式是夜景。
//   很久没动的项目退到后排，小一号、淡一些。鼠标停在楼上，楼微微升起，旁边浮出各层的状态；点楼进项目，点某一层直接进那层。
//
//   下半屏左边是「等你拿主意」的牌：一叠卡片，最上面一张摊开（问题、推荐和理由、每个选项选了会怎样）。
//   点选项 → 选项旁的圆环转起来，答案落定后收拢成对勾（和聊天室的决定卡片同一套动作）→ 卡片飞回它那栋楼的铃铛里。
//   往右甩 = 照推荐办，往左甩 = 稍后再说（放到这叠的最底下）；键盘 → ← 一样，↓ 展开详情，Esc 收起。
//   「展开」时卡片从原地长大成一张大卡（FLIP），背后的天际线虚化，只有它那栋楼亮着。
//   右边是「正在干活」：哪栋楼哪一层在做哪一步、做了几步、做了多久；指着一行，天际线上那一层会亮一下。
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
    if (rooms.some(r => r.running)) return 'lit';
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
    keys.innerHTML = '<kbd>→</kbd> 照推荐办 <kbd>←</kbd> 稍后 <kbd>↓</kbd> 展开';
    deckHead.append(deckTitle, deckCount, keys);
    const deck = el('div', 'hs-deck'); deck.tabIndex = 0;
    const swipeHint = el('div', 'hs-swipe');
    swipeHint.append(el('span', 'l', '稍后再说'), el('span', 'r', '照推荐办'));
    deckZone.append(deckHead, swipeHint, deck);
    const liveZone = el('section', 'hs-livezone'); liveZone.setAttribute('aria-label', '正在干活');
    const liveHead = el('div', 'hs-zone-head'); liveHead.append(el('h2', '', '正在干活'), el('span', 'hs-count'));
    const live = el('ol', 'hs-live');
    liveZone.append(liveHead, live);
    table.append(deckZone, liveZone);
    root.append(stage, table);
    host.append(root);

    let projects = [], cards = [], order = [], later = new Set(), answered = new Map(), busy = new Map(), drafts = new Map();
    let sig = '', cardSig = '', sheet = null, flying = false, stash = null;
    const ghosts = new Map();   // a card being answered stays until it has flown home, even once the data no longer has it
    let lots = [];                 // the order of the front row, kept between drawings
    const rang = new Map();        // project id → how many waited there when its bell last rang
    const byProject = new Map();   // project id → { node, bell, bands }
    const theme = matchMedia('(prefers-color-scheme: dark)');
    function paintSky() {
      const ph = theme.matches ? 'night' : phaseOf();
      root.dataset.phase = ph;
      const d = new Date();
      const hr = d.getHours();
      const hello = hr < 5 ? '夜深了' : hr < 11 ? '早上好' : hr < 13 ? '中午好' : hr < 18 ? '下午好' : '晚上好';
      when.textContent = d.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' }) + '　' + hello;
    }
    theme.addEventListener('change', paintSky);
    paintSky();
    setInterval(paintSky, 5 * 60000);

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
      if (list.length) requestAnimationFrame(() => setTimeout(() => root.classList.add('risen'), 1600));
    }
    // more buildings than fit: the whole row steps back a little (smaller), never off the edge
    function fit() {
      for (const row of [front, back]) {
        row.style.setProperty('--k', 1);
        const cs = getComputedStyle(row), pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight);
        let need = 0;
        for (const n of row.children) { const m = getComputedStyle(n); need += n.offsetWidth + parseFloat(m.marginLeft) + parseFloat(m.marginRight); }
        need += Math.max(0, row.children.length - 1) * (parseFloat(cs.columnGap) || 0);
        const room = row.clientWidth - pad;
        if (need > room && room > 0) row.style.setProperty('--k', (room / need).toFixed(3));
      }
    }
    let lastRoom = 0;
    new ResizeObserver(() => {
      const r = Math.max(3, Math.floor(stage.clientWidth / 128));
      if (r !== lastRoom && lastRoom) { lastRoom = r; drawCity(); } else { lastRoom = r; fit(); }
    }).observe(stage);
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
      if (sheet) return;
      const rows = [...g.bands].reverse().map(({ f, state }) => {
        const row = el('div', 'pk-row st-' + state);
        if (f.id) row.dataset.floor = f.id;
        const need = (f.rooms || []).find(r => r.need)?.need?.words;
        row.append(el('span', 'pk-lv', f.level ? f.level + 'F' : ''), el('span', 'pk-name', f.name || '还没有层'), el('span', 'pk-st', need || STATE_WORDS[state]));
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

    // ---- what is being worked on ----
    function drawLive() {
      const rows = [];
      for (const p of projects) for (const f of p.brief?.floors || []) {
        if (!(f.rooms || []).some(r => r.running)) continue;
        const steps = f.steps?.steps || [];
        const done = steps.filter(s => s.state === 'done').length;
        const doing = steps.find(s => s.state === 'doing') || steps.find(s => s.state === 'wait');
        const since = doing?.since ? Math.max(1, Math.round((Date.now() - doing.since) / 60000)) : null;
        rows.push({ p, f, done, total: steps.length, doing: doing?.progressLabel || doing?.name || f.steps?.lead || f.rooms.find(r => r.running)?.words || '在做', since });
      }
      liveHead.querySelector('.hs-count').textContent = rows.length ? rows.length + ' 层' : '';
      if (!rows.length) { live.replaceChildren(el('li', 'hs-quiet', projects.length ? '这会儿没有楼层在干活。' : '盖好楼，这里会列出每层正在做的事。')); return; }
      live.replaceChildren(...rows.slice(0, 6).map(({ p, f, done, total, doing, since }) => {
        const li = el('li', 'hs-lv');
        const b = el('button', 'hs-lv-row'); b.type = 'button';
        const dot = el('span', 'hs-lv-dot s-' + styleOf(p.name));
        const where = el('span', 'hs-lv-where'); where.append(el('b', '', p.name), el('span', '', (f.level ? f.level + 'F ' : '') + f.name));
        const what = el('span', 'hs-lv-what', doing);
        const bar = el('span', 'hs-lv-bar'); const fill = el('i'); fill.style.setProperty('--p', total ? Math.max(.06, done / total) : .3); bar.append(fill);
        const meta = el('span', 'hs-lv-meta', total ? done + ' / ' + total + ' 步' + (since ? ' · ' + (since < 60 ? since + ' 分钟' : Math.round(since / 60) + ' 小时') : '') : (since ? since + ' 分钟' : ''));
        b.append(dot, where, what, bar, meta);
        b.addEventListener('click', () => hooks.onVisit?.(p, f));
        const glow = on => { const t = byProject.get(idOf(p)); if (!t) return; t.node.classList.toggle('lifted', on); t.node.querySelector(`[data-floor="${CSS.escape(f.id)}"]`)?.classList.toggle('hover', on); };
        b.addEventListener('pointerenter', () => glow(true)); b.addEventListener('pointerleave', () => glow(false));
        b.addEventListener('focus', () => glow(true)); b.addEventListener('blur', () => glow(false));
        li.append(b);
        return li;
      }), ...(rows.length > 6 ? [el('li', 'hs-quiet', '还有 ' + (rows.length - 6) + ' 层在干活')] : []));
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
    function cardNode(c, depth) {
      const node = el('article', 'dk-card' + (depth ? ' under' : ' top'));
      node.dataset.card = c.id;
      node.style.setProperty('--depth', depth);
      const t = byProject.get(c.project);
      const tag = el('div', 'dk-tag');
      const chip = el('span', 'dk-chip s-' + (t?.g.style || 'brick'));
      tag.append(chip, el('b', '', c.projectName || ''), el('span', '', c.where || ''));
      node.append(tag, el('h3', 'dk-q', c.question));
      if (depth) return node;
      const rec = Number.isInteger(c.recommended) && c.options[c.recommended] ? c.recommended : null;
      const why = el('div', 'dk-why');
      if (rec !== null) why.append(el('b', '', '推荐「' + c.options[rec].label + '」'), document.createTextNode(c.why ? '：' + c.why : ''));
      else why.textContent = c.why || '这件事要你判断，我不替你推荐。';
      node.append(why);
      const list = el('div', 'dk-options');
      const state = busy.get(c.id);
      c.options.forEach((o, i) => {
        const row = el('div', 'dk-opt' + (i === rec ? ' recommended' : '') + (state?.i === i ? ' ' + state.phase : '') + (state?.phase === 'chosen' && state.i !== i ? ' faded' : ''));
        const b = el('button', 'dk-pick'); b.type = 'button';
        b.disabled = Boolean(state);
        const w = el('span', 'dk-words');
        const lab = el('span', 'dk-label', o.label);
        if (i === rec) lab.append(el('span', 'dk-badge', '推荐'));
        w.append(lab);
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
          form.append(input, go); row.append(form);
          requestAnimationFrame(() => input.focus());
        }
        list.append(row);
      });
      node.append(list);
      const foot = el('div', 'dk-foot');
      const laterBtn = el('button', 'dk-later', '稍后再说'); laterBtn.type = 'button'; laterBtn.addEventListener('click', () => putLater(c));
      const more = el('button', 'dk-more', c.detail ? '看完整内容' : '展开'); more.type = 'button'; more.addEventListener('click', () => expand(c));
      foot.append(laterBtn, more);
      tag.append(foot);   // up by the name, so the whole card fits above the input box
      if (state?.error) node.append(el('div', 'dk-error', state.error));
      grab(node, c);
      return node;
    }
    function drawDeck(entering = false) {
      const list = visible();
      deckCount.textContent = list.length ? list.length + ' 件' : '';
      keys.hidden = !list.length;
      if (!list.length) {
        const empty = el('div', 'dk-empty');
        empty.append(el('span', 'dk-empty-mark'), el('b', '', '都处理好了'), el('span', '', '有新的事要你拿主意，会在这里出现。'));
        deck.replaceChildren(empty);
        return;
      }
      const nodes = list.slice(0, 3).map((c, i) => cardNode(c, i)).reverse();
      deck.replaceChildren(...nodes);
      if (sheet) {   // the opened card stands in for its place in the deck
        const here = deck.querySelector(`.dk-card[data-card="${CSS.escape(sheet.id)}"]`);
        if (here) { here.style.visibility = 'hidden'; sheet.from = here; }
      }
      if (entering) M()?.animate(deck.querySelector('.dk-card.top'), [{ opacity: 0, transform: 'translateY(16px) scale(.97)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', easing: 'spring' });
      lightTop();
    }
    // the building of the card on top gets a soft light: this is the one the card is about
    function lightTop() {
      const top = visible()[0];
      for (const [id, t] of byProject) t.node.classList.toggle('asked', Boolean(top) && id === top.project);
    }

    async function choose(c, i, viaSwipe = false) {
      const o = c.options[i];
      if (!o || (busy.has(c.id) && busy.get(c.id).phase !== 'error')) return;
      if (actOpens(o)) { await hooks.onDecide?.(c, i, null); return; }
      const d = drafts.get(c.id);
      const reason = d && d.i === i ? d.text.trim() : null;
      if (o.act?.why && !reason) { drafts.set(c.id, { i, text: d?.text || '' }); redraw(); return; }
      ghosts.set(c.id, c);
      busy.set(c.id, { i, phase: 'picking' }); redraw();
      let res;
      try { res = await hooks.onDecide?.(c, i, reason); }
      catch (error) { ghosts.delete(c.id); busy.set(c.id, { i, phase: 'error', error: String(error?.message || error).replace(/^Error invoking remote method '[^']+': (Error: )?/, '') }); redraw(); busy.delete(c.id); return; }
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
      const node = (sheet && sheet.box) || deck.querySelector(`.dk-card[data-card="${CSS.escape(c.id)}"]`);
      const t = byProject.get(c.project);
      if (!node || calm()) return;
      if (sheet) {   // the city comes back into focus first, so the card is seen landing on its roof
        root.classList.remove('sheeted');
        veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: M().ms('base'), easing: M().ease('out'), fill: 'forwards' });
      }
      const from = node.getBoundingClientRect();
      const target = (t?.bell || t?.node)?.getBoundingClientRect();
      if (target) {
        const dx = target.left + target.width / 2 - (from.left + from.width / 2), dy = target.top + target.height / 2 - (from.top + from.height / 2);
        const a = node.animate([
          { transform: 'none', opacity: 1, offset: 0 },
          { transform: `translate(${dx * .35}px, ${dy * .55 - 40}px) scale(.55) rotate(-4deg)`, opacity: .9, offset: .45 },
          { transform: `translate(${dx}px, ${dy}px) scale(.04)`, opacity: 0, offset: 1 },
        ], { duration: M().ms('slow', 1.5), easing: M().ease('flow'), fill: 'forwards' });
        await a.finished.catch(() => {});
        if (t?.bell) t.bell.animate([{ transform: 'scale(1) rotate(0)' }, { transform: 'scale(1.3) rotate(-14deg)' }, { transform: 'scale(1.1) rotate(10deg)' }, { transform: 'scale(1) rotate(0)' }], { duration: M().ms('slow', 1.4), easing: M().ease('out') });
        if (t) t.node.animate([{ filter: 'brightness(1)' }, { filter: 'brightness(1.25)' }, { filter: 'brightness(1)' }], { duration: M().ms('slow', 2), easing: M().ease('flow') });
      } else {
        await node.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateY(-20px) scale(.95)' }], { duration: M().ms('exit'), easing: M().ease('in'), fill: 'forwards' }).finished.catch(() => {});
      }
    }
    async function putLater(c) {
      const node = deck.querySelector(`.dk-card[data-card="${CSS.escape(c.id)}"]`);
      if (node && !calm()) await node.animate([{ transform: node.style.transform || 'none', opacity: 1 }, { transform: 'translate(-110%, 10px) rotate(-8deg)', opacity: 0 }], { duration: M().ms('slow'), easing: M().ease('in'), fill: 'forwards' }).finished.catch(() => {});
      later.add(c.id); order = order.filter(id => id !== c.id); order.push(c.id);
      hooks.onLater?.(c);
      drawDeck(true);
    }
    // swipe: right = the recommended answer, left = later
    function grab(node, c) {
      let start = null, dx = 0, id = null, lastX = 0, lastT = 0, v = 0;
      node.addEventListener('pointerdown', e => {
        if (e.button !== 0 || e.target.closest('button, input, a, details')) return;
        start = e.clientX; dx = 0; v = 0; lastX = e.clientX; lastT = e.timeStamp; id = e.pointerId; node.setPointerCapture(id); node.classList.add('dragging');
      });
      node.addEventListener('pointermove', e => {
        if (start === null || e.pointerId !== id) return;
        dx = e.clientX - start;
        if (e.timeStamp > lastT) { v = (e.clientX - lastX) / (e.timeStamp - lastT); lastX = e.clientX; lastT = e.timeStamp; }
        node.style.transform = `translateX(${dx}px) rotate(${dx / 24}deg)`;
        swipeHint.style.setProperty('--l', Math.max(0, Math.min(1, -dx / 120)));
        swipeHint.style.setProperty('--r', Math.max(0, Math.min(1, dx / 120)));
      });
      const end = e => {
        if (start === null || e.pointerId !== id) return;
        start = null; node.classList.remove('dragging');
        swipeHint.style.setProperty('--l', 0); swipeHint.style.setProperty('--r', 0);
        const rec = Number.isInteger(c.recommended) ? c.recommended : null;
        if ((dx > 120 || (dx > 40 && v > .6)) && rec !== null && !actOpens(c.options[rec])) { node.style.transform = ''; choose(c, rec, true); return; }
        if (dx < -120 || (dx < -40 && v < -.6)) { putLater(c); return; }
        const from = node.style.transform; node.style.transform = '';
        M()?.animate(node, [{ transform: from }, { transform: 'none' }], { duration: 'slow', easing: 'spring' });
      };
      node.addEventListener('pointerup', end);
      node.addEventListener('pointercancel', end);
    }
    deck.addEventListener('keydown', e => {
      const c = visible()[0];
      if (!c || e.target.closest('input')) return;
      const rec = Number.isInteger(c.recommended) ? c.recommended : null;
      if (e.key === 'ArrowRight' && rec !== null) { e.preventDefault(); choose(c, rec); }
      else if (e.key === 'ArrowLeft') { e.preventDefault(); putLater(c); }
      else if (e.key === 'ArrowDown') { e.preventDefault(); expand(c); }
    });

    // ---- the card opened up: it grows from where it lies into a large card; the city behind goes soft ----
    const veil = el('div', 'hs-veil'); veil.hidden = true;
    veil.addEventListener('click', () => closeSheet());
    document.body.append(veil);
    function fillSheet() {
      if (!sheet) return;
      const c = cards.find(x => x.id === sheet.id);
      if (!c) { closeSheet(true); return; }
      const inner = cardNode(c, 0);
      inner.classList.add('open');
      inner.querySelector('.dk-more')?.remove();
      if (c.detail) { const d = el('div', 'dk-detail', c.detail); inner.insertBefore(d, inner.querySelector('.dk-options')); }
      const close = el('button', 'dk-close', '收起'); close.type = 'button'; close.addEventListener('click', () => closeSheet());
      inner.querySelector('.dk-foot').append(close);
      sheet.box.replaceChildren(...inner.childNodes);
      sheet.box.className = inner.className + ' sheet';
      sheet.box.dataset.card = c.id;
    }
    function expand(c) {
      if (sheet || flying) return;
      const from = deck.querySelector(`.dk-card[data-card="${CSS.escape(c.id)}"]`);
      const box = el('article', 'dk-card top open sheet');
      box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); box.setAttribute('aria-label', c.question);
      sheet = { id: c.id, box, from };
      fillSheet();
      document.body.append(box);
      box.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); closeSheet(); } });
      veil.hidden = false; root.classList.add('sheeted');
      for (const [id, t] of byProject) t.node.classList.toggle('focus', id === c.project);
      if (from) from.style.visibility = 'hidden';
      box.tabIndex = -1; box.focus({ preventScroll: true });
      if (!from || calm()) return;
      const a = from.getBoundingClientRect(), b = box.getBoundingClientRect();
      const sx = a.width / b.width, sy = a.height / b.height;
      box.animate([
        { transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${sx}, ${sy})`, borderRadius: '18px', transformOrigin: 'top left' },
        { transform: 'none', transformOrigin: 'top left' },
      ], { duration: M().ms('slow', 1.25), easing: M().ease('spring') });
      // the content does not stretch: it fades up once the card has nearly arrived
      [...box.children].forEach((n, i) => n.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }],
        { duration: M().ms('base'), delay: M().ms('fast') + i * M().ms('stagger'), easing: M().ease('out'), fill: 'backwards' }));
      veil.animate([{ opacity: 0 }, { opacity: 1 }], { duration: M().ms('slow'), easing: M().ease('out') });
    }
    async function closeSheet(now = false) {
      if (!sheet) return;
      const { box, from } = sheet;
      sheet = null;
      root.classList.remove('sheeted');
      for (const t of byProject.values()) t.node.classList.remove('focus');
      const target = deck.querySelector(`.dk-card[data-card="${CSS.escape(box.dataset.card || '')}"]`) || from;
      if (!now && !calm() && target && target.isConnected) {
        const a = target.getBoundingClientRect(), b = box.getBoundingClientRect();
        veil.animate([{ opacity: 1 }, { opacity: 0 }], { duration: M().ms('exit'), easing: M().ease('in') });
        await box.animate([{ transform: 'none', transformOrigin: 'top left' },
          { transform: `translate(${a.left - b.left}px, ${a.top - b.top}px) scale(${a.width / b.width}, ${a.height / b.height})`, transformOrigin: 'top left', opacity: .6 }],
        { duration: M().ms('slow'), easing: M().ease('out') }).finished.catch(() => {});
      }
      box.remove(); veil.hidden = true;
      for (const a of veil.getAnimations()) a.cancel();
      if (target) target.style.visibility = '';
      deck.focus({ preventScroll: true });
    }

    function update(args = {}) {
      if (flying) { stash = args; return; }
      const { projects: list = [], cards: next = [] } = args;
      const s = JSON.stringify(list.map(p => [idOf(p), p.name, p.brief]));
      if (s !== sig) { sig = s; projects = list; drawCity(); drawLive(); }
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
    return { update, tools, root, close: () => closeSheet(true), get open() { return Boolean(sheet); } };
  }
  return { mount, building, phaseOf };
})();

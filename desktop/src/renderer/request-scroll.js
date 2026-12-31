'use strict';
// 过程回放「长卷」（2026-12-22 用户选的 A 长卷、成品折里的缩影、长图和视频）：paints what request-scroll-plan.js laid out.
//   RequestScroll.thumb(host, { story, title, onOpen })            the whole scroll, small; a click opens it
//   RequestScroll.open({ story, title, from, play, save, say })     the scroll over the whole window: drag it, play it, keep it
//   RequestScroll.close()
// One canvas painter for the window, the thumbnail, the picture and the film, so what is kept is what was seen. The state of a drawing is
// only where the playhead stands (x) and how far the view has drawn back to the whole scroll (z 0..1), so dragging and filming are the
// same thing as playing. The page has no Node; a picture or film goes to main.js (story:save), which asks where to put it.
(function () {
  const P = window.ScrollPlan;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; };
  const clamp = (v, a = 0, b = 1) => Math.max(a, Math.min(b, v)), out = v => 1 - (1 - clamp(v)) ** 3, soft = v => { v = clamp(v); return v * v * (3 - 2 * v); };
  const pop = v => { v = clamp(v); return v === 0 ? 0 : 1 + 2.2 * (v - 1) ** 3 + 1.2 * (v - 1) ** 2; };
  const calm = () => (window.Motion ? window.Motion.calm() : matchMedia('(prefers-reduced-motion: reduce)').matches);
  const POP = 38;   // px of paper a thing takes to appear once the playhead has passed it

  // ---- paint ----
  const NAMES = ['bg', 'panel', 'text', 'muted', 'line', 'gold', 'accent', 'accent-text', 'cinnabar', 'pool-2'];
  function palette() {
    const st = getComputedStyle(document.documentElement), c = {};
    for (const n of NAMES) c[n] = st.getPropertyValue('--' + n).trim() || '#888';
    c.serif = st.getPropertyValue('--font-serif').trim() || 'serif';
    c.sans = st.getPropertyValue('--font-sans').trim() || 'sans-serif';
    return c;
  }
  const picture = (svg, size) => new Promise(done => {
    svg.setAttribute('xmlns', 'http://www.w3.org/2000/svg'); svg.setAttribute('width', size); svg.setAttribute('height', size);
    const img = new Image();
    img.onload = () => done(img); img.onerror = () => done(null);
    img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(new XMLSerializer().serializeToString(svg));
  });
  async function stamps(plan, c) {
    const art = new Map(), jobs = [];
    for (const ai of new Set(plan.marks.filter(m => m.ai).map(m => m.ai))) for (const check of [false, true]) {
      const svg = window.AiFace.svg(ai, { check });
      if (!svg) continue;
      const rim = svg.querySelector('.af-rim');   // the stylesheet does not reach a picture
      rim.setAttribute('fill', 'none');
      if (!check) rim.setAttribute('stroke', 'rgba(128,128,128,.4)'); else rim.setAttribute('stroke-width', '2');
      jobs.push(picture(svg, 160).then(img => img && art.set(ai + (check ? '|check' : ''), img)));
    }
    for (const k of ['nuo', 'yan', 'cheng']) { const svg = window.Seal.make(k); svg.setAttribute('style', 'color:' + c.cinnabar + ';fill:currentColor'); jobs.push(picture(svg, 300).then(img => img && art.set('seal|' + k, img))); }
    jobs.push(document.fonts.load('40px ' + c.serif, plan.title + plan.marks.map(m => m.text || '').join('') + '等你停了天小时分钟月日').catch(() => {}), document.fonts.load('14px ' + c.sans, '0123').catch(() => {}));
    await Promise.all(jobs);
    return art;
  }
  const trace = (g, d) => { g.beginPath(); for (const [k, ...n] of d) (k === 'M' ? g.moveTo(...n) : k === 'L' ? g.lineTo(...n) : g.bezierCurveTo(...n)); };

  // the paper: x, how far it is unrolled; everything before it is on it
  function paper(g, plan, art, c, x, { bare = false, small = false } = {}) {   // small: too small to read a module's name
    const { W, H, mid } = plan;
    g.lineCap = 'round'; g.lineJoin = 'round';
    g.fillStyle = c.panel; g.fillRect(0, 0, W, H);
    g.strokeStyle = c.gold; g.globalAlpha = .55; g.lineWidth = 1;
    for (const y of [12, H - 12]) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
    g.globalAlpha = 1;
    for (const f of plan.folds) {   // the paper folded over the hours nobody worked
      const k = out((x - f.x0) / POP); if (!k) continue;
      const w = (f.x1 - f.x0) / 5;
      for (let i = 0; i < 5; i++) {
        const a = f.x0 + i * w;
        g.fillStyle = c.text;
        g.globalAlpha = .06 * k; g.beginPath(); g.moveTo(a, 13); g.lineTo(a + w / 2, 25); g.lineTo(a + w / 2, H - 25); g.lineTo(a, H - 13); g.fill();
        g.globalAlpha = .02 * k; g.beginPath(); g.moveTo(a + w / 2, 25); g.lineTo(a + w, 13); g.lineTo(a + w, H - 13); g.lineTo(a + w / 2, H - 25); g.fill();
      }
      if (!bare) { g.globalAlpha = k; g.fillStyle = f.you ? c.text : c.muted; g.font = '14px ' + c.sans; g.textAlign = 'center'; g.fillText(f.words, (f.x0 + f.x1) / 2, H - 42); }
      g.globalAlpha = 1;
    }
    if (!bare) {
      g.fillStyle = c.muted; g.strokeStyle = c.muted; g.textAlign = 'center'; g.font = '13px ' + c.sans;
      for (const t of plan.ticks) { g.beginPath(); g.moveTo(t.x, 12); g.lineTo(t.x, 20); g.stroke(); g.fillText(t.text, t.x, 38); if (t.day) g.fillText(t.day, t.x, 56); }
    }
    title(g, plan, c);

    // ink, uncovered up to the playhead
    g.save(); g.beginPath(); g.rect(-20, 0, x + 20, H); g.clip();
    const S = (color, w, a = 1, dash = []) => { g.strokeStyle = color; g.lineWidth = w; g.globalAlpha = a; g.setLineDash(dash); };
    const row = (a, b, y) => { g.beginPath(); g.moveTo(a, y); g.lineTo(Math.max(a, b), y); g.stroke(); };
    const layer = { flow: 0, trunk: 1, wait: 1, note: 1, check: 2, back: 2, write: 3 };
    for (const n of plan.sorted ??= [...plan.ink].sort((a, b) => layer[a.kind] - layer[b.kind])) {
      if (n.x > x) continue;
      if (n.kind === 'write') { S(c.text, 15, n.faint ? .3 : .86); row(n.x, n.x1, n.y); if (n.x1 - n.x > 20) { S(c.panel, 2, .3); row(n.x + 8, n.x1 - 8, n.y - 3); } }
      else if (n.kind === 'check') { S(n.bad ? c.cinnabar : c.gold, 3, n.faint ? .4 : 1); row(n.x, n.x1, n.y - 4); row(n.x, n.x1, n.y + 4); }
      else { trace(g, n.d);
        if (n.kind === 'flow') S(c.gold, 3); else if (n.kind === 'trunk') S(c.text, 4); else if (n.kind === 'back') S(c.cinnabar, 5); else if (n.kind === 'wait') S(c.gold, 3, 1, [2, 9]); else S(c['pool-2'], 2.5, 1, [1, 8]);
        g.stroke(); }
    }
    g.restore();
    g.setLineDash([]); g.globalAlpha = 1;
    for (const m of plan.marks) { if (small && m.kind === 'name') continue; const k = (x - (m.at ?? m.x)) / POP; if (k > 0) mark(g, m, clamp(k), art, c); }
    // whoever works right now carries a lamp at the head of the line
    if (x < plan.x1) {
      const now = plan.ink.filter(n => (n.kind === 'write' || n.kind === 'check') && n.x < x && n.x1 > x);
      for (const y of now.length ? now.map(n => n.y) : plan.ink.some(n => n.kind === 'trunk' && n.x < x && n.d.at(-1)[1] > x) ? [mid] : []) {
        g.fillStyle = c.gold; g.globalAlpha = .24; g.beginPath(); g.arc(x, y, 15, 0, 7); g.fill(); g.globalAlpha = 1; g.beginPath(); g.arc(x, y, 6, 0, 7); g.fill(); }
    }
    // the two rollers
    g.fillStyle = c.accent;
    for (const rx of [0, W]) { g.beginPath(); g.roundRect(rx - 9, -14, 18, H + 28, 5); g.fill(); }
  }
  function mark(g, m, k, art, c) {
    g.save(); g.translate(m.x, m.y);
    if (m.kind === 'name') { g.globalAlpha = out(k); g.fillStyle = c.text; g.font = '21px ' + c.serif; g.textAlign = 'left'; g.fillText(m.text, 0, 6 * (1 - out(k))); return g.restore(); }
    if (m.kind === 'seal') {   // the stone comes down, stays a moment, lifts
      const s = k < .4 ? 1.7 - .76 * (k / .4) : k < .6 ? .94 : .94 + .06 * (k - .6) / .4, img = art.get('seal|' + m.seal);
      g.globalAlpha = clamp(k * 3); g.translate(0, k < .4 ? -14 * (1 - k / .4) : 0); g.rotate(m.seal === 'yan' ? .026 : -.035); g.scale(s, s);
      if (img) g.drawImage(img, -m.size / 2, -m.size / 2, m.size, m.size);
      return g.restore();
    }
    const s = pop(k); g.scale(s, s);
    const face = (x, y, r, check) => {
      g.fillStyle = c.panel; g.beginPath(); g.arc(x, y, r + 2.5, 0, 7); g.fill();
      const img = art.get(m.ai + (check ? '|check' : ''));
      if (img) return g.drawImage(img, x - r, y - r, r * 2, r * 2);
      g.fillStyle = check ? c.panel : c.muted; g.beginPath(); g.arc(x, y, r, 0, 7); g.fill();   // an AI without a mark: its first letter
      g.strokeStyle = c.muted; g.lineWidth = 1.5; g.stroke();
      g.fillStyle = check ? c.text : c.panel; g.textAlign = 'center'; g.font = Math.round(r) + 'px ' + c.sans; g.fillText(String(m.ai || 'AI').slice(0, 1).toUpperCase(), x, y + r * .36);
    };
    const box = (w, h, line, width = 1.7) => { g.fillStyle = c.panel; g.strokeStyle = line; g.lineWidth = width; g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, 4); g.fill(); g.stroke(); };
    const tick = (color, q) => { g.strokeStyle = color; g.lineWidth = 2.4 * q; g.beginPath(); g.moveTo(-5 * q, 0); g.lineTo(-1.2 * q, 4 * q); g.lineTo(5.4 * q, -4 * q); g.stroke(); };
    if (m.kind === 'draft') { box(42, 56, c.text); g.strokeStyle = c.muted; g.lineWidth = 2; for (let i = 0; i < Math.min(6, m.lines); i++) { g.beginPath(); g.moveTo(-12, -16 + i * 8); g.lineTo(i % 2 ? 6 : 12, -16 + i * 8); g.stroke(); } if (m.ai) face(20, 28, 13, m.check); }
    else if (m.kind === 'face') face(0, 0, m.r, m.check);
    else if (m.kind === 'look') { face(0, 0, m.r, true); g.strokeStyle = c.cinnabar; g.lineWidth = 2.5; g.beginPath(); g.arc(0, 0, m.r + 4, 0, 7); g.stroke(); }
    else if (m.kind === 'ok') { g.fillStyle = c.gold; g.beginPath(); g.arc(0, 0, 9, 0, 7); g.fill(); tick(c.panel, .85); }
    else if (m.kind === 'stop') { g.fillStyle = c.panel; g.strokeStyle = c.muted; g.lineWidth = 2; g.beginPath(); g.arc(0, 0, 8, 0, 7); g.fill(); g.stroke(); g.beginPath(); g.moveTo(-3, -3); g.lineTo(3, 3); g.moveTo(3, -3); g.lineTo(-3, 3); g.stroke(); }
    else if (m.kind === 'note') { box(34, 24, c['pool-2'], 1.8); g.beginPath(); g.moveTo(-16, -10); g.lineTo(0, 3); g.lineTo(16, -10); g.stroke(); }
    else if (m.kind === 'pick') {
      g.beginPath(); g.moveTo(0, -17); g.lineTo(17, 0); g.lineTo(0, 17); g.lineTo(-17, 0); g.closePath();
      g.fillStyle = m.open ? c.panel : m.no ? c.cinnabar : c.accent; g.fill();
      if (m.open) { g.strokeStyle = c.accent; g.lineWidth = 2.4; g.stroke(); }
      else if (m.no) { g.strokeStyle = c.panel; g.lineWidth = 2.6; g.beginPath(); g.moveTo(5, -5); g.lineTo(-5, 5); g.moveTo(-5, -5); g.lineTo(5, 5); g.stroke(); }
      else tick(c['accent-text'], 1.1);
    }
    g.restore();
  }
  // 引首: the title written down the paper, right to left when it takes two columns; Latin words lie on their side
  function title(g, plan, c) {
    const bits = (plan.title.match(/[A-Za-z0-9][A-Za-z0-9 .+#_-]*|\S/g) || []).slice(0, 18), size = bits.length <= 5 ? 54 : bits.length <= 12 ? 38 : 30;
    if (!bits.length) return;
    g.fillStyle = c.text; g.font = size + 'px ' + c.serif; g.textAlign = 'center';
    const room = plan.H - 150, cols = [[]]; let used = 0;
    for (const b of bits) {
      const latin = /^[A-Za-z0-9]/.test(b), t = b.trim(), tall = latin ? Math.min(room, g.measureText(t).width + size * .3) : size * 1.16;
      if (used + tall > room && used) { cols.push([]); used = 0; }
      cols.at(-1).push([t, tall, latin]); used += tall;
    }
    cols.slice(0, 3).forEach((col, i, all) => {
      const x = 118 + ((all.length - 1) / 2 - i) * size * 1.4; let y = plan.mid - col.reduce((n, b) => n + b[1], 0) / 2;
      if (all.length > 1) y = 75;
      for (const [t, tall, latin] of col) {
        g.save();
        if (latin) { g.translate(x, y + tall / 2); g.rotate(Math.PI / 2); g.fillText(t, 0, size * .34, tall); } else g.fillText(t, x, y + size * .92);
        g.restore(); y += tall;
      }
    });
  }

  // where the camera stands: following the playhead, or drawn back until the whole scroll is in view
  function camera(plan, w, h, x, z) {
    const near = Math.min(1.15, h / (plan.H + 40)), far = Math.min(near, (w - 56) / (plan.W + 18)), s = near + (far - near) * z;
    const free = plan.W * near + 44 > w ? clamp(w * .62 - x * near, w - plan.W * near - 22, 22) : (w - plan.W * near) / 2;
    const whole = (w - plan.W * far) / 2;
    // while drawing back the right edge stays put, so the paper seems to shrink away instead of sliding
    const right = (free + plan.W * near) + ((whole + plan.W * far) - (free + plan.W * near)) * z;
    return { s, tx: z ? right - plan.W * s : free, ty: (h - plan.H * s) / 2 };
  }
  // upTo: how far the paper is unrolled; the camera stands at x
  function draw(canvas, plan, art, c, { x, upTo = x, z, w, h, dpr = 1, bare = false, fill = null, ox = 0, oy = 0 }) {
    const g = canvas.getContext('2d');
    g.setTransform(dpr, 0, 0, dpr, ox * dpr, oy * dpr);
    if (fill) { g.fillStyle = fill; g.fillRect(0, 0, w, h); } else g.clearRect(0, 0, w, h);
    const cam = camera(plan, w, h, x, z);
    g.save(); g.beginPath(); g.rect(0, 0, w, h); g.clip(); g.translate(cam.tx, cam.ty); g.scale(cam.s, cam.s); paper(g, plan, art, c, upTo, { bare }); g.restore();
    return cam;
  }
  // the whole scroll as a strip: the progress bar
  function strip(canvas, plan, c, x, w, h, dpr) {
    const g = canvas.getContext('2d'), X = v => 12 + (v - plan.x0) / (plan.x1 - plan.x0) * (w - 24), n = Math.max(1, ...plan.strands.map(s => s.row + 1)), gap = Math.min(9, (h - 18) / n), top = (h - gap * n) / 2;
    const rowOf = new Map(plan.strands.map(s => [s.y, s.row]));
    g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h);
    for (const i of plan.ink) if (i.kind === 'write' || i.kind === 'check') { g.fillStyle = i.kind === 'write' ? c.text : i.bad ? c.cinnabar : c.gold; g.globalAlpha = i.kind === 'write' ? .7 : 1;
      const t = i.kind === 'write' ? Math.min(5, gap - 1) : Math.min(3, gap - 1); g.fillRect(X(i.x), top + rowOf.get(i.y) * gap + (gap - t) / 2, Math.max(2, X(i.x1) - X(i.x) - 1), t); }
    g.globalAlpha = 1; g.fillStyle = c.cinnabar;
    for (const m of plan.marks) if (m.kind === 'seal') g.fillRect(X(m.x) - 2, 5, 4, h - 10);
    g.fillStyle = c.panel; g.globalAlpha = .64; g.fillRect(X(x), 0, w, h); g.globalAlpha = 1;
    g.fillStyle = c.accent; g.fillRect(X(x) - 1.2, 0, 2.4, h);
  }
  const lasts = plan => clamp(plan.W / 260, 9, 22) * 1000, BACK = 2400, HOLD = 1400;   // the walk, the step back, a last look (ms)
  // u ms into the film -> where the playhead and the camera are
  const moment = (plan, u) => ({ x: plan.x0 + (plan.x1 - plan.x0) * clamp(u / lasts(plan)), z: soft((u - lasts(plan)) / BACK) });

  // ---- the small one on the 成品 leaf ----
  const darkness = matchMedia('(prefers-color-scheme: dark)');
  let thumbTurn = 0;
  async function thumb(host, { story, title = '', onOpen }) {
    const plan = P.layout(story, { title }), sig = JSON.stringify([story, title, darkness.matches, host.clientWidth > 0]);
    host.hidden = !plan;
    if (!plan || host.dataset.sig === sig) return;
    host.dataset.sig = sig;
    const turn = ++thumbTurn, c = palette(), art = await stamps(plan, c);
    if (turn !== thumbTurn) return;
    const b = el('button', 'scroll-thumb'), cv = el('canvas');
    b.type = 'button'; b.title = '回放这条需求是怎么做出来的';
    b.setAttribute('aria-label', '回放这条需求是怎么做出来的，' + plan.words);
    const w = 1000, h = Math.round(clamp(plan.H * (w / plan.W), 90, 330)), scale = Math.min(w / (plan.W + 24), h / (plan.H + 34)), dpr = 2;
    cv.width = w * dpr; cv.height = h * dpr;
    const g = cv.getContext('2d');
    g.setTransform(dpr * scale, 0, 0, dpr * scale, (w - plan.W * scale) / 2 * dpr, (h - plan.H * scale) / 2 * dpr);
    paper(g, plan, art, c, plan.x1 + 400, { bare: scale < .5, small: scale < .45 });
    const go = el('span', 'scroll-go');
    go.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z"/></svg>';
    b.append(cv, go);
    b.addEventListener('click', () => onOpen(cv));
    host.replaceChildren(b);
  }

  // ---- over the whole window ----
  let shown = null;
  const ICON = { play: 'M5 3.2v9.6a.6.6 0 0 0 .9.5l7.6-4.8a.6.6 0 0 0 0-1L5.9 2.7a.6.6 0 0 0-.9.5Z', stop: 'M4.5 3h2.2v10H4.5zM9.3 3h2.2v10H9.3z' };
  const glyph = d => { const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg'), p = document.createElementNS('http://www.w3.org/2000/svg', 'path'); s.setAttribute('viewBox', '0 0 16 16'); s.setAttribute('aria-hidden', 'true'); p.setAttribute('d', d); s.append(p); return s; };

  async function open({ story, title = '', from = null, play = false, save = null, say = () => {} }) {
    close(true);
    const plan = P.layout(story, { title });
    if (!plan) return false;
    let c = palette(), art = await stamps(plan, c);   // before anything is on screen: no empty frame first
    close(true);
    const back = document.activeElement, root = el('section', 'juan'), view = { x: plan.x1, z: 1, u: null };
    shown = { root, back, dead: false, off: [] };
    const me = shown;
    root.setAttribute('role', 'dialog'); root.setAttribute('aria-modal', 'true'); root.setAttribute('aria-label', '过程回放');
    root.tabIndex = -1;
    const top = el('header', 'juan-top'), name = el('h2', null, title), when = el('span', 'juan-when-all', plan.words);
    const faces = el('span', 'juan-faces');
    for (const ai of plan.crew.slice(0, 8)) { const f = window.AiFace.fill(el('span', 'sf-face'), ai); f.title = window.AiFace.nameOf(ai); faces.append(f); }
    const keep = el('div', 'juan-keep'), png = el('button', 'secondary', '存长图'), film = el('button', 'secondary juan-film', '存视频'), shut = el('button', 'icon-btn juan-close');
    png.type = film.type = shut.type = 'button'; shut.setAttribute('aria-label', '关上回放'); shut.title = '关上（Esc）'; shut.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-x"/></svg>';
    keep.append(png, film);
    keep.hidden = !save;
    top.append(name, when, faces, keep, shut);
    const stage = el('div', 'juan-stage'), cv = el('canvas', 'juan-paper'), tip = el('div', 'juan-tip');
    cv.setAttribute('role', 'img'); cv.setAttribute('aria-label', plan.hits.map(h => h.head + (h.ai ? '，' + window.AiFace.nameOf(h.ai) : '') + '，' + h.when).join('；').slice(0, 4000));
    tip.hidden = true;
    stage.append(cv, tip);
    const bar = el('footer', 'juan-bar'), go = el('button', 'juan-play'), track = el('div', 'juan-track'), mini = el('canvas'), clock = el('span', 'juan-clock');
    go.type = 'button'; go.append(glyph(ICON.play), glyph(ICON.stop));
    track.append(mini); track.tabIndex = 0; track.setAttribute('role', 'slider'); track.setAttribute('aria-label', '回到哪一刻');
    track.setAttribute('aria-valuemin', '0'); track.setAttribute('aria-valuemax', '100');
    bar.append(go, track, clock);
    root.append(top, stage, bar);
    document.body.append(root);
    const dpr = () => Math.min(2, window.devicePixelRatio || 1);
    let cam = null, asked = 0;
    const size = () => { for (const [n, box] of [[cv, stage], [mini, track]]) { const d = dpr(); n.width = Math.max(1, Math.round(box.clientWidth * d)); n.height = Math.max(1, Math.round(box.clientHeight * d)); } };
    const paint = () => {
      asked = 0;
      if (me.dead) return;
      cam = draw(cv, plan, art, c, { x: view.x, upTo: view.x + (plan.x1 + 400 - view.x) * view.z, z: view.z, w: stage.clientWidth, h: stage.clientHeight, dpr: dpr() });
      strip(mini, plan, c, view.x, track.clientWidth, track.clientHeight, dpr());
      clock.textContent = P.hm(plan.at(view.x));
      track.setAttribute('aria-valuenow', String(Math.round(((aim ?? view.x) - plan.x0) / (plan.x1 - plan.x0) * 100))); track.setAttribute('aria-valuetext', clock.textContent);
      go.classList.toggle('is-playing', view.u !== null); go.setAttribute('aria-label', view.u !== null ? '停一下' : '从头播放');
    };
    const redraw = () => { if (!asked) asked = requestAnimationFrame(paint); };
    // the camera drawing back (or in) by itself after a jump
    let ease = 0, heading = null;
    const lens = to => { if (heading === to) return; cancelAnimationFrame(ease); heading = null; if (calm() || view.z === to) { view.z = to; return redraw(); }
      heading = to; const z0 = view.z, t0 = performance.now(), ms = window.Motion ? window.Motion.ms('slow') : 400;
      const f = n => { const k = clamp((n - t0) / ms); view.z = z0 + (to - z0) * soft(k); redraw(); if (k < 1 && !me.dead) ease = requestAnimationFrame(f); else heading = null; }; ease = requestAnimationFrame(f); };
    let run = 0;
    const stop = () => { cancelAnimationFrame(run); run = 0; view.u = null; redraw(); };
    const start = () => {
      cancelAnimationFrame(ease); heading = null; halt(); hideTip();
      const over = view.z > 0 || view.x >= plan.x1, x0 = view.x, z0 = view.z, ms = window.Motion ? window.Motion.ms('slow', 1.6) : 600;
      view.u = over ? 0 : (view.x - plan.x0) / (plan.x1 - plan.x0) * lasts(plan);
      let was = performance.now(), back = over && !calm() ? 0 : 1;
      const f = n => { if (me.dead || view.u === null) return;
        if (back < 1) { back = Math.min(1, back + Math.min(100, Math.max(0, n - was)) / ms); was = n; const k = soft(back); view.x = x0 + (plan.x0 - x0) * k; view.z = z0 * (1 - k); redraw(); run = requestAnimationFrame(f); return; }   // back to the beginning first, seen
        view.u += Math.min(100, n - was); was = n; const m = moment(plan, view.u); view.x = m.x; view.z = m.z; if (view.u >= lasts(plan) + BACK) return stop(); redraw(); run = requestAnimationFrame(f); };
      run = requestAnimationFrame(f); redraw();
    };
    // a jump (a press on the bar, an arrow key) is walked, quickly; a pull goes with the hand. aim: where the walk ends, and a hand that moves on takes it along
    let walk = 0, aim = null;
    const halt = () => { cancelAnimationFrame(walk); walk = 0; aim = null; };
    const seek = (x, jump = false) => {
      if (view.u !== null) stop();
      x = clamp(x, plan.x0, plan.x1);
      if (view.z) { lens(0); jump = true; }   // from the whole scroll: it comes nearer while it walks there
      if (aim === null && (!jump || calm())) { view.x = x; return redraw(); }
      aim = x;
      if (walk) return;
      let was = performance.now();
      const f = n => { if (me.dead || aim === null) return; view.x += (aim - view.x) * (1 - Math.exp(-Math.max(0, n - was) / 55)); was = n; if (Math.abs(aim - view.x) * (cam?.s || 1) < .5) { view.x = aim; halt(); } else walk = requestAnimationFrame(f); redraw(); };
      walk = requestAnimationFrame(f);
    };
    go.addEventListener('click', () => (view.u !== null ? stop() : start()));

    // the bar: anywhere on it is a moment
    const onTrack = (e, first) => { const r = track.getBoundingClientRect(); seek(plan.x0 + (e.clientX - r.left - 12) / (r.width - 24) * (plan.x1 - plan.x0), first); };
    const grab = (node, move, end) => node.addEventListener('pointerdown', e => {
      if (e.button) return;
      node.setPointerCapture?.(e.pointerId); node.classList.add('is-held');
      const m = v => move(v, false), up = v => { node.classList.remove('is-held'); node.removeEventListener('pointermove', m); node.removeEventListener('pointerup', up); node.removeEventListener('pointercancel', up); end?.(v); };
      move(e, true);
      node.addEventListener('pointermove', m); node.addEventListener('pointerup', up); node.addEventListener('pointercancel', up);
    });
    grab(track, onTrack);
    // the paper itself: pulled left, time goes on; a click while the whole scroll is in view goes to that moment
    let px = 0, moved = 0;
    grab(cv, (e, first) => {
      if (first) { px = e.clientX; moved = 0; hideTip(); return; }
      const d = e.clientX - px; px = e.clientX; moved += Math.abs(d);
      if (moved > 4) { halt(); seek(view.x - d / Math.max(.2, cam.s)); }
    }, e => { if (moved <= 4 && e.type === 'pointerup') { if (view.z > .5) seek(where(e).x); else if (view.u !== null) stop(); } });
    stage.addEventListener('wheel', e => { e.preventDefault(); halt(); seek(view.x + (Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY) / Math.max(.3, cam?.s || 1)); }, { passive: false });
    // what is under the pointer
    const where = e => { const r = cv.getBoundingClientRect(); return { x: (e.clientX - r.left - cam.tx) / cam.s, y: (e.clientY - r.top - cam.ty) / cam.s, px: e.clientX - r.left, py: e.clientY - r.top }; };
    const hideTip = () => { tip.hidden = true; tip.dataset.of = ''; cv.classList.remove('on-thing'); };
    cv.addEventListener('pointermove', e => {
      if (view.u !== null || cv.classList.contains('is-held') || !cam) return;
      const p = where(e), grow = Math.max(0, 12 / cam.s - 12), h = [...plan.hits].reverse().find(h => p.x >= h.x - grow && p.x <= h.x + h.w + grow && p.y >= h.y - grow && p.y <= h.y + h.h + grow && (view.z || h.x < view.x));
      if (!h) return hideTip();
      cv.classList.add('on-thing');
      if (tip.dataset.of !== String(plan.hits.indexOf(h))) {
        tip.dataset.of = String(plan.hits.indexOf(h));
        tip.replaceChildren(...(h.ai ? [window.AiFace.fill(el('span', 'sf-face'), h.ai)] : []), el('b', null, h.head), el('span', null, [h.ai ? window.AiFace.nameOf(h.ai) + (h.model ? ' ' + h.model : '') : '', h.when].filter(Boolean).join(' · ')));
        tip.classList.toggle('no-face', !h.ai);
        tip.hidden = false;
      }
      tip.style.left = clamp(p.px, 130, stage.clientWidth - 130) + 'px'; tip.style.top = Math.max(76, p.py - 18) + 'px';
    });
    cv.addEventListener('pointerleave', hideTip);
    // on the document: a button switched off while it saves loses the focus, and Esc must still close
    const keys = e => {
      if (e.key === 'Escape') { e.preventDefault(); e.stopImmediatePropagation(); close(); }
      else if ((e.key === ' ' || e.key === 'Enter') && !e.target.closest?.('button')) { e.preventDefault(); go.click(); }
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const xs = plan.hits.map(h => h.x + 16).sort((a, b) => a - b); const at = aim ?? view.x; seek(e.key === 'ArrowRight' ? xs.find(x => x > at + 2) ?? plan.x1 : xs.findLast(x => x < at - 2) ?? plan.x0, true); }
      else if (e.key === 'Tab') { const all = [...root.querySelectorAll('button:not(:disabled), [tabindex="0"]')].filter(n => n.offsetParent), i = all.indexOf(document.activeElement);
        if (e.shiftKey ? i <= 0 : i === all.length - 1) { e.preventDefault(); all.at(e.shiftKey ? -1 : 0).focus(); } }
    };
    document.addEventListener('keydown', keys, true);
    me.off.push(() => document.removeEventListener('keydown', keys, true));
    shut.addEventListener('click', () => close());
    const watch = new ResizeObserver(() => { size(); paint(); });
    watch.observe(stage);
    const recolour = async () => { c = palette(); art = await stamps(plan, c); redraw(); };
    darkness.addEventListener('change', recolour);
    me.off.push(() => watch.disconnect(), () => darkness.removeEventListener('change', recolour), () => cancelAnimationFrame(run));

    // ---- keeping it ----
    const busy = on => { png.disabled = film.disabled = on; };
    png.addEventListener('click', async () => {
      busy(true);
      try { const r = await save('png', await longPicture(plan, art, c)); if (r?.saved) say('长图存好了：' + r.saved); }
      catch (e) { say('长图没存成：' + (e?.message || '请再试一次')); }
      finally { busy(false); }
    });
    let cut = null;
    me.off.push(() => cut?.());
    film.addEventListener('click', async () => {
      if (cut) { cut(); return; }
      stop(); png.disabled = true; film.classList.add('is-rolling');
      try {
        const bytes = await record(plan, art, c, p => { film.style.setProperty('--p', p.toFixed(3)); film.textContent = '停录 ' + Math.round(p * 100) + '%'; }, f => { cut = f; });
        cut = null; film.textContent = '正在存…'; film.disabled = true;
        if (bytes) { const r = await save(bytes.kind, bytes.data); if (r?.saved) say('视频存好了：' + r.saved); }
      } catch (e) { say('视频没存成：' + (e?.message || '请再试一次')); }
      finally { cut = null; film.disabled = png.disabled = false; film.classList.remove('is-rolling'); film.textContent = '存视频'; }
    });

    size(); paint(); root.focus({ preventScroll: true });
    // the thumbnail itself grows into the window
    const a = from?.isConnected ? from.getBoundingClientRect() : null;
    me.from = from;
    if (!calm() && window.Motion) {
      const to = grown(plan, cv, a);
      root.animate([{ opacity: 0 }, { opacity: 1 }], { duration: window.Motion.ms('base'), easing: window.Motion.ease('out') });
      const lay = window.Motion.spring('move', v => [[cv, { transform: 'translate(' + v.x + 'px,' + v.y + 'px) scale(' + v.k + ')' }]]);
      if (to) lay.to({ x: 0, y: 0, k: 1 }, { start: to });
      me.lay = lay;
      me.shrink = () => (from?.isConnected && view.z === 1 ? grown(plan, cv, from.getBoundingClientRect()) : null);
    }
    if (play) setTimeout(() => { if (!me.dead) start(); }, calm() ? 0 : 700);
    me.test = { plan, view, seek, start };   // the window tests look here
    return true;
  }
  // the transform that lays the whole scroll exactly over the thumbnail
  function grown(plan, cv, a) {
    if (!a || !a.width || a.bottom < 0 || a.top > innerHeight) return null;
    const b = cv.parentElement.getBoundingClientRect(), cam = camera(plan, b.width, b.height, plan.x1, 1), w = plan.W * cam.s, k = a.width / (w + 24 * cam.s);
    return { x: a.left + a.width / 2 - b.left - b.width / 2, y: a.top + a.height / 2 - b.top - b.height / 2, k };
  }
  function close(now = false) {
    const me = shown;
    if (!me) return;
    shown = null; me.dead = true;
    for (const f of me.off) f();
    const gone = () => { me.root.remove(); if (me.back?.isConnected) me.back.focus({ preventScroll: true }); };
    if (now || calm() || !window.Motion) return gone();
    const ms = window.Motion.ms('exit'), to = me.shrink?.();
    me.root.inert = true;
    if (to) { me.lay.to(to, { as: 'close', start: me.lay.moving ? null : { x: 0, y: 0, k: 1 } }); me.root.querySelector('.juan-paper').style.transform = 'translate(' + to.x + 'px,' + to.y + 'px) scale(' + to.k + ')'; }
    // it goes on from where it is, also when it was still opening
    me.root.animate([{ opacity: getComputedStyle(me.root).opacity }, { opacity: 0 }], { duration: ms, easing: window.Motion.ease('in'), fill: 'forwards' }).finished.then(gone, gone);
  }

  // the whole scroll as one picture, title and faces on it; a browser canvas ends at 16384 px
  async function longPicture(plan, art, c) {
    const edge = 56, s = Math.min(2, 15800 / (plan.W + edge * 2)), cv = document.createElement('canvas');
    cv.width = Math.round((plan.W + edge * 2) * s); cv.height = Math.round((plan.H + edge * 2) * s);
    const g = cv.getContext('2d');
    g.fillStyle = c.bg; g.fillRect(0, 0, cv.width, cv.height);
    g.setTransform(s, 0, 0, s, edge * s, edge * s);
    paper(g, plan, art, c, plan.x1 + 400);
    const blob = await new Promise(done => cv.toBlob(done, 'image/png'));
    if (!blob) throw new Error('这一卷太长了');
    return new Uint8Array(await blob.arrayBuffer());
  }
  // the walk along the scroll, filmed at 1920 × 1080 while it is drawn off screen; it takes as long as the film lasts. Hidden windows get
  // no animation frames, so the camera and the film pause together until you are back.
  async function record(plan, art, c, progress, onCut) {
    const type = ['video/mp4;codecs=avc1.640028', 'video/mp4;codecs=avc1.42E01E', 'video/webm;codecs=vp9', 'video/webm'].find(t => window.MediaRecorder && MediaRecorder.isTypeSupported(t));
    if (!type) throw new Error('这台电脑录不了视频，可以先存长图');
    const W = 1920, H = 1080, cv = document.createElement('canvas'), pic = document.createElement('canvas'), bar = document.createElement('canvas');
    cv.width = W; cv.height = H; pic.width = W; pic.height = 830; bar.width = W - 260; bar.height = 64;
    const g = cv.getContext('2d'), total = lasts(plan) + BACK + HOLD;
    const frame = u => {
      const m = moment(plan, u), t = P.hm(plan.at(m.x));
      g.fillStyle = c.bg; g.fillRect(0, 0, W, H);
      draw(pic, plan, art, c, { x: m.z > 0 ? plan.x1 + 400 * m.z : m.x, z: m.z, w: W, h: 830 });
      g.drawImage(pic, 0, 110);
      strip(bar, plan, c, m.x, W - 260, 64, 1);
      g.drawImage(bar, 60, 980);
      g.fillStyle = c.text; g.textAlign = 'left'; g.font = '38px ' + c.serif; g.fillText(plan.title, 60, 78, 1240);
      g.textAlign = 'right'; g.font = '36px ' + c.serif; g.fillText(t, W - 60, 1024);
      g.font = '20px ' + c.sans; g.fillStyle = c.muted; g.fillText(plan.words, W - 60, 74);
    };
    frame(0);
    const rec = new MediaRecorder(cv.captureStream(30), { mimeType: type, videoBitsPerSecond: 9e6 }), parts = [];
    rec.ondataavailable = e => { if (e.data.size) parts.push(e.data); };
    const ended = new Promise((ok, no) => { rec.onstop = ok; rec.onerror = () => no(new Error('录到一半停了，请再试一次')); });
    let stopped = false, u = 0, was = performance.now();
    onCut(() => { stopped = true; });
    const away = () => { if (rec.state === 'inactive') return; if (document.hidden) rec.pause(); else { was = performance.now(); rec.resume(); } };
    document.addEventListener('visibilitychange', away);
    rec.start(1000);
    try {
      await new Promise(done => {
        const f = n => { u += Math.min(200, Math.max(0, n - was)); was = n; if (stopped || u >= total || rec.state === 'inactive') return done(); frame(u); progress(Math.min(.99, u / total)); requestAnimationFrame(f); };
        requestAnimationFrame(f);
      });
      if (rec.state !== 'inactive') rec.stop();
      await ended;
    } finally { document.removeEventListener('visibilitychange', away); for (const t of rec.stream.getTracks()) t.stop(); }
    if (stopped) return null;
    return { kind: type.startsWith('video/mp4') ? 'mp4' : 'webm', data: new Uint8Array(await new Blob(parts).arrayBuffer()) };
  }
  window.RequestScroll = { thumb, open, close, get shown() { return shown; }, longPicture, record, stamps, palette };
})();

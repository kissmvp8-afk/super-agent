'use strict';
// 「负载」卡片中间那块画布（2026-12-29，按用户在 PR 486 的五条评论重做）：入口涡轮、粒子流、LED 点阵柱、滚动点阵历史图，
// 全画在同一张 <canvas> 上，由 server-load.js 的那一个 rAF 推着走；这里不自己起循环、不读数据，只画它给的真实读数。
//   · 数值用时间步长指数阻尼（damp）一直追最新读数，没有「动 480ms 停 2 秒」的分段补间。
//   · 粒子只在有负载的槽位上发：负载越高发得越密、飞得越快、颜色越暖；0% 断流。到柱顶时柱顶亮一下。
//   · 槽位出现、开始忙、重新连上：蓝色像素聚成柱子；槽位消失、忙完、断线：紫色像素往上散掉。
//   · 历史图一列是一段固定时间，记下就不再改，整张图随时间连续往左走；没有采样的那段空着，不连假线。
// 系统要「减少动态效果」时只画一张静态点阵（still）。文字不在画布上：槽位的百分比和编号由页面叠在上面，读屏和悬停照旧能用。
(function () {
  const P = 4.8, S = 3.4;                 // 一颗像素的间距和边长
  const COLS = 5, ROWS = 12;              // 一根柱子 5×12 格
  const POD_W = COLS * P - (P - S), POD_H = ROWS * P - (P - S);
  const POD_BOTTOM = 124, POD_TOP = POD_BOTTOM - POD_H;
  const CORE = { x: 38, y: 74 }, RINGS = [[5, 6], [9.6, 12], [14.2, 18], [18.8, 24], [23.4, 30]];
  const LEFT = 92, RIGHT = 14;            // 柱子和目标线占的横向范围
  const CHART_TOP = 194, CHART_ROWS = 13, CHART_BOTTOM = CHART_TOP + CHART_ROWS * P;
  const HEIGHT = Math.ceil(CHART_BOTTOM) + 4;
  const BUCKET_MS = 750;                  // 历史图一列多久
  const GAP_MS = 12000;                   // 两次采样隔得比这还久，中间就是没数据
  const MAX_PARTICLES = 360, MAX_DEBRIS = 700;
  const FORM_S = 1.15;                    // 一根柱子聚成形要多久

  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const lerp = (a, b, t) => a + (b - a) * t;

  // cur 朝 target 走一步：和帧率无关，不会冲过头，目标中途变了也从眼前这个值接着走
  function damp(cur, target, dt, k) {
    const next = cur + (target - cur) * (1 - Math.exp(-Math.max(0, dt) * k));
    return Math.abs(target - next) < 0.02 ? target : next;
  }
  // 粒子每秒走多少像素、每秒发几颗
  const flowSpeed = u => 46 + clamp(u, 0, 100) * 2;
  const emitRate = u => (u < 1 ? 0 : 1.2 + Math.pow(clamp(u, 0, 100) / 100, 1.2) * 26);

  function cubicAt(p0, p1, p2, p3, t) {
    const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return [a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]];
  }

  // 历史图里某个时刻的真实需求：两次采样之间按时间取中间值；没采到的时段是 null
  function historyAt(hist, at) {
    let before = null;
    for (const h of hist || []) {
      if (!h || !Number.isFinite(h.at) || !Number.isFinite(h.demand)) continue;
      if (h.at === at) return { d: h.demand, c: h.capacity ?? 0 };
      if (h.at > at) {
        if (!before || h.at - before.at > GAP_MS) return null;
        return { d: lerp(before.demand, h.demand, (at - before.at) / (h.at - before.at)), c: before.capacity ?? 0 };
      }
      before = h;
    }
    return null;
  }

  // ---- 颜色 ----
  const hex = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
  function ramp(stops, n = 64) {
    return Array.from({ length: n }, (_, i) => {
      const t = i / (n - 1);
      let k = 1;
      while (k < stops.length - 1 && t > stops[k][0]) k++;
      const [t0, a] = stops[k - 1], [t1, b] = stops[k], f = clamp((t - t0) / (t1 - t0), 0, 1), x = hex(a), y = hex(b);
      return `rgb(${x.map((v, j) => Math.round(lerp(v, y[j], f))).join(',')})`;
    });
  }
  const pick = (lut, t) => lut[Math.round(clamp(t, 0, 1) * (lut.length - 1))];
  const HEAT = ramp([[0, '#238a68'], [0.3, '#3ecf8e'], [0.52, '#c9c764'], [0.68, '#e9a749'], [0.85, '#ee7a3c'], [1, '#f04f38']]);
  const FLOW = ramp([[0, '#8d95a4'], [0.4, '#c3bba9'], [0.56, '#f0b452'], [0.8, '#f5853f'], [1, '#f2553a']]);
  const DEMAND = ramp([[0, '#6d4d33'], [0.55, '#e0b083'], [1, '#f6d6ae']]);
  const OFF = '#7b808b', CELL = '#ffffff', BLUE = '#5fb0ff', PURPLE = '#ab8dff', TARGET = '#a3a9b5', CAP = '#55b1ea', WARM = '#f58a4a';
  // 低于目标是冷的一半，过了目标才进暖的一半
  const warmth = (u, target) => (u < target ? 0.55 * (u / Math.max(1, target)) : 0.56 + 0.44 * clamp((u - target) / Math.max(1, 100 - target), 0, 1));

  // 两种颜色之间的一格（24 级，算过的记着）：断线和连上之间在本色和灰之间走，刚聚成形的柱子从蓝走到本色，都不是一下子换
  const between = new Map(), rgb = c => (c[0] === '#' ? hex(c) : c.match(/\d+/g).map(Number));
  function mix(a, b, t) {
    const k = Math.round(t * 24);
    if (k <= 0) return a;
    if (k >= 24) return b;
    const key = a + k + b;
    if (!between.has(key)) { const x = rgb(a), y = rgb(b); between.set(key, `rgb(${x.map((v, j) => Math.round(lerp(v, y[j], k / 24))).join(',')})`); }
    return between.get(key);
  }

  const wobble = (seed, t) => 0.5 + 0.5 * Math.sin(t * (3.1 + (seed % 7) * 0.63) + seed * 12.9898) * Math.sin(t * 1.7 + seed * 4.1);
  const seeded = i => { const x = Math.sin(i * 127.1 + 11.7) * 43758.5453; return x - Math.floor(x); };
  const CELL_DELAY = Array.from({ length: COLS * ROWS }, (_, i) => 0.12 + (Math.floor(i / COLS) / ROWS) * 0.3 + seeded(i) * 0.25);

  const slotGap = (n, w) => (n > 1 ? Math.min(92, (w - LEFT - RIGHT - POD_W - 12) / (n - 1)) : 0);
  const slotX = (n, i, w) => { const gap = slotGap(n, w); return (LEFT + w - RIGHT) / 2 - ((n - 1) * gap) / 2 + i * gap; };
  function flowPath(x) {
    const x0 = CORE.x + 23, y0 = CORE.y - 8, y1 = POD_TOP - 9, dx = x - x0;
    return { p: [[x0, y0], [x0 + dx * 0.4, 22], [x - dx * 0.16, 20], [x, y1]], len: Math.max(70, Math.hypot(dx, 40) * 1.12) };
  }

  let glow = null;
  function glowSprite(make) {
    if (glow) return glow;
    glow = make(96, 96);
    const g = glow.getContext('2d'), r = g.createRadialGradient(48, 48, 0, 48, 48, 48);
    r.addColorStop(0, 'rgba(245,138,74,.55)'); r.addColorStop(0.45, 'rgba(242,96,58,.2)'); r.addColorStop(1, 'rgba(242,85,58,0)');
    g.fillStyle = r; g.fillRect(0, 0, 96, 96);
    return glow;
  }

  function create(canvas, { random = Math.random, makeCanvas = null } = {}) {
    const ctx = canvas.getContext('2d');
    const make = makeCanvas || ((w, h) => { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; });
    let W = 0, dpr = 0, base = null, still = false;
    let ok = true, everOk = false, card = null, clock = 0, spin = 0, load = 0, target = 60, demand = 0, live = 1;
    let slots = [], frozenAt = 0, lastBucket = null;
    const particles = [], debris = [], trace = new Map();
    const stats = { frames: 0, emitted: 0, travelled: 0, arrived: 0, gathered: 0, scattered: 0 };

    const q = n => Math.round(n * dpr) / dpr;    // 落在设备像素上，方块边缘才利落
    function px(x, y, size, alpha) { if (alpha <= 0.004) return; ctx.globalAlpha = alpha > 1 ? 1 : alpha; ctx.fillRect(x, y, size, size); }

    // 不亮的点阵底：尺寸变了才重画一次，每帧直接贴
    function drawBase() {
      base = make(canvas.width, canvas.height);
      const g = base.getContext('2d');
      g.scale(dpr, dpr);
      g.fillStyle = '#ffffff';
      g.globalAlpha = 0.045;
      for (let y = 8; y < POD_BOTTOM + 2; y += P * 2) for (let x = 5; x < W - 4; x += P * 2) g.fillRect(q(x), q(y), 1.2, 1.2);
      g.globalAlpha = 0.032;
      for (let r = 0; r < CHART_ROWS; r++) for (let x = W - P; x > -P; x -= P) g.fillRect(q(x), q(CHART_TOP + r * P), S, S);
    }

    function resize(width, ratio = 1) {
      const w = Math.max(240, Math.round(width)), r = clamp(ratio || 1, 1, 3);
      if (w === W && r === dpr) return false;
      W = w; dpr = r;
      canvas.width = Math.round(W * dpr); canvas.height = Math.round(HEIGHT * dpr);
      canvas.style.height = HEIGHT + 'px';
      drawBase();
      slots.forEach((s, i) => { s.x = s.to = slotX(slots.length, i, W); s.path = flowPath(s.x); });
      return true;
    }

    const cellXY = (s, col, row) => [s.x - POD_W / 2 + col * P, POD_BOTTOM - S - row * P];
    const litRows = u => (clamp(u, 0, 100) / 100) * ROWS;

    function gather(s, amount = COLS * ROWS) {   // 蓝色像素聚拢
      if (still) return;
      stats.gathered++;
      for (let n = 0; n < amount && debris.length < MAX_DEBRIS; n++) {
        const i = amount === COLS * ROWS ? n : Math.floor(random() * COLS * Math.max(1, Math.ceil(litRows(s.aim))));
        const [x, y] = cellXY(s, i % COLS, Math.floor(i / COLS)), a = random() * Math.PI * 2, d = 26 + random() * 34;
        debris.push({ s, in: true, x0: x - s.x + Math.cos(a) * d, y0: y + Math.sin(a) * d * 0.7, x: x - s.x, y, t: -CELL_DELAY[i], dur: 0.62 });
      }
    }
    function scatter(s, amount = COLS * ROWS) {  // 紫色像素飘散
      if (still) return;
      stats.scattered++;
      const rows = Math.max(1, Math.ceil(litRows(s.u)));
      for (let n = 0; n < Math.min(amount, rows * COLS) && debris.length < MAX_DEBRIS; n++) {
        const i = amount === COLS * ROWS ? n : (rows * COLS - 1 - n);
        const [x, y] = cellXY(s, i % COLS, Math.floor(i / COLS));
        debris.push({ s, in: false, x0: x - s.x, y0: y, vx: (random() - 0.5) * 34, vy: -(14 + random() * 40), sway: random() * 6, t: -random() * 0.3, dur: 0.75 + random() * 0.7 });
      }
    }

    // 新读数到了：增减槽位、记下目标值、开始该有的聚拢或飘散
    function update(next, calm = false) {
      if (!card) live = next.ok ? 1 : 0;
      card = next; still = calm;
      const was = ok, list = next.slots || [];
      ok = Boolean(next.ok);
      if (!ok && !frozenAt) frozenAt = next.now || Date.now();
      if (ok) frozenAt = 0;
      const old = new Map(slots.map(s => [s.id, s]));
      slots = list.map((d, i) => {
        const to = slotX(list.length, i, W), aim = clamp(d.util ?? 0, 0, 100);
        let s = old.get(d.id);
        if (!s) {
          s = { id: d.id, seed: i + 1, u: still ? aim : 0, x: to, form: still || !ok ? FORM_S : 0, acc: random(), pulse: 0, shade: ok ? 1 : 0.4, path: flowPath(to) };
          s.aim = aim;
          if (ok) gather(s);
        } else if (ok && !was && everOk) { s.aim = aim; s.form = still ? FORM_S : 0; gather(s); }
        else if (!ok && was) scatter(s);
        else if (ok && Boolean(d.active) !== s.active) { s.aim = aim; if (d.active) gather(s, 22); else scatter(s, 18); }
        old.delete(d.id);
        Object.assign(s, { to, aim, active: Boolean(d.active), known: d.util != null });
        if (still) { s.u = aim; s.x = to; s.path = flowPath(to); s.form = FORM_S; s.shade = ok ? 1 : 0.4; }
        return s;
      });
      for (const gone of old.values()) { gone.gone = true; scatter(gone); }
      if (still) { debris.length = 0; particles.length = 0; }
      if (ok) everOk = true;
    }

    function record(now) {
      const cur = Math.floor(now / BUCKET_MS), cols = Math.ceil(W / P) + 2;
      if (cur !== lastBucket) {
        // 走过的一列就是屏幕上走到的值，不再改；页面没开着、或卡顿漏掉的那几列，回头查真实采样补上
        const hist = [...(card?.history || []), { at: now, demand, capacity: target }];
        const from = lastBucket == null || cur - lastBucket > cols ? cur - cols : lastBucket + 1;
        for (let b = from; b < cur; b++) if (!trace.has(b)) trace.set(b, historyAt(hist, (b + 0.5) * BUCKET_MS));
      }
      if (ok) trace.set(cur, { d: demand, c: target });
      lastBucket = cur;
      for (const b of trace.keys()) { if (b < cur - cols - 4) trace.delete(b); else break; }
    }

    // 走一步。nums：页面平滑过的 { demand, target }
    function step(dt, now, nums) {
      clock += dt;
      demand = nums.demand; target = nums.target;
      load = damp(load, ok ? demand / 100 : 0, dt, 3);
      live = damp(live, ok ? 1 : 0, dt, 3);
      spin += dt * (0.25 + load * 5.4) * (0.15 + 0.85 * live);
      if (ok) record(now);

      for (const s of slots) {
        s.u = damp(s.u, s.aim, dt, 5);
        if (s.x !== s.to) { s.x = damp(s.x, s.to, dt, 7); s.path = flowPath(s.x); }
        s.form = Math.min(FORM_S, s.form + dt);
        s.shade = damp(s.shade, ok ? 1 : 0.4, dt, 4);
        s.pulse *= Math.exp(-dt * 7);
        const rate = ok && s.form > 0.5 ? emitRate(s.u) : 0;
        s.acc += rate * dt;
        while (s.acc >= 1) {
          s.acc -= 0.7 + random() * 0.6;
          if (particles.length >= MAX_PARTICLES) { s.acc = 0; break; }
          particles.push({ s, t: 0, k: 0.82 + random() * 0.36, off: (random() - 0.5) * 7, big: random() < 0.3 });
          stats.emitted++;
        }
      }
      for (let i = particles.length - 1; i >= 0; i--) {
        const p = particles[i], d = (dt * flowSpeed(p.s.u) * p.k) / p.s.path.len;
        p.t += d; stats.travelled += d * p.s.path.len;
        if (p.t < 1) continue;
        particles[i] = particles[particles.length - 1]; particles.pop();
        if (!p.s.gone && ok) { p.s.pulse = Math.min(1, p.s.pulse + 0.55); stats.arrived++; }
      }
      for (let i = debris.length - 1; i >= 0; i--) {
        const d = debris[i];
        d.t += dt;
        if (d.t >= d.dur) { debris[i] = debris[debris.length - 1]; debris.pop(); }
      }
    }

    function drawCore() {
      const tone = mix(OFF, pick(FLOW, warmth(demand, target)), live), breathe = Math.sin(clock * (1.4 + load * 4)) * (0.4 + load * 0.9);
      if (load > 0.05) { ctx.globalAlpha = load * 0.5; const r = 44 + load * 16; ctx.drawImage(glowSprite(make), CORE.x - r / 2, CORE.y - r / 2, r, r); }
      ctx.fillStyle = tone;
      RINGS.forEach(([r, n], ring) => {
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + spin * (1.2 - ring * 0.14);
          // 三片桨叶顺着半径往后拖；负载低时点子松散，高了就收紧
          const blade = Math.pow(0.5 + 0.5 * Math.cos(3 * (a - spin * 0.45 + r * 0.085)), 2);
          const loose = (1 - load) * 1.7 * Math.sin(clock * 1.1 + i * 2.4 + ring * 1.7);
          const rr = r + loose + breathe * (ring / 3), size = 1.4 + blade * 1.7;
          px(CORE.x + Math.cos(a) * rr - size / 2, CORE.y + Math.sin(a) * rr - size / 2, size, (0.16 + 0.84 * blade) * (0.35 + 0.65 * live));
        }
      });
      ctx.fillStyle = '#f3f5f9';
      px(CORE.x - 1.7, CORE.y - 1.7, 3.4, (0.55 + 0.35 * Math.sin(clock * (2 + load * 5))) * (0.3 + 0.7 * live));
    }

    function drawFlow() {
      // 底轨：一串不亮的点，让人看得出线通到哪根柱子
      ctx.fillStyle = CELL;
      for (const s of slots) {
        const n = Math.round(s.path.len / 7), a = (0.1 + (s.active ? 0.05 : 0)) * s.shade;
        for (let i = 1; i < n; i++) { const [x, y] = cubicAt(...s.path.p, i / n); px(q(x - 0.7), q(y - 0.7), 1.4, a); }
      }
      if (still) {
        for (const s of slots) {
          if (!ok || s.u < 1) continue;
          ctx.fillStyle = pick(FLOW, warmth(s.u, target));
          const n = Math.round(3 + s.u / 6);
          for (let i = 0; i < n; i++) { const [x, y] = cubicAt(...s.path.p, (i + 0.5) / n); px(x - 1.2, y - 1.2, 2.4, 0.9); }
        }
        return;
      }
      for (const p of particles) {
        const s = p.s, heat = warmth(s.u, target), alpha = Math.min(1, p.t / 0.07) * (0.35 + 0.65 * live) * (s.gone ? 1 - p.t : 1);
        ctx.fillStyle = mix(OFF, pick(FLOW, heat), live);
        const size = p.big ? 2.8 : 2;
        // 线中间散开一点，两头收拢；后面拖两颗越来越淡的
        for (let k = 0; k < 3; k++) {
          const t = p.t - (k * (3.2 + s.u * 0.035)) / s.path.len;
          if (t <= 0) break;
          const [x, y] = cubicAt(...s.path.p, t), w = size * (1 - k * 0.2);
          px(x - w / 2, y - w / 2 + p.off * Math.sin(Math.PI * t), w, alpha * [0.95, 0.42, 0.18][k]);
        }
      }
    }

    function drawPods() {
      for (const s of slots) {
        // 柱子还没聚成形时先不发光
        const over = ok ? clamp((s.u - target + 4) / 14, 0, 1) * clamp((s.form - 0.6) / (FORM_S - 0.6), 0, 1) : 0;
        if (over > 0) {
          const h = POD_H * 1.9, w = POD_W * 3.4;
          ctx.globalAlpha = over * (0.62 + 0.14 * Math.sin(clock * 2.6 + s.seed)) * s.shade;
          ctx.drawImage(glowSprite(make), s.x - w / 2, POD_BOTTOM - (s.u / 100) * POD_H * 0.6 - h / 2, w, h);
        }
      }
      for (let row = 0; row < ROWS; row++) {
        const hot = pick(HEAT, row / (ROWS - 1));
        for (const s of slots) {
          const lit = litRows(s.u), y = q(POD_BOTTOM - S - row * P);
          for (let col = 0; col < COLS; col++) {
            const i = row * COLS + col, x = q(s.x - POD_W / 2 + col * P);
            const shown = still ? 1 : clamp((s.form - CELL_DELAY[i] - 0.5) / 0.14, 0, 1);
            if (shown <= 0) continue;
            ctx.fillStyle = CELL; px(x, y, S, 0.075 * shown);
            let a = clamp(lit - row, 0, 1);
            // 最上面两排微微颤：真实读数停在两格之间时，这里也停不死
            if (!still && ok && s.u >= 1) {
              const edge = lit - row;
              if (edge > 0 && edge <= 2) a *= 0.72 + 0.28 * wobble(s.seed * 17 + i, clock * 1.6);
              else if (edge <= 0 && edge > -1) a = Math.max(0, wobble(s.seed * 29 + i, clock * 2.1) - 0.62) * (0.5 + s.u / 130);
            }
            if (a <= 0) continue;
            const fresh = still ? 0 : clamp((FORM_S - s.form) / 0.35, 0, 1);
            ctx.fillStyle = mix(OFF, mix(hot, BLUE, fresh), live);
            px(x, y, S, a * shown * s.shade * (row < lit - 1 ? 0.9 : 1));
          }
        }
      }
      // 进料口：粒子撞上来就亮
      for (const s of slots) {
        ctx.fillStyle = mix(OFF, pick(FLOW, warmth(s.u, target)), live);
        const a = (0.25 + 0.75 * s.pulse) * s.shade;
        for (const [dx, dy] of [[-2, -1], [-1, 0], [0, 1], [1, 0], [2, -1]]) px(q(s.x + dx * 2.6 - 1), q(POD_TOP - 6 + dy * 2.2 - 1), 2, a);
        if (s.pulse > 0.02 && s.u > 1) {
          ctx.fillStyle = '#fff3df';
          const row = clamp(Math.ceil(litRows(s.u)) - 1, 0, ROWS - 1);
          for (let c = 0; c < COLS; c++) { const [x, y] = cellXY(s, c, row); px(q(x), q(y), S, s.pulse * 0.24); }
        }
      }
    }

    function drawTarget() {
      if (!slots.length) return;
      const y = q(POD_BOTTOM - (clamp(target, 0, 100) / 100) * POD_H - 0.8);
      ctx.fillStyle = TARGET;
      for (let x = LEFT; x < W - RIGHT; x += P * 1.5) px(q(x), y, 1.6, 0.62);
      for (const [dx, dy] of [[0, 0], [-2, 0], [2, 0], [0, -2], [0, 2]]) px(q(LEFT - 9 + dx), y + dy, 2, 0.95);
    }

    function drawDebris() {
      for (const d of debris) {   // 位置跟着它那根柱子走，柱子横移时不会错开
        const ox = d.s.x;
        if (d.t < 0) { if (!d.in) { ctx.fillStyle = PURPLE; px(ox + d.x0, d.y0, S, 0.75 * clamp(1 + d.t / 0.3, 0, 1)); } continue; }
        const t = d.t / d.dur;
        if (d.in) {
          const e = 1 - Math.pow(1 - t, 3), size = lerp(1.6, S, e);
          ctx.fillStyle = BLUE;
          px(ox + lerp(d.x0, d.x, e), lerp(d.y0, d.y, e), size, Math.min(1, t * 4) * (0.45 + 0.55 * e));
        } else {
          ctx.fillStyle = PURPLE;
          px(ox + d.x0 + d.vx * d.t + Math.sin(d.t * 5 + d.sway) * 3, d.y0 + d.vy * d.t, S * (1 - t * 0.55), (1 - t) * (0.7 + 0.3 * Math.sin(d.t * 22 + d.sway)));
        }
      }
    }

    function drawChart(now) {
      const at = frozenAt || now, cur = Math.floor(at / BUCKET_MS), frac = at / BUCKET_MS - cur;
      const cols = Math.ceil(W / P) + 1;
      let after = null;
      for (let n = 0; n <= cols; n++) {
        const v = n === 0 && ok ? { d: demand, c: target } : trace.get(cur - n);
        const x = W - (n + frac) * P;
        if (!v) { after = null; continue; }
        const edge = clamp((x + P) / (P * 4), 0, 1) * (0.45 + 0.55 * live), level = (clamp(v.d, 0, 100) / 100) * CHART_ROWS;
        const line = (clamp(v.c, 0, 100) / 100) * CHART_ROWS;
        for (let r = 0; r < level; r++) {
          const part = clamp(level - r, 0, 1), head = r >= level - 1;
          const above = r >= line;
          ctx.fillStyle = mix(OFF, above ? WARM : pick(DEMAND, head ? 1 : (r + 1) / CHART_ROWS + 0.12), live);
          px(x, CHART_BOTTOM - (r + 1) * P + (P - S), S, edge * part * (head ? 1 : lerp(0.3 + 0.42 * (r / Math.max(1, level)), 0.7, above ? live : 0)));
        }
        if (level > 1 && level % 1 < 0.35) { ctx.fillStyle = mix(OFF, pick(DEMAND, 1), live); px(x, CHART_BOTTOM - Math.floor(level) * P + (P - S), S, edge * (1 - (level % 1) / 0.35) * 0.85); }
        // 目标承载：点状阶梯线，改目标的那一刻在时间上留一级台阶
        ctx.fillStyle = mix(OFF, CAP, live);
        const y = CHART_BOTTOM - line * P;
        px(x + 0.2, y - 1, 2, edge * 0.95); px(x + 0.2 + P / 2, y - 1, 2, edge * 0.95);
        if (after != null && Math.abs(after - y) > P * 0.8) for (let k = Math.min(after, y) + 3; k < Math.max(after, y); k += 3) px(x + P - 0.4, k - 1, 2, edge * 0.8);
        after = y;
      }
      if (ok) {   // 右端「现在」
        const y = CHART_BOTTOM - (clamp(demand, 0, 100) / 100) * CHART_ROWS * P, a = still ? 0.5 : 0.35 + 0.3 * Math.sin(clock * 3.4);
        ctx.fillStyle = '#ffe3bd';
        px(W - 4.4, y - 2.2, 4.4, 0.95); px(W - 6.6, y - 4.4, 8.8, a * 0.4);
      }
    }

    function draw(now = Date.now()) {
      if (!W) return;
      if (still && ok) { demand = card?.demand ?? demand; record(now); }
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.globalAlpha = 1;
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(base, 0, 0);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (still) { load = live = ok ? 1 : 0; load = ok ? demand / 100 : 0; }
      drawCore(); drawFlow(); drawPods(); drawTarget(); drawDebris(); drawChart(now);
      ctx.globalAlpha = 1;
      stats.frames++;
    }

    return {
      resize, update, step, draw, HEIGHT,
      get width() { return W; },
      get slots() { return slots; },
      settle: nums => { demand = nums.demand; target = nums.target; },
      // 测试和排查看的几个数，不参与画
      stats: () => ({ ...stats, alive: particles.length, debris: debris.length, spin, columns: [...trace.values()].filter(Boolean).length, ok, still,
        slots: slots.map(s => ({ id: s.id, u: s.u, x: s.x, lit: Math.round(litRows(s.u) * COLS), formed: s.form >= FORM_S, pulse: s.pulse })) }),
    };
  }

  const out = { create, damp, flowSpeed, emitRate, cubicAt, historyAt, slotX, HEIGHT, POD_BOTTOM, COLS, ROWS, BUCKET_MS };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.ServerLoadCanvas = out;
})();

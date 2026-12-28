'use strict';
// 「负载」页（顶栏「负载」按钮打开）：以自动伸缩监控卡为蓝本，画每台机器此刻真实的 CPU、显卡槽位、负载均值、内存和负载变化事件。
// 数据全部来自主进程 server-load.js 的 servers:load（只读采集）；不编造扩缩容，只记录观测到的越目标、回落、满载、断连和恢复。
// 流畅动效（全部只插值真实读数，不虚构负载走向）：
//   1) 数值、柱高、目标线、36 格刻度与游标用临界阻尼弹簧（springTick）连续追踪最新真实读数，采样间隔内也在连续收敛，
//      改目标或新读数中途到达时从当前屏幕值平滑转向，不倒退、不跳变；
//   2) Demand 曲线沿真实采样时间戳组成滚动时间窗，每帧随时间向左平滑滚动（不按数组下标挤压重采样），右端「now」光点呼吸高亮；
//   3) 入口到每个槽位的贝塞尔流线上有光点粒子流持续飞行（纯解析贝塞尔坐标 + rAF，速度随该槽负载连续加减速，不改 CSS animation-duration）；
//   4) 卡片错峰入场、事件行键控插入滑入、在跑项目按键复用 + FLIP 换位滑动与数值淡入。
// 页面关闭、切到后台就停止采样并取消 rAF；系统「减少动态效果」（Motion.calm）时关闭环境动画、数值直接到位。
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const STRIP_TICKS = 36;
  const DRAW_SLOTS = 8;
  const LOCAL_ID = 'local-load';
  const LOCAL_POLL_MS = 1500;
  const SSH_POLL_MS = 2500;
  const TICK_POLL_MS = 400;
  const HISTORY_WINDOW_MS = 60000;   // 曲线滚动窗口：60 秒
  const CHART_W = 380, CHART_TOP = 8, CHART_BOTTOM = 58;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  function svg(tag, attrs = {}, text = null) {
    const n = document.createElementNS(NS, tag);
    for (const [k, v] of Object.entries(attrs)) if (v != null) n.setAttribute(k, String(v));
    if (text != null) n.textContent = text;
    return n;
  }
  const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
  const easeOutCubic = t => { const x = 1 - clamp(t, 0, 1); return 1 - x * x * x; };
  const lerpNumber = (a, b, t) => a + (b - a) * t;

  function sampleAt(arr, pos) {
    if (!arr.length) return 0;
    if (pos <= 0) return arr[0];
    if (pos >= arr.length - 1) return arr[arr.length - 1];
    const lo = Math.floor(pos), hi = Math.ceil(pos);
    return lerpNumber(arr[lo], arr[hi], pos - lo);
  }

  // 保留的序列补间工具（单元测试直接验证）：长度变了先把旧数组按位置重采样到新长度，再逐点插值。
  function lerpSeries(from, to, t) {
    if (!to.length) return [];
    if (!from.length) return to.slice();
    if (t >= 1) return to.slice();
    const out = new Array(to.length);
    for (let i = 0; i < to.length; i++) {
      const p = to.length === 1 ? 0 : (i / (to.length - 1)) * (from.length - 1);
      out[i] = lerpNumber(sampleAt(from, p), to[i], t);
    }
    return out;
  }

  const rgbCache = new Map();
  function hexRgb(hex) {
    if (rgbCache.has(hex)) return rgbCache.get(hex);
    const n = parseInt(hex.slice(1), 16);
    const v = [(n >> 16) & 255, (n >> 8) & 255, n & 255];
    rgbCache.set(hex, v);
    return v;
  }
  function mixHex(a, b, t) {
    const x = hexRgb(a), y = hexRgb(b), k = clamp(t, 0, 1);
    const c = i => Math.round(lerpNumber(x[i], y[i], k));
    return `rgb(${c(0)}, ${c(1)}, ${c(2)})`;
  }

  // 阶梯线（水平后垂直）：vals 0..100 映射到 [top, bottom]
  function stepLine(vals, width, top, bottom) {
    if (!vals.length) return '';
    const y = v => bottom - (clamp(v, 0, 100) / 100) * (bottom - top);
    if (vals.length === 1) return `M0 ${y(vals[0]).toFixed(1)} H${width}`;
    const dx = width / (vals.length - 1);
    let d = `M0 ${y(vals[0]).toFixed(1)}`;
    for (let i = 1; i < vals.length; i++) d += ` H${(i * dx).toFixed(1)} V${y(vals[i]).toFixed(1)}`;
    return d;
  }

  // 临界阻尼弹簧（zeta = 1）：不振荡超调，且速度连续；子步长积分保证低帧率下也稳定。st = {x, v}
  function springTick(st, target, dtSec, omega = 9) {
    const dt = clamp(dtSec, 0, 0.08);
    if (dt <= 0) return st.x;
    const n = Math.max(1, Math.ceil(dt * 120)), h = dt / n;
    const w2 = omega * omega, c = 2 * omega;
    for (let i = 0; i < n; i++) {
      st.v += (w2 * (target - st.x) - c * st.v) * h;
      st.x += st.v * h;
    }
    if (Math.abs(target - st.x) < 0.015 && Math.abs(st.v) < 0.02) { st.x = target; st.v = 0; }
    return st.x;
  }

  // 流线速度（像素/秒）：负载越高流得越快，连续可调
  function flowSpeed(u) {
    return 46 + clamp(u, 0, 100) * 2.0;
  }

  // 三次贝塞尔曲线上的点：纯数学计算，粒子每帧跟随流线无需查询 DOM 几何
  function cubicAt(p0, p1, p2, p3, t) {
    const u = 1 - t, a = u * u * u, b = 3 * u * u * t, c = 3 * u * t * t, d = t * t * t;
    return [
      a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0],
      a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1],
    ];
  }

  // 无超调平滑折线（Catmull-Rom 切线把 y 控制点夹在两端点之间，峰谷不会被冲出假尖峰）
  function smoothLineD(pts, minY = CHART_TOP, maxY = CHART_BOTTOM) {
    const clean = [];
    for (const p of pts) {
      if (!clean.length || p.x - clean[clean.length - 1].x >= 0.05) clean.push(p);
      else clean[clean.length - 1] = p;
    }
    if (!clean.length) return '';
    const f = n => n.toFixed(1);
    if (clean.length === 1) return `M0 ${f(clean[0].y)} H${CHART_W}`;
    let d = `M${f(clean[0].x)} ${f(clean[0].y)}`;
    for (let i = 0; i < clean.length - 1; i++) {
      const p0 = clean[i - 1] || clean[i], p1 = clean[i], p2 = clean[i + 1], p3 = clean[i + 2] || p2;
      const lo = Math.max(minY, Math.min(p1.y, p2.y)), hi = Math.min(maxY, Math.max(p1.y, p2.y));
      const c1x = p1.x + (p2.x - p0.x) / 6, c1y = clamp(p1.y + (p2.y - p0.y) / 6, lo, hi);
      const c2x = p2.x - (p3.x - p1.x) / 6, c2y = clamp(p2.y - (p3.y - p1.y) / 6, lo, hi);
      d += ` C${f(c1x)} ${f(c1y)}, ${f(c2x)} ${f(c2y)}, ${f(p2.x)} ${f(p2.y)}`;
    }
    return d;
  }

  // 按真实时间戳取滚动窗口 [nowMs - winMs, nowMs] 内的需求点：左边缘线性插值补齐 x=0，右端用弹簧平滑后的当前值补齐到 x=width。
  // 历史点保持真实采样值不动，整条曲线随 nowMs 增长连续向左平移，不像按下标插值那样横向挤压扭曲。
  function windowDemandSeries(hist, nowMs, winMs, width, curDemand) {
    const t0 = nowMs - winMs;
    const arr = Array.isArray(hist) ? hist.filter(h => h && Number.isFinite(h.at) && Number.isFinite(h.demand)) : [];
    if (!arr.length) return [{ x: 0, v: clamp(curDemand, 0, 100) }, { x: width, v: clamp(curDemand, 0, 100) }];
    let k = 0;
    while (k < arr.length && arr[k].at < t0) k++;
    const inWin = arr.slice(k).filter(h => h.at <= nowMs);
    const pre = k > 0 ? arr[k - 1] : null;
    const pts = inWin.map(h => ({ x: clamp(((h.at - t0) / winMs) * width, 0, width), v: clamp(h.demand, 0, 100) }));
    let leftV = inWin.length ? inWin[0].demand : (pre ? pre.demand : curDemand);
    if (pre && inWin.length && inWin[0].at > pre.at) {
      leftV = lerpNumber(pre.demand, inWin[0].demand, clamp((t0 - pre.at) / (inWin[0].at - pre.at), 0, 1));
    } else if (pre && !inWin.length) {
      leftV = lerpNumber(pre.demand, curDemand, clamp((t0 - pre.at) / Math.max(1, nowMs - pre.at), 0, 1));
    }
    if (!pts.length || pts[0].x > 0.05) pts.unshift({ x: 0, v: clamp(leftV, 0, 100) });
    else pts[0].x = 0;
    pts.push({ x: width, v: clamp(curDemand, 0, 100) });
    return pts;
  }

  // 时间轴上的阶梯容量线：每个采样点的 capacity 画在各自时间戳对应的 x 位置，向右延伸到 width
  function timeStepLine(hist, nowMs, winMs, width, top, bottom, fallback) {
    const t0 = nowMs - winMs;
    const arr = (Array.isArray(hist) ? hist : []).filter(h => h && Number.isFinite(h.at));
    const y = v => bottom - (clamp(v, 0, 100) / 100) * (bottom - top);
    if (!arr.length) return `M0 ${y(fallback).toFixed(1)} H${width}`;
    const vis = arr.filter(h => h.at >= t0 - winMs && h.at <= nowMs);
    const last = vis.length ? vis[vis.length - 1] : arr[arr.length - 1];
    let d = `M0 ${y(last.capacity ?? fallback).toFixed(1)}`;
    for (const h of vis) {
      const x = ((h.at - t0) / winMs) * width;
      if (x <= 0 || x > width) continue;
      d += ` H${x.toFixed(1)} V${y(h.capacity ?? 0).toFixed(1)}`;
    }
    return d + ` H${width}`;
  }

  function agoWords(at, now) {
    if (!at) return '';
    const s = Math.max(0, Math.round(((now || Date.now()) - at) / 1000));
    return s < 1 ? '刚刚' : s < 60 ? s + ' 秒前' : Math.floor(s / 60) + ' 分钟前';
  }

  function stateChip(c) {
    if (!c.ok) return { text: '连接中断', cls: 'bad' };
    const first = c.events[0];
    const recent = first && (Date.now() - first.at < 20000);
    if ((c.demand ?? 0) >= 92 || first?.kind === 'max' && recent) return { text: '接近满载', cls: 'max' };
    if ((c.demand ?? 0) >= c.target) return { text: '高于目标', cls: 'hot' };
    if (first?.kind === 'down' && recent) return { text: '正在回落', cls: 'cool' };
    return { text: '负载正常', cls: 'ok' };
  }

  const POD_BOTTOM = 114, POD_MAX_H = 50, POD_TOP = POD_BOTTOM - POD_MAX_H;

  function makeCard(gradId) {
    const box = el('article', 'sl-card');
    // 顶行：名字 + 徽标，右上 2×5 探测状态灯格
    const top = el('div', 'sl-top');
    const title = el('div', 'sl-title');
    const name = el('span', 'sl-name'), badge = el('span', 'sl-badge');
    title.append(name, badge);
    const matrix = el('div', 'sl-matrix');
    matrix.title = '最近 10 次探测结果（从左到右由旧到新）';
    const healthCells = Array.from({ length: 10 }, () => { const i = el('i'); matrix.append(i); return i; });
    matrix.style.display = 'grid';
    top.append(title, matrix);

    // 大数字行：在忙槽位数 + 状态小签，右边 max N + 状态胶囊图标
    const countRow = el('div', 'sl-count-row');
    const countMain = el('div', 'sl-count-main');
    const count = el('strong', 'sl-count', '—'), unit = el('span', 'sl-count-unit', '槽位在忙'), chip = el('span', 'sl-state-chip');
    countMain.append(count, unit, chip);
    const maxWrap = el('div', 'sl-max-wrap'), maxText = el('span', 'sl-max');
    const podSvg = svg('svg', { viewBox: '0 0 30 34', class: 'sl-pod-ico', 'aria-hidden': 'true' });
    const podRect = svg('rect', { x: 7, y: 7, width: 15, height: 23, rx: 4.5 });
    const podBar = svg('path', { d: 'M11 15h7M11 20h7M11 25h4', 'stroke-width': 1.6, 'stroke-linecap': 'round' });
    const podGlow = svg('circle', { cx: 22, cy: 7, r: 7, class: 'glow' }), podDot = svg('circle', { cx: 22, cy: 7, r: 4, class: 'dot' });
    podSvg.append(podRect, podBar, podGlow, podDot);
    maxWrap.append(maxText, podSvg);
    countRow.append(countMain, maxWrap);

    // 负载槽位条（36 格）+ 当前位置小三角游标
    const stripWrap = el('div', 'sl-strip-wrap');
    const cursor = el('i', 'sl-cursor');
    const strip = el('div', 'sl-strip');
    const ticks = Array.from({ length: STRIP_TICKS }, () => { const i = el('i', 'tk'); strip.append(i); return i; });
    stripWrap.append(cursor, strip);

    // 中间管线与实例槽图
    const diagram = svg('svg', { viewBox: '0 0 420 152', class: 'sl-diagram', role: 'img', 'aria-label': '入口负载与各计算槽占用' });
    const ingress = svg('g', { class: 'sl-ingress' });
    const halo = svg('circle', { cx: 63, cy: 56, r: 20, class: 'node-halo' });
    const ripple = svg('circle', { cx: 63, cy: 56, r: 14, class: 'node-ripple' });
    ingress.append(
      halo, ripple,
      svg('circle', { cx: 28, cy: 56, r: 10, class: 'node-ring' }),
      svg('line', { x1: 38, y1: 56, x2: 47, y2: 56, class: 'node-link' }),
      svg('circle', { cx: 63, cy: 56, r: 14, class: 'node-core' }),
      svg('path', { d: 'M64 48l-7 9h6l-2 7 8-9h-6z', class: 'node-bolt' }),
    );
    const loadVal = svg('text', { x: 38, y: 97, 'text-anchor': 'middle', class: 'sl-svg-loadval' });
    const loadCap = svg('text', { x: 38, y: 111, 'text-anchor': 'middle', class: 'sl-svg-loadcap' }, '负载均值');
    const targetLine = svg('line', { x1: 86, y1: 84, x2: 412, y2: 84, class: 'sl-target-line' });
    const targetMark = svg('path', { d: '', class: 'sl-target-mark' });
    const slotLayer = svg('g'), flowLayer = svg('g'), particleLayer = svg('g', { class: 'sl-particles' });
    diagram.append(ingress, flowLayer, targetLine, targetMark, particleLayer, slotLayer, loadVal, loadCap);

    // 图例 + Demand/Capacity 滚动曲线
    const legendRow = el('div', 'sl-legend-row');
    const legend = el('div', 'sl-legend');
    const lgD = el('span', 'sl-lg-d'), lgC = el('span', 'sl-lg-c');
    const lgDText = document.createTextNode('需求负载');
    lgD.append(el('i'), lgDText);
    lgC.append(el('i'), document.createTextNode('目标承载'));
    legend.append(lgD, lgC);
    const winLabel = el('span', 'sl-window', '实时');
    legendRow.append(legend, winLabel);

    const chart = svg('svg', { viewBox: `0 0 ${CHART_W} 64`, class: 'sl-chart', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const defs = svg('defs'), grad = svg('linearGradient', { id: gradId, x1: 0, y1: 0, x2: 0, y2: 1 });
    grad.append(svg('stop', { offset: '0%', class: 'g0' }), svg('stop', { offset: '100%', class: 'g1' }));
    defs.append(grad);
    const gridMid = svg('line', { x1: 0, y1: 33, x2: CHART_W, y2: 33, class: 'sl-chart-grid' });
    const gridBase = svg('line', { x1: 0, y1: CHART_BOTTOM + 1, x2: CHART_W, y2: CHART_BOTTOM + 1, class: 'sl-chart-base' });
    const areaPath = svg('path', { fill: `url(#${gradId})`, class: 'sl-demand-area' });
    const capPath = svg('path', { class: 'sl-cap-line' });
    const demandPath = svg('path', { class: 'sl-demand-line' });
    const nowHalo = svg('circle', { r: 6, class: 'sl-now-halo' });
    const nowDot = svg('circle', { r: 2.5, class: 'sl-now-dot' });
    chart.append(defs, gridMid, gridBase, areaPath, capPath, demandPath, nowHalo, nowDot);

    // 四格指标：有显卡时第一格突出 GPU 平均负载，其余为 显存 / CPU / 目标；无显卡时为 CPU / 内存 / 负载 / 目标。
    const metrics = el('div', 'sl-metrics');
    const mCell = label => {
      const w = el('div', 'sl-metric'), s = el('span', '', label), v = el('strong');
      const meter = el('div', 'sl-meter'), bar = el('i');
      meter.append(bar);
      w.append(s, v, meter);
      metrics.append(w);
      return { w, s, v, bar, meter };
    };
    const mA = mCell('GPU 负载'), mB = mCell('显存'), mC = mCell('CPU'), mTarget = mCell('目标');
    for (const m of [mB, mC, mTarget]) m.meter.hidden = true;

    const err = el('div', 'sl-err'); err.hidden = true;
    const events = el('div', 'sl-events');
    const projs = el('div', 'sl-projs');
    const projsHead = el('div', 'sl-projs-head');
    const projsTitle = el('span', 'sl-projs-title', '在跑项目');
    const projsMeta = el('span', 'sl-projs-meta');
    projsHead.append(projsTitle, projsMeta);
    const projsList = el('div', 'sl-projs-list');
    const projsFoot = el('div', 'sl-projs-foot');
    projs.append(projsHead, projsList, projsFoot);
    projsList.hidden = true; projsFoot.hidden = true;
    const foot = el('div', 'sl-foot');

    box.append(top, countRow, stripWrap, diagram, legendRow, chart, metrics, err, projs, events, foot);
    return {
      box, name, badge, unit, healthCells, count, chip, maxText, podRect, podBar, podGlow, podDot,
      cursor, ticks, tickFracs: new Array(STRIP_TICKS).fill(-1), ripple, halo, flowLayer, particleLayer, slotLayer, targetLine, targetMark, loadVal,
      slotsCache: '', slotRefs: [],
      areaPath, demandPath, capPath, nowDot, nowHalo, mA, mB, mC, mTarget, err, projs, projsMeta, projsList, projsFoot, events, foot, winLabel, lgDText, isGpu: false,
      targets: null, spr: null, slotSpr: [], initialized: false, lastFrameAt: 0, ripplePhase: 0,
      evSig: '', projPool: new Map(), activeProjRows: [], offlineSince: 0, entered: false,
    };
  }

  // 数值目标：全部来自真实采样值，只在相邻两次真实读数之间由弹簧收敛，不虚构负载走向。
  function targetNumbers(c, drawSlots, v) {
    const hist = c.history || [];
    const cpu = c.cpu, mem = c.vramPct ?? c.memPct, load = c.load1;
    const gpu = c.hasGpu ? (c.avgGpu ?? c.demand) : null;
    const demandVal = c.demand != null ? c.demand : (hist.length ? hist[hist.length - 1].demand : (v?.spr?.demand?.x ?? 0));
    return {
      count: c.activeCount ?? 0, gpu: gpu ?? 0, gpuOn: gpu != null,
      cpu: cpu ?? 0, cpuOn: cpu != null,
      mem: mem ?? 0, memOn: mem != null,
      load: load ?? 0, loadOn: load != null,
      target: c.target,
      demand: clamp(demandVal ?? 0, 0, 100),
      slots: drawSlots.map(s => clamp(s.util ?? 0, 0, 100)),
      slotOn: drawSlots.map(s => s.util != null),
    };
  }

  function ensureSprings(v, t) {
    if (!v.spr) {
      v.spr = {};
      for (const k of ['count', 'gpu', 'cpu', 'mem', 'load', 'target', 'demand']) v.spr[k] = { x: t[k], v: 0 };
    }
    while (v.slotSpr.length < t.slots.length) {
      const i = v.slotSpr.length;
      v.slotSpr.push({ x: t.slots[i], v: 0 });
    }
    if (v.slotSpr.length > t.slots.length) v.slotSpr.length = t.slots.length;
    if (!v.initialized || isCalm()) {
      for (const k of ['count', 'gpu', 'cpu', 'mem', 'load', 'target', 'demand']) { v.spr[k].x = t[k]; v.spr[k].v = 0; }
      for (let i = 0; i < v.slotSpr.length; i++) { v.slotSpr[i].x = t.slots[i] ?? 0; v.slotSpr[i].v = 0; }
      v.initialized = true;
    }
  }

  function currentNumbers(v) {
    const t = v.targets, s = v.spr;
    return {
      count: s.count.x, gpu: s.gpu.x, gpuOn: t.gpuOn, cpu: s.cpu.x, cpuOn: t.cpuOn,
      mem: s.mem.x, memOn: t.memOn, load: s.load.x, loadOn: t.loadOn,
      target: s.target.x, demand: s.demand.x,
      slots: v.slotSpr.map(x => x.x), slotOn: t.slotOn,
    };
  }

  function writeText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function writeAttr(node, name, val) { if (node.getAttribute(name) !== val) node.setAttribute(name, val); }
  function motionRun(elm, frames, opts) {
    if (!elm || typeof elm.animate !== 'function' || isCalm()) return null;
    if (window.Motion?.animate) return window.Motion.animate(elm, frames, opts);
    const dur = { slow: 400, base: 280, fast: 180 }[opts?.duration] || 280;
    try { return elm.animate(frames, { ...opts, duration: dur, easing: opts?.easing === 'out' ? 'cubic-bezier(.33, 1, .68, 1)' : opts?.easing || 'ease-out' }); } catch { return null; }
  }

  function applyNumbers(v, s) {
    const c = v.lastCard;
    if (!c || !s) return;
    const podBottom = POD_BOTTOM, podMaxH = POD_MAX_H;

    writeText(v.count, c.slots.length || c.ok ? String(Math.round(s.count)) : '—');
    const targetY = podBottom - (clamp(s.target, 0, 100) / 100) * podMaxH;
    const ty = targetY.toFixed(1);
    writeAttr(v.targetLine, 'y1', ty);
    writeAttr(v.targetLine, 'y2', ty);
    writeAttr(v.targetMark, 'd', `M85 ${ty}l5 -4.5 5 4.5 -5 4.5z`);
    writeText(v.loadVal, s.loadOn ? s.load.toFixed(2) : '—');

    // 36 格按小数连续着色，游标连续移动；每格颜色只在小数变化或档位切换时才写 DOM
    const litColor = !c.ok ? '#6e4842' : s.demand >= 92 ? '#e06648' : s.demand >= s.target ? '#d9993b' : '#2faf7c';
    if (v._litColor !== litColor) { v._litColor = litColor; v.tickFracs.fill(-1); }
    for (let i = 0; i < STRIP_TICKS; i++) {
      const frac = clamp((s.demand / 100) * STRIP_TICKS - i, 0, 1);
      if (Math.abs(frac - v.tickFracs[i]) >= 0.008 || (frac !== v.tickFracs[i] && (frac === 0 || frac === 1))) {
        v.tickFracs[i] = frac;
        v.ticks[i].style.backgroundColor = frac <= 0 ? '#2c2f36' : mixHex('#2c2f36', litColor, frac);
      }
    }
    v.cursor.style.left = clamp(s.demand, 0.4, 99.6).toFixed(2) + '%';
    v.cursor.hidden = !c.ok && s.demand <= 0 && c.demand == null;

    const n = v.slotRefs.length;
    for (let i = 0; i < n; i++) {
      const r = v.slotRefs[i];
      const u = clamp(s.slots[i] ?? 0, 0, 100);
      const hFill = Math.max(0, (u / 100) * (podMaxH - 8));
      writeAttr(r.fill, 'height', hFill.toFixed(2));
      writeAttr(r.fill, 'y', (podBottom - 4 - hFill).toFixed(2));
      if (r.topCap) writeAttr(r.topCap, 'y', (podBottom - 4 - hFill - 0.5).toFixed(2));
      const warm = clamp((u - (s.target - 6)) / 12, 0, 1);
      r.fill.style.fill = !c.ok ? '#555861' : warm > 0 ? mixHex('#848994', '#d49643', warm) : '#848994';
      writeText(r.label, s.slotOn[i] ? Math.round(u) + '%' : '--');
      const labelFill = c.ok && u >= s.target ? '#e5a54b' : '#9ea3ad';
      if (r.label.getAttribute('fill') !== labelFill) r.label.setAttribute('fill', labelFill);
      // 槽位横向位置平滑归位（新增/减少槽位时整组平移滑过去，不跳位置）
      if (r.geom && Math.abs(r.cxCur - r.cxTarget) > 0.05) {
        r.cxCur = springTick(r.cxSpr, r.cxTarget, Math.max(1 / 60, (v._dt || 1 / 60)), 10);
        if (Math.abs(r.cxCur - r.cxTarget) < 0.05) r.cxCur = r.cxTarget;
        writeAttr(r.g, 'transform', `translate(${r.cxCur.toFixed(2)} 0)`);
        const fg = flowGeom(r.cxCur);
        r.flow.setAttribute('d', fg.d);
        r.flowGhost.setAttribute('d', fg.d);
        r.geom = fg;
      }
    }

    // 滚动曲线：按真实采样时间戳铺在 60 秒窗口上，右端接弹簧平滑后的当前值
    const hist = c.history || [];
    if (c.ok) v.offlineSince = 0; else if (!v.offlineSince) v.offlineSince = Date.now();
    const nowMs = c.ok ? Date.now() : v.offlineSince;
    const series = windowDemandSeries(hist, nowMs, HISTORY_WINDOW_MS, CHART_W, s.demand);
    const pts = series.map(p => ({ x: p.x, y: CHART_BOTTOM - (clamp(p.v, 0, 100) / 100) * (CHART_BOTTOM - CHART_TOP) }));
    const dLine = smoothLineD(pts, CHART_TOP, CHART_BOTTOM);
    writeAttr(v.demandPath, 'd', dLine);
    writeAttr(v.areaPath, 'd', dLine && series.length >= 2 ? `${dLine} L${CHART_W} ${CHART_BOTTOM} L0 ${CHART_BOTTOM} Z` : '');
    writeAttr(v.capPath, 'd', timeStepLine(hist, nowMs, HISTORY_WINDOW_MS, CHART_W, CHART_TOP, CHART_BOTTOM, s.target));
    const tipY = pts.length ? pts[pts.length - 1].y : CHART_BOTTOM;
    writeAttr(v.nowDot, 'cx', CHART_W - 2);
    writeAttr(v.nowDot, 'cy', tipY.toFixed(1));
    writeAttr(v.nowHalo, 'cx', CHART_W - 2);
    writeAttr(v.nowHalo, 'cy', tipY.toFixed(1));
    v.nowDot.style.opacity = c.ok ? '1' : '.45';
    v.nowHalo.style.opacity = c.ok ? (isCalm() ? '.22' : (0.18 + 0.12 * (0.5 + 0.5 * Math.sin((v._nowPerf || 0) / 300)))).toFixed(3) : '0';

    if (v.isGpu) {
      writeText(v.mA.v, s.gpuOn ? Math.round(s.gpu) + '%' : '--');
      v.mA.v.className = !s.gpuOn ? '' : s.gpu >= 92 ? 'max' : s.gpu >= s.target ? 'hot' : 'ok';
      v.mA.w.classList.toggle('is-hot', Boolean(s.gpuOn && s.gpu >= s.target));
      v.mA.bar.className = !c.ok ? 'off' : s.gpu >= 92 ? 'max' : s.gpu >= s.target ? 'hot' : '';
      v.mA.bar.style.transform = `scaleX(${(s.gpuOn ? clamp(s.gpu, 0, 100) / 100 : 0).toFixed(4)})`;
      writeText(v.mC.v, s.cpuOn ? Math.round(s.cpu) + '%' : '--');
      v.mC.v.className = s.cpuOn && s.cpu >= s.target ? 'hot' : 'ok';
    } else {
      writeText(v.mA.v, s.cpuOn ? Math.round(s.cpu) + '%' : '--');
      v.mA.v.className = s.cpuOn && s.cpu >= s.target ? 'hot' : 'ok';
      v.mA.bar.className = !c.ok ? 'off' : s.cpu >= 92 ? 'max' : s.cpu >= s.target ? 'hot' : '';
      v.mA.bar.style.transform = `scaleX(${(s.cpuOn ? clamp(s.cpu, 0, 100) / 100 : 0).toFixed(4)})`;
      writeText(v.mC.v, s.loadOn ? s.load.toFixed(2) : '--');
    }
    writeText(v.mB.v, s.memOn ? Math.round(s.mem) + '%' : '--');
    writeText(v.mTarget.v, Math.round(s.target) + '%');
  }

  function slotGap(n) { return n > 1 ? Math.min(56, 248 / (n - 1)) : 0; }
  function slotCx(n, i) { const gap = slotGap(n); return 256 - ((n - 1) * gap) / 2 + i * gap; }

  function flowGeom(cx) {
    const dx = cx - 77;
    const p0 = [77, 56], p1 = [77 + dx * 0.38, 26], p2 = [cx - dx * 0.22, 26], p3 = [cx, POD_TOP - 6];
    const d = `M77 56 C${p1[0].toFixed(1)} ${p1[1]}, ${p2[0].toFixed(1)} ${p2[1]}, ${cx.toFixed(1)} ${p3[1]}`;
    const len = Math.max(80, Math.hypot(dx, 28) * 1.1);
    return { p0, p1, p2, p3, d, len };
  }

  function applyAmbient(v, dtSec, nowPerf) {
    const c = v.lastCard;
    if (!c) return;
    v._dt = dtSec;
    v._nowPerf = nowPerf;
    const s = currentNumbers(v);

    // 入口涟漪扩散 + 光晕随负载呼吸（离线时涟漪弱下去）
    v.ripplePhase = (v.ripplePhase + dtSec * (0.32 + (s.demand / 100) * 0.62)) % 1;
    const rp = v.ripplePhase;
    writeAttr(v.ripple, 'r', (12 + rp * 16).toFixed(2));
    writeAttr(v.ripple, 'opacity', (c.ok ? (1 - rp) * 0.55 : 0.06 * (1 - rp)).toFixed(3));
    writeAttr(v.halo, 'opacity', (c.ok ? 0.06 + (s.demand / 100) * 0.12 : 0.02).toFixed(3));

    // 流线粒子：每槽 1 颗主光点 + 2 颗渐隐尾迹，沿贝塞尔曲线连续飞行，速度随槽位负载平滑变化
    for (let i = 0; i < v.slotRefs.length; i++) {
      const r = v.slotRefs[i];
      if (!r.geom || !r.dots) continue;
      const u = s.slots[i] ?? 0;
      const active = c.ok && (v.targets.slotOn[i] && (u >= 8 || c.slots[i]?.active));
      const targetAlpha = !c.ok ? 0.08 : active ? 0.96 : 0.28;
      r.flowAlpha = lerpNumber(r.flowAlpha ?? targetAlpha, targetAlpha, 1 - Math.exp(-dtSec * 5));
      r.phase = ((r.phase ?? (i * 0.31)) + (dtSec * flowSpeed(u)) / r.geom.len) % 1;
      const offs = [0, -0.05, -0.1], scales = [1, 0.62, 0.32], radii = [2.1, 1.65, 1.25];
      for (let k = 0; k < 3; k++) {
        const dot = r.dots[k];
        const ph = (r.phase + offs[k] + 1) % 1;
        // 尾迹接近起点或绕过衔接处时淡出，避免跨缝跳闪
        const fade = Math.min(1, ph / 0.06, (1 - ph) / 0.04);
        const [x, y] = cubicAt(r.geom.p0, r.geom.p1, r.geom.p2, r.geom.p3, ph);
        writeAttr(dot, 'transform', `translate(${x.toFixed(1)} ${y.toFixed(1)})`);
        writeAttr(dot, 'r', String(radii[k]));
        writeAttr(dot, 'opacity', (r.flowAlpha * scales[k] * fade).toFixed(3));
      }
    }

    applyNumbers(v, s);
  }

  // 补间与环境动画循环：打开页面期间持续跑（粒子流、滚动曲线、涟漪每帧都在动），关闭或切后台即取消 rAF。
  let rafId = null;
  const isCalm = () => Boolean(window.Motion?.calm?.() || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches));

  function stepSprings(v, dtSec) {
    if (!v.targets || !v.spr) return;
    for (const k of ['count', 'gpu', 'cpu', 'mem', 'load', 'target', 'demand']) springTick(v.spr[k], v.targets[k], dtSec, 9);
    for (let i = 0; i < v.slotSpr.length; i++) springTick(v.slotSpr[i], v.targets.slots[i] ?? 0, dtSec, 11);
  }

  function stepFrame(nowPerf) {
    rafId = null;
    if (!openState || document.hidden) return;
    const calm = isCalm();
    for (const v of cards.values()) {
      if (!v.targets || !v.initialized) continue;
      const dtSec = v.lastFrameAt ? clamp((nowPerf - v.lastFrameAt) / 1000, 0, 0.06) : 1 / 60;
      v.lastFrameAt = nowPerf;
      stepSprings(v, dtSec);
      if (calm) applyNumbers(v, currentNumbers(v));
      else applyAmbient(v, dtSec, nowPerf);
    }
    if (!calm) rafId = requestAnimationFrame(stepFrame);
  }

  function ensureLoop() {
    if (!rafId && openState && !document.hidden) rafId = requestAnimationFrame(stepFrame);
  }

  function startNumbersTween(v, to) {
    v.targets = to;
    ensureSprings(v, to);
    v.lastFrameAt = 0;
    if (isCalm()) {
      applyNumbers(v, currentNumbers(v));
      return;
    }
    applyNumbers(v, currentNumbers(v));
    ensureLoop();
  }

  function makeFlowRow(g, flow, flowGhost, fill, topCap, label, code, tEl, dots, geom, cx) {
    return { g, flow, flowGhost, fill, topCap, label, code, tEl, dots, geom, cxTarget: cx, cxCur: cx, cxSpr: { x: cx, v: 0 }, flowAlpha: 0.6, phase: 0 };
  }

  function syncEvents(v, c) {
    const evs = c.events || [];
    const sig = evs.map(e => e.id).join(',') || 'none';
    const existing = new Map();
    for (const node of Array.from(v.events.querySelectorAll('.sl-ev'))) {
      if (evs.some(e => e.id === node.dataset.eid)) existing.set(node.dataset.eid, node);
      else node.remove();
    }
    if (!evs.length) {
      if (v.evSig !== 'none') {
        v.events.replaceChildren(el('p', 'sl-ev-empty', c.ok ? '正在连续采样，有越线或回落会记在这里。' : '等待连接…'));
        v.evSig = 'none';
      }
      return;
    }
    const makeRow = ev => {
      const row = el('div', 'sl-ev ' + ev.kind);
      row.dataset.eid = ev.id;
      const icon = svg('svg', { viewBox: '0 0 16 16', class: 'sl-ev-ico', 'aria-hidden': 'true' });
      if (ev.kind === 'hot' || ev.kind === 'max') icon.append(svg('rect', { x: 2.5, y: 2.5, width: 11, height: 11, rx: 2.5, class: 'sq' }));
      else if (ev.kind === 'down') icon.append(svg('circle', { cx: 8, cy: 8, r: 7, class: 'c-down' }), svg('path', { d: 'M5.5 6.5l2.5 3 2.5-3', class: 'arr' }));
      else if (ev.kind === 'up') icon.append(svg('circle', { cx: 8, cy: 8, r: 7, class: 'c-up' }), svg('path', { d: 'M5.5 9.5l2.5-3 2.5 3', class: 'arr' }));
      else icon.append(svg('circle', { cx: 8, cy: 8, r: 3.5, class: 'c-info' }));
      const right = el('div', 'sl-ev-right');
      right.append(el('span', 'sl-ev-detail', ev.detail), el('span', 'sl-ev-time', agoWords(ev.at)));
      row.append(icon, el('span', 'sl-ev-text', ev.text), right);
      return row;
    };
    evs.forEach((ev, i) => {
      const isNew = !existing.has(ev.id);
      const row = existing.get(ev.id) || makeRow(ev);
      writeText(row.querySelector('.sl-ev-time'), agoWords(ev.at));
      if (v.events.children[i] !== row) v.events.insertBefore(row, v.events.children[i] || null);
      if (isNew && sig !== v.evSig) {
        motionRun(row, [
          { opacity: 0, transform: 'translateY(-9px)', backgroundColor: 'rgba(229, 165, 75, .2)' },
          { opacity: 1, transform: 'translateY(0)', backgroundColor: 'rgba(229, 165, 75, 0)' },
        ], { duration: 'slow', easing: 'out', delay: MotionSafeMs('stagger') * i });
      }
    });
    v.evSig = sig;
  }

  function MotionSafeMs(name) { return window.Motion?.ms ? window.Motion.ms(name) : (name === 'stagger' ? 40 : 280); }

  function updateProjects(v, c) {
    const projs = Array.isArray(c.projects) ? c.projects : [];
    const shown = projs.slice(0, 4);
    writeText(v.projsMeta, c.ok === false && projs.length ? '上次读到' : (c.projectTotal > 0 ? '共 ' + c.projectTotal + ' 个' : ''));
    v.projs.classList.toggle('is-stale', c.projectsFresh === false && projs.length > 0);

    const oldTops = new Map();
    const hadBefore = v.activeProjRows.length > 0;
    for (const item of v.activeProjRows) if (item.row.isConnected) oldTops.set(item.key, item.row.getBoundingClientRect().top);

    const baseCounts = new Map();
    for (const p of shown) { const b = p.tag + ':' + p.name; baseCounts.set(b, (baseCounts.get(b) || 0) + 1); }

    const nextActive = [], nextKeys = new Set();
    shown.forEach(p => {
      const baseKey = p.tag + ':' + p.name;
      // 单项目阶段推进时复用同一行做原地过渡；同一项目同时跑多个阶段时才分行
      const key = baseCounts.get(baseKey) > 1 ? baseKey + '|' + (p.stage || '') : baseKey;
      if (nextKeys.has(key)) return;
      nextKeys.add(key);
      let item = v.projPool.get(key);
      const valText = p.metric
        ? (p.metric.kind === 'vram' ? '显存 ' + p.metric.value + 'G' : p.metric.kind === 'cpu' ? 'CPU ' + p.metric.value + '%' : p.metric.kind === 'procs' ? p.metric.value + ' 个进程' : p.metric.value)
        : '';
      if (!item) {
        const row = el('div', 'sl-proj');
        const tag = el('span', 'sl-proj-tag'), name = el('span', 'sl-proj-name'), val = el('span', 'sl-proj-val');
        const stageRow = el('div', 'sl-proj-stage');
        const stTag = el('span', 'sl-proj-stagetag'), stVal = el('span', 'sl-proj-stageval');
        stageRow.append(stTag, stVal);
        row.append(tag, name, val, stageRow);
        item = { row, tag, name, val, stageRow, stTag, stVal, key, lastStage: undefined };
        v.projPool.set(key, item);
      }
      item.tag.className = 'sl-proj-tag ' + p.tag;
      writeText(item.tag, p.tag === 'agent' ? '本软件' : p.tag === 'gpu' ? 'GPU' : p.tag === 'cpu' ? 'CPU' : '应用');
      writeText(item.name, p.name + (p.count > 1 ? ' ×' + p.count : ''));
      const mv = p.metric || { kind: 'state', value: '' };
      writeText(item.val, valText);
      item.val.className = 'sl-proj-val ' + mv.kind;
      const stageText = p.stage || '';
      item.stageRow.hidden = !stageText;
      item.stageRow.className = 'sl-proj-stage' + (p.stageTag === '模型' ? ' is-model' : '');
      if (stageText) {
        writeText(item.stTag, (p.stageTag || '阶段') + '：');
        writeText(item.stVal, stageText);
      }
      if (!isCalm() && item.lastStage !== undefined && item.lastStage !== stageText && stageText) {
        motionRun(item.stageRow, [
          { opacity: 0.2, transform: 'translateY(-5px)', backgroundColor: 'rgba(216, 180, 90, .26)' },
          { opacity: 1, transform: 'translateY(0px)', backgroundColor: 'rgba(216, 180, 90, 0)' },
        ], { duration: 'slow', easing: 'out' });
      }
      item.lastStage = stageText;
      const tip = (p.tip || p.name) + (mv.kind === 'vram' ? '\n显存为该进程在 nvidia-smi 中的实际占用' : '');
      if (item.row.title !== tip) item.row.title = tip;
      item.freshKey = !oldTops.has(key);
      nextActive.push(item);
    });

    // 移除不再展示的节点（池里保留复用），再按目标顺序就位；已在正确位置的节点绝不重挂
    for (const item of v.activeProjRows) {
      if (!nextKeys.has(item.key) && item.row.parentNode === v.projsList) item.row.remove();
    }
    nextActive.forEach((item, i) => {
      if (v.projsList.children[i] !== item.row) v.projsList.insertBefore(item.row, v.projsList.children[i] || null);
    });
    v.activeProjRows = nextActive;

    if (!isCalm() && hadBefore && shown.length) {
      for (const item of nextActive) {
        const oldTop = oldTops.get(item.key);
        if (oldTop != null) {
          const dy = oldTop - item.row.getBoundingClientRect().top;
          if (Math.abs(dy) > 1) motionRun(item.row, [{ transform: `translateY(${dy.toFixed(1)}px)` }, { transform: 'translateY(0px)' }], { duration: 'base', easing: 'out' });
        } else if (item.freshKey) {
          motionRun(item.row, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'translateY(0px)' }], { duration: 'base', easing: 'out' });
        }
      }
    }

    if (shown.length) {
      v.projsList.hidden = false;
      const rest = projs.slice(4);
      const extraN = Math.max(0, (c.projectTotal || projs.length) - 4);
      if (extraN > 0) {
        v.projsFoot.hidden = false;
        v.projsFoot.className = 'sl-projs-foot';
        writeText(v.projsFoot, '另有 ' + extraN + ' 个项目' + (rest.length ? '：' + rest.map(x => x.name).join('、') : '…'));
        v.projsFoot.title = projs.slice(4).map(x => x.name).join('、');
      } else v.projsFoot.hidden = true;
    } else {
      v.projsList.hidden = true;
      v.projsFoot.hidden = false;
      v.projsFoot.className = 'sl-projs-foot empty';
      writeText(v.projsFoot, !c.ok ? '连接中断，暂时读不到在跑项目' : '未发现在跑的训练或高负载项目');
      v.projsFoot.title = '';
    }
    // 池子最多保留 24 行，避免长跑累积
    if (v.projPool.size > 24) {
      for (const k of v.projPool.keys()) {
        if (v.projPool.size <= 24) break;
        if (!nextKeys.has(k)) v.projPool.delete(k);
      }
    }
  }

  function updateCard(v, c) {
    v.lastCard = c;
    v.box.dataset.id = c.id;
    writeText(v.name, c.name);
    writeText(v.badge, c.badge);
    v.name.title = c.hostText;

    const h = c.health.slice(-10), pad = 10 - h.length;
    v.healthCells.forEach((cell, i) => {
      const state = i < pad ? '' : h[i - pad] === 'ok' ? 'ok' : h[i - pad] === 'hot' ? 'hot' : 'bad';
      if (cell.className !== state) cell.className = state;
    });

    const chipInfo = stateChip(c);
    writeText(v.chip, chipInfo.text);
    if (v.chip.className !== 'sl-state-chip ' + chipInfo.cls) v.chip.className = 'sl-state-chip ' + chipInfo.cls;
    writeText(v.unit, c.hasGpu ? '张卡在忙' : '槽位在忙');
    writeText(v.maxText, 'max ' + (c.totalSlots || '—'));
    if (v.lgDText.nodeValue !== (c.hasGpu ? 'GPU 负载' : '需求负载')) v.lgDText.nodeValue = c.hasGpu ? 'GPU 负载' : '需求负载';

    const podColor = !c.ok ? '#6b707b' : chipInfo.cls === 'max' ? '#e06c4f' : chipInfo.cls === 'hot' ? '#e5a54b' : chipInfo.cls === 'cool' ? '#a78bfa' : '#3ecf8e';
    v.podRect.setAttribute('stroke', podColor);
    v.podRect.setAttribute('fill', podColor + '1f');
    v.podBar.setAttribute('stroke', podColor);
    v.podGlow.setAttribute('fill', podColor);
    v.podDot.setAttribute('fill', podColor);
    v.ripple.setAttribute('stroke', podColor);
    v.halo.setAttribute('fill', podColor);
    v.box.classList.toggle('is-offline', !c.ok);

    v.loadVal.title = c.load1 != null ? `1/5/15 分钟平均负载：${c.load1.toFixed(2)} / ${c.load5?.toFixed(2)} / ${c.load15?.toFixed(2)}（${c.cores || '?'} 核）` : '';

    // 槽位数量/身份变了才重建槽壳与流线（复用旧槽位的横向位置与透明度，平滑过渡过去）
    const drawSlots = c.slots.slice(0, DRAW_SLOTS);
    const sig = drawSlots.map(s => s.kind + s.id).join(',') + ':' + drawSlots.length;
    const prevRefs = new Map(v.slotRefs.map(r => [r.sid, r]));
    if (v.slotsCache !== sig) {
      v.slotsCache = sig;
      v.flowLayer.replaceChildren();
      v.slotLayer.replaceChildren();
      v.particleLayer.replaceChildren();
      const n = drawSlots.length, gap = slotGap(n), w = Math.min(24, (n > 1 ? gap : 120) * 0.52);
      const cxOf = i => slotCx(n, i);
      v.slotRefs = drawSlots.map((s, i) => {
        const cx = cxOf(i);
        const geom = flowGeom(cx);
        const flow = svg('path', { d: geom.d, class: 'sl-flow live', fill: 'none' });
        const flowGhost = svg('path', { d: geom.d, class: 'sl-flow-ghost' });
        v.flowLayer.append(flow, flowGhost);

        const dots = [0, 1, 2].map(() => { const d = svg('circle', { cx: 0, cy: 0, r: 1.8, fill: '#e5d7bf', class: 'sl-flow-dot' }); v.particleLayer.append(d); return d; });

        const g = svg('g', { class: 'sl-slot', transform: `translate(${cx} 0)` });
        const cap = svg('path', { d: `M-4 ${POD_TOP - 3}l4 -3 4 3`, class: 'sl-slot-cap' });
        const shell = svg('rect', { x: -w / 2, y: POD_TOP, width: w, height: POD_MAX_H, rx: 2.5, class: 'sl-slot-shell' });
        const fill = svg('rect', { x: -w / 2 + 3, width: w - 6, height: 0, y: POD_BOTTOM - 4, class: 'sl-slot-fill' });
        const topCap = svg('rect', { x: -w / 2 + 3, width: w - 6, height: 1.6, y: POD_BOTTOM - 4.5, class: 'sl-slot-topcap' });
        const vents = svg('path', { d: `${POD_TOP + 13} ${POD_TOP + 25} ${POD_TOP + 37}`.split(' ').map(y => `M${-w / 2 + 2} ${y}h${w - 4}`).join(''), class: 'sl-slot-vent' });
        const label = svg('text', { x: 0, y: POD_BOTTOM + 15, 'text-anchor': 'middle', class: 'sl-slot-label' });
        const code = svg('text', { x: 0, y: POD_BOTTOM + 30, 'text-anchor': 'middle', class: 'sl-slot-code' });
        const tEl = svg('title');
        g.prepend(tEl);
        g.append(cap, shell, fill, topCap, vents, label, code);
        v.slotLayer.append(g);
        const old = prevRefs.get(s.id);
        const ref = makeFlowRow(g, flow, flowGhost, fill, topCap, label, code, tEl, dots, geom, cx);
        ref.sid = s.id;
        if (old) { ref.cxCur = old.cxCur; ref.cxSpr = old.cxSpr; ref.cxSpr.x = old.cxCur; ref.flowAlpha = old.flowAlpha; ref.phase = old.phase; }
        ref.cxSpr.x = ref.cxCur;
        return ref;
      });
    }
    v.slotRefs.forEach((r, i) => {
      const s = drawSlots[i];
      if (!s) return;
      r.cxTarget = slotCx(drawSlots.length, i);
      if (isCalm() || r.cxCur == null) { r.cxCur = r.cxTarget; r.cxSpr.x = r.cxTarget; writeAttr(r.g, 'transform', `translate(${r.cxTarget} 0)`); }
      const u = s.util == null ? 0 : clamp(s.util, 0, 100);
      writeText(r.code, s.label || '');
      r.g.setAttribute('opacity', c.ok ? '1' : '0.45');
      const cls = 'sl-slot' + (s.active ? ' active' : '');
      if (r.g.getAttribute('class') !== cls) r.g.setAttribute('class', cls);
      const flowCls = 'sl-flow' + (c.ok && (s.active || u >= 8) ? ' live' : ' idle');
      if (r.flow.getAttribute('class') !== flowCls) r.flow.setAttribute('class', flowCls);
      r.flow.setAttribute('stroke', c.ok && (s.active || u >= 8) ? '#b8bec9' : '#525660');
      const dotFill = !c.ok ? '#8b909a' : (u >= s.target - 3 ? '#f0be6d' : '#e2e7f0');
      for (const d of r.dots) if (d.getAttribute('fill') !== dotFill) d.setAttribute('fill', dotFill);
      const title = `${s.label} · ${s.name}：${s.util == null ? '无读数' : Math.round(u) + '%'}${s.memPct != null ? `（显存 ${s.memPct}%）` : ''}`;
      if (r.tEl.textContent !== title) r.tEl.textContent = title;
    });

    // 历史窗口时长按真实首末采样间隔写
    const hist = c.history || [];
    if (hist.length >= 2) {
      const sec = Math.max(1, Math.round(((hist[hist.length - 1].at - hist[0].at) || 0) / 1000));
      writeText(v.winLabel, sec >= 55 ? '近 1 分钟' : `近 ${sec} 秒`);
    } else writeText(v.winLabel, '实时采样中');

    v.isGpu = Boolean(c.hasGpu);
    v.mA.w.className = v.isGpu ? 'sl-metric is-gpu' : 'sl-metric';
    v.mA.w.dataset.metric = v.isGpu ? 'gpu' : 'cpu';
    v.mB.w.dataset.metric = c.vramPct != null ? 'vram' : 'mem';
    v.mC.w.dataset.metric = v.isGpu ? 'cpu' : 'load';
    v.mTarget.w.dataset.metric = 'target';
    if (v.isGpu) {
      v.mA.s.textContent = 'GPU 负载';
      v.mA.w.title = '各显卡平均利用率：' + c.slots.filter(s => s.kind === 'gpu').map(s => `${s.label} ${s.util == null ? '--' : Math.round(s.util)}%`).join('，');
      v.mC.s.textContent = 'CPU';
      v.mC.w.title = `整机 CPU 利用率（显卡服务器以 GPU 负载为主）；系统 load1 ${c.load1 != null ? c.load1.toFixed(2) : '--'}`;
    } else {
      v.mA.s.textContent = 'CPU';
      v.mA.w.title = '整机 CPU 利用率';
      v.mC.s.textContent = '负载';
      v.mC.w.title = `系统平均负载 load1（${c.cores || '?'} 核${c.cores && c.load1 != null ? '，每核 ' + (c.load1 / c.cores).toFixed(2) : ''}）`;
    }
    if (c.vramPct != null) {
      v.mB.s.textContent = '显存';
      v.mB.w.title = '显卡显存占用：' + (c.gpuUsedText || '') + '（各卡平均值）';
    } else {
      v.mB.s.textContent = '内存';
      v.mB.w.title = c.memUsedGiB != null ? `内存已用 ${c.memUsedGiB.toFixed(1)} / ${c.memTotalGiB.toFixed(1)} GB` : '内存占用';
    }

    v.err.hidden = !c.error;
    if (c.error) writeText(v.err, (c.cpuFresh ? '' : '连不上，下面是上次读数：') + c.error);

    syncEvents(v, c);
    updateProjects(v, c);
    writeText(v.foot, c.ok
      ? `${c.cores ? c.cores + ' 核 · ' : ''}${c.slotsLedger.total ? '训练槽 ' + c.slotsLedger.busy + '/' + c.slotsLedger.total + ' 占用 · ' : ''}探测耗时 ${c.probeMs ?? '—'} ms`
      : '持续自动重试连接…');

    startNumbersTween(v, targetNumbers(c, drawSlots, v));
  }

  let api = null, root = null, onToggle = () => {}, onOpenServers = () => {};
  let openState = false, target = 60, paused = false, timer = null, data = null, focusId = '';
  let els = null, gradSeq = 0, reqSeq = 0;
  const cards = new Map();
  const allCards = new Map(), order = [], appliedSeq = new Map(), lastSent = new Map(), pendingIds = new Set();

  function buildShell() {
    const inner = el('div', 'sload-inner');
    const head = el('header', 'sload-head');
    const hText = el('div');
    hText.append(el('h2', '', '服务器负载'), el('p', 'sload-sub', '实时观测本机与已接入服务器的 GPU 负载、CPU、内存与在跑项目'));
    const closeBtn = el('button', 'sload-close', '关闭');
    closeBtn.type = 'button'; closeBtn.setAttribute('aria-label', '关闭服务器负载页');
    closeBtn.addEventListener('click', () => close());
    head.append(hText, closeBtn);

    const bar = el('div', 'sload-bar');
    const targets = el('div', 'sload-targets');
    targets.append(el('span', 'sload-tlabel', '目标负载'));
    const tBtns = [50, 60, 70, 80].map(t => {
      const b = el('button', 'sload-tbtn', t + '%');
      b.type = 'button'; b.dataset.target = String(t);
      b.setAttribute('aria-pressed', t === target ? 'true' : 'false');
      b.addEventListener('click', () => { if (target === t) return; target = t; syncButtons(); refresh(true); });
      targets.append(b);
      return b;
    });
    const actions = el('div', 'sload-actions');
    const pauseBtn = el('button', 'sload-btn sload-pause', '暂停');
    pauseBtn.type = 'button';
    pauseBtn.addEventListener('click', () => {
      paused = !paused;
      pauseBtn.textContent = paused ? '继续' : '暂停';
      pauseBtn.classList.toggle('is-paused', paused);
      if (!paused) { for (const id of order) lastSent.set(id, 0); refresh(true); }
      syncSummary();
    });
    const refreshBtn = el('button', 'sload-btn sload-refresh', '立即刷新');
    refreshBtn.type = 'button';
    refreshBtn.addEventListener('click', () => refresh(true));
    const manageBtn = el('button', 'sload-btn sload-manage', '管理服务器');
    manageBtn.type = 'button';
    manageBtn.title = '到设置里添加或移除 SSH 服务器';
    manageBtn.addEventListener('click', () => { close(); onOpenServers(); });
    actions.append(pauseBtn, refreshBtn, manageBtn);
    bar.append(targets, actions);

    const summary = el('div', 'sload-summary');
    summary.setAttribute('role', 'status');
    summary.setAttribute('aria-live', 'polite');
    const grid = el('div', 'sload-grid');
    const note = el('p', 'sload-note',
      '读数口径：CPU 为两次采样间隔的整机占用；有显卡时一卡一个槽位，无显卡按 CPU 训练槽位展示整机占用；需求负载取显卡平均利用率（有训练占用时取较高者）或 CPU 占用；蓝色「目标承载」线即你选的目标水位。本机每 1.5 秒、远端每 2.5 秒各自独立采样，画面用弹簧插值在两次真实读数间连续过渡，曲线沿时间轴滚动、流线光点速度与槽位负载同步；只在打开本页时探测，SSH 只跑只读命令。');

    inner.append(head, bar, summary, grid, note);
    root.replaceChildren(inner);
    els = { summary, grid, tBtns, pauseBtn, refreshBtn, note, inner };
  }

  function syncButtons() {
    for (const b of els.tBtns) {
      const on = Number(b.dataset.target) === target;
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', on ? 'true' : 'false');
    }
  }

  function syncSummary() {
    if (!els || !data) return;
    const m = data.machines, online = m.filter(x => x.ok).length, hot = m.filter(x => x.ok && (x.demand ?? 0) >= x.target).length;
    const parts = [`共 ${m.length} 台机器`, `${online} 台在线`];
    if (hot) parts.push(`${hot} 台负载高于目标`);
    if (m.length - online > 0) parts.push(`${m.length - online} 台连不上`);
    parts.push(paused ? '已暂停自动刷新' : `本机每 ${LOCAL_POLL_MS / 1000} 秒、服务器每 ${SSH_POLL_MS / 1000} 秒采样`);
    els.summary.textContent = parts.join(' · ');
  }

  // 只更新本次变化的卡片；对已在正确位置的节点绝不做 detach/reappend。
  function paint(changedIds) {
    if (!els || !data) return;
    syncButtons();
    syncSummary();
    const live = new Set(data.machines.map(c => c.id));
    for (const id of [...cards.keys()]) {
      if (!live.has(id)) { cards.get(id).active = false; cards.delete(id); }
    }
    let newIdx = 0;
    for (const c of data.machines) {
      if (!changedIds || changedIds.includes(c.id)) {
        let v = cards.get(c.id), created = false;
        if (!v) {
          v = makeCard('sl-grad-' + (++gradSeq));
          cards.set(c.id, v);
          created = true;
        }
        updateCard(v, c);
        if (created && !v.entered) {
          v.entered = true;
          const delay = MotionSafeMs('stagger') * Math.min(8, newIdx);
          motionRun(v.box, [
            { opacity: 0, transform: 'translateY(18px) scale(.985)' },
            { opacity: 1, transform: 'translateY(0px) scale(1)' },
          ], { duration: 'slow', easing: 'out', delay });
          newIdx++;
        }
      }
    }
    const boxes = data.machines.map(c => cards.get(c.id)?.box).filter(Boolean);
    for (const node of [...els.grid.children]) if (!live.has(node.dataset.id)) node.remove();
    boxes.forEach((node, i) => { if (els.grid.children[i] !== node) els.grid.insertBefore(node, els.grid.children[i] || null); });
    els.summary.hidden = data.machines.length === 0 && order.length === 0;
    if (focusId) {
      const targetCard = els.grid.querySelector(`[data-id="${CSS.escape(focusId)}"]`);
      if (targetCard) {
        for (const b of els.grid.children) b.classList.toggle('is-focus', b === targetCard);
        targetCard.scrollIntoView({ block: 'nearest', behavior: isCalm() ? 'instant' : 'smooth' });
        focusId = '';
      }
    }
  }

  // 合并单台（或少量）机器的响应：按请求序号只采纳比已应用的更新的数据，慢响应晚回来也不会覆盖新读数。
  function mergeResponse(next, seq, reqTarget) {
    if (!openState || reqTarget !== target || !next) return [];
    if (Array.isArray(next.machineIds)) {
      const ids = next.machineIds;
      for (const id of [...order]) {
        if (!ids.includes(id)) {
          order.splice(order.indexOf(id), 1);
          allCards.delete(id); cards.delete(id); appliedSeq.delete(id); lastSent.delete(id);
        }
      }
      order.splice(0, order.length, ...ids);
    }
    const changed = [];
    for (const m of next.machines || []) {
      if (seq < (appliedSeq.get(m.id) || 0)) continue;
      appliedSeq.set(m.id, seq);
      if (!order.includes(m.id)) order.push(m.id);
      allCards.set(m.id, m);
      changed.push(m.id);
    }
    data = { target, at: next.at, machines: order.map(id => allCards.get(id)).filter(Boolean) };
    paint(changed);
    return changed;
  }

  // 立即刷新 / 切目标 / 开页：每台机器各发各的请求，谁先返回谁先画，一台卡住的机器不再卡住整页或目标线。
  function refresh(force = true) {
    if (!openState) return Promise.resolve();
    if (force && cards.size) {
      for (const v of cards.values()) {
        if (v.lastCard && v.lastCard.target !== target) { v.lastCard = { ...v.lastCard, target }; updateCard(v, v.lastCard); }
      }
    }
    const jobs = [];
    for (const id of order) jobs.push(pollOne(id, force));
    // 尚未拿到机器清单时先只读清单（ids: [] 不触发远端探测），拿到后把还没在跑的机器补齐
    const needDiscover = order.length === 0;
    const reqTarget = target, seq = ++reqSeq;
    const discover = needDiscover
      ? Promise.resolve(api.serverLoad(reqTarget, []))
        .then(next => { mergeResponse(next, seq, reqTarget); for (const id of order) if (!pendingIds.has(id)) jobs.push(pollOne(id, force)); })
        .catch(() => {})
      : Promise.resolve();
    return Promise.allSettled([discover, ...jobs]);
  }

  function pollOne(id, force = false) {
    if (!openState || pendingIds.has(id) || (!force && (paused || document.hidden))) return Promise.resolve();
    pendingIds.add(id);
    lastSent.set(id, Date.now());
    const reqTarget = target, seq = ++reqSeq;
    return Promise.resolve(api.serverLoad(reqTarget, [id]))
      .then(next => mergeResponse(next, seq, reqTarget))
      .catch(() => { /* 下一轮自动重试，保留当前画面 */ })
      .finally(() => { pendingIds.delete(id); });
  }

  function onPollTick() {
    if (!openState || paused || document.hidden) return;
    const now = Date.now();
    for (const id of order) {
      const isLocal = id === LOCAL_ID || allCards.get(id)?.kind === 'local';
      const gap = isLocal ? LOCAL_POLL_MS : SSH_POLL_MS;
      if (!pendingIds.has(id) && now - (lastSent.get(id) || 0) >= gap) pollOne(id);
    }
  }

  function onVisibility() {
    if (!openState) return;
    if (document.hidden) {
      if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
      for (const v of cards.values()) v.lastFrameAt = 0;
    } else {
      ensureLoop();
      if (!paused) { for (const id of order) lastSent.set(id, 0); onPollTick(); }
    }
  }

  function onKey(e) {
    if (e.key === 'Escape' && openState) { e.stopPropagation(); close(); }
  }

  const isOpen = () => openState;
  function open(machineId = '') {
    if (machineId) focusId = machineId;
    if (openState) return Promise.resolve();
    if (!root) return Promise.resolve();
    openState = true;
    paused = false;
    if (!els) buildShell();
    els.pauseBtn.textContent = '暂停';
    els.pauseBtn.classList.remove('is-paused');
    root.hidden = false;
    void root.offsetWidth;
    root.classList.add('open');
    document.addEventListener('keydown', onKey, true);
    document.addEventListener('visibilitychange', onVisibility);
    onToggle();
    pollOne(LOCAL_ID, true);   // 本机探测快，先让它不等任何远端机器就把第一张卡画出来
    const done = refresh(true);
    timer = setInterval(onPollTick, TICK_POLL_MS);
    ensureLoop();
    return done;
  }

  function close() {
    if (!openState) return;
    openState = false;
    clearInterval(timer);
    timer = null;
    if (rafId) { cancelAnimationFrame(rafId); rafId = null; }
    for (const v of cards.values()) v.active = false;
    pendingIds.clear();
    document.removeEventListener('keydown', onKey, true);
    document.removeEventListener('visibilitychange', onVisibility);
    root.classList.remove('open');
    root.hidden = true;
    onToggle();
  }

  function mount(options) {
    ({ api, root, onToggle = () => {}, onOpenServers = () => {} } = options);
    openState = false;
    buildShell();
    root.hidden = true;
    return { open, close, isOpen, refresh };
  }

  const out = {
    mount, open, close, isOpen, refresh, stepLine, easeOutCubic, lerpSeries, mixHex,
    springTick, flowSpeed, cubicAt, smoothLineD, windowDemandSeries,
    animating: () => rafId !== null,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.ServerLoadPage = out;
})();

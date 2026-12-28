'use strict';
// 「负载」页（顶栏「负载」按钮打开）：以自动伸缩监控卡为蓝本，画每台机器此刻真实的 CPU、显卡槽位、负载均值、内存和负载变化事件。
// 数据全部来自主进程 server-load.js 的 servers:load（只读采集）；不编造扩缩容，只记录观测到的越目标、回落、满载、断连和恢复。
// 流畅动效：每台机器按各自节奏采样（本机 1.5s、远端 2.5s，慢机器不拖住本机），读数、柱高、目标线、刻度与阶梯曲线由
// requestAnimationFrame 做 easeOutCubic 补间，只在有数值在变化时跑帧，稳定下来立即停帧；系统「减少动态效果」时直接到位。
// 页面关闭、暂停或切到后台就停止采样；关闭同时取消 rAF，不让动画或请求在后台空跑。
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const STRIP_TICKS = 36;
  const DRAW_SLOTS = 8;
  const LOCAL_ID = 'local-load';
  const LOCAL_POLL_MS = 1500;
  const SSH_POLL_MS = 2500;
  const TICK_POLL_MS = 400;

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

  // 曲线数组补间：长度变了先把旧数组按位置重采样到新长度，再逐点插值，新增采样点不会跳一下。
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

  function hexRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function mixHex(a, b, t) {
    const x = hexRgb(a), y = hexRgb(b), k = clamp(t, 0, 1);
    const c = i => Math.round(lerpNumber(x[i], y[i], k));
    return `rgb(${c(0)}, ${c(1)}, ${c(2)})`;
  }

  // 阶梯线（水平后垂直，像蓝本里 Capacity 的阶梯）：vals 0..100 映射到 [top, bottom]
  function stepLine(vals, width, top, bottom) {
    if (!vals.length) return '';
    const y = v => bottom - (clamp(v, 0, 100) / 100) * (bottom - top);
    if (vals.length === 1) return `M0 ${y(vals[0]).toFixed(1)} H${width}`;
    const dx = width / (vals.length - 1);
    let d = `M0 ${y(vals[0]).toFixed(1)}`;
    for (let i = 1; i < vals.length; i++) d += ` H${(i * dx).toFixed(1)} V${y(vals[i]).toFixed(1)}`;
    return d;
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
    ingress.append(
      svg('circle', { cx: 28, cy: 56, r: 10, class: 'node-ring' }),
      svg('line', { x1: 38, y1: 56, x2: 47, y2: 56, class: 'node-link' }),
      svg('circle', { cx: 63, cy: 56, r: 14, class: 'node-core' }),
      svg('path', { d: 'M64 48l-7 9h6l-2 7 8-9h-6z', class: 'node-bolt' }),
    );
    const loadVal = svg('text', { x: 42, y: 94, 'text-anchor': 'middle', class: 'sl-svg-loadval' });
    const loadCap = svg('text', { x: 42, y: 106, 'text-anchor': 'middle', class: 'sl-svg-loadcap' }, '负载均值');
    const targetLine = svg('line', { x1: 68, y1: 84, x2: 412, y2: 84, class: 'sl-target-line' });
    const targetMark = svg('path', { d: '', class: 'sl-target-mark' });
    const slotLayer = svg('g'), flowLayer = svg('g');
    diagram.append(ingress, flowLayer, targetLine, targetMark, slotLayer, loadVal, loadCap);

    // 图例 + Demand/Capacity 阶梯面积图
    const legendRow = el('div', 'sl-legend-row');
    const legend = el('div', 'sl-legend');
    const lgD = el('span', 'sl-lg-d'), lgC = el('span', 'sl-lg-c');
    const lgDText = document.createTextNode('需求负载');
    lgD.append(el('i'), lgDText);
    lgC.append(el('i'), document.createTextNode('目标承载'));
    legend.append(lgD, lgC);
    const winLabel = el('span', 'sl-window', '实时');
    legendRow.append(legend, winLabel);

    const chart = svg('svg', { viewBox: '0 0 380 64', class: 'sl-chart', preserveAspectRatio: 'none', 'aria-hidden': 'true' });
    const defs = svg('defs'), grad = svg('linearGradient', { id: gradId, x1: 0, y1: 0, x2: 0, y2: 1 });
    grad.append(svg('stop', { offset: '0%', class: 'g0' }), svg('stop', { offset: '100%', class: 'g1' }));
    defs.append(grad);
    const gridBase = svg('line', { x1: 0, y1: 59, x2: 380, y2: 59, class: 'sl-chart-base' });
    const capPath = svg('path', { class: 'sl-cap-line' });
    const areaPath = svg('path', { fill: `url(#${gradId})`, class: 'sl-demand-area' });
    const demandPath = svg('path', { class: 'sl-demand-line' });
    chart.append(defs, gridBase, areaPath, capPath, demandPath);

    // 四格指标：有显卡时第一格突出 GPU 平均负载，其余为 显存 / CPU / 目标；无显卡时为 CPU / 内存 / 负载 / 目标。
    const metrics = el('div', 'sl-metrics');
    const mCell = label => { const w = el('div', 'sl-metric'), s = el('span', '', label), v = el('strong'); w.append(s, v); metrics.append(w); return { w, s, v }; };
    const mA = mCell('GPU 负载'), mB = mCell('显存'), mC = mCell('CPU'), mTarget = mCell('目标');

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
    const projRows = Array.from({ length: 4 }, () => {
      const row = el('div', 'sl-proj');
      const tag = el('span', 'sl-proj-tag');
      const name = el('span', 'sl-proj-name');
      const val = el('span', 'sl-proj-val');
      row.append(tag, name, val);
      projsList.append(row);
      return { row, tag, name, val };
    });
    projsList.hidden = true; projsFoot.hidden = true;
    const foot = el('div', 'sl-foot');

    box.append(top, countRow, stripWrap, diagram, legendRow, chart, metrics, err, projs, events, foot);
    return { box, name, badge, unit, healthCells, count, chip, maxText, podRect, podBar, podGlow, podDot,
      cursor, ticks, flowLayer, slotLayer, targetLine, targetMark, loadVal, slotsCache: null, slotRefs: [],
      areaPath, demandPath, capPath, mA, mB, mC, mTarget, err, projs, projsMeta, projsList, projRows, projsFoot, events, foot, winLabel, lgDText, isGpu: false,
      cur: null, from: null, to: null, startAt: 0, dur: 0, active: false, lastCard: null, evSig: '' };
  }

  const POD_BOTTOM = 114, POD_MAX_H = 50, POD_TOP = POD_BOTTOM - POD_MAX_H;

  // 数值补间状态：全部来自真实采样值，只在相邻两次真实读数之间做平滑插值，不虚构负载走向。
  function targetNumbers(c, drawSlots) {
    const hist = c.history || [];
    const cpu = c.cpu, mem = c.vramPct ?? c.memPct, load = c.load1;
    const gpu = c.hasGpu ? (c.avgGpu ?? c.demand) : null;
    return {
      count: c.activeCount ?? 0, gpu: gpu ?? 0, gpuOn: gpu != null,
      cpu: cpu ?? 0, cpuOn: cpu != null,
      mem: mem ?? 0, memOn: mem != null,
      load: load ?? 0, loadOn: load != null,
      target: c.target,
      demand: clamp(c.demand ?? 0, 0, 100),
      slots: drawSlots.map(s => clamp(s.util ?? 0, 0, 100)),
      slotOn: drawSlots.map(s => s.util != null),
      demandVals: hist.length ? hist.map(p => p.demand) : (c.demand != null ? [c.demand] : []),
      capVals: hist.length ? hist.map(p => p.capacity) : (c.ok ? [c.target] : []),
    };
  }

  function lerpNumbers(a, b, t) {
    if (t >= 1) return { ...b, slots: b.slots.slice(), slotOn: b.slotOn.slice(), demandVals: b.demandVals.slice(), capVals: b.capVals.slice() };
    const out = {};
    for (const k of ['count', 'gpu', 'cpu', 'load', 'target', 'demand']) out[k] = lerpNumber(a[k], b[k], t);
    out.gpuOn = b.gpuOn; out.cpuOn = b.cpuOn; out.memOn = b.memOn; out.loadOn = b.loadOn; out.slotOn = b.slotOn;
    out.mem = a.memOn ? lerpNumber(a.mem, b.mem, t) : b.mem;
    out.slots = lerpSeries(a.slots, b.slots, t);
    out.demandVals = lerpSeries(a.demandVals, b.demandVals, t);
    out.capVals = lerpSeries(a.capVals, b.capVals, t);
    return out;
  }

  function writeText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function writeAttr(node, name, val) { if (node.getAttribute(name) !== val) node.setAttribute(name, val); }

  function applyNumbers(v, s) {
    const c = v.lastCard;
    if (!c) return;
    const podBottom = POD_BOTTOM, podMaxH = POD_MAX_H;

    writeText(v.count, c.slots.length || c.ok ? String(Math.round(s.count)) : '—');
    const targetY = podBottom - (clamp(s.target, 0, 100) / 100) * podMaxH;
    const ty = targetY.toFixed(1);
    writeAttr(v.targetLine, 'y1', ty);
    writeAttr(v.targetLine, 'y2', ty);
    writeAttr(v.targetMark, 'd', `M54 ${ty}l6 -5 6 5 -6 5z`);
    writeText(v.loadVal, s.loadOn ? s.load.toFixed(2) : '—');

    // 36 格按小数连续着色，游标连续移动，不再一格一格跳
    const litColor = !c.ok ? '#6e4842' : s.demand >= 92 ? '#e06648' : s.demand >= s.target ? '#d9993b' : '#2faf7c';
    for (let i = 0; i < STRIP_TICKS; i++) {
      const frac = clamp((s.demand / 100) * STRIP_TICKS - i, 0, 1);
      v.ticks[i].style.backgroundColor = mixHex('#2c2f36', litColor, frac);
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
      const warm = clamp((u - (s.target - 6)) / 12, 0, 1);
      r.fill.style.fill = !c.ok ? '#555861' : mixHex('#848994', '#d49643', warm);
      writeText(r.label, s.slotOn[i] ? Math.round(u) + '%' : '--');
      r.label.setAttribute('fill', c.ok && u >= s.target ? '#e5a54b' : '#9ea3ad');
      // 流速跟真实负载走：越忙流得越快（只改 duration，不重挂 class，避免动画从头重启）
      const dur = (2.1 - (u / 100) * 1.45).toFixed(2) + 's';
      if (r.flow.style.animationDuration !== dur) r.flow.style.animationDuration = dur;
    }

    const dArea = stepLine(s.demandVals, 380, 8, 58);
    writeAttr(v.areaPath, 'd', s.demandVals.length >= 2 && dArea ? dArea + ' L380 58 L0 58 Z' : '');
    writeAttr(v.demandPath, 'd', dArea);
    writeAttr(v.capPath, 'd', stepLine(s.capVals, 380, 8, 58));

    if (v.isGpu) {
      writeText(v.mA.v, s.gpuOn ? Math.round(s.gpu) + '%' : '--');
      v.mA.v.className = !s.gpuOn ? '' : s.gpu >= 92 ? 'max' : s.gpu >= s.target ? 'hot' : 'ok';
      v.mA.w.classList.toggle('is-hot', Boolean(s.gpuOn && s.gpu >= s.target));
      writeText(v.mC.v, s.cpuOn ? Math.round(s.cpu) + '%' : '--');
      v.mC.v.className = s.cpuOn && s.cpu >= s.target ? 'hot' : 'ok';
    } else {
      writeText(v.mA.v, s.cpuOn ? Math.round(s.cpu) + '%' : '--');
      v.mA.v.className = s.cpuOn && s.cpu >= s.target ? 'hot' : 'ok';
      writeText(v.mC.v, s.loadOn ? s.load.toFixed(2) : '--');
    }
    writeText(v.mB.v, s.memOn ? Math.round(s.mem) + '%' : '--');
    writeText(v.mTarget.v, Math.round(s.target) + '%');
  }

  // 补间循环：只跑有变化的卡片，全部到位即停止；页面关闭或隐藏时取消 rAF。
  let rafId = null;
  const isCalm = () => Boolean(window.Motion?.calm?.() || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches));
  const tweenMs = () => (window.Motion?.ms ? window.Motion.ms('base', 1.7) : 480);

  function stepFrame(now) {
    rafId = null;
    if (!openState) return;
    if (document.hidden) return;   // 回前台时 visibilitychange 会重新拉起或直接对齐
    let any = false;
    for (const v of cards.values()) {
      if (!v.active || !v.cur || !v.to) continue;
      const rawT = v.dur <= 0 ? 1 : (now - v.startAt) / v.dur;
      const t = easeOutCubic(rawT);
      v.cur = lerpNumbers(v.from, v.to, rawT >= 1 ? 1 : t);
      applyNumbers(v, v.cur);
      if (rawT >= 1) { v.active = false; v.from = null; }
      else any = true;
    }
    if (any) rafId = requestAnimationFrame(stepFrame);
  }

  function ensureLoop() {
    if (!rafId && openState && !document.hidden) rafId = requestAnimationFrame(stepFrame);
  }

  function sameArray(a, b) { return a.length === b.length && a.every((x, i) => Math.abs(x - b[i]) < 0.05); }
  function numbersSame(a, b) {
    return a && b
      && ['count', 'gpu', 'cpu', 'mem', 'load', 'target', 'demand'].every(k => Math.abs(a[k] - b[k]) < 0.05)
      && a.gpuOn === b.gpuOn && a.cpuOn === b.cpuOn && a.memOn === b.memOn && a.loadOn === b.loadOn
      && sameArray(a.slots, b.slots) && sameArray(a.demandVals, b.demandVals) && sameArray(a.capVals, b.capVals);
  }

  function startNumbersTween(v, to) {
    if (!v.cur || isCalm() || numbersSame(v.cur, to) && !v.active) {
      v.cur = lerpNumbers(to, to, 1);
      v.from = null; v.active = false;
      applyNumbers(v, v.cur);
      return;
    }
    // 已经在补间中的读数接着当前屏幕值平滑转向新目标，不会倒退或跳变
    v.from = v.cur;
    v.to = to;
    v.startAt = performance.now();
    v.dur = tweenMs();
    v.active = true;
    ensureLoop();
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
    v.box.classList.toggle('is-offline', !c.ok);

    v.loadVal.title = c.load1 != null ? `1/5/15 分钟平均负载：${c.load1.toFixed(2)} / ${c.load5?.toFixed(2)} / ${c.load15?.toFixed(2)}（${c.cores || '?'} 核）` : '';

    // 槽位数量变了才重建流线与槽壳（不碰卡片外壳与曲线元素）；数量没变原地更新
    const drawSlots = c.slots.slice(0, DRAW_SLOTS);
    const sig = drawSlots.map(s => s.kind + s.id).join(',') + ':' + drawSlots.length;
    if (v.slotsCache !== sig) {
      v.slotsCache = sig;
      v.flowLayer.replaceChildren();
      v.slotLayer.replaceChildren();
      const n = drawSlots.length, gap = n > 1 ? Math.min(42, 272 / (n - 1)) : 0;
      const cxOf = i => 248 - ((n - 1) * gap) / 2 + i * gap;
      const w = Math.min(22, (n > 1 ? gap : 120) * 0.5);
      v.slotRefs = drawSlots.map((s, i) => {
        const cx = cxOf(i);
        const flow = svg('path', {
          d: `M77 56 C${(77 + (cx - 77) * 0.42).toFixed(1)} 48, ${(77 + (cx - 77) * 0.72).toFixed(1)} ${POD_TOP - 26}, ${cx.toFixed(1)} ${POD_TOP - 6}`,
          class: 'sl-flow', fill: 'none',
        });
        v.flowLayer.append(flow);
        const g = svg('g', { class: 'sl-slot' });
        const cap = svg('path', { d: `M${cx - 4} ${POD_TOP - 3}l4 -3 4 3`, class: 'sl-slot-cap' });
        const shell = svg('rect', { x: cx - w / 2, y: POD_TOP, width: w, height: POD_MAX_H, rx: 2.5, class: 'sl-slot-shell' });
        const fill = svg('rect', { x: cx - w / 2 + 3, width: w - 6, height: 0, y: POD_BOTTOM - 4, class: 'sl-slot-fill' });
        const vents = svg('path', { d: `${POD_TOP + 13} ${POD_TOP + 25} ${POD_TOP + 37}`.split(' ').map(y => `M${cx - w / 2 + 2} ${y}h${w - 4}`).join(''), class: 'sl-slot-vent' });
        const label = svg('text', { x: cx, y: POD_BOTTOM + 15, 'text-anchor': 'middle', class: 'sl-slot-label' });
        const code = svg('text', { x: cx, y: POD_BOTTOM + 30, 'text-anchor': 'middle', class: 'sl-slot-code' });
        const tEl = svg('title');
        g.prepend(tEl);
        g.append(cap, shell, fill, vents, label, code);
        v.slotLayer.append(g);
        return { g, flow, fill, label, code, tEl };
      });
    }
    v.slotRefs.forEach((r, i) => {
      const s = drawSlots[i];
      if (!s) return;
      const u = s.util == null ? 0 : clamp(s.util, 0, 100);
      writeText(r.code, s.label || '');
      r.g.setAttribute('opacity', c.ok ? '1' : '0.4');
      const cls = 'sl-slot' + (s.active ? ' active' : '');
      if (r.g.getAttribute('class') !== cls) r.g.setAttribute('class', cls);
      const flowCls = 'sl-flow' + (c.ok && (s.active || u >= 8) ? ' live' : ' idle');
      if (r.flow.getAttribute('class') !== flowCls) r.flow.setAttribute('class', flowCls);
      r.flow.setAttribute('stroke', c.ok && (s.active || u >= 8) ? '#c9cdd6' : '#525660');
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

    // 事件行按 id 复用 DOM，ago 原地刷新，不整列重挂
    const evSig = c.events.map(e => e.id).join(',') || 'none';
    if (v.evSig !== evSig) {
      v.evSig = evSig;
      v.events.replaceChildren(...(c.events.length ? c.events.map(ev => {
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
      }) : [el('p', 'sl-ev-empty', c.ok ? '正在连续采样，有越线或回落会记在这里。' : '等待连接…')]));
    } else {
      for (const row of v.events.querySelectorAll('.sl-ev')) {
        const ev = c.events.find(e => e.id === row.dataset.eid);
        if (ev) {
          const timeEl = row.querySelector('.sl-ev-time');
          if (timeEl) writeText(timeEl, agoWords(ev.at));
        }
      }
    }

    // 在跑项目：来自真实 GPU compute-apps 与 ps 进程 + 本软件后台任务的归并，绝不编造项目名
    const projs = Array.isArray(c.projects) ? c.projects : [];
    const shown = projs.slice(0, 4);
    writeText(v.projsMeta, c.ok === false && projs.length ? '上次读到' : (c.projectTotal > 0 ? '共 ' + c.projectTotal + ' 个' : ''));
    v.projs.classList.toggle('is-stale', c.projectsFresh === false && projs.length > 0);
    v.projRows.forEach((r, i) => {
      const p = shown[i];
      r.row.hidden = !p;
      if (!p) return;
      r.tag.className = 'sl-proj-tag ' + p.tag;
      writeText(r.tag, p.tag === 'agent' ? '本软件' : p.tag === 'gpu' ? 'GPU' : p.tag === 'cpu' ? 'CPU' : '应用');
      writeText(r.name, p.name + (p.count > 1 ? ' ×' + p.count : ''));
      const mv = p.metric || { kind: 'state', value: '' };
      writeText(r.val, mv.kind === 'vram' ? '显存 ' + mv.value + 'G' : mv.kind === 'cpu' ? 'CPU ' + mv.value + '%' : mv.kind === 'procs' ? mv.value + ' 个进程' : mv.value);
      r.val.className = 'sl-proj-val ' + mv.kind;
      const tip = (p.tip || p.name) + (mv.kind === 'vram' ? '\n显存为该进程在 nvidia-smi 中的实际占用' : '');
      if (r.row.title !== tip) r.row.title = tip;
    });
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
    writeText(v.foot, c.ok
      ? `${c.cores ? c.cores + ' 核 · ' : ''}${c.slotsLedger.total ? '训练槽 ' + c.slotsLedger.busy + '/' + c.slotsLedger.total + ' 占用 · ' : ''}探测耗时 ${c.probeMs ?? '—'} ms`
      : '持续自动重试连接…');

    startNumbersTween(v, targetNumbers(c, drawSlots));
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
      '读数口径：CPU 为两次采样间隔的整机占用；有显卡时一卡一个槽位，无显卡按 CPU 训练槽位展示整机占用；需求负载取显卡平均利用率（有训练占用时取较高者）或 CPU 占用；蓝色「目标承载」线即你选的目标水位。本机每 1.5 秒、远端每 2.5 秒各自独立采样，画面在两次真实读数间平滑过渡；只在打开本页时探测，SSH 只跑只读命令。');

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

  // 只更新本次变化的卡片；对已在正确位置的节点绝不做 detach/reappend（重挂会重启 CSS 流线动画）。
  function paint(changedIds) {
    if (!els || !data) return;
    syncButtons();
    syncSummary();
    const live = new Set(data.machines.map(c => c.id));
    for (const id of [...cards.keys()]) {
      if (!live.has(id)) { cards.get(id).active = false; cards.delete(id); }
    }
    for (const c of data.machines) {
      if (!changedIds || changedIds.includes(c.id)) {
        let v = cards.get(c.id);
        if (!v) { v = makeCard('sl-grad-' + (++gradSeq)); cards.set(c.id, v); }
        updateCard(v, c);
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

  const out = { mount, open, close, isOpen, refresh, stepLine, easeOutCubic, lerpSeries, mixHex, animating: () => rafId !== null };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.ServerLoadPage = out;
})();

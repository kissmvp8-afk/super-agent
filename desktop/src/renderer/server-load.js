'use strict';
// 「负载」页（顶栏「负载」按钮打开）：以自动伸缩监控卡为蓝本，画每台机器此刻真实的 CPU、显卡槽位、负载均值、内存和负载变化事件。
// 数据全部来自主进程 server-load.js 的 servers:load（只读采集）；不编造扩缩容，只记录观测到的越目标、回落、满载、断连和恢复。
// 动效（只在真实读数之间过渡，不虚构负载走向）：
//   1) 数字、36 格刻度、游标和画布里的柱高用同一套指数阻尼（server-load-canvas.js damp）一直追最新读数，采样间隔里也不停；
//   2) 中间那块（入口涡轮、粒子流、点阵柱、滚动历史图）是一张 <canvas>，由这里唯一的 rAF 推着画；滚出屏幕的卡片只走数不画；
//   3) 右上角状态灯格和胶囊图标按状态换动法（data-mood），事件新到一条从上面滑进来、旧的往下让，项目行换位滑动。
// 页面关闭、切到后台就停止采样并取消 rAF；系统「减少动态效果」（Motion.calm）时画布是一张静态点阵，数值直接到位。
(function () {
  const Stage = typeof window !== 'undefined' && window.ServerLoadCanvas ? window.ServerLoadCanvas : require('./server-load-canvas');
  const { damp } = Stage;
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
  const lerpNumber = (a, b, t) => a + (b - a) * t;

  const rgbCache = new Map();
  function hexRgb(hex) {
    if (hex[0] !== '#') return hex.match(/\d+/g).map(Number);   // 过渡到一半的颜色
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

  function makeCard() {
    const box = el('article', 'sl-card');
    // 顶行：名字 + 徽标，右上 2×5 探测状态灯格
    const top = el('div', 'sl-top');
    const title = el('div', 'sl-title');
    const name = el('span', 'sl-name'), badge = el('span', 'sl-badge');
    title.append(name, badge);
    const matrix = el('div', 'sl-matrix');
    matrix.title = '最近 10 次探测结果（从左到右由旧到新）';
    const healthCells = Array.from({ length: 10 }, (_, n) => { const i = el('i'); i.style.setProperty('--c', n % 5); i.style.setProperty('--r', Math.floor(n / 5)); matrix.append(i); return i; });
    top.append(title, matrix);

    // 大数字行：在忙槽位数 + 状态小签，右边 max N + 状态胶囊图标
    const countRow = el('div', 'sl-count-row');
    const countMain = el('div', 'sl-count-main');
    const count = el('strong', 'sl-count', '—'), unit = el('span', 'sl-count-unit', '槽位在忙'), chip = el('span', 'sl-state-chip');
    countMain.append(count, unit, chip);
    const maxWrap = el('div', 'sl-max-wrap'), maxText = el('span', 'sl-max');
    const podSvg = svg('svg', { viewBox: '0 0 30 34', class: 'sl-pod-ico', 'aria-hidden': 'true' });
    podSvg.append(svg('rect', { x: 7, y: 7, width: 15, height: 23, rx: 4.5, class: 'shell' }));
    for (const [i, y] of [24, 19, 14].entries()) podSvg.append(svg('path', { d: `M11 ${y}h7`, class: 'bar', style: '--i:' + i }));
    podSvg.append(svg('circle', { cx: 22, cy: 7, r: 7, class: 'glow' }), svg('circle', { cx: 22, cy: 7, r: 4, class: 'dot' }));
    maxWrap.append(maxText, podSvg);
    countRow.append(countMain, maxWrap);

    // 负载槽位条（36 格）+ 当前位置小三角游标
    const stripWrap = el('div', 'sl-strip-wrap');
    const cursor = el('i', 'sl-cursor');
    const strip = el('div', 'sl-strip');
    const ticks = Array.from({ length: STRIP_TICKS }, () => { const i = el('i', 'tk'); strip.append(i); return i; });
    stripWrap.append(cursor, strip);

    // 中间一整块画布：入口涡轮、粒子流、点阵柱、历史图；百分比、编号、图例是叠在上面的真文字
    const stageBox = el('div', 'sl-stage');
    const canvas = el('canvas', 'sl-canvas');
    canvas.setAttribute('role', 'img');
    const loadBox = el('div', 'sl-loadbox'), loadVal = el('strong', 'sl-loadval', '—');
    loadBox.append(loadVal, el('span', '', '负载均值'));
    const slotLayer = el('div', 'sl-slots');
    stageBox.style.setProperty('--pod-foot', Stage.POD_BOTTOM + 'px');
    stageBox.append(canvas, loadBox, slotLayer);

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

    stageBox.append(legendRow);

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

    box.append(top, countRow, stripWrap, stageBox, metrics, err, projs, events, foot);
    return {
      box, name, badge, unit, matrix, healthCells, count, chip, maxText, podSvg,
      cursor, ticks, tickFracs: new Array(STRIP_TICKS).fill(-1), stageBox, canvas, scene: Stage.create(canvas), slotLayer, loadBox, loadVal,
      slotRefs: new Map(), mA, mB, mC, mTarget, err, projs, projsMeta, projsList, projsFoot, events, foot, winLabel, lgDText, isGpu: false,
      targets: null, cur: null, lastFrameAt: 0, seen: true, mood: '',
      evSig: '', projPool: new Map(), activeProjRows: [], entered: false,
    };
  }

  // 数值目标：全部来自真实采样值，画面只在相邻两次真实读数之间过渡。
  const NUMS = ['count', 'gpu', 'cpu', 'mem', 'load', 'target', 'demand'];
  function targetNumbers(c, v) {
    const hist = c.history || [], mem = c.vramPct ?? c.memPct, gpu = c.hasGpu ? (c.avgGpu ?? c.demand) : null;
    const demand = c.demand ?? (hist.length ? hist[hist.length - 1].demand : v.cur?.demand ?? 0);
    return {
      count: c.activeCount ?? 0, gpu: gpu ?? 0, gpuOn: gpu != null, cpu: c.cpu ?? 0, cpuOn: c.cpu != null,
      mem: mem ?? 0, memOn: mem != null, load: c.load1 ?? 0, loadOn: c.load1 != null, target: c.target, demand: clamp(demand, 0, 100),
    };
  }

  function currentNumbers(v) {
    const t = v.targets;
    return { ...v.cur, gpuOn: t.gpuOn, cpuOn: t.cpuOn, memOn: t.memOn, loadOn: t.loadOn };
  }

  function writeText(node, text) { if (node.textContent !== text) node.textContent = text; }
  function writeAttr(node, name, val) { if (node.getAttribute(name) !== val) node.setAttribute(name, val); }
  function motionRun(elm, frames, opts) {
    if (!elm || typeof elm.animate !== 'function' || isCalm()) return null;
    if (window.Motion?.animate) return window.Motion.animate(elm, frames, opts);
    const dur = { draw: 900, slow: 400, base: 280, fast: 180 }[opts?.duration] || 280;
    try { return elm.animate(frames, { ...opts, duration: dur, easing: opts?.easing === 'out' ? 'cubic-bezier(.33, 1, .68, 1)' : opts?.easing || 'ease-out' }); } catch { return null; }
  }

  function applyNumbers(v, s) {
    const c = v.lastCard;
    if (!c || !s) return;
    writeText(v.count, c.slots.length || c.ok ? String(Math.round(s.count)) : '—');
    writeText(v.loadVal, s.loadOn ? s.load.toFixed(2) : '—');

    // 36 格按小数连续着色，游标连续移动；换档时整条颜色一起过渡过去，每格只在自己变了时才写 DOM
    const goal = !c.ok ? '#6e4842' : s.demand >= 92 ? '#e06648' : s.demand >= s.target ? '#d9993b' : '#2faf7c';
    if (v.lit !== goal) { v.litFrom = isCalm() || !v.lit ? goal : v.litNow; v.lit = goal; v.litAt = performance.now(); }
    const passed = v.litFrom === v.lit ? 1 : clamp((performance.now() - v.litAt) / MotionSafeMs('slow'), 0, 1);
    const litColor = passed >= 1 ? v.lit : mixHex(v.litFrom, v.lit, 1 - (1 - passed) ** 3);
    if (v.litNow !== litColor) { v.litNow = litColor; v.tickFracs.fill(-1); }
    for (let i = 0; i < STRIP_TICKS; i++) {
      const frac = clamp((s.demand / 100) * STRIP_TICKS - i, 0, 1);
      if (Math.abs(frac - v.tickFracs[i]) >= 0.008 || (frac !== v.tickFracs[i] && (frac === 0 || frac === 1))) {
        v.tickFracs[i] = frac;
        v.ticks[i].style.backgroundColor = frac <= 0 ? '#2c2f36' : mixHex('#2c2f36', litColor, frac);
      }
    }
    const at = `translateX(${clamp(s.demand, 0.4, 99.6).toFixed(2)}%)`;   // 游标那一层和格子一样宽，按百分比平移，不引起重新排版
    if (v.cursorAt !== at) v.cursor.style.transform = v.cursorAt = at;
    v.cursor.hidden = !c.ok && s.demand <= 0 && c.demand == null;

    for (const slot of v.scene.slots) {
      const r = v.slotRefs.get(slot.id);
      if (!r) continue;
      writeText(r.label, slot.known ? Math.round(slot.u) + '%' : '--');
      r.label.classList.toggle('hot', c.ok && slot.u >= s.target);
      const x = slot.x.toFixed(1);
      if (r.x !== x) { r.x = x; r.box.style.transform = `translateX(${x}px)`; }
    }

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

  // 唯一的画面循环：打开页面期间一直跑，关闭或切后台即取消 rAF。
  let rafId = null;
  const isCalm = () => Boolean(window.Motion?.calm?.() || (typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches));

  function fit(v) {
    v.dpr = window.devicePixelRatio || 1;
    v.scene.resize(v.stageBox.clientWidth || 380, v.dpr);
  }
  // 宽度变了重量一次画布；滚出屏幕的卡片不画
  const sizes = typeof ResizeObserver === 'function' ? new ResizeObserver(list => { for (const e of list) { const v = viewOf(e.target); if (v) { fit(v); if (v.targets && (isCalm() || !rafId)) v.scene.draw(Date.now()); } } }) : null;
  const sights = typeof IntersectionObserver === 'function' ? new IntersectionObserver(list => { for (const e of list) { const v = viewOf(e.target); if (v) v.seen = e.isIntersecting; } }, { rootMargin: '80px' }) : null;
  const viewOf = node => { for (const v of cards.values()) if (v.stageBox === node) return v; return null; };
  function dropCard(id) {
    const v = cards.get(id);
    if (!v) return;
    sizes?.unobserve(v.stageBox); sights?.unobserve(v.stageBox);
    cards.delete(id);
  }

  function stepFrame(nowPerf) {
    rafId = null;
    if (!openState || document.hidden) return;
    if (isCalm()) { for (const v of cards.values()) if (v.targets) drawStill(v); return; }
    const now = Date.now();
    for (const v of cards.values()) {
      if (!v.targets) continue;
      const dt = v.lastFrameAt ? clamp((nowPerf - v.lastFrameAt) / 1000, 0, 0.1) : 1 / 60;
      v.lastFrameAt = nowPerf;
      for (const k of NUMS) v.cur[k] = damp(v.cur[k], v.targets[k], dt, k === 'target' ? 7 : 5);
      v.scene.step(dt, now, v.cur);
      if (!v.seen) continue;
      if (v.dpr !== window.devicePixelRatio) fit(v);
      applyNumbers(v, currentNumbers(v));
      v.scene.draw(now);
    }
    rafId = requestAnimationFrame(stepFrame);
  }

  // 减少动态效果：数值直接到位，画布画一张静态点阵
  function drawStill(v) {
    for (const k of NUMS) v.cur[k] = v.targets[k];
    v.scene.settle(v.cur);
    applyNumbers(v, currentNumbers(v));
    v.scene.draw(Date.now());
  }

  function ensureLoop() {
    if (!rafId && openState && !document.hidden) rafId = requestAnimationFrame(stepFrame);
  }

  function follow(v, to) {
    v.targets = to;
    if (!v.cur) { v.cur = {}; for (const k of NUMS) v.cur[k] = to[k]; }
    if (isCalm()) drawStill(v);
    else { applyNumbers(v, currentNumbers(v)); ensureLoop(); }
  }

  // ---- 卡片里有东西来去 ----
  const standing = box => [...box.children].filter(n => !n.classList.contains('is-leaving'));
  // 要拿走的先留一份影子原地淡掉，本身立刻离开，后面的好让上来
  function takeOut(node) { window.Motion?.leave?.(node, { duration: 'fast' }); node.remove(); }
  function inOrder(box, nodes) {
    let at = box.firstElementChild;
    for (const n of nodes) {
      while (at?.classList.contains('is-leaving')) at = at.nextElementSibling;
      if (at === n) at = n.nextElementSibling;
      else box.insertBefore(n, at);
    }
  }
  // 会改变卡片高矮的那几样；没变就只写数字，不量也不动
  const shapeOf = c => [Boolean(c.error), (c.events || []).map(e => e.id).join(), (c.projects || []).slice(0, 4).map(p => p.tag + p.name + Boolean(p.stage)).join(), (c.projectTotal || 0) > 4, c.ok].join('|');
  // 卡片长高或变矮：底边、下面几块和每一行一起滑到新位置，不跳
  function glide(v, change) {
    if (!window.Motion?.flow || isCalm() || !v.box.isConnected) { change(); return; }
    const parts = () => [v.projs, v.events, v.foot, ...standing(v.projsList), ...standing(v.events)].filter(n => !n.hidden);
    window.Motion.size(v.box, () => window.Motion.flow(parts, change, { axis: 'y' }));
  }

  function syncEvents(v, c) {
    const evs = c.events || [];
    const sig = evs.map(e => e.id).join(',') || 'none';
    const existing = new Map();
    for (const node of standing(v.events)) {
      if (node.dataset.eid && evs.some(e => e.id === node.dataset.eid)) existing.set(node.dataset.eid, node);
      else if (evs.length || node.dataset.eid) takeOut(node);
    }
    if (!evs.length) {
      if (v.evSig !== 'none') {
        const words = el('p', 'sl-ev-empty', c.ok ? '正在连续采样，有越线或回落会记在这里。' : '等待连接…');
        v.events.append(words);
        if (v.evSig) motionRun(words, [{ opacity: 0 }, { opacity: 1 }], { duration: 'base', easing: 'out' });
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
    const fresh = sig !== v.evSig && v.evSig !== '';
    const rows = evs.map(ev => existing.get(ev.id) || makeRow(ev));
    rows.forEach((row, i) => writeText(row.querySelector('.sl-ev-time'), agoWords(evs[i].at)));
    inOrder(v.events, rows);
    if (fresh) rows.filter(row => !existing.has(row.dataset.eid)).forEach((row, i) => {   // 新的一条先亮一下再退回底色；旧的几条往下让（glide）
      motionRun(row, [
        { opacity: 0, transform: 'translateY(-8px)', backgroundColor: 'rgba(229, 165, 75, .16)' },
        { opacity: 1, transform: 'none', backgroundColor: 'rgba(229, 165, 75, .16)', offset: .4 },
        { opacity: 1, transform: 'none', backgroundColor: 'rgba(229, 165, 75, 0)' },
      ], { duration: 'draw', easing: 'out', delay: MotionSafeMs('stagger') * i, fill: 'backwards' });
    });
    v.evSig = sig;
  }

  function MotionSafeMs(name) { return window.Motion?.ms ? window.Motion.ms(name) : (name === 'stagger' ? 40 : 280); }

  function updateProjects(v, c) {
    const projs = Array.isArray(c.projects) ? c.projects : [];
    const shown = projs.slice(0, 4);
    writeText(v.projsMeta, c.ok === false && projs.length ? '上次读到' : (c.projectTotal > 0 ? '共 ' + c.projectTotal + ' 个' : ''));
    v.projs.classList.toggle('is-stale', c.projectsFresh === false && projs.length > 0);

    const hadBefore = v.activeProjRows.length > 0, before = new Set(v.activeProjRows.map(item => item.key));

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
      if (item.lastStage !== undefined && item.lastStage !== stageText && stageText) {
        motionRun(item.stageRow, [
          { opacity: 0, backgroundColor: 'rgba(216, 180, 90, .2)' },
          { opacity: 1, backgroundColor: 'rgba(216, 180, 90, .2)', offset: .4 },
          { opacity: 1, backgroundColor: 'rgba(216, 180, 90, 0)' },
        ], { duration: 'draw', easing: 'out' });
      }
      item.lastStage = stageText;
      const tip = (p.tip || p.name) + (mv.kind === 'vram' ? '\n显存为该进程在 nvidia-smi 中的实际占用' : '');
      if (item.row.title !== tip) item.row.title = tip;
      item.freshKey = !before.has(key);
      nextActive.push(item);
    });

    // 不再展示的一行淡掉（池里保留复用），其余按目标顺序就位；已在正确位置的节点绝不重挂。让位由 glide 统一做
    for (const item of v.activeProjRows) if (!nextKeys.has(item.key) && item.row.parentNode === v.projsList) takeOut(item.row);
    inOrder(v.projsList, nextActive.map(item => item.row));
    v.activeProjRows = nextActive;
    if (hadBefore) for (const item of nextActive) if (item.freshKey) motionRun(item.row, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 'base', easing: 'out' });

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
    const shape = shapeOf(c);
    if (v.shape && v.shape !== shape) glide(v, () => fillCard(v, c)); else fillCard(v, c);
    v.shape = shape;
  }
  function fillCard(v, c) {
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
    if (v.chip.textContent !== chipInfo.text) {
      if (v.mood) motionRun(v.chip, [{ opacity: .2 }, { opacity: 1 }], { duration: 'base', easing: 'out' });
      v.chip.textContent = chipInfo.text;
    }
    if (v.chip.className !== 'sl-state-chip ' + chipInfo.cls) v.chip.className = 'sl-state-chip ' + chipInfo.cls;
    writeText(v.unit, c.hasGpu ? '张卡在忙' : '槽位在忙');
    writeText(v.maxText, 'max ' + (c.totalSlots || '—'));
    if (v.lgDText.nodeValue !== (c.hasGpu ? 'GPU 负载' : '需求负载')) v.lgDText.nodeValue = c.hasGpu ? 'GPU 负载' : '需求负载';

    v.box.classList.toggle('is-offline', !c.ok);
    if (v.mood !== chipInfo.cls) {   // 状态换了：灯格一列一列翻过去，之后按新状态的动法走（server-load.css data-mood）
      if (v.mood) v.healthCells.forEach((cell, i) => motionRun(cell, [{ transform: 'scale(.4)', opacity: .2 }, { transform: 'none', opacity: 1 }], { duration: 'base', easing: 'out', delay: MotionSafeMs('stagger') * (i % 5), fill: 'backwards' }));
      v.mood = v.box.dataset.mood = chipInfo.cls;
    }
    v.loadBox.title = c.load1 != null ? `1/5/15 分钟平均负载：${c.load1.toFixed(2)} / ${c.load5?.toFixed(2)} / ${c.load15?.toFixed(2)}（${c.cores || '?'} 核）` : '';

    // 槽位：画布里的柱子由 scene 管增减和过渡，这里只管叠在上面的字
    const drawSlots = c.slots.slice(0, DRAW_SLOTS);
    fit(v);
    v.scene.update({ ok: c.ok, slots: drawSlots, history: c.history, demand: c.demand ?? 0 }, isCalm());
    const ids = new Set(drawSlots.map(s => s.id));
    for (const [id, r] of v.slotRefs) if (!ids.has(id)) { takeOut(r.box); v.slotRefs.delete(id); }
    for (const s of drawSlots) {
      let r = v.slotRefs.get(s.id);
      if (!r) {
        r = { box: el('div', 'sl-slot'), label: el('span', 'sl-slot-label'), code: el('span', 'sl-slot-code'), x: '' };
        r.box.append(r.label, r.code);
        v.slotRefs.set(s.id, r);
        v.slotLayer.append(r.box);
        if (v.shape) motionRun(r.box, [{ opacity: 0 }, { opacity: 1 }], { duration: 'slow', easing: 'out' });   // 柱子聚成形的时候字也跟着浮出来
      }
      writeText(r.code, s.label || '');
      r.box.title = `${s.label} · ${s.name}：${s.util == null ? '无读数' : Math.round(s.util) + '%'}${s.memPct != null ? `（显存 ${s.memPct}%）` : ''}`;
    }
    v.canvas.setAttribute('aria-label', (c.ok ? '' : '连接中断，上次读数：') + (drawSlots.map(s => `${s.label} ${s.util == null ? '无读数' : Math.round(s.util) + '%'}`).join('，') || '没有槽位') + `；目标 ${c.target}%`);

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

    if (v.err.hidden === Boolean(c.error)) {
      if (!c.error) window.Motion?.leave?.(v.err, { duration: 'fast' });
      v.err.hidden = !c.error;
      if (c.error && v.mood) motionRun(v.err, [{ opacity: 0 }, { opacity: 1 }], { duration: 'slow', easing: 'out' });
    }
    if (c.error) writeText(v.err, (c.cpuFresh ? '' : '连不上，下面是上次读数：') + c.error);

    syncEvents(v, c);
    updateProjects(v, c);
    writeText(v.foot, c.ok
      ? `${c.cores ? c.cores + ' 核 · ' : ''}${c.slotsLedger.total ? '训练槽 ' + c.slotsLedger.busy + '/' + c.slotsLedger.total + ' 占用 · ' : ''}探测耗时 ${c.probeMs ?? '—'} ms`
      : '持续自动重试连接…');

    follow(v, targetNumbers(c, v));
  }

  let api = null, root = null, onToggle = () => {}, onOpenServers = () => {};
  let openState = false, target = 60, paused = false, timer = null, data = null, focusId = '';
  let els = null, reqSeq = 0, arriving = 0;   // arriving: 整页淡进来到哪一刻，第一批卡片等到那时再出来
  const cards = new Map();
  const allCards = new Map(), order = [], appliedSeq = new Map(), lastSent = new Map(), pendingIds = new Set();

  function buildShell() {
    const inner = el('div', 'sload-inner');
    const head = el('header', 'sload-head');
    const hText = el('div');
    hText.append(el('h2', '', '服务器负载'), el('p', 'sload-sub', '实时观测本机与已接入服务器的 GPU 负载、CPU、内存与在跑项目'));
    const closeBtn = el('button', 'icon-btn page-close sload-close');
    closeBtn.append(window.Icon('x'));
    closeBtn.type = 'button'; closeBtn.title = '关上（Esc）'; closeBtn.setAttribute('aria-label', '关闭服务器负载页');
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
    const summary = el('div', 'sload-summary');
    summary.setAttribute('role', 'status');
    summary.setAttribute('aria-live', 'polite');
    bar.append(targets, summary, actions);   // 三样一行：目标、现在几台、能按的
    const grid = el('div', 'sload-grid');
    const note = el('p', 'sload-note',
      '读数口径：CPU 为两次采样间隔的整机占用；有显卡时一卡一个槽位，无显卡按 CPU 训练槽位展示整机占用；需求负载取显卡平均利用率（有训练占用时取较高者）或 CPU 占用；蓝色「目标承载」线即你选的目标水位。本机每 1.5 秒、远端每 2.5 秒各自独立采样，画面在两次真实读数之间连续过渡，历史图随时间往左走，粒子的疏密和快慢跟着各槽位的负载；只在打开本页时探测，SSH 只跑只读命令。');

    inner.append(head, bar, grid, note);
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

  // 拿走的一台：卡片原地淡掉。复制一份的话画布是空的，所以淡的就是它本身，先从排版里退出来
  function putAway(box) {
    const at = [box.offsetLeft, box.offsetTop, box.offsetWidth, box.offsetHeight];
    box.classList.add('is-leaving');
    box.inert = true;
    Object.assign(box.style, { position: 'absolute', left: at[0] + 'px', top: at[1] + 'px', width: at[2] + 'px', height: at[3] + 'px', boxSizing: 'border-box', pointerEvents: 'none' });
    const run = motionRun(box, [{ opacity: 1 }, { opacity: 0 }], { duration: 'fast', easing: 'out', fill: 'forwards' });
    if (run) run.finished.then(() => box.remove(), () => box.remove()); else box.remove();
  }

  // 只更新本次变化的卡片；对已在正确位置的节点绝不做 detach/reappend。
  function paint(changedIds) {
    if (!els || !data) return;
    syncButtons();
    syncSummary();
    const live = new Set(data.machines.map(c => c.id));
    for (const id of [...cards.keys()]) {
      if (!live.has(id)) dropCard(id);
    }
    const fresh = [];
    for (const c of data.machines) {
      if (!changedIds || changedIds.includes(c.id)) {
        let v = cards.get(c.id), created = false;
        if (!v) {
          v = makeCard();
          cards.set(c.id, v);
          sizes?.observe(v.stageBox); sights?.observe(v.stageBox);
          created = true;
        }
        updateCard(v, c);
        if (created && !v.entered) { v.entered = true; fresh.push(v.box); }
      }
    }
    const boxes = data.machines.map(c => cards.get(c.id)?.box).filter(Boolean);
    const gone = standing(els.grid).filter(node => !live.has(node.dataset.id));
    const place = () => { for (const node of gone) putAway(node); inOrder(els.grid, boxes); };
    // 少了一台、多了一台：同一行、同一列里挪的滑过去；换了行又换列的在新地方淡进来，整张大卡不斜着飞过别的卡
    if ((gone.length || fresh.length) && window.Motion?.flow) {
      const was = new Map(standing(els.grid).map(n => [n, [n.offsetLeft, n.offsetTop]]));
      const wrapped = n => was.has(n) && was.get(n)[0] !== n.offsetLeft && was.get(n)[1] !== n.offsetTop;
      window.Motion.flow(() => standing(els.grid).filter(n => !wrapped(n)), place);
      for (const n of was.keys()) if (n.isConnected && !n.classList.contains('is-leaving') && wrapped(n)) fresh.push(n);
    } else place();
    fresh.forEach((box, i) => motionRun(box, [{ opacity: 0, transform: 'translateY(12px)' }, { opacity: 1, transform: 'none' }],
      { duration: 'slow', easing: 'out', delay: MotionSafeMs('stagger') * Math.min(8, i) + Math.max(0, arriving - performance.now()), fill: 'backwards' }));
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
          allCards.delete(id); dropCard(id); appliedSeq.delete(id); lastSent.delete(id);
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
    arriving = performance.now() + MotionSafeMs('press');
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
    mount, open, close, isOpen, refresh, mixHex,
    stats: id => { const s = cards.get(id)?.scene.stats(); return s ? { ...s, at: performance.now() } : null; },   // 测试看画布真的在画什么
    animating: () => rafId !== null,
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.ServerLoadPage = out;
})();

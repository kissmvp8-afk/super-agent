'use strict';
// 「负载」页（顶栏「负载」按钮打开）：以自动伸缩监控卡为蓝本，画每台机器此刻真实的 CPU、显卡槽位、负载均值、内存和负载变化事件。
// 数据全部来自主进程 server-load.js 的 servers:load（只读采集）；不编造扩缩容，只记录观测到的越目标、回落、满载、断连和恢复。
// 卡片骨架一台机器只建一次，后续刷新原地改高度/位置/文字，流线和柱子过渡不被打断。页面关掉就停止轮询。
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const STRIP_TICKS = 36;
  const DRAW_SLOTS = 8;
  const INTERVAL_MS = 4000;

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

    // 大数字行：在忙槽位数 + 状态小签，右边 max N + 状态胶囊图标（蓝本右上那颗带光点的）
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

    // 负载槽位条（36 格）+ 当前位置小三角游标（蓝本顶部那一排绿/灰小竖条）
    const stripWrap = el('div', 'sl-strip-wrap');
    const cursor = el('i', 'sl-cursor');
    const strip = el('div', 'sl-strip');
    const ticks = Array.from({ length: STRIP_TICKS }, () => { const i = el('i'); strip.append(i); return i; });
    stripWrap.append(cursor, strip);

    // 中间管线与实例槽图（左侧入口负载节点 → 分流虚线 → 各 GPU/CPU 槽，虚线横线是目标水位）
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
    lgD.append(el('i'), document.createTextNode('需求负载'));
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

    // CPU / 显存(内存) / 负载 / 目标 四格
    const metrics = el('div', 'sl-metrics');
    const mCell = label => { const w = el('div', 'sl-metric'), s = el('span', '', label), v = el('strong'); w.append(s, v); metrics.append(w); return { w, s, v }; };
    const mCpu = mCell('CPU'), mMem = mCell('显存'), mLoad = mCell('负载'), mTarget = mCell('目标');

    const err = el('div', 'sl-err'); err.hidden = true;
    const events = el('div', 'sl-events');
    const jobs = el('div', 'sl-jobs'); jobs.hidden = true;
    const foot = el('div', 'sl-foot');

    box.append(top, countRow, stripWrap, diagram, legendRow, chart, metrics, err, events, jobs, foot);
    return { box, name, badge, matrix, healthCells, count, chip, maxText, podRect, podBar, podGlow, podDot,
      cursor, ticks, flowLayer, slotLayer, targetLine, targetMark, loadVal, slotsCache: null, slotRefs: [],
      areaPath, demandPath, capPath, mCpu, mMem, mLoad, mTarget, err, events, jobs, foot, winLabel };
  }

  function updateCard(v, c, index) {
    v.box.dataset.id = c.id;
    v.name.textContent = c.name;
    v.badge.textContent = c.badge;
    v.name.title = c.hostText;

    // 状态灯格：最后 10 次靠右排，空位在前
    const h = c.health.slice(-10), pad = 10 - h.length;
    v.healthCells.forEach((cell, i) => {
      const state = i < pad ? '' : h[i - pad] === 'ok' ? 'ok' : h[i - pad] === 'hot' ? 'hot' : 'bad';
      cell.className = state;
    });

    const demand = c.demand ?? 0;
    const chipInfo = stateChip(c);
    v.count.textContent = c.ok ? String(c.activeCount) : (c.slots.length ? String(c.activeCount) : '—');
    v.chip.textContent = chipInfo.text;
    v.chip.className = 'sl-state-chip ' + chipInfo.cls;
    v.maxText.textContent = 'max ' + (c.totalSlots || '—');

    const podColor = !c.ok ? '#6b707b' : chipInfo.cls === 'max' ? '#e06c4f' : chipInfo.cls === 'hot' ? '#e5a54b' : chipInfo.cls === 'cool' ? '#a78bfa' : '#3ecf8e';
    for (const n of [v.podRect]) n.setAttribute('stroke', podColor);
    v.podRect.setAttribute('fill', podColor + '1f');
    v.podBar.setAttribute('stroke', podColor);
    v.podGlow.setAttribute('fill', podColor);
    v.podDot.setAttribute('fill', podColor);

    // 槽位条：点亮格数 = 需求负载占满条的比例（蓝本里绿条涨到哪、灰条从哪开始 + 上方小三角）
    const lit = c.ok || c.demand != null ? Math.round(clamp(demand, 0, 100) / 100 * STRIP_TICKS) : 0;
    const tickKind = !c.ok ? 'off' : demand >= 92 ? 'max' : demand >= c.target ? 'hot' : 'ok';
    v.ticks.forEach((t, i) => { t.className = i < lit ? 'tk ' + tickKind : 'tk'; });
    v.cursor.style.left = `calc(${((clamp(lit, 1, STRIP_TICKS) - 0.5) / STRIP_TICKS) * 100}% )`;
    v.cursor.hidden = !c.ok && demand == null;

    // 中间图：目标虚线位置
    const podBottom = 114, podMaxH = 50, podTop = podBottom - podMaxH;
    const targetY = podBottom - (clamp(c.target, 0, 100) / 100) * podMaxH;
    v.targetLine.setAttribute('y1', targetY.toFixed(1));
    v.targetLine.setAttribute('y2', targetY.toFixed(1));
    v.targetMark.setAttribute('d', `M54 ${targetY.toFixed(1)}l6 -5 6 5 -6 5z`);
    v.loadVal.textContent = c.load1 != null ? c.load1.toFixed(2) : '—';
    v.loadVal.title = c.load1 != null ? `1/5/15 分钟平均负载：${c.load1.toFixed(2)} / ${c.load5?.toFixed(2)} / ${c.load15?.toFixed(2)}（${c.cores || '?'} 核）` : '';

    // 槽位数量变了才重建流线与槽壳；数量没变就原地改高度和文字（柱子平滑过渡）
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
          d: `M77 56 C${(77 + (cx - 77) * 0.42).toFixed(1)} 48, ${(77 + (cx - 77) * 0.72).toFixed(1)} ${podTop - 26}, ${cx.toFixed(1)} ${podTop - 6}`,
          class: 'sl-flow', fill: 'none',
        });
        v.flowLayer.append(flow);
        const g = svg('g', { class: 'sl-slot' });
        const cap = svg('path', { d: `M${cx - 4} ${podTop - 3}l4 -3 4 3`, class: 'sl-slot-cap' });
        const shell = svg('rect', { x: cx - w / 2, y: podTop, width: w, height: podMaxH, rx: 2.5, class: 'sl-slot-shell' });
        const fill = svg('rect', { x: cx - w / 2 + 3, width: w - 6, height: 0, y: podBottom - 4, class: 'sl-slot-fill' });
        const vents = svg('path', { d: `${podTop + 13} ${podTop + 25} ${podTop + 37}`.split(' ').map(y => `M${cx - w / 2 + 2} ${y}h${w - 4}`).join(''), class: 'sl-slot-vent' });
        const label = svg('text', { x: cx, y: podBottom + 17, 'text-anchor': 'middle', class: 'sl-slot-label' });
        g.append(cap, shell, fill, vents, label);
        v.slotLayer.append(g);
        return { g, flow, fill, label };
      });
    }
    v.slotRefs.forEach((r, i) => {
      const s = drawSlots[i];
      if (!s) return;
      const u = s.util == null ? 0 : clamp(s.util, 0, 100);
      const hFill = Math.max(0, (u / 100) * (podMaxH - 8));
      r.fill.setAttribute('height', hFill.toFixed(1));
      r.fill.setAttribute('y', (podBottom - 4 - hFill).toFixed(1));
      r.fill.setAttribute('fill', !c.ok ? '#555861' : u >= c.target ? '#d49643' : '#848994');
      r.label.textContent = s.util == null ? '--' : Math.round(u) + '%';
      r.label.setAttribute('fill', c.ok && u >= c.target ? '#e5a54b' : '#9ea3ad');
      r.g.setAttribute('opacity', c.ok ? '1' : '0.4');
      r.g.setAttribute('class', 'sl-slot' + (s.active ? ' active' : ''));
      r.flow.setAttribute('class', 'sl-flow' + (c.ok && (s.active || u >= 8) ? ' live' : ' idle'));
      r.flow.setAttribute('stroke', c.ok && (s.active || u >= 8) ? '#c9cdd6' : '#525660');
      const title = `${s.label} · ${s.name}：${s.util == null ? '无读数' : Math.round(u) + '%'}${s.memPct != null ? `（显存 ${s.memPct}%）` : ''}`;
      r.g.setAttribute('data-tip', title);
      const tEl = r.g.querySelector('title') || (() => { const t = svg('title'); r.g.prepend(t); return t; })();
      tEl.textContent = title;
    });

    // 需求负载（阶梯面积）与目标承载（蓝色阶梯线）：真实采样历史
    const hist = c.history || [];
    const demandVals = hist.length ? hist.map(p => p.demand) : (c.demand != null ? [c.demand] : []);
    const capVals = hist.length ? hist.map(p => p.capacity) : (c.ok ? [c.target] : []);
    const dArea = stepLine(demandVals, 380, 8, 58);
    v.areaPath.setAttribute('d', demandVals.length >= 2 && dArea ? dArea + ' L380 58 L0 58 Z' : '');
    v.demandPath.setAttribute('d', dArea);
    v.capPath.setAttribute('d', stepLine(capVals, 380, 8, 58));
    v.winLabel.textContent = hist.length >= 2 ? `近 ${Math.max(1, Math.round(((hist[hist.length - 1].at - hist[0].at) || 0) / 60000) || 1)} 分钟` : '实时采样中';

    // 四格指标
    const cpu = c.cpu;
    v.mCpu.v.textContent = cpu != null ? cpu + '%' : '--';
    v.mCpu.v.className = cpu != null && cpu >= c.target ? 'hot' : 'ok';
    v.mCpu.s.textContent = 'CPU';
    if (c.vramPct != null) {
      v.mMem.s.textContent = '显存';
      v.mMem.v.textContent = c.vramPct + '%';
      v.mMem.v.className = '';
      v.mMem.w.title = '显卡显存占用：' + (c.gpuUsedText || '') + '（各卡平均值）';
    } else {
      v.mMem.s.textContent = '内存';
      v.mMem.v.textContent = c.memPct != null ? c.memPct + '%' : '--';
      v.mMem.v.className = c.memPct != null && c.memPct >= 90 ? 'hot' : '';
      v.mMem.w.title = c.memUsedGiB != null ? `内存已用 ${c.memUsedGiB.toFixed(1)} / ${c.memTotalGiB.toFixed(1)} GB` : '内存占用';
    }
    v.mLoad.v.textContent = c.load1 != null ? c.load1.toFixed(2) : '--';
    v.mLoad.v.className = '';
    v.mLoad.w.title = `系统平均负载 load1（${c.cores || '?'} 核${c.cores ? '，每核 ' + (c.load1 / c.cores).toFixed(2) : ''}）`;
    v.mTarget.v.textContent = c.target + '%';
    v.mTarget.v.className = '';

    // 错误提示（连不上时说明显示的是上次读数）
    v.err.hidden = !c.error;
    if (c.error) v.err.textContent = (c.cpuFresh ? '' : '连不上，下面是上次读数：') + c.error;

    // 事件流（真实观测到的状态变化）
    v.events.replaceChildren(...(c.events.length ? c.events.map(ev => {
      const row = el('div', 'sl-ev ' + ev.kind);
      const icon = svg('svg', { viewBox: '0 0 16 16', class: 'sl-ev-ico', 'aria-hidden': 'true' });
      if (ev.kind === 'hot' || ev.kind === 'max') icon.append(svg('rect', { x: 2.5, y: 2.5, width: 11, height: 11, rx: 2.5, class: 'sq' }));
      else if (ev.kind === 'down') icon.append(svg('circle', { cx: 8, cy: 8, r: 7, class: 'c-down' }), svg('path', { d: 'M5.5 6.5l2.5 3 2.5-3', class: 'arr' }));
      else if (ev.kind === 'up') icon.append(svg('circle', { cx: 8, cy: 8, r: 7, class: 'c-up' }), svg('path', { d: 'M5.5 9.5l2.5-3 2.5 3', class: 'arr' }));
      else icon.append(svg('circle', { cx: 8, cy: 8, r: 3.5, class: 'c-info' }));
      const right = el('div', 'sl-ev-right');
      right.append(el('span', 'sl-ev-detail', ev.detail), el('span', 'sl-ev-time', ev.ago));
      row.append(icon, el('span', 'sl-ev-text', ev.text), right);
      return row;
    }) : [el('p', 'sl-ev-empty', c.ok ? '正在连续采样，有越线或回落会记在这里。' : '等待连接…')]));

    // 后台任务与探测信息
    v.jobs.hidden = c.jobs.length === 0;
    if (c.jobs.length) {
      v.jobs.replaceChildren(el('span', 'sl-jobs-label', '本软件任务'), ...c.jobs.slice(0, 4).map(j => {
        const tag = el('span', 'sl-job-chip ' + j.state, j.name + (j.state === 'queued' ? '（排队）' : ''));
        tag.title = j.project || '';
        return tag;
      }));
    }
    v.foot.textContent = c.ok
      ? `${c.cores ? c.cores + ' 核 · ' : ''}${c.slotsLedger.total ? '训练槽 ' + c.slotsLedger.busy + '/' + c.slotsLedger.total + ' 占用 · ' : ''}探测耗时 ${c.probeMs ?? '—'} ms`
      : '每 4 秒重试一次连接';
  }

  let api = null, root = null, onToggle = () => {}, onOpenServers = () => {};
  let openState = false, target = 60, paused = false, timer = null, loading = false, data = null, pageError = '', focusId = '';
  let els = null;
  const cards = new Map();

  function buildShell() {
    const inner = el('div', 'sload-inner');
    const head = el('header', 'sload-head');
    const hText = el('div');
    hText.append(el('h2', '', '服务器负载'), el('p', 'sload-sub', '实时观测本机与已接入服务器的 CPU、显卡槽位、内存和系统负载'));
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
    const pauseBtn = el('button', 'sload-btn', '暂停');
    pauseBtn.type = 'button'; pauseBtn.className = 'sload-btn sload-pause';
    pauseBtn.addEventListener('click', () => {
      paused = !paused;
      pauseBtn.textContent = paused ? '继续' : '暂停';
      pauseBtn.classList.toggle('is-paused', paused);
      if (!paused) refresh(true);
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
      '读数口径：CPU 为两次采样间隔的整机占用；有显卡时一卡一个槽位，无显卡按 CPU 训练槽位展示整机占用；需求负载取显卡平均利用率（有训练占用时取较高者）或 CPU 占用；蓝色「目标承载」线即你选的目标水位。只在打开本页时探测，SSH 只跑只读命令。');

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
    parts.push(paused ? '已暂停自动刷新' : `每 ${INTERVAL_MS / 1000} 秒自动采样`);
    els.summary.textContent = parts.join(' · ');
  }

  function paint() {
    if (!els || !data) return;
    syncButtons();
    syncSummary();
    const seen = new Set();
    for (const c of data.machines) {
      seen.add(c.id);
      let v = cards.get(c.id);
      if (!v) { v = makeCard('sl-grad-' + (cards.size + 1)); cards.set(c.id, v); }
      updateCard(v, c);
    }
    const ordered = data.machines.map(c => cards.get(c.id).box);
    els.grid.replaceChildren(...ordered);
    if (focusId) {
      const targetCard = els.grid.querySelector(`[data-id="${CSS.escape(focusId)}"]`);
      if (targetCard) {
        for (const b of els.grid.children) b.classList.toggle('is-focus', b === targetCard);
        targetCard.scrollIntoView({ block: 'nearest', behavior: window.Motion?.calm?.() ? 'instant' : 'smooth' });
        focusId = '';
      }
    }
    els.summary.hidden = data.machines.length === 0;
  }

  async function refresh(force = false) {
    if (!openState || loading) return;
    loading = true;
    if (els) els.refreshBtn.disabled = true;
    try {
      const next = await api.serverLoad(target);
      if (!openState) return;
      data = next;
      pageError = '';
      paint();
    } catch (e) {
      if (openState && els) {
        pageError = String(e?.message || e || '读取失败');
        els.summary.hidden = false;
        els.summary.textContent = '读取负载失败：' + pageError + (data ? '（保留上次读数）' : '');
      }
    } finally {
      loading = false;
      if (els) els.refreshBtn.disabled = false;
    }
  }

  function onKey(e) {
    if (e.key === 'Escape' && openState) { e.stopPropagation(); close(); }
  }

  const isOpen = () => openState;
  function open(machineId = '') {
    if (machineId) focusId = machineId;
    if (openState) { if (focusId) paint(); return Promise.resolve(); }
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
    onToggle();
    const done = refresh(true);
    timer = setInterval(() => { if (!paused && !document.hidden) refresh(); }, INTERVAL_MS);
    return done;
  }

  function close() {
    if (!openState) return;
    openState = false;
    clearInterval(timer);
    timer = null;
    document.removeEventListener('keydown', onKey, true);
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

  const out = { mount, open, close, isOpen, refresh, stepLine };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.ServerLoadPage = out;
})();

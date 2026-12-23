// Experiment plots and the shared time cursor used by the stage and chat.
// Rebuilt with a Fritsch-Carlson monotone cubic spline streaming engine:
// real path-length rAF growth, live glowing tip, live numeric ticker, EMA smoothing,
// linear/log Y axis, a zoom button (then drag over a range), replay, rich crosshair with deltas, and legend spotlight.
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
  const num = n => (typeof n !== 'number' || !Number.isFinite(n) ? '—' : Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(4))));
  const fmtSigned = n => (typeof n !== 'number' || !Number.isFinite(n) ? '—' : (n > 0 ? '+' : '') + num(n));
  const readingOf = n => String(Number(n.toPrecision(8)));
  const op = o => (o === '<=' ? '≤' : '≥');

  let gradSeq = 0;
  let clipSeq = 0;
  // What the person set on a chart (smoothing, scale, zoom, picked round) and how far its line has been drawn, per request and
  // chart: a new round or point rebuilds the chart, and none of that may be lost.
  const MAX_KEPT = 48;
  const kept = new Map();
  const isReducedMotion = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const easeOutCubic = t => 1 - Math.pow(1 - t, 3);
  const easeGrow = t => (t < .5 ? 2 * t * t : 1 - Math.pow(2 - 2 * t, 2.4) / 2);   // from the start: sets off slowly, settles slowly
  const GROW_MS = 1500;

  function keepOf(key, fresh) {
    const value = kept.get(key) || fresh;
    kept.delete(key);
    kept.set(key, value);
    if (kept.size > MAX_KEPT) kept.delete(kept.keys().next().value);
    return value;
  }
  function samePrefixPairs(prev, next) {
    if (!prev || next.length <= prev.length) return false;
    for (let i = 0; i < prev.length; i++) {
      if (prev[i][0] !== next[i][0] || prev[i][1] !== next[i][1]) return false;
    }
    return true;
  }

  // full: draw the line from its start; append: go on from where it got to; static: just show it
  function streamMode(trigger, state, pairs, round) {
    if (trigger === 'replay') return 'full';
    const { drawn } = state;
    if (trigger === 'instant' || state.zoom || isReducedMotion()) return 'static';
    if (!drawn || drawn.round !== round) return 'full';
    if (samePrefixPairs(drawn.pairs, pairs)) return 'append';
    return JSON.stringify(drawn.pairs) === JSON.stringify(pairs) ? (drawn.at < pairs[pairs.length - 1][0] ? 'append' : 'static') : 'full';
  }

  // Fritsch-Carlson monotone cubic interpolation: silky curves with zero overshoot.
  function monotonePath(coords) {
    if (!coords || !coords.length) return '';
    if (coords.length === 1) return `M${coords[0][0].toFixed(2)} ${coords[0][1].toFixed(2)}`;
    // Deduplicate strictly equal X positions keeping the last sample
    const pts = [];
    for (const p of coords) {
      if (pts.length && Math.abs(p[0] - pts[pts.length - 1][0]) < 1e-4) pts[pts.length - 1] = p;
      else pts.push(p);
    }
    const n = pts.length;
    if (n === 1) return `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
    if (n === 2) return `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)} L${pts[1][0].toFixed(2)} ${pts[1][1].toFixed(2)}`;
    const dx = new Array(n - 1), d = new Array(n - 1);
    for (let i = 0; i < n - 1; i++) {
      dx[i] = pts[i + 1][0] - pts[i][0];
      d[i] = (pts[i + 1][1] - pts[i][1]) / dx[i];
    }
    const m = new Array(n);
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1] * d[i] <= 0) m[i] = 0;
      else {
        const w1 = 2 * dx[i] + dx[i - 1], w2 = dx[i] + 2 * dx[i - 1];
        m[i] = (w1 + w2) / (w1 / d[i - 1] + w2 / d[i]);
      }
    }
    // Enforce monotonicity
    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(d[i]) < 1e-12) { m[i] = 0; m[i + 1] = 0; continue; }
      const a = m[i] / d[i], b = m[i + 1] / d[i];
      const s = a * a + b * b;
      if (s > 9) {
        const tau = 3 / Math.sqrt(s);
        m[i] = tau * a * d[i];
        m[i + 1] = tau * b * d[i];
      }
    }
    let out = `M${pts[0][0].toFixed(2)} ${pts[0][1].toFixed(2)}`;
    for (let i = 0; i < n - 1; i++) {
      const h = dx[i] / 3;
      const c1x = pts[i][0] + h, c1y = pts[i][1] + m[i] * h;
      const c2x = pts[i + 1][0] - h, c2y = pts[i + 1][1] - m[i + 1] * h;
      out += ` C${c1x.toFixed(2)} ${c1y.toFixed(2)}, ${c2x.toFixed(2)} ${c2y.toFixed(2)}, ${pts[i + 1][0].toFixed(2)} ${pts[i + 1][1].toFixed(2)}`;
    }
    return out;
  }

  function areaPathFromSpline(d, coords, baseY) {
    if (!d || !coords.length) return '';
    const first = coords[0], last = coords[coords.length - 1];
    return `${d} L${last[0].toFixed(2)} ${baseY.toFixed(2)} L${first[0].toFixed(2)} ${baseY.toFixed(2)} Z`;
  }

  function smoothEMA(pts, alpha) {
    if (!alpha || alpha <= 0 || pts.length < 2) return pts;
    const out = [[pts[0][0], pts[0][1]]];
    let acc = pts[0][1];
    for (let i = 1; i < pts.length; i++) {
      acc = (1 - alpha) * pts[i][1] + alpha * acc;
      out.push([pts[i][0], acc]);
    }
    return out;
  }

  function areaGradient(parent, colorVar, peak = 0.24) {
    const id = 'rs-grad-' + (++gradSeq);
    const defs = svg('defs');
    const grad = svg('linearGradient', { id, x1: '0', y1: '0', x2: '0', y2: '1' });
    grad.append(
      svg('stop', { offset: '0%', 'stop-color': colorVar, 'stop-opacity': String(peak) }),
      svg('stop', { offset: '70%', 'stop-color': colorVar, 'stop-opacity': String(peak * 0.25) }),
      svg('stop', { offset: '100%', 'stop-color': colorVar, 'stop-opacity': '0' }),
    );
    defs.append(grad);
    parent.append(defs);
    return 'url(#' + id + ')';
  }

  function dynamicClip(parent, L, H) {
    const id = 'rs-clip-' + (++clipSeq);
    const defs = svg('defs');
    const cp = svg('clipPath', { id });
    const rect = svg('rect', { x: L, y: 0, width: 0, height: H });
    cp.append(rect);
    defs.append(cp);
    parent.append(defs);
    return { url: 'url(#' + id + ')', rect };
  }

  function pointerX(s, e, W) {
    const rect = s.getBoundingClientRect();
    if (!rect.width) return null;
    return Math.max(0, Math.min(W, ((e.clientX - rect.left) / rect.width) * W));
  }
  function placeTip(tip, svgX, W) {
    const pct = (svgX / W) * 100;
    const flip = pct > 56;
    tip.classList.toggle('is-left', flip);
    tip.style.left = flip ? `calc(${pct.toFixed(2)}% - 10px)` : `calc(${pct.toFixed(2)}% + 10px)`;
    tip.classList.add('on');
  }

  function makeLiveTip(slot) {
    const g = svg('g', { class: 'rs-live-tip' });
    const halo = svg('circle', { cx: 0, cy: 0, r: 9.5, class: 'rs-live-halo ' + slot });
    const ring = svg('circle', { cx: 0, cy: 0, r: 5.8, class: 'rs-live-ring ' + slot });
    const core = svg('circle', { cx: 0, cy: 0, r: 3.3, class: 'rs-live-core ' + slot });
    g.append(halo, ring, core);
    return { g, halo, ring, core };
  }

  // lowerBetter: true / false from the roadmap; null when the roadmap does not say, then a change is shown without judging it
  const judged = (delta, lowerBetter) => (lowerBetter === null || !delta ? '' : (delta < 0) === lowerBetter ? 'good' : 'bad');
  function updateReadout(node, val, delta, unit, lowerBetter) {
    const valEl = node.querySelector('.rs-live-val');
    const dEl = node.querySelector('.rs-live-delta');
    if (valEl) valEl.textContent = num(val) + (unit ? ' ' + unit : '');
    if (dEl) {
      if (typeof delta !== 'number' || !Number.isFinite(delta) || Math.abs(delta) < 1e-12) {
        dEl.hidden = true;
      } else {
        dEl.hidden = false;
        const up = delta > 0;
        const mark = judged(delta, lowerBetter);
        dEl.className = 'rs-live-delta' + (mark ? ' is-' + mark : '');
        dEl.textContent = fmtSigned(delta) + (up ? ' ↑' : ' ↓');
      }
    }
  }

  function createReadout() {
    const box = el('div', 'rs-live-readout');
    const val = el('span', 'rs-live-val', '—');
    const d = el('span', 'rs-live-delta', '');
    d.hidden = true;
    box.append(val, d);
    return box;
  }

  // Real path-length streaming animation via rAF + getTotalLength / getPointAtLength.
  function runPathStream({ pathEl, clipRect, L, tipG, onProgress, fromX = null, duration = 820, onDone, cancelRef, easing = easeOutCubic }) {
    if (cancelRef.raf) { cancelAnimationFrame(cancelRef.raf); cancelRef.raf = 0; }
    let totalLen = 0;
    try { totalLen = pathEl.getTotalLength(); } catch { totalLen = 0; }
    const setAt = len => {
      if (totalLen > 0) {
        pathEl.style.strokeDasharray = `${totalLen} ${totalLen}`;
        pathEl.style.strokeDashoffset = `${Math.max(0, totalLen - len)}`;
        let pt = null;
        try { pt = pathEl.getPointAtLength(Math.max(0, Math.min(totalLen, len))); } catch { pt = null; }
        if (pt) {
          if (clipRect) clipRect.setAttribute('width', String(Math.max(0, pt.x - L + 1)));
          if (tipG) tipG.setAttribute('transform', `translate(${pt.x.toFixed(2)} ${pt.y.toFixed(2)})`);
          if (onProgress) onProgress(pt, totalLen > 0 ? len / totalLen : 1);
        }
      } else if (clipRect) {
        clipRect.setAttribute('width', '9999');
      }
    };

    // the line only runs rightwards, so the length already drawn is found from the x it had reached
    let startLen = 0;
    if (fromX !== null) {
      let far = totalLen;
      for (let i = 0; i < 20; i++) { const mid = (startLen + far) / 2; if (pathEl.getPointAtLength(mid).x <= fromX) startLen = mid; else far = mid; }
    }
    if (isReducedMotion() || totalLen <= 0 || duration <= 0 || startLen >= totalLen - 0.5) {
      setAt(totalLen);
      tipG?.classList.remove('is-live');
      onDone();
      return;
    }

    tipG?.classList.add('is-live');
    setAt(startLen);
    let t0 = 0;
    const step = now => {
      if (!pathEl.isConnected && t0 > 0) { cancelRef.raf = 0; return; }
      if (!t0) t0 = now;
      const k = Math.min(1, (now - t0) / duration);
      const cur = startLen + (totalLen - startLen) * easing(k);
      setAt(cur);
      if (k < 1) cancelRef.raf = requestAnimationFrame(step);
      else {
        cancelRef.raf = 0;
        tipG?.classList.remove('is-live');
        onDone();
      }
    };
    cancelRef.raf = requestAnimationFrame(step);
  }

  function makeToolBtn(label, cls, onClick, pressed) {
    const b = el('button', 'rs-tool-btn' + (cls ? ' ' + cls : ''), label);
    b.type = 'button';
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', onClick);
    return b;
  }

  function formatDelta(cur, ref) {
    if (typeof cur !== 'number' || typeof ref !== 'number' || !Number.isFinite(cur) || !Number.isFinite(ref)) return '';
    const d = cur - ref;
    const pct = Math.abs(ref) > 1e-9 ? ` (${d >= 0 ? '+' : ''}${((d / Math.abs(ref)) * 100).toFixed(1)}%)` : '';
    return fmtSigned(d) + pct;
  }

  // Snap to retained observations. A missing sample is never estimated from adjacent points.
  const pinned = new Map();
  // A log poll/room update must not replace the element that owns pointer capture.
  function afterDrag(root, refresh) {
    const active = root?.querySelector('.hub-head :active, .scrubbing, .an-ctl input:active, .rs-smooth input:active');
    if (!active) return false;
    if (!active.pendingRefresh) {
      const release = () => {
        window.removeEventListener('pointerup', release, true);
        window.removeEventListener('pointercancel', release, true);
        window.removeEventListener('blur', release);
        requestAnimationFrame(() => {
          const run = active.pendingRefresh;
          delete active.pendingRefresh;
          if (active.isConnected) run();
        });
      };
      window.addEventListener('pointerup', release, true);
      window.addEventListener('pointercancel', release, true);
      window.addEventListener('blur', release);
    }
    active.pendingRefresh = refresh;
    return true;
  }
  function timestamp(at) {
    if (!Number.isFinite(at) || at <= 0 || at > 8640000000000000) return '';
    const d = new Date(at), two = n => String(n).padStart(2, '0');
    return two(d.getMonth() + 1) + '/' + two(d.getDate()) + ' ' + [d.getHours(), d.getMinutes(), d.getSeconds()].map(two).join(':');
  }
  function cursor(box, plot, samples, { key, title, top, bottom, badge, onSelect, onAsk }) {
    if (!samples.length) return;
    const last = samples.length - 1;
    const nearest = (v, field) => samples.reduce((best, p, i) => Math.abs(p[field] - v) < Math.abs(samples[best][field] - v) ? i : best, 0);
    let index = pinned.has(key) ? nearest(pinned.get(key), 'id') : last;
    const mark = svg('g', { class: 'rs-marker', 'aria-hidden': true });
    const line = svg('line', { y1: top, y2: bottom });
    const handle = svg('circle', { cy: bottom, r: 4 });
    const dots = svg('g');
    mark.append(line, handle, dots);
    const pill = svg('rect', { width: 90, height: 24, rx: 12, y: top - 24 });
    const time = svg('text', { 'text-anchor': 'middle', y: top - 8 });
    if (badge) mark.append(pill, time);
    plot.append(mark);
    const bar = el('div', 'rs-readout');
    const reading = el('span', 'rs-reading');
    const latest = button('最新', 'link small', () => select(last, true));
    bar.append(reading);
    if (last) bar.append(latest);
    if (onAsk) bar.append(button('追问这点', 'link small', () => onAsk(samples[index])));
    box.append(bar);
    if (last) {
      plot.classList.add('rs-scrub');
      plot.setAttribute('role', 'slider');
      plot.setAttribute('tabindex', '0');
      plot.removeAttribute('aria-hidden');
      plot.setAttribute('aria-label', title + '，拖动或用方向键查看采样点');
      plot.setAttribute('aria-valuemin', '0');
      plot.setAttribute('aria-valuemax', last);
      plot.addEventListener('keydown', e => {
        const to = { ArrowLeft: index - 1, ArrowDown: index - 1, ArrowRight: index + 1, ArrowUp: index + 1, Home: 0, End: last };
        if (!Object.hasOwn(to, e.key)) return;
        e.preventDefault();
        e.stopPropagation();
        select(Math.min(last, Math.max(0, to[e.key])), e.key === 'End');
      });
      const drag = e => {
        if (!plot.hasPointerCapture(e.pointerId)) return;
        const ctm = plot.getScreenCTM();
        if (ctm) select(nearest(new DOMPoint(e.clientX, e.clientY).matrixTransform(ctm.inverse()).x, 'x'));
      };
      plot.addEventListener('pointerdown', e => {
        if (!e.isPrimary || e.button !== 0) return;
        plot.setPointerCapture(e.pointerId);
        plot.classList.add('scrubbing');
        drag(e);
      });
      plot.addEventListener('pointermove', drag);
      plot.addEventListener('lostpointercapture', () => plot.classList.remove('scrubbing'));
    }
    function select(i, follow = false) {
      if (follow) pinned.delete(key);
      else if (key) {
        pinned.set(key, samples[i].id);
        if (pinned.size > 256) pinned.delete(pinned.keys().next().value);
      }
      index = i;
      paint();
    }
    function paint() {
      const p = samples[index];
      latest.disabled = index === last && !pinned.has(key);
      plot.classList.toggle('at-latest', latest.disabled);
      line.setAttribute('x1', p.x);
      line.setAttribute('x2', p.x);
      handle.setAttribute('cx', p.x);
      dots.replaceChildren(...p.dots.map(d => svg('circle', { cx: p.x, cy: d.y, r: 4, fill: d.color || 'var(--accent)' })));
      if (badge) {
        const cx = Math.max(46, Math.min(p.x, plot.viewBox.baseVal.width - 46));
        pill.setAttribute('x', cx - 45);
        time.setAttribute('x', cx);
        time.textContent = timestamp(p.at).slice(-8) || p.label;
      }
      const label = [p.label, timestamp(p.at)].filter(Boolean).join(' · ');
      reading.replaceChildren(el('b', '', label), document.createTextNode('　' + p.detail));
      reading.title = reading.textContent;
      if (last) {
        plot.setAttribute('aria-valuenow', index);
        plot.setAttribute('aria-valuetext', reading.textContent);
      }
      onSelect?.(p);
    }
    paint();
  }

  // With 「框选放大」 pressed the next drag picks a range; any other drag moves the time cursor.
  function bindBrush(plot, s, brushRect, { L, W, R, T, H, B, xToData, onZoom, onReset }) {
    let downX = null, curX = null;
    s.addEventListener('pointerdown', e => {
      if (e.button !== 0 || !plot.classList.contains('is-zooming')) return;
      e.stopImmediatePropagation();
      const px = pointerX(s, e, W);
      if (px == null || px < L || px > W - R) return;
      downX = curX = px;
      plot.classList.add('scrubbing');
      brushRect.setAttribute('x', px.toFixed(1));
      brushRect.setAttribute('y', String(T));
      brushRect.setAttribute('width', '0');
      brushRect.setAttribute('height', String(H - T - B));
      s.setPointerCapture?.(e.pointerId);
    });
    s.addEventListener('pointermove', e => {
      if (downX == null) return;
      if (!e.buttons) { finish(e); return; }   // let go outside the plot
      const px = pointerX(s, e, W);
      if (px == null) return;
      curX = Math.max(L, Math.min(W - R, px));
      const x1 = Math.min(downX, curX), w = Math.abs(curX - downX);
      if (w > 4) {
        brushRect.setAttribute('x', x1.toFixed(1));
        brushRect.setAttribute('width', w.toFixed(1));
        brushRect.classList.add('on');
      }
    });
    const finish = e => {
      if (downX == null) return;
      const x1 = Math.min(downX, curX), x2 = Math.max(downX, curX);
      const dist = x2 - x1;
      downX = curX = null;
      plot.classList.remove('scrubbing');
      brushRect.classList.remove('on');
      brushRect.setAttribute('width', '0');
      if (e?.pointerId != null) { try { s.releasePointerCapture?.(e.pointerId); } catch { /* ignore */ } }
      if (dist > 8) onZoom(xToData(x1), xToData(x2));
    };
    s.addEventListener('pointerup', finish);
    s.addEventListener('pointercancel', finish);
    s.addEventListener('dblclick', () => onReset());
  }

  // ---- Threshold chart: rounds vs gate with smooth spline, live path growth, log scale, zoom, replay ----
  function thresholdChart(t, rounds, cycles = [], request) {
    const allPts = rounds.filter(r => r.verdict).map(r => ({ n: r.n, at: r.endedAt, title: r.title, v: (r.verdict.find(x => x.key === t.key) || {}).value }))
      .filter(p => typeof p.v === 'number');
    const box = el('figure', 'rs-chart');
    const head = el('div', 'rs-chart-head');
    const cap = el('figcaption', 'rs-chart-title');
    cap.append(el('b', '', t.label), el('span', 'rs-chart-meta muted', '门槛 ' + op(t.op) + ' ' + num(t.target) + (t.unit ? ' ' + t.unit : '')));
    const readout = createReadout();
    head.append(cap, readout);
    box.append(head);
    if (!allPts.length) { box.append(el('p', 'muted rs-chart-empty', '还没有数据')); return box; }

    const canLog = allPts.every(p => p.v > 0) && t.target > 0;
    const lowerBetter = t.op === '<=';
    const state = keepOf(JSON.stringify([request, 'threshold', t.key]), { log: false, zoom: null, drawn: null });
    if (!canLog) state.log = false;
    const cancelRef = { raf: 0 };
    const allPairs = allPts.map(p => [p.n, p.v]);

    const toolbar = el('div', 'rs-toolbar');
    const replayBtn = makeToolBtn('▶ 重播', '', () => renderPlot('replay'));
    const logBtn = canLog ? makeToolBtn(state.log ? '对数' : '线性', '', () => {
      state.log = !state.log;
      logBtn.textContent = state.log ? '对数' : '线性';
      logBtn.setAttribute('aria-pressed', String(state.log));
      renderPlot('instant');
    }, state.log) : null;
    const zoomBtn = makeToolBtn('框选放大', '', () => {
      zoomBtn.setAttribute('aria-pressed', String(plot.classList.toggle('is-zooming')));
    }, false);
    const resetBtn = makeToolBtn('还原缩放', 'is-reset', () => { state.zoom = null; resetBtn.hidden = true; renderPlot('instant'); });
    resetBtn.hidden = !state.zoom;
    toolbar.append(replayBtn);
    if (logBtn) toolbar.append(logBtn);
    toolbar.append(zoomBtn, resetBtn);
    box.append(toolbar);

    const plot = el('div', 'rs-plot');
    const foot = el('div');   // what the time cursor reads
    box.append(plot, foot);

    function renderPlot(trigger) {
      if (cancelRef.raf) { cancelAnimationFrame(cancelRef.raf); cancelRef.raf = 0; }
      const pts = state.zoom ? allPts.filter(p => p.n >= state.zoom[0] - 0.5 && p.n <= state.zoom[1] + 0.5) : allPts;
      const shown = pts.length >= 2 ? pts : allPts;
      const W = 300, H = 126, L = 38, R = 12, T = 12, B = 22;
      const tr = v => (state.log ? Math.log10(Math.max(1e-9, v)) : v);
      const inv = yv => (state.log ? Math.pow(10, yv) : yv);
      const rawVals = [...shown.map(p => p.v), t.target];
      const vals = rawVals.map(tr);
      let lo = Math.min(...vals), hi = Math.max(...vals);
      if (lo === hi) { lo -= 0.5; hi += 0.5; }
      const pad = (hi - lo) * 0.14; lo -= pad; hi += pad;
      const n0 = shown[0].n, n1 = Math.max(shown[shown.length - 1].n, n0 + 1);
      const x = n => L + (n - n0) / (n1 - n0) * (W - L - R);
      const y = v => T + (hi - tr(v)) / (hi - lo) * (H - T - B);
      const xToData = px => n0 + ((px - L) / (W - L - R)) * (n1 - n0);
      const yToData = py => inv(hi - ((py - T) / (H - T - B)) * (hi - lo));

      const mode = streamMode(trigger, state, allPairs);
      const fromX = mode === 'append' ? x(state.drawn.at) : null;

      const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rs-svg', role: 'img', 'aria-label': t.label + ' 每一轮的数值', 'data-stream': mode });
      const gradUrl = shown.length > 1 ? areaGradient(s, 'var(--rs-s1)', 0.24) : null;
      const clip = dynamicClip(s, L, H);

      const mid = inv((lo + pad + hi - pad) / 2);
      for (const gv of [inv(hi - pad), mid]) s.append(svg('line', { x1: L, x2: W - R, y1: y(gv), y2: y(gv), class: 'rs-grid' }));
      s.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'rs-axis' }));
      for (const v of [inv(lo + pad), inv(hi - pad)]) {
        const lab = svg('text', { x: L - 4, y: y(v) + 3, class: 'rs-tick', 'text-anchor': 'end' });
        lab.textContent = num(v);
        s.append(lab);
      }
      s.append(svg('line', { x1: L, x2: W - R, y1: y(t.target), y2: y(t.target), class: 'rs-target' }));
      for (const c of (cycles || []).filter(c => c.n > 0 && Array.isArray(c.rounds) && c.rounds.length)) {
        const first = Math.min(...c.rounds);
        if (first <= n0 || first > n1) continue;
        const cx = x(first - 0.5);
        s.append(svg('line', { x1: cx, x2: cx, y1: T, y2: H - B, class: 'rs-cycle-cut' }));
        const lab = svg('text', { x: cx + 3, y: T + 8, class: 'rs-tick rs-cycle-n' }); lab.textContent = '第 ' + c.n + ' 个'; s.append(lab);
      }

      const coords = shown.map(p => [x(p.n), y(p.v)]);
      const d = monotonePath(coords);
      let mainPath = null;
      if (shown.length > 1) {
        const areaD = areaPathFromSpline(d, coords, H - B);
        const areaG = svg('g', { 'clip-path': clip.url });
        areaG.append(svg('path', { d: areaD, class: 'rs-area', fill: gradUrl }));
        s.append(areaG);
        mainPath = svg('path', { d, class: 'rs-line' });
        s.append(mainPath);
      }

      const cross = svg('line', { x1: L, x2: L, y1: T, y2: H - B, class: 'rs-cross' });
      const brushRect = svg('rect', { x: L, y: T, width: 0, height: H - T - B, class: 'rs-brush' });
      const focusDot = svg('circle', { cx: L, cy: T, r: 5.8, class: 'rs-focus-dot s1' });
      s.append(brushRect, cross);

      const firstVal = shown[0].v;
      const last = shown[shown.length - 1];
      const dotItems = [];
      for (const p of shown) {
        const pass = lowerBetter ? p.v <= t.target : p.v >= t.target;
        const g = svg('g', { class: 'rs-pt' });
        const px = x(p.n);
        const dotEl = svg('circle', { cx: px, cy: y(p.v), r: 4, class: pass ? 'rs-dot pass' : 'rs-dot' });
        if (mode !== 'static' && !isReducedMotion()) dotEl.style.opacity = '0';
        dotItems.push({ x: px, el: dotEl });
        g.append(svg('circle', { cx: px, cy: y(p.v), r: 12, class: 'rs-hit' }), dotEl);
        const tipTitle = svg('title');
        tipTitle.textContent = '第 ' + p.n + ' 轮「' + p.title + '」：' + num(p.v) + (t.unit ? ' ' + t.unit : '') + (pass ? '，过了' : '，没过');
        g.append(tipTitle);
        const lab = svg('text', { x: px, y: H - 6, class: 'rs-tick', 'text-anchor': 'middle' });
        lab.textContent = String(p.n);
        s.append(g, lab);
      }

      const liveTip = makeLiveTip('s1');
      liveTip.g.setAttribute('transform', `translate(${x(last.n).toFixed(2)} ${y(last.v).toFixed(2)})`);
      s.append(liveTip.g, focusDot);

      const tip = el('div', 'rs-tip');
      tip.setAttribute('aria-hidden', 'true');
      plot.replaceChildren(s, tip);

      const showPoint = e => {
        const px = pointerX(s, e, W);
        if (px == null) return;
        let bestIdx = 0, bestDist = Infinity;
        shown.forEach((p, i) => { const dist = Math.abs(x(p.n) - px); if (dist < bestDist) { bestDist = dist; bestIdx = i; } });
        const best = shown[bestIdx];
        const prevP = bestIdx > 0 ? shown[bestIdx - 1] : null;
        const bx = x(best.n), by = y(best.v), pass = lowerBetter ? best.v <= t.target : best.v >= t.target;
        cross.setAttribute('x1', bx.toFixed(1)); cross.setAttribute('x2', bx.toFixed(1)); cross.classList.add('on');
        focusDot.setAttribute('cx', bx.toFixed(1)); focusDot.setAttribute('cy', by.toFixed(1)); focusDot.classList.add('on');
        const headRow = el('div', 'rs-tip-head');
        headRow.append(el('span', '', '第 ' + best.n + ' 轮'), el('span', pass ? 'rs-tip-ok' : 'rs-tip-miss', pass ? '达标' : '未达标'));
        const valRow = el('div', 'rs-tip-row');
        valRow.append(el('span', 'rs-tip-lbl', t.label), el('span', 'rs-tip-val', num(best.v) + (t.unit ? ' ' + t.unit : '')));
        const nodes = [headRow, valRow];
        if (prevP) {
          const dRow = el('div', 'rs-tip-delta');
          const d = best.v - prevP.v;
          const good = lowerBetter ? d <= 0 : d >= 0;
          dRow.append(el('span', '', '较上轮'), el('span', good ? 'rs-tip-ok' : 'rs-tip-miss', formatDelta(best.v, prevP.v)));
          nodes.push(dRow);
        }
        tip.replaceChildren(...nodes);
        placeTip(tip, bx, W);
      };
      const hideTip = () => { cross.classList.remove('on'); focusDot.classList.remove('on'); tip.classList.remove('on'); };
      s.addEventListener('pointermove', showPoint);
      s.addEventListener('pointerleave', hideTip);
      bindBrush(plot, s, brushRect, {
        L, W, R, T, H, B, xToData,
        onZoom: (a, b) => { zoomBtn.click(); state.zoom = [a, b]; resetBtn.hidden = false; renderPlot('instant'); },
        onReset: () => { if (state.zoom) { state.zoom = null; resetBtn.hidden = true; renderPlot('instant'); } },
      });

      foot.replaceChildren();
      cursor(foot, s, shown.map(p => ({ id: p.n, x: x(p.n), dots: [{ y: y(p.v) }], at: p.at,
        label: '第 ' + p.n + ' 轮', detail: readingOf(p.v) + (t.unit ? ' ' + t.unit : '') })),
      { key: request && JSON.stringify([request, 'threshold', t.key]), title: t.label, top: T, bottom: H - B });

      state.drawn = { pairs: allPairs, at: fromX === null ? n0 : state.drawn.at };
      if (mainPath) {
        readout.classList.toggle('is-live', mode !== 'static' && !isReducedMotion());
        runPathStream({
          pathEl: mainPath,
          clipRect: clip.rect,
          L,
          tipG: liveTip.g,
          fromX,
          duration: mode === 'static' ? 0 : mode === 'append' ? 420 : GROW_MS,
          easing: mode === 'full' ? easeGrow : easeOutCubic,
          cancelRef,
          onProgress: pt => {
            state.drawn.at = xToData(pt.x);
            for (const item of dotItems) item.el.style.opacity = item.x <= pt.x + 1.5 ? '1' : '0';
            updateReadout(readout, yToData(pt.y), yToData(pt.y) - firstVal, t.unit || '', lowerBetter);
          },
          onDone: () => {
            state.drawn.at = allPairs[allPairs.length - 1][0];
            readout.classList.remove('is-live');
            for (const item of dotItems) item.el.style.opacity = '1';
            updateReadout(readout, last.v, shown.length > 1 ? last.v - firstVal : null, t.unit || '', lowerBetter);
            clip.rect.setAttribute('width', String(W - L - R + 4));
          },
        });
      } else {
        readout.classList.remove('is-live');
        for (const item of dotItems) item.el.style.opacity = '1';
        updateReadout(readout, last.v, null, t.unit || '', lowerBetter);
      }
    }

    renderPlot('init');
    growers.set(box, () => renderPlot('replay'));
    return box;
  }

  // ---- Multi-round training curve chart: spline stream, EMA slider, log scale, zoom, replay, Δ tooltip, legend spotlight ----
  function curveChart(name, rounds, label, request, op = null) {
    const allSeries = rounds.filter(r => r.data && r.data.curves && r.data.curves[name]?.length).slice(-4).map((r, i) => ({ r, i, pts: r.data.curves[name] }));
    if (!allSeries.length) return null;
    const title = typeof label === 'string' && label.trim() ? label.trim() : name;
    const lowerBetter = op && op === '<=';
    const canLog = allSeries.every(se => se.pts.every(p => p[1] > 0));
    const latestAll = allSeries[allSeries.length - 1];
    const measured = allSeries.map(se => new Map(se.pts.map(([step, v], i) => [step, { v, at: se.r.data.curveTimes?.[name]?.[i] }])));
    const state = keepOf(JSON.stringify([request, 'curve', name]), { smooth: 0, log: false, zoom: null, locked: null, drawn: null });
    if (!canLog) state.log = false;
    let hoverIdx = -1;
    const cancelRef = { raf: 0 };

    const box = el('figure', 'rs-chart rs-curve');
    const head = el('div', 'rs-chart-head');
    const cap = el('figcaption', 'rs-chart-title');
    cap.append(el('b', '', title));
    const readout = createReadout();
    head.append(cap, readout);
    box.append(head);

    const toolbar = el('div', 'rs-toolbar');
    const replayBtn = makeToolBtn('▶ 重播', '', () => renderPlot('replay'));
    const logBtn = canLog ? makeToolBtn(state.log ? '对数' : '线性', '', () => {
      state.log = !state.log;
      logBtn.textContent = state.log ? '对数' : '线性';
      logBtn.setAttribute('aria-pressed', String(state.log));
      renderPlot('instant');
    }, state.log) : null;
    const zoomBtn = makeToolBtn('框选放大', '', () => {
      zoomBtn.setAttribute('aria-pressed', String(plot.classList.toggle('is-zooming')));
    }, false);
    const resetBtn = makeToolBtn('还原缩放', 'is-reset', () => { state.zoom = null; resetBtn.hidden = true; renderPlot('instant'); });
    resetBtn.hidden = !state.zoom;

    const smoothWrap = el('label', 'rs-smooth');
    smoothWrap.append(el('span', '', '平滑'));
    const smoothRange = el('input', 'rs-smooth-range');
    smoothRange.type = 'range'; smoothRange.min = '0'; smoothRange.max = '90'; smoothRange.step = '5'; smoothRange.value = String(Math.round(state.smooth * 100));
    smoothRange.setAttribute('aria-label', 'EMA 平滑强度');
    const smoothVal = el('span', 'rs-smooth-val', smoothRange.value + '%');
    smoothRange.addEventListener('input', () => {
      state.smooth = Number(smoothRange.value) / 100;
      smoothVal.textContent = smoothRange.value + '%';
      renderPlot('instant');
    });
    smoothWrap.append(smoothRange, smoothVal);

    toolbar.append(replayBtn);
    if (logBtn) toolbar.append(logBtn);
    toolbar.append(zoomBtn, resetBtn, smoothWrap);
    box.append(toolbar);

    const plot = el('div', 'rs-plot');
    const foot = el('div');   // what the time cursor reads
    box.append(plot, foot);

    let legendItems = [];
    let applySpotlightRef = () => {};

    function renderPlot(trigger) {
      if (cancelRef.raf) { cancelAnimationFrame(cancelRef.raf); cancelRef.raf = 0; }
      const W = 300, H = 148, L = 38, R = 12, T = 12, B = 22;
      const tr = v => (state.log ? Math.log10(Math.max(1e-9, v)) : v);
      const inv = yv => (state.log ? Math.pow(10, yv) : yv);

      const viewSeries = allSeries.map(se => {
        const smoothed = smoothEMA(se.pts, state.smooth);
        let rawVis = se.pts, smVis = smoothed;
        if (state.zoom) {
          const [z0, z1] = state.zoom;
          const rF = se.pts.filter(p => p[0] >= z0 && p[0] <= z1);
          const sF = smoothed.filter(p => p[0] >= z0 && p[0] <= z1);
          if (rF.length >= 2 && sF.length >= 2) { rawVis = rF; smVis = sF; }
        }
        return { se, rawVis, smVis, slot: 's' + (se.i + 1) };
      });

      const xs = viewSeries.flatMap(vs => vs.smVis.map(p => p[0]));
      const rawYs = viewSeries.flatMap(vs => (state.smooth > 0 ? vs.rawVis : vs.smVis).map(p => tr(p[1])));
      const x0 = Math.min(...xs), x1 = Math.max(...xs);
      let lo = Math.min(...rawYs), hi = Math.max(...rawYs);
      if (lo === hi) { lo -= 0.5; hi += 0.5; }
      const pad = (hi - lo) * 0.1; lo -= pad; hi += pad;
      const x = v => L + (v - x0) / ((x1 - x0) || 1) * (W - L - R);
      const y = v => T + (hi - tr(v)) / (hi - lo) * (H - T - B);
      const xToData = px => x0 + ((px - L) / (W - L - R)) * (x1 - x0);
      const yToData = py => inv(hi - ((py - T) / (H - T - B)) * (hi - lo));

      const mode = streamMode(trigger, state, latestAll.pts, latestAll.r.n);
      const fromX = mode === 'append' ? x(state.drawn.at) : null;

      const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rs-svg', role: 'img', 'aria-label': title + (/[\u4e00-\u9fff]$/.test(title) ? '' : ' ') + '曲线，最近几轮叠在一起', 'data-stream': mode });
      const latestVS = viewSeries[viewSeries.length - 1];
      const latestGrad = latestVS.smVis.length > 1 ? areaGradient(s, 'var(--rs-' + latestVS.slot + ')', 0.2) : null;
      const clip = dynamicClip(s, L, H);

      const mid = inv((lo + pad + hi - pad) / 2);
      for (const gv of [inv(hi - pad), mid]) s.append(svg('line', { x1: L, x2: W - R, y1: y(gv), y2: y(gv), class: 'rs-grid' }));
      s.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'rs-axis' }));
      for (const v of [inv(lo + pad), inv(hi - pad)]) {
        const lab = svg('text', { x: L - 4, y: y(v) + 3, class: 'rs-tick', 'text-anchor': 'end' });
        lab.textContent = num(v);
        s.append(lab);
      }
      const startTick = svg('text', { x: L, y: H - 6, class: 'rs-tick', 'text-anchor': 'start' });
      startTick.textContent = num(x0);
      const endTick = svg('text', { x: W - R, y: H - 6, class: 'rs-tick', 'text-anchor': 'end' });
      endTick.textContent = num(x1) + ' 步';
      s.append(startTick, endTick);

      const brushRect = svg('rect', { x: L, y: T, width: 0, height: H - T - B, class: 'rs-brush' });
      const cross = svg('line', { x1: L, x2: L, y1: T, y2: H - B, class: 'rs-cross' });
      s.append(brushRect, cross);

      const rendered = [], veiled = [];
      let areaEl = null, mainPath = null, liveTip = null;
      for (const vs of viewSeries) {
        const isLatest = vs === latestVS;
        const smCoords = vs.smVis.map(p => [x(p[0]), y(p[1])]);
        const d = monotonePath(smCoords);
        let ghostEl = null;
        if (state.smooth > 0) {
          const rawPts = vs.rawVis.map(p => x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join(' ');
          ghostEl = svg('polyline', { points: rawPts, class: 'rs-ghost ' + vs.slot });
          s.append(ghostEl);
        }
        if (isLatest && latestGrad && smCoords.length > 1) {
          areaEl = svg('path', { d: areaPathFromSpline(d, smCoords, H - B), class: 'rs-area', fill: latestGrad });
          const areaG = svg('g', { 'clip-path': clip.url });
          areaG.append(areaEl);
          s.append(areaG);
        }
        const pathEl = svg('path', { d, class: 'rs-series ' + vs.slot + (isLatest ? ' is-latest' : '') });
        const tipTitle = svg('title');
        tipTitle.textContent = '第 ' + vs.se.r.n + ' 轮：最后 ' + num(vs.smVis[vs.smVis.length - 1][1]);
        pathEl.append(tipTitle);
        s.append(pathEl);
        if (mode === 'full' && !isLatest) { pathEl.setAttribute('clip-path', clip.url); veiled.push(pathEl); }   // the earlier rounds grow along with it
        if (mode === 'full' && ghostEl) { ghostEl.setAttribute('clip-path', clip.url); veiled.push(ghostEl); }
        if (isLatest) {
          mainPath = pathEl;
          liveTip = makeLiveTip(vs.slot);
          const lp = smCoords[smCoords.length - 1];
          liveTip.g.setAttribute('transform', `translate(${lp[0].toFixed(2)} ${lp[1].toFixed(2)})`);
          s.append(liveTip.g);
        }
        const focusDot = svg('circle', { cx: L, cy: T, r: 4, class: 'rs-focus-dot ' + vs.slot });
        s.append(focusDot);
        rendered.push({ vs, pathEl, ghostEl, focusDot });
      }

      const tip = el('div', 'rs-tip');
      tip.setAttribute('aria-hidden', 'true');
      plot.replaceChildren(s, tip);

      applySpotlightRef = () => {
        const locked = allSeries.findIndex(se => se.r.n === state.locked);
        const active = hoverIdx >= 0 ? hoverIdx : locked;
        rendered.forEach((item, idx) => {
          const on = active >= 0 && idx === active;
          const dim = active >= 0 && idx !== active;
          item.pathEl.classList.toggle('is-focus', on);
          item.pathEl.classList.toggle('is-dim', dim);
          item.ghostEl?.classList.toggle('is-dim', dim);
          const kEl = legendItems[idx];
          if (kEl) {
            kEl.classList.toggle('is-active', on);
            kEl.classList.toggle('is-dim', dim);
            kEl.setAttribute('aria-pressed', String(idx === locked));
          }
        });
        const dimLatest = active >= 0 && active !== rendered.length - 1;
        areaEl?.classList.toggle('is-dim', dimLatest);
        liveTip?.g.classList.toggle('is-dim', dimLatest);
      };
      applySpotlightRef();

      const nearest = (pts, targetX) => {
        let best = pts[0], bd = Infinity;
        for (const p of pts) { const dist = Math.abs(p[0] - targetX); if (dist < bd) { bd = dist; best = p; } }
        // a round that stopped earlier has no value here: past its ends (by more than half a sample) nothing is shown for it
        const first = pts[0][0], last = pts[pts.length - 1][0], half = (last - first) / (pts.length - 1 || 1) / 2;
        return targetX < first - half || targetX > last + half ? null : best;
      };
      const showCurve = e => {
        const px = pointerX(s, e, W);
        if (px == null) return;
        const clampedX = Math.max(L, Math.min(W - R, px));
        const dataX = xToData(clampedX);
        cross.setAttribute('x1', clampedX.toFixed(1)); cross.setAttribute('x2', clampedX.toFixed(1)); cross.classList.add('on');
        const headRow = el('div', 'rs-tip-head');
        headRow.append(el('span', '', num(dataX) + ' 步'));
        const rows = [];
        const snapped = [];
        rendered.forEach(item => {
          const pt = nearest(item.vs.smVis, dataX);
          snapped.push(pt);
          item.focusDot.classList.toggle('on', Boolean(pt));
          if (pt) { item.focusDot.setAttribute('cx', x(pt[0]).toFixed(1)); item.focusDot.setAttribute('cy', y(pt[1]).toFixed(1)); }
          const r = el('div', 'rs-tip-row');
          const lbl = el('span', 'rs-tip-lbl');
          lbl.append(el('i', 'rs-swatch ' + item.vs.slot), document.createTextNode('第 ' + item.vs.se.r.n + ' 轮'));
          r.append(lbl, el('span', 'rs-tip-val', pt ? num(pt[1]) : '—'));
          rows.push(r);
        });
        const nodes = [headRow, ...rows];
        const [before, now] = snapped.slice(-2);
        if (before && now) {
          const curV = now[1], prevV = before[1], mark = judged(curV - prevV, lowerBetter);
          const dRow = el('div', 'rs-tip-delta');
          dRow.append(el('span', '', '较上轮 Δ'), el('span', mark === 'good' ? 'rs-tip-ok' : mark === 'bad' ? 'rs-tip-miss' : '', formatDelta(curV, prevV)));
          nodes.push(dRow);
        }
        tip.replaceChildren(...nodes);
        placeTip(tip, clampedX, W);
      };
      const hideCurve = () => {
        cross.classList.remove('on');
        tip.classList.remove('on');
        rendered.forEach(item => item.focusDot.classList.remove('on'));
      };
      s.addEventListener('pointermove', showCurve);
      s.addEventListener('pointerleave', hideCurve);
      bindBrush(plot, s, brushRect, {
        L, W, R, T, H, B, xToData,
        onZoom: (a, b) => { zoomBtn.click(); state.zoom = [a, b]; resetBtn.hidden = false; renderPlot('instant'); },
        onReset: () => { if (state.zoom) { state.zoom = null; resetBtn.hidden = true; renderPlot('instant'); } },
      });

      const lastVal = latestVS.smVis[latestVS.smVis.length - 1][1];
      const prevRoundVal = viewSeries.length >= 2 ? viewSeries[viewSeries.length - 2].smVis.slice(-1)[0][1] : latestVS.smVis[0][1];
      // the cursor reads what was measured, also while the lines are smoothed
      foot.replaceChildren();
      cursor(foot, s, [...new Set(viewSeries.flatMap(vs => vs.rawVis.map(p => p[0])))].sort((a, b) => a - b).map(step => {
        const dots = [];
        const detail = allSeries.map((se, i) => {
          const p = measured[i].get(step);
          if (p) dots.push({ y: y(p.v), color: 'var(--rs-s' + (i + 1) + ')' });
          const at = timestamp(p?.at);
          return '第 ' + se.r.n + ' 轮 ' + (p ? readingOf(p.v) + (at ? '（' + at + '）' : '') : '—');
        }).join(' · ');
        return { id: step, x: x(step), dots, label: '第 ' + step + ' 步', detail };
      }), { key: request && JSON.stringify([request, 'curve', name]), title, top: T, bottom: H - B });

      state.drawn = { pairs: latestAll.pts, round: latestAll.r.n, at: fromX === null ? latestVS.smVis[0][0] : state.drawn.at };
      if (mainPath) {
        readout.classList.toggle('is-live', mode !== 'static' && !isReducedMotion());
        runPathStream({
          pathEl: mainPath,
          clipRect: clip.rect,
          L,
          tipG: liveTip?.g,
          fromX,
          duration: mode === 'static' ? 0 : mode === 'append' ? 460 : GROW_MS,
          easing: mode === 'full' ? easeGrow : easeOutCubic,
          cancelRef,
          onProgress: pt => {
            state.drawn.at = xToData(pt.x);
            const v = yToData(pt.y);
            updateReadout(readout, v, v - prevRoundVal, '', lowerBetter);
          },
          onDone: () => {
            state.drawn.at = latestAll.pts[latestAll.pts.length - 1][0];
            for (const n of veiled) n.removeAttribute('clip-path');
            readout.classList.remove('is-live');
            updateReadout(readout, lastVal, viewSeries.length >= 2 || latestVS.smVis.length >= 2 ? lastVal - prevRoundVal : null, '', lowerBetter);
            clip.rect.setAttribute('width', String(W - L - R + 4));
          },
        });
      } else {
        readout.classList.remove('is-live');
        updateReadout(readout, lastVal, null, '', lowerBetter);
      }
    }

    if (allSeries.length > 1) {
      const legend = el('div', 'rs-legend');
      allSeries.forEach((se, idx) => {
        const slot = 's' + (se.i + 1);
        const k = el('button', 'rs-key');
        k.type = 'button';
        k.setAttribute('aria-pressed', 'false');
        k.append(el('i', 'rs-swatch ' + slot), document.createTextNode('第 ' + se.r.n + ' 轮'));
        k.addEventListener('pointerenter', () => { hoverIdx = idx; applySpotlightRef(); });
        k.addEventListener('pointerleave', () => { hoverIdx = -1; applySpotlightRef(); });
        k.addEventListener('click', () => { state.locked = state.locked === se.r.n ? null : se.r.n; applySpotlightRef(); });
        legendItems.push(k);
        legend.append(k);
      });
      renderPlot('init');
      box.append(legend);
    } else {
      renderPlot('init');
    }
    growers.set(box, () => renderPlot('replay'));
    return box;
  }

  // Every time the page with the charts is opened each line grows from its first point again (2026-12-23 用户：「每次打开时能否自然长出」).
  // A chart further down waits until it is scrolled to; until then its lines are not shown (.is-seed).
  const growers = new WeakMap();
  let watcher = null;
  function grow(root) {
    if (!root || isReducedMotion() || typeof IntersectionObserver !== 'function') return;
    watcher?.disconnect();
    watcher = new IntersectionObserver((seen, io) => {
      let order = 0;
      for (const { target, isIntersecting } of seen) {
        if (!isIntersecting) continue;
        io.unobserve(target);
        setTimeout(() => {
          target.classList.remove('is-seed');
          // growing draws the plot anew: one already being read (keyboard focus, a finger on it) is left as it stands
          if (target.isConnected && !target.matches(':focus-within, :active')) growers.get(target)?.();
        }, 140 * order++);
      }
    }, { threshold: .3 });
    for (const box of root.querySelectorAll('.rs-chart')) if (growers.has(box)) { box.classList.add('is-seed'); watcher.observe(box); }
  }

  function panel(thresholds, rounds, cycles = [], curveLabels = {}, request) {
    const done = rounds.filter(r => r.verdict);
    if (!done.length) return null;
    const charts = el('section', 'rs-charts');
    for (const t of thresholds) charts.append(thresholdChart(t, done, cycles, request));
    const names = [...new Set(done.flatMap(r => Object.keys(r.data?.curves || {})))].slice(0, 2);
    for (const name of names) {
      const curve = curveChart(name, done, curveLabels && curveLabels[name], request, thresholds.find(t => t.key === name)?.op);
      if (curve) charts.append(curve);
    }
    return charts.childElementCount ? charts : null;
  }

  // ---- 研究循环：一层里一轮接一轮，方向卡住时回头再来，一次回头开一个新的大循环 -----------------------------------------------------
  const NAMES = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Gemini', deepseek: 'DeepSeek', kimi: 'Kimi', grok: 'Grok', glm: 'GLM' };
  const who = p => NAMES[p] || (p ? String(p) : 'AI');
  const button = (text, cls, onClick, disabled = false) => { const b = el('button', cls, text); b.type = 'button'; b.disabled = disabled; b.addEventListener('click', onClick); return b; };
  const VERDICT = { tune: '留在这一层接着调', survey: '回调研层', floor: '回到别的楼层', stop: '先停下，重新定目标' };
  const span = rounds => { const a = Math.min(...rounds), b = Math.max(...rounds); return a === b ? '第 ' + a + ' 轮' : '第 ' + a + '–' + b + ' 轮'; };
  // The acceptance thresholds name the round, not whichever metric the script wrote first (the 3rd CartPole run headed its best
  // round with the default group's number while the gate was on another metric).
  const bestWords = (best, thresholds = []) => {
    if (!best) return '还没有成绩';
    const metrics = best.metrics || {};
    const gated = (thresholds || []).filter(t => t && Object.hasOwn(metrics, t.key));
    const keys = gated.length ? gated.map(t => t.key).slice(0, 2) : Object.keys(best.gap || {}).filter(k => Object.hasOwn(metrics, k)).slice(0, 2);
    const label = k => (gated.find(t => t.key === k) || {}).label || k;
    if (!keys.length) keys.push(...Object.keys(metrics).slice(0, 2));
    const vals = keys.map(k => label(k) + ' ' + num(metrics[k]) + (best.gap && typeof best.gap[k] === 'number' ? (best.gap[k] > 0 ? '（离门槛差 ' + num(best.gap[k]) + '）' : '（过了门槛）') : ''));
    return '最好是第 ' + best.round + ' 轮' + (vals.length ? '：' + vals.join('，') : '');
  };

  // 会审记录：规划出方案，点评逐条提意见，规划逐条回复；关键分歧等你二选一。只显示文字，不执行任何内容
  function review(r, { onChoice = null } = {}) {
    if (!r || !Array.isArray(r.items)) return null;
    const box = el('div', 'rs-review');
    const head = el('div', 'rs-review-head', who(r.planner) + ' 出方案 · ' + who(r.critic) + ' 点评');
    box.append(head);
    if (r.standIn) box.append(el('p', 'muted rs-review-note', '这次 Gemini 没连上，由 ' + who(r.critic) + ' 代替点评。'));
    if (!r.items.length) box.append(el('p', 'muted', '点评没有提意见。'));
    for (const it of r.items) {
      const row = el('div', 'rs-review-item' + (it.key ? ' key' : ''));
      row.append(el('div', 'rs-review-point', (it.key ? '关键 · ' : '') + (it.point || '')));
      row.append(el('p', '', who(r.critic) + (it.stance === 'agree' ? ' 同意：' : ' 反对：') + (it.reason || '')));
      if (it.reply) row.append(el('p', '', who(r.planner) + (it.reply === 'adopt' ? ' 采纳' : ' 不采纳') + (it.replyReason ? '：' + it.replyReason : '')));
      const split = it.key && it.stance === 'disagree' && it.reply === 'reject';
      if (split && it.choice) row.append(el('p', 'rs-review-choice', '你选了 ' + who(it.choice === 'planner' ? r.planner : r.critic) + ' 的意见'));
      else if (split && onChoice) {
        const bar = el('div', 'rs-actions');
        const pick = (side, name) => { const b = button('听 ' + who(name) + ' 的', 'secondary small', () => onChoice !== true && onChoice(it.id, side)); b.dataset.reviewItem = it.id; b.dataset.side = side; return b; };
        bar.append(pick('planner', r.planner), pick('critic', r.critic));   // onChoice: true 只画按钮，由页面按 data-review-item 接住点击
        row.append(el('p', 'rs-review-choice', '两边说不到一起，等你选一个'), bar);
      }
      box.append(row);
    }
    return box;
  }

  // 研究循环图：现在是第几个大循环、每个大循环有哪几轮、为什么回头、最好成绩离门槛多远；上面是「可能该回头」那盏灯
  function cycles(v, { onPivot = null, onChoice = null, compact = false } = {}) {
    const list = Array.isArray(v && v.cycles) ? v.cycles.filter(c => c && Array.isArray(c.rounds)) : [];
    const pivot = v && v.pivot;
    if (!list.length && !pivot) return null;
    const root = el('section', 'rs-cycles');
    if (pivot) {
      const card = el('div', 'rs-pivot ' + pivot.status);
      card.append(el('div', 'tag', '可能该回头'), el('p', '', pivot.words || ''));
      const d = pivot.verdict;
      if (pivot.status === 'judging') card.append(el('p', 'muted', '规划和这一层的专家正在商量怎么走……'));
      else if (d) {
        card.append(el('p', 'rs-pivot-verdict', '建议' + (VERDICT[d.kind] || '') + (d.question ? '：' + d.question : '')));
        if (d.reason) card.append(el('p', 'muted', '理由：' + d.reason));
      }
      if (pivot.status === 'asked' && onPivot) {
        const bar = el('div', 'rs-actions');
        if (d) bar.append(button(d.kind !== 'tune' ? '同意，照建议回头' : '照建议做', 'primary small', () => onPivot(pivot.id, true)),
          button('先照原样继续', 'link', () => onPivot(pivot.id, false)));
        else {   // 会审中断、还没有建议：只能照原样继续
          card.append(el('p', 'muted', '这次没商量出建议，可以先照原样继续。'));
          bar.append(button('先照原样继续', 'secondary small', () => onPivot(pivot.id, false)));
        }
        card.append(bar);
      } else if (pivot.status === 'accepted') card.append(el('p', 'muted', '你同意了，正在照建议做。'));
      else if (pivot.status === 'declined') card.append(el('p', 'muted', '你选择照原样继续。'));
      const rv = review(pivot.review, { onChoice });
      if (rv) { const more = el('details', 'rs-cycle-more'); more.append(el('summary', '', '会审记录'), rv); card.append(more); }
      root.append(card);
    }
    if (list.length) {
      const now = list[list.length - 1];
      const head = el('div', 'rs-cycles-head');
      head.append(el('b', '', '研究循环'), el('span', 'muted', '　现在是第 ' + now.n + ' 个大循环'));
      root.append(head);
      // 一条横轨：每个大循环一段，长短按轮数，段里每轮一个点，最好的那轮实心
      const track = el('div', 'rs-track');
      track.setAttribute('aria-hidden', 'true');
      for (const c of list) {
        const seg = el('span', 'rs-seg' + (c === now ? ' now' : ''));
        seg.style.flexGrow = String(Math.max(1, c.rounds.length));
        for (const n of c.rounds) seg.append(el('i', c.best && c.best.round === n ? 'best' : ''));
        seg.append(el('small', '', c.n === 0 ? '接手前' : '第 ' + c.n + ' 个'));
        track.append(seg);
      }
      root.append(track);
      const shown = compact && list.length > 3 ? list.slice(-3) : list;
      const rows = el('div', 'rs-cycle-rows');
      if (shown.length < list.length) {
        const older = el('details', 'rs-cycle-older');
        older.append(el('summary', '', '更早的 ' + (list.length - shown.length) + ' 个大循环'));
        for (const c of list.slice(0, list.length - shown.length)) older.append(cycleRow(c));
        rows.append(older);
      }
      for (const c of shown) rows.append(cycleRow(c));
      root.append(rows);
    }
    return root;

    function cycleRow(c) {
      const row = el('div', 'rs-cycle' + (c === list[list.length - 1] ? ' now' : ''));
      const top = el('div', 'rs-cycle-top');
      top.append(el('b', '', c.n === 0 ? '接手前' : '第 ' + c.n + ' 个大循环'), el('span', 'muted', c.rounds.length ? span(c.rounds) : '还没开始'));
      row.append(top, el('p', '', bestWords(c.best, v.roadmap?.thresholds)));
      if (c.reason || c.verdict || c.review) {
        const why = el('details', 'rs-cycle-more');
        why.append(el('summary', '', '为什么回头：' + (c.reason || '看会审记录')));
        if (c.verdict && c.verdict.reason) why.append(el('p', '', c.verdict.reason));
        const rv = review(c.review);
        if (rv) why.append(rv);
        row.append(why);
      }
      return row;
    }
  }

  function methodology(m) {
    // (7th CartPole run) 「研究模式未声明 · 40bf635d」: neither an undeclared mode nor the design's internal fingerprint means
    // anything to the reader, so the card says the mode only when one was declared and never shows the fingerprint
    if (!m || !(m.studyMode && m.studyMode !== 'unspecified' || m.ablation || m.splits || m.controls || m.contractIssues.length || m.outcomes.length || m.deviations || m.surprises)) return null;
    const card = el('section', 'card');
    card.append(el('h3', '', '方法论与质量摘要'));
    const line = (text, warn = false) => card.append(el('p', warn ? 'error' : 'note', text));
    const mode = ({ explore: '探索性研究', confirm: '验证性研究' })[m.studyMode];
    if (mode) line(mode);
    if (m.splits) line('数据划分 · ' + (Number.isInteger(m.splits.round) ? '第 ' + m.splits.round + ' 轮 · ' : '') + ({ disjoint: '清单无交集', overlap: '存在重叠', incomplete: '清单不完整' })[m.splits.status] +
      (m.splits.temporalLeak ? ' · 时间窗口交叉' : ''), m.splits.status === 'overlap');
    if (m.controls) line('对照通过 ' + m.controls.passed + ' 项，失活 ' + m.controls.failed + ' 项', Boolean(m.controls.failed));
    for (const [key, n] of Object.entries(m.replicates || {})) line(key + ' · ' + n.totalRows + ' 条观测，' + n.independentN + ' 个独立实体');
    for (const o of m.outcomes) line(o.hypothesis + ' · ' + o.status + ' · ' + o.reason);
    if (m.deviations) line('设计偏离 · ' + m.deviations);
    if (m.surprises) line('意外发现 · ' + m.surprises);
    for (const issue of m.contractIssues) line((m.contractActive ? '当前拦截 · ' : '最近一次拦截 · ') + issue.message, true);
    if (m.ablation) line('对比实验已完成 ' + m.ablation.completed + ' / ' + m.ablation.total +
      (m.ablation.missing.length ? ' · 尚缺 ' + m.ablation.missing.join('、') : ''));
    return card;
  }

  window.ResearchCharts = { grow, cursor, afterDrag, methodology, panel, thresholdChart, curveChart, cycles, review };
})();

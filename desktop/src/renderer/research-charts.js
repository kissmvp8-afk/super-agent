// Identical read-only plots on the desktop and the paired phone.
(() => {
  const SVG = 'http://www.w3.org/2000/svg';
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const svg = (tag, attrs = {}) => { const e = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v)); return e; };
  const num = n => (typeof n !== 'number' ? '—' : Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(4))));
  const op = o => (o === '<=' ? '≤' : '≥');
  // One threshold across the rounds: a dot per round (filled when it passed), a line through them, the threshold as a dashed line.
  function thresholdChart(t, rounds, cycles = []) {
    const pts = rounds.filter(r => r.verdict).map(r => ({ n: r.n, title: r.title, v: (r.verdict.find(x => x.key === t.key) || {}).value }))
      .filter(p => typeof p.v === 'number');
    const box = el('figure', 'rs-chart');
    const cap = el('figcaption', 'rs-chart-title');
    cap.append(el('b', '', t.label), el('span', 'muted', '　门槛 ' + op(t.op) + ' ' + num(t.target) + (t.unit ? ' ' + t.unit : '')));
    box.append(cap);
    if (!pts.length) { box.append(el('p', 'muted rs-chart-empty', '还没有数据')); return box; }
    const W = 300, H = 120, L = 34, R = 10, T = 10, B = 22;
    const vals = [...pts.map(p => p.v), t.target];
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.12; lo -= pad; hi += pad;
    const n0 = pts[0].n, n1 = Math.max(pts[pts.length - 1].n, n0 + 1);
    const x = n => L + (n - n0) / (n1 - n0) * (W - L - R);
    const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rs-svg', role: 'img', 'aria-label': t.label + ' 每一轮的数值' });
    s.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'rs-axis' }));
    for (const v of [lo + pad, hi - pad]) {
      const lab = svg('text', { x: L - 4, y: y(v) + 3, class: 'rs-tick', 'text-anchor': 'end' }); lab.textContent = num(v); s.append(lab);
    }
    s.append(svg('line', { x1: L, x2: W - R, y1: y(t.target), y2: y(t.target), class: 'rs-target' }));
    // 大循环的分界：每个大循环从它的第一轮前开始，竖一条细线，标上「第 n 个」
    for (const c of (cycles || []).filter(c => c.n > 0 && Array.isArray(c.rounds) && c.rounds.length)) {
      const first = Math.min(...c.rounds);
      if (first <= n0 || first > n1) continue;
      const cx = x(first - 0.5);
      s.append(svg('line', { x1: cx, x2: cx, y1: T, y2: H - B, class: 'rs-cycle-cut' }));
      const lab = svg('text', { x: cx + 3, y: T + 8, class: 'rs-tick rs-cycle-n' }); lab.textContent = '第 ' + c.n + ' 个'; s.append(lab);
    }
    if (pts.length > 1) {
      const polyPts = pts.map(p => x(p.n) + ',' + y(p.v)).join(' ');
      const areaPts = `${x(pts[0].n)},${H - B} ${polyPts} ${x(pts[pts.length - 1].n)},${H - B}`;
      s.append(svg('polygon', { points: areaPts, class: 'rs-area', fill: 'var(--rs-s1)' }));
      s.append(svg('polyline', { points: polyPts, class: 'rs-line' }));
    }
    for (const p of pts) {
      const pass = t.op === '<=' ? p.v <= t.target : p.v >= t.target;
      const g = svg('g', { class: 'rs-pt' });
      g.append(svg('circle', { cx: x(p.n), cy: y(p.v), r: 12, class: 'rs-hit' }), svg('circle', { cx: x(p.n), cy: y(p.v), r: 4.5, class: pass ? 'rs-dot pass' : 'rs-dot' }));
      const tip = svg('title'); tip.textContent = '第 ' + p.n + ' 轮「' + p.title + '」：' + num(p.v) + (t.unit ? ' ' + t.unit : '') + (pass ? '，过了' : '，没过');
      g.append(tip);
      const lab = svg('text', { x: x(p.n), y: H - 6, class: 'rs-tick', 'text-anchor': 'middle' }); lab.textContent = String(p.n);
      s.append(g, lab);
    }
    const last = pts[pts.length - 1];   // the latest value, labelled directly
    const lv = svg('text', { x: Math.min(x(last.n) + 7, W - R), y: y(last.v) - 7, class: 'rs-value', 'text-anchor': x(last.n) > W - 50 ? 'end' : 'start' });
    lv.textContent = num(last.v);
    s.append(lv);
    box.append(s);
    return box;
  }

  // One curve (reward...) of the last few rounds over each other: at most four rounds, a fixed colour per round slot.
  // label: the curve's readable name from the computer (metric-names.js curveLabels), else its key
  function curveChart(name, rounds, label) {
    const series = rounds.filter(r => r.data && r.data.curves && r.data.curves[name]?.length).slice(-4).map((r, i) => ({ r, i, pts: r.data.curves[name] }));
    if (!series.length) return null;
    const box = el('figure', 'rs-chart rs-curve');
    const title = typeof label === 'string' && label.trim() ? label.trim() : name;
    box.append(el('figcaption', 'rs-chart-title', title));
    const W = 300, H = 140, L = 34, R = 10, T = 10, B = 22;
    const xs = series.flatMap(s => s.pts.map(p => p[0])), ys = series.flatMap(s => s.pts.map(p => p[1]));
    const x0 = Math.min(...xs), x1 = Math.max(...xs) || x0 + 1;
    let lo = Math.min(...ys), hi = Math.max(...ys); if (lo === hi) { lo -= 1; hi += 1; }
    const x = v => L + (v - x0) / ((x1 - x0) || 1) * (W - L - R);
    const y = v => T + (hi - v) / (hi - lo) * (H - T - B);
    const s = svg('svg', { viewBox: `0 0 ${W} ${H}`, class: 'rs-svg', role: 'img', 'aria-label': title + (/[\u4e00-\u9fff]$/.test(title) ? '' : ' ') + '曲线，最近几轮叠在一起' });
    s.append(svg('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'rs-axis' }));
    for (const v of [lo, hi]) { const lab = svg('text', { x: L - 4, y: y(v) + 3, class: 'rs-tick', 'text-anchor': 'end' }); lab.textContent = num(v); s.append(lab); }
    const end = svg('text', { x: W - R, y: H - 6, class: 'rs-tick', 'text-anchor': 'end' }); end.textContent = num(x1) + ' 步'; s.append(end);
    for (const se of series) {
      const line = svg('polyline', { points: se.pts.map(p => x(p[0]).toFixed(1) + ',' + y(p[1]).toFixed(1)).join(' '), class: 'rs-series s' + (se.i + 1) });
      const tip = svg('title'); tip.textContent = '第 ' + se.r.n + ' 轮：最后 ' + num(se.pts[se.pts.length - 1][1]); line.append(tip);
      s.append(line);
    }
    box.append(s);
    if (series.length > 1) {
      const legend = el('div', 'rs-legend');
      for (const se of series) { const k = el('span', 'rs-key'); k.append(el('i', 'rs-swatch s' + (se.i + 1)), document.createTextNode('第 ' + se.r.n + ' 轮')); legend.append(k); }
      box.append(legend);
    }
    return box;
  }

  function panel(thresholds, rounds, cycles = [], curveLabels = {}) {
    const done = rounds.filter(r => r.verdict);
    if (!done.length) return null;
    const charts = el('section', 'rs-charts');
    for (const t of thresholds) charts.append(thresholdChart(t, done, cycles));
    const names = [...new Set(done.flatMap(r => Object.keys(r.data?.curves || {})))].slice(0, 2);
    for (const name of names) {
      const curve = curveChart(name, done, curveLabels && curveLabels[name]);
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
    if (m.splits) line('数据划分 · ' + ({ disjoint: '清单无交集', overlap: '存在重叠', incomplete: '清单不完整' })[m.splits.status] +
      (m.splits.temporalLeak ? ' · 时间窗口交叉' : ''), m.splits.status === 'overlap');
    if (m.controls) line('对照通过 ' + m.controls.passed + ' 项，失活 ' + m.controls.failed + ' 项', Boolean(m.controls.failed));
    for (const [key, n] of Object.entries(m.replicates || {})) line(key + ' · ' + n.totalRows + ' 条观测，' + n.independentN + ' 个独立实体');
    for (const o of m.outcomes) line(o.hypothesis + ' · ' + o.status + ' · ' + o.reason);
    if (m.deviations) line('设计偏离 · ' + m.deviations);
    if (m.surprises) line('意外发现 · ' + m.surprises);
    for (const issue of m.contractIssues) line((m.contractActive ? '当前拦截 · ' : '最近一次拦截 · ') + issue.message, true);
    if (m.ablation) line('消融已完成 ' + m.ablation.completed + ' / ' + m.ablation.total +
      (m.ablation.missing.length ? ' · 尚缺 ' + m.ablation.missing.join('、') : ''));
    return card;
  }

  window.ResearchCharts = { methodology, panel, thresholdChart, curveChart, cycles, review };
})();

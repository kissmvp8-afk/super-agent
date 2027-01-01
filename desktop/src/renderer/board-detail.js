// 白板导图的「详情」画成图（2026-12-15 用户：「点开某个模块能显示出具体内容，显示的内容要根据模块的等级来定：点层级模块显示这一层在
// 干什么，点下几级的模块显示具体在干什么；要做好可视化，不能就显示一堆文本，做一个动画之类的」）。
//   步骤 → 「具体在干什么」：按细节的 data 画（floor-steps.js fact 的 data）：验收环和轮次点、文件卡、参数格（和同层其他几路不一样的那几项
//          高亮，写出别的路是多少）、指标条对门槛、字数大数字和引用点、问题卡、候选方案卡（推荐的那张金边）
//   层和项目不在这里画：点层打开步骤树（step-flow.js）。手机的步骤抽屉也用这一份（mobile/tree.js）。
// 动画只动 transform / opacity 和环的描边（CSS 在 board-detail.css 的 .wbd-*）；数字从 0 数上去（Motion.calm() 时直接到终点）。
// 纯函数 paramDiff、ringDash 可在 node 里测（test/board-map.test.js）。
(function () {
  const AI = /^(Claude|Codex|Gemini|Grok|GLM|Kimi|DeepSeek|MiniMax)/;

  // The settings of one lane against the other lanes of the same floor: which keys differ, and what the others used.
  // pairs [[k, v]], others [[[k, v]]] → [{ k, v, diff: bool, else: 'v2 / v3' }]
  function paramDiff(pairs, others) {
    const rest = (others || []).map(p => new Map(p || []));
    return (pairs || []).map(([k, v]) => {
      const seen = rest.filter(m => m.has(k)).map(m => String(m.get(k)));
      const diff = seen.length > 0 && seen.some(x => x !== String(v));
      const alt = [...new Set(seen.filter(x => x !== String(v)))].slice(0, 3);
      return { k, v: String(v), diff, ...(alt.length ? { else: alt.join(' / ') } : {}) };
    });
  }
  // A ring of radius r filled to n / of: stroke-dasharray and the offset to animate from.
  function ringDash(n, of, r) {
    const c = 2 * Math.PI * r, k = of > 0 ? Math.max(0, Math.min(1, n / of)) : 0;
    return { c: Math.round(c * 100) / 100, on: Math.round(c * k * 100) / 100 };
  }
  // Where a value sits between 0 and the larger of value and target (bars): 0..1 for both.
  function barSpan(value, target) {
    const top = Math.max(Math.abs(value), Math.abs(target ?? 0)) * 1.15 || 1;
    return { v: Math.min(1, Math.abs(value) / top), t: target == null ? null : Math.min(1, Math.abs(target) / top) };
  }

  if (typeof document === 'undefined') { if (typeof module !== 'undefined') module.exports = { paramDiff, ringDash, barSpan }; return; }

  const NS = 'http://www.w3.org/2000/svg';
  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }
  function svg(tag, attrs) { const e = document.createElementNS(NS, tag); for (const k in attrs) e.setAttribute(k, attrs[k]); return e; }

  // A ring with a number in it; the arc draws itself (CSS .wbd-ring-arc) to n / of.
  function ring(n, of, size, label) {
    const r = size / 2 - 5, d = ringDash(n || 0, of, r);
    const box = el('div', 'wbd-ring');
    box.style.width = box.style.height = size + 'px';
    const s = svg('svg', { width: size, height: size, viewBox: '0 0 ' + size + ' ' + size, 'aria-hidden': 'true' });
    s.append(svg('circle', { class: 'wbd-ring-track', cx: size / 2, cy: size / 2, r }),
      svg('circle', { class: 'wbd-ring-arc', cx: size / 2, cy: size / 2, r, 'stroke-dasharray': d.on + ' ' + d.c, style: '--c:' + d.c + 'px', transform: 'rotate(-90 ' + size / 2 + ' ' + size / 2 + ')' }));
    const mid = el('div', 'wbd-ring-mid');
    mid.append(count(n == null ? '—' : n), el('small', null, '/ ' + of + (label ? ' ' + label : '')));
    box.append(s, mid);
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', (n == null ? '—' : n) + ' / ' + of + (label || ''));
    return box;
  }
  // A number that counts up when it shows (see play()).
  function count(v, cls) {
    const b = el('b', 'wbd-num' + (cls ? ' ' + cls : ''), String(v));
    if (typeof v === 'number' && Number.isFinite(v) && v > 0) b.dataset.count = String(v);
    return b;
  }
  function who(name) {
    const m = AI.exec(String(name || ''));
    const a = el('span', 'wbd-who');
    const face = el('span', 'wbd-face', m ? null : String(name || '?').slice(0, 1));
    if (m) window.AiFace.fill(face, m[1]);
    a.append(face, el('span', null, name));
    return a;
  }
  function section(title, ...kids) {
    const s = el('section', 'wbd-sec');
    if (title) s.append(el('h4', null, title));
    s.append(...kids.filter(Boolean));
    return s;
  }

  // ---- 步骤：具体在干什么 --------------------------------------------------------------------------------------------------------
  const HEADLINE = new Set(['要做', '方案', '推荐']);
  function factView(f, n, siblings) {
    const d = f.data, text = f.full || f.v;
    if (d?.kind === 'ratio') {
      const box = el('div', 'wbd-ratio');
      const dots = el('div', 'wbd-rounds');
      for (let i = 1; i <= Math.min(d.round || 1, 6); i++) dots.append(el('span', 'wbd-dot' + (i === d.round ? ' now' : ''), String(i)));
      const say = el('div', 'wbd-ratio-say');
      say.append(el('b', null, d.n == null ? '等检查' : d.n === d.of ? '全部通过' : '还差 ' + (d.of - d.n) + ' 条'), el('span', null, (d.round || 1) > 1 ? '第 ' + d.round + ' 轮' : '第一轮'), dots);
      if (d.n == null) { const big = el('div', 'wbd-big'); big.append(count(d.of), el('small', null, '条标准，还没查')); box.append(big, say); }
      else box.append(ring(d.n, d.of, 64, '条'), say);
      return section(f.k, box);
    }
    if (d?.kind === 'chips') {
      const box = el('div', 'wbd-chips' + (f.k === '文件' ? ' files' : ''));
      d.items.forEach((x, i) => { const c = el('span', 'wbd-chip', String(x)); c.style.setProperty('--i', i); box.append(c); });
      return section(f.k, box);
    }
    if (d?.kind === 'pairs') {
      const grid = el('div', 'wbd-params');
      const diff = paramDiff(d.items, siblings);
      diff.forEach((p, i) => {
        const t = el('div', 'wbd-param' + (p.diff ? ' diff' : ''));
        t.style.setProperty('--i', i);
        t.append(el('span', 'wbd-param-k', p.k), el('b', 'wbd-param-v', p.v));
        if (p.else) t.append(el('span', 'wbd-param-else', '别的路 ' + p.else));
        grid.append(t);
      });
      return section(f.k + (diff.some(p => p.diff) ? ' · 高亮的是这一路和别的路不一样的' : ''), grid);
    }
    if (d?.kind === 'bars') {
      const box = el('div', 'wbd-bars');
      d.items.forEach((b, i) => {
        const span = barSpan(b.value, b.target);
        const r = el('div', 'wbd-bar ' + (b.pass ? 'pass' : 'miss'));
        r.style.setProperty('--i', i);
        const lane = el('span', 'wbd-bar-lane');
        const fill = el('span', 'wbd-bar-fill');
        fill.style.setProperty('--k', span.v);
        lane.append(fill);
        if (span.t != null) { const m = el('span', 'wbd-bar-gate'); m.style.left = (span.t * 100) + '%'; m.title = '门槛 ' + b.op + ' ' + b.target; lane.append(m); }
        r.append(el('span', 'wbd-bar-k', b.label), lane, el('b', null, String(+Number(b.value).toPrecision(4)) + (b.target != null ? (b.pass ? ' ✓' : ' ✗') : '')));
        box.append(r);
      });
      return section(f.k + ' · 竖线是门槛', box);
    }
    if (d?.kind === 'size') {
      const box = el('div', 'wbd-size');
      if (d.chars) { const big = el('div', 'wbd-big'); big.append(count(d.chars), el('small', null, '字')); box.append(big); }
      const marks = (k, m, cls) => { if (!m) return null; const r = el('div', 'wbd-marks'); r.append(el('span', null, k)); for (let i = 0; i < Math.min(m, 24); i++) { const x = el('i', cls); x.style.setProperty('--i', i); r.append(x); } r.append(el('b', null, String(m))); return r; };
      box.append(...[marks('引用文献', d.refs, 'ref'), marks('用到实测', d.measured, 'fact')].filter(Boolean));
      return section(f.k, box);
    }
    if (d?.kind === 'list') {
      const box = el('div', 'wbd-issues' + (d.bad ? ' bad' : ''));
      d.items.forEach((x, i) => { const c = el('div', 'wbd-issue', x); c.style.setProperty('--i', i); box.append(c); });
      return section(f.k, box);
    }
    if (d?.kind === 'options') {
      const box = el('div', 'wbd-options');
      d.items.forEach((o, i) => { const c = el('div', 'wbd-option' + (o.chosen ? ' chosen' : '')); c.style.setProperty('--i', i); c.append(el('b', null, o.title)); if (o.chosen) c.append(el('span', 'wbd-stamp', '推荐')); box.append(c); });
      return section(f.k, box);
    }
    if (HEADLINE.has(f.k)) return section(f.k, el('p', 'wbd-quote', text));
    if (f.k === '改了') { const p = el('p', 'wbd-change'); p.append(el('span', 'wbd-change-mark', '±'), document.createTextNode(text)); return section(f.k, p); }
    if (f.k === '写的' || f.k === '审稿' || f.k === '复核') { const row = el('div', 'wbd-whos'); const [a, ...rest] = String(text).split(/[：·]/); row.append(who(a.trim())); if (rest.length) row.append(el('span', 'wbd-note', rest.join('·').trim())); return section(f.k, row); }
    return section(f.k, el('p', 'wbd-text', text));
  }
  // 卡在哪：断线图；能在这里重试的给那一个按钮（BoardDetail.onMend，电脑和手机各自接）
  function troubleView(t) {
    const mend = window.BoardDetail.onMend, can = mend && !t.running && (t.remote || !window.BoardDetail.phone);
    return window.TroubleFigure.card({ t, small: true, onGo: can ? () => mend(t) : null,
      heal: t.mending ? { words: 'AI 正在诊断和修复', only: true } : t.running ? { words: '正在再试', only: true } : t.at ? { words: '软件会自动再试' } : null });
  }
  function liveView(st) {
    const lv = st && st.live && typeof st.live === 'object' ? st.live : null;
    if (!lv) return null;
    const stepText = typeof lv.step === 'string' ? lv.step.trim() : '';
    const basisText = typeof lv.basis === 'string' ? lv.basis.trim() : '';
    const actionText = typeof lv.action === 'string' && lv.action.trim() && lv.action.trim() !== stepText ? lv.action.trim() : '';
    const whoText = typeof lv.who === 'string' ? lv.who.trim() : '';
    const trail = Array.isArray(lv.trail) ? lv.trail.filter(x => x && x.label) : [];
    if (!stepText && !basisText && !actionText && !trail.length) return null;
    const box = el('div', 'wbd-live' + (st.state === 'done' ? ' is-done' : ''));
    if (stepText || whoText || actionText) {
      const head = el('div', 'wbd-live-head' + (!actionText && stepText === st.name ? ' is-same' : ''));
      if (stepText) head.append(el('b', 'wbd-live-step', stepText));
      if (whoText) head.append(el('span', 'wbd-live-who', whoText));
      if (actionText) head.append(el('span', 'wbd-live-action', actionText));
      box.append(head);
    }
    if (basisText) box.append(el('p', 'wbd-live-basis', basisText));
    if (trail.length) {
      const list = el('div', 'wbd-live-trail');
      for (const item of trail) {
        const s = ['done', 'doing', 'todo'].includes(item.state) ? item.state : 'todo';
        const row = el('div', 'wbd-live-sub s-' + s);
        const body = el('div', 'wbd-live-sub-body');
        body.append(el('span', 'wbd-live-sub-label', item.label + (item.who ? ' · ' + item.who : '')));
        if (item.basis) body.append(el('span', 'wbd-live-sub-basis', item.basis));
        row.append(el('i', 'wbd-live-dot'), body);
        list.append(row);
      }
      box.append(list);
    }
    return section(st.state === 'done' ? '判断过程与依据' : '正在做什么 · 判断依据', box);
  }
  function stepView(n, ctx) {
    const st = n.step, out = [];
    const liveSec = liveView(st);
    const meta = el('div', 'wbd-meta');
    if (st.who) meta.append(who(st.who));
    if (st.state === 'doing' && st.progressLabel && !liveSec) meta.append(el('span', 'wbd-now', st.progressLabel));
    if (n.lane) meta.append(el('span', 'wbd-lanepill' + (n.state === 'doing' && n.floor.steps.swarmLive ? ' live' : ''), '⬢ 蜂群' + (n.floor.steps.swarmScope ? ' · ' + n.floor.steps.swarmScope : '')));
    if (ctx.when) meta.append(el('span', 'wbd-when', ctx.when));
    if (meta.childElementCount) out.push(meta);
    if (liveSec) out.push(liveSec);
    if (st.trouble && window.TroubleFigure) out.push(troubleView(st.trouble));
    const LIVE_FACT_KEYS = new Set(['当前子步', '判断依据', '查证依据']);
    // the other lanes' settings of this floor, for 参数 against them
    const siblings = (n.floor.steps.steps || []).filter(s => s !== st && s.lane && n.lane).map(s => (s.facts || []).find(f => f.data?.kind === 'pairs')?.data.items).filter(Boolean);
    for (const f of (st.facts || []).filter(f => f && f.v && (!liveSec || !LIVE_FACT_KEYS.has(f.k)))) out.push(factView(f, n, siblings));
    if (!liveSec && (!st.facts || !st.facts.length)) out.push(el('p', 'wbd-empty', st.state === 'todo' ? '还没开始，开始后这里会写出它具体在做什么。' : '这一步没有更多记录。'));
    if (st.tag) out.push(section('只给这一步', el('span', 'wbd-tag', st.tag)));
    return out;
  }
  // Numbers count up, from 0, as the 详情 comes in.
  function play(box) {
    const M = window.Motion;
    if (!M || M.calm()) return;
    const dur = M.ms('draw');
    for (const b of box.querySelectorAll('[data-count]')) {
      const to = Number(b.dataset.count), t0 = performance.now();
      const step = t => { const k = Math.min(1, (t - t0) / dur), e = 1 - Math.pow(1 - k, 3); b.textContent = String(Math.round(to * e)); if (k < 1 && b.isConnected) requestAnimationFrame(step); };
      b.textContent = '0';
      requestAnimationFrame(step);
    }
  }

  // n: a 导图 node; ctx: { live, when }. → the 详情's body nodes (the head and the buttons stay in board.js).
  function render(n, ctx = {}) {
    const kids = stepView(n, ctx);
    const body = el('div', 'wbd ' + 'k-' + n.kind);
    kids.forEach((k, i) => { if (k) { k.style.setProperty('--n', i); body.append(k); } });
    requestAnimationFrame(() => play(body));
    return body;
  }

  window.BoardDetail = { render, paramDiff, ringDash, barSpan };
})();

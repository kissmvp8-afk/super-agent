'use strict';
// 并行过程卡（2026-12-23，用户给的录屏：「这个是我最想要的交互」）。一件事拆成几路同时做时，聊天室里只有这一张卡：问题、拆成几路、
// 每一路正在做的步骤一行行长出来，做完收成一行结论，最后写出带编号理由的答案。
// 2026-12-24 用户「以后汇报都用这个吧」：一件接一件做的活也是它，一步一行（run.serial）；总管汇报进度、列安排的 :::steps 也画成它。
//
//   RunCard.show(key, run, ctx) -> 卡片元素。同一个 key 一直是同一个元素，只补上新长出来的部分；第一次见到时已经在跑或做完的，直接画好不放动画
//   RunCard.slot(key)           重画聊天室时占个位置；RunCard.place(host, old, put) 由 AnswerView.swap 调，把卡片原样挪过去
//   RunCard.folded(run, saidAt, pinned) 做完以后你又说了别的：折成一行；点开过的（pinned）不再自动折。run.past：后面接着的一张已经在讲它了，也折
//   RunCard.told(request, id, at) / newest(request)   哪条回答刚汇报过这件事：同一件事只有最新那张开着
//   RunCard.plan(title, rows, idle?)   一份安排 → run（没有账可查的 :::steps），一步都没动时右上角写 idle；rows：[{ name, state, tag?, note? }]
//
// run（run-lanes.js 给，电脑和手机同一份）：{ title, sub, question, state: 'plan'|'run'|'write'|'done'|'stopped'|'failed', words?, startedAt, endedAt?,
//   unit, sources, tokens?, canStop?, full?, lanes: [{ id, title, ai?, state: 'busy'|'ask'|'wait'|'done'|'dropped'|'failed', startedAt?, endedAt?, end?, canDrop?,
//   earlier?, took?, tag?, steps: [{ id, icon, text, state: 'now'|'done'|'bad', more?: 点开看的长文字, scores?: [{ k, n }] 五分制 }] }], serial?, waits?, plain?, from?, answer?: { title, lead, points: [{ text, lane? }] } }
//   一路上还可以有：say 正在写的话和动作（live-words.js of 给的一份，之后由 hear 接着长）、fig 直接画出来的图（run-figures.js）、keep 做完也开着；
//   步骤的 fold：整段原文只露两行，点开看全
//   RunCard.hear(message)       频道 work:words 的一条：正在写的那几个字直接长在卡上。写多长都只占四行（手机三行），旧的往上滚走，点开看全文
//   RunCard.trace(request, series)   训练新打出来的数：曲线接着长；卡上还没有这条曲线时返回 false
// ctx：stop() 停下 / go() 接着做 / drop(lane) 先放下这一路 / ask() 接着问 / read() 看全文 / fold(yes) 折起或点开 / near() 聊天是不是在最底下 / follow() 滚到最底下
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.RunCard = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const ICON = {
    search: '<circle cx="7" cy="7" r="4.2"/><path d="M10.2 10.2 14 14"/>',
    read: '<rect x="2.5" y="2" width="11" height="12" rx="2"/><path d="M5.3 5.5h5.4M5.3 8h5.4M5.3 10.5h3"/>',
    web: '<circle cx="8" cy="8" r="6"/><path d="M2 8h12M8 2c2.2 2 2.2 10 0 12M8 2c-2.2 2-2.2 10 0 12"/>',
    think: '<path d="M5.8 11.2a4.4 4.4 0 1 1 4.4 0v1.1H5.8zM6.6 14.2h2.8"/>',
    table: '<rect x="2" y="2.5" width="12" height="11" rx="2"/><path d="M2 6.2h12M6.4 6.2v7.3"/>',
    check: '<path d="M8 1.8 13 4v3.8c0 3-2 5.2-5 6.4-3-1.2-5-3.4-5-6.4V4z"/><path d="m5.8 8 1.6 1.6L10.4 6.5"/>',
    retry: '<path d="M2.6 8a5.4 5.4 0 1 0 1.8-4M2.6 2.2v2.6h2.6"/>',
    alert: '<circle cx="8" cy="8" r="6"/><path d="M8 4.8v3.8M8 11v.2"/>',
    code: '<path d="M5.5 4.5 2 8l3.5 3.5M10.5 4.5 14 8l-3.5 3.5"/>',
    test: '<path d="M6 2v4.2L2.9 12a1.4 1.4 0 0 0 1.2 2h7.8a1.4 1.4 0 0 0 1.2-2L10 6.2V2M5 2h6M4.6 9.6h6.8"/>',
    write: '<path d="m3 13 .7-3L10.6 3a1.4 1.4 0 0 1 2.4 2L6 12.2z"/>',
    fork: '<path d="M8 14V9M8 9C8 6 4 7 4 3M8 9c0-3 4-2 4-6M2.4 4.6 4 3l1.6 1.6M10.4 4.6 12 3l1.6 1.6"/>',
    more: '<path d="M3 8h.1M8 8h.1M13 8h.1"/>',
    list: '<path d="M6 4h7.5M6 8h7.5M6 12h7.5M2.6 4h.1M2.6 8h.1M2.6 12h.1"/>',
    ask: '<circle cx="8" cy="8" r="6"/><path d="M6.4 6.3a1.7 1.7 0 1 1 2.3 1.6c-.5.2-.7.5-.7 1M8 11v.2"/>',
    go: '<path d="m6 3.5 4.5 4.5L6 12.5"/>',
  };
  const STATES = { plan: '在分工', write: '在写结论', done: '做好了', stopped: '已停下', failed: '没做成' };
  const NOISE = '查比算看写试找读对核度续航价修页表账单录图月';
  const SHOWN = 5;   // steps kept in sight per lane; the ones before fold into 「前面做了 N 步」

  // ---- 纯函数（单测用）
  const secs = ms => { const s = Math.max(0, Math.round((Number(ms) || 0) / 1000)); return s < 60 ? s + ' 秒' : s < 3600 ? Math.floor(s / 60) + ' 分' + (s % 60 ? ' ' + s % 60 + ' 秒' : '') : Math.floor(s / 3600) + ' 小时 ' + Math.floor(s % 3600 / 60) + ' 分'; };
  const short = n => { n = Math.max(0, Number(n) || 0); return n < 1000 ? String(Math.round(n)) : n < 1e6 ? (n / 1e3).toFixed(1) + 'k' : (n / 1e6).toFixed(1) + 'M'; };
  const over = run => ['done', 'stopped', 'failed'].includes(run?.state);
  const chipOf = run => {
    if (run.words) return run.words;
    if (run.state !== 'run') return STATES[run.state] || '';
    const n = (run.lanes || []).filter(l => l.state === 'busy').length;
    return n ? n + ' 路在跑' : '在汇总';
  };
  // 折起来的一行：「调研 · 3 路 · 15 个来源 · 2 分 14 秒」
  const oneLine = run => [run.title, (run.lanes || []).length + (run.serial ? ' 步' : ' 路'), run.sources ? run.sources + ' ' + (run.unit === '来源' ? '个来源' : run.unit) : '',
    run.endedAt && run.startedAt ? secs(run.endedAt - run.startedAt) : ''].filter(Boolean).join(' · ');
  const folded = (run, saidAt, pinned) => Boolean(run && !pinned && (run.past || (run.state === 'done' && run.endedAt && saidAt > run.endedAt)));
  const open = state => ['busy', 'wait', 'ask'].includes(state);   // not over: what is under it stays in sight
  const told = new Map();   // request -> { id, at }
  const tell = (request, id, at) => { const was = told.get(request), first = !was || (was.id !== id && at > was.at); if (first) told.set(request, { id, at }); return first; };
  function plan(title, rows, idle = '') {
    const through = rows.filter(r => r.state === 'done').length, all = rows.length && through === rows.length;
    return { plain: true, serial: true, icon: 'list', title: title || '安排', question: title || '安排', state: all ? 'done' : 'run', words: idle && rows.every(r => r.state === 'wait') ? idle : through + ' / ' + rows.length,
      lanes: rows.map((r, i) => ({ id: 'p' + i, title: r.name, state: r.state, ...(r.tag ? { tag: r.tag } : {}), steps: r.note ? [{ id: 'n', icon: 'more', text: r.note, state: 'done' }] : [] })) };
  }
  // what is in sight of a lane's steps, and how many are not
  function visible(lane) {
    const steps = Array.isArray(lane.steps) ? lane.steps : [], hide = steps.some(s => s.fold) ? 0 : Math.max(0, steps.length - SHOWN);
    return { earlier: hide + (Number(lane.earlier) || 0), steps: steps.slice(hide) };
  }

  // ---- 正在写的话和动作（live-words.js）：page 开着时一直在这里长，卡片重新算过、挪过地方都接得上
  const heard = new Map();
  function adopt(e) {   // the part of it that came with the whole card
    let h = heard.get(e.id);
    if (!h) {
      heard.set(e.id, h = { id: e.id, rows: new Map(), before: e.before || 0, p: -1, cut: 0, words: '', over: false });
      if (heard.size > 80) heard.delete(heard.keys().next().value);
    }
    for (const r of e.rows || []) { const was = h.rows.get(r.id); if (!was || (was.state === 'now' && r.state !== 'now')) h.rows.set(r.id, r); }
    if (e.p > h.p || (e.p === h.p && e.cut + e.words.length > h.cut + h.words.length)) Object.assign(h, { p: e.p, cut: e.cut, words: e.words });
    return h;
  }
  function take(m) {
    const h = heard.get(m.id) || adopt({ id: m.id, p: -1, cut: 0, words: '' });
    for (const r of m.rows || []) h.rows.set(r.id, r);
    if (m.over) h.over = true;
    if (m.p === undefined || m.p < h.p) return h;
    if (m.p > h.p) Object.assign(h, { p: m.p, cut: m.at, words: '' });
    const at = m.at - h.cut;
    if (at < 0) Object.assign(h, { cut: m.at, words: m.add });
    else if (at <= h.words.length) h.words = h.words.slice(0, at) + m.add;
    else Object.assign(h, { cut: m.at, words: m.add });   // what came before was missed; the next whole card brings it
    return h;
  }
  // how much more of it is written out in this frame: steady, faster only when a whole passage has come at once
  const pace = left => Math.min(left, Math.max(1, Math.min(6, Math.ceil(left / 8)), Math.floor(left / 90)));
  // the rounds in sight: the best one and the last four; the rest open at a tap
  const chosen = items => { const last = new Set(items.slice(-4)); return items.filter(r => r.best || last.has(r)); };
  const show4 = v => (Math.abs(v) >= 1000 ? String(Math.round(v)) : String(+v.toPrecision(3)));
  if (typeof document === 'undefined') return { secs, short, chipOf, oneLine, folded, visible, over, told: tell, newest: r => told.get(r)?.id ?? null, plan, ICON, adopt, take, pace, chosen };

  // ---- 画
  const live = new Map();
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const pic = html => { const t = document.createElement('template'); t.innerHTML = html; return t.content.firstChild; };
  const icon = n => pic('<svg viewBox="0 0 16 16" class="rn-i" aria-hidden="true">' + (ICON[n] || ICON.more) + '</svg>');
  const TICK = () => pic('<svg viewBox="0 0 16 16" class="rn-disc" aria-hidden="true"><circle cx="8" cy="8" r="7"/><path d="m4.9 8.2 2.1 2.1 4.1-4.4"/></svg>');
  const REST = () => pic('<svg viewBox="0 0 16 16" class="rn-disc" aria-hidden="true"><circle cx="8" cy="8" r="7"/><path d="M6.2 5.4v5.2M9.8 5.4v5.2"/></svg>');
  const SPIN = () => pic('<svg viewBox="0 0 16 16" class="rn-spin" aria-hidden="true"><circle cx="8" cy="8" r="6"/><path d="M8 2a6 6 0 0 1 6 6"/></svg>');
  const elbow = h => pic('<svg class="rn-elbow" viewBox="0 0 15 ' + h + '" aria-hidden="true"><path pathLength="1" d="M0 0V' + (h - 8) + 'Q0 ' + h + ' 8 ' + h + 'H12"/></svg>');
  const words = s => (typeof Intl.Segmenter === 'function' ? [...new Intl.Segmenter('zh', { granularity: 'word' }).segment(s)].map(x => x.segment) : [...s]);
  const LATER = () => pic('<svg viewBox="0 0 16 16" class="rn-spin rn-later-ring" aria-hidden="true"><circle cx="8" cy="8" r="6"/></svg>');
  const mark = { wait: LATER, busy: SPIN, done: TICK, dropped: REST, failed: () => icon('alert'), ask: () => icon('ask') };

  // 对话里可以同时有好几张在跑的卡（2026-12-25）：滚出视线的和折起来的不动、不走表、来了新进展先记着，快滚到它时一次补上
  const cardOf = new WeakMap();
  const eye = typeof IntersectionObserver === 'function' ? new IntersectionObserver(seen => { for (const e of seen) cardOf.get(e.target)?.look(e.isIntersecting); }, { rootMargin: '240px', scrollMargin: '240px' }) : null;
  // every card is in the same room: whether that is at its end is read once for all that change together, before the first of them does
  let atEnd = null, following = null;
  function roomAtEnd(ctx) {
    if (atEnd === null) { atEnd = Boolean(ctx.near?.()); setTimeout(() => { atEnd = null; }); }
    return atEnd;
  }

  // a passage whose two lines hide more can be opened; how much fits is known only once it is laid out
  const folds = typeof ResizeObserver === 'function' ? new ResizeObserver(all => { for (const { target: t } of all) t._fits?.(t.scrollHeight > t.clientHeight + 2); }) : null;
  const calm = () => !window.Motion || window.Motion.calm() || document.hidden;

  // 正在写的话的小窗：高度最多四行，新字在底下出来，旧字滚上去、在顶上淡掉；点一下看全文（框里自己滚）
  class Talk {
    constructor() {
      this.el = el('div', 'rn-talk'); this.who = el('span', 'rn-who'); this.box = el('div', 'rn-talk-box'); this.text = document.createTextNode('');
      const p = this.p = el('p'); p.append(this.text, el('i', 'rn-caret')); this.box.append(p); this.el.append(this.who, this.box);
      this.box.tabIndex = 0; this.box.setAttribute('role', 'button'); this.box.setAttribute('aria-expanded', 'false'); this.box.title = '点一下看全文';
      const flip = () => { if (getSelection()?.toString()) return; const yes = this.el.classList.toggle('is-read'); this.box.setAttribute('aria-expanded', String(yes)); this.pin = true; this.top = 0; this.fit(); };
      this.box.addEventListener('click', flip); this.box.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } });
      this.box.addEventListener('scroll', () => {   // you scrolled up to read: it stays there until you are back at the end
        if (!this.el.classList.contains('is-read')) return;
        const at = this.box.scrollTop; if (at < this.top - 2) this.pin = false; else if (this.box.scrollHeight - at - this.box.clientHeight < 24) this.pin = true; this.top = at; }, { passive: true });
      this.pin = true; this.top = 0; this.p_ = -1; this.shown = 0; this.high = 0;
      folds?.observe(p); p._fits = () => this.fit();
    }
    fit() {
      const css = getComputedStyle(this.box), line = parseFloat(css.lineHeight) || 20, high = this.p.offsetHeight, most = this.el.classList.contains('is-read') ? 320 : line * (Number(css.getPropertyValue('--rn-lines')) || 4);
      const grew = high - this.high; this.high = high;
      if (!high) return;
      this.box.style.height = Math.min(high, most) + 'px';
      this.el.classList.toggle('is-full', high > most + 2);
      if (this.pin) this.box.scrollTop = high;
      if (most < 320 && high > most + 2 && grew > 0 && grew < line * 3 && !this.whole) window.Motion?.animate(this.p, [{ translate: '0 ' + grew + 'px' }, { translate: '0 0' }], { duration: 'base', easing: 'out' });
    }
    set(h, name, at_once) {
      this.h = h; this.who.hidden = !name;
      if (name && this.who._t !== name) { this.who._t = name; window.AiFace?.fill(this.who, name); this.who.title = name; }
      this.el.classList.toggle('is-over', h.over);
      const cur = this.text.data, all = h.words;
      if (this.p_ !== h.p || this.cut !== h.cut || !all.startsWith(cur)) {
        const same = this.p_ === h.p && this.cut === h.cut ? [...cur].findIndex((c, i) => c !== all[i]) : 0;   // reworded from here on
        this.p_ = h.p; this.cut = h.cut; this.text.data = same > 0 ? all.slice(0, cur.length < same ? cur.length : same) : '';
      }
      if (at_once || calm()) { this.whole = true; this.text.data = all; this.fit(); this.whole = false; } else this.run();
    }
    run() {
      if (this.raf) return;
      const step = () => {
        this.raf = 0;
        const from = this.text.length, left = this.h.words.length - from;
        if (left <= 0 || !this.el.isConnected) return;
        this.text.appendData(this.h.words.slice(from, from + pace(left)));
        this.raf = requestAnimationFrame(step);
      };
      this.raf = requestAnimationFrame(step);
    }
  }

  // ---- 图（run-figures.js）
  const share = v => (Math.max(0, Math.min(1, v)) * 100).toFixed(2) + '%';
  const svg = (tag, at) => { const n = document.createElementNS('http://www.w3.org/2000/svg', tag); for (const [k, v] of Object.entries(at)) n.setAttribute(k, v); return n; };
  const FIGS = {
    curve(host, f) {
      const pts = f.points, last = pts.at(-1), vals = pts.map(p => p[1]).concat(f.target ?? []), lo = Math.min(...vals), hi = Math.max(...vals), pad = (hi - lo || Math.abs(hi) || 1) * .08;
      const x = v => (v - pts[0][0]) / (last[0] - pts[0][0] || 1), y = v => (hi + pad - v) / (hi - lo + pad * 2);
      let n = host._curve;
      if (!n) {
        n = host._curve = { top: el('div', 'rn-read'), plot: el('div', 'rn-curve'), pic: svg('svg', { viewBox: '0 0 100 100', preserveAspectRatio: 'none', 'aria-hidden': 'true' }), line: svg('polyline', {}), goal: el('span', 'rn-goal'), dot: el('i', 'rn-dot') };
        n.pic.append(n.line); n.plot.append(n.goal, n.pic, n.dot); host.append(n.top, n.plot);
      }
      n.top.replaceChildren(f.label + ' ', el('b', '', show4(last[1])), f.unit ? ' ' + f.unit : '', el('span', '', '第 ' + show4(last[0]) + ' 步'));
      n.line.setAttribute('points', pts.map(p => (x(p[0]) * 100).toFixed(2) + ',' + (y(p[1]) * 100).toFixed(2)).join(' '));
      n.dot.style.left = share(x(last[0])); n.dot.style.top = share(y(last[1]));
      n.goal.hidden = f.target === undefined; if (f.target !== undefined) { n.goal.style.top = share(y(f.target)); n.goal.textContent = '目标 ' + show4(f.target); }
      n.plot.setAttribute('role', 'img'); n.plot.setAttribute('aria-label', f.label + '，现在 ' + show4(last[1]) + (f.unit || '') + (f.target === undefined ? '' : '，目标 ' + show4(f.target)));
    },
    rounds(host, f) {
      const vals = f.items.map(r => r.v).concat(f.target ?? [], 0), lo = Math.min(...vals), hi = Math.max(...vals), at = v => (v - lo) / (hi - lo || 1), near = host._all ? f.items : chosen(f.items), more = f.items.length - near.length;
      const rows = near.map(r => bar(r.n ? '第 ' + r.n + ' 轮' : '基线', r.title, at(r.v), show4(r.v), r.best ? 'best' : r.pass ? 'pass' : '', f.target === undefined ? null : at(f.target), r.best ? '最好' : ''));
      const read = el('div', 'rn-read'); read.append((f.label || '成绩') + (f.unit ? '（' + f.unit + '）' : ''), ...(f.target === undefined ? [] : [el('span', 'rn-key', '目标 ' + show4(f.target))]));
      host.replaceChildren(read, ...rows);
      if (more > 0) { const b = el('button', 'rn-rest', '还有 ' + more + ' 轮'); b.type = 'button'; b.addEventListener('click', () => { host._all = true; FIGS.rounds(host, f); }); host.append(b); }
    },
    marks(host, f) {
      host.replaceChildren(...f.items.map(t => { const vals = [t.v, t.target ?? 0, 0], lo = Math.min(...vals), hi = Math.max(...vals) * 1.15 || 1, at = v => (v - lo) / (hi - lo || 1);
        return bar(t.label, '', at(t.v), show4(t.v) + (t.unit ? ' ' + t.unit : ''), t.pass ? 'best' : 'miss', t.target === undefined ? null : at(t.target), t.target === undefined ? '' : (t.pass ? '过了 ' : '没到 ') + show4(t.target)); }));
    },
    ways(host, f) {
      host.replaceChildren(...f.items.map(o => { const d = el('div', 'rn-way' + (o.rec ? ' rec' : '')), h = el('b', '', o.title); if (o.rec) h.append(el('em', '', '推荐')); d.append(h); if (o.what) d.append(two(el('span', 'rn-two', o.what))); return d; }));
    },
  };
  function bar(name, about, at, value, cls, goal, note) {
    const r = el('div', 'rn-bar ' + cls), track = el('i'), fill = el('u'), n = el('span', '', name); n.title = name + (about ? ' · ' + about : ''); if (about) n.append(el('small', '', ' · ' + about));
    fill.style.width = share(at); track.append(fill);
    if (goal !== null) { const g = el('s'); g.style.left = share(goal); track.append(g); }
    r.append(n, track, el('b', '', value), el('em', '', note)); return r;
  }
  // two lines, all of it at a tap
  function two(node) {
    node._fits = more => { if (!node.classList.contains('is-read')) node.classList.toggle('rn-tap', more); };
    folds?.observe(node);
    node.addEventListener('click', () => { if (node.classList.contains('rn-tap')) unfold(node); });
    return node;
  }
  function unfold(node, holder = node) {
    const was = node.offsetHeight, yes = holder.classList.toggle('is-read'), now = node.offsetHeight;
    window.Motion?.animate(node, [{ height: was + 'px' }, { height: now + 'px' }], { duration: 'slow', easing: 'out' });
    return yes;
  }

  class Card {
    constructor() {
      this.el = el('section', 'rn-card'); this.away = false; cardOf.set(this.el, this); requestAnimationFrame(() => eye?.observe(this.el));   // by then it is on the page
      this.lanes = new Map(); this.quiet = true;
      const line = this.line = el('button', 'rn-one'); line.type = 'button';
      line.append(this.slotOf('rn-ic', TICK()), this.lineText = el('span', 'rn-one-text'), icon('go'));
      line.addEventListener('click', () => this.ctx.fold?.(false));
      this.body = el('div', 'rn-body'); const box = el('div', 'rn-box'); this.body.append(box);
      const head = el('header', 'rn-top'), name = el('div', 'rn-name');
      name.append(this.title = el('b'), this.sub = el('span'));
      this.chip = el('span', 'rn-chip'); this.chip.setAttribute('role', 'status'); this.chip.append(el('i'), this.chipText = el('b'));
      head.append(this.badge = el('span', 'rn-badge'), name, this.chip);
      this.sheet = el('div', 'rn-sheet');
      const q = el('div', 'rn-row rn-first'), ql = el('button', 'rn-line rn-q'); ql.type = 'button'; ql.title = '打开这条任务'; ql.append(el('span', 'rn-ic'), this.question = el('span', 'rn-tx'), icon('go')); ql.addEventListener('click', () => this.ctx.read?.()); q.append(ql); this.sheet.append(q);
      const foot = el('footer', 'rn-foot'); this.nums = ['用时', '来源', 'Token'].map(n => { const d = el('div', 'rn-num', n); const b = el('b'); d.append(b); foot.append(d); d._b = b; return d; });
      this.more = el('button', 'rn-full', '看全文'); this.more.type = 'button'; this.more.addEventListener('click', () => this.ctx.read?.());
      this.act = el('button', 'rn-act'); this.act.type = 'button'; this.act.addEventListener('click', () => this.press());
      foot.append(this.more, this.act);
      box.append(head, this.sheet, foot); this.el.append(line, this.body);
      this.el.addEventListener('animationend', e => { if (e.animationName === 'rn-grow') e.target.classList.remove('rn-new'); });
    }
    slotOf(cls, node) { const s = el('span', cls); s.append(node); return s; }
    // a node that has just come in: it opens its own height, so the card grows instead of jumping
    grow(into, inner, cls = '') { const g = el('div', 'rn-grow ' + cls + (this.quiet ? '' : ' rn-new')); g.append(inner); into.append(g); return g; }
    put(slot, node) {
      const old = [...slot.children].at(-1);
      for (const o of [...slot.children]) if (o !== old) o.remove();
      slot.append(node);
      if (this.quiet || !old) { old?.remove(); return; }
      const M = window.Motion, away = M?.animate(old, [{ opacity: 1 }, { opacity: 0 }], { duration: 'fast', easing: 'in' });
      M?.animate(node, [{ opacity: 0, scale: .4 }, { opacity: 1, scale: 1 }], { duration: 'slow', easing: 'spring' });
      if (away) away.finished.then(() => old.remove(), () => old.remove()); else old.remove();
    }
    // words that come into focus; busy ones carry a light passing over them
    say(node, text, busy = false) {
      if (node._t !== text) {
        node._t = text; const t = el('span', 'rn-w', text); node.replaceChildren(t);
        if (!this.quiet) window.Motion?.animate(t, [{ opacity: 0, filter: 'blur(5px)' }, { opacity: 1, filter: 'blur(0)' }], { duration: 'slow', easing: 'out' });
      }
      node.classList.toggle('rn-shine', busy);
    }
    pour(node, text) {                       // the answer comes in word by word
      if (node._t === text) return;
      const from = node._t && text.startsWith(node._t) ? node._t.length : 0;
      if (!from) node.replaceChildren();
      node._t = text;
      words(text.slice(from)).forEach((w, k) => { const s = el('span', 'rn-w', w); node.append(s);
        if (!this.quiet) window.Motion?.animate(s, [{ opacity: 0, filter: 'blur(4px)' }, { opacity: 1, filter: 'blur(0)' }], { duration: 'slow', easing: 'out', delay: Math.min(1400, k * 45), fill: 'backwards' }); });
    }
    // a lane's name is read out from the left: what is settled stands still, the next three letters still flicker
    decode(node, text) {
      if (node._t === text) return;
      node._t = text; node.setAttribute('aria-label', text);
      if (this.quiet || !window.Motion || window.Motion.calm() || document.hidden) { node.textContent = text; return; }
      const a = [...text], t0 = performance.now(); let last = -1;
      const step = now => {
        if (node._t !== text) return;
        const at = Math.floor((now - t0) / 34), beat = Math.floor(at * .8);
        if (at >= a.length + 4) { node.textContent = text; return; }
        if (beat !== last) { last = beat;
          const mid = el('span', 'rn-guess', a.slice(Math.max(0, at - 3), at + 1).map((c, i) => (/[\s，、·：（）]/.test(c) ? c : NOISE[(beat * 7 + i * 11) % NOISE.length])).join(''));
          node.replaceChildren(a.slice(0, Math.max(0, at - 3)).join(''), mid, el('span', 'rn-later', a.slice(at + 1).join(''))); }
        requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    }
    press() {
      const s = this.run.state;
      if (s === 'done') return this.ctx.ask?.();
      if (this.run.waits) return this.ctx.read?.();
      this.act.disabled = true; this.say(this.act, over(this.run) ? '正在接上' : '正在停');   // stopping waits for the running step to end
      Promise.resolve(over(this.run) ? this.ctx.go?.() : this.ctx.stop?.()).finally(() => { this.act.disabled = false; this.stamp = null; this.update(this.run); });
    }
    update(run, ctx) {
      this.ctx = ctx || this.ctx || {}; this.run = run;
      if (this.lost && this.el.isConnected) { this.lost = false; eye?.unobserve(this.el); eye?.observe(this.el); }
      const stamp = JSON.stringify([run, Boolean(this.ctx.isFolded)]);
      if (stamp === this.stamp) return;
      const fold = Boolean(this.ctx.isFolded), same = this.el.dataset.state === run.state && this.el.classList.contains('is-folded') === fold;
      if (same && (this.away || fold)) { this.late = true; if (fold) this.lineText.textContent = oneLine(run); return; }
      this.stamp = stamp;
      if (this.away || this.late) this.quiet = true;   // nobody saw what came in between: it is simply there
      this.late = false;
      if (!this.away && roomAtEnd(this.ctx)) this.follow();
      this.el.dataset.state = run.state; this.el.setAttribute('aria-label', run.title + '：' + run.question);
      this.el.classList.toggle('is-plan', Boolean(run.plain));
      this.title.textContent = run.title; this.sub.textContent = run.sub || ''; this.sub.hidden = !run.sub; this.question.textContent = run.question;
      if (this.badge._i !== run.icon) { this.badge._i = run.icon; this.badge.replaceChildren(icon(run.icon || 'search')); }
      this.say(this.chipText, chipOf(run)); this.chip.className = 'rn-chip' + (run.state === 'done' ? ' ok' : run.state === 'stopped' ? ' off' : run.state === 'failed' ? ' bad' : '');
      this.split(run); this.settle(run); (run.lanes || []).forEach(l => this.lane(l)); this.order(run); this.answer(run);
      const label = run.state === 'done' ? '接着问' : over(run) ? '接着做' : run.waits ? '去处理' : '停下';
      if (!this.act.disabled) this.say(this.act, label);
      this.act.hidden = !over(run) && run.canStop === false; this.more.hidden = !(run.full && run.state === 'done');
      this.nums[1].firstChild.textContent = run.unit || '来源'; this.nums[1].hidden = !Number.isFinite(run.sources); this.nums[2].hidden = !run.tokens;
      this.lineText.textContent = oneLine(run);
      this.el.classList.toggle('is-folded', fold); this.body.inert = fold; this.line.inert = !fold;
      this.rest();
      this.quiet = false;
    }
    look(inSight) {
      if (!this.el.isConnected) { this.lost = true; return; }   // looked at again once it is back on the page
      if (this.away === !inSight) return;
      this.away = !inSight;
      if (inSight && this.late) this.update(this.run); else this.rest();
    }
    // the browser leaves a card out of sight alone, once what was opening or folding has ended: it keeps exactly the height it has then
    nap() {
      clearTimeout(this.napping); this.sleep(0);
      if (this.away) this.napping = setTimeout(() => { if (this.away && this.el.isConnected) this.sleep(this.el.offsetHeight); }, 1600);
    }
    sleep(height) { this.el.classList.toggle('is-away', Boolean(height)); this.el.style.containIntrinsicBlockSize = height ? height - 2 + 'px' : ''; }
    rest() { this.el.classList.toggle('is-still', this.away || Boolean(this.ctx.isFolded)); this.nap(); this.clock(); }
    // the room was at its end: it stays there while the new rows open, unless you scroll meanwhile
    follow() {
      const end = performance.now() + (window.Motion?.ms('slow', 1.6) || 0);
      if (following) { following.end = end; following.go = () => this.ctx.follow?.(); return; }
      const here = following = { end, go: () => this.ctx.follow?.() }, off = () => { if (following === here) following = null; };
      const step = now => { if (following !== here) return; here.go(); if (now < here.end) requestAnimationFrame(step); else { off(); window.removeEventListener('wheel', off); } };
      window.addEventListener('wheel', off, { once: true, passive: true });
      requestAnimationFrame(step);
    }
    split(run) {
      const n = (run.lanes || []).length;
      if (!this.plan) { const r = el('div', 'rn-row rn-mid'), l = el('div', 'rn-line rn-split'); l.append(this.planIc = el('span', 'rn-ic'), this.planTx = el('span', 'rn-tx')); r.append(l); this.plan = this.grow(this.sheet, r); }
      const kind = n ? (run.serial ? 'list' : 'fork') : over(run) ? 'more' : 'spin';
      if (this.plan._k !== kind) { this.plan._k = kind; this.put(this.planIc, kind === 'spin' ? SPIN() : icon(kind)); }
      this.say(this.planTx, n ? (run.split || '拆成 ' + n + ' 路同时做') : over(run) ? '还没分工' : '在想怎么分工', !n && !over(run));
    }
    // a step that is no longer there (the next round began, one at a time became several at once) folds away
    settle(run) {
      const keep = new Set((run.lanes || []).map(l => l.id));
      for (const [id, v] of this.lanes) if (!keep.has(id)) { this.lanes.delete(id); clearTimeout(v.later); this.leave(v.g); }
      if (!run.answer && run.state !== 'write' && this.ans) { this.leave(this.ans); this.ans = this.lead = this.ansTalk = null; }
    }
    // a step the work gained in the middle stands where it belongs; nothing moves otherwise
    order(run) {
      let next = this.ans || null;
      for (const l of [...(run.lanes || [])].reverse()) { const g = this.lanes.get(l.id).g; let after = g.nextElementSibling; while (after && after !== this.ans && ![...this.lanes.values()].some(v => v.g === after)) after = after.nextElementSibling;
        if (after !== next) this.sheet.insertBefore(g, next); next = g; }
    }
    lane(l) {
      let v = this.lanes.get(l.id);
      if (!v) {
        v = { steps: new Map(), open: open(l.state) };
        const r = v.el = el('div', 'rn-row rn-lane'), hr = el('div', 'rn-headrow'); v.id = l.id;
        v.head = el('button', 'rn-line rn-head'); v.head.type = 'button';
        v.head.append(v.ic = el('span', 'rn-ic'), v.name = el('span', 'rn-title'), v.who = el('span', 'rn-who'), v.time = el('time'), icon('go'));
        v.head.addEventListener('click', () => { if (!open(v.state) && (v.steps.size || v.figHost)) { v.open = !v.open; this.openLane(v); } });
        v.drop = el('button', 'rn-drop', '先放下'); v.drop.type = 'button'; v.drop.addEventListener('click', () => this.ctx.drop?.(l.id));
        hr.append(v.head, v.drop); v.wrap = el('div', 'rn-steps'); const all = el('div', 'rn-list'); v.list = el('div'); v.talk = el('div', 'rn-talks'); v.figs = el('div'); all.append(v.list, v.talk, v.figs); v.wrap.append(all); v.talks = new Map();
        r.append(elbow(24), hr, v.wrap); this.lanes.set(l.id, v);
        const g = v.g = this.grow(this.sheet, r); if (this.ans) this.sheet.insertBefore(g, this.ans);
      }
      v.data = l;
      this.decode(v.name, l.title);
      const who = l.ai ? window.AiFace?.nameOf(l.ai) || l.ai : '';
      if (v.who._t !== who) { v.who._t = who; if (who) window.AiFace?.fill(v.who, who, { key: 'run:' + this.key + ':' + l.id }); v.who.title = who; v.who.hidden = !who; }
      const state = mark[l.state] ? l.state : 'busy', was = v.state;
      const said = (l.say || []).map(e => ({ who: e.who, h: heard.get(e.id) || adopt(e) }));
      const rows = said.flatMap(({ h }) => [...h.rows.values()].map(r => ({ ...r, id: h.id + r.id }))), gone = said.reduce((n, { h }) => n + h.before, 0);
      const base = visible(l), late = visible({ steps: rows, earlier: gone }), seen = { earlier: base.earlier + late.earlier, steps: [...base.steps, ...late.steps] };
      if (seen.earlier) { if (!v.early) { v.early = this.step(v, 'early', true); } this.say(v.early.tx, '前面做了 ' + seen.earlier + ' 步'); }
      else if (v.early) { this.leave(v.early.g); v.steps.delete('early'); v.early = null; }
      const keep = new Set(seen.steps.map(s => s.id));
      for (const [id, s] of v.steps) if (id !== 'early' && !keep.has(id)) { v.steps.delete(id); this.leave(s.g); }
      for (const s of seen.steps) {
        const w = v.steps.get(s.id) || this.step(v, s.id), st = state === 'busy' ? s.state : s.state === 'now' ? 'done' : s.state;
        w.row.className = 'rn-step is-' + st + (w.row.classList.contains('is-read') ? ' is-read' : '');
        const ic = st === 'bad' ? 'alert' : s.icon;
        if (w.i !== ic) { w.i = ic; this.put(w.ic, icon(ic)); }
        this.say(w.tx, s.text, st === 'now' && !over(this.run));
        this.detail(w, s);
      }
      if (v.early && late.earlier && late.steps.length) { const first = v.steps.get(late.steps[0].id).g; if (v.early.g.nextElementSibling !== first) v.list.insertBefore(v.early.g, first); }
      this.talks(v.talk, v.talks, said);
      this.figure(v, l.fig);
      if (was !== state) {
        v.state = state; v.el.className = 'rn-row rn-lane is-' + state; this.put(v.ic, mark[state]());
        if (l.keep) { clearTimeout(v.later); if (!was) v.open = true; }
        else if (was && !open(state)) { clearTimeout(v.later); v.later = setTimeout(() => { v.open = false; this.openLane(v); }, 950); }   // read the result first, then the steps fold away
        else { clearTimeout(v.later); v.open = open(state); }
      }
      v.el.classList.toggle('has-steps', v.steps.size > 0 || Boolean(v.figHost));
      v.drop.hidden = !(state === 'busy' && l.canDrop && !over(this.run));
      if (!l.end && v.end) { this.leave(v.end); v.end = null; v.endS = null; }   // it goes on again
      if (l.end) { if (!v.end) { const e = el('div', 'rn-line rn-end'); v.endIc = el('span', 'rn-ic'); v.endTx = el('span', 'rn-tx'); e.append(v.endIc, v.endTx); v.end = this.grow(v.el, e); } if (v.endS !== state) { v.endS = state; this.put(v.endIc, (mark[state === 'busy' ? 'done' : state])()); } this.say(v.endTx, l.end); }
      this.openLane(v);
    }
    // the words being written, one window for each AI on it
    talks(host, had, said) {
      const now = said.filter(({ h }) => h.words), ids = new Set(now.map(({ h }) => h.id));
      for (const [id, t] of had) if (!ids.has(id)) { had.delete(id); this.leave(t.g); }
      for (const { who, h } of now) {
        let t = had.get(h.id);
        if (!t) { had.set(h.id, t = new Talk()); t.g = this.grow(host, t.el); }
        t.set(h, said.length > 1 && who ? window.AiFace?.nameOf(who) || who : '', this.quiet || this.away);
      }
    }
    figure(v, fig) {
      const sig = JSON.stringify(fig || null);
      if (v.figSig === sig) return;
      v.figSig = sig;
      if (v.figHost && v.figKind !== fig?.kind) { this.leave(v.figHost.parentNode); v.figHost = null; }
      if (!fig) return;
      if (!v.figHost) { v.figKind = fig.kind; this.grow(v.figs, v.figHost = el('div', 'rn-fig is-' + fig.kind)); }
      FIGS[fig.kind]?.(v.figHost, fig);
    }
    // a few more words, or another thing done: only the step it belongs to is touched
    hear(id) {
      const mine = l => (l?.say || []).some(e => e.id === id), lanes = [...this.lanes.values()].filter(v => mine(v.data)), end = mine(this.run);
      if (!lanes.length && !end) return;
      if (this.away || this.ctx.isFolded || !this.el.isConnected) { this.late = true; this.stamp = null; return; }
      if (roomAtEnd(this.ctx)) this.follow();
      for (const v of lanes) this.lane(v.data);
      if (end) this.answer(this.run);
    }
    trace(series) {
      let hit = false;
      for (const v of this.lanes.values()) {
        const f = v.data.fig, pts = f?.kind === 'curve' && Array.isArray(series[f.key]) ? series[f.key].filter(p => Number.isFinite(p?.[0]) && Number.isFinite(p?.[1])).map(p => [p[0], p[1]]) : [];
        if (pts.length < 2) continue;
        hit = true; v.data = { ...v.data, fig: { ...f, points: pts } };
        if (this.away || this.ctx.isFolded) { this.late = true; this.stamp = null; this.run = { ...this.run, lanes: this.run.lanes.map(l => (l.id === v.id ? v.data : l)) }; } else this.figure(v, v.data.fig);
      }
      return hit;
    }
    step(v, id, first = false) {
      const row = el('div', 'rn-step'), line = el('div', 'rn-line'), w = { row, line, ic: el('span', 'rn-ic'), tx: el('span', 'rn-tx') };
      line.append(w.ic, w.tx); row.append(elbow(14), line); w.g = this.grow(v.list, row); if (first) { v.list.prepend(w.g); w.ic.append(icon('more')); }
      v.steps.set(id, w); return w;
    }
    // what a step rests on: its scores are drawn, the long words open under it at a tap
    detail(w, s) {
      const sig = JSON.stringify([s.more, s.scores, s.fold]);
      if (w.d === sig) return;
      w.d = sig;
      if (s.fold) {   // the passage itself, two lines of it
        w.row.classList.add('is-whole'); w.tx.classList.add('rn-two');
        if (!w.tx._fits) { w.line.append(w.arrow = icon('go'));
          w.tx._fits = more => { if (w.row.classList.contains('is-read')) return; w.line.classList.toggle('rn-tap', more); if (more) { w.line.setAttribute('role', 'button'); w.line.tabIndex = 0; w.line.setAttribute('aria-expanded', 'false'); } };
          const flip = () => { if (w.line.classList.contains('rn-tap') && !getSelection()?.toString()) w.line.setAttribute('aria-expanded', String(unfold(w.tx, w.row))); };
          w.line.addEventListener('click', flip); w.line.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } }); folds?.observe(w.tx); }
        return;
      }
      if (s.scores) {
        if (!w.scores) this.grow(w.row, w.scores = el('div', 'rn-scores'));
        w.scores.replaceChildren(...s.scores.map(x => { const r = el('span', 'rn-score' + (x.n <= 2 ? ' low' : '')), dots = el('i'); r.title = x.k + ' ' + x.n + ' / 5'; for (let i = 0; i < 5; i++) dots.append(el('u', i < x.n ? 'on' : '')); r.append(el('span', '', x.k), dots, el('b', '', String(x.n))); return r; }));
      }
      if (!s.more) { w.wrap?.remove(); w.wrap = null; w.line.classList.remove('rn-tap'); w.line.removeAttribute('role'); w.line.removeAttribute('tabindex'); return; }
      if (!w.wrap) {
        w.wrap = el('div', 'rn-more'); w.words = el('p'); const inner = el('div'); inner.append(w.words); w.wrap.append(inner); w.row.append(w.wrap); w.wrap.inert = true;
        const flip = () => { if (!w.wrap) return; const yes = w.row.classList.toggle('is-read'); w.line.setAttribute('aria-expanded', String(yes)); w.wrap.inert = !yes; };
        if (!w.arrow) { w.line.append(w.arrow = icon('go')); w.line.addEventListener('click', flip); w.line.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); flip(); } }); }
        w.line.classList.add('rn-tap'); w.line.setAttribute('role', 'button'); w.line.tabIndex = 0; w.line.setAttribute('aria-expanded', 'false');
      }
      w.words.textContent = s.more;
    }
    leave(g) {
      const a = this.quiet ? null : window.Motion?.animate(g, [{ gridTemplateRows: '1fr', opacity: 1 }, { gridTemplateRows: '0fr', opacity: 0 }], { duration: 'exit', easing: 'in' });
      if (a) a.finished.then(() => g.remove(), () => g.remove()); else g.remove();
    }
    openLane(v) { v.el.classList.toggle('is-open', v.open); v.head.setAttribute('aria-expanded', String(v.open)); v.wrap.inert = !v.open; }
    answer(run) {
      const a = run.answer, busy = run.state === 'write';
      if (!a && !busy) return;
      if (!this.ans) { const r = el('div', 'rn-answer'), l = el('div', 'rn-line'); l.append(this.ansIc = el('span', 'rn-ic'), this.ansTitle = el('b', 'rn-tx')); r.append(l, this.ansBody = el('div', 'rn-said')); this.ans = this.grow(this.sheet, r); this.points = []; }
      const k = run.state === 'done' ? 'done' : over(run) ? 'dropped' : 'busy';
      if (this.ans._k !== k) { this.ans._k = k; this.ansIc.dataset.k = k; this.put(this.ansIc, mark[k]()); }
      this.say(this.ansTitle, busy ? run.words || '在写结论' : a?.title || '结论', busy);
      const said = (busy && run.say || []).map(e => ({ who: e.who, h: heard.get(e.id) || adopt(e) }));
      if (said.length && !this.ansTalk) { this.ansTalk = el('div', 'rn-talks'); this.ansTalks = new Map(); this.ansBody.prepend(this.ansTalk); }
      if (this.ansTalk) this.talks(this.ansTalk, this.ansTalks, said);
      if (!a) return;
      if (a.lead) { if (!this.lead) this.grow(this.ansBody, this.lead = el('p')); this.pour(this.lead, a.lead); }
      (a.points || []).forEach((p, i) => {
        let b = this.points[i];
        if (!b) { b = this.points[i] = el('button', 'rn-why'); b.type = 'button'; b.append(el('em', '', String(i + 1)), b._x = el('span')); this.grow(this.ansBody, b); b.addEventListener('click', () => this.light(b._lane)); }
        b._lane = p.lane; b.disabled = !this.lanes.has(p.lane); b.title = b.disabled ? '' : '看这条是哪一路查到的'; this.pour(b._x, p.text);
      });
    }
    light(id) {
      const v = this.lanes.get(id); if (!v) return;
      v.open = true; this.openLane(v);
      window.Motion?.animate(v.head, [{ backgroundColor: 'color-mix(in srgb, var(--ok) 22%, transparent)' }, { backgroundColor: 'transparent' }], { duration: 1400, easing: 'out' });
      v.el.scrollIntoView({ block: 'nearest', behavior: window.Motion?.calm() ? 'auto' : 'smooth' });
    }
    numbers() {
      const run = this.run, now = Date.now(), put = (n, t) => { if (n.textContent !== t) n.textContent = t; };
      put(this.nums[0]._b, run.startedAt ? secs((over(run) ? run.endedAt || run.startedAt : now) - run.startedAt) : '—');
      put(this.nums[1]._b, String(run.sources || 0)); put(this.nums[2]._b, short(run.tokens));
      for (const v of this.lanes.values()) { const l = v.data; put(v.time, l.tag || (l.took ? secs(l.took) : '') || (l.startedAt ? secs((l.endedAt || (over(run) ? run.endedAt || l.startedAt : now)) - l.startedAt) : '')); }
    }
    clock() {
      this.numbers(); const ticking = !over(this.run) && !this.away && !this.ctx.isFolded;
      if (ticking && !this.timer) this.timer = setInterval(() => { if (!this.el.isConnected) { clearInterval(this.timer); this.timer = null; return; } this.numbers(); }, 1000);
      if (!ticking && this.timer) { clearInterval(this.timer); this.timer = null; }
    }
  }

  function show(key, run, ctx) {
    let c = live.get(key);
    if (!c) { live.set(key, c = new Card()); c.key = key; c.quiet = over(run) || (run.lanes || []).length > 0; }
    c.update(run, ctx);
    return c.el;
  }
  function hear(m) {
    if (!m?.id) return;
    take(m);
    for (const c of live.values()) c.hear(m.id);
  }
  function trace(request, series) {
    let hit = false;
    for (const c of live.values()) if (c.run?.request === request && c.trace(series || {})) hit = true;
    return hit;
  }
  function slot(key) { const s = el('div', 'run-slot'); s.dataset.run = key; return s; }
  // put(into, el) keeps the node alive across the move (answer-view.js)
  function place(host, old, put) {
    for (const s of host.querySelectorAll('.run-slot')) {
      if (old.some(o => o.contains(s))) continue;
      const c = live.get(s.dataset.run);
      if (c && c.el.parentNode !== s) put(s, c.el);
      if (c) c.clock();
    }
    if (live.size > 40) for (const [k, c] of live) if (!c.el.isConnected) { clearInterval(c.timer); live.delete(k); }
  }
  return { show, slot, place, hear, trace, secs, short, chipOf, oneLine, folded, visible, over, told: tell, newest: r => told.get(r)?.id ?? null, plan };
});

'use strict';
// 回答里的图块（answer-parts.js 的格式，answer-view.js 边收边放）。每种图块 draw(host, block, tools) 给出：
//   update(items, closed)   到目前为止写出来的几行；写完一项长出一项，已经画好的不重来
//   sync()                  可选：选了哪项、实验记录有没有新的，再看一眼
// 数只由程序算：排班、合计、曲线位置都是这里算的；实验结果写 @需求编号 时直接读记录，AI 不经手。
(function () {
  const { cells, way } = window.AnswerParts;
  const NS = 'http://www.w3.org/2000/svg';
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const svg = (tag, at = {}, text) => { const e = document.createElementNS(NS, tag); for (const k in at) e.setAttribute(k, at[k]); if (text !== undefined) e.textContent = text; return e; };
  const num = s => { const m = /-?\d+(?:\.\d+)?/.exec(String(s ?? '').replace(/,/g, '')); return m ? Number(m[0]) : null; };
  const say = n => String(Number(n.toPrecision(6)));
  const ink = i => 'var(--an-' + (i % 5) + ')';

  const enter = (el, frames, o = {}) => window.Motion?.animate(el, frames, { duration: 'slow', easing: 'out', ...o });
  const RISE = [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }];
  const POP = [{ transform: 'scale(0)' }, { transform: 'none' }];
  function unfold(part) {            // the room opens for a block instead of jumping
    enter(part, [{ gridTemplateRows: '0fr', opacity: 0 }, { gridTemplateRows: '1fr', opacity: 1 }], { duration: 'float' });
  }
  // values a person dragged, kept while the app runs
  const held = new Map();
  function hold(tools, i, value) {
    const k = tools.view.key + ':' + tools.at + ':' + i;
    if (value === undefined) return held.get(k);
    held.set(k, value);
    if (held.size > 300) held.delete(held.keys().next().value);
    return value;
  }
  const range = text => { const m = /(-?\d+(?:\.\d+)?)\s*[-–~～到]\s*(-?\d+(?:\.\d+)?)/.exec(text || ''); return m ? [Number(m[1]), Number(m[2])] : null; };

  // 名字 | 现在的值 | 最小-最大 | 单位
  function control(host, line, tools, i, onChange) {
    const [name, now, span, unit = ''] = cells(line), v = num(now);
    if (!name || v === null) return null;
    const [min, max] = range(span) || [0, Math.max(1, v * 2)];
    const fine = [v, min, max].some(n => !Number.isInteger(n));
    const row = make('label', 'an-ctl'), input = make('input'), out = make('output');
    Object.assign(input, { type: 'range', min: Math.min(min, v), max: Math.max(max, v, min + (fine ? .1 : 1)), step: fine ? (max - min <= 2 ? .01 : .1) : 1 });
    input.value = hold(tools, i) ?? v;
    const show = () => { out.textContent = say(input.valueAsNumber) + (unit ? ' ' + unit : ''); input.style.setProperty('--p', (input.value - input.min) / (input.max - input.min) * 100 + '%'); };
    input.addEventListener('input', () => { hold(tools, i, input.valueAsNumber); show(); onChange(); });
    row.append(make('span', '', name), input, out);
    host.append(row);
    show();
    tools.enter(row, RISE);
    return { name, unit, start: v, get value() { return input.valueAsNumber; } };
  }
  // 「按这个来」: there once something was moved; says what was picked
  function verdict(host, tools, controls, sentence) {
    const b = make('button', 'an-go', '按这个来');
    b.type = 'button'; b.hidden = true;
    b.addEventListener('click', () => { b.disabled = true; tools.view.ctx.say?.(sentence()); });
    host.append(b);
    return () => {
      const moved = controls.some(c => c && c.value !== c.start);
      if (moved && b.hidden) { b.hidden = false; tools.enter(b, RISE, { duration: 'base' }); } else if (!moved) b.hidden = true;
      b.disabled = false;
    };
  }
  function onWidth(el, run) { let w = 0; new ResizeObserver(() => { const n = Math.round(el.clientWidth); if (n && n !== w) { w = n; run(); } }).observe(el); }

  // Sketches share a process of their own: one that never ends stops the others too (not the app). It is taken out, and the rest
  // start again once that process is gone.
  const sketches = new Set();
  function giveUp(one) {
    const rest = [...sketches].filter(s => s !== one && s.f.isConnected).map(s => ({ s, at: s.f.parentNode }));
    sketches.delete(one);
    one.f.replaceWith(make('p', 'an-guess', '这张图卡住了，已经停掉'));
    for (const { s } of rest) { s.rest(); s.f.remove(); }
    setTimeout(() => { for (const { s, at } of rest) at.append(s.f); }, 300);
  }

  const draw = {
    // 曲线：名字 | 一串数，或 名字 | @需求编号（读那条实验的真实记录）
    curve(host, block, tools) {
      const a = block.attrs, H = 230, T = 14, B = 26, L = 8, R = 112;
      if (block.title) host.append(make('div', 'an-title', block.title + (a.unit ? '（' + a.unit + '）' : '')));
      const wrap = make('div', 'an-plot');
      let s = svg('svg', { height: H, role: 'img' });
      wrap.append(s); host.append(wrap);
      const axis = svg('g', { class: 'an-axis' }), goal = svg('g', { class: 'an-goal' }), lines = svg('g');
      s.append(axis, goal, lines);
      const goalLine = svg('line'), goalText = svg('text');
      goal.append(goalLine, goalText);
      const ser = [];
      let target = num(a.goal), unit = a.unit || '', closed = false, xs = a.xs ? a.xs.split(/[,，]/) : null, W = 0;
      let from = 1;                          // the first round's number: some records start with a round 0
      const nameOf = n => (xs ? xs[n] || '' : '第 ' + (n + from) + ' 轮');
      const lastOf = v => v.findLastIndex(n => n !== null);
      function layout() {
        const vals = ser.flatMap(x => x.v).filter(v => v !== null);
        W = wrap.clientWidth || W || 560;
        s.setAttribute('viewBox', `0 0 ${W} ${H}`);
        const count = Math.max(2, num(a.x) || 0, ...ser.map(x => x.v.length + (x.wait ? 1 : 0)));
        const set = [...vals, ...(target === null ? [] : [target])], given = (a.y || '').split(/[,，]/).map(num);
        let lo = Math.min(...set), hi = Math.max(...set);
        if (given.length === 2 && given.every(n => n !== null)) { lo = Math.min(lo, given[0]); hi = Math.max(hi, given[1]); }
        if (!set.length) { lo = 0; hi = 1; }
        const pad = (hi - lo || Math.abs(hi) || 1) * .1; lo -= pad; hi += pad;
        const X = n => L + 26 + n / (count - 1) * (W - L - R - 26), Y = v => T + (hi - v) / (hi - lo) * (H - T - B);
        const every = Math.ceil(count / Math.max(2, Math.floor((W - R) / 64)));
        axis.replaceChildren(...Array.from({ length: count }, (_, n) => n).filter(n => n % every === 0)
          .map(n => svg('text', { x: X(n), y: H - 4, 'text-anchor': 'middle' }, nameOf(n))));
        goal.style.display = target === null ? 'none' : '';
        if (target !== null) {
          goalLine.setAttribute('x1', L); goalLine.setAttribute('x2', W - R + 12);
          goal.style.transform = `translateY(${Y(target)}px)`;
          goalText.setAttribute('x', L); goalText.setAttribute('y', -6); goalText.textContent = '目标 ' + say(target);
        }
        ser.forEach((x, i) => x.v.forEach((v, n) => {
          if (v === null) return;                 // a round without a number: the line goes on to the next one that has it
          let p = x.p[n];
          const before = x.v.findLastIndex((w, k) => k < n && w !== null);
          if (!p) {
            const dot = svg('circle', { r: 4.5, fill: ink(i), class: 'an-dot' }), seg = before >= 0 ? svg('path', { class: 'an-seg', stroke: ink(i), pathLength: 1 }) : null;
            if (seg) { x.g.prepend(seg); tools.enter(seg, [{ strokeDasharray: 1, strokeDashoffset: 1 }, { strokeDasharray: 1, strokeDashoffset: 0 }], { duration: 'draw' }); }
            x.g.append(dot);
            p = x.p[n] = { dot, seg };
            dot.style.cx = X(n) + 'px'; dot.style.cy = Y(v) + 'px';
            tools.enter(dot, POP, { easing: 'spring', delay: seg ? 'base' : 0 });
          }
          p.dot.style.cx = X(n) + 'px'; p.dot.style.cy = Y(v) + 'px';
          if (p.seg) p.seg.style.d = `path("M${X(before)} ${Y(x.v[before])}L${X(n)} ${Y(v)}")`;
        }));
        const ends = ser.filter(x => lastOf(x.v) >= 0).map(x => ({ x, at: X(lastOf(x.v)) + 11, y: Y(x.v[lastOf(x.v)]) + (x.wait ? -7 : 4) })).sort((p, q) => p.y - q.y);
        ends.forEach((e, k) => { for (const f of ends.slice(0, k)) if (Math.abs(f.at - e.at) < 90 && e.y - f.y < 17) e.y = f.y + 17; });
        for (const e of ends) { e.x.label.textContent = e.x.name + ' ' + say(e.x.v[lastOf(e.x.v)]); e.x.label.style.transform = `translate(${e.at}px,${e.y}px)`; }
        for (const x of ser) {
          if (x.wait && x.v.length) {
            if (!x.halo) { x.halo = svg('circle', { r: 6, fill: ink(ser.indexOf(x)), class: 'an-halo' }); x.g.append(x.halo); }
            x.halo.style.cx = X(x.v.length) + 'px'; x.halo.style.cy = Y(x.v[lastOf(x.v)]) + 'px';
          } else if (x.halo) { x.halo.remove(); x.halo = null; }
        }
        s.setAttribute('aria-label', ser.map(x => x.name + ' ' + x.v.map(v => (v === null ? '无' : say(v))).join('、')).join('；'));
        if (closed && vals.length) pointing(X, Y);
      }
      // 选一点追问 (PR 347): the time cursor shared with the experiment page
      let bar = '';
      function pointing(X, Y) {
        const sig = JSON.stringify([W, X(1), Y(0), ser.map(x => x.v)]);
        if (sig === bar || !window.ResearchCharts) return;
        bar = sig;
        s.querySelector('.rs-marker')?.remove(); wrap.querySelector('.rs-readout')?.remove();
        const fresh = s.cloneNode(false);          // the cursor listens on the svg itself: a new one per drawing
        fresh.append(...s.childNodes); s.replaceWith(fresh); s = fresh; hoverOn(s);
        const n = Math.max(...ser.map(x => x.v.length)), title = block.title || '这条曲线';
        window.ResearchCharts.cursor(wrap, fresh, Array.from({ length: n }, (_, k) => ({ id: k, x: X(k), label: nameOf(k), has: ser.some(x => k < x.v.length && x.v[k] !== null),
          dots: ser.flatMap((x, i) => (k < x.v.length && x.v[k] !== null ? [{ y: Y(x.v[k]), color: ink(i) }] : [])),
          detail: ser.filter(x => k < x.v.length && x.v[k] !== null).map(x => x.name + ' ' + say(x.v[k]) + (unit ? ' ' + unit : '')).join(' · ') })).filter(p => p.has),
        { key: JSON.stringify([tools.view.key, tools.at]), title, top: T, bottom: H - B,
          onAsk: p => tools.view.ctx.draft?.('「' + title + '」' + p.label + '（' + p.detail + '）为什么是这样？') });
      }
      let hover = null;
      function hoverOn(el) {
        el.addEventListener('pointermove', e => { const g = e.target.closest?.('.an-ser') || null; if (g !== hover) { hover = g; for (const x of ser) x.g.classList.toggle('dim', Boolean(g) && x.g !== g); } });
        el.addEventListener('pointerleave', () => { hover = null; for (const x of ser) x.g.classList.remove('dim'); });
      }
      hoverOn(s);
      onWidth(wrap, () => { if (ser.length) layout(); });
      const records = new Map();
      async function fetchSeries(x, id) {
        if (Date.now() - (x.asked || 0) < 2500) return;
        x.asked = Date.now();
        const r = await tools.view.ctx.series?.(id).catch(() => null);
        if (!r || !r.points.length) { if (!x.v.length) { x.label.textContent = x.name + ' 还没有记录'; x.label.style.transform = `translate(${L + 26}px,${T + 20 + 18 * ser.indexOf(x)}px)`; } return; }
        const sig = JSON.stringify(r);
        if (records.get(id) === sig) return;
        records.set(id, sig);
        x.points = r.points; x.wait = r.running;
        const recs = ser.filter(y => y.points);
        from = Math.min(1, ...recs.flatMap(y => y.points.map(p => p.n)));
        for (const y of recs) {
          const at = new Map(y.points.map(p => [p.n - from, p.v]));
          y.v = Array.from({ length: Math.max(...at.keys()) + 1 }, (_, k) => at.get(k) ?? null);
        }
        for (const p of x.p.splice(x.v.length)) { p.dot.remove(); p.seg?.remove(); }
        if (target === null && r.goal !== null) target = r.goal;
        if (!unit && r.unit) unit = r.unit;
        layout();
      }
      return {
        update(items, done) {
          let changed = done !== closed; closed = done;
          items.forEach((it, i) => {
            const [name, data = ''] = cells(it.text);
            if (!name || (!it.whole && !it.text.includes('|'))) return;
            let x = ser[i];
            if (!x) { x = ser[i] = { name, v: [], p: [], g: svg('g', { class: 'an-ser' }), label: svg('text', { class: 'an-end' }) }; x.label.style.fill = ink(i); x.g.append(x.label); lines.append(x.g); }
            if (data.startsWith('@')) { if (it.whole) { x.id = data.slice(1).replace(/[[\]\s]/g, ''); fetchSeries(x, x.id); } return; }
            const got = (it.whole ? data : data.replace(/\S*$/, '')).split(/[\s,，、→]+/).map(num).filter(n => n !== null);
            if (got.length > x.v.length) { x.v = got; changed = true; }
          });
          if (changed && ser.some(x => x.v.length)) layout();
        },
        sync() { for (const x of ser) if (x.id) fetchSeries(x, x.id); },
      };
    },

    // 比大小：名字 | 数 | 说明
    bars(host, block, tools) {
      const a = block.attrs, rows = [];
      if (block.title) host.append(make('div', 'an-title', block.title + (a.unit ? '（' + a.unit + '）' : '')));
      const list = make('div', 'an-bars'); host.append(list);
      return { update(items) {
        items.forEach((it, i) => {
          const [name, value, note = ''] = cells(it.text), ready = it.whole || it.text.split('|').length > 2;
          let r = rows[i];
          if (!r) { r = rows[i] = { el: make('div', 'an-bar'), name: make('span'), fill: make('i'), val: make('b'), note: make('small') }; const track = make('div'); track.append(r.fill, r.val); r.el.append(r.name, track, r.note); list.append(r.el); tools.enter(r.el, RISE); }
          r.name.textContent = name; r.note.textContent = note;
          if (ready && num(value) !== null) { r.v = num(value); r.val.textContent = say(r.v); }
        });
        const has = rows.filter(r => r.v !== undefined), top = Math.max(num(a.max) || 0, ...has.map(r => Math.abs(r.v))) || 1;
        const best = a.best && has.length ? has.reduce((p, q) => ((a.best === 'low' ? q.v < p.v : q.v > p.v) ? q : p)) : null;
        for (const r of has) { r.fill.style.setProperty('--w', Math.abs(r.v) / top); r.el.classList.toggle('best', r === best); }
      } };
    },

    // 岔路：名字 | 代价 | 选了会怎样 | 推荐：理由 | /命令。点哪条哪条亮，其余收走，等于替你说出来
    fork(host, block, tools) {
      const box = make('div', 'an-ways'), art = svg('svg'), rows = [];
      if (block.title) host.append(make('div', 'an-title', block.title));
      box.append(art); host.append(box);
      art.append(svg('circle', { cx: 8, cy: 32, r: 6, class: 'an-root' }));
      const wire = () => { const w = art.clientWidth || 60; for (const r of rows) { const y = r.b.offsetTop + r.b.offsetHeight / 2; r.p.setAttribute('d', `M8 32C${w * .55} 32 ${w * .35} ${y} ${w - 4} ${y}`); } };
      new ResizeObserver(wire).observe(box);
      let done = false;
      function sync() {
        const at = tools.view.ctx.chosen?.(), on = Number.isInteger(at), warm = rows.some(r => r.hover);
        box.classList.toggle('settled', on);
        rows.forEach((r, i) => {
          r.b.disabled = on || !done || !tools.view.ctx.choose;
          r.b.classList.toggle('on', on && i === at); r.b.classList.toggle('off', on && i !== at);
          r.p.classList.toggle('hot', on ? i === at : warm ? r.hover : r.rec); r.p.classList.toggle('off', on && i !== at);
        });
      }
      return { sync, update(items, closed) {
        items.forEach((it, i) => {
          const w = way(it.text);
          let r = rows[i];
          if (!r) {
            r = rows[i] = { b: make('button', 'an-way'), n: make('b'), t: make('div'), m: make('time'), s: make('span'), p: svg('path', { pathLength: 1 }), rec: false, hover: false };
            r.b.type = 'button'; r.b.disabled = true;
            r.t.append(r.n); r.b.append(r.t, r.m, r.s); box.append(r.b); art.prepend(r.p); wire();
            tools.enter(r.b, [{ opacity: 0, transform: 'translateX(-10px)' }, { opacity: 1, transform: 'none' }]);
            tools.enter(r.p, [{ strokeDasharray: 1, strokeDashoffset: 1 }, { strokeDasharray: 1, strokeDashoffset: 0 }], { duration: 'draw' });
            for (const [ev, on] of [['pointerenter', true], ['pointerleave', false], ['focus', true], ['blur', false]]) r.b.addEventListener(ev, () => { r.hover = on; sync(); });
            r.b.addEventListener('click', () => { if (!r.b.disabled) { tools.view.ctx.choose(i); sync(); } });
          }
          r.n.textContent = w.name;
          if (it.whole || it.text.split('|').length > 2) r.m.textContent = w.cost;
          r.s.textContent = w.then + (w.why ? (w.then ? '。' : '') + w.why : '');
          if (w.recommended && !r.rec) { r.rec = true; const e = make('em', '', '推荐'); r.t.append(e); tools.enter(e, RISE); }
        });
        done = closed; sync(); wire();
      } };
    },

    // 排班：每次运行一格，按几台机器排开。start=22:00 due=08:00 each=40（分钟）；名字 | 现在 | 最小-最大 | 单位 | 并行
    lanes(host, block, tools) {
      const a = block.attrs, clock = t => { const m = /^(\d{1,2})[:：](\d{2})$/.exec(t || ''); return m ? +m[1] + m[2] / 60 : null; };
      const now = new Date(), start = clock(a.start) ?? Math.ceil((now.getHours() + now.getMinutes() / 60) * 2) / 2;
      let due = clock(a.due); if (due !== null) while (due <= start) due += 24;
      const each = Math.max(1, num(a.each) || 30) / 60, cs = [], bars = [];
      if (block.title) host.append(make('div', 'an-title', block.title));
      const big = make('div', 'an-big'), time = make('b', '', '\u00a0'), note = make('span'), g = make('div', 'an-gantt'), ctl = make('div', 'an-ctls');
      big.append(time, note); host.append(big, g, ctl);
      const mark = make('div', 'an-due'); if (due !== null) g.append(mark);
      const ticks = make('div', 'an-ticks'); g.append(ticks);
      const hm = h => String(Math.floor(h + 1e-6) % 24).padStart(2, '0') + ':' + String(Math.round((h % 1) * 60) % 60).padStart(2, '0');
      const day = h => ['', '明天', '后天'][Math.floor(h / 24 + 1e-9)] ?? Math.floor(h / 24) + ' 天后';
      const span = h => { const m = Math.round(h * 60); return (m >= 60 ? Math.floor(m / 60) + ' 小时' : '') + (m % 60 ? (m >= 60 ? ' ' : '') + m % 60 + ' 分' : ''); };
      const wide = [];
      const run = () => {
        const list = cs.filter(Boolean); if (!list.length) return;
        const side = cs.findIndex((c, i) => c && wide[i]), m = side < 0 ? 1 : Math.max(1, Math.round(cs[side].value));
        const others = cs.filter((c, i) => c && i !== side), n = Math.round(others.reduce((p, c) => p * c.value, 1)), inner = others.length > 1 ? others[0].value : n;
        const end = start + Math.ceil(n / m) * each, len = Math.max((due ?? 0) - start, end - start) * 1.07, W = g.clientWidth || 500;
        const step = [1, 2, 3, 4, 6, 12, 24, 48, 96, 240].find(s => len / s <= Math.max(3, W / 72)) || 480, rows = Math.min(m, 8);
        g.style.height = rows * 27 + 24 + 'px';
        if (due !== null) mark.style.left = (due - start) / len * 100 + '%';
        const t = []; for (let h = Math.ceil(start / step) * step; h <= start + len; h += step) { const e = make('span', '', step >= 24 ? '第 ' + (Math.floor(h / 24) + 1) + ' 天' : hm(h)); e.style.left = (h - start) / len * 100 + '%'; t.push(e); }
        ticks.replaceChildren(...t);
        const shown = Math.min(n, 400);
        while (bars.length < shown) { const b = make('i', 'an-run'); g.append(b); tools.enter(b, [{ opacity: 0, scale: '.3 1' }, { opacity: 1, scale: '1 1' }], { duration: 'slow', delay: Math.min(bars.length * 16, 320) }); bars.push(b); }
        bars.forEach((b, i) => {
          const gone = i >= shown || i % m >= 8, at = Math.floor(i / m);
          b.className = 'an-run r' + Math.floor(i / inner) % 3 + (gone ? ' gone' : '') + (due !== null && start + (at + 1) * each > due + 1e-6 ? ' late' : '');
          if (!gone) { b.style.transform = `translate(${at * each / len * W}px,${(i % m) * 27}px)`; b.style.width = Math.max(2, each / len * W - 2) + 'px'; }
        });
        const left = due === null ? 0 : due - end;
        time.textContent = hm(end); big.classList.toggle('late', left < -1e-6);
        note.textContent = day(end) + '跑完' + (due === null ? '，共 ' + span(end - start) : Math.abs(left) < 1e-6 ? '，刚好 ' + hm(due) : left > 0 ? '，离 ' + hm(due) + ' 还有 ' + span(left) : '，比 ' + hm(due) + ' 晚 ' + span(-left));
        go();
      };
      const go = verdict(host, tools, cs, () => '就按这个排：' + cs.filter(Boolean).map(c => c.name + ' ' + say(c.value) + (c.unit ? ' ' + c.unit : '')).join('，') + '。' + time.textContent + ' ' + note.textContent + '。');
      onWidth(g, run);
      return { update(items) { items.forEach((it, i) => { if (it.whole && cs[i] === undefined) { wide[i] = /并行/.test(cells(it.text)[4] || ''); cs[i] = control(ctl, it.text, tools, i, run); run(); } }); } };
    },

    // 合计：几份加起来是多少。名字 | 现在 | 最小-最大；limit= 上限
    mix(host, block, tools) {
      const a = block.attrs, limit = num(a.limit), cs = [], segs = [];
      if (block.title) host.append(make('div', 'an-title', block.title));
      const big = make('div', 'an-big'), total = make('b', '', '\u00a0'), note = make('span'), bar = make('div', 'an-sum'), ctl = make('div', 'an-ctls');
      big.append(total, note); host.append(big, bar, ctl);
      const mark = make('div', 'an-due'); if (limit !== null) bar.append(mark);
      const run = () => {
        const list = cs.filter(Boolean), sum = list.reduce((p, c) => p + c.value, 0), top = Math.max(sum, limit || 0, 1e-9) * 1.03;
        cs.forEach((c, i) => {
          if (!c) return;
          if (!segs[i]) { segs[i] = make('i'); segs[i].style.background = ink(i); bar.append(segs[i]); segs[i].style.width = '0%'; void segs[i].offsetWidth; }
          segs[i].style.width = c.value / top * 100 + '%'; segs[i].title = c.name;
        });
        if (limit !== null) mark.style.left = limit / top * 100 + '%';
        total.textContent = say(sum) + (a.unit ? ' ' + a.unit : ''); big.classList.toggle('late', limit !== null && sum > limit);
        note.textContent = limit === null ? '' : sum > limit ? '超出 ' + say(sum - limit) : '还剩 ' + say(limit - sum);
        go();
      };
      const go = verdict(host, tools, cs, () => '就按这个来：' + cs.filter(Boolean).map(c => c.name + ' ' + say(c.value)).join('，') + '，一共 ' + total.textContent + '。');
      return { update(items) { items.forEach((it, i) => { if (it.whole && cs[i] === undefined) { const c = cells(it.text); cs[i] = control(ctl, [c[0], c[1], c[2], c[3] || a.unit || ''].join('|'), tools, i, run); const row = ctl.lastElementChild; if (cs[i] && row) row.style.setProperty('--dot', ink(i)); run(); } }); } };
    },

    // 先后：名字 | 做完 / 在做 / 等你 / 没开始，或一个时间 | 说明；带 floor=<id>/request=<id> 或楼层进度卡自动绑定实时步骤
    steps(host, block, tools) {
      const STEP_KEYS = ['论文', '值不值得', '方案', '复核', '调研', '报告', '实验', '写作', '模块', '大纲', '路线图', '训练', '结论', '审稿', '核稿', '交付', '研究'];
      const LIVE_STATE = { done: '', doing: '在做', wait: '等你', stuck: '卡住', todo: '没开始' };
      const baseName = s => String(s || '').split(/\s*[·：:]\s*/)[0].trim();
      const namesOverlap = (a, b) => Boolean(a && b && (a.includes(b) || b.includes(a) || STEP_KEYS.some(k => a.includes(k) && b.includes(k))));
      const explicit = Boolean(block.attrs?.floor || block.attrs?.request);
      const titleMatch = /进度|步骤/.test(block.title || '');
      const titleBar = make('div', 'an-title'), titleText = make('span', '', block.title || ''), liveTag = make('span', 'an-live-tag', '实时更新');
      titleBar.append(titleText);
      titleBar.hidden = !block.title;
      const list = make('ol', 'an-steps'), rows = [];
      host.append(titleBar, list);
      const state = s => (/跳过|完|done|✓/.test(s) ? 'done' : /在做|正在|doing/.test(s) ? 'doing' : /卡|stuck/.test(s) ? 'stuck' : /等|wait/.test(s) ? 'wait' : '');
      let staticItems = [], bound = explicit, liveSig = '';

      function ensureRow(i, animate) {
        let r = rows[i];
        if (!r) {
          r = rows[i] = { el: make('li'), n: make('b'), s: make('time'), t: make('span'), liveEl: null, liveSig: '' };
          r.el.append(r.n, r.s, r.t);
          list.append(r.el);
          if (animate) tools.enter(r.el, RISE);
        }
        return r;
      }

      function resolveLive() {
        const fn = tools.view.ctx.floorSteps;
        if (typeof fn !== 'function') return null;
        const data = explicit ? fn({ floor: block.attrs.floor || null, request: block.attrs.request || null }) : fn(null);
        if (!data || !Array.isArray(data.steps) || !data.steps.length) return null;
        if (explicit || bound || titleMatch) return data;
        const liveBases = data.steps.map(s => baseName(s?.name)).filter(Boolean);
        let hits = 0;
        for (const it of staticItems) {
          const itemBase = baseName(cells(it.text)[0]);
          if (itemBase && liveBases.some(b => namesOverlap(itemBase, b))) hits++;
        }
        return hits >= 2 ? data : null;
      }

      function paintLiveDetail(r, k, step) {
        const lv = step.live && typeof step.live === 'object' ? step.live : null;
        const isActive = k === 'doing' || k === 'wait' || k === 'stuck';
        const trail = Array.isArray(lv?.trail) ? lv.trail.filter(x => x && x.label) : [];
        const stepText = typeof lv?.step === 'string' ? lv.step.trim() : '';
        const basisText = typeof lv?.basis === 'string' ? lv.basis.trim() : '';
        const actionText = typeof lv?.action === 'string' && lv.action.trim() && lv.action.trim() !== stepText ? lv.action.trim() : '';
        const whoText = typeof lv?.who === 'string' ? lv.who.trim() : '';
        const hasLive = Boolean(lv && (isActive ? (stepText || basisText || actionText || trail.length) : (k === 'done' && (basisText || trail.length))));
        if (!hasLive) {
          if (r.liveEl) { r.liveEl.remove(); r.liveEl = null; r.liveSig = ''; }
          return false;
        }
        const rowSig = JSON.stringify([k, stepText, whoText, actionText, basisText, trail]);
        if (!r.liveEl) { r.liveEl = make('div', 'an-step-live'); r.el.append(r.liveEl); }
        if (rowSig === r.liveSig) return true;
        r.liveSig = rowSig;
        r.liveEl.className = 'an-step-live' + (k ? ' is-' + k : '');
        const parts = [];
        if (stepText || (isActive && (whoText || actionText))) {
          const nowRow = make('div', 'an-step-now');
          if (stepText) nowRow.append(make('span', 'an-step-phase', isActive && !/^(当前|正在)/.test(stepText) ? '当前：' + stepText : stepText));
          if (whoText) nowRow.append(make('span', 'an-step-who', whoText));
          if (isActive && actionText) nowRow.append(make('span', 'an-step-action', actionText));
          parts.push(nowRow);
        }
        if (basisText) parts.push(make('div', 'an-step-basis', basisText));
        if (trail.length) {
          const trailEl = make('div', 'an-step-trail');
          trailEl.setAttribute('role', 'list');
          for (const item of trail) {
            const subState = ['done', 'doing', 'todo'].includes(item.state) ? item.state : 'todo';
            const sub = make('div', 'an-step-sub s-' + subState);
            sub.setAttribute('role', 'listitem');
            const body = make('div', 'an-sub-body');
            const head = make('div', 'an-sub-head');
            head.append(make('span', 'an-sub-label', item.label));
            if (item.who) head.append(make('span', 'an-sub-who', item.who));
            body.append(head);
            if (item.basis) body.append(make('span', 'an-sub-basis', item.basis));
            sub.append(make('i', 'an-sub-dot'), body);
            trailEl.append(sub);
          }
          parts.push(trailEl);
        }
        r.liveEl.replaceChildren(...parts);
        return true;
      }

      function renderLive(data) {
        const listSteps = data.steps.filter(s => s && typeof s.name === 'string');
        if (!listSteps.length) return false;
        const sig = JSON.stringify(listSteps.map(s => [s.name, s.state, s.progressLabel || '', s.who || '', s.live || null]));
        const hasDoing = listSteps.some(s => s.state === 'doing');
        if (hasDoing) { if (liveTag.parentNode !== titleBar) titleBar.append(liveTag); }
        else if (liveTag.parentNode) liveTag.remove();
        if (!block.title && data.title && !titleText.textContent) titleText.textContent = data.title;
        titleBar.hidden = !titleText.textContent && !hasDoing;
        if (sig === liveSig) return true;
        const initial = !liveSig && rows.length === 0;
        liveSig = sig;
        listSteps.forEach((step, i) => {
          const r = ensureRow(i, initial);
          const rawName = String(step.name || ''), sep = rawName.indexOf(' · ');
          const primary = sep >= 0 ? rawName.slice(0, sep) : rawName;
          const summary = sep >= 0 ? rawName.slice(sep + 3) : '';
          const k = ['done', 'doing', 'wait', 'stuck'].includes(step.state) ? step.state : '';
          r.n.textContent = primary;
          r.el.className = k;
          r.s.textContent = k === 'done' ? '' : k === 'doing' && step.trouble?.quiet ? '重试中' : (LIVE_STATE[step.state] ?? '没开始');
          const drewLive = paintLiveDetail(r, k, step);
          r.t.textContent = summary || (!drewLive && (k === 'doing' || k === 'wait' || k === 'stuck') && step.progressLabel ? step.progressLabel : '');
        });
        while (rows.length > listSteps.length) rows.pop().el.remove();
        return true;
      }

      function sync() {
        const data = resolveLive();
        if (data) { bound = true; renderLive(data); return; }
        if (liveTag.parentNode) { liveTag.remove(); titleBar.hidden = !titleText.textContent; }
      }

      return { sync, update(items) {
        staticItems = items;
        const data = resolveLive();
        if (data) { bound = true; renderLive(data); return; }
        if (liveTag.parentNode) { liveTag.remove(); titleBar.hidden = !titleText.textContent; }
        items.forEach((it, i) => {
          const [name, s = '', note = ''] = cells(it.text);
          const r = ensureRow(i, true);
          if (r.liveEl) { r.liveEl.remove(); r.liveEl = null; r.liveSig = ''; }
          r.n.textContent = name; r.t.textContent = note;
          if (it.whole || it.text.split('|').length > 2) { const k = state(s); r.el.className = k; r.s.textContent = k === 'done' ? '' : s; }
        });
      } };
    },

    // 对照：第一行是各方案的名字，后面一行一个维度；好的那格前面加 *
    compare(host, block, tools) {
      const wrap = make('div', 'an-scroll'), table = make('table'), rows = [];
      if (block.title) host.append(make('div', 'an-title', block.title));
      wrap.append(table); host.append(wrap);
      return { update(items) { items.forEach((it, i) => {
        const c = cells(it.text);
        let r = rows[i];
        if (!r) { r = rows[i] = make('tr'); table.append(r); tools.enter(r, RISE); }
        c.forEach((text, k) => {
          let td = r.children[k];
          if (!td) { td = make(i === 0 || k === 0 ? 'th' : 'td'); r.append(td); }
          td.classList.toggle('best', /^\*(?!\*)/.test(text));
          td.textContent = window.AnswerParts.bare(text.replace(/^\*(?!\*)\s*/, ''));
        });
      }); } };
    },

    // 多选：名字 | 说明 | 选
    pick(host, block, tools) {
      const list = make('div', 'an-picks'), rows = [], go = make('button', 'an-go');
      if (block.title) host.append(make('div', 'an-title', block.title));
      go.type = 'button'; host.append(list, go);
      let done = false;
      const picked = () => rows.filter(r => r.on).map(r => r.n.textContent);
      const lead = (block.title || '这几项') + '，我选：';
      function sync() {
        const sent = tools.view.ctx.picked?.(lead);
        if (typeof sent === 'string') { const names = sent.split('、'); for (const r of rows) r.on = names.includes(r.n.textContent); }
        for (const r of rows) { r.b.setAttribute('aria-pressed', String(r.on)); r.b.disabled = typeof sent === 'string' || !done; }
        const n = picked().length;
        go.hidden = typeof sent === 'string' || !done; go.disabled = !n; go.textContent = n ? '就选这 ' + n + ' 项' : '先选几项';
      }
      go.addEventListener('click', () => { const text = lead + picked().join('、'); go.disabled = true; tools.view.ctx.say?.(text); });
      return { sync, update(items, closed) {
        items.forEach((it, i) => {
          const [name, note = '', on = ''] = cells(it.text);
          let r = rows[i];
          if (!r) {
            r = rows[i] = { b: make('button'), n: make('b'), t: make('span'), on: hold(tools, i) || false }; r.b.type = 'button';
            r.b.append(r.n, r.t); list.append(r.b); tools.enter(r.b, RISE);
            r.b.addEventListener('click', () => { r.on = hold(tools, i, !r.on); r.touched = true; sync(); });
          }
          r.n.textContent = name; r.t.textContent = note;
          if (it.whole && /选|✓|yes/i.test(on) && !r.touched && hold(tools, i) === undefined) r.on = true;
        });
        done = closed; sync();
      } };
    },

    // AI 现画：一小段 HTML / SVG / 脚本，关在隔离框里跑（sketch.html：不能联网，碰不到软件和文件）。写的时候先把画面露出来，写完才跑脚本
    sketch(host, block, tools) {
      if (block.title) host.append(make('div', 'an-title', block.title));
      const f = make('iframe', 'an-sketch'), tall = Math.min(520, Math.max(120, num(block.attrs.h) || 260));
      f.setAttribute('sandbox', 'allow-scripts'); f.setAttribute('scrolling', 'no'); f.title = block.title || 'AI 画的图'; f.style.height = tall + 'px';
      let source = '', closed = false, ready = false, sent = 0, timer = null, watch = null;
      const self = { f, rest: () => clearTimeout(watch) };
      sketches.add(self);
      const look = () => { const s = getComputedStyle(document.documentElement), o = {}; for (const k of ['--bg', '--panel', '--text', '--muted', '--line', '--soft', '--accent', '--accent-text', '--gold', '--ok', '--wait', '--danger', '--font-sans', '--ease-out', ...[0, 1, 2, 3, 4].map(i => '--an-' + i)]) o[k] = s.getPropertyValue(k).trim(); return o; };
      const post = () => { timer = null; sent = Date.now(); 
        if (!ready) return;
        f.contentWindow?.postMessage({ look: look(), html: source, run: closed, calm: Boolean(window.Motion?.calm()) }, '*');
        if (closed) { clearTimeout(watch); watch = setTimeout(() => { if (f.isConnected && !document.hidden) giveUp(self); }, 5000); }
      };
      const hear = e => {
        if (e.source !== f.contentWindow || !e.data) return;
        if (e.data.ready) { ready = true; post(); }
        else if (e.data.ran) clearTimeout(watch);
        else if (Number.isFinite(e.data.height)) f.style.height = Math.min(640, Math.max(60, Math.ceil(e.data.height))) + 'px';
      };
      window.addEventListener('message', hear);
      matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (ready) f.contentWindow?.postMessage({ look: look() }, '*'); });
      f.src = 'sketch.html';
      host.append(f);
      return { update(items, done) {
        const text = items.map(i => i.text).join('\n');
        if (text === source && done === closed) return;
        source = text; closed = done;
        if (done) { clearTimeout(timer); post(); } else if (!timer) timer = setTimeout(post, Math.max(0, 160 - (Date.now() - sent)));
      } };
    },

    list(host, block, tools) {
      const rows = [];
      if (block.title) host.append(make('div', 'an-title', block.title));
      return { update(items) { items.forEach((it, i) => { if (!rows[i]) { host.append(rows[i] = make('p', 'an-li')); rows[i].append(make('i'), make('span')); tools.enter(rows[i], RISE); } rows[i].lastChild.textContent = cells(it.text).filter(Boolean).join('　'); }); } };
    },
  };

  window.AnswerBlocks = { draw, enter, unfold };
})();

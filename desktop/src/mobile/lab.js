'use strict';
// 手机上看实验（2026-12-23 用户试过演示后要的）：白板点开研究层，步骤上面多一条「大数字 + 小曲线」，点它从底下升起一页：
// 手指在图上拖，上面的大数字跟着变。曲线之外的图按课题来，由 result-figures.js 画，和电脑研究页是同一份。
//   PhoneLab.mount(sheet, { api, toast, sheetIn, sheetOut })  ->  { card(project, floor), close(speed) }
// 数来自电脑的 experiment 动作（src/research-figures.js experiment），这里不算任何结论。
(function () {
  const FRESH = 8000;   // 同一条需求这么久之内不再问电脑要一次
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const NS = 'http://www.w3.org/2000/svg';
  const S = (tag, attrs, to) => { const n = document.createElementNS(NS, tag); for (const k in attrs) n.setAttribute(k, attrs[k]); to?.append(n); return n; };
  const num = v => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('en-US') : Math.abs(v) >= 100 ? String(+v.toFixed(1)) : String(+(+v).toPrecision(3)));
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  // 从基线到目标的位置，0..1，右边总是更好
  function place(data) {
    const vs = [...data.points.map(p => p.value), ...(data.target === null ? [] : [data.target])], lo = Math.min(...vs), hi = Math.max(...vs);
    return v => (hi === lo ? .5 : clamp((data.op === '<=' ? hi - v : v - lo) / (hi - lo), 0, 1));
  }

  function mount(sheet, { api, toast, sheetIn, sheetOut }) {
    const $ = c => sheet.querySelector('.' + c), M = window.Motion;
    const got = new Map();      // 需求 -> { data, at, asking }
    let view = null, open = null, frame = 0;
    const key = (project, request) => project + '|' + request;

    function spark(data) {
      const svg = S('svg', { class: 'lab-spark', viewBox: '0 0 96 40', 'aria-hidden': 'true' }), vs = data.points.map(p => p.value), all = [...vs, ...(data.target === null ? [] : [data.target])];
      const lo = Math.min(...all), hi = Math.max(...all), y = v => (hi === lo ? 20 : 35 - (v - lo) / (hi - lo) * 30), x = i => (vs.length < 2 ? 88 : 4 + i / (vs.length - 1) * 84);
      if (data.target !== null) S('line', { class: 'lab-goal', x1: 0, x2: 96, y1: y(data.target), y2: y(data.target) }, svg);
      S('polyline', { class: 'lab-line', points: vs.map((v, i) => x(i) + ',' + y(v)).join(' ') }, svg);
      S('circle', { class: 'lab-dot', cx: x(vs.length - 1), cy: y(vs.at(-1)), r: 3.5 }, svg);
      return svg;
    }
    function fill(box, entry) {
      const data = entry.data;
      box.hidden = !data;
      if (!data) return;
      const last = data.points.at(-1), words = el('span', 'lab-card-words'), n = el('b', '', last ? num(last.value) : '');
      if (last && data.unit) n.append(el('small', '', data.unit));
      words.append(el('span', '', last ? data.label : '看这一轮的图'), ...(last ? [n] : []));
      box.replaceChildren(words, ...(last ? [spark(data)] : []));
      box.setAttribute('aria-label', (last ? data.label + ' ' + num(last.value) + data.unit + '，' : '') + '点开看曲线和图');
    }
    // the strip above a research floor's steps; nothing until its computer has a measured round
    function card(project, floor) {
      const request = floor.steps?.request;
      if (floor.template !== 'research' || !project || !request) return null;
      const id = key(project, request), entry = got.get(id) || { data: null, at: 0, asking: false }, box = el('button', 'lab-card');
      got.set(id, entry);
      entry.box = box;
      box.type = 'button';
      box.addEventListener('click', () => show(project, request, floor.steps.title || floor.name));
      fill(box, entry);
      if (!entry.asking && Date.now() - entry.at > FRESH) {
        entry.asking = true;
        api('experiment', { project, request }).then(data => {
          const first = !entry.data, sig = JSON.stringify(data);
          if (sig === entry.sig) return;
          Object.assign(entry, { data, sig });
          fill(entry.box, entry);
          if (data && first) M.animate(entry.box, [{ opacity: 0, transform: 'translateY(-6px)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', easing: 'out' });
        }).catch(() => { /* an older computer, or away: the steps are there without it */ }).finally(() => { entry.asking = false; entry.at = Date.now(); });
      }
      return box;
    }

    function big(v, unit, words) {
      const n = $('lab-num'), from = open.shown;
      cancelAnimationFrame(frame);
      $('lab-when').textContent = words;
      if (v === null) { n.textContent = ''; open.shown = null; return; }
      const put = x => { n.textContent = num(x); if (unit) n.append(el('small', '', unit)); };
      open.shown = v;
      if (from === null || from === undefined || open.unit !== unit || M.calm()) put(v);
      else {
        let t0 = 0;
        const ms = M.ms('fast', 1.4), step = t => { t0 ||= t; const k = clamp((t - t0) / ms, 0, 1); put(from + (v - from) * (1 - (1 - k) ** 3)); if (k < 1) frame = requestAnimationFrame(step); };
        frame = requestAnimationFrame(step);
      }
      open.unit = unit;
    }
    function way(data) {
      const box = $('lab-way'), base = data.points[0];
      box.replaceChildren();
      open.way = null;
      if (!base || (data.points.length < 2 && data.target === null)) return;
      const at = place(data), x = v => at(v) * 100 + '%', part = (cls, v, text) => { const n = el('span', cls, text); if (v !== null) n.style.left = x(v); box.append(n); return n; };
      const gone = part('lab-gone', null), me = part('lab-me', base.value);
      part('lab-from', base.value); part('lab-below', base.value, num(base.value));
      if (data.target !== null) { part('lab-to', data.target); part('lab-above', data.target, (data.op === '<=' ? '≤ ' : '≥ ') + num(data.target)); }
      box.append(me);
      open.way = v => { const a = at(base.value), b = at(v); me.style.left = b * 100 + '%'; gone.style.left = Math.min(a, b) * 100 + '%'; gone.style.width = Math.abs(b - a) * 100 + '%'; };
    }
    function show(project, request, title) {
      const data = got.get(key(project, request))?.data;
      if (!data) return;
      open = { shown: null, unit: '', way: null };
      sheet.querySelector('h2').textContent = title;
      way(data);
      const figures = [...(data.points.length ? [{ kind: 'curve', title: data.label, unit: data.unit, target: data.target, points: data.points }] : []), ...data.figures];
      const host = $('lab-fig');
      host.replaceChildren();
      view = window.ResultFigures.mount(host, { figures, load: async image => (await api('experiment-image', { project, request, image })).src,
        onRead: r => {
          const way = r.kind === 'curve' && Boolean(open.way), turn = () => sheet.classList.toggle('has-way', way);
          // another figure: the number above it comes or goes, the figure slides to its place
          if (!sheet.hidden && sheet.classList.contains('has-way') !== way) M.flow(() => [...sheet.children].filter(n => n.offsetHeight), turn, { axis: 'y' }); else turn();
          big(r.value, r.unit, r.text);
          if (r.kind === 'curve') open.way?.(r.value);
        } });
      sheetIn(sheet);
      view.play(M.ms('slow'));
      sheet.querySelector('.rf-stage').focus({ preventScroll: true });
    }
    function close(speed = 0) { cancelAnimationFrame(frame); sheetOut(sheet, speed); }
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !sheet.hidden) close(); });
    return { card, close };
  }
  window.PhoneLab = { mount, place };
})();

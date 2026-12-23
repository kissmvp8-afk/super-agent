'use strict';
// 过程回放「长卷」的排版（2026-12-22 用户选的 A 长卷）：one development request from its first outline to its delivery, laid out as a
// handscroll: time runs left to right, a module is one strand of ink. Pure: the ledger's times in (work.story, seconds), positions out;
// request-scroll.js paints them.
//
//   ScrollPlan.layout(story, { now, title }) -> null | { W, H, mid, x0, x1, done, rows, ink, marks, folds, ticks, hits, at(x), xOf(t) }
//     ink    what the brush draws, uncovered as time passes: { kind: 'flow' | 'trunk' | 'write' | 'check' | 'back' | 'wait' | 'note', … }
//     marks  what appears at one moment: { kind: 'draft' | 'seal' | 'face' | 'name' | 'ok' | 'stop' | 'note' | 'pick' | 'look', x, y, … }
//     folds  hours when nobody worked, folded away like paper: { x0, x1, words, you }
//
// Widths: a stretch where somebody works is as long as it took; every step still gets room for its face (MIN), and a long idle stretch
// is one fold. So lengths compare within the work, and the ticks and folds say what the clock said.
(function () {
  const MIN = { write: 74, check: 66, back: 96 }, FOLD = 96, IDLE = 180, X0 = 330, TAIL = 190, TOP = 112, FOOT = 96;
  const num = v => typeof v === 'number' && Number.isFinite(v);

  function span(seconds) {
    const m = Math.max(1, Math.round(seconds / 60)), h = Math.floor(m / 60), d = Math.floor(h / 24);
    if (d) return d + ' 天' + (h % 24 ? ' ' + (h % 24) + ' 小时' : '');
    return h ? h + ' 小时' + (m % 60 ? ' ' + (m % 60) + ' 分' : '') : m + ' 分钟';
  }
  const pad = n => String(n).padStart(2, '0');
  const hm = t => { const d = new Date(t * 1000); return pad(d.getHours()) + ':' + pad(d.getMinutes()); };
  const day = t => { const d = new Date(t * 1000); return d.getMonth() + 1 + ' 月 ' + d.getDate() + ' 日'; };

  function clean(story, now) {
    const modules = (Array.isArray(story?.modules) ? story.modules : []).map((m, i) => ({ i, name: String(m?.name || '模块 ' + (i + 1)), after: (m?.after || []).filter(a => Number.isInteger(a) && a !== i && a < story.modules.length) }));
    const has = i => Number.isInteger(i) && i >= 0 && i < modules.length;
    const steps = (story?.steps || []).filter(s => has(s.module) && num(s.start)).map(s => ({ ...s, live: !num(s.end), end: Math.max(s.start, num(s.end) ? s.end : now) })).sort((a, b) => a.start - b.start);
    return { modules, steps, marks: (story?.marks || []).filter(m => num(m.at)), outlines: (story?.outlines || []).filter(o => num(o.at)),
      messages: (story?.messages || []).filter(m => has(m.from) && has(m.to) && num(m.at)), decisions: (story?.decisions || []).filter(d => has(d.module) && num(d.asked)),
      finals: (story?.finals || []).filter(f => num(f.at)), tweaks: (story?.tweaks || []).filter(t => has(t.module) && num(t.at)) };
  }

  function layout(story, { now = Date.now() / 1000, title = '' } = {}) {
    if (!story || !num(story.started)) return null;
    const s = clean(story, now);
    if (!s.modules.length) return null;
    const approved = num(story.approved) ? Math.min(story.approved, story.started) : story.started;
    const delivered = s.marks.filter(m => m.kind === 'applied').map(m => m.at), last = delivered.at(-1);
    // the work is over when it was delivered and nothing was asked since; else the scroll ends at the newest thing on it
    const done = num(last) && !s.steps.some(x => x.start > last || x.live) && !s.tweaks.some(t => t.at > last) && s.marks.at(-1).kind === 'applied';
    const drafts = s.outlines.filter(o => o.at <= approved + 1).slice(-6);

    // ---- time to paper ----
    const stops = new Set([approved, ...drafts.map(o => o.at), ...s.steps.flatMap(x => [x.start, x.end]), ...s.marks.map(m => m.at), ...s.tweaks.map(t => t.at), ...s.finals.map(f => f.at),
      ...s.decisions.flatMap(d => [d.asked, ...(num(d.answered) ? [d.answered] : [])]), ...(num(story.finished) ? [story.finished] : [])]);
    if (!done && (s.steps.some(x => x.live) || s.decisions.some(d => !num(d.answered)))) stops.add(now);
    const T = [...stops].sort((a, b) => a - b), X = [X0], folds = [];
    const starts = new Map(), needs = new Map();   // the longest path over the stops: a step never gets narrower than its face
    for (const x of s.steps) starts.set(x, T.indexOf(x.start));
    const want = (to, from, w) => { const list = needs.get(to) || []; list.push([from, w]); needs.set(to, list); };
    for (const x of s.steps) want(T.indexOf(x.end), starts.get(x), x.kind === 'write' ? MIN.write : x.outcome === 'changes' ? MIN.back : MIN.check);
    drafts.forEach((o, i) => { if (i) want(T.indexOf(o.at), T.indexOf(drafts[i - 1].at), 92); });
    if (drafts.length) want(T.indexOf(approved), T.indexOf(drafts.at(-1).at), 96);
    for (const at of delivered) { const i = T.indexOf(at); want(i, Math.max(0, i - 1), 170); if (i + 1 < T.length) want(i + 1, i, 150); }
    const firstWork = s.steps.length ? T.indexOf(s.steps[0].start) : -1;
    if (firstWork > 0) want(firstWork, T.indexOf(approved), 118);
    // what everyone was doing between two stops: working, or waiting for the person
    const busyAt = (a, b) => s.steps.some(x => x.start <= a && x.end >= b);
    const planning = b => drafts.some(o => o.at === b && o.author !== 'user');
    let busy = 0;
    for (let i = 1; i < T.length; i++) if (busyAt(T[i - 1], T[i])) busy += T[i] - T[i - 1];
    const perMin = Math.max(2, Math.min(34, 2300 / Math.max(1, busy / 60)));
    const yours = (a, b) => (b <= approved && drafts.length > 0) || s.decisions.some(d => d.asked <= a && (!num(d.answered) || d.answered >= b))
      || (num(story.finished) && story.finished <= a) || delivered.some(t => t === b);
    for (let i = 1; i < T.length; i++) {
      const dt = T[i] - T[i - 1], working = busyAt(T[i - 1], T[i]) || planning(T[i]);
      const idle = !working && dt >= IDLE;
      let w = idle ? FOLD : (dt / 60) * (working ? perMin : Math.min(perMin, 12));
      if (planning(T[i])) w = Math.min(w, 150);
      let x = X[i - 1] + w;
      for (const [from, least] of needs.get(i) || []) x = Math.max(x, X[from] + least);
      if (idle) {
        const roomy = x - X[i - 1] - FOLD, mid = (X[i - 1] + x) / 2;
        folds.push({ x0: roomy > 0 ? mid - 40 : X[i - 1] + 8, x1: roomy > 0 ? mid + 40 : x - 8, from: T[i - 1], to: T[i], you: yours(T[i - 1], T[i]), words: (yours(T[i - 1], T[i]) ? '等你 ' : '停了 ') + span(dt) });
      }
      X.push(x);
    }
    const xOf = t => {
      if (t <= T[0]) return X[0];
      let i = 1;
      while (i < T.length && T[i] < t) i++;
      if (i >= T.length) return X.at(-1);
      return X[i - 1] + (X[i] - X[i - 1]) * (T[i] === T[i - 1] ? 1 : (t - T[i - 1]) / (T[i] - T[i - 1]));
    };
    const at = x => {
      let i = 1;
      while (i < X.length && X[i] < x) i++;
      if (i >= X.length) return T.at(-1);
      return T[i - 1] + (T[i] - T[i - 1]) * (X[i] === X[i - 1] ? 1 : Math.max(0, x - X[i - 1]) / (X[i] - X[i - 1]));
    };

    // ---- acts: up to the first delivery, then one per 「说一句话就能改」 ----
    const acts = [];
    const bounds = [...delivered.filter((t, i) => i === 0 || s.steps.some(x => x.start > delivered[i - 1] && x.start <= t)), Infinity];
    let from = -Infinity;
    for (const to of bounds) { const own = s.steps.filter(x => x.start > from && x.start <= to); if (own.length) acts.push({ from, to, first: !acts.length, steps: own }); from = to; }
    const ink = [], marks = [], hits = [], runs = [];
    for (const act of acts) for (const m of s.modules) {
      const own = act.steps.filter(x => x.module === m.i);
      if (own.length) runs.push({ act, m, steps: own, x0: xOf(own[0].start), x1: xOf(Math.max(...own.map(x => x.end))) });
    }
    const runOf = (act, i) => runs.find(r => r.act === act && r.m.i === i);
    const endX = act => (act.to === Infinity ? X.at(-1) : xOf(act.to) - 128);
    // a strand keeps its row until the last module that needs it has begun, or until the delivery
    for (const r of runs) {
      const next = r.act.first ? runs.filter(o => o.act === r.act && o.m.after.includes(r.m.i)) : [];
      r.next = next.length > 0;
      r.hold = Math.max(r.x1, ...(r.next ? next.map(o => o.x0) : [r.act.to === Infinity ? r.x1 : endX(r.act)]));
      const answered = s.decisions.filter(d => d.module === r.m.i && d.asked >= r.steps[0].start && d.asked <= r.act.to).map(d => xOf(num(d.answered) ? d.answered : now));
      r.hold = Math.max(r.hold, ...answered);
    }
    const rows = [];   // the x each row is taken until
    for (const r of [...runs].sort((a, b) => a.x0 - b.x0 || a.m.i - b.m.i)) {
      const mine = r.m.after.map(a => runOf(r.act, a)).filter(o => o && o.row !== undefined).map(o => o.row);
      const free = i => rows[i] === undefined || rows[i] < r.x0 - 40 || (mine.includes(i) && rows[i] <= r.x0 + 1);
      let row = mine.find(free);
      if (row === undefined) { row = 0; while (!free(row)) row++; }
      r.row = row;
      rows[row] = r.hold;
    }
    const n = Math.max(1, rows.length), gap = n <= 4 ? 116 : n <= 7 ? 96 : 84;
    // row 0 in the middle, the next ones above and below it in turn
    const place = i => (i % 2 ? -(i + 1) / 2 : i / 2), low = Math.min(...Array.from({ length: n }, (_, i) => place(i))), high = Math.max(...Array.from({ length: n }, (_, i) => place(i)));
    const H = Math.max(560, TOP + FOOT + 80 + (high - low) * gap), centre = TOP + (H - TOP - FOOT) / 2;
    const yOf = row => centre + (place(row) - (low + high) / 2) * gap, mid = centre;
    for (const r of runs) r.y = yOf(r.row);

    // ---- the opening: drafts of the outline, your seal ----
    const xa = xOf(approved);
    ink.push({ kind: 'trunk', d: [['M', X0 - 70, mid], ['L', xa, mid]], x: X0 - 70 });
    drafts.forEach((o, i) => { const x = xOf(o.at); marks.push({ kind: 'draft', x, y: mid, lines: 4 + Math.min(3, i), ai: o.author === 'user' ? null : o.ai, check: o.author === 'critic' });
      hits.push({ x: x - 26, y: mid - 34, w: 52, h: 68, head: o.author === 'critic' ? '给大纲挑毛病' : o.author === 'user' ? '你改了大纲' : '写大纲', ai: o.author === 'user' ? null : o.ai, when: day(o.at) + ' ' + hm(o.at) }); });
    marks.push({ kind: 'seal', seal: 'nuo', x: xa, y: mid, size: 66 });
    hits.push({ x: xa - 33, y: mid - 33, w: 66, h: 66, head: '你点头开工', when: day(approved) + ' ' + hm(approved) });

    const curve = (x0, y0, x1, y1) => { const c = Math.min(90, (x1 - x0) * 0.55); return [['M', x0, y0], ['C', x0 + c, y0, x1 - c, y1, x1, y1]]; };
    const flow = (x0, y0, x1, y1) => {   // along its own row first, over to the other one at the end
      if (x1 <= x0) return;
      const turn = Math.max(x0, x1 - 96), d = turn > x0 ? [['M', x0, y0], ['L', turn, y0], ...curve(turn, y0, x1, y1).slice(1)] : curve(x0, y0, x1, y1);
      ink.push({ kind: 'flow', d, x: x0 });
    };
    for (const act of acts) {
      const own = runs.filter(r => r.act === act), fromX = act.first ? xa + 34 : xOf(act.from) + 60;
      if (!act.first) ink.push({ kind: 'trunk', d: [['M', xOf(act.from) + 58, mid], ['L', Math.min(...own.map(r => r.x0)) - 92, mid]], x: xOf(act.from) });
      for (const r of own) {
        const needsFirst = act.first ? r.m.after.map(a => runOf(act, a)).filter(o => o && o.x0 < r.x0) : [];
        if (needsFirst.length) for (const o of needsFirst) {
          const before = [...o.steps.map(x => x.end), ...s.decisions.filter(d => d.module === o.m.i && num(d.answered)).map(d => d.answered)].map(xOf).filter(x => x <= r.x0 + 1);
          flow(before.length ? Math.max(...before) : Math.min(o.x1, r.x0 - 60), o.y, r.x0, r.y);
        } else {   // starts from the trunk: over to its row at once, then along it
          const start = act.first ? fromX : Math.max(fromX, Math.min(...own.map(q => q.x0)) - 92), over = Math.min(r.x0, start + 96);
          ink.push({ kind: 'flow', d: [...curve(start, mid, over, r.y), ['L', r.x0, r.y]], x: start });
        }
        strand(r);
        if (act.to !== Infinity && !r.next) flow(r.leave ?? r.x1, r.y, endX(act), mid);
      }
      if (act.to !== Infinity) {
        const e = xOf(act.to), x = endX(act);
        ink.push({ kind: 'trunk', d: [['M', x, mid], ['L', e - 8, mid]], x });
        marks.push({ kind: 'seal', seal: 'yan', x: x + 38, y: mid, size: act.first ? 60 : 46 }, { kind: 'seal', seal: 'cheng', x: e + 6, y: mid, size: act.first ? 100 : 72 });
        const looked = s.finals.filter(f => f.at > act.from && f.at <= act.to && f.outcome === 'ok').at(-1);
        hits.push({ x, y: mid - 34, w: 72, h: 68, head: '整个成品验过', ai: looked?.ai || null, when: hm(looked ? looked.at : num(story.finished) && act.first ? Math.min(story.finished, act.to) : act.to) },
          { x: e - 44, y: mid - 50, w: 100, h: 100, head: act.first ? '交付' : '改好了，再交付', when: day(act.to) + ' ' + hm(act.to) });
      }
    }

    function strand(r) {
      const { y, steps } = r;
      marks.push({ kind: 'name', x: r.x0 + 30, y: y - 27, text: r.act.first ? r.m.name : r.m.name + '，再改一处', at: r.x0 });
      let prev = null;
      for (const x of steps) {
        const a = xOf(x.start), b = xOf(x.end), write = x.kind === 'write';
        if (prev !== null && a - prev > 2) ink.push({ kind: 'flow', d: [['M', prev, y], ['L', a, y]], x: prev });
        const ended = x.outcome === 'failed' || x.outcome === 'stopped';
        if (write) ink.push({ kind: 'write', x: a, x1: b, y, faint: ended });
        else ink.push({ kind: 'check', x: a, x1: x.outcome === 'changes' ? b - 32 : b, y, bad: x.outcome === 'changes', faint: ended });
        if (!write && x.outcome === 'changes') ink.push({ kind: 'back', x: b - 34, d: [['M', b - 34, y], ['C', b + 42, y, b + 38, y + 58, b - 22, y + 56], ['C', b - 78, y + 54, b - 66, y + 7, b, y]] });
        marks.push({ kind: 'face', x: a, y, ai: x.ai, check: !write, r: write ? 19 : 15 });
        if (ended) marks.push({ kind: 'stop', x: b, y });
        hits.push({ x: a - 16, y: y - 22, w: Math.max(40, b - a + 16), h: 44, head: r.m.name + ' · ' + (write ? (x.round > 1 ? '第 ' + x.round + ' 次写' : '写') : x.outcome === 'changes' ? '检查，退回' : x.outcome === 'ok' ? '检查，通过' : '检查') + (ended ? '，中断' : ''),
          ai: x.ai, model: x.model || null, when: hm(x.start) + ' – ' + (x.live ? '现在' : hm(x.end)) + ' · ' + span(x.end - x.start) });
        prev = Math.max(prev ?? b, b);
        if (!write && x.outcome === 'ok' && x === steps.filter(q => q.kind !== 'write' && q.outcome === 'ok').at(-1)) marks.push({ kind: 'ok', x: b, y });
      }
      for (const d of s.decisions.filter(d => d.module === r.m.i && d.asked >= steps[0].start && d.asked <= r.act.to)) {
        const a = xOf(d.asked), open = !num(d.answered), b = open ? X.at(-1) : xOf(d.answered);
        if (b - a > 6 && !steps.some(x => xOf(x.start) >= a && xOf(x.start) < b)) ink.push({ kind: 'wait', d: [['M', Math.max(a, prev), y], ['L', b, y]], x: Math.max(a, prev) });
        marks.push({ kind: 'pick', x: b, y, no: d.chosen === 1, open, asked: d.chosen === d.recommended });
        hits.push({ x: b - 20, y: y - 20, w: 40, h: 40, head: r.m.name + ' · ' + (open ? '等你验收' : d.chosen === 1 ? '你退回了' : '你验收通过'), when: open ? hm(d.asked) + ' 起' : hm(d.answered) });
        r.leave = Math.max(r.leave ?? prev, b);
      }
    }
    // 退回上一版: the delivery itself came back
    for (const m of s.marks.filter(m => m.kind === 'unapplied')) { const x = xOf(m.at); ink.push({ kind: 'back', x: x - 34, d: [['M', x - 34, mid], ['C', x + 42, mid, x + 38, mid + 58, x - 22, mid + 56], ['C', x - 78, mid + 54, x - 66, mid + 7, x, mid]] });
      hits.push({ x: x - 50, y: mid - 10, w: 90, h: 76, head: '你退回了这次交付', when: day(m.at) + ' ' + hm(m.at) }); }
    // the whole product looked at and sent back: a checker's face under the clock
    for (const f of s.finals.filter(f => f.outcome === 'changes')) { const x = xOf(f.at); marks.push({ kind: 'look', x, y: 84, ai: f.ai, check: true, r: 13 }); hits.push({ x: x - 16, y: 68, w: 32, h: 32, head: '看过整个成品，还要改', ai: f.ai, when: hm(f.at) }); }
    // one module told another something
    let noteX = -Infinity;
    for (const m of s.messages) {
      const act = acts.find(a => m.at > a.from && m.at <= a.to), a = act && runOf(act, m.from), b = act && runOf(act, m.to), x = xOf(m.at);
      if (!a || a.y === undefined || x - noteX < 46) continue;
      const to = b && b.row !== a.row && b.x0 <= x + 90 && b.hold >= x ? b.y : null;
      if (to === null) continue;
      noteX = x;
      const dir = Math.sign(to - a.y), y0 = a.y + dir * 12, y1 = to - dir * 12;
      ink.push({ kind: 'note', d: [['M', x, y0], ['C', x + 4, y0 + (y1 - y0) * 0.4, x + 30, y0 + (y1 - y0) * 0.6, x + 34, y1]], x });
      marks.push({ kind: 'note', x: x + 17, y: (y0 + y1) / 2 });
      hits.push({ x: x - 2, y: (y0 + y1) / 2 - 16, w: 38, h: 32, head: a.m.name + ' 告诉 ' + b.m.name, when: hm(m.at) });
    }

    // ---- the clock along the top ----
    const x1 = X.at(-1), W = x1 + TAIL, ticks = [];
    let seen = '';
    const tick = (x, t) => { const d = day(t), last = ticks.at(-1); if (last && last.text === hm(t) && d === seen) return; ticks.push({ x, text: hm(t), day: d === seen ? null : d }); seen = d; };
    const clear = x => folds.every(f => x < f.x0 - 34 || x > f.x1 + 34) && (!ticks.length || x - ticks.at(-1).x > 120);
    const after = folds.map(f => f.x1 + 36).filter(x => x < x1);
    for (const x of [...Array.from({ length: Math.max(1, Math.ceil((x1 - X0) / 240)) }, (_, i) => X0 + i * 240), ...after].sort((a, b) => a - b)) if (x <= x1 && clear(x)) tick(x, at(x));
    return { title: String(title || ''), W, H, mid, x0: X0 - 70, x1: done ? x1 + 70 : x1, done, rows: n, ink, marks: marks.sort((a, b) => a.x - b.x), folds, ticks, hits, at, xOf,
      strands: runs.map(r => ({ y: r.y, row: place(r.row) - low, module: r.m.i })), from: T[0], to: T.at(-1), count: s.modules.length,
      crew: [...new Set([...drafts.map(o => o.ai), ...s.steps.map(x => x.ai)].filter(Boolean))], words: day(T[0]) + (day(T[0]) === day(T.at(-1)) ? ' ' : ' ' + hm(T[0]) + ' 到 ' + day(T.at(-1)) + ' ') + (day(T[0]) === day(T.at(-1)) ? hm(T[0]) + ' – ' : '') + hm(T.at(-1)) };
  }
  const api = { layout, span, hm };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.ScrollPlan = api;
})();

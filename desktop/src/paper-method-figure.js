'use strict';
// 论文的方法流程图（2026-12-22）：AI 只说「有哪些部件、谁连到谁」，对着最好一轮的真实代码（paper-code.js）和方法一章；
// 另一家 AI 拿同一份代码核对；位置、字号、线条由这里排，画成和数据图同一套的矢量图。核对不过就不放图，论文照常出。
const { createHash } = require('node:crypto');
const { scene } = require('./paper-figures');
const { scanPromptInjection } = require('./paper-integrity');
const disclosure = require('./ai-disclosure');
const codeText = require('./paper-code');

const MAX_NODES = 12, MAX_EDGES = 20, ROUNDS = 2;
const KINDS = Object.freeze({
  input: { fill: '#f1efe9', border: '#8a8578' },
  module: { fill: '#ffffff', border: '#4a4a4a' },
  ours: { fill: '#fdebc8', border: '#b36b00' },
  loss: { fill: '#f9ddd2', border: '#b04a1c' },
  output: { fill: '#d9efe6', border: '#00765a' },
});
// Figure text states structure; results, percentages and long numbers belong to the evidence tables.
const RESULT = /\d\s*[%％]|\d+\.\d+|\d{3,}|\{\{|\[\[|[\\$<>]/;

function words(value, max, what) {
  const t = String(value ?? '').replace(/\s+/g, ' ').trim();
  if (!t || t.length > max) throw new Error(what + '为空或太长');
  if (RESULT.test(t)) throw new Error(what + '里不要写数值、公式或标记：' + t);
  if (!scanPromptInjection(t).clean) throw new Error(what + '含隐藏或诱导指令');
  return t;
}
function shape(input) {
  if (!input || typeof input !== 'object') throw new Error('方法图不是 JSON 对象');
  if (!Array.isArray(input.nodes) || input.nodes.length < 3 || input.nodes.length > MAX_NODES) throw new Error('方法图要有 3～' + MAX_NODES + ' 个部件');
  const ids = new Set();
  const nodes = input.nodes.map(v => {
    const id = String(v?.id || '');
    if (!/^[A-Za-z][\w-]{0,30}$/.test(id) || ids.has(id)) throw new Error('部件编号无效或重复');
    ids.add(id);
    if (!Object.hasOwn(KINDS, v.kind)) throw new Error('部件类型只能是 ' + Object.keys(KINDS).join('、'));
    return { id, label: words(v.label, 32, '部件名'), kind: v.kind };
  });
  if (!Array.isArray(input.edges) || !input.edges.length || input.edges.length > MAX_EDGES) throw new Error('方法图要有 1～' + MAX_EDGES + ' 条连线');
  const seen = new Set();
  const edges = input.edges.map(e => {
    const key = e?.from + '>' + e?.to;
    if (!ids.has(e?.from) || !ids.has(e?.to) || e.from === e.to || seen.has(key)) throw new Error('有连线指向不存在的部件、自己，或重复了');
    seen.add(key);
    return { from: e.from, to: e.to, ...(e.label ? { label: words(e.label, 16, '连线说明') } : {}), ...(e.dashed === true ? { dashed: true } : {}) };
  });
  for (const v of nodes) if (!edges.some(e => e.from === v.id || e.to === v.id)) throw new Error('「' + v.label + '」没有连到任何部件');
  return { caption: words(input.caption, 160, '图注'), nodes, edges };
}
function read(text, tag) {
  const m = String(text || '').match(new RegExp('<<<' + tag + '\\s*([\\s\\S]+?)\\s*' + tag + '>>>'));
  if (!m) throw new Error('没有按格式回答');
  return JSON.parse(m[1]);
}

// ---- layout -------------------------------------------------------------------------------------------------------------------
// Layered (Sugiyama style): longest path gives the layer, a link that closes a loop is turned round for the layering only, a link
// that skips layers gets invisible waypoints so no line runs through a box, then each layer is ordered by where its neighbours sit.
// Helvetica's own advance widths (space to ~, per 1000 em), so centred text really is centred.
const HELVETICA = [278,278,355,556,556,889,667,191,333,333,389,584,278,333,278,278,556,556,556,556,556,556,556,556,556,556,278,278,584,584,584,556,
  1015,667,667,722,722,667,611,778,722,278,500,667,556,833,722,778,667,778,722,667,611,722,667,944,667,667,611,278,278,278,469,556,
  333,556,556,500,556,556,278,556,556,222,222,500,222,833,556,556,556,556,333,500,278,556,500,722,500,500,500,334,260,334,584];
const wide = t => [...t].reduce((n, ch) => n + (HELVETICA[ch.codePointAt(0) - 32] ?? 1000) / 1000, 0);
function wrap(text, max) {
  const out = [''];
  for (const part of text.match(/[\x21-\x7e]+|\s+|[^\x00-\x7f]/g) || []) {
    const last = out[out.length - 1];
    if (last && wide(last + part.trimEnd()) > max) out.push(part.trimStart()); else out[out.length - 1] = last + part;
  }
  return out.map(l => l.trim()).filter(Boolean);
}
function layering(spec) {
  const state = {}, flip = new Set(), out = id => spec.edges.filter(e => e.from === id);
  const visit = id => {
    state[id] = 1;
    for (const e of out(id)) { if (state[e.to] === 1) flip.add(e); else if (!state[e.to]) visit(e.to); }
    state[id] = 2;
  };
  const fed = new Set(spec.edges.map(e => e.to));
  for (const v of [...spec.nodes].sort((a, b) => fed.has(a.id) - fed.has(b.id))) if (!state[v.id]) visit(v.id);
  const links = spec.edges.map(e => ({ e, a: flip.has(e) ? e.to : e.from, b: flip.has(e) ? e.from : e.to, flipped: flip.has(e) }));
  const layer = Object.fromEntries(spec.nodes.map(v => [v.id, 0]));
  for (let i = 0; i < spec.nodes.length; i++) for (const l of links) layer[l.b] = Math.max(layer[l.b], layer[l.a] + 1);
  // a source used only further on sits right before the part that uses it
  for (const v of spec.nodes) if (!links.some(l => l.b === v.id)) {
    const next = links.filter(l => l.a === v.id).map(l => layer[l.b]);
    if (next.length) layer[v.id] = Math.min(...next) - 1;
  }
  const rows = Array.from({ length: Math.max(...Object.values(layer)) + 1 }, () => []);
  for (const v of spec.nodes) rows[layer[v.id]].push({ ...v });
  for (const [k, l] of links.entries()) {
    l.path = [l.a];
    for (let y = layer[l.a] + 1; y < layer[l.b]; y++) { const id = '~' + k + '.' + y; rows[y].push({ id, way: true }); l.path.push(id); }
    l.path.push(l.b);
  }
  const place = () => Object.fromEntries(rows.flatMap(r => r.map((v, i) => [v.id, (i + 0.5) / r.length])));
  const near = {};
  for (const l of links) for (let i = 1; i < l.path.length; i++) { (near[l.path[i]] ??= []).push(l.path[i - 1]); (near[l.path[i - 1]] ??= []).push(l.path[i]); }
  const crossings = () => {
    const at = place(); let sum = 0;
    const segs = rows.map(() => []);
    for (const l of links) for (let i = 1; i < l.path.length; i++) segs[layer[l.a] + i - 1].push([at[l.path[i - 1]], at[l.path[i]]]);
    for (const list of segs) for (const [i, p] of list.entries()) for (const q of list.slice(i + 1)) if ((p[0] - q[0]) * (p[1] - q[1]) < 0) sum++;
    return sum;
  };
  let best = rows.map(r => [...r]), least = crossings();
  for (let turn = 0; turn < 12 && least; turn++) {
    const order = rows.map((_, i) => i); if (turn % 2) order.reverse();
    for (const y of order) {
      const at = place(), mean = v => { const list = near[v.id] || []; return list.length ? list.reduce((a, id) => a + at[id], 0) / list.length : at[v.id]; };
      const score = new Map(rows[y].map(v => [v.id, mean(v)]));
      rows[y].sort((a, b) => score.get(a.id) - score.get(b.id));
    }
    const now = crossings();
    if (now < least) { least = now; best = rows.map(r => [...r]); }
  }
  return { rows: best, links };
}
// Within its layer each box moves towards the middle of what it is linked to, without changing the order or getting too close:
// long lines run straight instead of zigzagging.
function settle(rows, links, at, across, max, min, gap) {
  const pos = across ? 'y' : 'x', size = across ? 'h' : 'w', near = {};
  for (const l of links) for (let i = 1; i < l.path.length; i++) {
    const [a, b] = [l.path[i - 1], l.path[i]], w = at[a].v.way && at[b].v.way ? 8 : at[a].v.way || at[b].v.way ? 2 : 1;
    (near[a] ??= []).push([b, w]); (near[b] ??= []).push([a, w]);
  }
  const mid = id => at[id][pos] + at[id][size] / 2;
  for (let turn = 0; turn < 40; turn++) for (const r of turn % 2 ? [...rows].reverse() : rows) {
    const want = r.map(v => {
      const list = near[v.id] || [], total = list.reduce((n, [, w]) => n + w, 0);
      return (total ? list.reduce((n, [id, w]) => n + mid(id) * w, 0) / total : mid(v.id)) - at[v.id][size] / 2;
    });
    // pushed right in order, then back from the far edge, and the two averaged: centred, in order, never overlapping
    const low = [], high = [];
    for (const [i, v] of r.entries()) low[i] = Math.max(want[i], i ? low[i - 1] + at[r[i - 1].id][size] + gap : min);
    for (let i = r.length - 1; i >= 0; i--) high[i] = Math.min(want[i], i < r.length - 1 ? high[i + 1] - gap - at[r[i].id][size] : max - at[r[i].id][size]);
    const next = r.map((_, i) => (low[i] + high[i]) / 2);
    for (let i = r.length - 1; i >= 0; i--) next[i] = Math.min(next[i], i < r.length - 1 ? next[i + 1] - gap - at[r[i].id][size] : max - at[r[i].id][size]);
    for (const [i, v] of r.entries()) at[v.id][pos] = Math.max(next[i], i ? at[r[i - 1].id][pos] + at[r[i - 1].id][size] + gap : min);
  }
  const all = Object.values(at), left = Math.min(...all.map(b => b[pos])), right = Math.max(...all.map(b => b[pos] + b[size]));
  for (const b of all) b[pos] += (min + max - left - right) / 2;
}
const cuts = (r, [ax, ay], [bx, by]) => {
  for (let k = 0; k <= 24; k++) {
    const x = ax + (bx - ax) * k / 24, y = ay + (by - ay) * k / 24;
    if (x > r.x && x < r.x + r.w && y > r.y && y < r.y + r.h) return true;
  }
  return false;
};
// main: the direction the method runs (down the column, or left to right when there is room); cross: across it.
function layout(spec, W, font, across, slack = 1) {
  const { rows, links } = layering(spec);
  const pad = 5, line = font * 1.25, edge = 4, gapCross = 12;
  const labelled = rows.map((_, y) => links.filter(l => l.e.label && rows[y].some(v => v.id === l.path[0])));
  const gap = rows.map((_, y) => (y === rows.length - 1 ? 0 : across
    ? Math.max(20, ...labelled[y].map(l => wide(l.e.label) * font * 0.9 + 14)) : labelled[y].length ? 27 * slack : 18 * slack));
  let boxW;
  if (across) {
    boxW = (W - 2 * edge - gap.reduce((a, b) => a + b, 0)) / rows.length;
    if (boxW < font * 6.5) return null;
    boxW = Math.min(boxW, font * 13);
  } else {
    const need = Math.max(...spec.nodes.map(v => wide(v.label))) * font + 2 * pad + 6;
    boxW = Math.min(font * 17, Math.max(font * 8, need), ...rows.filter(r => r.some(v => !v.way)).map(r => {
      const ways = r.filter(v => v.way).length;
      return (W - 2 * edge - gapCross * (r.length - 1) - 14 * ways) / (r.length - ways);
    }));
  }
  if (boxW < font * 4) return null;
  const at = {};
  for (const r of rows) for (const v of r) if (!v.way) { v.lines = wrap(v.label, (boxW - 2 * pad) / font); v.bh = v.lines.length * line + 2 * pad; }
  const real = rows.flat().filter(v => !v.way), tall = Math.max(...real.map(v => v.bh));
  let H;
  if (across) {
    const sizes = rows.map(r => r.reduce((s, v) => s + (v.way ? 8 : v.bh), 0) + (r.length - 1) * gapCross);
    H = Math.max(...sizes) + 2 * edge;
    const used = boxW * rows.length + gap.reduce((a, b) => a + b, 0);
    let x = (W - used) / 2;
    for (const [i, r] of rows.entries()) {
      let y = (H - sizes[i]) / 2;
      for (const v of r) { const h = v.way ? 8 : v.bh; at[v.id] = { x, y, w: boxW, h, v }; y += h + gapCross; }
      x += boxW + gap[i];
    }
  } else {
    let y = edge;
    for (const [i, r] of rows.entries()) {
      const each = v => (v.way ? 14 : boxW), sum = r.reduce((s, v) => s + each(v), 0) + (r.length - 1) * gapCross;
      let x = (W - Math.min(sum, W - 2 * edge)) / 2;
      const h = Math.max(...r.map(v => (v.way ? 0 : v.bh)), r.every(v => v.way) ? 4 : 0);
      for (const v of r) { at[v.id] = { x, y: y + (v.way ? 0 : (h - v.bh) / 2), w: each(v), h: v.way ? h : v.bh, v }; x += each(v) + gapCross; }
      y += h + gap[i];
    }
    H = y + edge;
  }
  settle(rows, links, at, across, (across ? H : W) - edge, edge, gapCross);
  // Several lines on one side of a box are spread along it, in the order of where they come from.
  const ports = {}, mid = b => (across ? b.y + b.h / 2 : b.x + b.w / 2);
  for (const l of links) for (let i = 1; i < l.path.length; i++) {
    (ports[l.path[i - 1] + '/out'] ??= []).push({ l, i, to: mid(at[l.path[i]]) });
    (ports[l.path[i] + '/in'] ??= []).push({ l, i, to: mid(at[l.path[i - 1]]) });
  }
  const where = new Map();
  for (const [key, list] of Object.entries(ports)) {
    const [id, side] = key.split('/'), b = at[id];
    list.sort((p, q) => p.to - q.to);
    for (const [k, p] of list.entries()) {
      const t = (k + 1) / (list.length + 1);
      const c = across ? b.y + b.h * t : b.x + b.w * t, m = across ? (side === 'out' ? b.x + b.w : b.x) : side === 'out' ? b.y + b.h : b.y;
      where.set(p.l.e.from + '>' + p.l.e.to + '/' + p.i + '/' + side, across ? [m, c] : [c, m]);
    }
  }
  const lines = links.map(l => {
    const key = l.e.from + '>' + l.e.to, pts = [];
    for (let i = 1; i < l.path.length; i++) pts.push(where.get(key + '/' + i + '/out'), where.get(key + '/' + i + '/in'));
    return { e: l.e, pts: l.flipped ? pts.reverse() : pts, first: l.flipped ? pts.slice(-2) : pts.slice(0, 2) };
  });
  const tags = [], small = font * 0.9;
  for (const l of lines) if (l.e.label) {
    const w = wide(l.e.label) * small + 4, h = small * 1.2;
    const others = lines.filter(o => o !== l);
    const clear = r => !others.some(o => o.pts.some((q, i) => i && cuts(r, o.pts[i - 1], q)));
    // on the line first, then beside it; a place no other line runs through is better, so nobody reads the word for the wrong arrow
    const spots = [0, -1, 1].flatMap(side => [0.5, 0.38, 0.62, 0.26, 0.74].map(t => {
      const x = l.first[0][0] + (l.first[1][0] - l.first[0][0]) * t, y = l.first[0][1] + (l.first[1][1] - l.first[0][1]) * t;
      return { x: Math.min(Math.max(1, x - w / 2 + (across ? 0 : side * (w / 2 + 2))), W - w - 1), y: y - h / 2 + (across ? side * (h / 2 + 2) : 0), w, h };
    })).filter(r => ![...tags, ...Object.values(at).filter(b => !b.v.way)].some(o => r.x < o.x + o.w && o.x < r.x + r.w && r.y < o.y + o.h && o.y < r.y + r.h));
    const pick = spots.find(clear) || (slack >= 2 ? spots[0] : null);
    if (pick) tags.push({ ...pick, text: l.e.label }); else return slack < 3 ? layout(spec, W, font, across, slack * 1.5) : null;
  }
  return { W, H, boxes: Object.values(at).filter(b => !b.v.way), lines, tags, line, pad, small, tall };
}
// One column when it fits, across both columns when it does not.
function drawing(spec, opts) {
  try { return drawn(spec, opts); } catch (e) {
    if ((opts.cols || 'single') !== 'single' || !scene({ venue: opts.venue }).c.venueId) throw e;
    try { return { ...drawn(spec, { ...opts, cols: 'double' }), full: true }; } catch { throw e; }
  }
}
function drawn(spec, opts) {
  const { widthPt: W, bodyPt: font } = scene({ ...opts, aspect: 0.5 }).c;
  const ours = spec.nodes.some(v => v.kind === 'ours'), legend = ours ? font * 1.9 : 0;
  const across = layout(spec, W, font, true), down = layout(spec, W, font, false);
  const plan = across && (!down || across.H < down.H) ? across : down;
  if (!plan) throw new Error('方法图的部件太多，这个栏宽排不下');
  const g = scene({ ...opts, aspect: (plan.H + legend) / W });
  if (g.h + 0.5 < plan.H + legend) throw new Error('方法图太高，一页放不下');
  const arrow = ([x0, y0], [x1, y1]) => {
    const d = Math.hypot(x1 - x0, y1 - y0) || 1, ux = (x1 - x0) / d, uy = (y1 - y0) / d, s = 4.2;
    g.polygon([[x1, y1], [x1 - ux * s - uy * s * 0.5, y1 - uy * s + ux * s * 0.5], [x1 - ux * s + uy * s * 0.5, y1 - uy * s - ux * s * 0.5]], '#444444');
  };
  for (const l of plan.lines) { g.line(l.pts, '#444444', l.e.dashed ? [3, 2] : [], 0.8); arrow(l.pts.at(-2), l.pts.at(-1)); }
  for (const b of plan.boxes) {
    const k = KINDS[b.v.kind], t = b.v.kind === 'ours' ? 1.4 : 0.8;
    g.rect(b.x, b.y, b.w, b.h, k.border);
    g.rect(b.x + t, b.y + t, b.w - 2 * t, b.h - 2 * t, k.fill);
    for (const [i, text] of b.v.lines.entries())
      g.label(b.x + (b.w - wide(text) * font) / 2, b.y + (b.h - b.v.lines.length * plan.line) / 2 + plan.line * i + font * 0.98, text, font);
  }
  for (const t of plan.tags) { g.rect(t.x, t.y, t.w, t.h, '#ffffff'); g.label(t.x + 2, t.y + plan.small * 0.95, t.text, plan.small); }
  if (ours) {
    const zh = /[\u4e00-\u9fff]/.test(spec.caption + spec.nodes.map(v => v.label).join('')), text = zh ? '本文提出的部分' : 'Proposed in this work', y = plan.H + font * 0.4;
    g.rect(4, y, font, font, KINDS.ours.border); g.rect(5, y + 1, font - 2, font - 2, KINDS.ours.fill);
    g.label(8 + font, y + font * 0.88, text, font * 0.9);
  }
  return { ...g.finish(), plan };
}

// ---- when and by whom ---------------------------------------------------------------------------------------------------------
// The venue says whether an AI-assisted diagram may go in; one that does not take them gets none, whatever was drawn before.
const allowed = disclosure.autoDiagram;
const chapterOf = p => (p.sections || []).findIndex(c => codeText.isMethod(c.title) && !/^(?:附录|appendix)/i.test(c.title.trim()));
const shown = p => (p?.methodFigure?.spec && allowed(p) ? p.methodFigure : null);

const FORMAT = '{"caption":"一句图注","nodes":[{"id":"a","label":"部件名","kind":"input|module|ours|loss|output"}],"edges":[{"from":"a","to":"b","label":"可省略的短说明","dashed":false}]}';
function drawPrompt({ goal, chapter, code, language, before, note }) {
  return '论文方法流程图 · 画\n目标：' + goal + '\n方法一章正文：\n' + String(chapter).slice(0, 9000) + codeText.material(code) +
    (before ? '\n上一版：' + JSON.stringify(before) + '\n要改的地方：' + note : '') +
    '\n说出这个方法的部件和流向，软件会照它画成图。只画正文写到、代码里也有的部件，4～9 个最好，最多 ' + MAX_NODES + ' 个；我们新提出或改动的部件标 ours，输入数据标 input，损失或目标函数标 loss，最后的产出标 output，其余标 module。' +
    '箭头是数据或控制真正的流向；梯度回传、停止梯度、定期同步这类用 dashed:true 并写短说明。部件名用' + language + '，和正文同一套叫法，中文不超过 12 字；不写数值、公式、文件名和函数名。' +
    '\n只回答：\n<<<FIGURE_JSON\n' + FORMAT + '\nFIGURE_JSON>>>';
}
function checkPrompt({ goal, chapter, code, spec }) {
  return '论文方法流程图 · 核对\n目标：' + goal + '\n方法一章正文：\n' + String(chapter).slice(0, 9000) + codeText.material(code) +
    '\n要核对的图（部件和连线）：\n' + JSON.stringify(spec) +
    '\n对着代码逐条看：每个部件在代码里真的有、每条箭头方向对、该停梯度或该定期同步的画对了、标成 ours 的确实是这次新加或改动的、没有漏掉关键的一步，叫法和正文一致。代码只列出一部分时，没列出的地方不算错。' +
    '\n只回答：\n<<<FIGURE_CHECK\n{"pass":true,"note":"不过时写清哪个部件或箭头错、代码里实际怎样"}\nFIGURE_CHECK>>>';
}
const keyOf = (c, code, venue) => createHash('sha256').update(JSON.stringify([c.body, code.commits, venue])).digest('hex').slice(0, 16);

// Draw and check, or keep what is there. Never throws except when the user stops the floor: a paper without this figure is still a paper.
async function ensure(engine, s, signal) {
  const p = s.paper, c = p.sections?.[chapterOf(p)];
  if (!c?.body || !engine.paperCode) return;
  if (!allowed(p)) { if (!p.methodFigure?.spec) p.methodFigure = { status: 'skipped', note: '目标刊会不接受 AI 画的示意图，没有画方法流程图' }; return; }
  let code = null;
  try { code = engine.paperCode(s.folder, s.request); } catch { /* no readable snapshot */ }
  if (!code) return;
  const key = keyOf(c, code, disclosure.targetVenue(p));
  if (p.methodFigure?.key === key) return;
  const [by, checker] = [c.author, c.reviewer];
  if (!by || !checker || by === checker) return;
  const base = { goal: s.goal, chapter: c.body, code, language: /[\u4e00-\u9fff]/.test(c.body) ? '中文' : '英文' };
  const ask = (pid, prompt, stage) => engine.runAI(pid, prompt, { mode: 'plan', stage, level: 'normal', signal,
    purpose: s.goal.slice(0, 40) + ' · 方法流程图 · ' + (stage === 'check' ? '核对' : '画'),
    activity: { folder: s.folder, request: s.request, step: 'method-figure-' + stage, name: '方法流程图 · ' + (stage === 'check' ? '核对' : '画') } });
  // the text changed after a figure was agreed: check the same figure against the new text first, redraw only if it no longer fits
  let spec = p.methodFigure?.spec || null, note = '', drawnBy = p.methodFigure?.by || null, model = p.methodFigure?.model;
  s.step = 'publish'; engine.save(s);
  for (let drafts = 0; ;) {
    try {
      if (!spec || note) {
        if (drafts++ === ROUNDS) break;
        const out = await ask(by, drawPrompt({ ...base, before: spec, note }), 'draft');
        const next = shape(read(out.tail || out.output, 'FIGURE_JSON'));
        drawing(next, { venue: p.format, cols: p.figureColumns || 'single' });
        spec = next; note = ''; drawnBy = out.actualProvider || by; model = out.actualModel || out.model || '';
      }
      const out = await ask(checker, checkPrompt({ ...base, spec }), 'check');
      const verdict = read(out.tail || out.output, 'FIGURE_CHECK');
      if ((out.actualProvider || checker) === drawnBy) throw new Error('画和核对落到了同一家 AI');
      if (verdict.pass === true) {
        p.methodFigure = { key, status: 'done', spec, chapter: c.title, by: drawnBy, model, checker: out.actualProvider || checker, checkerModel: out.actualModel || out.model || '',
          commits: code.commits, at: Date.now() };
        return;
      }
      note = String(verdict.note || '和代码对不上').slice(0, 600);
    } catch (e) {
      if (signal?.aborted) throw e;
      note = String(e.message || e).slice(0, 300);
    }
  }
  p.methodFigure = { key, status: 'failed', note, at: Date.now() };
}

module.exports = { shape, read, layering, layout, drawing, allowed, chapterOf, shown, drawPrompt, checkPrompt, ensure, KINDS, MAX_NODES, ROUNDS };

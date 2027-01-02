'use strict';
// 实验结果不只画曲线（2026-12-23 用户：「六种都补，按课题自动挑」，再加柱状图和饼图）。评估脚本在 super_agent_metrics.json 的 figures 里
// 写最合适这个课题的一两张图要的数，这里校验、存图片、交给页面（renderer/result-figures.js，电脑和手机同一份画法）。
//   read(raw)                          -> 干净的图；写错的那张丢掉，绝不因为一张图让一轮失败
//   fetchImages(figures, get, dir)     -> 样例图从训练机取回本机；取不回的去掉
//   ofRound(state, r)                  -> 这一轮要画的图：脚本写的，加上消融测完后自动有的一张比高低
//   forChat(figures)                   -> 挂在聊天汇报卡上的精简份：最多 3 张，只有数和图片 id
//   experiment(state, cards)           -> 手机那一页：每一轮的主指标，加最近一轮有图的那几张（cards 是 round-card.js 的，两个文件不能互相 require）
//   image(dir, state, id)              -> 一张样例图的 data URL（只认这个课题自己记过的图）
//
// 八种：bars 比高低 · share 占比 · matrix 对错 · heat 参数 · scatter 取舍 · pairs 个体 · replay 回放 · images 样例
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { safeInventoryPath } = require('./project-assets');

const MAX_FIGURES = 3, MAX_IMAGE = 2 * 1024 * 1024, MAX_IMAGES = 6, MAX_SHARES = 5;
const IMAGE_ID = /^[a-z0-9-]{1,80}\/fig-[a-f0-9]{16}\.(png|jpg)$/i;
const num = v => typeof v === 'number' && Number.isFinite(v);
const list = v => (Array.isArray(v) ? v : []);
const text = (v, max = 24) => (typeof v === 'string' || num(v) ? String(v).replace(/\s+/g, ' ').trim().slice(0, max) : '');
const opt = (key, v) => (v ? { [key]: v } : {});
const axis = a => ({ label: text(a?.label), ...opt('unit', text(a?.unit, 12)), ...(['high', 'low'].includes(a?.better) ? { better: a.better } : {}) });
// longer than what can be drawn: evenly thinned, the first and the last kept
const thin = (rows, max) => (rows.length <= max ? rows : Array.from({ length: max }, (_, i) => rows[Math.round(i * (rows.length - 1) / (max - 1))]));

const READ = {
  bars(f) {
    const items = list(f.items).filter(i => num(i?.value) && text(i.label)).slice(0, 8)
      .map(i => ({ label: text(i.label), value: i.value, ...(num(i.err) && i.err > 0 ? { err: i.err } : {}), ...(i.main === true ? { main: true } : {}) }));
    return items.length > 1 && { items, ...(num(f.target) ? { target: f.target } : {}) };
  },
  share(f) {
    const items = list(f.items).filter(i => num(i?.value) && i.value > 0 && text(i.label)).map(i => ({ label: text(i.label), value: i.value })).sort((a, b) => b.value - a.value);
    if (items.length < 2) return null;
    return items.length > MAX_SHARES ? { kind: 'bars', items: items.slice(0, 8) } : { items };   // 块太多的饼图看不清，换成比高低
  },
  matrix(f) {
    const labels = list(f.labels).map(l => text(l, 12)), n = labels.length;
    const values = list(f.values).map(list);
    return n >= 2 && n <= 10 && labels.every(Boolean) && values.length === n && values.every(r => r.length === n && r.every(v => num(v) && v >= 0)) && { labels, values };
  },
  heat(f) {
    const ticks = a => list(a?.values).map(v => text(v, 10));
    const xs = ticks(f.x), ys = ticks(f.y), values = list(f.values).map(r => list(r).map(v => (num(v) ? v : null)));
    return xs.length >= 2 && ys.length >= 2 && xs.length <= 16 && ys.length <= 16 && values.length === ys.length && values.every(r => r.length === xs.length)
      && values.flat().some(v => v !== null)
      && { x: { ...axis(f.x), values: xs }, y: { ...axis(f.y), values: ys }, values, ...(f.better === 'low' ? { better: 'low' } : {}) };
  },
  scatter(f) {
    const points = thin(list(f.points).filter(p => num(p?.x) && num(p?.y)).map(p => ({ x: p.x, y: p.y, ...opt('label', text(p.label)) })), 80);
    if (points.length < 3) return null;
    const x = axis(f.x), y = axis(f.y);
    // 没有别的点在两边都不比它差：这些点连成一条线。两个方向都说清了哪边好才算。
    const best = x.better && y.better ? front(points, x.better, y.better) : [];
    return { x, y, points, ...(best.length > 1 ? { front: best } : {}) };
  },
  pairs(f) {
    const items = thin(list(f.items).filter(i => num(i?.a) && num(i?.b)).map(i => ({ a: i.a, b: i.b, ...opt('label', text(i.label, 12)) })), 40);
    return items.length > 1 && { from: text(f.from, 8) || '之前', to: text(f.to, 8) || '之后', items, ...(num(f.target) ? { target: f.target } : {}) };
  },
  replay(f) {
    const tracks = list(f.tracks).slice(0, 4).map(t => ({ label: text(t?.label, 12), points: thin(list(t?.points).filter(p => Array.isArray(p) && p.length >= 2 && p.length <= 3 && p.every(num)), 200) }))
      .filter(t => t.label && t.points.length > 1 && t.points.every((p, i) => p.length === t.points[0].length && (!i || p[0] >= t.points[i - 1][0])));
    if (!tracks.length || tracks.some(t => t.points[0].length !== tracks[0].points[0].length)) return null;
    return { x: axis(f.x), tracks, ...(num(f.mark) ? { mark: f.mark } : {}) };
  },
  images(f) {
    const file = v => (typeof v === 'string' && /\.(png|jpe?g)$/i.test(v) && safeInventoryPath(v) ? v : null);
    const items = list(f.items).filter(i => file(i?.file)).slice(0, MAX_IMAGES).map(i => ({ ...opt('label', text(i.label, 12)), file: i.file, ...opt('before', file(i.before)) }));
    return items.length > 0 && { items };
  },
};

function front(points, bx, by) {
  const sx = bx === 'high' ? 1 : -1, sy = by === 'high' ? 1 : -1;
  return points.map((p, i) => i).filter(i => !points.some(q => {
    const dx = sx * (q.x - points[i].x), dy = sy * (q.y - points[i].y);
    return dx >= 0 && dy >= 0 && (dx > 0 || dy > 0);
  })).sort((a, b) => points[a].x - points[b].x || points[a].y - points[b].y);
}

function read(raw) {
  const out = [];
  for (const f of list(raw).slice(0, 12)) {
    if (out.length === MAX_FIGURES) break;
    if (!f || typeof f !== 'object' || !Object.hasOwn(READ, f.kind)) continue;
    const got = READ[f.kind](f);
    if (got) out.push({ kind: f.kind, title: text(f.title, 40), ...opt('unit', text(f.unit, 12)), ...got });
  }
  return out;
}

const typeOf = b => (b.length > 8 && b.readUInt32BE(0) === 0x89504e47 ? 'png' : b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff ? 'jpg' : null);
// get(rel) -> Buffer | null（machine.js picture）。换成本机存下的名字；真的是 PNG/JPG 才留。
async function fetchImages(figures, get, dir) {
  const out = [];
  for (const f of figures) {
    if (f.kind !== 'images') { out.push(f); continue; }
    const items = [];
    const keep = async rel => {
      const bytes = await get(rel, MAX_IMAGE), type = bytes && bytes.length <= MAX_IMAGE ? typeOf(bytes) : null;
      if (!type) return null;
      const name = 'fig-' + createHash('sha256').update(bytes).digest('hex').slice(0, 16) + '.' + type;
      fs.mkdirSync(dir, { recursive: true });
      fs.writeFileSync(path.join(dir, name), bytes);
      return path.basename(dir) + '/' + name;
    };
    for (const i of f.items) {
      const id = await keep(i.file), before = id && i.before ? await keep(i.before) : null;
      if (id) items.push({ ...opt('label', i.label), id, ...opt('before', before) });
    }
    if (items.length) out.push({ ...f, items });
  }
  return out;
}

const primaryOf = state => require('./research-report').primaryMetric(state) || null;

// 同场比和逐块去掉（research-ablation.js）测完的变体，本来就有平均和 95% 误差，不用脚本再写
function ablationBars(state) {
  const plan = state.ablation;
  if (!plan?.variants?.some(v => v.status === 'done' && v.role !== 'full')) return null;
  const { rowName, summaryTable } = require('./research-ablation');
  const main = primaryOf(state), spread = new Map(plan.variants.map(v => [v.id, v.seedValues || []]));
  const items = summaryTable(plan).rows.filter(r => num(r.mean)).slice(0, 8).map(r => {
    const v = spread.get(r.id), sd = v.length > 1 ? Math.sqrt(v.reduce((s, x) => s + (x - r.mean) ** 2, 0) / (v.length - 1)) : 0;
    return { label: text(rowName(r)), value: r.mean, ...(sd > 0 ? { err: sd } : {}), ...(r.id === plan.variants[0].id ? { main: true } : {}) };
  });
  return items.length > 1 ? { kind: 'bars', title: main?.label || '', ...opt('unit', main?.unit), ...(num(main?.target) ? { target: main.target } : {}), items } : null;
}
function ofRound(state, r) {
  const own = list(r.data?.figures).filter(f => f.kind !== 'images' || f.items.every(i => i.id));
  const bars = r.ablationId && r === [...state.rounds].reverse().find(x => x.ablationId) ? ablationBars(state) : null;
  return [...(bars ? [bars] : []), ...own];
}

// 聊天记录只收得下这么多（room-log.js：一个数组最多 100 项，多的会被悄悄砍掉后半段），所以回放先匀着抽稀，头尾都在。
// 存进聊天之前（floors.js）再过一遍，所以这里什么都不信：数重新校验，图片只认本机存下的名字。
const CHAT_POINTS = 80, CHAT_IMAGES = 3;
function forChat(figures) {
  const out = [];
  for (const f of list(figures)) {
    if (out.length === MAX_FIGURES) break;
    if (f?.kind === 'images') {
      const items = list(f.items).filter(i => typeof i?.id === 'string' && IMAGE_ID.test(i.id)).slice(0, CHAT_IMAGES).map(i => ({ ...opt('label', text(i.label, 12)), id: i.id }));
      if (items.length) out.push({ kind: 'images', title: text(f.title, 40), items });
      continue;
    }
    const [got] = read([f]);
    if (got) out.push(got.kind === 'replay' ? { ...got, tracks: got.tracks.map(t => ({ ...t, points: thin(t.points, CHAT_POINTS) })) } : got);
  }
  return out;
}

function experiment(state, cards) {
  const main = primaryOf(state), rounds = list(state?.rounds);
  const points = [];
  if (main) for (const r of rounds) {
    const lane = r.ablationId ? null : cards.get(r.n)?.metrics.find(m => m.key === main.key)?.lanes.find(l => l.kind === 'this');
    if (lane) points.push({ n: r.n, value: lane.value, dots: lane.dots.map(d => d.value).slice(0, 12), ...opt('title', text(r.plan?.title || r.title, 40)) });
  }
  const last = [...rounds].reverse().map(r => ({ r, figures: ofRound(state, r) })).find(x => x.figures.length);
  if (!points.length && !last) return null;
  return { label: main?.label || '', unit: main?.unit || '', op: main?.op || '>=', target: num(main?.target) ? main.target : null, points,
    figures: last ? last.figures : [], figuresOf: last ? last.r.n : null };
}

const known = (state, id) => list(state?.rounds).some(r => list(r.data?.figures).some(f => f.kind === 'images' && f.items.some(i => i.id === id || i.before === id)));
function image(dir, state, id) {
  if (typeof id !== 'string' || !IMAGE_ID.test(id) || !known(state, id)) throw new Error('找不到这张图');
  const bytes = fs.readFileSync(path.join(dir, ...id.split('/')));
  return 'data:image/' + (typeOf(bytes) === 'png' ? 'png' : 'jpeg') + ';base64,' + bytes.toString('base64');
}

module.exports = { MAX_FIGURES, MAX_IMAGE, read, fetchImages, ofRound, forChat, experiment, image };

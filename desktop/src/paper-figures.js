'use strict';
// The paper's data figures, drawn straight at the target venue's column width as vector PDF (for LaTeX) and SVG (for the Markdown
// copy). 2026-12-23 review against the IEEE, Nature and NeurIPS figure rules (/mnt/project-files/super-agent-paper-figures):
// every font is embedded (pdf-font.js); ticks are round numbers with tick marks; the y-axis title runs up the axis; nothing is
// cut at the edges; methods are overlaid in one training-curve figure with the seed mean and a 95% band; bookkeeping metrics
// (seeds finished, step budget) stay in the table; the threshold line says what it is; captions stand on their own; the
// Okabe–Ito colours start with the strongest and keep yellow last; several per-round panels of one experiment become one
// figure with (a), (b), (c).
const specs = require('./data/figure-specs.json');
const { checkStatisticalSoundness } = require('./research-protocol');
const fonts = require('./pdf-font');

const byName = Object.fromEntries(specs.palettes.okabeIto.map((c) => [c.name, c.hex]));
// Strongest contrast on white first; the pale yellow only once seven series share one plot.
const palette = ['blue', 'vermillion', 'bluishGreen', 'orange', 'reddishPurple', 'skyBlue', 'black', 'yellow'].map((k) => byName[k]);
const dashes = [[], [5, 3], [5, 2, 1, 2], [2, 2]];
const aliases = {
  ieee: 'ieee-double', acm: 'acm-sigconf', 'nature-flagship': 'nature',
  // robotics venues use the IEEE two-column template (RA-L and T-RO with the journal option, ICRA and IROS with the conference one)
  ral: 'ieee-double', tro: 'ieee-double', icra: 'ieee-double', iros: 'ieee-double',
};
const PLAIN = ['article', 'lncs', 'markdown', 'prd', 'adr', 'weekly', 'tech-selection', 'competitor'];
// \textwidth of LaTeX's article class at 10 pt: the figure is drawn at the size it is printed instead of being shrunk to fit.
const ARTICLE_WIDTH_PT = 345;
const ptPerMm = 72 / 25.4;
const n = (v) => Number(v.toFixed(3));
const xml = (v) =>
  String(v).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
const SVG_FONT = "Arial, Helvetica, 'Liberation Sans', 'LXGW Neo ZhiSong', 'Songti SC', SimSun, sans-serif";
// Stroke weights at print size: Nature asks for 0.25–1 pt.
const LINE = { data: 1, axis: 0.6, grid: 0.4, tick: 0.6 };
const cjk = (s) => /[\u3400-\u9fff]/.test(String(s || ''));
const number = (v) => Number(v.toPrecision(3));

function venueSpec(venueId) {
  return specs.venues.find((v) => v.id === (aliases[venueId] || venueId)) || null;
}
function venueCanvas(venueId, cols = 'single', aspect = 0.55) {
  const spec = venueSpec(venueId);
  if (!spec && venueId && !PLAIN.includes(venueId)) throw Error('未知图表刊会');
  if (!['single', 'oneAndHalf', 'double'].includes(cols) || !(Number.isFinite(aspect) && aspect > 0))
    throw Error('图表栏宽或纵横比无效');
  if (spec && !spec.widthsPt[cols]) throw Error('所选刊会没有该栏宽');
  const widthPt = spec?.widthsPt[cols] ?? ARTICLE_WIDTH_PT,
    heightPt = n(Math.min(widthPt * aspect, (spec?.maxHeightMm ?? 250) * ptPerMm));
  return {
    venueId: spec?.id || null,
    cols,
    widthPt,
    heightPt,
    widthMm: spec?.widthsMm[cols] ?? n(widthPt / ptPerMm),
    heightMm: n(heightPt / ptPerMm),
    bodyPt: spec?.fonts.bodyPtMax ?? 8,
    minPt: spec?.fonts.bodyPtMin ?? 7,
    panelPt: spec?.fonts.panelLabelPt ?? 8,
    uppercase: spec?.fonts.panelLabelCase === 'uppercase',
    bold: spec?.fonts.panelLabelBold ?? true,
  };
}

// A one-page vector PDF: page content as operator strings and text runs (written once the font subsets are numbered), the fonts
// it used embedded, and one transparency state for confidence bands.
function vectorPDF(items, { widthPt = 380, heightPt = 178, fontSet = null } = {}) {
  const zlib = require('node:zlib');
  const objects = [null, null, null];
  const obj = (body) => { objects.push(Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1')); return objects.length; };
  const { resources, maps } = fontSet ? fonts.embed(fontSet, obj) : { resources: {}, maps: new Map() };
  const stream = items.map((it) => (typeof it === 'string' ? it : it.map((r) => fonts.encodeRun(r, maps)).join(' '))).join('\n') + '\n';
  const packed = zlib.deflateSync(Buffer.from(stream, 'latin1'));
  const content = obj(Buffer.concat([Buffer.from('<< /Length ' + packed.length + ' /Filter /FlateDecode >>\nstream\n'), packed, Buffer.from('\nendstream')]));
  const fontDict = Object.entries(resources).map(([k, v]) => '/' + k + ' ' + v + ' 0 R').join(' ');
  objects[0] = Buffer.from('<< /Type /Catalog /Pages 2 0 R >>');
  objects[1] = Buffer.from('<< /Type /Pages /Count 1 /Kids [3 0 R] >>');
  objects[2] = Buffer.from('<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' + widthPt + ' ' + heightPt + '] /Resources << /Font << ' + fontDict +
    ' >> /ExtGState << /GS1 << /Type /ExtGState /ca 0.22 /CA 1 >> >> >> /Contents ' + content + ' 0 R >>');
  const parts = [Buffer.from('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n', 'latin1')];
  let length = parts[0].length;
  const offsets = [];
  objects.forEach((body, i) => {
    offsets.push(length);
    const chunk = Buffer.concat([Buffer.from(i + 1 + ' 0 obj\n'), body, Buffer.from('\nendobj\n')]);
    parts.push(chunk);
    length += chunk.length;
  });
  parts.push(Buffer.from('xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n' +
    offsets.map((x) => String(x).padStart(10, '0') + ' 00000 n \n').join('') +
    'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + length + '\n%%EOF\n'));
  return Buffer.concat(parts);
}
const rgb = (hex) => [1, 3, 5].map((i) => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');

function scene(opts = {}) {
  const c = opts.canvas || venueCanvas(opts.venue || opts.venueId, opts.cols, opts.aspect),
    { widthPt: W, heightPt: H, bodyPt: font } = c;
  const fs = new fonts.FontSet();
  const pdf = [],
    svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" role="img" width="' + c.widthMm + 'mm" height="' + c.heightMm + 'mm" viewBox="0 0 ' + W + ' ' + H +
        '"><title>' + xml(opts.title || opts.yLabel || 'Measured data') + '</title>',
    ];
  // Everything below draws in a view: the whole canvas, or one panel of it (sub). Coordinates are the view's own, y downwards.
  function view(ox, oy, w, h) {
    const X = (x) => ox + x, Y = (y) => oy + y;
    const path = (pts) => pts.map(([x, y], i) => n(X(x)) + ' ' + n(H - Y(y)) + (i ? ' l' : ' m')).join(' ');
    const pts = (ps) => ps.map(([x, y]) => n(X(x)) + ',' + n(Y(y))).join(' ');
    const v = { c, w, h, font, fonts: fs };
    v.line = (ps, color = '#222222', dash = [], width = LINE.axis) => {
      if (!ps.length) return;
      pdf.push(rgb(color) + ' RG [' + dash.join(' ') + '] 0 d ' + width + ' w ' + path(ps) + ' S');
      svg.push('<polyline fill="none" stroke="' + color + '" stroke-width="' + width + '"' +
        (dash.length ? ' stroke-dasharray="' + dash.join(' ') + '"' : '') + ' points="' + pts(ps) + '"/>');
    };
    v.polygon = (ps, color, alpha = 1) => {
      pdf.push((alpha < 1 ? 'q /GS1 gs ' : '') + rgb(color) + ' rg ' + path(ps) + ' h f' + (alpha < 1 ? ' Q' : ''));
      svg.push('<polygon fill="' + color + '"' + (alpha < 1 ? ' fill-opacity="0.22"' : '') + ' points="' + pts(ps) + '"/>');
    };
    v.rect = (x, y, width, height, color) => {
      pdf.push(rgb(color) + ' rg ' + [X(x), H - Y(y) - height, width, height].map(n).join(' ') + ' re f');
      svg.push('<rect x="' + n(X(x)) + '" y="' + n(Y(y)) + '" width="' + n(width) + '" height="' + n(height) + '" fill="' + color + '"/>');
    };
    v.marker = (x, y, i, color, size = Math.max(1.6, font * 0.22)) => {
      const shape = ['circle', 'square', 'triangle', 'diamond'][i % 4];
      if (shape === 'circle') {
        const k = 0.55228475 * size, px = X(x), py = H - Y(y);
        pdf.push(rgb(color) + ' rg ' + [px + size, py].map(n).join(' ') + ' m ' +
          [[px + size, py + k, px + k, py + size, px, py + size], [px - k, py + size, px - size, py + k, px - size, py],
            [px - size, py - k, px - k, py - size, px, py - size], [px + k, py - size, px + size, py - k, px + size, py]]
            .map((a) => a.map(n).join(' ') + ' c').join(' ') + ' f');
        svg.push('<circle cx="' + n(X(x)) + '" cy="' + n(Y(y)) + '" r="' + n(size) + '" fill="' + color + '"/>');
      } else if (shape === 'square') v.rect(x - size * 0.9, y - size * 0.9, size * 1.8, size * 1.8, color);
      else v.polygon(shape === 'triangle'
        ? [[x, y - size * 1.1], [x + size, y + size * 0.8], [x - size, y + size * 0.8]]
        : [[x, y - size * 1.15], [x + size * 1.15, y], [x, y + size * 1.15], [x - size * 1.15, y]], color);
    };
    v.measure = (t, size = font, bold = false) => fs.width(t, size, bold);
    // Text at (x, y) on its baseline. anchor: start | middle | end along the text direction; rotate 90 runs it upwards.
    v.text = (x, y, value, { size = font, bold = false, anchor = 'start', rotate = 0, color = '#000000' } = {}) => {
      const t = String(value);
      if (!t) return;
      const width = fs.width(t, size, bold), shift = anchor === 'middle' ? width / 2 : anchor === 'end' ? width : 0;
      const px = X(x) - (rotate ? 0 : shift), py = Y(y) + (rotate ? shift : 0);
      const m = rotate ? '0 1 -1 0 ' + n(px) + ' ' + n(H - py) : '1 0 0 1 ' + n(px) + ' ' + n(H - py);
      pdf.push('BT ' + rgb(color) + ' rg ' + m + ' Tm');
      pdf.push(fs.show(t, size, bold));
      pdf.push('ET');
      svg.push('<text x="' + n(X(x)) + '" y="' + n(Y(y)) + '" font-family="' + SVG_FONT + '" font-size="' + size + '"' +
        (bold ? ' font-weight="bold"' : '') + (anchor !== 'start' ? ' text-anchor="' + anchor + '"' : '') +
        (rotate ? ' transform="rotate(-90 ' + n(X(x)) + ' ' + n(Y(y)) + ')"' : '') + (color !== '#000000' ? ' fill="' + color + '"' : '') +
        '>' + xml(t) + '</text>');
    };
    // the older left-aligned call: label(x, y, text, size, bold)
    v.label = (x, y, value, size = font, bold = false) => v.text(x, y, value, { size, bold });
    v.sub = (x, y, sw, sh) => view(ox + x, oy + y, sw, sh);
    // The panel letter (a, b, c; upper case where the venue wants it) at the top left; returns the room it takes.
    v.panel = (index) => {
      if (index == null) return 0;
      const l = typeof index === 'number' ? String.fromCharCode(97 + index) : String(index);
      v.text(1, c.panelPt, c.uppercase ? l.toUpperCase() : l.toLowerCase(), { size: c.panelPt, bold: c.bold });
      return c.panelPt * 1.15;
    };
    return v;
  }
  const g = view(0, 0, W, H);
  g.finish = () => ({ pdf: vectorPDF(pdf, { widthPt: W, heightPt: H, fontSet: fs }), svg: svg.join('\n') + '\n</svg>', meta: { ...c, fontsEmbedded: true } });
  g.gap = opts.panel != null ? g.panel(opts.panel) : 0;
  return g;
}

// Round tick values (1, 2, 2.5, 5 × 10^k) covering [lo, hi] with about `count` ticks.
function niceTicks(lo, hi, count = 5, integer = false) {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) { lo = 0; hi = 1; }
  if (lo === hi) { const gap = Math.abs(lo) * 0.1 || (integer ? 1 : 0.5); lo -= gap; hi += gap; }
  const raw = (hi - lo) / Math.max(1, count - 1), pow = 10 ** Math.floor(Math.log10(raw));
  let step = [1, 2, 2.5, 5, 10].map((m) => m * pow).find((s) => s >= raw * 0.999) || 10 * pow;
  if (integer) step = Math.max(1, Math.round(step));
  const start = Math.floor(lo / step + 1e-9) * step, end = Math.ceil(hi / step - 1e-9) * step;
  const ticks = [];
  for (let v = start, i = 0; v <= end + step * 1e-6 && i < 40; v += step, i++) ticks.push(Number(v.toPrecision(12)));
  return { ticks, lo: ticks[0], hi: ticks.at(-1), step };
}
// Tick text: 30000 -> 30k once the ticks reach 10000 and are whole hundreds; as many decimals as the step needs.
function tickFormat(ticks, step) {
  const big = Math.max(...ticks.map(Math.abs)) >= 10000 && ticks.every((t) => Math.abs(t % 100) < 1e-9);
  const decimals = (s) => { const m = /\.(\d+)$/.exec(String(Number(s.toPrecision(6)))); return m ? m[1].length : 0; };
  if (big) {
    const d = Math.min(2, decimals(step / 1000));
    return (v) => (v === 0 ? '0' : (v / 1000).toFixed(d) + 'k');
  }
  const d = Math.min(6, decimals(step));
  return (v) => { const s = v.toFixed(d); return /^-0(\.0+)?$/.test(s) ? s.slice(1) : s; };
}
const lin = (lo, hi, a, b) => (v) => a + ((v - lo) * (b - a)) / (hi - lo || 1);

// Breaks an axis title into at most two lines that fit `room`; a longer title ends in an ellipsis.
function fitLines(g, text, size, room) {
  if (!text) return [];
  if (g.measure(text, size) <= room) return [text];
  const chars = [...text], lines = [];
  // two lines of about equal length when that fits, so no single character is left on the second line
  if (g.measure(text, size) <= room * 2 * 0.96) {
    let cut = Math.ceil(chars.length / 2);
    while (cut < chars.length && g.measure(chars.slice(0, cut).join(''), size) < g.measure(chars.slice(cut).join(''), size)) cut++;
    while (cut > 1 && g.measure(chars.slice(0, cut).join(''), size) > room) cut--;
    const a = chars.slice(0, cut).join('').trim(), b = chars.slice(cut).join('').trim();
    if (g.measure(b, size) <= room) return [a, b];
  }
  let cur = '', used = 0;
  for (const ch of chars) {
    if (g.measure(cur + ch, size) > room && cur) { lines.push(cur); cur = ''; if (lines.length === 2) break; }
    cur += ch;
    used++;
  }
  if (lines.length < 2 && cur) lines.push(cur);
  if (used < chars.length) {
    let last = lines[1] || lines[0];
    while (last && g.measure(last + '…', size) > room) last = last.slice(0, -1);
    lines[lines.length - 1] = last + '…';
  }
  return lines.map((l) => l.trim());
}

// Axes, ticks, grid and titles for a plot in view g. ys / xs are the data values to cover; xs null means a categorical x axis
// (the caller writes its own category names under it). legend: [{label, i, line}] laid out in rows above the plot.
function chartAxes(g, ys, opts = {}, xs = null, legend = []) {
  const font = g.font, small = Math.max(g.c.minPt, font - 1);
  const lang = opts.lang || (cjk(opts.yLabel) || cjk(opts.xLabel) ? 'zh' : 'en');
  const top0 = (opts.panelGap || 0) + font * 0.5;
  const items = legend.map((it) => ({ ...it, width: 14 + 3 + g.measure(it.label, font) }));
  const rows = [];
  for (const it of items) {
    const row = rows.at(-1);
    if (row && row.width + 8 + it.width <= g.w - 4) { row.items.push(it); row.width += 8 + it.width; } else rows.push({ items: [it], width: it.width });
  }
  const top = top0 + rows.length * font * 1.35 + (rows.length ? font * 0.3 : font * 0.2);
  const bottom = g.h - (font * 1.25 + 3) - (opts.xLabel ? font * 1.35 : 0) - (opts.footnote ? small * 1.35 : 0) - 1;
  const yv = ys.filter(Number.isFinite);
  const yt = niceTicks(Math.min(...yv, Infinity), Math.max(...yv, -Infinity), Math.max(3, Math.min(6, Math.round((bottom - top) / (font * 2.4)) + 1)), opts.yInteger);
  const yFmt = tickFormat(yt.ticks, yt.step);
  const tickW = Math.max(...yt.ticks.map((v) => g.measure(yFmt(v), font)));
  const yLines = fitLines(g, opts.yLabel, font, bottom - top);
  const left = 1.5 + yLines.length * font * 1.15 + (yLines.length ? 2 : 0) + tickW + 3 + 2.5;
  let xt = null, xFmt = null, right = g.w - Math.max(font * 0.6, 3);
  if (xs) {
    const xv = xs.filter(Number.isFinite);
    const lo = Math.min(...xv, Infinity), hi = Math.max(...xv, -Infinity);
    if (opts.xInteger && xv.length && hi - lo <= 12)
      xt = { ticks: Array.from({ length: hi - lo + 1 }, (_, i) => lo + i), lo: lo === hi ? lo - 0.5 : lo, hi: lo === hi ? hi + 0.5 : hi, step: 1 };
    else xt = niceTicks(lo, hi, Math.max(3, Math.min(7, Math.round((g.w - left) / (font * 5)) + 1)), opts.xInteger);
    xFmt = tickFormat(xt.ticks, xt.step);
    const lastX = xt.ticks.filter((v) => v <= xt.hi).at(-1);
    right = Math.min(right, g.w - g.measure(xFmt(lastX), font) / 2 - 1.5);
  }
  const pad = xs && opts.xInteger ? (right - left) * 0.05 : 0;
  const y = lin(yt.lo, yt.hi, bottom, top);
  const x = xt ? lin(xt.lo, xt.hi, left + pad, right - pad) : null;
  for (const v of yt.ticks) {
    const py = y(v);
    if (v !== yt.lo) g.line([[left, py], [right, py]], '#DDDDDD', [], LINE.grid);
    g.line([[left - 2.5, py], [left, py]], '#222222', [], LINE.tick);
    g.text(left - 4, py + font * 0.35, yFmt(v), { anchor: 'end' });
  }
  if (xt) for (const v of xt.ticks) {
    const px = x(v);
    if (px < left - 0.01 || px > right + 0.01) continue;
    g.line([[px, bottom], [px, bottom + 2.5]], '#222222', [], LINE.tick);
    g.text(px, bottom + 3 + font, xFmt(v), { anchor: 'middle' });
  }
  g.line([[left, top], [left, bottom], [right, bottom]], '#222222', [], LINE.axis);
  yLines.forEach((line, i) => g.text(1.5 + font * 0.85 + i * font * 1.15, (top + bottom) / 2, line, { anchor: 'middle', rotate: 90 }));
  if (opts.xLabel) g.text((left + right) / 2, bottom + 3 + font * 2.35, opts.xLabel, { anchor: 'middle' });
  if (opts.footnote) g.text(left, g.h - 2, opts.footnote, { size: small });
  // the threshold's name is written last (over()), where no data line runs: right or left end, above or below the line; on a white
  // patch only when every spot is crossed
  const drawn = [];
  // whether a segment from (x0, y0) to (x1, y1) touches the box (Liang–Barsky clipping), with 1.5 pt of room
  const hits = ([x0, y0], [x1, y1], [a, b, c, d]) => {
    a -= 1.5; b -= 1.5; c += 1.5; d += 1.5;
    let t0 = 0, t1 = 1;
    const dx = x1 - x0, dy = y1 - y0;
    for (const [p, q] of [[-dx, x0 - a], [dx, c - x0], [-dy, y0 - b], [dy, d - y0]]) {
      if (p === 0) { if (q < 0) return false; continue; }
      const r = q / p;
      if (p < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
    }
    return true;
  };
  const crosses = (bx) => drawn.some((ps) => ps.length === 1 ? hits(ps[0], ps[0], bx) : ps.some((pt, i) => i && hits(ps[i - 1], pt, bx)));
  let over = () => {};
  if (Number.isFinite(opts.target)) {
    const py = y(opts.target);
    g.line([[left, py], [right, py]], '#333333', [3, 2], LINE.data * 0.8);
    over = () => {
      const words = (lang === 'zh' ? '门槛 ' : 'Target ') + String(Number(Number(opts.target).toPrecision(6))), tw = g.measure(words, small);
      const spots = [];
      for (const side of ['end', 'start'])
        for (const up of [true, false]) {
          const ty = up ? py - 2 : py + small + 1.5;
          if (ty - small < top - 0.5 || ty > bottom - 1) continue;
          const x0 = side === 'end' ? right - 1 - tw : left + 3;
          spots.push({ side, ty, x0, box: [x0, ty - small * 0.85, x0 + tw, ty + small * 0.2] });
        }
      const spot = spots.find((sp) => !crosses(sp.box)) || spots[0] || { side: 'end', ty: py - 2, x0: right - 1 - tw, box: [right - 1 - tw, py - 2 - small, right - 1, py], patch: true };
      if (!spots.some((sp) => !crosses(sp.box))) g.rect(spot.x0 - 1, spot.ty - small * 0.85, tw + 2, small * 1.05, '#FFFFFF');
      g.text(spot.x0, spot.ty, words, { size: small, color: '#333333' });
    };
  }
  rows.forEach((row, r) => {
    let lx = left + Math.max(0, (right - left - row.width) / 2);
    const ly = top0 + font * (0.9 + r * 1.35);
    for (const it of row.items) {
      if (it.line) g.line([[lx, ly - font * 0.3], [lx + 14, ly - font * 0.3]], palette[it.i % palette.length], dashes[it.i % 4], LINE.data);
      g.marker(lx + 7, ly - font * 0.3, it.i, palette[it.i % palette.length]);
      g.text(lx + 17, ly, it.label);
      lx += it.width + 8;
    }
  });
  return { left, right, top, bottom, y, x, lang, over: () => over(), mark: (ps) => drawn.push(ps) };
}

// The view a chart draws in: the panel it was handed (composite figures) or a canvas of its own.
function frame(opts) {
  if (opts.into) return { g: opts.into, gap: opts.into.panel(opts.panel) };
  const g = scene(opts);
  return { g, gap: g.gap };
}

function draw(series = [], target, opts = {}) {
  const { g, gap } = frame(opts);
  const ss = series.map((s) => ({
    ...s,
    points: (s.points || []).filter((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)),
    band: (s.band || []).filter((p) => p.length === 3 && p.every(Number.isFinite)),
  }));
  const legend = ss.length > 1 ? ss.map((s, i) => ({ label: s.label || (s.round != null ? 'Round ' + s.round : null), i, line: true })).filter((l) => l.label) : [];
  const ax = chartAxes(g, [target, ...ss.flatMap((s) => [...s.points.map((p) => p[1]), ...s.band.flatMap((p) => p.slice(1))])],
    { ...opts, target, panelGap: gap }, ss.flatMap((s) => [...s.points, ...s.band].map((p) => p[0])), legend);
  for (const [i, s] of ss.entries())
    if (s.band.length > 1)
      g.polygon([...s.band.map(([a, , hi]) => [ax.x(a), ax.y(hi)]), ...s.band.toReversed().map(([a, lo]) => [ax.x(a), ax.y(lo)])], palette[i % palette.length], 0.22);
  for (const [i, s] of ss.entries()) {
    const color = palette[i % palette.length], ps = s.points.map(([a, b]) => [ax.x(a), ax.y(b)]);
    g.line(ps, color, dashes[i % 4], LINE.data);
    ax.mark(ps);
    const step = Math.max(1, Math.ceil(ps.length / 12));
    ps.forEach(([px, py], j) => { if (j % step === 0 || j === ps.length - 1) g.marker(px, py, i, color); });
  }
  ax.over();
  return opts.into ? null : g.finish();
}

function drawBarComparison(bars = [], opts = {}) {
  const { g, gap } = frame(opts);
  const rows = bars.filter((b) => b && b.value != null && b.value !== '' && Number.isFinite(Number(b.value)));
  const ax = chartAxes(g, [0, opts.target, ...rows.flatMap((b) => [Number(b.value) - (Number(b.std) || 0), Number(b.value) + (Number(b.std) || 0)])],
    { ...opts, panelGap: gap });
  const zero = Math.min(Math.max(ax.y(0), ax.top), ax.bottom);
  rows.forEach((b, i) => {
    const slot = (ax.right - ax.left) / rows.length, x = ax.left + (i + 0.5) * slot, width = Math.min(slot * 0.54, 25),
      val = Number(b.value), y = ax.y(val);
    g.rect(x - width / 2, Math.min(y, zero), width, Math.abs(y - zero), palette[i % palette.length]);
    if (Number.isFinite(Number(b.std)) && Number(b.std) > 0) {
      const lo = ax.y(val - Number(b.std)), hi = ax.y(val + Number(b.std));
      g.line([[x, lo], [x, hi]]);
      for (const p of [lo, hi]) g.line([[x - 3, p], [x + 3, p]]);
    }
    g.text(x, ax.bottom + 3 + g.font, b.label || 'M' + (i + 1), { anchor: 'middle' });
  });
  ax.over();
  return opts.into ? null : g.finish();
}

function drawDistribution(groups = [], opts = {}) {
  const rows = groups.map((r) => ({ ...r, values: (r.values || []).filter(Number.isFinite) })).filter((r) => r.values.length);
  const stats = rows.map((r) => checkStatisticalSoundness(r.values.map((score, seed) => ({ score, seed }))));
  const { g, gap } = frame(opts);
  const ax = chartAxes(g, [opts.target, ...rows.flatMap((r, i) => [...r.values, stats[i].mean - (stats[i].ci95 || 0), stats[i].mean + (stats[i].ci95 || 0)])],
    { ...opts, panelGap: gap, footnote: 'Mean and 95% t CI (n > 1)' });
  rows.forEach((r, i) => {
    const st = stats[i], slot = (ax.right - ax.left) / rows.length, cx = ax.left + (i + 0.5) * slot,
      jitter = Math.min(slot * 0.3, 10), color = palette[i % palette.length];
    r.values.forEach((v, j) => {
      const px = cx + jitter * (((j * 0.61803399 + 0.5) % 1) - 0.5) * 2;
      g.marker(px, ax.y(v), i, color);
      ax.mark([[px, ax.y(v)]]);
    });
    g.line([[cx - 5, ax.y(st.mean)], [cx + 5, ax.y(st.mean)]], '#222222', [], LINE.data);
    if (st.ci95 != null) {
      const lo = ax.y(st.mean - st.ci95), hi = ax.y(st.mean + st.ci95);
      g.line([[cx, lo], [cx, hi]], '#222222', [], LINE.axis);
      for (const yy of [lo, hi]) g.line([[cx - 3, yy], [cx + 3, yy]], '#222222', [], LINE.axis);
    }
    g.text(cx, ax.bottom + 3 + g.font, ((r.label || '') + ' n=' + r.values.length).trim(), { anchor: 'middle' });
  });
  ax.over();
  return opts.into ? null : g.finish();
}

function drawAblationForest(table = {}, opts = {}) {
  const rows = (table.rows || []).filter((r) => r.id !== 'A0' && Number.isFinite(r.deltaFromA0));
  const canvas = venueCanvas(opts.venue || opts.venueId, opts.cols);
  const g = scene({ ...opts, aspect: Math.max(opts.aspect || 0.55, ((rows.length + 3) * canvas.bodyPt * 2) / canvas.widthPt) });
  const font = g.font, head = g.gap + font * 1.4;
  const idW = Math.max(g.measure('A0'), ...rows.map((r) => g.measure(r.id)));
  const pText = (r) => (Number.isFinite(r.pHolm) ? String(number(r.pHolm)) : 'NA');
  const pW = Math.max(g.measure('Holm p'), ...rows.map((r) => g.measure(pText(r))));
  const left = 3 + idW + 6, right = g.w - pW - 8, top = head + font, bottom = g.h - font * 2.4;
  const all = [0, ...rows.flatMap((r) => [r.deltaFromA0, ...(Array.isArray(r.ci95) ? r.ci95.filter(Number.isFinite) : [])])];
  const xt = niceTicks(Math.min(...all), Math.max(...all), 5);
  const fmt = tickFormat(xt.ticks, xt.step), x = lin(xt.lo, xt.hi, left, right);
  g.line([[x(0), top], [x(0), bottom]], '#555555', [3, 2], LINE.axis);
  g.text((left + right) / 2, head, 'Delta vs A0 (95% CI)', { anchor: 'middle' });
  g.text(g.w - 2, head, 'Holm p', { anchor: 'end' });
  rows.forEach((r, i) => {
    const y = top + ((i + 0.5) * (bottom - top)) / rows.length;
    g.text(3, y + font * 0.35, r.id);
    if (Array.isArray(r.ci95) && r.ci95.length === 2 && r.ci95.every(Number.isFinite)) {
      const [a, b] = r.ci95.map(x);
      g.line([[a, y], [b, y]], '#222222', [], LINE.data);
      for (const px of [a, b]) g.line([[px, y - 2], [px, y + 2]], '#222222', [], LINE.data);
    }
    g.marker(x(r.deltaFromA0), y, i, palette[i % palette.length], Math.max(2, font * 0.28));
    g.text(g.w - 2, y + font * 0.35, pText(r), { anchor: 'end' });
  });
  g.line([[left, bottom], [right, bottom]], '#222222', [], LINE.axis);
  for (const v of xt.ticks) {
    g.line([[x(v), bottom], [x(v), bottom + 2.5]], '#222222', [], LINE.tick);
    g.text(x(v), bottom + 3 + font, fmt(v), { anchor: 'middle' });
  }
  return g.finish();
}

// Several charts of one experiment as one figure, panels (a), (b), (c) side by side: across both columns where the venue has
// two, otherwise across the one text width, wrapping to a second row when a panel would get narrower than about 14 em.
// (Nature, Science and Cell manuscripts are exported in one text column of about 121 mm: the 1.5-column width is the widest that fits.)
function panelCols(venue) {
  const w = venueSpec(venue)?.widthsPt;
  return w?.oneAndHalf ? 'oneAndHalf' : w?.double > w?.single + 1 ? 'double' : 'single';
}
function composite(charts, opts = {}) {
  const cols = panelCols(opts.venue || opts.venueId);
  const base = venueCanvas(opts.venue || opts.venueId, cols);
  const per = Math.max(1, Math.min(charts.length, Math.floor(base.widthPt / (base.bodyPt * 14))));
  const rowsN = Math.ceil(charts.length / per), pw = base.widthPt / per, ph = Math.max(pw * 0.75, base.bodyPt * 12);
  const canvas = venueCanvas(opts.venue || opts.venueId, cols, Math.min((ph * rowsN) / base.widthPt, 3));
  const g = scene({ ...opts, panel: null, canvas, title: opts.title || charts.map((c) => c.title).join(' / ') });
  const realH = canvas.heightPt / rowsN;
  charts.forEach((chart, i) => {
    const into = g.sub((i % per) * pw, Math.floor(i / per) * realH, pw, realH);
    const o = { ...opts, xLabel: chart.xLabel, yLabel: chart.yLabel, xInteger: chart.xInteger, lang: chart.lang, into, panel: i };
    if (chart.kind === 'distribution') drawDistribution(chart.groups, { ...o, target: chart.target });
    else draw(chart.series, chart.target, o);
  });
  const out = g.finish();
  return { ...out, meta: { ...out.meta, panels: charts.length } };
}

function auditFigureSpec(meta = {}, venueId) {
  const c = venueCanvas(venueId, meta.cols);
  const v = specs.venues.find((v) => v.id === c.venueId);
  if (!v) throw Error('请指定目标刊会');
  const f = v.formats,
    issues = [];
  const check = (bad, code) => { if (bad) issues.push(code); };
  const width = meta.widthPt ?? (meta.widthMm != null ? meta.widthMm * ptPerMm : NaN),
    height = meta.heightMm ?? meta.heightPt / ptPerMm;
  check(!Number.isFinite(width) || Math.abs(width - c.widthPt) > 0.1, 'width');
  check(!Number.isFinite(height) || height <= 0 || height > v.maxHeightMm + 0.01, 'height');
  const font = meta.bodyPt ?? meta.fontPt;
  check(!Number.isFinite(font) || font < v.fonts.bodyPtMin || font > v.fonts.bodyPtMax, 'font-size');
  if (meta.fontFamily) check(!v.fonts.preferred.includes(meta.fontFamily), 'font-family');
  if (meta.fontType) check(/type\s*3/i.test(meta.fontType), 'type3');
  if (meta.fontsEmbedded === false) issues.push('font-embed');
  const extended = meta.extendedData && f.extendedDataLimits,
    raster = meta.raster === true || f.raster.includes(String(meta.format).toLowerCase());
  if (extended) {
    if (raster || meta.dpi != null)
      check(!Number.isFinite(meta.dpi) || meta.dpi <= 0 || meta.dpi > extended.maxDpi, 'extended-dpi');
    const mb = meta.fileSizeMb ?? meta.sizeBytes / 1e6;
    check(!Number.isFinite(mb) || mb > extended.maxFileSizeMb, 'extended-file-size');
  } else if (raster)
    check(!Number.isFinite(meta.dpi) || meta.dpi < (meta.lineArt ? f.lineArtMinDpi : f.rasterMinDpi), 'raster-dpi');
  return { ok: !issues.length, issues, venueId: v.id };
}
// Plain words for auditFigureSpec's codes (the submission self-check lists them).
const AUDIT_WORDS = {
  width: '宽度不是刊会栏宽', height: '高度超过刊会上限', 'font-size': '字号不在刊会范围内', 'font-family': '字体不在刊会推荐里',
  type3: '用了 Type 3 字体', 'font-embed': '字体没有嵌入', 'extended-dpi': '扩展数据图分辨率超限', 'extended-file-size': '扩展数据图文件过大', 'raster-dpi': '位图分辨率不够',
};

// One number per round and metric that the table, the bold best value, the curve and its band all share: the mean over
// independent seeds when there are several (with their spread), otherwise the single measurement. Seed order never matters.
function roundValue(r, key, thresholds = []) {
  const st = r?.statisticsByMetric?.[key] || (key === thresholds[0]?.key ? r?.statistics : null);
  // a summary gate (the lowest of five seeds) keeps its own value: its statistics describe the per-seed metric it was taken from
  if (st && st.perSeedOf && Number.isFinite(r?.metrics?.[key])) return { center: r.metrics[key], std: null, ci95: null, seeds: 1 };
  if (st && (st.uniqueSeeds || 0) > 1 && Number.isFinite(st.mean))
    return {
      center: st.mean,
      std: Number.isFinite(st.std) ? st.std : null,
      ci95: Number.isFinite(st.ci95) ? st.ci95 : null,
      seeds: st.uniqueSeeds,
    };
  const v = r?.metrics?.[key];
  return Number.isFinite(v) ? { center: v, std: null, ci95: null, seeds: 1 } : null;
}
// 「默认组训练回报曲线」: no space between a Chinese name and 曲线 (7th CartPole run), one after a Latin name (「loss 曲线」).
const curveTitle = (name) => String(name) + (/[\u4e00-\u9fff]$/.test(String(name)) ? '' : ' ') + '曲线';

// Seed curves -> the mean curve and its 95% t band, on the x values of the seed with most points (the others interpolated inside
// their own range). A point that fewer than two seeds reach gets no band.
function seedBand(bySeed) {
  const lines = Object.values(bySeed || {}).filter((ps) => Array.isArray(ps) && ps.length);
  if (lines.length < 2) return null;
  const points = [], band = [];
  let uneven = false;
  for (const [x, vals] of require('./curve-seeds').align(bySeed)) {
    const st = checkStatisticalSoundness(vals.map((score, seed) => ({ score, seed })));
    points.push([x, st.mean]);
    if (vals.length < lines.length) uneven = true;
    if (vals.length > 1 && Number.isFinite(st.ci95)) band.push([x, st.mean - st.ci95, st.mean + st.ci95]);
  }
  return { points, band, seeds: lines.length, uneven };
}

// A gated metric that only checks the run itself (how many seeds finished, how many steps or seconds it used): it stays in the
// results table and gets no figure (17th CartPole run: 「每组完成的种子数」 was 5 in every round).
const BOOKKEEPING = new RegExp([
  /(^|_)(seeds?|runs?|trials?|episodes?)_(completed|complete|done|finished|run)$/, /(^|_)(max_)?(env_|train(ing)?_|total_)?steps?(_used)?$/,
  /(^|_)budget(_used|_steps|_seconds|_hours)?$/, /wall_?clock/, /(^|_)elapsed(_|$)/, /(^|_)(train(ing)?|run|total)_(seconds|time)$/,
  /完成的(种子|运行|回合|试验)数/, /种子数$/, /(环境|训练|交互|总)步数$/, /预算$/, /(步数|时间|算力|训练)预算/, /(训练|运行|实验|总)(耗时|用时)/,
].map((r) => r.source).join('|'), 'i');
// …but how fast a method gets there or answers is a result, whatever its unit: 「达到 475 分所需的训练步数」, steps_to_475, 推理耗时.
const SPEED_RESULT = /(^|_)(steps?|time|seconds|episodes?)_(to|until)_|converge|infer|latency|达到|所需|收敛|推理|延迟|响应/i;
const bookkeeping = (key, label) => !SPEED_RESULT.test(key + ' ' + label) && (BOOKKEEPING.test(key) || BOOKKEEPING.test(label));

// Which training curves share one plot: the same measure under different groups (default_train_return with zoo_train_return,
// train_loss with val_loss). A tail that is only a unit-like word (learning_rate, success_rate) says nothing about the measure, and
// one-word tails far apart in size (policy_loss 0.01, value_loss 400) would flatten each other: those get plots of their own.
const VAGUE_TAIL = /^(rate|ratio|length|len|size|time|steps?|count|num|number|value|mean|std|min|max|avg|norm|percent|pct)$/i;
function curveFamilies(keys, rounds) {
  const rest = (k) => k.replace(/^[A-Za-z0-9]+_/, '');
  const peak = (k) => Math.max(0, ...rounds.flatMap((r) => (r.curves?.[k] || []).map((p) => Math.abs(p[1]))).filter(Number.isFinite));
  const out = [];
  for (const k of keys) {
    const tail = rest(k), own = tail === k || VAGUE_TAIL.test(tail), size = peak(k);
    const near = (f) => tail.includes('_') || !size || !f.size || Math.max(size, f.size) / Math.min(size, f.size) <= 20;
    const fam = own ? null : out.find((f) => f.tail === tail && near(f));
    if (fam) { fam.keys.push(k); fam.size = Math.max(fam.size, size); } else out.push({ tail: own ? null : tail, keys: [k], size });
  }
  return out.map((f) => ({ id: f.keys.length > 1 ? f.tail : f.keys[0], keys: f.keys }));
}

// What figures the paper gets. Per experiment: a per-round chart for the main metric (the first threshold) and for every other
// gated metric that changes between rounds and is not bookkeeping; one training-curve figure per curve family (default_train_return
// with zoo_train_return), drawn from the adopted round with the seed mean and a 95% band when the script wrote each seed's curve.
// Every chart has a caption that stands alone (what is plotted, n, what the band or whiskers are, what the dashed line is).
function figures(experiments, opts = {}) {
  void opts;
  const out = [];
  const { readableName, unitOf } = require('./metric-names');
  experiments.forEach((exp, e) => {
    // (6th CartPole run) a paper on one experiment captioned every figure 「研究层 · …」: the room name only tells experiments apart
    const head = experiments.length > 1 ? exp.name + ' · ' : '';
    for (const [ti, t] of exp.thresholds.entries()) {
      const values = exp.rounds.map((r) => [r.n, roundValue(r, t.key, exp.thresholds)]).filter(([, v]) => v);
      const points = values.map(([nn, v]) => [nn, v.center]);
      const label = t.label || readableName(t.key) || t.key;
      const unit = unitOf(t.unit || '', label);
      const lang = cjk(label) || cjk(exp.name) ? 'zh' : 'en';
      const flat = points.length >= 2 && points.every((p) => p[1] === points[0][1]);
      if (ti > 0 && (flat || bookkeeping(t.key, label))) continue;
      const groups = exp.rounds
        .map((r) => ({ label: 'R' + r.n, values: r.independentValues?.[t.key] || r.replicates?.[t.key]?.values || [] }))
        .filter((g) => g.values.length);
      const yLabel = unit && !label.endsWith(unit) ? label + ' (' + unit + ')' : label;
      const shownOp = { '>=': '≥', '<=': '≤' }[t.op] || t.op;
      const bar = Number.isFinite(t.target) ? shownOp + ' ' + t.target + (t.unit ? ' ' + t.unit : '') : '';
      const gate = bar ? (lang === 'zh' ? '虚线为验收门槛（' + bar + '）。' : 'Dashed line: acceptance threshold (' + bar + ').') : '';
      if (groups.some((g) => g.values.length <= 20)) {
        const ns = groups.map((g) => g.label + ' n=' + g.values.length).join(lang === 'zh' ? '，' : ', ');
        out.push({
          kind: 'distribution', role: 'rounds', experiment: e, lang,
          groups,
          title: head + label + ' · 独立观测、均值与双侧 95% t CI（n=1 时不估区间）',
          caption: head + (lang === 'zh'
            ? label + '各轮的独立观测。圆点为每个独立观测（' + ns + '），横线为均值，误差棒为双侧 95% t 置信区间（n=1 时不估区间）。' + gate
            : label + ' per round. Dots: independent observations (' + ns + '); bar: mean; whiskers: two-sided 95% t CI (none when n = 1). ' + gate).trim(),
          target: t.target,
          yLabel,
          series: [{ points }],
        });
      } else if (points.length) {
        const band = values.filter(([, v]) => v.ci95 != null).map(([nn, v]) => [nn, v.center - v.ci95, v.center + v.ci95]);
        const seeds = Math.max(...values.map(([, v]) => v.seeds || 1));
        const how = seeds > 1
          ? (lang === 'zh' ? '每点为 ' + seeds + ' 个独立种子的均值' + (band.length >= 2 ? '，阴影为双侧 95% t 置信区间。' : '。') : 'Each point is the mean of ' + seeds + ' independent seeds' + (band.length >= 2 ? '; shading: two-sided 95% t CI. ' : '. '))
          : (lang === 'zh' ? '每点为该轮的一次测量。' : 'Each point is one measurement of that round. ');
        out.push({
          role: 'rounds', experiment: e, lang, xInteger: true,
          title: head + label + (Number.isFinite(t.target) ? '（门槛 ' + t.op + ' ' + t.target + (t.unit ? ' ' + t.unit : '') + '）' : ''),
          caption: (head + (lang === 'zh' ? label + '随研究轮次的变化。' : label + ' across research rounds. ') + how + gate).trim(),
          series: [{ points, ...(band.length >= 2 ? { band } : {}) }],
          target: t.target,
          xLabel: lang === 'zh' ? '研究轮次' : 'Round',
          yLabel,
        });
      }
    }
    // training curves: one figure per family, from the adopted round (the best one when known, else the last with curves)
    const keys = [...new Set(exp.rounds.flatMap((r) => Object.keys(r.curves || {})))];
    const families = curveFamilies(keys, exp.rounds);
    for (const fam of families) {
      const has = (r) => fam.keys.some((k) => r.curves?.[k]?.length);
      const round = exp.rounds.find((r) => r.n === exp.bestRound && has(r)) || exp.rounds.filter(has).at(-1);
      if (!round) continue;
      const famName = fam.keys.length > 1 ? readableName(fam.id) || fam.id : readableName(fam.keys[0]) || fam.keys[0];
      const lang = cjk(famName) || cjk(exp.name) ? 'zh' : 'en';
      let banded = 0, single = 0, uneven = false;
      const series = fam.keys.filter((k) => round.curves?.[k]?.length).map((k) => {
        const name = readableName(k) || k;
        const short = name.endsWith(famName) && name.length > famName.length ? name.slice(0, -famName.length).trim() : name;
        const label = fam.keys.length > 1 ? short : null;
        const b = seedBand(round.curveSeeds?.[k]);
        if (b && b.band.length >= 2) { banded = banded ? Math.min(banded, b.seeds) : b.seeds; uneven ||= b.uneven; return { label, points: b.points, band: b.band }; }
        single++;
        return { label, points: round.curves[k] };
      });
      const which = exp.rounds.filter(has).length > 1 ? (lang === 'zh' ? '（第 ' + round.n + ' 轮）' : ' (round ' + round.n + ')') : '';
      const mean = lang === 'zh' ? '实线为 ' + banded + ' 个种子的均值，阴影为双侧 95% t 置信区间' : 'Lines: mean over ' + banded + ' seeds; shading: two-sided 95% t CI';
      const how = !banded
        ? (lang === 'zh' ? '每条曲线为一次运行的记录；评估脚本没有写出每个种子各自的曲线，因此没有画置信区间。' : 'Each line is one recorded run; the evaluation script did not write per-seed curves, so no confidence band is drawn.')
        : mean + (single ? (lang === 'zh' ? '；没有阴影的曲线缺少逐种子记录。' : '; a line without shading has no per-seed record.') : lang === 'zh' ? '。' : '.')
          + (uneven ? (lang === 'zh' ? '各种子记录的步数范围不同，两端只统计有记录的种子。' : ' Seeds cover different step ranges; the ends average only the seeds recorded there.') : '');
      out.push({
        role: 'curves', experiment: e, lang,
        title: head + curveTitle(famName),
        caption: head + curveTitle(famName) + which + (lang === 'zh' ? '。横轴为训练步数，' : '. x-axis: training steps. ') + how,
        series,
        xLabel: lang === 'zh' ? '训练步数' : 'Training steps',
        yLabel: famName,
        curveKeys: fam.keys,
      });
    }
  });
  return out;
}
module.exports = {
  scene,
  vectorPDF,
  draw,
  drawBarComparison,
  drawDistribution,
  drawAblationForest,
  composite,
  panelCols,
  venueCanvas,
  venueSpec,
  auditFigureSpec,
  AUDIT_WORDS,
  figures,
  roundValue,
  niceTicks,
  tickFormat,
  seedBand,
  palette,
};

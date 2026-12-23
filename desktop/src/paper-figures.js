'use strict';
const specs = require('./data/figure-specs.json');
const { checkStatisticalSoundness } = require('./research-protocol');
const palette = specs.palettes.okabeIto.map((c) => c.hex);
const dashes = [[], [5, 3], [5, 2, 1, 2], [2, 2]];
const aliases = { ieee: 'ieee-double', acm: 'acm-sigconf', 'nature-flagship': 'nature' };
const ptPerMm = 72 / 25.4;
const n = (v) => Number(v.toFixed(3));
const xml = (v) =>
  String(v).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
function venueCanvas(venueId, cols = 'single', aspect = 0.55) {
  const spec = specs.venues.find((v) => v.id === (aliases[venueId] || venueId));
  if (
    !spec &&
    venueId &&
    !['article', 'lncs', 'markdown', 'prd', 'adr', 'weekly', 'tech-selection', 'competitor'].includes(venueId)
  )
    throw Error('未知图表刊会');
  if (!['single', 'oneAndHalf', 'double'].includes(cols) || !(Number.isFinite(aspect) && aspect > 0))
    throw Error('图表栏宽或纵横比无效');
  if (spec && !spec.widthsPt[cols]) throw Error('所选刊会没有该栏宽');
  const widthPt = spec?.widthsPt[cols] ?? 380,
    heightPt = n(Math.min(widthPt * aspect, (spec?.maxHeightMm ?? 250) * ptPerMm));
  return {
    venueId: spec?.id || null,
    cols,
    widthPt,
    heightPt,
    widthMm: spec?.widthsMm[cols] ?? n(widthPt / ptPerMm),
    heightMm: n(heightPt / ptPerMm),
    bodyPt: spec?.fonts.bodyPtMax ?? 8,
    panelPt: spec?.fonts.panelLabelPt ?? 8,
    uppercase: spec?.fonts.panelLabelCase === 'uppercase',
    bold: spec?.fonts.panelLabelBold ?? true,
  };
}
function vectorPDF(commands, { widthPt = 380, heightPt = 178 } = {}) {
  const stream = commands.join('\n') + '\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ' +
      widthPt +
      ' ' +
      heightPt +
      '] /Resources << /Font << /F 4 0 R /B 5 0 R /U 7 0 R >> >> /Contents 6 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>',
    '<< /Length ' + Buffer.byteLength(stream, 'ascii') + ' >>\nstream\n' + stream + 'endstream',
    '<< /Type /Font /Subtype /Type0 /BaseFont /STSong-Light /Encoding /UniGB-UCS2-H /DescendantFonts [8 0 R] >>',
    '<< /Type /Font /Subtype /CIDFontType0 /BaseFont /STSong-Light /CIDSystemInfo << /Registry (Adobe) /Ordering (GB1) /Supplement 4 >> >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (const [i, obj] of objects.entries()) {
    offsets.push(pdf.length);
    pdf += i + 1 + ' 0 obj\n' + obj + '\nendobj\n';
  }
  const start = pdf.length;
  pdf +=
    'xref\n0 ' +
    offsets.length +
    '\n0000000000 65535 f \n' +
    offsets
      .slice(1)
      .map((x) => String(x).padStart(10, '0') + ' 00000 n \n')
      .join('') +
    'trailer\n<< /Size ' +
    offsets.length +
    ' /Root 1 0 R >>\nstartxref\n' +
    start +
    '\n%%EOF\n';
  return Buffer.from(pdf, 'ascii');
}
const rgb = (hex) => [1, 3, 5].map((i) => n(parseInt(hex.slice(i, i + 2), 16) / 255)).join(' ');
function scene(opts = {}) {
  const c = venueCanvas(opts.venue || opts.venueId, opts.cols, opts.aspect),
    { widthPt: w, heightPt: h, bodyPt: font } = c;
  const pdf = [],
    svg = [
      '<svg xmlns="http://www.w3.org/2000/svg" role="img" width="' +
        c.widthMm +
        'mm" height="' +
        c.heightMm +
        'mm" viewBox="0 0 ' +
        w +
        ' ' +
        h +
        '"><title>' +
        xml(opts.title || opts.yLabel || 'Measured data') +
        '</title>',
    ];
  const path = (pts) => pts.map(([x, y], i) => n(x) + ' ' + n(h - y) + (i ? ' l' : ' m')).join(' ');
  const pts = (ps) => ps.map(([x, y]) => n(x) + ',' + n(y)).join(' ');
  function line(ps, color = '#222222', dash = [], width = 0.8) {
    if (!ps.length) return;
    pdf.push(rgb(color) + ' RG [' + dash.join(' ') + '] 0 d ' + width + ' w ' + path(ps) + ' S');
    svg.push(
      '<polyline fill="none" stroke="' +
        color +
        '" stroke-width="' +
        width +
        '"' +
        (dash.length ? ' stroke-dasharray="' + dash.join(' ') + '"' : '') +
        ' points="' +
        pts(ps) +
        '"/>'
    );
  }
  function polygon(ps, color) {
    pdf.push(rgb(color) + ' rg ' + path(ps) + ' h f');
    svg.push('<polygon fill="' + color + '" points="' + pts(ps) + '"/>');
  }
  function rect(x, y, width, height, color) {
    pdf.push(rgb(color) + ' rg ' + [x, h - y - height, width, height].map(n).join(' ') + ' re f');
    svg.push(
      '<rect x="' +
        n(x) +
        '" y="' +
        n(y) +
        '" width="' +
        n(width) +
        '" height="' +
        n(height) +
        '" fill="' +
        color +
        '"/>'
    );
  }
  function marker(x, y, i, color, size = 2) {
    const shapes = ['circle', 'square', 'triangle', 'diamond'];
    const shape = shapes[i % 4];
    if (shape === 'circle') {
      const k = 0.55228475 * size,
        py = h - y;
      pdf.push(
        rgb(color) +
          ' rg ' +
          [x + size, py].map(n).join(' ') +
          ' m ' +
          [
            [x + size, py + k, x + k, py + size, x, py + size],
            [x - k, py + size, x - size, py + k, x - size, py],
            [x - size, py - k, x - k, py - size, x, py - size],
            [x + k, py - size, x + size, py - k, x + size, py],
          ]
            .map((a) => a.map(n).join(' ') + ' c')
            .join(' ') +
          ' f'
      );
      svg.push('<circle cx="' + n(x) + '" cy="' + n(y) + '" r="' + n(size) + '" fill="' + color + '"/>');
    } else if (shape === 'square') rect(x - size, y - size, size * 2, size * 2, color);
    else
      polygon(
        shape === 'triangle'
          ? [
              [x, y - size],
              [x + size, y + size],
              [x - size, y + size],
            ]
          : [
              [x, y - size],
              [x + size, y],
              [x, y + size],
              [x - size, y],
            ],
        color
      );
  }
  function label(x, y, value, size = font, bold = false) {
    const t = String(value);
    // A mixed label (「Q 网络」) is written run by run: the CJK font has no widths for Latin letters and would set each a full em wide.
    const runs = (t.match(/[\x20-\x7e]+|[^\x20-\x7e]+/g) || []).map((r) =>
      /^[\x20-\x7e]/.test(r)
        ? '/' + (bold ? 'B' : 'F') + ' ' + size + ' Tf (' + r.replace(/[()\\]/g, '\\$&') + ') Tj'
        : '/U ' + size + ' Tf <' + Buffer.from(r, 'utf16le').swap16().toString('hex') + '> Tj'
    );
    pdf.push('0 0 0 rg BT ' + n(x) + ' ' + n(h - y) + ' Td ' + runs.join(' ') + ' ET');
    svg.push(
      '<text x="' +
        n(x) +
        '" y="' +
        n(y) +
        '" font-family="Helvetica, Arial, sans-serif" font-size="' +
        size +
        '"' +
        (bold ? ' font-weight="bold"' : '') +
        '>' +
        xml(t) +
        '</text>'
    );
  }
  if (opts.panel != null) {
    const l = typeof opts.panel === 'number' ? String.fromCharCode(97 + opts.panel) : String(opts.panel);
    label(2, c.panelPt, c.uppercase ? l.toUpperCase() : l.toLowerCase(), c.panelPt, c.bold);
  }
  return {
    c,
    w,
    h,
    font,
    line,
    rect,
    polygon,
    label,
    marker,
    finish: () => ({ pdf: vectorPDF(pdf, c), svg: svg.join('\n') + '\n</svg>', meta: c }),
  };
}
const number = (v) => Number(v.toPrecision(3));
function scale(values, a, b) {
  let lo = Infinity,
    hi = -Infinity;
  for (const v of values)
    if (Number.isFinite(v)) {
      lo = Math.min(lo, v);
      hi = Math.max(hi, v);
    }
  if (lo === Infinity) {
    lo = 0;
    hi = 1;
  }
  if (lo === hi) {
    const gap = Math.abs(lo) * 0.05 || 0.5;
    lo -= gap;
    hi += gap;
  }
  return { lo, hi, at: (v) => a + ((v - lo) * (b - a)) / (hi - lo) };
}
function chartAxes(g, ys, opts, legendRows = 0) {
  const left = g.font * 4.7,
    right = g.w - g.font * 1.5,
    top = g.font * (2.2 + legendRows * 1.3),
    bottom = g.h - g.font * 3.1;
  const y = scale(ys, bottom, top);
  for (const v of [y.lo, (y.lo + y.hi) / 2, y.hi]) {
    const py = y.at(v);
    g.line(
      [
        [left, py],
        [right, py],
      ],
      '#CCCCCC',
      [2, 2],
      0.5
    );
    g.label(2, py + 2, number(v));
  }
  g.line([
    [left, top],
    [left, bottom],
    [right, bottom],
  ]);
  if (opts.yLabel) g.label(g.font * 2, g.font, opts.yLabel);
  if (opts.xLabel) g.label((left + right) / 2 - g.font * 2, g.h - 1, opts.xLabel);
  if (Number.isFinite(opts.target))
    g.line(
      [
        [left, y.at(opts.target)],
        [right, y.at(opts.target)],
      ],
      '#333333',
      [3, 2],
      1
    );
  return { left, right, top, bottom, y };
}
function draw(series = [], target, opts = {}) {
  const g = scene(opts),
    ss = series.map((s) => ({
      ...s,
      points: (s.points || []).filter((p) => Array.isArray(p) && p.length === 2 && p.every(Number.isFinite)),
      band: (s.band || []).filter((p) => p.length === 3 && p.every(Number.isFinite)),
    }));
  const axis = chartAxes(
    g,
    [target, ...ss.flatMap((s) => [...s.points.map((p) => p[1]), ...s.band.flatMap((p) => p.slice(1))])],
    { ...opts, target },
    Math.ceil(ss.filter((s) => s.label || s.round != null).length / 2)
  );
  const x = scale(
      ss.flatMap((s) => [...s.points, ...s.band].map((p) => p[0])),
      axis.left,
      axis.right
    ),
    y = axis.y.at;
  g.label(axis.left, axis.bottom + g.font, number(x.lo));
  g.label(axis.right - g.font, axis.bottom + g.font, number(x.hi));
  for (const [i, s] of ss.entries()) {
    const color = palette[i % palette.length],
      dash = dashes[i % 4];
    if (s.band.length > 1) {
      const tint =
        '#' +
        [1, 3, 5]
          .map((k) => Math.round(210 + (45 * parseInt(color.slice(k, k + 2), 16)) / 255).toString(16))
          .join('');
      g.polygon(
        [...s.band.map(([a, , hi]) => [x.at(a), y(hi)]), ...s.band.toReversed().map(([a, lo]) => [x.at(a), y(lo)])],
        tint
      );
    }
    const ps = s.points.map(([a, b]) => [x.at(a), y(b)]);
    g.line(ps, color, dash, 1.1);
    const step = Math.max(1, Math.ceil(ps.length / 24));
    ps.forEach(([px, py], j) => {
      if (j % step === 0 || j === ps.length - 1) g.marker(px, py, i, color);
    });
    const legend = s.label || (s.round != null ? 'Round ' + s.round : null);
    if (legend) {
      const lx = axis.left + ((i % 2) * (axis.right - axis.left)) / 2,
        ly = (2 + Math.floor(i / 2) * 1.3) * g.font;
      g.line(
        [
          [lx, ly],
          [lx + 10, ly],
        ],
        color,
        dash
      );
      g.marker(lx + 5, ly, i, color);
      g.label(lx + 13, ly + 2, legend);
    }
  }
  return g.finish();
}
function drawBarComparison(bars = [], opts = {}) {
  const g = scene(opts),
    rows = bars.filter((b) => b && b.value != null && b.value !== '' && Number.isFinite(Number(b.value)));
  const ax = chartAxes(
    g,
    [
      0,
      opts.target,
      ...rows.flatMap((b) => [Number(b.value) - (Number(b.std) || 0), Number(b.value) + (Number(b.std) || 0)]),
    ],
    opts
  );
  rows.forEach((b, i) => {
    const slot = (ax.right - ax.left) / rows.length,
      x = ax.left + (i + 0.5) * slot,
      width = Math.min(slot * 0.54, 25),
      val = Number(b.value),
      y = ax.y.at(val),
      base = ax.y.at(0),
      color = palette[i % palette.length];
    g.rect(x - width / 2, Math.min(y, base), width, Math.abs(y - base), color);
    g.marker(x, y, i, '#222222');
    if (Number.isFinite(Number(b.std)) && Number(b.std) > 0) {
      const lo = ax.y.at(val - b.std),
        hi = ax.y.at(val + Number(b.std));
      g.line([
        [x, lo],
        [x, hi],
      ]);
      for (const p of [lo, hi])
        g.line([
          [x - 3, p],
          [x + 3, p],
        ]);
    }
    g.label(x - width / 2, ax.bottom + g.font, b.label || 'M' + (i + 1));
  });
  return g.finish();
}
function drawDistribution(groups = [], opts = {}) {
  const rows = groups
    .map((g) => ({ ...g, values: (g.values || []).filter(Number.isFinite) }))
    .filter((g) => g.values.length);
  const stats = rows.map((g) => checkStatisticalSoundness(g.values.map((score, seed) => ({ score, seed }))));
  const g = scene(opts),
    ax = chartAxes(
      g,
      [
        opts.target,
        ...rows.flatMap((r, i) => [
          ...r.values,
          stats[i].mean - (stats[i].ci95 || 0),
          stats[i].mean + (stats[i].ci95 || 0),
        ]),
      ],
      opts
    );
  rows.forEach((r, i) => {
    const st = stats[i],
      slot = (ax.right - ax.left) / rows.length,
      cx = ax.left + (i + 0.5) * slot,
      jitter = Math.min(slot * 0.38, 12),
      color = palette[i % palette.length];
    r.values.forEach((v, j) =>
      g.marker(cx + jitter * (((j * 0.61803399 + 0.5) % 1) - 0.5) * 2, ax.y.at(v), i, color, 2)
    );
    g.line([
      [cx - 4, ax.y.at(st.mean)],
      [cx + 4, ax.y.at(st.mean)],
    ]);
    if (st.ci95 != null) {
      const lo = ax.y.at(st.mean - st.ci95),
        hi = ax.y.at(st.mean + st.ci95);
      g.line([
        [cx, lo],
        [cx, hi],
      ]);
      for (const yy of [lo, hi])
        g.line([
          [cx - 3, yy],
          [cx + 3, yy],
        ]);
    }
    g.label(cx - slot * 0.42, ax.bottom + g.font, (r.label || '') + ' n=' + r.values.length);
  });
  g.label(ax.left, g.h - 1, 'Mean and 95% t CI (n > 1)');
  return g.finish();
}
function drawAblationForest(table = {}, opts = {}) {
  const rows = (table.rows || []).filter((r) => r.id !== 'A0' && Number.isFinite(r.deltaFromA0));
  const canvas = venueCanvas(opts.venue || opts.venueId, opts.cols);
  const g = scene({
    ...opts,
    aspect: Math.max(opts.aspect || 0.55, ((rows.length + 3) * canvas.bodyPt * 2) / canvas.widthPt),
  });
  const left = g.w * 0.17,
    right = g.w * 0.65,
    top = g.font * 2,
    bottom = g.h - g.font * 2;
  const x = scale([0, ...rows.flatMap((r) => [r.deltaFromA0, ...(r.ci95 || [])])], left, right);
  g.line(
    [
      [x.at(0), top],
      [x.at(0), bottom],
    ],
    '#555555',
    [3, 2]
  );
  g.label(left, g.font, 'Delta vs A0 (95% CI)');
  g.label(right + 3, g.font, 'Holm p');
  rows.forEach((r, i) => {
    const y = top + ((i + 0.5) * (bottom - top)) / rows.length;
    g.label(2, y + 2, r.id);
    if (Array.isArray(r.ci95) && r.ci95.length === 2 && r.ci95.every(Number.isFinite)) {
      const [a, b] = r.ci95.map(x.at);
      g.line([
        [a, y],
        [b, y],
      ]);
      for (const px of [a, b])
        g.line([
          [px, y - 2],
          [px, y + 2],
        ]);
    }
    g.marker(x.at(r.deltaFromA0), y, i, palette[i % palette.length], 3);
    g.label(right + 3, y + 2, Number.isFinite(r.pHolm) ? number(r.pHolm) : 'NA');
  });
  g.label(left, bottom + g.font, number(x.lo));
  g.label(right - 8, bottom + g.font, number(x.hi));
  return g.finish();
}
function auditFigureSpec(meta = {}, venueId) {
  const c = venueCanvas(venueId, meta.cols);
  const v = specs.venues.find((v) => v.id === c.venueId);
  if (!v) throw Error('请指定目标刊会');
  const f = v.formats,
    issues = [];
  const check = (bad, code) => {
    if (bad) issues.push(code);
  };
  const width = meta.widthPt ?? (meta.widthMm != null ? meta.widthMm * ptPerMm : NaN),
    height = meta.heightMm ?? meta.heightPt / ptPerMm;
  check(!Number.isFinite(width) || Math.abs(width - c.widthPt) > 0.1, 'width');
  check(!Number.isFinite(height) || height <= 0 || height > v.maxHeightMm + 0.01, 'height');
  const font = meta.bodyPt ?? meta.fontPt;
  check(!Number.isFinite(font) || font < v.fonts.bodyPtMin || font > v.fonts.bodyPtMax, 'font-size');
  if (meta.fontFamily) check(!v.fonts.preferred.includes(meta.fontFamily), 'font-family');
  if (meta.fontType) check(/type\s*3/i.test(meta.fontType), 'type3');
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
const curveTitle = name => String(name) + (/[\u4e00-\u9fff]$/.test(String(name)) ? '' : ' ') + '曲线';
function figures(experiments, opts = {}) {
  const out = [];
  const { readableName } = require('./metric-names');
  for (const exp of experiments) {
    // (6th CartPole run) a paper on one experiment captioned every figure 「研究层 · …」: the room name only tells experiments apart
    const head = experiments.length > 1 ? exp.name + ' · ' : '';
    for (const t of exp.thresholds) {
      const values = exp.rounds.map((r) => [r.n, roundValue(r, t.key, exp.thresholds)]).filter(([, v]) => v);
      const points = values.map(([n, v]) => [n, v.center]);
      const groups = exp.rounds
        .map((r) => ({
          label: 'R' + r.n,
          values: r.independentValues?.[t.key] || r.replicates?.[t.key]?.values || [],
        }))
        .filter((g) => g.values.length);
      if (groups.some((g) => g.values.length <= 20)) {
        out.push({
          kind: 'distribution',
          groups,
          title: head + (t.label || t.key) + ' · 独立观测、均值与双侧 95% t CI（n=1 时不估区间）',
          target: t.target,
          yLabel: [t.label || t.key, t.unit].filter(Boolean).join(' / '),
          series: [{ points }],
        });
      } else if (points.length) {
        const band = values
          .filter(([, v]) => v.ci95 != null)
          .map(([n, v]) => [n, v.center - v.ci95, v.center + v.ci95]);
        out.push({
          title: head + t.label + '（门槛 ' + t.op + ' ' + t.target + (t.unit ? ' ' + t.unit : '') + '）',
          series: [{ points, ...(band.length >= 2 ? { band } : {}) }],
          target: t.target,
          xLabel: 'Round',
          yLabel: t.unit ? (t.label || t.key) + ' (' + t.unit + ')' : t.label || t.key,
        });
      }
    }
    const names = new Set(exp.rounds.flatMap((r) => Object.keys(r.curves || {})));
    for (const key of names) {
      const series = exp.rounds
        .filter((r) => r.curves?.[key]?.length)
        .map((r) => ({ round: r.n, points: r.curves[key] }));
      for (let i = 0; i < series.length; i += 4)
        out.push({ title: head + curveTitle(readableName(key) || key), series: series.slice(i, i + 4), yLabel: readableName(key) || key });
    }
  }
  return out;
}
module.exports = {
  scene,
  vectorPDF,
  draw,
  drawBarComparison,
  drawDistribution,
  drawAblationForest,
  venueCanvas,
  auditFigureSpec,
  figures,
  roundValue,
};

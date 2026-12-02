'use strict';

// Both PDF (LaTeX) and SVG (Obsidian) are drawn from the exact same measured points.
// Supports line curves, shaded multi-seed confidence bands, axis labels, subtle gridlines,
// and bar comparison charts with ± std error bars for baselines & ablation studies.
const colors = [
  [0.14, 0.44, 0.7],
  [0.7, 0.32, 0.19],
  [0.17, 0.52, 0.41],
  [0.51, 0.39, 0.64],
  [0.76, 0.52, 0.14],
];
const n = (v) => Number(v.toFixed(2));
const escPdf = (s) => String(s || '').replace(/[^\x20-\x7E]/g, ' ').replace(/([()\\])/g, '\\$1').slice(0, 60);
const escSvg = (s) => String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

function vectorPDF(commands) {
  const stream = commands.join('\n') + '\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Count 1 /Kids [3 0 R] >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 380 178] /Resources << /Font << /F 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    '<< /Length ' + stream.length + ' >>\nstream\n' + stream + 'endstream',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((o, i) => {
    offsets.push(pdf.length);
    pdf += i + 1 + ' 0 obj\n' + o + '\nendobj\n';
  });
  const start = pdf.length;
  pdf +=
    'xref\n0 6\n0000000000 65535 f \n' +
    offsets
      .slice(1)
      .map((o) => String(o).padStart(10, '0') + ' 00000 n \n')
      .join('') +
    'trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n' +
    start +
    '\n%%EOF\n';
  return Buffer.from(pdf, 'ascii');
}

function draw(series, target, opts = {}) {
  const xs = series.flatMap((s) => [...s.points.map((p) => p[0]), ...(s.band || []).map((b) => b[0])]);
  const ys = series.flatMap((s) => [...s.points.map((p) => p[1]), ...(s.band || []).flatMap((b) => [b[1], b[2]])]);
  if (Number.isFinite(target)) ys.push(target);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  const x = (v) => n(46 + ((v - minX) / (maxX - minX || 1)) * 314);
  const y = (v) => n(31 + ((v - minY) / (maxY - minY || 1)) * 111);
  const pdf = [],
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 178">'];

  function line(points, rgb, dashed = false, width = 1.5) {
    if (!points.length) return;
    if (points.length === 1) points = [points[0], [points[0][0] + 1.5, points[0][1]]];
    pdf.push(rgb.join(' ') + ' RG ' + (dashed ? '[4 3]' : '[]') + ' 0 d ' + width + ' w');
    pdf.push(points.map(([a, b], i) => a + ' ' + b + (i ? ' l' : ' m')).join(' ') + ' S');
    svg.push(
      '<polyline fill="none" stroke="rgb(' +
        rgb.map((c) => Math.round(c * 255)).join(',') +
        ')" stroke-width="' + width + '"' +
        (dashed ? ' stroke-dasharray="4 3"' : '') +
        ' points="' +
        points.map(([a, b]) => a + ',' + n(178 - b)).join(' ') +
        '"/>',
    );
  }
  function polygon(points, rgb) {
    if (points.length < 3) return;
    // Soft tinted fill for PDF (no transparency ExtGState needed) and translucent polygon for SVG.
    const tint = rgb.map((c) => n(0.82 + c * 0.18));
    pdf.push(tint.join(' ') + ' rg');
    pdf.push(points.map(([a, b], i) => a + ' ' + b + (i ? ' l' : ' m')).join(' ') + ' h f');
    svg.push(
      '<polygon fill="rgb(' + rgb.map((c) => Math.round(c * 255)).join(',') + ')" fill-opacity="0.18" points="' +
        points.map(([a, b]) => a + ',' + n(178 - b)).join(' ') + '"/>',
    );
  }
  function label(a, b, value, size = 9) {
    pdf.push('0 0 0 rg BT /F ' + size + ' Tf ' + a + ' ' + b + ' Td (' + escPdf(value) + ') Tj ET');
    svg.push('<text x="' + a + '" y="' + (178 - b) + '" font-family="sans-serif" font-size="' + size + '">' + escSvg(value) + '</text>');
  }

  // Subtle horizontal gridlines at 25%, 50%, 75%
  for (const frac of [0.25, 0.5, 0.75]) {
    const gy = n(31 + frac * 111);
    line([[44, gy], [362, gy]], [0.89, 0.89, 0.89], true, 0.6);
  }
  line([[43, 148], [43, 26], [365, 26]], [0.64, 0.64, 0.64]);
  label(4, 31, String(Number(minY.toPrecision(4))));
  if (maxY !== minY) {
    label(4, 86, String(Number(((minY + maxY) / 2).toPrecision(4))));
    label(4, 142, String(Number(maxY.toPrecision(4))));
  }
  label(44, 12, String(minX));
  if (maxX !== minX) label(341, 12, String(maxX));
  if (opts.xLabel) label(175, 4, opts.xLabel, 8);
  if (opts.yLabel) label(4, 159, opts.yLabel, 8);

  if (Number.isFinite(target)) {
    line([[46, y(target)], [360, y(target)]], [0.34, 0.53, 0.38], true);
  }
  // Draw shaded CI bands first so lines sit cleanly on top
  series.forEach((s, i) => {
    if (!Array.isArray(s.band) || s.band.length < 2) return;
    const color = colors[i % colors.length];
    const upper = s.band.map(([bx, _lo, hi]) => [x(bx), y(hi)]);
    const lower = [...s.band].reverse().map(([bx, lo]) => [x(bx), y(lo)]);
    polygon([...upper, ...lower], color);
  });
  series.forEach((s, i) => {
    const color = colors[i % colors.length];
    line(s.points.map(([a, b]) => [x(a), y(b)]), color);
    if (s.points.length === 1) {
      const [a, b] = s.points[0], px = x(a), py = y(b);
      line([[px - 2, py], [px + 2, py]], color);
      line([[px, py - 2], [px, py + 2]], color);
    }
    const leg = s.label || (s.round != null ? 'Round ' + s.round : null);
    if (leg) {
      const lx = 48 + 77 * (i % 4);
      line([[lx, 162], [lx + 10, 162]], color);
      label(lx + 12, 159, leg, 8);
    }
  });
  svg.push('</svg>');
  return { pdf: vectorPDF(pdf), svg: svg.join('\n') };
}

// Vector PDF + SVG bar comparison chart with ± std error bars for Baselines vs Our Method & Ablations.
function drawBarComparison(bars = [], opts = {}) {
  const valid = bars.filter((b) => b && Number.isFinite(Number(b.value)));
  if (!valid.length) return { pdf: vectorPDF([]), svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 178"></svg>' };
  const highs = valid.map((b) => Number(b.value) + (Number.isFinite(Number(b.std)) ? Number(b.std) : 0));
  const lows = valid.map((b) => Number(b.value) - (Number.isFinite(Number(b.std)) ? Number(b.std) : 0));
  if (Number.isFinite(opts.target)) { highs.push(opts.target); lows.push(opts.target); }
  const minY = Math.min(0, ...lows);
  const maxY = Math.max(...highs, minY + 1e-6);
  const y = (v) => n(31 + ((v - minY) / (maxY - minY || 1)) * 111);
  const pdf = [], svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 178">'];

  const line = (pts, rgb, dashed = false, width = 1.2) => {
    pdf.push(rgb.join(' ') + ' RG ' + (dashed ? '[4 3]' : '[]') + ' 0 d ' + width + ' w');
    pdf.push(pts.map(([a, b], i) => a + ' ' + b + (i ? ' l' : ' m')).join(' ') + ' S');
    svg.push('<polyline fill="none" stroke="rgb(' + rgb.map((c) => Math.round(c * 255)).join(',') + ')" stroke-width="' + width + '"'
      + (dashed ? ' stroke-dasharray="4 3"' : '') + ' points="' + pts.map(([a, b]) => a + ',' + n(178 - b)).join(' ') + '"/>');
  };
  const label = (a, b, value, size = 8) => {
    pdf.push('0 0 0 rg BT /F ' + size + ' Tf ' + a + ' ' + b + ' Td (' + escPdf(value) + ') Tj ET');
    svg.push('<text x="' + a + '" y="' + (178 - b) + '" font-family="sans-serif" font-size="' + size + '">' + escSvg(value) + '</text>');
  };

  line([[43, 148], [43, 26], [365, 26]], [0.64, 0.64, 0.64]);
  label(4, 31, String(Number(minY.toPrecision(4))));
  label(4, 142, String(Number(maxY.toPrecision(4))));
  if (opts.yLabel) label(4, 159, opts.yLabel, 8);
  if (Number.isFinite(opts.target)) line([[46, y(opts.target)], [360, y(opts.target)]], [0.34, 0.53, 0.38], true);

  const slot = 310 / valid.length;
  const barW = Math.min(36, Math.max(12, slot * 0.56));
  const baseY = y(Math.max(0, minY));
  valid.forEach((b, i) => {
    const cx = n(50 + slot * (i + 0.5));
    const bx = n(cx - barW / 2);
    const val = Number(b.value);
    const topY = y(val);
    const h = n(Math.abs(topY - baseY));
    const bottomY = Math.min(topY, baseY);
    const rgb = colors[i % colors.length];
    pdf.push(rgb.join(' ') + ' rg ' + bx + ' ' + bottomY + ' ' + n(barW) + ' ' + h + ' re f');
    svg.push('<rect x="' + bx + '" y="' + n(178 - (bottomY + h)) + '" width="' + n(barW) + '" height="' + h + '" fill="rgb(' + rgb.map((c) => Math.round(c * 255)).join(',') + ')"/>');
    if (Number.isFinite(Number(b.std)) && Number(b.std) > 0) {
      const loY = y(val - Number(b.std)), hiY = y(val + Number(b.std));
      line([[cx, loY], [cx, hiY]], [0.15, 0.15, 0.15], false, 1.0);
      line([[cx - 4, hiY], [cx + 4, hiY]], [0.15, 0.15, 0.15], false, 1.0);
      line([[cx - 4, loY], [cx + 4, loY]], [0.15, 0.15, 0.15], false, 1.0);
    }
    label(n(bx), 12, String(b.label || ('M' + (i + 1))).slice(0, 10), 8);
    label(n(bx), n(Math.min(156, topY + 4)), Number(val.toPrecision(3)), 8);
  });
  svg.push('</svg>');
  return { pdf: vectorPDF(pdf), svg: svg.join('\n') };
}

// One number per round and metric that the table, the bold best value, the curve and its band all share: the mean over
// independent seeds when there are several (with their spread), otherwise the single measurement. Seed order never matters.
function roundValue(r, key, thresholds = []) {
  const st = r?.statisticsByMetric?.[key] || (key === thresholds[0]?.key ? r?.statistics : null);
  if (st && (st.uniqueSeeds || 0) > 1 && Number.isFinite(st.mean))
    return { center: st.mean, std: Number.isFinite(st.std) ? st.std : null, ci95: Number.isFinite(st.ci95) ? st.ci95 : null, seeds: st.uniqueSeeds };
  const v = r?.metrics?.[key];
  return Number.isFinite(v) ? { center: v, std: null, ci95: null, seeds: 1 } : null;
}
function figures(experiments) {
  const out = [];
  for (const exp of experiments) {
    for (const t of exp.thresholds) {
      const values = exp.rounds.map((r) => [r.n, roundValue(r, t.key, exp.thresholds)]).filter(([, v]) => v);
      const points = values.map(([n, v]) => [n, v.center]);
      if (points.length) {
        const band = values.filter(([, v]) => v.ci95 != null).map(([n, v]) => [n, v.center - v.ci95, v.center + v.ci95]);
        out.push({
          title: exp.name + ' · ' + t.label + '（门槛 ' + t.op + ' ' + t.target + ' ' + t.unit + '）',
          series: [{ points, ...(band.length >= 2 ? { band } : {}) }],
          target: t.target,
          xLabel: 'Round',
          yLabel: t.unit ? t.key + ' (' + t.unit + ')' : t.key,
        });
      }
    }
    const names = new Set(exp.rounds.flatMap((r) => Object.keys(r.curves || {})));
    for (const key of names) {
      const series = exp.rounds.filter((r) => r.curves?.[key]?.length).map((r) => ({ round: r.n, points: r.curves[key] }));
      for (let i = 0; i < series.length; i += 4)
        out.push({ title: exp.name + ' · ' + key + ' 曲线', series: series.slice(i, i + 4), yLabel: key });
    }
  }
  return out;
}
module.exports = { draw, drawBarComparison, figures, roundValue };

'use strict';

// Both PDF (LaTeX) and SVG (Obsidian) are drawn from the exact same measured points.
const colors = [
  [0.14, 0.44, 0.7],
  [0.7, 0.32, 0.19],
  [0.17, 0.52, 0.41],
  [0.51, 0.39, 0.64],
];
const n = (v) => Number(v.toFixed(2));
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
function draw(series, target) {
  const xs = series.flatMap((s) => s.points.map((p) => p[0])),
    ys = series.flatMap((s) => s.points.map((p) => p[1]));
  if (Number.isFinite(target)) ys.push(target);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  const x = (v) => n(46 + ((v - minX) / (maxX - minX || 1)) * 314);
  const y = (v) => n(31 + ((v - minY) / (maxY - minY || 1)) * 111);
  const pdf = [],
    svg = ['<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 380 178">'];
  function line(points, rgb, dashed = false) {
    if (!points.length) return;
    if (points.length === 1) points = [points[0], [points[0][0] + 1.5, points[0][1]]];
    pdf.push(rgb.join(' ') + ' RG ' + (dashed ? '[4 3]' : '[]') + ' 0 d 1.5 w');
    pdf.push(points.map(([a, b], i) => a + ' ' + b + (i ? ' l' : ' m')).join(' ') + ' S');
    svg.push(
      '<polyline fill="none" stroke="rgb(' +
        rgb.map((c) => Math.round(c * 255)).join(',') +
        ')" stroke-width="1.5"' +
        (dashed ? ' stroke-dasharray="4 3"' : '') +
        ' points="' +
        points.map(([a, b]) => a + ',' + n(178 - b)).join(' ') +
        '"/>',
    );
  }
  function label(a, b, value) {
    pdf.push('BT /F 9 Tf ' + a + ' ' + b + ' Td (' + value + ') Tj ET');
    svg.push('<text x="' + a + '" y="' + (178 - b) + '" font-family="sans-serif" font-size="9">' + value + '</text>');
  }
  line(
    [
      [43, 148],
      [43, 26],
      [365, 26],
    ],
    [0.64, 0.64, 0.64],
  );
  label(4, 31, String(Number(minY.toPrecision(4))));
  if (maxY !== minY) label(4, 142, String(Number(maxY.toPrecision(4))));
  label(44, 12, String(minX));
  if (maxX !== minX) label(341, 12, String(maxX));
  if (Number.isFinite(target))
    line(
      [
        [46, y(target)],
        [360, y(target)],
      ],
      [0.34, 0.53, 0.38],
      true,
    );
  series.forEach((s, i) => {
    const color = colors[i % colors.length];
    line(
      s.points.map(([a, b]) => [x(a), y(b)]),
      color,
    );
    if (s.points.length === 1) {
      const [a, b] = s.points[0],
        px = x(a),
        py = y(b);
      line(
        [
          [px - 2, py],
          [px + 2, py],
        ],
        color,
      );
      line(
        [
          [px, py - 2],
          [px, py + 2],
        ],
        color,
      );
    }
    if (s.round != null) {
      line(
        [
          [48 + 77 * i, 162],
          [58 + 77 * i, 162],
        ],
        color,
      );
      label(60 + 77 * i, 159, 'Round ' + s.round);
    }
  });
  svg.push('</svg>');
  return { pdf: vectorPDF(pdf), svg: svg.join('\n') };
}
function figures(experiments) {
  const out = [];
  for (const exp of experiments) {
    for (const t of exp.thresholds) {
      const points = exp.rounds.filter((r) => Number.isFinite(r.metrics[t.key])).map((r) => [r.n, r.metrics[t.key]]);
      if (points.length)
        out.push({
          title: exp.name + ' · ' + t.label + '（门槛 ' + t.op + ' ' + t.target + ' ' + t.unit + '）',
          series: [{ points }],
          target: t.target,
        });
    }
    const names = new Set(exp.rounds.flatMap((r) => Object.keys(r.curves)));
    for (const key of names) {
      const series = exp.rounds.filter((r) => r.curves[key]?.length).map((r) => ({ round: r.n, points: r.curves[key] }));
      for (let i = 0; i < series.length; i += 4)
        out.push({ title: exp.name + ' · ' + key + ' 曲线', series: series.slice(i, i + 4) });
    }
  }
  return out;
}
module.exports = { draw, figures };

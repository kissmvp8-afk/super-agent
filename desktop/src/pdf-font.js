'use strict';
// Embedded fonts for the paper figures (paper-figures.js). IEEE PDF eXpress, arXiv and OpenReview reject a PDF whose fonts are not
// embedded, and a reader without Adobe's Chinese language pack saw the Chinese axis titles vanish (2026-12-23 review of the 17th
// CartPole run: the figures named Helvetica and STSong-Light without carrying either). Each figure now carries a subset of the
// glyphs it uses: Latin text in Liberation Sans (metric-compatible with Arial, which Nature, Cell and IEEE list; SIL OFL 1.1, in
// data/fonts), Chinese text in the LXGW Neo ZhiSong the app already ships (renderer/fonts, IPA font licence, installable embedding).
// Glyphs are written by glyph id (Identity-H) with a ToUnicode map, so the text stays selectable and searchable.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const crypto = require('node:crypto');

const FILES = {
  regular: path.join(__dirname, 'data', 'fonts', 'LiberationSans-Regular.ttf'),
  bold: path.join(__dirname, 'data', 'fonts', 'LiberationSans-Bold.ttf'),
  cjk: path.join(__dirname, 'renderer', 'fonts', 'LXGWNeoZhiSong.ttf'),
};

function parse(buf) {
  const u16 = (o) => buf.readUInt16BE(o), i16 = (o) => buf.readInt16BE(o), u32 = (o) => buf.readUInt32BE(o);
  if (![0x00010000, 0x74727565].includes(u32(0))) throw Error('只支持 TrueType 字体');
  const tables = {};
  for (let i = 0, n = u16(4); i < n; i++) {
    const at = 12 + i * 16;
    tables[buf.toString('latin1', at, at + 4)] = { offset: u32(at + 8), length: u32(at + 12) };
  }
  for (const t of ['head', 'hhea', 'maxp', 'loca', 'glyf', 'hmtx', 'cmap']) if (!tables[t]) throw Error('字体缺少 ' + t + ' 表');
  const head = tables.head.offset, hhea = tables.hhea.offset;
  const font = {
    buf, tables,
    unitsPerEm: u16(head + 18),
    bbox: [i16(head + 36), i16(head + 38), i16(head + 40), i16(head + 42)],
    longLoca: i16(head + 50) === 1,
    ascent: i16(hhea + 4), descent: i16(hhea + 6),
    numberOfHMetrics: u16(hhea + 34),
    numGlyphs: u16(tables.maxp.offset + 4),
    capHeight: null, italicAngle: 0, name: 'Font',
  };
  if (tables['OS/2'] && u16(tables['OS/2'].offset) >= 2) font.capHeight = i16(tables['OS/2'].offset + 88);
  if (tables.post) font.italicAngle = i16(tables.post.offset + 4);
  if (tables.name) {
    const at = tables.name.offset, count = u16(at + 2), strings = at + u16(at + 4);
    for (let i = 0; i < count; i++) {
      const r = at + 6 + i * 12;
      if (u16(r + 6) !== 6) continue;
      const len = u16(r + 8), off = strings + u16(r + 10), platform = u16(r);
      const raw = buf.subarray(off, off + len);
      const name = platform === 3 ? Buffer.from(raw).swap16().toString('utf16le') : raw.toString('latin1');
      if (/^[A-Za-z0-9-]{1,60}$/.test(name)) { font.name = name; break; }
    }
  }
  // cmap: format 12 (whole Unicode) when there is one, else format 4 (BMP)
  const cmap = tables.cmap.offset;
  let sub12 = null, sub4 = null;
  for (let i = 0, n = u16(cmap + 2); i < n; i++) {
    const r = cmap + 4 + i * 8, platform = u16(r), enc = u16(r + 2), off = cmap + u32(r + 4), format = u16(off);
    if (format === 12 && (platform === 3 && enc === 10 || platform === 0)) sub12 = sub12 ?? off;
    if (format === 4 && (platform === 3 && enc === 1 || platform === 0)) sub4 = sub4 ?? off;
  }
  const cache = new Map();
  font.glyph = (cp) => {
    if (cache.has(cp)) return cache.get(cp);
    let gid = 0;
    if (sub12 != null) {
      let lo = 0, hi = u32(sub12 + 12) - 1;
      while (lo <= hi) {
        const mid = (lo + hi) >> 1, g = sub12 + 16 + mid * 12, start = u32(g), end = u32(g + 4);
        if (cp < start) hi = mid - 1; else if (cp > end) lo = mid + 1; else { gid = u32(g + 8) + cp - start; break; }
      }
    } else if (sub4 != null && cp <= 0xffff) {
      const segs = u16(sub4 + 6) / 2, ends = sub4 + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, ranges = deltas + segs * 2;
      for (let i = 0; i < segs; i++) {
        if (cp > u16(ends + i * 2)) continue;
        const start = u16(starts + i * 2);
        if (cp < start) break;
        const ro = u16(ranges + i * 2);
        if (!ro) gid = (cp + i16(deltas + i * 2)) & 0xffff;
        else {
          const g = u16(ranges + i * 2 + ro + (cp - start) * 2);
          gid = g ? (g + i16(deltas + i * 2)) & 0xffff : 0;
        }
        break;
      }
    }
    if (gid >= font.numGlyphs) gid = 0;
    cache.set(cp, gid);
    return gid;
  };
  font.advance = (gid) => {
    const hm = tables.hmtx.offset;
    return u16(hm + 4 * Math.min(gid, font.numberOfHMetrics - 1));
  };
  font.lsb = (gid) => {
    const hm = tables.hmtx.offset, n = font.numberOfHMetrics;
    return gid < n ? i16(hm + 4 * gid + 2) : i16(hm + 4 * n + 2 * (gid - n));
  };
  font.glyphData = (gid) => {
    const loca = tables.loca.offset, glyf = tables.glyf.offset;
    const [a, b] = font.longLoca ? [u32(loca + gid * 4), u32(loca + gid * 4 + 4)] : [u16(loca + gid * 2) * 2, u16(loca + gid * 2 + 2) * 2];
    return buf.subarray(glyf + a, glyf + b);
  };
  return font;
}

const loaded = new Map();
function load(kind) {
  if (!loaded.has(kind)) loaded.set(kind, parse(fs.readFileSync(FILES[kind])));
  return loaded.get(kind);
}

// The components a composite glyph draws, with the offsets of their glyph ids inside the glyph's data.
function components(data) {
  const out = [];
  if (data.length < 10 || data.readInt16BE(0) >= 0) return out;
  let at = 10, flags;
  do {
    flags = data.readUInt16BE(at);
    out.push({ at: at + 2, gid: data.readUInt16BE(at + 2) });
    at += 4 + (flags & 1 ? 4 : 2) + (flags & 8 ? 2 : flags & 0x40 ? 4 : flags & 0x80 ? 8 : 0);
  } while (flags & 0x20 && at < data.length);
  return out;
}

function checksum(buf) {
  let sum = 0;
  const padded = buf.length % 4 ? Buffer.concat([buf, Buffer.alloc(4 - (buf.length % 4))]) : buf;
  for (let i = 0; i < padded.length; i += 4) sum = (sum + padded.readUInt32BE(i)) >>> 0;
  return sum;
}

// A TrueType font holding only the given glyphs, renumbered in the order given (glyph 0, .notdef, first). Composite glyphs bring
// their components along; returns the font bytes and the old -> new glyph id map.
function subset(font, gids) {
  const order = [0], index = new Map([[0, 0]]);
  const add = (g) => {
    if (index.has(g)) return;
    index.set(g, order.length);
    order.push(g);
    for (const c of components(font.glyphData(g))) add(c.gid);
  };
  for (const g of gids) add(g);
  const glyphs = order.map((g) => {
    const data = Buffer.from(font.glyphData(g));
    for (const c of components(data)) data.writeUInt16BE(index.get(c.gid), c.at);
    return data.length % 4 ? Buffer.concat([data, Buffer.alloc(4 - (data.length % 4))]) : data;
  });
  const loca = Buffer.alloc((order.length + 1) * 4);
  let offset = 0;
  glyphs.forEach((g, i) => { loca.writeUInt32BE(offset, i * 4); offset += g.length; });
  loca.writeUInt32BE(offset, order.length * 4);
  const hmtx = Buffer.alloc(order.length * 4);
  order.forEach((g, i) => { hmtx.writeUInt16BE(font.advance(g), i * 4); hmtx.writeInt16BE(font.lsb(g), i * 4 + 2); });
  const copy = (tag) => Buffer.from(font.buf.subarray(font.tables[tag].offset, font.tables[tag].offset + font.tables[tag].length));
  const head = copy('head');
  head.writeUInt32BE(0, 8);
  head.writeInt16BE(1, 50);
  const hhea = copy('hhea');
  hhea.writeUInt16BE(order.length, 34);
  const maxp = copy('maxp');
  maxp.writeUInt16BE(order.length, 4);
  const post = Buffer.alloc(32);
  if (font.tables.post) font.buf.copy(post, 0, font.tables.post.offset, font.tables.post.offset + 32);
  post.writeUInt32BE(0x00030000, 0);
  const out = { head, hhea, maxp, loca, glyf: Buffer.concat(glyphs), hmtx, post };
  for (const tag of ['cvt ', 'fpgm', 'prep', 'OS/2']) if (font.tables[tag]) out[tag] = copy(tag);
  const tags = Object.keys(out).sort();
  const dir = Buffer.alloc(12 + tags.length * 16);
  dir.writeUInt32BE(0x00010000, 0);
  dir.writeUInt16BE(tags.length, 4);
  const pow = 2 ** Math.floor(Math.log2(tags.length));
  dir.writeUInt16BE(pow * 16, 6);
  dir.writeUInt16BE(Math.log2(pow), 8);
  dir.writeUInt16BE(tags.length * 16 - pow * 16, 10);
  let at = dir.length;
  const bodies = [];
  tags.forEach((tag, i) => {
    const body = out[tag], r = 12 + i * 16;
    dir.write(tag, r, 'latin1');
    dir.writeUInt32BE(checksum(body), r + 4);
    dir.writeUInt32BE(at, r + 8);
    dir.writeUInt32BE(body.length, r + 12);
    const padded = body.length % 4 ? Buffer.concat([body, Buffer.alloc(4 - (body.length % 4))]) : body;
    bodies.push(padded);
    at += padded.length;
  });
  const file = Buffer.concat([dir, ...bodies]);
  const headAt = dir.readUInt32BE(12 + tags.indexOf('head') * 16 + 8);
  file.writeUInt32BE((0xb1b0afba - checksum(file)) >>> 0, headAt + 8);
  return { file, index };
}

// The fonts one figure uses. A run of text is split by which font has its glyphs: Latin first, Chinese second; a character neither
// has is drawn as "?". Widths come from the fonts' own advances, so labels can be right-aligned, centred and kept inside the canvas.
class FontSet {
  constructor() {
    this.used = new Map(); // kind -> Map(gid -> codepoint)
  }
  pick(cp, bold) {
    for (const kind of [bold ? 'bold' : 'regular', 'cjk']) {
      const gid = load(kind).glyph(cp);
      if (gid) return { kind, gid };
    }
    return { kind: bold ? 'bold' : 'regular', gid: load(bold ? 'bold' : 'regular').glyph(63) };
  }
  runs(text, bold = false) {
    const out = [];
    for (const ch of String(text)) {
      const cp = ch.codePointAt(0);
      const { kind, gid } = this.pick(cp, bold);
      const last = out.at(-1);
      if (last && last.kind === kind) { last.gids.push(gid); last.cps.push(cp); } else out.push({ kind, gids: [gid], cps: [cp] });
    }
    return out;
  }
  width(text, size, bold = false) {
    let w = 0;
    for (const r of this.runs(text, bold)) {
      const f = load(r.kind);
      for (const g of r.gids) w += (f.advance(g) * size) / f.unitsPerEm;
    }
    return w;
  }
  // Records the glyphs and returns the content-stream operators that show the text at the current position.
  show(text, size, bold = false) {
    return this.runs(text, bold).map((r) => {
      if (!this.used.has(r.kind)) this.used.set(r.kind, new Map());
      const map = this.used.get(r.kind);
      r.gids.forEach((g, i) => map.set(g, r.cps[i]));
      return { kind: r.kind, size, gids: r.gids };
    });
  }
}

const RESOURCE = { regular: 'F1', bold: 'F2', cjk: 'F3' };
const hex4 = (n) => n.toString(16).toUpperCase().padStart(4, '0');
function utf16(cp) {
  if (cp < 0x10000) return hex4(cp);
  const v = cp - 0x10000;
  return hex4(0xd800 + (v >> 10)) + hex4(0xdc00 + (v & 0x3ff));
}

// The content-stream operator for one shown run, once the subset numbering is known.
function encodeRun(run, maps) {
  const index = maps.get(run.kind);
  return '/' + RESOURCE[run.kind] + ' ' + run.size + ' Tf <' + run.gids.map((g) => hex4(index.get(g))).join('') + '> Tj';
}

// The PDF objects of every font a figure used. obj(text|Buffer) adds an object and returns its number.
function embed(set, obj) {
  const resources = {}, maps = new Map();
  for (const [kind, glyphs] of set.used) {
    const font = load(kind);
    const gids = [...glyphs.keys()].sort((a, b) => a - b);
    const { file, index } = subset(font, gids);
    maps.set(kind, index);
    const tag = crypto.createHash('sha256').update(kind + gids.join(',')).digest()
      .subarray(0, 6).reduce((s, b) => s + String.fromCharCode(65 + (b % 26)), '');
    const base = tag + '+' + font.name;
    const scale = (v) => Math.round((v * 1000) / font.unitsPerEm);
    const packed = zlib.deflateSync(file);
    const fileObj = obj(Buffer.concat([Buffer.from('<< /Length ' + packed.length + ' /Length1 ' + file.length + ' /Filter /FlateDecode >>\nstream\n'),
      packed, Buffer.from('\nendstream')]));
    const descriptor = obj('<< /Type /FontDescriptor /FontName /' + base + ' /Flags 4 /FontBBox [' + font.bbox.map(scale).join(' ') +
      '] /ItalicAngle ' + font.italicAngle + ' /Ascent ' + scale(font.ascent) + ' /Descent ' + scale(font.descent) +
      ' /CapHeight ' + scale(font.capHeight ?? font.ascent) + ' /StemV 80 /FontFile2 ' + fileObj + ' 0 R >>');
    const widths = [...index.entries()].sort((a, b) => a[1] - b[1]).map(([g]) => scale(font.advance(g)));
    const cid = obj('<< /Type /Font /Subtype /CIDFontType2 /BaseFont /' + base +
      ' /CIDSystemInfo << /Registry (Adobe) /Ordering (Identity) /Supplement 0 >> /FontDescriptor ' + descriptor +
      ' 0 R /W [0 [' + widths.join(' ') + ']] /CIDToGIDMap /Identity >>');
    const pairs = gids.map((g) => '<' + hex4(index.get(g)) + '> <' + utf16(glyphs.get(g)) + '>');
    const cmap = ['/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap',
      '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def', '/CMapName /Adobe-Identity-UCS def', '/CMapType 2 def',
      '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange'];
    for (let i = 0; i < pairs.length; i += 100) {
      const chunk = pairs.slice(i, i + 100);
      cmap.push(chunk.length + ' beginbfchar', ...chunk, 'endbfchar');
    }
    cmap.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end');
    const text = cmap.join('\n');
    const toUnicode = obj('<< /Length ' + Buffer.byteLength(text) + ' >>\nstream\n' + text + '\nendstream');
    resources[RESOURCE[kind]] = obj('<< /Type /Font /Subtype /Type0 /BaseFont /' + base +
      ' /Encoding /Identity-H /DescendantFonts [' + cid + ' 0 R] /ToUnicode ' + toUnicode + ' 0 R >>');
  }
  return { resources, maps };
}

module.exports = { FontSet, embed, encodeRun, subset, parse, load, FILES };

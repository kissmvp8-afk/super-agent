'use strict';
const { createZip } = require('./zip');
const { reviewed, publish, pngFor } = require('./paper-export');

const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const office = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const word = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const drawing = 'http://schemas.openxmlformats.org/drawingml/2006/';
const escape = value => String(value).replace(/[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/gu, '')
  .replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' })[c]);

function relationships(items) {
  return xml + '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
    items.map(([id, kind, target]) => '<Relationship Id="' + id + '" Type="' + office + '/' + kind + '" Target="' + target + '"/>').join('') +
    '</Relationships>';
}
const styles = xml + '<w:styles xmlns:w="' + word + '">' +
  '<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Cambria" w:hAnsi="Cambria" w:eastAsia="宋体"/><w:sz w:val="22"/></w:rPr></w:rPrDefault></w:docDefaults>' +
  [['Normal', 'Normal', 22], ['Title', 'Title', 38], ['Heading1', 'heading 1', 30], ['Heading2', 'heading 2', 25], ['Caption', 'Caption', 20]]
    .map(([id, name, size]) => {
      const heading = id.startsWith('Heading');
      return '<w:style w:type="paragraph" w:styleId="' + id + '"' + (id === 'Normal' ? ' w:default="1"' : '') + '>' +
        '<w:name w:val="' + name + '"/>' + (id === 'Normal' ? '' : '<w:basedOn w:val="Normal"/>') + '<w:qFormat/><w:pPr>' +
        (heading ? '<w:keepNext/>' : '') + '<w:spacing w:before="' + (heading ? 240 : 0) + '" w:after="120" w:line="312" w:lineRule="auto"/>' +
        (['Title', 'Caption'].includes(id) ? '<w:jc w:val="center"/>' : '') +
        (heading ? '<w:outlineLvl w:val="' + (id === 'Heading1' ? 0 : 1) + '"/>' : '') +
        '</w:pPr><w:rPr>' + (heading || id === 'Title' ? '<w:b/>' : '') + '<w:sz w:val="' + size + '"/></w:rPr></w:style>';
    }).join('') + '</w:styles>';

function paragraph(text, style = 'Normal', bold = false) {
  const runs = text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map(part => {
    const strong = part.startsWith('**') && part.endsWith('**') && part.length > 4;
    return '<w:r>' + (strong || bold ? '<w:rPr><w:b/></w:rPr>' : '') +
      '<w:t xml:space="preserve">' + escape(strong ? part.slice(2, -2) : part) + '</w:t></w:r>';
  });
  return '<w:p><w:pPr><w:pStyle w:val="' + style + '"/></w:pPr>' + runs.join('') + '</w:p>';
}

const cells = line => line.trim().slice(1, -1).split(/(?<!\\)\|/).map(c => c.trim().replaceAll('\\|', '|'));
function table(rows) {
  const cols = rows[0].length, width = Math.floor(9000 / cols);
  const rule = side => '<w:' + side + ' w:val="single" w:sz="10" w:color="222222"/>';
  return '<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>' + rule('top') + rule('bottom') +
    '</w:tblBorders></w:tblPr><w:tblGrid>' + ('<w:gridCol w:w="' + width + '"/>').repeat(cols) + '</w:tblGrid>' +
    rows.map((row, i) => '<w:tr>' + (i ? '' : '<w:trPr><w:tblHeader/></w:trPr>') + row.map(text =>
      '<w:tc><w:tcPr><w:tcW w:w="' + width + '" w:type="dxa"/>' +
      (i ? '' : '<w:tcBorders><w:bottom w:val="single" w:sz="6" w:color="222222"/></w:tcBorders>') +
      '</w:tcPr>' + paragraph(text, 'Normal', !i) + '</w:tc>').join('') + '</w:tr>').join('') + '</w:tbl>';
}

function dimensions(bytes, ext) {
  if (ext === 'png' && bytes.length >= 24 && bytes.readUInt32BE(0) === 0x89504e47)
    return [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
  if (ext === 'jpeg' && bytes.length > 4 && bytes.readUInt16BE(0) === 0xffd8) {
    for (let pos = 2; pos + 9 < bytes.length && bytes[pos] === 255;) {
      const marker = bytes[pos + 1], size = bytes.readUInt16BE(pos + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker))
        return [bytes.readUInt16BE(pos + 7), bytes.readUInt16BE(pos + 5)];
      if (size < 2 || marker === 0xda) break;
      pos += size + 2;
    }
  }
  throw Error('图像尺寸无法读取，请使用有效的 PNG 或 JPEG');
}

function picture(id, caption, fallback, vector, [width, height]) {
  if (!width || !height) throw Error('图像尺寸不正确');
  const scale = Math.min(5688000 / width, 7600000 / height);
  const size = ' cx="' + Math.round(scale * width) + '" cy="' + Math.round(scale * height) + '"';
  const svg = vector ? '<a:extLst><a:ext uri="{96DAC541-7B7A-43D3-8B79-37D633B846F1}"><asvg:svgBlip r:embed="' + vector + '"/></a:ext></a:extLst>' : '';
  return '<w:p><w:pPr><w:keepNext/><w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline>' +
    '<wp:extent' + size + '/><wp:docPr id="' + id + '" name="Figure ' + id + '" descr="' + escape(caption) + '"/>' +
    '<a:graphic><a:graphicData uri="' + drawing + 'picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="' + id + '" name="Figure ' + id + '"/>' +
    '<pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="' + fallback + '">' + svg + '</a:blip>' +
    '<a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext' + size + '/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>' +
    '</wp:inline></w:drawing></w:r></w:p>' + paragraph(caption, 'Caption');
}

async function documentBytes(files, rasterize) {
  const parts = [], rels = [['rId1', 'styles', 'styles.xml']], blocks = [];
  const add = (name, data) => parts.push({ name, data });
  const media = (id, ext, data) => {
    const name = 'media/figure-' + id + '.' + ext, rid = 'rId' + (rels.length + 1);
    add('word/' + name, data);
    rels.push([rid, 'image', name]);
    return rid;
  };
  const lines = files.get('paper.md').toString().split(/\r?\n/);
  let number = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    const heading = /^(#{1,3}) (.+)$/.exec(line);
    const fig = /^!\[(.*)\]\((figures\/[\w.-]+)\)$/.exec(line);
    if (heading) blocks.push(paragraph(heading[2], ['Title', 'Heading1', 'Heading2'][heading[1].length - 1]));
    else if (fig && files.has(fig[2])) {
      const bytes = files.get(fig[2]), ext = fig[2].split('.').at(-1);
      if (ext === 'pdf') throw Error('Word 不支持直接嵌入 PDF 图，请改用 SVG、PNG 或 JPEG 后重编');
      const format = ext === 'svg' ? 'png' : ext === 'jpg' ? 'jpeg' : ext;
      const fallback = ext === 'svg' ? await pngFor(bytes, rasterize) : bytes;
      const id = ++number;
      blocks.push(picture(id, fig[1], media(id, format, fallback), ext === 'svg' && media(id, 'svg', bytes), dimensions(fallback, format)));
    } else if (/^\|.*\|$/.test(line) && /^\|.*\|$/.test(lines[i + 1]) && cells(lines[i + 1]).every(c => /^:?-{3,}:?$/.test(c))) {
      const rows = [cells(line)];
      i++;
      while (/^\|.*\|$/.test(lines[i + 1])) rows.push(cells(lines[++i]));
      blocks.push(table(rows));
    } else blocks.push(paragraph(line.replace(/^- /, '• ')));
  }
  add('[Content_Types].xml', xml + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    '<Default Extension="svg" ContentType="image/svg+xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/>' +
    '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
    '<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/></Types>');
  add('_rels/.rels', relationships([['rId1', 'officeDocument', 'word/document.xml']]));
  add('word/styles.xml', styles);
  add('word/_rels/document.xml.rels', relationships(rels));
  add('word/document.xml', xml + '<w:document xmlns:w="' + word + '" xmlns:r="' + office + '" xmlns:wp="' + drawing + 'wordprocessingDrawing" ' +
    'xmlns:a="' + drawing + 'main" xmlns:pic="' + drawing + 'picture" xmlns:asvg="http://schemas.microsoft.com/office/drawing/2016/SVG/main">' +
    '<w:body>' + blocks.join('') + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>');
  return createZip(parts);
}

async function exportDocx(root, state, { rasterize } = {}) {
  const approved = reviewed(root, state);
  const { files, dir, revision } = approved;
  const bytes = await documentBytes(files, rasterize);
  reviewed(root, state, approved);
  return publish(dir, 'paper-' + revision + '.docx', bytes);
}
module.exports = { exportDocx };

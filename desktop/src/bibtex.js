'use strict';

// Zotero exports plain text. Never execute TeX, dereference links or read the "file" field.
const MAX_BYTES = 2 * 1024 * 1024;
function parseBibtex(text, limit = 500) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > MAX_BYTES) throw Error('请选择不超过 2 MiB 的 BibTeX 文本');
  const entries = [], strings = new Map();
  let i = 0, expanded = 0;
  function space() {
    while (i < text.length) {
      if (/\s/.test(text[i])) i++;
      else if (text[i] === '%') {
        while (i < text.length && text[i] !== '\n') i++;
      } else break;
    }
  }
  function word() {
    const start = i;
    while (i < text.length && !/[\s,{}()="#%]/.test(text[i])) i++;
    return text.slice(start, i);
  }
  function group() {
    const open = text[i++], end = open === '(' ? ')' : open === '{' ? '}' : '"';
    const start = i;
    let depth = 0;
    while (i < text.length) {
      const c = text[i++];
      if (c === '\\') { if (i < text.length) i++; continue; }
      if (!depth && c === end) return text.slice(start, i - 1);
      if (c === '{' || (open === '(' && c === '(')) depth++;
      else if (depth && (c === '}' || (open === '(' && c === ')'))) depth--;
    }
    return null;
  }
  function value() {
    let result = '';
    for (;;) {
      space();
      let part;
      if (text[i] === '{' || text[i] === '"') part = group();
      else {
        const token = word();
        if (!token) return null;
        part = strings.get(token.toLowerCase()) ?? token;
      }
      if (part === null) return null;
      expanded += part.length;
      if (expanded > MAX_BYTES * 2) throw Error('BibTeX 宏展开过长');
      result += part;
      space();
      if (text[i] !== '#') return result;
      i++;
    }
  }
  while (i < text.length && entries.length < limit) {
    space();
    if (text[i++] !== '@') continue;
    const type = word().toLowerCase();
    space();
    if (!/^[a-z][a-z0-9_-]*$/.test(type) || !['{', '('].includes(text[i])) continue;
    if (type === 'comment' || type === 'preamble') { group(); continue; }
    const end = text[i++] === '{' ? '}' : ')';
    space();
    const macro = type === 'string';
    const key = macro ? '' : word();
    space();
    if (!macro && (!key || text[i++] !== ',')) continue;
    const fields = Object.create(null);
    space();
    while (i < text.length && text[i] !== end) {
      const name = word().toLowerCase();
      space();
      if (!name || text[i++] !== '=') break;
      const v = value();
      if (v === null) break;
      fields[name] = v;
      if (text[i] !== ',') break;
      i++;
      space();
    }
    if (text[i] !== end) continue;
    i++;
    if (macro) for (const [k, v] of Object.entries(fields)) strings.set(k, v);
    else entries.push({ type, key, fields });
  }
  return entries;
}

const plain = value => String(value ?? '').replace(/\\([#$%&_{}])/g, '$1').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
function publicUrl(value) {
  try {
    const url = new URL(value);
    if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password) return url.href;
  } catch { /* empty, local or malformed link */ }
  return '';
}

// Export bibliographic fields only. Keep citation keys unique even across several libraries.
function serializeBibtex(papers) {
  const keys = new Set(), entries = [];
  for (const p of papers) {
    if (!p?.title?.trim()) continue;
    const base = /^[a-z0-9_.:-]{1,100}$/i.test(p.citeKey || '') ? p.citeKey : 'ref' + (entries.length + 1);
    let id = base, suffix = 1;
    while (keys.has(id.toLowerCase())) id = base + '-' + ++suffix;
    keys.add(id.toLowerCase());
    const type = /^(?:article|book|inbook|incollection|inproceedings|proceedings|phdthesis|mastersthesis|techreport|misc)$/i.test(p.entryType) ? p.entryType : 'misc';
    const fields = { title: p.title, author: String(p.authors || '').replaceAll('、', ' and '), year: p.year,
      journal: p.journal, booktitle: p.booktitle, publisher: p.publisher, volume: p.volume, number: p.number, pages: p.pages,
      doi: p.doi, eprint: p.arxiv, archivePrefix: p.arxiv ? 'arXiv' : null, url: publicUrl(p.link),
      note: !p.journal && !p.booktitle && p.venue !== '个人导入文献' ? p.venue : null };
    const lines = Object.entries(fields).filter(([, v]) => v).map(([name, v]) => {
      const text = plain(v).replace(/[\\~^]/g, ' ').replace(/([#$%&_])/g, '\\$1');
      return '  ' + name + ' = {' + text + '}';
    });
    entries.push('@' + type + '{' + id + ',\n' + lines.join(',\n') + '\n}');
  }
  if (!entries.length) throw Error('没有可导出的书目记录');
  return entries.join('\n\n') + '\n';
}
module.exports = { parseBibtex, serializeBibtex, plain, publicUrl, MAX_BYTES };

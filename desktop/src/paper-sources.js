'use strict';
const fs = require('node:fs');
const { locate } = require('./vault-files');
const { readOfficial, pdfText, MAX_PDF } = require('./public-document');
const { scrubText, blockingKinds } = require('./redaction');
const LOCAL_TEXT = /\.(?:md|txt|csv|json|ya?ml|toml|bib|tex|pdf)$/i;
const clean = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim();

async function localNote(label, roots, failed = () => {}) {
  const name = label.trim().replace(/^\[\[([^\]]+)\]\]$/, '$1');
  // Only a cited text note under the project or its chosen vault can be read.
  const parts = name.split('/');
  if (parts.some((p) => !p || p.startsWith('.') || /[\\:\x00-\x1f]/.test(p) || /password|credential|secret|密钥|密码/i.test(p)))
    return '';
  const leaf = parts.pop();
  const names = LOCAL_TEXT.test(leaf) ? [leaf] : [leaf + '.md', leaf + '.txt', leaf + '.pdf'];
  for (const root of roots.filter(Boolean))
    for (const basename of names) {
      try {
        const file = locate(root, [...parts, basename]);
        const st = fs.statSync(file);
        if (/\.pdf$/i.test(basename)) {
          if (st.isFile() && st.size <= MAX_PDF) return await pdfText(fs.readFileSync(file));
          continue;
        }
        if (st.isFile() && st.size <= 1024 * 1024) return clean(fs.readFileSync(file, 'utf8')).slice(0, 16000);
      } catch (error) {
        if (/\.pdf$/i.test(basename) && !error?.code) failed(error);   // the file is there and its text could not be read
        /* disconnected vault or an unavailable citation */
      }
    }
  return '';
}
// data.why, when given, is filled with what went wrong for each source that has no text ({ S1: '…' }).
async function resolveSources(data, roots, remote = readOfficial) {
  const texts = {};
  const pending = [...data.sources.entries()].filter(([i]) => !data.texts?.['S' + (i + 1)]);
  async function readNext() {
    while (pending.length) {
      const [i, label] = pending.shift();
      const id = 'S' + (i + 1),
        link = require('./source-link').linkIn(label);
      const failed = error => { if (data.why) data.why[id] = String(error?.message || error).slice(0, 300); };
      try {
        const content = (await localNote(label, roots, failed)) || (link?.startsWith('https://') && remote ? await remote(link) : '');
        if (content) {
          const filtered = scrubText(content);
          if (filtered?.text && !blockingKinds(filtered.text).length) texts[id] = clean(filtered.text).slice(0, 16000);
        }
      } catch (error) {
        failed(error);
        /* a citation without readable evidence cannot pass chapter review */
      }
    }
  }
  await Promise.all([readNext(), readNext(), readNext()]);
  return texts;
}
// Text for matching a quote, with where each character came from in the original. Only typesetting is folded: quote marks,
// full-width ASCII forms, runs of white space, and a hyphen at a line break inside an English word. Digits, superscripts and the
// characters around a number stay as they are.
function fold(text) {
  const s = String(text || '');
  const out = [], from = [];
  const quotes = { '“': '"', '”': '"', '„': '"', '「': '"', '」': '"', '『': '"', '』': '"', '‘': "'", '’': "'" };
  for (let i = 0; i < s.length; i++) {
    let c = s[i];
    if (/\s/.test(c)) { if (out.length && out[out.length - 1] !== ' ') { out.push(' '); from.push(i); } continue; }
    if (c === '-' && /[A-Za-z]/.test(s[i - 1] || '')) {
      const m = s.slice(i + 1).match(/^\s*\n\s*|^\s+/);
      if (m && /[a-z]/.test(s[i + 1 + m[0].length] || '')) { i += m[0].length; continue; }
    }
    const code = c.charCodeAt(0);
    if (code >= 0xff01 && code <= 0xff5e) c = String.fromCharCode(code - 0xfee0);
    else if (code === 0x3000) c = ' ';
    c = quotes[c] || c;
    if (c === ' ' && out[out.length - 1] === ' ') continue;
    out.push(c); from.push(i);
  }
  while (out[0] === ' ') { out.shift(); from.shift(); }
  while (out[out.length - 1] === ' ') { out.pop(); from.pop(); }
  return { text: out.join(''), from };
}

module.exports = { resolveSources, clean, fold, LOCAL_TEXT };

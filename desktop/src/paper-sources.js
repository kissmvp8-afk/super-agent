'use strict';
const fs = require('node:fs');
const { locate } = require('./vault-files');
const { readOfficial, pdfText, MAX_PDF } = require('./public-document');
const { scrub, leftovers } = require('./share');
const clean = (text) =>
  String(text || '')
    .replace(/\s+/g, ' ')
    .trim();

async function localNote(label, roots) {
  const name = label.trim().replace(/^\[\[([^\]]+)\]\]$/, '$1');
  // Only a cited text note under the project or its chosen vault can be read.
  const parts = name.split('/');
  if (parts.some((p) => !p || p.startsWith('.') || /[\\:\x00-\x1f]/.test(p) || /password|credential|secret|密钥|密码/i.test(p)))
    return '';
  const leaf = parts.pop();
  const names = /\.(md|txt|pdf)$/i.test(leaf) ? [leaf] : [leaf + '.md', leaf + '.txt', leaf + '.pdf'];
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
      } catch {
        /* disconnected vault or an unavailable citation */
      }
    }
  return '';
}
async function resolveSources(data, roots, remote = readOfficial) {
  const texts = {};
  const pending = [...data.sources.entries()].filter(([i]) => !data.texts?.['S' + (i + 1)]);
  async function readNext() {
    while (pending.length) {
      const [i, label] = pending.shift();
      const id = 'S' + (i + 1),
        link = label.match(/https:\/\/[^\s<>()[\]，。]+/i);
      try {
        const content = (await localNote(label, roots)) || (link && remote ? await remote(link[0]) : '');
        if (content) {
          const files = { 'source.txt': Buffer.from(content).toString('base64') };
          const filtered = scrub({ files });
          if (filtered.files['source.txt'] && !leftovers(filtered.files).length) {
            texts[id] = clean(Buffer.from(filtered.files['source.txt'], 'base64').toString('utf8')).slice(0, 16000);
          }
        }
      } catch {
        /* a citation without readable evidence cannot pass chapter review */
      }
    }
  }
  await Promise.all([readNext(), readNext(), readNext()]);
  return texts;
}
module.exports = { resolveSources, clean };

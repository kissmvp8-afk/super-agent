'use strict';
// 作品的内容（2026-12-22，works.js 用）：一件作品就是一小份只读的网站 { entry, read(rel) → {data, type} | null, files() → [{rel, data}] }。
//   folderSite     项目文件夹里的网页：只给网页会用到的几种文件；点开头的、node_modules、像密钥的文件、符号链接一概不给
//   documentSite   论文、调研、实验、设计稿：现画一页 HTML（markdown 小子集，所有文字都转义），配它自己的图
//   serve          电脑上打开：只听 127.0.0.1，认 Host，端口固定，作品自己存的东西下次还在
//   check          公开之前查一遍：密钥直接拦下，邮箱、手机号、电脑路径这类列给用户看
//   single / pack  存成一个文件：能合成一页 HTML 就合，合不了的打成 zip
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { safeRelative } = require('./workspace');
const { looksSecret } = require('./github');
const { privateFile, scrubText, blockingKinds } = require('./redaction');
const { createZip } = require('./zip');

const TYPES = Object.freeze({
  '.html': 'text/html; charset=utf-8', '.htm': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.avif': 'image/avif', '.ico': 'image/x-icon', '.woff': 'font/woff', '.woff2': 'font/woff2', '.ttf': 'font/ttf', '.otf': 'font/otf',
  '.txt': 'text/plain; charset=utf-8', '.csv': 'text/csv; charset=utf-8', '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg', '.ogg': 'audio/ogg', '.wav': 'audio/wav', '.mp4': 'video/mp4', '.webm': 'video/webm',
});
const TEXT = /\.(html?|m?js|css|json|webmanifest|svg|txt|csv)$/i;
const NOT_THE_PAGE = /^(package(-lock)?|tsconfig.*|jsconfig|composer|vercel|firebase|\w*config)\.json$|^requirements.*\.txt$/i;   // the project's own set-up, no page reads it
const MAX_FILE = 25 * 1024 * 1024, MAX_FILES = 600, MAX_TOTAL = 80 * 1024 * 1024;
const typeOf = rel => TYPES[path.posix.extname(rel).toLowerCase()] || null;

class SiteError extends Error {}

function allowed(rel) {
  const parts = safeRelative(rel);
  if (!parts || !typeOf(rel) || parts.some(p => p.startsWith('.') || p === 'node_modules') || NOT_THE_PAGE.test(parts.at(-1)) || privateFile(rel) || looksSecret(rel, null)) return null;
  return parts;
}
// A plain file inside root, reached without following a link; null for anything else.
function plainFile(root, parts) {
  let at = root;
  try {
    for (const [i, part] of parts.entries()) {
      at = path.join(at, part);
      const st = fs.lstatSync(at);
      if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile() || st.size > MAX_FILE) return null;
    }
    return at;
  } catch { return null; }
}

// The part of the project the page lives in: its own folder, or the whole project when the page reaches above itself (../).
function folderSite(folder, page) {
  const at = page.split('/');
  const entry = at.pop();
  const own = path.join(folder, ...at);
  const reaches = at.length && walk(own).some(f => TEXT.test(f.rel) && /["'(]\.\.\//.test(fs.readFileSync(f.file, 'utf8')) && !f.rel.includes('/'));
  const root = reaches ? folder : own;
  return {
    root, entry: reaches ? page : entry,
    read(rel) {
      const parts = allowed(rel);
      const file = parts && plainFile(root, parts);
      return file ? { data: fs.readFileSync(file), type: typeOf(rel) } : null;
    },
    files: () => walk(root).map(({ rel, file }) => ({ rel, data: fs.readFileSync(file) })),
  };
}
function walk(root) {
  const out = [];
  let total = 0;
  const go = rel => {
    let list;
    try { list = fs.readdirSync(path.join(root, ...rel), { withFileTypes: true }); } catch { return; }
    for (const e of list) {
      const parts = [...rel, e.name];
      if (e.isDirectory()) { if (!e.name.startsWith('.') && e.name !== 'node_modules') go(parts); continue; }
      const name = parts.join('/');
      const file = e.isFile() && allowed(name) && plainFile(root, parts);
      if (!file) continue;
      total += fs.statSync(file).size;
      if (out.length >= MAX_FILES || total > MAX_TOTAL) throw new SiteError('这件作品的文件太多或太大（最多 ' + MAX_FILES + ' 个、80 MB）');
      out.push({ rel: name, file });
    }
  };
  go([]);
  return out;
}

// ---- a document as a page ------------------------------------------------------------------------------------------------------
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
function inline(text) {
  const kept = [];
  const keep = html => '\u0001' + (kept.push(html) - 1) + '\u0001';
  let s = String(text).replace(/\u0001/g, '')
    .replace(/`([^`]+)`/g, (m, c) => keep('<code>' + esc(c) + '</code>'))
    .replace(/!\[([^\]]*)\]\(([^)\s]+)\)/g, (m, alt, src) => (/^[\w./-]+\.(svg|png|jpe?g)$/i.test(src) ? keep('<figure><img src="' + esc(src) + '" alt="' + esc(alt) + '"><figcaption>' + esc(alt) + '</figcaption></figure>') : alt))
    .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (m, t, url) => keep('<a href="' + esc(url) + '" rel="noopener noreferrer">' + esc(t) + '</a>'))
    .replace(/https?:\/\/[^\s<>"'）】，。；、]+/g, url => keep('<a href="' + esc(url) + '" rel="noopener noreferrer">' + esc(url) + '</a>'));
  s = esc(s).replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>').replace(/(^|[^*])\*([^*\s][^*]*)\*/g, '$1<em>$2</em>');
  return s.replace(/\u0001(\d+)\u0001/g, (m, i) => kept[i]);
}
function markdown(text) {
  const lines = String(text || '').replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '').split('\n');
  const out = [];
  let para = [];
  const flush = () => { if (para.length) out.push('<p>' + para.map(inline).join('<br>') + '</p>'); para = []; };
  const cells = l => l.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map(c => c.trim());
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    let m;
    if (/^\s*```/.test(l)) {
      flush();
      const code = [];
      while (++i < lines.length && !/^\s*```/.test(lines[i])) code.push(lines[i]);
      out.push('<pre>' + esc(code.join('\n')) + '</pre>');
    } else if ((m = /^(#{1,6})\s+(.*)$/.exec(l))) { flush(); out.push('<h' + m[1].length + '>' + inline(m[2]) + '</h' + m[1].length + '>'); }
    else if (/^\s*\|.*\|\s*$/.test(l) && /^\s*\|?[\s:|-]+\|[\s:|-]*$/.test(lines[i + 1] || '')) {
      flush();
      const rows = [cells(l)];
      i++;
      while (/^\s*\|.*\|\s*$/.test(lines[i + 1] || '')) rows.push(cells(lines[++i]));
      out.push('<div class="wide"><table>' + rows.map((r, n) => '<tr>' + r.map(c => (n ? '<td>' : '<th>') + inline(c) + (n ? '</td>' : '</th>')).join('') + '</tr>').join('') + '</table></div>');
    } else if ((m = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(l))) {
      flush();
      const tag = /\d/.test(m[1]) ? 'ol' : 'ul', items = [m[2]], start = tag === 'ol' ? parseInt(m[1], 10) : 1;
      let n;
      while ((n = /^\s*([-*+]|\d+[.)])\s+(.*)$/.exec(lines[i + 1] || '')) && (/\d/.test(n[1]) ? 'ol' : 'ul') === tag) { items.push(n[2]); i++; }
      out.push('<' + tag + (start > 1 ? ' start="' + start + '"' : '') + '>' + items.map(t => '<li>' + inline(t) + '</li>').join('') + '</' + tag + '>');
    } else if (/^\s*>/.test(l)) { flush(); out.push('<blockquote>' + inline(l.replace(/^\s*>\s?/, '')) + '</blockquote>'); }
    else if (/^\s*([-*_])\s*(\1\s*){2,}$/.test(l)) { flush(); out.push('<hr>'); }
    else if (l.trim()) para.push(l.trim());
    else flush();
  }
  flush();
  return out.join('\n');
}

const PAGE_CSS = `:root{color-scheme:light dark;--bg:#fbf9f4;--ink:#24211c;--soft:#7b756a;--line:#ded7c8;--mark:#8d2f33}
@media (prefers-color-scheme:dark){:root{--bg:#000;--ink:#ece8e0;--soft:#98928a;--line:#33302b;--mark:#d2a45c}}
*{box-sizing:border-box}html{background:var(--bg);color:var(--ink);-webkit-text-size-adjust:100%}
body{max-width:46rem;margin:0 auto;padding:clamp(28px,7vw,72px) clamp(20px,6vw,40px) 96px;font:16px/1.85 "Songti SC","Noto Serif CJK SC","Source Han Serif SC",Georgia,serif;overflow-wrap:break-word}
h1{margin:0 0 1.4em;font-size:clamp(24px,5vw,34px);line-height:1.35;font-weight:600;text-wrap:balance}h2{margin:2.4em 0 .8em;padding-bottom:.35em;border-bottom:1px solid var(--line);font-size:21px;font-weight:600}
h3,h4,h5,h6{margin:1.8em 0 .5em;font-size:17px;font-weight:600}p{margin:0 0 1.1em}a{color:var(--mark)}ul,ol{padding-left:1.5em}li{margin:.3em 0}
figure{margin:1.8em 0;text-align:center}figure img,.sheet img{display:block;max-width:100%;height:auto;margin:0 auto;background:#fff;border-radius:3px}figcaption{margin-top:.7em;color:var(--soft);font-size:13.5px;line-height:1.6}
blockquote{margin:1em 0;padding-left:1em;border-left:2px solid var(--line);color:var(--soft)}pre{overflow:auto;padding:14px 16px;border:1px solid var(--line);border-radius:4px;font:13px/1.6 ui-monospace,Menlo,Consolas,monospace}code{font:.88em ui-monospace,Menlo,Consolas,monospace}
.wide{overflow-x:auto}table{border-collapse:collapse;margin:1.4em 0;font-size:14.5px;line-height:1.6}th,td{padding:7px 14px 7px 0;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}hr{border:0;border-top:1px solid var(--line);margin:2.4em 0}
.pick{margin:0 0 1.4em;padding:18px 20px;border:1px solid var(--mark);border-radius:4px}.sheet{display:grid;gap:36px}.sheet p{margin:10px 0 0;text-align:center;color:var(--soft);font-size:14px}body.is-sheet{max-width:72rem}
.plot{width:100%;height:auto;overflow:visible}.plot path{fill:none;stroke:var(--mark);stroke-width:2.5;stroke-linejoin:round;stroke-linecap:round}.plot line{stroke:var(--line)}.plot .goal{stroke:var(--soft);stroke-dasharray:5 5}.plot circle{fill:var(--bg);stroke:var(--mark);stroke-width:2}.plot circle.best{fill:var(--mark)}.plot text{font-size:12px;fill:var(--soft)}`;
function pageOf(title, body, cls = '') {
  return '<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>' + esc(title)
    + '</title><style>' + PAGE_CSS + '</style></head><body' + (cls ? ' class="' + cls + '"' : '') + '>\n' + body + '\n</body></html>\n';
}
// assets: { name: Buffer | () => Buffer | null } — the pictures the page shows
function documentSite(html, assets = {}) {
  const has = rel => Object.hasOwn(assets, rel) && typeOf(rel);
  const load = rel => { const a = assets[rel]; try { return typeof a === 'function' ? a() : a; } catch { return null; } };
  return {
    entry: 'index.html',
    read(rel) {
      if (rel === 'index.html') return { data: Buffer.from(html), type: TYPES['.html'] };
      const data = has(rel) ? load(rel) : null;
      return data ? { data, type: typeOf(rel) } : null;
    },
    files: () => [{ rel: 'index.html', data: Buffer.from(html) }, ...Object.keys(assets).filter(has).map(rel => ({ rel, data: load(rel) })).filter(f => f.data)],
  };
}

// How the main number moved from round to round, with the goal as a dashed line.
function curveSvg({ points, goal = null }) {
  const values = [...points.map(p => p.value), ...(goal === null ? [] : [goal])];
  let lo = Math.min(...values), hi = Math.max(...values);
  if (lo === hi) { lo -= 1; hi += 1; }
  const x = i => (points.length < 2 ? 350 : 60 + i * 620 / (points.length - 1)), y = v => 24 + (hi - v) * 210 / (hi - lo);
  const num = v => String(+Number(v).toPrecision(4));
  return '<svg class="plot" viewBox="0 0 700 280" role="img" aria-label="' + esc(points.map(p => '第 ' + p.n + ' 轮 ' + num(p.value)).join('，')) + '">'
    + [0, .5, 1].map(k => '<line x1="50" x2="690" y1="' + (24 + k * 210) + '" y2="' + (24 + k * 210) + '"/><text x="42" y="' + (28 + k * 210) + '" text-anchor="end">' + num(hi - k * (hi - lo)) + '</text>').join('')
    + (goal === null ? '' : '<line class="goal" x1="50" x2="690" y1="' + y(goal) + '" y2="' + y(goal) + '"/>')
    + '<path d="M' + points.map((p, i) => x(i).toFixed(1) + ' ' + y(p.value).toFixed(1)).join('L') + '"/>'
    + points.map((p, i) => '<circle' + (p.best ? ' class="best"' : '') + ' cx="' + x(i).toFixed(1) + '" cy="' + y(p.value).toFixed(1) + '" r="5"/><text x="' + x(i).toFixed(1) + '" y="264" text-anchor="middle">第 ' + esc(p.n) + ' 轮</text>').join('') + '</svg>';
}

// ---- opened on this computer ---------------------------------------------------------------------------------------------------
// A folder or a missing name inside a site: /docs/ → docs/index.html.
function find(site, pathname) {
  let rel;
  try { rel = decodeURIComponent(pathname).replace(/^\/+/, ''); } catch { return null; }
  if (!rel) rel = site.entry;
  return site.read(rel.endsWith('/') ? rel + 'index.html' : rel);
}
function serve(site, port = 0) {
  const listen = at => new Promise((resolve, reject) => {
    const server = http.createServer((req, res) => {
      const own = '127.0.0.1:' + server.address().port;
      if (req.headers.host !== own) { res.writeHead(403); return res.end(); }   // another site that resolves to this computer
      if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
      let hit = null;
      try { hit = find(site, new URL(req.url, 'http://' + own).pathname); } catch { /* 404 */ }
      if (!hit) { res.writeHead(404); return res.end(); }
      res.writeHead(200, { 'Content-Type': hit.type, 'Content-Length': hit.data.length, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : hit.data);
    });
    server.once('error', reject);
    server.listen(at, '127.0.0.1', () => { server.off('error', reject); resolve(server); });
  });
  return listen(port).catch(error => { if (!port) throw error; return listen(0); }).then(server => {
    const at = server.address().port;
    return { port: at, origin: 'http://127.0.0.1:' + at, url: 'http://127.0.0.1:' + at + '/' + site.entry.split('/').map(encodeURIComponent).join('/'),
      close: () => new Promise(done => { server.close(() => done()); server.closeAllConnections(); }) };
  });
}

// A page written for the top of a site (src="/app.js") moved under a path: the leading slash goes, as many ../ as the page is deep.
function rebase(html, rel) {
  const up = '../'.repeat(rel.split('/').length - 1) || './';
  return html.replace(/(\s(?:src|href|poster|action)\s*=\s*["'])\/(?!\/)/gi, '$1' + up);
}

// ---- before anyone else sees it ------------------------------------------------------------------------------------------------
// { secrets: [{file, kind}], notes: [{kind, count, file}] }: secrets stop it, notes are shown to the person, who decides.
function check(files) {
  const secrets = [], notes = new Map();
  const user = (() => { try { return os.userInfo().username; } catch { return ''; } })();
  const home = user.length > 1 ? new RegExp('(?:/Users|/home|[A-Za-z]:\\\\+Users)[/\\\\]+' + user.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g') : null;
  const note = (kind, count, file) => { const n = notes.get(kind) || { kind, count: 0, file }; n.count += count; notes.set(kind, n); };
  for (const { rel, data } of files) {
    if (looksSecret(rel, data)) { secrets.push({ file: rel, kind: '密钥' }); continue; }
    if (!TEXT.test(rel)) continue;
    const text = data.toString('utf8');
    const hard = blockingKinds(text).filter(k => k === '私钥' || k === '密钥');
    if (hard.length) { secrets.push({ file: rel, kind: hard[0] }); continue; }
    for (const r of scrubText(data)?.redactions || []) note(r.kind, r.count, rel);
    const paths = home ? (text.match(home) || []).length : 0;
    if (paths) note('电脑上的路径', paths, rel);
  }
  return { secrets, notes: [...notes.values()] };
}

// ---- one file --------------------------------------------------------------------------------------------------------------------
const local = (from, ref) => {
  if (/^(?:[a-z][a-z0-9+.-]*:|\/\/|#)/i.test(ref)) return null;
  try { return decodeURIComponent(new URL(ref, 'http://x/' + from).pathname).slice(1); } catch { return null; }
};
const dataUri = f => 'data:' + typeOf(f.rel).replace(/; charset/, ';charset') + ';base64,' + f.data.toString('base64');
// The page with its styles, scripts and pictures inside it, or null when something it uses cannot be put in (another page, a file
// its script reads, modules that import each other).
function single(site) {
  const files = new Map(site.files().map(f => [f.rel, f]));
  const used = new Set([site.entry]);
  let whole = true;
  const take = (from, ref) => {
    const rel = local(from, ref), f = rel === null ? null : files.get(rel);
    if (f) used.add(f.rel);
    return f || null;
  };
  const css = f => f.data.toString('utf8').replace(/@import\s/g, m => { whole = false; return m; })
    .replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (m, q, ref) => { const t = take(f.rel, ref.trim()); return t ? 'url("' + dataUri(t) + '")' : m; });
  const entry = files.get(site.entry);
  if (!entry) return null;
  const html = entry.data.toString('utf8')
    .replace(/<link\b[^>]*>/gi, tag => {
      const href = /\shref\s*=\s*["']([^"']+)["']/i.exec(tag), f = href && take(site.entry, href[1]);
      if (!f) return tag;
      if (/\srel\s*=\s*["']?stylesheet/i.test(tag)) return '<style>' + css(f).replace(/<\/style/gi, '<\\/style') + '</style>';
      if (/\srel\s*=\s*["'][^"']*(manifest|preload)/i.test(tag)) return '';
      return tag.replace(href[1], () => dataUri(f));
    })
    .replace(/(<script\b[^>]*\ssrc\s*=\s*["'])([^"']+)(["'])/gi, (m, a, ref, b) => {
      const f = take(site.entry, ref);
      if (!f) return m;
      if (/^\s*(?:import|export)\b[^\n]*["']\.{0,2}\//m.test(f.data.toString('utf8')) || /\bimport\s*\(\s*["'`]\.{0,2}\//.test(f.data.toString('utf8'))) whole = false;
      return a + dataUri(f) + b;   // a data: address keeps defer and type=module as they were
    })
    .replace(/(<(?:img|source|audio|video|input)\b[^>]*\s(?:src|poster)\s*=\s*["'])([^"']+)(["'])/gi, (m, a, ref, b) => { const f = take(site.entry, ref); return f ? a + dataUri(f) + b : m; })
    .replace(/(<style\b[^>]*>)([\s\S]*?)(<\/style>)/gi, (m, a, body, b) => a + body.replace(/url\(\s*(["']?)([^"')]+)\1\s*\)/g, (u, q, ref) => { const t = take(site.entry, ref.trim()); return t ? 'url("' + dataUri(t) + '")' : u; }) + b);
  const said = [...used].filter(r => TEXT.test(r)).map(r => files.get(r).data.toString('utf8')).join('\n');
  for (const rel of files.keys()) if (!used.has(rel) && said.includes(path.posix.basename(rel))) whole = false;
  return whole ? Buffer.from(html) : null;
}
const pack = site => createZip(site.files().map(f => ({ name: f.rel, data: f.data })));

module.exports = { SiteError, folderSite, documentSite, markdown, pageOf, curveSvg, esc, find, serve, rebase, check, single, pack, typeOf };

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { safeRelative } = require('./workspace');

// Executed in the isolated world of the read-only preview. Retain geometry and
// presentation, never input values, arbitrary attributes or the document HTML.
function measure() {
  const width = innerWidth,
    height = innerHeight;
  const rows = [];
  for (const el of document.querySelectorAll(
    'button,a,input,select,textarea,label,h1,h2,h3,p,img,svg,canvas,table,td,li,[role=button]',
  )) {
    if (rows.length === 240) break;
    const box = el.getBoundingClientRect(),
      style = getComputedStyle(el);
    const left = Math.max(0, box.left),
      top = Math.max(0, box.top);
    const right = Math.min(width, box.right),
      bottom = Math.min(height, box.bottom);
    if (right <= left || bottom <= top || style.visibility === 'hidden') continue;
    const parts = [];
    for (let node = el; node && node !== document.documentElement; node = node.parentElement) {
      const tag = node.localName;
      if (node.id && /^[a-zA-Z][\w-]{0,32}$/.test(node.id)) {
        parts.unshift('#' + node.id);
        break;
      }
      let index = 1;
      for (let prev = node.previousElementSibling; prev; prev = prev.previousElementSibling)
        if (prev.localName === tag) index++;
      parts.unshift(tag + ':nth-of-type(' + index + ')');
    }
    const source = el.getAttribute('data-source-file');
    const line = Number(el.getAttribute('data-source-line'));
    rows.push({
      ...(source && Number.isSafeInteger(line) && line > 0 ? { source: source.slice(0, 160), line } : {}),
      selector: parts.join(' > ').slice(0, 400),
      tag: el.localName,
      label: (
        el.getAttribute('aria-label') ||
        (el.matches('button,a,label,h1,h2,h3') ? el.innerText : '') ||
        el.localName
      )
        .trim()
        .slice(0, 45),
      style: [style.fontSize, style.color, style.padding].join(' · '),
      rect: [left / width, top / height, (right - left) / width, (bottom - top) / height],
    });
  }
  return rows;
}

function decisions(store, nativeImage, request, module, at, points) {
  const rec = store.readAll(request)[module];
  if (!rec?.commit || rec.at !== at) throw new Error('试玩版本已经更新，请重新点选');
  if (!Array.isArray(points) || !points.length || points.length > 4) throw new Error('一次可以指出 1 到 4 处');
  const grouped = new Map(),
    dir = store.dirFor(request);
  for (const { view, index, note, criterion } of points) {
    if (
      !['mobile', 'desktop'].includes(view) ||
      !Number.isInteger(index) ||
      !Number.isInteger(criterion) ||
      typeof note !== 'string' ||
      !note.trim() ||
      note.length > 80
    )
      throw new Error('请点一处并写一句修改意见');
    const anchor = rec.points?.[view]?.[index],
      file = rec[view + 'File'];
    if (!anchor || !file || path.basename(file) !== file) throw new Error('这一处的截图已经更新');
    const source = nativeImage.createFromPath(path.join(dir, file)),
      size = source.getSize();
    if (source.isEmpty()) throw new Error('找不到对应的试玩截图');
    const [l, t, w, h] = anchor.rect,
      x = Math.floor(l * size.width),
      y = Math.floor(t * size.height);
    const width = Math.min(size.width - x, Math.max(1, Math.ceil(w * size.width)));
    const height = Math.min(size.height - y, Math.max(1, Math.ceil(h * size.height)));
    const id = crypto
      .createHash('sha256')
      .update(JSON.stringify([module, at, view, index]))
      .digest('hex')
      .slice(0, 16);
    fs.writeFileSync(
      path.join(dir, 'm' + module + '-point-' + id + '.png'),
      source.crop({ x, y, width, height }).toPNG(),
      { mode: 0o600 },
    );
    const location =
      typeof anchor.source === 'string' && safeRelative(anchor.source) ? anchor.source + ':' + anchor.line : '';
    const description = [rec.entry, rec.commit, view, anchor.selector, anchor.style, location]
      .filter(Boolean)
      .join(' · ');
    fs.writeFileSync(path.join(dir, 'm' + module + '-point-' + id + '.txt'), description, { mode: 0o600 });
    const notes = grouped.get(criterion) || [];
    notes.push(note.trim() + ' [point-' + id + ']');
    grouped.set(criterion, notes);
  }
  return [...grouped].map(([criterion, notes]) => ({ criterion, passed: false, reason: notes.join('\n') }));
}

function stage(store, request, module, cwd, prompt) {
  const lines = [];
  const root = path.join(cwd, '.super-agent-preview');
  for (const id of new Set(Array.from(String(prompt).matchAll(/\[(point-[0-9a-f]{16})\]/g), (m) => m[1]))) {
    const from = path.join(store.dirFor(request), 'm' + module + '-' + id);
    if (!fs.existsSync(from + '.txt') || !fs.existsSync(from + '.png')) continue;
    if (!fs.existsSync(root)) fs.mkdirSync(root, { mode: 0o700 });
    if (!fs.lstatSync(root).isDirectory()) continue;
    const file = path.join(root, id + '.png');
    try {
      fs.copyFileSync(from + '.png', file, fs.constants.COPYFILE_EXCL);
    } catch (e) {
      if (e.code !== 'EEXIST' || !fs.lstatSync(file).isFile()) continue;
    }
    lines.push(fs.readFileSync(from + '.txt', 'utf8') + '，局部截图 .super-agent-preview/' + id + '.png');
  }
  return lines.length ? '\n用户在这一版指出的位置：\n' + lines.join('\n') : '';
}

module.exports = { measure, decisions, stage };

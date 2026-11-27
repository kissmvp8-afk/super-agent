'use strict';
// 多模态参考图与截图反馈 (2026-11-25): inspired by Google Antigravity screenshot annotations and JetBrains ThinkRail drag-and-drop.
// Users can paste, drop, or pick up to MAX_IMAGES reference screenshots when submitting a request, revising an outline, or tweaking a
// delivered module. Files are validated by magic bytes (PNG/JPEG/WebP), stored under <userData>/attachments/<workKey>/, and staged as
// read-only copies under `.super-agent-refs/` inside planning temp folders or work lanes (excluded from git and never written to the project).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { key: workKey } = require('./workspace');

const MAX_IMAGES = 4;
const MAX_BYTES = 5 * 1024 * 1024;
const REF_DIR = '.super-agent-refs';

class AttachmentError extends Error {}

// Inspect magic bytes: never trust file extensions or MIME strings alone.
function detectImageExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

function decodeDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') throw new AttachmentError('图片格式不对');
  const m = dataUrl.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!m) throw new AttachmentError('只支持 PNG、JPG、WebP 格式的图片');
  const buf = Buffer.from(m[1], 'base64');
  if (!buf.length || buf.length > MAX_BYTES) throw new AttachmentError('单张图片不能超过 5 MB');
  const ext = detectImageExt(buf);
  if (!ext) throw new AttachmentError('这张图片的内容格式不对（只支持 PNG、JPG、WebP）');
  return { buf, ext };
}

function cleanName(name, fallback) {
  const base = String(name || '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return base || fallback;
}

class AttachmentStore {
  constructor(root) { this.root = root; }

  dirFor(request) { return path.join(this.root, workKey(request)); }
  metaFile(request) { return path.join(this.dirFor(request), 'index.json'); }

  readMeta(request) {
    try {
      const list = JSON.parse(fs.readFileSync(this.metaFile(request), 'utf8'));
      return Array.isArray(list) ? list : [];
    } catch { return []; }
  }

  writeMeta(request, list) {
    const dir = this.dirFor(request);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = this.metaFile(request) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(list, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.metaFile(request));
  }

  // Save one or more images ({ dataUrl, name, note }) for a request (keeping at most MAX_IMAGES newest).
  save(request, images = []) {
    if (!Array.isArray(images) || !images.length) return this.list(request);
    if (images.length > MAX_IMAGES) throw new AttachmentError('一次最多附带 ' + MAX_IMAGES + ' 张图片');
    const dir = this.dirFor(request);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const existing = this.readMeta(request);
    const added = [];
    for (const item of images) {
      const { buf, ext } = decodeDataUrl(item && item.dataUrl);
      const id = 'img-' + crypto.randomBytes(6).toString('hex');
      const file = id + '.' + ext;
      fs.writeFileSync(path.join(dir, file), buf, { mode: 0o600 });
      added.push({
        id, file, ext,
        name: cleanName(item && item.name, '参考图.' + ext),
        note: typeof item.note === 'string' ? item.note.trim().slice(0, 200) : '',
        at: Date.now(),
      });
    }
    const merged = [...existing, ...added];
    while (merged.length > MAX_IMAGES) {
      const dropped = merged.shift();
      if (dropped && dropped.file) fs.rmSync(path.join(dir, dropped.file), { force: true });
    }
    this.writeMeta(request, merged);
    return this.list(request);
  }

  // Return lightweight metadata + base64 thumbnail dataUrls for rendering in the UI.
  list(request) {
    const dir = this.dirFor(request);
    const out = [];
    for (const item of this.readMeta(request)) {
      const full = path.join(dir, item.file);
      try {
        const buf = fs.readFileSync(full);
        const mime = item.ext === 'jpg' ? 'image/jpeg' : 'image/' + item.ext;
        out.push({ id: item.id, name: item.name, note: item.note || '', at: item.at, dataUrl: 'data:' + mime + ';base64,' + buf.toString('base64') });
      } catch { /* missing file skipped */ }
    }
    return out;
  }

  // Keep screenshots off the chat log while an ambiguous message waits for a destination.
  // Their original ids make a retry after restarting the app safe.
  attachFrom(message, request) {
    const source = this.readMeta(message);
    if (!source.length) return;
    const existing = this.readMeta(request);
    const added = source.filter(s => !existing.some(e => e.id === s.id));
    if (!added.length) return;
    const dir = this.dirFor(request);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    for (const image of added) fs.copyFileSync(path.join(this.dirFor(message), image.file), path.join(dir, image.file));
    this.writeMeta(request, [...existing, ...added].slice(-MAX_IMAGES));
  }

  remove(request, id) {
    const list = this.readMeta(request);
    const kept = [];
    const dir = this.dirFor(request);
    for (const item of list) {
      if (item.id === id) fs.rmSync(path.join(dir, item.file), { force: true });
      else kept.push(item);
    }
    this.writeMeta(request, kept);
    return this.list(request);
  }

  // Stage copies of a request's images into `<targetFolder>/.super-agent-refs/` and return a prompt addendum (or '').
  stageInto(request, targetFolder) {
    const items = this.readMeta(request);
    const dest = path.join(targetFolder, REF_DIR);
    fs.rmSync(dest, { recursive: true, force: true });
    if (!items.length) return '';
    const srcDir = this.dirFor(request);
    const lines = [];
    let n = 0;
    for (const item of items) {
      const src = path.join(srcDir, item.file);
      if (!fs.existsSync(src)) continue;
      n += 1;
      fs.mkdirSync(dest, { recursive: true, mode: 0o700 });
      const relFile = 'ref-' + n + '.' + item.ext;
      fs.copyFileSync(src, path.join(dest, relFile));
      lines.push('- ' + REF_DIR + '/' + relFile + '（' + item.name + (item.note ? '：' + item.note : '') + '）');
    }
    if (!lines.length) return '';
    return '\n\n用户附带了参考图或截图（只读参考，存放在当前文件夹的 ' + REF_DIR + '/ 里，不要把它们放进最终项目代码中；如果你的工具支持看图，请先查看这些图片再动手）：\n' + lines.join('\n');
  }
}

module.exports = { AttachmentStore, AttachmentError, detectImageExt, decodeDataUrl, MAX_IMAGES, MAX_BYTES, REF_DIR };

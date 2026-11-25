'use strict';
// Project Shared Context Vault (#16):
// Persists project-wide reference docs (Markdown/TXT/JSON/CSV), reference images (PNG/JPG/WebP), and Agent-produced
// delivery artifacts/reports under <userData>/project-context/<projectKey>/.
// Pinned items are automatically staged read-only into `.super-agent-context/` inside planning/work sandboxes
// (excluded from git and never written into the user's project folder).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const { key: workKey } = require('./workspace');

const VAULT_DIR = '.super-agent-context';
const MAX_UPLOADS = 20;
const MAX_ARTIFACTS = 30;
const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const MAX_DOC_BYTES = 2 * 1024 * 1024;
const DOC_EXTS = new Set(['md', 'txt', 'json', 'csv', 'yaml', 'yml']);

class VaultError extends Error {}

function detectImageExt(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 12) return null;
  if (buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'png';
  if (buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'webp';
  return null;
}

function cleanName(name, fallback) {
  const base = String(name || '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  return base || fallback;
}

function cleanNote(note) {
  return typeof note === 'string' ? note.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, 200) : '';
}

class ContextVault {
  constructor(root, { now = () => Date.now() } = {}) {
    this.root = root;
    this.now = now;
  }

  dirFor(folder) { return path.join(this.root, workKey(folder)); }
  metaFile(folder) { return path.join(this.dirFor(folder), 'index.json'); }

  readMeta(folder) {
    try {
      const raw = JSON.parse(fs.readFileSync(this.metaFile(folder), 'utf8'));
      return {
        uploads: Array.isArray(raw.uploads) ? raw.uploads : [],
        artifacts: Array.isArray(raw.artifacts) ? raw.artifacts : [],
        approvedIncludes: Array.isArray(raw.approvedIncludes) ? raw.approvedIncludes.filter(x => typeof x === 'string') : [],
      };
    } catch {
      return { uploads: [], artifacts: [], approvedIncludes: [] };
    }
  }

  approvedIncludes(folder) {
    if (!folder || typeof folder !== 'string') return [];
    return [...this.readMeta(folder).approvedIncludes];
  }

  approveInclude(folder, rel) {
    const cleanRel = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    if (!cleanRel || cleanRel.includes('..') || cleanRel.length > 180) throw new VaultError('文件路径不对');
    const meta = this.readMeta(folder);
    if (!meta.approvedIncludes.includes(cleanRel)) {
      meta.approvedIncludes.push(cleanRel);
      meta.approvedIncludes = meta.approvedIncludes.slice(-20);
      this.writeMeta(folder, meta);
    }
    return [...meta.approvedIncludes];
  }

  revokeInclude(folder, rel) {
    const cleanRel = String(rel || '').replace(/\\/g, '/').replace(/^\/+/, '').trim();
    const meta = this.readMeta(folder);
    meta.approvedIncludes = meta.approvedIncludes.filter(x => x !== cleanRel);
    this.writeMeta(folder, meta);
    return [...meta.approvedIncludes];
  }

  writeMeta(folder, meta) {
    const dir = this.dirFor(folder);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const tmp = this.metaFile(folder) + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(meta, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, this.metaFile(folder));
  }

  // Add a reference image (dataUrl) or plain-text/markdown/JSON/CSV document (text) to the project's shared vault.
  addUpload(folder, item) {
    if (!folder || typeof folder !== 'string') throw new VaultError('请先选择项目文件夹');
    if (!item || typeof item !== 'object') throw new VaultError('资料内容不对');
    const dir = path.join(this.dirFor(folder), 'uploads');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const meta = this.readMeta(folder);

    let kind, ext, buf;
    if (typeof item.dataUrl === 'string' && item.dataUrl.startsWith('data:image/')) {
      const m = item.dataUrl.match(/^data:image\/(?:png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
      if (!m) throw new VaultError('只支持 PNG、JPG、WebP 图片');
      buf = Buffer.from(m[1], 'base64');
      if (!buf.length || buf.length > MAX_IMAGE_BYTES) throw new VaultError('单张图片不能超过 5 MB');
      ext = detectImageExt(buf);
      if (!ext) throw new VaultError('图片内容格式不对');
      kind = 'image';
    } else if (typeof item.text === 'string') {
      const text = item.text.replace(/\r\n?/g, '\n');
      buf = Buffer.from(text, 'utf8');
      if (!buf.length) throw new VaultError('文档内容不能为空');
      if (buf.length > MAX_DOC_BYTES) throw new VaultError('单份文档不能超过 2 MB');
      if (buf.includes(0)) throw new VaultError('只支持纯文本、Markdown、JSON 或 CSV 文档');
      const rawExt = path.extname(String(item.name || '')).slice(1).toLowerCase();
      ext = DOC_EXTS.has(rawExt) ? rawExt : 'md';
      kind = 'doc';
    } else {
      throw new VaultError('只支持上传参考图（PNG/JPG/WebP）或文本文档（MD/TXT/JSON/CSV）');
    }

    const id = 'ctx-' + crypto.randomBytes(6).toString('hex');
    const file = id + '.' + ext;
    fs.writeFileSync(path.join(dir, file), buf, { mode: 0o600 });
    const entry = {
      id,
      kind,
      ext,
      file,
      name: cleanName(item.name, (kind === 'image' ? '参考图.' : '项目文档.') + ext),
      note: cleanNote(item.note),
      pinned: item.pinned !== false,
      bytes: buf.length,
      at: this.now(),
    };
    meta.uploads.unshift(entry);
    while (meta.uploads.length > MAX_UPLOADS) {
      const dropped = meta.uploads.pop();
      if (dropped && dropped.file) fs.rmSync(path.join(dir, dropped.file), { force: true });
    }
    this.writeMeta(folder, meta);
    return this.list(folder);
  }

  togglePin(folder, id, pinned) {
    const meta = this.readMeta(folder);
    const found = meta.uploads.find(u => u.id === id);
    if (!found) throw new VaultError('找不到这份项目资料');
    found.pinned = typeof pinned === 'boolean' ? pinned : !found.pinned;
    this.writeMeta(folder, meta);
    return this.list(folder);
  }

  remove(folder, id) {
    const meta = this.readMeta(folder);
    const upDir = path.join(this.dirFor(folder), 'uploads');
    const artDir = path.join(this.dirFor(folder), 'artifacts');
    let removed = false;
    meta.uploads = meta.uploads.filter(u => {
      if (u.id === id) { fs.rmSync(path.join(upDir, u.file), { force: true }); removed = true; return false; }
      return true;
    });
    meta.artifacts = meta.artifacts.filter(a => {
      if (a.id === id) { if (a.file) fs.rmSync(path.join(artDir, a.file), { force: true }); removed = true; return false; }
      return true;
    });
    if (!removed) throw new VaultError('找不到这条资料或制品');
    this.writeMeta(folder, meta);
    return this.list(folder);
  }

  // Record an Agent-produced artifact (delivery summary, research report, analysis write-up) into the project vault.
  recordArtifact(folder, { title, summary, content = '', kind = 'report', requestId = null } = {}) {
    if (!folder || typeof folder !== 'string') return null;
    const cleanTitle = cleanName(title, '产出报告').slice(0, 80);
    const dir = path.join(this.dirFor(folder), 'artifacts');
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const meta = this.readMeta(folder);
    const id = 'art-' + crypto.randomBytes(6).toString('hex');
    const file = id + '.md';
    const body = String(content || summary || '').slice(0, 128 * 1024);
    fs.writeFileSync(path.join(dir, file), body, { mode: 0o600 });
    const entry = {
      id,
      kind: String(kind || 'report').slice(0, 24),
      file,
      title: cleanTitle,
      summary: cleanNote(summary || body.slice(0, 180)),
      requestId: requestId ? String(requestId).slice(0, 80) : null,
      bytes: Buffer.byteLength(body, 'utf8'),
      at: this.now(),
    };
    meta.artifacts.unshift(entry);
    while (meta.artifacts.length > MAX_ARTIFACTS) {
      const dropped = meta.artifacts.pop();
      if (dropped && dropped.file) fs.rmSync(path.join(dir, dropped.file), { force: true });
    }
    this.writeMeta(folder, meta);
    return entry;
  }

  list(folder) {
    if (!folder || typeof folder !== 'string') return { uploads: [], artifacts: [] };
    const meta = this.readMeta(folder);
    const upDir = path.join(this.dirFor(folder), 'uploads');
    const uploads = [];
    for (const u of meta.uploads) {
      const full = path.join(upDir, u.file);
      if (!fs.existsSync(full)) continue;
      let preview = null;
      try {
        if (u.kind === 'image') {
          const mime = u.ext === 'jpg' ? 'image/jpeg' : 'image/' + u.ext;
          preview = 'data:' + mime + ';base64,' + fs.readFileSync(full).toString('base64');
        } else {
          preview = fs.readFileSync(full, 'utf8').slice(0, 280);
        }
      } catch { /* ignore */ }
      uploads.push({
        id: u.id, kind: u.kind, ext: u.ext, name: u.name, note: u.note || '',
        pinned: u.pinned !== false, bytes: u.bytes || 0, at: u.at || 0, preview,
      });
    }
    const artifacts = meta.artifacts.map(a => ({
      id: a.id, kind: a.kind, title: a.title, summary: a.summary || '',
      requestId: a.requestId || null, bytes: a.bytes || 0, at: a.at || 0,
    }));
    return { uploads, artifacts };
  }

  // Stage pinned uploads read-only into targetDir/.super-agent-context/ and return a concise prompt note.
  stageInto(folder, targetDir) {
    if (!folder || !targetDir || !fs.existsSync(targetDir)) return '';
    const meta = this.readMeta(folder);
    const pinned = meta.uploads.filter(u => u.pinned !== false).slice(0, 8);
    if (!pinned.length) return '';
    const upDir = path.join(this.dirFor(folder), 'uploads');
    const dstDir = path.join(targetDir, VAULT_DIR);
    fs.rmSync(dstDir, { recursive: true, force: true });
    fs.mkdirSync(dstDir, { recursive: true, mode: 0o700 });
    const lines = [];
    let inlineBudget = 3000;
    for (let i = 0; i < pinned.length; i++) {
      const u = pinned[i];
      const src = path.join(upDir, u.file);
      if (!fs.existsSync(src)) continue;
      const safeFile = String(i + 1).padStart(2, '0') + '-' + u.name;
      const dst = path.join(dstDir, safeFile);
      fs.copyFileSync(src, dst);
      try { fs.chmodSync(dst, 0o444); } catch { /* Windows */ }
      const rel = VAULT_DIR + '/' + safeFile;
      if (u.kind === 'doc' && inlineBudget > 200) {
        try {
          const snippet = fs.readFileSync(src, 'utf8').trim().slice(0, Math.min(900, inlineBudget));
          inlineBudget -= snippet.length;
          lines.push(`- ${rel}（项目共享文档${u.note ? '：' + u.note : ''}）\n  摘要：${snippet.replace(/\n+/g, ' / ')}`);
          continue;
        } catch { /* fallback */ }
      }
      lines.push(`- ${rel}（${u.kind === 'image' ? '项目共享参考图' : '项目共享文档'}${u.note ? '：' + u.note : ''}）`);
    }
    if (!lines.length) return '';
    return '\n\n项目共享资料库（只读参考，勿修改或提交这些文件）：\n' + lines.join('\n');
  }
}

module.exports = { ContextVault, VaultError, VAULT_DIR, MAX_UPLOADS, MAX_ARTIFACTS };

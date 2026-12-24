'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { safeInventoryPath } = require('./project-assets');
const { scrubText, blockingKinds } = require('./redaction');
const { locate } = require('./vault-files');

const MATERIAL_DIR = '资料室';
const MAX_MATERIAL_BYTES = 25 * 1024 * 1024;
const MAX_EXCERPT_CHARS = 4000;
const ALLOWED_EXT = /\.(?:pdf|md|txt|csv|json|ya?ml|toml|bib|tex|png|jpe?g|webp)$/i;
const TEXT_EXT = /\.(?:md|txt|csv|json|ya?ml|toml|bib|tex)$/i;

class MaterialError extends Error {}

function cleanNoteText(value, max = 2000) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, ' ').trim().slice(0, max);
}

function normalizeFiles(files) {
  if (!Array.isArray(files)) return [];
  const out = [];
  for (const raw of files) {
    if (typeof raw !== 'string') continue;
    const rel = raw.trim().replace(/\\/g, '/').replace(/^\[\[([^\]]+)\]\]$/, '$1');
    if (!rel || !safeInventoryPath(rel) || !ALLOWED_EXT.test(rel) || out.includes(rel)) continue;
    out.push(rel);
    if (out.length >= 8) break;
  }
  return out;
}

function sanitizeFileName(rawName) {
  const parsed = path.parse(String(rawName || '').replace(/[\x00-\x1f\\/:*?"<>|]/g, '-'));
  const ext = parsed.ext.toLowerCase();
  if (!ALLOWED_EXT.test(ext)) throw new MaterialError('暂只支持 PDF、Markdown、文本、表格、配置、BibTeX 或图片作为资料');
  let stem = parsed.name.replace(/^\.+/, '').replace(/[^\p{L}\p{N}._-]+/gu, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!stem) stem = 'material';
  if (/password|credential|secret|密钥|密码/i.test(stem)) throw new MaterialError('文件名含敏感词，请重命名后再作为研究资料导入');
  return { stem, ext };
}

function importMaterial(folder, sourcePath) {
  if (!folder || typeof folder !== 'string') throw new MaterialError('请先打开一个项目文件夹');
  if (!sourcePath || typeof sourcePath !== 'string' || !path.isAbsolute(sourcePath)) throw new MaterialError('请选择要导入的本地文件');
  const root = fs.realpathSync(folder);
  const lst = fs.lstatSync(sourcePath, { throwIfNoEntry: false });
  if (!lst || lst.isSymbolicLink() || !lst.isFile()) throw new MaterialError('只能导入普通本地文件，不支持快捷方式或文件夹');
  if (lst.size === 0) throw new MaterialError('不能导入空文件');
  if (lst.size > MAX_MATERIAL_BYTES) throw new MaterialError('单个资料文件不能超过 25 MB');

  const { stem, ext } = sanitizeFileName(path.basename(sourcePath));
  const buf = fs.readFileSync(sourcePath);
  if (ext === '.pdf' && buf.length > require('./public-document').MAX_PDF) throw new MaterialError('可读取的 PDF 最大为 8 MB，请选取相关章节');
  if (TEXT_EXT.test(ext) && blockingKinds(buf.toString('utf8')).length) throw new MaterialError('资料中含有账号密钥，请先移除后再导入');
  const digest = crypto.createHash('sha256').update(buf).digest('hex');

  const destDir = locate(root, [MATERIAL_DIR]);
  fs.mkdirSync(destDir, { recursive: true });

  // Publish the exact bytes that were checked. Readers never see a half-written note.
  const staging = path.join(destDir, '.import-' + crypto.randomUUID() + '.tmp');
  const fd = fs.openSync(staging, 'wx', 0o600);
  try {
    try { fs.writeFileSync(fd, buf); } finally { fs.closeSync(fd); }
    for (let n = 1; n <= 51; n++) {
      const suffix = n === 1 ? '' : '-' + (n === 51 ? digest.slice(0, 16) : n);
      const name = stem + suffix + ext;
      const relPath = MATERIAL_DIR + '/' + name;
      if (!safeInventoryPath(relPath)) throw new MaterialError('资料路径不安全');
      const target = locate(root, [MATERIAL_DIR, name]);
      try {
        try { fs.linkSync(staging, target); }
        catch (error) {
          if (!['EPERM', 'ENOSYS', 'EOPNOTSUPP', 'ENOTSUP'].includes(error.code)) throw error;
          fs.copyFileSync(staging, target, fs.constants.COPYFILE_EXCL);
        }
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const stat = fs.lstatSync(target);
        if (!stat.isFile() || stat.size !== buf.length || !fs.readFileSync(target).equals(buf)) continue;
      }
      return { relPath, wikiRef: '[[' + relPath + ']]', name, size: buf.length };
    }
    throw new MaterialError('资料室已有多份同名文件，请换一个资料名');
  } finally {
    fs.rmSync(staging, { force:true });
  }
}

function stageMaterials(projectFolder, files, targetFolder) {
  const list = normalizeFiles(files);
  if (!list.length || !projectFolder || !targetFolder) return '';
  const staged = [];
  for (const rel of list) {
    try {
      const parts = rel.split('/');
      const src = locate(projectFolder, parts);
      const st = fs.lstatSync(src, { throwIfNoEntry: false });
      if (!st || st.isSymbolicLink() || !st.isFile() || st.size > MAX_MATERIAL_BYTES) continue;
      if (TEXT_EXT.test(rel) && blockingKinds(fs.readFileSync(src, 'utf8')).length) continue;
      const dst = locate(targetFolder, parts);
      if (!fs.existsSync(dst)) {
        fs.mkdirSync(path.dirname(dst), { recursive: true });
        fs.copyFileSync(src, dst);
      }
      staged.push(rel);
    } catch { /* unreadable or unsafe skipped */ }
  }
  if (!staged.length) return '';
  return '\n用户补充并暂存在当前工作目录的资料文件：\n' + staged.map(p => '- ' + p).join('\n');
}

async function formatNotesPrompt(folder, notes, vault = null) {
  if (!Array.isArray(notes) || !notes.length) return '';
  const { onlyStop, goOnNote } = require('./stop-words');
  const items = notes.filter(n => n.files?.length || !onlyStop(n.note)).slice(-8);   // an old 「停下」 is not a note on the work
  const allFiles = [...new Set(items.flatMap(n => normalizeFiles(n.files)))];
  const excerpts = new Map();
  if (folder && allFiles.length) {
    const docFiles = allFiles.filter(f => /\.(?:md|txt|pdf)$/i.test(f));
    if (docFiles.length) {
      try {
        const resolved = await require('./paper-sources').resolveSources(
          { sources: docFiles.map(f => '[[' + f + ']]') },
          [folder, vault],
          null
        );
        docFiles.forEach((f, idx) => {
          const txt = resolved['S' + (idx + 1)];
          if (txt) excerpts.set(f, txt.slice(0, MAX_EXCERPT_CHARS));
        });
      } catch { /* ignore unreadable docs */ }
    }
    for (const rel of allFiles.filter(f => !excerpts.has(f) && TEXT_EXT.test(f))) {
      try {
        const full = locate(folder, rel.split('/'));
        const st = fs.statSync(full);
        if (st.isFile() && st.size <= 512 * 1024) {
          const scrubbed = scrubText(fs.readFileSync(full, 'utf8'));
          if (scrubbed?.text && !blockingKinds(scrubbed.text).length) {
            excerpts.set(rel, scrubbed.text.trim().slice(0, MAX_EXCERPT_CHARS));
          }
        }
      } catch { /* ignore */ }
    }
  }
  const lines = [];
  for (const entry of items) {
    const parts = [];
    if (entry.note) parts.push(entry.note);
    const fsList = normalizeFiles(entry.files);
    if (fsList.length) {
      parts.push('附带资料：' + fsList.map(f => '[[' + f + ']]').join('、'));
      for (const f of fsList) {
        const snippet = excerpts.get(f);
        if (snippet) parts.push(`资料 ${f} 节选：\n${snippet}`);
        else if (/\.pdf$/i.test(f)) parts.push(`资料 ${f} 的文字软件没能读出来，不要当作已经读过`);
      }
    }
    if (parts.length) lines.push('- ' + parts.join('\n  '));
  }
  return lines.length ? '\n\n用户补充的资料与说明：\n' + lines.join('\n') + goOnNote(items.map(n => n.note || '').join('\n')) : '';
}

module.exports = { MATERIAL_DIR, MaterialError, cleanNoteText, normalizeFiles, importMaterial, stageMaterials, formatNotesPrompt };

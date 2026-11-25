'use strict';
// Lazy-Attach Companion Directories (#18):
// Allows a project to register low-frequency sibling/reference folders (chosen via native folder picker only),
// each with trigger keywords (e.g. "后端, api, schema"). Normal unrelated tasks incur ZERO overhead; only when
// a task/query mentions the folder's name or keywords does it generate a read-only structure + README/interface
// digest staged into `.super-agent-refs/linked-<id>.md` (never symlinks writable folders, never modifies the companion).

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const MAX_REFS_PER_PROJECT = 6;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target']);
const MAX_TREE_FILES = 60;
const MAX_DOC_CHARS = 2400;

class LazyRefError extends Error {}

function clean(text, limit) {
  if (typeof text !== 'string') return '';
  return text.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, limit);
}

function parseKeywords(raw) {
  const parts = Array.isArray(raw) ? raw : String(raw || '').split(/[,，、;\s]+/);
  return [...new Set(parts.map(k => clean(String(k), 30).toLowerCase()).filter(k => k.length >= 2))].slice(0, 12);
}

function summarizeDirectory(folder) {
  if (!folder || !fs.existsSync(folder)) return null;
  const files = [];
  function walk(dir, depth) {
    if (files.length >= MAX_TREE_FILES || depth > 3) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (files.length >= MAX_TREE_FILES) return;
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      const rel = path.relative(folder, full).replace(/\\/g, '/');
      if (e.isDirectory()) walk(full, depth + 1);
      else files.push(rel);
    }
  }
  walk(folder, 0);

  // Pull compact overview doc (CLAUDE.md / README.md / package.json) if present and non-symlink
  const excerpts = [];
  for (const docName of ['CLAUDE.md', 'README.md', 'package.json']) {
    const full = path.join(folder, docName);
    try {
      const st = fs.lstatSync(full);
      if (!st.isFile() || st.isSymbolicLink() || st.size > 64 * 1024) continue;
      const text = fs.readFileSync(full, 'utf8').trim();
      if (text && !text.includes('\0')) {
        excerpts.push(`### ${docName}\n${text.slice(0, Math.floor(MAX_DOC_CHARS / 2))}`);
      }
    } catch { /* ignore */ }
  }
  return { files, excerpts };
}

class LazyRefStore {
  constructor(file, { now = () => Date.now() } = {}) {
    this.file = file;
    this.now = now;
    this.refs = load(file);   // { [projectFolder]: [{ id, name, folder, keywords, note, at }] }
  }

  list(projectFolder) {
    if (!projectFolder || typeof projectFolder !== 'string') return [];
    const list = this.refs[projectFolder];
    return Array.isArray(list)
      ? list.map(r => ({ ...r, exists: fs.existsSync(r.folder) }))
      : [];
  }

  add(projectFolder, { folder, keywords = [], note = '', name = '' } = {}) {
    if (!projectFolder || typeof projectFolder !== 'string') throw new LazyRefError('请先选择当前项目文件夹');
    if (typeof folder !== 'string' || !path.isAbsolute(folder) || !fs.existsSync(folder) || !fs.statSync(folder).isDirectory()) {
      throw new LazyRefError('关联目录不存在或不是文件夹');
    }
    if (path.resolve(folder) === path.resolve(projectFolder)) throw new LazyRefError('不需要把当前项目自己添加为关联目录');
    const list = Array.isArray(this.refs[projectFolder]) ? this.refs[projectFolder] : [];
    const existing = list.find(r => path.resolve(r.folder) === path.resolve(folder));
    const kw = parseKeywords(keywords);
    const label = clean(name || path.basename(folder) || folder, 40);
    if (existing) {
      existing.name = label;
      existing.keywords = kw.length ? kw : existing.keywords;
      existing.note = clean(note, 160);
      this.save();
      return existing;
    }
    if (list.length >= MAX_REFS_PER_PROJECT) throw new LazyRefError('每个项目最多关联 ' + MAX_REFS_PER_PROJECT + ' 个参考目录');
    const entry = {
      id: 'ref-' + crypto.randomBytes(5).toString('hex'),
      name: label,
      folder,
      keywords: kw,
      note: clean(note, 160),
      at: this.now(),
    };
    this.refs[projectFolder] = [entry, ...list];
    this.save();
    return entry;
  }

  remove(projectFolder, id) {
    const list = Array.isArray(this.refs[projectFolder]) ? this.refs[projectFolder] : [];
    const next = list.filter(r => r.id !== id);
    if (next.length === list.length) throw new LazyRefError('找不到这个关联目录');
    if (next.length) this.refs[projectFolder] = next;
    else delete this.refs[projectFolder];
    this.save();
    return true;
  }

  // Return ONLY companion directories triggered by keywords or name in `query` (0 overhead for unrelated tasks).
  match(projectFolder, query) {
    if (!projectFolder || typeof query !== 'string' || !query.trim()) return [];
    const q = query.toLowerCase();
    return this.list(projectFolder).filter(r => {
      if (!r.exists) return false;
      if (r.name && r.name.length >= 2 && q.includes(r.name.toLowerCase())) return true;
      return (r.keywords || []).some(k => q.includes(k));
    }).slice(0, 2);
  }

  // Stage read-only summary markdown files for matched companion directories into targetDir/.super-agent-refs/.
  stageMatched(projectFolder, query, targetDir) {
    const matched = this.match(projectFolder, query);
    if (!matched.length || !targetDir || !fs.existsSync(targetDir)) return '';
    const refDir = path.join(targetDir, '.super-agent-refs');
    fs.mkdirSync(refDir, { recursive: true, mode: 0o700 });
    const lines = [];
    for (const r of matched) {
      const sum = summarizeDirectory(r.folder);
      if (!sum) continue;
      const body = [
        `# 按需挂载的只读关联目录：${r.name}`,
        r.note ? `说明：${r.note}` : '',
        `## 文件概览（前 ${sum.files.length} 个）\n` + (sum.files.length ? sum.files.map(f => '- ' + f).join('\n') : '（空目录）'),
        ...sum.excerpts,
      ].filter(Boolean).join('\n\n').slice(0, 4500);
      const outName = 'linked-' + r.id + '.md';
      const outPath = path.join(refDir, outName);
      try { fs.unlinkSync(outPath); } catch { /* ignore if absent */ }
      fs.writeFileSync(outPath, body, { mode: 0o444 });
      lines.push(`- .super-agent-refs/${outName}（按需挂载的关联目录「${r.name}」只读结构与接口摘要${r.note ? '：' + r.note : ''}）`);
    }
    if (!lines.length) return '';
    return '\n\n按需挂载的关联参考目录（只读摘要，勿修改原目录）：\n' + lines.join('\n');
  }

  save() {
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      fs.writeFileSync(this.file + '.new', JSON.stringify(this.refs, null, 2), { mode: 0o600 });
      fs.renameSync(this.file + '.new', this.file);
    } catch { /* best-effort */ }
  }
}

function load(file) {
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || typeof raw !== 'object') return {};
    const out = {};
    for (const [proj, list] of Object.entries(raw)) {
      if (!Array.isArray(list)) continue;
      const kept = list
        .filter(r => r && typeof r.id === 'string' && typeof r.folder === 'string' && path.isAbsolute(r.folder))
        .map(r => ({
          id: r.id,
          name: clean(r.name || path.basename(r.folder), 40),
          folder: r.folder,
          keywords: parseKeywords(r.keywords || []),
          note: clean(r.note || '', 160),
          at: Number(r.at) || 0,
        }))
        .slice(0, MAX_REFS_PER_PROJECT);
      if (kept.length) out[proj] = kept;
    }
    return out;
  } catch {
    return {};
  }
}

module.exports = { LazyRefStore, LazyRefError, parseKeywords, summarizeDirectory, MAX_REFS_PER_PROJECT };

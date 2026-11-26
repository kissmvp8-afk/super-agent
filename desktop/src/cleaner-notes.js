'use strict';

// Only these three kinds of managed Markdown can be cleaned. The project directory is never opened.
const fs = require('node:fs');
const { createHash } = require('node:crypto');
const { END } = require('./obsidian');
const { locate } = require('./vault-files');
const { scrub, leftovers } = require('./share');

const digest = (value) => createHash('sha256').update(value).digest('hex');
const MAX_NOTE = 512 * 1024;
const LONG = 1000;
function block(text) {
  const marks = [...text.matchAll(/<!-- super-agent:start[^>\r\n]*-->/g)];
  const end = text.indexOf(END);
  if (
    marks.length !== 1 ||
    end < marks[0].index + marks[0][0].length ||
    text.indexOf(END, end + END.length) !== -1
  )
    return null;
  const start = marks[0].index + marks[0][0].length;
  const eol = text.slice(start).startsWith('\r\n') ? '\r\n' : '\n';
  return {
    body: text.slice(start, end).trim(),
    replace: (body) => text.slice(0, start) + eol + body.trim().replace(/\r?\n/g, eol) + eol + text.slice(end),
  };
}
function fileAt(root, parts) {
  const file = locate(root, parts);
  const st = fs.lstatSync(file, { throwIfNoEntry: false });
  if (!st?.isFile() || st.nlink !== 1 || st.size > MAX_NOTE) return null;
  const bytes = fs.readFileSync(file);
  const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
  const managed = block(text);
  return managed && { ...managed, bytes, hash: digest(bytes) };
}
function list(root, parts, kind) {
  let dir;
  try {
    dir = locate(root, parts);
  } catch {
    return [];
  }
  if (!fs.lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => (kind === 'dir' ? e.isDirectory() : e.isFile() && e.name.endsWith('.md')))
    .map((e) => e.name)
    .sort();
}
function inventory(root, project) {
  // A complete, delivered module list in the vault is positive evidence. A disconnected or incomplete list never retires a note.
  const dir = ['Super Agent', project, '需求'];
  const names = new Set();
  let verified = false;
  for (const id of list(root, dir, 'dir')) {
    const note = fileAt(root, [...dir, id, '总览.md']);
    if (!note) return null;
    const part = note.body.match(/(?:^|\n)## 模块\r?\n([\s\S]*?)\r?\n## 接手指南/);
    if (
      !part ||
      (!note.body.includes('做好了的东西已经放进项目文件夹') &&
        !note.body.includes('做好的东西已经放进项目文件夹'))
    )
      return null;
    const rows = [...part[1].matchAll(/^- \[\[([^\]\n]+)\]\][^\n]*?\x60modules\/([^\/\x60]+)\/\x60/gm)];
    if (!rows.length || rows.length !== (part[1].match(/^- /gm) || []).length) return null;
    for (const m of rows) {
      names.add(m[1]);
      names.add(m[2]);
    }
    verified = true;
  }
  return verified ? names : null;
}
function candidates(root, site) {
  const out = [];
  function add(parts, kind, project, names) {
    let note;
    try {
      note = fileAt(root, parts);
    } catch {
      return;
    }
    if (!note?.body || !safeText(note.body)) return;
    const fence = note.body.search(/^ {0,3}(?:\x60{3,}|~{3,})/m);
    const prose = (fence < 0 ? note.body : note.body.slice(0, fence)).trim();
    if (!prose || (kind === 'lesson' && !prose.startsWith('已验证的经验：'))) return;
    const suffix = fence < 0 ? '' : note.body.slice(fence);
    const rel = parts.join('/');
    out.push({ parts, rel, kind, project, prose, suffix, names, body: note.body, hash: note.hash });
  }
  for (const p of site.projects) {
    const prefix = ['Super Agent', p.name];
    if (['专家公寓', '归档', '清洁记录'].includes(p.name)) continue;
    let names;
    try {
      names = inventory(root, p.name);
    } catch {
      names = null;
    }
    for (const [kind, sub] of [
      ['lesson', '经验库'],
      ['handoff', '资料室'],
    ]) {
      for (const name of list(root, [...prefix, sub], 'file')) {
        if (kind === 'lesson' && !/^[a-f0-9]{20}\.md$/.test(name)) continue;
        add([...prefix, sub, name], kind, p.folder, names);
      }
    }
  }
  if (site.experts)
    for (const dir of list(root, ['Super Agent', '专家公寓'], 'dir')) {
      add(['Super Agent', '专家公寓', dir, '知识.md'], 'expert', null, null);
    }
  return out;
}
function safeText(text) {
  const files = { 'note.md': Buffer.from(text).toString('base64') };
  const scan = scrub({ files });
  return (
    !scan.redactions.length &&
    !leftovers(files).length &&
    !/(?:(?<![A-Za-z])[A-Za-z]:[\\/]|\/(?:Users|home|private|Volumes|mnt)\/)[^\s]+/i.test(text) &&
    !/(?:-----BEGIN [^\n]*PRIVATE KEY|(?:api[_-]?key|password|passwd|access[_-]?token|secret|密码|密钥)\s*[:=：]\s*\S+)/i.test(
      text,
    )
  );
}
const tokens = (text) =>
  text.match(
    /(?:[≤≥<>]=?\s*)?[+-]?\p{Nd}+(?:[.,]\p{Nd}+)*(?:\s*(?:[%％]|毫秒|厘米|秒|米|元|小时|分钟|MB|GB|ms|Hz))?|https?:\/\/[^\s）)\]，。]+|\[\[[^\]\n]+\]\]|\[[^\]\n]*\]\([^\n)]+\)|【[^】\n]+】/gu,
  ) || [];
function protectedFacts(original, next) {
  const actual = new Set(tokens(next));
  const expected = new Set(tokens(original));
  for (const item of expected) if (!actual.has(item)) return false;
  for (const item of actual) if (!expected.has(item)) return false;
  const clauses = original
    .split(/[\n。；;]/)
    .map((s) => s.trim().replace(/^[-*]\s+/, ''))
    .filter((s) => /必须|不得|禁止|务必|不可|严禁|出处|来源|参考文献|must\b|required\b/i.test(s));
  return clauses.every((s) => next.includes(s));
}
const staleTag = '〔已过时：所指模块已不在已交付清单中〕';
function outOfDate(line, names) {
  if (!names || line.includes(staleTag)) return false;
  const refs = [
    ...line.matchAll(/\x60?modules\/([a-zA-Z0-9_-]+)(?:\/|\x60|\s|$)|\[\[(模块\s+\d+\s+[^\]\n]+)\]\]/g),
  ].map((m) => m[1] || m[2]);
  return refs.some((ref) => !names.has(ref));
}
function draft(note, canonical) {
  let merged = 0,
    stale = 0;
  const seen = new Set(),
    lines = [];
  for (let line of note.prose.split(/\r?\n/)) {
    if (/^#/.test(line)) seen.clear();
    if (/^\s*[-*]\s+/.test(line)) {
      const key = line.trim().replace(/\s+/g, ' ');
      if (seen.has(key)) {
        merged++;
        continue;
      }
      seen.add(key);
    }
    if (outOfDate(line, note.names)) {
      line += staleTag;
      stale++;
    }
    lines.push(line);
  }
  const long = note.prose.length > LONG;
  const prefixes = new Set();
  const similar = lines.some((line) => {
    if (!/^[-*] /.test(line)) return false;
    const key = line.replace(/^[-*] (?:【[^】]+】)?/, '').slice(0, 8);
    if (key.length < 8) return false;
    if (prefixes.has(key)) return true;
    prefixes.add(key);
    return false;
  });
  if (canonical) merged++;
  if (!merged && !stale && !long && !similar) return null;
  return { baseline: lines.join('\n'), merged, stale, long, canonical, similar };
}
function valid(note, plan, body) {
  if (
    typeof body !== 'string' ||
    !body.trim() ||
    Buffer.byteLength(body) > MAX_NOTE ||
    /<!--|(?:^|\n)\s*(?:\x60{3,}|~{3,})/.test(body) ||
    !safeText(body)
  )
    return false;
  if (!protectedFacts(note.prose, body)) return false;
  if (
    plan.stale &&
    !plan.baseline
      .split('\n')
      .filter((l) => l.includes(staleTag))
      .every((l) => body.includes(l))
  )
    return false;
  if (plan.long && body.length >= note.prose.length) return false;
  if (plan.merged && !plan.stale && !plan.canonical && body.length >= note.prose.length) return false;
  if (
    note.kind === 'expert' &&
    !body
      .split(/\r?\n/)
      .filter(Boolean)
      .every((l) => /^- \S/.test(l))
  )
    return false;
  if (note.kind === 'lesson' && (!/^已验证的经验：[^\r\n]+$/.test(body) || body.includes('\n'))) return false;
  return true;
}
module.exports = { block, fileAt, list, candidates, draft, valid, digest, safeText };

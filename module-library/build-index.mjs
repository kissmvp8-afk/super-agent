#!/usr/bin/env node
// The public module library's index builder and checker (copy of this folder goes into the owner's `Yu-Gong` repository;
// see README.md). No dependencies, no network.
//
//   node build-index.mjs            check every modules/*.json and roles/*.json, and write index.json
//   node build-index.mjs --check    check only (used on every pull request); exit 1 on the first problem
//
// A module file must be exactly what the Super Agent desktop app produces (desktop/src/library.js validatePackage): format 1, an id
// that is the sha256 of its content, safe relative paths, at most 200 files and 2 MB, and nothing that still looks like a key or a
// password (desktop/src/share.js leftovers). Its file name must be its id. index.json lists each module with the sha256 of its file,
// which the app checks before using it.
//
// A role file (a user's shared requirements for planning, writing or checking; desktop/src/custom-roles.js) is
// {format: 1, id, name, summary, steps, prompt, ai: null}: steps among plan / write / review (or one extra job: act / check), the prompt at most 4000 characters,
// no fixed AI, nothing that looks like a key or a password, and an id that is the sha256 of its content. Its file name is its id.
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import submission from './submission.cjs';

const ROOT = path.dirname(fileURLToPath(import.meta.url));

const STEPS = ['plan', 'write', 'review', 'act', 'check'];
const LIMITS = { files: 200, bytes: 2 * 1024 * 1024, name: 60, summary: 300, tags: 8, tag: 20, criteria: 10, criterion: 300 };
const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/,
  /(?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth|密码)["']?\s*[:=]\s*["'](?!\[已隐藏\])[^"'\n]{4,}["']/i,
  /[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/i,
];

const canonical = value => Array.isArray(value) ? '[' + value.map(canonical).join(',') + ']'
  : value && typeof value === 'object' ? '{' + Object.keys(value).sort().map(k => JSON.stringify(k) + ':' + canonical(value[k])).join(',') + '}'
    : JSON.stringify(value);
const sha256 = data => crypto.createHash('sha256').update(data).digest('hex');

export function moduleId({ format, name, summary, tags, criteria, files }) {
  return 'm-' + sha256(canonical({ format, name, summary, tags, criteria, files })).slice(0, 16);
}

export function roleId({ name, prompt, steps, summary }) {
  return 'r-' + sha256(JSON.stringify({ ai: null, name, prompt, steps, summary })).slice(0, 16);
}

function fail(file, why) {
  throw new Error(file + ': ' + why);
}

function text(file, value, limit, what) {
  if (typeof value !== 'string' || !value.trim() || value.length > limit || /[\u0000-\u0008\u000b-\u001f]/.test(value)) fail(file, what + ' is not valid');
  return value;
}

function safe(rel) {
  if (typeof rel !== 'string' || !rel || rel.length > 1000 || rel.includes('\\') || rel.includes('\0') || rel.startsWith('/')) return false;
  return rel.split('/').every(p => p && p !== '.' && p !== '..' && !/^[A-Za-z]:/.test(p) && !/[<>:"|?*]/.test(p));
}

function check(name, raw) {
  const file = path.join('modules', name);
  if (!/^m-[0-9a-f]{16}\.json$/.test(name)) fail(file, 'the file name must be the module id');
  let pkg;
  try { pkg = JSON.parse(raw.toString('utf8')); } catch { fail(file, 'not JSON'); }
  if (!pkg || Object.keys(pkg).sort().join() !== 'criteria,files,format,id,name,submission,summary,tags' || pkg.format !== 1) fail(file, 'not a module file');
  text(file, pkg.name, LIMITS.name, 'name');
  text(file, pkg.summary, LIMITS.summary, 'summary');
  if (!Array.isArray(pkg.tags) || pkg.tags.length > LIMITS.tags) fail(file, 'tags are not valid');
  pkg.tags.forEach(t => text(file, t, LIMITS.tag, 'a tag'));
  if (!Array.isArray(pkg.criteria) || pkg.criteria.length > LIMITS.criteria) fail(file, 'criteria are not valid');
  pkg.criteria.forEach(c => text(file, c, LIMITS.criterion, 'a criterion'));
  const names = pkg.files && typeof pkg.files === 'object' && !Array.isArray(pkg.files) ? Object.keys(pkg.files) : [];
  if (!names.length || names.length > LIMITS.files) fail(file, 'it must have 1 to 200 files');
  let total = 0;
  for (const rel of names) {
    const data = pkg.files[rel];
    if (!safe(rel) || typeof data !== 'string' || !/^[A-Za-z0-9+/]*={0,2}$/.test(data) || data.length % 4) fail(file, 'unsafe file: ' + rel);
    const bytes = Buffer.from(data, 'base64');
    total += bytes.length;
    if (total > LIMITS.bytes) fail(file, 'larger than 2 MB');
    const content = bytes.toString('utf8');
    for (const re of SECRETS) if (re.test(content)) fail(file, rel + ' still contains something that looks like a key or a password');
  }
  const id = moduleId(pkg);
  if (pkg.id !== id || name !== id + '.json') fail(file, 'the id does not match the content');
  return { id, name: pkg.name, summary: pkg.summary, tags: pkg.tags, path: 'modules/' + name, sha256: sha256(raw) };
}

function checkRole(name, raw, info) {
  const file = path.join('roles', name);
  if (!/^r-[0-9a-f]{16}\.json$/.test(name)) fail(file, 'the file name must be the role id');
  if (raw.length > 64 * 1024) fail(file, 'larger than 64 KB');
  let role;
  try { role = JSON.parse(raw.toString('utf8')); } catch { fail(file, 'not JSON'); }
  if (!role || Object.keys(role).sort().join() !== 'ai,format,id,name,prompt,steps,submission,summary' || role.format !== 1) fail(file, 'not a role file');
  if (role.ai !== null) fail(file, 'a shared role must not fix an AI');
  for (const [key, limit] of [['name', 60], ['summary', 300], ['prompt', 4000]]) {
    text(file, role[key], limit, key);
    if (role[key] !== role[key].trim()) fail(file, key + ' has spaces around it');
    for (const re of SECRETS) if (re.test(role[key])) fail(file, key + ' still contains something that looks like a key or a password');
  }
  if (!Array.isArray(role.steps) || !role.steps.length || role.steps.join() !== STEPS.filter(s => role.steps.includes(s)).join()) {
    fail(file, 'steps must be some of plan, write, review, act, check, in that order');
  }
  if (role.steps.some(s => s === 'act' || s === 'check') && role.steps.length !== 1) fail(file, 'an extra job (act or check) is its only step');
  // the same id as the app (desktop/src/custom-roles.js idOf)
  const id = roleId(role);
  if (role.id !== id || name !== id + '.json') fail(file, 'the id does not match the content');
  return { id, name: role.name, summary: role.summary, ...roleSearch({ ...role, submission: info }), steps: role.steps, path: 'roles/' + name, sha256: sha256(raw) };
}

// What a planning AI needs to find a role when it reads the directory. Not part of the id (custom-roles.js idOf uses
// name/prompt/steps/summary only), so older role files gain these without changing. An expert keeps its layers and trigger
// words in its prompt (desktop/src/expert-public.js): "Super Agent 专家 v1 {...}".
const EXPERT = 'Super Agent 专家 v1 ';
const LAYERS = ['build', 'research', 'survey', 'writing', 'ops'];
function roleSearch(role) {
  let expert = {};
  if (role.prompt.startsWith(EXPERT)) {
    try { expert = JSON.parse(role.prompt.slice(EXPERT.length)) || {}; } catch { expert = {}; }
  }
  const short = (list, limit, length) => [...new Set((Array.isArray(list) ? list : [])
    .filter(t => typeof t === 'string').map(t => t.trim()).filter(t => t && t.length <= length))].slice(0, limit);
  return {
    description: clip(role.submission.problem, 300),
    tags: short(expert.triggers, LIMITS.tags, LIMITS.tag),
    templates: short(expert.templates, LAYERS.length, 20).filter(t => LAYERS.includes(t)),
  };
}

const clip = (value, limit) => [...String(value).replace(/\s+/g, ' ').trim()].slice(0, limit).join('');

// The first paragraph of a lesson's 「## 触发场景」, for a planning AI to judge when the lesson applies.
function lessonWhen(text) {
  const lines = text.split('\n');
  const start = lines.findIndex(l => /^#{1,2}\s*触发场景\s*$/.test(l));
  const paragraph = [];
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    if (!line.trim()) { if (paragraph.length) break; continue; }
    paragraph.push(line.trim().replace(/^[-*]\s+|^\d+\.\s+/, ''));
  }
  return clip(paragraph.join(' '), 200);
}

function checkLesson(name, raw) {
  const { text, submission: info } = submission.readLesson(raw.toString('utf8'));
  if (!text || raw.length > 64 * 1024) fail(name, '经验不能为空且不能超过 64 KB');
  const shape = submission.lessonIssues(text);
  if (shape.length) fail(name, shape.map(e => e.reason).join('；'));
  const id = sha256(text).slice(0, 20);
  if (name !== id + '.md') fail(name, '经验的编号和内容对不上');
  return { id, name: text.split('\n')[0].replace(/^#+\s*/, '').slice(0, 60), summary: info.problem.slice(0, 300),
    when: lessonWhen(text), tags: info.tags || [], path: 'lessons/' + name, sha256: sha256(raw) };
}

export function checkFile(file, raw) {
  if (!submission.PATH.test(file)) fail(file, '只接受 modules/m-*.json、roles/r-*.json、lessons/*.md');
  if (raw.length > 4 * 1024 * 1024) fail(file, '文件超过 4 MB');
  const [directory, name] = file.split('/');
  const type = { modules: 'module', roles: 'role', lessons: 'lesson' }[directory];
  const info = type === 'lesson' ? submission.readLesson(raw.toString('utf8')).submission : JSON.parse(raw.toString('utf8')).submission;
  submission.validate(info, type);
  const visible = type === 'lesson' ? submission.readLesson(raw.toString('utf8')).text : JSON.parse(raw.toString('utf8'));
  const strings = value => typeof value === 'string' ? [value] : value && typeof value === 'object' ? Object.values(value).flatMap(strings) : [];
  for (const value of [...strings(visible), ...Object.values(info)]) {
    for (const re of SECRETS) if (re.test(value)) fail(file, '仍含疑似密钥或密码');
  }
  const entry = { module: check, role: checkRole, lesson: checkLesson }[type](name, raw, info);
  return { ...entry, submission: info };
}

export function build(root) {
  const index = { format: 1, modules: [], roles: [], lessons: [] };
  for (const directory of ['modules', 'roles', 'lessons']) {
    for (const name of fs.readdirSync(path.join(root, directory)).filter(n => !n.startsWith('.')).sort()) {
      const file = directory + '/' + name;
      if (!fs.lstatSync(path.join(root, file)).isFile()) fail(file, '必须是普通文件，不能是目录或链接');
      index[directory].push(checkFile(file, fs.readFileSync(path.join(root, file))));
    }
  }
  return index;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const index = build(ROOT);
  if (!process.argv.includes('--check')) fs.writeFileSync(path.join(ROOT, 'index.json'), JSON.stringify(index, null, 1) + '\n');
  console.log('ok: ' + index.modules.length + ' modules, ' + index.roles.length + ' roles, ' + index.lessons.length + ' lessons');
}

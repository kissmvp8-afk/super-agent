'use strict';
// What a module's code really offers, read by the app from the files after a writing step (no AI): exported functions, classes,
// types, constants, web routes and Go/Python public names, each with its file and line. The work ledger keeps it with the step
// (work.finish `exports`), the notice board and the next steps' prompts show it, so other modules connect to what is really there
// rather than to what an AI said it built. Plain pattern matching: quick, safe on any text, and good enough for a list of names.

const fs = require('node:fs');
const path = require('node:path');

const MAX_EXPORTS = 40;
const MAX_FILES = 300;
const MAX_FILE_BYTES = 256 * 1024;
const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', '__pycache__', 'dist', 'build', 'coverage']);
const JS = new Set(['.js', '.mjs', '.cjs', '.ts', '.tsx', '.jsx', '.mts', '.cts']);
const ROUTE = /\b(?:app|router|server|api)\.(get|post|put|patch|delete)\(\s*['"`](\/[^'"`\s]{0,200})['"`]/g;

const clean = text => String(text).replace(/\s+/g, ' ').trim().slice(0, 240);

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

function jsExports(text, ext) {
  const out = [];
  const add = (kind, name, signature, index) => out.push({ kind, name, signature: clean(signature), line: lineOf(text, index) });
  const ui = ext === '.jsx' || ext === '.tsx';
  let m;
  const fn = /^export\s+(?:default\s+)?(?:async\s+)?function\s*\*?\s*([A-Za-z_$][\w$]*)\s*(\([^)]{0,200}\))/gm;
  while ((m = fn.exec(text))) add(ui && /^[A-Z]/.test(m[1]) ? 'component' : 'function', m[1], m[1] + m[2], m.index);
  const cls = /^export\s+(?:default\s+)?(?:abstract\s+)?class\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = cls.exec(text))) add('class', m[1], 'class ' + m[1], m.index);
  const kinds = { interface: 'interface', type: 'type', enum: 'enum' };
  const typ = /^export\s+(?:declare\s+)?(interface|type|enum)\s+([A-Za-z_$][\w$]*)/gm;
  while ((m = typ.exec(text))) add(kinds[m[1]], m[2], m[1] + ' ' + m[2], m.index);
  const variable = /^export\s+(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]{1,80})?=\s*(async\s*)?(\([^)]{0,200}\)|[A-Za-z_$][\w$]*)?\s*(=>)?/gm;
  while ((m = variable.exec(text))) {
    const arrow = Boolean(m[4]);
    const kind = arrow ? (ui && /^[A-Z]/.test(m[1]) ? 'component' : 'function') : 'const';
    add(kind, m[1], arrow ? m[1] + (m[3] && m[3].startsWith('(') ? m[3] : '(' + (m[3] || '') + ')') : m[1], m.index);
  }
  // CommonJS: module.exports = { a, b } / module.exports.a = / exports.a =
  const local = name => {
    const def = new RegExp('(?:^|\\n)\\s*(?:async\\s+)?function\\s*\\*?\\s*' + name + '\\s*(\\([^)]{0,200}\\))').exec(text)
      || new RegExp('(?:^|\\n)\\s*(?:const|let|var)\\s+' + name + '\\s*=\\s*(?:async\\s*)?(\\([^)]{0,200}\\))\\s*=>').exec(text);
    if (def) return { kind: 'function', signature: name + def[1] };
    if (new RegExp('(?:^|\\n)\\s*class\\s+' + name + '\\b').test(text)) return { kind: 'class', signature: 'class ' + name };
    return { kind: 'variable', signature: name };
  };
  const obj = /module\.exports\s*=\s*\{([^}]{0,2000})\}/g;
  while ((m = obj.exec(text))) {
    for (const piece of m[1].split(',')) {
      const name = (/^\s*([A-Za-z_$][\w$]*)/.exec(piece) || [])[1];
      if (name) { const d = local(name); add(d.kind, name, d.signature, m.index); }
    }
  }
  const single = /^(?:module\.)?exports\.([A-Za-z_$][\w$]*)\s*=/gm;
  while ((m = single.exec(text))) { const d = local(m[1]); add(d.kind, m[1], d.signature, m.index); }
  while ((m = ROUTE.exec(text))) add('route', m[1].toUpperCase() + ' ' + m[2], m[1].toUpperCase() + ' ' + m[2], m.index);
  ROUTE.lastIndex = 0;
  return out;
}

function pyExports(text) {
  const out = [];
  let m;
  const route = /^@\w+\.(get|post|put|patch|delete|route)\(\s*['"](\/[^'"\s]{0,200})['"]/gm;
  while ((m = route.exec(text))) {
    const verb = m[1] === 'route' ? 'ANY' : m[1].toUpperCase();
    out.push({ kind: 'route', name: verb + ' ' + m[2], signature: verb + ' ' + m[2], line: lineOf(text, m.index) });
  }
  const def = /^(?:async\s+)?def\s+([A-Za-z]\w*)\s*(\([^)]{0,200}\))/gm;
  while ((m = def.exec(text))) out.push({ kind: 'function', name: m[1], signature: clean(m[1] + m[2]), line: lineOf(text, m.index) });
  const cls = /^class\s+([A-Za-z]\w*)/gm;
  while ((m = cls.exec(text))) out.push({ kind: 'class', name: m[1], signature: 'class ' + m[1], line: lineOf(text, m.index) });
  return out;
}

function goExports(text) {
  const out = [];
  let m;
  const fn = /^func\s+(\([^)]{0,80}\)\s*)?([A-Z]\w*)\s*(\([^)]{0,200}\))/gm;
  while ((m = fn.exec(text))) out.push({ kind: m[1] ? 'method' : 'function', name: m[2], signature: clean((m[1] || '') + m[2] + m[3]),
    line: lineOf(text, m.index) });
  const typ = /^type\s+([A-Z]\w*)\s+(struct|interface)\b/gm;
  while ((m = typ.exec(text))) out.push({ kind: m[2], name: m[1], signature: 'type ' + m[1] + ' ' + m[2], line: lineOf(text, m.index) });
  return out;
}

function exportsOf(text, ext) {
  if (JS.has(ext)) return jsExports(text, ext);
  if (ext === '.py') return pyExports(text);
  if (ext === '.go') return goExports(text);
  return [];
}

function walk(root, rel, files) {
  let entries;
  try { entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true }); } catch { return; }
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (files.length >= MAX_FILES) return;
    if (entry.name.startsWith('.') || SKIP.has(entry.name)) continue;
    const child = rel ? rel + '/' + entry.name : entry.name;
    if (entry.isDirectory()) walk(root, child, files);
    else if (entry.isFile()) files.push(child);
  }
}

const isTest = rel => /(^|\/)(tests?|__tests__)\//.test(rel) || /\.(test|spec)\.[a-z]+$/.test(rel) || /(^|\/)test_[^/]+\.py$/.test(rel);

// What the code in `cwd` offers: the files of modules/<folder>/ for a module with a folder, else the files the step changed.
// Test files are left out. At most MAX_EXPORTS entries [{kind, name, signature, file, line}], the shape work.finish checks.
function scanExports(cwd, { folder = null, files = [] } = {}) {
  const list = [];
  if (folder) walk(cwd, 'modules/' + folder, list);
  else for (const f of files.slice(0, MAX_FILES)) list.push(f);
  const out = [];
  const seen = new Set();
  for (const rel of list) {
    if (out.length >= MAX_EXPORTS) break;
    if (isTest(rel) || rel.split('/').some(p => p === '..' || p === '' || p === '.')) continue;
    const ext = path.extname(rel).toLowerCase();
    if (!JS.has(ext) && ext !== '.py' && ext !== '.go') continue;
    let text;
    try {
      const full = path.join(cwd, ...rel.split('/'));
      const stat = fs.lstatSync(full);
      if (!stat.isFile() || stat.size > MAX_FILE_BYTES) continue;
      text = fs.readFileSync(full, 'utf8');
    } catch { continue; }
    for (const e of exportsOf(text, ext).sort((a, b) => a.line - b.line)) {
      const key = rel + '\0' + e.kind + '\0' + e.name;
      if (seen.has(key) || !e.name || e.name.length > 120 || /[\x00-\x1f]/.test(e.name + e.signature)) continue;
      seen.add(key);
      out.push({ kind: e.kind, name: e.name, signature: e.signature, file: rel, line: Math.min(Math.max(1, e.line), 1000000) });
      if (out.length >= MAX_EXPORTS) break;
    }
  }
  return out;
}

module.exports = { scanExports, exportsOf, MAX_EXPORTS };

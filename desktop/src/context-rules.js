'use strict';
// Three-layer context separation (#12), path-scoped conditional rules (#14), and whitelisted hard gates (#15).
// Strictly separates:
//   Layer 1: Repository facts (CLAUDE.md / AGENTS.md inside the repo, read-only)
//   Layer 2: Path-scoped rules (.claude/rules/*.md & .super-agent/rules/*.md with YAML `paths:` globs, loaded only when matched)
//   Layer 3: Project standing brief / bounded memory / verified gotchas (passed in by caller, never mixed with repo files)
// All file reads refuse symlinks and path escapes, and enforce strict byte limits.

const fs = require('node:fs');
const path = require('node:path');

const MAX_REPO_FACTS_BYTES = 6 * 1024;
const MAX_RULE_FILE_BYTES = 16 * 1024;
const MAX_RULE_FILES = 24;
const MAX_MATCHED_RULES_BYTES = 6 * 1024;
const MAX_GATES_BYTES = 16 * 1024;
const MAX_FORBID_PATTERNS = 20;
const MAX_REQUIRE_FILES = 20;
const MAX_NPM_GATES = 5;
const SCRIPT_NAME = /^[A-Za-z0-9:_-]{1,40}$/;

function safeReadText(root, relParts, maxBytes) {
  let cur = root;
  for (const part of relParts) {
    if (!part || part === '.' || part === '..' || part.includes('/') || part.includes('\\')) return null;
    cur = path.join(cur, part);
    try {
      if (fs.lstatSync(cur).isSymbolicLink()) return null;
    } catch {
      return null;
    }
  }
  try {
    const st = fs.lstatSync(cur);
    if (!st.isFile() || st.size === 0 || st.size > maxBytes * 4) return null;
    const buf = fs.readFileSync(cur);
    if (buf.includes(0)) return null;
    return buf.subarray(0, maxBytes).toString('utf8').replace(/\r\n?/g, '\n').trim();
  } catch {
    return null;
  }
}

// Layer 1: Repository facts (CLAUDE.md or AGENTS.md at project root).
function readRepoFacts(folder) {
  if (!folder || typeof folder !== 'string') return null;
  for (const name of ['CLAUDE.md', 'AGENTS.md']) {
    const text = safeReadText(folder, [name], MAX_REPO_FACTS_BYTES);
    if (text) return { source: name, text };
  }
  return null;
}

// Parse lightweight YAML frontmatter for `paths:` (list or single string).
function parseFrontmatter(raw) {
  const text = String(raw || '').replace(/\r\n?/g, '\n');
  if (!text.startsWith('---\n')) return { paths: [], body: text.trim() };
  const end = text.indexOf('\n---\n', 4);
  const endAlt = end >= 0 ? end : (text.endsWith('\n---') ? text.length - 4 : -1);
  if (endAlt < 0) return { paths: [], body: text.trim() };
  const fm = text.slice(4, endAlt);
  const body = text.slice(endAlt + 4).replace(/^\n+/, '').trim();
  const paths = [];
  let inPaths = false;
  for (const rawLine of fm.split('\n')) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const inline = /^paths\s*:\s*(.*)$/.exec(line);
    if (inline) {
      inPaths = true;
      const rest = inline[1].trim();
      if (rest.startsWith('[') && rest.endsWith(']')) {
        for (const item of rest.slice(1, -1).split(',')) {
          const clean = item.trim().replace(/^['"]|['"]$/g, '');
          if (clean) paths.push(clean);
        }
        inPaths = false;
      } else if (rest) {
        paths.push(rest.replace(/^['"]|['"]$/g, ''));
        inPaths = false;
      }
      continue;
    }
    if (inPaths) {
      const bullet = /^-\s*(.+)$/.exec(line);
      if (bullet) {
        const clean = bullet[1].trim().replace(/^['"]|['"]$/g, '');
        if (clean) paths.push(clean);
      } else if (/^[A-Za-z0-9_-]+\s*:/.test(line)) {
        inPaths = false;
      }
    }
  }
  return { paths: paths.slice(0, 20), body };
}

// Minimal, ReDoS-safe glob matcher supporting `*`, `**`, and `?` over POSIX relative paths.
function globMatch(pattern, target) {
  const pat = String(pattern || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  const str = String(target || '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!pat || !str || pat.length > 160) return false;
  let rx = '^';
  for (let i = 0; i < pat.length; i++) {
    const ch = pat[i];
    if (ch === '*') {
      if (pat[i + 1] === '*') {
        if (pat[i + 2] === '/') { rx += '(?:.*/)?'; i += 2; }
        else { rx += '.*'; i += 1; }
      } else {
        rx += '[^/]*';
      }
    } else if (ch === '?') {
      rx += '[^/]';
    } else {
      rx += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
    }
  }
  rx += '$';
  try { return new RegExp(rx).test(str); } catch { return false; }
}

// Layer 2: Discover path-scoped rules in `.claude/rules/*.md` and `.super-agent/rules/*.md`.
function readPathRules(folder) {
  if (!folder || typeof folder !== 'string') return [];
  const rules = [];
  for (const dirParts of [['.claude', 'rules'], ['.super-agent', 'rules']]) {
    let cur = folder;
    let ok = true;
    for (const p of dirParts) {
      cur = path.join(cur, p);
      try {
        const st = fs.lstatSync(cur);
        if (st.isSymbolicLink() || !st.isDirectory()) { ok = false; break; }
      } catch { ok = false; break; }
    }
    if (!ok) continue;
    let names = [];
    try { names = fs.readdirSync(cur).filter(n => /\.md$/i.test(n)).sort(); } catch { continue; }
    for (const name of names) {
      if (rules.length >= MAX_RULE_FILES) break;
      const raw = safeReadText(folder, [...dirParts, name], MAX_RULE_FILE_BYTES);
      if (!raw) continue;
      const parsed = parseFrontmatter(raw);
      if (!parsed.body) continue;
      rules.push({
        source: [...dirParts, name].join('/'),
        name: name.replace(/\.md$/i, ''),
        paths: parsed.paths,
        body: parsed.body,
      });
    }
  }
  return rules;
}

// Match only rules applicable to targetPaths (folder prefix or explicit file paths).
// Rules with empty `paths` apply globally; rules with `paths` only load if at least one target matches.
function matchPathRules(rules, targetPaths = []) {
  const targets = (Array.isArray(targetPaths) ? targetPaths : [])
    .filter(t => typeof t === 'string' && t.trim())
    .map(t => t.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, ''));

  const matched = [];
  let bytes = 0;
  for (const r of rules || []) {
    const isGlobal = !r.paths || r.paths.length === 0;
    const hit = isGlobal || targets.some(t => r.paths.some(p => {
      if (globMatch(p, t)) return true;
      // If target is a module directory (e.g. "modules/auth"), also check synthetic file inside it.
      if (!t.includes('.') && globMatch(p, t.replace(/\/$/, '') + '/index.js')) return true;
      return false;
    }));
    if (!hit) continue;
    const size = Buffer.byteLength(r.body, 'utf8');
    if (bytes + size > MAX_MATCHED_RULES_BYTES && matched.length > 0) break;
    matched.push(r);
    bytes += size;
  }
  return matched;
}

// Build cleanly separated 3-layer context block for worker prompts.
function composeLayeredContext({ repoFacts = null, matchedRules = [], projectBrief = '', gotchas = [] } = {}) {
  const sections = [];
  if (repoFacts && repoFacts.text) {
    sections.push(`【层 1 · 仓库代码事实（来自 ${repoFacts.source}，随代码库走）】\n` + repoFacts.text.slice(0, 3500));
  }
  if (Array.isArray(matchedRules) && matchedRules.length) {
    const body = matchedRules.map(r => `### 规则：${r.name}（${r.source}）\n${r.body}`).join('\n\n').slice(0, MAX_MATCHED_RULES_BYTES);
    sections.push('【层 2 · 当前目录按需加载规则（仅匹配本次改动路径）】\n' + body);
  }
  if (projectBrief && projectBrief.trim()) {
    sections.push('【层 3 · 本项目简报与决策记忆】\n' + projectBrief.trim());
  }
  if (Array.isArray(gotchas) && gotchas.length) {
    sections.push('【本项目已验证避坑经验（写代码时请避开）】\n' + gotchas.map(g => '- ' + g).join('\n'));
  }
  return sections.length ? '\n\n' + sections.join('\n\n') : '';
}

// Hard gates from `.super-agent/gates.json` (whitelisted declarations only, never arbitrary shell strings).
function readProjectGates(folder) {
  const empty = { forbidPatterns: [], requireFiles: [], npmScripts: [] };
  if (!folder || typeof folder !== 'string') return empty;
  const raw = safeReadText(folder, ['.super-agent', 'gates.json'], MAX_GATES_BYTES);
  if (!raw) return empty;
  let parsed;
  try { parsed = JSON.parse(raw); } catch { return empty; }
  if (!parsed || typeof parsed !== 'object') return empty;

  const sev = v => (v === 'warn' ? 'warn' : 'block');
  const forbidPatterns = (Array.isArray(parsed.forbid_patterns) ? parsed.forbid_patterns : [])
    .filter(x => x && typeof x.pattern === 'string' && x.pattern.length >= 2 && x.pattern.length <= 120)
    .slice(0, MAX_FORBID_PATTERNS)
    .map(x => {
      try { new RegExp(x.pattern); } catch { return null; }
      return {
        pattern: x.pattern,
        message: typeof x.message === 'string' && x.message.trim() ? x.message.trim().slice(0, 160) : '命中禁止模式：' + x.pattern,
        glob: typeof x.glob === 'string' && x.glob.trim() ? x.glob.trim().slice(0, 120) : null,
        severity: sev(x.severity),
      };
    })
    .filter(Boolean);

  const requireFiles = (Array.isArray(parsed.require_files) ? parsed.require_files : [])
    .filter(x => x && typeof x.path === 'string' && x.path.trim() && !x.path.includes('..'))
    .slice(0, MAX_REQUIRE_FILES)
    .map(x => ({
      path: x.path.replace(/\\/g, '/').replace(/^\/+/, '').slice(0, 180),
      message: typeof x.message === 'string' && x.message.trim() ? x.message.trim().slice(0, 160) : '缺少必需文件：' + x.path,
      severity: sev(x.severity),
    }));

  const npmScripts = (Array.isArray(parsed.npm_scripts) ? parsed.npm_scripts : [])
    .filter(x => x && typeof x.script === 'string' && SCRIPT_NAME.test(x.script))
    .slice(0, MAX_NPM_GATES)
    .map(x => ({
      script: x.script,
      label: typeof x.label === 'string' && x.label.trim() ? x.label.trim().slice(0, 40) : 'npm run ' + x.script,
      severity: sev(x.severity),
    }));

  return { forbidPatterns, requireFiles, npmScripts };
}

module.exports = {
  readRepoFacts,
  parseFrontmatter,
  globMatch,
  readPathRules,
  matchPathRules,
  composeLayeredContext,
  readProjectGates,
  MAX_REPO_FACTS_BYTES,
  MAX_MATCHED_RULES_BYTES,
};

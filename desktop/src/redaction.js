'use strict';
// Local privacy rules shared by notes, reviews and packages before publication.
const DROP = [/^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|keystore|jks|crt|cer)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /\.(sqlite3?|db)$/i,
  /^\.(npmrc|pypirc|netrc|git-credentials)$/i, /credential/i, /secret/i];
const RULES = [
  { kind: '云平台令牌', re: /\b(?:rpa_[\w-]{12,}|(?:runpod|vast(?:ai)?|autodl)[_-]?(?:api[_-]?key|token)["']?\s*[:=]\s*["']?[A-Za-z0-9._-]{8,})/gi,
    with: () => '[已隐藏的密钥]', blocking: true },
  { kind: '私钥', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
    might: s => s.includes('PRIVATE KEY-----'), with: () => '[已隐藏的私钥]', blocking: true },
  { kind: '密钥', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g,
    might: s => s.includes('sk-') || s.includes('ghp_') || s.includes('github_pat_') || s.includes('xox') || s.includes('AKIA') || s.includes('AIza'),
    with: () => '[已隐藏的密钥]', blocking: true },
  { kind: '密码或口令', re: /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth|密码)["']?\s*[:=]\s*["'])([^"'\n]{4,})(["'])/gi,
    might: s => (s.includes(':') || s.includes('=')) && (s.includes('"') || s.includes("'")),
    with: (m, a, b, c) => (b === '[已隐藏]' ? m : a + '[已隐藏]' + c), blocking: true, present: m => !m.includes('[已隐藏]') },
  { kind: '网址里的账号密码', re: /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi,
    might: s => s.includes('://') && s.includes('@'), with: (m, a) => a, blocking: true },
  { kind: '邮箱', re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
    might: s => s.includes('@'), with: () => 'user@example.com' },
  { kind: '身份证号', re: /(?<!\d)\d{17}[\dXx](?!\d)/g,
    might: s => s.length >= 18, with: () => '[已隐藏]' },
  { kind: '手机号', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g,
    might: s => s.length >= 11, with: m => (m === '13800000000' ? m : '13800000000'), present: m => m !== '13800000000' },
  { kind: 'IP 地址', re: /(?<![\d.])(?!127\.|0\.0\.0\.0|192\.0\.2\.1(?![\d]))(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g,
    might: s => s.includes('.'), with: () => '192.0.2.1' },
];
const LOCATIONS_RE = /(?<=["'「“‘])(?:file:\/\/\/?|[a-z]:[\\/]|~[\\/]|\/)[^"'」”’\n]*(?=["'」”’])|https?:\/\/[^\s，。；、（）「」『』《》【】"'<>\x60]+|(?:file:\/\/\/?|[a-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/]|(?<![\w/])\/(?=[\w.~-]+[\\/]|[^\s/\\，。；、]+[\\/][^\s，。；、]*\.[a-z\d]{1,12}(?![a-z\d]))|(?<=^|[\s"'(（:：=「【])\/(?=[^\s/\\，。；、]+[\\/]))(?:[^\s，。；、"'<>()\x60]|[ \t](?=[^\s，。；、"'<>()\x60]*[\\/]))*|(?<![\w.\\/-])(?:Users|home|Desktop|Documents|Downloads|OneDrive|桌面|文档|下载)[\\/][^\s，。；、"'<>()\x60]+/gi;
const INLINE_SECRET_RE = /(?:token|password|passwd|api[_-]?key|secret|密码)\s*[:=]\s*[^\s，。；]+/gi;
const LINEBREAK_RE = /[\r\n]+/g;
const HTML_COMMENT_RE = /<!--|-->/g;
const HTTP_PREFIX_RE = /^https?:/i;
const LOCAL_HOST_RE = /^(?:\d+\.|\[)|\.(?:local|localhost|internal)$/i;

function count(re, value, present, might) {
  if (might && !might(value)) return 0;
  let n = 0;
  re.lastIndex = 0;
  let match;
  while ((match = re.exec(value)) !== null) {
    if (!present || present(match[0])) n++;
  }
  return n;
}

function privateFile(rel) {
  return rel.split('/').some(part => ['.ssh', '.aws', '.git'].includes(part) || DROP.some(re => re.test(part)));
}

// The single-text form is used by notes and reports. Package scans add file names to its findings.
function scrubText(input) {
  let text = typeof input === 'string' ? input : Buffer.from(input).toString('utf8');
  if (!text.isWellFormed() || text.includes('\0') || text.includes('\ufffd')) return null;
  const redactions = [];
  for (const rule of RULES) {
    if (rule.might && !rule.might(text)) continue;
    let n = 0;
    const replaced = text.replace(rule.re, (...args) => {
      if (!rule.present || rule.present(args[0])) n++;
      return rule.with(...args);
    });
    if (n) {
      text = replaced;
      redactions.push({ kind: rule.kind, count: n });
    }
  }
  return { text, redactions };
}

function blockingKinds(text) {
  const kinds = [];
  for (const rule of RULES) {
    if (rule.blocking && count(rule.re, text, rule.present, rule.might)) kinds.push(rule.kind);
  }
  return kinds;
}

function scrub(pkg) {
  const files = {};
  const dropped = [];
  const redactions = [];
  for (const [file, data] of Object.entries(pkg.files)) {
    if (DROP.some(re => re.test(file.split('/').pop()))) {
      dropped.push({ file, why: '可能含有密钥或私人数据的文件' });
      continue;
    }
    const result = scrubText(Buffer.from(data, 'base64'));
    if (!result) {
      dropped.push({ file, why: '不是文字文件，没法检查' });
      continue;
    }
    files[file] = Buffer.from(result.text).toString('base64');
    for (const finding of result.redactions) redactions.push({ file, ...finding });
  }
  return { files, dropped, redactions };
}

function leftovers(files) {
  return Object.entries(files).flatMap(([file, data]) =>
    blockingKinds(Buffer.from(data, 'base64').toString('utf8')).map(kind => ({ file, kind })));
}

// Experience cards share only the reviewed lesson, without project names, vault paths or personal notes. A bare slash is a path
// when another separator follows an ASCII folder name (/Users/x), when a file with an extension ends it (/实验记录/曲线.csv), or when it
// starts after a space or quote (" /实验记录/日志"): 米/秒, km/h, 1 米/秒下 and 速度/角速度/加速度 are words, kept as said. A path ends at
// a space unless the next word goes on with a separator ("/Users/me/My Project/a"), so the sentence after it stays; a quoted
// path is hidden up to its closing quote, spaces and all. A bare relative path (hyperparams/ppo.yml in a public repository) names no
// machine and stays as written (2026-12-11 实测), unless it starts at a home folder (Users/me/…, Desktop/…, 桌面/…): that one
// still says whose computer it came from.
function lessonText(value, limit = 600) {
  const text = String(value || '').replace(LOCATIONS_RE, location => {
    if (!HTTP_PREFIX_RE.test(location)) return '[本地路径]';
    try {
      const url = new URL(location);
      if (!url.hostname.includes('.') || LOCAL_HOST_RE.test(url.hostname)) return '[本地链接]';
      // an OpenReview paper is named by its id alone: without it the address opens nothing
      const paper = url.hostname === 'openreview.net' && /^\/(?:forum|pdf)$/.test(url.pathname) && url.searchParams.get('id')?.match(/^[A-Za-z0-9_-]{4,64}/)?.[0];
      return url.origin + url.pathname + (paper ? '?id=' + paper : '');
    } catch { return '[链接]'; }
  })
    .replace(INLINE_SECRET_RE, '[已隐藏]')
    .replace(LINEBREAK_RE, ' ').replace(HTML_COMMENT_RE, '').trim().slice(0, limit);
  return scrubText(text)?.text || '';
}

// Archive rules also run in the exported offline verifier. Keep the patterns line-local.
function archiveRules() {
  return [
    { kind: '远程主机', re: /(\bssh(?:[ \t]+-(?:[piloFJ][ \t]*[^\s"'|;&]+|(?![piloFJ])[A-Za-z]+))*[ \t]+)(?:[\w.-]+@)?(?!-)[\w.-]+(?::\d+)?/gi, replacement: '$1[REMOTE_HOST]' },
    { kind: '远程主机', re: /\b(?:[\w.-]+@)?(?:[a-z0-9-]+\.)+(?:local|internal|lan|corp|autodl\.com|seetacloud\.com|runpod\.(?:io|net)|vast\.ai)\b(?::\d+)?/gi, replacement: '[REMOTE_HOST]' },
    { kind: '环境变量凭据', re: /\b((?:[A-Z][A-Z0-9_]{0,40})?(?:TOKEN|SECRET|API_?KEY|ACCESS_?KEY|PASS(?:WD|WORD)?|PWD|CREDENTIALS?|AUTH))([ \t]*=[ \t]*)(?!\[REDACTED\](?=$|[\s"'\x60;|&,}]|\\[nrt"\\]))[^\s"'\x60;|&,}]{4,}/g, replacement: '$1$2[REDACTED]' },
    { kind: '授权头', re: /\b(Bearer|Basic)[ \t]+[A-Za-z0-9._~+/=-]{12,}/gi, replacement: '$1 [REDACTED]' },
    { kind: '本地路径', re: /(?<=["'])(?:file:\/\/|\/(?:Users|home|root|private|mnt|Volumes|tmp|var|workspace|scratch|data|opt|srv|media)\/|[A-Za-z]:[\\/])[^"'\r\n]*(?=["'])/gi, replacement: '[LOCAL_PATH]' },
    { kind: '本地路径', re: /(?:\bfile:\/\/|(?<![\w/])\/(?:Users|home|root|private|mnt|Volumes|tmp|var|workspace|scratch|data|opt|srv|media)\/)(?:\\[ \t]|[^\s"'\x60<>|;,)\\])*/g, replacement: '[LOCAL_PATH]' },
    { kind: '本地路径', re: /(?<![\\\w])[A-Za-z]:[\\/][^\s"'\x60<>|;,)]*/g, replacement: '[LOCAL_PATH]' },
  ];
}

function scrubArchiveText(input, { extraSensitive = [], anonymous = false } = {}) {
  const initial = scrubText(input);
  if (!initial) return null;
  const counts = new Map();
  const add = (kind, n) => counts.set(kind, (counts.get(kind) || 0) + n);
  const original = input.toString();
  let text = original;
  // Preserve diff prefixes and line counts when a PEM block spans several patch lines.
  text = text.replace(RULES.find(rule => rule.kind === '私钥').re, block => {
    add('私钥', 1);
    return block.split(/(\r\n|\n|\r)/).map((line, i) => i % 2 || !line ? line :
      (i ? line.match(/^[ +\-]?[ \t]*/)[0] : '') + '[已隐藏的私钥]').join('');
  });
  if (anonymous) {
    // Remove Git metadata before a name or an abbreviated revision can change its syntax.
    // A header inside a hunk still occupies one source line.
    text = text.replace(/^(?:From|Author|Committer|Signed-off-by|Co-authored-by):[^\r\n]*(?:\r?\n|$)/gim, '')
      .replace(/^([ +\-][ \t]*)(?:From|Author|Committer|Signed-off-by|Co-authored-by):[^\r\n]*/gim, '$1[REDACTED_IDENTITY]')
      .replace(/^index [a-f0-9]+\.\.[a-f0-9]+/gim, 'index 0000000..0000000')
      .replace(/(\b(?:commit|revision)[ /:=]+)[a-f0-9]{7,64}\b/gi, '$1[REDACTED_REVISION]')
      .replace(/\b[a-f0-9]{40}\b/gi, '[REDACTED_REVISION]');
  }
  const rules = archiveRules();
  // A path with spaces, or an SSH destination resembling an email, must be recognized in full.
  const terms = [...new Set(extraSensitive.filter(s => typeof s === 'string' && s.trim().length >= 2))];
  const isPath = term => /^(?:[a-z]:[\\/]|[\\/])/i.test(term);
  function replaceTerms(list, kind, replacement) {
    if (!list.length) return;
    const literals = list.sort((a, b) => b.length - a.length).map(s => s.replace(/[.*+?^$(){}|[\]\\]/g, '\\$&'));
    const markers = /(\[(?:LOCAL_PATH|REMOTE_HOST|REDACTED(?:_IDENTITY|_REVISION)?|已隐藏(?:的私钥|的密钥)?)\])/;
    text = text.replace(new RegExp(markers.source + '|' + literals.join('|'), 'gi'), (match, marker) => {
      if (marker) return match;
      add(kind, 1);
      return replacement;
    });
  }
  replaceTerms(terms.filter(isPath), '本地路径', '[LOCAL_PATH]');
  for (const { kind, re, replacement } of rules) {
    const n = count(re, text);
    if (n) { text = text.replace(re, replacement); add(kind, n); }
  }
  const clean = text === original ? initial : scrubText(text);
  text = clean.text;
  for (const { kind, count: n } of clean.redactions) add(kind, n);
  // Mask identities last: a name can itself be "Bearer" or part of an environment variable name.
  replaceTerms(terms.filter(term => !isPath(term)), '身份信息', '[REDACTED_IDENTITY]');
  return { text, redactions: [...counts].map(([kind, count]) => ({ kind, count })) };
}

function archiveKinds(text) {
  const kinds = blockingKinds(text);
  if (/-----BEGIN [A-Z ]*PRIVATE KEY-----/.test(text)) kinds.push('私钥');
  for (const { kind, re } of archiveRules()) if (re.test(text)) kinds.push(kind);
  return [...new Set(kinds)];
}

function fileKinds(name, text) {
  // JSON escaping may conceal a location in a string, and it can also fake one: in serialized Python source, a line that
  // ends in "as f" plus a colon is followed by the two characters of an escaped newline, which the drive-letter rule
  // mistakes for a Windows drive. Valid JSON holds all its text in keys and string values, so those decoded strings are
  // checked instead of the serialized text; anything that does not parse is checked as plain text.
  // (This source is embedded in the offline verifier and scanned by these rules, so it spells no such sequence itself.)
  if (name.endsWith('.json')) {
    const kinds = new Set();
    const seen = new Set();
    function inspect(s) {
      if (seen.has(s)) return;
      seen.add(s);
      for (const kind of archiveKinds(s)) kinds.add(kind);
    }
    try {
      JSON.parse(text, (key, v) => { inspect(key); if (typeof v === 'string') inspect(v); return v; });
      return [...kinds];
    } catch (error) { if (!(error instanceof SyntaxError)) throw error; }
  }
  return archiveKinds(text);
}

function assertArchiveClean(filesMap) {
  const findings = [];
  for (const [name, content] of filesMap) {
    const text = content.toString();
    const kinds = [...fileKinds(name, text), ...archiveKinds(name)];
    if (privateFile(name.replace(/\\/g, '/'))) kinds.push('私密文件名');
    if (!text.isWellFormed() || /[\0\ufffd]/.test(text)) kinds.push('非 UTF-8 文本');
    // Only generated archive member names are safe to echo in diagnostics.
    const label = /^(?:rooms\/room-\d+\/)?[\w-]+\.(?:json|md|mjs|patch)$/.test(name) && !privateFile(name) && !archiveKinds(name).length ? name : '归档成员';
    for (const kind of kinds) findings.push(label + '（' + kind + '）');
  }
  if (findings.length) throw Error('可复现归档包未通过安全脱敏门禁：' + findings.join('；'));
}

// Embed the same blocking policy without an installed copy of this module.
function archiveScannerSource() {
  const rules = RULES.filter(r => r.blocking).map(r =>
    '{kind:' + JSON.stringify(r.kind) + ',blocking:true,re:' + r.re + (r.present ? ',present:' + r.present : '') + '}');
  return ['const RULES = [' + rules.join(',\n') + '];', count, blockingKinds, archiveRules, archiveKinds, fileKinds].join('\n');
}

module.exports = { privateFile, scrubText, blockingKinds, scrub, leftovers, lessonText, scrubArchiveText, assertArchiveClean, archiveScannerSource };

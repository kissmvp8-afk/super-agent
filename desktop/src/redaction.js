'use strict';
// Local privacy rules shared by notes, reviews and packages before publication.
const DROP = [/^\.env(\..*)?$/i, /\.(pem|key|p12|pfx|keystore|jks|crt|cer)$/i, /^id_(rsa|dsa|ecdsa|ed25519)/i, /\.(sqlite3?|db)$/i,
  /^\.(npmrc|pypirc|netrc|git-credentials)$/i, /credential/i, /secret/i];
const RULES = [
  { kind: '私钥', re: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, with: () => '[已隐藏的私钥]', blocking: true },
  { kind: '密钥', re: /\b(?:sk-[A-Za-z0-9_-]{16,}|ghp_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|xox[abprs]-[A-Za-z0-9-]{10,}|AKIA[0-9A-Z]{16}|AIza[0-9A-Za-z_-]{35})\b/g,
    with: () => '[已隐藏的密钥]', blocking: true },
  { kind: '密码或口令', re: /((?:password|passwd|pwd|secret|token|api[_-]?key|access[_-]?key|auth|密码)["']?\s*[:=]\s*["'])([^"'\n]{4,})(["'])/gi,
    with: (m, a, b, c) => (b === '[已隐藏]' ? m : a + '[已隐藏]' + c), blocking: true, present: m => !m.includes('[已隐藏]') },
  { kind: '网址里的账号密码', re: /(?<![a-z0-9+.-])([a-z][a-z0-9+.-]*:\/\/)[^\s:/@]+:[^\s@/]+@/gi, with: (m, a) => a, blocking: true },
  { kind: '邮箱', re: /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@(?!example\.com)[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g, with: () => 'user@example.com' },
  { kind: '身份证号', re: /(?<!\d)\d{17}[\dXx](?!\d)/g, with: () => '[已隐藏]' },
  { kind: '手机号', re: /(?<!\d)1[3-9]\d{9}(?!\d)/g, with: m => (m === '13800000000' ? m : '13800000000') , present: m => m !== '13800000000' },
  { kind: 'IP 地址', re: /(?<![\d.])(?!127\.|0\.0\.0\.0|192\.0\.2\.1(?![\d]))(?:\d{1,3}\.){3}\d{1,3}(?![\d.])/g, with: () => '192.0.2.1' },
];

function count(re, value, present) {
  return (value.match(re) || []).filter(m => !present || present(m)).length;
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
    const n = count(rule.re, text, rule.present);
    if (n) {
      text = text.replace(rule.re, rule.with);
      redactions.push({ kind: rule.kind, count: n });
    }
  }
  return { text, redactions };
}

function blockingKinds(text) {
  return RULES.filter(rule => rule.blocking && count(rule.re, text, rule.present)).map(rule => rule.kind);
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
// path is hidden up to its closing quote, spaces and all.
function lessonText(value, limit = 600) {
  const locations = /(?<=["'「“‘])(?:file:\/\/\/?|[a-z]:[\\/]|~[\\/]|\/)[^"'」”’\n]*(?=["'」”’])|https?:\/\/[^\s，。；、"'<>\x60]+|(?:file:\/\/\/?|[a-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/]|(?<![\w/])\/(?=[\w.~-]+[\\/]|[^\s/\\，。；、]+[\\/][^\s，。；、]*\.[a-z\d]{1,12}(?![a-z\d]))|(?<=^|[\s"'(（:：=「【])\/(?=[^\s/\\，。；、]+[\\/]))(?:[^\s，。；、"'<>()\x60]|[ \t](?=[^\s，。；、"'<>()\x60]*[\\/]))*|\b[\w.-]+(?:[\\/][\w.-]+)+\.[a-z\d]{1,12}\b/gi;
  const text = String(value || '').replace(locations, location => {
    if (!/^https?:/i.test(location)) return '[本地路径]';
    try {
      const url = new URL(location);
      if (!url.hostname.includes('.') || /^(?:\d+\.|\[)|\.(?:local|localhost|internal)$/i.test(url.hostname)) return '[本地链接]';
      return url.origin + url.pathname;
    } catch { return '[链接]'; }
  })
    .replace(/(?:token|password|passwd|api[_-]?key|secret|密码)\s*[:=]\s*[^\s，。；]+/gi, '[已隐藏]')
    .replace(/[\r\n]+/g, ' ').replace(/<!--|-->/g, '').trim().slice(0, limit);
  return scrubText(text)?.text || '';
}

module.exports = { privateFile, scrubText, blockingKinds, scrub, leftovers, lessonText };

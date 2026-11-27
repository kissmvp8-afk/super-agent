'use strict';
// Sharing a finished module with every user (docs/desktop-module-library.md): desensitize -> the user reviews -> upload as a pull
// request to the owner's public library on GitHub -> the owner reviews it there and merges it (only then is it public).
//
// Desensitizing happens in three passes over a COPY of the package (the user's own files are never changed):
//   1. automatic: files that must never be shared are left out (.env, keys, certificates, databases, binary files), and secrets
//      and personal details in text are replaced (private keys, API keys and tokens, passwords in code, credentials in URLs, email
//      addresses, phone and ID numbers, IP addresses). The report names the kind and the count, never the value;
//   2. the checking AI of that module (read only, in a throwaway folder) lists business details to replace (people's and
//      companies' names, internal addresses...); each replacement must name text that really is in that file, and is applied by
//      the app, never by the AI;
//   3. automatic again: if anything that looks like a key or a password is still there, uploading is refused.
// Uploading uses GitHub's own program (`gh`), signed in by the user inside the app. Its command lines are constant apart from
// checked names (the user's GitHub login, the module id); the module and the description go in through files only.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PUBLIC, LibraryError, validatePackage, validateRole, roleFile, canonical } = require('./library');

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
const REDACT_START = '<<<REDACT_JSON';
const REDACT_END = 'REDACT_JSON>>>';
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const PR_URL = new RegExp('^https://github\\.com/' + PUBLIC.owner + '/' + PUBLIC.repo + '/pull/\\d+$', 'i');   // GitHub names ignore case

class ShareError extends Error {}

function isText(buffer) {
  if (buffer.includes(0)) return false;
  return !buffer.toString('utf8').includes('\ufffd');
}

function count(re, value, present) {
  return (value.match(re) || []).filter(m => !present || present(m)).length;
}

// Pass 1 (and 3): returns {pkg, dropped: [path], redactions: [{file, kind, count}]}; never the values themselves.
function privateFile(rel) {
  return rel.split('/').some(part => ['.ssh', '.aws', '.git'].includes(part) || DROP.some(re => re.test(part)));
}
function scrub(pkg) {
  const files = {};
  const dropped = [];
  const redactions = [];
  for (const [rel, data] of Object.entries(pkg.files)) {
    const base = rel.split('/').pop();
    const buffer = Buffer.from(data, 'base64');
    if (DROP.some(re => re.test(base))) { dropped.push({ file: rel, why: '可能含有密钥或私人数据的文件' }); continue; }
    if (!isText(buffer)) { dropped.push({ file: rel, why: '不是文字文件，没法检查' }); continue; }
    let value = buffer.toString('utf8');
    for (const rule of RULES) {
      const n = count(new RegExp(rule.re.source, rule.re.flags), value, rule.present);
      if (n) {
        value = value.replace(new RegExp(rule.re.source, rule.re.flags), rule.with);
        redactions.push({ file: rel, kind: rule.kind, count: n });
      }
    }
    files[rel] = Buffer.from(value, 'utf8').toString('base64');
  }
  return { files, dropped, redactions };
}

// What still looks like a secret after everything (pass 3): [{file, kind}].
function leftovers(files) {
  const found = [];
  for (const [rel, data] of Object.entries(files)) {
    const value = Buffer.from(data, 'base64').toString('utf8');
    for (const rule of RULES.filter(r => r.blocking)) {
      if (count(new RegExp(rule.re.source, rule.re.flags), value, rule.present)) found.push({ file: rel, kind: rule.kind });
    }
  }
  return found;
}

function aiPrompt(pkg) {
  return [
    '你是一个负责“脱敏”的检查员。当前文件夹里是一个软件模块的文件，用户准备把它公开分享给其他人用。只看，不要修改任何文件。',
    '请找出文件里不该公开的业务信息：真实的人名、公司或客户名称、内部网址或服务器名、地址、订单号、内部项目代号、真实的业务数据样例等。'
      + '密钥、密码、邮箱、手机号、IP 地址已经自动替换过了（显示为 [已隐藏] 之类），不用再管。正常的代码、变量名、开源库名称不要动。',
    '模块名称：' + pkg.name + '\n模块说明：' + pkg.summary,
    '文件：\n' + Object.keys(pkg.files).map(f => '- ' + f).join('\n'),
    '对每一处，写出所在文件（file）、原文（find，必须和文件里一字不差，尽量短）、替换成什么（replace，用通用的示例文字）、为什么（why，大白话）。'
      + '最多 50 处；没有就给空列表。只输出一个 JSON 对象，放在下面两行标记之间：\n' + REDACT_START
      + '\n{"replacements": [{"file": "src/app.js", "find": "张三", "replace": "示例用户", "why": "真实人名"}]}\n' + REDACT_END,
  ].join('\n\n');
}

function parseAi(output, files) {
  if (typeof output !== 'string') throw new ShareError('AI 没有给出结果');
  const at = output.lastIndexOf(REDACT_START);
  const end = at >= 0 ? output.indexOf(REDACT_END, at) : -1;
  if (at < 0 || end < 0) throw new ShareError('AI 没有按要求的格式回答');
  let value;
  try { value = JSON.parse(output.slice(at + REDACT_START.length, end)); } catch { throw new ShareError('AI 的回答格式不对'); }
  if (!value || typeof value !== 'object' || Object.keys(value).join() !== 'replacements' || !Array.isArray(value.replacements)
      || value.replacements.length > 50) {
    throw new ShareError('AI 的回答格式不对');
  }
  const ok = s => typeof s === 'string' && s.length <= 200 && !/[\u0000-\u0008\u000b-\u001f]/.test(s);
  return value.replacements.map(r => {
    if (!r || typeof r !== 'object' || Object.keys(r).sort().join() !== 'file,find,replace,why' || !ok(r.find) || !r.find.trim()
        || !ok(r.replace) || !ok(r.why) || !Object.prototype.hasOwnProperty.call(files, r.file)) {
      throw new ShareError('AI 的回答格式不对');
    }
    if (!Buffer.from(files[r.file], 'base64').toString('utf8').includes(r.find)) throw new ShareError('AI 说的内容在文件里找不到');
    return { file: r.file, find: r.find, replace: r.replace, why: r.why };
  });
}

// Desensitize a package. runAi(prompt, cwd) runs the checking AI read only (planner.run in 'review' mode) and returns its output;
// if it fails, the automatic passes still apply and the report says the AI pass did not happen.
async function desensitize(pkg, { runAi = null } = {}) {
  const original = validatePackage(pkg);
  const first = scrub(original);
  if (!Object.keys(first.files).length) throw new ShareError('去掉不能公开的文件以后，这个模块里没有剩下文件');
  const ai = { done: false, items: [], error: null };
  if (runAi) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-share-'));
    try {
      for (const [rel, data] of Object.entries(first.files)) {
        const target = path.join(dir, ...rel.split('/'));
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, Buffer.from(data, 'base64'));
      }
      const items = parseAi(await runAi(aiPrompt(original), dir), first.files);
      for (const item of items) {
        const value = Buffer.from(first.files[item.file], 'base64').toString('utf8').split(item.find).join(item.replace);
        first.files[item.file] = Buffer.from(value, 'utf8').toString('base64');
      }
      Object.assign(ai, { done: true, items: items.map(i => ({ file: i.file, why: i.why })) });
    } catch (error) {
      ai.error = error instanceof ShareError ? error.message : 'AI 没能完成脱敏检查';
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const cleaned = validatePackage({ format: original.format, name: original.name, summary: original.summary, tags: original.tags,
    criteria: original.criteria, files: first.files }, { withId: false });
  return { package: cleaned, dropped: first.dropped, redactions: first.redactions, ai, blocked: leftovers(cleaned.files) };
}

// ---- sharing a role (custom-roles.js) ------------------------------------------------------------------------------------------
// The same three passes over its name, description and requirements, as three text files; a shared role never fixes an AI.
const ROLE_FIELDS = { 'name.txt': 'name', 'summary.txt': 'summary', 'prompt.md': 'prompt' };

function roleAiPrompt(role) {
  return [
    '你是一个负责“脱敏”的检查员。当前文件夹里是一个“角色”：用户写给 AI 的工作要求（名称、说明、要求三个文件）。用户准备把它公开分享给'
      + '其他人用。只看，不要修改任何文件。',
    '请找出不该公开的信息：真实的人名、公司或客户名称、内部网址或服务器名、地址、内部项目代号、真实的业务数据等。密钥、密码、邮箱、手机号、'
      + 'IP 地址已经自动替换过了，不用再管。通用的技术要求和做法不要动。',
    '角色名称：' + role.name,
    '文件：\n' + Object.keys(ROLE_FIELDS).map(f => '- ' + f).join('\n'),
    '对每一处，写出所在文件（file）、原文（find，必须和文件里一字不差，尽量短）、替换成什么（replace，用通用的示例文字）、为什么（why，大白话）。'
      + '最多 50 处；没有就给空列表。只输出一个 JSON 对象，放在下面两行标记之间：\n' + REDACT_START
      + '\n{"replacements": [{"file": "prompt.md", "find": "某某公司", "replace": "示例公司", "why": "真实公司名"}]}\n' + REDACT_END,
  ].join('\n\n');
}

async function desensitizeRole(role, { runAi = null } = {}) {
  const original = roleFile(role);
  const files = {};
  for (const [file, field] of Object.entries(ROLE_FIELDS)) files[file] = Buffer.from(original[field], 'utf8').toString('base64');
  const first = scrub({ files });
  const ai = { done: false, items: [], error: null };
  if (runAi) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-share-'));
    try {
      for (const [rel, data] of Object.entries(first.files)) fs.writeFileSync(path.join(dir, rel), Buffer.from(data, 'base64'));
      const items = parseAi(await runAi(roleAiPrompt(original), dir), first.files);
      for (const item of items) {
        const value = Buffer.from(first.files[item.file], 'base64').toString('utf8').split(item.find).join(item.replace);
        first.files[item.file] = Buffer.from(value, 'utf8').toString('base64');
      }
      Object.assign(ai, { done: true, items: items.map(i => ({ file: i.file, why: i.why })) });
    } catch (error) {
      ai.error = error instanceof ShareError ? error.message : 'AI 没能完成脱敏检查';
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
  const fields = {};
  for (const [file, field] of Object.entries(ROLE_FIELDS)) fields[field] = Buffer.from(first.files[file], 'base64').toString('utf8');
  let cleaned;
  try {
    cleaned = roleFile({ ...original, ...fields });
  } catch (error) {
    throw new ShareError('脱敏以后角色不完整了：' + error.message);
  }
  return { role: cleaned, redactions: first.redactions, ai, blocked: leftovers(first.files) };
}

function preview(pkg, limit = 20000) {
  return Object.entries(pkg.files).map(([rel, data]) => {
    const value = Buffer.from(data, 'base64').toString('utf8');
    return { path: rel, text: value.length > limit ? value.slice(0, limit) + '\n……（后面省略）' : value };
  });
}

// ---- uploading with GitHub's own program ---------------------------------------------------------------------------------------
function gh(where, args, { env = process.env, timeout = 60000 } = {}) {
  return new Promise((resolve, reject) => {
    execFile(where.file, args, { env: { ...env, PATH: where.path || env.PATH || '', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1' },
      timeout, windowsHide: true, maxBuffer: 4 * 1024 * 1024, shell: false }, (error, stdout, stderr) => {
      if (error) {
        const e = new ShareError('上传没有成功');
        e.detail = String(stderr || '').slice(0, 2000);
        reject(e);
      } else resolve(String(stdout).trim());
    });
  });
}

// Upload one reviewed package (a module) or role as a pull request to the public library. Returns {url}. resolve: planner.resolve
// (finds `gh` as the user's own login shell does); sleep: for waiting on a fresh fork.
async function upload(pkg, options) {
  const clean = validatePackage(pkg);
  if (leftovers(clean.files).length) throw new ShareError('里面还有像密钥或密码的内容，不能上传');
  return submit({
    file: 'modules/' + clean.id + '.json', branch: 'module-' + clean.id.slice(2), title: '新模块 ' + clean.id, content: canonical(clean),
    description: '## ' + clean.name + '\n\n' + clean.summary + '\n\n验收标准：\n' + clean.criteria.map(c => '- ' + c).join('\n')
      + '\n\n文件：\n' + Object.keys(clean.files).map(f => '- `' + f + '`').join('\n'),
  }, options);
}

// Experience cards share only the reviewed lesson, without project names, vault paths or personal notes.
function lessonText(value) {
  const locations = /https?:\/\/[^\s，。；、"'<>\x60]+|(?:file:\/\/\/?|[a-z]:[\\/]|\\\\|~[\\/]|\.{1,2}[\\/]|(?<![\w/])\/)[^，。；、\n"'<>()\x60]*|\b[\w.-]+(?:[\\/][\w.-]+)+\.[a-z\d]{1,12}\b/gi;
  const text = String(value || '').replace(locations, location => {
    if (!/^https?:/i.test(location)) return '[本地路径]';
    try {
      const url = new URL(location);
      if (!url.hostname.includes('.') || /^(?:\d+\.|\[)|\.(?:local|localhost|internal)$/i.test(url.hostname)) return '[本地链接]';
      return url.origin + url.pathname;
    } catch { return '[链接]'; }
  })
    .replace(/(?:token|password|passwd|api[_-]?key|secret|密码)\s*[:=]\s*[^\s，。；]+/gi, '[已隐藏]')
    .replace(/[\r\n]+/g, ' ').replace(/<!--|-->/g, '').trim().slice(0, 600);
  const clean = scrub({ files: { 'lesson.md': Buffer.from(text).toString('base64') } });
  return Buffer.from(clean.files['lesson.md'] || '', 'base64').toString('utf8');
}

async function uploadLesson(text, options) {
  const clean = lessonText(text);
  if (!clean || clean !== text || leftovers({ 'lesson.md': Buffer.from(clean).toString('base64') }).length) {
    throw new ShareError('经验里还有私人信息，请重新检查');
  }
  const id = require('node:crypto').createHash('sha256').update(clean).digest('hex').slice(0, 20);
  return submit({ file: 'lessons/' + id + '.md', branch: 'lesson-' + id, title: '已验证经验 ' + id,
    content: clean + '\n', description: '已逐条确认公开的经验。' }, options);
}

async function uploadRole(role, options) {
  const clean = validateRole(role);
  const fields = {};
  for (const [file, field] of Object.entries(ROLE_FIELDS)) fields[file] = Buffer.from(clean[field], 'utf8').toString('base64');
  if (leftovers(fields).length) throw new ShareError('里面还有像密钥或密码的内容，不能上传');
  const words = { plan: '做规划', write: '写代码', review: '检查代码' };
  return submit({
    file: 'roles/' + clean.id + '.json', branch: 'role-' + clean.id.slice(2), title: '新角色 ' + clean.id,
    content: canonical({ format: 1, ...clean }),
    description: '## 角色：' + clean.name + '\n\n' + clean.summary + '\n\n用在：' + clean.steps.map(x => words[x]).join('、') + '\n\n要求：\n\n'
      + clean.prompt.split('\n').map(line => '> ' + line).join('\n'),
  }, options);
}

async function submit(item, { resolve, env = process.env, platform = process.platform, sleep = ms => new Promise(r => setTimeout(r, ms)) }) {
  const where = await resolve('gh', { platform, env });
  if (!where) throw new ShareError('没有找到 GitHub 的程序（gh），请先安装：cli.github.com');
  if (where.shell) throw new ShareError('GitHub 的程序位置不对，请重新安装：cli.github.com');
  const run = args => gh(where, args, { env });
  try { await run(['auth', 'status']); } catch { throw new ShareError('请先登录 GitHub'); }
  const login = await run(['api', 'user', '--jq', '.login']);
  if (!LOGIN.test(login)) throw new ShareError('没能读出你的 GitHub 账号');
  const upstream = PUBLIC.owner + '/' + PUBLIC.repo;
  const own = login.toLowerCase() === PUBLIC.owner.toLowerCase();
  const target = own ? upstream : login + '/' + PUBLIC.repo;
  if (!own) await run(['repo', 'fork', upstream, '--clone=false', '--remote=false']);
  const base = await run(['api', 'repos/' + upstream + '/git/ref/heads/' + PUBLIC.branch, '--jq', '.object.sha']);
  if (!/^[0-9a-f]{40}$/.test(base)) throw new ShareError('没能读出公共模块库的版本');
  for (let attempt = 0; ; attempt++) {   // a fork that was just made can take a moment to appear
    try {
      await run(['api', '-X', 'POST', 'repos/' + target + '/git/refs', '-f', 'ref=refs/heads/' + item.branch, '-f', 'sha=' + base]);
      break;
    } catch (error) {
      if (/Reference already exists/i.test(error.detail || '')) break;
      if (attempt >= 4) throw error;
      await sleep(3000);
    }
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-upload-'));
  try {
    const body = path.join(dir, 'file.json');
    fs.writeFileSync(body, JSON.stringify({ message: item.title, branch: item.branch, content: Buffer.from(item.content, 'utf8').toString('base64') }));
    await run(['api', '-X', 'PUT', 'repos/' + target + '/contents/' + item.file, '--input', body]);
    const description = path.join(dir, 'pr.md');
    fs.writeFileSync(description, item.description
      + '\n\n由 Super Agent 桌面软件提交：已自动脱敏，并经提交者本人审核。提交者同意按本仓库的 MIT 许可证公开。请仓库主人审核后再合并。\n');
    const url = await run(['pr', 'create', '--repo', upstream, '--base', PUBLIC.branch, '--head', (own ? '' : login + ':') + item.branch,
      '--title', item.title, '--body-file', description]);
    const last = url.split('\n').pop().trim();
    if (!PR_URL.test(last)) throw new ShareError('提交了，但没有拿到合并请求的地址');
    return { url: last };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

module.exports = { ShareError, privateFile, lessonText, uploadLesson, desensitize, desensitizeRole, scrub, leftovers, parseAi, aiPrompt, roleAiPrompt, preview, upload, uploadRole,
  PR_URL, REDACT_START, REDACT_END };

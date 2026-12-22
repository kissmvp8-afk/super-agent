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
// Uploading uses GitHub's own program (`gh`), signed in by the user inside the app; without it, the owner's inbox (yugong-inbox.js)
// opens the pull request for the user, so no GitHub account is needed. Its command lines are constant apart from
// checked names (the user's GitHub login, the module id); the module, the PR title and the description go in through files only.

const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { PUBLIC, LibraryError, validatePackage, validateRole, roleFile, canonical } = require('./library');

const submission = require('./public-submission');
const { privateFile, scrub, leftovers, lessonText, blockingKinds } = require('./redaction');

const REDACT_START = '<<<REDACT_JSON';
const REDACT_END = 'REDACT_JSON>>>';
const LOGIN = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,37}[A-Za-z0-9])?$/;
const PR_URL = new RegExp('^https://github\\.com/' + PUBLIC.owner + '/' + PUBLIC.repo + '/pull/\\d+$', 'i');   // GitHub names ignore case

class ShareError extends Error {}

// Yu-Gong's contributor format (its CONTRIBUTING.md): the title is checked by its gate through the shared contract; the four
// description sections and the privacy checklist are its PR template, which every share fills in the same way.
const CHECKLIST = Object.freeze(['不含账号、密钥、令牌或密码', '不含私人路径、内网地址', '不含真实姓名、邮箱、电话', '不含受试者 / 患者信息',
  '不含未发表的原始数据或业务数据', '同意按 MIT 许可证公开']);

// One line of at most TITLE_LIMIT characters for a PR title topic or a lesson heading.
function topic(value) {
  const line = String(value || '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  let out = '';
  for (const ch of line) { if (out.length + ch.length > 60) break; out += ch; }   // the gate counts UTF-16 units
  return out.trim();
}

function prBody(item) {
  const label = submission.TAGS[item.submission.type];
  return ['## 交了什么', label + ' 1 份：' + item.topic + '\n\n' + item.description,
    '## 逐份说明', '### ' + item.topic + '\n\n' + submission.words(item.submission) + '\n\n' + submission.block({ file: item.file, submission: item.submission }),
    '## 来源与许可', '由 Super Agent 从本人实际工作中整理并脱敏后提交，脱敏内容和提交说明已经本人确认；同意按 MIT 许可证公开，请维护方审查后再合并。',
    '## 脱敏确认', CHECKLIST.map(c => '- [x] ' + c).join('\n')].join('\n\n') + '\n';
}

// A shared lesson is Markdown in the fixed four sections. Every line goes through the same scrubbing as a one-line lesson, so
// a lesson that is already clean comes back unchanged and anything private is masked.
function lessonMarkdown(text) {
  return String(text || '').split(/\r?\n/).map(line => lessonText(line, 2000)).join('\n').replace(/\n{3,}/g, '\n\n').trim();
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

// The AI sees only the automatically scrubbed copy. Its replacements must match those files.
async function reviewFiles(files, runAi, prompt) {
  if (!runAi) return { done: false, items: [], error: null };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-share-'));
  try {
    for (const [rel, data] of Object.entries(files)) {
      const target = path.join(dir, ...rel.split('/'));
      if (path.dirname(target) !== dir) fs.mkdirSync(path.dirname(target), { recursive: true });
      fs.writeFileSync(target, Buffer.from(data, 'base64'));
    }
    const items = parseAi(await runAi(prompt(), dir), files);
    for (const item of items) {
      const value = Buffer.from(files[item.file], 'base64').toString('utf8').split(item.find).join(item.replace);
      files[item.file] = Buffer.from(value, 'utf8').toString('base64');
    }
    return { done: true, items: items.map(i => ({ file: i.file, why: i.why })), error: null };
  } catch (error) {
    return { done: false, items: [], error: error instanceof ShareError ? error.message : 'AI 没能完成脱敏检查' };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

// Desensitize a package. runAi(prompt, cwd) runs the checking AI read only (planner.run in 'review' mode) and returns its output;
// if it fails, the automatic passes still apply and the report says the AI pass did not happen.
async function desensitize(pkg, { runAi = null } = {}) {
  const original = validatePackage(pkg);
  const first = scrub(original);
  if (!Object.keys(first.files).length) throw new ShareError('去掉不能公开的文件以后，这个模块里没有剩下文件');
  const ai = await reviewFiles(first.files, runAi, () => aiPrompt(original));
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
  const ai = await reviewFiles(first.files, runAi, () => roleAiPrompt(original));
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

// Upload one reviewed package (a module) or role as a pull request to the public library. Returns {url}. resolve: shell-env.resolveProgram
// (finds `gh` as the user's own login shell does); sleep: for waiting on a fresh fork.
async function upload(pkg, options) {
  const clean = validatePackage(pkg);
  if (leftovers(clean.files).length) throw new ShareError('里面还有像密钥或密码的内容，不能上传');
  const info = checkedSubmission(options.submission, 'module');
  return submit({
    file: 'modules/' + clean.id + '.json', branch: 'module-' + clean.id.slice(2), topic: topic(clean.name), content: canonical({ ...clean, submission: info }), submission: info,
    description: '### ' + clean.name + '\n\n' + clean.summary + '\n\n验收标准：\n' + clean.criteria.map(c => '- ' + c).join('\n')
      + '\n\n文件：\n' + Object.keys(clean.files).map(f => '- `' + f + '`').join('\n'),
  }, options);
}

async function uploadLesson(text, options) {
  const clean = lessonMarkdown(text);
  if (!clean || clean !== text || blockingKinds(clean).length) {
    throw new ShareError('经验里还有私人信息，请重新检查');
  }
  const shape = submission.lessonIssues(clean);
  if (shape.length) throw new ShareError(shape.map(e => e.reason).join('；'));
  const info = checkedSubmission(options.submission, 'lesson');
  const id = require('node:crypto').createHash('sha256').update(clean).digest('hex').slice(0, 20);
  return submit({ file: 'lessons/' + id + '.md', branch: 'lesson-' + id, topic: topic(clean.split('\n')[0].replace(/^#\s*/, '')),
    content: submission.lessonFile(clean, info), submission: info,
    description: '经验正文按「触发场景 / 常见误区 / 正确做法 / 验证标准」四节写成，已由本人逐条确认公开。' }, options);
}

async function uploadRole(role, options) {
  const clean = validateRole(role);
  const fields = {};
  for (const [file, field] of Object.entries(ROLE_FIELDS)) fields[file] = Buffer.from(clean[field], 'utf8').toString('base64');
  if (leftovers(fields).length) throw new ShareError('里面还有像密钥或密码的内容，不能上传');
  const info = checkedSubmission(options.submission, 'role');
  const words = { plan: '做规划', write: '写代码', review: '检查代码', act: '补充执行', check: '补充检查' };
  return submit({
    file: 'roles/' + clean.id + '.json', branch: 'role-' + clean.id.slice(2), topic: topic(clean.name),
    content: canonical({ format: 1, ...clean, submission: info }), submission: info,
    description: '### 角色：' + clean.name + '\n\n' + clean.summary + '\n\n用在：' + clean.steps.map(x => words[x]).join('、') + '\n\n要求：\n\n'
      + clean.prompt.split('\n').map(line => '> ' + line).join('\n'),
  }, options);
}

// Which way this share goes up: GitHub's own program when it is installed and signed in, otherwise the owner's inbox (no GitHub
// account needed, yugong-inbox.js) once it is deployed. via 'inbox' forces the inbox (a later version of an anonymous expert);
// via 'github' never falls back (a later version of an expert published under a GitHub account).
async function route({ resolve, env = process.env, platform = process.platform, inbox = null, via }) {
  const fallback = error => {
    if (via !== 'github' && inbox && inbox.ready()) return { kind: 'inbox' };
    throw error;
  };
  if (via === 'inbox') {
    if (!inbox || !inbox.ready()) throw new ShareError('匿名投稿口还没开通，暂时不能出这位专家的新版');
    return { kind: 'inbox' };
  }
  const where = await resolve('gh', { platform, env });
  if (!where) return fallback(new ShareError('没有找到 GitHub 的程序（gh），请先安装：cli.github.com'));
  if (where.shell) return fallback(new ShareError('GitHub 的程序位置不对，请重新安装：cli.github.com'));
  const run = args => gh(where, args, { env });
  try { await run(['auth', 'status']); } catch { return fallback(new ShareError('请先登录 GitHub')); }
  const login = await run(['api', 'user', '--jq', '.login']).catch(() => '');
  if (!LOGIN.test(login)) return fallback(new ShareError('没能读出你的 GitHub 账号'));
  return { kind: 'github', run, login };
}

// Whether anything can be sent at all, so nobody is asked about a share that could not go up.
async function canSend(options) {
  try { await route(options); return true; } catch { return false; }
}

async function submit(fields, options) {
  const { sleep = ms => new Promise(r => setTimeout(r, ms)) } = options;
  const item = { ...fields, title: submission.titleFor(fields.submission.type, 1, fields.topic) };
  const problems = submission.titleIssues(item.title, [fields.submission.type]);
  if (!fields.topic || problems.length) throw new ShareError('没能起好合并请求的标题：' + problems.map(e => e.reason).join('；'));
  const upstream = PUBLIC.owner + '/' + PUBLIC.repo;
  const way = await route(options);
  if (way.kind === 'inbox') {
    let sent;
    try { sent = await options.inbox.send('submit', { file: item.file, content: item.content, title: item.title, body: prBody(item) }); }
    catch (error) { throw new ShareError(error.message); }
    if (!PR_URL.test(String(sent.url || '')) || String(sent.target || '').toLowerCase() !== upstream.toLowerCase() || sent.branch !== item.branch) {
      throw new ShareError('提交了，但投稿口返回的合并请求地址不对');
    }
    return { url: sent.url, target: upstream, item, via: 'inbox' };
  }
  const { run, login } = way;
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
    // The title carries the shared item's name, so it goes in through a file like the description: command lines stay constant.
    const description = path.join(dir, 'pr.json');
    fs.writeFileSync(description, JSON.stringify({ title: item.title, head: (own ? '' : login + ':') + item.branch, base: PUBLIC.branch, body: prBody(item) }));
    const url = await run(['api', '-X', 'POST', 'repos/' + upstream + '/pulls', '--input', description, '--jq', '.html_url']);
    const last = url.split('\n').pop().trim();
    if (!PR_URL.test(last)) throw new ShareError('提交了，但没有拿到合并请求的地址');
    return { url: last, target, item };
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function checkedSubmission(value, type) {
  const clean = submission.validate(value, type);
  if (blockingKinds(submission.words(clean)).length) throw new ShareError('提交说明里还有私人信息，请重新检查');
  return clean;
}

async function githubRun(options) {
  const where = await options.resolve('gh', { platform: process.platform, env: process.env });
  if (!where || where.shell) throw new ShareError('请先安装并登录 GitHub 程序（gh）');
  return args => gh(where, args);
}

// Reading a share's state: an anonymous share (sent through the inbox) is read from GitHub's public API, so no account is needed.
async function reader(receipt, options) {
  if (receipt.via === 'inbox') {
    if (!options.publicRead) throw new ShareError('现在读不到公共库的检查结果');
    return endpoint => options.publicRead(endpoint);
  }
  const run = await githubRun(options);
  return async endpoint => JSON.parse(await run(['api', endpoint]));
}

async function inspect(receipt, options) {
  if (!PR_URL.test(receipt.url)) throw new ShareError('公共库的合并请求地址不对');
  const read = await reader(receipt, options), number = receipt.url.split('/').pop();
  const root = 'repos/' + PUBLIC.owner + '/' + PUBLIC.repo;
  const pr = await read(root + '/pulls/' + number);
  if (pr.state !== 'open') return { state: pr.merged_at ? 'merged' : 'closed', head: pr.head.sha, errors: [] };
  if (pr.head.repo?.full_name.toLowerCase() !== receipt.target.toLowerCase() || pr.head.ref !== receipt.item.branch) throw new ShareError('分享分支和记录对不上');
  const comments = [];
  for (let page = 1; page <= 20; page++) {
    const batch = await read(root + '/issues/' + number + '/comments?per_page=100&page=' + page);
    if (!Array.isArray(batch)) throw new ShareError('公共库返回的评论格式不对');
    comments.push(...batch);
    if (batch.length < 100) break;
  }
  const reports = comments.filter(c => c.user.login === 'github-actions[bot]' && c.user.type === 'Bot')
    .flatMap(c => submission.blocks(c.body, submission.FEEDBACK)).filter(r => r.head === pr.head.sha && r.bodyHash === submission.bodyHash(pr.body));
  const report = reports.at(-1);
  if (!report) return { state: 'checking', head: pr.head.sha, errors: [] };
  if (!['ready', 'rejected'].includes(report.state) || !Array.isArray(report.errors)) throw new ShareError('公共库返回的检查结果格式不对');
  for (const error of report.errors) {
    if (typeof error.file !== 'string' || typeof error.field !== 'string' || typeof error.reason !== 'string') throw new ShareError('公共库返回的缺项说明格式不对');
  }
  return report;
}

// Contents API omits content for files over 1 MB. The Git blob SHA still identifies all bytes.
const blobSha = text => require('node:crypto').createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0').update(text).digest('hex');

// Only replace the three public metadata fields. Check the remote content to avoid overwriting manual edits.
async function resubmit(receipt, value, options) {
  const info = checkedSubmission(value, receipt.item.submission.type);
  // Shares made before the fixed title have no topic: recover it from the old title, or from the content.
  const oldTopic = receipt.item.topic || (info.type === 'lesson' ? submission.readLesson(receipt.item.content).text.split('\n')[0].replace(/^#\s*/, '')
    : JSON.parse(receipt.item.content).name);
  const item = { ...receipt.item, submission: info, topic: topic(oldTopic) };
  item.title = submission.titleFor(info.type, 1, item.topic);
  item.content = info.type === 'lesson'
    ? submission.lessonFile(submission.readLesson(item.content).text, info)
    : canonical({ ...JSON.parse(item.content), submission: info });
  const current = await inspect(receipt, options);
  if (current.state !== 'rejected') throw new ShareError('这份分享已经不在待补充状态，请刷新');
  if (receipt.via === 'inbox') {
    if (!options.inbox) throw new ShareError('匿名投稿口还没开通');
    try {
      await options.inbox.send('resubmit', { number: Number(receipt.url.split('/').pop()), content: item.content, title: item.title, body: prBody(item),
        expect: blobSha(receipt.item.content) });
    } catch (error) { throw new ShareError(error.message); }
    return { ...receipt, item };
  }
  const run = await githubRun(options);
  const endpoint = 'repos/' + receipt.target + '/contents/' + item.file;
  const remote = JSON.parse(await run(['api', endpoint + '?ref=' + encodeURIComponent(item.branch)]));
  const alreadyUpdated = remote.sha === blobSha(item.content);
  if (remote.sha !== blobSha(receipt.item.content) && !alreadyUpdated) throw new ShareError('分享分支已被修改，请先在 GitHub 核对，避免覆盖你的改动');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'super-agent-resubmit-'));
  try {
    const file = path.join(dir, 'file.json'), body = path.join(dir, 'pr.json');
    fs.writeFileSync(file, JSON.stringify({ message: '补齐分享说明', branch: item.branch, sha: remote.sha, content: Buffer.from(item.content).toString('base64') }));
    fs.writeFileSync(body, JSON.stringify({ title: item.title, body: prBody(item) }));
    await run(['api', '-X', 'PATCH', 'repos/' + PUBLIC.owner + '/' + PUBLIC.repo + '/pulls/' + receipt.url.split('/').pop(), '--input', body]);
    if (!alreadyUpdated) await run(['api', '-X', 'PUT', endpoint, '--input', file]);
    return { ...receipt, item };
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
}

module.exports = { canSend, CHECKLIST, topic, prBody, lessonMarkdown, inspect, resubmit, checkedSubmission, ShareError, privateFile, lessonText, uploadLesson, desensitize, desensitizeRole, scrub, leftovers, parseAi, aiPrompt, roleAiPrompt, preview, upload, uploadRole,
  PR_URL, REDACT_START, REDACT_END };

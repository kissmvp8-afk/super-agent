'use strict';
// 导出项目归档（2026-12-29，演进基线 0F，#493）：一个项目的决定、证据快照、作品和记忆，连同任务、楼层、聊天和文件清单，打成一个断网也能看的
// zip。Everything is read through what is already there: project-records.js (records), project-files.js (the list of files), works.js
// (what was delivered), research-design-export.js and redaction.js (what must not leave), zip.js. No network, no AI, nothing is built.
//
//   README.md            先看这个：有什么、怎么读、什么没收进来
//   <栏目>.md            给人看的；decisions / evidence / works / memory / tasks / floors / chat / files
//   data/<栏目>.json     同样的内容，给程序读，格式见 schema.json
//   works/<序号>/…       作品的文件
//   manifest.json        版本、栏目、没收进来的、每个文件的大小和 SHA-256
//
// 两种都不带密钥。「原样」留着本机路径、邮箱这些；「脱敏」连它们也去掉，看不出内容的文件（图片、PDF）不收。写完以前整包再查一遍，查出一处就不导出。
const path = require('node:path');
const os = require('node:os');
const { createHash } = require('node:crypto');
const { records } = require('./project-records');
const { files: projectFiles } = require('./project-files');
const { cleanText, checkedPair } = require('./research-design-export');
const { scrubText, scrubArchiveText, assertArchiveClean, blockingKinds, lessonText, privateFile } = require('./redaction');
const { typeOf } = require('./works-site');
const { publish } = require('./paper-export');
const { safeName } = require('./story-actions');
const { createZip } = require('./zip');

const SCHEMA = 'super-agent-project-archive', SCHEMA_VERSION = 1;
const MAX_WORKS = 500 * 1024 * 1024;   // all works together
const TITLES = { decisions: '决定', evidence: '证据快照', works: '作品', memory: '项目记忆', tasks: '任务', floors: '楼层和交接', chat: '聊天', files: '项目文件清单' };
// What a task rests on: measured rounds, sources and excerpts, reviews, checks. Kept apart from the task's own words.
const EVIDENCE = ['records', 'evidenceReview', 'designAudit', 'review', 'latestReview', 'earlierReviews', 'work'];

// ---- what must not leave ------------------------------------------------------------------------------------------------------------
// redaction.js knows the rules; here is only which of its findings count in which mode, and where in a record they are looked for.
const PRIVATE = new Set(['本地路径', '远程主机', '邮箱', '身份证号', '手机号', 'IP 地址', '身份信息']);   // everything else it finds is a credential
const HIDDEN = '[已隐藏]', CUT_KEY = /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*$/;
const times = (text, mark) => text.split(mark).length - 1;

function credential(text) {
  if (blockingKinds(text).length) return true;   // asked first: in user:password@host the host rule takes the password along and calls it a host
  const found = scrubArchiveText(text);
  return found.redactions.some(r => !PRIVATE.has(r.kind)) || cleanText(text) !== found.text;
}
// A key or, in the redacted mode, a place that lessonText still finds in one line → the line without it; else null. 「密码：」 counts like 「密码:」.
function spoken(line, redact) {
  const plain = line.replace(/：/g, ':'), said = lessonText(plain, Infinity);
  const marks = redact ? [HIDDEN, '[本地路径]', '[本地链接]'] : [HIDDEN];
  return marks.some(m => times(said, m) > times(plain, m)) ? line.match(/^\s*/)[0] + said : null;
}
// The records of a floor hold JSON written out as text, so its lines also end in a written \n and its quotes are \". Each line is looked at
// as it reads. change(line) → what to put there, or null to leave it. code: a program's own text, where `token = next()` is no secret.
function byLine(text, change) {
  return text.split(/(\r?\n|\\n)/).map((line, i) => {
    if (i % 2 || !line) return line;
    const plain = line.replace(/\\"/g, '"'), now = change(plain);
    return now === null || now === plain ? line : plain === line ? now : now.replace(/"/g, '\\"');
  }).join('');
}
function cleaned(input, how) {
  let text = String(input).toWellFormed().replace(/[\0\ufffd]/g, '?');
  for (let left = 5; left; left--) {   // what stood behind a hidden word can become readable only once that word is gone
    const next = once(text, how);
    if (next === text) break;
    text = next;
  }
  return text;
}
function once(text, { redact, terms, code = false }) {
  const options = { extraSensitive: redact ? terms : [] };
  if (redact || text.includes('PRIVATE KEY-----')) text = cleanText(text, options).replace(CUT_KEY, '[已隐藏的私钥]');
  text = byLine(text, line => {
    const now = credential(line) ? cleanText(line, options) : line;
    return (!code && spoken(now, redact)) || now;
  });
  return blockingKinds(text).length ? cleanText(text, options) : text;   // one that runs over the end of a written line
}
// Does anything cleaned() takes out still stand there?
const dirty = (text, how) => blockingKinds(text).length > 0 || once(text, how) !== text;
const hasKey = text => blockingKinds(text).length > 0 || byLine(text, line => (credential(line) ? '' : null)) !== text;
const namesSecret = key => blockingKinds(JSON.stringify({ [key]: 'xxxx' })).length > 0;
const barePassword = (key, v) => ['string', 'number'].includes(typeof v) && v !== '' && v !== HIDDEN && namesSecret(key);   // { "password": … }: the value alone does not look like one
function cleanedRecord(value, how) {
  if (typeof value === 'string') return cleaned(value, how);
  if (Array.isArray(value)) return value.map(v => cleanedRecord(v, how));
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [k, v] of Object.entries(value)) {
    let key = cleaned(k, how);
    for (let n = 2; Object.hasOwn(out, key); n++) key = cleaned(k, how) + ' ' + n;   // two places hidden behind the same words
    out[key] = barePassword(k, v) ? HIDDEN : cleanedRecord(v, how);
  }
  return out;
}
// This computer's own places, however they are written down.
function placesOf(folder, home = os.homedir()) {
  const own = [folder, home].filter(p => p && path.dirname(p) !== p);
  return [...new Set(own.flatMap(p => [p, p.replace(/\\/g, '\\\\'), p.replace(/\\/g, '/')]))];
}

// ---- reading ------------------------------------------------------------------------------------------------------------------------
async function collect(source, delivered, omitted, signal) {
  const { entries } = records(source), out = Object.fromEntries(Object.keys(TITLES).map(k => [k, []]));
  const lost = (what, error) => { signal?.throwIfAborted(); omitted.push({ what, why: '没读出来：' + String(error?.message || error).slice(0, 200) }); };
  for (const section of ['decisions', 'memory', 'tasks', 'floors', 'chat']) {
    try {
      for await (const [key, , read] of entries(section, '', signal)) {
        const id = key.slice(section.length + 1);
        let value;
        try { value = JSON.parse(JSON.stringify(await read()) ?? 'null'); } catch (error) {
          value = section === 'tasks' && { task: source.requests.find(r => r.id === id) };   // what was asked for is known all the same
          lost(TITLES[section] + ' ' + id + (value ? ' 的细节' : ''), error);
        }
        if (!value) continue;
        if (section !== 'tasks') { out[section].push({ ...value, id: String(value.id ?? id) }); continue; }
        const proof = Object.fromEntries(EVIDENCE.filter(k => value[k] != null && !(Array.isArray(value[k]) && !value[k].length)).map(k => [k, value[k]]));
        const rest = Object.fromEntries(Object.entries(value).filter(([k]) => !EVIDENCE.includes(k)));
        out.tasks.push({ id, title: titleOf(value.task?.text), ...rest });
        if (Object.keys(proof).length) out.evidence.push({ id, title: titleOf(value.task?.text), ...proof });
      }
    } catch (error) { lost(TITLES[section], error); }
  }
  try {   // the reader leaves a remembered line with a key in it out altogether
    const more = source.projectStore.memoryView(source.folder).entries.length - out.memory.length;
    if (more > 0) omitted.push({ what: '项目记忆 ' + more + ' 条', why: '里面像有密钥' });
  } catch { /* said above: the memory could not be read */ }
  try { for await (const f of projectFiles(source.folder, '', true, signal)) out.files.push({ id: f.relative, bytes: f.stat.size }); }
  catch (error) { lost(TITLES.files, error); }
  out.files.sort((a, b) => (a.id < b.id ? -1 : 1));
  try { out.works = await delivered(source.folder); } catch (error) { lost(TITLES.works, error); }
  return out;
}
const titleOf = text => String(text || '').split(/\r?\n/).map(l => l.trim()).find(Boolean)?.slice(0, 80) || '未命名';

// ---- 作品 ---------------------------------------------------------------------------------------------------------------------------
const CODE = /\.(m?js|css|json|webmanifest)$/i, MARKUP = /\.(html?|css|svg)$/i;
const ONLINE = /<(?:script|link|img|iframe|source|video|audio|image|use)\b[^>]*\b(?:src|href)\s*=\s*["']?\s*(?:https?:)?\/\/|(?:@import\s+|url\(\s*)["']?\s*(?:https?:)?\/\//i;
// One file as it may go into the archive: { data, hid } or { why }.
function workFile(rel, data, how) {
  if (privateFile(rel)) return { why: '像是私密文件' };
  const type = typeOf(rel), read = type && !/^text\/|json|svg/.test(type) ? null : scrubText(data);
  const text = read && Buffer.from(data).toString('utf8');
  if (text === null) return how.redact ? { why: '不是文字，没法检查' } : { data };
  if (how.redact && (cleaned(rel, how) !== rel || /;base64,/i.test(text))) return { why: '文件名或嵌着的内容没法检查' };
  let safe;
  if (/\.json$/i.test(rel)) { try { safe = JSON.parse(text); } catch { /* read as plain text below */ } }
  if (safe !== undefined) { const now = cleanedRecord(safe, how); safe = JSON.stringify(now) === JSON.stringify(safe) ? text : JSON.stringify(now, null, 2) + '\n'; }
  else safe = cleaned(text, { ...how, code: CODE.test(rel) });
  return safe === text ? { data } : { data: Buffer.from(safe), hid: true };
}
function packWorks(works, how, files, omitted) {
  let left = MAX_WORKS;
  return works.map(({ item, files: open }, i) => {
    const { project, projectId, ...facts } = item, dir = 'works/' + String(i + 1).padStart(2, '0') + '/', kept = [], hid = [];
    const skip = (what, why) => omitted.push({ what: '作品「' + item.title + '」' + what, why });
    let list = null, online = false;
    try { list = open(); if (!list) skip('', '要先构建或运行才能打开，导出时不替你运行'); }
    catch (error) { skip('', '没读出来：' + String(error?.message || error).slice(0, 200)); }
    for (const f of list || []) {
      const got = f.data.length > left ? { why: '作品加起来太大' } : workFile(f.rel, f.data, how);
      if (got.why) { skip('的 ' + f.rel, got.why); continue; }
      left -= got.data.length;
      files.set(dir + f.rel, got.data);
      kept.push(dir + f.rel);
      if (got.hid) hid.push(dir + f.rel);
      if (MARKUP.test(f.rel) && ONLINE.test(got.data.toString('utf8'))) online = true;
    }
    return { ...facts, files: kept, ...(hid.length ? { hidden: hid } : {}), ...(online ? { online } : {}) };
  });
}

// ---- 给人看的 -----------------------------------------------------------------------------------------------------------------------
// Text is shown as text: no picture is fetched and no tag runs when a reader renders it.
const shown = text => String(text).replace(/</g, '\\<').replace(/!\[/g, '!\\[');
const when = t => { const n = Number(t); return n > 0 ? new Date(n < 1e11 ? n * 1000 : n).toLocaleString('zh-CN', { hour12: false }) : ''; };
const quoted = (text, pad = '') => shown(text).split('\n').map(l => pad + '> ' + l).join('\n');
const LABELS = { task: '任务', text: '内容', floor: '所在楼层', steps: '步骤', stopped: '停下的原因', outline: '大纲', work: '开工记录', report: '报告', ask: '等你定的', records: '记录',
  label: '名称', evidenceReview: '证据复核', designAudit: '实验设计检查', review: '复核', latestReview: '最近一次预审', earlierReviews: '更早的预审', tickets: '层间单子', asks: '层间互问',
  title: '标题', status: '状态', name: '名称', source: '出处', at: '时间', error: '出错', requests: '任务编号', template: '类型' };
function outlineOf(value, depth = 0) {
  const pad = '  '.repeat(depth), rows = Array.isArray(value) ? value.map((v, i) => [String(i + 1), v]) : Object.entries(value);
  return rows.flatMap(([k, v]) => {
    if (v === null || v === undefined || v === '' || (typeof v === 'object' && !Object.keys(v).length)) return [];
    const head = pad + '- **' + shown(LABELS[k] || k) + '**：';
    if (typeof v === 'object') return [head, outlineOf(v, depth + 1)];
    if (typeof v === 'number' && /(?:^at|At|_at)$/.test(k)) return [head + (when(v) || v)];
    return String(v).includes('\n') ? [head, quoted(v, pad + '  ')] : [head + shown(v)];
  }).join('\n');
}
const PAGES = {
  decisions: d => '## ' + shown(d.q) + '\n\n' + [when(d.at), d.phone && '在手机上定的', d.feishu && '在飞书里定的'].filter(Boolean).join('，') + '\n\n'
    + d.options.map((o, i) => '- ' + (i === d.chosen ? '**' + shown(o) + '**（你选的）' : shown(o)) + (i === d.rec ? '（推荐）' : '')).join('\n') + (d.said ? '\n\n你的原话：' + shown(d.said) : ''),
  memory: m => '- ' + shown(m.text) + [m.pinned && '（置顶）', m.archived && '（归档）'].filter(Boolean).join(''),
  chat: m => '### ' + ({ user: '你', coord: '总管', system: '软件' }[m.from] || shown(m.from || m.role || '')) + '　' + when(m.at) + '\n\n' + quoted(m.text || ''),
  files: f => '- ' + shown(f.id) + '（' + f.bytes + ' 字节）',
  works: w => '## ' + shown(w.title) + '\n\n' + [when(w.at), w.text && shown(w.text)].filter(Boolean).join('　') + '\n\n'
    + (w.files.length ? w.files.map(f => '- [' + shown(f) + '](' + f.split('/').map(encodeURIComponent).join('/') + ')').join('\n') : '没有能直接收进来的文件，原因见 README.md。')
    + (w.online ? '\n\n这件网页自己会去网上取东西，断网时可能显示不全。' : '') + (w.hidden ? '\n\n里面有内容被隐藏过，和项目里的原件不完全一样。' : ''),
};
const general = e => { const { id, title, ...rest } = e; return '## ' + shown(title || e.name || id) + '\n\n' + outlineOf(rest); };
const CLOSE = new Set(['memory', 'files']);   // one line each
const pageOf = section => doc => '# ' + TITLES[section] + '\n\n' + (doc.entries.length ? doc.entries.map(PAGES[section] || general).join(CLOSE.has(section) ? '\n' : '\n\n') : '没有记录。');

function readme(manifest) {
  const { project, exportedAt, redacted, sections, omitted } = manifest;
  return ['# ' + shown(project.name) + ' · 项目归档', '导出时间：' + when(Date.parse(exportedAt)) + '。这份归档不需要联网，也不需要装 Super Agent。',
    redacted ? '这是脱敏版：密钥、本机路径、邮箱、手机号、内网地址都已换成占位文字，图片、PDF 这类没法检查文字的文件没有收。网页作品可能因此打不开。'
      : '这是原样版：认得出的密钥已经隐藏，本机路径、邮箱这些都还在。要给别人看，请另外导出脱敏版。',
    '软件认得常见的密钥写法和「密码：…」这样的写法。用别的话说出来的口令认不出来，发给别人之前请自己再看一眼。',
    '## 里面有什么', sections.map(s => '- [' + s.title + '](' + s.section + '.md)：' + s.count + ' 条').join('\n'),
    '`data/` 里是同样的内容，给程序读，格式写在 `schema.json`。`manifest.json` 记着每个文件的大小和 SHA-256，可以用来核对有没有缺损。',
    '## 没有收进来的', omitted.length ? omitted.map(o => '- ' + shown(o.what) + '：' + shown(o.why)).join('\n') : '没有。',
    '项目文件夹只列了文件名，聊天里的附件也没有收，它们都还在你的电脑上。'].join('\n\n') + '\n';
}

// ---- 格式 ---------------------------------------------------------------------------------------------------------------------------
const text = { type: 'string' }, count = { type: 'integer', minimum: 0 }, list = items => ({ type: 'array', items });
const shape = (properties, required = Object.keys(properties)) => ({ type: 'object', properties, required });
const head = { schema: { const: SCHEMA }, schemaVersion: { const: SCHEMA_VERSION }, exportedAt: { type: 'string', pattern: '^\\d{4}-\\d\\d-\\d\\dT[\\d:.]+Z$' }, redacted: { type: 'boolean' } };
const ENTRIES = {
  decisions: shape({ id: text, q: text, options: list(text), chosen: count, at: { type: 'number' } }),
  memory: shape({ id: text, text, archived: { type: 'boolean' }, pinned: { type: 'boolean' } }),
  chat: shape({ id: text, text, at: { type: 'number' }, from: text }),
  works: shape({ id: text, kind: { enum: ['web', 'doc', 'chart', 'design'] }, title: text, at: { type: 'number' }, files: list(text) }),
  files: shape({ id: text, bytes: count }),
  tasks: shape({ id: text, title: text, task: { type: 'object' } }),
  evidence: { ...shape({ id: text, title: text }), minProperties: 3 },
  floors: shape({ id: text }),
};
const sectionSchema = section => ({ ...shape({ ...head, section: { const: section }, project: shape({ name: text }), count, entries: list(ENTRIES[section]) }), additionalProperties: false });
const archiveSchema = () => ({
  $schema: 'http://json-schema.org/draft-07/schema#', $id: 'urn:' + SCHEMA + ':' + SCHEMA_VERSION, title: 'Super Agent 项目归档',
  oneOf: [{ $ref: '#/definitions/manifest' }, ...Object.keys(TITLES).map(s => ({ $ref: '#/definitions/' + s }))],
  definitions: {
    manifest: { ...shape({ ...head, project: shape({ name: text }), appVersion: text, sections: list(shape({ section: { enum: Object.keys(TITLES) }, title: text, count })),
      omitted: list(shape({ what: text, why: text })), files: list(shape({ path: text, bytes: count, sha256: { type: 'string', pattern: '^[0-9a-f]{64}$' } })) }), additionalProperties: false },
    ...Object.fromEntries(Object.keys(TITLES).map(s => [s, sectionSchema(s)])),
  },
});

// ---- 打包 ---------------------------------------------------------------------------------------------------------------------------
const sha256 = data => createHash('sha256').update(data).digest('hex');
// Is every file the manifest names there, unchanged, and nothing else? files: Map of name → Buffer.
function verify(files) {
  const manifest = JSON.parse(files.get('manifest.json'));
  if (manifest.schema !== SCHEMA || manifest.schemaVersion !== SCHEMA_VERSION) throw Error('不认识这份归档的版本');
  const named = new Set(['manifest.json', ...manifest.files.map(f => f.path)]);
  for (const f of manifest.files) {
    const data = files.get(f.path);
    if (!data || data.length !== f.bytes || sha256(data) !== f.sha256) throw Error('归档不完整：' + f.path);
  }
  for (const name of files.keys()) if (!named.has(name)) throw Error('归档里多出了文件：' + name);
  return manifest;
}
// The last look at what is really about to be written. Any finding stops the export; the message names the file and the kind, never the text.
function assertSafe(files, { redact, terms }) {
  const refuse = (name, kind) => { throw Error('归档没有导出：' + (/^[\w./-]+$/.test(name) && !privateFile(name) ? name : '有一个文件') + ' 里还查得到' + kind); };
  for (const [name, data] of files) {
    if (typeof data !== 'string' && !scrubText(data)) { if (redact) refuse(name, '没法检查的内容'); continue; }
    const text = data.toString('utf8'), low = text.toLowerCase();
    const strings = new Set();
    let named = false;   // { "password": "…" }
    if (name.endsWith('.json')) {
      try { JSON.parse(text, (k, v) => { strings.add(k); if (typeof v === 'string') strings.add(v); named ||= barePassword(k, v); return v; }); } catch { strings.clear(); /* a work's own file, not JSON after all */ }
    }
    // The app's own pages and lists come from what was just checked; a checksum may well hold eleven digits that look like a telephone.
    const look = /^(?:data|works)\//.test(name) ? s => dirty(s, { redact, terms, code: name.startsWith('works/') }) : hasKey;
    if (named || (strings.size ? [...strings] : [text]).some(look)) refuse(name, redact ? '密钥或私人路径' : '密钥');
    if (redact && terms.some(t => low.includes(t.toLowerCase()))) refuse(name, '私人路径');
  }
  if (redact) assertArchiveClean(files);
}

// source: what project-records.js reads (one project). delivered(folder): works.js `delivered`. → { zip, files, manifest }
async function build({ source, delivered = async () => [], redact = false, home, appVersion = '', now = new Date(), signal }) {
  const name = path.basename(source.folder) || source.folder, how = { redact, terms: placesOf(source.folder, home) };
  const omitted = [], files = new Map();
  const found = await collect(source, delivered, omitted, signal);
  found.works = packWorks(found.works, how, files, omitted);
  const base = { schema: SCHEMA, schemaVersion: SCHEMA_VERSION, exportedAt: now.toISOString(), redacted: redact, project: { name } };
  const sections = [];
  for (const [section, title] of Object.entries(TITLES)) {
    const entries = found[section], doc = { ...base, section, count: entries.length, entries }, json = 'data/' + section + '.json', md = section + '.md';
    const scrub = value => cleanedRecord(value, how);
    let pair;
    if (redact) pair = checkedPair(json, md, doc, pageOf(section), { extraSensitive: how.terms, scrub });
    else { const safe = scrub(doc); pair = new Map([[json, JSON.stringify(safe, null, 2) + '\n'], [md, pageOf(section)(safe) + '\n']]); }   // checkedPair takes paths out too
    for (const [file, data] of pair) files.set(file, Buffer.from(data));
    sections.push({ section, title, count: entries.length });
  }
  const manifest = cleanedRecord({ ...base, appVersion, sections, omitted }, how);
  files.set('README.md', Buffer.from(readme(manifest)));
  files.set('schema.json', Buffer.from(JSON.stringify(archiveSchema(), null, 2) + '\n'));
  manifest.files = [...files].map(([file, data]) => ({ path: file, bytes: data.length, sha256: sha256(data) }));
  files.set('manifest.json', Buffer.from(JSON.stringify(manifest, null, 2) + '\n'));
  signal?.throwIfAborted();
  assertSafe(files, how);
  verify(files);
  const first = ['README.md', 'manifest.json', 'schema.json'];
  const order = [...first, ...[...files.keys()].filter(f => !first.includes(f))];
  return { zip: createZip(order.map(file => ({ name: file, data: files.get(file) })), { now }), files, manifest };
}

// sourceOf(folder) → the reader's source; known(folder): is it one of the person's projects.
function register({ handle, dialog, getWindow, documents, known, sourceOf, delivered, appVersion = '' }) {
  let busy = false;
  handle('project:export', async (folder, redact) => {
    if (!known(folder)) throw new Error('refused');
    if (busy) throw new Error('上一份归档还在导出，好了再导这一份');
    busy = true;
    try {
      const day = new Date().toLocaleDateString('sv');   // 2026-12-29
      const pick = await dialog.showSaveDialog(getWindow(), { title: redact === true ? '导出脱敏的项目归档' : '导出项目归档', buttonLabel: '导出',
        defaultPath: path.join(documents(), safeName(path.basename(folder), '项目') + (redact === true ? ' 归档 脱敏 ' : ' 归档 ') + day + '.zip'), filters: [{ name: 'ZIP', extensions: ['zip'] }] });
      if (pick.canceled || !pick.filePath) return { saved: null };
      const { zip, manifest } = await build({ source: await sourceOf(folder), delivered, redact: redact === true, appVersion });
      publish(path.dirname(pick.filePath), path.basename(pick.filePath), zip);   // whole or not at all
      return { saved: path.basename(pick.filePath), omitted: manifest.omitted.length };
    } finally { busy = false; }
  });
}

module.exports = { build, verify, register, SCHEMA, SCHEMA_VERSION };

'use strict';
const { createHash } = require('node:crypto');
const share = require('./share');
const { safeRelative } = require('./workspace');

const MAX_DIFF = 24000;
const cache = new Map();
function clean(text) {
  const raw = String(text || '');
  const checked = share.scrub({ files: { 'report.txt': Buffer.from(raw).toString('base64') } });
  return Buffer.from(checked.files['report.txt'] || '', 'base64').toString()
    .replace(/(?:\/(?:Users|home)\/|[A-Za-z]:\\Users\\)[^\s"'<>]+/gi, '[本地路径]');
}
// Only the worker can attest to a quotation from the exact commit under independent review.
async function verifyReview(output, ws, commit) {
  const start = '<<<REVIEW_JSON', end = 'REVIEW_JSON>>>';
  const a = output.lastIndexOf(start), b = output.indexOf(end, a + start.length);
  if (a < 0 || b < 0) return output;
  let data;
  try { data = JSON.parse(output.slice(a + start.length, b)); } catch { return output; }
  if (!Array.isArray(data?.constraints)) return output;
  const files = new Map();
  for (const row of data.constraints.slice(0, 48)) {
    if (!row || typeof row !== 'object') continue;
    delete row.verified;
    if (row.result !== 'pass' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) continue;
    const rel = row.file, quote = row.quote;
    if (!safeRelative(rel) || share.privateFile(rel) || typeof quote !== 'string' || !quote.trim() || quote.length > 600) continue;
    if (!files.has(rel)) {
      let body = '';
      try {
        const size = Number(await ws.git(['cat-file', '-s', commit + ':' + rel]));
        if (size > 0 && size <= 1024 * 1024) body = (await ws.blob(commit, rel)).toString('utf8');
      } catch { /* The cited file is absent in this version. */ }
      files.set(rel, body);
    }
    row.verified = files.get(rel).includes(quote);
  }
  return output.slice(0, a + start.length) + '\n' + JSON.stringify(data) + '\n' + output.slice(b);
}

async function changes(ws, commits, base, offset = 0) {
  const files = new Set(), patches = [];
  let position = 0, more = false, shortened = false;
  const limit = offset + MAX_DIFF;
  for (const commit of [...new Set(commits)]) {
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commit)) throw new Error('版本不对');
    const parent = base || (await ws.git(['rev-parse', '--verify', commit + '^1'])).trim();
    if (!/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(parent)) throw new Error('版本不对');
    const paths = await ws.git(['diff', '--name-only', '--no-renames', '-z', parent, commit]);
    for (const rel of paths.split('\0').filter(Boolean)) {
      if (!safeRelative(rel) || share.privateFile(rel)) continue;
      files.add(rel);
      if (position >= limit) { more = true; continue; }
      let raw;
      try { raw = await ws.diff(parent, commit, rel, { maxBuffer: 512 * 1024 }); }
      catch { shortened = true; raw = '该文件的 diff 无法预览。'; }
      const safe = /-----BEGIN .*PRIVATE KEY|^Binary files /m.test(raw) ? '[私密或二进制文件，已省略]' : clean(raw);
      const head = '版本 ' + commit.slice(0, 8) + ' · ' + rel + '\n';
      const patch = (position ? '\n\n' : '') + head + safe;
      patches.push(patch.slice(Math.max(0, offset - position), limit - position));
      position += patch.length;
      more ||= position > limit;
    }
  }
  return { files: [...files], diff: patches.join(''), shortened, next: more ? limit : null };
}
function revision(source) {
  return createHash('sha256').update(JSON.stringify([source.base, source.commits])).digest('hex');
}
async function nextDiff(ws, source, token, offset) {
  if (!source || revision(source) !== token || !Number.isSafeInteger(offset) || offset < MAX_DIFF || offset % MAX_DIFF !== 0)
    throw new Error('汇报版本已变化，请重新打开');
  const { diff, next } = await changes(ws, source.commits, source.base, offset);
  return { diff, next };
}
async function attachReports(state, ws, github) {
  for (const m of state?.modules || []) {
    const source = m.professional;
    if (!source) continue;
    const key = ws.root + '\0' + (source.base || '') + '\0' + source.commits.join(',');
    let result = cache.get(key);
    if (!result) {
      result = changes(ws, source.commits, source.base);
      if (cache.size >= 64) cache.delete(cache.keys().next().value);
      cache.set(key, result);
    }
    let patch;
    try { patch = await result; } catch {
      cache.delete(key);
      patch = { files: (m.files || []).filter(f => safeRelative(f) && !share.privateFile(f)), diff: '暂时读不到这个模块的版本记录。', shortened: false };
    }
    const pr = github?.pr?.url;
    const report = { ...patch, revision: revision(source), pr: /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/\d+$/.test(pr || '') ? pr : null };
    for (const k of ['summary', 'added', 'changed', 'removed', 'covered', 'uncovered', 'automated']) report[k] = clean(source[k]);
    m.professional = report;
  }
}
module.exports = { attachReports, nextDiff, verifyReview, cleanReportText: clean };

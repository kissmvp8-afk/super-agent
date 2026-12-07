import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build, checkFile } from '../build-index.mjs';
import { assess, review, LABEL } from '../review-submission.mjs';
import c from '../submission.cjs';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : v && typeof v === 'object'
  ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
const info = type => ({ type, problem: '避免重复处理同一输入。', reproduction: '连续提交相同输入两次，检查只生成一条结果。' });
function sample(type, submission = info(type)) {
  if (type === 'lesson') {
    const text = '相同输入使用稳定编号，重复提交前先查询结果。';
    return { filename: 'lessons/' + sha(text).slice(0, 20) + '.md', status: 'added', raw: Buffer.from(c.block(submission) + '\n\n' + text + '\n') };
  }
  let base, id;
  if (type === 'module') {
    base = { format: 1, name: '稳定编号', summary: '避免重复提交', tags: [], criteria: ['相同输入只保存一次'], files: { 'index.js': Buffer.from('export const id = x => x;').toString('base64') } };
    id = 'm-' + sha(canonical(base)).slice(0, 16);
  } else {
    base = { ai: null, name: '一致性检查专家', prompt: '检查编号是否稳定，并用重复输入核对结果。', steps: ['review'], summary: '检查重复提交' };
    id = 'r-' + sha(JSON.stringify(base)).slice(0, 16);
    base.format = 1;
  }
  return { filename: (type === 'module' ? 'modules/' : 'roles/') + id + '.json', status: 'added', raw: Buffer.from(JSON.stringify({ ...base, id, submission })) };
}
for (const type of Object.keys(c.TYPES)) {
  test(type + ': indexed with the submission; missing each required field names the field', () => {
    const file = sample(type);
    assert.deepEqual(checkFile(file.filename, file.raw).submission, info(type));
    assert.equal(assess([file], c.prBody(file.filename, info(type), ''), true).errors.length, 0);
    for (const field of Object.keys(c.FIELDS)) for (const blank of [undefined, '', '   ']) {
      const incomplete = { ...info(type), [field]: blank }, bad = sample(type, incomplete);
      const result = assess([bad], c.prBody(file.filename, incomplete, ''), true);
      assert.ok(result.errors.some(e => e.field === field && e.reason.includes(c.FIELDS[field])), field);
    }
    assert.ok(assess([file], '', true).errors.some(e => e.field === 'pr'));
    assert.ok(assess([file], c.prBody(file.filename, { ...info(type), problem: '不一样' }, ''), true).errors.some(e => e.field === 'pr'));
    const wrongType = sample(type, { ...info(type), type: 'other' });
    assert.ok(assess([wrongType], '', true).errors.some(e => e.field === 'type'));
  });
}
test('all three kinds appear in the built directory; symlinks and malformed files cannot enter', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'public-library-'));
  try {
    for (const dir of ['modules', 'roles', 'lessons']) fs.mkdirSync(path.join(root, dir));
    for (const type of Object.keys(c.TYPES)) { const f = sample(type); fs.writeFileSync(path.join(root, f.filename), f.raw); }
    const index = build(root);
    for (const directory of ['modules', 'roles', 'lessons']) assert.equal(index[directory].length, 1);
    fs.symlinkSync('../index.json', path.join(root, 'modules', 'm-0000000000000000.json'));
    assert.throws(() => build(root), /链接/);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});
test('gate refuses unsafe paths, overwrites, bad content, secrets and PR text injection', () => {
  const file = sample('module'), body = c.prBody(file.filename, info('module'), '');
  for (const status of ['modified', 'removed', 'renamed']) assert.match(assess([{ ...file, status }], body, true).errors[0].reason, /新增/);
  assert.equal(assess([{ ...file, filename: '.github/workflows/evil.yml' }], '', true).errors[0].field, 'path');
  assert.equal(assess([{ ...file, filename: 'README.md' }], '', false).errors.length, 0, 'maintainer code changes are allowed, not submissions');
  const secret = sample('role', { ...info('role'), problem: 'token="abcd1234567890"' });
  assert.ok(assess([secret], c.prBody(secret.filename, info('role'), ''), true).errors.some(e => e.field === 'content'));
  const dangerous = { ...info('lesson'), problem: '<!-- text -->\n$(whoami)' };
  assert.deepEqual(c.blocks(c.block(dangerous)), [dangerous]);
});
test('trusted gate publishes structured reasons, marks the exact head, removes stale review label; no AI or contributor code runs', async () => {
  const file = sample('module'), calls = [], head = 'a'.repeat(40);
  let body = '', labels = [{ name: LABEL }], changedHead = false;
  const pr = () => ({ state: 'open', head: { sha: changedHead ? 'b'.repeat(40) : head, repo: { full_name: 'alice/Yu-Gong' } }, body, changed_files: 1 });
  const api = async (endpoint, method = 'GET', value) => {
    calls.push({ endpoint, method, value });
    if (method !== 'GET') return {};
    if (endpoint.endsWith('/pulls/7')) return pr();
    if (endpoint.includes('/files?')) return [{ filename: file.filename, status: 'added', sha: 'blob' }];
    if (endpoint.endsWith('/git/blobs/blob')) return { encoding: 'base64', size: file.raw.length, content: file.raw.toString('base64') };
    if (endpoint.includes('/comments?')) return [];
    if (endpoint.endsWith('/issues/7/labels')) return labels;
    if (endpoint.includes('/labels?')) return [{ name: LABEL }];
    throw new Error(endpoint);
  };
  const args = { api, repo: 'owner/Yu-Gong', number: 7 };
  assert.equal((await review(args)).state, 'rejected');
  assert.ok(calls.some(c => c.method === 'DELETE' && c.endpoint.endsWith('/' + LABEL)));
  const posted = calls.find(c => c.value?.body);
  assert.equal(c.blocks(posted.value.body, c.FEEDBACK)[0].errors[0].field, 'pr');
  assert.ok(calls.some(c => c.endpoint.endsWith('/statuses/' + head) && c.value.state === 'failure'));
  calls.length = 0; labels = []; body = c.prBody(file.filename, info('module'), '');
  assert.equal((await review(args)).state, 'ready');
  assert.ok(calls.some(c => c.value?.labels?.includes(LABEL)));
  calls.length = 0;
  let reads = 0;
  await review({ ...args, api: async (...params) => { const v = await api(...params); if (params[0].endsWith('/pulls/7') && ++reads === 1) changedHead = true; return v; } });
  assert.ok(calls.filter(c => c.method !== 'GET').every(c => c.value?.state === 'pending'), 'stale report cannot label, pass, or comment on a newer head');
  changedHead = false; labels = [{ name: LABEL }]; calls.length = 0;
  await assert.rejects(review({ ...args, api: async (...params) => { if (params[0].endsWith('/git/blobs/blob')) throw new Error('network down'); return api(...params); } }), /network down/);
  assert.ok(calls.some(c => c.method === 'DELETE' && c.endpoint.endsWith('/' + LABEL)), 'a failed read removes a prior ready invitation');
  assert.ok(!calls.some(c => c.value?.state === 'success'));
});
test('workflow uses trusted base with no credentials persisted; untrusted tests have read-only token', () => {
  const file = new URL('../workflows/modules.yml', import.meta.url);
  const workflow = fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : fs.readFileSync(new URL('../.github/workflows/modules.yml', import.meta.url), 'utf8');
  assert.match(workflow, /ref: \$\{\{ github.event.pull_request.base.sha \}\}/);
  assert.match(workflow, /persist-credentials: false/);
  assert.match(workflow, /pull_request_target/);
  assert.doesNotMatch(workflow, /pull_request.head.sha/);
});

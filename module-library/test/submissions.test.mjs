import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build, checkFile } from '../build-index.mjs';
import { assess, review, pullsFor, LABEL } from '../review-submission.mjs';
import c from '../submission.cjs';
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const canonical = v => Array.isArray(v) ? '[' + v.map(canonical).join(',') + ']' : v && typeof v === 'object'
  ? '{' + Object.keys(v).sort().map(k => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}' : JSON.stringify(v);
const info = type => ({ type, problem: '避免重复处理同一输入。', reproduction: '连续提交相同输入两次，检查只生成一条结果。' });
function sample(type, submission = info(type)) {
  if (type === 'lesson') {
    const text = '# 重复提交的稳定编号\n\n## 触发场景\n同一输入被提交两次。\n\n## 常见误区\n- 每次生成新编号。\n\n## 正确做法\n1. 相同输入使用稳定编号，重复提交前先查询结果。\n\n## 验证标准\n- 连续提交两次只保存一条。';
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
const titled = (type, n = 1) => c.titleFor(type, n, '稳定编号');
for (const type of Object.keys(c.TYPES)) {
  test(type + ': indexed with the submission; missing each required field names the field', () => {
    const file = sample(type);
    assert.deepEqual(checkFile(file.filename, file.raw).submission, info(type));
    assert.deepEqual(assess([file], c.prBody(file.filename, info(type), ''), true, titled(type)).errors, []);
    for (const field of Object.keys(c.FIELDS)) for (const blank of [undefined, '', '   ']) {
      const incomplete = { ...info(type), [field]: blank }, bad = sample(type, incomplete);
      const result = assess([bad], c.prBody(file.filename, incomplete, ''), true, titled(type));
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
    const titled = (type, n = 1) => c.titleFor(type, n, '稳定编号');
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
  let body = '', title = titled('module'), labels = [{ name: LABEL }], changedHead = false;
  const pr = () => ({ state: 'open', title, head: { sha: changedHead ? 'b'.repeat(40) : head, repo: { full_name: 'alice/Yu-Gong' } }, body, changed_files: 1 });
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
  title = '新模块 ' + file.filename;
  assert.equal((await review(args)).state, 'rejected', 'the old app title is refused with the expected format');
  assert.match(c.blocks(calls.filter(c => c.value?.body).pop().value.body, c.FEEDBACK)[0].errors[0].reason, /\[模块\] /);
  calls.length = 0; title = titled('module');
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
const workflowFile = name => {
  const file = new URL('../workflows/' + name, import.meta.url);
  const text = fs.readFileSync(fs.existsSync(file) ? file : new URL('../.github/workflows/' + name, import.meta.url), 'utf8');
  return text.split('\n').filter(line => !/^\s*#/.test(line)).join('\n');
};
test('share check runs from the trusted default branch via workflow_run; PR runs only get a read-only token', () => {
  const tests = workflowFile('modules.yml');
  const gate = workflowFile('submission.yml');
  // GitHub blocks pull_request_target in public repositories by default (2026-12-02): every run was a startup_failure.
  assert.doesNotMatch(tests + gate, /pull_request_target/);
  assert.match(tests, /^name: public-library$/m);
  assert.match(tests, /types: \[opened, synchronize, reopened, edited\]/);
  assert.doesNotMatch(tests.slice(tests.indexOf('\n  test:'), tests.indexOf('\n  index:')), /write/, 'contributor code never gets a write token');
  assert.match(gate, /workflows: \[public-library\]/);
  assert.match(gate, /^permissions: \{\}$/m);
  assert.match(gate, /ref: \$\{\{ github.event.repository.default_branch \}\}/);
  assert.match(gate, /persist-credentials: false/);
  assert.doesNotMatch(gate, /ref:.*head|head\.sha|repository:/, 'never check out the contributor head');
});

test('workflow_run finds the open PRs for the run head, including forks', async () => {
  const repo = 'o/r';
  const pulls = [
    { number: 3, head: { sha: 'aaa' }, base: { repo: { full_name: repo } } },
    { number: 4, head: { sha: 'bbb' }, base: { repo: { full_name: repo } } },
    { number: 5, head: { sha: 'aaa' }, base: { repo: { full_name: 'other/r' } } },
  ];
  const seen = [];
  const api = async endpoint => { seen.push(endpoint); return endpoint.startsWith('/repos/o/r/pulls?') ? pulls : []; };
  assert.deepEqual(await pullsFor({ api, repo, event: { workflow_run: { event: 'pull_request', head_sha: 'aaa', pull_requests: [] } } }), [3]);
  assert.deepEqual(await pullsFor({ api, repo, event: { workflow_run: { event: 'push', head_sha: 'aaa' } } }), []);
  assert.deepEqual(await pullsFor({ api, repo, event: { pull_request: { number: 9 } } }), [9]);
  assert.equal(seen.length, 1);
});

test('lesson body must be a # title plus the four fixed sections, in order and non-empty', () => {
  const good = sample('lesson');
  assert.doesNotThrow(() => checkFile(good.filename, good.raw));
  const body = c.readLesson(good.raw.toString()).text;
  const lesson = text => ({ filename: 'lessons/' + sha(text).slice(0, 20) + '.md', status: 'added', raw: Buffer.from(c.lessonFile(text, info('lesson'))) });
  const cases = {
    '没有标题': body.replace(/^# .*\n\n/, ''),
    '缺一节': body.replace(/## 常见误区[\s\S]*?(?=## 正确做法)/, ''),
    '顺序错': body.replace('## 触发场景', '## 临时').replace('## 验证标准', '## 触发场景').replace('## 临时', '## 验证标准'),
    '多一节': body + '\n\n## 参考资料\n- 无',
    '空节': body.replace('同一输入被提交两次。', ''),
    '标题后有杂文': body.replace('\n\n## 触发场景', '\n\n前言\n\n## 触发场景'),
    '纯文本': '相同输入使用稳定编号。',
  };
  for (const [name, text] of Object.entries(cases)) {
    const f = lesson(text);
    assert.throws(() => checkFile(f.filename, f.raw), /经验/, name);
    const result = assess([f], c.prBody(f.filename, info('lesson'), ''), true, titled('lesson'));
    assert.ok(result.errors.some(e => e.field === 'content'), name);
  }
  const fenced = lesson(body.replace('1. 相同输入', '```sh\n# 这是注释，不是标题\n```\n1. 相同输入'));
  assert.doesNotThrow(() => checkFile(fenced.filename, fenced.raw), 'a # line inside a code block is not a heading');
});
test('one kind per PR, at most 20 files, title tag and count must match', () => {
  const lessons = n => Array.from({ length: n }, (_, i) => {
    const text = c.readLesson(sample('lesson').raw.toString()).text.replace('同一输入', '第 ' + i + ' 个输入');
    return { filename: 'lessons/' + sha(text).slice(0, 20) + '.md', status: 'added', raw: Buffer.from(c.lessonFile(text, info('lesson'))) };
  });
  const bodyOf = files => files.map(f => c.prBody(f.filename, f.filename.startsWith('lessons/') ? info('lesson') : info('module'), '')).join('\n');
  const three = lessons(3);
  assert.deepEqual(assess(three, bodyOf(three), true, '[经验×3] 稳定编号').errors, []);
  for (const bad of ['[经验] 稳定编号', '[经验×2] 稳定编号', '[模块×3] 稳定编号', '经验×3 稳定编号', '[经验×3]稳定编号', '', undefined, '[经验×3] ' + '长'.repeat(61)]) {
    assert.ok(assess(three, bodyOf(three), true, bad).errors.some(e => e.field === 'title'), String(bad));
  }
  assert.ok(assess([three[0]], bodyOf([three[0]]), true, '[经验×1] 稳定编号').errors.some(e => e.field === 'title'), 'a single file has no ×1');
  const mixed = [three[0], sample('module')];
  assert.ok(assess(mixed, bodyOf(mixed), true, '[经验×2] 稳定编号').errors.some(e => e.field === 'kind'));
  const many = lessons(21);
  assert.ok(assess(many, bodyOf(many), true, '[经验×21] 稳定编号').errors.some(e => e.field === 'count'));
  assert.deepEqual(assess([{ filename: 'README.md', status: 'modified', raw: Buffer.alloc(0) }], '', false, '改文档').errors, [], 'maintainer code PRs keep their own titles');
});
test('the directory tells a planning AI what each role and lesson is for, without changing any id', () => {
  const expert = { templates: ['writing', 'nope', 'research'], triggers: ['审稿', '审稿', 'x'.repeat(21), '临床试验', 'a', 'b', 'c', 'd', 'e', 'f', 'g'] };
  const base = { ai: null, name: '临床审稿', prompt: 'Super Agent 专家 v1 ' + JSON.stringify(expert), steps: ['review'], summary: '专家公寓 · 1 · v1' };
  const id = 'r-' + sha(JSON.stringify(base)).slice(0, 16);
  const role = checkFile('roles/' + id + '.json', Buffer.from(JSON.stringify({ ...base, format: 1, id, submission: info('role') })));
  assert.equal(role.id, id);
  assert.equal(role.summary, base.summary);
  assert.equal(role.description, info('role').problem);
  assert.deepEqual(role.tags, ['审稿', '临床试验', 'a', 'b', 'c', 'd', 'e', 'f']);
  assert.deepEqual(role.templates, ['writing', 'research']);
  const plain = sample('role'), entry = checkFile(plain.filename, plain.raw);
  assert.deepEqual([entry.tags, entry.templates], [[], []]);

  const old = sample('lesson'), lesson = checkFile(old.filename, old.raw);
  assert.equal(lesson.when, '同一输入被提交两次。');
  assert.deepEqual(lesson.tags, []);
  const tagged = sample('lesson', { ...info('lesson'), tags: ['重复提交', '幂等'] });
  assert.deepEqual(checkFile(tagged.filename, tagged.raw).tags, ['重复提交', '幂等']);
  assert.deepEqual(assess([tagged], c.prBody(tagged.filename, { ...info('lesson'), tags: ['重复提交', '幂等'] }, ''), true, titled('lesson')).errors, []);
  assert.ok(assess([tagged], c.prBody(tagged.filename, info('lesson'), ''), true, titled('lesson')).errors.some(e => e.field === 'pr'));
  for (const tags of [['x'.repeat(21)], Array(9).fill(0).map((_, i) => 't' + i), ['a', 'a'], [''], 'a']) {
    assert.ok(c.issues({ ...info('lesson'), tags }, 'lesson').some(e => e.field === 'tags'), JSON.stringify(tags));
  }
  assert.ok(c.issues({ ...info('module'), tags: ['a'] }, 'module').some(e => e.field === 'submission'));
});

test('PR markers must be objects and correspond exactly to added shared files', () => {
  const file = sample('module'), good = c.prBody(file.filename, info('module'), ''), title = titled('module');
  const orphan = c.block({ file: 'modules/m-0000000000000000.json', submission: info('module') });
  assert.deepEqual(assess([file], good, true, title).errors, []);
  for (const invalid of [null, [], 123, true, 'not a descriptor', {}, { file: 1 }]) {
    const result = assess([file], good + '\n' + c.block(invalid), true, title);
    assert.ok(result.errors.some(e => e.file === 'PR' && e.field === 'submission'), JSON.stringify(invalid));
  }
  assert.ok(assess([file], good + '\n' + orphan, true, title).errors.some(e => e.field === 'submission'));
  assert.ok(assess([file], good + '\n' + good, true, title).errors.some(e => e.field === 'pr'));
  const code = [{ filename: 'README.md', status: 'modified', raw: Buffer.alloc(0) }];
  assert.ok(assess(code, orphan, false, '改文档').errors.some(e => e.field === 'submission'));
  assert.ok(assess(code, c.block(null), false, '改文档').errors.some(e => e.field === 'submission'));
  assert.deepEqual(assess(code, '普通维护说明', false, '改文档').errors, []);
});

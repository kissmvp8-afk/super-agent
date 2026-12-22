'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { PublicShares } = require('../src/public-shares');
const share = require('../src/share');
const lib = require('../src/library');
const contract = require('../src/public-submission');
const info = type => ({ type, problem: '避免重复提交', reproduction: '使用相同输入提交两次，检查只生成一份结果。' });
const role = lib.roleFile({ name: '核对员', summary: '查重复', steps: ['review'], prompt: '检查同一编号是否重复。', ai: null });
const pkg = lib.validatePackage({ format: 1, name: '编号', summary: '稳定编号', tags: [], criteria: ['编号保持稳定'], files: { 'id.js': Buffer.from('export const id = x => x;').toString('base64') } }, { withId: false });
const lesson = '# 重复提交产生两条结果\n\n## 触发场景\n同一输入被连续提交两次。\n\n## 常见误区\n- 每次提交都新建编号。\n\n## 正确做法\n1. 相同输入使用相同编号，提交前先查已有结果。\n\n## 验证标准\n- 连续提交两次只保存一份结果。';
const lessonCard = '<<<LESSON_JSON\n' + JSON.stringify({ title: '重复提交产生两条结果', trigger: '同一输入被连续提交两次。', pitfalls: '- 每次提交都新建编号。',
  practice: '1. 相同输入使用相同编号，提交前先查已有结果。', verify: '- 连续提交两次只保存一份结果。' }) + '\nLESSON_JSON>>>';
const ai = (type, explanation = '缺少复现步骤，已根据分享内容补齐。') => '<<<SUBMISSION_JSON\n' + JSON.stringify({ submission: info(type), explanation }) + '\nSUBMISSION_JSON>>>';
function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'public-shares-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
// A fake gh executable exercises the actual argument/file transport with no network or credentials.
function github(t) {
  const dir = fixture(t), stateFile = path.join(dir, 'state.json'), executable = path.join(dir, 'gh');
  const state = { files: {}, head: 'a'.repeat(40), comments: [], body: '', title: '', branch: '', creates: 0, calls: [] };
  fs.writeFileSync(stateFile, JSON.stringify(state));
  fs.writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs'), stateFile = ${JSON.stringify(stateFile)};
const s = JSON.parse(fs.readFileSync(stateFile)), a = process.argv.slice(2);
s.calls.push(a);
let result = '';
if (a[0] === 'auth' || a[0] === 'repo') {}
else if (a[0] === 'pr' && a[1] === 'create') { console.error('the title must not be on a command line'); process.exit(1); }
else if (a[0] === 'api' && a[2] === 'POST' && a[3].endsWith('/pulls')) { s.creates++; const v=JSON.parse(fs.readFileSync(a[a.indexOf('--input')+1])); s.body=v.body; s.title=v.title; result='https://github.com/kissmvp8-afk/Yu-Gong/pull/7'; }
else if (a[0] === 'pr' && a[1] === 'edit') { console.error('Projects classic is deprecated'); process.exit(1); }
else if (a[0] === 'api' && a[1] === 'user') result = 'alice';
else if (a[0] === 'api' && String(a[1]).includes('/comments?')) result = JSON.stringify(s.comments);
else if (a[0] === 'api' && a[1] === '-X') {
  if(a[2] === 'PATCH') { const v=JSON.parse(fs.readFileSync(a[a.indexOf('--input')+1])); s.body=v.body; s.title=v.title; }
  else if(a[2] === 'POST') s.branch=a[a.indexOf('-f')+1].slice('ref=refs/heads/'.length);
  else { const v=JSON.parse(fs.readFileSync(a[a.indexOf('--input')+1])); s.files[a[3]]={content:v.content,sha:require('node:crypto').createHash('sha1').update('blob '+Buffer.from(v.content,'base64').length+'\\0').update(Buffer.from(v.content,'base64')).digest('hex')}; s.head='b'.repeat(40); }
} else if(a[1].includes('/git/ref/')) result='a'.repeat(40);
else if(a[1].includes('/pulls/')) result=JSON.stringify({state:'open',merged_at:null,body:s.body,head:{sha:s.head,ref:s.branch,repo:{full_name:'alice/Yu-Gong'}}});
else if(a[1].includes('/contents/')) { const f=s.files[a[1].split('?')[0]]; result=JSON.stringify({sha:f.sha,encoding:'none',content:''}); }
else { console.error('Unexpected gh: '+a); process.exit(1); }
fs.writeFileSync(stateFile,JSON.stringify(s)); console.log(result);
`, { mode: 0o755 });
  return { dir, read: () => JSON.parse(fs.readFileSync(stateFile)), write: v => fs.writeFileSync(stateFile, JSON.stringify(v)),
    options: { resolve: async () => ({ file: executable, shell: false, path: process.env.PATH }), sleep: async () => {} } };
}

test('client/server fixed contract is byte-for-byte the same', () => {
  assert.equal(fs.readFileSync(path.join(__dirname, '../src/public-submission.js'), 'utf8'), fs.readFileSync(path.join(__dirname, '../../module-library/submission.cjs'), 'utf8'));
});

test('AI generates strict metadata from sanitized material; missing fields and private data cannot upload', async t => {
  const prompts = [], dir = fixture(t);
  const manager = new PublicShares(path.join(dir, 'shares.json'), { runAi: async p => { prompts.push(p); return ai('module'); }, transport: {}, confirm: async () => true });
  assert.deepEqual((await manager.prepare('module', pkg)).submission, info('module'));
  assert.match(prompts[0], /export const id/);
  await assert.rejects(manager.prepare('role', { ...role, prompt: 'password="hunter2hunter2"' }), /先完成脱敏/);
  assert.equal(prompts.length, 1, 'leftover secrets never enter the metadata AI prompt');
  assert.doesNotMatch(prompts[0], /工作目录|userData/);
  for (const response of ['bad', ai('role'), '<<<SUBMISSION_JSON {"submission":{"type":"module"},"explanation":"补齐"} SUBMISSION_JSON>>>',
    ai('module').replace('避免重复提交', 'password=\\"hunter2hunter2\\"')]) {
    manager.runAi = async () => response;
    await assert.rejects(manager.prepare('module', pkg));
  }
});

for (const [type, content] of [['module', pkg], ['role', role], ['lesson', lesson]]) test(type + ': actual upload -> deterministic gate -> index -> client download', { skip: process.platform === 'win32' }, async t => {
  const gh = github(t);
  const receipt = await ({ module: share.upload, role: share.uploadRole, lesson: share.uploadLesson })[type](content, { ...gh.options, submission: info(type) });
  const { assess } = await import(pathToFileURL(path.join(__dirname, '../../module-library/review-submission.mjs')));
  const result = assess([{ filename: receipt.item.file, status: 'added', raw: Buffer.from(receipt.item.content) }], gh.read().body, true, gh.read().title);
  assert.deepEqual(result.errors, []);
  assert.equal(gh.read().title, '[' + contract.TAGS[type] + '] ' + { module: '编号', role: '核对员', lesson: '重复提交产生两条结果' }[type]);
  assert.deepEqual(gh.read().body.match(/^## .+$/gm), ['## 交了什么', '## 逐份说明', '## 来源与许可', '## 脱敏确认']);
  assert.equal((gh.read().body.match(/^- \[x\] /gm) || []).length, share.CHECKLIST.length);
  const index = { format: 1, modules: [], roles: [], lessons: [] };
  index[{ module: 'modules', role: 'roles', lesson: 'lessons' }[type]].push(result.accepted[0]);
  const catalogue = new lib.PublicCatalog(path.join(gh.dir, 'cache'), { fetch: async url => ({ ok: true, arrayBuffer: async () => Buffer.from(url.endsWith('index.json') ? JSON.stringify(index) : receipt.item.content) }) });
  assert.equal((await catalogue.refresh()).refreshed, true);
  if (type === 'module') assert.deepEqual(await catalogue.get(content.id), content);
  if (type === 'role') assert.deepEqual(await catalogue.getRole(content.id), lib.validateRole(content));
  if (type === 'lesson') assert.deepEqual(await catalogue.getLesson(index.lessons[0].id), { text: lesson, submission: info(type) });
});

test('rejection -> AI explains and fills -> user approves -> same PR updated; restart and repeated refresh do not repeat AI', { skip: process.platform === 'win32' }, async t => {
  const gh = github(t), file = path.join(gh.dir, 'shares.json');
  let aiCalls = 0, approvals = 0;
  const services = { runAi: async () => { aiCalls++; return ai('role'); }, confirm: async (title, words) => { approvals++; assert.match(words, /怎么复现解决过程/); return true; },
    transport: { upload: (type, content, submission) => share.uploadRole(content, { ...gh.options, submission }),
      inspect: r => share.inspect(r, gh.options), resubmit: (r, v) => share.resubmit(r, v, gh.options) } };
  const manager = new PublicShares(file, services);
  await manager.upload('role', role, info('role'));
  const record = manager.records[0], remote = gh.read(), endpoint = 'repos/alice/Yu-Gong/contents/' + record.item.file;
  // A previously submitted description was incomplete. Reproduce the server's missing-field feedback.
  const raw = JSON.parse(record.item.content); delete raw.submission.reproduction;
  record.item.content = lib.canonical(raw); manager.save(); remote.files[endpoint].content = Buffer.from(record.item.content).toString('base64');
  remote.files[endpoint].sha = require('node:crypto').createHash('sha1').update('blob ' + Buffer.byteLength(record.item.content) + '\0').update(record.item.content).digest('hex');
  const report = { head: remote.head, bodyHash: contract.bodyHash(remote.body), state: 'rejected', errors: [{ file: record.item.file, field: 'reproduction', reason: '缺少「怎么复现解决过程」' }] };
  remote.comments = [{ user: { login: 'github-actions[bot]', type: 'Bot' }, body: contract.block(report, contract.FEEDBACK) }]; gh.write(remote);
  assert.equal((await manager.refresh())[0].repair.type, 'role');
  assert.match(manager.list()[0].message, /缺少复现步骤/);
  await manager.refresh(); assert.equal(aiCalls, 1);
  const restarted = new PublicShares(file, services); await restarted.refresh(); assert.equal(aiCalls, 1);
  assert.equal((await restarted.retry(record.url)).submitted, true);
  assert.equal(approvals, 1); assert.equal(gh.read().creates, 1);
  assert.ok(gh.read().calls.some(c => c[0] === 'api' && c[2] === 'PATCH' && c[3].endsWith('/pulls/7')));
  assert.ok(!gh.read().calls.some(c => c[0] === 'pr' && c[1] === 'edit'));
  const uploaded = JSON.parse(Buffer.from(gh.read().files[endpoint].content, 'base64').toString('utf8'));
  assert.deepEqual(uploaded, { ...role, submission: info('role') });
  assert.deepEqual(contract.blocks(gh.read().body)[0].submission, info('role'));
  await assert.rejects(restarted.retry(record.url), /待重交/);
});

test('spoofed or old-head feedback is ignored; manual file edits are not overwritten', { skip: process.platform === 'win32' }, async t => {
  const gh = github(t), receipt = await share.uploadRole(role, { ...gh.options, submission: info('role') });
  let remote = gh.read();
  const report = { head: 'c'.repeat(40), bodyHash: contract.bodyHash(remote.body), state: 'rejected', errors: [] };
  remote.comments = [{ user: { login: 'github-actions[bot]', type: 'Bot' }, body: contract.block(report, contract.FEEDBACK) },
    { user: { login: 'outsider', type: 'User' }, body: contract.block({ ...report, head: remote.head }, contract.FEEDBACK) }]; gh.write(remote);
  assert.equal((await share.inspect(receipt, gh.options)).state, 'checking');
  remote.comments[0].body = contract.block({ ...report, head: remote.head, bodyHash: 'old-body' }, contract.FEEDBACK);
  gh.write(remote);
  assert.equal((await share.inspect(receipt, gh.options)).state, 'checking', 'a body edit invalidates a report even when head is unchanged');
  remote.comments[0].body = contract.block({ ...report, head: remote.head }, contract.FEEDBACK);
  remote.files['repos/alice/Yu-Gong/contents/' + receipt.item.file].sha = 'manual-edit-sha';
  remote.files['repos/alice/Yu-Gong/contents/' + receipt.item.file].content = Buffer.from('hand edited').toString('base64'); gh.write(remote);
  await assert.rejects(share.resubmit(receipt, info('role'), gh.options), /已被修改/);
  assert.equal(gh.read().calls.filter(c => c[2] === 'PUT').length, 1, 'only initial upload wrote a file');
});

test('declining publication keeps the repair private; AI and transport errors propagate', async t => {
  const dir = fixture(t), manager = new PublicShares(path.join(dir, 'shares.json'), { runAi: async () => { throw new Error('budget exceeded'); }, transport: {}, confirm: async () => false });
  manager.records = [{ url: 'test', state: 'rejected', repair: info('role') }];
  assert.deepEqual(await manager.retry('test'), { submitted: false });
  await assert.rejects(manager.prepare('role', role), /budget exceeded/);
  assert.equal(manager.records[0].repair.type, 'role');
});

test('a one-line lesson is written out in the four fixed sections before sharing; bad AI output never reaches the dialog', async t => {
  const dir = fixture(t), prompts = [];
  const replies = [lessonCard, ai('lesson')];
  const manager = new PublicShares(path.join(dir, 'shares.json'), { runAi: async p => { prompts.push(p); return replies.shift(); }, transport: {}, confirm: async () => true });
  const prepared = await manager.prepare('lesson', '相同输入使用相同编号，提交前先查已有结果。');
  assert.equal(prepared.lesson, lesson);
  assert.deepEqual(contract.lessonIssues(prepared.lesson), []);
  assert.deepEqual(prepared.submission, info('lesson'));
  assert.match(prompts[0], /LESSON_JSON/); assert.match(prompts[1], /触发场景/);
  // An already shaped lesson (a repair) is not rewritten.
  manager.runAi = async () => ai('lesson');
  assert.equal((await manager.prepare('lesson', lesson)).lesson, undefined);
  const card = v => '<<<LESSON_JSON\n' + JSON.stringify(v) + '\nLESSON_JSON>>>';
  const good = { title: '主题', trigger: '场景', pitfalls: '- 误区', practice: '1. 做法', verify: '- 标准' };
  // Headings or fences written by the AI become plain text; private paths are masked; secrets and missing parts are refused.
  manager.runAi = async p => p.includes('LESSON_JSON') ? card({ ...good, practice: '## 正确做法\n```\n1. 先查 /Users/alice/data/a.csv' }) : ai('lesson');
  const masked = (await manager.prepare('lesson', '先查已有结果再提交。')).lesson;
  assert.deepEqual(contract.lessonIssues(masked), []);
  assert.doesNotMatch(masked, /alice|```/);
  for (const bad of ['no card', card({ ...good, verify: '' }), card({ ...good, trigger: 'password="hunter2hunter2"' })]) {
    manager.runAi = async () => bad;
    await assert.rejects(manager.prepare('lesson', '先查已有结果再提交。'));
  }
  await assert.rejects(share.uploadLesson('相同输入使用相同编号。', { submission: info('lesson'), resolve: async () => null }), /经验正文|四节/);
});

test('a share made before the fixed title is repaired without the AI: same PR gets the new title and description', { skip: process.platform === 'win32' }, async t => {
  const gh = github(t), file = path.join(gh.dir, 'shares.json');
  let aiCalls = 0;
  const services = { runAi: async () => { aiCalls++; return ai('lesson'); }, confirm: async () => true,
    transport: { upload: (type, content, submission) => share.uploadLesson(content, { ...gh.options, submission }),
      inspect: r => share.inspect(r, gh.options), resubmit: (r, v) => share.resubmit(r, v, gh.options) } };
  const manager = new PublicShares(file, services);
  await manager.upload('lesson', lesson, info('lesson'));
  const record = manager.records[0];
  delete record.item.topic; record.item.title = '已验证经验 ' + record.item.file.slice(8, 28); manager.save();
  const remote = gh.read(); remote.title = record.item.title;
  const { assess } = await import(pathToFileURL(path.join(__dirname, '../../module-library/review-submission.mjs')));
  const errors = assess([{ filename: record.item.file, status: 'added', raw: Buffer.from(record.item.content) }], remote.body, true, remote.title).errors;
  assert.deepEqual(errors.map(e => e.field), ['title']);
  remote.comments = [{ user: { login: 'github-actions[bot]', type: 'Bot' }, body: contract.block({ head: remote.head, bodyHash: contract.bodyHash(remote.body), state: 'rejected', errors }, contract.FEEDBACK) }];
  gh.write(remote);
  assert.deepEqual((await manager.refresh())[0].repair, info('lesson'));
  assert.equal(aiCalls, 0);
  assert.equal((await manager.retry(record.url)).submitted, true);
  const after = gh.read();
  assert.equal(after.title, '[经验] 重复提交产生两条结果');
  assert.deepEqual(assess([{ filename: record.item.file, status: 'added', raw: Buffer.from(record.item.content) }], after.body, true, after.title).errors, []);
  assert.equal(after.creates, 1);
});

test('sent back: the app completes the notes and sends again by itself, twice at most, then tells once; one unreadable share does not stop the rest', async t => {
  const dir = fixture(t), told = [];
  let asked = 0, sent = 0, private_ = null, head = 0;
  const reports = { a: null, b: null, c: null };
  const manager = new PublicShares(path.join(dir, 'shares.json'), { runAi: async () => { asked++; return ai('role'); }, confirm: async () => { throw new Error('never asked'); },
    autoFix: async () => private_, tell: n => told.push(Object.fromEntries(Object.entries(n).map(([k, v]) => [k, v.map(r => r.url)]))),
    transport: { inspect: async r => { if (reports[r.url] === 'down') throw new Error('offline'); return reports[r.url]; }, resubmit: async (r, v) => { sent++; return { item: { ...r.item, submission: v } }; } } });
  const record = url => ({ url, type: 'role', content: role, item: { file: 'roles/x.json', submission: info('role') }, state: 'checking', repair: null, checked: null });
  const rejected = () => ({ state: 'rejected', head: String(head++), errors: [{ file: 'roles/x.json', field: 'reproduction', reason: '缺少' }] });
  manager.records = [record('a'), record('b'), record('c')];
  reports.a = 'down'; reports.b = { state: 'merged', errors: [] }; reports.c = rejected();
  await assert.rejects(manager.refresh(), /offline/);
  assert.deepEqual(told, [{ merged: ['b'], closed: [], stuck: [] }]);
  assert.equal(manager.stateOf('b'), 'merged');
  assert.equal(sent, 1); assert.equal(manager.stateOf('c'), 'checking');
  reports.a = { state: 'closed', errors: [] }; reports.c = rejected(); await manager.refresh();
  assert.equal(sent, 2);
  reports.c = rejected(); await manager.refresh(); await manager.refresh();
  assert.equal(sent, 2, 'no third time');
  assert.deepEqual(told.slice(1), [{ merged: [], closed: ['a'], stuck: [] }, { merged: [], closed: [], stuck: ['c'] }], 'told once');
  // notes the last privacy check does not pass are never sent
  manager.records = [record('d')]; reports.d = rejected(); private_ = '真实公司名';
  await manager.refresh();
  assert.equal(sent, 2); assert.deepEqual(told.at(-1).stuck, ['d']);
});

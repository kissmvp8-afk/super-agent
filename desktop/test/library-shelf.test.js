'use strict';
// 规划 AI 自己查愚公库 (library-shelf.js, 2026-12-19): the whole library goes to the planning AI; nothing is pre-picked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const shelf = require('../src/library-shelf');
const library = require('../src/library');

const local = { list: () => [{ id: 'm-0000000000000001', name: '我的记账表', summary: '增删改', tags: ['记账'], source: 'local', meta: {} }] };
const catalog = {
  list: () => [{ id: 'm-0000000000000002', name: '登录页面', summary: 'login', tags: ['auth'], source: 'public' }],
  roles: () => [
    { id: 'r-0000000000000001', name: '临床研究审稿人', summary: '专家公寓 · 1', description: '临床论文领域判定', tags: ['RCT'], templates: ['writing'], steps: ['plan', 'write', 'review'] },
    { id: 'r-0000000000000002', name: '我已经有的', summary: 's', description: '', tags: [], templates: [], steps: ['review'] },
    { id: 'r-0000000000000003', name: '只会规划', summary: 's', description: '', tags: [], templates: [], steps: ['plan'] },
  ],
  lessons: () => [{ id: '0123456789abcdef0123', name: '跨库检索式漏检', summary: '复制检索式', when: '系统综述多库检索时', tags: ['检索'] }],
};

test('the shelf has every module, the public roles not yet in the team (and able to do more than plan), and every lesson', () => {
  const s = shelf.gather({ localLibrary: local, catalog, team: [{ id: 'r-0000000000000002' }] });
  assert.deepEqual(s.modules.map(m => [m.id, m.source]), [['m-0000000000000001', 'local'], ['m-0000000000000002', 'public']]);
  assert.deepEqual(s.roles.map(r => r.id), ['r-0000000000000001']);
  assert.equal(s.roles[0].description, '临床论文领域判定');
  assert.deepEqual(s.lessons[0].tags, ['检索']);
  const p = shelf.forPlanner(s);
  assert.deepEqual(p.candidates[0], { id: 'm-0000000000000001', name: '我的记账表', source: 'local' });
  assert.deepEqual(p.library, { roles: [{ id: 'r-0000000000000001', name: '临床研究审稿人', steps: ['plan', 'write', 'review'] }],
    lessons: [{ id: '0123456789abcdef0123', name: '跨库检索式漏检' }] });
  // an unreachable catalog is an empty shelf, never an error
  const broken = { list: () => { throw new Error('x'); }, roles: () => { throw new Error('x'); }, lessons: () => { throw new Error('x'); } };
  assert.deepEqual(shelf.gather({ localLibrary: local, catalog: broken }).roles, []);
});

test('the planning AI gets the library as read-only files beside its prompt', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-'));
  try {
    const s = shelf.gather({ localLibrary: local, catalog });
    shelf.stage(dir, s);
    const read = name => fs.readFileSync(path.join(dir, 'library', name), 'utf8');
    assert.match(read('README.md'), /不要编造/);
    assert.equal(read('modules.jsonl').trim().split('\n').length, 2);
    assert.equal(JSON.parse(read('roles.jsonl').trim().split('\n')[0]).tags[0], 'RCT');
    assert.equal(JSON.parse(read('lessons.jsonl')).when, '系统综述多库检索时');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('every step that does or checks work looks in the library first; chats, the browser window and clerical steps do not', () => {
  const on = (step, mode) => ({ mode, activity: { request: 'r1', step } });
  // the research roadmap runs in review mode beside a copy of the code: it was left out by mistake until 2026-12-22
  for (const o of [on('roadmap', 'review'), on('change', 'write'), on('review', 'review'), on('analyze', 'plan'), on('critique', 'plan'),
    on('draft', 'plan'), on('1-split', 'plan'), on('1-draft'), { mode: 'write', library: true }]) assert.ok(shelf.forRun(o), JSON.stringify(o));
  for (const o of [{}, { mode: 'review' }, { mode: 'write', browser: {} }, { ...on('draft', 'plan'), library: false }, on('taste', 'plan'),
    on('claim-check', 'plan'), on('x', 'search'), on('x', 'text')]) assert.ok(!shelf.forRun(o), JSON.stringify(o));
  assert.equal(shelf.runDir(on('draft', 'plan')), 'library');
  assert.equal(shelf.runDir({ mode: 'write' }), '.super-agent-reuse/library');
  const s = shelf.gather({ localLibrary: local, catalog });
  const write = shelf.runWords({ mode: 'write', library: true }, shelf.RUN_DIR, s);
  assert.match(write, /先查库再动手.*\.super-agent-reuse\/library/s);
  assert.match(write, /优先用现成的做法/);
  assert.match(write, /采用/);
  assert.doesNotMatch(write, /跨库检索式漏检/);   // no names list: the AI searches the files, so a step stays cheap
  assert.match(shelf.runWords(on('review', 'review'), shelf.RUN_DIR, s), /不能只因为没照库里的做法就判不通过/);
  assert.match(shelf.runWords(on('roadmap', 'review'), shelf.RUN_DIR, s), /0123456789abcdef0123 跨库检索式漏检/);
});

test('a long library is cut in the names list, never in the files', () => {
  const many = { modules: [], roles: [], lessons: Array.from({ length: 2000 }, (_, i) => ({ id: i.toString(16).padStart(20, '0'), name: '经验'.repeat(10) })) };
  const list = shelf.namesList(many);
  assert.ok(list.length < shelf.NAMES_LIMIT + 500);
  assert.match(list, /共 2000 个，这里只列出前 \d+ 个，其余见文件/);
});

test('hundreds of modules never push the roles and lessons out of the names list', () => {
  const some = (n, name) => Array.from({ length: n }, (_, i) => ({ id: name + i, name: name.repeat(8), source: 'public' }));
  const list = shelf.namesList({ modules: some(900, '模块'), roles: some(46, '角色'), lessons: some(24, '经验') });
  assert.match(list, /共 900 个，这里只列出前 \d+ 个/);
  assert.match(list, /共 46 个：/);
  assert.match(list, /共 24 个：/);
  assert.ok(list.length < shelf.NAMES_LIMIT + 500);
  assert.deepEqual(shelf.shares([100, 10, 500], 300), [100, 10, 190]);
  assert.deepEqual(shelf.shares([500, 500, 500], 300), [100, 100, 100]);
});

test('the lessons the outline picked are read in full for the writer and the checker; one that cannot be read is skipped', async () => {
  const lessons = { a: { text: '# 甲\n\n## 正确做法\n照做' }, b: { text: '# 乙\n\n' + 'x'.repeat(5000) } };
  const text = await shelf.lessonsText(['a', 'b', 'gone'], async id => { if (!lessons[id]) throw new Error('no'); return lessons[id]; });
  assert.match(text, /规划时为这个模块挑的公共经验/);
  assert.match(text, /# 甲/);
  assert.match(text, /（后面略）/);
  assert.match(text, /另有 1 条经验暂时下载不了/);
  assert.equal(await shelf.lessonsText([], async () => ({ text: 'x' })), '');
  assert.equal(await shelf.lessonsText(['gone'], async () => { throw new Error('no'); }), '');
});

test('the app reads the new directory fields and still reads a directory without them', () => {
  const role = { id: 'r-0000000000000001', name: 'n', summary: 's', steps: ['review'], path: 'roles/r-0000000000000001.json', sha256: 'a'.repeat(64) };
  const old = library.validateRoleIndex({ roles: [role] })[0];
  assert.deepEqual([old.description, old.tags, old.templates], ['', [], []]);
  const fresh = library.validateRoleIndex({ roles: [{ ...role, description: ' 解决什么 ', tags: ['审稿', '审稿', 'x'.repeat(21), 3], templates: ['writing'] }] })[0];
  assert.deepEqual([fresh.description, fresh.tags, fresh.templates], ['解决什么', ['审稿'], ['writing']]);
  const lesson = { id: '0123456789abcdef0123', name: 'n', summary: 's', path: 'lessons/0123456789abcdef0123.md', sha256: 'b'.repeat(64),
    submission: { type: 'lesson', problem: 'p', reproduction: 'r' } };
  assert.deepEqual(library.validateLessonIndex({ lessons: [lesson] })[0].tags, []);
  const tagged = library.validateLessonIndex({ lessons: [{ ...lesson, when: '碰到时', tags: ['检索'], submission: { ...lesson.submission, tags: ['检索'] } }] })[0];
  assert.deepEqual([tagged.when, tagged.tags, tagged.submission.tags], ['碰到时', ['检索'], ['检索']]);
});

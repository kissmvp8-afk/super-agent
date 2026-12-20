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

test('the planning AI gets the library as read-only files beside its prompt, and a floor plan gets the names too', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-'));
  try {
    const s = shelf.gather({ localLibrary: local, catalog });
    assert.equal(shelf.stage(dir, s), '');   // the build planner's prompt (local_planner.py) already lists the names
    const read = name => fs.readFileSync(path.join(dir, 'library', name), 'utf8');
    assert.match(read('README.md'), /不要编造/);
    assert.equal(read('modules.jsonl').trim().split('\n').length, 2);
    assert.equal(JSON.parse(read('roles.jsonl').trim().split('\n')[0]).tags[0], 'RCT');
    assert.equal(JSON.parse(read('lessons.jsonl')).when, '系统综述多库检索时');
    const words = shelf.stageForFloor(dir, s);
    assert.match(words, /library\/README\.md/);
    assert.match(words, /0123456789abcdef0123 跨库检索式漏检/);
    assert.equal(shelf.stageForFloor(dir, { modules: [], roles: [], lessons: [] }), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  for (const step of ['roadmap', 'critique', '2-split']) assert.ok(shelf.floorStep(step), step);
  for (const step of ['run', '2-draft', 'review', undefined]) assert.ok(!shelf.floorStep(step), String(step));
});

test('a long library is cut in the names list, never in the files', () => {
  const many = { modules: [], roles: [], lessons: Array.from({ length: 2000 }, (_, i) => ({ id: i.toString(16).padStart(20, '0'), name: '经验'.repeat(10) })) };
  const list = shelf.namesList(many);
  assert.ok(list.length < shelf.NAMES_LIMIT + 500);
  assert.match(list, /共 2000 个，这里只列出前 \d+ 个，其余见文件/);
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

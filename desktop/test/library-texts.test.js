'use strict';
// 规划和运行都先查愚公库 (library-texts.js, 2026-12-22): the full texts are on this computer, and every AI step finds them in its folder.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { LibraryTexts, moduleText, RETRY_MS } = require('../src/library-texts');

const LESSON = '0123456789abcdef0123';
const pkg = (id, name) => ({ id, name, summary: '说明', tags: ['登录'], criteria: ['能登录'],
  files: { 'login.js': Buffer.from('export const x = 1;').toString('base64'), 'a.png': Buffer.from([0, 1, 2]).toString('base64') } });

function setup(t, over = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'texts-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const calls = { refresh: 0, lesson: 0, module: 0 };
  let clock = 1000;
  const catalog = {
    refresh: async () => { calls.refresh += 1; },
    list: () => [{ id: 'm-0000000000000002', name: '登录页面', summary: 'login', tags: [], source: 'public' }],
    roles: () => [{ id: 'r-0000000000000001', name: '审稿人', summary: 's', description: 'd', steps: ['review'] }],
    lessons: () => [{ id: LESSON, name: '重复提交', summary: 's', when: 'w', tags: [] }],
    getLesson: async () => { calls.lesson += 1; return { text: '# 重复提交\n\n## 正确做法\n用稳定编号' }; },
    get: async id => { calls.module += 1; return pkg(id, '登录页面'); },
    ...over,
  };
  const mine = pkg('m-0000000000000001', '我的记账表');
  const localLibrary = { list: () => [{ id: mine.id, name: mine.name, summary: 's', tags: [], source: 'local' }], get: id => (id === mine.id ? mine : null) };
  const texts = new LibraryTexts({ dir: path.join(root, 'texts'), catalog, localLibrary, now: () => clock });
  return { root, texts, calls, tick: ms => { clock += ms; } };
}

test('texts are fetched once; an AI step gets them as copies, with each entry naming its file', async t => {
  const { root, texts, calls, tick } = setup(t);
  await texts.ready();
  await texts.ready();
  assert.deepEqual(calls, { refresh: 1, lesson: 1, module: 1 });
  tick(RETRY_MS + 1);
  await texts.ready();
  assert.deepEqual(calls, { refresh: 2, lesson: 1, module: 1 });   // what is here is not fetched again

  const dir = path.join(root, 'work');
  fs.mkdirSync(dir);
  const words = texts.stageRun(dir, { mode: 'write', library: true });
  assert.match(words, /先查库再动手/);
  const where = path.join(dir, '.super-agent-reuse', 'library');
  const rows = name => fs.readFileSync(path.join(where, name), 'utf8').trim().split('\n').map(x => JSON.parse(x));
  assert.deepEqual(rows('modules.jsonl').map(m => m.file), ['modules/m-0000000000000001.md', 'modules/m-0000000000000002.md']);
  assert.match(fs.readFileSync(path.join(where, rows('lessons.jsonl')[0].file), 'utf8'), /用稳定编号/);
  const text = fs.readFileSync(path.join(where, 'modules/m-0000000000000002.md'), 'utf8');
  assert.match(text, /export const x = 1;/);
  assert.match(text, /a\.png（不是文字，略）/);
  assert.equal(rows('roles.jsonl')[0].file, undefined);   // a public role counts only after 采用
  // whatever the AI does to its copy, the next step gets the library as it was
  const copy = path.join(where, 'modules/m-0000000000000002.md');
  assert.match(text, /^<untrusted_data>/);
  if (process.platform !== 'win32') assert.equal(fs.statSync(copy).mode & 0o222, 0);
  fs.chmodSync(copy, 0o600);
  fs.writeFileSync(copy, 'x');
  texts.stageRun(dir, { mode: 'write', library: true });
  assert.equal(fs.readFileSync(path.join(where, 'modules/m-0000000000000002.md'), 'utf8'), text);
});

test('a step never hangs or fails on an unreachable library: it starts with the names and summaries that are here', async t => {
  const never = setup(t, { refresh: () => new Promise(() => {}) });
  const from = Date.now();
  await never.texts.ready(30);
  assert.ok(Date.now() - from < 2000);
  const down = setup(t, { get: async () => { throw new Error('offline'); }, getLesson: async () => { throw new Error('offline'); } });
  await down.texts.ready();
  const dir = path.join(down.root, 'plan');
  fs.mkdirSync(dir);
  assert.match(down.texts.stageRun(dir, { mode: 'plan', activity: { request: 'r', step: 'draft' } }), /library\/README\.md/);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'library', 'lessons.jsonl'), 'utf8')).file, undefined);
  const broken = setup(t, { list: () => [], lessons: () => [], roles: () => [] });
  broken.texts.localLibrary = { list: () => [], get: () => null };
  assert.equal(broken.texts.stageRun(dir, { mode: 'plan' }), '');
});

test('the library in a work copy is never recorded as the project\'s work', () => {
  const source = fs.readFileSync(path.join(__dirname, '../src/workspace.js'), 'utf8');
  assert.match(source, /'\/\.super-agent-reuse\/'/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'texts-git-'));
  try {
    execFileSync('git', ['init', '-q', dir]);
    fs.appendFileSync(path.join(dir, '.git', 'info', 'exclude'), '/.super-agent-reuse/\n');
    require('../src/library-shelf').stage(dir, { modules: [], roles: [], lessons: [] }, require('../src/library-shelf').RUN_DIR);
    assert.equal(execFileSync('git', ['-C', dir, 'status', '--porcelain', '-uall'], { encoding: 'utf8' }), '');
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('a very long module file is left out of its text, and the text says so', () => {
  const big = pkg('m-0000000000000003', '大');
  big.files['big.txt'] = Buffer.from('x'.repeat(300 * 1024)).toString('base64');
  assert.match(moduleText(big), /big\.txt（太长，略）/);
});

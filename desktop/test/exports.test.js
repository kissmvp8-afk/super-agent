'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { scanExports, exportsOf } = require('../src/exports');
const { writeNotes, noteName } = require('../src/obsidian');

test('what the code really offers is read from JS, TS, Python and Go, with file and line', () => {
  const js = exportsOf([
    'export async function saveEntry(entry, when) {}',
    'export const total = (items) => items.length;',
    'export const LIMIT = 10;',
    'export class Store {}',
    'export interface Entry { id: string }',
    'router.post("/api/entries", handler);',
  ].join('\n'), '.ts');
  assert.deepStrictEqual(js.map(e => [e.kind, e.signature, e.line]), [
    ['function', 'saveEntry(entry, when)', 1], ['class', 'class Store', 4], ['interface', 'interface Entry', 5],
    ['function', 'total(items)', 2], ['const', 'LIMIT', 3], ['route', 'POST /api/entries', 6]]);
  const cjs = exportsOf('function add(a, b) { return a + b; }\nclass Box {}\nmodule.exports = { add, Box, VERSION };\n', '.js');
  assert.deepStrictEqual(cjs.map(e => [e.kind, e.signature]), [['function', 'add(a, b)'], ['class', 'class Box'], ['variable', 'VERSION']]);
  assert.deepStrictEqual(exportsOf('export function Card({ title }) {}', '.jsx').map(e => e.kind), ['component']);
  const py = exportsOf('@app.get("/total")\ndef total(month: str) -> int:\n    pass\n\ndef _hidden():\n    pass\nclass Ledger:\n    pass\n', '.py');
  assert.deepStrictEqual(py.map(e => [e.kind, e.name, e.line]), [['route', 'GET /total', 1], ['function', 'total', 2], ['class', 'Ledger', 7]]);
  const go = exportsOf('func Save(e Entry) error {}\nfunc (s *Store) List() []Entry {}\nfunc hidden() {}\ntype Entry struct {}\n', '.go');
  assert.deepStrictEqual(go.map(e => [e.kind, e.name]), [['function', 'Save'], ['method', 'List'], ['struct', 'Entry']]);
});

test('a module is scanned in its own folder, tests and dependencies left out, at most 40 entries', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'exports-'));
  try {
    const put = (rel, text) => { fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true }); fs.writeFileSync(path.join(dir, rel), text); };
    put('modules/store/store.js', 'export function save(entry) {}\n');
    put('modules/store/store.test.js', 'export function shouldNotShow() {}\n');
    put('modules/store/node_modules/x/index.js', 'export function nope() {}\n');
    put('modules/page/page.js', 'export function other() {}\n');
    put('modules/store/zmany.js', Array.from({ length: 60 }, (_, i) => 'export const v' + i + ' = 1;').join('\n'));
    const found = scanExports(dir, { folder: 'store' });
    assert.strictEqual(found.length, 40);
    assert.ok(found.some(e => e.file === 'modules/store/store.js' && e.signature === 'save(entry)' && e.line === 1));
    assert.ok(!found.some(e => /shouldNotShow|nope|other/.test(e.name)));
    assert.deepStrictEqual(scanExports(dir, { files: ['modules/page/page.js', '../outside.js'] }).map(e => e.name), ['other']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('导出到 Obsidian writes linked notes and a canvas, only inside Super Agent/<title>/', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  try {
    const state = {
      goal: '记账小工具',
      modules: [
        { index: 0, name: '存储', folder: 'store', what: '存账目', state: 'done', after: [], dispatch: { write: { provider: 'claude' } },
          steps: [{ kind: 'write', outcome: 'ok', role: null, summary: '做好了存储' }], parts: [],
          exports: [{ kind: 'function', name: 'save', signature: 'save(entry)', file: 'modules/store/store.js', line: 3 }],
          criteria: [{ text: '能存', result: 'pass' }] },
        { index: 1, name: '页面/首页', folder: 'page', what: '页面', state: 'waiting', after: ['存储'], steps: [], parts: [], exports: [], criteria: [] },
      ],
      contracts: [{ name: '存储接口', owner: 'store', users: ['page'], text: 'save(entry)', version: 2, why: '要记时间' }],
      messages: [{ number: 1, from: 0, to: 1, from_name: '存储', to_name: '页面/首页', text: '保存要传时间', reply_to: null, read: false }],
    };
    const out = writeNotes(dir, { title: '记账 ../ 小工具', state });
    assert.strictEqual(out.dir, path.join(dir, 'Super Agent', '记账 .. 小工具'));
    assert.deepStrictEqual(out.files.sort(), ['总览.md', '接口约定.md', '模块/模块 1 存储.md', '模块/模块 2 页面 首页.md', '消息.md', '项目地图.canvas'].sort());
    const store = fs.readFileSync(path.join(out.dir, '模块', '模块 1 存储.md'), 'utf8');
    assert.match(store, /`save\(entry\)` · function · `modules\/store\/store.js:3`/);
    assert.match(store, /\[\[接口约定#存储接口\|存储接口\]\]（我提供）/);
    assert.match(fs.readFileSync(path.join(out.dir, '总览.md'), 'utf8'), /\[\[模块 2 页面 首页\]\]/);
    assert.match(fs.readFileSync(path.join(out.dir, '接口约定.md'), 'utf8'), /第 2 版 · \[\[模块 1 存储\]\] 提供/);
    const canvas = JSON.parse(fs.readFileSync(path.join(out.dir, '项目地图.canvas'), 'utf8'));
    assert.strictEqual(canvas.nodes.length, 2);
    assert.deepStrictEqual(canvas.edges.map(e => e.label), ['先做', '存储接口']);
    assert.strictEqual(noteName(''), '未命名');
    assert.throws(() => writeNotes('relative', { title: 'x', state }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

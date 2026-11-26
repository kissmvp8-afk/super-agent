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

test('同步到 Obsidian keeps maintenance notes up to date, keeps what the user wrote and where they moved cards', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vault-'));
  try {
    const state = {
      goal: '记账小工具', finished: false, applied: false,
      modules: [
        { index: 0, name: '存储', folder: 'store', what: '存账目', state: 'done', after: [], problems: [],
          steps: [{ kind: 'write', outcome: 'ok', role: null, round: 1, provider: 'claude', started_at: 1, summary: '做好了存储\n怎么试：打开看看' }], parts: [],
          exports: [{ kind: 'function', name: 'save', signature: 'save(entry)', file: 'modules/store/store.js', line: 3 }],
          criteria: [{ text: '能存', result: 'pass' }] },
        { index: 1, name: '页面/首页', folder: 'page', what: '页面', state: 'failed', reason: '按钮点不动', problems: [], after: ['存储'], steps: [],
          parts: [], exports: [], criteria: [] },
      ],
      contracts: [{ name: '存储接口', owner: 'store', users: ['page'], text: 'save(entry)', version: 2, why: '要记时间' }],
      contract_history: [{ name: '存储接口', version: 2, text: 'save(entry)', why: '要记时间', by: '存储', at: 1800000000 }],
      messages: [{ number: 1, from: 0, to: 1, from_name: '存储', to_name: '页面/首页', text: '保存要传时间', reply_to: null, read: false, sent_at: 1800000000 }],
    };
    const out = writeNotes(dir, { project: '我的记账', title: '记账 ../ 小工具', state });
    assert.strictEqual(out.dir, path.join(dir, 'Super Agent', '我的记账', '需求', '记账 .. 小工具'));
    const store = path.join(out.dir, '模块', '模块 1 存储.md');
    const text = fs.readFileSync(store, 'utf8');
    assert.match(text, /^---\nsuper-agent: module/);
    assert.match(text, /`save\(entry\)` · function · `modules\/store\/store.js:3`/);
    assert.match(text, /## 怎么试\n\n> 打开看看/);
    assert.match(text, /\[\[接口约定#存储接口\|存储接口\]\]（第 2 版，我提供）/);
    assert.match(fs.readFileSync(path.join(out.dir, '接口约定.md'), 'utf8'), /第 2 版，存储 改：要记时间/);
    const overview = fs.readFileSync(path.join(out.dir, '总览.md'), 'utf8');
    assert.match(overview, /还没了结的：\[\[模块 2 页面 首页\]\]（需要你看一下）/);
    assert.match(overview, /^synced: "进行中 1\/2 · /m);
    assert.match(fs.readFileSync(path.join(dir, 'Super Agent', '我的记账', '项目首页.md'), 'utf8'), /\[\[需求\/记账 .. 小工具\/总览\|记账 .. 小工具\]\] · 进行中 1\/2/);
    // the user writes in the note and moves a card, adds their own card; the next sync keeps all of it
    fs.appendFileSync(store, '我的想法：以后换数据库\n');
    const canvasFile = path.join(out.dir, '项目地图.canvas');
    const canvas = JSON.parse(fs.readFileSync(canvasFile, 'utf8'));
    canvas.nodes[0].x = 999;
    canvas.nodes.push({ id: 'mine', type: 'text', text: '我的卡片', x: 0, y: 900, width: 200, height: 80 });
    fs.writeFileSync(canvasFile, JSON.stringify(canvas));
    state.modules[1].state = 'done';
    state.modules[1].reason = null;
    writeNotes(dir, { project: '我的记账', title: '记账 ../ 小工具', state });
    const again = fs.readFileSync(store, 'utf8');
    assert.match(again, /## 我的笔记\n\n我的想法：以后换数据库/);
    assert.strictEqual(again.split('super-agent:start').length, 2, 'one managed part, replaced in place');
    assert.doesNotMatch(fs.readFileSync(path.join(out.dir, '总览.md'), 'utf8'), /还没了结的/);
    const redrawn = JSON.parse(fs.readFileSync(canvasFile, 'utf8'));
    assert.strictEqual(redrawn.nodes.find(n => n.id === 'sa-m0').x, 999);
    assert.ok(redrawn.nodes.some(n => n.id === 'mine'));
    assert.deepStrictEqual(redrawn.edges.map(e => e.label), ['先做', '存储接口']);
    assert.strictEqual(noteName(''), '未命名');
    assert.throws(() => writeNotes('relative', { project: 'x', title: 'x', state }));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

'use strict';
// 让交付更省心 (2026-11-25): opening what was delivered (launch.js), remembering what the user likes (memory.js), finding the module a
// sentence is about and what each AI spent (renderer/friendly.js). Nothing real is run: a fake spawn stands in for npm.
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const launch = require('../src/launch');
const { Memory, fromWords, fromProject } = require('../src/memory');
const friendly = require('../src/renderer/friendly');

function temp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

test('launch: what the project is and the file to double-click', () => {
  const dir = temp('sa-launch-');
  try {
    const folder = path.join(dir, '记账本');
    fs.mkdirSync(path.join(folder, 'pages'), { recursive: true });
    assert.deepEqual(launch.detect(folder, []), { kind: 'none' });
    fs.writeFileSync(path.join(folder, 'pages', 'a.html'), '<p>');
    fs.writeFileSync(path.join(folder, 'index.html'), '<p>');
    const page = launch.detect(folder, ['pages/a.html', 'index.html']);
    assert.equal(page.kind, 'page');
    assert.equal(page.file, 'index.html');   // the shallowest page
    const mac = launch.launcherFor(folder, page, 'darwin');
    assert.equal(mac.file, '打开记账本.command');
    assert.match(mac.text, /open "index\.html"/);
    assert.equal(launch.launcherFor(folder, page, 'win32').file, '打开记账本.bat');
    // a package.json with a dev script wins: npm install once, then the script
    fs.writeFileSync(path.join(folder, 'package.json'), JSON.stringify({ scripts: { dev: 'vite', build: 'vite build' } }));
    const node = launch.detect(folder, []);
    assert.deepEqual([node.kind, node.script], ['node', 'dev']);
    const sh = launch.launcherFor(folder, node, 'linux');
    assert.match(sh.text, /npm install/);
    assert.match(sh.text, /exec npm run dev/);
    // written once; a file of the same name that the app did not write is left alone
    assert.equal(launch.writeLauncher(folder, node, 'linux'), '打开记账本.sh');
    if (process.platform === 'win32') {
      const bat = launch.writeLauncher(folder, node, 'win32');
      assert.match(fs.readFileSync(path.join(folder, bat), 'utf8'), /call npm run dev/);
    } else assert.equal(fs.statSync(path.join(folder, '打开记账本.sh')).mode & 0o111, 0o111);
    fs.writeFileSync(path.join(folder, '打开记账本.sh'), 'mine');
    assert.equal(launch.writeLauncher(folder, node, 'linux'), null);
    assert.equal(fs.readFileSync(path.join(folder, '打开记账本.sh'), 'utf8'), 'mine');
    // odd names never reach a script line
    assert.equal(launch.launcherFor(folder, { kind: 'node', script: 'dev && rm -rf /' }, 'linux'), null);
    assert.equal(launch.launcherFor(folder, { kind: 'page', file: 'a";rm -rf /;".html' }, 'linux'), null);
    // a Flask app
    fs.rmSync(path.join(folder, 'package.json'));
    fs.writeFileSync(path.join(folder, 'app.py'), 'from flask import Flask\n');
    assert.deepEqual([launch.detect(folder, []).kind, launch.detect(folder, []).words], ['python', '网页程序']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('launch: a program is started, its address is opened, and it stops', async () => {
  const dir = temp('sa-launch-');
  try {
    const spawned = [];
    const fakeSpawn = (file, args, options) => {
      const child = new EventEmitter();
      child.stdout = new EventEmitter();
      child.stderr = new EventEmitter();
      child.kill = () => { child.killed = true; setImmediate(() => child.emit('close', null)); };
      spawned.push({ file, args, cwd: options.cwd, child });
      return child;
    };
    const opened = [];
    const changes = [];
    const runs = new launch.Launches({ openUrl: async url => opened.push(url), openFile: async () => '', spawnImpl: fakeSpawn, platform: 'linux',
      onChange: (request, view) => changes.push(view && view.state) });
    const view = await runs.open('r1', dir, { kind: 'node', script: 'dev' });
    assert.equal(view.state, 'starting');
    assert.deepEqual(spawned.map(s => [s.file, s.args]), [['npm', ['install']]]);   // no node_modules yet
    spawned[0].child.emit('close', 0);
    assert.deepEqual(spawned[1].args, ['run', 'dev']);
    spawned[1].child.stdout.emit('data', '\u001b[32m  ➜  Local:   http://localhost:5173/\u001b[0m\n');
    assert.deepEqual(opened, ['http://localhost:5173/']);
    assert.equal(runs.view('r1').state, 'running');
    await runs.open('r1', dir, { kind: 'node', script: 'dev' });   // again: the same address, nothing new started
    assert.equal(spawned.length, 2);
    assert.equal(opened.length, 2);
    runs.stop('r1');
    assert.equal(spawned[1].child.killed, true);
    assert.equal(runs.view('r1').state, 'ended');
    await assert.rejects(runs.open('r2', dir, { kind: 'none' }), /没有找到能直接打开/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('memory: what the user likes, from their words, answers and projects; one click forgets', () => {
  const dir = temp('sa-mem-');
  try {
    assert.deepEqual(fromWords('做一个记账小工具，蓝色的，手机上也能用，用 React'),
      [{ kind: 'colour', text: '蓝色系' }, { kind: 'platform', text: '手机上也要好用' }, { kind: 'tech', text: 'React' }]);
    assert.deepEqual(fromWords('不要深色'), []);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies: { react: '19' }, devDependencies: { vite: '7', tailwindcss: '4' } }));
    assert.deepEqual(fromProject(dir).map(f => f.text), ['React', 'Vite', 'Tailwind']);
    let t = 1000;
    const memory = new Memory(path.join(dir, 'memory.json'), { now: () => t++ });
    memory.noteRequest('做一个蓝色的记账本，用 React');
    memory.noteRequest('换成绿色');   // one colour at a time: green replaces blue
    memory.noteAnswers([{ text: '界面要什么风格？', answer: '简约一点' }, { text: '要同步吗？', answer: '不用' }]);
    memory.noteProject(dir);
    const texts = memory.list().map(p => p.text);
    assert.ok(texts.includes('绿色系') && !texts.includes('蓝色系'), texts.join());
    assert.ok(texts.includes('简洁的界面') && texts.includes('Tailwind'));
    assert.equal(memory.list().find(p => p.text === 'React').times, 2);
    assert.ok(memory.forPlanning().includes('配色：绿色系'));
    const again = new Memory(path.join(dir, 'memory.json'));   // kept on this computer
    assert.deepEqual(again.list().map(p => p.text), texts);
    again.forget('绿色系');
    assert.ok(!new Memory(path.join(dir, 'memory.json')).list().some(p => p.text === '绿色系'));
    assert.throws(() => again.forget('没有的'), /没有这一条/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('one sentence finds its module; what each AI spent; a rescue that still failed asks in plain words', () => {
  const modules = [
    { index: 0, name: '记一笔账', what: '填日期、金额、用途就记下来', folder: 'ledger-entry', parts: [{ name: '保存按钮', what: '点了保存', file: 'modules/ledger-entry/form.js' }] },
    { index: 1, name: '按月看总数', what: '选一个月看总数', folder: 'monthly-total', parts: [] },
  ];
  assert.deepEqual(friendly.locate('保存按钮再大一点', modules), { index: 0, sure: true, others: [1] });
  assert.equal(friendly.locate('按月看的时候总数字太小了', modules).index, 1);
  const rows = friendly.cost([{ provider: 'claude', writes: 3, reviews: 0, seconds: 1260, models: ['opus'] },
    { provider: 'codex', writes: 0, reviews: 3, seconds: 30, models: [null] }], { claude: 'Claude', codex: 'ChatGPT（Codex）' },
  { claude: { status: 'ok', windows: [{ label: '5 小时', usedPercent: 20 }, { label: '本周', usedPercent: 40 }] } },
  { claude: { status: 'ok', windows: [{ label: '5 小时', usedPercent: 32 }, { label: '本周', usedPercent: 43 }] },
    codex: { status: 'ok', windows: [{ label: '本周', usedPercent: 10 }] } });
  assert.deepEqual(rows.map(r => [r.name, r.words, r.quota]), [
    ['Claude', '写了 3 次，用了约 21 分钟', '5 小时额度用了 12%，还剩 68%'],
    ['ChatGPT（Codex）', '检查了 3 次，用了约 1 分钟', '本周额度还剩 90%']]);
  const asked = friendly.diagnose('换了一家 AI 换思路修了 2 次还是没通过，想问你：金额能不能是负数（比如退款）？');
  assert.equal(asked.kind, 'ask');
  assert.match(asked.say, /想问你一句：金额能不能是负数/);
  const tried = friendly.diagnose('换了一家 AI 换思路修了 2 次还是没通过：保存后没有提示；颜色不对');
  assert.equal(tried.kind, 'ask');
  assert.match(tried.say, /还是有一处没过：保存后没有提示。你想要它怎么做？/);
});

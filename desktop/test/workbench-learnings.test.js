'use strict';
// Tests for market-learning workbench features (2026-11-25):
//   1. Zero-token preflight gate (preflight.js) + Worker short-circuit before review AI;
//   2. Offscreen web preview artifacts & loopback static server security (preview.js);
//   3. One-click safe rollback, backup manifests, and read-only dependency sharing (workspace.js);
//   4. Multimodal reference image validation & staging (attachments.js);
//   5. Best-of-N dual-AI arena parallel race & candidate adoption (arena.js);
//   6. Curated per-project verified gotchas ledger (memory.js).

const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { cleanup } = require('./cleanup');

const preflight = require('../src/preflight');
const preview = require('../src/preview');
const { AttachmentStore } = require('../src/attachments');
const arena = require('../src/arena');
const { Workspace } = require('../src/workspace');
const { Memory } = require('../src/memory');
const { Backend, findPython, repositoryRoot } = require('../src/backend');
const { Worker } = require('../src/worker');

const PYTHON = findPython();
const REPO = repositoryRoot();

// Minimal valid 1x1 PNG buffer & data URL
const PNG_1X1 = Buffer.from(
  '89504e470d0a1a0a0000000d49484452000000010000000108060000001f15c4890000000d49444154789c6360000000020001e221bc330000000049454e44ae426082',
  'hex',
);
const PNG_DATA_URL = 'data:image/png;base64,' + PNG_1X1.toString('base64');

function temp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

function httpGet(url) {
  return new Promise((resolve, reject) => {
    http.get(url, res => {
      let body = '';
      res.on('data', c => { body += c; });
      res.on('end', () => resolve({ status: res.statusCode, body }));
    }).on('error', reject);
  });
}

test('preflight: catches conflict markers, empty code, broken JSON/JS/Python, failing tests, and web errors at zero token cost', async () => {
  const dir = temp('sa-preflight-');
  try {
    fs.writeFileSync(path.join(dir, 'conflict.js'), 'const a = 1;\n<<<<<<< HEAD\nconst b = 2;\n=======\nconst b = 3;\n>>>>>>> branch\n');
    fs.writeFileSync(path.join(dir, 'empty.js'), '');
    fs.writeFileSync(path.join(dir, 'bad.json'), '{broken');
    fs.writeFileSync(path.join(dir, 'bad.js'), 'function broken( { return 1;');
    fs.writeFileSync(path.join(dir, 'bad.py'), 'def broken(:\n  pass\n');

    const bad = await preflight.run({ cwd: dir, files: ['conflict.js', 'empty.js', 'bad.json', 'bad.js', 'bad.py'], python: PYTHON, runTests: false });
    assert.equal(bad.ok, false);
    assert.ok(bad.problems.some(p => /冲突标记/.test(p)));
    assert.ok(bad.problems.some(p => /empty\.js.*空的/.test(p)));
    assert.ok(bad.problems.some(p => /bad\.json/.test(p)));
    assert.ok(bad.problems.some(p => /bad\.js/.test(p)));
    assert.ok(bad.problems.some(p => /bad\.py/.test(p)));

    // Clean directory with passing unittest & web preview smoke check
    const goodDir = temp('sa-preflight-ok-');
    try {
      fs.writeFileSync(path.join(goodDir, 'app.js'), 'const ok = true;\nconsole.log(ok);\n');
      fs.writeFileSync(path.join(goodDir, 'config.json'), '{"ok":true}\n');
      fs.writeFileSync(path.join(goodDir, 'test_sample.py'), 'import unittest\nclass T(unittest.TestCase):\n    def test_ok(self): self.assertEqual(1+1, 2)\n');
      const okRes = await preflight.run({
        cwd: goodDir, files: ['app.js', 'config.json', 'test_sample.py'], python: PYTHON,
        webCheck: async () => ({ captured: true, blank: false, errors: [] }),
      });
      assert.equal(okRes.ok, true);
      assert.equal(okRes.testsPassed, true);
      assert.equal((await preflight.run({ cwd: goodDir, files: ['app.js'], runTests: false })).testsPassed, false);
      assert.match(okRes.summary, /基础语法和冲突检查通过/);
      assert.match(okRes.summary, /自动测试.*通过/);
      assert.match(okRes.summary, /无控制台报错/);

      // Web runtime error fails the gate
      const webBad = await preflight.run({
        cwd: goodDir, files: ['app.js'], python: PYTHON, runTests: false,
        webCheck: async () => ({ captured: true, blank: false, errors: ['ReferenceError: foo is not defined'] }),
      });
      assert.equal(webBad.ok, false);
      assert.ok(webBad.problems.some(p => /ReferenceError/.test(p)));
    } finally { fs.rmSync(goodDir, { recursive: true, force: true }); }
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('preview: loopback static server refuses traversal and symlinks; ArtifactStore stores PNGs and stages for review', async () => {
  const dir = temp('sa-preview-');
  try {
    const site = path.join(dir, 'site');
    fs.mkdirSync(site);
    fs.writeFileSync(path.join(site, 'index.html'), '<h1>Hello</h1>');
    fs.writeFileSync(path.join(dir, 'secret.txt'), 'top-secret');
    fs.symlinkSync(path.join(dir, 'secret.txt'), path.join(site, 'link.txt'));

    assert.equal(preview.detectHtmlEntry(site, ['index.html']), 'index.html');
    const srv = await preview.startStaticServer(site);
    try {
      const ok = await httpGet(srv.url + '/index.html');
      assert.equal(ok.status, 200);
      assert.match(ok.body, /Hello/);
      const esc = await httpGet(srv.url + '/../secret.txt');
      assert.notEqual(esc.status, 200);
      const sym = await httpGet(srv.url + '/link.txt');
      assert.equal(sym.status, 403);
    } finally { await srv.close(); }

    const store = new preview.ArtifactStore(path.join(dir, 'artifacts'), {
      captureImpl: async (_folder, entry) => ({
        captured: true, entry, title: '测试页', blank: false, errors: [], desktopPng: PNG_1X1, mobilePng: PNG_1X1,
      }),
    });
    const cap = await store.capture('req-1', 0, site, ['index.html'], { commit: 'abcdef123456' });
    assert.equal(cap.captured, true);
    const view = store.viewFor('req-1');
    assert.ok(view['0'].desktop.startsWith('data:image/png;base64,'));
    assert.ok(view['0'].mobile.startsWith('data:image/png;base64,'));

    const snap = path.join(dir, 'snap');
    fs.mkdirSync(snap);
    const placed = store.placeForReview('req-1', 0, snap);
    assert.deepEqual(placed, ['.super-agent-preview/desktop.png', '.super-agent-preview/mobile.png']);
    assert.ok(fs.existsSync(path.join(snap, '.super-agent-preview', 'desktop.png')));
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('workspace: rollback restores replaced/deleted files, removes newly added files, refuses hand-edited conflicts; shareDeps stays out of git', async () => {
  const dir = temp('sa-rollback-');
  try {
    const project = path.join(dir, 'project');
    const backups = path.join(dir, 'backups');
    fs.mkdirSync(path.join(project, 'node_modules', 'demo-pkg'), { recursive: true });
    fs.writeFileSync(path.join(project, 'node_modules', 'demo-pkg', 'index.js'), 'module.exports = 42;\n');
    fs.writeFileSync(path.join(project, 'keep.txt'), 'original\n');
    fs.writeFileSync(path.join(project, 'gone.txt'), 'to-delete\n');

    const ws = new Workspace(path.join(dir, 'work'));
    await ws.create(project);
    const lane = await ws.lane(0);
    const linked = await ws.shareDeps(project, lane, { copy: true });
    assert.deepEqual(linked, ['node_modules']);
    assert.ok(fs.existsSync(path.join(lane, 'node_modules', 'demo-pkg', 'index.js')));
    // a lane gets its own copy: what an AI does to it never reaches the user's real node_modules
    assert.ok(!fs.lstatSync(path.join(lane, 'node_modules')).isSymbolicLink());
    fs.rmSync(path.join(lane, 'node_modules', 'demo-pkg'), { recursive: true });
    assert.ok(fs.existsSync(path.join(project, 'node_modules', 'demo-pkg', 'index.js')));
    fs.cpSync(path.join(project, 'node_modules'), path.join(lane, 'node_modules'), { recursive: true });

    fs.writeFileSync(path.join(lane, 'keep.txt'), 'modified\n');
    fs.rmSync(path.join(lane, 'gone.txt'));
    fs.mkdirSync(path.join(lane, 'newdir'), { recursive: true });
    fs.writeFileSync(path.join(lane, 'newdir', 'added.txt'), 'brand-new\n');

    await ws.laneCommit(0, 'round 1');
    await ws.integrate(0, 'merge module 1');
    const changed = (await ws.changes()).files.map(f => f.path);
    assert.ok(!changed.some(p => p.includes('node_modules')));

    const applied = await ws.apply(project, backups, { proposal: await ws.propose(project), label: '首次交付' });
    assert.ok(applied.restoreId);
    assert.equal(fs.readFileSync(path.join(project, 'keep.txt'), 'utf8'), 'modified\n');
    assert.equal(fs.existsSync(path.join(project, 'gone.txt')), false);
    assert.equal(fs.readFileSync(path.join(project, 'newdir', 'added.txt'), 'utf8'), 'brand-new\n');

    const list = Workspace.listBackups(backups);
    assert.equal(list.length, 1);
    assert.equal(list[0].label, '首次交付');
    assert.equal(list[0].restoredCount, 2);
    assert.equal(list[0].removedCount, 1);

    // Hand edit blocks rollback safely
    fs.writeFileSync(path.join(project, 'keep.txt'), 'user-hand-edit\n');
    await assert.rejects(ws.rollback(project, backups, applied.restoreId), /手动改过/);

    // Restore delivered content -> rollback succeeds cleanly
    fs.writeFileSync(path.join(project, 'keep.txt'), 'modified\n');
    const rb = await ws.rollback(project, backups, applied.restoreId);
    assert.equal(fs.readFileSync(path.join(project, 'keep.txt'), 'utf8'), 'original\n');
    assert.equal(fs.readFileSync(path.join(project, 'gone.txt'), 'utf8'), 'to-delete\n');
    assert.equal(fs.existsSync(path.join(project, 'newdir', 'added.txt')), false);
    assert.equal(fs.existsSync(path.join(project, 'newdir')), false);
    assert.deepEqual(rb.removed, ['newdir/added.txt']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('attachments: validates magic bytes, enforces limit, stages read-only copies, and removes cleanly', () => {
  const dir = temp('sa-attach-');
  try {
    const store = new AttachmentStore(path.join(dir, 'attachments'));
    assert.throws(() => store.save('req-1', [{ dataUrl: 'data:image/png;base64,bm90LWEtcG5n', name: 'fake.png' }]), /格式不对/);
    const saved = store.save('req-1', [{ dataUrl: PNG_DATA_URL, name: 'mockup.png', note: '照这个配色' }]);
    assert.equal(saved.length, 1);
    assert.equal(saved[0].name, 'mockup.png');

    const work = path.join(dir, 'lane');
    fs.mkdirSync(work);
    const addendum = store.stageInto('req-1', work);
    assert.match(addendum, /\.super-agent-refs\/ref-1\.png/);
    assert.ok(fs.existsSync(path.join(work, '.super-agent-refs', 'ref-1.png')));

    const after = store.remove('req-1', saved[0].id);
    assert.equal(after.length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('arena: runs two providers concurrently in isolated candidate lanes and adopts winning commit', async () => {
  const dir = temp('sa-arena-');
  try {
    const project = path.join(dir, 'project');
    fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'index.html'), '<p>old</p>');

    const ws = new Workspace(path.join(dir, 'work'));
    await ws.create(project);
    const store = new arena.ArenaStore(path.join(dir, 'arenas'));
    const artStore = new preview.ArtifactStore(path.join(dir, 'artifacts'), {
      captureImpl: async (_folder, entry) => ({
        captured: true, entry, title: 'v', blank: false, errors: [], desktopPng: PNG_1X1, mobilePng: PNG_1X1,
      }),
    });

    const record = await arena.runRace({
      request: 'req-a', moduleIdx: 0, moduleName: '首页', prompt: '做一个首页',
      ws, projectFolder: project, store, artifacts: artStore, secretOf: () => null,
      contestants: [
        { provider: 'claude', model: 'sonnet', name: 'Claude' },
        { provider: 'codex', model: null, name: 'Codex' },
      ],
      runAI: async (provider, _prompt, { cwd }) => {
        fs.writeFileSync(path.join(cwd, 'index.html'), '<h1>made by ' + provider + '</h1>');
        return { tail: '<<<RESULT_JSON\n{"summary":"由 ' + provider + ' 完成","how_to_try":"打开 index.html","parts":[]}\nRESULT_JSON>>>' };
      },
    });
    assert.equal(record.status, 'ready');
    assert.equal(record.candidates.length, 2);
    assert.equal(record.candidates[0].gateOk, true);
    assert.equal(record.candidates[1].gateOk, true);

    await ws.adoptCandidate(0, record.candidates[1].commit);
    assert.match(fs.readFileSync(path.join(ws.laneDir(0), 'index.html'), 'utf8'), /made by codex/);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('memory: verified project gotchas are scoped per project, injected into planning, persisted, and forgettable', () => {
  const dir = temp('sa-gotcha-');
  try {
    const file = path.join(dir, 'memory.json');
    const mem = new Memory(file);
    assert.equal(mem.noteGotcha('/proj/a', '导出 CSV 必须加 UTF-8 BOM 否则 Excel 乱码'), true);
    assert.equal(mem.noteGotcha('/proj/b', 'SQLite 表名是 orders_v2'), true);
    assert.equal(mem.listGotchas('/proj/a').length, 1);
    assert.ok(mem.forPlanning('/proj/a').some(x => /UTF-8 BOM/.test(x)));
    assert.ok(!mem.forPlanning('/proj/a').some(x => /orders_v2/.test(x)));

    const reloaded = new Memory(file);
    assert.equal(reloaded.listGotchas('/proj/a')[0].text, '导出 CSV 必须加 UTF-8 BOM 否则 Excel 乱码');
    reloaded.forgetGotcha('/proj/a', '导出 CSV 必须加 UTF-8 BOM 否则 Excel 乱码');
    assert.equal(reloaded.listGotchas('/proj/a').length, 0);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('worker + backend: zero-token preflight gate rejects broken JS before invoking review AI, then passes evidence on fix', async () => {
  const dir = temp('sa-worker-gate-');
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'README.md'), 'demo\n');
  fs.writeFileSync(path.join(project, 'package.json'), JSON.stringify({ scripts: { test: 'node check.js' } }));
  fs.writeFileSync(path.join(project, 'check.js'), "require('node:assert/strict').equal(require('./calc')(2, 3), 5);");
  const backend = new Backend({ python: PYTHON, repository: REPO, dataDir: path.join(dir, 'data') });
  try {
    const req = await backend.request('request.submit', { folder: project, text: '加一个计算脚本' });
    const draft = await backend.request('outline.fast', {
      folder: project, request: req.id,
      agents: [
        { id: 'claude', name: 'Claude', strengths: '写', models: [{ model: 'sonnet', label: 'Sonnet' }] },
        { id: 'codex', name: 'Codex', strengths: '查', models: [{ model: null, label: '默认' }] },
      ],
      write: { provider: 'claude', model: 'sonnet' },
      review: { provider: 'codex', model: null },
    });
    await backend.request('outline.approve', { folder: project, request: req.id, version: draft.version, digest: draft.digest });
    await backend.request('work.start', { folder: project, request: req.id, scope: 'request' });

    const calls = [];
    let writeCount = 0;
    const worker = new Worker({
      call: (method, params) => backend.request(method, { folder: project, ...params }),
      workRoot: path.join(dir, 'work'),
      secretOf: () => null,
      preflight: ({ cwd, files }) => preflight.run({ cwd, files, python: PYTHON }),
      reviewContext: () => ({ available: ['claude', 'codex'], quotas: { codex: { left: 0 } }, externalAction: false }),
      run: async (provider, prompt, { mode, cwd, model, resume, blindReview }) => {
        calls.push({ provider, mode, prompt, model, resume, blindReview });
        if (mode === 'write') {
          writeCount += 1;
          // Round 1 writes broken syntax -> preflight MUST catch and send back WITHOUT calling review!
          fs.writeFileSync(path.join(cwd, 'calc.js'), writeCount === 1 ? 'function add(a, b { return a + b; }\n' : 'module.exports = function add(a, b) { return a + b; };\n');
          return { tail: '<<<RESULT_JSON\n{"summary":"写了 calc.js","how_to_try":"运行 node calc.js","parts":[]}\nRESULT_JSON>>>' };
        }
        return { tail: '<<<REVIEW_JSON\n{"verdict":"ok","problems":[],"criteria":[{"index":1,"result":"pass","evidence":"通过"},{"index":2,"result":"pass","evidence":"打开看"}]}\nREVIEW_JSON>>>' };
      },
    });
    await worker.begin(project, req.id);
    // Exactly 2 writes and ONLY 1 review (first broken write was stopped by zero-token gate!)
    assert.equal(calls.filter(c => c.mode === 'write').length, 2);
    assert.equal(calls.filter(c => c.mode === 'review').length, 1);
    assert.match(calls[1].prompt, /语法错误/);
    const review = calls[2];
    assert.match(review.prompt, /加一个计算脚本/);
    assert.match(review.prompt, /自动体检与试跑证据/);
    assert.match(review.prompt, /npm test/);
    assert.match(review.prompt, /\+module.exports = function add/);
    assert.doesNotMatch(review.prompt, /写了 calc.js|运行 node calc.js/);
    assert.equal(review.resume, undefined);
    assert.deepEqual(review.blindReview, { provider: 'claude', model: 'opus', mode: 'degraded' });
    assert.equal(review.provider, calls[1].provider);
    assert.notEqual(review.model, calls[1].model);
    const state = await backend.request('work.state', { folder: project, request: req.id });
    assert.ok(state.degraded_review);
    assert.match(require('../src/renderer/friendly').reviewNotice(state), /同厂商降级盲审/);
  } finally {
    await cleanup(backend, dir);
  }
});

test('the page server closes although a connection to it was left open', async () => {
  const site = require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'sa-close-'));
  const srv = await require('../src/preview').startStaticServer(site);
  const left = require('node:net').connect(srv.port, '127.0.0.1');
  left.on('error', () => {});
  await new Promise(r => left.once('connect', r));
  const how = await Promise.race([srv.close().then(() => 'closed'), new Promise(r => setTimeout(r, 3000, 'held'))]);
  left.destroy();
  assert.equal(how, 'closed');
});

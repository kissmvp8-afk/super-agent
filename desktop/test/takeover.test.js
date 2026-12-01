'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { execFileSync } = require('node:child_process');
const { Takeover } = require('../src/takeover');
const { scan, hash } = require('../src/project-inventory');
const { Workspace } = require('../src/workspace');
const { Machines } = require('../src/machine');
const research = require('../src/research');
function fixture(t) {
  const privateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'takeover-'));
  t.after(() => fs.rmSync(privateDir, { recursive: true, force: true }));
  const root = path.join(privateDir, 'project');
  fs.mkdirSync(root);
  const write = (p, s) => {
    const f = path.join(root, p);
    fs.mkdirSync(path.dirname(f), { recursive: true });
    fs.writeFileSync(f, s);
  };
  const bytes = () =>
    Object.fromEntries(
      fs
        .readdirSync(root, { recursive: true, withFileTypes: true })
        .filter((f) => f.isFile())
        .map((f) => {
          const p = path.join(f.parentPath, f.name);
          return [path.relative(root, p), hash(fs.readFileSync(p))];
        })
    );
  return { privateDir, root, write, bytes };
}
test('two earlier tita runs: inventory is read only, one confirmation imports history and resumes the better checkpoint', async (t) => {
  const { privateDir, root, write, bytes } = fixture(t);
  write('train.py', 'print("training")');
  write('evaluate.py', '');
  write(
    'thresholds.json',
    JSON.stringify({ thresholds: [{ key: 'distance', label: '距离', unit: 'm', target: 0.5, op: '<=' }] })
  );
  for (const [run, value] of [
    ['first', 0.8],
    ['second', 0.55],
  ]) {
    write('runs/' + run + '/log.csv', 'step,distance,reward\n0,1,2\n1,' + value + ',8\n');
    write('runs/' + run + '/weights.pt', 'synthetic checkpoint');
    write('runs/' + run + '/config.yaml', 'seed: 1');
  }
  write('results.csv', 'run,distance,checkpoint\nfirst,0.8,runs/first/weights.pt\nsecond,0.55,runs/second/weights.pt\n');
  write('sources.md', '# 依据\n试验控制初速度。');
  write('paper/method.tex', '\\section{方法}\n已有的初稿。');
  write('secrets.json', 'NEVER_READ_TEST_MARKER');
  fs.mkdirSync(path.join(privateDir, 'outside'));
  fs.symlinkSync(path.join(privateDir, 'outside'), root + '/external');
  const before = bytes(),
    intake = new Takeover(path.join(privateDir, 'state'));
  const preview = await intake.preview(root);
  assert.deepEqual(preview.layers, ['survey', 'research', 'writing']);
  assert.equal(preview.info.research.runs.length, 2);
  assert.equal(preview.best, 'runs/second');
  assert.equal(intake.get(root), null);
  const state = { rounds: [] };
  intake.importResearch(null, state);
  assert.deepEqual(state.rounds, []);
  const approved = await intake.confirm(root, { id: preview.id, layers: preview.layers, best: preview.best });
  intake.importResearch(approved, state);
  intake.importResearch(approved, state);
  assert.deepEqual(
    state.rounds.map((r) => [r.n, r.data.metrics.distance]),
    [
      [0, 0.8],
      [1, 0.55],
    ]
  );
  assert.deepEqual(state.rounds[1].data.curves.reward, [
    [0, 2],
    [1, 8],
  ]);
  assert.equal(state.resume.checkpoint, 'runs/second/weights.pt');
  assert.equal(state.resume.config, 'runs/second/config.yaml');
  assert.equal(research.nextAction({ ...state, roadmap: {}, confirmed: true }).n, 2);
  assert.match(intake.context(root, 'survey'), /试验控制初速度/);
  assert.match(intake.context(root, 'writing'), /已有的初稿/);
  const ws = new Workspace(path.join(privateDir, 'work'));
  await ws.create(root);
  assert.equal(fs.existsSync(path.join(ws.files, state.resume.checkpoint)), false);
  const machine = new Machines();
  const reference = await machine.reference({ kind: 'local' }, root, state.resume.checkpoint);
  assert.ok(reference.includes(path.join('runs','second','weights.pt')));
  assert.equal(await machine.reference({kind:'local'},root,'runs\\second\\weights.pt'),reference);
  await assert.rejects(machine.reference({kind:'local'},root,'external/weights.pt'),/找不到/);
  machine.exec = async () => ({ code: 1, tail: '' });
  await assert.rejects(
    machine.reference({ kind: 'ssh', os: 'linux', folder: '/project', host: 'example' }, root, state.resume.checkpoint),
    /找不到/
  );
  const vault = path.join(privateDir, 'vault');
  fs.mkdirSync(vault);
  intake.sync(root, vault, approved);
  const dir = path.join(vault, 'Super Agent', '目前进度', fs.readdirSync(path.join(vault, 'Super Agent', '目前进度'))[0]);
  const note = path.join(dir, '研究.md');
  fs.appendFileSync(note, '\n我的注释\n');
  intake.sync(root, vault, approved);
  const written = fs.readFileSync(note, 'utf8');
  assert.match(written, /0.55/);
  assert.ok(written.endsWith('我的注释\n'));
  assert.deepEqual(bytes(), before);
  assert.doesNotMatch(JSON.stringify(preview), /NEVER_READ_TEST_MARKER/);
});
test('ordinary repo: failing test report, open issues/PRs, two unmerged branches, TODO and byte-identical source', async (t) => {
  const { privateDir, root, write, bytes } = fixture(t);
  const git = (...args) =>
    execFileSync('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', ...args], {
      cwd: root,
      stdio: 'pipe',
    });
  git('init', '-b', 'main');
  write('README.md', '# 已经可以录入');
  write('app.js', '// TODO 补上月报');
  write('test/app.test.js', 'throw Error("fixture")');
  write('test-results.xml', '<testsuite failures="1"/>');
  git('add', '.');
  git('commit', '-m', 'base');
  for (const name of ['monthly', 'export']) {
    git('switch', '-c', name, 'main');
    git('commit', '--allow-empty', '-m', name);
  }
  git('switch', 'main');
  const before = bytes();
  const tkr = new Takeover(path.join(privateDir, 'state'), {
    github: async () => ({ issues: [{ number: 1, title: '月报' }], prs: [{ number: 2, title: '导出' }] }),
  });
  const p = await tkr.preview(root);
  assert.deepEqual(p.layers, ['build']);
  assert.deepEqual(p.info.build.branches, ['export', 'monthly']);
  assert.match(p.notes.build, /失败/);
  assert.match(p.notes.build, /已.*录入/);
  assert.match(p.notes.build, /#2 导出/);
  await tkr.confirm(root, { ...p, notes: { build: p.notes.build + '\n只补月报' } });
  assert.match(tkr.context(root, 'build'), /只补月报/);
  assert.deepEqual(bytes(), before);
  write('app.js', 'update');
  await assert.rejects(tkr.confirm(root, p), /变化/);
});

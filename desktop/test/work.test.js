'use strict';
// The work on an approved outline: the work copy (workspace.js), the runs with per-level models (planner.js), and the worker loop
// (worker.js) against the real Python backend, with fake programs standing in for the vendors' CLIs. Nothing real is run or signed in.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const planner = require('../src/planner');
const providers = require('../src/providers');
const { Backend, findPython, repositoryRoot } = require('../src/backend');
const { Worker } = require('../src/worker');
const { Workspace, safeRelative } = require('../src/workspace');

const unix = process.platform !== 'win32';
const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();

function temp(prefix) { return fs.mkdtempSync(path.join(os.tmpdir(), prefix)); }

test('starting and opening a request share recovery and restore the private work copy before claiming its next step', async () => {
  for (const viewFirst of [false, true]) {
    const events = [], clean = Promise.withResolvers();
    const worker = new Worker({call:async (method, params) => {
      if (method === 'work.interrupted') { events.push('inspect'); return {steps:[7]}; }
      if (method === 'work.abandon') { events.push(['close', params.steps]); return {abandoned:1}; }
      if (method === 'work.next') { events.push('next'); return {action:'finished'}; }
    }});
    worker.workspace = () => ({exists:() => true, reset:async () => events.push('reset'),
      resetLanes:async () => { events.push('lanes'); await clean.promise; }, create:async () => events.push('ready')});
    const view = viewFirst && worker.recover('r', 'lab');
    const run = worker.begin('lab', 'r');
    await new Promise(setImmediate);
    const during = [...events];
    const secondView = worker.recover('r', 'lab');
    clean.resolve();
    await Promise.all([view, run, secondView]);
    assert.deepEqual(during, ['inspect', 'reset', 'lanes']);
    assert.deepEqual(events, ['inspect', 'reset', 'lanes', ['close', [7]], 'ready', 'next']);
  }
});

test('a failed work-copy reset leaves the interrupted step on the ledger for the next startup', async () => {
  let open = true, resets = 0, claims = 0;
  const worker = new Worker({call:async method => {
    if (method === 'work.interrupted') return {steps:open ? [4] : []};
    if (method === 'work.abandon') { const count = Number(open); open = false; return {abandoned:count}; }
    if (method === 'work.next') { claims++; return {action:'finished'}; }
  }});
  worker.workspace = () => ({exists:() => true, reset:async () => {
    if (++resets === 1) throw Error('工作副本暂时不可写');
  }, resetLanes:async () => {}, create:async () => {}});
  await assert.rejects(worker.recover('r', 'lab'), /暂时不可写/);
  assert.equal(open, true);
  await worker.begin('lab', 'r');
  assert.equal(open, false);
  assert.equal(resets, 2);
  assert.equal(claims, 1);
});

test('models: the presets per level, and names that are refused on the command line', () => {
  assert.equal(providers.modelFor('claude', 'normal'), 'sonnet');
  assert.equal(providers.modelFor('claude', 'hard'), 'opus');
  assert.equal(providers.modelFor('deepseek', 'normal'), 'deepseek/deepseek-flash');
  assert.equal(providers.modelFor('codex', 'hard'), 'gpt-6.3-astra');
  assert.equal(providers.modelFor('kimi', 'hard'), null);   // not verified: the program's own default
  assert.match(providers.strengths('claude'), /写代码/);
  assert.deepEqual(planner.argsFor('claude', 'write', 'opus'), ['--model', 'opus', '--effort', 'high', '-p', '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits']);
  assert.deepEqual(planner.argsFor('codex', 'review', 'gpt-x'), ['exec', '-m', 'gpt-x', '--skip-git-repo-check', '-s', 'read-only', '-']);
  assert.deepEqual(planner.argsFor('antigravity', 'plan', null), planner.HEADLESS.antigravity.args);
  assert.deepEqual(planner.argsFor('gemini', 'plan', null), planner.HEADLESS.antigravity.args);   // an older outline
  assert.deepEqual(planner.argsFor('antigravity', 'write', 'gemini-3.8-flash'), ['--model', 'gemini-3.8-flash', '--mode', 'accept-edits', '-p',
    planner.WRITE.antigravity.args[3]]);
  const deepseek = planner.argsFor('deepseek', 'write', 'deepseek/deepseek-flash');
  assert.equal(deepseek[deepseek.indexOf('-m') + 1], 'deepseek/deepseek-flash');
  for (const bad of ['opus 5', 'a&b', '"x"', '-rf', 'x'.repeat(81), 'a|b', '%PATH%', 'a;b']) {
    assert.throws(() => planner.argsFor('claude', 'write', bad), /模型名称/, bad);
  }
  assert.throws(() => planner.argsFor('deepseek', 'write', 'zhipuai/glm-5.3'), /deepseek\//);
  for (const table of Object.values(planner.MODES)) {
    for (const [id, spec] of Object.entries(table)) for (const arg of spec.args) assert.ok(!/\s/.test(arg), id + ': ' + arg);
  }
});

test('paths from git that could leave the folder are refused', () => {
  for (const bad of ['../x', '/etc/passwd', 'a/../../b', 'C:/x', 'a\\b', 'a//b', './a', 'a/./b', '', 'a:b']) {
    assert.equal(safeRelative(bad), null, bad);
  }
  assert.deepEqual(safeRelative('src/app.js'), ['src', 'app.js']);
});

test('the work copy: the project is copied, versions are recorded outside it, a check sees exactly one version, applying is careful',
  { skip: !hasGit }, async () => {
    const dir = temp('sa-ws-');
    const project = path.join(dir, '我的项目');
    fs.mkdirSync(path.join(project, 'src'), { recursive: true });
    fs.mkdirSync(path.join(project, 'node_modules', 'x'), { recursive: true });
    fs.mkdirSync(path.join(project, '.git'));
    fs.writeFileSync(path.join(project, 'src', 'app.js'), 'v1\n');
    fs.writeFileSync(path.join(project, 'keep.txt'), 'keep\n');
    fs.writeFileSync(path.join(project, 'old.txt'), 'old\n');
    fs.writeFileSync(path.join(project, 'node_modules', 'x', 'big.js'), 'dependency\n');
    fs.writeFileSync(path.join(project, '.git', 'config'), '[core]\n');
    if (unix) fs.symlinkSync('/etc', path.join(project, 'outside'));
    try {
      const ws = Workspace.for(path.join(dir, 'work'), 'request-1');
      const first = await ws.create(project);
      assert.match(first, /^[0-9a-f]{40}$/);
      assert.deepEqual(fs.readdirSync(ws.files).sort(), ['keep.txt', 'old.txt', 'src']);   // no .git, node_modules or link
      assert.equal(fs.existsSync(path.join(ws.files, '.git')), false, 'git\'s records are outside the work copy');
      assert.equal(await ws.create(project), first, 'created once per request');
      // a step: change, add, delete; and a task file that is never recorded
      fs.writeFileSync(path.join(ws.files, 'src', 'app.js'), 'v2\n');
      fs.writeFileSync(path.join(ws.files, 'new.txt'), 'new\n');
      fs.rmSync(path.join(ws.files, 'old.txt'));
      fs.writeFileSync(path.join(ws.files, '.super-agent-task.md'), 'the prompt');
      fs.mkdirSync(path.join(ws.files, 'node_modules'));
      fs.writeFileSync(path.join(ws.files, 'node_modules', 'dep.js'), 'installed by the AI\n');
      const second = await ws.commit('模块 1');
      // a stopped step: its changes are thrown away; installed dependencies stay
      fs.writeFileSync(path.join(ws.files, 'src', 'app.js'), 'half done\n');
      fs.writeFileSync(path.join(ws.files, 'stray.txt'), 'x');
      await ws.reset();
      assert.equal(fs.readFileSync(path.join(ws.files, 'src', 'app.js'), 'utf8'), 'v2\n');
      assert.equal(fs.existsSync(path.join(ws.files, 'stray.txt')), false);
      assert.equal(fs.existsSync(path.join(ws.files, 'node_modules', 'dep.js')), true);
      // the checking AI gets exactly the files of one version, in a throwaway folder
      const snap = await ws.snapshot(first);
      assert.equal(fs.readFileSync(path.join(snap, 'src', 'app.js'), 'utf8'), 'v1\n');
      assert.deepEqual(fs.readdirSync(snap).sort(), ['keep.txt', 'old.txt', 'src']);
      Workspace.discard(snap);
      assert.equal(fs.existsSync(snap), false);
      await assert.rejects(ws.snapshot('HEAD; rm -rf /'), /版本不对/);
      // what changed, and applying it
      const { head, files } = await ws.changes();
      assert.equal(head, second);
      assert.deepEqual(files.sort((a, b) => a.path.localeCompare(b.path)),
        [{ status: 'A', path: 'new.txt' }, { status: 'D', path: 'old.txt' }, { status: 'M', path: 'src/app.js' }]);
      fs.writeFileSync(path.join(project, 'src', 'app.js'), 'the user changed it meanwhile\n');
      await assert.rejects(ws.apply(project, path.join(dir, 'backups'), { proposal: await ws.propose(project) }), /被改过（src\/app\.js）/);
      assert.equal(fs.existsSync(path.join(project, 'new.txt')), false, 'a refused apply changes nothing');
      fs.writeFileSync(path.join(project, 'src', 'app.js'), 'v1\n');
      const applied = await ws.apply(project, path.join(dir, 'backups'), { proposal: await ws.propose(project) });
      assert.deepEqual(applied.files.sort(), ['new.txt', 'old.txt', 'src/app.js']);
      assert.equal(fs.readFileSync(path.join(project, 'src', 'app.js'), 'utf8'), 'v2\n');
      assert.equal(fs.readFileSync(path.join(project, 'new.txt'), 'utf8'), 'new\n');
      assert.equal(fs.existsSync(path.join(project, 'old.txt')), false);
      assert.equal(fs.readFileSync(path.join(project, 'keep.txt'), 'utf8'), 'keep\n');
      assert.equal(fs.readFileSync(path.join(applied.backup, 'src', 'app.js'), 'utf8'), 'v1\n');
      assert.equal(fs.readFileSync(path.join(applied.backup, 'old.txt'), 'utf8'), 'old\n');
      assert.equal(fs.existsSync(path.join(project, '.super-agent-task.md')), false);
      assert.equal(fs.readFileSync(path.join(project, '.git', 'config'), 'utf8'), '[core]\n', 'the project\'s own git is untouched');
      // 说一句话就能改: a later change starts from what was put there; applying again carries only that change
      fs.writeFileSync(path.join(ws.files, 'new.txt'), 'bigger\n');
      await ws.commit('一句话改：再大一点');
      assert.deepEqual((await ws.changes()).files, [{ status: 'M', path: 'new.txt' }]);
      const again = await ws.apply(project, path.join(dir, 'backups'), { proposal: await ws.propose(project) });
      assert.deepEqual(again.files, ['new.txt']);
      assert.equal(fs.readFileSync(path.join(project, 'new.txt'), 'utf8'), 'bigger\n');
      assert.equal(ws.base().first, first, 'the version before any work is kept');
      const diff = await ws.diffText(first, second);   // a recheck shows the checker only this
      assert.match(diff, /-v1\n\+v2/);
      assert.match(await ws.diffText(first, second, 20), /改动太长/);
      await assert.rejects(ws.diffText('HEAD', second), /版本不对/);
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
  });

test('a link made in the work copy is never put into the project', { skip: !hasGit || !unix }, async () => {
  const dir = temp('sa-ws-');
  const project = path.join(dir, 'p');
  fs.mkdirSync(project);
  try {
    const ws = Workspace.for(path.join(dir, 'work'), 'r');
    await ws.create(project);
    fs.symlinkSync('/etc/passwd', path.join(ws.files, 'link'));
    await ws.commit('x');
    await assert.rejects(ws.propose(project), /链接或特殊文件/);
    assert.deepEqual(fs.readdirSync(project), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

// ---- the worker loop with the real backend and fake programs -------------------------------------------------------------------
// Who does each module is written in the outline: the normal module to Sonnet, the hard one to Opus; Codex checks both.
const OUTLINE = {
  goal: '记账小工具',
  modules: [
    { name: '记一笔账', folder: 'entry', what: '记下来', criteria: [{ text: '保存后还在', check: 'auto' }], level: 'normal',
      dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: null } },
      reuse: [{ id: 'm-0123456789abcdef', name: '记账表格', source: 'local', why: '表格现成' }] },
    { name: '按月看总数', folder: 'total', after: ['entry'], what: '看总数', criteria: [{ text: '总数正确', check: 'auto' }, { text: '一眼能看清', check: 'screenshot' }], level: 'hard',
      dispatch: { write: { provider: 'claude', model: 'opus' }, review: { provider: 'codex', model: 'gpt-x' } } },
  ],
  questions: [],
};

function fakes(bin, log) {
  // write mode (claude): log argv, write a file named after the module, optionally sleep first, then report.
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
{ printf 'claude'; for a in "$@"; do printf ' [%s]' "$a"; done; echo " cwd:$(pwd)"; } >> '${log}'
input=$(cat)
n=$(printf '%s' "$input" | sed -n 's/^这次只做模块 \\([0-9]*\\)：.*/\\1/p')
echo "第 $n 个模块开始" > "module$n.txt"
if [ -n "$FAKE_SHARED" ]; then echo "模块 $n 的入口" > index.html; fi
echo "reuse:$(cat .super-agent-reuse/*/table.js 2>/dev/null)" >> '${log}.reuse'
if [ -n "$FAKE_BOARD" ] && [ "$n" = 1 ]; then
  mkdir -p modules/m0 && echo 'export function save(entry, when) {}' > modules/m0/store.js
  echo "<<<RESULT_JSON"
  echo '{"summary": "做好了存储", "how_to_try": "看", "messages": [{"to": "m1", "text": "save 要传时间"}]}'
  echo "RESULT_JSON>>>"
  exit 0
fi
if [ -n "$FAKE_BOARD" ]; then
  sleep 3
  cat .super-agent-board/inbox.md > '${log}.inbox'; cat .super-agent-board/board.md > '${log}.board'
  echo "<<<RESULT_JSON"
  echo '{"summary": "做好了页面", "how_to_try": "看", "handled": [1]}'
  echo "RESULT_JSON>>>"
  exit 0
fi
if [ -n "$FAKE_SLEEP" ]; then sleep "$FAKE_SLEEP"; fi
echo "<<<RESULT_JSON"
echo '{"summary": "做好了模块'$n'", "how_to_try": "打开看看"}'
echo "RESULT_JSON>>>"
`, { mode: 0o755 });
  // review mode (codex): log argv and what it sees, then pass every criterion.
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
{ printf 'codex'; for a in "$@"; do printf ' [%s]' "$a"; done; echo " cwd:$(pwd) files:$(ls | tr '\\n' ',')"; } >> '${log}'
input=$(cat)
count=$(printf '%s\\n' "$input" | grep -c '（检查方式：')
items=""
i=1
while [ "$i" -le "$count" ]; do items="$items{\\"index\\": $i, \\"result\\": \\"pass\\", \\"evidence\\": \\"看过了\\"}"; [ "$i" -lt "$count" ] && items="$items, "; i=$((i+1)); done
echo "<<<REVIEW_JSON"
echo "{\\"verdict\\": \\"ok\\", \\"problems\\": [], \\"criteria\\": [$items]}"
echo "REVIEW_JSON>>>"
`, { mode: 0o755 });
}

async function setup(outline = OUTLINE) {
  const dir = temp('sa-worker-');
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  const project = path.join(dir, 'project');
  const log = path.join(dir, 'log');
  for (const d of [home, bin, project]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(project, 'README.md'), '记账\n');
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fakes(bin, log);
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  const call = (method, params) => backend.request(method, { folder: project, ...params });
  const request = (await call('request.submit', { text: '做一个记账小工具' })).id;
  const version = await call('outline.edit', { request, outline });
  await call('outline.approve', { request, version: version.version, digest: version.digest });
  await call('work.start', { request });
  const env = { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh' };
  const events = [];
  const make = extraEnv => new Worker({
    call, workRoot: path.join(dir, 'work'),
    run: (id, prompt, options) => planner.run(id, prompt, { ...options, env: { ...env, ...extraEnv } }),
    secretOf: () => null, onEvent: (kind, payload) => events.push({ kind, ...payload }),
    reuse: async ids => ids.map(id => ({ id, files: { 'table.js': Buffer.from('// 现成的记账表格').toString('base64') } })),
  });
  return { dir, project, log, call, request, make, events, cleanup: () => { backend.stop(); fs.rmSync(dir, { recursive: true, force: true }); } };
}

test('a new worker resumes an interrupted SQLite step without opening the detail page', {skip:!unix || !hasGit}, async t => {
  const box = await setup();
  t.after(box.cleanup);
  const worker = box.make({});
  const ws = worker.workspace(box.request);
  await ws.create(box.project);
  const first = await box.call('work.next', {request:box.request});
  const lane = await ws.lane(first.module);
  fs.writeFileSync(path.join(lane, 'half-written.txt'), '这次还没写完');
  assert.deepEqual(await box.call('work.interrupted', {request:box.request}), {steps:[first.step]});
  await worker.begin(box.project, box.request);
  const state = await box.call('work.state', {request:box.request});
  assert.equal(state.modules[0].steps[0].outcome, 'stopped');
  assert.equal(state.modules[0].state, 'done');
  assert.doesNotMatch(fs.readFileSync(box.log, 'utf8'), /half-written\.txt/);
  assert.deepEqual(fs.readdirSync(box.project), ['README.md']);
});

test('the worker does each module in turn, each step with the model the module was dispatched to, and waits for the user where the outline says so',
  { skip: !unix || !hasGit }, async () => {
    const box = await setup();
    try {
      const worker = box.make({});
      await worker.begin(box.project, box.request);
      const state = await box.call('work.state', { request: box.request });
      assert.deepEqual(state.modules.map(m => m.state), ['done', 'accepting']);   // module 2 has a "screenshot" criterion
      assert.deepEqual(state.modules[1].criteria.map(c => c.result), ['pass', 'pending']);
      const log = fs.readFileSync(box.log, 'utf8').trim().split('\n');
      assert.equal(log.length, 4);
      assert.match(log[0], /^claude \[--model\] \[sonnet\] \[--effort\] \[high\] \[-p\] \[--output-format\] \[stream-json\] \[--verbose\] \[--permission-mode\] \[acceptEdits\] \[--allowedTools\] \[Bash\(npm test\)\] .* cwd:.*\/lanes\/0$/);   // it may run the tests
      assert.match(log[1], /^codex \[exec\] \[--skip-git-repo-check\] \[-s\] \[read-only\] \[-\] cwd:.*super-agent-check-.* files:README.md,module1.txt,$/);
      assert.match(log[2], /^claude \[--model\] \[opus\] /, 'the hard module was dispatched to the hard model');
      assert.match(log[3], /^codex \[exec\] \[-m\] \[gpt-x\] /, 'and its check to the model chosen for it');
      assert.match(log[3], /files:README.md,module1.txt,module2.txt,$/, 'the check sees exactly the version written');
      assert.deepEqual(fs.readdirSync(box.project), ['README.md'], 'the project folder is untouched until the user applies');
      assert.ok(!log.some(l => l.includes('做一个记账小工具')), 'the request never appears on a command line');
      assert.ok(box.events.some(e => e.kind === 'paused' && e.action === 'wait_person'));
      // the reused module was there to read while module 1 was written, and is never recorded or applied
      assert.deepEqual(fs.readFileSync(box.log + '.reuse', 'utf8').trim().split('\n'), ['reuse:// 现成的记账表格', 'reuse:']);
      // the user passes the screenshot criterion; then everything is done
      await box.call('work.decide', { request: box.request, module: 1, criterion: 2, passed: true });
      await worker.begin(box.project, box.request);
      const done = await box.call('work.state', { request: box.request });
      assert.equal(done.finished, true);
      const ws = worker.workspace(box.request);
      const applied = await ws.apply(box.project, path.join(box.dir, 'backups'), { proposal: await ws.propose(box.project) });
      assert.deepEqual(applied.files.sort(), ['module1.txt', 'module2.txt'], 'the reused files are never applied');
      assert.equal(applied.backup, null);
      await box.call('work.applied', { request: box.request, files: applied.files });
      assert.equal((await box.call('work.state', { request: box.request })).applied, true);
    } finally { box.cleanup(); }
  });

test('stop: the running step finishes and nothing new begins', { skip: !unix || !hasGit }, async () => {
  const box = await setup();
  try {
    const worker = box.make({ FAKE_SLEEP: '2' });
    const done = worker.begin(box.project, box.request);
    await new Promise(r => setTimeout(r, 900));
    assert.equal(worker.busy(), true);
    await worker.stop(box.request);
    await done;
    const state = await box.call('work.state', { request: box.request });
    assert.deepEqual(state.modules[0].steps.map(s => [s.kind, s.outcome]), [['write', 'ok']]);
    assert.equal(state.modules[0].state, 'reviewing');
    assert.deepEqual(state.grant, { active: false, expires_at: null, ended: 'stopped', scope: null });
    assert.equal(fs.readFileSync(box.log, 'utf8').trim().split('\n').length, 1, 'no second step began');
    assert.ok(fs.existsSync(path.join(worker.workspace(box.request).laneDir(0), 'module1.txt')), 'the finished step is kept');
  } finally { box.cleanup(); }
});

test('kill: the running program is cancelled and its half-done changes are thrown away', { skip: !unix || !hasGit }, async () => {
  const box = await setup();
  try {
    const worker = box.make({ FAKE_SLEEP: '20' });
    const done = worker.begin(box.project, box.request);
    const files = worker.workspace(box.request).laneDir(0);
    for (let i = 0; i < 100 && !fs.existsSync(path.join(files, 'module1.txt')); i++) await new Promise(r => setTimeout(r, 100));
    await worker.kill(box.request);
    await done;
    const state = await box.call('work.state', { request: box.request });
    assert.deepEqual(state.modules[0].steps.map(s => [s.kind, s.outcome]), [['write', 'stopped']]);
    assert.equal(state.modules[0].state, 'waiting');
    assert.equal(fs.existsSync(path.join(files, 'module1.txt')), false, 'the unfinished change is gone');
    assert.equal(worker.busy(), false);
    const running = () => execFileSync('ps', ['-eo', 'args']).toString().split('\n').filter(l => /^sleep 20$/.test(l.trim()));
    let left = running();
    for (let i = 0; i < 30 && left.length; i++) { await new Promise(r => setTimeout(r, 100)); left = running(); }
    assert.deepEqual(left, [], 'what the program started is stopped too');
  } finally { box.cleanup(); }
});

// Two modules with no prerequisites: both run at once, each in its own lane; both write the same entry file, so the second merge
// conflicts and goes back to its writer, who resolves it; then everything is in the main work copy.
const SIDE_BY_SIDE = {
  goal: '记账小工具',
  modules: [0, 1].map(n => ({ name: '模块' + n, folder: 'm' + n, what: '做' + n, criteria: [{ text: '能用', check: 'auto' }],
    dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: null } } })),
  questions: [],
};

test('modules without prerequisites run side by side; a merge conflict goes back to its writer', { skip: !unix || !hasGit }, async () => {
  const box = await setup(SIDE_BY_SIDE);
  try {
    const worker = box.make({ FAKE_SLEEP: '1', FAKE_SHARED: '1' });
    const done = worker.begin(box.project, box.request);
    let most = 0;
    for (let i = 0; i < 60 && worker.busy(box.request); i++) {
      const now = worker.current(box.request);
      if (now) most = Math.max(most, now.steps.length);
      await new Promise(r => setTimeout(r, 50));
    }
    await done;
    assert.equal(most, 2, 'both modules were written at the same time');
    const state = await box.call('work.state', { request: box.request });
    assert.equal(state.finished, true);
    assert.ok(state.modules.every(m => m.merged));
    const conflicted = state.modules.find(m => m.steps.filter(s => s.kind === 'write').length === 2);
    assert.ok(conflicted, 'one module was sent back once to resolve the conflict');
    assert.equal(conflicted.steps.filter(s => s.kind === 'write')[1].round, 1, 'resolving a conflict is not a round');
    const ws = worker.workspace(box.request);
    assert.deepEqual(fs.readdirSync(ws.files).filter(f => !f.startsWith('.')).sort(), ['README.md', 'index.html', 'module1.txt', 'module2.txt']);
    assert.doesNotMatch(fs.readFileSync(path.join(ws.files, 'index.html'), 'utf8'), /<<<<<<<|>>>>>>>/);
    assert.ok(box.events.some(e => e.kind === 'merged' && e.conflict));
  } finally { box.cleanup(); }
});

test('成品检查: when all is merged a fresh AI looks at the whole product; what it finds goes back to that module, and what is weak is told',
  { skip: !unix || !hasGit }, async () => {
    const box = await setup(SIDE_BY_SIDE);
    try {
      const looks = [], gates = [];
      const worker = box.make({});
      const run = worker.run;
      Object.assign(worker, {
        finalCheck: true, helpers: () => [{ provider: 'deepseek', model: null }], workEffort: () => 'high',
        preflight: async gate => { gates.push(gate); return { ok: true, problems: [], summary: 'npm test 通过' }; },
        run: async (id, prompt, options) => {
          if (id !== 'deepseek') return run(id, prompt, options);
          looks.push({ prompt, mode: options.mode, effort: options.effort, files: fs.readdirSync(options.cwd).filter(f => !f.startsWith('.')).sort(),
            live: worker.current(box.request).final, busy: worker.runningProviders().has('deepseek') });
          const answer = looks.length === 1 ? { verdict: 'changes', problems: [{ module: 2, text: '入口点不开' }], weak: [] }
            : { verdict: 'ok', problems: [], weak: ['没在手机上试过'] };
          return { tail: '<<<FINAL_JSON\n' + JSON.stringify(answer) + '\nFINAL_JSON>>>' };
        },
      });
      await worker.begin(box.project, box.request);
      const state = await box.call('work.state', { request: box.request });
      assert.equal(state.finished, true);
      assert.deepEqual(looks.map(l => [l.mode, l.effort, l.live.round, l.live.provider, l.busy]), [['review', 'high', 1, 'deepseek', true], ['review', 'high', 2, 'deepseek', true]]);
      assert.deepEqual(looks[0].files, ['README.md', 'module1.txt', 'module2.txt'], 'it sees the merged product');
      assert.match(looks[0].prompt, /npm test 通过/);
      const whole = gates.filter(g => g.module === 'final');
      assert.equal(whole.length, 2);
      assert.deepEqual(whole[0].files.sort(), ['module1.txt', 'module2.txt']);
      assert.equal(fs.existsSync(whole[0].cwd), false, 'its copy is thrown away');
      assert.deepEqual(state.modules.map(m => m.steps.filter(s => s.kind === 'write').length), [1, 2]);
      assert.deepEqual(state.weak, ['没在手机上试过']);
      assert.equal(worker.current(box.request), null);
    } finally { box.cleanup(); }
  });

test('成品检查: a program that fails there does not hold up the delivery', { skip: !unix || !hasGit }, async () => {
  const box = await setup(SIDE_BY_SIDE);
  try {
    const worker = box.make({});
    const run = worker.run;
    Object.assign(worker, { finalCheck: true, helpers: () => [{ provider: 'deepseek', model: null }],
      run: async (id, prompt, options) => { if (id === 'deepseek') throw new Error('额度用完了'); return run(id, prompt, options); } });
    await worker.begin(box.project, box.request);
    const state = await box.call('work.state', { request: box.request });
    assert.equal(state.finished, true);
    assert.match(state.weak[0], /没有检查成（额度用完了）/);
  } finally { box.cleanup(); }
});

test('a writer is told how long it has', () => assert.match(planner.writeTimeNote(), /最多 45 分钟/));

test('a module working now sees the notice board and its inbox change while it works; the code is read for what it offers',
  { skip: !unix || !hasGit }, async () => {
    const box = await setup(SIDE_BY_SIDE);
    try {
      const worker = box.make({ FAKE_BOARD: '1' });
      await worker.begin(box.project, box.request);
      const inbox = fs.readFileSync(box.log + '.inbox', 'utf8');
      const board = fs.readFileSync(box.log + '.board', 'utf8');
      assert.match(inbox, /- #1 来自「模块0」：save 要传时间/, 'the message arrived while module 2 was still working');
      assert.match(board, /模块 1「模块0」（modules\/m0\/）【(进行中|已并入)】/);
      assert.match(board, /function save\(entry, when\)（modules\/m0\/store\.js:1）/);
      const state = await box.call('work.state', { request: box.request });
      assert.equal(state.finished, true);
      assert.deepEqual(state.modules[0].exports, [{ kind: 'function', name: 'save', signature: 'save(entry, when)', file: 'modules/m0/store.js', line: 1 }]);
      assert.equal(state.messages[0].read, true, 'handled while it worked');
      const ws = worker.workspace(box.request);
      assert.ok(!fs.existsSync(path.join(ws.files, '.super-agent-board')) || !(await ws.changes()).files.some(f => f.path.startsWith('.super-agent-board')),
        'the board is never recorded');
    } finally { box.cleanup(); }
  });

test('a module can read merged interfaces separately from live progress and a reopen removes the old snapshot', t => {
  const root = temp('module-snapshot-'), ws = new Workspace(root);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const live = { board: 'draft: pending()', inbox: 'message', accepted: 'version-1 save()' };
  ws.placeBoard(root, live);
  const file = path.join(root, '.super-agent-board', 'accepted.md');
  assert.equal(fs.readFileSync(file, 'utf8'), 'version-1 save()');
  ws.placeBoard(root, { ...live, accepted: '' });
  assert.equal(fs.readFileSync(file, 'utf8'), '');
  ws.placeBoard(root, { ...live, accepted: 'version-2 save(time)' });
  assert.equal(fs.readFileSync(file, 'utf8'), 'version-2 save(time)');
  ws.placeBoard(root, { board: 'legacy', inbox: '' });
  assert.equal(fs.readFileSync(file, 'utf8'), '');
});

test('a link cannot redirect another module’s interface snapshot outside its work copy', { skip: !unix }, t => {
  const root = temp('module-snapshot-'), ws = new Workspace(root);
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const other = fs.mkdtempSync(path.join(root, 'outside-'));
  fs.symlinkSync(other, path.join(root, '.super-agent-board'));
  assert.throws(() => ws.placeBoard(root, { board: '', inbox: '', accepted: 'save()' }), /工作副本/);
  assert.deepEqual(fs.readdirSync(other), []);
});

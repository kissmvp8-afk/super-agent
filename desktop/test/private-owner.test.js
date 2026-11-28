'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { once } = require('node:events');
const { setTimeout: delay } = require('node:timers/promises');
const { fork, spawnSync } = require('node:child_process');
const { DatabaseSync } = require('node:sqlite');
const privateState = require('../src/private-owner');
const { PrivateOwner, OwnershipError, BUSY, checkWriterMarks } = privateState;
const { Worker } = require('../src/worker');
const { Backend, findPython, repositoryRoot } = require('../src/backend');
const repository = repositoryRoot(), python = findPython(), helper = path.join(repository, 'super_agent', 'desktop_ownership.py');
const checkMarks = (root, mode) => checkWriterMarks(root, python, helper, mode);
const temp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ownership-'));
async function until(read) {
  const deadline = Date.now() + 20000;
  while (Date.now() < deadline) { const result = read(); if (result) return result; await delay(50); }
  assert.fail('等待测试进程收尾超时');
}

test('a missing, closed or different work-copy owner cannot inspect, reset, stop or dispatch a step', async t => {
  const dir = temp(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const owner = new PrivateOwner(dir), calls = [];
  t.after(() => owner.close());
  for (const options of [{}, { owner, workRoot: owner.data }]) {
    const worker = new Worker({ ...options, call: action => calls.push(action) });
    await assert.rejects(worker.recover('r', dir), OwnershipError);
    assert.throws(() => worker.begin(dir, 'r'), OwnershipError);
  }
  const late = Promise.withResolvers();
  const worker = new Worker({ owner, workRoot: owner.work, call: action => { calls.push(action); return late.promise; } });
  const recovering = worker.begin(dir, 'r');
  await new Promise(setImmediate);
  owner.close();
  late.resolve({ steps: [1] });
  await assert.rejects(recovering, OwnershipError);
  assert.deepEqual(calls, ['work.interrupted']);
});

test('an old session, a direct backend and profile or worktree aliases cannot join another writer', async t => {
  const dir = temp(); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const alias = path.join(dir, 'alias'), first = new PrivateOwner(path.join(dir, 'a'));
  try {
    fs.symlinkSync(first.profile, alias, process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => new PrivateOwner(alias), OwnershipError);
    const other = path.join(dir, 'other'); fs.mkdirSync(other);
    fs.symlinkSync(first.work, path.join(other, 'work'), process.platform === 'win32' ? 'junction' : 'dir');
    assert.throws(() => new PrivateOwner(other), OwnershipError);
    const independent = new PrivateOwner(path.join(dir, 'independent')); independent.close();
    const direct = spawnSync(python.file, [...python.args, '-m', 'super_agent.local_backend', '--data-dir', first.data],
      { cwd: repository, input: '', encoding: 'utf8', timeout: 5000 });
    assert.equal(direct.status, 2);
  } finally { first.close(); }
  const next = new PrivateOwner(first.profile);
  try {
    const stale = spawnSync(python.file, [...python.args, '-m', 'super_agent.local_backend', '--data-dir', next.data, '--desktop-session', first.id],
      { cwd: repository, input: '', encoding: 'utf8', timeout: 5000 });
    assert.equal(stale.status, 2);
  } finally { next.close(); }
});

test('a live worker, then its orphaned command, prevent cleanup until the last writer has drained', { timeout: 60000 }, async t => {
  const dir = temp(), profile = path.join(dir, 'profile'), project = path.join(dir, 'project');
  fs.mkdirSync(project); fs.writeFileSync(path.join(project, 'README.md'), '原项目');
  const a = fork(path.join(__dirname, 'owner-process.js'), [profile, project, dir], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  const exited = once(a, 'exit');
  t.after(async () => {
    fs.writeFileSync(path.join(dir, 'finish'), '1');
    if (a.exitCode === null && a.signalCode === null) a.kill('SIGKILL');
    await exited;
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const [info] = await once(a, 'message');
  assert.ifError(info.error);
  const { request, mainFile, laneFile, steps } = info;
  assert.deepEqual(steps, [1]);
  await until(() => fs.existsSync(path.join(dir, 'alive')));
  const filesIntact = () => {
    assert.equal(fs.readFileSync(mainFile, 'utf8'), '主树未完成的工作');
    assert.equal(fs.readFileSync(laneFile, 'utf8'), '模块未完成的工作');
  };
  const [alive] = await Promise.all([once(a, 'message'), a.send('probe')]);
  assert.deepEqual(alive[0], { busy: true, steps: [1] });
  assert.throws(() => new PrivateOwner(profile, { checkMarks }), OwnershipError);
  const peerCalls = [];
  const peer = new Worker({ workRoot: path.join(profile, 'work'), call: method => peerCalls.push(method) });
  peer.workspace = () => { assert.fail('第二个实例接触了工作副本'); };
  await assert.rejects(peer.recover(request, project), OwnershipError);
  assert.throws(() => peer.begin(project, request), OwnershipError);
  assert.deepEqual(peerCalls, []);
  const [afterDetails] = await Promise.all([once(a, 'message'), a.send('probe')]);
  assert.deepEqual(afterDetails[0], { busy: true, steps: [1] });
  filesIntact();
  a.kill('SIGKILL'); await exited;
  assert.throws(() => new PrivateOwner(profile, { checkMarks }), OwnershipError);
  filesIntact();
  fs.writeFileSync(path.join(dir, 'finish'), '1');
  if (process.platform === 'darwin') {
    // A detached child is not enumerable on Darwin after its original parent died.
    await until(() => {
      try { new PrivateOwner(profile, { checkMarks }).close(); return false; }
      catch (error) { return error instanceof OwnershipError && error.message !== BUSY; }
    });
    filesIntact();
    return;
  }
  const owner = await until(() => {
    try { return new PrivateOwner(profile, { checkMarks }); } catch (e) { if (e.message !== BUSY) throw e; }
  });
  const backend = new Backend({ python, repository, dataDir: owner.data, desktopSession: owner.id });
  try {
    const calls = [];
    const call = (method, params) => { calls.push(method); return backend.request(method, { folder: project, request, ...params }); };
    const worker = new Worker({ owner, workRoot: owner.work, call });
    assert.deepEqual(await call('work.interrupted'), { steps: [1] });
    await Promise.all([worker.recover(request, project), worker.recover(request, project)]);
    assert.equal(calls.filter(m => m === 'work.abandon').length, 1);
    assert.equal(fs.existsSync(mainFile), false); assert.equal(fs.existsSync(laneFile), false);
    const second = await call('work.next');
    assert.equal(second.action, 'write');
    assert.deepEqual(await call('work.abandon', { steps: [1] }), { abandoned: 0 });
    await assert.rejects(call('work.finish', { step: 1, outcome: 'stopped' }), /已经结束/);
    assert.deepEqual(await call('work.interrupted'), { steps: [second.step] });
    assert.equal(fs.readFileSync(path.join(project, 'README.md'), 'utf8'), '原项目');
  } finally { backend.stop(); await backend.closed; owner.close(); }
});

test('first upgrade preserves an open legacy step and only removes receipts from a known earlier boot', t => {
  const profile = temp(), data = path.join(profile, 'data'); fs.mkdirSync(data, { mode: 0o700 });
  t.after(() => fs.rmSync(profile, { recursive: true, force: true }));
  const ledger = new DatabaseSync(path.join(data, 'work.sqlite'));
  ledger.exec('CREATE TABLE work_steps (outcome TEXT); INSERT INTO work_steps VALUES(NULL)'); ledger.close();
  assert.throws(() => new PrivateOwner(profile, { checkMarks }), /上一版/);
  const direct = spawnSync(python.file, [...python.args, '-m', 'super_agent.local_backend', '--data-dir', data],
    { cwd: repository, input: '', encoding: 'utf8', timeout: 5000 });
  assert.equal(direct.status, 2);
  assert.throws(() => new PrivateOwner(profile, { checkMarks }), /上一版/);
  fs.writeFileSync(path.join(data, '.legacy-writer-boot'), '00000000-0000-4000-8000-000000000000');
  const owner = new PrivateOwner(profile, { checkMarks }); owner.close();
  const marks = path.join(profile, 'work', '.desktop-writers'); fs.mkdirSync(marks);
  fs.writeFileSync(path.join(marks, '00000000-0000-4000-8000-000000000000.00000000-0000-4000-8000-000000000001'), '');
  new PrivateOwner(profile, { checkMarks }).close();
  assert.deepEqual(fs.readdirSync(marks), []);
});

test('guarded commands distinguish a missing program from exit 127 and drain a cancelled writer', async t => {
  const folder = temp(), owner = new PrivateOwner(folder);
  privateState.configure(owner, python, helper);
  t.after(() => { privateState.configure(null); owner.close(); fs.rmSync(folder, { recursive: true, force: true }); });
  const run = (file, args) => new Promise(resolve => privateState.execFile(file, args, { cwd: owner.work }, resolve));
  assert.equal((await run(path.join(folder, 'missing-program'), [])).code, 'ENOENT');
  assert.equal((await run(process.execPath, ['-e', 'process.exit(127)'])).code, 127);
  let actualCalls = 0;
  const child = privateState.spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'],
    { cwd: owner.work, stdio: 'ignore' }, null, () => actualCalls++);
  const closed = once(child, 'close', { signal: AbortSignal.timeout(15000) });
  await until(() => actualCalls === 1);
  child.kill();
  await closed;
  owner.retire();
  assert.deepEqual(fs.readdirSync(path.join(owner.work, '.desktop-writers')), []);
  assert.deepEqual(fs.readdirSync(path.join(owner.work, '.desktop-writer-control')), []);
  owner.assertWork(owner.work);
});

test('losing a supervisor preserves the open step for both the current desktop and the next one', async t => {
  const folder = temp(), owner = new PrivateOwner(folder), alive = path.join(folder, 'alive'), done = path.join(folder, 'finished');
  privateState.configure(owner, python, helper);
  t.after(async () => {
    fs.writeFileSync(path.join(folder, 'finish'), '1');
    if (fs.existsSync(alive)) await until(() => fs.existsSync(done));
    privateState.configure(null); owner.close(); fs.rmSync(folder, { recursive: true, force: true });
  });
  const program = `const fs = require('node:fs');
    fs.writeFileSync(process.argv[1], String(process.ppid));
    const timer = setInterval(() => {
      if (fs.existsSync(process.argv[2])) { fs.writeFileSync(process.argv[3], '1'); clearInterval(timer); }
    }, 40);`;
  const child = privateState.spawn(process.execPath, ['-e', program, alive, path.join(folder, 'finish'), done],
    { cwd: owner.work, stdio: 'ignore' });
  const closed = once(child, 'close', { signal: AbortSignal.timeout(15000) });
  await until(() => fs.existsSync(alive) && fs.readFileSync(alive, 'utf8'));
  process.kill(Number(fs.readFileSync(alive, 'utf8')), 'SIGKILL');
  await closed;
  assert.ok(child.ownershipError instanceof OwnershipError);
  const calls = [];
  const worker = new Worker({ owner, workRoot: owner.work, call: action => calls.push(action) });
  await assert.rejects(worker.recover('r', folder), /工作文件已保留/);
  assert.deepEqual(calls, []);
  owner.close();
  assert.throws(() => new PrivateOwner(folder, { checkMarks }), /工作文件已保留/);
});

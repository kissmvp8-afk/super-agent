'use strict';
// Fast tests of the main-process modules, in plain Node (no window). Fake programs only; nothing real is installed or signed in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const assistants = require('../src/assistants');
const { Backend, findPython, repositoryRoot } = require('../src/backend');
const { Settings } = require('../src/settings');
const { Terminals, MAX_TERMINALS } = require('../src/terminals');

const unix = process.platform !== 'win32';

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-unit-'));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  const env = { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh' };
  return { dir, home, bin, env, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('the three assistants and their install commands are fixed', () => {
  assert.deepEqual(assistants.ASSISTANTS.map(a => [a.id, a.command]), [['claude', 'claude'], ['codex', 'codex'], ['gemini', 'gemini']]);
  assert.match(assistants.assistant('claude').install, /--allow-scripts=@anthropic-ai\/claude-code @anthropic-ai\/claude-code$/);
  assert.throws(() => assistants.assistant('rm -rf /'), /unknown assistant/);
  assert.throws(() => assistants.launch('claude', 'shell'), /unknown terminal kind/);
  assert.ok(Object.isFrozen(assistants.ASSISTANTS) && Object.isFrozen(assistants.ASSISTANTS[0]));
});

test('launches run through the login shell on Unix and cmd.exe on Windows', () => {
  assert.deepEqual(assistants.launch('codex', 'connect', { platform: 'linux', env: { SHELL: '/bin/zsh' } }),
    { file: '/bin/zsh', args: ['-ilc', 'codex'] });
  assert.deepEqual(assistants.launch('gemini', 'install', { platform: 'win32', env: {} }),
    { file: 'cmd.exe', args: ['/d', '/s', '/c', 'npm install -g @google/gemini-cli'] });
});

test('detection finds an installed program and its version, and nothing else', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    const fake = path.join(box.bin, 'claude');
    fs.writeFileSync(fake, '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "1.2.3 (Claude Code)"; exit 0; fi\nexit 9\n', { mode: 0o755 });
    assert.deepEqual(await assistants.detect('claude', { env: box.env }), { id: 'claude', installed: true, version: '1.2.3 (Claude Code)' });
    assert.deepEqual(await assistants.detect('gemini', { env: box.env }), { id: 'gemini', installed: false, version: null });
  } finally { box.cleanup(); }
});

test('terminals run a fixed program, take input, and are closed', { skip: !unix }, async () => {
  const pty = require('node-pty');
  const output = [];
  let exited;
  const done = new Promise(resolve => { exited = resolve; });
  const terminals = new Terminals(pty, { onData: (_id, data) => output.push(data), onExit: (id, code) => exited({ id, code }) });
  const id = terminals.open({ file: '/bin/sh', args: ['-c', 'read line; echo "got:$line"'], cwd: os.tmpdir(), env: { PATH: '/usr/bin:/bin' } });
  assert.equal(terminals.input(id, 'hello\r'), true);
  assert.equal(terminals.input(id, 'x'.repeat(70000)), false);   // over-long input refused
  assert.equal(terminals.input(999, 'x'), false);                // unknown terminal
  const exit = await done;
  assert.equal(exit.id, id);
  assert.match(output.join(''), /got:hello/);
  assert.equal(terminals.count(), 0);
});

test('at most a few terminals at once, and closeAll ends them', { skip: !unix }, () => {
  const pty = require('node-pty');
  const terminals = new Terminals(pty);
  for (let i = 0; i < MAX_TERMINALS; i++) terminals.open({ file: '/bin/sh', args: ['-c', 'sleep 30'], cwd: os.tmpdir(), env: {} });
  assert.throws(() => terminals.open({ file: '/bin/sh', args: [], cwd: os.tmpdir(), env: {} }), /too many/);
  terminals.closeAll();
  assert.equal(terminals.count(), 0);
});

test('settings keep only a project path and sign-in confirmations, never anything else', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-settings-'));
  try {
    const file = path.join(dir, 'settings.json');
    const settings = new Settings(file);
    assert.equal(settings.project, null);
    settings.setProject('/some/folder');
    settings.setConnected('codex', true);
    assert.throws(() => settings.setConnected('evil', true), /unknown assistant/);
    const again = new Settings(file);
    assert.equal(again.project, '/some/folder');
    assert.equal(again.connected('codex'), true);
    assert.equal(again.connected('claude'), false);
    fs.writeFileSync(file, JSON.stringify({ project: 'relative', connected: { claude: 'yes', token: 'x' }, extra: 1 }));
    const cleaned = new Settings(file);
    assert.equal(cleaned.project, null);
    assert.equal(cleaned.connected('claude'), false);
    fs.writeFileSync(file, 'not json');
    assert.equal(new Settings(file).project, null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the backend round trip: submit and list through the real Python backend', async () => {
  const python = findPython();
  assert.ok(python, 'Python 3.10+ is needed for this test');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-backend-'));
  const project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const backend = new Backend({ python, repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  try {
    const saved = await backend.request('request.submit', { folder: project, text: '做一个小网站' });
    assert.equal(saved.state, 'pending');
    const list = await backend.request('request.list', { folder: project });
    assert.deepEqual(list.map(r => r.text), ['做一个小网站']);
    await assert.rejects(backend.request('request.submit', { folder: project, text: ' ' }), /请先写下你想做什么/);
    await assert.rejects(backend.request('planning.claim'), /不支持的操作/);
    const status = await backend.request('status');
    assert.equal(status.paused, true);
  } finally {
    backend.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('if the backend process dies, waiting requests fail plainly and the next one restarts it', async () => {
  const { once } = require('node:events');
  const python = findPython();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-backend-'));
  const backend = new Backend({ python, repository: repositoryRoot(), dataDir: path.join(dir, 'data') });
  try {
    await backend.request('hello');
    // A request in flight when the process is killed: either it was answered first, or it fails with the plain message.
    let child = backend.child;
    const waiting = backend.request('hello', {}, { timeout: 20000 }).then(() => 'answered', error => error.message);
    child.kill();
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    assert.match(await waiting, /^(answered|后台程序停止了，请重试)$/);
    // A request written into a pipe whose reader just died: no crash (EPIPE is handled), a plain failure or a restart.
    child = backend.child || (backend.start(), backend.child);
    child.kill('SIGKILL');
    const racing = await backend.request('hello', {}, { timeout: 20000 }).then(() => 'answered', error => error.message);
    assert.match(racing, /^(answered|后台程序停止了，请重试)$/);
    if (child.exitCode === null && child.signalCode === null) await once(child, 'exit');
    // The next request starts a new backend.
    assert.equal((await backend.request('hello')).data_dir, path.join(dir, 'data'));
  } finally {
    backend.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('python discovery honours SUPER_AGENT_PYTHON and refuses what does not run', () => {
  assert.deepEqual(findPython({ env: { SUPER_AGENT_PYTHON: '/x/python' }, check: () => true }), { file: '/x/python', args: [] });
  assert.equal(findPython({ env: {}, platform: 'linux', check: () => false }), null);
  assert.deepEqual(findPython({ env: {}, platform: 'win32', check: f => f === 'py' }), { file: 'py', args: ['-3'] });
});

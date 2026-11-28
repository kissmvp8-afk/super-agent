'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const updates = require('../src/updates');

test('npm installs are asked to print every request; other installers are left alone', () => {
  assert.equal(updates.followable('npm install -g @openai/codex@latest'), 'npm install -g @openai/codex@latest --loglevel=http --no-fund --no-audit --no-update-notifier');
  assert.equal(updates.followable('agy update'), 'agy update');
  assert.equal(updates.followable('curl -fsSL https://x/install.sh | bash'), 'curl -fsSL https://x/install.sh | bash');
});

test('an npm install is followed step by step from its output', () => {
  const t = updates.npmTracker();
  assert.equal(t.view().step, 'start');
  t.feed('npm http fetch GET 200 https://registry.npmjs.org/@openai%2fcodex 74ms (cache miss)\r\nnpm http fetch GET 200 https://registry.npmjs.org/chalk 1ms\n');
  t.feed('npm http fetch GET 200 https://registry.npmjs.org/ansi-sty');   // a line cut in two
  t.feed('les 1ms\n');
  let v = t.view();
  assert.equal(v.step, 'resolve');
  assert.equal(v.lists, 3);
  t.feed('\x1b[2Knpm http fetch GET 200 https://registry.npmjs.org/chalk/-/chalk-5.6.2.tgz 93ms (cache miss)\n');
  v = t.view();
  assert.equal(v.step, 'download');
  assert.equal(v.text, '正在下载：1 / 3 个文件');
  assert.ok(v.percent > 20 && v.percent < 50);
  t.feed('> @openai/codex@1.2.0 postinstall\n');
  assert.equal(t.view().step, 'setup');
  t.feed('\nadded 3 packages in 2s\n');
  assert.equal(t.view().step, 'finish');
  assert.equal(t.view().error, null);
});

test('npm errors are said plainly', () => {
  const t = updates.npmTracker();
  t.feed('npm error code ETIMEDOUT\nnpm error network request to https://registry.npmjs.org/x failed\n');
  const v = t.view();
  assert.equal(v.error.code, 'ETIMEDOUT');
  assert.match(updates.failureText({ exitCode: 1, error: v.error, tail: v.tail }), /下载超时/);
  assert.match(updates.failureText({ exitCode: 1, error: { code: 'EACCES', lines: [] } }), /没有权限/);
  assert.match(updates.failureText({ exitCode: 1, error: { code: 'EWEIRD', lines: ['something odd'] } }), /EWEIRD.*something odd/);
  assert.match(updates.failureText({ exitCode: 2, error: null, tail: ['downloading', 'Error: permission denied', 'bye'] }), /permission denied/);
});

test('only the new version actually in use counts as updated', () => {
  const before = { installed: true, version: '0.9.0' };
  assert.deepEqual(updates.outcome({ exitCode: 0, before, after: { installed: true, outdated: false, version: 'codex-cli 1.2.0' } }),
    { status: 'done', percent: 100, version: 'codex-cli 1.2.0', text: '已更新到 1.2.0' });
  const stale = updates.outcome({ exitCode: 0, before, after: { installed: true, outdated: true, version: '0.9.0', path: '/usr/local/bin/codex' } });
  assert.equal(stale.status, 'failed');
  assert.match(stale.text, /正在用的还是旧的 0\.9\.0（\/usr\/local\/bin\/codex）/);
  assert.equal(updates.outcome({ exitCode: 0, before: { installed: false }, after: { installed: true, version: '2.0.0' } }).text, '已装好 2.0.0');
  assert.equal(updates.outcome({ exitCode: 1, before, after: null, view: { percent: 40, error: { code: 'E404', lines: [] }, tail: [] } }).status, 'failed');
});

test('the queue runs at most three at once, the rest wait, and each ends on its own', async () => {
  const started = [];
  const finish = new Map();
  const seen = [];
  const q = updates.updateQueue({
    run: id => new Promise(resolve => { started.push(id); finish.set(id, resolve); }),
    onChange: list => seen.push(list.map(u => u.id + ':' + u.status).join(',')),
  });
  q.add(['claude', 'codex', 'kimi', 'grok']);
  q.add(['claude']);   // already queued: not added twice
  await new Promise(r => setImmediate(r));
  assert.deepEqual(started, ['claude', 'codex', 'kimi']);
  assert.equal(q.list().find(u => u.id === 'grok').status, 'queued');
  assert.equal(q.busy(), true);
  q.update('codex', { percent: 40, text: '正在下载', step: undefined });
  assert.equal(q.list().find(u => u.id === 'codex').percent, 40);
  finish.get('codex')({ status: 'failed', text: '网络超时' });
  await new Promise(r => setImmediate(r));
  assert.deepEqual(started, ['claude', 'codex', 'kimi', 'grok']);   // the next one starts when one ends
  for (const id of ['claude', 'kimi', 'grok']) finish.get(id)({ status: 'done', text: '已更新' });
  await new Promise(r => setImmediate(r));
  assert.equal(q.busy(), false);
  assert.deepEqual(q.list().map(u => u.status), ['done', 'failed', 'done', 'done']);
  q.add(['codex']);   // a retry of the failed one
  await new Promise(r => setImmediate(r));
  assert.equal(started.filter(id => id === 'codex').length, 2);
  finish.get('codex')({ status: 'done' });
  await new Promise(r => setImmediate(r));
  q.clear();
  assert.deepEqual(q.list(), []);
  assert.ok(seen.length > 5);
});

test('a waiting update can be cancelled before it starts', async () => {
  const started = [];
  const q = updates.updateQueue({ run: id => { started.push(id); return new Promise(() => {}); }, limit: 1 });
  q.add(['claude', 'codex']);
  await new Promise(r => setImmediate(r));
  assert.equal(q.cancel('codex'), true);
  assert.equal(q.list()[1].status, 'cancelled');
  assert.equal(q.cancel('claude'), true);   // running: the caller stops the program
  assert.deepEqual(started, ['claude']);
});

test('a broken program is put back with a fresh reinstall, followed like an install', () => {
  const line = "npm uninstall -g --prefix '/u/.npm-global' @anthropic-ai/claude-code && npm install -g --prefix '/u/.npm-global' --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@latest";
  assert.equal(updates.followable(line), line + ' --loglevel=http --no-fund --no-audit --no-update-notifier');
  assert.equal(updates.followable('npm uninstall -g x && rm -rf /'), 'npm uninstall -g x && rm -rf /');   // only an install is followed
  const t = updates.npmTracker();
  t.feed('removed 2 packages in 1s\n');   // the uninstall part ends first: the install part goes on
  t.feed('npm http fetch GET 200 https://registry.npmjs.org/@anthropic-ai%2fclaude-code 74ms\n');
  assert.equal(t.view().step, 'resolve');
  const done = updates.outcome({ exitCode: 0, before: { installed: true, broken: 'killed' }, after: { installed: true, version: '2.1.332 (Claude Code)', broken: null } });
  assert.deepEqual([done.status, done.text], ['done', '已重装好 2.1.332']);
  const still = updates.outcome({ exitCode: 0, before: { installed: true, broken: 'killed' }, after: { installed: true, version: null, broken: 'killed', path: '/u/bin/claude' } });
  assert.equal(still.status, 'failed');
  assert.match(still.text, /还是打不开.*\/u\/bin\/claude/);
  assert.match(updates.brokenText('killed', { interrupted: true }), /上次更新被打断了.*重装/);
  assert.equal(updates.brokenText(null), null);
});

test('updates still going when the app closed are found again at the next start', () => {
  const fs = require('node:fs'); const os = require('node:os'); const path = require('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pending-'));
  try {
    const file = path.join(dir, 'updates-pending.json');
    const store = updates.pendingStore(file);
    store.start('claude', 'update');
    store.start('codex', 'update');
    store.end('codex');                       // ended normally: forgotten
    assert.deepEqual(updates.pendingStore(file).takeLeftover(), ['claude']);   // a new start of the app
    assert.deepEqual(store.takeLeftover(), []);                                 // looked at once
    assert.equal(fs.existsSync(file), false);
    fs.writeFileSync(file, 'not json');
    assert.deepEqual(store.takeLeftover(), []);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

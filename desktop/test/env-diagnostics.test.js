'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const vm = require('node:vm');
const { checkEnvironment, cleanStack, register } = require('../src/diagnostics');

test('Mac probes the selected interpreter with SQLite, and reports only bounded versions', async () => {
  const python = { file: '/Users/private/bin/python3', args: [] };
  const results = await checkEnvironment({ platform: 'darwin', python, run: async (file, args, options) => {
    assert.equal(options.timeout, 4000);
    assert.ok(options.maxBuffer <= 16384);
    if (file === python.file) {
      assert.match(args.at(-1), /sqlite3/);
      return { stdout: '3.10.1\n' };
    }
    assert.deepEqual(args, ['--version']);
    return { stdout: { git: 'git version 2.39.5 (Apple Git-154)', node: 'v24.0.0', npm: '11.1.2' }[file] };
  } });
  assert.deepEqual(results.map(r => r.version), ['3.10.1', '2.39.5', '24.0.0', '11.1.2']);
  assert.ok(results.every(r => r.ok && !r.hint));
  assert.doesNotMatch(JSON.stringify(results), /private/);
});

test('old versions, missing commands, timeouts and noisy output give actionable, local-only results', async () => {
  const results = await checkEnvironment({ platform: 'darwin', python: { file: 'python' }, run: async file => {
    if (file === 'git') throw new Error('timeout /Users/private');
    return { stdout: { python: '3.9.19', node: 'v22.0.0', npm: 'private 10.0.0' }[file] };
  } });
  assert.deepEqual(results.map(r => r.version), ['3.9.19', null, '22.0.0', null]);
  assert.ok(results.every(r => !r.ok && r.hint));
  assert.doesNotMatch(JSON.stringify(results), /private/);
  const missing = await checkEnvironment({ platform: 'darwin', run: async () => ({ stdout: '' }) });
  assert.match(missing[0].hint, /重启/);
});

test('other platforms spawn nothing and the renderer cannot choose probe commands', async () => {
  let calls = 0;
  assert.deepEqual(await checkEnvironment({ platform: 'linux', run: () => calls++ }), []);
  assert.equal(calls, 0);
  const handlers = {};
  register({ handle: (name, fn) => { handlers[name] = fn; } });
  const check = handlers['diagnostics:environment'];
  assert.equal(check.length, 0);
  if (process.platform !== 'darwin') assert.deepEqual(await check({ platform: 'darwin' }), []);
});

test('settings hides Mac checks elsewhere, renders results and re-enables the button after errors', async () => {
  const source = fs.readFileSync(require.resolve('../src/renderer/diagnostics'), 'utf8');
  const mac = { hidden: true };
  let click, items;
  const button = { addEventListener: (_, cb) => { click = cb; } };
  const list = { replaceChildren: (...rows) => { items = rows.map(row => row.textContent); } };
  const elements = { 'mac-diagnostics': mac, 'diagnostics-check': button, 'diagnostics-results': list };
  const api = { reportClientError() {} };
  const render = () => vm.runInNewContext(source, {
    window: { superAgent: api, addEventListener() {} },
    document: { getElementById: id => elements[id], createElement: () => ({}) },
  });
  render();
  assert.equal(mac.hidden, true);
  api.checkEnvironment = async () => [{ name: 'Git', ok: false, hint: '请安装' }, { name: 'npm', ok: true, version: '11.1.2' }];
  render();
  assert.equal(mac.hidden, false);
  await click();
  assert.match(items[0], /Git.*请安装/);
  assert.match(items[1], /npm 11.1.2 可用/);
  api.checkEnvironment = async () => { throw new Error('private'); };
  await click();
  assert.match(items[0], /重试/);
  assert.equal(button.disabled, false);
});

test('diagnostic stack traces retain internal module locations without project paths', () => {
  const trace = cleanStack('at /Users/private/desktop/src/core/engine.js:42:8\nat C:\\private\\app.asar\\src\\transports\\sse.js:8:1');
  assert.match(trace, /app:src:core:engine.js:42/);
  assert.match(trace, /app:src:transports:sse.js:8/);
  assert.doesNotMatch(trace, /private/);
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const shellEnv = require('../src/shell-env');
const preflight = require('../src/preflight');
const cleaner = require('../src/cleaner');

test('adoptLoginEnv carries over proxy variables from login shell without overwriting explicit env', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-proxy-env-'));
  try {
    const fakeShell = path.join(dir, 'fake-shell.sh');
    fs.writeFileSync(fakeShell, `#!/bin/sh
export PATH="/custom/bin:$PATH"
export HTTPS_PROXY="http://127.0.0.1:7890"
export NO_PROXY="localhost,127.0.0.1"
export HTTP_PROXY="http://127.0.0.1:7890"
shift
eval "$1"
`, { mode: 0o755 });
    const env = { PATH: '/usr/bin', SHELL: fakeShell, HTTP_PROXY: 'http://127.0.0.1:9999' };
    const done = await shellEnv.adoptLoginEnv({ env, platform: 'linux', home: dir, timeout: 5000 });
    assert.equal(done.changed, true);
    assert.equal(env.HTTPS_PROXY, 'http://127.0.0.1:7890');
    assert.equal(env.NO_PROXY, 'localhost,127.0.0.1');
    assert.equal(env.HTTP_PROXY, 'http://127.0.0.1:9999', 'existing env var must not be overwritten');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('cleaner.meteredText routes requests through injected Electron net.fetch', async () => {
  let calledUrl = null;
  const res = await cleaner.meteredText('deepseek', '整理', {
    model: 'deepseek/deepseek-flash',
    secret: 'sk-test',
    signal: new AbortController().signal,
    timeout: 5000,
    fetcher: async (url) => {
      calledUrl = url;
      return { ok: true, json: async () => ({ choices: [{ message: { content: '整理完成' } }] }) };
    },
  });
  assert.equal(calledUrl, cleaner.endpoints.deepseek);
  assert.equal(res.output, '整理完成');
});

test('preflight.detectTestRunner detects pnpm, yarn, pytest (with unittest fallback), go test, and cargo test', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-preflight-runners-'));
  try {
    const pnpmDir = path.join(root, 'pnpm-app');
    fs.mkdirSync(pnpmDir);
    fs.writeFileSync(path.join(pnpmDir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    fs.writeFileSync(path.join(pnpmDir, 'pnpm-lock.yaml'), 'lockfileVersion: 9\n');
    assert.equal(preflight.detectTestRunner(pnpmDir, { platform: 'linux' }).kind, 'pnpm');

    const yarnDir = path.join(root, 'yarn-app');
    fs.mkdirSync(yarnDir);
    fs.writeFileSync(path.join(yarnDir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }));
    fs.writeFileSync(path.join(yarnDir, 'yarn.lock'), '# yarn\n');
    assert.equal(preflight.detectTestRunner(yarnDir, { platform: 'linux' }).kind, 'yarn');

    const pytestDir = path.join(root, 'py-app');
    fs.mkdirSync(path.join(pytestDir, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(pytestDir, 'pyproject.toml'), '[tool.pytest.ini_options]\ntestpaths = ["tests"]\n');
    fs.writeFileSync(path.join(pytestDir, 'tests', 'test_ok.py'), 'def test_one(): assert True\n');
    const pyRunner = preflight.detectTestRunner(pytestDir, { platform: 'linux' });
    assert.equal(pyRunner.kind, 'pytest');
    assert.equal(pyRunner.fallback.kind, 'python');

    // *_test.py without pytest config must NOT trigger unittest discover (exits 5 on 0 tests in Python 3.12+)
    const pySuffixOnly = path.join(root, 'py-suffix-only');
    fs.mkdirSync(path.join(pySuffixOnly, 'tests'), { recursive: true });
    fs.writeFileSync(path.join(pySuffixOnly, 'tests', 'foo_test.py'), 'def test_one(): assert True\n');
    assert.equal(preflight.detectTestRunner(pySuffixOnly, { platform: 'linux' }), null);

    // *_test.py WITH pytest config has fallback: null (no test_*.py files for unittest)
    fs.writeFileSync(path.join(pySuffixOnly, 'pytest.ini'), '[pytest]\n');
    const suffixPytest = preflight.detectTestRunner(pySuffixOnly, { platform: 'linux' });
    assert.equal(suffixPytest.kind, 'pytest');
    assert.equal(suffixPytest.fallback, null);

    const goDir = path.join(root, 'go-app');
    fs.mkdirSync(goDir);
    fs.writeFileSync(path.join(goDir, 'go.mod'), 'module demo\n');
    fs.writeFileSync(path.join(goDir, 'main_test.go'), 'package main\n');
    assert.equal(preflight.detectTestRunner(goDir, { platform: 'linux' }).kind, 'go');

    const rsDir = path.join(root, 'rs-app');
    fs.mkdirSync(path.join(rsDir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(rsDir, 'Cargo.toml'), '[package]\nname = "demo"\n');
    assert.equal(preflight.detectTestRunner(rsDir, { platform: 'linux' }).kind, 'cargo');
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('preflight.commandSpec routes Windows .cmd/.bat shims via cmd.exe to avoid Node EINVAL', () => {
  const winCmd = preflight.commandSpec('npm.cmd', ['test', '--silent'], { platform: 'win32', env: { ComSpec: 'C:\\Windows\\System32\\cmd.exe' } });
  assert.equal(winCmd.file, 'C:\\Windows\\System32\\cmd.exe');
  assert.deepEqual(winCmd.args, ['/d', '/s', '/c', '"npm.cmd test --silent"']);
  assert.equal(winCmd.verbatim, true);
  // a path with spaces keeps its own quotes inside the outer pair that `cmd /s /c` strips
  const spaced = preflight.commandSpec('C:\\Users\\John Smith\\app\\node_modules\\.bin\\tsc.cmd', ['--noEmit', '--pretty', 'false'], { platform: 'win32', env: {} });
  assert.equal(spaced.file, 'cmd.exe');
  assert.deepEqual(spaced.args, ['/d', '/s', '/c', '""C:\\Users\\John Smith\\app\\node_modules\\.bin\\tsc.cmd" --noEmit --pretty false"']);
  // anything cmd.exe would expand is refused, not guessed at
  assert.equal(preflight.commandSpec('C:\\100%\\tsc.cmd', [], { platform: 'win32', env: {} }), null);
  assert.equal(preflight.commandSpec('C:\\a!b\\tsc.cmd', [], { platform: 'win32', env: {} }), null);
  const winExe = preflight.commandSpec('go.exe', ['vet', './...'], { platform: 'win32', env: {} });
  assert.equal(winExe.file, 'go.exe');
  assert.deepEqual(winExe.args, ['vet', './...']);
  const unixNpm = preflight.commandSpec('npm', ['test'], { platform: 'linux', env: {} });
  assert.equal(unixNpm.file, 'npm');
});

test('preflight.run runs local tsc --noEmit, catches type errors, and treats slow static check timeouts as non-blocking notes', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-preflight-ts-'));
  try {
    fs.mkdirSync(path.join(dir, 'node_modules', '.bin'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'tsconfig.json'), '{"compilerOptions":{"strict":true}}');
    fs.writeFileSync(path.join(dir, 'index.ts'), 'const x: number = "oops";\n');
    fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'tsc'), `#!/bin/sh
echo "index.ts(1,7): error TS2322: Type 'string' is not assignable to type 'number'."
exit 2
`, { mode: 0o755 });
    const res = await preflight.run({ cwd: dir, files: ['index.ts'], runTests: false });
    assert.equal(res.ok, false);
    assert.ok(res.problems.some(p => /TypeScript 类型检查未通过/.test(p) && /TS2322/.test(p)));

    // Cold-start timeout on static checker records a soft evidence note rather than rejecting the module
    fs.writeFileSync(path.join(dir, 'node_modules', '.bin', 'tsc'), `#!/bin/sh
sleep 2
`, { mode: 0o755 });
    const timed = await preflight.run({ cwd: dir, files: ['index.ts'], runTests: false, testTimeout: 100 });
    assert.equal(timed.ok, true);
    assert.ok(timed.evidence.some(e => /超时已跳过/.test(e)));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

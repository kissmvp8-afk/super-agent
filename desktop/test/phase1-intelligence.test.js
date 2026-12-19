'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const preflight = require('../src/preflight');
const planner = require('../src/planner');

test('preflight.shortError keeps both head lines and tail assertion lines on long outputs', () => {
  const lines = [
    'pytest session starts',
    'collected 42 items',
    ...Array.from({ length: 12 }, (_, i) => 'noise line ' + i),
    'FAILED tests/test_auth.py::test_token - AssertionError: expected 200 got 401',
    '1 failed, 41 passed in 1.23s',
  ];
  const out = preflight.shortError(lines.join('\n'), 600);
  assert.match(out, /pytest session starts/);
  assert.match(out, /AssertionError: expected 200 got 401/);
  assert.match(out, /1 failed, 41 passed/);
});

test('preflight.run allows valid empty __init__.py while still rejecting empty ordinary code files', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-preflight-empty-'));
  try {
    fs.mkdirSync(path.join(dir, 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'pkg', '__init__.py'), '');
    fs.writeFileSync(path.join(dir, 'pkg', 'mod.py'), 'x = 1\n');
    // The very first Python start on a Windows runner (py launcher, virus scan) can pass preflight's 10 s syntax limit by itself;
    // start the same Python once beforehand so the check below measures the files, not the cold start.
    try {
      require('node:child_process').execFileSync(process.platform === 'win32' ? 'py' : 'python3',
        [...(process.platform === 'win32' ? ['-3'] : []), '-m', 'py_compile', path.join(dir, 'pkg', 'mod.py')], { stdio: 'ignore', timeout: 60000, windowsHide: true });
    } catch { /* preflight reports it below */ }
    const ok = await preflight.run({ cwd: dir, files: ['pkg/__init__.py', 'pkg/mod.py'], runTests: false });
    assert.equal(ok.ok, true, ok.summary);

    fs.writeFileSync(path.join(dir, 'pkg', 'empty.py'), '');
    const bad = await preflight.run({ cwd: dir, files: ['pkg/empty.py'], runTests: false });
    assert.equal(bad.ok, false);
    assert.match(bad.summary, /empty\.py 是空的/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('planner.run grants Claude read-only test commands in review mode too (Unix)', { skip: process.platform === 'win32' }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-planner-review-'));
  const bin = path.join(dir, 'bin');
  const work = path.join(dir, 'work');
  const log = path.join(dir, 'argv.log');
  fs.mkdirSync(bin);
  fs.mkdirSync(work);
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
printf 'argv:' > "${log}"
for a in "$@"; do printf ' [%s]' "$a" >> "${log}"; done
printf '\\n' >> "${log}"
echo '{"type":"result","result":"ok"}'
`, { mode: 0o755 });
  try {
    await planner.run('claude', 'review prompt', {
      mode: 'review',
      cwd: work,
      env: { ...process.env, PATH: bin + ':' + (process.env.PATH || '') },
    });
    const argv = fs.readFileSync(log, 'utf8');
    assert.ok(argv.includes('[--allowedTools]'), argv);
    assert.ok(argv.includes('[Bash(npm test)]'), argv);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

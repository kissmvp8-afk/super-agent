'use strict';
// Exercise the real packaging script on a disposable directory, with all Apple
// programs and the builder replaced. No certificate or network required.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const test = require('node:test');

const cert = { CSC_LINK: 'fixture', CSC_KEY_PASSWORD: 'secret' };
const apple = { APPLE_TEAM_ID: 'team', APPLE_ID: 'test', APPLE_APP_SPECIFIC_PASSWORD: 'secret' };

function build(t, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-sign-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const bin = path.join(dir, 'node_modules', '.bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.mkdirSync(path.join(dir, 'build'));
  fs.copyFileSync(path.resolve(__dirname, '../build/build-mac.sh'), path.join(dir, 'build/build-mac.sh'));
  const stub = (name, body) => fs.writeFileSync(path.join(bin, name),
    '#!/bin/sh\necho "' + name + ' $*" >> calls\n' + body + '\n', { mode: 0o755 });
  stub('uname', 'if [ "$1" = -m ]; then echo arm64; else echo Darwin; fi');
  stub('node', 'if [ "$1" = build/build-tailnet.js ]; then test -z "$CSC_LINK$APPLE_ID"; else echo 2.0.1; fi');
  stub('electron-builder', 'mkdir -p "dist/mac-arm64/Super Agent.app"');
  stub('ditto', 'touch "$6"');
  stub('shasum', 'echo abc');
  for (const name of ['go', 'xcode-select', 'codesign', 'xcrun', 'spctl']) stub(name, 'test "$FAIL" != "' + name + '"');
  const result = spawnSync('/bin/sh', ['build/build-mac.sh', '--package-only'], {
    cwd: dir, encoding: 'utf8', env: { PATH: bin + ':/usr/bin:/bin', ...env },
  });
  const calls = fs.readFileSync(path.join(dir, 'calls'), 'utf8');
  assert.doesNotMatch(calls + result.stdout + result.stderr, /fixture|secret/);
  return { status: result.status, calls };
}

test('Mac builds choose unsigned, signed or signed and notarized before compression', { skip: process.platform === 'win32' }, t => {
  const plain = build(t, {});
  assert.equal(plain.status, 0);
  assert.match(plain.calls, /-c.mac.identity=null/);
  assert.doesNotMatch(plain.calls, /codesign|stapler/);
  const signed = build(t, cert);
  assert.equal(signed.status, 0);
  assert.match(signed.calls, /forceCodeSigning=true .*notarize=false.*codesign --verify/s);
  assert.doesNotMatch(signed.calls, /stapler/);
  const notarized = build(t, { ...cert, ...apple });
  assert.equal(notarized.status, 0);
  assert.match(notarized.calls, /notarize=true.*codesign --verify.*xcrun stapler validate.*spctl --assess.*ditto.*shasum/s);
});

test('Mac signing errors cannot silently produce a release archive', { skip: process.platform === 'win32' }, t => {
  for (const env of [{ CSC_LINK: 'fixture' }, apple, { ...cert, APPLE_ID: 'test' },
    { ...cert, FAIL: 'codesign' }, { ...cert, ...apple, FAIL: 'xcrun' }, { ...cert, ...apple, FAIL: 'spctl' }]) {
    const result = build(t, env);
    assert.notEqual(result.status, 0);
    assert.doesNotMatch(result.calls, /ditto/);
  }
});

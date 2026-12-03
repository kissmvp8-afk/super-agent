'use strict';
// build/build-tailnet.js copies Tailscale's licence out of Go's read-only module cache; the copy must stay writable,
// or a second build fails to overwrite it and the installed app carries a read-only file (xattr: Permission denied).
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { copyWritable } = require('../build/build-tailnet');

test('licence copied from a read-only source is writable and can be copied again', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tailnet-licence-'));
  try {
    const src = path.join(dir, 'LICENSE');
    const dest = path.join(dir, 'LICENSE-tailscale.txt');
    fs.writeFileSync(src, 'BSD 3-Clause v1');
    fs.chmodSync(src, 0o444);
    fs.writeFileSync(dest, 'old');
    fs.chmodSync(dest, 0o444); // left behind read-only by an older build
    copyWritable(src, dest);
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'BSD 3-Clause v1');
    fs.chmodSync(src, 0o644); fs.writeFileSync(src, 'BSD 3-Clause v2'); fs.chmodSync(src, 0o444);
    copyWritable(src, dest); // second build
    assert.strictEqual(fs.readFileSync(dest, 'utf8'), 'BSD 3-Clause v2');
    fs.appendFileSync(dest, '\n'); // writable
    if (process.platform !== 'win32') assert.strictEqual(fs.statSync(dest).mode & 0o777, 0o644);
  } finally {
    for (const f of fs.readdirSync(dir)) fs.chmodSync(path.join(dir, f), 0o644);
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

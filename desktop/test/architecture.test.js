'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { scrubText, scrub, leftovers } = require('../src/redaction');

test('desktop main-process modules have no cycles through literal local require calls, including lazy calls', () => {
  const root = path.resolve(__dirname, '../src');
  const modules = new Set(fs.readdirSync(root).filter(file => file.endsWith('.js')));
  const checked = new Set();
  function visit(file, ancestors) {
    assert.ok(!ancestors.includes(file), [...ancestors, file].join(' -> '));
    if (checked.has(file)) return;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    for (const match of source.matchAll(/\brequire\s*\(\s*(['"])\.\/([^/'"]+)\1\s*\)/g)) {
      const dep = match[2].replace(/\.js$/, '') + '.js';
      if (modules.has(dep)) visit(dep, [...ancestors, file]);
    }
    checked.add(file);
  }
  for (const file of modules) visit(file, []);
});

test('packages and plain text redact the same values and report only locations and counts', () => {
  const raw = '致信 user@internal.example 或 user@internal.example';
  const result = scrubText(raw);
  assert.deepEqual(result, { text: '致信 user@example.com 或 user@example.com', redactions: [{ kind: '邮箱', count: 2 }] });
  const pkg = scrub({ files: { 'note.md': Buffer.from(raw).toString('base64') } });
  assert.equal(Buffer.from(pkg.files['note.md'], 'base64').toString(), result.text);
  assert.deepEqual(pkg.redactions, [{ file: 'note.md', kind: '邮箱', count: 2 }]);
  assert.deepEqual(leftovers(pkg.files), []);
  for (const invalid of ['a\0b', 'a\ud800', Buffer.from([0xff])]) assert.equal(scrubText(invalid), null);
});

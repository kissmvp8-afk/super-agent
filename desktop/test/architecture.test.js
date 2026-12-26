'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const { scrubText, scrub, leftovers } = require('../src/redaction');
const { writeStateJson } = require('../src/state-json');
const { assetPath, largeProjectFile, safeInventoryPath } = require('../src/project-assets');

test('desktop main-process modules have no cycles through literal local require calls, including lazy calls', () => {
  const root = path.resolve(__dirname, '../src');
  const modules = new Set(fs.readdirSync(root, { recursive: true }).filter(file =>
    file.endsWith('.js') && !/^(renderer|mobile|gemini-extension)\//.test(file.split(path.sep).join('/'))));
  const checked = new Set();
  function visit(file, ancestors) {
    assert.ok(!ancestors.includes(file), [...ancestors, file].join(' -> '));
    if (checked.has(file)) return;
    const source = fs.readFileSync(path.join(root, file), 'utf8');
    if (['core','transports','cloud-drivers'].includes(file.split(path.sep)[0]))
      assert.doesNotMatch(source, /require\s*\(\s*['"]electron['"]/, file);
    for (const match of source.matchAll(/\brequire\s*\(\s*(['"])(\.{1,2}\/[^'"]+)\1\s*\)/g)) {
      const target = path.join(path.dirname(file), match[2]);
      const dep = [target, target+'.js', path.join(target,'index.js')].find(f => modules.has(f));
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

test('overlapping state writes each publish their own complete snapshot', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-json-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  writeStateJson(file, { version: 0 });
  const rename = fs.renameSync;
  const stages = [];
  t.mock.method(fs, 'renameSync', (source, destination) => {
    stages.push(source);
    if (stages.length === 1) {
      assert.deepEqual(JSON.parse(fs.readFileSync(file)), { version: 0 });
      writeStateJson(file, { version: 2 });
      assert.deepEqual(JSON.parse(fs.readFileSync(file)), { version: 2 });
    }
    rename(source, destination);
  });
  writeStateJson(file, { version: 1 }, 2);
  assert.equal(new Set(stages).size, 2);
  assert.equal(fs.readFileSync(file, 'utf8'), JSON.stringify({ version: 1 }, null, 2));
  assert.deepEqual(fs.readdirSync(dir), ['state.json']);
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('a partial write preserves the old file and removes only its own staging file', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'state-json-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, '["旧记录"]');
  fs.writeFileSync(file + '.tmp', 'another writer');
  const failure = new Error('simulated disk error');
  t.mock.method(fs, 'writeFileSync', (fd) => { fs.writeSync(fd, '{'); throw failure; });
  assert.throws(() => writeStateJson(file, ['新版']), error => error === failure);
  assert.equal(fs.readFileSync(file, 'utf8'), '["旧记录"]');
  assert.equal(fs.readFileSync(file + '.tmp', 'utf8'), 'another writer');
  assert.deepEqual(fs.readdirSync(dir).sort(), ['state.json', 'state.json.tmp']);
});

test('application ledgers use the shared writer for private JSON snapshots', () => {
  const root = path.resolve(__dirname, '../src');
  for (const file of fs.readdirSync(root, { recursive: true }).filter(f => f.endsWith('.js'))) {
    const lines = fs.readFileSync(path.join(root, file), 'utf8').split('\n');
    for (const [i, line] of lines.entries()) {
      // A workspace rollback manifest belongs to the backup/restore transaction.
      if (file === 'workspace.js' && line.includes('writeFileSync(manifestPath,')) continue;
      assert.doesNotMatch(line, /writeFileSync\(.*JSON\.stringify\(.*mode:\s*0o600/, file + ':' + (i + 1));
    }
  }
});

test('reference assets and ordinary project files have independent path and size decisions', () => {
  const inventory = require('../src/project-inventory');
  assert.equal(inventory.assetPath, assetPath);
  assert.equal(inventory.safeRel, safeInventoryPath);
  assert.ok(safeInventoryPath('checkpoints/模型.pt'));
  assert.ok(assetPath('checkpoints/模型.pt'));
  assert.ok(assetPath('datasets/r1/index.json'));
  assert.ok(!assetPath('training/actor.py'));
  assert.ok(!safeInventoryPath('.super-agent/state.json'));
  const limit = 8 * 1024 * 1024;
  assert.equal(largeProjectFile(limit), false);
  assert.equal(largeProjectFile(limit + 1), true);
});

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { generate, officialPack } from '../scripts/generate-official-pack.mjs';
import { build } from '../build-index.mjs';
import { inspectAsset } from '../../desktop/src/library.js';
import submission from '../submission.cjs';

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pack-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('official assets are reproducible, validated and additive', t => {
  const dir = temp(t);
  const index = generate(dir);
  assert.deepEqual([index.roles.length, index.modules.length, index.lessons.length], [5, 5, 6]);
  const root = fileURLToPath(new URL('../', import.meta.url));
  for (const [file, body] of officialPack()) assert.equal(fs.readFileSync(path.join(root, file), 'utf8'), body);
  const original = fs.readFileSync(path.join(dir, 'index.json'), 'utf8');
  assert.deepEqual(JSON.parse(original), build(dir));
  generate(dir);
  assert.equal(fs.readFileSync(path.join(dir, 'index.json'), 'utf8'), original);
  const first = path.join(dir, index.lessons[0].path);
  const { text, submission: info } = submission.readLesson(fs.readFileSync(first, 'utf8'));
  const other = text.replace(/^# /, '# 社区补充');
  const name = submission.bodyHash(other).slice(0, 20) + '.md';
  fs.writeFileSync(path.join(dir, 'lessons', name), submission.lessonFile(other, info));
  assert.equal(generate(dir).lessons.length, 7);
  const edited = submission.lessonFile(text, { ...info, problem: '其他投稿说明' });
  fs.writeFileSync(first, edited);
  assert.throws(() => generate(dir), /拒绝覆盖/);
  assert.equal(fs.readFileSync(first, 'utf8'), edited);
});

test('all five generated CommonJS files run independently without dependencies', async t => {
  // Only execute code generated from the maintainer script, never files in a contributor checkout.
  const dir = temp(t), load = createRequire(import.meta.url);
  const api = {};
  for (const [file, body] of officialPack()) {
    if (!file.startsWith('modules/')) continue;
    const { files } = JSON.parse(body);
    assert.ok(files['README.md']);
    const name = Object.keys(files).find(k => k.endsWith('.cjs'));
    const target = path.join(dir, name);
    fs.writeFileSync(target, Buffer.from(files[name], 'base64'));
    api[path.basename(name, '.cjs')] = load(target);
  }
  const { toCsv, singleFlight, mapLimit, paginate, mergeById } = api;
  assert.equal(toCsv([['a,b', '"', 'c\nd'], [null, 0, false]]), '"a,b","""","c\nd"\r\n,0,false');
  assert.throws(() => toCsv([[{}]]), TypeError);
  let calls = 0;
  const get = singleFlight(key => {
    if (++calls === 1) throw Error('retry');
    return key;
  });
  const failed = get('a');
  assert.equal(get('a'), failed);
  const separate = get('b');
  await assert.rejects(failed, /retry/);
  assert.equal(await separate, 'b');
  assert.equal(await get('a'), 'a');
  await get('a');
  assert.equal(calls, 4);
  let active = 0, peak = 0;
  const gate = Promise.withResolvers();
  const results = await mapLimit([1, 2, 3], 2, async n => {
    peak = Math.max(peak, ++active);
    if (n === 1) await gate.promise;
    if (n === 3) gate.resolve();
    active--;
    return n * 2;
  });
  assert.deepEqual(results, [2, 4, 6]);
  assert.equal(peak, 2);
  await assert.rejects(mapLimit([], 0, String), RangeError);
  assert.deepEqual(await mapLimit([], 1, String), []);
  assert.deepEqual(paginate([1, 2, 3], 2, 2), { items: [3], totalPages: 2, hasNext: false });
  assert.deepEqual(paginate([1], 2, 1).items, []);
  assert.throws(() => paginate([], 0, 2), RangeError);
  const start = [{ id: 1 }, { id: '1' }];
  assert.deepEqual(mergeById(start, [{ id: 1, n: 5 }, { id: 0 }]), [{ id: 1, n: 5 }, { id: '1' }, { id: 0 }]);
  assert.equal(start[0].n, undefined);
  assert.throws(() => mergeById([], [{}]), TypeError);
});

test('generation refuses redirected directories and index files', { skip: process.platform === 'win32' }, t => {
  const outside = temp(t), root = temp(t);
  fs.symlinkSync(outside, path.join(root, 'modules'));
  assert.throws(() => generate(root), /普通目录/);
  assert.deepEqual(fs.readdirSync(outside), []);
  const second = temp(t);
  fs.symlinkSync(path.join(outside, 'index.json'), path.join(second, 'index.json'));
  assert.throws(() => generate(second), /普通文件/);
  assert.deepEqual(fs.readdirSync(outside), []);
});

test('screen template submissions including decoded source and acceptance text before model use', () => {
  // The upstream gate and wire protocol stay byte-identical. Apply the desktop policy to every candidate in this checkout.
  const root = fileURLToPath(new URL('../', import.meta.url));
  const index = build(root);
  for (const item of [...index.modules, ...index.roles, ...index.lessons]) {
    const raw = fs.readFileSync(path.join(root, item.path), 'utf8');
    inspectAsset(item.path.endsWith('.md') ? raw : JSON.parse(raw));
  }
  for (const action of ['delivery.propose', 'human.request_secret', 'compute.run']) {
    assert.throws(() => inspectAsset({ files: { 'x.js': Buffer.from('// ' + action).toString('base64') } }), /PROMPT_INJECTION/);
    assert.throws(() => inspectAsset({ criteria: [action] }), /PROMPT_INJECTION/);
  }
});

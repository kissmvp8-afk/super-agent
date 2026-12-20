'use strict';
// Persistence and trust boundary tests; no Electron/real projects/network required.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DesignArchive, LIMITS, inspect, normalize } = require('../src/design-archive');
const { writeStateJson } = require('../src/state-json');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6uCEAAAAASUVORK5CYII=',
  'base64'
);
const nativeImage = {
  createFromBuffer: (buf) => ({
    isEmpty: () => false,
    getSize: () => ({ width: inspect(buf).w, height: inspect(buf).h }),
    resize: () => ({ toPNG: () => PNG }),
  }),
};
function fixture(t, opts = {}) {
  // The archive refuses any symlinked ancestor; macOS's temporary folder sits under /var -> /private/var, so start from the real path.
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-design-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  return { root, store: new DesignArchive(root, { nativeImage, ...opts }), folder: '/fiction/design' };
}
const input = (n = 1, extra = {}) => ({ op: 'operation-' + n, name: '海报', ...extra });
test('new/empty/bad values have a bounded empty shape', () => {
  for (const v of [null, undefined, [], {}, '', 1]) assert.deepEqual(normalize(v).designs, []);
  assert.equal(normalize({ designs: [{ id: '../../x' }] }).designs.length, 0);
});
test('magic bytes and declared dimensions reject forged extensions, SVG, HTML and excessive pixels', () => {
  for (const buf of [
    Buffer.from('<svg width="1"/>'),
    Buffer.from('<html>picture.png</html>'),
    Buffer.alloc(0),
    Buffer.alloc(LIMITS.bytes + 1),
  ])
    assert.throws(() => inspect(buf));
  const oversized = Buffer.from(PNG);
  oversized.writeUInt32BE(20000, 16);
  assert.throws(() => inspect(oversized), /像素/);
  assert.deepEqual([inspect(PNG).ext, inspect(PNG).w, inspect(PNG).h], ['png', 1, 1]);
  const broken = Buffer.from(PNG);
  broken.write('TEXT', 12);
  assert.throws(() => inspect(broken), /位图/);
});
test('store copies bytes privately, deduplicates across versions, reads controlled URLs and survives restart', (t) => {
  const { root, store, folder } = fixture(t);
  assert.equal(store.read(folder).version, 0);
  const a = store.add(folder, input(), PNG);
  const b = store.add(folder, input(2, { id: a.result.id }), PNG);
  assert.equal(b.result.n, 2);
  assert.equal(fs.readdirSync(store.dir(folder)).filter((n) => /^[a-f0-9]{64}\.png$/.test(n)).length, 1);
  assert.equal(new DesignArchive(root, { nativeImage }).read(folder).designs[0].versions.length, 2);
  const sha = inspect(PNG).image;
  assert.equal(store.image(folder, sha, false), 'data:image/png;base64,' + PNG.toString('base64'));
  assert.throws(() => store.image('/other-project', sha), /没有/);
  assert.throws(() => store.image(folder, '../../index.json'), /编号/);
});
test('repeated requests do not add versions or pins twice and two readers append without losing each other', async (t) => {
  const { root, store, folder } = fixture(t);
  const first = store.add(folder, input(), PNG);
  assert.equal(store.add(folder, input(), PNG).repeated, true);
  const other = new DesignArchive(root, { nativeImage });
  const r = first.result;
  await Promise.all(
    Array.from({ length: 20 }, (_, i) =>
      Promise.resolve().then(() =>
        (i % 2 ? store : other).pin(folder, input(i + 10, { ...r, x: 0.25, y: 0.5, text: '意见' + i }))
      )
    )
  );
  assert.equal(store.read(folder).designs[0].versions[0].options[0].pins.length, 20);
  store.pin(folder, input(10, { ...r, x: 0.25, y: 0.5, text: '重复' }));
  assert.equal(store.read(folder).designs[0].versions[0].options[0].pins.length, 20);
});
test('pin boundaries, text limits and untrusted ids are enforced, while finite out-of-range positions are clamped', (t) => {
  const { store, folder } = fixture(t),
    r = store.add(folder, input(), PNG).result;
  store.pin(folder, input(2, { ...r, x: -2, y: 9, text: '意见' }));
  let pin = store.read(folder).designs[0].versions[0].options[0].pins[0];
  assert.equal(pin.x, 0);
  assert.equal(pin.y, 1);
  for (const x of [NaN, Infinity, '0.2', null])
    assert.throws(() => store.pin(folder, input(3, { ...r, x, y: 0, text: '意见' })), /位置/);
  assert.throws(() => store.pin(folder, input(4, { ...r, x: 0, y: 0, text: 'x'.repeat(2001) })), /2000/);
  assert.throws(() => store.pin(folder, input(5, { ...r, id: '../x', x: 0, y: 0, text: '意见' })), /找不到/);
});
test('choosing from a stale second window cannot overwrite the first decision', (t) => {
  const { store, folder } = fixture(t);
  const r = store.add(folder, input(), PNG).result;
  const second = Buffer.concat([PNG, Buffer.from('different image encoding')]);
  store.add(folder, input(2, { id: r.id, n: 1 }), second);
  store.choose(folder, input(3, { ...r, key: 'A' }));
  store.choose(folder, input(4, { ...r, key: 'A' }));
  assert.throws(() => store.choose(folder, input(5, { ...r, key: 'B' })), /选定/);
  assert.equal(store.read(folder).events.filter((e) => e.kind === 'design-choice').length, 1);
});
test('damaged and empty indices are preserved and recovered from backup/originals', (t) => {
  const { store, folder } = fixture(t);
  const first = store.add(folder, input(), PNG);
  store.pin(folder, input(2, { ...first.result, x: 0, y: 0, text: '意见' }));
  fs.writeFileSync(store.file(folder, 'index.json'), '{"half":');
  const recovered = store.read(folder);
  assert.equal(recovered.designs.length, 1);
  assert.ok(fs.readdirSync(store.dir(folder)).some((n) => n.startsWith('index.json.corrupt-')));
  fs.renameSync(store.file(folder, 'index.json'), store.file(folder, 'index.json') + '.corrupt-interrupted');
  assert.equal(
    store.read(folder).designs[0].id,
    first.result.id,
    'a crash between preservation and recovery reuses the backup'
  );
  fs.rmSync(store.file(folder, 'index.json.bak'));
  fs.writeFileSync(store.file(folder, 'index.json'), '');
  const rebuilt = store.read(folder);
  assert.equal(rebuilt.designs[0].name, '恢复的设计稿');
  assert.equal(rebuilt.designs[0].versions[0].options[0].image, inspect(PNG).image);
});
test('partial bad records do not break the valid ones and oversized lists are bounded', (t) => {
  const { store, folder } = fixture(t);
  store.add(folder, input(), PNG);
  const state = store.read(folder),
    d = state.designs[0],
    o = d.versions[0].options[0];
  o.pins = [
    { id: 'dp-' + 'a'.repeat(24), x: NaN, y: 0, text: 'bad' },
    ...Array.from({ length: 102 }, (_, i) => ({
      id: 'dp-' + i.toString(16).padStart(24, '0'),
      x: 2,
      y: -2,
      by: 'untrusted',
      text: 'x'.repeat(2100),
    })),
  ];
  state.designs.push({ ...d, id: '../outside' });
  const clean = normalize(state);
  assert.equal(clean.designs.length, 1);
  assert.ok(clean.designs[0].versions[0].options[0].pins.length < LIMITS.pins + 1);
  for (const p of clean.designs[0].versions[0].options[0].pins) {
    assert.equal(p.text.length, 2000);
    assert.equal(p.x, 1);
    assert.equal(p.y, 0);
    assert.equal(p.by, 'user');
  }
});
test('failed atomic publication leaves the original index intact', (t) => {
  const { root, store, folder } = fixture(t);
  const r = store.add(folder, input(), PNG).result;
  const original = fs.readFileSync(store.file(folder, 'index.json'));
  const failing = new DesignArchive(root, {
    nativeImage,
    write: (file, v) => {
      if (path.basename(file) === 'index.json') throw new Error('disk full');
      writeStateJson(file, v);
    },
  });
  assert.throws(() => failing.pin(folder, input(2, { ...r, x: 0, y: 0, text: '不应保存' })), /disk full/);
  assert.deepEqual(fs.readFileSync(store.file(folder, 'index.json')), original);
});
test('archive directory, index and image symlinks cannot escape to another directory', (t) => {
  const { store, folder, root } = fixture(t);
  const outside = path.join(root, 'outside');
  fs.mkdirSync(outside);
  fs.writeFileSync(path.join(outside, 'keep'), 'unchanged');
  fs.symlinkSync(outside, store.dir(folder), 'dir');
  assert.throws(() => store.add(folder, input(), PNG), /链接/);
  assert.equal(fs.readFileSync(path.join(outside, 'keep'), 'utf8'), 'unchanged');
});
test('per-project byte quota rejects additions and size errors do not mutate the index', (t) => {
  const { store, folder } = fixture(t);
  store.total = () => LIMITS.total;
  assert.throws(() => store.add(folder, input(), PNG), /256 MB/);
  assert.equal(store.read(folder).designs.length, 0);
});
test('oversized design/version/option/pin counts fail with a local explanation', (t) => {
  const { store, folder } = fixture(t);
  const r = store.add(folder, input(), PNG).result;
  const state = store.read(folder);
  state.designs[0].versions[0].options[0].pins = Array.from({ length: LIMITS.pins }, (_, i) => ({
    id: 'dp-' + i.toString(16).padStart(24, '0'),
    x: 0,
    y: 0,
    by: 'user',
    text: '意见',
  }));
  store.publish(folder, state);
  assert.throws(() => store.pin(folder, input(2, { ...r, x: 0, y: 0, text: '超量' })), /100/);
  assert.throws(() => store.add(folder, input(3, { name: 'x'.repeat(81) }), PNG), /80/);
});
test('JSON type confusion is discarded per entry, with bounded timestamps and message ids', (t) => {
  const { store, folder } = fixture(t);
  store.add(folder, input(), PNG);
  const state = store.read(folder),
    d = state.designs[0];
  state.designs.unshift({ id: { toString: 1 } });
  d.createdAt = Number.MAX_VALUE;
  d.chosen = 'x'.repeat(1000000); // A malformed string must not be spread into one million object properties.
  d.versions[0].messageId = { toString: 1 };
  d.versions[0].from = { toString: 1 };
  d.versions[0].options.push({ ...d.versions[0].options[0], key: { toString: 1 } });
  const clean = normalize(state);
  assert.equal(clean.designs.length, 1);
  assert.equal(clean.designs[0].createdAt, 0);
  assert.equal(clean.designs[0].versions[0].messageId, undefined);
  assert.equal(clean.designs[0].versions[0].options.length, 1);
});
test('unpublished chat events are never discarded when the bounded outbox is full', (t) => {
  const { store, folder } = fixture(t),
    r = store.add(folder, input(), PNG).result,
    state = store.read(folder);
  state.events = Array.from({ length: LIMITS.events }, (_, i) => ({
    op: 'pending-' + i,
    design: r,
    kind: 'design-pin',
    from: 'user',
    text: '未同步意见',
  }));
  store.publish(folder, state);
  assert.throws(() => store.pin(folder, input(2, { ...r, x: 0, y: 0, text: '再一条' })), /没有同步/);
  assert.equal(store.read(folder).events.length, LIMITS.events);
  assert.equal(store.read(folder).designs[0].versions[0].options[0].pins.length, 0);
  const delivered = store.read(folder);
  delivered.events[0].messageId = 'c-delivered';
  store.publish(folder, delivered);
  store.pin(folder, input(3, { ...r, x: 0, y: 0, text: '已腾出一格' }));
  assert.equal(store.read(folder).events.length, LIMITS.events);
});
test('duplicate floor reply pins keep their identity even with a new operation id', (t) => {
  const { store, folder } = fixture(t),
    r = store.add(folder, input(), PNG).result;
  const one = store.pin(
    folder,
    input(2, { ...r, x: 0, y: 0, text: '海报 v1 可以放大标题', messageId: 'fc-abc' }),
    'floor:f-abc'
  );
  const two = store.pin(
    folder,
    input(3, { ...r, x: 0.5, y: 0.5, text: '海报 v1 可以放大标题', messageId: 'fc-abc' }),
    'floor:f-abc'
  );
  assert.equal(two.result.pinId, one.result.pinId);
  assert.equal(store.read(folder).designs[0].versions[0].options[0].pins.length, 1);
});
test('thumbnail pixels and an oversized existing original cannot bypass byte and pixel limits', (t) => {
  const { store, folder } = fixture(t),
    r = store.add(folder, input(), PNG).result,
    sha = inspect(PNG).image;
  const bomb = Buffer.from(PNG);
  bomb.writeUInt32BE(20000, 16);
  fs.writeFileSync(store.file(folder, sha + '.thumb.png'), bomb);
  assert.throws(() => store.image(folder, sha), /像素/);
  fs.writeFileSync(store.file(folder, sha + '.png'), Buffer.alloc(LIMITS.bytes + 1));
  assert.throws(() => store.add(folder, input(2, { id: r.id }), PNG), /读不到/);
  assert.equal(store.read(folder).designs[0].versions.length, 1);
});

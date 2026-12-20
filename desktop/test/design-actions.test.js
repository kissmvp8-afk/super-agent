'use strict';
// IPC parameters, cross-project references, retry receipts, concurrency and delivery integration.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { register } = require('../src/design-actions'),
  { inspect } = require('../src/design-archive');
const { ProjectStore } = require('../src/project-store'),
  { FloorStore } = require('../src/floors'),
  { AttachmentStore } = require('../src/attachments');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6uCEAAAAASUVORK5CYII=',
  'base64'
);
function setup(t, extra = {}) {
  // The archive refuses any symlinked ancestor; macOS's temporary folder sits under /var -> /private/var, so start from the real path.
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'sa-design-actions-')));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'project'),
    other = path.join(dir, 'other');
  fs.mkdirSync(folder);
  fs.mkdirSync(other);
  const image = path.join(dir, 'poster.png');
  fs.writeFileSync(image, PNG);
  const handlers = {},
    projectStore = new ProjectStore(path.join(dir, 'projects.json')),
    floors = new FloorStore(path.join(dir, 'floors.json')),
    attachments = new AttachmentStore(path.join(dir, 'attachments'));
  let picks = 0;
  const options = {
    handle: (key, fn) => {
      handlers[key] = fn;
    },
    root: path.join(dir, 'designs'),
    nativeImage: {
      createFromBuffer: (b) => ({
        isEmpty: () => false,
        getSize: () => ({ width: inspect(b).w, height: inspect(b).h }),
        resize: () => ({ toPNG: () => PNG }),
      }),
    },
    projectInfo: () => ({ folder }),
    knownFolder: (f) => [folder, other].includes(f),
    dialog: {
      showOpenDialog: async () => {
        picks++;
        return { canceled: false, filePaths: [image] };
      },
    },
    getWindow: () => null,
    projectStore,
    floors,
    attachments,
    send: () => {},
    turn: async () => {},
    ...extra,
  };
  const result = register(options);
  return { ...result, dir, folder, other, image, handlers, projectStore, floors, attachments, picks: () => picks, options };
}
const add = (x, op = 'add-first', rest = {}) =>
  x.handlers['design:add']({ folder: x.folder, source: 'file', name: '海报', op, ...rest });
test('untrusted IPC rejects bad ids, project, operation, oversized fields before opening the picker', async (t) => {
  const x = setup(t);
  for (const patch of [
    { folder: x.dir },
    { folder: [] },
    { op: '' },
    { op: 10 },
    { id: '../x' },
    { n: 1000 },
    { n: '1' },
    { name: '长'.repeat(81) },
    { source: 'raw' },
  ]) {
    await assert.rejects(async () => add(x, 'bad-operation', patch));
  }
  assert.equal(x.picks(), 0);
  assert.deepEqual(x.archive.read(x.folder).designs, []);
});
test('file picker cancellation leaves no index or message', async (t) => {
  const x = setup(t, { dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) } });
  assert.equal((await add(x)).canceled, true);
  assert.equal(x.projectStore.get(x.folder).messages.length, 0);
});
test('a chat image belongs to its project, and crafted attachment metadata cannot reveal an external file', async (t) => {
  const x = setup(t),
    attachmentKey = x.attachments.capture([
      { name: '图.png', dataUrl: 'data:image/png;base64,' + PNG.toString('base64') },
    ]);
  const m = x.projectStore.appendMessage(x.folder, { role: 'user', text: '一张图', attachmentKey }),
    img = x.attachments.readMeta(attachmentKey)[0];
  const saved = await x.handlers['design:add']({
    folder: x.folder,
    source: 'attachment',
    messageId: m.id,
    imageId: img.id,
    op: 'chat-image-01',
    name: '海报',
  });
  assert.equal(saved.designs.length, 1);
  assert.throws(() => x.handlers['design:attachments']({ folder: x.other, messageId: m.id }), /找不到/);
  fs.writeFileSync(x.attachments.metaFile(attachmentKey), JSON.stringify([{ ...img, file: '../../projects.json' }]));
  assert.deepEqual(x.handlers['design:attachments']({ folder: x.folder, messageId: m.id }), []);
  assert.deepEqual(fs.readdirSync(x.folder), []);
});
test('simultaneous edits serialize without losing pins and the chat outbox publishes once', async (t) => {
  const x = setup(t),
    saved = await add(x),
    r = saved.result;
  await Promise.all([
    x.handlers['design:pin']({ folder: x.folder, ...r, x: 0.1, y: 0.2, text: '第一处', op: 'pin-first' }),
    x.handlers['design:pin']({ folder: x.folder, ...r, x: 0.3, y: 0.4, text: '第二处', op: 'pin-second' }),
  ]);
  await x.handlers['design:pin']({ folder: x.folder, ...r, x: 0.1, y: 0.2, text: '第一处', op: 'pin-first' });
  assert.equal(x.archive.read(x.folder).designs[0].versions[0].options[0].pins.length, 2);
  const messages = x.projectStore.get(x.folder).messages;
  assert.equal(messages.filter((m) => m.kind === 'design-pin').length, 2);
  assert.ok(messages.every((m) => m.design));
  assert.ok(x.archive.read(x.folder).events.every((e) => e.messageId));
});
test('failed chat write stays pending and retry links the same message instead of duplicating it', async (t) => {
  const x = setup(t);
  const original = x.projectStore.save.bind(x.projectStore);
  let fail = true;
  x.projectStore.save = (required) => {
    if (fail && required) throw new Error('disk full');
    return original(required);
  };
  await assert.rejects(add(x), /设计稿暂时读写不了/);
  assert.equal(x.archive.read(x.folder).designs.length, 1);
  assert.equal(x.archive.read(x.folder).events[0].messageId, undefined);
  fail = false;
  x.handlers['design:list']({ folder: x.folder });
  assert.ok(x.archive.read(x.folder).events[0].messageId);
  assert.equal(x.projectStore.get(x.folder).messages.length, 1);
});
test('delivery takes only this module changed images, deduplicates callbacks, and leaves workspace unchanged', async (t) => {
  let reads = 0;
  const ws = {
    base: () => ({ commit: 'a'.repeat(40) }),
    changesBetween: async () => ({
      files: [
        { status: 'M', path: 'module/poster.png' },
        { status: 'M', path: 'earlier/photo.png' },
      ],
    }),
    blob: async () => {
      reads++;
      return PNG;
    },
  };
  const x = setup(t, { worker: { workspace: () => ws } });
  const payload = {
    folder: x.folder,
    request: 'request-a',
    module: 0,
    model: { commit: 'b'.repeat(40), name: '海报模块', files: ['module/poster.png'] },
  };
  await x.captureModule(payload);
  await x.captureModule(payload);
  const data = x.archive.read(x.folder);
  assert.equal(data.designs.length, 1);
  assert.equal(data.designs[0].versions.length, 1);
  assert.equal(data.designs[0].name, '海报模块');
  assert.equal(reads, 2, 'only the module image is read each callback');
  assert.deepEqual(fs.readdirSync(x.folder), []);
});
test('HTML delivery reuses the existing isolated preview capture without accepting HTML into the archive', async (t) => {
  const calls = [];
  const ws = {
    base: () => ({ commit: 'a'.repeat(40) }),
    changesBetween: async () => ({ files: [{ status: 'A', path: 'index.html' }] }),
    laneDir: () => '/not-a-real-lane',
    files: '/private/workcopy',
  };
  const x = setup(t, {
    worker: { workspace: () => ws },
    artifacts: {
      capture: async (...args) => {
        calls.push(args);
        return { captured: true };
      },
      image: () => 'data:image/png;base64,' + PNG.toString('base64'),
    },
  });
  await x.captureModule({
    folder: x.folder,
    request: 'request-b',
    module: 0,
    model: { commit: 'b'.repeat(40), name: '首页', files: ['index.html'] },
  });
  assert.equal(calls.length, 1);
  assert.deepEqual(calls[0][3], ['index.html']);
  assert.equal(x.archive.read(x.folder).designs[0].versions[0].options[0].ext, 'png');
});
test('a retry after chat publication failure reuses the same native import without another picker', async (t) => {
  const x = setup(t),
    save = x.projectStore.save.bind(x.projectStore);
  let fail = true;
  x.projectStore.save = (required) => {
    if (fail && required) throw new Error('disk full');
    return save(required);
  };
  await assert.rejects(add(x), /设计稿暂时读写不了/);
  fail = false;
  await add(x);
  assert.equal(x.picks(), 1);
  assert.equal(x.archive.read(x.folder).designs[0].versions.length, 1);
  assert.equal(x.projectStore.get(x.folder).messages.length, 1);
});
test('floor-owned versions route opinions to that floor and accept only matching replies for a return pin', async (t) => {
  const x = setup(t),
    [id] = x.floors.add(x.folder, [{ template: 'build', name: '设计层' }]);
  const r = x.archive.add(x.folder, { op: 'floor-version', name: '海报' }, PNG, 'floor:' + id).result;
  x.handlers['design:list']({ folder: x.folder });
  await x.handlers['design:pin']({ folder: x.folder, ...r, x: 0.2, y: 0.3, text: '标题加大', op: 'user-opinion' });
  assert.equal(x.projectStore.get(x.folder).messages.length, 0);
  const chat = x.floors.floor(x.folder, id).chat;
  assert.equal(chat[0].role, 'floor');
  assert.equal(chat[1].role, 'user');
  const bad = x.floors.say(x.folder, id, { role: 'floor', text: '海报 v10 需要再看' });
  await assert.rejects(
    x.handlers['design:pin']({
      folder: x.folder,
      ...r,
      messageId: bad.id,
      x: 0.5,
      y: 0.5,
      text: bad.text,
      op: 'wrong-version',
    }),
    /版本号/
  );
  const reply = x.floors.say(x.folder, id, { role: 'floor', text: '海报 v1 已按意见放大标题' });
  const a = await x.handlers['design:pin']({
    folder: x.folder,
    ...r,
    messageId: reply.id,
    x: 0.5,
    y: 0.5,
    text: reply.text,
    op: 'floor-reply-1',
  });
  const b = await x.handlers['design:pin']({
    folder: x.folder,
    ...r,
    messageId: reply.id,
    x: 0.5,
    y: 0.5,
    text: reply.text,
    op: 'floor-reply-2',
  });
  assert.equal(a.result.pinId, b.result.pinId);
  assert.equal(x.floors.floor(x.folder, id).chat.length, 4);
  assert.equal(x.archive.read(x.folder).designs[0].versions[0].options[0].pins.at(-1).by, 'floor:' + id);
});
test('malformed and deleted attachment entries do not hide a healthy image in the same message', (t) => {
  const x = setup(t),
    attachmentKey = x.attachments.capture([
      { name: '图.png', dataUrl: 'data:image/png;base64,' + PNG.toString('base64') },
    ]),
    m = x.projectStore.appendMessage(x.folder, { role: 'user', text: '图片', attachmentKey });
  const [good] = x.attachments.readMeta(attachmentKey);
  fs.writeFileSync(
    x.attachments.metaFile(attachmentKey),
    JSON.stringify([{ ...good, id: 'img-000000000000', file: 'img-000000000000.png' }, good])
  );
  assert.equal(x.handlers['design:attachments']({ folder: x.folder, messageId: m.id }).length, 1);
  for (const messageId of [null, {}, 'x'.repeat(101), '../x'])
    assert.throws(() => x.handlers['design:attachments']({ folder: x.folder, messageId }), /编号/);
});
test('pending native-dialog requests have a finite queue and duplicate retries share one import', async (t) => {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const x = setup(t, {
    dialog: {
      showOpenDialog: async () => {
        await gate;
        return { canceled: false, filePaths: [x.image] };
      },
    },
  });
  const pending = Array.from({ length: 16 }, () => add(x));
  assert.throws(() => add(x, 'one-too-many'), /操作太多/);
  release();
  await Promise.all(pending);
  assert.equal(x.archive.read(x.folder).designs.length, 1);
  await add(x, 'next-import');
  assert.equal(x.archive.read(x.folder).designs.length, 2);
});
test('chat previews return bounded thumbnails while archiving keeps the complete original', async (t) => {
  const x = setup(t),
    original = Buffer.concat([PNG, Buffer.from('extra bytes in original')]);
  const attachmentKey = x.attachments.capture([
    { name: '图.png', dataUrl: 'data:image/png;base64,' + original.toString('base64') },
  ]);
  const m = x.projectStore.appendMessage(x.folder, { role: 'user', text: '图', attachmentKey });
  const [image] = x.handlers['design:attachments']({ folder: x.folder, messageId: m.id });
  assert.equal(image.dataUrl, 'data:image/png;base64,' + PNG.toString('base64'));
  const saved = await x.handlers['design:add']({
    folder: x.folder,
    source: 'attachment',
    messageId: m.id,
    imageId: image.id,
    name: '海报',
    op: 'full-original',
  });
  assert.equal(saved.designs[0].versions[0].options[0].image, inspect(original).image);
});
for (const owner of ['coordinator', 'floor']) test(`${owner} outbox survives a failed link, 65 newer messages and a restart`, async t => {
  const x = setup(t);
  const id = owner === 'floor' ? x.floors.add(x.folder, [{template: 'build', name: '设计层'}])[0] : null;
  x.archive.add(x.folder, {op: 'crash-publication', name: '海报'}, PNG, id ? 'floor:' + id : 'user');
  x.archive.link = () => { throw new Error('interrupted after durable chat save'); };
  assert.match(x.recover(x.folder).issue, /暂未同步/);
  const oldId = (id ? x.floors.floor(x.folder, id).chat : x.projectStore.get(x.folder).messages)[0].id;
  for (let n = 0; n < 65; n++) {
    if (id) x.floors.say(x.folder, id, {role: 'user', text: '普通话 ' + n});
    else x.projectStore.appendMessage(x.folder, {role: 'user', text: '普通话 ' + n});
  }
  const projectStore = new ProjectStore(x.projectStore.file), floors = new FloorStore(x.floors.file);
  const restored = register({...x.options, projectStore, floors});
  // Exactly the recovery entry called by project:hub; no design:list action is necessary.
  const view = restored.recover(x.folder);
  assert.equal(view.issue, undefined);
  assert.equal(restored.archive.read(x.folder).events[0].messageId, oldId);
  assert.equal((id ? floors.floor(x.folder, id).chat : projectStore.get(x.folder).messages).length, 60);
  assert.equal((id ? floors : projectStore).pendingDesign(x.folder, 'crash-publication').id, oldId);
  assert.equal((id ? projectStore : floors).pendingDesign(x.folder, 'crash-publication'), undefined);
  restored.recover(x.folder);
  assert.equal(restored.archive.read(x.folder).events[0].messageId, oldId);
});
test('pin feedback calls the normal turn once with its owning floor and durable original message', async t => {
  const calls = [];
  const x = setup(t, {turn: async input => {
    calls.push(input);
    return require('../src/design-chat').run(input.folder, input.message, async () => {
      await Promise.resolve();
      const mine = x.floors.say(input.folder, input.floor, {role: 'user', text: input.text});
      assert.equal(mine.id, input.message.id);
      x.floors.say(input.folder, input.floor, {role: 'floor', text: '这一层已收到意见'});
    });
  }});
  const [id] = x.floors.add(x.folder, [{template: 'build', name: '设计层'}]);
  const r = x.archive.add(x.folder, {op: 'owned-design', name: '海报'}, PNG, 'floor:' + id).result;
  x.recover(x.folder);
  const input = {folder: x.folder, ...r, op: 'owned-opinion', x: .2, y: .3, text: '留白足够吗？'};
  await Promise.all([x.handlers['design:pin'](input), x.handlers['design:pin'](input)]);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].floor, id);
  assert.equal(x.floors.floor(x.folder, id).chat.filter(m => m.role === 'user').length, 1);
  assert.equal(x.floors.floor(x.folder, id).chat.at(-1).text, '这一层已收到意见');
  assert.equal(x.archive.read(x.folder).events.at(-1).turn, 'done');
});
test('reopening dispatches unclaimed feedback; claimed or failed feedback is explained without replaying actions', async t => {
  let calls = 0;
  const x = setup(t, {turn: async () => { calls++; throw new Error('/private/secret native failure'); }});
  const r = (await add(x)).result;
  x.archive.pin(x.folder, {...r, op: 'pending-feedback', x: 0, y: 0, text: '意见'});
  const restored = register(x.options);
  restored.recover(x.folder);
  for (let n = 0; n < 30 && restored.archive.read(x.folder).events.at(-1).turn !== 'failed'; n++) await new Promise(setImmediate);
  assert.equal(calls, 1);
  assert.equal(restored.archive.read(x.folder).events.at(-1).turn, 'failed');
  assert.match(restored.recover(x.folder).issue, /回到对话/);
  assert.ok(!restored.recover(x.folder).issue.includes('private'));
  x.archive.pin(x.folder, {...r, op: 'claimed-feedback', x: 0, y: 0, text: '可能已经执行'});
  x.archive.link(x.folder, 'claimed-feedback', 'c-123456789012');
  x.archive.turn(x.folder, 'claimed-feedback', 'running');
  const restarted = register(x.options);
  assert.match(restarted.recover(x.folder).issue, /回到对话/);
  await new Promise(setImmediate);
  assert.equal(calls, 1, 'a crashed claimed turn must not repeat permissioned or other consequential actions');
});
test('automatic capture surfaces archive quota/write failures to its caller while preserving delivery', async t => {
  const x = setup(t, {worker: {workspace: () => ({base: () => ({commit: 'a'.repeat(40)}),
    changesBetween: async () => ({files: [{status: 'A', path: 'poster.png'}]}), blob: async () => PNG})}});
  x.archive.add = () => { throw new Error('此项目已达到容量上限'); };
  await assert.rejects(x.captureModule({folder: x.folder, request: 'req', module: 0,
    model: {commit: 'b'.repeat(40), files: ['poster.png']}}), /没有存好.*容量/);
  assert.deepEqual(fs.readdirSync(x.folder), []);
});
test('recovery can retry after a full 16-operation queue drains; admission failure does not latch scheduling', async t => {
  let release, calls = 0;
  const gate = new Promise(resolve => { release = resolve; });
  const x = setup(t, {dialog: {showOpenDialog: async () => { await gate; return {canceled: true, filePaths: []}; }},
    turn: async () => { calls++; }});
  const r = x.archive.add(x.folder, {op: 'queue-design', name: '海报'}, PNG).result;
  x.archive.pin(x.folder, {...r, op: 'queue-feedback', x: 0, y: 0, text: '意见'});
  const queued = Array.from({length: 16}, (_, n) => add(x, 'waiting-file-' + n));
  assert.doesNotThrow(() => x.recover(x.folder));
  assert.equal(calls, 0);
  release();
  await Promise.all(queued);
  x.recover(x.folder);
  for (let n = 0; n < 30 && !calls; n++) await new Promise(setImmediate);
  assert.equal(calls, 1);
  assert.equal(x.archive.read(x.folder).events.find(e => e.op === 'queue-feedback').turn, 'done');
});

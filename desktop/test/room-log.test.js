'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { DatabaseSync } = require('node:sqlite');
const { RoomLog, LIMITS } = require('../src/room-log');
const { ProjectStore } = require('../src/project-store');
const { FloorStore } = require('../src/floors');
const { floorPrompt } = require('../src/floor-talk');
const fixture = require('./fixtures/room-log/legacy.json');
const folder = 'fixture-project';
const msg = (n, more = {}) => ({ id: 'c-' + String(n).padStart(12, '0'), role: 'user', from: 'user', to: null, text: '消息 ' + n, at: n, ...more });
function setup(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-room-log-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, log: new RoomLog(dir, options) };
}
function legacy(dir, projects = fixture.projects, floors = fixture.floors) {
  fs.writeFileSync(path.join(dir, 'projects-coord.json'), JSON.stringify(projects));
  fs.writeFileSync(path.join(dir, 'floors.json'), JSON.stringify(floors));
}
test('append/page/find preserve stable IDs and chronological order, reject foreign cursors and bad options', t => {
  const { log } = setup(t);
  assert.deepEqual(log.page(folder).entries, []);
  for (const i of [4, 2, 1, 3]) log.append(folder, msg(i));
  assert.deepEqual(log.page(folder, { limit: 2 }).entries.map(m => m.at), [3, 4]);
  assert.deepEqual(log.page(folder, { before: msg(3).id, limit: 2 }).entries.map(m => m.at), [1, 2]);
  assert.equal(log.page(folder, { before: msg(3).id, limit: 2 }).hasMore, false);
  assert.equal(log.find(folder, msg(2).id).text, '消息 2');
  const version = log.page(folder).version;
  log.append(folder, msg(2));
  assert.equal(log.page(folder).version, version, 'idempotent append does not write');
  for (const opts of [null, { limit: 201 }, { limit: 0 }, { limit: NaN }, { before: '../bad' }, { filter: { to: 'elsewhere' } }, { filter: { injected: true } }]) assert.throws(() => log.page(folder, opts));
  assert.throws(() => log.page('another-project', { before: msg(1).id }), /不属于/);
  assert.throws(() => log.append(folder, { id: 'bad', text: 3 }));
  assert.throws(() => log.page('x'.repeat(4097)));
});
test('archive keeps complete old messages, protects unanswered cards and the original route question', t => {
  const { log } = setup(t, { active: 5, block: 3 });
  log.append(folder, msg(1));
  log.append(folder, msg(2, { role: 'coordinator', from: 'coord', kind: 'route-ask', routeAsk: { message: msg(1).id } }));
  log.append(folder, msg(3, { role: 'coordinator', action: { do: 'floor' } }));
  for (let i = 4; i < 20; i++) log.append(folder, msg(i));
  const disk = JSON.parse(fs.readFileSync(log.file(folder)));
  assert.ok(disk.archives.length > 0);
  for (const i of [1, 2, 3]) assert.ok(disk.entries.some(m => m.id === msg(i).id));
  assert.equal(log.page(folder, { limit: 100 }).entries.length, 19);
  log.update(folder, msg(4).id, { text: '旧消息已更新' });
  assert.equal(log.find(folder, msg(4).id).text, '旧消息已更新');
  assert.equal(log.page(folder, { limit: 100 }).entries.length, 19);
});
test('update whitelist, stale conflicting writes, text/depth/list bounds and disjoint field merge', t => {
  const { log } = setup(t);
  const first = log.append(folder, msg(1, { text: '字'.repeat(LIMITS.text + 50), metadata: { values: Array(200).fill('x') } }));
  assert.equal(first.text.length, LIMITS.text);
  assert.equal(first.metadata.values.length, LIMITS.list);
  for (const patch of [{ id: 'renamed' }, { from: 'system' }, { to: 'floor:f-other' }, { surprise: true }, null]) assert.throws(() => log.update(folder, first.id, patch));
  const old = log.find(folder, first.id);
  log.update(folder, first.id, { text: '设备一' });
  assert.throws(() => log.reconcile(folder, [{ ...old, text: '设备二' }], [old]), /刷新/);
  log.reconcile(folder, [{ ...old, memoryKept: true }], [old]);
  assert.equal(log.find(folder, first.id).text, '设备一');
  assert.equal(log.find(folder, first.id).memoryKept, true);
});
for (const kind of ['coordinator-only', 'floors-only', 'interleaved']) test('fixture migration: ' + kind + ' preserves IDs and makes immutable backups', t => {
  const { dir, log } = setup(t);
  legacy(dir, kind === 'floors-only' ? {} : fixture.projects, kind === 'coordinator-only' ? {} : fixture.floors);
  const files = ['projects-coord.json', 'floors.json'];
  const originals = files.map(f => fs.readFileSync(path.join(dir, f), 'utf8'));
  const got = log.page(folder, { limit: 100 }).entries;
  const expected = kind === 'coordinator-only' ? 3 : kind === 'floors-only' ? 4 : 7;
  assert.equal(got.length, expected);
  assert.deepEqual(got.map(m => m.at), [...got.map(m => m.at)].sort((a, b) => a - b));
  assert.ok(got.every(m => /^(?:c-|fc-|ticket:|joint:)/.test(m.id)));
  for (const [i, f] of files.entries()) assert.equal(fs.readFileSync(path.join(dir, f + '.bak-room-v1'), 'utf8'), originals[i]);
  assert.deepEqual(new RoomLog(dir).page(folder, { limit: 100 }).entries, got);
  assert.equal(JSON.parse(fs.readFileSync(log.file(folder))).migrated, true);
});
test('missing dates stay in their source order; conflicting IDs retain both messages and originalId', t => {
  const { dir, log } = setup(t);
  const p = structuredClone(fixture.projects), f = structuredClone(fixture.floors);
  delete p[folder].messages[0].at;
  f.projects[folder].floors[0].chat[0].id = p[folder].messages[1].id;
  legacy(dir, p, f);
  const rows = log.page(folder, { limit: 100 }).entries;
  assert.equal(rows.length, 7);
  assert.equal(rows[0].id, 'c-000000000001');
  assert.ok(rows.some(m => m.id === 'c-000000000002' && m.text === '总管回答'));
  assert.ok(rows.some(m => m.originalId === 'c-000000000002' && m.text === '给研究层的话'));
});
test('interrupted migration between data and marker is idempotent including archives', t => {
  const { dir, log } = setup(t, { active: 3, block: 2 });
  legacy(dir);
  const commit = log._commit.bind(log); let calls = 0;
  log._commit = (...args) => { commit(...args); if (++calls === 1) throw new Error('模拟中断'); };
  assert.throws(() => log.page(folder), /模拟中断/);
  assert.equal(JSON.parse(fs.readFileSync(log.file(folder))).migrated, false);
  const rows = new RoomLog(dir, { active: 3, block: 2 }).page(folder, { limit: 100 }).entries;
  assert.equal(rows.length, 7);
  assert.equal(new Set(rows.map(m => m.id)).size, 7);
});
test('a process killed after migration data is published leaves a recoverable lock and no duplicate history', async t => {
  const { dir } = setup(t); legacy(dir);
  await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `const {RoomLog}=require(process.argv[1]);const log=new RoomLog(process.argv[2]);const commit=log._commit.bind(log);log._commit=(...args)=>{commit(...args);process.kill(process.pid,'SIGKILL');};log.page('fixture-project');`, require.resolve('../src/room-log'), dir], { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = '';
    child.stderr.on('data', c => error += c);
    child.once('error', reject);
    // Windows has no signals: process.kill(pid, 'SIGKILL') terminates the process at once with exit code 1 and no signal. An
    // exception would also exit with 1, so there the stderr must be empty.
    const killed = (code, signal) => signal === 'SIGKILL' || (process.platform === 'win32' && code === 1 && signal === null && !error.trim());
    child.once('close', (code, signal) => killed(code, signal) ? resolve() : reject(new Error('未在预期边界终止：' + code + '/' + signal + ' ' + error)));
  });
  const log = new RoomLog(dir);
  const rows = log.page(folder, { limit: 100 }).entries;
  assert.equal(rows.length, 7);
  log.append(folder, msg(99));
  assert.equal(log.page(folder).entries.length, 8);
});
test('bad legacy JSON is backed up; corrupted new file is quarantined and recovers the previous snapshot', t => {
  const { dir, log } = setup(t);
  const damaged = fs.readFileSync(path.join(__dirname, 'fixtures/room-log/damaged.json'));
  fs.writeFileSync(path.join(dir, 'projects-coord.json'), damaged);
  assert.deepEqual(log.page(folder).entries, []);
  assert.deepEqual(fs.readFileSync(path.join(dir, 'projects-coord.json.bak-room-v1')), damaged);
  log.append(folder, msg(1)); log.append(folder, msg(2));
  fs.writeFileSync(log.file(folder), '{half');
  assert.equal(log.page(folder).entries[0].id, msg(1).id);
  assert.equal(new RoomLog(dir).page(folder).entries[0].id, msg(1).id, 'recovered snapshot survives the next read and restart');
  assert.ok(fs.readdirSync(log.dir).some(n => n.includes('.corrupt-')));
  assert.match(fs.readFileSync(path.join(dir, 'logs/diagnostics.jsonl'), 'utf8'), /room.corrupt/);
});
test('store projections read one timeline without rewriting old fields; AI scopes stay unchanged', t => {
  const { dir } = setup(t); legacy(dir);
  const pf = path.join(dir, 'projects-coord.json'), ff = path.join(dir, 'floors.json');
  const p = new ProjectStore(pf), f = new FloorStore(ff);
  assert.equal(p.buildRollingContext(folder), fs.readFileSync(path.join(__dirname, 'fixtures/room-log/coordinator-context.txt'), 'utf8'),
    'same fixture through main@740856f ProjectStore.buildRollingContext yields the exact same coordinator prompt');
  const oldPrompt = floorPrompt({ projectName: '小课题', floor: fixture.floors.projects[folder].floors[0], view: null, open: [], userMessage: '现在怎样？' });
  const newPrompt = floorPrompt({ projectName: '小课题', floor: f.floor(folder, 'f-study'), view: null, open: [], userMessage: '现在怎样？', roomLog: p.roomLog, folder });
  assert.equal(newPrompt, oldPrompt);
  p.appendMessage(folder, { role: 'user', text: '仅总管可见' });
  f.say(folder, 'f-study', { role: 'floor', text: '仅研究层可见' });
  f.save();
  assert.deepEqual(JSON.parse(fs.readFileSync(pf))[folder].messages, fixture.projects[folder].messages);
  assert.deepEqual(JSON.parse(fs.readFileSync(ff)).projects[folder].floors[0].chat, fixture.floors.projects[folder].floors[0].chat);
  assert.ok(p.buildRollingContext(folder).includes('仅总管可见'));
  assert.ok(!p.buildRollingContext(folder).includes('仅研究层可见'));
  assert.ok(f.list(folder)[0].chat.some(m => m.text === '仅研究层可见'));
  assert.ok(!f.list(folder)[0].chat.some(m => m.text === '仅总管可见'));
  assert.equal(p.roomLog.page(folder, { limit: 100 }).entries.length, 9);
});
test('parallel processes append the same project without losing or duplicating records', async t => {
  const { dir, log } = setup(t); log.page(folder);
  const modulePath = require.resolve('../src/room-log');
  const run = start => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `const {RoomLog}=require(process.argv[1]);const log=new RoomLog(process.argv[2]);for(let i=0;i<20;i++)log.append('fixture-project',{id:'fc-'+(Number(process.argv[3])+i),at:i,from:'user',to:null,text:'并发消息'});`, modulePath, dir, String(start)], { stdio: ['ignore', 'pipe', 'pipe'] });
    let error = ''; child.stderr.on('data', c => error += c); child.on('error', reject);
    child.on('exit', code => code ? reject(new Error(error)) : resolve());
  });
  await Promise.all([run(1), run(101), run(201)]);
  assert.equal(log.page(folder, { limit: 100 }).entries.length, 60);
});
test('symlinked archive directories and files cannot escape private storage', t => {
  const { dir, log } = setup(t);
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-room-outside-'));
  t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
  fs.symlinkSync(outside, path.join(dir, 'rooms'), 'dir');
  assert.throws(() => log.append(folder, msg(1)), /不安全/);
  assert.deepEqual(fs.readdirSync(outside), []);
});
test('atomic write failure preserves the prior room and retry appends once', t => {
  const { log } = setup(t);
  log.append(folder, msg(1));
  const file = log.file(folder), before = fs.readFileSync(file, 'utf8'), rename = fs.renameSync;
  fs.renameSync = (from, to) => { if (to === file) throw new Error('模拟磁盘写入失败'); return rename(from, to); };
  try { assert.throws(() => log.append(folder, msg(2)), /模拟磁盘/); }
  finally { fs.renameSync = rename; }
  assert.equal(fs.readFileSync(file, 'utf8'), before);
  log.append(folder, msg(2));
  assert.equal(log.page(folder).entries.length, 2);
});
test('malformed legacy floor shapes do not crash storage startup or prevent valid chats migrating', t => {
  const { dir } = setup(t);
  legacy(dir, fixture.projects, { projects: { bad: { floors: {} }, null: null, [folder]: { floors: [null, { id: 'f-bad', template: 'unknown', requests: {}, chat: 'bad' }] } } });
  const floors = new FloorStore(path.join(dir, 'floors.json'));
  assert.equal(floors.list(folder)[0].template, 'build');
  assert.deepEqual(floors.list(folder)[0].chat, []);
  assert.equal(floors.roomLog.page(folder).entries.length, 3);
});
test('more than sixty pending cards cannot swallow the next ordinary coordinator message', t => {
  const { dir } = setup(t);
  const store = new ProjectStore(path.join(dir, 'projects-coord.json'));
  for (let i = 0; i < 65; i++) store.appendMessage(folder, { role: 'coordinator', kind: 'route-ask', text: '请选择 ' + i, routeAsk: { message: 'c-source-' + i } });
  const ordinary = store.appendMessage(folder, { role: 'user', text: '这句不能被提示词窗口截掉' });
  assert.equal(store.roomLog.find(folder, ordinary.id).text, ordinary.text);
  assert.equal(store.roomLog.page(folder, { limit: 100 }).entries.length, 66);
});
test('malformed card metadata is cleaned without discarding the legacy message or valid extra fields', t => {
  const { dir, log } = setup(t);
  legacy(dir, { [folder]: { messages: [msg(1, { suggestions: 'bad', needs: [null, {}], links: [null], covers: {},
    action: { do: 'choose', choices: 'bad' }, prep: { floors: [null, {}] }, routeAsk: 'bad', projectCard: {},
    design: { id: 'd-abc', n: 2 }, attachmentKey: 'chat-01234567-89ab-cdef-0123-456789abcdef' })] } }, {});
  const entry = log.page(folder).entries[0];
  assert.equal(entry.id, msg(1).id);
  assert.deepEqual(entry.suggestions, []);
  assert.deepEqual(entry.needs, []);
  assert.deepEqual(entry.links, []);
  assert.deepEqual(entry.prep.floors, []);
  assert.equal(entry.routeAsk, undefined);
  assert.equal(entry.projectCard, undefined);
  assert.deepEqual(entry.design, { id: 'd-abc', n: 2 });
  assert.equal(entry.attachmentKey, 'chat-01234567-89ab-cdef-0123-456789abcdef');
  assert.equal(new RoomLog(dir).page(folder).entries[0].text, msg(1).text);
});
test('a room read failure keeps the project summary available but cannot silently accept a write', t => {
  const { dir } = setup(t);
  const store = new ProjectStore(path.join(dir, 'projects-coord.json'));
  store.appendMessage(folder, { role: 'user', text: '读盘失败前的消息' });
  store.roomLog.projection = () => { throw new Error('模拟读盘失败'); };
  assert.equal(store.get(folder).messages[0].text, '读盘失败前的消息');
  assert.doesNotThrow(() => store.standing(folder));
  assert.throws(() => store.appendMessage(folder, { role: 'user', text: '不能假装写成功' }), /模拟读盘失败/);
});
test('non-chat saves before opening a room preserve even malformed original legacy files', t => {
  const { dir } = setup(t);
  const pf = path.join(dir, 'projects-coord.json'), ff = path.join(dir, 'floors.json');
  fs.writeFileSync(pf, '{broken-coordinator'); fs.writeFileSync(ff, '{broken-floors');
  const projects = new ProjectStore(pf), floors = new FloorStore(ff);
  projects.save(); floors.save();
  assert.equal(fs.readFileSync(pf + '.bak-room-v1', 'utf8'), '{broken-coordinator');
  assert.equal(fs.readFileSync(ff + '.bak-room-v1', 'utf8'), '{broken-floors');
});
test('normal tuningApplied strings survive both old-message migration and new-message append', t => {
  const { dir } = setup(t);
  legacy(dir, { [folder]: { messages: [msg(1, { tuningApplied: ['同时只做一条需求', null, {}] })] } }, {});
  const store = new ProjectStore(path.join(dir, 'projects-coord.json'));
  assert.deepEqual(store.get(folder).messages[0].tuningApplied, ['同时只做一条需求']);
  const row = store.appendMessage(folder, { role: 'coordinator', text: '已经调整', tuningApplied: ['先确认再安排'] });
  assert.deepEqual(store.roomLog.find(folder, row.id).tuningApplied, ['先确认再安排']);
});
test('bounded ID refresh finds archived card updates and rejects bad, oversized or foreign ID sets', t => {
  const { log } = setup(t, { active: 5, block: 3 });
  for (let n = 1; n <= 66; n++) log.append(folder, msg(n));
  log.update(folder, msg(1).id, { action: { do: 'floor', done: '已经选定' } });
  assert.equal(log.page(folder, { filter: { ids: [msg(1).id, msg(66).id] } }).entries[0].action.done, '已经选定');
  assert.deepEqual(log.page(folder, { filter: { ids: [] } }).entries, []);
  for (const ids of ['bad', ['../bad'], Array(201).fill(msg(1).id), ['fc-foreign']])
    assert.throws(() => log.page(folder, { filter: { ids } }));
});
test('SQLite lock is exclusive, survives a killed holder, and two recovery writers retain both records', async t => {
  const { dir, log } = setup(t);
  log.append(folder, msg(1));
  const modulePath = require.resolve('../src/room-log');
  const holder = spawn(process.execPath, ['-e', `const {RoomLog}=require(process.argv[1]);const log=new RoomLog(process.argv[2]);log._lock(log.file('fixture-project'),()=>{process.send('locked');Atomics.wait(new Int32Array(new SharedArrayBuffer(4)),0,0,10000);});`, modulePath, dir], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'] });
  t.after(() => { if (holder.exitCode === null && holder.signalCode === null) holder.kill('SIGKILL'); });
  const locked = once(holder, 'message');
  assert.equal((await locked)[0], 'locked');
  const check = new DatabaseSync(log.file(folder) + '.lock.sqlite');
  try { assert.throws(() => check.exec('BEGIN IMMEDIATE'), /locked/); } finally { check.close(); }
  const exited = once(holder, 'exit'); holder.kill('SIGKILL');
  assert.equal((await exited)[1], 'SIGKILL');
  const append = n => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', `const {RoomLog}=require(process.argv[1]);const log=new RoomLog(process.argv[2]);log.append('fixture-project',{id:process.argv[3],text:'恢复后',at:2,from:'user',to:null});`, modulePath, dir, msg(n).id], { stdio: ['ignore', 'ignore', 'pipe'] });
    let error = ''; child.stderr.on('data', b => error += b); child.once('error', reject);
    child.once('exit', code => code === 0 ? resolve() : reject(new Error(error)));
  });
  await Promise.all([append(2), append(3)]);
  assert.deepEqual(new Set(log.page(folder).entries.map(m => m.id)), new Set([1, 2, 3].map(n => msg(n).id)));
  assert.ok(!fs.readdirSync(log.dir).some(n => /-journal$|-wal$|-shm$/.test(n)), 'mutex uses no disk journal side files');
});
test('corrupt or linked SQLite mutex files fail closed without replacing the lock or room', t => {
  const { dir, log } = setup(t);
  log.append(folder, msg(1));
  const file = log.file(folder), original = fs.readFileSync(file), lock = file + '.lock.sqlite';
  fs.writeFileSync(lock, 'corrupt lock database');
  assert.throws(() => log.append(folder, msg(2)), /暂时无法/);
  assert.equal(fs.readFileSync(lock, 'utf8'), 'corrupt lock database');
  assert.deepEqual(fs.readFileSync(file), original);
  fs.rmSync(lock);
  const outside = path.join(dir, 'outside'); fs.writeFileSync(outside, 'private');
  fs.symlinkSync(outside, lock);
  assert.throws(() => log.append(folder, msg(2)), /不安全|暂时无法/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'private');
  fs.rmSync(lock);
  fs.symlinkSync(outside, lock + '-journal');
  assert.throws(() => log.append(folder, msg(2)), /不安全|暂时无法/);
  assert.equal(fs.readFileSync(outside, 'utf8'), 'private');
  assert.deepEqual(fs.readFileSync(file), original);
});
test('failed archival publication removes new chunks; crash leftovers are swept without deleting published or backup references', t => {
  const { log } = setup(t, { active: 3, block: 2 });
  for (let n = 1; n <= 3; n++) log.append(folder, msg(n));
  const file = log.file(folder), original = fs.readFileSync(file), rename = fs.renameSync;
  fs.renameSync = (from, to) => { if (to === file) throw new Error('index publication failed'); return rename(from, to); };
  try { for (let n = 0; n < 3; n++) assert.throws(() => log.append(folder, msg(4)), /publication failed/); }
  finally { fs.renameSync = rename; }
  assert.deepEqual(fs.readFileSync(file), original);
  assert.equal(fs.readdirSync(log.dir).filter(n => n.includes('.archive-')).length, 0);
  const prefix = path.basename(file, '.json') + '.archive-';
  const orphan = prefix + 'a'.repeat(32) + '.json', backupOnly = prefix + 'b'.repeat(32) + '.json';
  for (const name of [orphan, backupOnly]) fs.writeFileSync(path.join(log.dir, name), JSON.stringify({ entries: [msg(99)] }));
  const backup = JSON.parse(fs.readFileSync(file)); backup.archives = [backupOnly];
  fs.writeFileSync(file + '.bak', JSON.stringify(backup));
  log.append(folder, msg(4));
  assert.equal(fs.existsSync(path.join(log.dir, orphan)), false);
  assert.equal(fs.existsSync(path.join(log.dir, backupOnly)), true, 'backup reference is protected during collection');
  const published = JSON.parse(fs.readFileSync(file)).archives;
  assert.ok(published.every(name => fs.existsSync(path.join(log.dir, name))));
  assert.deepEqual(log.page(folder, { limit: 100 }).entries.map(m => m.id), [1, 2, 3, 4].map(n => msg(n).id));
  log.append(folder, msg(5));
  fs.renameSync = (from, to) => { const result = rename(from, to); if (to === file) throw new Error('reported after rename'); return result; };
  try { assert.throws(() => log.append(folder, msg(6)), /reported after rename/); }
  finally { fs.renameSync = rename; }
  assert.ok(JSON.parse(fs.readFileSync(file)).archives.every(name => fs.existsSync(path.join(log.dir, name))), 'a visible committed index keeps every referenced block even when publication reports an error');
  assert.equal(log.page(folder, { limit: 100 }).entries.length, 6);
});

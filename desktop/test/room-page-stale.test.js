'use strict';
// 切项目的一瞬间，页面替旧项目问的那一页聊天记录：主进程答「已经切走」，不算出错（不进诊断日志），页面静默丢掉。
// main.js 和 app.js 开不进 node，取出它们自己的那几行来跑，外面用替身。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { createRegistry } = require('../src/ipc/registry');
const RoomRecords = require('../src/renderer/room-records');

const A = '/projects/a', B = '/projects/b', STALE = { stale: true, entries: [], before: null, hasMore: false };
const plain = v => JSON.parse(JSON.stringify(v));
function lines(file, from, to) {
  const source = fs.readFileSync(path.join(__dirname, '../src', file), 'utf8').replace(/\r\n/g, '\n');
  const at = source.indexOf(from), end = source.indexOf(to, at);
  assert.ok(at > 0 && end > at, file + ' still has ' + from);
  return source.slice(at, end);
}

test('room:page: a project just left is answered as stale and read by nobody; any other folder is still refused', async () => {
  const routes = {}, logged = [], read = [];
  const handle = createRegistry({ install: (channel, action) => { routes[channel] = (...args) => action({}, ...args); }, trusted: () => true, before: () => null,
    failure: (error, channel) => { logged.push([channel, error.message]); return error; } });
  let open = A;
  const box = { handle, settings: { projects: [B, A] }, projectInfo: () => (open ? { folder: open } : null), Error,
    roomPageView: (folder, options) => { read.push([folder, options]); return { entries: [{ id: 'c-1' }], before: 'c-1', hasMore: true, version: 3 }; } };
  vm.runInNewContext(lines('main.js', "  handle('room:page'", "  handle('project:brief-save'"), box);
  const ask = routes['room:page'];

  assert.equal((await ask(A, { limit: 60 })).version, 3);
  open = B;   // switched between the page asking and the answer
  assert.deepEqual(plain(await ask(A, { before: 'c-1', limit: 100 })), STALE);
  open = null;
  assert.deepEqual(plain(await ask(A)), STALE);
  assert.deepEqual(read, [[A, { limit: 60 }]]);
  assert.deepEqual(logged, [], 'nothing for the diagnostics');

  open = B;
  for (const folder of ['/etc', '/projects/a/..', '/projects', '', null, undefined, 0, [A], { folder: A }]) await assert.rejects(ask(folder), /请先打开这个项目/);
  assert.deepEqual(read.length, 1);
  assert.equal(logged.length, 9);
});

// The page's own lines around api.roomPage
function page(roomPage) {
  const row = (n, text = '旧') => ({ id: 'c-' + n, text, at: n, seq: n });
  const w = { row, took: [], draws: 0 };
  const box = w.box = vm.createContext({ state: { project: { folder: A } }, api: { roomPage, listFloors: async () => ({ floors: [] }) },
    projectHubView: { projectHub: { folder: A, room: { entries: [row(5)], before: 'c-5', hasMore: true, version: 0 } } },
    ui: { chatScroll: { scrollHeight: 0, scrollTop: 0 } }, window: { RoomRecords }, renderProjectHub: () => { w.draws++; },
    takeFloors: (...args) => w.took.push(args), loadBackstage() {} });
  w.fns = vm.runInContext('(() => {' + lines('renderer/app.js', '  var roomRefreshSeq = 0;', '  // the floors, and the conversation read with them')
    + lines('renderer/app.js', '  var roomHistory;', '  function roomRecords()') + lines('renderer/app.js', '  function roomRecords()', '  function roomFloorEntries()')
    + '\nreturn { loadFloors, refreshRoomHistory, loadOlderRoom, history: roomHistoryFor }; })()', box);
  return w;
}

test('opening the floors: a stale page never takes the place of the conversation', async () => {
  let answer = STALE;
  const w = page(async () => answer);
  await w.fns.loadFloors();
  assert.equal(w.took.at(-1)[2], null);
  answer = { entries: [], before: null, hasMore: false, version: 1 };   // really empty is still taken
  await w.fns.loadFloors();
  assert.equal(w.took.at(-1)[2], answer);
});

test('loading older messages: a stale page is dropped without a word, and the button works again', async () => {
  let answer = STALE;
  const w = page(async () => answer), h = w.fns.history();
  await w.fns.loadOlderRoom();
  assert.deepEqual([h.loaded, h.busy, h.error, h.entries.length], [false, false, '', 0]);
  answer = { entries: [w.row(1)], before: null, hasMore: false };
  await w.fns.loadOlderRoom();
  assert.deepEqual([h.loaded, h.hasMore, plain(h.entries).map(m => m.id)], [true, false, ['c-1', 'c-5']]);
});

test('refreshing older messages: a stale page is no refresh and no error; a real one is', async () => {
  for (const [answer, version, text] of [[STALE, 0, '旧'], [{ entries: [{ id: 'c-1', text: '新', at: 1, seq: 1 }] }, 7, '新']]) {
    const done = Promise.withResolvers();
    const w = page(async () => answer), h = w.fns.history();
    Object.assign(h, { loaded: true, entries: [w.row(1)] });
    w.box.projectHubView.projectHub.room.version = 7;
    w.box.renderProjectHub = () => done.resolve();
    w.fns.refreshRoomHistory(h);
    await done.promise;
    assert.deepEqual([h.version, h.error, h.refreshing, h.entries[0].text], [version, '', false, text]);
  }
});

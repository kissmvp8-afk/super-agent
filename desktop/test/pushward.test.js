'use strict';
// 手机灵动岛（2026-12-22，PushWard）：一件活分哪几段、哪些变化才推、推什么、免费档的 5 条和每月 250 次怎么守、推不出去不影响干活。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { phaseOf } = require('../src/live-phase');
const pushward = require('../src/pushward');
const { buildingBrief } = require('../src/neighborhood');
const { Settings } = require('../src/settings');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'pushward-'));

test('each kind of floor is cut into a few big stages, never a moving number', () => {
  const b = stage => phaseOf({ template: 'build', view: { stage } });
  assert.deepEqual([b('planning').step, b('outline').step, b('approved').step, b('working').step, b('finished').step, b('merge').step, b('applied').step], [1, 1, 1, 2, 3, 3, 4]);
  assert.deepEqual(b('working').labels, ['规划', '开发', '验收', '完成']);
  assert.equal(b('working').label, '在写代码', 'no module count in it, so a new module is not a new push');
  assert.equal(phaseOf({ template: 'build', view: {} }), null);
  const r = research => phaseOf({ template: 'research', research });
  assert.equal(r({ rounds: [] }).step, 1);
  assert.deepEqual([r({ rounds: [{ n: 0 }] }).label, r({ rounds: [{ n: 0 }, { n: 3 }] }).label], ['在跑基线', '在做第 3 轮实验']);
  assert.equal(r({ status: 'done', rounds: [{ n: 1 }] }).step, 3);
  assert.equal(r({ status: 'stopped', rounds: [{ n: 1 }] }).stopped, true);
  assert.equal(r(null), null);
  const w = document => phaseOf({ template: 'writing', document });
  assert.deepEqual([w({}).step, w({ paper: { sections: [{}] } }).step, w({ step: 'review', paper: { sections: [{}] } }).step, w({ status: 'done' }).step], [1, 2, 3, 4]);
  assert.equal(phaseOf({ template: 'survey', document: { status: 'done' } }).label, '已交付');
});

test('the brief carries each task\'s stage, for every kind of floor', () => {
  const brief = buildingBrief({
    floors: [{ id: 'f1', level: 1, name: '开发层', template: 'build', requests: ['a'] }, { id: 'f2', level: 2, name: '研究层', template: 'research', requests: ['b'] },
      { id: 'f3', level: 3, name: '写作层', template: 'writing', requests: ['c'] }],
    views: [{ id: 'a', text: '做个网页', stage: 'working', words: '做了 1 / 3 个模块', done: 1, total: 3 }, { id: 'b', text: '训练', stage: 'planning' }, { id: 'c', text: '写论文', stage: 'planning' }],
    research: () => ({ rounds: [{ n: 2, step: 'run' }] }), document: () => ({ status: 'running', step: 'review', paper: { index: 0, sections: [{ title: '引言', body: 'x' }] } }), running: () => true,
  });
  assert.deepEqual(brief.floors.map(f => f.rooms[0].phase.step), [2, 2, 3]);
});

test('what the island shows: the stage, then 等你 in orange with the brief\'s own words, done in green', () => {
  const phase = { step: 2, total: 4, labels: ['规划', '开发', '验收', '完成'], label: '在写代码' };
  const run = pushward.liveOf({ text: '做个网页', phase, running: true });
  assert.deepEqual([run.tone, run.state, run.step, run.total], ['run', '在写代码', 2, 4]);
  const wait = pushward.liveOf({ text: '做个网页', phase, need: { words: '有模块等你验收' } });
  assert.deepEqual([wait.tone, wait.state], ['wait', '有模块等你验收']);
  const done = pushward.liveOf({ phase: { ...phase, step: 4, label: '已交付' } });
  assert.deepEqual([done.tone, done.done], ['done', true]);
  assert.equal(pushward.liveOf({ phase: null }), null);
  const c = pushward.contentOf('我的网站', { text: '做个网页，要能在手机上看，还要有登录和后台管理的功能' }, run);
  assert.equal(c.template, 'steps');
  assert.deepEqual([c.current_step, c.total_steps, c.step_labels, c.accent_color, c.progress], [2, 4, ['规划', '开发', '验收', '完成'], 'indigo', 0.375]);
  assert.ok(c.subtitle.startsWith('我的网站 · 做个网页') && Array.from(c.subtitle).length <= 44, c.subtitle);
  assert.equal(pushward.contentOf('p', { text: 't' }, done).progress, 1);
  assert.equal(pushward.contentOf('p', { text: 't' }, wait).accent_color, 'orange');
  assert.match(pushward.slugOf('/a', 'r1'), /^sa-[0-9a-f]{20}$/);
  assert.notEqual(pushward.slugOf('/a', 'r1'), pushward.slugOf('/b', 'r1'));
});

// A fake PushWard: records every call, answers as the docs say
function fakeApi({ status = 200, body = {}, fail = false } = {}) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, method: init.method, headers: init.headers, body: init.body ? JSON.parse(init.body) : null });
    if (fail) throw new Error('network down');
    const st = typeof status === 'function' ? status(url, init) : status;
    return { ok: st >= 200 && st < 300, status: st, headers: { get: () => null }, json: async () => (typeof body === 'function' ? body(url, init) : body) };
  };
  return { calls, fetch };
}
function fakeSecrets(key = 'hlk_test_key_123') {
  const store = new Map(key ? [['pushward', key]] : []);
  return { available: () => true, has: id => store.has(id), get: id => store.get(id) ?? null, set: (id, k) => store.set(id, k.trim()), remove: id => store.delete(id) };
}
function rig({ projects, api = fakeApi(), on = true, key } = {}) {
  const dir = tmp();
  const settings = new Settings(path.join(dir, 'settings.json'));
  if (on) settings.setPushward(true);
  let clock = Date.parse('2026-12-22T10:00:00Z');
  const timers = [];
  const pw = pushward.create({ settings, secrets: fakeSecrets(key), file: path.join(dir, 'pushward.json'), projects: async () => projects(),
    fetch: api.fetch, now: () => clock, setTimer: (fn, ms) => { timers.push({ fn, ms }); return { unref() {} }; } });
  return { pw, api, settings, dir, timers, tick: ms => { clock += ms; } };
}
const project = (rooms, extra = {}) => ({ folder: '/p', name: '我的网站', brief: { floors: [{ id: 'f', template: 'build', rooms }] }, ...extra });
const room = (step, extra = {}) => ({ id: 'r1', text: '做个网页', running: true, phase: { step, total: 4, labels: ['规划', '开发', '验收', '完成'], label: ['', '在规划', '在写代码', '等你验收', '已交付'][step] }, ...extra });

// one check sees a new look, a check SETTLE_MS later sends it
async function settle(r) { await r.pw.check(); r.tick(pushward.SETTLE_MS + 1); await r.pw.check(); }

test('a stage change is pushed once, after it held still; the same look is never pushed again', async () => {
  let rooms = [room(1)];
  const r = rig({ projects: () => [project(rooms)] });
  await r.pw.check();
  assert.equal(r.api.calls.length, 0, 'a new look waits a moment, so a flicker is not pushed');
  r.tick(pushward.SETTLE_MS + 1); await r.pw.check();
  assert.deepEqual(r.api.calls.map(c => c.method + ' ' + c.url), ['POST https://api.pushward.app/activities', 'PATCH https://api.pushward.app/activities/' + pushward.slugOf('/p', 'r1')]);
  assert.equal(r.api.calls[0].headers.Authorization, 'Bearer hlk_test_key_123');
  assert.equal(r.api.calls[0].body.name, '做个网页');
  assert.equal(r.api.calls[1].headers['Content-Type'], 'application/merge-patch+json');
  assert.equal(r.api.calls[1].body.state, 'ongoing');
  assert.equal(r.api.calls[1].body.content.current_step, 1);
  await settle(r); await settle(r);
  assert.equal(r.api.calls.length, 2, 'nothing changed: nothing sent');
  rooms = [room(2)];
  await settle(r);
  assert.equal(r.api.calls.length, 3, 'already open: only a PATCH');
  assert.equal(r.api.calls[2].body.content.state, '在写代码');
  rooms = [room(2, { need: { words: '有模块等你验收' } })];
  await settle(r);
  assert.equal(r.api.calls[3].body.content.accent_color, 'orange');
  rooms = [room(4, { running: false })];
  await settle(r);
  assert.deepEqual([r.api.calls[4].body.state, r.api.calls[4].body.content.progress], ['ended', 1]);
  await settle(r);
  assert.equal(r.api.calls.length, 5, 'ended and forgotten: a done task is never opened again');
  assert.equal(r.pw.status().used, 4, 'only the PATCHes count against the month');
});

test('a back-and-forth inside the settle time is never pushed', async () => {
  let need = null;
  const r = rig({ projects: () => [project([room(2, need ? { need } : {})])] });
  await settle(r);
  assert.equal(r.api.calls.length, 2);
  need = { words: '等你看一下' }; await r.pw.check();
  need = null; r.tick(pushward.SETTLE_MS + 1); await r.pw.check();
  assert.equal(r.api.calls.length, 2);
});

test('only working or waiting tasks are opened, at most 5 at once (the free plan)', async () => {
  const rooms = Array.from({ length: 7 }, (_, i) => room(2, { id: 'r' + i }));
  rooms.push(room(2, { id: 'idle', running: false }), room(4, { id: 'finished' }));
  const r = rig({ projects: () => [project(rooms)] });
  await settle(r);
  assert.equal(r.api.calls.filter(c => c.method === 'POST').length, pushward.MAX_LIVE);
  assert.equal(r.pw.status().live, 5);
});

test('off, without a key, or for an archived or unreadable project: nothing is sent', async () => {
  for (const opts of [{ on: false }, { key: null }]) {
    const r = rig({ projects: () => [project([room(2)])], ...opts });
    await settle(r);
    assert.equal(r.api.calls.length, 0);
  }
  const r = rig({ projects: () => [project([room(2)], { archived: true }), { folder: '/q', brief: { unavailable: true, floors: [] } }] });
  await settle(r);
  assert.equal(r.api.calls.length, 0);
  assert.throws(() => new Settings(path.join(tmp(), 's.json')).pushward === true ? null : (() => { throw new Error('off'); })(), /off/, 'off by default');
});

test('a task that is gone is ended; a project that could not be read this time is left as it was', async () => {
  let list = [project([room(2)])];
  const r = rig({ projects: () => list });
  await settle(r);
  list = [{ folder: '/p', name: '我的网站', brief: { unavailable: true, floors: [] } }];
  await settle(r);
  assert.equal(r.api.calls.length, 2);
  list = [project([])];
  await r.pw.check();
  assert.equal(r.api.calls.at(-1).body.state, 'ended');
  assert.equal(r.pw.status().live, 0);
});

test('the month is guarded: near the limit new pushes stop, a 429 pauses until the reset, a bad key stops it', async () => {
  let step = 1;
  const api = fakeApi({ status: () => 429, body: { code: 'quota.exceeded', reset_at: '2027-01-01T00:00:00Z' } });
  const r = rig({ projects: () => [project([room(step)])], api });
  await settle(r);
  const st = r.pw.status();
  assert.match(st.lastError.text, /免费次数用完了/);
  assert.equal(st.pausedUntil, Date.parse('2027-01-01T00:00:00Z'));
  const before = api.calls.length;
  step = 2; await settle(r);
  assert.equal(api.calls.length, before, 'paused: not even tried');

  const bad = rig({ projects: () => [project([room(1)])], api: fakeApi({ status: 401 }) });
  await settle(bad);
  assert.equal(bad.pw.status().badKey, true);
  const n = bad.api.calls.length;
  await settle(bad);
  assert.equal(bad.api.calls.length, n, 'a refused key is not tried again until it is changed');
  await bad.pw.setKey('hlk_new_key_456');
  assert.equal(bad.pw.status().badKey, false);

  const full = rig({ projects: () => [project([room(step)])] });
  const file = path.join(full.dir, 'pushward.json');
  fs.writeFileSync(file, JSON.stringify({ month: 202612, used: 245, limit: 250, tracked: {} }));
  let t = Date.parse('2026-12-22T10:00:00Z');
  const fresh = pushward.create({ settings: full.settings, secrets: fakeSecrets(), file, projects: async () => [project([room(2)])], fetch: full.api.fetch,
    now: () => t, setTimer: () => ({ unref() {} }) });
  await fresh.check(); t += pushward.SETTLE_MS + 1; await fresh.check();
  assert.equal(full.api.calls.length, 0, 'a few left are kept for endings');
  assert.match(fresh.status().lastError.text, /快用完/);
});

test('PushWard out of reach never breaks anything: the error is kept and it is tried again later', async () => {
  const api = fakeApi({ fail: true });
  const r = rig({ projects: () => [project([room(2)])], api });
  await settle(r);
  assert.match(r.pw.status().lastError.text, /连不上/);
  assert.ok(r.pw.status().pausedUntil > 0);
  const n = api.calls.length;
  await r.pw.check();
  assert.equal(api.calls.length, n, 'waits before trying again');
  r.tick(6 * 60 * 1000);
  await settle(r);
  assert.ok(api.calls.length > n);
  const broken = rig({ projects: () => { throw new Error('no backend'); } });
  await broken.pw.check();
});

test('settings: the test reads the account without using an update, turning off ends what is lit, the key goes to the keychain only', async () => {
  const api = fakeApi({ body: url => (url.endsWith('/auth/me') ? { live_activity_updates_used: 12, live_activity_updates_limit: 250, quota_resets_at: '2027-01-01T00:00:00Z' } : {}) });
  const r = rig({ projects: () => [project([room(2)])], api, on: false });
  const st = await r.pw.test();
  assert.deepEqual([st.used, st.limit, st.resetsAt], [12, 250, '2027-01-01T00:00:00Z']);
  assert.equal(api.calls[0].method, 'GET');
  await r.pw.setOn(true);
  await settle(r);
  assert.equal(r.pw.status().live, 1);
  await r.pw.setOn(false);
  assert.equal(api.calls.at(-1).body.state, 'ended');
  assert.equal(r.pw.status().live, 0);
  assert.equal(r.settings.pushward, false);
  const saved = fs.readFileSync(path.join(r.dir, 'pushward.json'), 'utf8') + fs.readFileSync(path.join(r.dir, 'settings.json'), 'utf8');
  assert.ok(!saved.includes('hlk_'), 'the key is never written beside the settings');
  await r.pw.removeKey();
  assert.equal(r.pw.status().hasKey, false);
  await assert.rejects(r.pw.setOn(true), /Key/);
  const demo = rig({ projects: () => [], api: fakeApi() });
  await demo.pw.demo();
  assert.deepEqual(demo.api.calls.map(c => c.method), ['POST', 'PATCH']);
  await demo.timers.at(-1).fn();
  await new Promise(res => setImmediate(res));
  assert.equal(demo.api.calls.at(-1).body.state, 'ended');
});

test('the page has the switch and the key box, and the preload offers only these calls', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  for (const id of ['pushward-on', 'pushward-key', 'pushward-save', 'pushward-test', 'pushward-demo', 'pushward-remove']) assert.ok(html.includes('id="' + id + '"'), id);
  const preload = fs.readFileSync(path.join(__dirname, '../src/preload.js'), 'utf8');
  assert.ok(!/pushward[A-Za-z]*: [^\n]*getKey/.test(preload), 'no way to read the key back');
  for (const c of ['pushward:status', 'pushward:on', 'pushward:set-key', 'pushward:remove-key', 'pushward:test', 'pushward:demo']) assert.ok(preload.includes("'" + c + "'"), c);
});

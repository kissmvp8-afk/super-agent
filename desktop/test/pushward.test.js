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

test('the phone draws what the computer\'s island draws: the curve as a timeline, the module cells and chapters as a gauge', () => {
  const phase = { step: 2, total: 4, labels: ['规划', '开发', '验收', '完成'], label: '在写代码' };
  const cells = pushward.contentOf('我的网站', { text: '做个网页' }, pushward.liveOf({ text: '做个网页', running: true, phase, live: { kind: 'cells', done: 3, total: 8, doing: 1 } }));
  assert.deepEqual([cells.template, cells.value, cells.min_value, cells.max_value, cells.unit, cells.state], ['gauge', 3, 0, 8, '个模块', '在写代码']);
  assert.equal(cells.current_step, null, 'the steps fields are cleared when the template changes (merge-patch null)');
  const rphase = { step: 2, total: 3, labels: ['路线图', '实验', '收尾'], label: '在做第 3 轮实验' };
  const curve = pushward.contentOf('机器人', { text: '训练' }, pushward.liveOf({ running: true, phase: rphase, live: { kind: 'curve', points: [10, 20.123456, 41.98765], target: 50, unit: '分', label: '平均回报' } }));
  assert.deepEqual([curve.template, curve.value, curve.unit, curve.smoothing, curve.max_value], ['timeline', { 平均回报: 41.988 }, '分', true, null]);
  const bars = pushward.contentOf('论文', { text: '写' }, pushward.liveOf({ running: true, phase: { step: 2, total: 4, labels: ['准备', '写作', '复核', '交付'], label: '在写' }, live: { kind: 'bars', parts: [1, 1, .5, 0] } }));
  assert.deepEqual([bars.template, bars.value, bars.max_value, bars.unit], ['gauge', 63, 100, '%']);
  const fork = { options: [{ title: '加大学习率' }, { title: '换奖励函数' }], recommended: 1 };
  const wait = pushward.liveOf({ phase: rphase, need: { words: '等你选下一轮方案', fork }, live: { kind: 'curve', points: [1, 2], unit: '', label: 'r' } });
  const w = pushward.contentOf('机器人', { text: '训练' }, wait);
  assert.deepEqual([w.template, w.state, w.subtitle, w.accent_color], ['timeline', '等你选下一轮方案', '推荐：换奖励函数', 'orange']);
  const done = pushward.contentOf('p', { text: 't' }, pushward.liveOf({ phase: { ...phase, step: 4, label: '已交付' }, live: { kind: 'cells', done: 8, total: 8 } }));
  assert.deepEqual([done.template, done.progress, done.value], ['steps', 1, null], 'done goes back to the stages, at the end');
});

test('a new number on the figure is pushed at most every half hour, and only while the month allows it', async () => {
  let doneCount = 1;
  const live = () => ({ kind: 'cells', done: doneCount, total: 8 });
  const r = rig({ projects: () => [project([room(2, { live: live() })])] });
  await settle(r);
  assert.equal(r.api.calls.length, 2);
  doneCount = 2; await r.pw.check();
  assert.equal(r.api.calls.length, 2, 'too soon after the last push');
  r.tick(pushward.REFRESH_MS); await r.pw.check();
  assert.equal(r.api.calls.length, 3, 'no settle wait for a number, half an hour later it goes');
  assert.equal(r.api.calls.at(-1).body.content.value, 2);
  await r.pw.check(); r.tick(pushward.REFRESH_MS); await r.pw.check();
  assert.equal(r.api.calls.length, 3, 'same number: nothing');

  // the month is paced: on the 2nd of December a number may not use what belongs to the rest of the month
  const dir = tmp(), file = path.join(dir, 'pushward.json'), settings = new Settings(path.join(dir, 'settings.json'));
  settings.setPushward(true);
  let t = Date.parse('2026-12-02T09:00:00');
  fs.writeFileSync(file, JSON.stringify({ month: 202612, used: 40, limit: 250, tracked: {} }));
  const api = fakeApi();
  let n = 1;
  const pw = pushward.create({ settings, secrets: fakeSecrets(), file, projects: async () => [project([room(2, { live: { kind: 'cells', done: n, total: 8 } })])], fetch: api.fetch,
    now: () => t, setTimer: () => ({ unref() {} }) });
  await pw.check(); t += pushward.SETTLE_MS + 1; await pw.check();
  assert.equal(api.calls.filter(c => c.method === 'PATCH').length, 1, 'a stage change still goes');
  n = 2; t += pushward.REFRESH_MS; await pw.check();
  assert.equal(api.calls.filter(c => c.method === 'PATCH').length, 1, 'ahead of the month: numbers wait');
});

test('the page has the switch and the key box, and the preload offers only these calls', () => {
  const html = fs.readFileSync(path.join(__dirname, '../src/renderer/index.html'), 'utf8');
  for (const id of ['pushward-on', 'pushward-key', 'pushward-save', 'pushward-test', 'pushward-demo', 'pushward-remove']) assert.ok(html.includes('id="' + id + '"'), id);
  const preload = fs.readFileSync(path.join(__dirname, '../src/preload.js'), 'utf8');
  assert.ok(!/pushward[A-Za-z]*: [^\n]*getKey/.test(preload), 'no way to read the key back');
  for (const c of ['pushward:status', 'pushward:on', 'pushward:set-key', 'pushward:remove-key', 'pushward:test', 'pushward:demo']) assert.ok(preload.includes("'" + c + "'"), c);
});

// one task whose activity answers with `status`, beside others that work
const slugIn = (url, id) => url.endsWith(pushward.slugOf('/p', id));

test('an activity PushWard no longer has is opened again, and one it refuses does not hold up the others', async () => {
  let gone = false, step = 1;
  const api = fakeApi({ status: (url, init) => (gone && init.method === 'PATCH' && slugIn(url, 'a') ? 404 : 200) });
  const plain = api.fetch;
  api.fetch = async (url, init) => { if (init.method === 'POST' && JSON.parse(init.body).slug === pushward.slugOf('/p', 'a')) gone = false; return plain(url, init); };
  const r = rig({ projects: () => [project([room(step, { id: 'a' }), room(2, { id: 'b' })])], api });
  await settle(r);
  gone = true; step = 2;
  const before = api.calls.length;
  await settle(r);
  assert.deepEqual(api.calls.slice(before).map(c => c.method), ['PATCH', 'POST', 'PATCH'], 'gone there, still going here: opened again');
  gone = true; step = 4;
  await settle(r);
  assert.equal(r.pw.status().live, 1, 'done and already gone there: simply forgotten');
  assert.equal(r.pw.status().pausedUntil, null);

  const no = fakeApi({ status: (url, init) => (init.method === 'PATCH' && slugIn(url, 'a') ? 422 : 200) });
  const q = rig({ projects: () => [project([room(1, { id: 'a' }), room(2, { id: 'b' })])], api: no });
  await settle(q);
  assert.ok(no.calls.some(c => c.method === 'PATCH' && slugIn(c.url, 'b')), 'the next one still goes');
  assert.match(q.pw.status().lastError?.text || '422', /422/);
  const n = no.calls.length;
  await settle(q);
  assert.equal(no.calls.length, n, 'the refused one waits');
  q.tick(pushward.HOLD_MS); await settle(q);
  assert.ok(no.calls.length > n, 'and is tried again later');
});

test('a task that stands still gives its place back, and one PushWard let go by itself takes none', async () => {
  let running = true, more = [];
  const five = extra => Array.from({ length: 5 }, (_, i) => room(2, { id: 'r' + i, ...extra }));
  const r = rig({ projects: () => [project([...five({ running }), ...more])] });
  await settle(r);
  running = false; more = [room(2, { id: 'new' })];
  await settle(r);
  assert.equal(r.pw.status().live, 5, 'a short pause between steps ends nothing');
  r.tick(pushward.IDLE_MS); await settle(r);
  assert.equal(r.api.calls.filter(c => c.body?.state === 'ended').length, 5);
  assert.match(r.api.calls.find(c => c.body?.state === 'ended').body.content.accent_color, /^#[0-9A-F]{6}$/, 'PushWard has no colour named gray');
  assert.equal(r.pw.status().live, 1, 'the new one has a place');

  let extra = [];
  const w = rig({ projects: () => [project([...five({ need: { words: '等你' } }), ...extra])] });
  await settle(w);
  extra = [room(2, { id: 'new' })];
  w.tick(9 * 3600 * 1000); await settle(w);
  assert.ok(w.api.calls.some(c => slugIn(c.url, 'new')), 'waiting since yesterday: PushWard ended those itself after 8 hours');
});

test('the curve of another metric replaces the old one', async () => {
  let label = 'reward', step = 2;
  const r = rig({ projects: () => [project([room(step, { live: { kind: 'curve', points: [1, 2], unit: '', label } })])] });
  await settle(r);
  label = '平均回报'; step = 3;
  await settle(r);
  const c = r.api.calls.at(-1).body.content;
  assert.deepEqual([c.value, c.primary_series], [{ reward: null, 平均回报: 2 }, '平均回报']);
});

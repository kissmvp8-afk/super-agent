'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FloorStore } = require('../src/floors');
const { ResearchHorizon, identity, version, text } = require('../src/research-horizon');
const old = { title: 'Controlled braking', link: 'https://doi.org/10.1234/brake', year: 2025, abstract: 'Controlled initial conditions.' };
const newer = { title: 'Wet surface control', link: 'https://example.org/new', year: 2026, abstract: 'Wet surface measurements.' };
const plan = { queries: ['braking control'], counterQueries: [], indexes: ['openalex'] };
const response = rows => '<<<SIGNALS_JSON\n' + JSON.stringify(rows) + '\nSIGNALS_JSON>>>';
function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-horizon-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let now = 0, results = [old];
  const store = path.join(dir, 'floors.json'), floors = new FloorStore(store);
  const [id] = floors.add(dir, [{ template: 'survey' }]);
  const floor = floors.floor(dir, id), calls = { find: 0, decide: 0, deliver: [], changed: 0 };
  const service = new ResearchHorizon({ floors, now: () => now,
    find: async () => { calls.find++; return results; },
    decide: async (_folder, _request, prompt, _signal, check) => {
      calls.decide++; assert.match(prompt, /当前研究/);
      const value = response([{ n: 1, action: 'test', owner: 'lab', reason: '新反例影响地面假设', question: '核对低附着结果' }]);
      check(value); return value;
    },
    deliver: async (_folder, item) => { calls.deliver.push(item.id); return { id: 'ticket-' + item.id }; },
    changed: async () => { calls.changed++; },
  });
  service.track(dir, floor, 'survey', [plan], [old], { questions: ['湿地面影响'] });
  return { dir, store, floors, floor, service, calls, day: () => { now += 86400001; }, results: value => { results = value; } };
}

test('source monitoring does nothing before due, spends no AI on unchanged sources, and delivers one relevant change once', async t => {
  const f = setup(t);
  await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.equal(f.calls.find, 0);
  f.day(); await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.equal(f.calls.find, 1); assert.equal(f.calls.decide, 0);
  f.results([old, newer, { ...newer }]); f.day();
  await Promise.all([f.service.check(f.dir, f.floor, ['lab'], '当前正在比较地面'), f.service.check(f.dir, f.floor, ['lab'], '')]);
  assert.equal(f.calls.decide, 1); assert.equal(f.calls.deliver.length, 1);
  assert.equal(f.floor.horizon.signals.length, 1);
  assert.equal(f.floor.horizon.signals[0].owner, 'lab');
  assert.match(text(f.floor.horizon), /跟进单/);
  f.day(); await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.equal(f.calls.decide, 1);
});

test('citations alone are not a new signal, but an updated abstract or withdrawal is', t => {
  setup(t);
  assert.equal(version(old), version({ ...old, cites: 50000 }));
  assert.notEqual(version(old), version({ ...old, abstract: 'Correction: different conditions.' }));
  assert.notEqual(version(old), version({ ...old, retracted: true }));
  assert.equal(identity(old), identity({ ...old, link: 'doi:10.1234/brake' }));
});

test('budget or malformed decisions preserve the baseline and report the error; they cannot issue a ticket', async t => {
  const f = setup(t); f.results([newer]); f.day();
  f.service.decide = async () => { throw Error('月度预算需要确认'); };
  await assert.rejects(f.service.check(f.dir, f.floor, ['lab'], ''), /月度预算/);
  assert.equal(f.calls.deliver.length, 0); assert.equal(f.floor.horizon.status, 'waiting');
  assert.equal(f.floor.horizon.seen[identity(newer)], undefined);
  assert.match(text(f.floor.horizon), /月度预算/);
  f.day(); f.service.decide = async () => response([{ n: 1, action: 'test', owner: 'unknown', reason: '相关', question: '查什么' }]);
  await assert.rejects(f.service.check(f.dir, f.floor, ['lab'], ''), /现有的办公室/);
  assert.equal(f.calls.deliver.length, 0);
});

test('pending delivery survives restart without another model call and an identical ticket retains its stable identity', async t => {
  const f = setup(t); f.results([newer]); f.day();
  let key;
  f.service.deliver = async (_folder, item) => { key = item.id; throw Error('递单账本暂时不可写'); };
  await assert.rejects(f.service.check(f.dir, f.floor, ['lab'], ''), /账本/);
  const store = new FloorStore(f.store), floor = store.floor(f.dir, f.floor.id);
  assert.equal(floor.horizon.pending.signals[0].id, key);
  const resumed = new ResearchHorizon({ floors: store, now: () => 10 * 86400000,
    find: () => assert.fail('resume pending delivery first'), decide: () => assert.fail('must not spend again'),
    deliver: async (_folder, item) => { assert.equal(item.id, key); return { id: 'existing-ticket' }; }, changed: async () => {},
  });
  await resumed.check(f.dir, floor, ['lab'], '');
  assert.equal(floor.horizon.signals[0].ticket, 'existing-ticket');
  assert.equal(floor.horizon.pending, undefined);
});

test('no active owner means no scanning; finished owners are not awakened by a pending delivery', async t => {
  const f = setup(t); f.day();
  await f.service.check(f.dir, f.floor, [], '');
  assert.equal(f.calls.find, 0);
  f.floor.horizon.pending = { signals: [{ id: 'pending', owner: 'old-room', action: 'test', reason: '旧问题', title: '文献', link: newer.link }], seen: {} };
  await f.service.check(f.dir, f.floor, ['new-room'], '');
  assert.equal(f.calls.deliver.length, 0);
  assert.equal(f.floor.horizon.signals[0].action, 'watch');
  f.results([newer]); f.day(); f.service.deliver = async () => null;
  await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.equal(f.floor.horizon.signals.at(-1).action, 'watch', 'a room that finished during judgment does not get new work');
});

test('shutdown cancels background reading, and an empty question list ends future follow-up', async t => {
  const f = setup(t); f.day();
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  f.service.find = async (_watch, signal) => {
    started(); await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  };
  const result = f.service.check(f.dir, f.floor, ['lab'], '');
  await ready; f.service.stop();
  await assert.rejects(result, { name: 'AbortError' });
  assert.equal(f.calls.decide, 0); assert.equal(f.floor.horizon.status, 'stopped');
  f.floor.horizon.signals.push({ id: 'remember', title: '先前的线索', action: 'watch' });
  f.service.track(f.dir, f.floor, 'survey', [plan], [], { questions: [] });
  assert.equal(f.floor.horizon.status, 'done'); assert.equal(f.floor.horizon.signals[0].id, 'remember');
  f.service.find = () => assert.fail('closed tracking does not start again');
  f.day(); await f.service.check(f.dir, f.floor, ['lab'], '');
});

test('desktop maintenance keeps training shutdown independent, excludes archived/offline projects, and passes current office progress', async t => {
  const f = setup(t); let archived = false, offline = false;
  const { register } = require('../src/floor-actions');
  const b = register({ dataDir: f.dir, handle() {}, projectInfo: () => ({ folder: f.dir }), projectArchived: () => archived,
    backend: () => ({ request: async () => [] }), settings: { roles: { plan: 'claude' }, critics: [], notesVault: () => null },
    agents: () => [], critic: () => null, secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => offline },
    runAI: () => assert.fail('not expected here') });
  const survey = b.floors.floor(f.dir, f.floor.id);
  b.floors.assign(f.dir, survey.id, 'survey'); b.documents.create(f.dir, 'survey', 'survey', '刹车资料');
  const doc = b.documents.get('survey'); doc.field = { status: 'done' }; b.documents.save(doc);
  const [id] = b.floors.add(f.dir, [{ template: 'research' }]); b.floors.assign(f.dir, id, 'lab');
  b.floors.floor(f.dir, id).state = 'active';
  b.research.create('lab', f.dir, '比较湿地面制动'); const lab = b.research.get('lab'); lab.status = 'running'; b.research.save(lab);
  const slow = Promise.withResolvers(); let calls = 0, ticks = 0, received;
  b.horizon.check = async (_folder, _floor, owners, context) => { calls++; received = { owners, context }; await slow.promise; };
  b.platform.tick = async () => { ticks++; };
  await b.maintain();
  assert.equal(ticks, 1, 'slow literature work must not hold up machine power management');
  assert.deepEqual(received.owners, ['lab']); assert.match(received.context, /比较湿地面制动/);
  slow.resolve();
  archived = true; await b.maintain(); assert.equal(calls, 1);
  archived = false; offline = true; await b.maintain(); assert.equal(calls, 1);
});

test('unchanged checks pass updated=false, shutdown abort skips changed() and preserves nextAt, and background changed never pops external confirm', async t => {
  const f = setup(t);
  const events = [];
  f.service.changed = async (_folder, _floor, info) => { events.push(info); };
  f.day();
  await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.deepEqual(events, [{ updated: false }]);

  f.day();
  const dueAt = f.floor.horizon.nextAt;
  let started;
  const ready = new Promise(resolve => { started = resolve; });
  f.service.find = async (_watch, signal) => {
    started(); await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }));
  };
  const aborted = f.service.check(f.dir, f.floor, ['lab'], '');
  await ready; f.service.stop();
  await assert.rejects(aborted, { name: 'AbortError' });
  assert.equal(events.length, 1, 'abort must not invoke changed() during shutdown');
  assert.equal(f.floor.horizon.nextAt, dueAt, 'abort must not delay the next check by 24h');

  const outsideVault = fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-vault-'));
  t.after(() => fs.rmSync(outsideVault, { recursive: true, force: true }));
  let prompted = 0;
  const { register } = require('../src/floor-actions');
  const b = register({ dataDir: f.dir, handle() {}, projectInfo: () => ({ folder: f.dir }),
    backend: () => ({ request: async () => [] }), settings: { roles: { plan: 'claude' }, critics: [], notesVault: () => outsideVault },
    confirmExternal: async () => { prompted++; return true; },
    agents: () => [], critic: () => null, secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    runAI: () => assert.fail('not expected here') });
  await b.horizon.changed(f.dir, f.floor, { updated: true });
  assert.equal(prompted, 0, 'background horizon sync must never pop an external-write modal dialog');
});

// 2026-12-22：默认问题、引用追踪、每周更新检索词、被抢先提醒
test('a survey with no follow-up questions still watches, using the contribution or goal', t => {
  const f = setup(t);
  f.service.track(f.dir, f.floor, 'survey', [plan], [old], { questions: [] }, { fallback: '湿地面制动对照' });
  assert.deepEqual(f.floor.horizon.questions, ['有没有新工作已经做了、或者推翻了：湿地面制动对照']);
  assert.deepEqual(f.floor.horizon.anchors, [{ title: 'Controlled braking', doi: '10.1234/brake' }]);
  f.service.track(f.dir, f.floor, 'survey', [plan], [old], { questions: [] });
  assert.equal(f.floor.horizon.status, 'done');
});

test('papers citing the key works are found after the last check, ids resolved once', async () => {
  const { citingPapers, anchorsFrom } = require('../src/research-horizon');
  const anchors = anchorsFrom([old, { title: 'no doi', link: 'https://example.org/x' }], { novelty: { refs: [{ title: 'Nearest', link: 'https://doi.org/10.1234/near' }] } });
  assert.deepEqual(anchors.map(a => a.doi), ['10.1234/near', '10.1234/brake']);
  const urls = [];
  const fetcher = async url => {
    urls.push(url);
    if (url.includes('/works/doi:')) return { ok: true, json: async () => ({ id: 'https://openalex.org/W' + (url.includes('near') ? '1' : '2') }) };
    return { ok: true, json: async () => ({ results: [{ id: 'https://openalex.org/W9', doi: 'https://doi.org/10.5555/new', title: 'Follow-up', publication_year: 2026,
      abstract_inverted_index: { Wet: [0], braking: [1] } }] }) };
  };
  const since = Date.parse('2026-12-10T00:00:00Z');
  const found = await citingPapers(anchors, fetcher, since);
  assert.equal(found.length, 2);
  assert.deepEqual(found[0], { title: 'Follow-up', link: 'https://doi.org/10.5555/new', doi: '10.5555/new', year: 2026, abstract: 'Wet braking', retracted: false, cites: 'Nearest' });
  assert.match(urls[1], /filter=cites:W1,from_publication_date:2026-12-09/);
  await citingPapers(anchors, fetcher, since);
  assert.equal(urls.filter(u => u.includes('/works/doi:')).length, 2, 'the OpenAlex id is looked up once per anchor');
});

test('queries are refreshed weekly from the lead; private words are refused and a failure keeps the old queries', async t => {
  const f = setup(t);
  const { refreshedQueries } = require('../src/research-horizon');
  assert.throws(() => refreshedQueries('nothing', []), /没有交回/);
  assert.deepEqual(refreshedQueries('<<<QUERIES_JSON\n["wet braking", "/home/me/notes", "a@b.com x", "wet braking"]\nQUERIES_JSON>>>', ['old one']), ['wet braking', 'old one']);
  let asked = 0;
  f.service.refresh = async () => { asked++; return asked === 1 ? '<<<QUERIES_JSON\n["slippery floor braking", "legged robot wet stop"]\nQUERIES_JSON>>>' : 'broken'; };
  for (let i = 0; i < 6; i++) { f.day(); await f.service.check(f.dir, f.floor, ['lab'], ''); }
  assert.equal(asked, 0, 'no refresh within the first week');
  f.day(); f.day(); await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.equal(asked, 1);
  assert.deepEqual(f.floor.horizon.queries, ['slippery floor braking', 'legged robot wet stop']);
  assert.deepEqual(f.floor.horizon.previousQueries, ['braking control']);
  for (let i = 0; i < 8; i++) f.day();
  await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.equal(asked, 2);
  assert.deepEqual(f.floor.horizon.queries, ['slippery floor braking', 'legged robot wet stop'], 'a broken refresh keeps the queries');
});

test('a scooping paper notifies once and asks the research room to review its direction after the round', async t => {
  const f = setup(t);
  f.service.track(f.dir, f.floor, 'survey', [plan], [old], { questions: ['湿地面影响'] }, { value: { contribution: '湿地面制动对照' } });
  const flagged = [];
  f.service.scooped = async (_folder, item) => { flagged.push(item.title); };
  f.service.decide = async (_folder, _request, prompt, _signal, check) => {
    assert.match(prompt, /拟新增的贡献：湿地面制动对照[\s\S]*scooped/);
    const value = response([{ n: 1, action: 'scooped', owner: 'lab', reason: '已做了同样的对照', question: '核对是否同一设置' }]);
    check(value); return value;
  };
  f.results([old, newer]); f.day();
  await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.deepEqual(flagged, ['Wet surface control']);
  assert.equal(f.calls.deliver.length, 1);
  assert.match(text(f.floor.horizon), /可能被抢先/);
  f.day(); await f.service.check(f.dir, f.floor, ['lab'], '');
  assert.equal(flagged.length, 1);

  const cycles = require('../src/research-cycles');
  const round = n => ({ n, step: 'decided', run: { ok: true }, data: { metrics: { r: 1 } } });
  const state = { rounds: [round(1)], roadmap: { thresholds: [{ key: 'r', op: '>=', target: 100 }] }, scoop: { id: 's1', title: 'Wet surface control', reason: '已做了同样的对照', round: 1 } };
  assert.equal(cycles.signal(state).rule, 'scooped');
  assert.match(cycles.signal(state).words, /可能抢先的工作「Wet surface control」/);
  state.scoop.handled = 1;
  assert.notEqual(cycles.signal(state)?.rule, 'scooped');
});

test('a research room records a scoop once and logs it', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'horizon-scoop-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const { Research } = require('../src/research');
  const events = [];
  const research = new Research({ dir, runAI: async () => '', who: () => ({}), workspaceFor: () => null, machines: {}, machineStore: { get: () => null },
    onEvent: kind => events.push(kind) });
  research.create('lab', dir, '湿地面制动');
  assert.equal(research.flagScoop('lab', { id: 'x1', title: 'Wet surface control', link: 'https://example.org/new', reason: '已做了同样的对照' }), true);
  assert.equal(research.flagScoop('lab', { id: 'x1', title: 'again' }), false);
  const state = research.get('lab');
  assert.equal(state.scoop.title, 'Wet surface control');
  assert.equal(state.scoop.round, 0);
  assert.ok(events.includes('research:changed'));
  assert.equal(research.flagScoop('missing', { id: 'y' }), false);
});

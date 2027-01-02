'use strict';
// 调研、实验、写作层交付时留一行运行轨迹（flow-stats.js recordFloorTrace，接在 floor-actions.js 的三个完成时机）。
// 楼层、文稿、实验、用量和落盘都是真的，只有 AI 的回答事先写好。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { register } = require('../src/floor-actions');
const flowStats = require('../src/flow-stats');
const { Usage } = require('../src/usage');
const { equivalentCost, CNY_PER_USD } = require('../src/costs');
const { parseJsonl, validateTrace } = require('../src/core/run-trace');
const { takeSnapshot, renderReport, projectId } = require('../scripts/watch-handoffs');

const SECRET = '请写一份关于刹车的机密稿';

function setup(t, { stats = null } = {}) {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-traces-')), folder = path.join(data, 'alice 的秘密项目');
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  fs.mkdirSync(folder);
  const w = { data, folder, notices: [] };
  w.open = () => {   // the app opened once (again): the numbers so far are read back from disk
    w.usage = new Usage(path.join(data, 'usage.json'));
    w.stats = stats || flowStats.create({ file: path.join(data, 'flow-stats.json') });
    w.app = register({
      dataDir: data, projectInfo: () => ({ folder }), handle() {}, backend: () => ({ request: async () => [] }),
      settings: { roles: {}, projects: [folder], notesVault: () => null }, send() {}, notify: (_, title) => w.notices.push(title), agents: () => [],
      runAI: () => assert.fail('everything is written already'), flowStats: w.stats, usageNow: () => w.usage,
    });
  };
  w.open();
  w.add = (template, request) => {
    const [id] = w.app.floors.add(folder, [{ template, goal: '比较刹车方案' }]);
    w.app.floors.assign(folder, id, request);
    return id;
  };
  w.used = (request, { provider = 'claude', model = 'sonnet', mode = 'text', ok = true, tokens = { input: 1000, output: 50 } } = {}) =>
    w.usage.record(provider, model, mode, 2000, ok, null, { request, tokens, effort: { requested: 'high', sent: 'high', how: 'flag' } });
  // a document whose reviewed draft only has to be published
  w.document = (template, request, more = {}) => {
    const draft = template === 'survey'
      ? { title: '比较', options: [{ title: '甲', tradeoff: SECRET }, { title: '乙', tradeoff: '慢' }], chosen: '甲', discarded: [{ title: '乙', tradeoff: '慢' }], reason: SECRET, sources: ['https://a.example/1'], checks: [{ option: '甲' }] }
      : { title: '成稿', chapters: [SECRET], sources: ['https://a.example/1'] };
    w.app.documents.create(folder, request, template, SECRET);
    w.app.documents.save({ ...w.app.documents.get(request), step: 'publish', draft, field: { status: 'done' }, deep: { status: 'none' }, author: 'claude', authorModel: 'sonnet', ...more });
  };
  w.research = request => {
    const s = w.app.research.create(request, folder, SECRET);
    Object.assign(s, { status: 'done', doneAt: Date.now(), publicationPending: true, ask: null,
      handoff: { template: 'research', goal: SECRET, thresholds: [], best: null, deadEnds: [], rounds: 1 } });
    w.app.research.save(s);
  };
  w.text = () => { try { return fs.readdirSync(path.join(data, 'traces')).sort().map(f => fs.readFileSync(path.join(data, 'traces', f), 'utf8')).join(''); } catch { return ''; } };
  w.rows = () => parseJsonl(w.text());
  return w;
}

for (const template of ['survey', 'writing']) test('a delivered ' + template + ' leaves one valid, private row, and saving it again leaves no second', async t => {
  const w = setup(t);
  w.add(template, 'doc1');
  w.used('doc1');
  w.used('doc1', { provider: 'codex', model: 'gpt-x', ok: false, tokens: null });
  w.document(template, 'doc1');
  assert.equal(w.text(), '', 'nothing before it is delivered');
  await w.app.documents.start('doc1');
  const doc = w.app.documents.get('doc1');
  assert.equal(doc.status, 'done', doc.error);

  assert.match(w.text(), /^[^\n]+\n$/);
  assert.match(fs.readdirSync(path.join(w.data, 'traces'))[0], /^\d{4}-\d{2}-\d{2}\.jsonl$/);
  const [row] = w.rows();
  assert.equal(validateTrace(row), true);
  assert.doesNotMatch(w.text(), /机密|秘密|alice|刹车|example/);
  assert.deepEqual([row.version, row.taskId, row.projectKey, row.arm, row.route], [1, 'doc1', projectId(w.folder), 'baseline', template]);
  assert.deepEqual(row.model, { provider: 'claude', model: 'sonnet', effort: 'high', band: null });
  assert.deepEqual([row.flow.runs, row.flow.failed, row.flow.tokens, row.flow.tokenRuns, row.flow.unknownRuns], [2, 1, 1050, 1, 1]);
  assert.ok(row.timing.activeMs >= 2000 && row.timing.totalMs >= row.timing.activeMs);
  assert.equal(row.cost.equivalentUsd, null, 'one of the runs has no known price');
  assert.deepEqual([row.quality.firstPass, row.quality.tweaks, row.quality.humanInterrupts], [null, null, null], 'not observed is not zero');

  w.app.documents.save(doc);
  w.open();
  w.app.documents.save(w.app.documents.get('doc1'));
  await w.app.documents.start('doc1');
  assert.equal(w.rows().length, 1);
});

test('a paper with chapters is recorded when it is finally handed over, not while it waits for the person', async t => {
  const fixture = require('./paper-export-fixture'), w = setup(t), docs = w.app.documents;
  const s = fixture.manuscript(w.folder, false), { evidence } = s.paper.sections[0].sourceChecks[0];
  Object.assign(s, { status: 'idle', step: 'draft', createdAt: Date.now() });
  Object.assign(s.paper, { format: 'markdown', index: 2, chapters: ['摘要', '实验'] });
  w.app.floors.assign(w.folder, w.add('writing', 'another'), s.request);
  docs.paperEvidence = async () => s.paper.evidence;
  docs.who = () => ({ maker: 'writer', checker: 'critic' });
  docs.runAI = async () => ({ output: '<<<CHAPTER_JSON\n' + JSON.stringify({ pass: true, note: '逐句看过', sourceChecks: [{ id: 'S1', supported: true, evidence }], expertChecks: [] }) + '\nCHAPTER_JSON>>>' });
  w.used(s.request);
  docs.save(s);
  await docs.start(s.request);
  const waiting = docs.get(s.request);
  assert.match(waiting.error, /逐项核对/);
  assert.equal(w.text(), '');
  await fixture.approve(waiting);
  docs.save(waiting);
  await docs.start(s.request);
  assert.equal(docs.get(s.request).status, 'done', docs.get(s.request).error);
  docs.save(docs.get(s.request));
  assert.deepEqual(w.rows().map(r => [r.taskId, r.route, r.flow.runs]), [[s.request, 'writing', 1]]);
});

test('a finished experiment leaves one row; a delivery cut off by closing the app is recorded when it goes through, and only once', async t => {
  const w = setup(t);
  w.add('research', 'lab1');
  w.used('lab1', { mode: 'plan' });
  w.used('lab1-r1c2', { mode: 'write' });   // a branch of the same experiment
  w.research('lab1');
  w.open();   // closed before the handoff went up
  assert.equal(w.text(), '');
  await w.app.research.end('lab1');
  assert.equal(w.app.research.get('lab1').publicationPending, undefined);
  const [row] = w.rows();
  assert.equal(validateTrace(row), true);
  assert.deepEqual([row.taskId, row.route, row.flow.runs, row.flow.tokens], ['lab1', 'research', 2, 2100]);
  assert.deepEqual(row.model, { provider: 'claude', model: 'sonnet', effort: 'high', band: null });
  const cost = w.usage.runs.reduce((n, r) => n + equivalentCost(r), 0) / CNY_PER_USD;
  assert.ok(Math.abs(row.cost.equivalentUsd - cost) < 1e-12);
  assert.doesNotMatch(w.text(), /机密|秘密|alice|刹车/);

  await w.app.research.end('lab1');
  w.open();
  await w.app.research.end('lab1');
  await w.app.research.start('lab1');
  w.app.research.save(w.app.research.get('lab1'));
  assert.equal(w.rows().length, 1);

  // what the monitor reads
  const snap = takeSnapshot(w.data);
  assert.deepEqual([snap.traces.length, snap.traces[0].rows.length, snap.traces[0].bad], [1, 1, 0]);
  assert.match(renderReport(snap, []), /运行记录（traces）：1 个文件，1 条/);
});

test('a step that is done on the way, a stop and a floor no AI ran for leave nothing', async t => {
  const w = setup(t);
  w.add('survey', 'doc1');
  w.used('doc1');
  w.document('survey', 'doc1', { status: 'waiting' });
  w.app.documents.save({ ...w.app.documents.get('doc1'), field: { status: 'done', method: {} } });
  w.add('writing', 'doc2');
  w.document('writing', 'doc2');
  await w.app.documents.start('doc2');
  assert.equal(w.app.documents.get('doc2').status, 'done');
  assert.equal(w.text(), '');
});

test('a folder that cannot be written and a recorder that throws do not stop the delivery', async t => {
  const broken = { recordFloorTrace() { throw new Error('boom'); } };
  for (const stats of [null, broken]) {
    const w = setup(t, { stats });
    if (!stats) fs.writeFileSync(path.join(w.data, 'traces'), 'a file is in the way');
    w.add('survey', 'doc1');
    w.add('research', 'lab1');
    for (const id of ['doc1', 'lab1']) w.used(id);
    w.document('survey', 'doc1');
    await w.app.documents.start('doc1');
    const doc = w.app.documents.get('doc1');
    assert.deepEqual([doc.status, doc.error], ['done', null]);
    w.research('lab1');
    await w.app.research.end('lab1');
    assert.equal(w.app.research.get('lab1').publicationPending, undefined);
    assert.ok(w.notices.includes('研究层做完了'));
  }
});

test('recordFloorTrace: once per finish, never a made-up zero, never a throw', t => {
  const data = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-traces-')), NOW = Date.UTC(2027, 0, 2, 0, 30);
  t.after(() => fs.rmSync(data, { recursive: true, force: true }));
  const clock = { at: NOW - 60000 }, usage = new Usage(path.join(data, 'usage.json'), { now: () => clock.at });
  const stats = flowStats.create({ file: path.join(data, 'flow-stats.json'), now: () => NOW });
  usage.record('claude', 'sonnet', 'text', 30000, true, null, { request: 'q1' });
  usage.record('codex', null, 'text', 30000, true, null, { request: 'q1' });
  clock.at = NOW + 5000;
  usage.record('claude', 'sonnet', 'text', 1000, true, null, { request: 'q1' });   // after it was delivered
  const one = { folder: '/Users/alice/秘密', request: 'q1', floor: 'survey', startedAt: NOW - 70000, finishedAt: NOW, outcome: 'done', usage };
  assert.equal(stats.recordFloorTrace(one), true);
  assert.equal(stats.recordFloorTrace({ ...one }), false);
  assert.equal(stats.recordFloorTrace({ ...one, finishedAt: NOW + 1, startedAt: undefined, usage: undefined }), true, 'usage.json beside it is read when none is given');
  const rows = parseJsonl(fs.readFileSync(path.join(data, 'traces', '2027-01-02.jsonl'), 'utf8'));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0].model, { provider: null, model: null, effort: null, band: null }, 'two AIs: no single one');
  assert.deepEqual(rows[0].timing, { activeMs: 30000, firstResultMs: null, totalMs: 90000 }, 'from the first AI run, when that began before the floor');
  assert.equal(rows[1].timing.totalMs, null);
  assert.equal(rows[0].flow.runs, 2);
  assert.ok(!('tokens' in rows[0].flow) && !('knownCny' in rows[0].flow));
  assert.deepEqual([rows[0].cost.equivalentUsd, rows[0].cost.inputTokens, rows[0].cost.outputTokens], [null, null, null]);
  for (const bad of [undefined, {}, { ...one, request: 'never-run', finishedAt: 1 }, { ...one, floor: 'build', finishedAt: 2 }, { ...one, outcome: 'stopped', finishedAt: 3 },
    { ...one, finishedAt: null }, { ...one, finishedAt: 4, usage: { forRequest() { throw new Error('boom'); } } }]) assert.equal(stats.recordFloorTrace(bad), false);
  assert.equal(flowStats.create({ file: path.join(data, 'off', 'flow-stats.json'), enabled: false }).recordFloorTrace(one), false);
  assert.equal(fs.existsSync(path.join(data, 'off')), false);
});

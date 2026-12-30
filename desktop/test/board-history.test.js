'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { History } = require('../src/board-history');
const { Samples, local } = require('../src/model-samples');
const { claimLinks } = require('../src/claim-links');
const { Cells } = require('../src/score-cells');
const { results, rate } = require('../src/research-feedback');
const { collaboration } = require('../src/collaboration');
const { buildingBrief } = require('../src/neighborhood');

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-history-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let clock = Date.now();
  const now = () => clock;
  const file = name => path.join(dir, name);
  const cells = new Cells(file('scores'), now);
  const history = new History(file('runs'), now);
  return { now, file, cells, history, tick: n => { clock += n; } };
}

test('a stopped parent, a failed attempt and a new child remain separate after a restart, without raw tool arguments', t => {
  const { history, now, tick, file } = setup(t);
  const opts = { folder: 'private', root: 'r', request: 'r-r2c0', provider: 'claude', step: 'change', model: 'sonnet' };
  const run = history.begin({ ...opts, effort: 'high' });
  run.start();
  run.tool({ kind: 'tool', name: 'Read', input: 'private' });
  run.tool({ kind: 'tool', name: 'READ' });
  run.tool({ kind: 'tool', name: 'private' });
  tick(500);
  run.finish('failed');
  const retry = history.begin({ ...opts, attempt: 2 });
  retry.finish('cancelled');
  history.begin({ ...opts, request: 'r-r2c1' }).start();
  const restored = new History(file('runs'), now);
  assert.deepEqual(restored.forRoom('other', 'r'), []);
  const rows = restored.forRoom('private', 'r');
  assert.deepEqual(rows.map(x => x.status), ['failed', 'cancelled', 'unknown']);
  assert.equal(rows[0].effort, 'high');
  assert.equal(Object.hasOwn(rows[1], 'effort'), false);
  assert.match(rows[0].name, /第 2 轮 · 分支 1/);
  assert.equal(rows[0].actions[0].count, 2);
  assert.match(rows[1].name, /第 2 次/);
  assert.doesNotMatch(fs.readFileSync(file('runs'), 'utf8'), /private/);
  tick(61 * 86400000);
  assert.equal(restored.forRoom('private', 'r').length, 0);
});

test('a real /swarm fork is mapped to the correct room, with its queued lanes and selected plan', () => {
  const research = { status: 'running', roadmap: {}, confirmed: true, rounds: [{ n: 1, step: 'fork',
    fork: { children: [{ title: '基准', done: true, chosen: true }, { title: '第二条', queued: true }] } }] };
  const view = buildingBrief({ floors: [{ id: 'f', template: 'research', requests: ['r'] }],
    views: [{ id: 'r', text: '比较', swarm: 3 }], research: () => research, running: () => true,
    officeExperts: () => [], board: (f, raw, v) => collaboration(f, raw, v) });
  const swarm = view.floors[0].rooms[0].collaboration.plan.swarmView;
  assert.equal(swarm.asked, 3);
  assert.deepEqual(swarm.lanes.map(x => x.state), ['done', 'todo']);
});

test('claim links follow section-local citations and measurements, without supplying absent links', () => {
  const data = { sources: ['研究甲'], texts: { S1: 'private' }, facts: { F8: '八分钟' },
    factInfo: { F8: { request: 'r', round: 0, key: 'time', checkpoint: 'abc123' } } };
  const rows = claimLinks({ evidence: data, sections: [{ title: '讨论', proofIdentity: 'old',
    sourceChecks: [{ id: 'S1', supported: true, evidence: '对照记录' }],
    proof: { identity: 'new', results: [
      { text: '对照[[S1]]，耗时{{F8}}', decision: 'ALLOW' }, { text: '遗漏{{F9}}', decision: 'BLOCK' },
      { text: '另一句', decision: 'REVIEW' }, { text: 'private', relation: 'unsafe' }] } }] });
  assert.equal(rows[0].verified, false);
  assert.equal(rows[0].links[0].excerpt, '对照记录');
  assert.equal(rows[0].links[1].type, '第 0 轮');
  assert.equal(rows[0].links[1].version, 'abc123');
  assert.equal(rows[1].links[0].missing, true);
  assert.equal(rows[2].links.length, 0);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
});

test('the exchange is opt-in, limited to aggregates, deduplicated across restarts and independent of personal grades', t => {
  const { file, tick, now, history, cells } = setup(t);
  const origin = new Samples(file('mine'), now);
  const peer = new Samples(file('peer'), now);
  const opts = { provider: 'claude', model: 'sonnet' };
  for (const request of ['private1', 'private2', 'private3']) {
    const s = { request, folder: 'private', rounds: [{ n: 1, change: { by: 'claude', model: 'sonnet', commit: request },
      review: { by: 'codex', verdict: 'ok' } }] };
    rate(s, cells, results(s, cells)[0].key, 'success');
    const entry = history.begin({ ...opts, root: request, folder: s.folder, step: 'change' });
    entry.start(); tick(4000); entry.finish('returned');
  }
  const mine = local(cells, history, now());
  assert.equal(mine[0].passed, 3);
  assert.equal(mine[0].ms, 12000);
  assert.throws(() => origin.export([{ ...mine[0], votes: 2 }]), /至少/);
  const snapshot = origin.export(mine);
  assert.doesNotMatch(JSON.stringify(snapshot), /private|request|commit/);
  assert.throws(() => origin.import(snapshot), /本机/);
  assert.throws(() => peer.import({ ...snapshot, rows: [{ ...mine[0], positive: 4 }] }), /有效/);
  assert.throws(() => peer.import({ ...snapshot, rows: [mine[0], mine[0]] }), /有效/);
  peer.import(snapshot);
  const loaded = new Samples(file('peer'), now);
  loaded.import(snapshot);
  assert.equal(loaded.compare([]).others[0].votes, 3);
  assert.equal(loaded.compare([]).mine.length, 0);
  const second = new Samples(file('second'), now);
  loaded.import(second.export(mine));
  assert.equal(loaded.compare([]).others[0].sources, 2);
  assert.equal(loaded.compare([]).others[0].votes, 6);
  assert.equal(local(cells, history, now())[0].votes, 3);
  tick(61 * 86400000);
  assert.deepEqual(loaded.compare([]).others, []);
  assert.throws(() => loaded.import(snapshot), /有效/);
  assert.deepEqual(local(cells, history, now()), []);
});

test('training lanes use recorded starts and keep cancelled, missing and completed seeds distinct', () => {
  const { withTraining } = require('../src/board-history');
  const seeds = [{ seed: 1, startedAt: 11, elapsedMs: 20, data: { private: true } }, { seed: 2, startedAt: 21 }, { seed: 3 }];
  const research = { rounds: [{ n: 2, run: { startedAt: 10, stopped: 50, config: 'private', batch: seeds } }] };
  const rows = withTraining([], research, 100);
  assert.deepEqual(rows.map(r => [r.start, r.end, r.status]), [[11, 31, 'returned'], [21, 50, 'cancelled'], [undefined, 50, 'cancelled']]);
  assert.doesNotMatch(JSON.stringify(rows), /private/);
  delete research.rounds[0].run.stopped;
  assert.equal(withTraining([], research, 100)[1].status, 'unknown');
});

test('each call is named after the work it does, never 规划 just because it runs read-only', t => {
  const { history, file } = setup(t);
  const name = o => {
    history.begin({ folder: 'private', root: 'r', request: 'r', provider: 'codex', mode: 'plan', ...o });
    return history.rows.at(-1).name;
  };
  assert.equal(name({ step: 'read', name: '筛选资料' }), '筛选资料');
  assert.equal(name({ step: 'read' }), '读资料');
  assert.equal(name({ step: 'plan', name: '判断值不值得做' }), '判断值不值得做');
  assert.equal(name({ step: 'plan' }), '规划');
  assert.equal(name({ step: 'review', name: '大纲会审' }), '大纲会审');
  assert.equal(name({ step: 'something-new' }), '模型调用');
  assert.equal(name({}), '模型调用');
  assert.equal(name({ step: '1-draft', name: 'secret chapter' }), '第 2 章 · 起草');
  assert.equal(name({ step: 'draft', name: 'secret title' }), '起草');
  assert.doesNotMatch(fs.readFileSync(file('runs'), 'utf8'), /secret/);
});

test('the three passes of reading papers tell the timeline which one is running', async () => {
  const asked = [];
  const original = 'The brake stopped the robot within two seconds in every trial we ran on the wet floor.';
  await require('../src/field-papers').studyInPasses({ goal: '刹车', signal: new AbortController().signal,
    papers: [{ title: 'P1', pdf: 'https://example.org/1.pdf' }], read: async () => ({ text: original.repeat(30) }),
    ai: async (prompt, name) => {
      asked.push(name || '读资料');
      if (prompt.includes('READING_JSON')) return '<<<READING_JSON [{"n":1,"action":"reconstruct","reason":"核心"}] READING_JSON>>>';
      if (prompt.includes('PAPERS_JSON')) return '<<<PAPERS_JSON [{"n":1,"result":"The brake stopped the robot within two seconds"}] PAPERS_JSON>>>';
      return '<<<RECONSTRUCTION_JSON {"assumptions":"a","recipe":"b","checks":"c","gaps":"d"} RECONSTRUCTION_JSON>>>';
    } });
  assert.deepEqual(asked, ['筛选资料', '读资料', '精读核心论文']);
});

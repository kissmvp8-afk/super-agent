'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { buildingBrief, districtBrief, experimentCard, answerExperiment } = require('../src/neighborhood');
const { assistantRoute, askAssistant, requestView } = require('../src/phone');
const { FloorStore } = require('../src/floors');

const old = Date.UTC(2025, 0, 1);
const build = { id: 'book', text: '导出报告', work: { applied: true, finished: true, done: 1, total: 1 } };
const research = { id: 'training', text: '测刹车距离' };
const state = { request: 'training', folder: '/a', goal: '减小刹车距离', status: 'waiting', machine: 'gpu1',
  rounds: [{ n: 3, step: 'decided', conclusion: { text: '第三轮最稳', recommended: 0, options: [{ title: '降低速度', what: '减小步长' }] } }],
  ask: { kind: 'choose', words: 'raw ssh path /private/machine' }, log: ['private output'], roadmap: { train: 'private command' } };
function brief(overrides) {
  return buildingBrief({ floors: [
    { id: 'one', level: 1, name: '开发层', state: 'active', template: 'build', requests: ['book'] },
    { id: 'two', level: 2, name: '研究层', state: 'active', template: 'research', requests: ['training'], goal: state.goal },
    { id: 'three', level: 3, name: '报告', state: 'shell', template: 'build', requests: [], goal: '整理结论' },
  ], views: [build, research].map(r => requestView(r)), running: () => false, research: () => state, ...overrides });
}

test('a waiting Gemini member report has one desktop action linked to its survey and clears after import or skip', () => {
  const { districtView, projectId } = require('../src/attention');
  const item = { id: 's1', text: '调研对照实验' };
  const doc = { status: 'waiting', step: 'draft', deep: { by: 'gemini-member', status: 'waiting' } };
  const survey = (items = [item]) => brief({
    floors: [{ id: 'look', level: 1, name: '调研层', state: 'active', template: 'survey', requests: items.map(i => i.id) }],
    views: items.map(i => requestView(i)), document: () => doc,
  });
  const board = (state = {}, items = [item]) => districtView([{ folder: '/a', name: '机器人', items, brief: survey(items) }], state).items;
  const items = board();
  assert.equal(items.length, 1);
  const [it] = items;
  assert.deepEqual([it.kind, it.project, it.floor, it.request, it.mobile], ['gemini-member-report', projectId('/a'), 'look', 's1', false]);
  assert.match(it.label, /Gemini.*报告/);
  assert.equal(board({ seen: { [it.id]: true } })[0].id, it.id);
  for (const status of ['done', 'none']) {
    doc.status = 'running'; doc.deep.status = status;
    assert.equal(board().length, 0);
  }
  doc.status = 'waiting';
  assert.equal(board()[0].kind, 'stuck');
  doc.deep.status = 'waiting';
  doc.deep.memberState = 'connect';
  const pair = [item, { id: 's2', text: '调研不同的初态' }];
  assert.equal(board({}, pair).length, 1);
  const [connect] = board({ snoozed: { '/a': ['s1'] } }, pair);
  assert.equal(connect.kind, 'gemini-member-connect');
  assert.equal(connect.request, 's2');
  assert.equal(connect.id, board({}, pair)[0].id);
  doc.deep.memberState = 'running';
  assert.deepEqual(board(), []);
  assert.equal(survey().working, 1);
  doc.deep.memberState = 'blocked';
  assert.match(board()[0].label, /电脑上查看原因/);
});

test('the neighborhood reads each floor, keeps legacy and inactive buildings, and exposes only the brief', t => {
  const b = brief();
  assert.deepEqual(b.floors.map(f => f.state), ['done', 'active', 'shell']);
  assert.deepEqual([b.total,b.done,b.waiting,b.working,b.complete], [2,1,1,0,false]);
  assert.equal(b.floors[1].rooms[0].need.kind, 'choose');
  const many = Array.from({ length: 120 }, (_, i) => ({ ...b.floors[0].rooms[0], id: String(i) }));
  const waiting = b.floors[1].rooms[0];
  const street = districtBrief({ ...b, floors: [{ ...b.floors[1], rooms: [...many, waiting] }] });
  assert.equal(street.floors[0].roomCount, 121);
  assert.deepEqual(street.floors[0].rooms, [waiting]);
  assert.doesNotMatch(JSON.stringify(b), /private|machine|gpu1|\/a"/);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-neighborhood-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const legacy = new FloorStore(path.join(dir, 'floors.json')).list('/old', ['book']);
  const delivered = brief({ floors: legacy, views: [requestView(build, { at: old })], now: old + 40*86400000 });
  assert.equal(delivered.floors[0].id, 'f-default');
  assert.equal(delivered.complete, true);
  assert.equal(delivered.dim, true);
  const pending = brief({ floors: legacy, views: [requestView({ ...build, pr: { state: 'open' } }, { at: old })] });
  assert.equal(pending.dim, false);
  assert.equal(pending.floors[0].rooms[0].need.kind, 'merge');
});

test('the supervisor answers directly, leaves instructions with the project, and links all decisions to their floors', async () => {
  const b = brief(), p = { folder: '/a', name: '刹车', brief: b, items: [build,research] };
  let calls = 0;
  const actions = { appState: () => assert.fail('the brief is already loaded'), listProjects: async () => [p],
    ideaTurn: () => { calls++; return { reply: '这是一条新想法' }; },
    sendCoordinator: async (message, folder) => ({ reply: folder + ' ' + message }) };
  const reply = await askAssistant(actions, { text: '刹车做到哪了？', history: [{ role: 'ai', text: '想做什么？', idea: true }] });
  assert.equal(calls, 0);
  assert.match(reply.reply, /2 楼 · 研究层/);
  assert.equal(reply.links[0].request, 'training'); assert.equal(reply.links[0].floor, 'two');
  const duplicate = assistantRoute('给刹车加个按钮', [{ ...p, id: 'a' }, { ...p, id: 'b' }]);
  assert.deepEqual(duplicate.choices.map(c => c.project), ['a','b']);
  assert.equal(assistantRoute('新增进度条', [{ ...p, id: 'a' }]).kind, 'ask');
  assert.match((await askAssistant(actions, { text: '给刹车加一个进度条' })).reply, /\/a 给刹车加一个进度条/);
  const list = Array.from({ length: 16 }, (_, i) => ({ ...p, id: String(i), name: String(i) }));
  assert.equal(assistantRoute('什么事等我？', list).links.filter(l => l.request === 'training').length, 16);
  const missing = assistantRoute('有什么要我看的？', [{ ...p, id: 'a', brief: brief({ unavailable: true }) }]);
  assert.match(missing.reply, /暂时读不到/); assert.doesNotMatch(missing.reply, /没有要你/);
});

test('research answers are scoped to the displayed options, rental terms and round; replay cannot approve a later round', () => {
  const data = structuredClone(state), machine = { name: '云训练机', paid: true, price: 8, maxHours: 2, host: 'private-host' };
  const calls = [];
  const engine = { get: () => data, machineStore: { get: () => machine },
    choose: (_, i) => { calls.push(i); data.ask = null; }, approveRun: () => { calls.push('paid'); data.ask = null; }, resume: () => calls.push('start') };
  const card = () => experimentCard(data, machine);
  const version = card().version;
  assert.throws(() => answerExperiment(engine, '/other', 'training', version, 0), /找不到/);
  assert.throws(() => answerExperiment(engine, '/a', 'training', version, 'pay'), /没有这个选项/);
  assert.throws(() => answerExperiment(engine, '/a', 'training', version, 7), /没有这个选项/);
  answerExperiment(engine, '/a', 'training', version, 0);
  assert.deepEqual(calls, [0,'start']);
  assert.throws(() => answerExperiment(engine, '/a', 'training', version, 0), /更新/);
  data.ask = { kind: 'paid' };
  const quote = card();
  assert.match(quote.quote, /云训练机.*2 小时.*¥16.*这一轮/);
  assert.doesNotMatch(JSON.stringify(quote), /private|private-host/);
  machine.price = 10;
  assert.throws(() => answerExperiment(engine, '/a', 'training', quote.version, 'pay'), /更新/);
  answerExperiment(engine, '/a', 'training', card().version, 'pay');
  data.ask = { kind: 'paid' }; data.rounds[0].n++;
  assert.throws(() => answerExperiment(engine, '/a', 'training', quote.version, 'pay'), /更新/);
  assert.deepEqual(calls, [0,'start','paid','start']);
});

test('from the phone a stuck round can be tried again (with a line) and a next round can be the person\'s own idea', () => {
  const data = structuredClone(state), calls = [];
  const engine = { get: () => data, machineStore: { get: () => null },
    choose: (_, pick) => { calls.push(['choose', pick]); data.ask = null; }, retry: (_, input) => { calls.push(['retry', input]); data.ask = null; },
    resume: () => calls.push(['start']) };
  const card = () => experimentCard(data, null);
  assert.throws(() => answerExperiment(engine, '/a', 'training', card().version, { retry: '' }), /没有这个选项/);
  answerExperiment(engine, '/a', 'training', card().version, { own: '  学习率减半  ' });
  assert.deepEqual(calls, [['choose', { title: '你的方案', what: '学习率减半' }], ['start']]);
  data.ask = { kind: 'stuck', words: '训练命令报错' };
  assert.throws(() => answerExperiment(engine, '/a', 'training', card().version, { own: '换个想法' }), /没有这个选项/);
  answerExperiment(engine, '/a', 'training', card().version, { retry: '数据在 data/v2' });
  data.ask = { kind: 'stuck', words: '又卡住了' };
  answerExperiment(engine, '/a', 'training', card().version, { retry: '' });
  assert.deepEqual(calls.slice(2), [['retry', { note: '数据在 data/v2' }], ['start'], ['retry', null], ['start']]);
});

test('only unresolved critical opinions are actionable before a research pivot can be answered', () => {
  const { districtView } = require('../src/attention');
  const row = { key: true, stance: 'disagree', reply: 'reject', choice: null, point: '要改协议吗', reason: '应先重测', replyReason: '保留原协议' };
  const review = { planner: 'claude', critic: 'codex', standIn: true, items: [{ ...row, id: 'a' }, { ...row, id: 'b' }] };
  const pivot = { id: 'p', status: 'asked', rule: 'plateau', words: '连续三轮成绩接近', verdict: { kind: 'survey', reason: '现有方案还缺依据' }, review };
  const snapshot = () => districtView([{ folder: '/a', brief: districtBrief(brief({ research: () => ({ ...state, ask: { kind: 'pivot' }, pivot }) })) }], {}).items;
  assert.deepEqual(snapshot().map(i => [i.kind, i.item]), [['review-split', 'a'], ['review-split', 'b']]);
  const first = snapshot()[0].id;
  review.items[0].choice = 'planner';
  assert.equal(snapshot().length, 1);
  assert.notEqual(snapshot()[0].id, first);
  review.items[1].choice = 'critic';
  assert.deepEqual(snapshot().map(i => [i.kind, i.pivot]), [['pivot', 'p']]);
  pivot.verdict = null; // The computer may have restarted during the one allowed judgment.
  assert.match(snapshot()[0].text, /按?原样继续/);
  pivot.status = 'declined';
  assert.deepEqual(snapshot(), []);
});

test('floor offices show actual dispatches, active roles and experts seated for that floor', t => {
  const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
  const { Experts } = require('../src/experts');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-floor-office-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const experts = new Experts(path.join(dir, 'experts.json'));
  experts.seat('/a', 'training', 'reward-design');
  const floors = [
    { id: 'f1', template: 'build', requests: ['build', 'fresh'] },
    { id: 'f2', template: 'research', requests: ['training'] },
    { id: 'f3', template: 'writing', requests: ['paper'], orders: { chapter: { request: 'paper', by: { provider: 'claude' } } } },
    { id: 'f4', template: 'survey', requests: ['empty'] },
  ];
  const rooms = floors.flatMap(f => f.requests.map(id => ({ ...requestView({ id, text: id }) })));
  Object.assign(rooms[0], { office: { gate: 'claude', assignments: [['write', 'codex'], ['review', 'gemini']] },
    activity: [{ kind: 'review', provider: 'antigravity' }] });
  rooms[3].activity = [{ step: '1-review', provider: 'codex' }];
  const found = buildingBrief({ floors, views: rooms, running: id => id === 'build',
    research: () => ({ roadmap: { by: 'gemini' }, rounds: [{ step: 'stuck', change: { by: 'deepseek' }, review: { by: 'claude' } }], ask: { kind: 'stuck' } }),
    document: id => id === 'paper' ? { status: 'running', paper: { index: 1, sections: [{ author: 'deepseek', reviewer: 'claude' }, { author: 'deepseek' }] } } : null,
    officeExperts: ids => experts.residents('/a', ids),
  }).floors;
  const [dev, research, writing, empty] = found;
  assert.deepEqual(dev.rooms.map(r => r.id), ['build', 'fresh']);
  assert.deepEqual(dev.rooms[0].team, [{ provider: 'antigravity', job: '检查', working: true }, { provider: 'codex', job: '写', working: false }]);
  assert.deepEqual([dev.rooms[0].state, dev.gate, dev.experts], ['working', 'claude', []]);
  assert.equal(dev.rooms[1].state, 'waiting');
  assert.equal(Object.hasOwn(dev.rooms[1], 'team'), false);
  assert.deepEqual([research.gate, research.rooms[0].state, research.experts], ['antigravity', 'failed', [experts.get('reward-design').name]]);
  assert.ok(research.rooms[0].team.some(p => p.provider === 'deepseek' && p.job === '实验' && !p.working));
  assert.deepEqual([writing.gate, writing.rooms[0].state], ['claude', 'working']);
  assert.ok(writing.rooms[0].team.some(p => p.provider === 'claude' && p.job === '规划'));
  assert.deepEqual(writing.rooms[0].team[0], { provider: 'codex', job: '检查', working: true });
  assert.ok(writing.rooms[0].team.some(p => p.provider === 'deepseek' && p.job === '写论文'));
  assert.deepEqual(empty.experts, []);
  assert.ok(!Object.hasOwn(empty, 'gate') && !Object.hasOwn(empty.rooms[0], 'team'));
});

test('naming a floor narrows the supervisor to that floor, in one project or across all of them', async () => {
  const b = brief(), p = { folder: '/a', name: '刹车', brief: b, items: [build, research] };
  const actions = { appState: () => assert.fail('the brief is already loaded'), listProjects: async () => [p] };
  const one = await askAssistant(actions, { text: '刹车的研究层做到哪了？' });
  assert.match(one.reply, /2 楼 · 研究层/);
  assert.doesNotMatch(one.reply, /开发层|1 楼/);
  assert.deepEqual([...new Set(one.links.map(l => l.floor))], ['two']);
  // no project named: still only that floor
  const any = await askAssistant(actions, { text: '研究层怎么样了？' });
  assert.deepEqual([...new Set(any.links.map(l => l.floor))], ['two']);
  assert.match(any.reply, /1 条需求里已交付 0 条/);
  assert.match((await askAssistant(actions, { text: '2楼怎么样了' })).reply, /2 楼 · 研究层/);
  // a floor this building does not have is said so, not answered with the whole building
  const none = await askAssistant(actions, { text: '刹车的运营层怎么样了？' });
  assert.match(none.reply, /还没有你说的那一层/);
  assert.deepEqual(none.links, []);
  // no floor named: every floor, as before
  const all = await askAssistant(actions, { text: '刹车做到哪了？' });
  assert.match(all.reply, /1 楼 · 开发层/);
  assert.match(all.reply, /2 楼 · 研究层/);
});

test('the brief carries each request\'s timing for 预计交付, and the district copy leaves it out', () => {
  const b = buildingBrief({ floors: [
    { id: 'one', level: 1, name: '开发层', state: 'active', template: 'build', requests: ['a', 'b'] },
    { id: 'two', level: 2, name: '研究层', state: 'active', template: 'research', requests: ['c'] },
  ], views: [{ id: 'a', text: 'a', stage: 'applied', startedAt: 1000, finishedAt: 1000 + 3600e3 }, { id: 'b', text: 'b', stage: 'working', startedAt: 5000, done: 1, total: 4 },
    { id: 'c', text: 'c' }], running: id => id === 'b', research: () => ({ createdAt: 7000, rounds: [], roadmap: { optimization: { rounds: 4 } } }) });
  assert.deepEqual(b.pace.done, [{ t: 'build', ms: 3600e3 }]);
  assert.deepEqual(b.pace.open.map(r => [r.t, r.level, r.startedAt, r.progress, r.running]), [['build', 1, 5000, 0.25, true], ['research', 2, 7000, 0, false]]);
  assert.equal(districtBrief(b).pace, undefined);
});

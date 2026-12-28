'use strict';
// 2026-12-27 实测：对项目总管说「不用管伦理批件了，直接开始吧，就用公开数据集」，被当成改习惯；追问后说「我现在就转给研究层」，其实没转。
// 这里用真的研究层和真的对话入口走一遍，只有 AI 是假的。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const research = require('../src/research');
const ethics = require('../src/research-ethics');
const coordinator = require('../src/coordinator');
const { ProjectStore } = require('../src/project-store');
const gates = require('../src/roadmap-gate');

const SAID = '不用管伦理批件了，直接开始吧，就用公开数据集';
const none = { involvesHuman: false, involvesAnimal: false, involvesSensitivePersonalData: false, involvesHighRiskAlgorithm: false };
const NO = { needs: 'no', flags: none, why: '只用公开数据做离线评测', reason: '只用公开数据集做离线评测，不招募人。', todo: '' };
const YES = { needs: 'yes', flags: { ...none, involvesHuman: true }, why: '要拍真人开车', reason: '自己招募司机。', todo: '向伦理委员会申请' };
const roadmap = { goal: '疲劳检测', thresholds: [{ key: 'score', op: '>=', target: 1 }], train: 'python3 run.py', eval: 'python3 run.py', notes: '',
  ethics: { ...none, involvesSensitivePersonalData: true, why: '有真人的脸' } };
const say = (reply, action) => ({ tail: '<<<REPLY\n' + reply + '\nREPLY>>>\n<<<COORD_JSON\n' + JSON.stringify(action) + '\nCOORD_JSON>>>' });

function setup(t, { verdict = NO, answer, wait, machines = [{ id: 'mac', name: '这台电脑', kind: 'local' }] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-gate-')), folder = path.join(root, 'p');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(folder);
  let now = 1000;
  const lab = new research.Research({ dir: path.join(root, 'r'), now: () => ++now, who: () => ({ maker: 'claude', checker: null }),
    machineStore: { list: () => machines, get: id => machines.find(m => m.id === id) || null }, workspaceFor: () => ({ dir: folder, prepare: async () => {} }), discard: async () => {},
    runAI: async (_id, _prompt, o) => { assert.equal(o.activity.step, 'ethics'); return ethics.MARKS[0] + JSON.stringify(verdict) + ethics.MARKS[1]; } });
  lab.create('lab', folder, '用驾驶视频检测疲劳');
  const s = lab.get('lab'), rm = research.parseRoadmap(research.MARKS.roadmap[0] + '\n' + JSON.stringify(roadmap) + '\n' + research.MARKS.roadmap[1]);
  lab._prefillGates(s, rm, roadmap);
  Object.assign(s, { roadmap: { ...rm, by: 'claude' }, status: 'waiting', ask: { kind: 'roadmap', words: '' } });
  lab.save(s);
  const resumed = [], prompts = [];
  lab.resume = id => resumed.push(id);
  const requests = [{ id: 'lab', text: '疲劳检测实验', status: 'pending' }], noop = () => {};
  const projectStore = new ProjectStore(path.join(root, 'projects.json'));
  const floor = { id: 'f-0123456789ab', name: '研究层', template: 'research', chat: [] };
  const services = {
    path, settings: { projects: [folder] }, doing: require('../src/doing'), coordinator, projectStore, intents: require('../src/assistant-intents'),
    snooze: require('../src/request-snooze'), pendingCards: require('../src/pending-cards'), floorTalk: require('../src/floor-talk'),
    building: { research: lab, experts: { data: {}, projectLabel: noop }, early: { preference: noop }, offices: { job: () => ({ provider: 'kimi' }) },
      floors: { data: { projects: { [folder]: { floors: [floor] } } }, list: () => [floor], floor: () => floor, floorOf: () => floor, say: (_f, _id, m) => { const x = { id: 'm' + floor.chat.length, ...m }; floor.chat.push(x); return x; } } },
    offerProfessional: noop, projectHubView: noop, appState: noop, send: noop, calmNotify: noop, tellPhone: noop, ideas: { pending: noop }, projectId: noop,
    across: { names: () => [], directory: noop }, handover: noop, openForRouting: (_f, all) => all, floorFor: () => 'f-0123456789ab', floorTemplate: () => 'research',
    callIn: async () => requests, projectOverview: async () => ({ requests, overview: { buckets: {} } }), agents: () => [], floorLevel: () => 1, realFloor: () => floor,
    coordinatorJobFor: () => ({ provider: 'kimi' }), quickFloorJob: () => ({ provider: 'kimi' }), providers: { provider: () => ({ name: 'Kimi' }), PROVIDERS: [] }, coordRunning: new Set(), teamRules: () => [],
    listProjectFilesShallow: () => [], prState: noop, projectBrief: () => ({ floors: [] }), memory: { matchGotchas: () => [] }, guideExperts: { guidance: () => ({}) },
    stopWork: { standing: () => '' }, stopReasons: { text: async () => '', plain: async () => '' }, stopDecision: async (_f, _s, d) => d, serverless: () => [],
    chatReferenceOptions: () => ({}), secretOf: noop, replyWithRelay: async (job, _next, run) => ({ job, value: coordinator.parseCoordinatorOutput((await run(job)).tail) }),
    spoken: (p, d) => ({ text: p + d.reply }), standInWords: () => '', goAhead: noop,
    pendingCardsOf: async () => ({ cards: [{ id: 'c', request: 'lab', kind: 'roadmap', question: 'q', options: [{ label: '看路线图', consequence: '', act: { do: 'open' } }] }], total: 1 }),
    runAI: async (_id, prompt) => { prompts.push(prompt); return typeof answer === 'function' ? answer(prompt) : answer; },
  };
  // forTurn (coordinator-lookup.js) hands the prompt on by itself; the relay above only has to parse what comes back
  services.replyWithRelay = async (job, _next, run) => ({ job, value: await run(job) });
  const engine = require('../src/core/engine').create(services), project = { name: '验证', folder };
  const gate = gates.make({ research: () => lab, wait });
  return { lab, gate, prompts, resumed, projectStore, folder, floor, requests, turn: (text, at) => engine.processTurn(project, text, ...(at ? [null, at] : [])), step: () => lab.ethicsView(lab.get('lab'))?.step || null };
}
const go = { action: 'route_existing', target_request_id: 'lab', instruction: '用公开数据集，不等批件，直接开始', gate: { data: '用公开数据集', go: true, redraw: null } };

test('「直接开始」是让眼前的活开工，只有说成以后都这样才是改习惯', () => {
  for (const s of [SAID, '直接开始', '不用等了，直接开始跑实验', '别问了直接开干', '以后别老打扰我，直接开始训练']) assert.equal('proposeFirst' in coordinator.parseTuning(s).patch, false, s);
  for (const s of ['以后直接开干别问我', '默认直接创建，不用问我确认', '不用先列清单']) assert.equal(coordinator.parseTuning(s).patch.proposeFirst, false, s);
});

test('原话说给总管：真的答了数据来源、走完伦理，只剩用户点开跑', async t => {
  const x = setup(t, { answer: say('好，我去办。', go) });
  const { reply } = await x.turn(SAID);
  assert.match(x.prompts[0], /【路线图在等用户】[\s\S]*\[lab\][\s\S]*"gate"/);
  assert.match(reply.text, /^好，我去办。\n\n数据来源记成「用公开数据集」。AI 判断不用伦理批件（只用公开数据做离线评测）[\s\S]*最后一步留给你/);
  assert.equal(x.step(), null);
  const s = x.lab.get('lab');
  assert.notEqual(s.confirmed, true, '开跑永远是用户点');
  assert.deepEqual(x.resumed, []);
  assert.equal(s.roadmap.ethicsScreen.override.reason, NO.reason);
  x.lab.confirm('lab', x.lab.startDefaults('lab'));   // main.js run.road：卡片上的那一下
  assert.equal(x.lab.get('lab').confirmed, true);
  assert.equal(x.lab.get('lab').machine, 'mac');
});

test('追问「所以现在开始了吗」，AI 决定去办就真的办', async t => {
  const x = setup(t, { answer: say('还没跑起来，我现在就办。', go) });
  assert.match((await x.turn('所以现在开始了吗')).reply.text, /最后一步留给你/);
  assert.equal(x.step(), null);
});

test('必须有批件时不替用户定，也不说办成了', async t => {
  const x = setup(t, { verdict: YES, answer: say('我去办。', go) });
  assert.match((await x.turn(SAID)).reply.text, /要先有伦理批件（要拍真人开车），这一步我不能替你定/);
  assert.equal(x.step(), 'confirm');
  assert.throws(() => x.lab.confirm('lab', {}));
});

test('AI 忘了写怎么办：照实说还差哪一步，并把卡片挂出来', async t => {
  const x = setup(t, { answer: say('我转给研究层了。', { ...go, gate: null }) });
  const { reply } = await x.turn(SAID);
  assert.match(reply.text, /还差一句才能往下走：这个课题用的数据从哪来/);
  assert.equal(reply.needs.length, 1);
  assert.equal(x.step(), 'source');
});

test('直接在研究层里说也一样', async t => {
  const x = setup(t, { answer: say('好，我去办。', go) });
  const got = await x.turn(SAID, 'f-0123456789ab');
  assert.match(got.floorReply.text, /最后一步留给你/);
  assert.equal(x.step(), null);
});

test('没转过去就不留「我现在就转」：问句、已经收尾的', async t => {
  const x = setup(t, { answer: say('我现在就转过去。', { action: 'route_existing', target_request_id: 'code', instruction: '改蓝' }) });
  x.requests.push({ id: 'code', text: '登录页' });
  assert.match((await x.turn('所以现在改了吗')).reply.text, /没有往那边转/);
});

test('要改路线图就重拟；换了说法重新判断；没说要开始就等用户定；判断慢也先回话、完了接着办', async t => {
  const a = setup(t);
  assert.match((await a.gate.take('lab', { data: '公开数据', go: true, redraw: '别自己采集，换公开数据集' })).text, /正在按你的话重拟/);
  assert.equal(a.lab.get('lab').roadmap, null);
  assert.deepEqual(a.resumed, ['lab']);

  const b = setup(t);
  assert.match((await b.gate.take('lab', { data: '公开数据集' })).text, /等你确认/);
  assert.equal(b.step(), 'confirm');
  assert.match((await b.gate.take('lab', { data: '仿真生成', go: true })).text, /记成「仿真生成」[\s\S]*最后一步/);
  assert.deepEqual(await b.gate.take('lab', { go: true }), { text: '最后一步留给你：在卡片上点「按这份路线开始」，就开跑。', same: true });

  const d = setup(t, { machines: [] });
  assert.match((await d.gate.take('lab', { data: '公开数据集', go: true })).text, /还差一台训练机/);

  const c = setup(t, { wait: 5 });
  let judge;
  c.lab.runAI = () => new Promise(resolve => { judge = resolve; });
  assert.match((await c.gate.take('lab', { data: '公开数据集', go: true })).text, /AI 还在看/);
  judge(ethics.MARKS[0] + JSON.stringify(NO) + ethics.MARKS[1]);
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.equal(c.step(), null);
});

'use strict';
// 2026-12-27 实测：对总管说「网络刚才断了」，因为有「刚才」两个字，没经过 AI 就补进了研究层的任务。用户：「现在总管没有判断过啊」「不止这句话」。
// 这里走真的对话入口（core/engine.js），只有 AI 是假的：字眼只能猜，办不办由读完整句的 AI 定；没有 AI 能读就什么都不动。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const coordinator = require('../src/coordinator');
const choice = require('../src/coordinator-choice');
const heardFirst = require('../src/heard-first');
const snooze = require('../src/request-snooze');
const { ProjectStore } = require('../src/project-store');

const say = (reply, action) => '<<<REPLY\n' + reply + '\nREPLY>>>\n<<<COORD_JSON\n' + JSON.stringify(action) + '\nCOORD_JSON>>>';

// light: what the AI asked 「是不是要软件这么办」 says (null: none can be reached); answer: what the 总管 or the floor's AI says (null: likewise)
function setup(t, { light = 'no', answer = say('知道了，那边没受影响。', { action: 'answer' }), template = 'research' } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-heard-')), folder = path.join(root, 'p'), other = path.join(root, '官网');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(folder);
  const requests = [{ id: 'lab', text: '根据调研推荐设计对照实验', status: 'pending' }], noop = () => {}, did = [], asked = [], prompts = [];
  const projectStore = new ProjectStore(path.join(root, 'projects.json'));
  const floor = { id: 'f-0123456789ab', name: '研究层', template, state: 'active', requests: ['lab'], chat: [], ...(template === 'ops' ? { routine: { note: '盯着刹车距离', reports: [] } } : {}) };
  const project = { name: '验证', folder };
  const services = {
    path, settings: { projects: [folder, other], handsOff: 'full', setHandsOff: level => did.push('hands ' + level) }, doing: require('../src/doing'), coordinator, projectStore,
    intents: require('../src/assistant-intents'), HANDS_OFF: ['watch', 'easy', 'full'], snooze, snoozeTurn: async (_p, _t, a) => { did.push('snooze ' + a.days); return { reply: { text: '先放着' } }; },
    pendingCards: require('../src/pending-cards'), floorTalk: require('../src/floor-talk'), expertTastes: require('../src/expert-tastes'),
    rememberFeedback: async () => did.push('taste'), handover: require('../src/floor-mail').handover, districtInquiry: async () => { did.push('letter'); return '留话了'; },
    building: { research: null, takeover: { preview: async () => {} }, experts: { data: { lastTaste: { [require('../src/experts').hash(folder)]: { request: 'lab' } } }, projectLabel: noop }, early: { preference: noop }, offices: { job: () => null },
      floors: { data: { projects: { [folder]: { floors: [floor] } } }, save: noop, add: (_f, list) => { did.push('floor ' + list[0].template); return ['x']; }, list: () => [{ ...floor, level: 1 }], floorOf: () => floor,
        say: (_f, _id, m) => { const x = { id: 'm' + floor.chat.length, ...m }; floor.chat.push(x); return x; } } },
    offerProfessional: noop, projectHubView: noop, appState: noop, send: noop, calmNotify: noop, tellPhone: noop, ideas: { pending: noop }, projectId: noop,
    across: { names: () => [], directory: noop }, openForRouting: (_f, all) => all, floorFor: () => floor.id,
    callIn: async () => requests, projectOverview: async () => ({ requests, overview: { buckets: {} } }), agents: () => [], floorLevel: () => 1, realFloor: () => floor,
    coordinatorJobFor: () => ({ provider: 'kimi' }), quickFloorJob: () => ({ provider: 'kimi' }), providers: { provider: () => ({ name: 'Kimi' }), PROVIDERS: [] }, coordRunning: new Set(), teamRules: () => [],
    listProjectFilesShallow: () => [], prState: noop, projectBrief: () => ({ floors: [] }), memory: { matchGotchas: () => [] }, guideExperts: { guidance: () => ({}) },
    stopWork: { standing: () => '' }, stopReasons: { text: async () => '', plain: async () => '' }, stopDecision: async (_f, _s, d) => d, serverless: () => [],
    chatReferenceOptions: () => ({}), secretOf: noop, spoken: (p, d) => ({ text: p + d.reply }), standInWords: () => '', goAhead: noop, pendingCardsOf: async () => ({ cards: [], total: 0 }), pendingScopeOf: async () => ({ missing: true }),
    replyWithRelay: async (job, _next, run) => { const value = answer === null ? null : await run(job); return value && { job, value }; },
    runAI: async (_id, prompt) => { prompts.push(prompt); return { tail: answer }; },
    submitRequest: async (_f, text) => { did.push('request ' + text); return { id: 'new', text }; },
    meant: (p, text, what) => heardFirst.judge({ project: p.name, what, text, messages: projectStore.get(folder).messages, ask: async prompt => { asked.push(prompt); return light; } }),
    unsureTurn: async (_p, text, what, at) => { const said = heardFirst.unsure(what, text); return { reply: at ? { text: said.text } : projectStore.appendMessage(folder, { role: 'coordinator', kind: 'answer', ...said }) }; },
  };
  const engine = require('../src/core/engine').create(services), before = JSON.stringify(projectStore.get(folder).pacing);
  return { did, asked, prompts, floor, folder, projectStore, notes: () => projectStore.supplementContext(folder, 'lab'), pacing: () => JSON.stringify(projectStore.get(folder).pacing) !== before && projectStore.get(folder).pacing,
    turn: (text, at = null, how) => engine.processTurn(project, text, null, at, null, null, how) };
}

test('「网络刚才断了」这类只是在说情况的话：总管读了再回，什么任务都没动', async t => {
  for (const text of ['网络刚才断了', '我刚才重启了一下电脑', '上次那个会开得好累', '接着下雨了', '老板说这周要汇报']) {
    const x = setup(t), { reply, created } = await x.turn(text);
    assert.equal(x.prompts.length, 1, text);
    assert.match(x.prompts[0], new RegExp(text));
    assert.equal(reply.text, '知道了，那边没受影响。');
    assert.equal(created, null);
    assert.equal(x.notes(), '');
    assert.deepEqual(x.did, []);
  }
});

test('要改、要新开，都由读过整句的 AI 说了算，补进去的那条写明落在哪', async t => {
  const add = setup(t, { template: 'build', answer: say('好，加上。', { action: 'route_existing', target_request_id: 'lab', instruction: '再加一组基线' }) });
  const { reply } = await add.turn('刚才那个实验再加一组基线');
  assert.match(add.notes(), /再加一组基线/);
  assert.deepEqual([reply.route.landed, reply.route.floor], [true, '1F 研究层']);
  const fresh = setup(t, { answer: say('记下了。', { action: 'create_request', request_text: '采集附近气温', floor: 'build' }) });
  assert.equal((await fresh.turn('另外采集附近气温')).created.id, 'new');
  assert.deepEqual(fresh.did, ['request 采集附近气温']);
});

const GUESSED = [['刚才加一层写作层的时候卡住了', /给项目新加一层写作层/, 'floor writing'], ['我盯着屏幕眼睛都花了', /托管程度改成「我盯着」/, 'hands watch'],
  ['网络过两天再说吧', /先放 2 天/, 'snooze 2'], ['我可不想以后都这样', /口味/, 'taste'], ['昨天引用官网的数据被老板骂了', /转交/, 'letter']];

test('字眼像是在指挥软件的话：AI 说不是，就照常回话，不加楼层、不改设置、不搁置、不留话', async t => {
  for (const [text, what] of GUESSED) {
    const x = setup(t), { reply } = await x.turn(text);
    assert.equal(x.asked.length, 1, text);
    assert.match(x.asked[0], what);
    assert.deepEqual(x.did, [], text);
    assert.equal(reply.text, '知道了，那边没受影响。', text);
  }
  const x = setup(t);
  await x.turn('刚才同时运行 3 个，电脑好烫');
  assert.match(x.asked[0], /最多同时运行 3 个模块/);
  assert.equal(x.pacing(), false);
});

test('AI 说是，就当场办；打开一页、「记住：」和 / 命令不用问', async t => {
  for (const [text, , done] of GUESSED) {
    const x = setup(t, { light: 'do' });
    await x.turn(text);
    assert.deepEqual(x.did, [done], text);
    assert.equal(x.prompts.length, 0, text);
  }
  const cap = setup(t, { light: 'do' });
  await cap.turn('最多同时跑 2 个');
  assert.equal(cap.pacing().maxParallel, 2);
  const plain = setup(t);
  await plain.turn('打开设置');
  await plain.turn('记住：导出一律用 UTF-8');
  await plain.turn('我盯着', null, { ordered: true });
  assert.equal(plain.asked.length, 0);
  assert.deepEqual(plain.did, ['hands watch']);
});

test('选项都不满意、自己说的话是在回答那道题：带着原题交给总管，不拿里面的字眼去猜', async t => {
  for (const [text] of GUESSED) {
    const x = setup(t, { light: 'do' });
    await x.turn(text, null, { answering: true });
    assert.deepEqual([x.asked.length, x.did], [0, []], text);
    assert.equal(x.prompts.length, 1, text);
  }
  const asked = { id: 'm1', role: 'coordinator', choice: { question: '先试还是直接推广？', options: [{ label: 'a' }, { label: 'b' }] } };
  assert.equal(choice.ownWords([asked], 'm1', '先试十个客户，下周再看'), '关于「先试还是直接推广？」，给的选项我都不选，按我说的做：先试十个客户，下周再看');
  assert.equal(choice.ownWords([asked], 'fork', '先补数据'), '先补数据');
});

test('连不上 AI：什么都不动，出一张卡，点了才办', async t => {
  const x = setup(t, { light: null, answer: null }), { reply } = await x.turn('刚才加一层写作层的时候卡住了');
  assert.deepEqual(x.did, []);
  assert.match(reply.text, /连不上 AI[\s\S]*什么都没动/);
  const kept = x.projectStore.get(x.folder).messages.at(-1), [yes, no] = kept.choice.options;
  assert.deepEqual([yes.order, no.order], ['刚才加一层写作层的时候卡住了', '']);
  assert.equal(choice.pick([kept], yes.say).index, 0);
  assert.equal('order' in choice.clean({ question: 'q', options: [{ label: 'a', order: '删掉', say: 'x' }, { label: 'b' }] }).options[0], false, 'an AI cannot write one');
  const plain = setup(t, { light: null, answer: null }), said = await plain.turn('网络刚才断了');
  assert.equal(said.reply.kind, 'propose');
  assert.match(said.reply.text, /什么都没动/);
  assert.deepEqual([plain.did, plain.notes()], [[], '']);
});

test('对楼层说的也一样；例行层的重点只在 AI 说是重点时才换', async t => {
  const x = setup(t);
  await x.turn('网络刚才断了', x.floor.id);
  assert.equal(x.floor.chat.at(-1).text, '知道了，那边没受影响。');
  assert.deepEqual([x.did, x.notes()], [[], '']);
  const off = setup(t, { answer: null });
  await off.turn('网络刚才断了', off.floor.id);
  assert.match(off.floor.chat.at(-1).text, /什么都没动/);
  const ops = setup(t, { template: 'ops' });
  await ops.turn('网络刚才断了', ops.floor.id);
  assert.equal(ops.floor.routine.note, '盯着刹车距离');
  const focus = setup(t, { template: 'ops', answer: say('好。', { focus: '重点看能耗', action: 'answer' }) });
  await focus.turn('以后重点看能耗', focus.floor.id);
  assert.equal(focus.floor.routine.note, '重点看能耗');
});

test('AI 的一个字：读得出才算，读不出当没人读过；停止不吞', async () => {
  assert.deepEqual(['do', 'no', ' NO。', '回复：do', '不确定', '', null, 'done'].map(heardFirst.read), [true, false, false, true, null, null, null, null]);
  await assert.rejects(heardFirst.judge({ what: '', text: '', ask: async () => { throw Object.assign(new Error('停'), { aborted: true }); } }), /停/);
  assert.equal(await heardFirst.judge({ what: '', text: '', ask: async () => { throw new Error('断网'); } }), null);
});

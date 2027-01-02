'use strict';
// 2027-01-02 实机：Gemini 会员调研停在「无法确认已选深度研究」，几份调研轮着弹通知，卡片只有「去处理」，总管答应跳过却只记成一条备注。
// 这里用真的文稿、真的本机连接和真的对话入口走一遍，只有浏览器扩展和 AI 是假的。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { setImmediate: flush } = require('node:timers/promises');
const { Documents } = require('../src/documents');
const { GeminiMemberSurveys } = require('../src/gemini-member-surveys');
const coordinator = require('../src/coordinator');
const pending = require('../src/pending-cards');
const { ProjectStore } = require('../src/project-store');

const QUESTION = '比较公开试验中的轨迹误差';
const MODE = '当前 Gemini 页面无法确认已选深度研究';
const LIGHT = 'Gemini 会员页面暂不可自动启动，已自动改用常规文献检索继续。';
// every reason the extension knows (background.js notes), read from the file so a reworded one is noticed here
const notes = vm.runInNewContext('(' + /const notes = (\{[\s\S]*?\n\});/.exec(fs.readFileSync(path.join(__dirname, '../gemini-extension/background.js'), 'utf8'))[1] + ')');

async function setup(t, ids = ['survey1'], { floorOf = () => 'f-0123456789ab' } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-skip-')), project = path.join(dir, 'project');
  fs.mkdirSync(project);
  const w = { dir, project, time: Date.now(), said: [], switched: [], away: [], held: new Set(), states: [] };
  const docs = w.docs = new Documents({ dir: path.join(dir, 'documents'), manager: {},
    changed: s => { w.states.push([s.request, s.deep?.memberState || null, s.deep?.reason || '']); w.service.track(s); },
    deepResearch: async s => {   // as floor-actions.js does
      if (!s.memberAway) return w.service.begin(s, QUESTION, 'normal');
      w.away.push([s.request, s.memberAway]);
      return { by: null, tried: [{ by: 'gemini-member', error: s.memberAway }] };
    },
    fieldReview: async () => ({ verdict: 'pivot', reason: '需要确认角度', papers: 1 }) });
  docs.heldWork = { has: id => w.held.has(id) };
  const floors = { floorOf: (folder, request) => (folder === project ? { id: floorOf(request), template: 'survey' } : null),
    say: (folder, floor, m) => w.said.push([floor, m.request, m.text]) };
  w.open = () => new GeminiMemberSurveys({ dir, port: 0, now: () => w.time, documents: docs, floors, switched: (...a) => w.switched.push(a) });
  w.service = w.open();
  t.after(async () => { await w.service.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const http = async (route, body, token) => {
    const res = await fetch('http://127.0.0.1:' + w.service.status().port + '/v1/' + route, { method: 'POST',
      headers: { Origin: 'chrome-extension://' + 'c'.repeat(32), 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body) });
    const json = await res.json();
    assert.ok(res.ok, JSON.stringify(json));
    return json;
  };
  const { code } = await w.service.pair();
  w.token = (await http('pair', { code })).token;
  w.next = async () => (await http('next', {}, w.token)).job;
  w.event = async (job, type, more = {}) => { await http('event', { id: job.id, type, ...more }, w.token); await w.settle(); };
  w.settle = async () => { for (let i = 0; i < 12; i++) await flush(); };
  w.ask = async id => { docs.create(project, id, 'survey', QUESTION); await docs.start(id); await w.settle(); };
  w.doc = id => docs.get(id);
  w.went = id => assert.deepEqual([w.doc(id).deep.status, w.doc(id).field?.status, w.service.bridge.job(project, id)?.phase ?? 'never sent'],
    ['none', 'asked', w.service.bridge.job(project, id) ? 'skipped' : 'never sent'], id + ' went on to the papers');
  for (const id of ids) await w.ask(id);
  return w;
}

test('a changed page: the survey goes on by itself, said once, and the others do not run into it', async t => {
  const w = await setup(t, ['a', 'b', 'c']);
  await w.event(await w.next(), 'blocked', { reason: MODE });
  for (const id of ['a', 'b', 'c']) w.went(id);
  assert.deepEqual(w.said, [['f-0123456789ab', 'a', LIGHT]], 'one line for the floor, not one for each survey');
  assert.deepEqual(w.switched, [], 'the line about a browser that did not open would not be true');
  assert.ok(w.away.every(([, words]) => words.includes(MODE)), 'the report says why');
  assert.ok(!w.states.some(([, state]) => state === 'blocked'), 'nothing ever waited for the person, so nothing was notified');
  assert.equal(await w.next(), null);
  // a new one while it cools: never sent, no second line
  await w.ask('d');
  w.went('d');
  assert.equal(w.service.bridge.job(w.project, 'd'), null);
  assert.equal(w.said.length, 1);
  // half an hour later it is tried again, and told again if it still does not work
  w.time += 31 * 60000;
  await w.ask('e');
  const job = await w.next();
  assert.equal(w.doc('e').deep.job, job.id);
  await w.event(job, 'blocked', { reason: MODE });
  w.went('e');
  assert.deepEqual(w.said.at(-1), ['f-0123456789ab', 'e', LIGHT]);
  assert.equal(w.said.length, 2);
});

test('only signing in and the human check wait for the person; every other reason goes on', async t => {
  const waits = [];
  for (const [kind, reason] of Object.entries(notes)) {
    const w = await setup(t);
    await w.event(await w.next(), 'blocked', { reason });
    if (w.doc('survey1').deep.memberState === 'blocked') { waits.push(kind); assert.deepEqual(w.said, []); } else w.went('survey1');
  }
  assert.deepEqual(waits, ['signin', 'challenge']);
});

test('connecting again tries Gemini at once, before the half hour is over', async t => {
  const w = await setup(t);
  await w.event(await w.next(), 'blocked', { reason: notes.quota });
  w.went('survey1');
  await w.service.pair();
  await w.ask('again');
  assert.equal((await w.next()).id, w.doc('again').deep.job);
});

test('waiting for a sign-in: one survey asks, the ones behind it wait quietly; retry lets them all on', async t => {
  const w = await setup(t, ['a', 'b']);
  await w.event(await w.next(), 'blocked', { reason: notes.signin });
  assert.equal(await w.next(), null, 'the second would only meet the same page');
  await w.settle();
  assert.equal(w.doc('a').deep.memberState, 'blocked');
  assert.deepEqual([w.doc('b').deep.memberState, /登录/.test(w.doc('b').deep.reason)], ['running', true]);
  const before = w.states.length;
  for (let i = 0; i < 5; i++) { await w.next(); w.service.refresh(); await w.settle(); }
  assert.equal(w.states.length, before, 'the same reason is written, and so notified, once');
  await w.service.retry(w.project, 'a');
  await w.settle();
  assert.equal((await w.next()).id, w.doc('a').deep.job);
});

test('skipping the one that waits for a sign-in: the ones behind it do not ask for the same thing again', async t => {
  const w = await setup(t, ['a', 'b']);
  await w.event(await w.next(), 'blocked', { reason: notes.signin });
  w.service.skip(w.project, 'a');
  await w.settle();
  assert.equal(w.doc('a').deep.skipped, true);
  w.went('b');
  assert.deepEqual(w.said, [['f-0123456789ab', 'b', LIGHT]]);
});

test('research already under way in Gemini: only that report is given up, said as it is; the page is not blamed', async t => {
  const w = await setup(t, ['a', 'b']), job = await w.next(), url = 'https://gemini.google.com/app/testing123';
  await w.event(job, 'prepared');
  await w.event(job, 'started', { url });
  await w.event(job, 'blocked', { reason: notes.report, url });
  w.went('a');
  assert.match(w.said[0][2], /报告没能自动带回，已自动改用常规文献检索继续/);
  assert.equal((await w.next()).id, w.doc('b').deep.job);
});

test('work the person stopped stays stopped; one left waiting by an older version goes on when the app opens', async t => {
  const w = await setup(t);
  const job = await w.next();
  w.held.add('survey1');
  await w.event(job, 'blocked', { reason: MODE });
  assert.deepEqual([w.doc('survey1').deep.status, w.said], ['waiting', []]);
  w.held.delete('survey1');
  await w.service.close();
  w.service = w.open();
  await w.service.startIfPaired();
  await w.settle();
  w.went('survey1');
  assert.equal(w.said.length, 1);
});

// ---- 卡片 ----
const item = { id: 'i', kind: 'gemini-member-report', project: 'p', projectName: 'P', request: 'survey1', label: 'Gemini 会员调研暂时无法继续，请在电脑上查看原因', text: '比较轨迹误差' };
test('the card on the first page and the island skips with one tap; where a tap cannot do it, no such button is shown', () => {
  const [card] = pending.homeCards([item], [], { direct: true });
  assert.deepEqual(card.options.map(o => [o.label, o.act.do]), [['跳过会员报告，继续查论文', 'member-skip'], ['去处理', 'open']]);
  assert.equal(card.recommended, 0);
  for (const other of [pending.homeCards([item], [], { phone: true })[0], ...pending.cleanCards(pending.cardsFor([item]))]) {
    assert.deepEqual(other.options.map(o => o.act), [{ do: 'open' }]);
    assert.match(other.why, /跳过 Gemini/, 'and it says what to say instead');
  }
});

test('that tap reaches member-skip through main.js and the page (both read as they are shipped)', async t => {
  const main = fs.readFileSync(path.join(__dirname, '../src/main.js'), 'utf8'), page = fs.readFileSync(path.join(__dirname, '../src/renderer/app.js'), 'utf8');
  const entry = /^\s*'member-skip': (async [^\n]+),$/m.exec(main)?.[1];
  assert.ok(entry, 'in the run table of card-actions');
  assert.match(/const CARD_ACTS = new Set\(\[([^\]]+)\]/.exec(page)[1], /'member-skip'/);
  const w = await setup(t);
  await w.event(await w.next(), 'blocked', { reason: notes.signin });
  const building = { documentAction: async (p, request, action) => { assert.equal(action, 'member-skip'); w.service.skip(p.folder, request); } };
  const { act } = require('../src/card-actions').register({ handle() {}, touched: () => true, asks: () => [], say() {}, folderFor: () => w.project, owns: async () => true,
    run: { 'member-skip': vm.runInNewContext('(' + entry + ')', { building, path }) } });
  const [card] = pending.homeCards([item], [], { direct: true });
  assert.equal((await act({ project: 'p', request: 'survey1', act: card.options[0].act })).how, 'done');
  await w.settle();
  assert.equal(w.doc('survey1').deep.skipped, true);
  assert.equal(w.doc('survey1').field.status, 'asked');
});

// ---- 总管和楼层对话 ----
const say = (reply, action) => '<<<REPLY\n' + reply + '\nREPLY>>>\n<<<COORD_JSON\n' + JSON.stringify(action) + '\nCOORD_JSON>>>';
async function talk(t, answer, ids = ['survey1'], { block = notes.signin } = {}) {
  const w = await setup(t, ids), folder = w.project, noop = () => {};
  if (block) await w.event(await w.next(), 'blocked', { reason: block });
  const requests = [...ids.map(id => ({ id, text: '调研 ' + id })), { id: 'build1', text: '设置页' }];
  const floor = { id: 'f-0123456789ab', name: '调研层', template: 'survey', chat: [] };
  const projectStore = new ProjectStore(path.join(w.dir, 'projects.json'));
  Object.assign(w, { sent: [], actions: [], prompts: [], stages: [], floor, projectStore });
  const services = {
    path, settings: { projects: [folder] }, coordinator, projectStore, doing: require('../src/doing'), intents: require('../src/assistant-intents'), snooze: require('../src/request-snooze'),
    pendingCards: pending, floorTalk: require('../src/floor-talk'),
    building: { documents: w.docs, research: null, experts: { data: {}, projectLabel: noop }, early: { preference: noop }, offices: { job: () => ({ provider: 'kimi' }) },
      documentAction: async (p, request, action) => { w.actions.push([request, action]); if (action === 'member-skip') w.service.skip(p.folder, request); else await w.service.retry(p.folder, request); },
      floors: { data: { projects: { [folder]: { floors: [floor] } } }, list: () => [floor], floor: () => floor, floorOf: () => floor, say: (_f, _id, m) => { const x = { id: 'm' + floor.chat.length, ...m }; floor.chat.push(x); return x; } } },
    projectHubView: noop, appState: noop, send: (...a) => w.sent.push(a), calmNotify: noop, tellPhone: noop, ideas: { pending: noop }, projectId: noop,
    across: { names: () => [], directory: noop }, handover: noop, openForRouting: (_f, all) => all, floorFor: () => 'f-0123456789ab',
    callIn: async () => requests, projectOverview: async () => ({ requests, overview: { buckets: {} } }), agents: () => [], floorLevel: () => 1, realFloor: () => floor,
    coordinatorJobFor: () => (answer === null ? null : { provider: 'kimi' }), quickFloorJob: () => (answer === null ? null : { provider: 'kimi' }), providers: { provider: () => ({ name: 'Kimi' }), PROVIDERS: [] }, coordRunning: new Set(), teamRules: () => [],
    listProjectFilesShallow: () => [], prState: noop, projectBrief: () => ({ floors: [] }), memory: { matchGotchas: () => [] }, guideExperts: { guidance: () => ({}) },
    stopWork: { standing: () => '' }, stopReasons: { text: async () => '', plain: async () => '' }, stopDecision: async (_f, _s, d) => d, serverless: () => [],
    chatReferenceOptions: () => ({}), secretOf: noop, replyWithRelay: async (job, _next, run) => ({ job, value: await run(job) }),
    spoken: (p, d) => ({ text: p + d.reply }), standInWords: () => '', goAhead: noop, pendingCardsOf: async () => ({ cards: [], total: 0 }), pendingScopeOf: async () => ({ missing: true }),
    meant: async () => false,
    runAI: async (_id, prompt) => { w.prompts.push(prompt); return { tail: [answer].flat()[Math.min(w.prompts.length, [answer].flat().length) - 1] }; },
  };
  if (answer === null) services.building.offices.job = () => null;
  const engine = require('../src/core/engine').create(services);
  w.turn = (text, at = null) => require('../src/doing').track(x => w.stages.push(x.words), () => engine.processTurn({ name: '验证', folder }, text, null, at, null, null));
  w.notes = () => projectStore.supplementContext(folder, 'survey1');
  return w;
}

test('「跳过 Gemini」 said to the 总管: the AI is told how, the wait really ends, and the page is refreshed', async t => {
  const w = await talk(t, say('好，不等它了。', { action: 'skip_member_survey', target_request_id: 'survey1' }));
  const { reply } = await w.turn('跳过 Gemini');
  await w.settle();
  assert.match(w.prompts[0], /调研在等 Gemini 会员报告[\s\S]*\[survey1\][\s\S]*skip_member_survey/);
  assert.deepEqual(w.actions, [['survey1', 'member-skip']]);
  assert.deepEqual([w.doc('survey1').deep.skipped, w.doc('survey1').field.status], [true, 'asked']);
  assert.match(reply.text, /^好，不等它了。\n\n已经跳过 Gemini 会员报告，「调研 survey1」/);
  assert.equal(reply.route, undefined, 'no 「补进了 1F 调研层」 under it');
  assert.equal(w.notes(), '');
  assert.ok(w.sent.some(([name, x]) => name === 'floors:changed' && x.request === 'survey1'));
});

test('the AI writes it as a note, or only says it: it is done all the same, and never called 「补进」', async t => {
  const route = { action: 'route_existing', target_request_id: 'survey1', instruction: '跳过 Gemini 会员报告，切回常规检索继续' };
  for (const [said, answer] of [['跳过 Gemini', say('已补进调研层。', route)], ['那个网页的就算了', say('已补进调研层。', route)],
    ['不等 Gemini 了，直接查论文', say('好，已经跳过 Gemini，接着查论文。', { action: 'answer' })]]) {
    const w = await talk(t, answer), { reply } = await w.turn(said);
    await w.settle();
    assert.deepEqual(w.actions, [['survey1', 'member-skip']], said);
    assert.equal(w.doc('survey1').deep.skipped, true, said);
    assert.doesNotMatch(reply.text, /补进/, said);
    assert.equal(w.notes(), '', said);
  }
});

test('picking 「切回常规检索继续」 on a question of the 总管 is the same', async t => {
  const w = await talk(t, say('好，已补进去。', { action: 'route_existing', target_request_id: 'survey1', instruction: '按用户的选择继续' }));
  await w.turn(require('../src/coordinator-choice').words({ question: 'Gemini 卡住了，怎么办？', options: [{ label: '切回常规检索继续', consequence: '少一份报告，马上接着查' }, { label: '再等等' }] }, 0));
  await w.settle();
  assert.equal(w.doc('survey1').deep.skipped, true);
});

test('what else was asked for in the same breath is kept for the survey', async t => {
  const w = await talk(t, say('好。', { action: 'skip_member_survey', target_request_id: 'survey1', instruction: '跳过 Gemini，重点看 2024 年以后的 PRISMA review' }));
  const { reply } = await w.turn('跳过 Gemini，重点看 2024 年以后的 PRISMA review');
  await w.settle();
  assert.match(w.notes(), /重点看 2024 年以后的 PRISMA review/);
  assert.doesNotMatch(w.notes(), /跳过/);
  assert.match(w.doc('survey1').feedback || JSON.stringify(w.doc('survey1').userNotes), /2024/);
  assert.match(reply.text, /你另外说的也记进去了/);
  assert.equal(w.doc('survey1').deep.skipped, true);
});

test('said on the floor itself, with no AI, or asking Gemini to try again', async t => {
  const floor = await talk(t, say('已补进。', { action: 'route_existing', target_request_id: 'survey1', instruction: '跳过 Gemini' }));
  await floor.turn('跳过 Gemini', 'f-0123456789ab');
  assert.match(floor.prompts[0], /skip_member_survey/);
  assert.match(floor.floor.chat.at(-1).text, /^已经跳过 Gemini 会员报告/);
  assert.equal(floor.floor.chat.at(-1).landed, undefined);
  assert.equal(floor.doc('survey1').deep.skipped, true);
  const off = await talk(t, null);
  assert.match((await off.turn('跳过 Gemini')).reply.text, /^已经跳过/);
  const again = await talk(t, say('好，再试一次。', { action: 'retry_member_survey', target_request_id: null }));
  await again.turn('我登录好了，让 Gemini 再试一次');
  await again.settle();
  assert.deepEqual([again.actions, again.doc('survey1').deep.memberState], [[['survey1', 'member-retry']], 'running']);
});

test('what did not happen is said as it is; a sentence about something else skips nothing', async t => {
  const fails = await talk(t, say('好，跳过了。', { action: 'skip_member_survey', target_request_id: 'survey1' }));
  fails.service.skip = () => { throw new Error('这份调研已经变更'); };
  assert.equal((await fails.turn('跳过 Gemini')).reply.text, '「调研 survey1」没能跳过：这份调研已经变更。');
  const none = await talk(t, say('好，跳过了。', { action: 'skip_member_survey' }), ['survey1'], { block: MODE });
  assert.match((await none.turn('跳过 Gemini')).reply.text, /^现在没有调研在等/);
  for (const [said, answer] of [['跳过 Gemini 会怎么样？', say('跳过的话少一份报告。', { action: 'answer' })], ['先别跳过 Gemini', say('好，不跳过 Gemini。', { action: 'answer' })],
    ['给设置页加一个跳过 Gemini 的按钮', say('好。', { action: 'route_existing', target_request_id: 'build1', instruction: '加一个跳过 Gemini 的按钮' })]]) {
    const w = await talk(t, answer);
    await w.turn(said);
    assert.deepEqual([w.actions, w.doc('survey1').deep.status], [[], 'waiting'], said);
  }
});

test('several wait: all of them on the AI\'s word, or the person is asked which', async t => {
  const all = await talk(t, say('好，都跳过。', { action: 'skip_member_survey', target_request_id: null }), ['survey1', 'survey2']);
  const { reply } = await all.turn('Gemini 的全都跳过');
  await all.settle();
  for (const id of ['survey1', 'survey2']) assert.equal(all.doc(id).deep.status, 'none', id);
  assert.doesNotMatch(reply.text, /没能/);
  const which = await talk(t, null, ['survey1', 'survey2']);
  assert.match((await which.turn('跳过 Gemini')).reply.text, /有 2 份调研[\s\S]*哪一份/);
  assert.equal(which.actions.length, 0);
});

test('while the 总管 thinks, the line says which step it is on, and which record it reads', async t => {
  const w = await talk(t, ['<<<PROJECT_QUERY\n{"tool":"project_list","path":"chat"}\nPROJECT_QUERY>>>', say('都在做。', { action: 'answer' })], ['survey1'], { block: null });
  const heard = [], doing = require('../src/doing'), original = doing.say;
  doing.say = words => { heard.push(words); return original(words); };
  t.after(() => { doing.say = original; });
  await w.turn('调研做到哪一步、为什么这么久，给我讲讲');
  const at = words => heard.indexOf(words);
  const order = ['正在读项目当前楼层与任务', '正在核对卡住的待办', '正在整理给你的方案与选项', '资料查到了，正在接着整理'].map(at);
  assert.ok(order.every((n, i) => n >= 0 && (!i || n > order[i - 1])), heard.join(' | '));
  assert.ok(!heard.includes('在想怎么回你'));
});

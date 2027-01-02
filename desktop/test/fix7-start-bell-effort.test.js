'use strict';
// 2027-01-02 实机的三处收尾：
//   1. 「现在就开始」 真的开工：总管和楼层的 AI 写 start_request，软件去建研究 / 文稿并开跑，开成没有都照实说，不再挂「补进了 2F」。
//   2. 左侧铃铛：点一下打开待处理清单，再点关上（真的浏览器里点；没装 Chrome 的电脑上跳过，并说明）。
//   3. 没带思考强度的 Codex 调用：发出去的和记下来的是同一档；不分强度的厂商照旧是空的。
// 楼层、研究、文稿、对话入口都是真的，只有 AI 是假的。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const coordinator = require('../src/coordinator');
const floorTalk = require('../src/floor-talk');
const { ProjectStore } = require('../src/project-store');

const say = (reply, action) => '<<<REPLY\n' + reply + '\nREPLY>>>\n<<<COORD_JSON\n' + JSON.stringify(action) + '\nCOORD_JSON>>>';
const start = (id, instruction = null) => say('好，现在就开始。', { action: 'start_request', target_request_id: id, instruction });

// floors: [{ template, state?, requests: [id], ...more }], from the ground up. ais: [] is a computer with no AI connected.
function setup(t, floors, { answer, ais = ['claude', 'codex'] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-start-')), folder = path.join(root, 'p'), noop = () => {};
  fs.mkdirSync(folder);
  const ids = floors.flatMap(f => f.requests || []), requests = ids.map(id => ({ id, text: '任务 ' + id, status: 'pending' }));
  const asked = [], sent = [], calls = [], released = [], projectStore = new ProjectStore(path.join(root, 'projects.json'));
  const leave = new AbortController();
  const building = require('../src/floor-actions').register({ handle() {}, dataDir: path.join(root, 'd'), projectInfo: () => ({ folder }), fetcher: async () => { throw new Error('offline'); },
    expertServices: { offline: () => true, supplements: (where, id) => projectStore.supplementContext(where, id, { forAI: true }) },
    settings: { roles: { plan: 'claude' }, projects: [folder], notesVault: () => null }, agents: () => ais.map(id => ({ id })), critic: id => ais.find(x => x !== id) || null, secretOf: () => null,
    send: noop, notify: noop, backend: () => ({ request: async (name, args) => (name === 'request.get' ? requests.find(r => r.id === args.request) : requests) }),
    quickAnswer: async () => null,
    runAI: (id, prompt, o) => { asked.push({ id, prompt, step: o.activity?.step, request: o.activity?.request });
      return new Promise((_, no) => { const end = () => no(Object.assign(new Error('已停下'), { aborted: true })); for (const s of [o.signal, leave.signal]) if (s?.aborted) end(); else s?.addEventListener('abort', end, { once: true }); }); } });
  t.after(async () => {
    for (const id of ids) { building.research.stop(id); building.documents.stop(id); }
    leave.abort();
    await Promise.all(ids.flatMap(id => [building.research.pause(id), building.documents.pause(id)])).catch(noop);
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  });
  // the requests stand on their floors and nothing of them was begun: what an interrupted start leaves behind
  building.floors.add(folder, floors.map(f => ({ template: f.template, goal: f.goal || '' })));
  const made = building.floors.data.projects[folder].floors.filter(f => f.template !== 'build' || floors.some(x => x.template === 'build')).slice(-floors.length);
  floors.forEach((f, i) => { Object.assign(made[i], { state: 'active', ...f, name: made[i].name, id: made[i].id, requests: f.requests || [] }); });
  building.floors.save();
  for (const [what, on] of [['research', building.research], ['documents', building.documents]]) for (const name of ['create', 'start']) {
    const real = on[name];
    on[name] = function (...args) { calls.push(what + '.' + name); return real.apply(this, args); };
  }
  const floorOf = id => building.floors.data.projects[folder].floors.find(f => f.id === id) || null;
  const services = {
    path, settings: { projects: [folder] }, coordinator, projectStore, floorTalk, building, doing: require('../src/doing'), intents: require('../src/assistant-intents'), snooze: require('../src/request-snooze'),
    pendingCards: require('../src/pending-cards'), projectHubView: noop, appState: noop, send: (...a) => sent.push(a), calmNotify: noop, tellPhone: noop, ideas: { pending: noop }, projectId: noop,
    across: { names: () => [], directory: noop }, handover: noop, openForRouting: (_f, all) => all, floorFor: (_f, id) => building.floors.floorOf(folder, id)?.id || null,
    callIn: async () => requests, projectOverview: async () => ({ requests, overview: { buckets: {} } }), agents: () => [], floorLevel: (_f, f) => made.indexOf(floorOf(f.id)) + 1, realFloor: (_f, id) => floorOf(id),
    coordinatorJobFor: () => ({ provider: 'kimi' }), quickFloorJob: () => ({ provider: 'kimi' }), providers: { provider: () => ({ name: 'Kimi' }), PROVIDERS: [] }, coordRunning: new Set(), teamRules: () => [],
    listProjectFilesShallow: () => [], prState: noop, projectBrief: () => ({ floors: [] }), memory: { matchGotchas: () => [] }, guideExperts: { guidance: () => ({}) },
    stopWork: { standing: () => '', live: () => false, resume: async (_f, where) => { calls.push('resume:' + where.request + ':' + (where.note || '')); return { did: true, text: '接着做了：「任务」。' }; } },
    stopReasons: { text: async () => '', plain: async () => '' }, stopDecision: async (_f, _s, d) => d, serverless: () => [], chatReferenceOptions: () => ({}), secretOf: noop,
    replyWithRelay: async (job, _next, run) => ({ job, value: await run(job) }), spoken: (p, d) => ({ text: p + d.reply }), standInWords: () => '', goAhead: id => released.push(id),
    pendingCardsOf: async () => ({ cards: [], total: 0 }), pendingScopeOf: async () => ({ missing: true }), meant: async () => false,
    runAI: async (_id, prompt) => { asked.push({ talk: true, prompt }); return { tail: answer }; },
  };
  const engine = require('../src/core/engine').create(services);
  const talk = (text, at = null) => engine.processTurn({ name: '验证', folder }, text, null, at, null, null);
  return { building, folder, calls, sent, asked, released, floors: made, projectStore, talk, prompt: () => asked.find(x => x.talk).prompt,
    notes: id => projectStore.supplementContext(folder, id) };
}
const SAID = '那就现在就开始吧';

// ---- 1. 开工是 AI 写出来的动作 ----
test('the 总管 and the floors are offered start_request, told not to route a start, and what was never begun is listed', async t => {
  for (const prompt of [coordinator.coordinatorPrompt({ projectName: 'p', rollingContext: '', userMessage: SAID }),
    floorTalk.floorPrompt({ projectName: 'p', floor: { id: 'f', name: '研究层', template: 'research' }, open: [], userMessage: SAID })]) {
    assert.match(prompt, /"start_request"[\s\S]*target_request_id[\s\S]*instruction/);
    assert.match(prompt, /不要用 "route_existing" 去启动没开工的任务/);
    assert.match(prompt, /"action":"answer \| [^"]*start_request/);
  }
  const d = coordinator.parseCoordinatorOutput(start('lab', '先跑小样本'));
  assert.deepEqual([d.action, d.targetRequestId, d.instruction], ['start_request', 'lab', '先跑小样本']);
  assert.equal(floorTalk.parseFloorOutput(start('lab'), [{ id: 'lab' }], { template: 'research' }).targetRequestId, 'lab');
  const lost = floorTalk.parseFloorOutput(start('else'), [{ id: 'lab' }], { template: 'research' });
  assert.deepEqual([lost.action, lost.targetRequestId], ['start_request', null], 'never another request, and never turned into a plain 「开始了」');
  const w = setup(t, [{ template: 'research', requests: ['lab'] }], { answer: say('还没开工。', { action: 'answer' }) });
  await w.talk(SAID);
  assert.match(w.prompt(), /【还没开工】[\s\S]*\[lab\] 任务 lab（1F /);
  assert.deepEqual(w.calls, [], 'the words alone start nothing: only the action does');
});

test('said to the 总管: a study with no state at all is created and started, and nothing says 「补进了」', async t => {
  const w = setup(t, [{ template: 'survey', state: 'done', handoff: '推荐离线评测', requests: [] }, { template: 'research', requests: ['lab'] }], { answer: start('lab', '先用公开数据集') });
  assert.equal(w.building.research.get('lab'), null);
  const { reply } = await w.talk(SAID);
  assert.deepEqual(w.calls, ['research.create', 'research.start']);
  assert.equal(w.building.research.running('lab'), true);
  assert.match(w.building.research.get('lab').stairs, /推荐离线评测/, 'what came up the stairs is in it');
  assert.match(w.notes('lab'), /先用公开数据集/);
  assert.ok(w.asked.some(x => x.request === 'lab' && /先用公开数据集/.test(x.prompt)), 'the AI that drafts the roadmap reads it');
  assert.match(reply.text, /^好，现在就开始。\n\n「任务 lab」（2F [^）]+）已经开工，正在拟实验路线图/);
  assert.doesNotMatch(reply.text, /补进/);
  assert.deepEqual([reply.kind, reply.route.requestId, reply.route.landed], ['route', 'lab', undefined]);
  assert.deepEqual(w.released, ['lab']);
  assert.ok(w.sent.some(([name, x]) => name === 'floors:changed' && x.request === 'lab'));
});

test('said on 2F itself: the same, and no 「补进了 2F」 under the answer', async t => {
  const w = setup(t, [{ template: 'survey', state: 'done', requests: [] }, { template: 'research', requests: ['lab'] }], { answer: start('lab') });
  const { floorReply } = await w.talk(SAID, w.floors[1].id);
  assert.deepEqual(w.calls, ['research.create', 'research.start']);
  assert.equal(w.building.research.running('lab'), true);
  assert.match(floorReply.text, /已经开工/);
  assert.equal(floorReply.landed, undefined);
  assert.equal(floorReply.request, 'lab');
  assert.equal(w.notes('lab'), '', 'nothing was asked besides: nothing is written into it');
});

test('a study that was made but never got its roadmap is started too; one that runs is left alone', async t => {
  const w = setup(t, [{ template: 'research', requests: ['lab'] }], { answer: start('lab') });
  w.building.research.create('lab', w.folder, '任务 lab');
  w.calls.length = 0;
  await w.talk(SAID);
  assert.deepEqual(w.calls, ['research.start']);
  assert.equal(w.building.research.running('lab'), true);
  w.calls.length = 0;
  const { reply } = await w.talk(SAID);
  assert.deepEqual(w.calls, []);
  assert.match(reply.text, /^「任务 lab」已经在做了，不用再启动。/);
});

test('a report and a manuscript start the same way', async t => {
  for (const [template, words] of [['survey', /正在查资料/], ['writing', /正在动笔/]]) {
    const w = setup(t, [{ template, requests: ['doc'] }], { answer: start('doc') }), { reply } = await w.talk(SAID);
    assert.deepEqual(w.calls.slice(0, 2), ['documents.create', 'documents.start'], template);
    assert.equal(w.building.documents.running('doc'), true, template);
    assert.match(reply.text, words);
  }
});

test('a floor still bare is opened first; one that waits for the floor below is not, and the reason is said', async t => {
  const open = setup(t, [{ template: 'research', state: 'shell', requests: ['lab'] }], { answer: start('lab') });
  await open.talk(SAID);
  assert.equal(open.floors[0].state, 'active');
  assert.equal(open.building.research.running('lab'), true);
  const waits = setup(t, [{ template: 'survey', requests: [] }, { template: 'research', state: 'shell', seed: 'lab', requests: ['lab'] }], { answer: start('lab') });
  const { reply } = await waits.talk(SAID);
  assert.deepEqual([waits.floors[1].state, waits.calls], ['shell', []]);
  assert.equal(reply.text, '「任务 lab」还没有启动：这一层已有首条需求，下层交付后会自动开工。');
});

test('with no AI to take it, or a start that fails, it is never called started', async t => {
  const none = setup(t, [{ template: 'research', requests: ['lab'] }], { answer: start('lab'), ais: [] });
  const { reply } = await none.talk(SAID);
  assert.equal(none.building.research.running('lab'), false);
  assert.match(reply.text, /^「任务 lab」还没有启动：现在没有能接手的 AI/);
  const fails = setup(t, [{ template: 'research', requests: ['lab'] }], { answer: start('lab') });
  fails.building.placed = async () => { throw new Error('磁盘满了'); };
  assert.equal((await fails.talk(SAID)).reply.text, '「任务 lab」还没有启动：磁盘满了。');
});

test('paused by the person, waiting for their answer, on a build floor, or no such request: each is told as it is', async t => {
  const w = setup(t, [{ template: 'build', requests: ['page'] }, { template: 'research', requests: ['lab'] }], { answer: start('lab', '换小模型') });
  w.building.research.create('lab', w.folder, '任务 lab');
  w.building.research.heldWork = { has: id => id === 'lab', get: () => ({}), release() {} };
  w.calls.length = 0;
  assert.match((await w.talk(SAID)).reply.text, /接着做了/);
  assert.deepEqual(w.calls, ['resume:lab:换小模型'], '「继续」 is what goes on with it, with what was said besides');
  const asks = setup(t, [{ template: 'research', requests: ['lab'] }], { answer: start('lab') });
  asks.building.research.create('lab', asks.folder, '任务 lab');
  asks.building.research.save({ ...asks.building.research.get('lab'), roadmap: { goal: 'x', thresholds: [] }, confirmed: true, status: 'waiting', ask: { kind: 'choose', words: '下一轮做哪个？' } });
  asks.calls.length = 0;
  assert.match((await asks.talk(SAID)).reply.text, /^「任务 lab」现在没有在跑：它在等你拿主意：下一轮做哪个？/);
  assert.deepEqual(asks.calls, []);
  const build = setup(t, [{ template: 'build', requests: ['page'] }], { answer: start('page') });
  assert.match((await build.talk(SAID)).reply.text, /还没有启动：它在开发层，要先有大纲/);
  const lost = setup(t, [{ template: 'research', requests: ['a', 'b'] }], { answer: start('nope') });
  assert.match((await lost.talk(SAID)).reply.text, /^还没有启动：没对上你说的是哪一条。没开工的有「任务 a」、「任务 b」/);
  assert.deepEqual(lost.calls, []);
});

test('route_existing on a request that was never begun: kept as a note, said to be not started, no 「补进了」', async t => {
  const route = say('已补进研究层，现在就开始。', { action: 'route_existing', target_request_id: 'lab', instruction: '现在开始' });
  const w = setup(t, [{ template: 'research', requests: ['lab'] }], { answer: route });
  const { reply } = await w.talk('研究那条，现在开始做起来吧');
  assert.equal(w.building.research.get('lab'), null);
  assert.deepEqual(w.calls, []);
  assert.match(w.notes('lab'), /现在开始/);
  assert.match(reply.text, /「任务 lab」还没有启动。要现在开始，跟我说一声就开工。$/);
  assert.equal(reply.route.landed, undefined);
  const floor = await w.talk('研究那条，现在开始做起来吧', w.floors[0].id);
  assert.match(floor.floorReply.text, /还没有启动/);
  assert.equal(floor.floorReply.landed, undefined);
  // one that was begun still takes the words, and says where they went
  w.building.research.create('lab', w.folder, '任务 lab');
  assert.equal((await w.talk('研究那条，改用小模型跑')).reply.route.landed, true);
});

// ---- 2. 铃铛 ----
test('the bell is not among the buttons that get a second press handler, and an open sheet keeps the capsule', () => {
  const app = fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', 'app.js'), 'utf8');
  assert.doesNotMatch(/const isleOpeners = \[[^\]]*\]/.exec(app)[0], /rail-bell/, 'outline-work-view.js toggles each of them: with the bell in it one press opened the sheet and closed it again');
  const had = Object.getOwnPropertyDescriptor(globalThis, 'window');
  globalThis.window = {};
  try {
    const Isle = require('../src/renderer/isle'), pop = { hidden: false }, chip = { hidden: true };
    const root = { hidden: true, classList: { contains: () => false, toggle() {} }, querySelector: () => ({}),
      querySelectorAll: q => (/attention-pop$/.test(q) ? [pop] : /:not/.test(q) ? [] : [chip]) };
    Isle.sync(root);
    assert.equal(root.hidden, false);
    pop.hidden = true;
    Isle.sync(root);
    assert.equal(root.hidden, true, 'closed again with nothing on it: no empty capsule is left standing');
  } finally { if (had) Object.defineProperty(globalThis, 'window', had); else delete globalThis.window; }
});

function page() {   // runs in the page: the app's own front end with a made-up project behind it
  const w = { held: [], items: [], on: {}, went: [] };
  window.w = w;
  const project = () => ({ cityId: 'a', folder: '/demo/a', name: '城市热岛调研', current: true, items: [{ id: 'r1', text: '热岛成因综述' }],
    brief: { waiting: w.items.length, working: 0, floors: [{ id: 'f1', level: 1, name: '调研层', template: 'survey', state: 'active', rooms: [{ id: 'r1', text: '热岛成因综述', need: false, running: false, done: false, paused: w.held.includes('r1') }] }] } });
  const known = {
    state: async () => ({ project: { folder: '/demo/a', name: '城市热岛调研' }, providers: [{ id: 'claude', name: 'Claude', chosen: true, ready: true, account: '', strengths: [] }], roles: [], rules: [], preferences: [], gotchas: [], customRoles: [], publicRoles: [], permits: [], audits: [],
      available: [], starters: [], critics: [], critiquingNow: [], usage: {}, usageKinds: [], bill: null, handsOff: 'watch', active: [], troubles: [] }),
    listRequests: async () => [], listFloors: async () => ({ floors: [], templates: {}, lobby: [] }), projectHub: async () => ({ folder: '/demo/a', brief: {}, messages: [] }), status: async () => ({ plain: '' }), backstage: async () => [],
    listProjects: async () => ({ projects: [project()], district: { name: '小区', items: w.items, cards: [] } }),
    goOnRequest: async id => { w.went.push(id); w.held = []; return { did: true, asks: 0, text: '' }; }, attentionSeen: async () => null, listUpdates: async () => [], isleDesk: async () => {}, isleActed: async () => {},
  };
  window.superAgent = new Proxy(known, { get: (o, k) => (k in o ? o[k] : /^on[A-Z]/.test(k) ? cb => { w.on[k] = cb; } : async () => null) });
}
test('a real press on the bell opens what waits and the next one closes it, over the other pages too', { timeout: 120000 }, async t => {
  let chromium;
  try { ({ chromium } = require('playwright')); } catch { t.skip('playwright is not installed here'); return; }
  const own = process.env.PW_CHROMIUM;
  const browser = await chromium.launch(own ? { executablePath: own, args: ['--no-sandbox'] } : { channel: 'chrome', args: ['--no-sandbox'] }).catch(error => {
    if (own || !/not found|Executable doesn't exist/i.test(error.message)) throw error;
    return null;
  });
  if (!browser) { t.skip('no Chrome on this computer'); return; }
  t.after(() => browser.close());
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  for (const scheme of ['light', 'dark']) {
    const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: scheme, bypassCSP: true });
    const p = await context.newPage(), errors = [], bell = p.locator('#rail-bell'), pop = p.locator('#attention-pop');
    p.setDefaultTimeout(15000);
    p.on('pageerror', e => errors.push(e.message));
    const tell = v => p.evaluate(v => { Object.assign(w, v); w.on.onFloorsChanged?.({ folder: '/demo/a' }); }, v);
    const calm = () => p.waitForFunction(() => !document.getElementById('isle').classList.contains('flaring'));
    const how = () => p.evaluate(() => { const b = document.getElementById('rail-bell'); return { open: !document.getElementById('attention-pop').hidden, isle: !document.getElementById('isle').hidden, on: b.classList.contains('on'), expanded: b.getAttribute('aria-expanded') }; });
    const OPEN = { open: true, isle: true, on: true, expanded: 'true' };
    const closed = async why => { const now = await how(); assert.deepEqual([now.open, now.on, now.expanded], [false, false, 'false'], why); };
    // the sheet has unfolded (its clip-path springs open) and stands on top, to the eye and to the pointer: no page lies over it
    const onTop = why => p.waitForFunction(() => {
      const r = document.getElementById('attention-pop').getBoundingClientRect();
      return r.height > 40 && Boolean(document.elementFromPoint(r.left + r.width / 2, r.top + r.height - 20)?.closest('#isle'));
    }, null, { timeout: 3000 }).catch(error => { throw new Error('the open sheet is not on top: ' + why, { cause: error }); });
    // the page has arrived where the sheet will stand; without this the check above could pass before there is anything to lie over it
    const arrived = id => p.waitForFunction(id => Boolean(document.elementFromPoint(innerWidth / 2, 120)?.closest(id)), id).catch(error => { throw new Error('this page did not open: ' + id, { cause: error }); });
    await p.addInitScript(page);
    await p.goto(pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', 'index.html')).href);
    await p.waitForFunction(() => window.Isle && w.on.onFloorsChanged && performance.now() > 5200);

    await bell.click();   // nothing waits: said, where it can be seen
    await p.locator('#isle .isle-flash-text', { hasText: '现在没有待你处理的事项' }).waitFor();
    await closed('nothing to list');
    await calm();

    await tell({ held: ['r1'] });   // one paused piece of work
    await p.locator('#isle-held .isle-go').waitFor();
    await bell.click();
    assert.deepEqual(await how(), OPEN, 'one paused: open, and still open after the press');
    await p.locator('#isle-paused .isle-row', { hasText: '热岛成因综述' }).waitFor();
    if (shots) { await p.waitForTimeout(900); await p.screenshot({ path: path.join(shots, 'bell-paused-' + scheme + '.png') }); }
    await bell.click();
    await closed('the second press closes it');
    await bell.click();
    await p.locator('#isle-paused .isle-go').click();
    await p.waitForFunction(() => w.went.length === 1);
    await tell({});
    await pop.waitFor({ state: 'hidden' });
    await closed('gone on with: the sheet does not stay open with nothing on it');
    await calm();

    await tell({ items: [{ id: 'k1', kind: 'accepting', label: '报告等你看一眼', project: 'a', projectName: '城市热岛调研', floorName: '1 楼 · 调研层', request: 'r1', text: '热岛成因综述' }] });
    await p.locator('#rail-bell-dot').waitFor();
    await calm();
    await bell.click();
    assert.deepEqual(await how(), OPEN, 'one thing waits');
    await p.locator('#attention-list .attention-item', { hasText: '报告等你看一眼' }).waitFor();
    await onTop('over the project page');
    if (shots) { await p.waitForTimeout(900); await p.screenshot({ path: path.join(shots, 'bell-waiting-' + scheme + '.png') }); }
    await bell.click();
    await closed('and closed');
    for (const [opener, over] of [['#settings-button', '#settings'], ['#nav-works', '#works-page'], ['#nav-memory', '#memory-page'], ['#side-load', '#load-page']]) {
      await p.locator(opener).click();
      await arrived(over);
      await bell.click();
      assert.deepEqual(await how(), OPEN, opener);
      await p.locator('#attention-list .attention-item').waitFor();
      await onTop(opener);
      await bell.click();
      await closed(opener);
    }
    await p.locator('#nav-home').click();   // back to the project: with the load page open, Esc closes that page first (server-load.js)
    await p.waitForFunction(() => !window.ServerLoadPage.isOpen());
    await p.locator('#left-toggle').click();   // the list pane folded away, the rail stays
    await p.waitForTimeout(500);
    await bell.click();
    assert.deepEqual(await how(), OPEN, 'with the list pane folded');
    await p.keyboard.press('Escape');
    await closed('Esc');
    assert.deepEqual(errors, []);
    await context.close();
  }
});

// ---- 3. 思考强度 ----
function runner({ available = ['claude', 'codex', 'deepseek'], guide = () => null, answer = () => ({ tail: '好' }) } = {}) {
  const runs = [], history = [];
  const api = require('../src/core/ai-runner').create({
    providers: require('../src/providers'), planner: require('../src/planner'), swarmRouter: new (require('../src/swarm-router').SwarmRouter)(), quitGate: new (require('../src/quit-work').Gate)(), quota: { LIVE: [] },
    costs: require('../src/costs'), costWords: () => '', settings: { available }, usable: () => true, tuningOf: () => null, send() {}, swarmFor: () => null, throttledProviders: () => [], feasibleJob: () => true,
    liveQuota: { low: () => null, forRouting: () => ({}) }, doing: { signal: () => null, watchRun: () => null }, mender: { guide, ran() {} }, secrets: { get: () => null }, brokenAI: new Map(),
    boardHistory: { begin: row => { history.push(row); return { start() {}, tool() {}, mcp() {}, finish() {} }; } },
    budget: { runAI: async (id, prompt, options) => { runs.push({ id, options }); return answer(id, options); } },
  });
  return { api, runs, history };
}
// what was kept is what the program is really started with
const level = (args, flag) => { const hit = (args || []).find(a => flag.test(a)); return hit ? flag.exec(hit)[1] : null; };
const sentTo = ({ id, options }) => (id === 'codex' ? level(require('../src/planner').argsFor('codex', options.mode || 'plan', options.model ?? null, options.effort ?? null), /model_reasoning_effort="?(\w+)/) : null);

test('Codex runs are kept with the level they were really given: a quick answer, and a step taken over from another AI company', async () => {
  const quick = runner({ available: ['codex'] });
  assert.equal(await quick.api.quickAnswer('是不是？', { purpose: '判断' }), '好');
  assert.deepEqual([quick.history[0].provider, quick.history[0].effort], ['codex', 'low']);
  assert.equal(sentTo(quick.runs[0]), 'low');
  // the step carried Claude's level and named no difficulty: both are gone once another company takes it
  const moved = runner({ guide: () => ({ provider: 'codex', model: null }) });
  await moved.api.runAI('claude', '核对', { mode: 'plan', stage: 'check', effort: 'medium', purpose: '核对' });
  assert.deepEqual([moved.history[0].provider, moved.history[0].effort], ['codex', 'xhigh']);
  assert.equal(sentTo(moved.runs[0]), 'xhigh');
  // no stage either: a chore, at the ordinary level, not at the one for writing code
  const chore = runner();
  await chore.api.runAI('codex', '整理成一段', { mode: 'plan', effort: null });
  assert.equal(chore.history[0].effort, 'medium');
  assert.equal(sentTo(chore.runs[0]), 'medium');
  const write = runner();
  await write.api.runAI('codex', '改代码', { mode: 'write' });
  assert.equal(write.history[0].effort, 'high');
  // one that was asked for stays as asked
  const asked = runner();
  await asked.api.runAI('codex', '想一想', { mode: 'plan', effort: 'low', stage: 'check' });
  assert.equal(asked.history[0].effort, 'low');
});

test('programs that take no level stay without one; Claude keeps its own default', async () => {
  const moved = runner({ guide: () => ({ provider: 'deepseek', model: null }) });
  await moved.api.runAI('codex', '写', { mode: 'plan', stage: 'draft', effort: 'high' });
  assert.equal(moved.history[0].provider, 'deepseek');
  assert.ok(!moved.history[0].effort && !moved.runs[0].options.effort);
  for (const [id, model] of [['claude', 'haiku'], ['kimi', null], ['glm', null]]) {
    const w = runner({ available: ['claude', 'kimi', 'glm'] });
    await w.api.runAI(id, '问', { mode: 'plan', model });
    assert.ok(!w.history[0].effort && !w.runs[0].options.effort, id);
  }
  const claude = runner();
  await claude.api.runAI('claude', '问', { mode: 'plan', model: 'opus' });
  assert.deepEqual([claude.history[0].effort, claude.runs[0].options.effort], ['high', undefined]);
});

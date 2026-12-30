'use strict';
// 待选的事在灵动岛上点一下就定 (2026-12-25): the real pages with made-up projects. Starting, putting in, paying, the reason something goes back,
// a question of the 总管 and 「请你定夺」 (red lines too) are options in the capsule, in the app and on the desktop. The main process: card-actions.test.js, desk-isle-e2e.js.
//   PW_CHROMIUM=/path/to/chromium node test/isle-decide-e2e.js      SUPER_AGENT_E2E_SHOTS=<dir> also saves screenshots, light and dark
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const at = name => pathToFileURL(path.join(__dirname, '..', 'src', 'renderer', name)).href;
const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;

function stub() {
  const w = { held: [], cards: [], items: [], calls: [], answer: { did: true, asks: 0, text: '' }, on: {} };
  window.w = w;
  const room = (id, text, extra = {}) => ({ id, text, need: false, running: false, done: false, ...extra });
  const project = (cityId, name, rooms) => ({ cityId, folder: '/demo/' + cityId, name, current: cityId === 'a', items: rooms.map(r => ({ id: r.id, text: r.text })),
    brief: { waiting: w.items.filter(i => i.project === cityId).length, working: 0, floors: [{ id: 'f' + cityId, level: 1, name: '调研层', template: 'survey', state: 'active', rooms }] } });
  const held = id => ({ paused: w.held.includes(id) });
  const known = {
    state: async () => ({ project: { folder: '/demo/a', name: '向量库选型' }, providers: [{ id: 'claude', name: 'Claude', chosen: true, ready: true, account: '', strengths: [] }], roles: [], rules: [], preferences: [], gotchas: [], customRoles: [],
      starters: [], critics: [], critiquingNow: [], usage: {}, usageKinds: [], bill: null, professional: { enabled: false, floors: {} }, handsOff: 'watch', active: [], troubles: [] }),
    listRequests: async () => [], listFloors: async () => ({ floors: [], templates: {}, lobby: [] }), projectHub: async () => ({ folder: '/demo/a', brief: {}, messages: [] }), status: async () => ({ plain: '' }), backstage: async () => [],
    listProjects: async () => ({ projects: [project('a', '向量库选型', [room('r1', '选哪个向量数据库', held('r1'))]), project('b', '城市热岛调研', [room('r2', '热岛成因综述', held('r2')), room('r3', '遥感数据对比', held('r3'))])],
      district: { name: '小区', items: w.items, cards: w.cards } }),
    cardAct: async input => { w.calls.push(input); await new Promise(r => setTimeout(r, 200)); if (w.fails) throw new Error("Error invoking remote method 'card:act': Error: " + w.fails); if (w.how !== 'asked') { w.items = []; w.cards = []; } return { how: w.how || 'done', words: w.words || '' }; },
    askAnswer: async (...a) => { w.answered = a; w.on.onAsks([]); }, attentionSeen: async () => null, isleDesk: async v => { w.desk = v; }, isleActed: async (...a) => { w.acted = a; },
  };
  window.superAgent = new Proxy(known, { get: (t, k) => (k in t ? t[k] : /^on[A-Z]/.test(k) ? cb => { w.on[k] = cb; } : async () => null) });
}
const pending = require('../src/pending-cards');
const { askCard } = require('../src/desk-isle');
const item = over => ({ id: 'k-' + over.kind, project: 'b', projectName: '城市热岛调研', floorName: '开发层', request: 'r2', text: '热岛成因综述', ...over });
const card = (it, raw = {}) => pending.homeCards([it], [{ items: [{ id: 'r2', text: '做一个热岛地图小工具', ...raw }] }], { direct: true })[0];
const both = (it, raw) => ({ items: [it], cards: [card(it, raw)] });
const outline = both(item({ kind: 'outline', label: '大纲写好了，等你看' }), { outline: { versions: 2 }, modules: ['读入气温数据', '画热岛地图', '按年份对比', '导出图片'].map(name => ({ name })) });
const paid = both(item({ kind: 'paid', label: '这一轮要花钱', rent: { words: '租 1 张 A100，约 3 小时，最多 ¥42。\n超过 ¥42 自动停。', version: 'q7' } }));
const finished = both(item({ kind: 'finished', label: '全部做好了' }));
const accept = both(item({ kind: 'accepting', label: '等你验收', module: 1 }), { decisions: [{ number: 3, module: 1, kind: 'accept', question: '「画热岛地图」做好了，要你看：颜色一眼能分清冷热。行不行？', recommended: 0, reversible: true,
  why: '检查的 AI 看过，觉得都满足了', status: 'waiting', open: true, going: false, chosen: null, reason: null, options: [{ label: '通过', consequence: '这个模块算完成。' }, { label: '不通过，退回重做', consequence: '退回重做。' }] }] });
const asked = both(item({ kind: 'choice', request: null, label: '热岛强度用哪种算法？', message: 'm1', recommended: 0, why: '审稿人最认这种',
  options: [{ label: '城郊温差法', consequence: '最常用，和别的论文能比', say: 'a' }, { label: '缓冲区法', consequence: '更细，多跑一天', say: 'b' }] }));
const source = both(item({ kind: 'roadmap', label: '开跑前想问你：数据从哪来', ethics: require('../src/research-ethics').view({ status: 'waiting', roadmap: { compliance: { involvesHuman: true }, ethicsScreen: { at: 5, why: '课题里提到「志愿者」' } } }) }));
const ask = over => askCard({ id: 'f'.repeat(24), message: '放进项目「城市热岛调研」？', detail: '改 2 个文件，新加 3 个：\n· 地图.html\n· data/气温.csv\n· 说明.md\n原文件会先备份。', buttons: ['先不', '放进项目'], cancelId: 0, defaultId: 1, level: 'ask', ...over }).card;
const red = ask({ id: 'e'.repeat(24), message: '退回到上一版？现在的改动会被换掉。', detail: '会换掉 4 个文件：\n· 地图.html\n· 图例.js\n· 样式.css\n· 说明.md', buttons: ['先不', '退回上一版'], level: 'red' });

async function run(browser, scheme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: scheme, bypassCSP: true, deviceScaleFactor: shots ? 2 : 1 });
  const errors = [], page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => errors.push(e.message));
  const shot = async (p, name, clip) => { if (shots) { await p.waitForTimeout(900); await p.screenshot({ path: path.join(shots, name + '-' + scheme + '.png'), ...(clip ? { clip } : {}) }); } };
  const TOP = { x: 330, y: 0, width: 620, height: 420 };
  const calm = p => p.waitForFunction(() => !document.getElementById('isle').matches('.flaring, .has-ask'), null, { timeout: 15000 });
  const calls = () => page.evaluate(() => w.calls.splice(0));
  const tell = v => page.evaluate(v => { Object.assign(w, v); w.on.onFloorsChanged?.({ folder: '/demo/a' }); }, v);
  await page.addInitScript(stub);
  await page.goto(at('index.html'));
  await page.waitForFunction(() => window.Isle && w.on.onFloorsChanged);
  await page.waitForFunction(() => performance.now() > 5200);   // what already waited when the app opened is not news

  const ask1 = page.locator('#isle-ask'), pick = text => ask1.locator('.isle-opt:not(.is-leaving *)', { hasText: text });
  const open = async () => {
    await page.waitForFunction(() => !document.getElementById('isle-ask').hidden || (!document.getElementById('attention-button').hidden && !document.getElementById('isle').classList.contains('has-ask')));
    if (await ask1.isHidden()) { await page.locator('#attention-button').click(); await page.locator('#attention-list .attention-item').first().click(); }
  };
  // an outline: its modules one tap away, starting is one tap, and what went wrong is said on the card
  await tell(outline);
  await open();
  await pick('开工，这条做完为止').waitFor();
  await ask1.locator('.isle-whole', { hasText: '看细节' }).click();
  await ask1.locator('.isle-whole', { hasText: '收起细节' }).waitFor();
  await shot(page, '1-start', TOP);
  await page.evaluate(() => { w.fails = '开工前要先连上 GitHub'; });
  await pick('开工，这条做完为止').click();
  await ask1.locator('.isle-card-error', { hasText: '开工前要先连上 GitHub' }).waitFor();
  assert.deepEqual((await calls())[0], { project: 'b', request: 'r2', act: { do: 'start', scope: 'request', version: 2 }, reason: null });
  await page.evaluate(() => { w.fails = ''; });
  await pick('开工，这条做完为止').click();
  await ask1.waitFor({ state: 'hidden' });
  await calls(); await calm(page);

  // where the data comes from, asked before a roadmap (research-ethics.js): one tap answers it
  await tell(source);
  await open();
  await pick('用公开数据集').waitFor();
  await shot(page, '8-source', TOP);
  await pick('用公开数据集').click();
  await ask1.waitFor({ state: 'hidden' });
  assert.deepEqual((await calls())[0].act, { do: 'ethics', at: 5, pick: 0 });
  await calm(page);

  // sent back with a tapped reason; 返回 brings the options back
  await tell(accept);
  await open();
  await pick('不通过').click();
  await ask1.locator('.isle-reason:not(.is-leaving *)', { hasText: '返回' }).click();
  await pick('不通过').click();
  await ask1.locator('.isle-reason:not(.is-leaving *)', { hasText: '样子不好看' }).waitFor();
  await shot(page, '2-why', TOP);
  await ask1.locator('.isle-reason:not(.is-leaving *)', { hasText: '样子不好看' }).click();
  await ask1.waitFor({ state: 'hidden' });
  const sent = (await calls())[0];
  assert.deepEqual([sent.act.do, sent.act.card, sent.act.choice, sent.reason, sent.project], ['answer', 3, 1, '样子不好看', 'b']);
  await calm(page);

  // what leads to a last question of the app: the card folds without a tick
  await page.evaluate(() => { w.how = 'asked'; });
  await tell(finished);
  await open();
  await pick('放进项目').click();
  await ask1.waitFor({ state: 'hidden' });
  assert.equal((await calls())[0].act.do, 'apply');
  assert.notEqual(await page.locator('#isle .isle-flash-text').innerText(), '放进项目', 'nothing is done yet');
  await page.evaluate(() => { w.how = 'done'; });

  // the desktop is told all of it, and a tap there is carried out here with its reason
  await tell(accept);
  await page.waitForFunction(() => w.desk?.card?.options[1]?.reasons.length === 4);
  await page.evaluate(() => w.on.onIsleAct({ token: 5, act: 'pick', id: 'k-accepting', option: 1, reason: 2 }));
  await page.waitForFunction(() => w.acted?.[0] === 5);
  assert.deepEqual(await page.evaluate(() => w.acted), [5, { how: 'done' }]);
  assert.equal((await calls())[0].reason, '用起来有问题');
  await tell(asked);
  await page.waitForFunction(() => w.desk?.card?.question.includes('哪种算法'));
  const onDesk = await page.evaluate(() => w.desk.card);
  await tell(paid);
  await page.waitForFunction(() => w.desk?.card?.detail.includes('¥42'));
  const paidDesk = await page.evaluate(() => w.desk.card);

  // 实例澄清 above the chat box (ask-card.js): 例子、结果、适用条件 read whole, and 都不对 takes the person's own words in the same row
  const example = require('./example-shipping').askView(), exampleAsk = page.locator('#ask-dock .ask-card');
  await page.evaluate(v => w.on.onAsks([v]), example);
  await exampleAsk.waitFor();
  assert.equal(await exampleAsk.locator('.ask-detail').evaluate(n => n.textContent), example.detail);
  assert.deepEqual(await exampleAsk.locator('.ask-btn').allInnerTexts(), ['你来定', '包邮', '收运费', '都不对']);
  await shot(page, '9-example');
  await exampleAsk.locator('.ask-btn', { hasText: '都不对' }).click();
  const words = exampleAsk.locator('input');
  await words.fill('都不对，会员');
  await page.evaluate(v => w.on.onAsks([v, { ...v, id: 'f'.repeat(24) }]), example);   // another question comes in while they write
  assert.equal(await words.evaluate(n => n === document.activeElement && n.value), '都不对，会员');
  await words.pressSequentially('免邮');
  await shot(page, '10-words');
  await words.press('Enter');
  await page.waitForFunction(() => w.answered);
  assert.deepEqual(await page.evaluate(() => w.answered), [example.id, 2, null, false, '都不对，会员免邮']);
  await page.locator('#ask-dock').waitFor({ state: 'hidden' });
  await page.evaluate(() => { w.answered = null; });

  // ask_user of a working AI (lead-tools.js): its choices, the recommended one in front, and 「自己说」 last
  const asks = { id: 'a'.repeat(24), message: '导出成哪种表格？', detail: '在做「导出」时要你定一下。\n推荐「Excel」：大多数人能直接打开', buttons: ['你来定', 'Excel', 'CSV', '以上都不满意，自己说'], cancelId: 0, defaultId: 1, free: 3, level: 'ask' };
  await page.evaluate(v => w.on.onAsks([v]), asks);
  await exampleAsk.waitFor();
  assert.match(await exampleAsk.locator('.ask-btn.is-main').innerText(), /Excel/);
  await shot(page, '11-ask-user');
  await exampleAsk.locator('.ask-btn', { hasText: '自己说' }).click();
  await words.press('Escape');
  await exampleAsk.locator('.ask-btn', { hasText: 'CSV' }).waitFor();
  await exampleAsk.locator('.ask-btn', { hasText: '自己说' }).click();
  await words.fill('两种都要，默认 CSV');
  await words.press('Enter');
  await page.waitForFunction(() => w.answered);
  assert.deepEqual(await page.evaluate(() => w.answered), [asks.id, 3, null, false, '两种都要，默认 CSV']);
  await page.locator('#ask-dock').waitFor({ state: 'hidden' });
  // pressed on the desktop's capsule instead, where nothing can be written: the card here has its line open already
  await page.evaluate(v => w.on.onAsks([v]), { ...asks, id: 'b'.repeat(24), write: true });
  await words.waitFor();
  await page.evaluate(() => { w.answered = null; w.on.onAsks([]); });
  await page.locator('#ask-dock').waitFor({ state: 'hidden' });

  // the capsule on the desktop
  const desk = await context.newPage();
  desk.on('pageerror', e => errors.push('desk: ' + e.message));
  await desk.setViewportSize({ width: 560, height: 540 });
  await desk.addInitScript(() => { window.acts = []; window.deskIsle = { ready: async () => {}, over: async () => {}, size: async () => {}, onView: f => { window.tell = f; }, onSay: f => { window.say = f; },
    act: async (...a) => { window.acts.push(a); await new Promise(r => setTimeout(r, 200)); window.after?.(); return window.answer || { how: 'done' }; } }; });
  await desk.goto(at('desk-isle.html'));
  if (shots) await desk.addStyleTag({ content: `html{background:${scheme === 'dark' ? '#2a2c30' : '#cdd6d8'}!important}` });
  const base = { items: [], waits: 0, seen: false, card: null, rest: '', held: { items: [], card: null }, asks: [] }, show = v => desk.evaluate(v => tell(v), { ...base, ...v });
  const opt = text => desk.locator('#isle-ask .isle-opt', { hasText: text }), FULL = { x: 0, y: 0, width: 560, height: 400 };
  await show({ waits: 1, card: onDesk });
  await opt('城郊温差法').waitFor();
  await shot(desk, '3-desk-choice', FULL);
  // the last question of the app comes in front of a card being read, and the card is back once it is answered
  await show({ waits: 1, card: onDesk, asks: [ask()] });
  await opt('放进项目').waitFor();
  assert.match(await desk.locator('#attention-button').textContent(), /待你处理 2/);
  assert.equal(await desk.locator('.isle-detail-words').isVisible(), true, 'the files are in sight before the yes');
  await shot(desk, '4-desk-ask', FULL);
  await opt('放进项目').click();
  await opt('城郊温差法').waitFor();
  assert.deepEqual(await desk.evaluate(() => acts.splice(0)), [['pick', 'ask:' + 'f'.repeat(24), 0, null]]);
  // 「稍后」 keeps it behind the number, a tap brings it back; a red line is one tap and is never the recommended one
  await show({ asks: [red] });
  await opt('退回上一版').waitFor();
  assert.equal(await desk.locator('.isle-opt.rec').count(), 0);
  await shot(desk, '5-desk-red', FULL);
  await desk.locator('.isle-later').click();
  await desk.locator('#isle-ask').waitFor({ state: 'hidden' });
  await show({ asks: [red], waits: 0 });
  assert.equal(await desk.locator('#isle-ask').isVisible(), false);
  await desk.locator('#attention-button').click();
  await opt('退回上一版').click();
  await desk.locator('#isle-ask').waitFor({ state: 'hidden' });
  // a tap whose question comes up before the tap itself has come back: the question stays
  await show({ waits: 1, card: { ...onDesk, id: 'k9' } });
  await opt('缓冲区法').waitFor();
  await desk.evaluate(v => { window.answer = { how: 'asked' }; window.after = () => { window.after = null; tell(v); }; }, { ...base, asks: [{ ...ask(), id: 'ask:' + 'd'.repeat(24) }] });
  await opt('缓冲区法').click();
  await opt('放进项目').waitFor();
  await desk.waitForTimeout(500);
  assert.equal(await opt('放进项目').isVisible(), true);
  await show({ waits: 1, card: paidDesk });
  await opt('同意，跑这一轮').waitFor();
  assert.equal(await desk.locator('.isle-opt.rec').count(), 0, 'money is never recommended');
  await shot(desk, '6-desk-paid', FULL);
  await show({ rest: '托管 · 我盯着' });
  await desk.locator('#isle-ask').waitFor({ state: 'hidden' });
  await desk.evaluate(() => say({ text: '放进「城市热岛调研」了，5 个文件', tone: 'ok', keep: true }));
  await desk.locator('#isle .isle-flash-text', { hasText: '5 个文件' }).waitFor();
  await shot(desk, '7-desk-said', { x: 0, y: 0, width: 560, height: 60 });
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined, args: ['--no-sandbox'] });
  try { await Promise.all((shots ? ['light', 'dark'] : ['light']).map(s => run(browser, s))); console.log('isle decide e2e ok'); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

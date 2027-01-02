'use strict';
// 在灵动岛上直接点继续 (2026-12-24): the real pages with made-up projects. What was told to stop, what broke and what stopped halfway go on
// with one tap in the capsule, in 待你处理 and in the capsule on the desktop. The whole way through the app is in stop-e2e.js.
//   PW_CHROMIUM=/path/to/chromium node test/isle-go-on-e2e.js      SUPER_AGENT_E2E_SHOTS=<dir> also saves screenshots, light and dark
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
      starters: [], critics: [], critiquingNow: [], usage: {}, usageKinds: [], bill: null, handsOff: 'watch', active: [], troubles: [] }),
    listRequests: async () => [], listFloors: async () => ({ floors: [], templates: {}, lobby: [] }), projectHub: async () => ({ folder: '/demo/a', brief: {}, messages: [] }), status: async () => ({ plain: '' }), backstage: async () => [],
    listProjects: async () => ({ projects: [project('a', '向量库选型', [room('r1', '选哪个向量数据库', held('r1'))]), project('b', '城市热岛调研', [room('r2', '热岛成因综述', held('r2')), room('r3', '遥感数据对比', held('r3'))])],
      district: { name: '小区', items: w.items, cards: w.cards } }),
    goOnRequest: async (id, folder) => { w.calls.push([id, folder]); await new Promise(r => setTimeout(r, 250)); if (w.answer.did) { w.held = w.held.filter(x => x !== id); w.items = w.items.filter(x => x.request !== id); w.cards = w.cards.filter(x => x.request !== id); } return w.answer; },
    troubleFix: async (id, module, folder) => { w.calls.push(['fix', id, folder]); if (w.broken) throw new Error('还是连不上'); w.items = []; w.cards = []; return { ok: true }; },
    attentionSeen: async () => null, isleDesk: async v => { w.desk = v; }, isleActed: async (...a) => { w.acted = a; },
  };
  window.superAgent = new Proxy(known, { get: (t, k) => (k in t ? t[k] : /^on[A-Z]/.test(k) ? cb => { w.on[k] = cb; } : async () => null) });
}
const trouble = { cause: 'busy', kind: 'retry', head: '网断了，没连上 Claude', go: '再试一次', advice: '已经自己试过 3 次。', who: 'claude', whoName: 'Claude', request: 'r2', module: null, quiet: false };
const broke = { item: { id: 'k1', kind: 'stuck', label: '报告这一步停下了', project: 'b', projectName: '城市热岛调研', floorName: '1 楼 · 调研层', request: 'r2', text: '热岛成因综述', trouble },
  card: { id: 'k1', kind: 'stuck', request: 'r2', module: null, project: 'b', projectName: '城市热岛调研', where: '1 楼 · 调研层', question: trouble.head, why: '', recommended: 0, trouble,
    options: [{ label: '再试一次', consequence: '', act: { do: 'fix' } }, { label: '去看看', consequence: '', act: { do: 'open' } }] } };
const halfway = { item: { ...broke.item, id: 'k2', trouble: undefined, label: '报告停在半路了' },
  card: { ...broke.card, id: 'k2', trouble: undefined, question: '报告停在半路了，要你点一下「继续这一步」。', options: [{ label: '继续这一步', consequence: '从停下的地方接着做。', act: { do: 'go-on' } }, { label: '去看看', consequence: '打开它，看停在哪。', act: { do: 'open' } }] } };

async function run(browser, scheme) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 820 }, colorScheme: scheme, bypassCSP: true, deviceScaleFactor: shots ? 2 : 1 });
  const errors = [], page = await context.newPage();
  page.setDefaultTimeout(15000);
  page.on('pageerror', e => errors.push(e.message));
  const shot = async (p, name, clip) => { if (shots) { await p.waitForTimeout(900); await p.screenshot({ path: path.join(shots, name + '-' + scheme + '.png'), ...(clip ? { clip } : {}) }); } };
  const TOP = { x: 330, y: 0, width: 620, height: 420 };
  const calls = () => page.evaluate(() => w.calls.splice(0));
  const tell = v => page.evaluate(v => { Object.assign(w, v); w.on.onFloorsChanged?.({ folder: '/demo/a' }); }, v);
  await page.addInitScript(stub);
  await page.goto(at('index.html'));
  await page.waitForFunction(() => window.Isle && w.on.onFloorsChanged);
  await page.waitForFunction(() => performance.now() > 5200);   // what already waited when the app opened is not news

  // one stopped: 「继续」 in the capsule, for the project it is in
  await tell({ held: ['r2'] });
  const go = page.locator('#isle-held .isle-go');
  await go.waitFor();
  await shot(page, '1-one', TOP);
  await go.click();
  await page.locator('#isle-held .isle-go.busy').waitFor();
  await page.locator('#isle .isle-flash-text', { hasText: '接着做了：热岛成因综述' }).waitFor();
  await page.locator('#isle-held').waitFor({ state: 'hidden' });
  assert.deepEqual(await calls(), [['r2', '/demo/b']]);

  // could not go on: said, and the button is still there to press
  await tell({ held: ['r1'], answer: { did: false, asks: 0, text: '「选哪个向量数据库」没能接上：磁盘满了。' } });
  await go.click();
  await page.locator('#isle .isle-flash-text', { hasText: '磁盘满了' }).waitFor();
  assert.equal(await page.locator('#isle-held').evaluate(n => n.hidden), false);
  await calls();
  await page.waitForFunction(() => !document.getElementById('isle').classList.contains('flaring'), null, { timeout: 15000 });

  // several: a card asks which, the list has a button for each
  await tell({ held: ['r1', 'r2', 'r3'], answer: { did: true, asks: 0, text: '' } });
  await page.locator('#isle .isle-held-name', { hasText: '3 件' }).waitFor();
  await go.click();
  await page.locator('#isle-ask .isle-opt', { hasText: '全部继续' }).waitFor();
  await shot(page, '2-which', TOP);
  await page.locator('#isle-ask .isle-opt', { hasText: '遥感数据对比' }).click();
  await page.locator('#isle .isle-held-name', { hasText: '2 件' }).waitFor({ state: 'attached' });
  assert.deepEqual(await calls(), [['r3', '/demo/b']]);
  await page.locator('#isle-ask').waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !document.getElementById('isle').classList.contains('flaring'), null, { timeout: 15000 });
  await page.locator('#isle .isle-held-name').click();
  await page.locator('#isle-paused .isle-row-line').nth(1).waitFor();
  assert.equal(await page.locator('#isle-project-list').count(), 0, 'duplicate all-projects list removed from isle sheet');
  await shot(page, '3-list', TOP);
  await page.locator('#isle-paused .isle-go').first().click();
  await page.waitForFunction(() => w.held.length === 1);
  await page.locator('#isle-paused .isle-row-line').waitFor({ state: 'detached' });
  await go.waitFor();   // 「接着做了」 is being said in the capsule: the button is back once it has been
  assert.deepEqual(await calls(), [['r1', '/demo/a']]);
  await page.keyboard.press('Escape');

  // something broke: its button is in the sentence, in 待你处理, and a failed try opens the card with the reason
  await page.waitForFunction(() => !document.getElementById('isle').classList.contains('flaring'), null, { timeout: 15000 });
  await tell({ held: [], items: [broke.item], cards: [broke.card], broken: true });
  await page.locator('#isle .isle-undo', { hasText: '再试一次' }).waitFor();
  await shot(page, '4-broke', TOP);
  await page.locator('#isle .isle-undo').click();
  await page.locator('#isle-ask .isle-card-error', { hasText: '还是连不上' }).waitFor();
  await shot(page, '5-reason', TOP);
  await page.locator('#isle-ask .isle-later').click();
  await page.locator('#isle-ask').waitFor({ state: 'hidden' });
  await calls();
  await tell({ broken: false });
  await page.waitForFunction(() => !document.getElementById('isle').classList.contains('flaring'), null, { timeout: 15000 });
  await page.locator('#attention-button').click();
  const line = page.locator('#attention-list li', { hasText: '报告这一步停下了' });
  await line.locator('.isle-go', { hasText: '再试一次' }).waitFor();
  await shot(page, '6-waits', TOP);
  await line.locator('.attention-item').click();   // the row opens the card here, not its page
  await page.locator('#isle-ask .isle-opt.rec', { hasText: '再试一次' }).waitFor();
  await page.waitForFunction(() => !document.getElementById('isle-ask').getAnimations().length);   // pressed once the card stands
  await page.locator('#isle-ask .isle-opt.rec', { hasText: '再试一次' }).click();
  await page.waitForFunction(() => !w.items.length);
  assert.deepEqual(await calls(), [['fix', 'r2', '/demo/b']]);

  // stopped halfway: the same, through 「继续」
  await page.locator('#isle-ask').waitFor({ state: 'hidden' });
  await tell({ items: [halfway.item], cards: [halfway.card] });
  await page.locator('#isle .isle-undo', { hasText: '继续这一步' }).click();
  await page.waitForFunction(() => !w.items.length);
  assert.deepEqual(await calls(), [['r2', '/demo/b']]);

  // what the desktop is told: put off with 「稍后」 it stays, marked, so a tap there can unfold it again; 继续 is answered from here
  await tell({ items: [halfway.item], cards: [halfway.card], held: ['r1'] });
  await page.waitForFunction(() => w.desk?.card?.id === 'k2' && !w.desk.card.later && w.desk.held.items.length === 1);
  await page.evaluate(() => w.on.onIsleAct({ token: 1, act: 'later', id: 'k2', option: null }));
  await page.waitForFunction(() => w.desk?.card?.id === 'k2' && w.desk.card.later === true);
  await page.evaluate(() => w.on.onIsleAct({ token: 2, act: 'go-on', id: 'r1', option: null }));
  await page.waitForFunction(() => w.acted?.[0] === 2);
  assert.deepEqual(await page.evaluate(() => w.acted), [2, { how: 'done' }]);
  assert.deepEqual(await calls(), [['r1', '/demo/a']]);
  await tell({ held: ['r1', 'r2', 'r3'] });
  await page.waitForFunction(() => w.desk.held.items.length === 3);
  await page.evaluate(() => w.on.onIsleAct({ token: 3, act: 'go-on-all', id: null, option: null }));
  await page.waitForFunction(() => w.acted?.[0] === 3);
  assert.deepEqual(await page.evaluate(() => w.acted), [3, { how: 'done' }]);
  assert.deepEqual((await calls()).map(c => c[0]).sort(), ['r1', 'r2', 'r3']);

  // the capsule on the desktop
  const desk = await context.newPage();
  desk.on('pageerror', e => errors.push('desk: ' + e.message));
  await desk.setViewportSize({ width: 560, height: 540 });
  await desk.addInitScript(() => { window.acts = []; window.deskIsle = { ready: async () => {}, over: async () => {}, size: async () => {}, onView: f => { window.tell = f; }, act: async (...a) => { window.acts.push(a); await new Promise(r => setTimeout(r, 200)); return { how: 'done' }; } }; });
  await desk.goto(at('desk-isle.html'));
  if (shots) await desk.addStyleTag({ content: `html{background:${scheme === 'dark' ? '#2a2c30' : '#cdd6d8'}!important}` });
  const base = { items: [], waits: 0, seen: true, card: null, asks: [], rest: '托管 · 我盯着' }, item = (id, name) => ({ id, name, project: '城市热岛调研' });
  await desk.evaluate(v => tell(v), { ...base, held: { items: [item('r2', '热岛成因综述')], card: null } });
  await desk.locator('#isle .isle-held .isle-go').waitFor();
  assert.equal(await desk.locator('#isle-rest').isVisible(), false);
  await shot(desk, '7-desk', { x: 0, y: 0, width: 560, height: 60 });
  await desk.locator('#isle .isle-held .isle-go').click();
  await desk.locator('#isle .isle-flash-text', { hasText: '接着做了' }).waitFor();
  assert.deepEqual(await desk.evaluate(() => acts.splice(0)), [['go-on', 'r2']]);
  await desk.evaluate(v => tell(v), { ...base, held: { items: [], card: null } });
  await desk.waitForFunction(() => !document.getElementById('isle').classList.contains('flaring'), null, { timeout: 15000 });

  // (2027-01-02) several stopped: the list unfolds right here, whole, and folds again; a long one scrolls inside and stays within the window
  const four = ['热岛成因综述', '遥感数据对比', '选哪个向量数据库', '接口改版的说明…'].map((name, i) => item('h' + i, name)), sheet = desk.locator('#isle-held-sheet'), rows = desk.locator('#isle-held-list .isle-held-row:not(.is-leaving)');
  await desk.evaluate(v => tell(v), { ...base, held: { items: four } });
  await desk.locator('#isle .isle-held-name', { hasText: '4 件' }).click();
  await sheet.waitFor();
  assert.equal(await rows.count(), 4);
  assert.deepEqual(await desk.evaluate(() => acts.splice(0)), [], 'the app is not brought forward');
  await shot(desk, '9-desk-held', { x: 0, y: 0, width: 560, height: 380 });
  await rows.nth(1).locator('.isle-go').click();
  await desk.waitForFunction(() => acts.length);
  assert.deepEqual(await desk.evaluate(() => acts.splice(0)), [['go-on', 'h1']]);
  await desk.evaluate(v => tell(v), { ...base, held: { items: four.filter(i => i.id !== 'h1') } });
  await desk.waitForFunction(() => document.querySelectorAll('#isle-held-list .isle-held-row:not(.is-leaving)').length === 3);
  await desk.evaluate(v => tell(v), { ...base, held: { items: Array.from({ length: 30 }, (_, i) => item('m' + i, '第 ' + (i + 1) + ' 件')) } });
  await desk.waitForFunction(() => document.querySelectorAll('#isle-held-list .isle-held-row:not(.is-leaving)').length === 30);
  // the ink comes to rest at the size of the list
  await desk.waitForFunction(() => { const r = document.getElementById('isle-held-sheet').getBoundingClientRect(), s = document.querySelector('#isle > .isle-skin').getBoundingClientRect(); return Math.abs(s.height - r.height) < 2 && Math.abs(s.width - r.width) < 2; });
  const fits = await desk.evaluate(() => { const r = document.getElementById('isle-held-sheet').getBoundingClientRect(), l = document.getElementById('isle-held-list'), f = document.getElementById('isle-held-foot').getBoundingClientRect();
    return { in: r.left >= 0 && r.top >= 0 && r.right <= innerWidth && r.bottom <= innerHeight, scrolls: l.scrollHeight > l.clientHeight + 20, foot: f.bottom <= r.bottom, wide: l.scrollWidth <= l.clientWidth }; });
  assert.deepEqual(fits, { in: true, scrolls: true, foot: true, wide: true });
  await rows.last().scrollIntoViewIfNeeded();
  await shot(desk, '10-desk-held-long', { x: 0, y: 0, width: 560, height: 540 });
  await desk.locator('#isle .isle-held-name').click();
  await sheet.waitFor({ state: 'hidden' });
  // tapped twice in a row: the second tap counts although the ink has not come to rest
  await desk.locator('#isle .isle-held-name').click();
  await sheet.waitFor();
  await desk.locator('#isle .isle-held-name').click();
  await sheet.waitFor({ state: 'hidden' });
  assert.deepEqual(await desk.evaluate(() => acts.splice(0)), []);
  await desk.evaluate(v => tell(v), { ...base, held: { items: [], card: null } });
  await desk.locator('#isle-held').waitFor({ state: 'hidden' });
  const later = { ...halfway.card, live: null, later: true };
  await desk.evaluate(v => tell(v), { ...base, waits: 1, card: later, held: { items: [], card: null } });
  await desk.locator('#attention-button').waitFor();
  assert.equal(await desk.locator('#isle-ask').isVisible(), false, 'put off: it does not come out by itself');
  await desk.locator('#attention-button').click();
  await desk.locator('.isle-opt.rec', { hasText: '继续这一步' }).waitFor();
  await shot(desk, '8-desk-card', { x: 0, y: 0, width: 560, height: 260 });
  await desk.locator('.isle-opt.rec').click();
  await desk.locator('#isle-ask').waitFor({ state: 'hidden' });
  assert.deepEqual(await desk.evaluate(() => acts.splice(0)), [['pick', 'k2', 0, null]]);
  assert.deepEqual(errors, []);
  await context.close();
}

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined, args: ['--no-sandbox'] });
  try { await Promise.all((shots ? ['light', 'dark'] : ['light']).map(s => run(browser, s))); console.log('isle go-on e2e ok'); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

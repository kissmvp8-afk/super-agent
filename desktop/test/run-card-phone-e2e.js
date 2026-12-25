'use strict';
// 并行过程卡 in the phone's chat (a phone-sized Chromium against the real phone link, a fake app behind it): the four kinds of work
// that go several ways at once, 停下 / 接着做 / 先放下 sent for the right project and request, folded once you have said something after it.
// SHOTS=<folder> saves screenshots, light and dark.
//
//   node test/run-card-phone-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const { PhoneLink, projectId } = require('../src/phone');
const runLanes = require('../src/run-lanes');

const PAPER = '/tmp/wet-brake', now = Date.now(), T = now - 90e3, S = T / 1000;
const w = (ai, at, end, more = {}) => ({ kind: 'write', round: 1, ai, at: S + at, end: end && S + end, outcome: end ? 'ok' : null, said: '', ...more });
const c = (ai, at, end, outcome, said = '') => ({ kind: 'review', round: 1, ai, at: S + at, end: end && S + end, outcome, said });
const p = (phase, ai, at, end, more = {}) => ({ phase, ai, at: T + at * 1000, ...(end ? { end: T + end * 1000, ok: true } : {}), ...more });
const DATA = {
  survey: { document: { template: 'survey', request: 's1', goal: '湿滑地面怎么刹得更短', field: { status: 'running', stage: 'find', startedAt: T, stages: { find: T },
    searchTeam: [{ provider: 'codex', name: 'a', angle: '有没有相反的结果', status: 'working', startedAt: T + 2000, queries: ['legged braking failure'] },
      { provider: 'claude', name: 'b', angle: '地面有多滑怎么估', status: 'returned', count: 4, startedAt: T + 2000, elapsed: 21000, queries: ['ground friction'] }] },
  prismaSearch: [{ date: new Date(T + 4000).toISOString(), database: 'openalex', status: 'searched', retrieved: 18 }] } },
  build: { view: { id: 'b1', text: '做一个随手记账的网页', stage: 'working', startedAt: T, modules: [
    { index: 0, name: '记账首页', beside: true, log: [w('claude', 0, 30), c('codex', 30, 42, 'changes', '金额能填负数'), w('claude', 42, null, { round: 2 })] },
    { index: 1, name: '账目保存', beside: true, state: 'done', wrote: '关掉网页再打开，账还在', log: [w('codex', 1, 40), c('claude', 40, 55, 'ok')] },
    { index: 2, name: '月底汇总', state: 'waiting', after: [0, 1] }] } },
  writing: { document: { template: 'writing', request: 'w1', goal: '四足机器人湿地刹车', status: 'running', paper: { run: { at: T }, active: [1, 2], sections: [
    { title: '引言', body: '字'.repeat(1240), reviewer: 'codex', proofIdentity: 'x', log: [p('draft', 'claude', 0, 25), p('review', 'codex', 25, 40)] },
    { title: '方法', body: '字', log: [p('draft', 'claude', 1, 50), p('review', 'codex', 50)] },
    { title: '实验', log: [p('draft', 'codex', 40)] }, { title: '结论' }] } } },
  research: { research: { request: 'e1', goal: '刹车距离到 0.5 米', status: 'done', roadmap: { thresholds: [{ key: 'd', label: '刹车距离', unit: 'm', op: '<=', target: .5 }] }, rounds: [
    { n: 2, step: 'decided', fork: { at: T, endedAt: T + 80e3, children: [
      { title: '加打滑惩罚', done: true, chosen: true, passed: true, met: 1, total: 1, metrics: { d: .47 }, provider: 'claude', endedAt: T + 70e3, log: [{ step: 'change', at: T }, { step: 'run', at: T + 9e3 }, { step: 'analyze', at: T + 60e3 }] },
      { title: '换大一点的网络', done: true, met: 0, total: 1, metrics: { d: .61 }, provider: 'codex', endedAt: T + 78e3, log: [{ step: 'change', at: T }, { step: 'run', at: T + 9e3 }] },
      { title: '地面摩擦随机化', failed: '显存不够', provider: 'codex', endedAt: T + 30e3, log: [{ step: 'change', at: T }, { step: 'run', at: T + 9e3 }] }] } }] } },
};
// one step after another, and the 总管 asked how it goes: its report is the same card (:::steps, 2026-12-24)
const ONE = { request: 's2', title: '调研', steps: [
  { name: 'Gemini 会员研究报告 · 你已跳过', state: 'done' }, { name: '读最新论文 · 已读 4 篇', state: 'done', took: 48e3 },
  { name: '判断值不值得做', state: 'doing', since: T + 48e3, live: { step: '独立点评唱反调与复核', who: 'Claude', trail: [
    { id: 'trend', label: '查方向近年发文趋势', state: 'done', basis: '依据：近一年发文多了两成，还在往上走' },
    { id: 'assess', label: '四维评分', state: 'done', basis: '依据：已读 4 篇论文，全文 3 篇；湿滑地面没有公开的测法，这一块是空白', scores: [{ k: '新颖性', n: 4 }, { k: '重要性', n: 4 }, { k: '可行性', n: 3 }, { k: '先发优势', n: 2 }] },
    { id: 'critic', label: '独立点评', state: 'doing' }] } },
  { name: '比较方案', state: 'todo' }, { name: '独立复核', state: 'todo' }] };
const one = () => runLanes.card('survey', { id: 's2', text: '湿滑地面怎么刹得更短', startedAt: T }, () => ONE, { running: true }).at(-1);
const NAMES = { survey: '调研层', build: '开发层', writing: '写作层', research: '研究层' };

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-run-phone-')), shots = process.env.SHOTS || null, log = [];
  if (shots) fs.mkdirSync(shots, { recursive: true });
  let kind = 'survey', on = { running: true };
  const brief = () => { const run = kind === 'one' ? one() : runLanes.of(kind, DATA[kind], on).at(-1), id = run.request;
    return { goal: '', total: 1, done: 0, waiting: 0, working: 1, floors: [{ id: 'f1', level: 1, name: NAMES[kind] || '调研层', template: kind === 'one' ? 'survey' : kind, state: 'active', steps: null, rooms: [{ id, text: run.question, running: true, words: '在做', run }] }] }; };
  const state = { project: { name: '湿地刹车', folder: PAPER }, working: [] };
  const app = { appState: async () => state, listProjects: async () => [{ folder: PAPER, name: '湿地刹车', current: true, items: [], brief: brief() }], listRequests: async () => [], briefFor: () => brief(),
    boardFor: async () => ({ name: '湿地刹车', floors: kind === 'one' ? [{ ...brief().floors[0], steps: ONE }] : [], asked: [] }), asks: () => [], folderFor: async id => (id === projectId(PAPER) ? PAPER : null), ownsRequest: async (folder, id) => folder === PAPER && ['s1', 's2', 'b1'].includes(id),
    haltRequest: async (...a) => { log.push(['stop', ...a]); on = { running: false, held: true }; }, goOnRequest: async (...a) => { log.push(['go', ...a]); on = { running: true }; }, dropLane: async (...a) => { log.push(['drop', ...a]); },
    guideIdea: async ({ text } = {}) => (/查到哪了/.test(JSON.stringify(text ?? '')) && kind !== 'one' ? { reply: '正在做。', body: '正在做。\n:::steps 进展 floor=f1 request=' + brief().floors[0].rooms[0].id + '\n:::', choices: [], links: [] } : kind === 'one' ? { reply: '正在判断。', body: '正在判断值不值得做，还差独立点评。\n:::steps 调研进度 floor=f1 request=s2\n判断值不值得做 | 在做\n:::', choices: [], links: [] } : { reply: '好。', choices: [], links: [] }) };
  const link = new PhoneLink({ dataDir: dir, actions: app, interfaces: { lo: [{ family: 'IPv4', internal: false, address: '127.0.0.1' }] } });
  await link.start(0, '127.0.0.1');
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    for (const scheme of shots ? ['light', 'dark'] : ['light']) {
      log.length = 0; kind = 'survey'; on = { running: true };
      const page = await (await browser.newContext({ ...devices['iPhone 13'], colorScheme: scheme })).newPage(), errors = [];
      page.setDefaultTimeout(8000);
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()); });
      const snap = async name => { if (shots) { await page.waitForTimeout(1500); await page.screenshot({ path: path.join(shots, name + '-' + scheme + '.png') }); } };
      // no card of its own accord (2026-12-25): only in an answer, put there by the AI that answers
      const card = page.locator('.rn-card:not(.is-folded)').last(), send = async words => { await page.fill('#ask', words); await page.tap('#send'); };
      const show = async next => { kind = next; link.notify('requests', 'x'); await page.waitForTimeout(400); const n = await page.locator('.rn-card').count(); await send('刹车那个查到哪了');
        await page.waitForFunction(k => document.querySelectorAll('.rn-card').length === k, n + 1); await card.getByText(runLanes.of(kind, DATA[kind], on).at(-1).title, { exact: true }).waitFor(); };
      await page.goto(link.pairing().url);
      await page.waitForTimeout(800); assert.equal(await page.locator('.rn-card').count(), 0, 'no card of its own accord');
      await send('刹车那个查到哪了'); await card.waitFor();
      const drop = card.getByRole('button', { name: '先放下' });
      assert.equal(await drop.evaluate(b => getComputedStyle(b).opacity), '1', 'a finger does not hover: it is in sight');
      await snap('手机-1-调研');
      await drop.tap();
      for (let i = 0; i < 40 && !log.length; i++) await page.waitForTimeout(50);
      assert.deepEqual(log.shift(), ['drop', 's1', 'ai:a', PAPER]);
      // asked something else while it runs: the question and the answer go below, in sight; stopped, the card in the answer says so and nothing else comes up
      await page.fill('#ask', '查得怎么样'); await page.tap('#send');
      await page.getByText('好。', { exact: true }).waitFor(); await page.waitForTimeout(900);
      const order = () => page.locator('#chat').evaluate(n => [...n.children].filter(c => c.classList.contains('turn')).map(c => (c.querySelector('.me') ? 'me' : 'ai')));
      assert.deepEqual(await order(), ['me', 'ai', 'me', 'ai']);
      assert.ok(await page.getByText('好。', { exact: true }).evaluate(n => { const r = n.getBoundingClientRect(), v = document.querySelector('#chat-view').getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom; }), 'the answer is in sight');
      await snap('手机-1b-问一句');
      const was = DATA.survey.document;
      DATA.survey.document = { ...was, field: undefined, fieldStopped: { ...was.field, status: 'stopped', endedAt: Date.now() } };
      link.notify('requests', 'x');
      await page.locator('.rn-card[data-state=stopped]').waitFor(); await page.waitForTimeout(700);
      assert.deepEqual(await order(), ['me', 'ai', 'me', 'ai']);
      DATA.survey.document = was;
      await show('build'); await snap('手机-2-开发');
      await card.getByRole('button', { name: '停下' }).tap();
      await card.getByRole('button', { name: '接着做' }).waitFor();
      assert.deepEqual(log.shift(), ['stop', 'b1', PAPER]);
      assert.equal(await card.locator('.rn-lane.is-done').count(), 1);
      await card.getByRole('button', { name: '接着做' }).tap();
      await card.getByRole('button', { name: '停下' }).waitFor();
      assert.deepEqual(log.shift(), ['go', 'b1', PAPER]);
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing sticks out sideways');
      const clock = await page.evaluate(async () => {   // the clock jumps from second to second: nothing fades on it (2026-12-24)
        const b = [...document.querySelectorAll('.rn-card:not(.is-folded)')].at(-1).querySelector('.rn-num b'), seen = { ticks: 0, moving: 0 };
        const watch = new MutationObserver(() => { seen.ticks++; seen.moving += b.getAnimations().length; });
        watch.observe(b, { childList: true });
        await new Promise(done => setTimeout(done, 2300)); watch.disconnect(); return seen;
      });
      assert.ok(clock.ticks >= 1 && clock.moving === 0, JSON.stringify(clock));
      on = { running: true }; await show('writing'); await snap('手机-3-写作');
      on = { running: false }; await show('research'); await card.getByText('采用「加打滑惩罚」').waitFor(); await snap('手机-4-实验');
      // something said after it: one line, opened again by a tap
      await page.fill('#ask', '知道了'); await page.tap('#send');
      await page.locator('.rn-card').last().and(page.locator('.is-folded')).waitFor();
      await page.getByText('好。', { exact: true }).last().waitFor(); await snap('手机-5-折起');
      await page.locator('.rn-one').last().tap();
      await page.locator('.rn-card').last().and(page.locator(':not(.is-folded)')).waitFor();
      // one step after another: a card too, in the report when asked how it goes, and only there
      kind = 'one'; on = { running: true }; link.notify('requests', 'x');
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.fill('#ask', '现在到哪了'); await page.tap('#send');
      const report = page.locator('.an-b-steps .rn-card');
      await report.locator('.rn-score').first().waitFor();
      assert.equal(await card.filter({ hasText: '一步接一步' }).and(page.locator('.rn-card:not(.is-folded)')).count(), 1, 'one task, one card open');
      const why = report.locator('.rn-tap', { hasText: '四维评分' });
      await why.tap();
      assert.equal(await why.getAttribute('aria-expanded'), 'true');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing sticks out sideways');
      await snap('手机-7-问进度');
      await report.last().getByRole('button', { name: '停下' }).tap();
      for (let i = 0; i < 40 && !log.length; i++) await page.waitForTimeout(50);
      assert.deepEqual(log.shift(), ['stop', 's2', PAPER]);
      // (2026-12-25) many at once: only the ones in sight move; what comes in for the others is there when you get to them
      await page.evaluate(() => {
        const box = document.createElement('div'); box.id = 'many'; box.style.cssText = 'position:fixed;inset:0;overflow:auto;z-index:99;background:#fff'; document.body.append(box);
        window._many = (n, text, state = 'run', isFolded = false) => window.RunCard.show('many' + n, { request: 'many' + n, title: '调研', question: '第 ' + n + ' 件', state, startedAt: Date.now(), ...(state === 'done' ? { endedAt: Date.now() } : {}), sources: 1,
          lanes: [{ id: 'a', title: '读论文', state: state === 'done' ? 'done' : 'busy', startedAt: Date.now(), steps: [{ id: 's', icon: 'read', text, state: 'now' }] }] }, { isFolded });
        for (let n = 0; n < 8; n++) box.append(window._many(n, '旧的'));
      });
      const nth = n => page.locator('#many .rn-card').nth(n), moving = n => nth(n).evaluate(c => c.querySelector('.rn-step').checkVisibility({ contentVisibilityAuto: true }) && c.getAnimations({ subtree: true }).filter(a => a.effect.getComputedTiming().iterations === Infinity).length || 0);
      await page.locator('#many .rn-card.is-away').last().waitFor({ state: 'attached' });
      assert.ok(await moving(0) > 0); assert.equal(await moving(7), 0, 'out of sight it stands still');
      const tall = () => page.locator('#many').evaluate(b => b.scrollHeight), before = await tall();
      await page.evaluate(() => { for (let n = 0; n < 8; n++) window._many(n, '新的'); });
      assert.equal(await nth(0).locator('.rn-step .rn-tx').textContent(), '新的'); assert.equal(await nth(7).locator('.rn-step .rn-tx').textContent(), '旧的', 'not drawn while nobody sees it');
      await nth(7).evaluate(c => c.scrollIntoView());
      await page.waitForFunction(() => document.querySelectorAll('#many .rn-card')[7].querySelector('.rn-step .rn-tx').textContent === '新的');
      assert.ok(await moving(7) > 0); assert.equal(await moving(0), 0);
      assert.equal(await tall(), before, 'the room does not change its height under you');
      await page.evaluate(() => window._many(0, '完了', 'done'));
      assert.equal(await nth(0).getAttribute('data-state'), 'done', 'how it ended is never late');
      await page.evaluate(() => window._many(7, '新的', 'run', true)); assert.equal(await moving(7), 0, 'folded: still');
      await page.evaluate(() => document.getElementById('many').remove());
      assert.deepEqual(errors, []);
      await page.context().close();
    }
    console.log('run card phone e2e ok');
  } finally {
    await browser.close(); await link.stop(); fs.rmSync(dir, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exit(1); });

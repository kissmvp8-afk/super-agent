'use strict';
// The phone's page in a real browser (Playwright, a phone-sized Chromium), against the real phone link (src/phone.js) with a fake
// app behind it: pair by the QR code's address, send a request, open it, unfold the progress pill, approve the outline on the
// phone, accept a module, say what is wrong with another. With SHOTS=<folder> it also saves screenshots (light and dark).
//
//     node test/phone-e2e.js            (Linux, macOS, Windows; no window needed)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const { PhoneLink } = require('../src/phone');

function fakeApp() {
  const log = [];
  const requests = [
    { id: 'r1', text: '做一个记账小工具，能记每天花了多少钱，月底看图表', outline: { versions: 2, approved: false }, work: null },
    { id: 'r0', text: '把首页的按钮改成圆角', outline: { versions: 1, approved: true }, work: { done: 2, total: 2, finished: true, applied: true } },
  ];
  const outline = {
    goal: '一个手机上也能用的小账本：随手记一笔，月底自动出图表。',
    modules: [
      { name: '记一笔', what: '输入金额、类别和备注，保存到本机。', criteria: [{ text: '填好金额点保存，列表里马上出现这一笔' }, { text: '金额不是数字时提示' }] },
      { name: '账本列表', what: '按天分组显示每一笔，可以删除。', criteria: [{ text: '按日期从新到旧排列' }] },
      { name: '月底图表', what: '按类别画饼图，按天画折线。', criteria: [{ text: '切换月份图表跟着变' }] },
    ],
    questions: ['金额要不要支持外币？'],
  };
  let approved = false;
  let work = null;
  const app = {
    log,
    appState: async () => ({ project: { name: '记账小工具', folder: '/tmp/x' }, working: work && work.live ? { request: 'r1' } : null }),
    listRequests: async () => requests.slice().reverse(),
    submitRequest: async text => {
      const item = { id: 'r' + (requests.length + 1), text, outline: { versions: 0, approved: false }, work: null };
      requests.push(item);
      log.push(['submit', text]);
      return item;
    },
    outlineState: async id => id === 'r1' ? { latest: { version: 2, outline }, approval: approved ? {} : null, running: false }
      : { latest: null, approval: null, running: false },
    startWords: async () => ({ title: '按第 2 版大纲开工？', detail: 'Claude 写代码，Codex 检查。\n\n一个模块一个模块地做；最多 2 小时，随时可以停下。' }),
    approveOutline: async (id, { version }) => {
      log.push(['approve', id, version]);
      approved = true;
      requests[0].outline.approved = true;
      work = {
        goal: outline.goal, grant: { active: true }, live: true,
        modules: [
          { index: 0, name: '记一笔', what: outline.modules[0].what, state: 'accepting', plain: '等你验收', criteria: [
            { index: 1, text: '填好金额点保存，列表里马上出现这一笔', result: null }, { index: 2, text: '金额不是数字时提示', result: null }] },
          { index: 1, name: '账本列表', what: outline.modules[1].what, state: 'waiting', plain: '还没开始', working: true, criteria: [] },
          { index: 2, name: '月底图表', what: outline.modules[2].what, state: 'waiting', plain: '还没开始', criteria: [] },
        ],
      };
      requests[0].work = { done: 0, total: 3, finished: false, applied: false };
      return { approved: true };
    },
    workState: async id => (id === 'r1' && work ? { ...work, live: work.live } : null),
    startWork: async () => ({ started: true }),
    stopWork: async id => { log.push(['stop', id]); work.live = false; return { stopped: true }; },
    decide: async (id, module, criterion, passed, reason) => {
      log.push(['decide', module, criterion, passed, reason]);
      work.modules[module].criteria[criterion - 1].result = passed;
      return work;
    },
    retry: async () => work,
    reviseOutline: async (id, note) => { log.push(['revise', id, note]); },
  };
  return app;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-phone-e2e-'));
  const shots = process.env.SHOTS || null;
  const app = fakeApp();
  const link = new PhoneLink({ dataDir: dir, actions: app, interfaces: { lo: [{ family: 'IPv4', internal: false, address: '127.0.0.1' }] } });
  await link.start(0, '127.0.0.1');
  const browser = await chromium.launch();
  try {
    for (const scheme of shots ? ['light', 'dark'] : ['light']) {
      const context = await browser.newContext({ ...devices['iPhone 13'], colorScheme: scheme });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text()); });   // the computer away on purpose
      const snap = async name => { if (shots) { await page.waitForTimeout(650); await page.screenshot({ path: path.join(shots, scheme + '-' + name + '.png') }); } };

      await page.goto(link.pairing().url);
      await page.locator('#home').waitFor();
      assert.ok(!page.url().includes('pair='), 'the one-time code leaves the address bar');
      await page.locator('#link.on').waitFor();
      await page.locator('.card', { hasText: '记账小工具' }).waitFor();
      assert.equal(await page.locator('#project').textContent(), '记账小工具');
      await snap('1-home');

      if (scheme === 'light') {
        await page.fill('#ask', '加一个导出 Excel 的按钮');
        await page.click('#send');
        await page.locator('.card', { hasText: '导出 Excel' }).waitFor();
        assert.deepEqual(app.log.at(-1), ['submit', '加一个导出 Excel 的按钮']);
      }

      await page.locator('.card', { hasText: '记账小工具' }).click();
      await page.locator('#detail.open').waitFor();
      await page.locator('.dcard .q', { hasText: '按第 2 版大纲开工？' }).waitFor();
      if (scheme === 'light') assert.equal((await page.locator('#pill-count').textContent()).trim(), '3 个模块');
      await page.locator('.mods .head', { hasText: '记一笔' }).click();
      await page.locator('.mods li.open').waitFor();
      await snap('2-outline');

      await page.click('#pill');
      await page.locator('#plan.show').waitFor();
      await snap('3-plan-open');
      await page.click('#plan-close');
      await page.locator('#plan').waitFor({ state: 'hidden' });

      if (scheme === 'light') {
        await page.fill('#say', '图表改成柱状图');
        await page.click('#say-send');
        await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('改大纲'));
        assert.deepEqual(app.log.at(-1), ['revise', 'r1', '图表改成柱状图']);

        await page.locator('.opt', { hasText: '确认，按这一版开工' }).click();
        await page.locator('#confirm.show').waitFor();
        assert.match(await page.locator('#confirm-words').textContent(), /最多 2 小时/);
        await snap('4-confirm');
        await page.click('#confirm-yes');
        await page.locator('.dcard .q', { hasText: '做好了，按这几条验收一下' }).waitFor();
        assert.deepEqual(app.log.find(l => l[0] === 'approve'), ['approve', 'r1', 2]);
        assert.equal((await page.locator('#pill-count').textContent()).trim(), '0/3');

        await page.locator('.judge .ok').first().click();
        await page.locator('.crow .yes').first().waitFor();
        await page.locator('.judge button', { hasText: '不对' }).first().click();
        await page.locator('#confirm.show').waitFor();
        await page.fill('#confirm-note', '输入字母没有提示');
        await page.click('#confirm-yes');
        await page.locator('.crow .no').first().waitFor();
        assert.deepEqual(app.log.filter(l => l[0] === 'decide'), [['decide', 0, 1, true, null], ['decide', 0, 2, false, '输入字母没有提示']]);
      }
      await snap('5-work');
      await page.click('#pill');
      await page.locator('#plan.show').waitFor();
      await snap('6-plan-work');
      await page.click('#plan-close');

      // the computer goes away: the page keeps what it last saw and says so
      if (scheme === 'light') {
        await page.click('#back');
        await page.locator('#detail.open').waitFor({ state: 'detached' }).catch(() => {});
        await link.stop();
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.locator('#link.off').waitFor();
        assert.match(await page.locator('#link').textContent(), /电脑不在线/);
        await page.fill('#ask', '电脑不在时写的需求');
        await page.click('#send');
        await page.locator('#queued:not([hidden])').waitFor();
        await snap('7-offline');
        await link.start(0, '127.0.0.1').catch(() => {});
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('phone e2e: ok');
  } finally {
    await browser.close();
    await link.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

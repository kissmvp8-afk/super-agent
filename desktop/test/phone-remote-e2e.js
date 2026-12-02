'use strict';
// The phone as a remote control when the network is not kind, in a real phone-sized Chromium against the real phone link
// (src/phone.js) with a fake computer behind it:
//   * one QR code, every address: the page opened at one of the computer's addresses moves by itself to the best one the
//     computer names (state.addresses), signed in there with a one-time code; the old address keeps working;
//   * a short drop says nothing; a decision made while the computer is away is kept on the phone and sent when it is back.
//
//     node test/phone-remote-e2e.js            (PW_CHROMIUM=<path> for another Chromium)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const { PhoneLink } = require('../src/phone');

function fakeApp() {
  const log = [];
  let drafts = [{ id: 'd1', name: '温度调参专家', triggers: ['温度'], checks: [{ level: 'must', text: '先跑基线' }] }];
  const app = {
    log,
    appState: async () => ({ project: { name: 'tita', folder: '/tmp/tita' }, working: [], handsOff: 'watch', expertDrafts: drafts }),
    listProjects: async () => [{ folder: '/tmp/tita', name: 'tita', current: true, items: [] }],
    listRequests: async () => [],
    listMessages: async () => [],
    decideExpertDraft: async (id, keep) => { log.push(['draft', id, keep]); drafts = drafts.filter(d => d.id !== id); },
  };
  return app;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-phone-remote-'));
  const app = fakeApp();
  // the computer's "home Wi-Fi" address is 127.0.0.2; the page is first opened at 127.0.0.1 (as if from an older QR code)
  const link = new PhoneLink({ dataDir: dir, actions: app, interfaces: { en0: [{ family: 'IPv4', internal: false, address: '127.0.0.2' }] } });
  const { port } = await link.start(0, '0.0.0.0');
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    const context = await browser.newContext({ ...devices['iPhone 13'], deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const first = 'http://127.0.0.1:' + port, best = 'http://127.0.0.2:' + port;
    await page.goto(link.pairing().url.replace(best, first));

    // moved by itself to the address the computer names first, and signed in there
    await page.waitForURL(url => url.href.startsWith(best), { timeout: 15000 });
    await page.locator('#link-s.on').waitFor();
    assert.equal(link.devices().length, 1, 'still one phone');
    assert.ok(await page.evaluate(() => Boolean(localStorage.getItem('sa.token'))));

    // the computer away: a decision is kept here, and sent once it is back
    await page.locator('#nudge:not([hidden])').click();
    const keep = page.getByRole('button', { name: '留下', exact: true });
    await keep.waitFor();
    await context.setOffline(true);
    await keep.click();
    await page.getByText('已经记下，连上后自动发送').waitFor();
    assert.deepEqual(app.log, []);
    assert.equal((await page.evaluate(() => JSON.parse(localStorage.getItem('sa.outbox') || '[]'))).length, 1);
    await context.setOffline(false);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.getByText('刚才记下的 1 个操作已发送').waitFor({ timeout: 15000 });
    assert.deepEqual(app.log, [['draft', 'd1', true]]);

    // a short drop: nothing on the screen says the computer is away
    await context.setOffline(true);
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    await page.waitForTimeout(3000);
    assert.equal(await page.locator('#link-s.off').count(), 0, 'a few seconds away is not 「电脑不在线」');
    await context.setOffline(false);

    // the first address still works for this phone (the Android app falls back to it)
    const old = await context.newPage();
    await old.goto(first + '/');
    assert.equal(await old.evaluate(() => Boolean(localStorage.getItem('sa.token'))), true);
    assert.deepEqual(errors, []);

    // inside the Android app: the page tells it every address, and 「有事等你时通知我」 hands it this address's token (InboxJob)
    const appContext = await browser.newContext({ ...devices['Pixel 7'], deviceScaleFactor: 1 });
    await appContext.addInitScript(() => {
      const calls = window.shellCalls = [];
      let on = false;
      window.SuperAgentShell = {
        remember: (here, list) => calls.push(['remember', here, JSON.parse(list)]),
        notifyOn: (here, token, seq) => { on = true; calls.push(['notifyOn', here, typeof token, seq]); },
        notifying: () => on,
        needPair: () => calls.push(['needPair']),
      };
    });
    const inApp = await appContext.newPage();
    inApp.on('pageerror', e => errors.push(e.message));
    await inApp.goto(link.pairing().url);
    await inApp.locator('#link-s.on').waitFor();
    await inApp.waitForFunction(() => window.shellCalls.some(c => c[0] === 'remember'));
    assert.deepEqual((await inApp.evaluate(() => window.shellCalls)).find(c => c[0] === 'remember'), ['remember', best, [best]]);
    await inApp.click('#menu');   // the bell sits under the projects, in the drawer
    const bell = inApp.locator('#notify:not([hidden])');
    await bell.waitFor();
    assert.match(await bell.innerText(), /有事等你时通知我/);
    await bell.click();
    await inApp.getByText('通知开好了').waitFor();
    assert.deepEqual((await inApp.evaluate(() => window.shellCalls)).find(c => c[0] === 'notifyOn'), ['notifyOn', best, 'string', 0]);
    await inApp.locator('#notify[hidden]').waitFor({ state: 'attached' });
    assert.deepEqual(errors, []);
    console.log('phone remote e2e: ok');
  } finally {
    await browser.close();
    await link.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });

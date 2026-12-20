'use strict';
// Set GEMINI_EXTENSION_DOM_TEST=1 when Chromium policy prohibits unpacked extensions. Both modes
// run local HTML in Chromium and the real desktop HTTP bridge with a disposable profile and no account.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { GeminiMemberBridge } = require('../src/gemini-member-bridge');
const { chromium } = require('playwright');

const extension = path.join(__dirname, '..', 'gemini-extension');
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function until(probe, explanation) {
  const end = Date.now() + 18000;
  do { const value = await probe(); if (value) return value; await pause(90); } while (Date.now() < end);
  throw new Error(explanation);
}
function fixturePage(scenario) {
  const official = { chinese: ['添加文件', '提交', '开始研究', '报告已就绪', '打开'],
    traditional: ['新增檔案', '提交', '開始研究', '報告已準備就緒', '開啟'],
    english: ['Add Files', 'Submit', 'Start research', 'Your report is ready', 'Open'] }[scenario];
  return `<main><section data-test-id="composer"><div id="tools"><button aria-haspopup="menu">${official?.[0] || 'Tools'}</button></div>
    <textarea aria-label="Ask Gemini"></textarea><button id="send">${official?.[1] || 'Send'}</button></section></main>
    <script>
    const scenario = ${JSON.stringify(scenario)}, official = ${JSON.stringify(official) || 'null'};
    const root = document.querySelector('main'), menu = document.querySelector('#tools');
    window.clicks = { tools: 0, deep: 0, send: 0, start: 0 };
    menu.querySelector('button').onclick = () => {
      clicks.tools++; menu.innerHTML = '<div role="menu"><button role="menuitem">Deep Research</button></div>';
      menu.querySelector('button').onclick = () => {
        clicks.deep++; menu.innerHTML = '<button aria-pressed="true">Deep Research</button>';
      };
    };
    if (scenario === 'signin') {
      const signin = document.createElement('button'); signin.id = 'signin'; signin.textContent = 'Sign in'; root.append(signin);
    }
    if (scenario === 'challenge') {
      const dialog = document.createElement('div'); dialog.setAttribute('role','dialog'); dialog.textContent = '请先完成人机验证'; root.append(dialog);
    }
    document.querySelector('#send').onclick = () => {
      clicks.send++;
      const question = root.querySelector('textarea').value;
      history.replaceState({}, '', (scenario === 'switched' ? '/u/73/app' : location.pathname) + '/fixture_' + scenario);
      root.innerHTML = '<user-query><p class="query-text"></p></user-query><model-response><article>ordinary chat answer</article></model-response>';
      root.querySelector('.query-text').textContent = question;
      if (scenario === 'ordinary') return;
      const plan = document.createElement('deep-research-plan'), button = document.createElement('button');
      button.textContent = official?.[2] || 'Start research'; plan.append(button); root.append(plan);
      if (scenario === 'old') root.querySelector('.query-text').textContent = 'Old, unrelated conversation';
      button.onclick = () => {
        clicks.start++; plan.remove();
        const status = document.createElement('div'); status.setAttribute('role','status');
        status.textContent = 'Research in progress'; root.append(status);
        setTimeout(() => {
          status.textContent = official?.[3] || 'Research report is ready';
          const result = document.createElement('research-report');
          const article = document.createElement('article'); article.textContent = 'Measured results with known limits. '.repeat(9);
          const a = document.createElement('a'); a.href = 'https://doi.org/10.5555/fixture'; a.textContent = 'Paper';
          article.append(a); result.append(article);
          const citations = document.createElement('research-sources');
          citations.innerHTML = '<a href="https://www.google.com/url?q=https%3A%2F%2Farxiv.org%2Fabs%2F2401.00001">Source</a>';
          result.append(citations);
          if (official) {
            const card = document.createElement('deep-research-card'), open = document.createElement('button');
            open.textContent = official[4]; card.append(open); root.append(card);
            open.onclick = () => { open.remove(); root.append(result); };
          } else root.append(result);
        }, 150);
      };
    };
    </script>`;
}
// For managed Chromium installations where the administrator prohibits installing any unpacked
// extension, exercise the same scripts and DOM with only chrome.* messaging/storage substituted.
async function simulatedBrowser(context, port, loseAck) {
  const id = 'b'.repeat(32), origin = 'chrome-extension://' + id;
  const stored = {}, pages = new Map();
  const noop = { addListener() {} };
  let inbox, worker, activeUrl, online = true;
  let polling = false, startup;
  const alarms = { create(name) { assert.equal(name, 'research'); polling = true; },
    clear(name) { assert.equal(name, 'research'); polling = false; }, onAlarm: noop };
  const runtime = { id, getURL: tail => origin + '/' + tail, onInstalled: noop, onStartup: { addListener(fn) { startup = fn; } }, onMessage: { addListener(fn) { inbox = fn; } } };
  const local = {
    async setAccessLevel({ accessLevel }) { assert.equal(accessLevel, 'TRUSTED_CONTEXTS'); },
    async set(value) { Object.assign(stored, structuredClone(value)); },
    async get(keys) { return Object.fromEntries([keys].flat().map(k => [k, structuredClone(stored[k])])); },
    async remove(key) { delete stored[key]; },
  };
  await context.addInitScript(({ id, source }) => {
    Object.defineProperty(window, 'chrome', { value: { runtime: { id, onMessage: {
      addListener(fn) { window.requestResearch = msg => new Promise(resolve => fn(msg, { id }, resolve)); },
    } } }, configurable: true });
    // Isolated fixture HTML under our control; never load real Gemini with this shim.
    new Function(source)();
  }, { id, source: fs.readFileSync(path.join(extension, 'content.js'), 'utf8') });
  const tabs = {
    async query(filter) {
      assert.equal(JSON.stringify(filter), JSON.stringify({ active: true, currentWindow: true, url: 'https://gemini.google.com/*' }));
      return activeUrl ? [{ url: activeUrl }] : [];
    },
    async create({ url }) {
      const page = await context.newPage();
      const id = pages.size + 1;
      pages.set(id, page);
      await page.goto(url);
      return { id };
    },
    async get(id) {
      const page = pages.get(id);
      if (!page || page.isClosed()) throw Error('closed');
      return { id, status: 'complete', url: page.url() };
    },
    async sendMessage(id, msg) { return pages.get(id).evaluate(m => window.requestResearch(m), msg); },
    onUpdated: noop,
  };
  const source = fs.readFileSync(path.join(extension, 'background.js'), 'utf8');
  function boot() {
    worker = vm.createContext({ chrome: { runtime, alarms, storage: { local }, tabs }, setTimeout: () => {}, AbortSignal,
      fetch: async (url, options) => {
        if (!online) throw Error('temporary offline');
        assert.ok(url.startsWith('http://127.0.0.1:19483/v1/'));
        const res = await fetch(url.replace(':19483', ':' + port), { ...options, headers: { ...options.headers, Origin: origin } });
        if (url.endsWith('/event') && JSON.parse(options.body).type === 'prepared' && loseAck()) {
          assert.equal(res.status, 200); throw Error('ack lost after durable receipt');
        }
        return res;
      } });
    vm.runInContext(source, worker);
  }
  boot();
  const popup = message => new Promise(resolve => inbox(message, { id, url: runtime.getURL('popup.html') }, resolve));
  return { tick: () => vm.runInContext('wake()', worker), reboot: boot, restore: () => startup(), polling: () => polling, activate(url) { activeUrl = url; }, online(value) { online = value; }, status: () => popup({ type: 'status' }),
    pair: async code => { assert.deepEqual((await popup({ type: 'pair', code })).ok, true); } };
}
async function run() {
  const shim = process.env.GEMINI_EXTENSION_DOM_TEST === '1';
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-gemini-browser-'));
  let scenario, loseAck = false, context, browser;
  const received = new Map(), unexpected = [];
  const bridge = new GeminiMemberBridge({ dir, port: 0, onReport(report) { received.set(report.request, report); return true; } });
  try {
    const { port } = await bridge.start();
    const build = path.join(dir, 'extension');
    fs.cpSync(extension, build, { recursive: true });
    for (const file of ['background.js', 'manifest.json']) {
      const full = path.join(build, file);
      fs.writeFileSync(full, fs.readFileSync(full, 'utf8').replaceAll('127.0.0.1:19483', '127.0.0.1:' + port));
    }
    const config = process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : { channel: 'chromium' };
    if (shim) {
      browser = await chromium.launch(config);
      context = await browser.newContext();
    } else {
      context = await chromium.launchPersistentContext(path.join(dir, 'profile'), { ...config,
        // Nothing goes online: every host but the local bridge fails to resolve, so a load the fixture route did not catch fails
        // here instead of reaching the real Gemini (a CI runner has a network).
        args: ['--disable-extensions-except=' + build, '--load-extension=' + build, '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
    }
    await context.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.origin === 'https://gemini.google.com' && /^\/(?:u\/\d+\/)?app(?:\/|$)/.test(url.pathname)) {
        return route.fulfill({ contentType: 'text/html; charset=utf-8', body: fixturePage(scenario) });
      }
      if (url.origin === 'http://127.0.0.1:' + port || url.protocol === 'chrome-extension:') return route.continue();
      unexpected.push(url.origin); return route.abort();
    });
    let adapter;
    if (shim) {
      adapter = await simulatedBrowser(context, port, () => { const current = loseAck; loseAck = false; return current; });
    } else {
      const sw = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker');
      const origin = 'chrome-extension://' + new URL(sw.url()).host;
      const popup = await context.newPage(); await popup.goto(origin + '/popup.html');
      adapter = { tick: () => sw.evaluate(() => wake()), pair: async code => {
        await popup.locator('#code').fill(code); await popup.locator('#pair button').click();
        await popup.locator('#pair').waitFor({ state: 'hidden' });
      } };
    }
    if (shim) { await adapter.restore(); assert.equal(adapter.polling(), false); }
    await adapter.pair(bridge.pairing().code);
    if (shim) assert.equal(adapter.polling(), true);
    const folder = '/synthetic/project';
    async function begin(kind, mode = 'deep') {
      scenario = kind;
      const before = context.pages().length;
      bridge.enqueue({ folder, request: kind, question: 'Research the limits of test ' + kind, mode });
      const page = await until(async () => { await adapter.tick(); return context.pages().length > before && context.pages().at(-1); },
        'expected exactly one fresh research tab');
      // A tab the extension opens itself (chrome.tabs.create) starts loading before Playwright has attached context.route to it, so
      // that first load misses the fixture and fails (chrome-error://, see --host-resolver-rules). Load it once more, now through the fixture route.
      if (!shim) {
        await page.waitForLoadState('domcontentloaded').catch(() => {});
        if (page.url().startsWith('chrome-error://')) await page.reload();
      }
      await page.locator('main').waitFor();
      return page;
    }
    const wait = (kind, phase) => until(async () => { await adapter.tick(); return bridge.job(folder, kind)?.phase === phase; },
      'expected ' + phase + ' for ' + kind);
    for (const [kind, mode] of [['english', 'normal'], ['chinese', 'deep'], ['traditional', 'deep']]) {
      const page = await begin(kind, mode);
      await wait(kind, 'done');
      assert.deepEqual(await page.evaluate(() => clicks), { tools: 1, deep: 1, send: 1, start: 1 });
      const report = received.get(kind);
      assert.equal(report.url, 'https://gemini.google.com/app/fixture_' + kind);
      assert.deepEqual(report.links, ['https://doi.org/10.5555/fixture', 'https://arxiv.org/abs/2401.00001']);
      assert.match(report.text, /Measured results/);
      assert.doesNotMatch(report.text, /ordinary chat answer|Start research|Research in progress/);
    }
    const signin = await begin('signin');
    await wait('signin', 'blocked');
    assert.equal(await signin.evaluate(() => clicks.send), 0);
    assert.match(bridge.job(folder, 'signin').reason, /登录/);
    await signin.locator('#signin').evaluate(el => el.remove());
    assert.equal(bridge.retry(folder, 'signin').phase, 'queued');
    await wait('signin', 'done');
    assert.equal(await signin.evaluate(() => clicks.send), 1);
    const old = await begin('old');
    await wait('old', 'blocked');
    assert.equal(await old.evaluate(() => clicks.start), 0);
    const challenged = await begin('challenge');
    await wait('challenge', 'blocked');
    assert.deepEqual(await challenged.evaluate(() => clicks), { tools: 0, deep: 0, send: 0, start: 0 });
    const ordinary = await begin('ordinary');
    await wait('ordinary', 'prepared');
    for (let n = 0; n < 3; n++) await adapter.tick();
    assert.equal(await ordinary.evaluate(() => clicks.send), 1);
    assert.ok(!received.has('ordinary'));
    bridge.skip(folder, 'ordinary');
    if (shim) {
      loseAck = true;
      const lost = await begin('lost');
      await wait('lost', 'prepared');
      adapter.reboot();
      for (let n = 0; n < 3; n++) await adapter.tick();
      assert.equal(await lost.evaluate(() => clicks.send), 0, 'losing the prepare response must never authorize a send');
      adapter.online(false); await adapter.tick();
      assert.equal((await adapter.status()).paired, true, 'temporary offline keeps the paired identity');
      adapter.online(true);
      bridge.disconnect();
      await adapter.tick();
      assert.equal((await adapter.status()).paired, false, 'a revoked identity may pair again');
      assert.equal(adapter.polling(), false);
      await adapter.pair(bridge.pairing().code);
      await adapter.tick();
      assert.equal((await adapter.status()).paired, true);
      assert.equal(await lost.evaluate(() => clicks.send), 0, 're-pairing did not duplicate the ambiguous submission');
      bridge.skip(folder, 'lost');
      adapter.activate('https://gemini.google.com/u/1/app/existing?keep=private#ignored');
      await adapter.pair(bridge.pairing().code);
      const secondAccount = await begin('second-account');
      await wait('second-account', 'done');
      assert.equal(secondAccount.url(), 'https://gemini.google.com/u/1/app/fixture_second-account');
      assert.equal(received.get('second-account').url, secondAccount.url());
      const existing = await begin('inflight');
      await wait('inflight', 'prepared');
      adapter.activate('https://gemini.google.com/u/2/app');
      await adapter.pair(bridge.pairing().code);
      await wait('inflight', 'done');
      assert.equal(received.get('inflight').url, 'https://gemini.google.com/u/1/app/fixture_inflight');
      assert.equal(await existing.evaluate(() => clicks.send), 1);
      const switched = await begin('switched');
      assert.equal(switched.url(), 'https://gemini.google.com/u/2/app');
      await wait('switched', 'blocked');
      assert.equal(await switched.evaluate(() => clicks.start), 0);
      assert.ok(!received.has('switched'));
    }
    assert.deepEqual(unexpected, []);
    console.log((shim ? 'Chromium DOM + simulated chrome.* transport' : 'Native Chromium MV3 extension') +
      ' + desktop HTTP bridge: both depths, plan start, completed report, sign-in/retry, challenge and unrelated replies passed.');
  } finally {
    if (context) await context.close();
    if (browser) await browser.close();
    await bridge.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });

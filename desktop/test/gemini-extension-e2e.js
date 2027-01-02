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
// The layouts of the newer page: tools behind a bare 「+」 beside the box, 「对话 / 任务」 under it, names only in data-test-id or an icon.
// 'plus-only' is the one that offers Deep Research nowhere: its menu has files only.
const NEWER = ['plus', 'plus-nested', 'tasks', 'plus-only'];
function newerPage(scenario) {
  return `<nav><button id="old-chat">Deep Research</button><button aria-label="发起新对话">+</button></nav><main><div class="shell"><div class="frame">
      <div id="tools"><button id="plus" aria-haspopup="menu" ${scenario === 'plus-nested' ? 'data-test-id="input-area-add-menu-button"' : 'aria-label="打开添加菜单"'}><span class="icon">add_2</span></button></div>
      <textarea aria-label="问问 Gemini"></textarea><button id="model" aria-haspopup="menu">模型</button><button id="send" aria-label="发送消息">send</button></div></div>
      <div id="sides"><button role="tab" id="chat">对话</button><button role="tab" id="task">任务</button></div></main>
    <script>
    const scenario = ${JSON.stringify(scenario)}, root = document.querySelector('main'), tools = document.querySelector('#tools'), plus = document.querySelector('#plus');
    window.clicks = { plus: 0, deep: 0, send: 0, start: 0, task: 0, chat: 0, wrong: 0 };
    let tasks = false;
    for (const id of ['#old-chat', '#model', 'nav [aria-label]']) document.querySelector(id).onclick = () => clicks.wrong++;
    document.querySelector('#task').onclick = () => { clicks.task++; tasks = true; };
    document.querySelector('#chat').onclick = () => { clicks.chat++; tasks = false; };
    const close = () => tools.querySelector('[role="menu"]')?.remove();
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
    const item = (words, run) => { const b = document.createElement('div'); b.setAttribute('role', 'menuitemcheckbox'); b.innerHTML = words; b.onclick = run; return b; };
    const pick = () => { clicks.deep++; close(); const chip = document.createElement('button'); chip.setAttribute('aria-label', '取消选择“深度研究”'); chip.textContent = '深度研究'; tools.append(chip); };
    const research = () => item('<div>travel_explore</div><div>深度研究</div><div>获取详细报告</div>', pick);
    plus.onclick = () => {
      clicks.plus++; close();
      const menu = document.createElement('div'); menu.setAttribute('role', 'menu');
      menu.append(item('上传文件', () => clicks.wrong++));
      if (scenario === 'plus' || (scenario === 'tasks' && tasks)) menu.append(research());
      if (scenario === 'plus-nested') menu.append(item('更多工具', () => menu.append(research())));
      tools.append(menu);
    };
    document.querySelector('#send').onclick = () => {
      clicks.send++;
      const question = root.querySelector('textarea').value;
      history.replaceState({}, '', location.pathname + '/fixture_' + scenario);
      root.innerHTML = '<user-query><p class="query-text"></p></user-query>';
      root.querySelector('.query-text').textContent = question;
    };
    </script>`;
}
function fixturePage(scenario) {
  if (NEWER.includes(scenario)) return newerPage(scenario);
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
    for (const kind of ['plus', 'plus-nested', 'tasks']) {
      const page = await begin(kind);
      await wait(kind, 'prepared');
      await until(async () => { await adapter.tick(); return await page.evaluate(() => clicks.send); }, 'the question is sent on ' + kind);
      assert.deepEqual(await page.evaluate(() => [clicks.deep, clicks.send, clicks.wrong, clicks.task]), [1, 1, 0, kind === 'tasks' ? 1 : 0], kind);
      bridge.skip(folder, kind);
    }
    const nowhere = await begin('plus-only');
    await until(async () => { await adapter.tick(); return bridge.job(folder, 'plus-only')?.phase === 'blocked'; }, 'a page without Deep Research says so');
    assert.match(bridge.job(folder, 'plus-only').reason, /无法确认已选深度研究/);
    assert.deepEqual(await nowhere.evaluate(() => [clicks.send, clicks.wrong, clicks.task, clicks.chat]), [0, 0, 1, 1], 'nothing is sent, and the page is put back on 对话');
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

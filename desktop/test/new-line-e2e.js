'use strict';
// 「新消息」线 (renderer/new-line.js) in the real window and in the phone's chat: opened at the line, gone the next time, none for what
// arrives in front of you. No AI, no network. SHOTS=<folder> saves screenshots, light and dark.
//
//   xvfb-run -a node test/new-line-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron, chromium, devices } = require('playwright');
const { RoomLog } = require('../src/room-log');
const { PhoneLink } = require('../src/phone');
const DESKTOP = path.resolve(__dirname, '..'), shots = process.env.SHOTS || null;

const HOUR = 3600e3, now = Date.now(), LINES = [
  ['user', '记一笔的金额能不能支持语音输入？'], ['coordinator', '可以。金额框旁边会加一个麦克风按钮，识别出来先让你确认数字再存，免得把「十五」听成「五十」。'],
  ['user', '好，那分类呢？'], ['coordinator', '分类先给十二个常用的，可以自己加、改名、换图标。删掉的分类，旧账会并进「其他」。'],
  ['user', '月底我想看一张总表'], ['coordinator', '排在第三个模块，按分类画一圈占比，再按天画一条线。'],
];
// 24 already read, then 3 more that came in the night
const talk = (role, assistant) => Array.from({ length: 27 }, (_, n) => {
  const [who, text] = n < 24 ? LINES[n % 6] : ['coordinator', ['「记一笔」写好了，12 个测试全过，已经交给另一家 AI 检查。', '检查通过。顺手改了一处：负数金额现在会提醒你。', '「月度报表」开工了，大约中午能看到第一版。'][n - 24]];
  return { id: 'c-' + String(n + 1).padStart(12, '0'), role: who === 'user' ? role : assistant, text, at: now - (n < 24 ? 30 * HOUR - n * 60e3 : 2 * HOUR - n * 60e3) };
});
const NEW = /^新消息 · /;

// where the line stands in what scrolls it, and whether the end is in sight
const standing = (page, box) => page.locator(box).evaluate(b => {
  const line = b.querySelector('.talk-new'), r = b.getBoundingClientRect();
  return { line: line && line.textContent, next: line && line.nextElementSibling?.dataset.id, count: b.querySelectorAll('.talk-new').length,
    from: line && Math.round(line.getBoundingClientRect().top - r.top), height: b.clientHeight, gap: Math.round(b.scrollHeight - b.scrollTop - b.clientHeight) };
});
const atLine = (s, id) => {
  assert.equal(s.count, 1); assert.match(s.line, NEW); assert.equal(s.next, id);
  assert.ok(s.from >= 0 && s.from < s.height - 20, 'the line is in sight: ' + JSON.stringify(s));
};

async function desktop(work) {
  const userData = path.join(work, 'data'), home = path.join(work, 'home'), bin = path.join(work, 'bin'), A = path.join(work, '记账小工具'), B = path.join(work, '读书笔记');
  for (const dir of [userData, home, bin, A, B]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\necho "9.9.9 (fake)"\n', { mode: 0o755 });
  const messages = talk('user', 'coordinator');
  fs.writeFileSync(path.join(userData, 'projects-coord.json'), JSON.stringify({ [A]: { messages }, [B]: { messages: messages.slice(0, 2) } }));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project: A, projects: [A, B], available: ['claude'], connected: { claude: true }, roles: { plan: 'claude' } }));
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', NPM_CONFIG_OFFLINE: 'true',
      SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  try {
    await require('./test-keychain').testKeychain(app);
    await app.evaluate(({ net }) => { net.fetch = async () => new Response('{}', { status: 200 }); });
    const page = await app.firstWindow();
    page.setDefaultTimeout(15000);
    page.on('pageerror', e => errors.push(e.message));
    await page.waitForLoadState('domcontentloaded');
    await page.setViewportSize({ width: 1180, height: 560 });
    // in front of the person or not: said by the test (there is no window manager here to give the window the focus)
    const front = yes => page.evaluate(on => { window.__front = on; if (on) window.dispatchEvent(new Event('focus')); }, yes);
    const snap = async name => { if (shots) for (const colorScheme of ['light', 'dark']) { await page.emulateMedia({ colorScheme }); await page.waitForTimeout(700); await page.screenshot({ path: path.join(shots, name + '-' + colorScheme + '.png') }); } };
    const set = async seen => {
      // before the page's own scripts, so the page being left cannot write its own over it
      await page.addInitScript(([k, home]) => {
        window.__front = true; document.hasFocus = () => window.__front;
        localStorage.setItem('chat.seen', JSON.stringify(k)); localStorage.setItem('assistant.talk', JSON.stringify(home));
      }, [seen, talk('me', 'ai')]);
      await page.reload(); await page.waitForLoadState('domcontentloaded');
    };
    await set({ home: messages[23].at, ['room:' + A]: messages[23].at });
    await page.locator('.talk-new').first().waitFor({ state: 'attached' }); await page.waitForTimeout(900);
    const homeAt = await page.locator('.talk-new').first().evaluate(n => { n.parentElement.dataset.e2e = 'home'; return n.parentElement.clientHeight; });
    assert.ok(homeAt > 0);
    atLine(await standing(page, '[data-e2e=home]'), messages[24].id);
    await snap('首页');
    const go = async name => {
      if (await page.locator('#left-toggle').getAttribute('aria-expanded') === 'false') await page.locator('#left-toggle').click();
      await page.locator('#projects-list').getByText(name, { exact: true }).click();
      await page.waitForFunction(n => document.querySelectorAll('.hub-stream [data-id]').length === n, name === '记账小工具' ? 27 : 2, { timeout: 15000 });
      await page.waitForTimeout(900);
    };
    const room = () => standing(page, '#chat-scroll');
    await go('记账小工具');
    atLine(await room(), messages[24].id);
    await snap('电脑');
    // read to the end: it stays while they are here, and is gone the next time
    await page.locator('#chat-scroll').evaluate(n => { n.dispatchEvent(new WheelEvent('wheel')); n.scrollTop = n.scrollHeight; });
    await page.waitForTimeout(200);
    assert.equal((await room()).count, 1);
    await go('读书笔记'); await go('记账小工具');
    assert.equal((await room()).count, 0); assert.ok((await room()).gap < 3, 'without a line it opens at the end');
    // the page settles after the first scroll (seen on a real Mac: the box below grew, the end was 255 px away): it is still at the end
    const box = grown => page.locator('#chat-scroll').evaluate((n, px) => { n.style.marginBottom = px; n.querySelector('.hub-stream').lastElementChild.style.paddingBottom = px; }, grown);
    await box('200px'); await page.waitForTimeout(300);
    assert.ok((await room()).gap < 3, 'a page that settles late still ends at the end: ' + JSON.stringify(await room()));
    // one that comes in front of them has no line, one that comes while they are in another program has
    const log = new RoomLog(userData);
    const say = async (id, text) => {
      log.append(A, { id, role: 'coordinator', to: null, text, at: Date.now() });
      await app.evaluate(({ BrowserWindow }, folder) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('coordinator:changed', { folder }); }, A);
      await page.locator('.hub-stream [data-id="' + id + '"]').waitFor({ state: 'attached' }); await page.waitForTimeout(700);
    };
    await page.waitForTimeout(4000);
    await say('c-live00000001', '第一版好了。');
    assert.equal((await room()).count, 0);
    assert.ok((await room()).gap < 3, 'and they still see it');
    await box(''); await page.waitForTimeout(300);
    // reading further up, a page that changes its size does not take them down
    await page.locator('#chat-scroll').evaluate(n => { n.dispatchEvent(new WheelEvent('wheel')); n.scrollTop = 200; }); await page.waitForTimeout(100);
    await box('120px'); await page.waitForTimeout(300);
    assert.equal(await page.locator('#chat-scroll').evaluate(n => n.scrollTop), 200);
    await box(''); await page.locator('#scroll-bottom').click(); await page.waitForTimeout(900);
    await front(false);
    await say('c-away00000001', '长的一段：\n' + '这一段很长。\n'.repeat(40));
    await say('c-away00000002', '又一句。');
    await front(true);
    const back = await room();
    assert.equal(back.count, 1); assert.equal(back.next, 'c-away00000001');
    assert.ok(back.from >= 0 && back.from < back.height * .3 && back.gap > 200, 'they come back to the line, not to the end: ' + JSON.stringify(back));
    // moved there by something else than the wheel (Tab to a button, a jump): a redraw does not pull it back
    await page.locator('.hub-stream [data-id="c-away00000002"]').evaluate(n => n.scrollIntoView()); await page.waitForTimeout(200);
    const moved = await page.locator('#chat-scroll').evaluate(n => n.scrollTop);
    await app.evaluate(({ BrowserWindow }, folder) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('coordinator:changed', { folder }); }, A);
    await page.locator('#composer, #input').first().evaluate(() => window.dispatchEvent(new Event('resize'))); await page.waitForTimeout(700);
    assert.ok(Math.abs(await page.locator('#chat-scroll').evaluate(n => n.scrollTop) - moved) < 3, 'it stays where it was taken');
    await page.locator('#chat-scroll').evaluate(n => { n.scrollTop -= 300; }); await page.waitForTimeout(200);
    await page.locator('#scroll-bottom').click(); await page.waitForTimeout(900);
    assert.ok((await room()).gap < 3, '回到底部 goes past the line');
    assert.deepEqual(errors, []);
    console.log('电脑：停在线上、看过就没有、眼前来的不画线、离开时来的画线');
  } finally { await app.close(); }
}

async function phone(work) {
  const state = { project: null, working: [] };
  const link = new PhoneLink({ dataDir: work, interfaces: { lo: [{ family: 'IPv4', internal: false, address: '127.0.0.1' }] },
    actions: { appState: async () => state, listProjects: async () => [], listRequests: async () => [], asks: () => [] } });
  await link.start(0, '127.0.0.1');
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    const page = await (await browser.newContext({ ...devices['iPhone 13'] })).newPage(), errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(link.pairing().url); await page.locator('#ask').waitFor();
    const keys = await page.evaluate(() => Object.keys(localStorage));
    const prefix = keys.find(k => k.endsWith('token')).slice(0, -5), messages = talk('me', 'ai');
    await page.evaluate(([p, m, at]) => { localStorage.setItem(p + 'assistant', JSON.stringify(m)); localStorage.setItem('chat.seen', JSON.stringify({ phone: at })); }, [prefix, messages, messages[23].at]);
    await page.reload(); await page.locator('.talk-new').waitFor(); await page.waitForTimeout(900);
    const chat = () => standing(page, '#chat-view');
    atLine(await chat(), messages[24].id);
    if (shots) for (const colorScheme of ['light', 'dark']) { await page.emulateMedia({ colorScheme }); await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, '手机-' + colorScheme + '.png') }); }
    await page.locator('#chat-view').evaluate(n => { n.dispatchEvent(new Event('touchmove')); n.scrollTop = n.scrollHeight; }); await page.waitForTimeout(200);
    await page.locator('#tab-board').click(); await page.waitForTimeout(700); await page.locator('#tab-chat').click(); await page.waitForTimeout(900);
    assert.equal((await chat()).count, 0, 'read: gone the next time');
    assert.deepEqual(errors, []);
    console.log('手机：停在线上、看过就没有');
  } finally { await browser.close(); await link.stop(); }
}

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-new-line-'));
  try { await desktop(work); await phone(fs.mkdtempSync(path.join(work, 'phone-'))); console.log('PASS new-line-e2e'); }
  finally { fs.rmSync(work, { recursive: true, force: true }); }
})().catch(error => { console.error(error); process.exit(1); });

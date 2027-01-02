'use strict';
// 灵动岛跟到桌面顶上 in the real app (desk-isle.js): it comes out when the window is not in front and something is going on, an option
// tapped there is answered by the app's own page, and it goes away when the window is back, when the person turns it off and when
// the app closes. SUPER_AGENT_DESK_SHOTS=<dir> also saves screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright/test');
const { Settings } = require('../src/settings');
const { ProjectStore } = require('../src/project-store');
const DESKTOP = path.resolve(__dirname, '..');

const curve = { kind: 'curve', points: [.82, .79, .66, .58], target: .5, unit: 'm', label: '刹车距离' };
const cells = { kind: 'cells', done: 3, total: 9, doing: 1 };
const work = { items: [{ id: 'a', project: 'tita 刹车论文', floorName: '研究层', level: 2, live: curve }, { id: 'b', project: '记账小程序', floorName: '开发层', level: 1, live: cells }], waits: 0, card: null };
const card = { id: 'choose:gone:3', question: '下一轮怎么走？', where: '2F 研究层 · 第 3 轮', projectName: 'tita 刹车论文', why: '审稿人多半会问换个速度稳不稳', recommended: 0, live: curve,
  options: [{ label: '补跑 2 m/s 对照', consequence: '约 20 分钟，结论更站得住' }, { label: '直接上 MPC', consequence: '那条线已经在跑，合并结论' }, { label: '到这里为止', consequence: '把 0.54 交给写作层' }] };

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'desk-isle-e2e-'));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data'), project = path.join(root, '记账小工具');
  for (const dir of [bin, home, data, project]) fs.mkdirSync(dir);
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  new Settings(path.join(data, 'settings.json')).setProject(project);
  // one learned rule in this project: widening it to every project is a question for the person; and the 总管 asked something yesterday
  fs.writeFileSync(path.join(data, 'permits.json'), JSON.stringify({ permits: [], streaks: {}, log: [], lifts: {}, resume: [],
    rules: [{ id: 'r-e2e1', category: 'apply', folder: project, source: 'learned', createdAt: Date.now(), lastUsedAt: null, uses: 0 }] }));
  new ProjectStore(path.join(data, 'projects-coord.json')).appendMessage(project, { role: 'coordinator', kind: 'answer', text: '先定一下颜色', choice: { question: '按钮用什么颜色？',
    options: [{ label: '酒红', consequence: '和标题一致', say: '我选「酒红」' }, { label: '墨绿', consequence: '更安静', say: '我选「墨绿」' }], recommended: 0, why: '已经在用' } });
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [], shots = process.env.SUPER_AGENT_DESK_SHOTS;
  // an app that ends by itself says so, and the run never waits on it for good
  let closing = false, last = '';
  app.process().stderr.on('data', d => { last = (last + d).slice(-4000); });
  app.process().once('exit', (code, signal) => { if (!closing) { console.error('the app ended by itself', { code, signal }, last); process.exit(1); } });
  setTimeout(() => { console.error('desk-isle e2e: still not done after 4 minutes', last); app.process().kill('SIGKILL'); process.exit(1); }, 240000).unref();
  // the window goes behind another program and comes back, as the system would say it
  const main = event => app.evaluate(({ BrowserWindow }, event) => BrowserWindow.getAllWindows().find(w => /renderer\/index\.html$/.test(w.webContents.getURL())).emit(event), event);
  const deskState = () => app.evaluate(({ BrowserWindow, screen }) => {
    const w = BrowserWindow.getAllWindows().find(w => /desk-isle\.html$/.test(w.webContents.getURL()));
    return w ? { visible: w.isVisible(), focusable: w.isFocusable(), top: w.isAlwaysOnTop(), bounds: w.getBounds(), workTop: screen.getDisplayMatching(w.getBounds()).workArea.y } : null;
  });
  const until = async (test, what) => { for (let i = 0; i < 80; i++) { const v = await deskState(); if (test(v)) return v; await new Promise(r => setTimeout(r, 100)); } throw new Error(what + '：' + JSON.stringify(await deskState())); };
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(20000);
    await page.waitForFunction(() => window.Isle && document.getElementById('desk-isle-on').checked);
    await page.waitForTimeout(800);
    const tell = view => page.evaluate(v => window.superAgent.isleDesk(v), view);

    // what the 总管 asked is on the desktop as soon as the person is elsewhere, and a tap answers it in that project's conversation
    const opened = app.waitForEvent('window');
    await main('blur');
    const desk = await opened;
    desk.on('pageerror', e => errors.push('desk: ' + e.message));
    await desk.locator('.isle-opt.rec', { hasText: '酒红' }).waitFor();
    assert.match(await desk.locator('.isle-card h3').innerText(), /按钮用什么颜色/);
    await desk.waitForTimeout(600);
    if (shots) { fs.mkdirSync(shots, { recursive: true }); await desk.screenshot({ path: path.join(shots, 'desk-choice.png'), omitBackground: true }); }
    await desk.locator('.isle-opt', { hasText: '墨绿' }).click();
    const answered = () => JSON.stringify(new ProjectStore(path.join(data, 'projects-coord.json')).get(project).messages.map(m => m.choiceAnswered ?? null));
    for (let i = 0; i < 100 && !answered().includes('1'); i++) await page.waitForTimeout(100);
    assert.match(answered(), /1/, 'the option is ticked in the conversation');
    await desk.waitForFunction(() => document.getElementById('isle-ask').hidden, null, { polling: 100 });   // by the clock: its window may already be away, where no frame is drawn
    // nothing going on: nothing on the desktop
    await tell({ items: [], waits: 0, card: null });
    await until(s => !s?.visible, 'an idle app leaves the desktop alone');
    // work going on
    await tell(work);
    const small = await until(s => s?.visible && s.bounds.height < 100, '桌面上应当出现');
    assert.equal(small.focusable, false, 'it never takes the keyboard from the program in front');
    assert.equal(small.top, true);
    await desk.locator('#isle .isle-live .k-curve').waitFor();
    // close under the menu bar (2026-12-24), level with the buttons in the title bar of the program under it
    assert.equal(small.bounds.y + await desk.locator('#isle').evaluate(e => e.offsetTop) - small.workTop, 6);
    assert.match(await desk.locator('#isle .isle-live').innerText(), /0\.58/);
    assert.equal(await desk.locator('#isle .isle-more').isVisible(), true, 'the second piece of work is a drop beside it');
    assert.equal(await desk.evaluate(() => typeof window.superAgent), 'undefined', "the app's own API is not there");
    if (shots) { fs.mkdirSync(shots, { recursive: true }); await desk.waitForTimeout(900); await desk.screenshot({ path: path.join(shots, 'desk-live.png'), omitBackground: true }); }

    // something to decide: it grows into the card; an option that is gone says so, 稍后 folds it
    await tell({ ...work, waits: 1, card });
    await desk.locator('.isle-opt').first().waitFor();
    await until(s => s.bounds.height > small.bounds.height, '窗口应当先长高');
    await desk.waitForTimeout(900);
    if (shots) await desk.screenshot({ path: path.join(shots, 'desk-ask.png'), omitBackground: true });
    const box = await desk.locator('#isle-ask').boundingBox(), size = await desk.evaluate(() => [innerWidth, innerHeight]);
    assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= size[0] && box.y + box.height <= size[1], 'the whole card is inside its window');
    await desk.locator('.isle-opt').first().click();
    await desk.locator('.isle-card-error', { hasText: '已经变了' }).waitFor();
    await desk.locator('.isle-later').click();
    await until(s => s.bounds.height === small.bounds.height, '收起后窗口也收回去');
    assert.match(await desk.locator('#attention-button').innerText(), /待你处理 1/);

    // (2027-01-02) several told to stop: the whole list unfolds on the desktop, the app stays behind, and a second tap folds it
    const front = () => app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows().find(w => /renderer\/index\.html$/.test(w.webContents.getURL())); w.__shown ??= (w.on('show', () => { w.__came = true; }), true); return w.__came === true; });
    await front();
    const stopped = Array.from({ length: 24 }, (_, i) => ({ id: 'gone' + i, name: '第 ' + (i + 1) + ' 件', project: '记账小程序' }));
    await tell({ items: [], waits: 0, card: null, held: { items: stopped } });
    await desk.locator('#isle .isle-held-name', { hasText: '24 件' }).click();
    await desk.locator('#isle-held-sheet').waitFor();
    await until(s => s.bounds.height > small.bounds.height, '窗口应当先长高');
    assert.equal(await desk.locator('.isle-held-row').count(), 24, 'none left out');
    await desk.waitForTimeout(900);
    if (shots) await desk.screenshot({ path: path.join(shots, 'desk-held.png'), omitBackground: true });
    const held = await desk.locator('#isle-held-sheet').boundingBox(), room = await desk.evaluate(() => [innerWidth, innerHeight]);
    assert.ok(held.x >= 0 && held.y >= 0 && held.x + held.width <= room[0] && held.y + held.height <= room[1], 'the whole list is inside its window');
    await desk.locator('.isle-held-row .isle-go').first().click();   // answered by the app's own page: it knows no such work
    await desk.locator('#isle .isle-flash-text', { hasText: '已经接上了' }).waitFor();
    await desk.locator('#isle .isle-held-name').click();
    await desk.locator('#isle-held-sheet').waitFor({ state: 'hidden' });
    await until(s => s.bounds.height === small.bounds.height, '收起后窗口也收回去');
    assert.equal(await front(), false, 'the app never came forward');

    // minimized with only something the app itself must settle, then with nothing going on: it stays, quieter each time
    await main('focus');
    await until(s => !s?.visible, '回到软件就收起');
    await tell({ items: [], waits: 2, card: null });
    await main('minimize');
    await until(s => s?.visible, '最小化后还在');
    await desk.waitForFunction(() => /待你处理 2/.test(document.getElementById('attention-button').innerText));
    await desk.waitForTimeout(900);
    if (shots) await desk.screenshot({ path: path.join(shots, 'desk-waits.png'), omitBackground: true });
    await tell({ items: [], waits: 0, card: null, rest: '托管 · 我盯着' });
    await desk.locator('#isle-rest', { hasText: '托管 · 我盯着' }).waitFor();
    assert.equal(await desk.locator('#attention-button').isVisible(), false);
    assert.equal((await deskState()).visible, true, '空闲时是一颗安静的胶囊');
    await desk.waitForTimeout(900);
    if (shots) await desk.screenshot({ path: path.join(shots, 'desk-rest.png'), omitBackground: true });
    await tell(work);

    // 「请你定夺」 stands here by itself while another program is in front: a script cannot answer it, one tap does, and the app stays behind
    const widen = () => page.evaluate(() => { window.__widened = window.superAgent.widenRule('r-e2e1').then(v => v.rules.find(r => r.id === 'r-e2e1')); });
    await widen();
    const yes = desk.locator('.isle-opt', { hasText: '所有项目都自动放行' });
    await yes.waitFor();
    await desk.waitForTimeout(4000);   // the last real tap was a while ago
    await yes.evaluate(b => b.click());
    await desk.locator('.isle-card-error', { hasText: '直接点' }).waitFor();
    if (shots) await desk.screenshot({ path: path.join(shots, 'desk-permit.png'), omitBackground: true });
    await yes.click();
    assert.equal((await page.evaluate(() => window.__widened)).folder, null, 'the tap widened the rule');
    await desk.waitForFunction(() => document.getElementById('isle-ask').hidden, null, { polling: 100 });
    await page.locator('#ask-dock .ask-card').waitFor({ state: 'detached' });   // answered once, everywhere

    // back in the app, or turned off in the settings: gone
    await main('focus');
    await until(s => !s?.visible, '回到软件就收起');
    await main('blur');
    await until(s => s?.visible, '又切走就再出来');
    assert.equal(await page.evaluate(() => window.superAgent.isleDeskOn(false)), false);
    await until(s => !s?.visible, '关掉就不出来');
    assert.equal(JSON.parse(fs.readFileSync(path.join(data, 'settings.json'), 'utf8')).deskIsle, false, 'and it stays off');
    assert.deepEqual(errors, []);
    console.log('desk-isle e2e ok');
  } catch (error) {
    console.error(error);   // said before closing, which can fail too
    throw error;
  } finally {
    closing = true;
    await app.close();
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().catch(error => { console.error(error); process.exit(1); });

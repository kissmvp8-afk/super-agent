'use strict';
// 对话框里的权限请求 in the real window (chat-ask.js + renderer/ask-card.js): a question that needs the person's yes appears as a
// card above the chat box, the page's own script cannot answer it, a real click does. SUPER_AGENT_ASK_SHOTS=<dir> also saves
// screenshots (light and dark).
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ask-card-e2e-'));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data'), project = path.join(root, '记账小工具');
  for (const dir of [bin, home, data, project]) fs.mkdirSync(dir);
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  const settings = new Settings(path.join(data, 'settings.json'));
  settings.setProject(project); settings.setHandsOff('watch');
  // one learned rule in this project: widening it to every project is a question for the person
  fs.writeFileSync(path.join(data, 'permits.json'), JSON.stringify({ permits: [], streaks: {}, log: [], lifts: {}, resume: [],
    rules: [{ id: 'r-e2e1', category: 'apply', folder: project, source: 'learned', createdAt: Date.now(), lastUsedAt: null, uses: 0 }] }));
  const shots = process.env.SUPER_AGENT_ASK_SHOTS;
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  try {
    const page = await app.firstWindow(); page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 1280, height: 820 });
    await page.waitForFunction(() => document.getElementById('ask-dock'));
    await page.waitForTimeout(600);

    await page.evaluate(() => { window.__widened = window.superAgent.widenRule('r-e2e1').then(v => v.rules.find(r => r.id === 'r-e2e1')); });
    const card = page.locator('#ask-dock .ask-card');
    await card.waitFor();
    assert.match(await card.locator('.ask-title').innerText(), /所有项目里都自动放行/);
    assert.deepEqual(await card.locator('.ask-btn').allInnerTexts(), ['先不了', '所有项目都自动放行']);
    await page.waitForTimeout(500);
    // the page's own script cannot say yes: neither a scripted click nor calling the API
    const forged = await page.evaluate(async () => {
      const id = document.querySelector('#ask-dock .ask-card').dataset.id;
      try { await window.superAgent.askAnswer(id, 0); return 'answered'; } catch (e) { return e.message; }
    });
    assert.match(forged, /点卡片上的按钮/, 'a scripted answer is refused');
    await page.evaluate(() => document.querySelector('#ask-dock .ask-btn.is-main').click());
    await page.locator('#ask-dock .ask-error').waitFor();
    assert.match(await page.locator('#ask-dock .ask-error').innerText(), /点卡片上的按钮/);
    assert.equal(await page.evaluate(() => Promise.race([window.__widened.then(() => 'answered'), new Promise(r => setTimeout(() => r('waiting'), 300))])), 'waiting');
    if (shots) {
      fs.mkdirSync(shots, { recursive: true });
      await page.evaluate(() => document.querySelectorAll('#ask-dock .ask-error').forEach(n => n.remove()));
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(shots, 'ask-' + scheme + '.png') });
      }
      await page.locator('#ask-dock .ask-unfold').click().catch(() => {});
      await page.waitForTimeout(300);
      await page.screenshot({ path: path.join(shots, 'ask-open-dark.png') });
      await page.emulateMedia({ colorScheme: 'light' });
    }
    // a real click answers it
    await page.locator('#ask-dock .ask-btn.is-main').click();
    const rule = await page.evaluate(() => window.__widened);
    assert.equal(rule.folder, null, 'the click widened the rule');
    await page.locator('#ask-dock').waitFor({ state: 'hidden' });
    // in a project's chat room the card stands on the room's chat box; 先不了 answers with the way out
    await page.locator('.project-row', { hasText: '记账小工具' }).first().click().catch(() => page.getByText('记账小工具').first().click());
    await page.locator('#composer').waitFor({ state: 'visible' });
    await page.waitForTimeout(800);
    await page.evaluate(() => { window.__again = window.superAgent.widenRule('r-e2e1'); });
    await page.locator('#ask-dock .ask-card').waitFor();
    await page.waitForTimeout(600);
    const dock = await page.locator('#ask-dock').boundingBox(), box = await page.locator('#composer').boundingBox();
    assert.ok(Math.abs(dock.y + dock.height + 8 - box.y) < 3, 'the card stands right on the chat box');
    if (shots) await page.screenshot({ path: path.join(shots, 'ask-room-light.png') });
    await page.locator('#ask-dock .ask-btn.is-quiet').click();
    await page.evaluate(() => window.__again);
    await page.locator('#ask-dock').waitFor({ state: 'hidden' });
    assert.deepEqual(errors, []);
    console.log('ask-card e2e ok');
  } finally {
    await app.close().catch(() => {});
  }
})().catch(error => { console.error(error); process.exit(1); });

'use strict';
// Run on an isolated display with no external services, a disposable project and a fresh profile.
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { Settings } = require('../src/settings');

async function run() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-team-settings-'));
  const data = path.join(home, 'profile'), project = path.join(home, 'study');
  fs.mkdirSync(project);
  const file = path.join(data, 'settings.json');
  const settings = new Settings(file);
  settings.setProject(project);
  settings.setRemote(false);
  const cwd = path.resolve(__dirname, '..');
  let app;
  try {
    app = await _electron.launch({ cwd, executablePath: require('electron'), args: ['--no-sandbox', cwd],
      env: { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
        DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '',
        SUPER_AGENT_OFFLINE: '1', SUPER_AGENT_USER_DATA: data, NPM_CONFIG_OFFLINE: 'true' } });
    const page = await app.firstWindow();
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.waitForFunction(() => Boolean(window.superAgent?.collaborationView));
    await page.setViewportSize({ width: 1120, height: 760 });
    await page.waitForFunction(() => document.body.innerText.includes('study'));
    if (!await page.locator('#settings-button').isVisible()) await page.locator('#left-toggle').click();
    await page.locator('#settings-button').click();
    await page.locator('#phone-button').click();
    await page.locator('#team-settings > summary').click();
    await page.locator('#team-project').filter({ hasText: 'study' }).waitFor();
    await page.locator('#team-name').fill('实验室');
    await page.locator('#team-owner').fill('ou_offline');
    await page.locator('#team-save').click();
    await page.locator('#team-status').filter({ hasText: '已保存' }).waitFor();
    assert.equal(new Settings(file).teamFor(project), '实验室');
    await page.locator('#team-list summary').first().click();
    await page.locator('#team-list button').first().click();
    await page.locator('#team-status').filter({ hasText: '已追加' }).waitFor();
    const view = await page.evaluate(() => window.superAgent.collaborationView());
    assert.equal(view.entries.length, 1);
    await page.locator('#phone-role').selectOption('member');
    await page.locator('#phone-qr-note').filter({ hasText: '仅录入「study」' }).waitFor();
    assert.deepEqual(errors, []);
    console.log('Team opt-in, private expert snapshot and scoped phone QR passed');
  } catch (error) {
    const page = app?.windows()[0];
    if (page) console.log(await page.evaluate(() => [document.getElementById('team-status')?.textContent,
      document.getElementById('phone-error')?.textContent, document.body.innerText.slice(0, 120)]));
    throw error;
  } finally {
    await app?.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });

'use strict';
// Offline round trip through the desktop window. Linux: xvfb-run -a node test/parallel-worlds-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

async function run() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'shipping-'));
  const dir = path.join(work, 'data'), folder = path.join(work, '商城');
  for (const d of [dir, folder]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ project: folder, projects: [folder] }));
  const decisions = require('../src/decision-log').create({ file: path.join(dir, 'decisions.json') });
  const worlds = new (require('../src/parallel-worlds').Worlds)({ root: path.join(dir, 'worlds'), decisions });
  // Produce a decision through the real card. Declining the wider permission must leave it scoped.
  fs.writeFileSync(path.join(dir, 'permits.json'), JSON.stringify({ permits: [], streaks: {}, log: [], lifts: {}, resume: [],
    rules: [{ id: 'r-e2e1', category: 'apply', folder, source: 'learned', createdAt: Date.now(), lastUsedAt: null, uses: 0 }] }));
  fs.writeFileSync(path.join(folder, 'checkout.html'), '老结算');
  fs.writeFileSync(path.join(folder, 'shipping.js'), 'module.exports = 5;');
  const desktop = path.resolve(__dirname, '..');
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', desktop], cwd: desktop,
    env: { HOME: work, PATH: process.env.PATH, SHELL: '/bin/sh', LANG: 'C.UTF-8', DISPLAY: process.env.DISPLAY || '',
      XAUTHORITY: process.env.XAUTHORITY || '', SUPER_AGENT_USER_DATA: dir, SUPER_AGENT_OFFLINE: '1',
      SUPER_AGENT_PYTHON: process.env.SUPER_AGENT_PYTHON || 'python3' } });
  try {
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.setDefaultTimeout(10000);
    await page.setViewportSize({ width: 1260, height: 890 });
    await page.locator('#projects-list').getByText(path.basename(folder), { exact: true }).waitFor({ state: 'attached' });
    if ((await page.locator('#left-toggle').getAttribute('aria-expanded')) !== 'true') await page.locator('#left-toggle').click();
    const answer = async text => {
      const button = page.locator('#ask-dock .ask-btn').filter({ hasText: text });
      await button.waitFor();
      await page.waitForTimeout(require('../src/chat-ask').MIN_SHOWN_MS);
      await button.click();
    };
    await page.evaluate(() => { window.pendingChoice = window.superAgent.widenRule('r-e2e1'); });
    await answer('先不了');
    await page.evaluate(() => window.pendingChoice);
    const [{ at }] = decisions.list(folder);
    await page.locator('#nav-memory').click();
    const click = text => page.getByText(text, { exact: true }).click();
    await click('偏好与习惯');
    await page.locator('.mem-gems button').click();
    await click('平行世界');
    await click('从此处分叉');
    await page.locator('.mem-calls details details summary').click();
    const [{ id }] = (await worlds.list(folder, at)).worlds;
    const copy = worlds.code(folder, id).files;
    fs.writeFileSync(path.join(folder, 'checkout.html'), '主线结算');
    fs.writeFileSync(path.join(copy, 'checkout.html'), '另一种结算');
    fs.writeFileSync(path.join(copy, 'shipping.js'), 'module.exports = 0;');
    await click('选择性合回');
    await page.getByLabel('修改 shipping.js').check();
    await click('比较并重新验收');
    await answer('验收通过并合回');
    assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'permits.json'))).rules[0].folder, folder);
    await page.waitForFunction(() => document.body.innerText.includes('已合回 shipping.js'));
    assert.equal(fs.readFileSync(path.join(folder, 'checkout.html'), 'utf8'), '主线结算');
    assert.equal(fs.readFileSync(path.join(folder, 'shipping.js'), 'utf8'), 'module.exports = 0;');
    assert.deepEqual(errors, []);
    console.log('保留主线结算页，仅合回运费逻辑');
  } finally {
    await app.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

run().catch(error => { console.error(error); process.exitCode = 1; });

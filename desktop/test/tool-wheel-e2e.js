'use strict';
// 圆环菜单 in the real window: press the capsule, drag to a seat, let go and be there; on past the seat to one of its actions; back to
// the middle and nothing happens; a click keeps it open; the keyboard alone does all of it, and a space typed in a box stays a space.
// SUPER_AGENT_WHEEL_SHOTS=<dir> saves screenshots; SUPER_AGENT_E2E_DARK=1 takes them dark.
//
//   xvfb-run -a node test/tool-wheel-e2e.js
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { seed } = require('./works-seed');
const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'wheel-e2e-'));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data');
  for (const dir of [bin, home, data]) fs.mkdirSync(dir);
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  const made = seed({ data, root: path.join(root, 'projects') });
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ project: made.ledger, projects: Object.values(made) }));
  const shots = process.env.SUPER_AGENT_WHEEL_SHOTS, dark = process.env.SUPER_AGENT_E2E_DARK === '1';
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP, colorScheme: dark ? 'dark' : 'light',
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.locator('#projects-list .project-open').nth(2).waitFor();
    const { mouse, keyboard } = page, pill = page.locator('#tool-wheel'), wheel = page.locator('.tw');
    const snap = async name => { if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, (dark ? 'dark-' : 'light-') + name + '.png') }); } };
    const on = value => page.waitForFunction(v => document.querySelector('.tw')?.dataset.on === v, value);
    const shut = () => page.waitForFunction(() => document.querySelector('.tw').hidden);
    const still = () => page.waitForFunction(() => getComputedStyle(document.querySelector('.tw')).getPropertyValue('--tw-on').trim() === '1.000');
    let mid;
    const press = async () => {
      const b = await pill.boundingBox();
      await mouse.move(b.x + b.width / 2, b.y + b.height / 2);
      await mouse.down();
      await still();
      mid = await page.evaluate(() => ['--tw-x', '--tw-y'].map(v => parseFloat(getComputedStyle(document.querySelector('.tw')).getPropertyValue(v))));
    };
    const to = (deg, r) => mouse.move(mid[0] + r * Math.sin(deg * Math.PI / 180), mid[1] - r * Math.cos(deg * Math.PI / 180), { steps: 6 });

    // drag to a seat and let go
    await press();
    assert.equal(await pill.getAttribute('aria-expanded'), 'true');
    await snap('1-open');
    assert.deepEqual(await page.locator('.tw-pic > g > .tw-base .tw-tag').allTextContents(), ['等你', '白板', '搜索', '额度', '手机', '服务器', '团队', '浏览器'], 'every seat has its name before the hand comes near');
    assert.ok((await page.locator('.tw-pic > g > .tw-base .tw-tag').evaluateAll(all => all.map(t => +t.getAttribute('opacity')))).every(v => v === 1));
    await to(22, 120); await on('waits');
    await to(202, 120); await on('phone');
    await snap('2-seat');
    await mouse.up();
    await page.locator('#settings').waitFor();
    await page.waitForFunction(() => document.querySelector('.cr-nav [aria-current]')?.dataset.to === 'phone');
    await shut();
    assert.equal(await pill.locator('.tw-pill-name').innerText(), '快捷圆环', 'the capsule keeps its own name');
    await page.locator('#settings-close').click();
    await page.locator('#settings').waitFor({ state: 'hidden' });

    // on past the seat to what is finer in it; letting go goes there
    await press();
    await to(292, 120); await on('team');
    await to(292, 184); await on('team:0');
    await snap('3-action');
    assert.match(await page.locator('.tw-menu [id="' + await page.locator('.tw-menu').getAttribute('aria-activedescendant') + '"]').getAttribute('aria-label'), /^团队：专家公寓/);
    await mouse.up();
    await page.locator('.expert-dialog[open]').waitFor();
    await shut();
    await page.keyboard.press('Escape');
    await page.locator('.expert-dialog[open]').waitFor({ state: 'hidden' });

    // each part of 设置 straight from the ring
    for (const [deg, out, value, part] of [[248, 0, 'servers', 'servers-step'], [158, 0, 'costs', 'cost-step'], [22, 184, 'waits:0', 'permits']]) {
      await press();
      await to(deg, 120); if (out) await to(deg, out);
      await on(value);
      await mouse.up();
      await page.waitForFunction(id => document.querySelector('.cr-nav [aria-current]')?.dataset.to === id, part);
      await shut();
      await page.locator('#settings-close').click();
      await page.locator('#settings').waitFor({ state: 'hidden' });
    }
    // the browser's own small window
    const windows = () => app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().length), before = await windows();
    await press();
    await to(337, 120); await on('browser');
    await mouse.up();
    await shut();
    for (let i = 0; i < 100 && await windows() === before; i++) await page.waitForTimeout(50);
    assert.equal(await windows(), before + 1);
    await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows().sort((a, b) => b.id - a.id)[0].close());
    await page.locator('#projects-list .project-open').first().click();
    await page.locator('#input').waitFor();

    // back to the middle: nothing happens
    const title = await page.locator('#page-title').innerText();
    await press();
    await to(248, 120); await on('servers');
    await to(248, 20); await on('');
    await mouse.up();
    await shut();
    assert.equal(await page.locator('#page-title').innerText(), title);
    assert.equal(await page.locator('#settings').isVisible(), false);

    // a click keeps it open; a click beside it puts it away
    await press(); await mouse.up();
    await page.waitForFunction(() => document.querySelector('.tw').classList.contains('is-stay'));
    await mouse.click(1200, 200);
    await shut();

    // a space typed in the box is a space; the hot key opens it from there, arrows and Enter do the rest
    await page.locator('#input').click();
    await keyboard.type('a b');
    assert.equal(await page.locator('#input').inputValue(), 'a b');
    assert.equal(await wheel.isVisible(), false);
    await keyboard.press('Control+j');
    await still();
    await keyboard.press('ArrowRight'); await on('waits');
    await keyboard.press('ArrowLeft'); await on('browser');
    await keyboard.press('ArrowLeft'); await on('team');
    await keyboard.press('ArrowUp'); await on('team:0');
    await keyboard.press('ArrowDown'); await on('team');
    assert.match(await page.locator('#tw-item-7').getAttribute('aria-label'), /^浏览器，/);
    await keyboard.press('Escape');
    await shut();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'input', 'the box has the keyboard again');
    await keyboard.press('Control+j');
    await still();
    await keyboard.press('3'); await on('search');
    await keyboard.press('Enter');
    await page.locator('#palette-input').waitFor();
    await shut();
    await keyboard.press('Escape');
    await page.locator('#palette').waitFor({ state: 'hidden' });

    // the panel away: the capsule stays on the rail, and the ring still opens whole
    await page.locator('#left-toggle').click();
    await page.locator('#side-panel').waitFor({ state: 'hidden' });
    await page.locator('.side-rail #tool-wheel').waitFor();
    await pill.focus(); await keyboard.press('Enter');
    await still();
    const ring = await page.locator('.tw-base').first().boundingBox();
    assert.ok(ring.x >= 0 && ring.y >= 0, 'nothing of the ring is outside the window');
    await snap('4-rail');
    await keyboard.press('Escape');
    await shut();

    // 减少动态效果: it is simply there, and simply gone
    await page.emulateMedia({ reducedMotion: 'reduce', colorScheme: dark ? 'dark' : 'light' });
    await keyboard.press('Control+j');
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.tw')).getPropertyValue('--tw-on').trim()), '1.000');
    await keyboard.press('Escape');
    await shut();
    assert.deepEqual(errors, []);
    console.log('tool-wheel e2e: ok');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 });
  }
})().catch(error => { console.error(error); process.exit(1); });

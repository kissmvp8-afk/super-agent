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
    await to(22, 120); await on('home');
    await to(202, 120); await on('works');
    await snap('2-seat');
    await mouse.up();
    await page.locator('.wk.open').waitFor();
    await shut();
    assert.equal(await page.locator('#page-title').innerText(), '作品');
    assert.equal(await pill.locator('.tw-pill-name').innerText(), '作品');

    // on past the seat: its actions are the other projects; letting go goes there
    await press();
    await to(112, 120); await on('projects');
    await to(112, 184);
    await page.waitForFunction(() => /^projects:/.test(document.querySelector('.tw').dataset.on));
    await snap('3-action');
    const name = await page.locator('.tw-menu [id="' + await page.locator('.tw-menu').getAttribute('aria-activedescendant') + '"]').getAttribute('aria-label');
    await mouse.up();
    await page.waitForFunction(words => words.includes(document.querySelector('#page-title').textContent) && document.querySelector('#page-title').textContent !== '记账小程序', name);
    await shut();

    // back to the middle: nothing happens
    const title = await page.locator('#page-title').innerText();
    await press();
    await to(337, 120); await on('settings');
    await to(337, 20); await on('');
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
    await keyboard.press('ArrowRight'); await on('home');
    await keyboard.press('ArrowLeft'); await on('settings');
    await keyboard.press('ArrowUp'); await on('settings:0');
    await keyboard.press('ArrowDown'); await on('settings');
    assert.match(await page.locator('#tw-item-7').getAttribute('aria-label'), /^设置，/);
    await keyboard.press('Escape');
    await shut();
    assert.equal(await page.evaluate(() => document.activeElement.id), 'input', 'the box has the keyboard again');
    await keyboard.press('Control+j');
    await still();
    await keyboard.press('6'); await on('memory');
    await keyboard.press('Enter');
    await page.locator('.mem.open').waitFor();
    await shut();

    // the panel away: the capsule stands in the top bar, and the ring still opens whole
    await page.locator('#left-toggle').click();
    await page.locator('.bar #tool-wheel').waitFor();
    await pill.focus(); await keyboard.press('Enter');
    await still();
    const ring = await page.locator('.tw-base').first().boundingBox();
    assert.ok(ring.x >= 0 && ring.y >= 0, 'nothing of the ring is outside the window');
    await snap('4-bar');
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

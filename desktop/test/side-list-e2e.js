'use strict';
// The left panel in the real window (renderer/side-list.js, 2026-12-28 「甲 目录」): names one after another, a project that starts working goes up and
// grows without being drawn again, its line follows the AI, the progress shows only under the pointer or the keyboard, and one pale ground goes
// from the row that was chosen to the next. SUPER_AGENT_SIDE_SHOTS=<dir> saves screenshots.
//
//   xvfb-run -a node test/side-list-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'side-e2e-')));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data'), steps = path.join(root, 'steps.jsonl');
  for (const dir of [bin, home, data]) fs.mkdirSync(dir);
  fs.writeFileSync(steps, '');
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  // it prints what is added to steps.jsonl, as the real program streams its steps, until the line END
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs'), file = ${JSON.stringify(steps)};
if (process.argv.includes('--version')) { console.log('9.9.9 (fake)'); process.exit(0); }
if (!process.argv.includes('-p')) { console.log('登录成功'); process.exit(0); }
let said = 0;
setInterval(() => {
  const lines = fs.readFileSync(file, 'utf8').split('\\n').filter(Boolean);
  for (; said < lines.length; said++) { if (lines[said] === 'END') process.exit(1); console.log(lines[said]); }
}, 50);
`, { mode: 0o755 });
  const claude = (name, input) => fs.appendFileSync(steps, JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } }) + '\n');
  const folders = ['番茄钟', '宣传短片', '记账小程序'].map(n => path.join(root, n)), [first, , folder] = folders;
  const settings = new Settings(path.join(data, 'settings.json'));
  settings.setAvailable(['claude']); settings.setConnected('claude', true); settings.setRole('plan', 'claude');
  for (const f of folders) { fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'README.md'), '# x\n'); settings.setProject(f); }
  const shots = process.env.SUPER_AGENT_SIDE_SHOTS;
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);
    const side = page.locator('#side-left'), row = f => page.locator(`.project-row[data-folder="${f}"]`), chosen = page.locator('.pl-glide.on');
    const shoot = async name => {
      if (!shots) return;
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(900);
        await side.screenshot({ path: path.join(shots, name + (scheme === 'dark' ? '-深色' : '-浅色') + '.png') });
      }
    };
    // the pale ground stands exactly behind `on`, once it has arrived
    const groundOn = async on => expect(async () => {
      const [a, b] = await Promise.all([chosen.boundingBox(), on.boundingBox()]);
      assert.ok(Math.abs(a.x - b.x) < 2 && Math.abs(a.y - b.y) < 2 && Math.abs(a.height - b.height) < 2, JSON.stringify([a, b]));
    }).toPass({ timeout: 8000 });
    const away = () => page.mouse.move(900, 400);
    await page.waitForFunction(async () => (await window.superAgent?.state())?.providers.some(p => p.id === 'claude' && p.ready));
    await expect(page.locator('.project-row')).toHaveCount(3);
    await away();
    await groundOn(page.locator('#nav-home'));

    // nothing asked for: names one after another on a line, no marks
    const [a, b] = await Promise.all([row(folders[1]).boundingBox(), row(folders[2]).boundingBox()]);
    assert.ok(Math.abs(a.y - b.y) < 2 && a.x !== b.x, 'the quiet projects share a line: ' + JSON.stringify([a, b]));
    assert.equal(await side.locator('.project-row svg').count(), 0);
    assert.equal(await side.locator('.nav-item svg').count(), 0);
    await shoot('1-安静');

    // work begins: the same element goes up and grows, a line under it says what the AI does
    await row(folder).evaluate(e => { e.dataset.same = 'yes'; });
    const small = await row(folder).locator('.project-name').evaluate(e => parseFloat(getComputedStyle(e).fontSize));
    await page.evaluate(async () => {
      await window.superAgent.submitRequest('做一个记录喝水的小工具');
      const [item] = await window.superAgent.listRequests();
      window.superAgent.runPlanner(item.id, 'draft').catch(() => {});
    });
    await expect(row(folder)).toHaveClass(/k-work/);
    assert.equal(await row(folder).evaluate(e => e.dataset.same), 'yes', 'moved, not drawn again');
    assert.ok(await row(folder).locator('.project-name').evaluate(e => parseFloat(getComputedStyle(e).fontSize)) > small);
    assert.equal(await page.locator('.project-row').first().getAttribute('data-folder'), folder);
    claude('Bash', { command: 'npm test' });
    await expect(row(folder).locator('.pl-line')).toHaveText('Claude 在跑测试');
    claude('Edit', { file_path: 'a.js' });
    await expect(row(folder).locator('.pl-line')).toHaveText('Claude 在改文件');
    await expect(row(folder).locator('.doing-ring')).toBeVisible();

    // how far it has got: only while the pointer rests on it, or the keyboard does
    const more = row(folder).locator('.pl-more'), tall = async () => (await more.boundingBox()).height;
    assert.ok(await tall() < 1);
    await row(folder).hover();
    await expect.poll(tall).toBeGreaterThan(20);
    await expect(more).toContainText('做了 0 件，共 1 件');
    await shoot('2-停上去');
    await away();
    await expect.poll(tall).toBeLessThan(1);
    await page.locator('#nav-home').focus();
    await page.keyboard.press('Tab'); await page.keyboard.press('Tab');
    await expect(row(folder).locator('.project-open')).toBeFocused();
    await expect.poll(tall).toBeGreaterThan(20);
    await page.evaluate(() => document.activeElement.blur());
    await expect.poll(tall).toBeLessThan(1);
    await row(first).hover();
    await expect(page.locator('.pl-tell')).toHaveText('还没有需求');
    await expect(page.locator('.pl-tell')).toHaveCSS('opacity', '1');

    // going there takes the ground along; 设置 takes it to its own word, and gives it back
    await row(folder).locator('.project-open').click();
    await expect(row(folder)).toHaveClass(/\bon\b/);
    await away();
    await groundOn(row(folder));
    await shoot('3-选中');
    await page.locator('#settings-button').click();
    await away();
    await groundOn(page.locator('#settings-button'));
    await page.locator('#settings-close').click();
    await groundOn(row(folder));

    // no motion asked for: it is there at once
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await page.locator('#nav-home').click();
    await away();
    await groundOn(page.locator('#nav-home'));
    await row(folder).hover();
    await expect.poll(tall).toBeGreaterThan(20);
    assert.equal(await row(folder).evaluate(e => e.getAnimations({ subtree: true }).length), 0);

    // over: it goes back among the others
    fs.appendFileSync(steps, 'END\n');
    await expect(row(folder)).not.toHaveClass(/k-work/, { timeout: 60000 });
    assert.equal(await row(folder).evaluate(e => e.dataset.same), 'yes');
    assert.deepEqual(errors, []);
    console.log('side-list e2e: ok');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });

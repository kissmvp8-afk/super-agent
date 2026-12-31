'use strict';
// Opening the app and going between projects (2026-12-23), in the real window with a login shell that is slow to answer and a scripted AI:
// the projects are there before the AIs have been looked at; a project seen before shows at once while the backend is still reading;
// clicking on quickly never leaves another project's words on the page; the skyline stands still while another app is in front.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'smooth-e2e-'));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data');
  const local = path.join(home, '.local', 'bin'), first = path.join(root, '甲项目'), second = path.join(root, '乙项目');
  for (const dir of [bin, home, data, local, first, second]) fs.mkdirSync(dir, { recursive: true });
  // Python is in a usual folder, the AI only where the login shell says: the list must not need the shell, the AI must wait for it
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(local, 'python3'));
  fs.writeFileSync(path.join(home, '.profile'), `sleep 5\nexport PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
const fs = require('node:fs');
if (!process.argv.includes('-p')) { console.log('9.9.9 (Claude Code, fake)'); process.exit(0); }
fs.readFileSync(0, 'utf8');
console.log('<<<COORD_JSON\\n' + JSON.stringify({ action: 'answer', reply: '好的，我在。' }) + '\\nCOORD_JSON>>>');
`, { mode: 0o755 });
  const settings = new Settings(path.join(data, 'settings.json'));
  settings.setProject(first); settings.setProject(second); settings.setAvailable(['claude']); settings.setConnected('claude', true);
  settings.setRole('plan', 'claude'); settings.setHandsOff('watch');
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_LOGIN_ENV: '1', SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  try {
    await require('./test-keychain').testKeychain(app);
    const page = await app.firstWindow(); page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);

    // ---- 1. the window and the projects first ----
    const row = name => page.locator('.project-open').filter({ hasText: name });
    await row('甲项目').waitFor(); await row('乙项目').waitFor();
    assert.equal(await page.evaluate(async () => (await window.superAgent.state()).checkingAI), true, 'the projects show before the login shell has answered');
    await page.waitForFunction(async () => { const s = await window.superAgent.state(); return !s.checkingAI && s.providers.some(p => p.id === 'claude' && p.ready); });

    // ---- 2. a project seen before shows at once ----
    const say = async (name, text) => {
      await row(name).click();
      await expect(page.locator('.project-row.on')).toContainText(name);
      await page.locator('#input').fill(text);
      await page.locator('#send').click();
      await expect(page.locator('.hub-stream')).toContainText('好的，我在。');
      await expect(page.locator('.hub-stream .user.pending')).toHaveCount(0);
    };
    await say('甲项目', '我们继续聊聊甲？'); await say('乙项目', '我们继续聊聊乙？');
    // from here every reading of a project takes a second and a half
    await app.evaluate(({ ipcMain }) => {
      for (const channel of ['app:state', 'requests:list', 'project:hub', 'floors:list']) {
        const answer = ipcMain._invokeHandlers.get(channel);
        ipcMain._invokeHandlers.set(channel, async (...args) => { await new Promise(r => setTimeout(r, 1500)); return answer(...args); });
      }
    });
    const seen = await page.evaluate(async () => {
      const t = performance.now();
      [...document.querySelectorAll('.project-open')].find(b => b.textContent.includes('甲项目')).click();
      while (!document.querySelector('.hub-stream')?.textContent.includes('我们继续聊聊甲？')) {
        if (performance.now() - t > 8000) return Infinity;
        await new Promise(r => setTimeout(r, 10));
      }
      return performance.now() - t;
    });
    assert.ok(seen < 1200, 'what was last seen of the project is there before the backend has answered: ' + Math.round(seen) + ' ms');
    assert.ok(!(await page.locator('.hub-stream').textContent()).includes('我们继续聊聊乙？'));

    // ---- 3. clicking on quickly: the last one wins ----
    for (const name of ['乙项目', '甲项目', '乙项目']) { await row(name).click(); await page.waitForTimeout(200); }
    await page.waitForTimeout(4000);
    await expect(page.locator('.hub-stream')).toContainText('我们继续聊聊乙？');
    assert.ok(!(await page.locator('.hub-stream').textContent()).includes('我们继续聊聊甲？'));
    await expect(page.locator('.project-row.on')).toContainText('乙项目');

    // ---- 4. UI-2 removed desktop skyline animations; #nav-home stays on the active project with zero hs-* animations ----
    await page.locator('#nav-home').click();
    await expect(page.locator('#crumb-project')).toContainText('乙项目');
    assert.equal(await page.evaluate(() => document.getAnimations().filter(a => /^hs-/.test(a.animationName || '')).length), 0);

    // ---- 5. blocks one under another (steady.js): one grows, the ones after it start from where they were; one is taken out, it fades where it stood ----
    const column = await page.evaluate(async () => {
      const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r)));   // after the picture
      const box = document.createElement('div'), blocks = ['a', 'b', 'c'].map(id => { const n = document.createElement('div'); n.dataset.id = id; n.style.height = '60px'; return n; });
      box.className = 'rn-sheet';
      box.style.cssText = 'position: fixed; left: 200px; top: 100px; width: 200px; z-index: 99';
      box.append(...blocks);
      document.body.append(box);
      await frame(); await frame(); await frame();
      const top = n => Math.round(n.getBoundingClientRect().top), [a, b, c] = blocks, out = { was: top(c), kinds: [] };
      a.style.height = '160px';
      await frame();
      out.grown = top(c); out.laid = c.offsetTop + 100 - out.was;
      await new Promise(r => setTimeout(r, 1200));
      out.rests = top(c);
      b.remove();
      await frame(); await frame();
      out.copy = box.querySelectorAll('.is-leaving').length; out.closing = top(c);
      await new Promise(r => setTimeout(r, 1200));
      out.after = top(c); out.left = box.children.length;
      box.remove();
      return out;
    });
    const near = (x, y, what) => assert.ok(Math.abs(x - y) <= 1, what + ' ' + JSON.stringify(column));
    near(column.laid, 100, 'the page is laid out at once');
    assert.ok(column.grown < column.was + 60, 'but what is seen starts near where it was: ' + JSON.stringify(column));
    near(column.rests, column.was + 100, 'it comes to rest');
    assert.equal(column.copy, 1, JSON.stringify(column));
    assert.ok(column.closing > column.was + 50, JSON.stringify(column));
    near(column.after, column.was + 40, 'closed up');
    assert.equal(column.left, 2, 'the copy is gone');

    // ---- 6. a list asked by :scope, a fold beside a column, and a still copy that was scrolled ----
    const bits = await page.evaluate(async () => {
      const frame = () => new Promise(r => requestAnimationFrame(() => setTimeout(r))), out = {};
      const put = (css, html, cls = '') => { const n = document.createElement('div'); n.style.cssText = 'position: fixed; left: 200px; top: 100px; width: 200px; z-index: 99;' + css; n.className = cls; n.innerHTML = html; document.body.append(n); return n; };
      const row = id => '<li data-id="' + id + '" style="height:40px">' + id + '</li>', list = put('', '<ul>' + row('a') + row('b') + '</ul>'), ul = list.firstChild;
      window.Motion.list(ul, ':scope > li', () => { ul.innerHTML = row('new') + row('a') + row('b'); });
      const b = ul.querySelector('[data-id=b]');
      out.glides = b.getAnimations().some(a => a.id === 'spring'); list.remove();
      // a fold opens to its height on its own transition: the column does not push what stands after it a second time
      const fold = put('', '<details data-id="f"><summary>a</summary><p style="height:200px">b</p></details><div data-id="after" style="height:40px"></div>', 'rn-sheet');
      await frame(); await frame();
      fold.firstChild.open = true; let pushed = 0;
      for (let i = 0; i < 12; i++) { await frame(); if (fold.querySelector('[data-id=after]').getAnimations().some(a => a.id === 'spring')) pushed++; }
      out.pushed = pushed; fold.remove();
      const frameOf = put('', '<div style="height:100px;overflow:auto"><div style="height:900px"></div></div>'), roll = frameOf.firstChild; roll.scrollTop = 300;
      const copy = window.Motion.leave(roll); out.rolled = copy.scrollTop; out.quiet = copy.classList.contains('is-still'); frameOf.remove();
      return out;
    });
    assert.deepEqual(bits, { glides: true, pushed: 0, rolled: 300, quiet: true });

    // ---- 7. ⌘K takes the keyboard in the same turn: letters typed right after it land in its box ----
    assert.equal(await page.evaluate(() => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })); return document.activeElement.id; }), 'palette-input');
    await page.keyboard.press('Escape');

    assert.deepEqual(errors, []);
    console.log('smooth e2e: all passed');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
})().catch(error => { console.error(error); process.exit(1); });

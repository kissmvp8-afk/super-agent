'use strict';
// 左栏的窄条和一栏 (renderer/side-bar.js) in the real window: where the rail takes you, what the panel lists for each page, what stands on
// the rail while the list is away, and the panel over the page in a narrow window. The list of projects is what the main process says;
// here it is given how three of them stand. SUPER_AGENT_SIDE_SHOTS=<dir> saves screenshots.
//
//   xvfb-run -a node test/side-bar-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'side-e2e-')));
  const home = path.join(root, 'home'), data = path.join(root, 'data');
  for (const dir of [home, data]) fs.mkdirSync(dir);
  const names = ['毕业论文', '记账小程序', '读书笔记', '旅行攻略', '老照片', '公众号', '背单词', '健身计划'], folders = names.map(n => path.join(root, n));
  const settings = new Settings(path.join(data, 'settings.json'));
  for (const f of [...folders].reverse()) { fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'README.md'), '# x\n'); settings.setProject(f); }
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [], shots = process.env.SUPER_AGENT_SIDE_SHOTS;
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);
    await page.setViewportSize({ width: 1360, height: 860 });
    await expect(page.locator('.project-row')).toHaveCount(names.length);
    // how the projects stand: `stand` is name → { waiting, working, ask }
    await app.evaluate(({ ipcMain }) => {
      const real = ipcMain._invokeHandlers.get('projects:list');
      globalThis.sideStand = {};
      ipcMain.removeHandler('projects:list');
      ipcMain.handle('projects:list', async (...args) => {
        const r = structuredClone(await real(...args));
        const items = [];
        for (const p of r.projects || []) {
          const s = globalThis.sideStand[p.name];
          if (!s) continue;
          const rooms = [{ id: 'a', done: true }, { id: 'b', done: false, running: Boolean(s.working), need: s.waiting ? { kind: 'accept' } : null }];
          p.cityId ||= p.name;
          p.brief = { ...p.brief, waiting: s.waiting || 0, working: s.working || 0, floors: [{ id: 'f1', level: 1, name: '调研层', state: 'done', rooms: [{ id: 'c', done: true }] }, { id: 'f2', level: 2, name: '开发层', rooms }] };
          if (s.ask) items.push({ id: p.name, kind: 'choice', label: s.ask, project: p.cityId });
        }
        return { ...r, district: { ...r.district, items } };
      });
    });
    const toggle = page.locator('#left-toggle'), panel = page.locator('#side-panel'), title = page.locator('.side-title'), chips = page.locator('.rail-chip');
    const row = name => page.locator('.project-row[data-folder="' + folders[names.indexOf(name)] + '"]');
    const stand = async map => { await app.evaluate((_, map) => { globalThis.sideStand = map; }, map); await toggle.click(); await toggle.click(); };
    const shoot = async name => { if (shots) for (const colorScheme of ['dark', 'light']) { await page.emulateMedia({ colorScheme }); await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, name + '-' + colorScheme + '.png') }); } };
    await stand({ 毕业论文: { waiting: 2, ask: '提纲改好了，等你看' }, 记账小程序: { working: 1 } });

    // the list: what waits says what for and stands first and largest, what is being made next, the rest keep their names
    await expect(row('毕业论文')).toHaveClass(/k-ask/);
    await expect(row('毕业论文').locator('.project-line')).toHaveText('提纲改好了，等你看');
    await expect(row('毕业论文').locator('.project-open')).toHaveAttribute('aria-label', '毕业论文，2 件等你处理：提纲改好了，等你看');
    await expect(row('毕业论文').locator('.project-count')).toHaveText('2');
    await expect(row('记账小程序')).toHaveClass(/k-work/);
    assert.deepEqual(await page.locator('.project-row .project-name').allTextContents(), names);
    const size = name => row(name).locator('.project-name').evaluate(n => parseFloat(getComputedStyle(n).fontSize));
    assert.ok(await size('毕业论文') > await size('记账小程序') && await size('记账小程序') > await size('读书笔记'));
    await expect(chips).toHaveCount(0);
    // how far it is unfolds for the keyboard too
    const how = row('毕业论文').locator('.project-how');
    assert.equal(await how.evaluate(n => n.offsetHeight), 0);
    await row('毕业论文').locator('.project-open').focus();
    await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab');
    await expect.poll(() => how.evaluate(n => n.offsetHeight)).toBeGreaterThan(30);
    await expect(how).toContainText('做了 2 件，共 3 件');
    await shoot('1-项目');

    // each page's own list comes into the panel, and what waits stands on the rail meanwhile
    await page.locator('#nav-works').click();
    await expect(title).toHaveText('作品');
    await expect(page.locator('#side-panel .wk-tabs button')).toHaveText(['全部']);
    await expect(chips).toHaveCount(2);
    await expect(chips.first()).toHaveAttribute('data-kind', 'ask');
    await expect(chips.first()).toHaveAttribute('aria-label', '毕业论文，2 件等你处理：提纲改好了，等你看');
    await expect(page.locator('#nav-home')).not.toHaveAttribute('aria-current', 'page');
    await page.locator('#nav-memory').click();
    await expect(title).toHaveText('Memory');
    await page.locator('#side-panel .mem-scope button', { hasText: '偏好与习惯' }).click();
    await expect(page.locator('#side-panel .mem-scope button.on')).toHaveText('偏好与习惯');
    await page.locator('#settings-button').click();
    await expect(title).toHaveText('设置');
    await page.locator('#side-panel .cr-nav [data-to="phone"]').click();
    await expect(page.locator('#side-panel .cr-nav [aria-current]')).toHaveAttribute('data-to', 'phone');
    await shoot('2-设置');
    // folded: the page has its own list back, there is only ever one
    await toggle.click();
    await expect(panel).toBeHidden();
    await expect(page.locator('#settings .cr-nav')).toBeVisible();
    assert.equal(await page.locator('.cr-nav').count(), 1);
    await toggle.click();
    await expect(page.locator('#side-panel .cr-nav')).toBeVisible();
    await page.locator('#settings-button').click();
    await expect(page.locator('#settings')).toBeHidden();
    await expect(title).toHaveText('项目');
    await expect(chips).toHaveCount(0);

    // folded away, a project on the rail opens with one press
    await toggle.click();
    await expect(chips).toHaveCount(2);
    await shoot('3-收起');
    await chips.nth(1).click();
    await expect(page.locator('#page-title')).toHaveText('记账小程序');
    await expect(chips.nth(1)).toHaveClass(/here/);
    // 首页, and once more on 首页: the list
    await page.locator('#nav-home').click();
    await expect(page.locator('#page-title')).toHaveText('首页');
    await expect(panel).toBeHidden();
    await page.locator('#nav-home').click();
    await expect(panel).toBeVisible();

    // more than fit: the last seat says how many more, and opens the list
    await stand(Object.fromEntries(names.map((n, i) => [n, i < 3 ? { waiting: 1, ask: '等你' } : { working: 1 }])));
    await expect(page.locator('.project-row.k-ask')).toHaveCount(3);   // the list has been read again before it is folded
    await toggle.click();
    await expect(chips).toHaveCount(4);
    await expect(page.locator('.rail-more')).toHaveText('+4');
    await page.locator('.rail-more').click();
    await expect(panel).toBeVisible();
    await expect(page.locator('.rail-more')).toHaveCount(0);

    // a narrow window: the rail stays, the panel lies over the page when asked for, and goes when something is chosen, Esc or a click beside it
    await page.setViewportSize({ width: 760, height: 700 });
    await expect(panel).toBeHidden();
    await expect(page.locator('#nav-home')).toBeVisible();
    const wide = () => page.locator('.shell > main').evaluate(n => n.offsetWidth), room = await wide();
    for (const leave of [() => page.keyboard.press('Escape'), () => page.mouse.click(620, 400), () => page.locator('#left-close').click(), () => row('读书笔记').locator('.project-open').click()]) {
      await toggle.click();
      await expect(panel).toBeVisible();
      await expect(toggle).toHaveAttribute('aria-expanded', 'true');
      assert.equal(await wide(), room, 'the page keeps its width');
      await leave();
      await expect(panel).toBeHidden();
    }
    await expect(page.locator('#page-title')).toHaveText('读书笔记');
    await page.locator('#settings-button').click();
    await expect(page.locator('#settings .cr-nav')).toBeVisible();
    await shoot('4-窄窗口');
    await page.locator('#settings-button').click();

    // 减少动态效果: the panel is simply there
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await toggle.click();
    await expect(panel).toBeVisible();
    assert.deepEqual(errors, []);
    console.log('side bar: ok');
  } finally { await app.close().catch(() => {}); fs.rmSync(root, { recursive: true, force: true, maxRetries: 5 }); }
})().catch(error => { console.error(error); process.exit(1); });

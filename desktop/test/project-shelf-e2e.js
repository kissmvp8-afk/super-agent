'use strict';
// 从列表移除项目 in the real window (renderer/project-shelf.js, project-shelf.js): the row's 「⋯」 and its menu, 撤销 on the island, the
// folded 「已移除」 list and 放回, a right click, a project at work asked about once and really stopped, and a sentence to the 小区总管.
// SUPER_AGENT_SHELF_SHOTS=<dir> saves screenshots.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings');
const DESKTOP = path.resolve(__dirname, '..');

(async () => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'shelf-e2e-')));
  const bin = path.join(root, 'bin'), home = path.join(root, 'home'), data = path.join(root, 'data');
  for (const dir of [bin, home, data]) fs.mkdirSync(dir);
  fs.symlinkSync(execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim(), path.join(bin, 'python3'));
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  // an AI that never finishes: the project stays at work until it is stopped
  const pids = path.join(root, 'pids');
  fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}
if (!process.argv.includes('-p')) { console.log('9.9.9 (Claude Code, fake)'); process.exit(0); }
require('node:fs').appendFileSync(${JSON.stringify(pids)}, process.pid + '\\n');
setInterval(() => {}, 1000);
`, { mode: 0o755 });
  const names = ['基于YOLO模型的飞行员疲劳驾驶检测方法', '基于YOLO的飞行员疲劳驾驶检测', '基于YOLO的飞行员疲劳驾驶检测方法'];
  const folders = names.map(n => path.join(root, n)), [idle, second, busy] = folders;
  const settings = new Settings(path.join(data, 'settings.json'));
  settings.setAvailable(['claude']); settings.setConnected('claude', true); settings.setRole('plan', 'claude');
  for (const f of folders) { fs.mkdirSync(f); fs.writeFileSync(path.join(f, 'README.md'), '# x\n'); settings.setProject(f); }
  const shots = process.env.SUPER_AGENT_SHELF_SHOTS;
  const app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: data, SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  const errors = [];
  try {
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message)); page.setDefaultTimeout(20000);
    const shoot = async name => {
      if (!shots) return;
      for (const scheme of ['light', 'dark']) {
        await page.emulateMedia({ colorScheme: scheme });
        await page.waitForTimeout(700);
        await page.screenshot({ path: path.join(shots, name + (scheme === 'dark' ? '-深色' : '-浅色') + '.png') });
      }
    };
    await page.waitForFunction(async () => (await window.superAgent?.state())?.providers.some(p => p.id === 'claude' && p.ready));
    const row = folder => page.locator(`.project-row[data-folder="${folder}"]`), menu = page.locator('.shelf-menu:not([inert])');
    const shelved = () => new Settings(path.join(data, 'settings.json')).removed.map(r => r.folder);
    await expect(page.locator('.project-row')).toHaveCount(3);
    await expect(page.locator('.shelf-group')).toHaveCount(0);

    // 「⋯」 comes with the pointer; Esc closes the menu and nothing happened
    await row(idle).hover();
    await expect(row(idle).locator('.project-more')).toHaveCSS('opacity', '1');
    await row(idle).locator('.project-more').click();
    await expect(menu).toContainText('文件和 GitHub 仓库都留着');
    await shoot('1-菜单');
    await page.keyboard.press('Escape');
    await expect(page.locator('.shelf-menu')).toHaveCount(0);
    assert.deepEqual(shelved(), []);

    // 导出项目归档 (project-export.js): the menu asks which kind; the archive lands where the save dialog says, whole, and the project stays
    const archive = path.join(root, '归档.zip');
    await app.evaluate(({ dialog }, filePath) => { dialog.showSaveDialog = async (_, o) => { dialog.asked = o; return { canceled: false, filePath }; }; }, archive);
    await row(idle).hover(); await row(idle).locator('.project-more').click();
    await menu.getByRole('menuitem', { name: '导出项目归档' }).click();
    await expect(menu).toContainText('要哪一种？');
    await expect(menu.getByRole('menuitem')).toHaveCount(3);
    await shoot('5-导出哪一种');
    await menu.getByRole('menuitem', { name: '脱敏' }).click();
    await expect(page.locator('.shelf-menu')).toHaveCount(0);
    await expect(page.locator('#isle')).toContainText('归档已存为 归档.zip');
    await shoot('6-导出好了');
    assert.match(await app.evaluate(({ dialog }) => dialog.asked.defaultPath), /归档 脱敏 \d{4}-\d\d-\d\d\.zip$/);
    const packed = JSON.parse(execFileSync('python3', ['-c', 'import sys,json,zipfile\nz=zipfile.ZipFile(sys.argv[1])\nassert z.testzip() is None\nm=json.loads(z.read("manifest.json"))\nprint(json.dumps({"names":z.namelist(),"redacted":m["redacted"],"project":m["project"]["name"],"files":json.loads(z.read("data/files.json"))["entries"],"omitted":m["omitted"]}))', archive], { encoding: 'utf8' }));
    assert.equal(packed.redacted, true); assert.equal(packed.project, names[0]); assert.deepEqual(packed.omitted, []);
    assert.ok(packed.names.includes('README.md') && packed.names.includes('decisions.md'));
    assert.deepEqual(packed.files, [{ id: 'README.md', bytes: 4 }]);
    await expect(row(idle)).toHaveCount(1);

    // off the list, and back at once with 撤销
    await row(idle).hover(); await row(idle).locator('.project-more').click();
    await menu.getByRole('menuitem', { name: '从列表移除' }).click();
    await expect(row(idle)).toHaveCount(0);
    await expect(page.locator('.shelf-group')).toContainText('已移除 · 1');
    assert.ok(fs.existsSync(path.join(idle, 'README.md')));
    await page.locator('#isle .isle-undo').click();
    await expect(row(idle)).toHaveCount(1);
    await expect(page.locator('.shelf-group')).toHaveCount(0);

    // a right click; later, from the folded list
    await row(idle).click({ button: 'right' });
    await menu.getByRole('menuitem', { name: '从列表移除' }).click();
    await expect(row(idle)).toHaveCount(0);
    await page.locator('.shelf-group .project-group-head').click();
    await expect(page.locator('.shelf-row')).toHaveCount(1);
    await shoot('3-已移除清单');
    await page.locator('.shelf-back').click();
    await expect(row(idle)).toHaveCount(1);
    assert.deepEqual(shelved(), []);

    // the open project, with an AI at work: one question in the menu, then the program is gone and the first page is in front
    await row(busy).locator('.project-open').click();
    await page.waitForFunction(async folder => (await window.superAgent.state()).project?.folder === folder, busy);
    await page.evaluate(async () => {
      await window.superAgent.submitRequest('做一个记录喝水的小工具');
      const [item] = await window.superAgent.listRequests();
      window.superAgent.runPlanner(item.id, 'draft').catch(() => {});
    });
    await expect.poll(() => fs.existsSync(pids)).toBe(true);
    await expect(row(busy).locator('.project-busy')).toBeVisible();
    // with a project open, the panel is a spine that opens under the pointer. The pointer is on 「首页」, not on the row (as when work
    // starts and the row moves up to 「在做」 from under it): 「⋯」 takes the click all the same
    const unfold = async () => {
      await page.mouse.move(700, 600);
      await expect(page.locator('.side-left')).not.toHaveClass(/tucked/);
      await page.locator('#nav-home').hover({ position: { x: 20, y: 15 } });
      await expect.poll(async () => (await row(busy).boundingBox()).x).toBeGreaterThanOrEqual(0);
    };
    await unfold();
    await row(busy).locator('.project-more').click();
    await menu.getByRole('menuitem', { name: '从列表移除' }).click();
    await expect(menu).toContainText('它还在干活');
    await expect(menu).toContainText('做一个记录喝水的小工具');
    await page.waitForTimeout(700);   // long enough for a panel that wants to fold to have folded
    const near = await Promise.all([menu.boundingBox(), row(busy).boundingBox()]);
    assert.ok(near[1].x >= 0, 'the projects panel stays open while the pointer is in the menu');
    assert.ok(Math.abs(near[0].y - near[1].y) < 120 && near[0].x > 100, 'the question stays at its row, also after the list was drawn again: ' + JSON.stringify(near));
    await shoot('2-还在干活');
    await menu.getByRole('menuitem', { name: '先不了' }).click();
    await expect(row(busy)).toHaveCount(1);
    await unfold();
    await row(busy).locator('.project-more').click();
    await menu.getByRole('menuitem', { name: '从列表移除' }).click();
    await menu.getByRole('menuitem', { name: '停下并移除' }).click();
    await expect(row(busy)).toHaveCount(0);
    const alive = () => fs.readFileSync(pids, 'utf8').trim().split('\n').filter(pid => { try { process.kill(Number(pid), 0); return true; } catch { return false; } }).length;
    await expect.poll(alive).toBe(0);
    await expect.poll(async () => (await page.evaluate(() => window.superAgent.state())).project?.folder).not.toBe(busy);
    await assert.rejects(page.evaluate(f => window.superAgent.switchProject(f), busy), /已从列表移除/);

    // backend district assistant (shared with phone): two names fit -> asks which, no AI is started
    const calls = fs.readFileSync(pids, 'utf8');
    const firstAsk = await page.evaluate(() => window.superAgent.askAssistant('把YOLO那个项目从列表移除', null, [], null, null));
    assert.equal(firstAsk.choices.length, 2);
    const pick = firstAsk.choices.find(c => c.name === names[0]);
    assert.ok(pick);
    await page.evaluate(c => window.superAgent.askAssistant(c.ask || '把YOLO那个项目从列表移除', c.folder, [], null, null), pick);
    await expect(row(idle)).toHaveCount(0);
    await page.evaluate(n => window.superAgent.askAssistant('把' + n + '放回来', null, [], null, null), names[0]);
    await expect(row(idle)).toHaveCount(1);
    assert.equal(fs.readFileSync(pids, 'utf8'), calls);

    // the last one leaves: welcome guide & empty list appear, and what was removed is still offered
    for (const f of [idle, second]) { await row(f).hover(); await row(f).locator('.project-more').click(); await menu.getByRole('menuitem', { name: '从列表移除' }).click(); await expect(row(f)).toHaveCount(0); }
    await expect(page.locator('#projects-empty')).toBeVisible();
    await expect(page.locator('#home .welcome-title')).toHaveText('开始工作');
    await expect(page.locator('#page-title')).toHaveText('工作台');
    await expect(page.locator('.shelf-group')).toContainText('已移除 · 3');
    assert.equal((await page.evaluate(() => window.superAgent.state())).project, null);
    assert.deepEqual(new Set(shelved()), new Set(folders));
    assert.deepEqual(errors, []);
    console.log('project-shelf-e2e: ok');
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(root, { recursive: true, force: true });
  }
})().catch(error => { console.error(error); process.exit(1); });

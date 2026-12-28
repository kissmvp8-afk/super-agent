'use strict';
// Real Electron/IPC/disk/native-picker boundary. Offline fictional poster; originals stay outside the project.
const assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { execFileSync, spawn } = require('node:child_process'),
  { _electron, expect } = require('playwright/test');
const { Settings } = require('../src/settings'),
  { ProjectStore } = require('../src/project-store'),
  { FloorStore } = require('../src/floors'),
  { DesignArchive, inspect } = require('../src/design-archive');
const DESKTOP = path.resolve(__dirname, '..');
(async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'design-wall-e2e-')),
    data = path.join(root, 'data'),
    project = path.join(root, '海报设计'),
    bin = path.join(root, 'bin'),
    testHome = path.join(root, 'home');
  for (const d of [data, project, bin, testHome]) fs.mkdirSync(d);
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || path.join(root, 'shots');
  fs.mkdirSync(shots, { recursive: true });
  const python = execFileSync('python3', ['-c', 'import sys; print(sys.executable)'], { encoding: 'utf8' }).trim();
  fs.symlinkSync(python, path.join(bin, 'python3'));
  fs.writeFileSync(path.join(testHome, '.profile'), "export PATH='" + bin + '\':"$PATH"\n');
  fs.writeFileSync(
    path.join(bin, 'claude'),
    `#!${process.execPath}
const fs=require('node:fs');if(!process.argv.includes('-p')){console.log('9.9.9 (fake)');process.exit(0);}
const p=fs.readFileSync(0,'utf8');const marker=p.includes('IDEA_JSON')?'IDEA_JSON':'COORD_JSON';
const reply=p.includes('这一层拍板的 AI')?'设计层已读到图钉意见：留白足够，建议保留当前间距。':'图片已经收好，可以存成设计稿。';
const wants=p.includes('<<<用户输入\\n请新增一个离线日历页面');
console.log('<<<'+marker);console.log(JSON.stringify(marker==='IDEA_JSON'?{kind:'chat',reply}:wants?{action:'create_request',request_text:'请新增一个离线日历页面',reply:'好，我记下了。'}:{action:'answer',reply}));console.log(marker+'>>>');
`,
    { mode: 0o755 }
  );
  const settings = new Settings(path.join(data, 'settings.json'));
  settings.setProject(project);
  settings.setAvailable(['claude']);
  settings.setConnected('claude', true);
  settings.setRole('plan', 'claude');
  settings.setHandsOff('watch');
  const projects = new ProjectStore(path.join(data, 'projects-coord.json'));
  projects.upgrade(project);
  projects.appendMessage(project, { role: 'coordinator', text: '这是一个虚构的海报设计项目。' });
  let app,
    page,
    phase = '启动',
    recording = null,
    recordTimer = null,
    frameBusy = false;
  const errors = [];
  const record = () => {
    if (!process.env.SUPER_AGENT_E2E_VIDEO) return;
    recording = spawn(
      'ffmpeg',
      [
        '-loglevel',
        'error',
        '-y',
        '-f',
        'image2pipe',
        '-framerate',
        '6',
        '-i',
        'pipe:0',
        '-an',
        '-c:v',
        'libx264',
        '-vf',
        'scale=1440:-2',
        '-pix_fmt',
        'yuv420p',
        '-movflags',
        '+faststart',
        process.env.SUPER_AGENT_E2E_VIDEO,
      ],
      { stdio: ['pipe', 'ignore', 'inherit'] }
    );
    recordTimer = setInterval(async () => {
      if (frameBusy || !recording) return;
      frameBusy = true;
      try {
        const frame = await page.screenshot({ type: 'jpeg', quality: 65 });
        if (recording) recording.stdin.write(frame);
      } catch {
      } finally {
        frameBusy = false;
      }
    }, 1000 / 6);
  };
  const stopRecord = async () => {
    clearInterval(recordTimer);
    const child = recording;
    recording = null;
    if (child) {
      child.stdin.end();
      await new Promise((resolve, reject) =>
        child.once('exit', (code) => (code === 0 ? resolve() : reject(new Error('录屏编码失败'))))
      );
    }
  };
  const launch = async () => {
    app = await _electron.launch({
      executablePath: require('electron'),
      args: ['--no-sandbox', DESKTOP],
      cwd: DESKTOP,
      env: {
        ...process.env,
        PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter),
        HOME: testHome,
        SHELL: '/bin/sh',
        LANG: 'C.UTF-8',
        SUPER_AGENT_USER_DATA: data,
        SUPER_AGENT_OFFLINE: '1',
        NPM_CONFIG_OFFLINE: 'true',
      },
    });
    page = await app.firstWindow();
    page.on('pageerror', (e) => errors.push(e.message));
    page.setDefaultTimeout(20000);
    await app.evaluate(({ BrowserWindow, dialog }) => {
      BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/renderer/index.html')).setSize(1800, 1060);
      dialog.showMessageBox = async () => ({ response: 1 });
    });
    await page.waitForFunction(async () => {
      const s = await window.superAgent?.state();
      return s?.providers.some((p) => p.id === 'claude' && p.ready);
    });
    await page.locator('#nav-home').click();
    await page.locator('.project-open').filter({ hasText: '海报设计' }).click();
    await expect(page.locator('#composer')).toBeVisible();
  };
  const picture = async (n, option = 'A') => {
    const url = await page.evaluate(
      ({ n, option }) => {
        const canvas = document.createElement('canvas');
        canvas.width = 640;
        canvas.height = 800;
        const c = canvas.getContext('2d');
        c.fillStyle = option === 'B' ? '#ebddd2' : '#e4e8d9';
        c.fillRect(0, 0, 640, 800);
        c.fillStyle = '#355647';
        c.fillRect(42, 38, 556, 2);
        c.font = '20px sans-serif';
        c.fillText('虚构设计 · 公开演示', 44, 80);
        c.font = 'bold 66px sans-serif';
        c.fillText('慢一点', 42, 196);
        c.fillText('看见春天', 42, 278);
        c.beginPath();
        c.arc(option === 'B' ? 380 : 320, 480, 120 + n * 10, 0, Math.PI * 2);
        c.fillStyle = option === 'B' ? '#a46b48' : '#6a866b';
        c.fill();
        c.fillStyle = '#355647';
        c.font = '25px sans-serif';
        c.fillText('城市植物观察周', 44, 700);
        c.font = '18px sans-serif';
        c.fillText('第 ' + n + ' 版 · ' + option + ' 方案', 44, 748);
        return canvas.toDataURL('image/png');
      },
      { n, option }
    );
    const file = path.join(root, 'poster-' + n + '-' + option + '.png');
    fs.writeFileSync(file, Buffer.from(url.split(',')[1], 'base64'));
    return file;
  };
  const native = async (file) =>
    app.evaluate(({ dialog }, file) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [file] });
    }, file);
  const theme = async (dark) => {
    await page.emulateMedia({ colorScheme: dark ? 'dark' : 'light' });
    await page.evaluate(async () => {
      await new Promise(requestAnimationFrame);
      await Promise.all(
        document
          .getAnimations()
          .filter((a) => a.effect?.getTiming().iterations !== Infinity)
          .map((a) => a.finished.catch(() => {}))
      );
    });
  };
  const shot = async (name) => page.screenshot({ path: path.join(shots, name + '.png'), animations: 'disabled' });
  try {
    await launch();
    phase = '空墙';
    await expect(page.locator('#stage')).toBeVisible();
    await expect(page.locator('.dw-empty')).toContainText('第一张稿');
    await theme(false);
    await shot('empty-light');
    await theme(true);
    await shot('empty-dark');
    await theme(false);
    const file1 = await picture(1);
    phase = '发图到聊天';
    await page.locator('#ref-picker').setInputFiles(file1);
    await page.locator('#input').fill('看看这张海报有什么可以改的？');
    await page.locator('#send').click();
    await expect(page.locator('.dw-chat-image').first()).toBeVisible();
    await page.getByRole('button', { name: '存为设计稿', exact: true }).first().click();
    await page.getByLabel('设计名称', { exact: true }).fill('春日海报');
    await page.locator('.dw-dialog').getByRole('button', { name: '保存', exact: true }).click();
    await expect(page.locator('.dw-dialog')).toHaveCount(0);
    await expect(page.locator('.dw-version')).toHaveCount(1);
    record();
    phase = '钉意见';
    await page
      .locator('.dw-version.latest .dw-picture')
      .first()
      .click({ position: { x: 120, y: 140 } });
    await page.getByLabel('设计意见', { exact: true }).fill('标题再大一点，保留留白。');
    await page.getByRole('button', { name: '钉上意见', exact: true }).click();
    await expect(page.locator('#project-hub')).toContainText('标题再大一点，保留留白。');
    await expect(page.locator('.dw-pin-editor')).toHaveCount(0);
    assert.equal((await page.evaluate(() => window.superAgent.listRequests())).length, 0,
      'a design opinion must reach the normal AI instead of the direct new-ticket shortcut');
    await expect(page.locator('.dw-pin')).toHaveCount(1);
    await page.locator('.dw-pin').click();
    await expect(page.locator('#project-hub .dw-highlight')).toContainText('标题再大一点');
    const highlighted = await page.locator('#project-hub .dw-highlight').elementHandle();
    await app.evaluate(({BrowserWindow}, folder) => BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/renderer/index.html')).webContents.send('coordinator:changed', {folder}), project);
    await page.waitForFunction(node => !node.isConnected, highlighted);
    await expect(page.locator('#project-hub .dw-highlight')).toContainText('标题再大一点');
    await page.locator('#project-hub').getByRole('button', { name: '查看 春日海报 v1', exact: true }).last().click();
    await expect(page.locator('.dw-pin.dw-highlight')).toHaveCount(1);
    phase = '第二版与并列方案';
    for (const [n, key] of [
      [2, 'A'],
      [2, 'B'],
      [3, 'A'],
    ]) {
      await native(await picture(n, key));
      await page.locator('.dw-toolbar').getByRole('button', { name: '加一版', exact: true }).click();
      if (key === 'B') await page.getByLabel('版本或方案', { exact: true }).selectOption('2');
      await page.getByLabel('版本说明', { exact: true }).fill('放大标题，整理图形');
      await page.locator('.dw-dialog').getByRole('button', { name: '从电脑选图片', exact: true }).click();
      await expect(page.locator('.dw-dialog')).toHaveCount(0);
    }
    await expect(page.locator('.dw-version')).toHaveCount(3);
    await theme(false);
    await shot('wall-light');
    await theme(true);
    await shot('wall-dark');
    await theme(false);
    phase = '分割对比与选择';
    await page.locator('.dw-version').nth(1).getByRole('button', { name: '对比方案', exact: true }).click();
    const slider = page.getByLabel('对比分割线', { exact: true });
    await slider.focus();
    await slider.press('ArrowRight');
    await expect(slider).toHaveValue('51');
    const box = await slider.boundingBox();
    await page.mouse.move(box.x + box.width * 0.51, box.y + box.height * 0.5);
    await page.mouse.down();
    await page.mouse.move(box.x + box.width * 0.7, box.y + box.height * 0.5, { steps: 8 });
    await page.mouse.up();
    assert.ok(Number(await slider.inputValue()) > 60);
    await theme(false);
    await shot('compare-light');
    await theme(true);
    await shot('compare-dark');
    await theme(false);
    await page
      .locator('.dw-compare-dialog')
      .getByRole('button', { name: '选 A：把 A 记为这一版的选择', exact: true })
      .click();
    await expect(page.locator('.dw-compare-dialog .decision-option.chosen')).toContainText('选 A');
    await page.locator('.dw-compare-dialog').getByRole('button', { name: '关闭', exact: true }).click();
    await expect(page.locator('#project-hub')).toContainText('已选 春日海报 v2 的 A 方案');
    await expect(page.locator('#project-hub .decision-option.chosen').first()).toContainText('选 A');
    const before = await page.evaluate(async (folder) => window.superAgent.designList({ folder }), project);
    assert.equal(before.designs[0].chosen.key, 'A');
    assert.equal(
      await page.evaluate(async (folder) => {
        try {
          await window.superAgent.designImage({ folder, image: '../outside' });
          return false;
        } catch {
          return true;
        }
      }, project),
      true
    );
    assert.deepEqual(errors, []);
    await stopRecord();
    phase = '重开恢复';
    await app.close();
    await launch();
    await expect(page.locator('.dw-version')).toHaveCount(3);
    const after = await page.evaluate(async (folder) => window.superAgent.designList({ folder }), project);
    assert.deepEqual(after.designs, before.designs);
    await expect(page.locator('.dw-pin')).toHaveCount(1);
    assert.deepEqual(fs.readdirSync(project), []);
    assert.deepEqual(errors, []);
    phase = '楼层图钉与打开项目恢复';
    const requestIdsBefore = await page.evaluate(async () => (await window.superAgent.listRequests()).map(r => r.id));
    assert.deepEqual(await page.evaluate(async () => (await window.superAgent.state()).working), [], 'earlier actionable feedback still waits for native work approval');
    await app.close();
    // A delivered floor-owned design and an unclaimed opinion are disk fixtures from BEFORE this process starts. Opening the
    // project, rather than calling design:list, must publish the opinion and run the actual normal floor AI turn exactly once.
    const floorStore = new FloorStore(path.join(data, 'floors.json'));
    const [floorId] = floorStore.add(project, [{template: 'build', name: '设计层'}]);
    const archive = new DesignArchive(path.join(data, 'designs'), {nativeImage: {createFromBuffer: b => ({
      isEmpty: () => false, getSize: () => ({width: inspect(b).w, height: inspect(b).h}),
      resize: () => ({toPNG: () => fs.readFileSync(archive.file(project, inspect(fs.readFileSync(file1)).image + '.thumb.png'))}),
    })}});
    const owned = archive.add(project, {op: 'floor-delivery-fixture', name: '楼层海报'}, fs.readFileSync(file1), 'floor:' + floorId).result;
    const pin = archive.pin(project, {...owned, op: 'pin-before-restart', x: .2, y: .3, text: '留白足够吗？'}).result;
    await launch();
    await page.waitForFunction(async () => (await window.superAgent.listFloors()).floors.some(f =>
      f.chat?.some(m => m.role === 'floor' && m.text.includes('设计层已读到图钉意见'))));
    let current = new FloorStore(path.join(data, 'floors.json')).floor(project, floorId);
    assert.equal(current.chat.filter(m => m.role === 'user' && m.design?.pinId === pin.pinId).length, 1);
    assert.equal(current.chat.filter(m => m.text.includes('设计层已读到图钉意见')).length, 1);
    assert.equal(archive.read(project).events.find(e => e.op === 'pin-before-restart').turn, 'done');
    assert.deepEqual(await page.evaluate(async () => (await window.superAgent.listRequests()).map(r => r.id)), requestIdsBefore, 'this floor feedback is a question; it must not create another task');
    assert.deepEqual(await page.evaluate(async () => (await window.superAgent.state()).working), [], 'no native approval was granted: work must stay stopped');
    await app.close();
    await launch();
    await page.evaluate(() => window.superAgent.projectHub());
    current = new FloorStore(path.join(data, 'floors.json')).floor(project, floorId);
    assert.equal(current.chat.filter(m => m.text.includes('设计层已读到图钉意见')).length, 1);
    assert.equal(current.chat.filter(m => m.role === 'user' && m.design?.pinId === pin.pinId).length, 1);
    phase = '这一层的 AI 读完，新任务照样记下';
    const normal = await page.evaluate(id => window.superAgent.sendCoordinator('请新增一个离线日历页面', null, id), floorId);
    assert.ok(normal.created?.id, 'a plain new task said to the floor is written down once its AI has read it');
    assert.equal((await page.evaluate(() => window.superAgent.listRequests())).length, requestIdsBefore.length + 1);
    assert.deepEqual(await page.evaluate(async () => (await window.superAgent.state()).working), [], 'new work still needs native approval');
    assert.deepEqual(fs.readdirSync(project), []);
    assert.deepEqual(errors, []);
    console.log('design-wall-e2e: PASS; 发图 → 存档 → 图钉与聊天互跳 → v2 A/B → 拖拽/键盘对比 → 共用选择 → 重开恢复');
    console.log('screenshots: ' + shots);
  } catch (e) {
    console.error('phase:', phase, 'page errors:', errors);
    if (page) await shot('failure').catch(() => {});
    throw e;
  } finally {
    await stopRecord();
    if (app) await app.close().catch(() => {});
    if (!process.env.SUPER_AGENT_E2E_KEEP) fs.rmSync(root, { recursive: true, force: true });
  }
})().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});

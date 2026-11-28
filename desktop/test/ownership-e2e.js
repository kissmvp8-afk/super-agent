'use strict';
// Run under a graphical session. No account, model or remote repository is used.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { _electron } = require('playwright');
const { PrivateOwner } = require('../src/private-owner');

async function check() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-second-desktop-'));
  const desktop = path.resolve(__dirname, '..'), profile = path.join(folder, 'profile');
  const alias = path.join(folder, 'profile-alias');
  fs.mkdirSync(profile, { mode: 0o700 });
  fs.symlinkSync(profile, alias, process.platform === 'win32' ? 'junction' : 'dir');
  const env = { ...process.env, SUPER_AGENT_OFFLINE: '1', SUPER_AGENT_USER_DATA: profile };
  const executablePath = require('electron');
  const app = await _electron.launch({ executablePath, args: ['--no-sandbox', desktop], env });
  let other;
  try {
    const page = await app.firstWindow();
    await page.evaluate(() => window.superAgent.setDistrictName('保留原窗口'));
    await app.evaluate(({ app }) => {
      globalThis.otherLaunches = 0;
      app.on('second-instance', () => { globalThis.otherLaunches++; });
    });
    const stateFile = path.join(profile, 'settings.json');
    const before = fs.readFileSync(stateFile);
    other = spawn(executablePath, ['--no-sandbox', desktop], {
      env: { ...env, SUPER_AGENT_USER_DATA: alias }, stdio: 'ignore', windowsHide: true,
    });
    const [code] = await once(other, 'exit', { signal: AbortSignal.timeout(15000) });
    assert.equal(code, 0);
    assert.deepEqual(await app.evaluate(({ BrowserWindow }) => [globalThis.otherLaunches, BrowserWindow.getAllWindows().length]), [1, 1]);
    assert.equal(await page.evaluate(() => window.superAgent.districtName()), '保留原窗口');
    assert.deepEqual(fs.readFileSync(stateFile), before);
    console.log('同一私有目录经别名再次启动，原窗口收到一次唤起，第二个桌面退出，设置文件逐字节一致');
  } finally {
    if (other && other.exitCode === null && other.signalCode === null) other.kill();
    await app.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

async function waitForWriters() {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wait-for-writers-'));
  const owner = new PrivateOwner(folder);
  let app;
  try {
    app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', path.resolve(__dirname, '..')],
      env: { ...process.env, SUPER_AGENT_OFFLINE: '1', SUPER_AGENT_USER_DATA: folder } });
    const windows = await app.evaluate(async ({ app, BrowserWindow }) => {
      await app.whenReady();
      return BrowserWindow.getAllWindows().length;
    });
    assert.equal(windows, 0);
    assert.equal(fs.existsSync(path.join(folder, 'settings.json')), false);
    owner.close();
    const page = await app.firstWindow({ timeout: 15000 });
    assert.equal(await page.evaluate(() => window.superAgent.districtName()), '我的小区');
    console.log('写入程序占用目录时不初始化桌面，释放后自动打开原有小区');
  } finally {
    owner.close();
    if (app) await app.close();
    fs.rmSync(folder, { recursive: true, force: true });
  }
}
check().then(waitForWriters).catch(error => { console.error(error); process.exitCode = 1; });

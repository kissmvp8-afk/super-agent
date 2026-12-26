'use strict';
// Real Electron, no AI/network: migrate interleaved legacy messages, page back,
// check the shared page API, restart, and capture the unchanged conversation.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { _electron } = require('playwright');
const { RoomLog } = require('../src/room-log');
const DESKTOP = path.resolve(__dirname, '..');

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-room-migration-'));
  const userData = path.join(work, 'data'), project = path.join(work, '旧课题'), home = path.join(work, 'home'), bin = path.join(work, 'bin');
  for (const dir of [userData, project, home, bin]) fs.mkdirSync(dir);
  fs.writeFileSync(path.join(bin, 'claude'), '#!/bin/sh\nif [ "$1" = "--version" ]; then echo "9.9.9 (fake)"; exit 0; fi\necho "测试模型不处理任务"\n', { mode: 0o755 });
  const messages = [], chat = [];
  for (let n = 1; n <= 90; n++) {
    const m = { id: (n % 2 ? 'c-' : 'fc-') + String(n).padStart(12, '0'), at: 1700000000000 + n * 1000,
      role: n % 2 ? 'coordinator' : 'floor', text: (n % 2 ? '总管' : '研究层') + ' · 旧对话第 ' + n + ' 句' };
    if (n === 1) m.action = { do: 'floor', confirm: true, label: '确认旧卡片' };
    (n % 2 ? messages : chat).push(m);
  }
  const legacy = { [project]: { messages } };
  fs.writeFileSync(path.join(userData, 'projects-coord.json'), JSON.stringify(legacy));
  fs.writeFileSync(path.join(userData, 'floors.json'), JSON.stringify({ projects: { [project]: { floors: [
    { id: 'f-study', name: '研究层', template: 'research', state: 'shell', requests: [], goal: '确认旧对话完整迁入', handoff: '', chat },
  ] } } }));
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude'], connected: { claude: true }, roles: { plan: 'claude' } }));
  const outputs = process.env.SUPER_AGENT_E2E_SHOTS;
  if (outputs) fs.mkdirSync(outputs, { recursive: true });
  const errors = [];
  let app;
  let recorder;
  const stopRecording = async () => {
    if (!recorder) return;
    const child = recorder; recorder = null;
    await new Promise(resolve => { child.once('exit', resolve); child.stdin.end('q'); });
  };
  try {
    for (let run = 0; run < 2; run++) {
      app = await _electron.launch({ executablePath: require('electron'), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
        env: { PATH: [bin, path.dirname(process.execPath), '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', NPM_CONFIG_OFFLINE: 'true',
          SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
      await app.evaluate(({ net }) => { net.fetch = async () => new Response('{}', { status: 200 }); });
      const page = await app.firstWindow();
      await page.waitForLoadState('domcontentloaded');
      page.on('pageerror', e => { errors.push(e.message); console.error('页面错误：', e.message); });
      await page.setViewportSize({ width: 1120, height: 820 });
      if (outputs && process.env.SUPER_AGENT_E2E_CAPTURE === '1' && run === 0) {
        recorder = spawn('ffmpeg', ['-y', '-loglevel', 'error', '-video_size', '1280x960', '-framerate', '15', '-f', 'x11grab', '-i', process.env.DISPLAY,
          '-c:v', 'libx264', '-preset', 'ultrafast', '-pix_fmt', 'yuv420p', path.join(outputs, 'room-migration.mp4')], { stdio: ['pipe', 'ignore', 'inherit'] });
      }
      await page.locator('#projects-list').waitFor({ state: 'attached' });
      const item = page.locator('#projects-list').getByText('旧课题', { exact: true });
      if (await page.locator('#left-toggle').getAttribute('aria-expanded') === 'false') await page.locator('#left-toggle').click();
      await item.waitFor({ state: 'visible' });
      await item.click();
      await page.waitForFunction(() => document.querySelectorAll('.hub-stream [data-id]').length === 60);
      const hub = await page.evaluate(() => window.superAgent.projectHub());
      assert.equal(hub.room.entries.length, 60);
      assert.equal(hub.room.hasMore, true);
      assert.deepEqual(hub.room.entries.map(m => m.text), Array.from({ length: 60 }, (_, i) => (i % 2 ? '研究层' : '总管') + ' · 旧对话第 ' + (i + 31) + ' 句'));
      const order = await page.locator('.hub-stream [data-id]').evaluateAll(nodes => nodes.map(n => n.dataset.id));
      assert.deepEqual(order, hub.room.entries.map(m => m.id));
      // A real scroll releases NewLine's initial position. Assigning scrollTop
      // while the conversation is settling can snap straight back to the divider.
      const scrollToStart = async () => {
        const chat = page.locator('#chat-scroll');
        await chat.hover();
        await page.mouse.wheel(0, -await chat.evaluate(n => n.scrollHeight));
        await page.waitForFunction(() => document.querySelector('#chat-scroll').scrollTop === 0);
      };
      await scrollToStart();
      if (outputs && !run) await page.screenshot({ path: path.join(outputs, 'room-light.png') });
      await page.getByRole('button', { name: '加载更早的消息', exact: true }).click();
      await page.waitForFunction(() => document.querySelectorAll('.hub-stream [data-id]').length === 90);
      const all = await page.locator('.hub-stream [data-id]').evaluateAll(nodes => nodes.map(n => n.dataset.id));
      assert.equal(new Set(all).size, 90);
      assert.equal(all[0], 'c-000000000001');
      assert.equal(all.at(-1), 'fc-000000000090');
      const oldCard = page.locator('.hub-stream [data-id="c-000000000001"]');
      if (!run) {
        await oldCard.getByRole('button', { name: '确认旧卡片', exact: true }).waitFor();
        // A second process updates a loaded card outside the recent 60 messages.
        new RoomLog(userData).update(project, 'c-000000000001', {
          action: { do: 'floor', confirm: true, label: '确认旧卡片', done: '已同步选择' },
        });
        await app.evaluate(({ BrowserWindow }, folder) => {
          for (const window of BrowserWindow.getAllWindows()) window.webContents.send('coordinator:changed', { folder });
        }, project);
      }
      await oldCard.getByText('已同步选择', { exact: true }).waitFor();
      assert.deepEqual(await page.locator('.hub-stream [data-id]').evaluateAll(nodes => nodes.map(n => n.dataset.id)), all);
      const room = await page.evaluate(async folder => window.superAgent.roomPage(folder, { limit: 200 }), project);
      assert.equal(room.entries.length, 90);
      assert.equal(room.hasMore, false);
      const bad = await page.evaluate(async folder => { try { await window.superAgent.roomPage(folder, { before: 'fc-foreign' }); return false; } catch { return true; } }, project);
      assert.equal(bad, true);
      if (outputs && !run) {
        await scrollToStart();
        await page.screenshot({ path: path.join(outputs, 'room-history-light.png') });
        await page.emulateMedia({ colorScheme: 'dark' });
        await page.screenshot({ path: path.join(outputs, 'room-history-dark.png') });
      }
      console.log('迁移窗口第 ' + (run + 1) + ' 次：90 条旧消息完整、顺序相同、翻页不重复、旧卡片实时更新，坏游标拒绝');
      await stopRecording();
      await app.close(); app = null;
    }
    assert.deepEqual(errors, []);
    assert.deepEqual(JSON.parse(fs.readFileSync(path.join(userData, 'projects-coord.json')))[project].messages, messages);
    assert.ok(fs.existsSync(path.join(userData, 'floors.json.bak-room-v1')));
    console.log('PASS room-log-e2e');
  } catch (error) {
    console.error('原始失败：', error);
    if (app && outputs) { try { const page = await app.firstWindow(); await page.screenshot({ path: path.join(outputs, 'failure.png') }); console.error('页面地址：', page.url()); } catch {} }
    throw error;
  } finally { await stopRecording(); if (app) await app.close(); fs.rmSync(work, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });

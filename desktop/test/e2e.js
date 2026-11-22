'use strict';
// End-to-end test of the real app window (Linux: run under xvfb-run). Fake `claude` and `codex` programs stand in for the vendors'
// CLIs, `gemini` is absent; no real account, credential or network is used. Screenshots go to $SUPER_AGENT_E2E_SHOTS if set.
//
//   xvfb-run -a node test/e2e.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

function playwright() {
  return require('playwright');
}

const DESKTOP = path.resolve(__dirname, '..');

function fakeCli(bin, name, version) {
  const file = path.join(bin, name);
  fs.writeFileSync(file, `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi
echo "欢迎使用 ${name}（测试用的假程序）"
printf "请在浏览器里完成登录，然后按回车："
read answer
echo "登录成功"
`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-e2e-'));
  const home = path.join(work, 'home'); fs.mkdirSync(home);
  const bin = path.join(work, 'bin'); fs.mkdirSync(bin);
  const project = path.join(work, '记账小工具'); fs.mkdirSync(project);
  const userData = path.join(work, 'user-data');
  // A login shell rebuilds PATH from the system profile; like nvm or Homebrew, the test puts its fake programs first in ~/.profile, so a
  // real vendor CLI on this machine is never the one found or started.
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fakeCli(bin, 'claude', '9.9.9 (Claude Code, fake)');
  fakeCli(bin, 'codex', 'codex-cli 9.9.9 (fake)');
  // A fake OpenCode that reports only whether (and how long) a DeepSeek key reached it, never the key itself.
  fs.writeFileSync(path.join(bin, 'opencode'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "1.19.6 (fake)"; exit 0; fi
echo "OpenCode（测试用的假程序）"
if [ -n "$DEEPSEEK_API_KEY" ]; then echo "收到 DeepSeek Key，长度 \${#DEEPSEEK_API_KEY}"; fi
if [ -n "$ZHIPU_API_KEY" ]; then echo "不该收到的 GLM Key"; fi
read answer
`, { mode: 0o755 });
  const npmDir = path.dirname(execFileSync('/bin/sh', ['-c', 'command -v npm']).toString().trim());
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });

  const { _electron } = playwright();
  const app = await _electron.launch({
    executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')),
    args: ['--no-sandbox', DESKTOP],
    cwd: DESKTOP,
    env: {
      PATH: [bin, npmDir, '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      SUPER_AGENT_USER_DATA: userData, DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '',
    },
  });
  const consoleLines = [];
  let keyStored = false;
  try {
    const page = await app.firstWindow();
    page.on('console', message => consoleLines.push(message.type() + ': ' + message.text()));
    page.on('pageerror', error => consoleLines.push('pageerror: ' + error.message));
    await page.setViewportSize({ width: 1120, height: 760 });
    const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name) }); };

    // 1. First start: one friendly step.
    await page.getByText('你好，想做点什么？').waitFor();
    await shot('1-welcome.png');

    // 2. The folder dialog is the operating system's; the test answers it.
    await app.evaluate(({ dialog }, folder) => {
      dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] });
    }, project);
    await page.getByRole('button', { name: '选择文件夹' }).click();
    await page.getByText('项目：记账小工具（换一个）').waitFor();
    await page.getByText('还没有连接 AI 助手。').waitFor();
    await page.getByText('目前只记录需求。自动开工的功能还没有开放，开放时会先请你确认。').waitFor();

    // 3. A request in plain words is recorded, and only recorded.
    const words = '做一个记录每天花销的小工具，能按月份看总数。';
    await page.locator('#input').fill(words);
    await page.getByRole('button', { name: '发送' }).click();
    await page.locator('.message .text', { hasText: words }).waitFor();
    assert.equal(await page.locator('.message .state').first().textContent(), '已记下');
    await shot('2-request.png');

    // 4. ① Which AI services the user has: Claude, DeepSeek and Gemini.
    await page.getByRole('button', { name: /AI 助手/ }).click();
    await page.getByText('① 你有哪些 AI？').waitFor();
    for (const id of ['claude', 'deepseek', 'gemini']) await page.locator(`.choice[data-id="${id}"] input`).check();
    await page.getByRole('button', { name: '好了' }).click();

    // ② Connect: found in the user's own PATH; DeepSeek runs through OpenCode with a key.
    const row = id => page.locator(`.helper[data-id="${id}"]`);
    await row('claude').locator('.pill', { hasText: '待登录' }).waitFor();
    assert.equal(await row('claude').getAttribute('data-version'), '9.9.9 (Claude Code, fake)');
    await row('gemini').locator('.pill', { hasText: '未安装' }).waitFor();
    await row('deepseek').locator('.pill', { hasText: '待填写 Key' }).waitFor();
    assert.equal(await row('deepseek').getAttribute('data-version'), '1.19.6 (fake)');

    // ③ Jobs: the recommendation is preselected and marked; the user can change it.
    const select = job => page.locator(`.role[data-role="${job}"] select`);
    assert.equal(await select('write').inputValue(), 'claude');
    assert.equal(await select('review').inputValue(), 'gemini');
    assert.equal(await select('ui').inputValue(), 'gemini');
    assert.match(await select('write').locator('option:checked').textContent(), /Claude（推荐）/);
    await page.getByText('你有：Claude、Gemini、DeepSeek').waitFor();   // ① collapses to one line once saved
    await select('review').selectOption('deepseek');
    await page.locator('.role[data-role="review"] select').evaluate(s => s.value === 'deepseek');
    await shot('3-helpers.png');
    await page.locator('#role-list').scrollIntoViewIfNeeded();
    await shot('3b-jobs.png');

    // 5. Signing in to Claude in a real terminal inside the app.
    await row('claude').getByRole('button', { name: '连接' }).click();
    await page.locator('.xterm-rows', { hasText: '测试用的假程序' }).waitFor();
    await page.locator('.xterm-rows', { hasText: '请在浏览器里完成登录' }).waitFor();
    await shot('4-sign-in.png');
    await page.locator('.xterm-helper-textarea').press('Enter');
    await page.locator('.xterm-rows', { hasText: '登录成功' }).waitFor();
    await page.getByRole('button', { name: '我已登录好了' }).click();
    await row('claude').locator('.pill', { hasText: '已连接' }).waitFor();
    await page.locator('#helpers-dots .dot-on').first().waitFor();

    // DeepSeek's key: kept only with a real system keychain. Without one (Linux under xvfb has none), saving is refused.
    const keychain = (await page.evaluate(() => window.superAgent.state())).keychain;
    if (keychain) {
      await row('deepseek').getByRole('button', { name: '填写 Key' }).click();
      await row('deepseek').locator('input[type="password"]').fill('sk-e2e-not-a-real-key-123');
      await row('deepseek').getByRole('button', { name: '保存' }).click();
      await row('deepseek').locator('.pill', { hasText: '已连接' }).waitFor();
      await row('deepseek').getByRole('button', { name: '打开' }).click();
      await page.locator('.xterm-rows', { hasText: '收到 DeepSeek Key，长度 25' }).waitFor();
      assert.equal(await page.locator('.xterm-rows', { hasText: '不该收到的 GLM Key' }).count(), 0);
      await page.getByRole('button', { name: '关闭这个窗口' }).click();
    } else {
      assert.equal(await row('deepseek').getByRole('button', { name: '填写 Key' }).isDisabled(), true);
      await row('deepseek').getByText('这台电脑没有可用的系统钥匙串，不能安全保存 Key。').waitFor();
    }
    keyStored = keychain;

    // 6. The page has no Node access and cannot open windows or navigate away.
    const locked = await page.evaluate(() => ({
      require: typeof require, process: typeof process, api: Object.keys(window.superAgent).sort(),
      opened: window.open('https://example.com') === null,
    }));
    assert.equal(locked.require, 'undefined');
    assert.equal(locked.process, 'undefined');
    assert.ok(locked.opened);
    assert.deepEqual(locked.api, ['chooseProject', 'chooseProviders', 'closeTerminal', 'detectProviders', 'input', 'listRequests',
      'onTerminalData', 'onTerminalExit', 'openTerminal', 'removeKey', 'resize', 'saveKey', 'setConnected', 'setRole', 'state', 'status',
      'submitRequest']);
    // No call returns a key: the full state the page can see carries none.
    assert.ok(!JSON.stringify(await page.evaluate(() => window.superAgent.state())).includes('sk-e2e'));
    await page.evaluate(() => { location.href = 'https://example.com'; });
    const url = await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.executeJavaScript('location.href'));
    assert.ok(url.startsWith('file://') && url.endsWith('/renderer/index.html'), url);
    // After "我已登录好了" the terminal is gone from the screen.
    assert.equal(await page.locator('#terminal-box').isVisible(), false);
  } catch (error) {
    const page = app.windows()[0];
    if (shots && page) await page.screenshot({ path: path.join(shots, 'failure.png') }).catch(() => {});
    console.error('console:', consoleLines.join('\n'));
    if (page) console.error('page text:', await page.evaluate(() => document.body.innerText).catch(() => ''));
    throw error;
  } finally {
    await app.close();
  }

  // 7. What was stored: the request (pending), the settings; no control document, nothing in the project folder.
  const data = path.join(userData, 'data');
  assert.deepEqual(fs.readdirSync(data), ['command-inbox.sqlite']);
  const rows = execFileSync('python3', ['-c', `import sqlite3,sys,json; d=sqlite3.connect(sys.argv[1]);
print(json.dumps(d.execute("SELECT state,count(*) FROM command_intents GROUP BY state").fetchall()))`,
    path.join(data, 'command-inbox.sqlite')]).toString();
  assert.deepEqual(JSON.parse(rows), [['pending', 1]]);
  const settings = JSON.parse(fs.readFileSync(path.join(userData, 'settings.json'), 'utf8'));
  assert.equal(settings.project, project);
  assert.deepEqual(settings.connected, { claude: true });
  assert.deepEqual(settings.available, ['claude', 'gemini', 'deepseek']);
  assert.deepEqual(settings.roles, { write: 'claude', review: 'deepseek', ui: 'gemini' });
  const keysFile = path.join(userData, 'keys.json');
  if (keyStored) assert.ok(!fs.readFileSync(keysFile, 'utf8').includes('sk-e2e'), 'the key is stored encrypted only');
  else assert.equal(fs.existsSync(keysFile), false);
  assert.deepEqual(fs.readdirSync(project), []);
  assert.ok(!JSON.stringify(settings).match(/token|secret|sk-/i));
  fs.rmSync(work, { recursive: true, force: true });
  console.log('e2e: ok');
}

main().catch(error => { console.error(error); process.exit(1); });

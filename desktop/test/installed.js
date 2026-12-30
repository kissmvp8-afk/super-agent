'use strict';
// After the Windows installer ran: start the INSTALLED app and check it works with only what it carries (its own Python, Node.js,
// npm and Git). No AI, no account, no network.
//
//   node test/installed.js "C:\path\to\Super Agent.exe"
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

async function main() {
  const exe = process.argv[2];
  assert.ok(exe && fs.existsSync(exe), 'the installed app: ' + exe);
  const extension = path.join(path.dirname(exe), 'resources', 'gemini-extension');
  const manifest = JSON.parse(fs.readFileSync(path.join(extension, 'manifest.json'), 'utf8'));
  for (const file of [manifest.background.service_worker, manifest.action.default_popup, 'popup.js', ...manifest.content_scripts.flatMap(script => script.js)]) {
    assert.ok(fs.statSync(path.join(extension, file)).isFile(), 'installed browser extension includes ' + file);
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-installed-'));
  const project = path.join(work, 'project');
  fs.mkdirSync(project);
  // The computer's own Python, Node.js and Git are taken off PATH: everything must come from the app.
  const system = (process.env.SystemRoot || 'C:\\Windows');
  const app = await _electron.launch({ executablePath: exe, env: {
    SystemRoot: system, PATH: [path.join(system, 'System32'), system].join(';'), TEMP: os.tmpdir(), TMP: os.tmpdir(),
    USERPROFILE: work, APPDATA: path.join(work, 'AppData'), LOCALAPPDATA: path.join(work, 'Local'),
    SUPER_AGENT_USER_DATA: path.join(work, 'user-data'), SUPER_AGENT_OFFLINE: '1' } });
  try {
    const page = await app.firstWindow();
    await page.locator('#home #welcome-new-project').waitFor();
    // The packaged terminal needs the browser bundles and their stylesheet.
    assert.equal(await page.evaluate(() => {
      const terminal = new window.Terminal(), fit = new window.FitAddon.FitAddon();
      const host = document.createElement('div');
      document.body.append(host);
      terminal.loadAddon(fit);
      terminal.open(host);
      fit.fit();
      const position = getComputedStyle(host.querySelector('.xterm')).position;
      terminal.dispose();
      host.remove();
      return position;
    }), 'relative');
    // the bundled runtimes, as the app's main process sees them
    const seen = await app.evaluate(({ app: electronApp }) => {
      const { execFileSync } = process.mainModule.require('node:child_process');
      const pty = process.mainModule.require('node-pty');
      const run = (file, args) => execFileSync(file, args, { windowsHide: true }).toString().trim();
      return { packaged: electronApp.isPackaged, pty: typeof pty.spawn === 'function', python: run(process.env.SUPER_AGENT_PYTHON, ['--version']),
        node: run('node', ['--version']), npm: run(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', 'npm --version']),
        git: run('git', ['--version']),
        bash: process.env.CLAUDE_CODE_GIT_BASH_PATH || null, prefix: process.env.NPM_CONFIG_PREFIX };
    });
    console.log(JSON.stringify(seen));
    assert.equal(seen.packaged, true);
    assert.equal(seen.pty, true, 'packaged node-pty loads cleanly');
    assert.match(seen.python, /^Python 3\.12\./);
    assert.match(seen.node, /^v24\./);
    assert.match(seen.npm, /^\d+\./);
    assert.match(seen.git, /^git version 2\./);
    assert.ok(seen.bash && fs.existsSync(seen.bash), 'Git Bash for Claude Code');
    assert.ok(seen.prefix.startsWith(path.join(work, 'user-data')), 'AI programs install into the app\'s own folder');
    // papers are read by the reader inside the package, Chinese character maps included; nothing else is installed
    const papers = ['braking-units.pdf', 'chinese-font.pdf'].map(f => fs.readFileSync(path.join(__dirname, 'fixtures', f)).toString('base64'));
    const texts = await app.evaluate(({ app: electronApp }, files) => {
      const { pdfText } = process.mainModule.require(electronApp.getAppPath() + '/src/public-document.js');
      return Promise.all(files.map(f => pdfText(Buffer.from(f, 'base64'))));
    }, papers);
    assert.match(texts[0], /0\.45 m/);
    assert.match(texts[1], /制动距离/);
    // the Python backend works: a request goes in and comes back
    await app.evaluate(({ dialog }, folder) => { dialog.showOpenDialog = async () => ({ canceled: false, filePaths: [folder] }); }, project);
    const choose = page.locator('#projects-choose');
    if (!await choose.isVisible()) await page.locator('#left-toggle').click();
    await choose.click();
    await page.locator('#project-new-dialog[open] #proj-dialog-open').click();
    await page.locator('#home').waitFor({state:'hidden'});
    await page.locator('#input').fill('做一个记账小工具');
    await page.locator('#send').click();
    // no AI is connected to read the sentence, so the person ticks it into a request (heard-first.js)
    await page.getByRole('button', { name: '一键创建已选任务' }).click();
    await page.locator('.message .state', { hasText: '已记下' }).waitFor();
    // npm is there for installing the AI programs ("安装" in the AI drawer)
    await page.evaluate(() => window.superAgent.chooseProviders(['claude']));
    assert.equal((await page.evaluate(() => window.superAgent.detectProviders())).npm, true);
    console.log('installed app: ok');
  } finally {
    await app.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });

'use strict';
// 退出就停干净 (quit-work.js), in the real app window (Linux: run under xvfb-run). The way it was on 2026-12-27: the app closed at once while
// a survey was being read and its AI went on for as long as it liked. The fake AI here also starts a program that will not be told to stop.
//   xvfb-run -a node test/quit-e2e.js        ($SUPER_AGENT_E2E_SHOTS: a folder for a picture of the card)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

const DESKTOP = path.resolve(__dirname, '..');
const alive = pid => { try { process.kill(pid, 0); return !/^\d+ \(.*\) Z/.test(fs.readFileSync('/proc/' + pid + '/stat', 'utf8')); } catch { return false; } };
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async (what, fn, ms = 40000) => { for (const end = Date.now() + ms; ;) { const got = await fn(); if (got) return got; assert.ok(Date.now() < end, what); await wait(100); } };

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-quit-e2e-'));
  const [home, bin, userData, project] = ['home', 'bin', 'user-data', '向量库选型'].map(n => { const d = path.join(work, n); fs.mkdirSync(d); return d; });
  const pids = path.join(work, 'pids'), end = path.join(work, 'end');
  for (const name of ['claude', 'codex']) fs.writeFileSync(path.join(bin, name), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.9.9 (${name === 'claude' ? 'Claude Code' : 'codex-cli'}, fake)"; exit 0; fi
cat > /dev/null
echo $$ >> '${pids}'
(trap '' TERM; echo $(exec sh -c 'echo $PPID') >> '${pids}'; while [ ! -f '${end}' ]; do sleep 0.2; done) &
while [ ! -f '${end}' ]; do sleep 0.2; done
echo '{}'
`, { mode: 0o755 });
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(project, 'README.md'), '选型\n');
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', write: 'claude', review: 'codex', ui: null }, pinnedRoles: [], handsOff: 'easy' }));
  const running = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean).map(Number) : []).filter(alive);
  let app, page, main;
  const open = async () => {
    app = await _electron.launch({ executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', DESKTOP], cwd: work,
      env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
        SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
    main = app.process().pid;
    page = await app.firstWindow();
    await page.setViewportSize({ width: 1180, height: 820 });
  };
  const enter = async () => { await page.locator('#projects-list').getByText('向量库选型', { exact: true }).click(); await page.waitForSelector('#input'); };
  const close = () => app.evaluate(({ BrowserWindow }) => { BrowserWindow.getAllWindows().find(w => !w.isAlwaysOnTop()).close(); }).catch(() => {});
  const pick = async name => { const b = page.locator('#ask-dock').getByRole('button', { name }); await b.waitFor(); await wait(600); await b.click(); };
  try {
    await open(); await enter();
    await page.evaluate(() => window.superAgent.sendCoordinator('/research 选哪个向量数据库'));
    await until('the survey is being worked on', () => running().length >= 2);

    // 1. asked first; 先不关 leaves everything as it was
    await close();
    await page.getByText('还有活在做，现在就关吗？').first().waitFor();
    if (process.env.SUPER_AGENT_E2E_SHOTS) { await wait(1200); await page.screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, '退出时先问.png') }); }
    await pick('先不关');
    await wait(1500);
    assert.ok(alive(main) && running().length >= 2, 'nothing was stopped');

    // 2. 现在就关: the AI and what it started are gone when the app is
    await close(); await pick('现在就关');
    await until('the app closed', () => !alive(main), 12000);
    assert.deepEqual(running(), [], 'nothing goes on after the app is closed');

    // 3. opened again: it goes on by itself, without anyone going into the project
    await open();
    await until('it goes on by itself', () => running().length >= 2);
    await enter();

    // 4. 做完这一步再关: the app stays until the step is done and begins no other
    const before = fs.readFileSync(pids, 'utf8');
    await close(); await pick('做完这一步再关');
    await wait(2500);
    assert.ok(alive(main) && running().length >= 2, 'the step in hand goes on');
    fs.writeFileSync(end, '');
    await until('closed by itself once the step was done', () => !alive(main), 15000);
    assert.equal(fs.readFileSync(pids, 'utf8'), before, 'no new step began');
    assert.deepEqual(running(), []);
    fs.rmSync(end);

    // 5. what the person said to stop stays stopped
    await open(); await enter();
    await until('it goes on by itself', () => running().length >= 2);
    const id = await page.evaluate(async () => (await window.superAgent.listFloors()).floors.find(f => f.template === 'survey').requests.map(r => r.id || r)[0]);
    await page.evaluate(request => window.superAgent.haltRequest(request), id);
    await until('stopped', () => !running().length);
    await close();
    await until('closed without a question', () => !alive(main), 12000);
    await open();
    await wait(9000);
    assert.deepEqual(running(), [], 'not started again');
    await close();
    await until('closed', () => !alive(main), 12000);
    console.log('quit-e2e: ok');
  } finally {
    for (const pid of running()) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    if (alive(main)) try { process.kill(main, 'SIGKILL'); } catch { /* gone */ }
    fs.rmSync(work, { recursive: true, force: true });
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });

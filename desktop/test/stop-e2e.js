'use strict';
// 「停下」真的停下 (stop-work.js), in the real app window (Linux: run under xvfb-run). The way it went wrong on 2026-12-23: a survey is being
// read, the person says 「停下」 on its floor, the AI answers 「已暂停」 and the floor goes on. Fake `claude` and `codex` hang on every step of
// the work, so only a real stop ends them; what they answer in the chat is that same empty 「已暂停」.
// Screenshots go to $SUPER_AGENT_E2E_SHOTS if set.
//
//   xvfb-run -a node test/stop-e2e.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

const DESKTOP = path.resolve(__dirname, '..');
const COORD = JSON.stringify({ action: 'answer', target_request_id: null });

function fakes(bin, pids) {
  for (const name of ['claude', 'codex']) fs.writeFileSync(path.join(bin, name), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.9.9 (${name === 'claude' ? 'Claude Code' : 'codex-cli'}, fake)"; exit 0; fi
input=$(cat)
case "$input" in
  *'，只回复 do；'*) echo do; exit 0 ;;
  *补不到甲论文的原文*COORD_JSON*|*COORD_JSON*补不到甲论文的原文*) printf '%s\\n' '<<<REPLY' '调研已经停下了：甲论文是 PDF，读不到正文。' 'REPLY>>>' '<<<COORD_JSON' '${COORD}' 'COORD_JSON>>>'; exit 0 ;;
  *COORD_JSON*) printf '%s\\n' '<<<REPLY' '收到，已暂停，保留当前进度，等你通知再继续。' 'REPLY>>>' '<<<COORD_JSON' '${COORD}' 'COORD_JSON>>>'; exit 0 ;;
esac
echo $$ >> '${pids}'
exec sleep 600
`, { mode: 0o755 });
}
const alive = pid => { try { process.kill(pid, 0); return !/^\d+ \(.*\) Z/.test(fs.readFileSync('/proc/' + pid + '/stat', 'utf8')); } catch { return false; } };

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-stop-e2e-'));
  const [home, bin, userData, project] = ['home', 'bin', 'user-data', '向量库选型'].map(n => { const d = path.join(work, n); fs.mkdirSync(d); return d; });
  const pids = path.join(work, 'pids');
  fakes(bin, pids);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(project, 'README.md'), '选型\n');
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', write: 'claude', review: 'codex', ui: null }, pinnedRoles: [], handsOff: 'easy' }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const running = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim().split('\n').map(Number) : []).filter(alive);
  const launch = () => _electron.launch({ executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', ...(shots ? ['--force-device-scale-factor=2'] : []), DESKTOP], cwd: work,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      NPM_CONFIG_OFFLINE: 'true', SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  let app = await launch(), page;
  try {
    page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width: 1180, height: 820 });
    const until = async (what, fn, ms = 40000) => {
      for (const end = Date.now() + ms; ;) { const got = await fn(); if (got) return got; assert.ok(Date.now() < end, what); await page.waitForTimeout(150); }
    };
    const shot = async name => { if (shots) { await page.waitForTimeout(1200); await page.screenshot({ path: path.join(shots, name + '.png') }); } };
    const open = async () => { await page.locator('#projects-list').getByText('向量库选型', { exact: true }).click(); await page.waitForSelector('#input'); };
    const floors = () => page.evaluate(async () => (await window.superAgent.listFloors()).floors);
    const survey = async () => (await floors()).find(f => f.template === 'survey');
    // typed in the box and sent, as the person does
    const say = async text => { await page.fill('#input', text); await page.press('#input', 'Enter'); await until('sent: ' + text, async () => (await page.inputValue('#input')).replace(/^@\S+\s*/, '') === ''); };
    const lastWords = async () => ((await survey()).chat || []).filter(m => m.role === 'floor').at(-1)?.text || '';

    await open();
    await page.evaluate(() => window.superAgent.sendCoordinator('/research 选哪个向量数据库'));
    await until('the survey is being worked on', () => running().length);
    const at = '@' + (await page.evaluate(() => window.superAgent.listFloors())).floors.filter(f => f.template === 'survey').map(f => f.level + 'F' + f.name)[0];
    await shot('1-working');

    // 1. 「停下」 on the floor: every program it had running is ended, and only then does it say so
    await say(at + ' 停下');
    await until('it says it stopped', async () => /^已停下：/.test(await lastWords()));
    assert.deepEqual(running(), [], 'nothing of it is running any more');
    assert.match((await survey()).steps.title, /（已暂停）$/);
    assert.ok(!(await survey()).steps.steps.some(s => s.state === 'doing'));
    await shot('2-stopped');

    // 2. it does not start again by itself, not even after the app is closed and opened
    await app.close();
    app = await launch();
    page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width: 1180, height: 820 });
    await open();
    await page.waitForTimeout(6000);
    assert.deepEqual(running(), []);
    assert.match((await survey()).steps.title, /（已暂停）$/);

    // 3. 「继续」 takes it up again; the project's 总管 stops it as well when no floor is named
    await say(at + ' 继续');
    await until('it is worked on again', () => running().length);
    assert.match(await lastWords(), /^接着做：/);
    assert.doesNotMatch((await survey()).steps.title, /已暂停/);
    await page.evaluate(() => window.superAgent.sendCoordinator('我不是让你暂停了吗'));
    assert.deepEqual(running(), []);

    // 4. said in other words, the AI only answers that it stopped: the app stops it all the same
    await say(at + ' 继续');
    await until('it is worked on again', () => running().length);
    await say(at + ' 资料先查到这里，剩下的停一停再说吧');
    await until('it says it stopped', async () => /^已停下：/.test(await lastWords()));
    assert.deepEqual(running(), []);
    await say(at + ' 停了吗？');
    await until('it tells what is so', async () => /现在没有活在跑/.test(await lastWords()));
    await shot('3-asked');

    // 5. 「恢复调研，……」 with more said (2026-12-24): it reaches the survey from the project's box, and said while it runs it is kept, not denied
    await page.evaluate(() => window.superAgent.sendCoordinator('恢复调研，只看开源的'));
    await until('it is worked on again', () => running().length);
    await say(at + ' 恢复调研，价格也比一下');
    await until('it says it is running and kept the words', async () => /正在做，没有停着。你这句记下了/.test(await lastWords()));
    assert.ok(running().length);
    const kept = Object.values(JSON.parse(fs.readFileSync(path.join(userData, 'projects-coord.json'), 'utf8'))).flatMap(v => [v, ...Object.values(v || {})]).flatMap(p => Object.values(p?.supplements || {}).flat()).map(n => n.text);
    assert.deepEqual(kept, ['恢复调研，只看开源的', '恢复调研，价格也比一下'], 'and no 「停下」 among them');
    await shot('4-running-kept');
    await say(at + ' 停下');   // with work running the app asks before it closes
    await until('stopped', async () => /^已停下：/.test(await lastWords()));
    assert.deepEqual(running(), []);

    // 6. 「继续」 in the island (2026-12-24): one tap, in the app's capsule and in the one on the desktop, from the first page too
    await page.locator('#nav-home').click();
    await page.locator('#isle-held .isle-go').click();
    await until('the island set it going', () => running().length);
    await page.locator('#isle-held').waitFor({ state: 'hidden' });
    await open();
    await say(at + ' 停下');
    await until('stopped', async () => /^已停下：/.test(await lastWords()));
    await page.locator('#isle-held .isle-go').waitFor();
    const opened = app.waitForEvent('window');
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows().find(w => /renderer\/index\.html$/.test(w.webContents.getURL())).emit('blur'));
    const desk = await opened;
    desk.on('pageerror', e => errors.push('desk: ' + e.message));
    await desk.locator('.isle-held .isle-go').click();
    await until('the capsule on the desktop set it going', () => running().length);
    await desk.locator('.isle:not(.is-ghost) .isle-held').waitFor({ state: 'hidden' });   // what goes fades as a still copy beside the capsule (isle.js)
    await say(at + ' 停下');
    await until('stopped', async () => /^已停下：/.test(await lastWords()));
    assert.deepEqual(running(), []);
    // 7. it stopped on an error (2026-12-24: 「调研为什么停了」 was answered with 「记录里没写具体原因」): the AI is shown the reason, by the
    // 总管 as well as on the floor, and its answer is not replaced by 「现在没有活在跑」
    await app.close();
    const docs = path.join(userData, 'documents'), file = fs.readdirSync(docs, { recursive: true }).map(f => path.join(docs, f)).find(f => f.endsWith('.json') && /"template":\s*"survey"/.test(fs.readFileSync(f, 'utf8')));
    fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(fs.readFileSync(file, 'utf8')), status: 'waiting', error: '已连续补查 6 个问题，仍补不到甲论文的原文' }));
    fs.rmSync(path.join(userData, 'held-work.json'), { force: true });
    app = await launch();
    page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width: 1180, height: 820 });
    await open();
    for (const text of ['调研为什么停了，缺什么？', '卡在哪了？']) {
      const got = await page.evaluate(t => window.superAgent.sendCoordinator(t), text);
      assert.match(got.reply.text, /^调研已经停下了：甲论文是 PDF/, text);
    }
    // 「在等我决定什么」 used to be answered with the cards alone, no AI: 「路线图等你确认」 and not a word on what it waits for (2026-12-25)
    const waits = await page.evaluate(() => window.superAgent.sendCoordinator('调研层在等我处理什么？'));
    assert.match(waits.reply.text, /^调研已经停下了：甲论文是 PDF/);
    assert.ok(waits.reply.needs?.length, 'and the card to press hangs under it');
    await say(at + ' 怎么停了？');
    await until('the floor tells why too', async () => /甲论文是 PDF/.test(await lastWords()));
    await shot('5-why');
    assert.deepEqual(errors, []);
    console.log('stop e2e ok');
  } catch (error) {
    if (shots && page) await page.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close().catch(() => {});
    for (const pid of running()) process.kill(pid);
    fs.rmSync(work, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exit(1); });

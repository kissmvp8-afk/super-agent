'use strict';
// Closing the app while modules are being written (quit-work.js), in the real app window: the steps in hand end with the app, and the next
// start goes on by itself under the approval that was given, 「先做 2 小时」 here.   xvfb-run -a node test/quit-build-e2e.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');
const { panelFixture } = require('./panel-fixture');

const DESKTOP = path.resolve(__dirname, '..');
const wait = ms => new Promise(done => setTimeout(done, ms));
const until = async (what, fn, ms = 60000) => { for (const end = Date.now() + ms; ;) { const got = await fn(); if (got) return got; assert.ok(Date.now() < end, what); await wait(100); } };
const alive = pid => { try { process.kill(pid, 0); return !/^\d+ \(.*\) Z/.test(fs.readFileSync('/proc/' + pid + '/stat', 'utf8')); } catch { return false; } };
const JOBS = { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } };
const module_ = (folder, name) => ({ folder, name, what: name + '。', criteria: [{ text: name + '能用', check: 'auto' }], dispatch: JOBS });
const OUTLINE = { goal: '一个随手记账的网页。', questions: [], modules: [module_('home', '记账首页'), module_('store', '账目保存')] };

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-quit-build-'));
  const [home, bin, userData, project] = ['home', 'bin', 'user-data', '记账本'].map(n => { const d = path.join(work, n); fs.mkdirSync(d); return d; });
  const pids = path.join(work, 'pids'), go = path.join(work, 'go');
  const script = (name, version, body) => fs.writeFileSync(path.join(bin, name), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "${version}"; exit 0; fi
input=$(cat)
${panelFixture()}
${body}
`, { mode: 0o755 });
  script('claude', '9.9.9 (Claude Code, fake)', `case "$*" in *acceptEdits*)
  echo $$ >> '${pids}'; echo half >> draft.html
  while [ ! -f '${go}' ]; do sleep 0.2; done
  printf '<<<RESULT_JSON\\n{"summary":"做好了","how_to_try":"打开网页"}\\nRESULT_JSON>>>\\n'; exit 0 ;; esac
case "$input" in *只判断「这句话」*) echo in ;; *) printf '%s\\n' '<<<OUTLINE_JSON' '${JSON.stringify(OUTLINE)}' 'OUTLINE_JSON>>>' ;; esac`);
  script('codex', 'codex-cli 9.9.9 (fake)', `case "$input" in
  *FINAL_JSON*) printf '<<<FINAL_JSON\\n{"verdict":"ok","problems":[],"weak":[]}\\nFINAL_JSON>>>\\n' ;;
  *REVIEW_JSON*) printf '<<<REVIEW_JSON\\n{"verdict":"ok","problems":[],"criteria":[{"index":1,"result":"pass","evidence":"看过页面"}]}\\nREVIEW_JSON>>>\\n' ;;
  *只判断*) echo in ;;
  *) printf '<<<SUGGESTIONS_JSON\\n{"suggestions":[]}\\nSUGGESTIONS_JSON>>>\\n' ;;
esac`);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(project, 'README.md'), '记账\n');
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', write: 'claude', review: 'codex', ui: null }, pinnedRoles: [], handsOff: 'easy' }));
  const running = () => (fs.existsSync(pids) ? fs.readFileSync(pids, 'utf8').trim().split('\n').filter(Boolean).map(Number) : []).filter(alive);
  let app, page, main;
  const open = async () => {
    app = await _electron.launch({ executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', DESKTOP], cwd: work,
      env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
        SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
    main = app.process().pid;
    await app.evaluate(({ dialog }) => {
      globalThis.__asked = [];
      dialog.showMessageBox = async (_window, options) => {
        globalThis.__asked.push(options.message);
        return { response: Math.max(0, options.buttons.findIndex(b => b.includes('先做 2 小时'))) };
      };
    });
    page = await app.firstWindow();
  };
  const asked = () => app.evaluate(() => globalThis.__asked);
  try {
    await open();
    await page.evaluate(p => window.superAgent.switchProject(p), project);
    const id = (await page.evaluate(() => window.superAgent.submitRequest('做一个随手记账的网页'))).id;
    await page.evaluate(r => window.superAgent.setSwarm(r, 2), id);
    await page.evaluate(r => window.superAgent.runPlanner(r, 'draft', ''), id);
    await page.evaluate(r => window.superAgent.approveOutline(r), id);
    await until('two modules are being written', () => running().length === 2);

    app.evaluate(({ app: a }) => { a.quit(); }).catch(() => {});
    await until('the app closed', () => !alive(main), 15000);
    assert.deepEqual(running(), [], 'no writer goes on');

    await open();
    await until('both go on by themselves', () => running().length === 2);
    assert.ok(!(await asked()).some(m => /做这条需求|开工/.test(m)), 'the approval still holds, nothing is asked');
    fs.writeFileSync(go, '');
    await page.evaluate(p => window.superAgent.switchProject(p), project);
    await until('all done', () => page.evaluate(async () => (await window.superAgent.listFloors()).floors.some(f => f.rooms.some(r => r.run?.lanes?.length === 2 && !r.running))));
    await app.close();
    await until('closed', () => !alive(main), 15000);
    console.log('quit-build-e2e: ok');
  } finally {
    for (const pid of running()) try { process.kill(pid, 'SIGKILL'); } catch { /* gone */ }
    if (alive(main)) try { process.kill(main, 'SIGKILL'); } catch { /* gone */ }
    fs.rmSync(work, { recursive: true, force: true });
  }
}
main().then(() => process.exit(0), error => { console.error(error); process.exit(1); });

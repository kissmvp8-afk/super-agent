'use strict';
// 并行过程卡：开发层几个模块同时做 (run-lanes.js build, renderer/run-card.js), in the real app window (Linux: run under xvfb-run). Fake
// `claude` and `codex` plan, write and check three modules: two go side by side, one is sent back once, the third waits for both.
// Screenshots go to $SUPER_AGENT_E2E_SHOTS if set; SUPER_AGENT_E2E_DARK=1 looks at the dark colours.
//
//   xvfb-run -a node test/run-card-build-e2e.js

const assert = require('node:assert/strict');
const { panelFixture } = require('./panel-fixture');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

const DESKTOP = path.resolve(__dirname, '..');
const JOBS = { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } };
const module_ = (folder, name, what, more = {}) => ({ folder, name, what, criteria: [{ text: name + '能用', check: 'auto' }], dispatch: JOBS, ...more });
const OUTLINE = { goal: '一个随手记账的网页。', questions: [], modules: [module_('home', '记账首页', '填金额和用途，点一下就记下来。'),
  module_('store', '账目保存', '把记下的账存在本机。'), module_('summary', '月底汇总', '按用途把这个月的钱加起来。', { after: ['home', 'store'] })] };

function fakes(bin) {
  fs.writeFileSync(path.join(bin, 'claude.js'), `
const fs = require('fs'), prompt = fs.readFileSync(0, 'utf8'), argv = process.argv.slice(2);
const say = (tag, text) => console.log('<<<' + tag + '\\n' + text + '\\n' + tag + '>>>');
if (argv.includes('acceptEdits')) {
  const name = (/这次只做模块 \\d+：(.*)/.exec(prompt) || [, '返工'])[1];
  fs.appendFileSync(name + '.html', '<h1>' + name + '</h1>');
  setTimeout(() => say('RESULT_JSON', JSON.stringify({ summary: name + '做好了，打开就能用', how_to_try: '打开 ' + name + '.html' })), 5000);
} else if (prompt.includes('COORD_JSON')) console.log(['<<<REPLY', '三个模块在做。', ':::steps 开发进展 ' + /floor=[^\\] ]* request=[^\\] ]*/.exec(prompt)[0], ':::', 'REPLY>>>', '<<<COORD_JSON', '{"action":"answer"}', 'COORD_JSON>>>'].join('\\n'));
else if (prompt.includes('只判断「这句话」')) console.log('in');
else say('OUTLINE_JSON', ${JSON.stringify(JSON.stringify(OUTLINE))});
`);
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code, fake)"; exit 0; fi
input=$(cat)
${panelFixture()}
printf '%s' "$input" | exec '${process.execPath}' '${path.join(bin, 'claude.js')}' "$@"
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 9.9.9 (fake)"; exit 0; fi
input=$(cat)
${panelFixture()}
case "$input" in
  *FINAL_JSON*) printf '<<<FINAL_JSON\\n{"verdict": "ok", "problems": [], "weak": []}\\nFINAL_JSON>>>\\n' ;;
  *REVIEW_JSON*) sleep 2
    if mkdir "$HOME/sent-back" 2>/dev/null; then printf '<<<REVIEW_JSON\\n{"verdict": "changes", "problems": ["金额能填负数"], "criteria": [{"index": 1, "result": "fail", "evidence": "填 -5 也记下了"}]}\\nREVIEW_JSON>>>\\n'
    else printf '<<<REVIEW_JSON\\n{"verdict": "ok", "problems": [], "criteria": [{"index": 1, "result": "pass", "evidence": "看过页面"}]}\\nREVIEW_JSON>>>\\n'; fi ;;
  *只判断*) echo in ;;
  *) printf '<<<SUGGESTIONS_JSON\\n{"suggestions": []}\\nSUGGESTIONS_JSON>>>\\n' ;;
esac
`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-run-build-e2e-'));
  const [home, bin, userData, project] = ['home', 'bin', 'user-data', '记账本'].map(n => { const d = path.join(work, n); fs.mkdirSync(d); return d; });
  fakes(bin);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(project, 'README.md'), '记账\n');
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', write: 'claude', review: 'codex', ui: null }, pinnedRoles: [], handsOff: 'easy' }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const app = await _electron.launch({ executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', ...(shots ? ['--force-device-scale-factor=2'] : []), DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      NPM_CONFIG_OFFLINE: 'true', SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  try {
    await app.evaluate(({ dialog }) => {
      globalThis.__asked = [];
      dialog.showMessageBox = async (_window, options) => { globalThis.__asked.push(options); return { response: 0 }; };
    });
    const page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width: 1180, height: 900 });
    if (process.env.SUPER_AGENT_E2E_DARK) await page.emulateMedia({ colorScheme: 'dark' });
    await page.evaluate(p => window.superAgent.switchProject(p), project);
    const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + (process.env.SUPER_AGENT_E2E_DARK ? '-深色' : '-浅色') + '.png') }); };
    const id = (await page.evaluate(() => window.superAgent.submitRequest('做一个随手记账的网页'))).id;
    await page.evaluate(r => window.superAgent.setSwarm(r, 2), id);   // /swarm 2
    await page.evaluate(r => window.superAgent.runPlanner(r, 'draft', ''), id);
    await page.evaluate(r => window.superAgent.approveOutline(r), id);
    await page.reload();
    await page.locator('.project-item, .project-row, [data-folder]').filter({ hasText: '记账本' }).first().click();
    const card = page.locator('.rn-card'), lane = name => card.locator('.rn-lane').filter({ has: page.locator('.rn-title', { hasText: name }) });

    // two at once: three lanes, the third waits for the other two; no second list of the same steps over the box
    await (async () => { for (let i = 0; i < 130; i++) { if (await page.evaluate(async () => (await window.superAgent.listFloors()).floors.some(f => f.rooms.some(r => r.run?.lanes.length === 3 && r.running)))) return; await page.waitForTimeout(300); } throw Error('the lanes never came'); })();
    assert.equal(await card.count(), 0, 'no card of its own accord');
    await page.fill('#input', '进度怎么样了'); await page.locator('#input').press('Enter');
    await card.waitFor({ timeout: 30000 });
    await lane('月底汇总').getByText('等「记账首页」「账目保存」做完').waitFor();
    await page.waitForFunction(() => document.querySelectorAll('.rn-lane.is-busy').length === 2);
    assert.equal(await card.locator('.rn-lane').count(), 3);
    await page.waitForTimeout(1200); await shot('开发-1-同时写');

    // one is sent back, and says why
    await card.getByText(/^退回：/).waitFor({ timeout: 30000 });
    await card.getByText('按意见改').waitFor({ timeout: 30000 });
    await page.waitForTimeout(1200); await shot('开发-2-退回');
    await page.waitForFunction(() => document.querySelector('.rn-card')?.dataset.state === 'done', null, { timeout: 60000 });
    await card.getByText('3 个模块都做好了').waitFor();
    assert.equal(await card.count(), 1, 'one card from beginning to end');
    assert.equal(await card.locator('.rn-lane.is-done').count(), 3);
    await page.waitForTimeout(2600); await shot('开发-3-做好了');
    assert.deepEqual(errors, []);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log('run card build e2e ok');
}

main().catch(error => { console.error(error); process.exit(1); });

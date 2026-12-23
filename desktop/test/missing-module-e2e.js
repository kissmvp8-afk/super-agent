'use strict';
// 自己补漏掉的模块 (outline-gaps.js), in the real app window (Linux: run under xvfb-run). Fake `claude` and `codex` plan, write and check;
// while writing the first module, claude finds two the outline forgot: one is added without a question and said in the project chat,
// the other changes the goal, so the user is asked first. A third is something else altogether and goes on the 范围外 card.
// Screenshots go to $SUPER_AGENT_E2E_SHOTS if set.
//
//   xvfb-run -a node test/missing-module-e2e.js

const assert = require('node:assert/strict');
const { panelFixture } = require('./panel-fixture');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

const DESKTOP = path.resolve(__dirname, '..');
const JOBS = { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } };
const OUTLINE = { goal: '一个随手记账的网页。', questions: [], modules: [
  { name: '记账首页', folder: 'home', what: '填金额和用途，点一下就记下来。', criteria: [{ text: '记完能在列表里看到', check: 'auto' }], dispatch: JOBS },
  { name: '月底汇总', folder: 'summary', after: ['home'], what: '按用途把这个月的钱加起来。', criteria: [{ text: '总数和手算一致', check: 'auto' }], dispatch: JOBS },
] };
const missing = (folder, name, what, why, more = {}) => ({ folder, name, what, why, criteria: ['打开就能用'], ...more });
const FOUND = [missing('storage', '账目保存', '把记下的账存在本机，关掉再打开还在。', '大纲里没有哪一块负责保存，关掉网页账就没了'),
  missing('sync', '多设备同步', '手机和电脑看到同一本账。', '首页写着「随时随地记」，只存本机做不到', { changes_goal: true })];
const OTHER = [missing('weather', '天气小组件', '在角上显示今天的天气。', '顺手发现可以加')];
const result = more => JSON.stringify({ summary: '做好了', how_to_try: '打开 index.html', ...more });

function fakes(bin) {
  const claude = `
const fs = require('fs'), prompt = fs.readFileSync(0, 'utf8'), argv = process.argv.slice(2);
const say = (tag, text) => console.log('<<<' + tag + '\\n' + text + '\\n' + tag + '>>>');
if (argv.includes('acceptEdits')) {
  const name = (/这次只做模块 \\d+：(.*)/.exec(prompt) || [, '返工'])[1];
  fs.appendFileSync(process.env.HOME + '/wrote.log', name + ' ' + (argv[argv.indexOf('--model') + 1]) + '\\n');
  fs.writeFileSync(name + '.html', '<!doctype html><title>' + name + '</title><h1>' + name + '</h1>');
  say('RESULT_JSON', name === '记账首页' ? ${JSON.stringify(result({ new_modules: FOUND }))} : name === '月底汇总' ? ${JSON.stringify(result({ new_modules: OTHER }))} : ${JSON.stringify(result())});
} else if (prompt.includes('只判断「这句话」')) console.log(prompt.includes('天气') ? 'out' : 'in');
else say('OUTLINE_JSON', ${JSON.stringify(JSON.stringify(OUTLINE))});
`;
  fs.writeFileSync(path.join(bin, 'claude.js'), claude);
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
  *REVIEW_JSON*) printf '<<<REVIEW_JSON\\n{"verdict": "ok", "problems": [], "criteria": [{"index": 1, "result": "pass", "evidence": "看过页面"}]}\\nREVIEW_JSON>>>\\n' ;;
  *只判断*天气*) echo out ;;
  *只判断*) echo in ;;
  *) printf '<<<SUGGESTIONS_JSON\\n{"suggestions": []}\\nSUGGESTIONS_JSON>>>\\n' ;;
esac
`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-missing-e2e-'));
  const [home, bin, userData, project] = ['home', 'bin', 'user-data', '记账本'].map(n => { const d = path.join(work, n); fs.mkdirSync(d); return d; });
  fakes(bin);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(project, 'README.md'), '记账\n');
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', write: 'claude', review: 'codex', ui: null }, pinnedRoles: [], handsOff: 'easy' }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const app = await _electron.launch({ executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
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
    await page.setViewportSize({ width: 1180, height: 820 });
    await page.evaluate(p => window.superAgent.switchProject(p), project);
    const item = await page.evaluate(() => window.superAgent.submitRequest('做一个随手记账的网页'));
    await page.evaluate(id => window.superAgent.runPlanner(id, 'draft', ''), item.id);
    await page.evaluate(id => window.superAgent.approveOutline(id), item.id);
    let state = null;
    for (let i = 0; i < 300 && !state?.finished; i++) {
      state = await page.evaluate(id => window.superAgent.workState(id), item.id);
      await page.waitForTimeout(200);
    }
    assert.ok(state?.finished, JSON.stringify(state?.modules?.map(m => [m.name, m.state, m.reason])));
    assert.deepEqual(state.modules.map(m => m.name), ['记账首页', '月底汇总', '账目保存', '多设备同步']);
    assert.deepEqual(state.modules[2].added, { why: FOUND[0].why, by: '记账首页' });
    assert.equal(state.modules[2].dispatch.write.provider, 'claude');
    assert.equal(state.modules[2].dispatch.review.provider, 'codex');
    const asked = (await app.evaluate(() => globalThis.__asked)).filter(a => a.message.includes('漏了一块'));
    assert.equal(asked.length, 1, 'only the one that changes the goal is asked about');
    assert.match(asked[0].message, /「多设备同步」，要加上吗/);
    await page.waitForTimeout(500);
    const hub = await page.evaluate(() => window.superAgent.projectHub());
    const said = hub.messages || [];
    assert.deepEqual(said.filter(m => m.kind === 'module-added').map(m => /补上了「(.*?)」/.exec(m.text)[1]), ['账目保存', '多设备同步']);
    assert.match(said.find(m => m.kind === 'scope-propose').suggestions[0].text, /天气小组件/);
    console.log('said:\n' + said.filter(m => m.kind === 'module-added').map(m => m.text).join('\n') + '\nasked:\n' + asked[0].message + '\n' + asked[0].detail);
    // the drums on the outline page list them too, in the ledger's order; the confirmed outline itself stays as it was
    const outline = await page.evaluate(id => window.superAgent.outlineState(id), item.id);
    assert.deepEqual(outline.dials.modules.map(m => [m.name, m.added]), [['记账首页', false], ['月底汇总', false], ['账目保存', true], ['多设备同步', true]]);
    assert.equal(outline.latest.outline.modules.length, 2);
    // the project chat says it, and the module's detail says where it came from
    await page.reload();
    await page.locator('.project-item, .project-row, [data-folder]').filter({ hasText: '记账本' }).first().click();
    await page.getByText('我自己补上了「账目保存」').first().waitFor();
    if (shots) await page.screenshot({ path: path.join(shots, 'chat.png') });
    assert.deepEqual(errors, []);
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }
  console.log('missing-module e2e: ok');
}

main().catch(error => { console.error(error); process.exit(1); });

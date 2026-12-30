'use strict';
// 出错先自己修，修不好才出图 (trouble-desk.js, renderer/trouble-figure.js), in the real app window (Linux: run under xvfb-run).
// Fake `claude` and `codex` write and check one module. First the network is down: the app tries again by itself and nobody is asked.
// An answer in the wrong form (the outline, then the check of the module) is looked into by an AI and put right without anybody asked.
// Then the sign-in is gone: one picture with one button; once signed in, the work goes on by itself to the end.
// Screenshots go to $SUPER_AGENT_E2E_SHOTS if set (SUPER_AGENT_E2E_DARK=1: the dark theme).
//
//   xvfb-run -a node test/trouble-e2e.js

const assert = require('node:assert/strict');
const { panelFixture } = require('./panel-fixture');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

const DESKTOP = path.resolve(__dirname, '..');
const JOBS = { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } };
const OUTLINE = { goal: '一个随手记账的网页。', questions: [], modules: [
  { name: '记账首页', folder: 'home', what: '填金额和用途，点一下就记下来。', criteria: [{ text: '记完能在列表里看到', check: 'auto' }], dispatch: JOBS }] };

const MEND = `printf '%s\\n' '<<<MEND_JSON' '{"why":"交回的内容少了字段","how":"补全字段","fix":"按要求的格式把缺的字段补全再交 MENDER_NOTE_497","code":true,"person":false}' 'MEND_JSON>>>'`;

function fakes(bin, broken) {
  const gate = `if [ -f '${broken}' ]; then cat '${broken}' >&2; exit 1; fi`;
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code, fake)"; exit 0; fi
input=$(cat)
${panelFixture()}
case " $* " in *" acceptEdits "*) ${gate}
  echo '<!doctype html><title>记账</title><h1>记账</h1>' > index.html
  printf '<<<RESULT_JSON\\n{"summary": "做好了 AUTHOR_SUMMARY_497", "how_to_try": "打开 index.html"}\\nRESULT_JSON>>>\\n' ;;
*) case "$input" in
  *MEND_JSON*) ${MEND} ;;
  *照下面的诊断修正*) printf '%s\\n' '<<<OUTLINE_JSON' '${JSON.stringify(OUTLINE)}' 'OUTLINE_JSON>>>' ;;
  *) if [ -f '${broken}.paused' ]; then echo '已暂停，等你说恢复。'; exit 0; fi
    printf '%s\\n' '<<<OUTLINE_JSON' '{"goal": "一个随手记账的网页。"}' 'OUTLINE_JSON>>>' ;; esac ;; esac
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 9.9.9 (fake)"; exit 0; fi
if [ "$1" = "debug" ]; then exit 1; fi   # asked for its list of models: reading the input here holds the first run for 20 seconds
input=$(cat)
${panelFixture()}
case "$input" in
  *RESULT_JSON*) ${gate}
    printf '<<<RESULT_JSON\\n{"summary": "做好了 AUTHOR_SUMMARY_497", "how_to_try": "打开"}\\nRESULT_JSON>>>\\n' ;;
  *FINAL_JSON*) printf '<<<FINAL_JSON\\n{"verdict": "ok", "problems": [], "weak": []}\\nFINAL_JSON>>>\\n' ;;
  *MEND_JSON*) ${MEND} ;;
  *REVIEW_JSON*诊断修正*) printf '%s\\n' "$input" > '${broken}.review-input'; printf '<<<REVIEW_JSON\\n{"verdict": "ok", "problems": [], "criteria": [{"index": 1, "result": "pass", "evidence": "看过页面"}]}\\nREVIEW_JSON>>>\\n' ;;
  *REVIEW_JSON*) echo x >> '${broken}.reviews'; printf '<<<REVIEW_JSON\\n{"verdict": "fine"}\\nREVIEW_JSON>>>\\n' ;;
  *) printf '<<<SUGGESTIONS_JSON\\n{"suggestions": []}\\nSUGGESTIONS_JSON>>>\\n' ;;
esac
`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-trouble-e2e-'));
  const [home, bin, userData, project] = ['home', 'bin', 'user-data', '记账本'].map(n => { const d = path.join(work, n); fs.mkdirSync(d); return d; });
  const broken = path.join(work, 'broken');
  fakes(bin, broken);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(project, 'README.md'), '记账\n');
  // Claude is chosen for the outline: left open, it goes to whoever did less lately (fair-share.js), which counts how long this machine took
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', write: 'claude', review: 'codex', ui: null }, pinnedRoles: ['plan'], handsOff: 'easy' }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const app = await _electron.launch({ executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', ...(shots ? ['--force-device-scale-factor=2'] : []), DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      NPM_CONFIG_OFFLINE: 'true', SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', SUPER_AGENT_TROUBLE_WAITS: '6000,6000,6000',
      DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  let page;
  try {
    await app.evaluate(({ dialog }) => { dialog.showMessageBox = async () => ({ response: 0 }); });
    page = await app.firstWindow();
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewportSize({ width: 1180, height: 820 });
    if (process.env.SUPER_AGENT_E2E_DARK === '1') await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    const shot = async name => { if (shots) await page.screenshot({ path: path.join(shots, name + '.png') }); };
    const troubles = () => page.evaluate(async () => (await window.superAgent.state()).troubles);
    const until = async (what, fn, ms = 25000) => {
      for (const end = Date.now() + ms; ;) {
        const got = await fn();
        if (got) return got;
        assert.ok(Date.now() < end, what + ' ' + JSON.stringify(await troubles()));
        await page.waitForTimeout(150);
      }
    };
    await page.evaluate(p => window.superAgent.switchProject(p), project);
    const item = await page.evaluate(() => window.superAgent.submitRequest('做一个随手记账的网页'));
    // 0. the outline comes back in the wrong form: an AI says what is wrong, and the next try is right; nobody is asked
    await assert.rejects(page.evaluate(id => window.superAgent.runPlanner(id, 'draft', ''), item.id));
    await until('the outline is mended', () => page.evaluate(id => window.superAgent.outlineState(id), item.id).then(o => o?.latest));
    assert.deepEqual(await troubles(), []);
    // what the chat says about a stop, one line each (halt-notes.js), and how the floor stands everywhere else
    const lines = () => page.evaluate(async () => { const hub = await window.superAgent.projectHub(), floors = await window.superAgent.listFloors();
      return [...hub.messages, ...floors.floors.flatMap(f => f.chat || [])].filter(m => m.halt).map(m => ({ ...m.halt, text: m.text })); });
    const outlineLine = await until('the chat says the outline goes on', async () => (await lines()).find(h => h.step === '拟大纲' && h.state === 'on'));
    assert.match(outlineLine.text, /「拟大纲」接上了/);
    const finished = () => page.evaluate(id => window.superAgent.workState(id), item.id).then(s => s?.finished);

    // the AI stops itself with 「已暂停」 and hands nothing in: said in the chat at once, in its own words, and the same line says it goes on
    fs.writeFileSync(broken + '.paused', '');
    const other = await page.evaluate(() => window.superAgent.submitRequest('做一个倒计时的网页'));
    const drafting = page.evaluate(id => window.superAgent.runPlanner(id, 'draft', ''), other.id).catch(() => {});
    const halted = await until('the chat says it stopped itself', async () => (await lines()).find(h => h.quote));
    assert.match(halted.text, /「拟大纲」停住了：Claude 自己停下了，说「已暂停，等你说恢复」/);
    await drafting;
    await until('the other outline goes on', () => page.evaluate(id => window.superAgent.outlineState(id), other.id).then(o => o?.latest));
    assert.deepEqual((await lines()).map(h => h.state), ['on', 'on']);
    fs.rmSync(broken + '.paused');

    // 1. the network is down
    fs.writeFileSync(broken, 'fetch failed: getaddrinfo ENOTFOUND api.example.com\n');
    await page.evaluate(id => window.superAgent.approveOutline(id), item.id);
    const net = await until('the app takes it up', async () => (await troubles()).find(t => t.at));
    assert.equal(net.cause, 'net');
    assert.equal(net.quiet, true);
    const asked = await page.evaluate(async () => (await window.superAgent.listProjects(true)).district.items);
    assert.deepEqual(asked.filter(i => i.kind === 'failed'), [], 'nothing waits for the person while it is being mended');

    const row = (await lines()).filter(h => h.step === '记账首页');
    assert.equal(row.length, 1, 'one line for one module, however often it stops');
    assert.match(row[0].text, /自动再试，不用你动手/);

    // 2. the network is back, but the sign-in is gone
    fs.writeFileSync(broken, 'Invalid API key · Please run /login\n');
    const login = await until('it is drawn', async () => (await troubles()).find(t => t.cause === 'login' && !t.quiet));
    assert.equal(login.remote, false);
    const cards = await page.evaluate(async () => (await window.superAgent.listProjects(true)).district.cards);
    assert.deepEqual(cards.filter(c => c.trouble).map(c => c.options.map(o => o.act.do)), [['fix', 'open']]);
    await page.reload();
    await page.waitForTimeout(1500);
    if (process.env.SUPER_AGENT_E2E_DARK === '1') await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
    // the last project opens by itself: the figure and its one button are on the card in the chat
    const card = page.locator('.hub-stream .room-card .trouble');
    await card.locator('.tf').waitFor({ timeout: 20000 });
    assert.ok(await card.locator('button').first().isVisible());
    await shot('room-card');
    await assert.rejects(page.evaluate(id => window.superAgent.troubleFix(id, 0), item.id), /要在电脑上做/);

    // 3. signed in: it goes on by itself, to the end
    fs.rmSync(broken);
    assert.equal(await page.evaluate(() => window.superAgent.troubleSolved('login', 'claude')) + await page.evaluate(() => window.superAgent.troubleSolved('login', 'codex')), 1);
    await until('the work is done', finished, 60000);   // its check too was in the wrong form at first
    assert.ok(fs.existsSync(broken + '.reviews'));
    const repaired = fs.readFileSync(broken + '.review-input', 'utf8');
    assert.match(repaired, /照下面的诊断修正/);
    assert.doesNotMatch(repaired, /AUTHOR_SUMMARY_497|MENDER_NOTE_497/);
    assert.deepEqual(await troubles(), []);
    assert.deepEqual((await lines()).map(h => h.state), ['on', 'on', 'on']);
    assert.deepEqual(errors, []);
    console.log('trouble e2e ok');
  } catch (error) {
    if (shots && page) await page.screenshot({ path: path.join(shots, 'failed.png') }).catch(() => {});
    throw error;
  } finally {
    await app.close().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exit(1); });

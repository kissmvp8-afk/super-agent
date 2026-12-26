'use strict';
// 项目放在 GitHub 上, in the real app window (Linux: run under xvfb-run). A fake `gh` (test/fake-gh.js) keeps "GitHub" in bare git
// repositories in a temporary folder; fake `claude` and `codex` plan, write and check one module. Nothing goes online.
//   1. a project on GitHub: a request is planned, built and checked; when it is done a pull request opens by itself (the default
//      branch and the project folder stay as they were); 「合并」 merges it and brings the folder up to date;
//   2. the first page's seed card asks once whether to make a private repository, with the suggested English name;
//   3. 「接手 GitHub 上已有的仓库」 lists the user's repositories and opens one as a project.
// Screenshots go to $SUPER_AGENT_E2E_SHOTS if set.
//
//   xvfb-run -a node test/github-e2e.js

const assert = require('node:assert/strict');
const { panelFixture } = require('./panel-fixture');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { _electron } = require('playwright');
const { GitHub } = require('../src/github');

const DESKTOP = path.resolve(__dirname, '..');
const OUTLINE = {
  goal: '一个卖手作杯子的小店首页。',
  modules: [{ name: '店铺首页', folder: 'home', what: '最上面是店名和一句介绍，下面三张杯子的卡片。',
    criteria: [{ text: '打开首页能看到店名「慢慢杯」', check: 'auto' }],
    dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } } }],
  questions: [],
};
const SEED = { name: '记账小程序', who: '自己每天记一笔', core: '随手记一笔花销，月底看花在哪', skip: '多人共享', size: '小项目', repo: 'pocket-ledger' };

function marked(start, value, end) { return `echo '${start}'\ncat <<'JSON'\n${JSON.stringify(value)}\nJSON\necho '${end}'`; }

function fakes(bin, log) {
  fs.writeFileSync(path.join(bin, 'claude'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.9.9 (Claude Code, fake)"; exit 0; fi
input=$(cat); echo "claude $*" >> '${log}'
${panelFixture()}
case " $* " in
  *" acceptEdits "*) printf '<!doctype html><title>慢慢杯</title><h1>慢慢杯</h1>\\n' > index.html; printf 'body { margin: 0 }\\n' > style.css; rm -f draft.txt
    case "$input" in *复核首页标题*) printf '<!doctype html><title>慢慢杯小店</title><h1>慢慢杯 · 已核对</h1>\\n' > index.html ;; esac
    printf '<<<RESULT_JSON\\n{"summary": "做好了首页", "how_to_try": "打开 index.html", "parts": []}\\nRESULT_JSON>>>\\n' ;;
  *) ${marked('<<<OUTLINE_JSON', OUTLINE, 'OUTLINE_JSON>>>')} ;;
esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "codex-cli 9.9.9 (fake)"; exit 0; fi
input=$(cat); echo "codex $*" >> '${log}'
${panelFixture()}
case "$input" in
  *代码检查员*) printf '<<<REVIEW_JSON\\n{"verdict": "ok", "problems": [], "criteria": [{"index": 1, "result": "pass", "evidence": "首页标题是慢慢杯"}]}\\nREVIEW_JSON>>>\\n' ;;
  *) printf '<<<SUGGESTIONS_JSON\\n{"suggestions": []}\\nSUGGESTIONS_JSON>>>\\n' ;;
esac
exit 0
`, { mode: 0o755 });
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(__dirname, 'fake-gh.js')}' "$@"\n`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-gh-e2e-'));
  const home = path.join(work, 'home'); fs.mkdirSync(home);
  const bin = path.join(work, 'bin'); fs.mkdirSync(bin);
  const ghDir = path.join(work, 'github'); fs.mkdirSync(ghDir);
  const userData = path.join(work, 'user-data'); fs.mkdirSync(userData);
  const log = path.join(work, 'ai.log');
  fakes(bin, log);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  const env = { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh',
    LANG: 'C.UTF-8', FAKE_GH_DIR: ghDir, NPM_CONFIG_OFFLINE: 'true', SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1',
    XDG_DOCUMENTS_DIR: path.join(home, 'Documents'), DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' };
  // A project already on "GitHub": an old page and a file this request removes.
  const project = path.join(work, '慢慢杯小店');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'index.html'), '<!doctype html><title>旧首页</title>\n');
  fs.writeFileSync(path.join(project, 'draft.txt'), '草稿\n');
  const hub = new GitHub({ toolsDir: path.join(userData, 'tools'), store: path.join(userData, 'github.json'), env,
    resolve: async () => ({ file: path.join(bin, 'gh'), path: env.PATH }) });
  const { link } = await hub.publish(project, { name: 'slow-cup' });
  const bare = path.join(ghDir, 'repos', link.repo + '.git');
  const onGitHub = (ref, file) => execFileSync('git', ['--git-dir=' + bare, 'show', ref + ':' + file], { encoding: 'utf8' });
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', write: 'claude', review: 'codex', ui: null }, handsOff: 'easy' }));

  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const app = await _electron.launch({ executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', DESKTOP],
    cwd: DESKTOP, env });
  const consoleLines = [];
  try {
    await app.evaluate(({ dialog }) => {
      globalThis.__asked = [];
      dialog.showMessageBox = async (_window, options) => { globalThis.__asked.push(options.message + '\n' + (options.detail || '')); return { response: 0 }; };
    });
    const page = await app.firstWindow();
    page.on('console', m => consoleLines.push(m.text()));
    await page.setViewportSize({ width: 1180, height: 820 });
    const shot = async (name, locator = null) => {
      if (!shots) return;
      await page.waitForTimeout(500);
      await (locator || page).screenshot({ path: path.join(shots, name), animations: 'disabled' });
    };
    const darkShot = async (name, locator = null) => {
      if (!shots) return;
      await page.emulateMedia({ colorScheme: 'dark' });
      await shot(name, locator);
      await page.emulateMedia({ colorScheme: 'light' });
    };

    // 1. A request in a project on GitHub: planned, approved, built, checked, then a pull request by itself.
    await page.evaluate(p => window.superAgent.switchProject(p), project);
    const item = await page.evaluate(() => window.superAgent.submitRequest('把首页改成慢慢杯小店的样子，去掉草稿文件'));
    await page.evaluate(id => window.superAgent.runPlanner(id, 'draft', ''), item.id);
    await page.evaluate(id => window.superAgent.approveOutline(id), item.id);
    let state = null;
    for (let i = 0; i < 300; i++) {
      state = await page.evaluate(id => window.superAgent.workState(id), item.id);
      if (state && state.github && state.github.pr && state.github.pr.state === 'open' && state.applied) break;
      await page.waitForTimeout(200);
    }
    assert.ok(state && state.github && state.github.pr, 'a pull request opened by itself: ' + JSON.stringify(state && state.github));
    const pr = state.github.pr;
    assert.equal(pr.state, 'open');
    assert.equal(pr.number, 1);
    assert.deepEqual(pr.files.map(f => f.status + ' ' + f.path).sort(), ['A style.css', 'D draft.txt', 'M index.html']);
    assert.match(onGitHub(pr.branch, 'index.html'), /慢慢杯/);
    assert.match(onGitHub('main', 'index.html'), /旧首页/, 'the default branch waits for 合并');
    assert.match(fs.readFileSync(path.join(project, 'index.html'), 'utf8'), /旧首页/, 'and so does the project folder');
    const ghState = JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8'));
    assert.match(ghState.prs[0].body, /由 Super Agent 自动开的合并请求/);
    assert.match(ghState.prs[0].body, /店铺首页/);

    // the page: the request's status says so, with 「合并」
    // (the card dealt on the first page says what waits; playing it goes straight there)
    await page.reload();
    const waits = page.locator('#home .dk-face', { hasText: '改动在 GitHub 上等你合并' });
    await waits.locator('.dk-play', { hasText: '合并' }).waitFor();
    await waits.click({ position: { x: 40, y: 40 } });
    await page.locator('.dk-pick', { hasText: '先看改动' }).click();
    const status = page.locator('#work-status');
    await status.locator('.goal', { hasText: '已在 GitHub 上开好合并请求 #1' }).waitFor();
    await status.getByText(/审查意见 · 复核首页标题/).waitFor();
    const returnButton = status.getByRole('button', { name: /交回.*修改/ });
    await returnButton.click();
    let revised;
    for (let i = 0; i < 225; i++) {
      revised = await page.evaluate(id => window.superAgent.workState(id), item.id);
      if (revised?.applied && revised.github?.pr?.head !== pr.head &&
          revised.tweaks?.some(t => t.text.includes('复核首页标题') && t.applied)) break;
      await page.waitForTimeout(200);
    }
    assert.ok(revised?.tweaks?.some(t => t.text.includes('复核首页标题') && t.applied), 'the assigned module delivered the requested revision');
    assert.notEqual(revised.github.pr.head, pr.head, 'the same PR has the revised commit');
    assert.match(onGitHub(pr.branch, 'index.html'), /已核对/);
    assert.match(onGitHub('main', 'index.html'), /旧首页/);
    assert.equal((await page.evaluate(id => window.superAgent.githubFeedback(id), item.id)).items.length, 0);
    await shot('gh-1-pr-open.png');
    await darkShot('gh-1-pr-open-dark.png');
    await status.getByRole('button', { name: '合并' }).waitFor();
    // the same as a tap on 「合并」 in the capsule (card-actions.js): refused without a real tap, then done for that project
    const tap = () => page.evaluate(async request => { const c = (await window.superAgent.listProjects(true)).district.cards.find(c => c.request === request && c.kind === 'merge'); return window.superAgent.cardAct({ project: c.project, request, act: c.options[c.recommended].act }).catch(e => e.message); }, item.id);
    await page.waitForTimeout(3200);
    assert.match(await tap(), /直接点/);
    await page.keyboard.press('Shift');
    assert.deepEqual(await tap(), { how: 'done', words: '合并好了' });
    await status.locator('.goal', { hasText: '已合并进 GitHub 上的「main」' }).waitFor();
    const asked = await app.evaluate(() => globalThis.__asked);
    assert.ok(asked.some(a => a.startsWith('把这次的改动合并进 GitHub 上的「main」？') && a.includes('修改  index.html')), asked.join('\n---\n'));
    assert.match(onGitHub('main', 'index.html'), /慢慢杯/);
    assert.match(fs.readFileSync(path.join(project, 'index.html'), 'utf8'), /慢慢杯/, 'the folder followed');
    assert.ok(fs.existsSync(path.join(project, 'style.css')));
    assert.ok(!fs.existsSync(path.join(project, 'draft.txt')));
    assert.throws(() => execFileSync('git', ['--git-dir=' + bare, 'rev-parse', '--verify', 'refs/heads/' + pr.branch], { stdio: 'ignore' }), 'its branch is gone');
    await shot('gh-2-merged.png');
    await page.getByText('返回对话').click();
    await page.locator('#repo-strip .repo-pill', { hasText: 'mvp/slow-cup' }).waitFor();

    // 2. The first page's seed card: one question, ticked, with the suggested name.
    await page.evaluate(seed => localStorage.setItem('assistant.talk', JSON.stringify([
      { role: 'me', id: 'm1', text: '我想做个记账的小东西' },
      { role: 'ai', id: 'a1', text: '我把它理成一个雏形，你看看方向对不对：', idea: true, by: 'Claude', seed, links: [], choices: [] }])), SEED);
    await page.reload();
    if (!(await page.locator('#nav-home').isVisible())) await page.locator('#left-toggle').click();
    await page.locator('#nav-home').click();
    const card = page.locator('#assistant-thread .seed-card');
    await card.locator('.seed-repo-name').waitFor();
    assert.equal(await card.locator('.seed-repo-name').inputValue(), 'pocket-ledger');
    assert.equal(await card.locator('input[type="checkbox"]').isChecked(), true);
    await shot('gh-3-seed.png');
    await card.getByRole('button', { name: '建成项目' }).click();
    await page.locator('#project-hub .project-intake').waitFor();
    assert.equal((await page.evaluate(()=>window.superAgent.listRequests())).length,0);
    const founded = (await page.evaluate(() => window.superAgent.state())).project.folder;
    assert.match(execFileSync('git', ['--git-dir=' + path.join(ghDir, 'repos', 'pocket-ledger.git'), 'show', 'main:README.md'], { encoding: 'utf8' }), /记账小程序/);
    assert.ok(fs.existsSync(path.join(founded, '.git')));
    assert.ok(JSON.parse(fs.readFileSync(path.join(ghDir, 'state.json'), 'utf8')).calls.some(c => c.includes('name=pocket-ledger') && c.includes('private=true')));
    await page.locator('#repo-strip .repo-pill', { hasText: 'mvp/pocket-ledger' }).waitFor();
    await shot('gh-4-project.png');

    // 3. Taking over a repository already on GitHub.
    await page.locator('#nav-home').click();
    await page.locator('#assistant-clear').click();
    await page.locator('#repo-take').click();
    await page.locator('#repo-picker .repo-row', { hasText: 'mvp/slow-cup' }).waitFor();
    await shot('gh-5-take.png');
    await page.locator('#repo-picker .repo-row', { hasText: 'mvp/pocket-ledger' }).click();
    await page.locator('#repo-strip .repo-pill', { hasText: 'mvp/pocket-ledger' }).waitFor();
    const taken = (await page.evaluate(() => window.superAgent.state())).project.folder;
    assert.match(taken, /[\\/]Super Agent 项目[\\/]pocket-ledger$/);
    assert.ok(fs.existsSync(path.join(taken, 'README.md')));

    // 4. 「放到 GitHub 上」 is said to the project assistant (there is no button on the page for it any more): a project already
    // there gets told where it is.
    assert.equal(await page.getByText('放到 GitHub 上', { exact: true }).count(), 0);
    await page.locator('#input').fill('放到 GitHub 上');
    await page.locator('#send').click();
    await page.locator('.hub-msg-text', { hasText: '这个项目已经在 GitHub 上了：mvp/pocket-ledger' }).waitFor();
  } catch (error) {
    const page = app.windows()[0];
    if (shots && page) await page.screenshot({ path: path.join(shots, 'gh-failure.png') }).catch(() => {});
    console.error('console:', consoleLines.slice(-40).join('\n'));
    if (page) console.error('page text:', (await page.evaluate(() => document.body.innerText).catch(() => '')).slice(0, 3000));
    try { console.error('ai log:', fs.readFileSync(log, 'utf8').slice(-2000)); } catch { /* none */ }
    throw error;
  } finally {
    await app.close();
  }
  fs.rmSync(work, { recursive: true, force: true });
  console.log('github e2e: ok');
}

main().catch(error => { console.error(error); process.exit(1); });

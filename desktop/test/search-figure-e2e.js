'use strict';
// 「蜂群协作」 → 联网检索 (swarm-figures.js map) in the real app window (Linux: run under xvfb-run): the figure follows the survey while it is
// open. A branch that comes back or fails, the step after the search, all of it shows without a click, on the same drawn elements (so the
// change can be seen moving). Fake `claude` and `codex` stand in for the vendors' CLIs; nothing leaves the computer.
//
//   xvfb-run -a node test/search-figure-e2e.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { _electron } = require('playwright');

const DESKTOP = path.resolve(__dirname, '..');
const sq = s => "'" + s.replace(/'/g, "'\\''") + "'";
const say = (mark, value) => `printf '%s\\n' ${sq('<<<' + mark)} ${sq(JSON.stringify(value))} ${sq(mark + '>>>')}`;
const ANGLES = [{ title: '地面有多滑怎么估', queries: ['ground friction estimation quadruped', 'slip detection legged robot'] },
  { title: '刹车奖励怎么设', queries: ['quadruped braking reward design'] }, { title: '有没有相反的结果', queries: ['legged braking failure wet surface'] }];
const PLAN = { action: 'search', reason: '先看已有做法，再找反例', kind: 'academic', since: 2023, limit: 6, snowball: false, queries: ['legged robot braking'], counterQueries: [],
  webQueries: [], angles: ANGLES, platformQueries: {}, indexes: ['openalex', 'dblp'], platforms: ['github_repos'] };
const FIELD = { landscape: '平地刹车已经做到 0.6 米左右 [1][2]，湿滑地面几乎没人系统测过。', done: ['平地上 0.6 米已经有人做到 [1]'], gaps: ['湿滑地面没有公开的测法'],
  verdict: 'pivot', reason: '平地刹车别人已经很接近目标，原样再做意义不大。', suggestion: '改做湿滑地面上的刹车' };

function fakeCli(bin, name, hang) {
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh
if [ "$1" = "--version" ]; then echo "9.9.9 (${name === 'claude' ? 'Claude Code' : 'codex-cli'}, fake)"; exit 0; fi
input=$(cat)
case "$input" in
  *SURVEY_PLAN_JSON*) sleep 1.5; ${say('SURVEY_PLAN_JSON', PLAN)} ;;
  *"<<<SOURCES"*) case "$input" in
      *${sq('你只负责一个角度：' + ANGLES[2].title)}*) while [ -e '${hang}' ]; do sleep 0.2; done ;;
      *${sq('你只负责一个角度：' + ANGLES[1].title)}*) sleep 6; echo 'no search today' >&2; exit 1 ;; *) sleep 4 ;; esac
    ${say('SOURCES', [{ title: 'Slip aware braking', url: 'https://arxiv.org/abs/2501.01234', year: 2025, kind: 'paper', summary: 'braking' }])} ;;
  *PAPERS_JSON*) sleep 4; ${say('PAPERS_JSON', [1, 2, 3].map(n => ({ n, method: 'simulated braking', data: '2000 trials', result: 'stopping distance was 0.6 m', limits: 'level ground only' })))} ;;
  *FIELD_JSON*) sleep 3; ${say('FIELD_JSON', FIELD)} ;;
  *CRITIQUE_JSON*) ${say('CRITIQUE_JSON', { agree: true, note: '引用和结论对得上。' })} ;;
  *COORD_JSON*) ${say('COORD_JSON', { action: 'answer', reply: '好的，我记下了。' })} ;;
  *) echo '好的' ;;
esac
`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-search-figure-'));
  const [home, bin, userData, project] = ['home', 'bin', 'user-data', '湿地刹车'].map(n => { const d = path.join(work, n); fs.mkdirSync(d); return d; });
  const hang = path.join(work, 'hang');
  fs.writeFileSync(hang, '');
  for (const name of ['claude', 'codex']) fakeCli(bin, name, hang);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fs.writeFileSync(path.join(project, 'README.md'), '刹车\n');
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'], scholarSearch: false, surveyEngine: 'papers-only',
    connected: { claude: true, codex: true }, roles: { plan: 'claude', write: 'claude', review: 'codex', ui: null }, pinnedRoles: [], handsOff: 'easy' }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null, dark = Boolean(process.env.SUPER_AGENT_E2E_DARK);
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const app = await _electron.launch({ executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', ...(shots ? ['--force-device-scale-factor=2'] : []), DESKTOP], cwd: work,
    env: { PATH: [bin, path.dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8',
      NPM_CONFIG_OFFLINE: 'true', SUPER_AGENT_USER_DATA: userData, DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' } });
  let page;
  try {
    await app.evaluate(({ net }) => {
      const words = 'At 1 m/s simulated braking over 2000 trials on level ground gave stopping distance was 0.6 m'.split(' ');
      const answer = async url => {
        const u = String(url);
        if (u.startsWith('https://api.openalex.org/')) return new Response(JSON.stringify({ results: Array.from({ length: 6 }, (_, i) => ({
          display_name: ['Learning to brake for legged robots', 'Braking on slippery terrain', 'Reward design for quadruped stopping'][i % 3] + ' ' + (i + 1), publication_year: 2025, cited_by_count: 40 - i,
          doi: 'https://doi.org/10.5555/brake.' + i, abstract_inverted_index: Object.fromEntries(words.map((w, k) => [w + (words.indexOf(w) === k ? '' : k), [k]])),
          authorships: [{ author: { display_name: 'R ' + i } }], primary_location: { source: { display_name: 'CoRL' } } })) }), { status: 200 });
        if (/dblp\.org/.test(u)) return new Response('down', { status: 503 });
        return new Response('{}', { status: 200 });
      };
      net.fetch = answer; globalThis.fetch = answer;
    });
    page = await app.firstWindow();
    // a big project: reading the floors takes longer than the pause between two changes
    await app.evaluate(({ ipcMain }) => {
      const list = ipcMain._invokeHandlers.get('floors:list');
      ipcMain._invokeHandlers.set('floors:list', async (event, ...args) => { const got = await list(event, ...args); if (args[0] === true) await new Promise(done => setTimeout(done, 1200)); return got; });
    });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    if (dark) await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1360, height: 960 });
    const shot = async (name, wait = 500) => { if (shots) { await page.waitForTimeout(wait); await page.screenshot({ path: path.join(shots, name + (dark ? '-深色' : '-浅色') + '.png') }); } };
    await page.locator('#projects-list').getByText('湿地刹车', { exact: true }).click();
    await page.waitForSelector('#input');
    await page.evaluate(() => window.superAgent.sendCoordinator('/research 四足机器人在湿滑地面怎么刹得更短'));

    // the board is open on the figure before the branches come back, and nothing is clicked from here on
    await (async () => { for (let i = 0; i < 130; i++) { if (await page.evaluate(async () => (await window.superAgent.listFloors()).floors.some(f => f.rooms.some(r => r.run?.lanes.length >= 3)))) return; await page.waitForTimeout(300); } throw Error('the lanes never came'); })();
    await page.locator('#board-fab').click();
    await page.locator('.ap-tabs button[data-view=replay]').click();
    await page.locator('.sw-tabs').getByRole('button', { name: '任务关系' }).click();
    const at = state => page.locator('.sw-node[role=button][data-state=' + state + ']');
    await page.waitForFunction(() => document.querySelectorAll('.sw-node[role=button][data-state=working]').length === 3, null, { timeout: 8000 });
    await page.locator('.sw-chart:not(.is-leaving *)').evaluate(n => {
      n._same = true;
      window._seen = [];
      const look = () => {
        const last = document.querySelector('.sw-chart .sw-node:last-of-type'), meet = [...document.querySelectorAll('.sw-node:not([role=button])')].at(-1);
        const now = [...document.querySelectorAll('.sw-node[role=button]')].map(x => x.dataset.state).join() + ' | ' + [...(meet || last).querySelectorAll('text')].map(x => x.textContent).join(' ');
        if (window._seen.at(-1) !== now) window._seen.push(now);
      };
      look();
      setInterval(look, 60);
    });
    assert.equal(await page.locator('.sw-wire.is-live').count(), 3, 'a light travels to each branch at work');
    await shot('1-三路在搜');
    await at('returned').first().waitFor({ timeout: 15000 });
    await at('failed').first().waitFor({ timeout: 15000 });
    await shot('2-交回和失败', 900);
    fs.rmSync(hang, { force: true });                                   // the last branch may answer now
    await page.waitForFunction(() => !document.querySelector('.sw-node[role=button][data-state=working]'), null, { timeout: 20000 });
    await page.waitForFunction(() => window._seen.some(x => /读原文/.test(x)), null, { timeout: 30000 });
    await shot('3-读原文', 300);
    await page.waitForFunction(() => window._seen.some(x => /综合判断/.test(x)), null, { timeout: 60000 });
    await page.waitForFunction(() => /等你处理|已汇总/.test(window._seen.at(-1)), null, { timeout: 60000 });
    await shot('4-判断完', 900);
    assert.equal(await page.locator('.sw-chart:not(.is-leaving *)').evaluate(n => n._same), true, 'the figure was never drawn again on the way');
    console.log((await page.evaluate(() => window._seen)).join('\n'));
    assert.deepEqual(errors, []);
    console.log('search figure e2e: ok');
  } catch (error) {
    if (page) { await page.screenshot({ path: path.join(shots || os.tmpdir(), 'search-figure-failed.png') }).catch(() => {}); console.error(await page.evaluate(async () => JSON.stringify((await window.superAgent.listFloors()).floors.map(f => [f.name, f.steps?.steps?.map(s => s.name), f.rooms?.map(r => [r.words, r.run])]))).catch(() => '')); }
    throw error;
  } finally {
    fs.rmSync(hang, { force: true });
    await app.close().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exit(1); });

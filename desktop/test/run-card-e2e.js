'use strict';
// 并行过程卡 (run-card.js, run-lanes.js) in the real app window (Linux: run under xvfb-run). A survey splits into angles; the chat room
// shows no card of its own accord (2026-12-25): the AI that answers you puts it in its answer when it thinks it helps: a lane per angle, steps coming in, 「先放下」 one lane, the answer with its reasons; after the next thing you say
// it folds to a line; 「停下」 on the card really stops the work and 「接着做」 takes it up again. Fake `claude` and `codex` stand in for the
// vendors' CLIs and the paper libraries answer from here; nothing leaves the computer.
// Screenshots go to $SUPER_AGENT_E2E_SHOTS if set; SUPER_AGENT_E2E_DARK=1 takes them dark.
//
//   xvfb-run -a node test/run-card-e2e.js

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
      *${sq('你只负责一个角度：' + ANGLES[1].title)}*) sleep 5 ;; *) sleep 3 ;; esac
    ${say('SOURCES', [{ title: 'Slip aware braking', url: 'https://arxiv.org/abs/2501.01234', year: 2025, kind: 'paper', summary: 'braking' }])} ;;
  *PAPERS_JSON*) sleep 4; ${say('PAPERS_JSON', [1, 2, 3].map(n => ({ n, method: 'simulated braking', data: '2000 trials', result: 'stopping distance was 0.6 m', limits: 'level ground only' })))} ;;
  *FIELD_JSON*) sleep 3; ${say('FIELD_JSON', FIELD)} ;;
  *CRITIQUE_JSON*) ${say('CRITIQUE_JSON', { agree: true, note: '引用和结论对得上。' })} ;;
  *COORD_JSON*) case "$input" in
      *'<<<用户输入
'*进度怎么样*) tag=$(printf '%s' "$input" | grep -o 'floor=[^] <]* request=[^] <]*' | tail -1)
        printf '%s\\n' '<<<REPLY' '正在查资料。' ":::steps 调研进展 $tag" ':::' 'REPLY>>>' '<<<COORD_JSON' '{"action":"answer"}' 'COORD_JSON>>>' ;;
      *) ${say('COORD_JSON', { action: 'answer', reply: '好的，我记下了。' })} ;; esac ;;
  *) echo '好的' ;;
esac
`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-run-card-'));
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
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    if (dark) await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1180, height: 900 });
    const shot = async (name, wait = 500) => { if (shots) { await page.waitForTimeout(wait); await page.screenshot({ path: path.join(shots, name + (dark ? '-深色' : '-浅色') + '.png') }); } };
    await page.locator('#projects-list').getByText('湿地刹车', { exact: true }).click();
    await page.waitForSelector('#input');
    await page.evaluate(() => window.superAgent.sendCoordinator('/research 四足机器人在湿滑地面怎么刹得更短'));
    const card = page.locator('.rn-card'), lane = title => card.locator('.rn-lane', { has: page.locator('.rn-title[aria-label="' + title + '"]') });

    // 0. at work, and nobody asked: no card. Asked how it goes, the AI puts it in its answer
    const running = async n => { for (let i = 0; i < 130; i++) { if (await page.evaluate(async k => (await window.superAgent.listFloors()).floors.some(f => f.rooms.some(r => r.running && r.run?.lanes.length >= k)), n)) return; await page.waitForTimeout(300); } throw Error('the lanes never came'); };
    await running(2); await page.waitForTimeout(800);
    assert.equal(await card.count(), 0, 'no card of its own accord while it runs');
    await page.fill('#input', '进度怎么样了'); await page.locator('#input').press('Enter');

    // 1. one card, a lane per angle and one for the libraries
    await card.waitFor({ timeout: 40000 });
    await lane(ANGLES[2].title).waitFor({ timeout: 40000 });
    for (const a of ANGLES) await lane(a.title).waitFor();
    await page.locator('.rn-step', { hasText: 'OpenAlex 找到' }).waitFor();
    const mine = await card.evaluate(n => { n._same = true; return true; });
    assert.ok(mine);
    assert.equal(await page.locator('.an-b-steps .rn-card').count(), 1, 'it is in the answer');
    assert.ok(await page.locator('#chat-scroll').evaluate(n => n.scrollHeight - n.scrollTop - n.clientHeight) < 140, 'the room follows the growing card');
    await shot('1-分路');

    // the clocks jump from second to second without fading; a number that is not a clock still plays its change
    const clocks = await page.evaluate(async () => {
      const root = document.querySelector('.rn-card'), seen = { ticks: 0, faded: [] };
      const isClock = n => n.matches?.('.rn-num:first-of-type b, .rn-head time');
      const watch = new MutationObserver(records => { for (const r of records) {
        if (r.type === 'childList' && isClock(r.target)) seen.ticks++;
        if (r.type === 'attributes' && isClock(r.target) && r.target.classList.contains('changed')) seen.faded.push(r.target.textContent);
      } });
      watch.observe(root, { subtree: true, childList: true, attributes: true, attributeFilter: ['class'] });
      await new Promise(done => setTimeout(done, 3200));
      watch.disconnect();
      const other = root.querySelectorAll('.rn-num b')[1], was = other.textContent;
      other.textContent = '987'; await new Promise(done => setTimeout(done));
      const plays = other.classList.contains('changed'); other.textContent = was;
      return { ...seen, plays };
    });
    assert.ok(clocks.ticks >= 3, 'the clocks run: ' + clocks.ticks);
    assert.deepEqual(clocks.faded, [], 'a tick does not fade');
    assert.equal(clocks.plays, true, 'other numbers keep their transition');

    // 1b. (2026-12-24) you ask something while it runs: the question and the answer come below it, in sight, also through redraws
    await page.fill('#input', '今天做得怎么样，有什么要注意的吗');
    await page.locator('#input').press('Enter');
    const reply = page.locator('.hub-stream .hub-msg.coordinator:not(.drafting)', { hasText: '好的，我记下了。' }).last();
    await reply.waitFor({ timeout: 20000 });
    await shot('1b-问一句', 1200);
    await page.waitForTimeout(1500);
    const order = () => page.locator('.hub-stream').evaluate(n => [...n.children].map(c => (c.classList.contains('user') ? 'me' : c.classList.contains('coordinator') ? 'reply' : '')).filter(Boolean));
    assert.deepEqual((await order()).filter((x, i, a) => x !== a[i - 1]), ['me', 'reply', 'me', 'reply', 'me', 'reply']);
    const inSight = () => reply.evaluate(n => { const r = n.getBoundingClientRect(), v = document.querySelector('#chat-scroll').getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom; });
    assert.equal(await inSight(), true, 'the answer can be read without scrolling');
    // 2. 「先放下」 the lane that does not come back: the others finish, the survey goes on
    await lane(ANGLES[2].title).locator('.rn-headrow').hover();
    await shot('2-先放下', 300);
    await lane(ANGLES[2].title).getByRole('button', { name: '先放下' }).click();
    await page.locator('.rn-lane.is-dropped .rn-end', { hasText: '先放下了' }).waitFor({ timeout: 15000 });
    await lane('读论文').waitFor({ timeout: 30000 });
    await shot('3-读论文', 1500);
    await page.locator('.rn-card[data-state=write]').waitFor({ timeout: 60000 });
    await shot('4-写结论', 1500);

    // 3. the answer with its reasons; the element was never replaced on the way (that would start its animations again)
    await page.locator('.rn-card[data-state=done]').waitFor({ timeout: 60000 });
    await page.locator('.rn-why', { hasText: '湿滑地面没有公开的测法' }).waitFor();
    assert.equal(await card.evaluate(n => n._same), true, 'redraws keep the same card');
    assert.equal(await card.count(), 1, 'over: it ends in the answer that showed it, no second one comes up');
    await shot('5-做好了', 2500);
    await page.locator('.rn-why:not(:disabled)').first().click();
    assert.equal(await lane('读论文').getAttribute('class').then(c => /is-open/.test(c)), true, 'a cited reason opens the lane it came from');

    // 4. what you say next folds it to one line; a click opens it, and it stays open
    await page.evaluate(() => window.superAgent.sendCoordinator('知道了'));
    await page.locator('.rn-card.is-folded').waitFor({ timeout: 20000 });
    assert.match(await page.locator('.rn-one-text').textContent(), /^调研 · \d 路 · .*秒$/);
    await shot('6-折起', 900);
    await page.locator('.rn-one').click();
    await page.locator('.rn-card:not(.is-folded)').waitFor();

    // 5. another one, stopped from its card: it says so, keeps what was done, and goes on when told to
    await page.evaluate(() => window.superAgent.sendCoordinator('/research 履带车在湿滑地面怎么刹得更短'));
    await running(2);
    await page.fill('#input', '现在进度怎么样'); await page.locator('#input').press('Enter');
    const second = card.last(), stopped = second.and(page.locator('[data-state=stopped]'));
    await page.waitForFunction(() => document.querySelectorAll('.rn-card').length === 2, null, { timeout: 30000 });
    await second.locator('.rn-lane').nth(1).waitFor({ timeout: 40000 });
    await second.getByRole('button', { name: '停下' }).click();
    await stopped.waitFor({ timeout: 20000 });
    assert.equal(await stopped.locator('.rn-lane.is-busy').count(), 0);
    await shot('7-已停下', 1500);
    await stopped.getByRole('button', { name: '接着做' }).click();
    await second.and(page.locator(':is([data-state=run], [data-state=plan])')).waitFor({ timeout: 30000 });
    assert.deepEqual(errors, []);
    console.log('run card e2e ok');
  } catch (error) {
    if (page) { await page.screenshot({ path: path.join(shots || os.tmpdir(), 'run-card-failed.png') }).catch(() => {}); console.error(await page.evaluate(async () => JSON.stringify((await window.superAgent.listFloors()).floors.map(f => [f.name, f.steps?.steps?.map(s => s.name), f.rooms?.map(r => [r.words, r.run])]))).catch(() => '')); }
    throw error;
  } finally {
    fs.rmSync(hang, { force: true });
    await app.close().catch(() => {});
    fs.rmSync(work, { recursive: true, force: true });
  }
}
main().catch(error => { console.error(error); process.exit(1); });

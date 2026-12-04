'use strict';
const { checkedOptions } = require('./survey-fixture');
// End-to-end, in the real app window (Linux: xvfb-run): the 调研层 reads the newest papers before comparing options (2026-11-30).
// Gemini Deep Research is used up for the day (the fake browser AI says so), the paper libraries answer from a fake fetch, the
// research lead says 「换个角度」, the floor waits; 「按新角度继续」 in 待你处理 sends it on to compare options around the new angle.
// Based on floor-steps-e2e.js (a research topic's three floors). With a floor picked, its conversation shows
// the floor's step checklist (done ticked and struck through, the step being done turning, the rest dashed) and what is typed goes
// to that floor's own AI, whose answer stays in the floor's conversation (never in the project 总管's). Fake `claude` and `codex`
// programs stand in for the vendors' CLIs; nothing leaves the computer. Screenshots go to $SUPER_AGENT_E2E_SHOTS if set;
// SUPER_AGENT_E2E_DARK=1 takes them dark; SUPER_AGENT_E2E_BEFORE=1 only takes the project page (for a before/after comparison).
//
//   xvfb-run -a node test/deep-research-e2e.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { panelFixture } = require('./panel-fixture');
const DESKTOP = path.resolve(__dirname, '..');
const sq = s => "'" + s.replace(/'/g, "'\\''") + "'";
const say = (marks, value) => `printf '%s\\n' ${sq(marks[0])} ${sq(JSON.stringify(value))} ${sq(marks[1])}`;
const ROADMAP = { goal: '让 tita 在 1 米/秒下刹车距离不超过 0.5 米', notes: '奖励在 rewards.py 里。',
  thresholds: [{ key: 'brake_distance', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }],
  train: 'sleep 1; echo done', eval: 'echo {}' };
const SURVEY = { chosen: '控制初速度', options: [{ title: '控制初速度', tradeoff: '便于复现实验' }, { title: '提高力矩', tradeoff: '设备限制' }],
  reason: '已有测量可复核', sources: ['制动周报'] };
const FIELD = { landscape: '平地上 1 米/秒刹车已经能做到 0.6 米左右 [1][2]，主流是强化学习加刹车奖励 [3]；湿滑和坡面几乎没人系统测过。',
  done: ['平地刹车距离 0.6 米 [1]', '刹车奖励设计 [3]'], gaps: ['湿滑地面的刹车 [2]', '坡面刹车没有公开数据'], verdict: 'pivot',
  reason: '平地刹车别人已经做到很接近目标了，原样再做意义不大。', suggestion: '改做湿滑地面和坡面上的刹车，0.5 米仍是目标' };
const COORD = ['<<<COORD_JSON', 'COORD_JSON>>>'];

function fakeCli(bin, name, log, slow) {
  const answers = `
    *"层内对话"*|*"这一层拍板的 AI"*) echo "floor-talk $*" >> '${log}'; ${say(COORD, { action: 'answer', reply: '调研已经交了：推荐先控制初速度。研究层的实验路线图拟好了，等你确认后就开跑。' })} ;;
    *COORD_JSON*) echo "coordinator $*" >> '${log}'; ${say(COORD, { action: 'answer', reply: '项目总管：一切正常。' })} ;;
    *OFFICE_ORDER_JSON*) echo '{"steps":[{"action":"按已批准的路线图完成本次任务并核对记录","result":"本轮评估或本章节"}],"files":["rewards.py"]}' ;;
    *"只做科研方向设计"*) echo '{"directions":[{"direction":"刹车","goal":"研究刹车控制","shared":[]}]}' ;;
    *"Deep Research（深度研究）"*) echo '【汇报】没开始：这个账号今天的 Deep Research 次数用完了【/汇报】' ;;
    *"写 5 个互补的英文学术与工程检索词组"*) echo '好的，我会查最新论文。' ;;
    *QUERIES_JSON*) ${say(['<<<QUERIES_JSON', 'QUERIES_JSON>>>'], ['legged robot braking distance'])} ;;
    *PAPERS_JSON*) ${say(['<<<PAPERS_JSON', 'PAPERS_JSON>>>'], [1, 2, 3].map(n => ({ n, method: 'simulated braking', data: '2000 trials', result: 'stopping distance was 0.6 m', limits: 'level ground only' })))} ;;
    *FIELD_JSON*) ${say(['<<<FIELD_JSON', 'FIELD_JSON>>>'], FIELD)} ;;
    *CRITIQUE_JSON*) ${say(['<<<CRITIQUE_JSON', 'CRITIQUE_JSON>>>'], { agree: true, note: '引用和结论对得上，[3] 确实只做了平地。' })} ;;
    *DOCUMENT_JSON*) case "$input" in
        *独立检查*|*核对引用*) while [ -e '${slow}' ]; do sleep 0.3; done; ${say(['<<<DOCUMENT_JSON', 'DOCUMENT_JSON>>>'], { pass: true, note: '已核对制动周报中的实测数据。', checks:checkedOptions(['控制初速度','提高力矩'],'固定初速度可以比较制动效果。提高力矩受设备限制',['固定初速度','提高力矩']) })} ;;
        *) ${say(['<<<DOCUMENT_JSON', 'DOCUMENT_JSON>>>'], SURVEY)} ;; esac ;;
    *ROADMAP_JSON*) ${say(['<<<ROADMAP_JSON', 'ROADMAP_JSON>>>'], ROADMAP)} ;;
    *) echo "好的" ;;`;
  const body = name === 'claude'
    ? `case " $* " in *" -p "*) input=$(cat); ${panelFixture(true)}
 case "$input" in ${answers} esac; exit 0 ;; esac`
    : `if [ "$1" = "exec" ]; then input=$(cat); ${panelFixture(true)}
 case "$input" in ${answers} esac; exit 0; fi`;
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "9.9.9 (fake)"; exit 0; fi\n${body}\necho "登录成功"\n`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-deep-'));
  const home = path.join(work, 'home'); fs.mkdirSync(home);
  const bin = path.join(work, 'bin'); fs.mkdirSync(bin);
  const project = path.join(work, 'tita-论文'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'rewards.py'), 'BRAKE = 1.0\n');
  fs.writeFileSync(path.join(project, '制动周报.md'), '固定初速度可以比较制动效果。提高力矩受设备限制。\n');
  const userData = path.join(work, 'user-data'); fs.mkdirSync(userData);
  const log = path.join(work, 'ai.log'), slow = path.join(work, 'slow');
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fakeCli(bin, 'claude', log, slow);
  fakeCli(bin, 'codex', log, slow);
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'], scholarSearch: false,
    connected: { claude: true, codex: true }, roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' }, runner: { provider: 'claude', model: 'sonnet' } } }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  const dark = Boolean(process.env.SUPER_AGENT_E2E_DARK), suffix = dark ? '-深色' : '-浅色';
  if (shots) fs.mkdirSync(shots, { recursive: true });

  const { _electron } = require('playwright');
  const app = await _electron.launch({
    executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', NPM_CONFIG_OFFLINE: 'true',
      SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_RESEARCH_POLL_MS: '200',
      DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' },
  });
  const errors = [];
  try {
    // Nothing leaves the computer: the app's own network (Electron net.fetch, which the survey uses since the system-proxy
    // wiring) answers from here. OpenAlex finds twelve recent papers with abstracts; every other paper library is down; the
    // rest of the app's requests answer {}. globalThis.fetch gets the same answers in case anything still uses it.
    await app.evaluate(({ net }) => {
      const libraries = /^https:\/\/([a-z.]+\.)?(openalex\.org|crossref\.org|arxiv\.org|semanticscholar\.org|dblp\.org|doaj\.org|europepmc\.org|ebi\.ac\.uk|ncbi\.nlm\.nih\.gov|core\.ac\.uk|zenodo\.org|springernature\.com|ieee\.org|openreview\.net|archives-ouvertes\.fr|doi\.org)\//;
      const answer = async url => {
        if (String(url).startsWith('https://api.openalex.org/')) return new Response(JSON.stringify({ results: Array.from({ length: 12 }, (_, i) => ({
          display_name: ['Learning to brake for legged robots', 'Braking on slippery terrain', 'Reward design for quadruped stopping'][i % 3] + ' ' + (i + 1),
          publication_year: 2024 + (i % 3), cited_by_count: 40 - i, doi: 'https://doi.org/10.5555/brake.' + i,
          abstract_inverted_index: Object.fromEntries('At 1 m/s simulated braking over 2000 trials on level ground only produced this result: stopping distance was 0.6 m'.split(' ').reduce((index, w, k) => index.set(w, [...(index.get(w) || []), k]), new Map())),
          authorships: [{ author: { display_name: 'Researcher ' + i } }], primary_location: { source: { display_name: 'CoRL' } } })) }), { status: 200 });
        if (libraries.test(String(url))) return new Response('down', { status: 503 });
        return new Response('{}', { status: 200 });
      };
      net.fetch = answer;
      globalThis.fetch = answer;
    });
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    if (dark) await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1120, height: 860 });
    const shot = async name => { if (!shots) return; await page.waitForTimeout(700); await page.screenshot({ path: path.join(shots, name + suffix + '.png') }); };
    await page.getByText('有什么新想法？').waitFor();
    const item = page.locator('#projects-list').getByText('tita-论文', { exact: true });
    await item.waitFor({ state: 'attached' });
    if (!(await item.isVisible())) await page.locator('#left-toggle').click();
    await item.click();
    // (2026-12-02) 研究课题 is said to the project assistant; it opens the three-floor form, filled in
    await page.locator('#input').fill('研究课题：让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文');
    await page.locator('#send').click();
    await page.locator('.fl-add input').first().waitFor();
    await page.getByRole('button', { name: '查看三层安排' }).click();
    await page.getByRole('button', { name: '确认并从调研开始' }).click();
    await page.locator('.fl-floor.t-writing').waitFor();
    const steps = page.locator('.fsteps');

    // 1. The survey floor waits: Deep Research could not start, 12 papers read, 「换个角度」 waiting for you.
    await steps.locator('.fs-step.wait', { hasText: '建议换个角度，等你决定' }).waitFor({ timeout: 90000 });
    const names = await steps.locator('.fs-step').evaluateAll(ns => ns.map(n => n.dataset.state + ' ' + n.innerText.trim()));
    assert.match(names[0], /^done 深度研究 · 没做成，直接比较方案/);
    assert.match(names[1], /^done 读最新论文 · 读了 12 篇/);
    assert.match(names[2], /^wait 判断值不值得做 · 建议换个角度，等你决定/);
    assert.match(names[3], /^todo 比较方案/);
    await shot('1-调研层等你决定');

    // 2. 待你处理: the decision with the reason and the new angle; 「按新角度继续」.
    await page.locator('#attention-button').click();
    const entry = page.locator('#attention-list li', { hasText: '建议换个角度再做' });
    await entry.waitFor();
    assert.match(await entry.innerText(), /改做湿滑地面和坡面上的刹车/);
    await shot('2-待你处理');
    await entry.getByRole('button', { name: '按新角度继续' }).click();

    // 3. On it goes: the comparison is drafted around the new angle and reviewed.
    await page.locator('#attention-button').click().catch(() => {});
    await steps.locator('.fs-step', { hasText: '判断值不值得做 · 你决定继续' }).waitFor({ timeout: 60000 });
    await steps.locator('.fs-step.done[aria-label^="比较方案"]').waitFor({ timeout: 60000 });
    await shot('3-按新角度继续');
    const vault = fs.readdirSync(path.join(userData), { recursive: true }).find(f => String(f).endsWith('-领域现状.md'));
    assert.ok(vault, 'the field note is kept beside the floor');
    assert.match(fs.readFileSync(path.join(userData, vault), 'utf8'), /\*\*结论：换个角度再做\*\*[\s\S]*\| 1 \| (Learning to brake|Braking on|Reward design)/);
    assert.deepEqual(errors, []);
    console.log('deep research e2e: ok');
  } catch (error) {
    try { console.error(JSON.stringify((await (await app.firstWindow()).evaluate(() => window.superAgent.listFloors())).floors.map(f => [f.name, f.steps]))); } catch {}
    if (shots) { const p = await app.firstWindow(); await p.screenshot({ path: path.join(shots, 'fail' + suffix + '.png') }).catch(() => {}); }
    throw error;
  } finally {
    await app.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });

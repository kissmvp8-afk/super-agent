'use strict';
const { checkedOptions } = require('./survey-fixture');
// End-to-end, in the real app window (Linux: xvfb-run): a research topic's three floors. With a floor picked, its conversation shows
// the floor's step checklist (done ticked and struck through, the step being done turning, the rest dashed) and what is typed goes
// to that floor's own AI, whose answer stays in the floor's conversation (never in the project 总管's). Fake `claude` and `codex`
// programs stand in for the vendors' CLIs; nothing leaves the computer. Screenshots go to $SUPER_AGENT_E2E_SHOTS if set;
// SUPER_AGENT_E2E_DARK=1 takes them dark; SUPER_AGENT_E2E_BEFORE=1 only takes the project page (for a before/after comparison).
//
//   xvfb-run -a node test/floor-steps-e2e.js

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
const COORD = ['<<<COORD_JSON', 'COORD_JSON>>>'];
// An answer the way the real programs give it: the words with their blocks first (roles/answers.md), then the JSON.
const answer = words => '<<<REPLY\n' + words + '\nREPLY>>>\n' + COORD[0] + '\n{"action":"answer"}\n' + COORD[1];
// 总管: Claude's own events, a piece at a time; there are more to come while the file `slow` + '-words' is there
const FORK = answer('前馈**最接近**目标。\n:::curve 刹车距离 unit=米 goal=0.5\n速度前馈 | 0.82 0.61 0.54\n:::\n:::fork 接下来怎么走\n收紧限幅再跑一轮 | 20 分钟 | 补上差的一点 | 推荐：花费最小\n就到这里 | 现在 | 拿现在的结果去写\n:::');
const streamed = (text, wait) => {
  const at = text.indexOf('就到这里'), event = s => 'printf \'%s\\n\' ' + sq(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text: s } } }));
  return `${event(text.slice(0, at))}; while [ -e '${wait}' ]; do sleep 0.2; done; ${event(text.slice(at))}; printf '%s\\n' ${sq(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: text }))}`;
};
// a floor: whole at once; the first sketches try to get out, the last never ends
const SKETCH = answer('看图：\n:::sketch 出不去 h=120\n<p id="o">画面</p>\n<script>\nlet out = [];\ntry { out.push(parent.document.title); } catch { out.push("碰不到软件"); }\ntry { out.push(typeof parent.superAgent); } catch { out.push("没有接口"); }\nfetch("https://example.com").then(() => out.push("能上网"), () => out.push("上不了网")).then(() => { document.getElementById("o").textContent = out.join("，"); });\n</script>\n:::\n:::sketch 换地方 h=80\n<p>还在</p>\n<script>\nlocation.href = "https://example.com/";\n</script>\n:::\n:::sketch 停不下来 h=80\n<p>转</p>\n<script>\nfor (;;) {}\n</script>\n:::\n说完了。');

function fakeCli(bin, name, log, slow) {
  const answers = `
    *"为什么前馈更短"*) printf '%s\\n' ${sq(SKETCH)} ;;
    *"我选「收紧限幅再跑一轮」"*COORD_JSON*) ${say(COORD, { action: 'answer', reply: '好，就走这条。' })} ;;
    *"三条线怎么样"*COORD_JSON*) ${streamed(FORK, slow + '-words')} ;;
    *"层内对话"*|*"这一层拍板的 AI"*) echo "floor-talk $*" >> '${log}'; ${say(COORD, { action: 'answer', reply: '调研已经交了：推荐先控制初速度。研究层的实验路线图拟好了，等你确认后就开跑。' })} ;;
    *COORD_JSON*) echo "coordinator $*" >> '${log}'; ${say(COORD, { action: 'answer', reply: '项目总管：一切正常。' })} ;;
    *OFFICE_ORDER_JSON*) echo '{"steps":[{"action":"按已批准的路线图完成本次任务并核对记录","result":"本轮评估或本章节"}],"files":["rewards.py"]}' ;;
    *"只做科研方向设计"*) echo '{"directions":[{"direction":"刹车","goal":"研究刹车控制","shared":[]}]}' ;;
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
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-steps-'));
  const home = path.join(work, 'home'); fs.mkdirSync(home);
  const bin = path.join(work, 'bin'); fs.mkdirSync(bin);
  const project = path.join(work, 'tita-论文'); fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'rewards.py'), 'BRAKE = 1.0\n');
  fs.writeFileSync(path.join(project, '制动周报.md'), '固定初速度可以比较制动效果。提高力矩受设备限制。\n');
  const userData = path.join(work, 'user-data'); fs.mkdirSync(userData);
  const log = path.join(work, 'ai.log'), slow = path.join(work, 'slow');
  fs.writeFileSync(slow, '');   // the survey's review waits until this file is gone: a step being done, for the picture
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  fakeCli(bin, 'claude', log, slow);
  fakeCli(bin, 'codex', log, slow);
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project, projects: [project], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' }, runner: { provider: 'claude', model: 'sonnet' } } }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
  const dark = Boolean(process.env.SUPER_AGENT_E2E_DARK), suffix = dark ? '-深色' : '-浅色';
  if (shots) fs.mkdirSync(shots, { recursive: true });

  const { _electron } = require('playwright');
  const app = await _electron.launch({
    executablePath: require(path.join(DESKTOP, 'node_modules', 'electron')), args: ['--no-sandbox', DESKTOP], cwd: DESKTOP,
    env: { PATH: [bin, '/usr/bin', '/bin'].join(path.delimiter), HOME: home, SHELL: '/bin/sh', LANG: 'C.UTF-8', NPM_CONFIG_OFFLINE: 'true',
      SUPER_AGENT_USER_DATA: userData, SUPER_AGENT_OFFLINE: '1', SUPER_AGENT_RESEARCH_POLL_MS: '200',
      DISPLAY: process.env.DISPLAY || '', XAUTHORITY: process.env.XAUTHORITY || '' },
  });
  const errors = [];
  try {
    await app.evaluate(({ net }) => { net.fetch = async () => new Response('{}', { status: 200 }); });
    const page = await app.firstWindow();
    page.on('pageerror', e => errors.push(e.message));
    if (dark) await page.emulateMedia({ colorScheme: 'dark' });
    await page.setViewportSize({ width: 1120, height: 860 });
    const shot = async name => { if (!shots) return; await page.waitForTimeout(700); await page.screenshot({ path: path.join(shots, name + suffix + '.png') }); };
    await page.locator('#home .hs-title').waitFor();
    const item = page.locator('#projects-list').getByText('tita-论文', { exact: true });
    if (await page.locator('#left-toggle').getAttribute('aria-expanded') === 'false') await page.locator('#left-toggle').click();
    await item.waitFor({ state: 'visible' });
    await item.click();
    // (2026-12-02) 研究课题 is said to the project assistant; it opens the same form, filled in
    await page.locator('#input').fill('研究课题：让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文');
    await page.locator('#send').click();
    await page.locator('.fl-add input').first().waitFor();
    await page.getByRole('button', { name: '查看三层安排' }).click();
    await page.getByRole('button', { name: '确认并从调研开始' }).click();
    await page.locator('#mention-chips .mention-chip.t-writing').waitFor();
    await page.waitForTimeout(1500);
    // picking a floor that is already picked unpicks it (the survey floor is picked when the topic is confirmed)
    // (2026-12-12) with the stage up, 现场 floats folded; open it before touching a floor
    const scene = async () => {
      await page.waitForTimeout(500);
      if (await page.locator('#side-building').isHidden() && await page.locator('#building-rail').isVisible()) {
        await page.locator('#building-rail').click();
        await page.locator('#side-building .fl-floor').first().waitFor();
      }
      else if (await page.locator('#side-building').isHidden() && await page.locator('.shell > main.staged').count()) {
        // (2026-12-16) beside the side panel there is no 现场 strip; the command palette still opens it over the page
        await page.keyboard.press(process.platform === 'darwin' ? 'Meta+K' : 'Control+K');
        await page.locator('#palette-input').fill('展开整栋楼');
        await page.locator('#palette-list .palette-item', { hasText: '展开整栋楼' }).click();
        await page.locator('#side-building .fl-floor').first().waitFor();
      }
    };
    const pick = async (template, on = true) => {
      await scene();
      // The stage can appear while survey finishes and fold the floating scene.
      // Its room member remains visible and invokes the same selectFloor action.
      const face = page.locator('#mention-chips .mention-chip.t-' + template);
      if ((await face.getAttribute('aria-pressed') === 'true') !== on) await face.click();
      // (2026-12-15) the 白板 map is the main area's first view once a floor has steps, so 现场 floats over the step dock: fold it again
      await page.waitForTimeout(600);
      if (await page.locator('.shell > main.staged').count() && await page.locator('#side-building').isVisible()) await page.locator('#building-close').evaluate(b => b.click());
      await page.waitForTimeout(600);
    };
    if (process.env.SUPER_AGENT_E2E_BEFORE) { await pick('research'); await shot('改前-项目页'); fs.rmSync(slow, { force: true }); return; }

    // 1. The survey floor: drafted (ticked), being reviewed (turning), the hand-over still to come (dashed).
    await pick('survey');
    // (2026-12-15) with the main area up, the steps are on its 白板 map (the old checklist went: 用户「和白板重复的去掉」)
    const steps = page.locator('.fsteps');
    // (2026-12-17 用户：白板做成蛛网样式的悬浮窗) the 白板 floats: the round button at the bottom right brings it up and takes it down
    const map = page.locator('#board-full .stage-map');
    const openMap = async () => { if (await page.locator('#board-full').isHidden()) { await page.locator('#board-fab').click(); await page.waitForTimeout(700); } };
    const closeMap = async () => { if (await page.locator('#board-full').isVisible()) { await page.locator('#board-fab').click(); await page.locator('#board-full').waitFor({ state: 'hidden' }); } };
    await openMap();
    const STATES = ['done', 'doing', 'wait', 'stuck', 'todo'];
    const leavesOf = async template => {
      const node = await map.locator('.wb-node.k-floor.t-' + template).first().getAttribute('data-node');
      return map.locator('.wb-node.k-leaf[data-node^="l:' + node.slice(2) + ':"]');
    };
    let leaves = await leavesOf('survey');
    await leaves.filter({ hasText: '独立复核' }).and(map.locator('.wb-node.doing')).waitFor();
    // offline: the deep research and the papers are skipped, and the map says so (deep-research.js, field-papers.js)
    assert.deepEqual(await leaves.evaluateAll((ns, S) => ns.map(n => S.find(x => n.classList.contains(x))), STATES), ['done', 'done', 'done', 'doing', 'todo']);
    assert.match(await leaves.first().innerText(), /离线模式/);
    // (2026-12-17) the 白板 floats now: with no side panel, 现场 keeps its own step checklist beside the chat
    // (2026-12-03) one sentence over the plan: the floor's 详情 leads with it; a step's 详情 brings its request into view in the chat
    // (2026-12-17) a floor opens its 步骤树 over the 白板: its segment picked on top, one card per step, the check turning;
    // (2026-12-17) the 总图 went into the web: the sheet grows out of the floor's pill, its segments are the floors only
    await map.locator('.wb-node.k-floor.t-survey').click();
    await map.locator('.sf-sheet .sf-seg-i.on[aria-selected="true"]', { hasText: '调研' }).waitFor();
    await map.locator('.sf-sheet .sf-card.s-doing', { hasText: '独立复核' }).waitFor();
    assert.equal(await map.locator('.sf-sheet .sf-lay > .sf-card').count(), 5, 'every step, in order');
    assert.equal(await map.locator('.sf-sheet .sf-seg-i', { hasText: '总图' }).count(), 0, 'no separate 总图: the web is the overview');
    await map.locator('.sf-sheet .sf-card.s-doing', { hasText: '独立复核' }).click();
    await map.locator('.sf-sheet .sf-sheet-step').waitFor();
    await map.locator('.sf-sheet .sf-back').click();
    await map.locator('.sf-sheet').waitFor({ state: 'detached' });
    await leaves.filter({ hasText: '独立复核' }).click();
    await map.locator('.wb-detail .wb-detail-go.is-request').click();
    await page.locator('#messages li.message.fs-flash').waitFor();
    await shot('1-调研层在做');

    // 2. The research floor once the survey is in: the roadmap drafted, waiting for you, the rounds to come.
    fs.rmSync(slow, { force: true });
    await pick('research');
    await openMap();
    await map.locator('.wb-node.k-floor.t-research').waitFor({ timeout: 60000 });
    leaves = await leavesOf('research');
    await leaves.filter({ hasText: '你确认路线图' }).and(map.locator('.wb-node.wait')).waitFor({ timeout: 60000 });
    assert.equal(await leaves.and(map.locator('.wb-node.done')).count(), 1);
    await closeMap();

    // 3. Talking to the floor itself: its own AI answers in the floor's conversation, not the project 总管.
    // (2026-12-11) one chat room: the floor picked put its @ at the start of the box; what follows goes to that floor
    assert.match(await page.locator('#input').inputValue(), /^@2F研究层 $/);
    await page.locator('#input').fill(await page.locator('#input').inputValue() + '现在进展到哪了？');
    await page.locator('#send').click();
    const answer = page.locator('#project-hub .hub-msg.floor', { hasText: '实验路线图拟好了' });
    await answer.waitFor();
    assert.match(await answer.locator('.room-floor').innerText(), /研究层/);
    assert.equal(await answer.locator('.room-ava').innerText(), '2F', 'the floor speaks with its own face');
    await page.locator('#project-hub .hub-msg.user.to-floor', { hasText: '现在进展到哪了？' }).locator('.room-at', { hasText: '@2F研究层' }).waitFor();
    assert.match(await page.locator('#input').inputValue(), /^@2F研究层 $/, 'the next sentence goes to the same floor');
    // (2026-12-11) 白板: 📌 on the floor's answer pins it; the entry beside 现场 opens the board over the window, zooms, Esc closes
    await answer.hover();
    await answer.locator('.room-pin').click();
    await page.locator('#board-fab-count', { hasText: '1' }).waitFor();
    // (2026-12-23) where the box you type in reaches the corner, the round button stands in the top bar instead of over the send button
    await page.setViewportSize({ width: 820, height: 640 });
    await page.locator('html.board-docked').waitFor({ state: 'attached' });
    await page.waitForTimeout(900);   // let it finish sliding up
    const [fabBox, sendBox, barBox] = [await page.locator('#board-fab').boundingBox(), await page.locator('#send').boundingBox(), await page.locator('.bar').boundingBox()];
    assert.ok(fabBox.y + fabBox.height <= barBox.y + barBox.height + 1 && sendBox.y > barBox.y + barBox.height, 'the 白板 button is in the top bar, clear of the send button: ' + JSON.stringify({ fabBox, sendBox, barBox }));
    await page.setViewportSize({ width: 1120, height: 860 });
    await page.locator('#board-fab').click();   // (2026-12-17) the floating 白板 grows out of its round button
    const boardCard = page.locator('#board-full .wb-card:not(.is-live)', { hasText: '实验路线图拟好了' });
    await boardCard.waitFor();
    await page.waitForTimeout(600);   // let it finish opening
    assert.equal(await page.locator('#board-full .wb-card').count(), 1, 'only what was pinned: 进度 and 谁在干活 are on the map itself');
    // (2026-12-15) finished floors stay on the map, so the pinned card can start beyond the window's edge: see everything first
    await page.locator('#board-fit').click();
    const before = await boardCard.boundingBox();
    await page.mouse.move(before.x + 40, before.y + 12); await page.mouse.down();
    await page.mouse.move(before.x + 240, before.y + 92, { steps: 6 }); await page.mouse.up();
    const after = await boardCard.boundingBox();
    assert.ok(after.x - before.x > 150 && after.y - before.y > 50, 'the card moved with the mouse');
    await page.locator('#board-zoom').click();
    await page.locator('#board-in').click();
    assert.equal(await page.locator('#board-zoom').innerText(), '120%');
    await page.waitForFunction(() => /"s":1\.2/.test(Object.entries(localStorage).filter(([k]) => k.startsWith('side.board.')).map(([, v]) => v).join()), null, { timeout: 3000 });
    await page.locator('#board-team').click();
    const team = page.locator('#board-collaboration');
    await team.locator('.co-steps .co-wait', { hasText: '确认路线图' }).waitFor();
    assert.equal(await team.locator('.co-row').count(), 3);
    await shot('4-蜂群协作');
    await team.locator('.co-filter', { hasText: '需处理' }).click();
    assert.equal(await team.locator('.co-row').count(), 1);
    const positive = team.getByRole('button', { name: '满意', exact: true });
    await positive.click();
    await team.locator('.co-vote[aria-pressed=true]').waitFor();
    await team.getByRole('button', { name: '模型体验', exact: true }).click();
    await team.locator('.sw-info', { hasText: '1 / 1 次满意' }).waitFor();
    await team.getByRole('button', { name: '执行回放', exact: true }).click();
    await team.locator('.sw-lane').first().waitFor();
    await team.getByRole('button', { name: '任务关系', exact: true }).click();
    await positive.click();
    await team.locator('.co-vote[aria-pressed=true]').waitFor({ state: 'detached' });
    await page.locator('#board-notes').click();
    assert.equal(await page.locator('#board-zoom').innerText(), '120%');
    await page.keyboard.press('Escape');
    await page.locator('#board-full').waitFor({ state: 'hidden' });
    const layout = await page.evaluate(() => {
      const scroller = document.getElementById('chat-scroll');
      const slot = document.getElementById('floor-steps-slot');
      const msgs = document.getElementById('messages');
      const composer = document.getElementById('composer');
      const sr = scroller.getBoundingClientRect();
      const lr = slot.getBoundingClientRect();
      const mr = msgs.getBoundingClientRect();
      const cr = composer.getBoundingClientRect();
      return {
        // in 现场, or under the head of the project's main area while that is up (2026-12-12)
        slotInScene: Boolean(document.getElementById('side-building')?.contains(slot) || document.getElementById('stage')?.contains(slot)) && !scroller.contains(slot),
        slotShown: lr.height > 0,
        composerHeight: Math.round(cr.height),
        chatScrollHeight: Math.round(sr.height),
      };
    });
    // (2026-12-11) the steps never sit in the chat room; with the main area up they are on its map, not in 现场
    assert.equal(layout.slotInScene, true, 'steps slot sits in 现场, not in the chat');
    assert.equal(layout.slotShown, false, 'the checklist stays away while the map shows the steps');
    assert.ok(layout.composerHeight <= 140, 'composer stays compact, got ' + layout.composerHeight);
    assert.ok(layout.chatScrollHeight >= 350, 'conversation keeps generous room, got ' + layout.chatScrollHeight);
    const said = fs.readFileSync(log, 'utf8');
    assert.match(said, /floor-talk/);
    assert.doesNotMatch(said, /coordinator/, 'the project 总管 was not asked');
    assert.equal(await page.locator('#project-hub .hub-msg.coordinator', { hasText: '实验路线图拟好了' }).count(), 0, 'the floor answered, not the 总管');
    await shot('2-研究层对话和步骤');

    // 4. The project as a whole (no floor picked): no checklist, the 总管's conversation as before.
    await pick('research', false);
    assert.equal(await steps.isHidden(), true);
    assert.ok(await page.locator('#project-hub .hub-msg.floor').count() > 0, 'one chat room: the floor\'s answer stays in it');
    assert.equal(await page.locator('#input').inputValue(), '', 'unpicking the floor takes its @ away');
    await shot('3-整个项目');
    // 边写边长 (answer-view.js): the first way is on the page while the 总管 is still writing the second
    if (await page.locator('#stage .stage-hide').isVisible()) await page.locator('#stage .stage-hide').click();
    fs.writeFileSync(slow + '-words', '');
    await page.locator('#input').fill('三条线怎么样了？');
    await page.locator('#send').click();
    const drafting = page.locator('#project-hub .hub-msg.drafting');
    await drafting.locator('.an-way').first().waitFor({ timeout: 15000 });
    assert.equal(await drafting.locator('.an-dot').count(), 3);
    assert.equal(await drafting.locator('.an-way').first().isDisabled(), true, 'nothing to press before the list is whole');
    await page.evaluate(() => { document.querySelector('.drafting .an-way').kept = true; });
    fs.rmSync(slow + '-words');
    const ways = page.locator('#project-hub .hub-msg.coordinator:not(.drafting) .an-way');
    await page.waitForFunction(() => { const w = document.querySelectorAll('.hub-msg.coordinator:not(.drafting) .an-way'); return w.length === 2 && !w[1].disabled; }, null, { timeout: 15000 });
    assert.equal(await ways.first().evaluate(n => n.kept), true, 'the finished answer is the same one that was being written');
    await page.locator('#project-hub .an-b-curve .an-guess').waitFor({ timeout: 5000 });   // numbers that are in no record say so
    assert.equal(await page.locator('#project-hub .decision-card:has-text("接下来怎么走")').count(), 0, 'the fork is the card');
    await shot('边写边长');
    // however often the room is read again meanwhile, what was picked is said once: the stand-in bubble goes when the words are kept
    await page.evaluate(() => {
      const hub = document.querySelector('#project-hub'), count = () => [...hub.querySelectorAll('.hub-msg.user')].filter(n => n.textContent.includes('我选「收紧限幅再跑一轮」')).length;
      window.saidMost = 0;
      new MutationObserver(() => { window.saidMost = Math.max(window.saidMost, count()); }).observe(hub, { childList: true, subtree: true });
    });
    await app.evaluate(({ BrowserWindow }, folder) => {
      const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().endsWith('/renderer/index.html'));
      globalThis.readAgain = setInterval(() => w.webContents.send('coordinator:changed', { folder }), 15);
    }, project);
    await ways.first().click();
    await page.locator('#project-hub .hub-msg.user:has-text("我选「收紧限幅再跑一轮」")').waitFor({ timeout: 15000 });
    await page.waitForFunction(() => document.querySelector('.an-ways.settled .an-way.on b')?.textContent === '收紧限幅再跑一轮');
    await page.locator('#project-hub .hub-msg.coordinator:has-text("好，就走这条。")').waitFor({ timeout: 15000 });   // the 总管 hears the pick
    await app.evaluate(() => clearInterval(globalThis.readAgain));
    assert.equal(await page.evaluate(() => window.saidMost), 1, 'the pick is never on the page twice');
    // AI 现画: it runs in its own frame, cannot reach the app or the web, and one that never ends does not hold the page up
    await page.locator('#input').fill('@2F研究层 为什么前馈更短？');
    await page.locator('#send').click();
    const frame = page.frameLocator('#project-hub .hub-msg.floor .an-sketch').first();
    await frame.locator('#o').filter({ hasText: '上不了网' }).waitFor({ timeout: 20000 });
    assert.equal(await frame.locator('#o').innerText(), '碰不到软件，没有接口，上不了网');
    await page.locator('#project-hub .hub-msg.floor .answer > p').filter({ hasText: '说完了。' }).waitFor({ timeout: 15000 });
    await page.locator('#project-hub .an-b-sketch').nth(2).getByText('这张图卡住了，已经停掉').waitFor({ timeout: 15000 });
    await frame.locator('#o').filter({ hasText: '上不了网' }).waitFor({ timeout: 10000 });   // the others go on
    assert.ok(page.frames().every(f => !/example\.com/.test(f.url())), 'a sketch cannot take its frame elsewhere');
    const asked = Date.now();
    await page.locator('#input').fill('还能打字');
    assert.ok(Date.now() - asked < 2000, 'an endless sketch leaves the page alone');
    await page.locator('#input').fill('');
    await shot('AI现画');
    assert.deepEqual(errors, []);
    console.log('floor steps e2e: ok');
  } catch (error) {
    console.error(error);
    try { console.error(JSON.stringify((await (await app.firstWindow()).evaluate(() => window.superAgent.listFloors())).floors.map(f => [f.name, f.steps]))); } catch {}
    if (shots) { const p = await app.firstWindow(); await p.screenshot({ path: path.join(shots, 'fail' + suffix + '.png') }).catch(() => {}); }
    throw error;
  } finally {
    await app.close();
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });

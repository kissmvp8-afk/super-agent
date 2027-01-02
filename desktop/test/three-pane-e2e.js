'use strict';
const { checkedOptions } = require('./survey-fixture');
// 三框工作台 (three-pane.js, UI-4) in the real app window (Linux: xvfb-run): 聚焦 ↔ 三框 by the switch and by Ctrl+\, the choice kept over a
// reload, the chat the very same nodes with its draft, attachment and place, a node above taking the pane below to its step, another
// project and another task without leaving 三框, the dividers, and under 1180 back to 聚焦. Fake `claude` and `codex` programs stand in for
// the vendors' CLIs; nothing leaves the computer. Screenshots go to $SUPER_AGENT_E2E_SHOTS if set; SUPER_AGENT_E2E_DARK=1 takes them dark.
//
//   xvfb-run -a node test/three-pane-e2e.js

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { panelFixture } = require('./panel-fixture');
const DESKTOP = path.resolve(__dirname, '..');
const sq = s => "'" + s.replace(/'/g, "'\\''") + "'";
const say = (marks, value) => `printf '%s\\n' ${sq(marks[0])} ${sq(JSON.stringify(value))} ${sq(marks[1])}`;
const COORD = ['<<<COORD_JSON', 'COORD_JSON>>>'], DOC = ['<<<DOCUMENT_JSON', 'DOCUMENT_JSON>>>'];
const ROADMAP = { goal: '早高峰平均换乘等待不超过 5 分钟', notes: '班次表在 timetable.py 里。',
  thresholds: [{ key: 'wait', label: '换乘等待', op: '<=', target: 5, unit: '分钟' }], train: 'sleep 1; echo done', eval: 'echo {}' };
const SURVEY = { chosen: '错开发车', options: [{ title: '错开发车', tradeoff: '不加车就能做' }, { title: '加密班次', tradeoff: '车辆有限' }],
  reason: '已有调查可复核', sources: ['换乘调查'] };
const LONG = ['先看早高峰的换乘等待。', '走廊 A 的两条线几乎同时到站，乘客下车以后要等下一班。', '把其中一条错开四分钟，等待就能缩短。', '周末客流不同，需要另外看。', '我建议先在走廊 A 试一周，再决定要不要推广。'].join('\n\n');

function fakeCli(bin, name, slow) {
  const answers = `
    *"我选「先试一周」"*COORD_JSON*) ${say(COORD, { action: 'answer', reply: '好，先在走廊 A 试一周。' })} ;;
    *"再出一次选项"*COORD_JSON*) ${say(COORD, { action: 'answer', reply: '还是这两种。', choice: { question: '那先试还是直接推广？', recommended: 0, why: '花费小',
      options: [{ label: '先试一周', consequence: '只动走廊 A。' }, { label: '全线推广', consequence: '所有线路一起改。' }] } })} ;;
    *"按我说的做：先给十个老客户试"*COORD_JSON*) ${say(COORD, { action: 'answer', reply: '好，先给十个老客户试，下周看结果。' })} ;;
    *"怎么推广"*COORD_JSON*) ${say(COORD, { action: 'answer', reply: '有两种走法。', choice: { question: '先试还是直接推广？', recommended: 0, why: '花费小',
      options: [{ label: '先试一周', consequence: '只动走廊 A。' }, { label: '全线推广', consequence: '所有线路一起改。' }] } })} ;;
    *"把建议写详细"*COORD_JSON*) ${say(COORD, { action: 'answer', reply: LONG })} ;;
    *COORD_JSON*) ${say(COORD, { action: 'answer', reply: '调研正在复核，研究层在等它交接。' })} ;;
    *"只做科研方向设计"*) echo '{"directions":[{"direction":"换乘","goal":"缩短换乘等待","shared":[]}]}' ;;
    *DOCUMENT_JSON*) case "$input" in
        *独立检查*|*核对引用*) while [ -e '${slow}' ]; do sleep 0.3; done; ${say(DOC, { pass: true, note: '已核对换乘调查。', checks: checkedOptions(['错开发车', '加密班次'], '错开发车不加车就能做。加密班次受车辆限制', ['错开发车', '加密班次']) })} ;;
        *) ${say(DOC, SURVEY)} ;; esac ;;
    *ROADMAP_JSON*) ${say(['<<<ROADMAP_JSON', 'ROADMAP_JSON>>>'], ROADMAP)} ;;
    *) echo "好的" ;;`;
  const run = `input=$(cat); ${panelFixture(true)}\n case "$input" in ${answers} esac; exit 0`;
  const body = name === 'claude' ? `case " $* " in *" -p "*) ${run} ;; esac` : `if [ "$1" = "exec" ]; then ${run}; fi`;
  fs.writeFileSync(path.join(bin, name), `#!/bin/sh\nif [ "$1" = "--version" ]; then echo "9.9.9 (fake)"; exit 0; fi\n${body}\necho "登录成功"\n`, { mode: 0o755 });
}

async function main() {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-three-'));
  const [home, bin, first, second, userData] = ['home', 'bin', '城市公交换乘', '票务小程序', 'user-data'].map(n => { const d = path.join(work, n); fs.mkdirSync(d); return d; });
  fs.writeFileSync(path.join(first, 'timetable.py'), 'HEADWAY = 8\n');
  fs.writeFileSync(path.join(first, '换乘调查.md'), '错开发车不加车就能做。加密班次受车辆限制。\n');
  const slow = path.join(work, 'slow');
  fs.writeFileSync(slow, '');   // the survey's review waits until this file is gone
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  for (const name of ['claude', 'codex']) fakeCli(bin, name, slow);
  fs.writeFileSync(path.join(userData, 'settings.json'), JSON.stringify({ project: first, projects: [first, second], available: ['claude', 'codex'],
    connected: { claude: true, codex: true }, roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' }, runner: { provider: 'claude', model: 'sonnet' } } }));
  // one learned rule: widening it to every project is a question for the person (ask-card.js)
  fs.writeFileSync(path.join(userData, 'permits.json'), JSON.stringify({ permits: [], streaks: {}, log: [], lifts: {}, resume: [],
    rules: [{ id: 'r-three', category: 'apply', folder: first, source: 'learned', createdAt: Date.now(), lastUsedAt: null, uses: 0 }] }));
  const shots = process.env.SUPER_AGENT_E2E_SHOTS || null, dark = Boolean(process.env.SUPER_AGENT_E2E_DARK), suffix = dark ? '-深色' : '-浅色';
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
    page.setDefaultTimeout(15000);
    if (dark) await page.emulateMedia({ colorScheme: 'dark' });
    const cdp = shots ? await page.context().newCDPSession(page) : null;
    const size = async (width, height = 900) => { await page.setViewportSize({ width, height }); if (cdp) await cdp.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 2, mobile: false }); };
    const shot = async name => { if (!shots) return; await page.waitForTimeout(700); fs.writeFileSync(path.join(shots, name + suffix + '.png'), Buffer.from((await cdp.send('Page.captureScreenshot', { format: 'png' })).data, 'base64')); };
    await size(1320);
    const main = page.locator('.shell > main'), sw = page.locator('#view-mode-switch'), chat = page.locator('#chat');
    const flow = page.locator('#ws-workflow .wp-pane'), out = page.locator('#ws-artifacts .ap-pane'), input = page.locator('#input');
    const mode = name => sw.getByRole('button', { name, exact: true });
    const isThree = () => main.evaluate(n => n.classList.contains('is-three-pane'));
    const until = three => page.waitForFunction(t => document.querySelector('.shell > main').classList.contains('is-three-pane') === t, three);
    const box = where => where.evaluate(n => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, right: r.right, bottom: r.bottom }; });
    await page.locator('#crumb-project', { hasText: '城市公交换乘' }).waitFor();

    // 1. The first time it is 聚焦; the switch is there with a project open, clear of the island and of 负载
    await mode('聚焦').waitFor();
    assert.equal(await isThree(), false);
    assert.equal(await mode('聚焦').getAttribute('aria-pressed'), 'true');
    assert.equal(await sw.getAttribute('role'), 'group');

    // a research topic: a survey under way, two more floors behind it
    await input.fill('研究课题：让早高峰换乘等待不超过 5 分钟，并写成论文');
    await page.locator('#send').click();
    await page.getByRole('button', { name: '查看三层安排' }).click();
    await page.getByRole('button', { name: '确认并从调研开始' }).click();
    await page.locator('#mention-chips .mention-chip.t-survey[aria-pressed=true]').waitFor();
    await page.locator('#mention-chips .mention-chip.t-survey').click();   // the whole project again
    await input.fill('把建议写详细一点');
    await page.locator('#send').click();
    await page.locator('#project-hub .hub-msg.coordinator', { hasText: '再决定要不要推广' }).waitFor();
    await page.locator('#board-fab').waitFor();

    // 2. 聚焦 → 三框: the same chat, not another one. Its draft, the file added to it and its messages are the same nodes
    await input.fill('还没写完的一句');
    await page.locator('#project-file-input, input[type=file]').first().setInputFiles({ name: '说明.txt', mimeType: 'text/plain', buffer: Buffer.from('早高峰') }).catch(() => {});
    await page.waitForTimeout(500);
    const files = await page.locator('#composer-refs').innerText();
    // what the chat is made of now, and the person scrolling to `share` of the way down
    const keep = share => page.evaluate(share => {
      window.kept = { chat: document.querySelector('#chat'), input: document.querySelector('#input'), msgs: [...document.querySelectorAll('#project-hub .hub-msg')] };
      const s = document.querySelector('#chat-scroll'); s.dispatchEvent(new WheelEvent('wheel')); s.scrollTop = (s.scrollHeight - s.clientHeight) * share;
    }, share);
    await keep(0);
    await page.waitForTimeout(200);
    const same = () => page.evaluate(() => ({ chat: window.kept.chat === document.querySelector('#chat') && window.kept.chat.isConnected, input: window.kept.input === document.querySelector('#input'),
      msgs: window.kept.msgs.length > 1 && window.kept.msgs.every(n => n.isConnected), draft: document.querySelector('#input').value, focused: document.activeElement?.id, top: document.querySelector('#chat-scroll').scrollTop }));
    await input.focus();
    assert.equal((await same()).top, 0);
    await mode('三框').click();
    await until(true);
    await flow.locator('.wp-node.is-agent').first().waitFor();
    const after = await same();
    assert.deepEqual([after.chat, after.input, after.msgs, after.draft], [true, true, true, '还没写完的一句']);
    assert.match(files, /说明\.txt/);
    assert.equal(await page.locator('#composer-refs').innerText(), files);
    assert.ok(after.top <= 2, 'and it stands where it stood');
    assert.equal(await mode('三框').getAttribute('aria-pressed'), 'true');
    assert.equal(await page.evaluate(() => localStorage.getItem('ui.viewMode')), 'three');
    // one of each: the floating 白板 and the right-hand column are put away
    for (const id of ['#board-fab', '#board-full', '#stage']) await page.locator(id).waitFor({ state: 'hidden' });   // the round button fades first
    assert.equal(await page.locator('.wp-pane').count(), 1);
    assert.equal(await page.locator('.ap-pane').count(), 1);
    await page.waitForTimeout(700);
    // 上 1 下 2, 10px round and between, 38% and half
    const [m, a, b, c] = [await box(main), await box(page.locator('#ws-workflow')), await box(page.locator('#ws-artifacts')), await box(chat)];
    const near = (x, y, what, by = 1.5) => assert.ok(Math.abs(x - y) <= by, what + ': ' + x + ' / ' + y);
    near(a.x - m.x, 10, 'left margin'); near(a.y - m.y, 10, 'top margin'); near(m.right - a.right, 10, 'right margin'); near(m.bottom - c.bottom, 10, 'bottom margin');
    near(b.y - a.bottom, 10, 'gap between the rows'); near(c.x - b.right, 10, 'gap between the columns'); near(b.y, c.y, 'one row');
    near(a.h / (a.h + b.h), .38, 'upper share', .005); near(b.w / (b.w + c.w), .5, 'left share', .005);
    // at 我盯着 with nothing going on the capsule is not there (2027-01-01): a word of its own brings it out to be measured
    await page.evaluate(() => { window.Isle.say(document.getElementById('isle'), { text: '设计稿已经更新到第 3 版，可以看了' }); });
    await page.locator('.isle').waitFor({ state: 'visible' });
    await page.waitForTimeout(600);
    const [isle, sws, crumbs] = [await box(page.locator('.isle')), await box(sw), await box(page.locator('.crumb-nav'))];
    assert.ok(crumbs.right <= isle.x && isle.right <= sws.x && sws.right <= 1320, 'the top bar has room for all: ' + JSON.stringify({ crumbs, isle, sws }));
    // under 1440 the list pane is a 48px rail
    near((await box(page.locator('.side-left'))).w, 48, 'the rail');
    // the room's head, and the box you write in on one line with everything still on it
    assert.match(await page.locator('#room-head').innerText(), /城市公交换乘[\s\S]*位 AI 助手与你/);
    near((await box(page.locator('#room-head'))).h, 42, 'the head');
    assert.ok(await page.locator('.room-face').count() >= 1);
    for (const tool of ['#ref-add', '[data-insert="@"]', '[data-insert="/"]', '#send']) assert.ok(await page.locator('#composer ' + tool).isVisible(), tool);
    assert.ok((await box(page.locator('#send'))).y < (await box(input)).bottom, 'one line');
    await shot('1-三框');

    // 3. A node above: its own lines in the inspector, and the pane below on that task, that step lit
    const agent = name => flow.locator('.wp-node.is-agent', { hasText: name }).first();
    await agent('调研').click();
    await out.locator('.ap-row.s-doing.is-target').waitFor();
    // the inspector is put away here until asked for; Esc or the same button puts it away again
    const detail = flow.getByRole('button', { name: '详情', exact: true }), side = flow.locator('.wp-side');
    assert.equal(await side.count(), 0);
    const mapWide = (await box(flow.locator('.wp-map'))).w;
    assert.ok(mapWide > a.w - 4, 'the flow has the whole width');
    const cut = await flow.locator('.wp-node').evaluateAll(all => all.flatMap(n => [n.getBoundingClientRect().width < 120 && n.dataset.id, ...[...n.querySelectorAll('.wp-node-model, .wp-node-effort, .wp-node-now')].filter(x => x.scrollWidth > x.clientWidth + 1).map(x => x.textContent)]).filter(Boolean));
    assert.deepEqual(cut, [], 'no card pressed, no model, effort or step cut');
    await detail.click();
    await side.filter({ hasText: '调研' }).waitFor();
    await shot('1a-详情');
    await page.keyboard.press('Escape');
    await side.waitFor({ state: 'detached' });
    assert.equal(await isThree(), true);
    // what has no task below opens it by itself; a task leaves it shut
    for (const [node, says] of [['.is-tool', '愚公专家'], ['.is-lead', '项目总管']]) {
      await flow.locator('.wp-node' + node).first().click();
      await side.filter({ hasText: says }).waitFor();
      await page.keyboard.press('Escape');
      await side.waitFor({ state: 'detached' });
    }
    await agent('调研').click();
    await out.locator('.ap-row.is-target').waitFor();
    assert.equal(await side.count(), 0);
    // the flow is narrower than its frame, and stands in the middle of it
    const [mapBox, fieldBox] = [await box(flow.locator('.wp-map')), await box(flow.locator('.wp-field'))];
    near(fieldBox.x - mapBox.x, mapBox.right - fieldBox.right, 'the flow is centred', 8);
    await shot('1b-居中');
    assert.equal(await agent('调研').getAttribute('aria-pressed'), 'true');
    fs.rmSync(slow, { force: true });
    await flow.locator('.wp-node.is-agent.s-wait', { hasText: '研究' }).first().waitFor({ timeout: 60000 });   // by the same live events, nobody pressed anything
    await agent('研究').click();
    await out.locator('.ap-row', { hasText: '你确认路线图' }).waitFor();
    assert.match(await page.locator('#crumb-task').innerText(), /\S/);

    // 4. A full page and back again
    await out.locator('.ap-need .ap-act', { hasText: '去处理' }).click();
    await until(false);
    await chat.waitFor({ state: 'hidden' });
    assert.equal(await sw.isVisible(), false, 'no switch on a request\'s own page');
    await page.locator('#outline:not([hidden]) .back, #research-page:not([hidden]) .back, #outline-back:visible, #research-page button:has-text("返回")').first().click();
    await until(true);
    await flow.locator('.wp-node.is-agent').first().waitFor();

    // 5. Ctrl+\ both ways while writing, and the chat where it was
    await page.locator('#project-hub .decision-card', { hasText: '实验路线图等你确认' }).waitFor();   // the last thing to come in: from here the room is quiet
    await page.waitForTimeout(500);
    await keep(.5);
    await page.waitForTimeout(200);
    await input.focus();
    const stood = await same();
    assert.ok(stood.top > 20, 'somewhere in the middle');
    for (const three of [false, true, false]) {
      const way = await page.evaluate(() => {   // the chat glides to its other place; the round button comes up where it belongs instead of flying across the window
        document.dispatchEvent(new KeyboardEvent('keydown', { key: '\\', code: 'Backslash', ctrlKey: true, bubbles: true, cancelable: true }));
        const glide = n => document.querySelector(n).getAnimations().filter(a => a.id === 'spring' || !(a instanceof CSSTransition || a instanceof CSSAnimation)).map(a => a.id);
        return { three: document.querySelector('.shell > main').classList.contains('is-three-pane'), chat: glide('#chat'), fab: glide('#board-fab') };
      });
      assert.equal(way.three, three, 'the layout is at its end at once');
      assert.ok(way.chat.includes('spring'), 'the chat glides');
      assert.deepEqual(way.fab, []);
      await until(three);
      await page.waitForTimeout(900);
      const now = await same();
      assert.deepEqual([now.chat, now.input, now.msgs, now.draft, now.focused], [true, true, true, '还没写完的一句', 'input']);
      if (three) assert.ok(Math.abs(now.top - stood.top) <= 2, 'the chat stands where it stood: ' + stood.top + ' / ' + now.top);
    }
    await page.locator('#board-fab').waitFor();
    // the floating 白板 has the very panes, on what they were on
    await page.locator('#board-fab').click();
    await page.locator('#board-workflow .wp-node.is-agent').first().waitFor();
    await page.locator('#board-artifacts .ap-pane').waitFor();
    await page.keyboard.press('Control+Backslash');
    await until(true);
    assert.equal(await page.locator('#board-full').isVisible(), false);
    assert.equal(await page.locator('.wp-pane').count(), 1);

    // 6. The dividers: dragged, inside their limits, kept, and back by a double click
    const drag = async (axis, dx, dy) => { const g = await box(page.locator('.tp-grip.is-' + axis)); await page.mouse.move(g.x + g.w / 2, g.y + g.h / 2); await page.mouse.down(); await page.mouse.move(g.x + g.w / 2 + dx, g.y + g.h / 2 + dy, { steps: 4 }); await page.mouse.up(); };
    const kept = key => page.evaluate(k => localStorage.getItem(k), key);
    await drag('row', 0, 60);
    assert.ok(Number(await kept('ui.three.row')) > .42);
    near((await box(page.locator('#ws-workflow'))).h - a.h, 60, 'follows the pointer', 2);
    await drag('row', 0, 800);
    assert.equal(await kept('ui.three.row'), '0.62');
    await page.locator('.tp-grip.is-row').dblclick();
    near((await box(page.locator('#ws-workflow'))).h, a.h, 'the usual height');
    await drag('col', -900, 0);
    assert.equal(await kept('ui.three.col'), '0.3');
    await page.locator('.tp-grip.is-col').focus();
    await page.keyboard.press('ArrowRight');
    assert.equal(await kept('ui.three.col'), '0.32');

    // one question between floors, as floor-ask.js keeps them
    await app.evaluate(({ ipcMain, BrowserWindow }, folder) => {
      const handlers = ipcMain._invokeHandlers, was = handlers.get('floors:backstage'), list = handlers.get('floors:list');
      handlers.set('floors:backstage', async (...a) => {
        const { floors } = await list(...a), to = floors.find(f => f.template === 'survey');
        return [...await was(...a), ...(to ? [{ id: 'ask:three', floor: to.id, kind: 'ask', at: Date.now() - 1000, title: '问调研层：周末客流查过吗', state: '答到了', lines: [{ who: '写作层', to: '调研层', text: '周末客流查过吗' }, { who: '调研层', to: '写作层', text: '只查了工作日。' }] }] : [])];
      });
      for (const w of BrowserWindow.getAllWindows()) w.webContents.send('floors:changed', { folder });
    }, first);
    // and one 递单 under way from that floor to the next, as room-log.js and floor-tickets.js keep them
    await app.evaluate(({ ipcMain, BrowserWindow }, folder) => {
      const handlers = ipcMain._invokeHandlers, list = handlers.get('floors:list'), hub = handlers.get('project:hub'), page = handlers.get('room:page');
      handlers.set('floors:list', async (...a) => {
        const r = await list(...a), from = r.floors.find(f => f.template === 'survey'), to = r.floors.find(f => f.template === 'research');
        if (from && to) to.tickets = [...(to.tickets || []), { id: 't-three', from: from.id, to: to.id, text: '用调研的客流表重跑一次', status: 'running', at: 1 }];
        return r;
      });
      const entry = async (room, a) => {
        const { floors } = await list(...a), to = floors.find(f => f.template === 'research');
        if (room?.entries && to) room.entries = [...room.entries, { id: 'ticket:t-three', at: Date.now() - 2000, seq: 1e9, from: 'system', to: 'floor:' + to.id, kind: 'ticket', text: '用调研的客流表重跑一次', ticketId: 't-three' }];
      };
      handlers.set('project:hub', async (...a) => { const r = await hub(...a); await entry(r?.room, a); return r; });
      handlers.set('room:page', async (...a) => { const r = await page(...a); await entry(r, a); return r; });
      for (const w of BrowserWindow.getAllWindows()) for (const name of ['coordinator:changed', 'floors:changed']) w.webContents.send(name, { folder });
    }, first);
    // 6b. The chat's own look: who handed to whom on a line in the middle, and what was decided left as a quiet capsule.
    // (2027-01-02) 精简 is the usual and shows both as they are, in 三框 and in 聚焦; only 只看结果 puts them away
    const ticket = page.locator('#project-hub .hub-stream > .room-handoff'), asked = page.locator('#project-hub .hub-stream > .room-backstage.k-ask');
    const show = async name => { await page.locator('#project-hub .hub-view > summary').click(); await page.locator('#project-hub .hub-view').getByText(name, { exact: true }).click(); };
    await ticket.locator('.hand:visible', { hasText: '用调研的客流表重跑一次 · 进行中' }).waitFor();
    assert.match(await ticket.locator('.hand-ends').innerText(), /^1F \S+\s+2F \S+$/);
    await asked.locator('.hand:visible').waitFor();
    assert.match(await page.locator('#project-hub .hub-view > summary').innerText(), /精简/);
    await page.keyboard.press('Control+Backslash');
    await until(false);
    await ticket.locator('.room-handoff-text:visible', { hasText: /^1F .+ → 2F .+：用调研的客流表重跑一次$/ }).waitFor();
    assert.equal(await ticket.locator('.room-handoff-state').innerText(), '进行中');
    await asked.locator('.room-bs-title:visible').waitFor();
    await ticket.evaluate(n => { document.querySelector('#chat-scroll').dispatchEvent(new WheelEvent('wheel')); n.scrollIntoView({ block: 'center', behavior: 'instant' }); });
    await shot('4c-聚焦里的递单');
    await page.keyboard.press('Control+Backslash');
    await until(true);
    await show('只看结果');
    await page.waitForFunction(() => !document.querySelector('#project-hub :is(.room-handoff, .k-ask)'));
    await show('精简');
    const hand = page.locator('#project-hub .hand:visible').first();
    await hand.waitFor();
    assert.match(await hand.locator('.hand-ends').innerText(), /\S+\s+\S+/);
    assert.ok((await hand.locator('small').innerText()).length > 2);
    await input.fill('怎么推广');
    await page.locator('#send').click();
    // none of them will do: the line opens in the card, survives the room being drawn again behind it, Esc shuts it, and what is sent is a turn of their own
    const own = page.locator('#project-hub .own-words:visible'), line = own.locator('input'), WORDS = '先给十个老客户试，下周再看';
    await own.locator('.own-words-open').click();
    await line.pressSequentially('先给十个');
    await page.locator('#project-hub .decision-card:visible').last().evaluate(n => { n.dataset.old = '1'; });
    await app.evaluate(({ BrowserWindow }, folder) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('floors:changed', { folder }); }, first);
    await page.waitForFunction(() => !document.querySelector('#project-hub [data-old]'));   // the card is a new one
    assert.deepEqual(await line.evaluate(n => [n.value, n === document.activeElement]), ['先给十个', true], 'written on through a redraw');
    await shot('4a-自己说');
    await line.press('Escape');
    await own.locator('.own-words-open').waitFor();
    await page.locator('#project-hub .decision-card:visible').last().evaluate(n => { n.dataset.old = '1'; });
    await app.evaluate(({ BrowserWindow }, folder) => { for (const w of BrowserWindow.getAllWindows()) w.webContents.send('floors:changed', { folder }); }, first);
    await page.waitForFunction(() => !document.querySelector('#project-hub [data-old]'));   // the room is drawn again right after: the button keeps the focus
    assert.equal(await page.locator('#project-hub .decision-card:visible', { has: page.locator('.own-words') }).locator('.decision-option').count(), 2, 'Esc leaves the choices as they were');
    assert.equal(await page.evaluate(() => document.activeElement.className), 'own-words-open');
    await own.locator('.own-words-open').click();
    await line.fill(WORDS);
    await line.press('Enter');
    await page.locator('#project-hub .decision-done:visible', { hasText: '已回复 · ' + WORDS }).waitFor();
    await page.locator('#project-hub .hub-msg.user', { hasText: WORDS }).waitFor();
    await page.locator('#project-hub .own-words').waitFor({ state: 'detached' });
    assert.equal(await page.locator('#project-hub', { hasText: '没找到标题里有' }).count(), 0, '「下周再看」 is part of the answer, not an order to set something aside');
    await page.locator('#project-hub .hub-msg.coordinator', { hasText: '好，先给十个老客户试，下周看结果。' }).waitFor();
    await shot('4b-已回复');
    await input.fill('再出一次选项');
    await page.locator('#send').click();
    await page.locator('#project-hub .decision-option:visible', { hasText: '先试一周' }).last().click();
    const settled = page.locator('#project-hub .decision-done:visible', { hasText: '已确认 · 先试一周' });
    await settled.waitFor();
    await page.evaluate(() => { void window.superAgent.widenRule('r-three'); });
    await page.locator('#ask-dock .ask-btn.is-main').click();
    await page.locator('#ask-done', { hasText: '已批准 · ' }).waitFor();
    await page.locator('#ask-dock').waitFor({ state: 'hidden' });
    await page.waitForTimeout(800);
    await hand.evaluate(n => { document.querySelector('#chat-scroll').dispatchEvent(new WheelEvent('wheel')); n.scrollIntoView({ block: 'center', behavior: 'instant' }); });
    await shot('4-交接和已批准');
    // in the middle of the room; found and measured in one go, as the room may be drawn again at any moment
    await page.waitForFunction(() => { const n = [...document.querySelectorAll('#project-hub .hand')].find(x => x.offsetParent); if (!n) return false; const r = n.getBoundingClientRect(), s = document.querySelector('#chat').getBoundingClientRect(); return Math.abs((r.left + r.right) / 2 - (s.left + s.right) / 2) < 12; });
    await page.keyboard.press('Control+Backslash');
    await until(false);
    assert.equal(await page.locator('.hand:visible, .decision-done:visible, #ask-done:visible, #room-head:visible').count(), 0, '聚焦 looks as it did');
    await shot('5-聚焦');
    await page.keyboard.press('Control+Backslash');
    await until(true);

    // 7. Loaded again: still 三框, with the share it had
    await page.reload();
    await until(true);
    await flow.locator('.wp-node.is-agent').first().waitFor();
    assert.equal(await page.locator('.tp-grip.is-col').getAttribute('aria-valuenow'), '32');
    await page.locator('.tp-grip.is-col').dblclick();
    assert.equal(await kept('ui.three.col'), null);

    // 8. Another project from the rail's list, which folds itself again; its own tasks in all three
    const rail = page.locator('.side-left');
    await rail.hover({ position: { x: 20, y: 300 } });
    await page.waitForFunction(() => document.querySelector('.side-left').getBoundingClientRect().width > 200);
    near((await box(page.locator('#ws-workflow'))).x, a.x, 'the list lies over the panes, they do not move');
    await shot('2-左栏浮出');
    await rail.getByText('票务小程序', { exact: true }).first().click();
    await page.locator('#crumb-project', { hasText: '票务小程序' }).waitFor();
    assert.equal(await isThree(), true);
    await page.waitForFunction(() => document.querySelector('.side-left').getBoundingClientRect().width < 60);
    await page.waitForFunction(() => /票务小程序/.test(document.querySelector('#room-head').innerText));
    assert.equal(await flow.locator('.wp-node', { hasText: '调研' }).count(), 0, 'nothing of the project before');
    const ids = await page.evaluate(async () => { const ids = []; for (const t of ['加一个退票按钮', '首页显示余票']) ids.push((await window.superAgent.submitRequest(t)).id); return ids; });
    await page.reload();
    await until(true);
    await flow.locator('.wp-node.is-agent').nth(1).waitFor();
    // a task from the breadcrumb
    for (const [name, i] of [['加一个退票按钮', 0], ['首页显示余票', 1]]) {
      await page.locator('#crumb-task').click();
      await page.locator('#crumb-task-menu').getByText(name).click();
      await page.waitForFunction(t => document.querySelector('#ws-artifacts .ap-title')?.textContent.includes(t), name);
      assert.equal(await isThree(), true, ids[i]);
      assert.ok((await flow.locator('.wp-node.is-on').getAttribute('data-id')).startsWith(ids[i] + '|'));
      assert.match(await page.locator('#crumb-task').innerText(), new RegExp(name));
    }
    // a task of the other project from 最近任务
    await rail.hover({ position: { x: 20, y: 300 } });
    await page.locator('#recents-list .recent-item', { hasText: '退票' }).click();
    await page.waitForFunction(() => /退票/.test(document.querySelector('#ws-artifacts .ap-title')?.textContent));
    await page.mouse.move(700, 300);
    // the project from the breadcrumb
    await page.locator('#crumb-project').click();
    await page.locator('#crumb-project-menu').getByText('城市公交换乘').first().click();
    await agent('研究').waitFor();
    assert.equal(await isThree(), true);
    // ⌘K
    assert.equal(await page.evaluate(() => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })); return document.activeElement.id; }), 'palette-input', 'ready for the very next key');
    await page.keyboard.press('Escape');
    await page.keyboard.press('Control+k');
    await page.keyboard.type('余票');
    await page.locator('#palette-list .palette-item.on', { hasText: '余票' }).waitFor();
    await page.keyboard.press('Enter');
    await page.waitForFunction(() => /余票/.test(document.querySelector('#ws-artifacts .ap-title')?.textContent || ''));
    assert.equal(await isThree(), true);

    assert.equal(await rail.evaluate(n => n.scrollLeft), 0, 'the icons stay in sight whatever the focus goes back to');

    // 9. No switch where there is nothing to switch
    await page.keyboard.press('Control+,');
    await sw.waitFor({ state: 'hidden' });
    await page.keyboard.press('Escape');
    await sw.waitFor();

    // 10. Too narrow: 聚焦, with the choice kept; wide again: 三框
    await size(1179);
    await until(false);
    assert.equal(await mode('聚焦').getAttribute('aria-pressed'), 'true');
    assert.equal(await kept('ui.viewMode'), 'three');
    await mode('三框').click();
    await page.locator('.isle', { hasText: '1180px' }).waitFor();
    assert.equal(await isThree(), false);
    await size(1180);
    await until(true);
    // 11. From 1440 up the list pane is yours to keep or fold
    await size(1500);
    await page.waitForFunction(() => document.querySelector('.side-left').getBoundingClientRect().width > 200);
    assert.ok((await box(page.locator('#ws-workflow'))).x > 260);
    await page.keyboard.press('Control+b');
    await page.waitForFunction(() => document.querySelector('.side-left').getBoundingClientRect().width < 60);
    await page.keyboard.press('Control+b');
    await page.waitForFunction(() => document.querySelector('.side-left').getBoundingClientRect().width > 200);
    await shot('3-宽屏');
    assert.deepEqual(errors, []);
    console.log('three pane e2e: ok');
  } catch (error) {
    console.error(error);
    if (shots) await (await app.firstWindow()).screenshot({ path: path.join(shots, 'fail' + suffix + '.png') }).catch(() => {});
    throw error;
  } finally {
    // work may still be under way: closing would ask about it first
    const left = new Promise(r => app.process().once('exit', r));
    app.process().kill('SIGKILL');
    await left;
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }); } catch { /* a program it started may still be writing there */ }
  }
}

main().then(() => process.exit(0), () => process.exit(1));

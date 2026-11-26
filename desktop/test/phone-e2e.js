'use strict';
// The phone's page in a real browser (Playwright, a phone-sized Chromium), against the real phone link (src/phone.js) with a fake
// app behind it: pair by the QR code's address, send a request, open it, unfold the progress pill, approve the outline on the
// phone, accept a module, say what is wrong with another. With SHOTS=<folder> it also saves screenshots (light and dark).
//
//     node test/phone-e2e.js            (Linux, macOS, Windows; no window needed)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const { PhoneLink, projectId } = require('../src/phone');
// a 2 x 2 grey picture, for the trial run's screenshots
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGO4c+cOAwMAEYgDsTlFrIsAAAAASUVORK5CYII=';

function fakeApp() {
  const log = [];
  const requests = [
    { id: 'r1', text: '做一个记账小工具，能记每天花了多少钱，月底看图表', outline: { versions: 2, approved: false }, work: null },
    { id: 'r0', text: '把首页的按钮改成圆角', outline: { versions: 1, approved: true }, work: { done: 2, total: 2, finished: true, applied: true },
      pr: { state: 'open', number: 4 } },   // a project on GitHub: its pull request waits for 合并
  ];
  const outline = {
    goal: '一个手机上也能用的小账本：随手记一笔，月底自动出图表。',
    modules: [
      { name: '记一笔', what: '输入金额、类别和备注，保存到本机。', criteria: [{ text: '填好金额点保存，列表里马上出现这一笔' }],
        dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: null } },
        parts: [{ name: 'EntryForm 组件', what: '填一笔的表单' }, { name: 'saveEntry()', what: '保存到本机' }], folder: 'entry' },
      { name: '账本列表', what: '按天分组显示每一笔，可以删除。', criteria: [{ text: '按日期从新到旧排列' }, { text: '左滑可以删除一笔' }],
        dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: null } } },
      { name: '月底图表', what: '按类别画饼图，按天画折线。', criteria: [{ text: '切换月份图表跟着变' }] },
    ],
    questions: [{ text: '金额要不要支持外币？', options: ['要', '不要'], answer: null }],
  };
  let approved = false;
  let work = null;
  let handsOff = 'watch';
  const messages = [];
  const tomato = { id: 'q1', text: '做个番茄钟', work: { done: 1, total: 3 }, attention: { accepting: 1 } };
  const tomatoCard = { id: 'c-tomato', role: 'coordinator', kind: 'propose', at: 1, text: '接下来可以做这两项。',
    suggestions: [{ text: '加上休息提示' }, { text: '记录专注时长' }] };
  const app = {
    log,
    appState: async () => ({ project: { name: '记账小工具', folder: '/tmp/x' },
      working: [{ request: 'q1' }, ...(work && work.live ? [{ request: 'r1' }] : [])], handsOff }),
    listProjects: async () => [{ folder: '/tmp/x', name: '记账小工具', current: true, items: requests },
      { folder: '/tmp/y', name: '番茄钟', current: false, items: [tomato] }],
    listRequests: async folder => folder === '/tmp/y' ? [tomato] : requests.slice().reverse(),
    submitRequest: async text => {
      const item = { id: 'r' + (requests.length + 1), text, outline: { versions: 0, approved: false }, work: null };
      requests.push(item);
      log.push(['submit', text]);
      return item;
    },
    outlineState: async id => id === 'r1' ? { latest: { version: 2, outline }, approval: approved ? {} : null, running: false }
      : { latest: null, approval: null, running: false },
    startWords: async () => ({ title: '按第 2 版大纲开工？', covered: false, requestWords: '从现在到这条需求的所有模块完成，软件不再问你“要不要继续”。',
      detail: 'Claude 写代码，Codex 检查。\n\n没有前置的模块同时开工；随时可以点“停下”。' }),
    approveOutline: async (id, { version, scope }) => {
      log.push(['approve', id, version, scope]);
      approved = true;
      requests[0].outline.approved = true;
      work = {
        goal: outline.goal, grant: { active: true }, live: true,
        modules: [
          { index: 0, name: '记一笔', what: outline.modules[0].what, state: 'done', plain: '已完成', round: 1,
            dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: null } },
            planned: outline.modules[0].parts, criteria: [{ index: 1, text: '填好金额点保存，列表里马上出现这一笔', result: true, decided_by: 'user' }],
            steps: [
              { step_no: 1, kind: 'write', provider: 'claude', model: 'sonnet', started_at: 1795000000, finished_at: 1795000300, outcome: 'ok', summary: '写好了记账表单和保存功能。' },
              { step_no: 2, kind: 'review', provider: 'codex', model: null, started_at: 1795000310, finished_at: 1795000500, outcome: 'ok', summary: '检查通过：保存后列表立即刷新。' },
            ] },
          { index: 1, name: '账本列表', what: outline.modules[1].what, state: 'accepting', plain: '等你验收', criteria: [
            { index: 1, text: '按日期从新到旧排列', result: null }, { index: 2, text: '左滑可以删除一笔', result: null }] },
          { index: 2, name: '月底图表', what: outline.modules[2].what, state: 'waiting', plain: '还没开始', working: true, criteria: [] },
        ],
      };
      requests[0].work = { done: 1, total: 3, finished: false, applied: false };
      return { approved: true };
    },
    workState: async id => (id === 'r0' ? { goal: '圆角按钮', finished: true, applied: true, grant: { active: false },
      modules: [{ index: 0, name: '按钮样式', state: 'done', plain: '已完成', criteria: [] }, { index: 1, name: '首页', state: 'done', plain: '已完成', criteria: [] }],
      github: { link: { owner: 'mvp', repo: 'ledger', branch: 'main', url: 'https://github.com/mvp/ledger' }, delivering: false,
        pr: { state: requests.find(r => r.id === 'r0').pr.state, number: 4, url: 'https://github.com/mvp/ledger/pull/4', synced: true,
          files: [{ status: 'M', path: 'src/button.css' }, { status: 'M', path: 'index.html' }] } } }
      : id === 'r1' && work ? { ...work, live: work.live } : null),
    mergePr: async id => { log.push(['merge', id]); requests.find(r => r.id === id).pr = { state: 'merged', number: 4 }; return { merged: true, synced: true }; },
    startWork: async () => ({ started: true }),
    stopWork: async id => { log.push(['stop', id]); work.live = false; return { stopped: true }; },
    decide: async (id, module, criterion, passed, reason) => {
      log.push(['decide', module, criterion, passed, reason]);
      work.modules[module].criteria[criterion - 1].result = passed;
      return work;
    },
    retry: async () => work,
    reviseOutline: async (id, note) => { log.push(['revise', id, note]); },
    // the phone input box is the computer's: a question is answered by the project coordinator, in the conversation
    listMessages: async folder => folder === '/tmp/y' ? [tomatoCard] : messages,
    launchSuggestions: async (folder, id, indices) => {
      log.push(['suggestions', folder, id, indices]);
      for (const index of indices) Object.assign(tomatoCard.suggestions[index], { launched: true, requestId: 'q-pick-' + index });
      return indices.length;
    },
    sendCoordinator: async text => {
      if (!/[？?]$/.test(text)) return { created: await app.submitRequest(text), reply: '' };
      messages.push({ id: 'c-' + messages.length, role: 'user', text, at: Date.now() });
      await new Promise(r => setTimeout(r, 300));
      messages.push({ id: 'c-' + messages.length, role: 'coordinator', text: '「记账小工具」的大纲写好了，等你确认开工。', at: Date.now(), kind: 'answer' });
      return { created: null, reply: messages.at(-1).text };
    },
    setHandsOff: async level => { log.push(['hands', level]); handsOff = level; },
    shots: async id => (id === 'r1' ? { 1: { captured: true, mobileFile: 'm1-mobile.png', desktopFile: 'm1-desktop.png', errors: [], at: 7 } } : {}),
    shot: async () => PNG,
  };
  return app;
}

// Open a project's pending item from a notification on a second tab of the paired phone.
async function checkProjectChoices(page, origin, link, app, scheme, snap) {
  await page.goto(origin + '/#open=' + projectId('/tmp/y') + ':q1');
  await page.locator('#detail.open').waitFor();
  await page.click('#back');
  const group = page.getByRole('group', { name: '建议任务' });
  await group.waitFor();
  await snap('0b-suggestions', page);
  if (scheme === 'light') {
    const first = group.getByRole('checkbox', { name: '加上休息提示' });
    const second = group.getByRole('checkbox', { name: '记录专注时长' });
    const create = group.getByRole('button', { name: '创建所选任务' });
    assert.ok((await group.locator('label').first().boundingBox()).height >= 44);
    await first.uncheck();
    await second.uncheck();
    assert.equal(await create.isEnabled(), false);
    await second.check();
    const [card] = await app.listMessages('/tmp/y');
    card.text = '两项建议已更新。';
    link.notify('messages', null);
    await page.getByText(card.text, { exact: true }).waitFor();
    assert.equal(await first.isChecked(), false, 'a live redraw keeps the user’s picks');
    await create.click();
    await group.getByText('已创建', { exact: true }).waitFor();
    assert.deepEqual(app.log.filter(l => l[0] === 'suggestions'), [['suggestions', '/tmp/y', 'c-tomato', [1]]]);
    assert.equal(await first.isEnabled(), true);
    assert.equal(await group.getByRole('checkbox', { name: /记录专注时长/ }).isEnabled(), false);
  }
  const mixed = page.locator('#list [data-open="q1"]');
  assert.match(await mixed.textContent(), /等你验收.*后台仍在运行/);
  await page.click('#home-overview');
  await page.locator('#overview-body [data-id="need"] [data-open="q1"]').waitFor();
  assert.equal(await page.locator('#overview-body [data-open="q1"]').count(), 1);
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-phone-e2e-'));
  const shots = process.env.SHOTS || null;
  const app = fakeApp();
  const link = new PhoneLink({ dataDir: dir, actions: app, interfaces: { lo: [{ family: 'IPv4', internal: false, address: '127.0.0.1' }] } });
  await link.start(0, '127.0.0.1');
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    for (const scheme of shots ? ['light', 'dark'] : ['light']) {
      const context = await browser.newContext({ ...devices['iPhone 13'], colorScheme: scheme });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text()); });   // the computer away on purpose
      const snap = async (name, target = page) => { if (shots) { await target.waitForTimeout(650); await target.screenshot({ path: path.join(shots, scheme + '-' + name + '.png') }); } };

      await page.goto(link.pairing().url);
      // the first page: a sentence, one quiet line for what waits, and the box (the project assistant); the projects are in a drawer
      await page.locator('#start:not([hidden]) .quote .q').waitFor();
      assert.ok(!page.url().includes('pair='), 'the one-time code leaves the address bar');
      await page.locator('#link-s.on').waitFor();
      await page.locator('#nudge:not([hidden])', { hasText: /有 \d+ 件事等你看一眼/ }).waitFor();
      await snap('0-start');
      if (scheme === 'light') {
        const before = await page.locator('#quote .q').textContent();
        await page.click('#quote');   // tap it: the next one
        await page.waitForFunction(b => document.querySelector('#quote .q').textContent !== b, before);
        // the assistant: a question about everything is answered at once, each thing with the way to it
        await page.fill('#ask', '有什么要我看的？');
        await page.click('#send');
        await page.locator('#chat .golink', { hasText: '记账小工具' }).first().waitFor();
        await page.locator('#chat .golink', { hasText: 'GitHub 上的改动等你合并' }).waitFor();   // a pull request to merge waits too
        assert.match(await page.locator('#chat .ai').last().textContent(), /2 个项目.*件事等你看一眼/);
        // a word naming a project goes to that project's coordinator
        await page.fill('#ask', '番茄钟怎么样了？');
        await page.click('#send');
        await page.locator('#chat .from', { hasText: '「番茄钟」的总管' }).waitFor();
        // something to do, with no project named: which project?
        await page.fill('#ask', '做一个记录喝水的小程序');
        await page.click('#send');
        await page.locator('#chat .pick', { hasText: '番茄钟' }).click();
        await page.locator('#chat .golink', { hasText: '记录喝水' }).waitFor();
        assert.deepEqual(app.log.at(-1), ['submit', '做一个记录喝水的小程序']);
        await snap('0b-assistant');
        await page.click('#new-chat');
        await page.locator('#start:not(.chatting) .quote').waitFor();
      }
      await page.click('#menu');
      await page.locator('#drawer:not([hidden])').waitFor();
      await page.locator('#link-p.on').waitFor();
      await page.locator('#project-list .card', { hasText: '番茄钟' }).waitFor();
      assert.match(await page.locator('#project-list .card').first().textContent(), /记账小工具电脑上打开的/);
      assert.match(await page.locator('#now').textContent(), /有 \d+ 件事等你看一眼/);
      await snap('0-projects');
      await page.locator('#project-list .card', { hasText: '记账小工具' }).click();
      await page.locator('#home').waitFor();
      await page.locator('#link.on').waitFor();
      // each request: your words, and under them a thin receipt of where it stands (the request is not said twice)
      const receipt = text => page.locator('#list .turn', { has: page.locator('.me', { hasText: text }) }).locator('.receipt');
      await receipt('做一个记账小工具').waitFor();
      assert.equal(await page.locator('#list .tcard').count(), 0);
      assert.equal(await page.locator('#project').textContent(), '记账小工具');
      await snap('1-home');
      const other = await context.newPage();
      other.on('pageerror', e => errors.push(e.message));
      await checkProjectChoices(other, new URL(page.url()).origin, link, app, scheme, snap);
      await other.close();

      if (scheme === 'light') {
        await page.fill('#ask', '加一个导出 Excel 的按钮');
        await page.click('#send');
        await receipt('导出 Excel').waitFor();
        assert.deepEqual(app.log.at(-1), ['submit', '加一个导出 Excel 的按钮']);
        // a question: what you asked shows at once with the dots, then the coordinator's answer under it, in the conversation
        await page.fill('#ask', '现在做到哪了？');
        await page.click('#send');
        await page.locator('#list .turn[data-id="asking"] .typing').waitFor();
        await page.locator('#list .ai', { hasText: '大纲写好了，等你确认开工' }).waitFor();
        await page.waitForFunction(() => !document.querySelector('#list .turn[data-id="asking"]'));
        assert.equal(await page.locator('#list .me', { hasText: '现在做到哪了？' }).count(), 1, 'said once');
        const order = await page.locator('#list .turn').evaluateAll(t => t.map(x => x.textContent));
        assert.ok(order.findIndex(t => t.includes('导出 Excel')) < order.findIndex(t => t.includes('现在做到哪了')), order.join('|'));
        assert.ok(!(await page.locator('#toast').textContent()).includes('大纲写好了'), 'not a toast');
        assert.match(await receipt('记账小工具，能记').textContent(), /大纲写好了，等你确认开工/);
        await snap('1b-asked');
      }

      await receipt('做一个记账小工具').click();   // the receipt becomes the thread's pill
      await page.locator('#detail.open').waitFor();
      await page.locator('.dcard .q', { hasText: '按第 2 版大纲开工？' }).waitFor();
      if (scheme === 'light') assert.equal((await page.locator('#pill-count').textContent()).trim(), '3 个模块');
      assert.ok(!(await page.locator('#stream').textContent()).includes('[object'), 'questions read as words');
      await snap('2-outline');
      // a module opens its own page (read only), like a thread in a Claude app project
      await page.locator(scheme === 'light' ? '.mods .head' : '.checklist button', { hasText: '记一笔' }).click();
      await page.locator('#module.open').waitFor();
      await page.locator('#module-body .who', { hasText: 'Claude · sonnet' }).waitFor();
      assert.match(await page.locator('#module-body').textContent(), /EntryForm 组件/);
      assert.equal(await page.locator('#module-body button.opt, #module-body .judge').count(), 0, 'no decisions on a module page');
      await snap('2b-module');
      await page.click('#module-back');
      await page.waitForFunction(() => !document.querySelector('#module').classList.contains('open'));

      await page.click('#pill');
      await page.locator('#plan:not([hidden])').waitFor();
      await snap('3-plan-open');
      await page.click('#plan-close');
      await page.locator('#plan').waitFor({ state: 'hidden' });

      if (scheme === 'light') {
        await page.fill('#say', '图表改成柱状图');
        await page.click('#say-send');
        await page.waitForFunction(() => document.querySelector('#toast').textContent.includes('改大纲'));
        assert.deepEqual(app.log.at(-1), ['revise', 'r1', '图表改成柱状图']);

        await page.locator('.opt', { hasText: '确认，按这一版开工' }).click();
        await page.locator('#confirm:not([hidden])').waitFor();
        assert.match(await page.locator('#confirm-words').textContent(), /Claude 写代码/);
        // the same three scopes as the computer's dialog; "until done" is explained once more, as on the computer
        assert.deepEqual(await page.locator('#confirm-choices button').allTextContents(),
          ['开工（这个项目 7 天内不再问）', '开工（这条需求做完为止）', '开工（先做 2 小时）']);
        await snap('4-confirm');
        await page.locator('#confirm-choices button', { hasText: '这条需求做完为止' }).click();
        await page.locator('#confirm-title', { hasText: '这条需求做完为止' }).waitFor();
        await page.locator('#confirm:not([hidden])').waitFor();
        await page.click('#confirm-yes');
        await page.locator('.dcard .q', { hasText: '做好了，按这几条验收一下' }).waitFor();
        assert.deepEqual(app.log.find(l => l[0] === 'approve'), ['approve', 'r1', 2, 'request']);
        assert.equal((await page.locator('#pill-count').textContent()).trim(), '1/3');
        assert.equal(await page.locator('.checklist li.is-done').count(), 1, 'done modules are struck through');

        await page.locator('.judge .ok').first().click();
        await page.locator('.crow .yes').first().waitFor();
        await page.locator('.judge button', { hasText: '不对' }).first().click();
        await page.locator('#confirm:not([hidden])').waitFor();
        await page.fill('#confirm-note', '左滑没反应');
        await page.click('#confirm-yes');
        await page.locator('.crow .no').first().waitFor();
        assert.deepEqual(app.log.filter(l => l[0] === 'decide'), [['decide', 1, 1, true, null], ['decide', 1, 2, false, '左滑没反应']]);
      }
      await snap('5-work');
      await page.click('#pill');
      await page.locator('#plan:not([hidden])').waitFor();
      await snap('6-plan-work');
      // from the pill's card into a done module: what happened, step by step
      await page.locator('#plan-list button', { hasText: '记一笔' }).click();
      await page.locator('#module.open').waitFor();
      await page.locator('#module-body .log li', { hasText: '检查通过' }).waitFor();
      await snap('8-module-done');
      await page.click('#module-back');
      await page.waitForFunction(() => !document.querySelector('#module').classList.contains('open'));
      // a module that waits for the user sends them back to the card on the request's page
      await page.locator('.checklist button', { hasText: '账本列表' }).click();
      await page.locator('#module .go').waitFor();
      await page.locator('#module-body .shot.mobile img.in').waitFor();   // what the trial run saw, phone-sized first
      assert.equal(await page.locator('#module-body .shot').count(), 2);
      await snap('8b-module-shots');
      await page.click('#module .go');
      await page.waitForFunction(() => !document.querySelector('#module').classList.contains('open'));

      // the round button at the top right: the overview, every module grouped by where it stands; a module opens from there, and
      // "回到主页面处理" closes both pages at once
      await page.click('#more');
      await page.locator('#overview.open').waitFor();
      const heads = await page.locator('#overview-body .ghead').allTextContents();
      assert.ok(heads.some(h => /^已完成 · 1/.test(h)), heads.join('|'));
      assert.ok(heads.some(h => /^(等你处理|正在做|还没开始) · /.test(h)), heads.join('|'));
      await snap('9-overview');
      // above the list, the request's office building, the computer's own drawing made smaller: a room per module, the gate with
      // a "!" while something waits; a tap on a room zooms into it, and from there its page opens
      const office = page.locator('#overview-office');
      await office.locator('.bd-room[data-index="1"][data-state="ask"]').waitFor();
      await office.locator('.bd-lobby .bd-alert').waitFor();
      const full = (await office.locator('.bd-view').boundingBox()).height;
      await office.locator('.bd-room[data-index="1"]').click();
      await office.getByRole('button', { name: '看全楼' }).waitFor();
      await page.waitForTimeout(450);
      assert.ok((await office.locator('.bd-view').boundingBox()).height > full, 'a room fills the width');
      await snap('9a-office-zoom');
      await office.getByRole('button', { name: '打开这个模块' }).click();
      await page.locator('#module.open').waitFor();
      await page.locator('#module-back').click();
      await page.waitForFunction(() => !document.querySelector('#module').classList.contains('open'));
      await office.getByRole('button', { name: '看全楼' }).click();
      await office.getByRole('button', { name: '看全楼' }).waitFor({ state: 'hidden' });
      await page.locator('#overview-body .orow', { hasText: '账本列表' }).click();
      await page.locator('#module.open').waitFor();
      await page.locator('#module-back').click();
      await page.waitForFunction(() => !document.querySelector('#module').classList.contains('open'));
      assert.ok(await page.locator('#overview.open').count(), 'back from a module lands on the overview');
      await page.locator('#overview-back').click();
      await page.waitForFunction(() => !document.querySelector('#overview').classList.contains('open'));
      assert.ok(await page.locator('#detail.open').count(), 'and back again on the request');

      // the computer goes away: the page keeps what it last saw and says so
      if (scheme === 'light') {
        await page.click('#back');
        await page.locator('#detail.open').waitFor({ state: 'detached' }).catch(() => {});
        await page.click('#to-projects');   // back to the first page, and through the drawer into the project again
        await page.locator('#start:not([hidden])').waitFor();
        await page.click('#menu');
        await page.locator('#project-list .card', { hasText: '记账小工具' }).click();
        await page.locator('#drawer').waitFor({ state: 'hidden' });
        await page.locator('#home:not([hidden])').waitFor();
        // the project's overview: every request by where it stands; one opens in the overview's place
        await page.click('#home-overview');
        await page.locator('#overview.open').waitFor();
        assert.match(await page.locator('#overview-body').textContent(), /正在做 · \d/);
        // 托管, the computer's one switch: the thumb moves at once, the computer is told
        assert.equal(await page.locator('.seg button.on').textContent(), '我盯着');
        await page.locator('.seg button', { hasText: '省心托管' }).click();
        await page.locator('.seg.at-1 button.on', { hasText: '省心托管' }).waitFor();
        await page.waitForFunction(() => document.querySelector('.hwords').textContent.includes('自己验收'));
        assert.deepEqual(app.log.at(-1), ['hands', 'easy']);
        await page.locator('#overview-body .orow', { hasText: '记账小工具' }).click();
        await page.locator('#detail.open').waitFor();
        await page.waitForFunction(() => !document.querySelector('#overview').classList.contains('open'));
        await page.click('#back');
        await page.waitForFunction(() => !document.querySelector('#detail').classList.contains('open'));
        assert.ok(await page.locator('#home:not([hidden])').count(), 'back from it lands on the project, not the overview');
        // a project on GitHub: the finished request's pull request waits for 合并, which the phone can do after its own confirm
        await receipt('把首页的按钮改成圆角').click();
        await page.locator('#detail.open').waitFor();
        await page.locator('.dcard .q', { hasText: 'GitHub 上开好了合并请求 #4' }).waitFor();
        await snap('10-github-merge');
        await page.locator('.opt', { hasText: '合并' }).click();
        await page.locator('#confirm:not([hidden])').waitFor();
        assert.match(await page.locator('#confirm-words').textContent(), /修改 src\/button\.css/);
        await page.click('#confirm-yes');
        await page.locator('.ai p', { hasText: '已合并进 GitHub 上的「main」' }).waitFor();
        assert.deepEqual(app.log.at(-1), ['merge', 'r0']);
        await page.click('#back');
        await page.waitForFunction(() => !document.querySelector('#detail').classList.contains('open'));
        await link.stop();
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.locator('#link.off').waitFor();
        assert.match(await page.locator('#link').textContent(), /电脑不在线/);
        await page.fill('#ask', '电脑不在时写的需求');
        await page.click('#send');
        await page.locator('#queued:not([hidden])').waitFor();
        await snap('7-offline');
        await link.start(0, '127.0.0.1').catch(() => {});
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('phone e2e: ok');
  } finally {
    await browser.close();
    await link.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });

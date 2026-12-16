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
const { buildingBrief, experimentCard } = require('../src/neighborhood');
const { districtView } = require('../src/attention');
const { PhoneLink, projectId, requestView } = require('../src/phone');
// a 2 x 2 grey picture, for the trial run's screenshots
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAAAAABX3VL4AAAADklEQVR4nGO4c+cOAwMAEYgDsTlFrIsAAAAASUVORK5CYII=';

function fakeApp() {
  const log = [];
  const answer = Promise.withResolvers();
  const seen = {};
  const requests = [
    { id: 'r1', text: '做一个记账小工具，能记每天花了多少钱，月底看图表', outline: { versions: 2, approved: false }, work: null },
    { id: 'r0', text: '把首页的按钮改成圆角', outline: { versions: 1, approved: true }, work: { done: 2, total: 2, finished: true, applied: true },
      pr: { state: 'open', number: 4 } },   // a project on GitHub: its pull request waits for 合并
  ];
  const outline = {
    goal: '一个手机上也能用的小账本：随手记一笔，月底自动出图表。',
    modules: [
      { name: '记一笔', what: '输入金额、类别和备注，保存到本机。', criteria: [{ text: '填好金额点保存，列表里马上出现这一笔' }],
        dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } },
        parts: [{ name: 'EntryForm 组件', what: '填一笔的表单' }, { name: 'saveEntry()', what: '保存到本机' }], folder: 'entry' },
      { name: '账本列表', what: '按天分组显示每一笔，可以删除。', criteria: [{ text: '按日期从新到旧排列' }, { text: '左滑可以删除一笔' }],
        dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } } },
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
  const experiment = { id: 'q2', text: '比较两种专注时长', work: null };
  const experimentState = { request: 'q2', goal: experiment.text, status: 'waiting', ask: { kind: 'choose' },
    roadmap: { thresholds: [{ key: 'reward', label: '平均奖励', op: '>=', target: 8, unit: '分' }] },
    rounds: [{ n: 2, title: '测量专注时长', step: 'decided', verdict: [{ key: 'reward', value: 9 }],
      data: { curves: { reward: [[1, 4], [2, 9]] } },
      conclusion: { options: [{ title: '试 20 分钟', what: '缩短专注时长' }], recommended: 0 } }] };
  // the chat room (2026-12-13): what was said to the lab floor itself, and a 递单 to it that waits for you, between the 总管's words
  const T = 1795000000000;
  const room = { ticketDone: false };
  const labChat = [{ id: 'lc1', role: 'user', text: '先跑一轮基线', at: T + 60e3 }, { id: 'lc2', role: 'floor', text: '基线跑完了，平均奖励 4 分', at: T + 180e3, who: 'Claude' }];
  function briefFor(folder, items) {
    const floors = [{ id: 'ground', level: 1, name: '建造层', template: 'build', state: 'active', requests: items.filter(r => r !== experiment).map(r => r.id) }];
    if (folder === '/tmp/y') floors.push({ id: 'lab', level: 2, name: '实验室', template: 'research', state: 'active', requests: ['q2'], goal: '比较两种专注时长', chat: labChat },
      { id: 'later', level: 3, name: '实验报告', template: 'build', state: 'shell', requests: [], goal: '整理结论' });
    const brief = buildingBrief({ floors, views: items.map(item => requestView(item)), research: () => experimentState,
      running: id => id === 'q1' || (id === 'r1' && work?.live) });
    // floor-actions.js enrich: the 递单 of each floor
    brief.floors = brief.floors.map(f => f.id !== 'lab' ? f : { ...f, tickets: [{ id: 'tk1', from: 'ground', to: 'lab', kind: 'ask', text: '请帮忙跑一组对照',
      why: '对照组还没跑，结论站不住', status: room.ticketDone ? 'running' : 'open', at: T + 120e3, ...(room.ticketDone ? {} : { needsUser: true }) }] });
    return brief;
  }
  const app = {
    room,
    answerQuestion: answer.resolve,
    log, briefFor,
    researchRoom: () => experimentCard(experimentState),
    answerResearch: (folder, id, version, option) => { assert.equal(version, experimentCard(experimentState).version); log.push(['experiment', folder, id, option]); experimentState.ask = null; },
    ownsRequest: async (folder, id) => (await app.listRequests(folder)).some(r => r.id === id),
    appState: async () => ({ project: { name: '记账小工具', folder: '/tmp/x' }, seen,
      budget: { reached: true, spent: 50, limit: 50, pending: [{ label: '调研报告', id:'test-payment', amount: 2, words: '仅本次放行' }] },
      working: [{ request: 'q1' }, ...(work && work.live ? [{ request: 'r1' }] : [])], handsOff }),
    attentionSeen: async ids => {
      const projects = await app.listProjects(), state = await app.appState();
      for (const id of districtView(projects, state).ids) if (ids.includes(id)) seen[id] = true;
      return districtView(projects, state);
    },
    listProjects: async () => [{ folder: '/tmp/x', name: '记账小工具', current: true, items: requests, brief: briefFor('/tmp/x', requests) },
      { folder: '/tmp/y', name: '番茄钟', current: false, items: [tomato, experiment], brief: briefFor('/tmp/y', [tomato, experiment]) }],
    listRequests: async folder => folder === '/tmp/y' ? [tomato, experiment] : requests.slice().reverse(),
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
            dispatch: { write: { provider: 'claude', model: 'sonnet' }, review: { provider: 'codex', model: 'gpt-6.2-sol' } },
            professional: { summary: '记下后能找回。', files:['items.js'], added:'POST /items', changed:'无', removed:'无', covered:'返回 id', uncovered:'并发未测', diff:'+ const id = 1;', shortened:false, pr:null },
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
    officeAction: async (name, b) => { log.push(['office', name, b.ticket, b.approve]); if (name === 'ticket-decide') room.ticketDone = true; return {}; },
    sendCoordinator: async (text, folder, floor) => {
      log.push(['coordinator', text, floor || null]);
      if (floor) return { created: null, reply: '' };   // floor-talk.js answers in that floor's chat
      if (!/[？?]$/.test(text)) return { created: await app.submitRequest(text), reply: '' };
      messages.push({ id: 'c-' + messages.length, role: 'user', text, at: Date.now() });
      await answer.promise;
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
    await require('./district-street')(browser);
    for (const scheme of shots ? ['light', 'dark'] : ['light']) {
      const context = await browser.newContext({ ...devices['iPhone 13'], colorScheme: scheme });
      await context.addInitScript(() => {
        const clear = CanvasRenderingContext2D.prototype.clearRect;
        window.cityDraws = 0;
        CanvasRenderingContext2D.prototype.clearRect = function (...args) {
          if (this.canvas.closest('.city-dialog,.city-host')) window.cityDraws++;
          return clear.apply(this, args);
        };
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text())   // the computer away on purpose
        && !(/403/.test(m.text()) && /\/api\/ticket-decide$/.test(m.location().url))) errors.push(m.text() + ' ' + m.location().url); });   // 同意 without the start permission, on purpose
      const snap = async (name, target = page) => { if (shots) { await target.waitForTimeout(650); await target.screenshot({ path: path.join(shots, scheme + '-' + name + '.png') }); } };
      // The project page is one chat room (2026-12-13), as on the computer: the 总管's words and every floor's in one stream, a
      // face per floor that puts its @ in the box, the computer's own @ picker and decision cards, 现场 pulled up from the bottom.
      const chatRoom = async () => {
        app.room.ticketDone = false;
        await page.fill('#ask', '');
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.locator('#list [data-id="fc:lab:lc2"]').waitFor();
        const order = await page.locator('#list > [data-id]').evaluateAll(n => n.map(x => x.dataset.id));
        const at = id => order.indexOf(id);
        assert.ok(at('c-tomato') >= 0 && at('c-tomato') < at('fc:lab:lc1') && at('fc:lab:lc1') < at('ticket:tk1') && at('ticket:tk1') < at('fc:lab:lc2'), order.join(' '));
        assert.match(await page.locator('#list [data-id="fc:lab:lc1"] .me').innerText(), /^@2F实验室 先跑一轮基线/);
        // the faces: tap one, its @ goes at the start of the box; tap again, off
        const face = page.locator('#members [data-face="lab"]');
        await face.click();
        assert.equal(await page.inputValue('#ask'), '@2F实验室 ');
        assert.equal(await face.getAttribute('aria-pressed'), 'true');
        await face.click();
        assert.equal(await page.inputValue('#ask'), '');
        // typing @ at the start lists who is in the room (the computer's picker), filtered by what follows
        await page.locator('#ask').pressSequentially('@实验');
        await page.locator('.mention-pop:not([hidden]) .mention-item', { hasText: '实验室' }).first().click();
        assert.equal(await page.inputValue('#ask'), '@2F实验室 ');
        await page.locator('#ask').pressSequentially('再跑一轮');
        await page.click('#send');
        await page.waitForFunction(() => document.querySelector('#ask').value === '@2F实验室 ');   // the @ stays, as on the computer
        assert.deepEqual(app.log.filter(x => x[0] === 'coordinator').at(-1), ['coordinator', '再跑一轮', 'lab']);
        await snap('room-1-stream');
        // 现场: the floor the box's @ names, with its requests
        await page.click('#scene-peek');
        await page.locator('#scene.open [data-scene-floor="lab"]').waitFor();
        await page.waitForTimeout(450);
        await snap('room-3-scene');
        await page.click('#scene-close');
        await page.locator('#scene').waitFor({ state: 'hidden' });
        // a 递单 waiting for you is the computer's decision card; without the start permission 同意 needs the computer
        link.allowStart = false;
        const ticket = page.locator('#list [data-id="ticket:tk1"]');
        await ticket.getByRole('button', { name: /同意，去做/ }).click();
        await ticket.locator('.m-computer-only').waitFor();
        assert.ok(!app.log.some(x => x[0] === 'office'), 'nothing changed on the computer');
        link.allowStart = true;
        await ticket.getByRole('button', { name: /同意，去做/ }).click();
        await page.waitForFunction(() => document.querySelector('#list [data-id="ticket:tk1"] .decision-option.chosen') || document.querySelector('#list [data-id="handoff:tk1"]'));
        await snap('room-2-card');
        assert.deepEqual(app.log.filter(x => x[0] === 'office').at(-1), ['office', 'ticket-decide', 'tk1', true]);
        // once the computer has it, the card becomes a quiet line; tapped, the whole of it rises from the bottom
        await page.locator('#list [data-read="handoff:tk1"]').click();
        await page.locator('#reader.open').getByText('请帮忙跑一组对照').waitFor();
        await page.click('#sheet-veil', { position: { x: 20, y: 20 } });
        await page.locator('#reader').waitFor({ state: 'hidden' });
        app.log.splice(0, app.log.length, ...app.log.filter(x => x[0] !== 'office'));
      };

      await page.goto(link.pairing().url);
      // the first page: the neighborhood, one quiet line for what waits, and the box (the project assistant); the projects are in a drawer
      await page.locator('#start:not([hidden]) .city-preview').waitFor();
      await page.locator('#nudge:not([hidden])').click();
      const bulletin = page.locator('dialog[open] .city-card');
      const global = bulletin.locator('[data-project="district"]');
      await global.getByText('本月花钱已到上限，请查看预算').waitFor();
      assert.match(await global.innerText(), /¥2[\s\S]*调研报告/);
      assert.match(await global.innerText(), /请在电脑上处理/);
      assert.equal(await global.locator('button').count(),0);
      assert.match(await page.locator('#nudge').innerText(),new RegExp((await bulletin.locator('[data-entry]').count())+' 件事'));
      await page.getByRole('button',{name:'收起',exact:true}).click();
      assert.ok(!page.url().includes('pair='), 'the one-time code leaves the address bar');
      await page.locator('#link-s.on').waitFor();
      await page.locator('#nudge:not([hidden])', { hasText: /有 \d+ 件事等你看一眼/ }).waitFor();
      await snap('0-start');
      if (scheme === 'light') {
        await page.click('.city-preview');
        const city = page.getByRole('dialog', { name: '我的小区' });
        await city.waitFor();
        // (2026-12-02) the guard and the cleaner only walk the street: pictures, not buttons
        await city.locator('.city-guard').waitFor();
        assert.deepEqual(await city.locator('.city-guard, .city-cleaner').evaluateAll(ns => ns.map(n => n.tagName)), ['SPAN', 'SPAN']);
        await city.locator('.city-flag[title^="番茄钟"]').click();
        assert.match(await page.locator(':focus').innerText(), /番茄钟/);
        await snap('小区公告栏');
        await city.getByRole('button',{name:'收起卡片'}).click();
        const address = city.locator('.city-address', { hasText: '番茄钟' });
        await address.locator('summary').click();
        const canvas = city.locator('canvas'), rect = await canvas.boundingBox();
        const frame = () => canvas.evaluate(c => c.toDataURL());
        const before = await frame();
        await page.mouse.move(rect.x + 10, rect.y + 60);
        await page.mouse.down(); await page.mouse.move(rect.x + 100, rect.y + 60, { steps: 6 }); await page.mouse.up();
        await page.waitForFunction(frame => document.querySelector('dialog canvas').toDataURL() !== frame, before);
        assert.equal(await city.isVisible(), true, 'orbiting does not open a building');
        await page.emulateMedia({ reducedMotion: 'reduce' });
        await page.waitForFunction(() => !document.querySelector('.city-hint').textContent.includes('旋转'));
        const staticFrame = await frame();
        await page.mouse.move(rect.x + 10, rect.y + 60); await page.mouse.down();
        await page.mouse.move(rect.x + 80, rect.y + 60); await page.mouse.up();
        assert.equal(await frame(), staticFrame, 'reduced motion keeps the view still during a drag');
        const draws = await page.evaluate(() => window.cityDraws);
        await page.waitForTimeout(250);
        assert.equal(await page.evaluate(() => window.cityDraws), draws, 'idle map draws no frames');
        await page.emulateMedia({ reducedMotion: 'no-preference' });
        await page.mouse.move(rect.x + 100, rect.y + 60); await page.mouse.down();
        await page.mouse.move(rect.x + 10, rect.y + 60, { steps: 4 }); await page.mouse.up();
        await snap('0a-neighborhood');
        await address.getByRole('button', { name: /2 楼 · 实验室/ }).click();
        await page.locator('#experiment-charts .rs-target').waitFor({ state: 'attached' });
        await page.getByRole('img', { name: '奖励曲线，最近几轮叠在一起' }).waitFor();
        assert.equal(await page.locator('#experiment-charts .rs-series').count(), 1);
        await page.locator('#experiment-charts svg').first().evaluate(svg => { window.shownThreshold = svg; });
        assert.ok(await page.locator('#experiment-charts').evaluate(el => el.scrollWidth <= el.clientWidth));
        assert.match(await page.locator('#experiment-charts').innerText(), /门槛 ≥ 8 分/);
        await page.getByRole('button', { name: /试 20 分钟/ }).click();
        await page.waitForFunction(() => !document.querySelector('[data-experiment]'));
        assert.deepEqual(app.log.at(-1), ['experiment', '/tmp/y', 'q2', 0]);
        assert.equal(await page.evaluate(() => window.shownThreshold === document.querySelector('#experiment-charts svg')), true);
        await page.click('#back'); await page.locator('#detail.open').waitFor({ state: 'hidden' });
        await page.click('#to-projects'); await city.waitFor();
        // Tap the front of the lit office in the model itself, after rotating it. Only the tomato project's ground floor is running.
        await city.evaluate(el => Promise.all(el.getAnimations().map(a => a.finished)));
        const litWindow = await canvas.evaluate(c => {
          const bytes = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
          const r = c.getBoundingClientRect();
          const lit = (x,y) => { const i = 4 * (y*c.width+x); return bytes[i] === 246 && bytes[i+1] === 211 && bytes[i+2] === 140; };
          for (let y = 3; y < c.height-3; y++) for (let x = 3; x < c.width-3; x++) {
            if (lit(x,y) && lit(x-3,y) && lit(x+3,y) && lit(x,y-3) && lit(x,y+3)) {
              const pos = { x: r.x + (x+.5)*r.width/c.width, y: r.y + (y+.5)*r.height/c.height };
              if (document.elementFromPoint(pos.x,pos.y) === c) return pos;
            }
          }
        });
        assert.ok(litWindow, 'an active floor has lit windows');
        await page.mouse.click(litWindow.x, litWindow.y);
        // one chat room (2026-12-13): a floor is an @ in the box, not a page of its own; its face at the top is ringed
        assert.match(await page.inputValue('#ask'), /^@1F建造层 /, await page.locator('body').innerText());
        assert.equal(await page.locator('#floor-office').count(), 0, 'no second way into a floor\'s chat');
        await page.locator('#detail.open').waitFor();
        assert.match(await page.locator('#project').textContent(), /番茄钟/);
        await page.click('#back'); await page.locator('#detail.open').waitFor({ state: 'hidden' });
        await chatRoom();
        await page.click('#to-projects'); await city.waitFor();
        await city.getByRole('button', { name: '收起' }).click();
        // the assistant: a question about everything is answered at once, each thing with the way to it
        await page.fill('#ask', '有什么要我看的？');
        await page.click('#send');
        await page.locator('#chat .golink', { hasText: '记账小工具' }).first().waitFor();
        await page.locator('#chat .golink', { hasText: 'GitHub 上的改动等你合并' }).waitFor();   // a pull request to merge waits too
        assert.match(await page.locator('#chat .ai').last().textContent(), /2 个项目.*件事等你看一眼/);
        // a word naming a project goes to that project's coordinator
        await page.fill('#ask', '番茄钟怎么样了？');
        await page.click('#send');
        await page.locator('#chat .ai', { hasText: /「番茄钟」.*2 楼 · 实验室/ }).waitFor();
        // something to do, with no project named: which project?
        await page.fill('#ask', '做一个记录喝水的小程序');
        await page.click('#send');
        await page.locator('#chat .pick', { hasText: '番茄钟' }).click();
        await page.locator('#chat .golink', { hasText: '记录喝水' }).waitFor();
        assert.deepEqual(app.log.at(-1), ['submit', '做一个记录喝水的小程序']);
        await snap('0b-assistant');
        await page.click('#new-chat');
        await page.locator('#start:not(.chatting) .city-preview').waitFor();
        // A desktop idea is resumed on the paired phone, with the same card and no new attention entry.
        const {IdeaInbox} = require('../src/idea-inbox');
        const {Experts} = require('../src/experts');
        const experts = new Experts(path.join(dir,'experts.json'));
        const inbox = new IdeaInbox(path.join(dir,'ideas.json'),{experts,vault:()=>null,projects:async()=>[],model:async()=>({output:'<<<IDEA_JSON\n'+JSON.stringify({kind:'idea',title:'喝水记录',reply:'我猜你想先自己记录，看看一天喝了多少，对吗？',
          facts:{problem:{value:'记录喝水',quote:'记录喝水'}}, guesses:{who:'你自己',first:'记录一杯水',success:['看到一天喝水记录'],skip:'暂不做提醒'},
          accept:{mode:'delegate',fields:['who','first','success','skip'],quote:'你定吧'}})+'\nIDEA_JSON>>>'})});
        const desktop = await inbox.turn({text:'想做个记录喝水的东西'});
        app.guideIdea = input=>inbox.turn(input);
        app.ideas = (action,scope,ref)=>inbox.act(action,scope,ref);
        await page.click('#home-ideas');
        const box = page.getByRole('dialog',{name:'灵感箱'});
        await box.getByRole('button',{name:/喝水/}).click();
        await box.getByRole('button',{name:'接着聊'}).click();
        await page.fill('#ask','你定吧');
        await page.click('#send');
        // The resumed turn can already show the same button. Check the reply to this new message.
        const reply = page.locator('#chat .turn:has(.me:text-is("你定吧")) ~ .turn');
        await reply.getByRole('button', { name: '建成项目', exact: true }).waitFor();
        assert.equal(inbox.list().length,1);
        assert.equal(inbox.list()[0].id,desktop.card.id);
        assert.match(inbox.list()[0].known,/总管定的，可改/);
        await page.click('#new-chat');
      }
      await page.click('#menu');
      await page.locator('#drawer:not([hidden])').waitFor();
      await page.locator('#link-p.on').waitFor();
      await page.locator('#project-list .prow', { hasText: '番茄钟' }).waitFor();
      // projects fall into sections (等你处理 first) once there is more than one kind; a section folds and opens again
      const groupHeads = page.locator('#project-list .pgroup-head');
      if (await groupHeads.count()) {
        const firstGroup = await groupHeads.first().textContent();
        assert.match(firstGroup, /^(等你处理|在做) · \d+/);
        await groupHeads.first().click();
        await page.locator('#project-list .pgroup.closed').waitFor();
        await page.locator('#project-list .pgroup-head', { hasText: firstGroup }).click();
        await page.locator('#project-list .pgroup.closed').waitFor({ state: 'detached' });
      }
      assert.match(await page.locator('#project-list .prow', { hasText: '记账小工具' }).textContent(), /电脑上打开的/);
      assert.match(await page.locator('#now').textContent(), /有 \d+ 件事等你看一眼/);
      await snap('0-projects');
      await page.locator('#project-list .prow', { hasText: '记账小工具' }).click();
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
        // The coordinator's live status appears with the question until its answer arrives.
        await page.fill('#ask', '现在做到哪了？');
        await page.click('#send');
        try {
          await page.locator('#list .turn[data-id="asking"]').getByRole('status').filter({ hasText: '正在' }).waitFor();
        } finally { app.answerQuestion(); }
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
      if (scheme === 'light') {
        await page.evaluate(() => {
          const swipe = (type, x) => {
            const touch = new Touch({ identifier: 1, target: document.querySelector('#detail'), clientX: x, clientY: 200 });
            document.dispatchEvent(new TouchEvent(type, { touches: [touch], changedTouches: [touch], bubbles: true }));
          };
          swipe('touchstart', 4); swipe('touchmove', 160); swipe('touchcancel', 160);
        });
        assert.equal(await page.locator('#detail.open').count(), 1, 'an interrupted edge swipe stays in the request');
        await page.click('#back');
        await receipt('做一个记账小工具').evaluate(b => b.click());
        await page.waitForTimeout(330);
        assert.equal(await page.locator('#detail.open').count(), 1, 'an earlier exit cannot hide the reopened request');
        assert.equal(await page.locator('.morph-ghost').count(), 0);
      }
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
      const technical = page.locator('#module-body .professional-report');
      await technical.getByText('并发未测').waitFor();
      assert.equal(await technical.locator('pre').isVisible(), false);
      await technical.getByText('查看 diff').click();
      await technical.getByText('+ const id = 1;').waitFor();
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
        await page.locator('#project-list .prow', { hasText: '记账小工具' }).click();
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
        // The project coordinator's card shares desktop data; confirmation needs start permission and opens its request.
        const previousMessages = app.listMessages;
        const project = projectId('/tmp/x');
        const card = { id: 'project-incoming', version: 1, scope: project, kind: 'project', prepared: true,
          title: '接手喝水记录', status: 'open', ready: true, missing: [], action: '确认项目卡，交给规划',
          seed: { who: '自己', core: '记录每天喝水量', success: '能看每日总量' } };
        app.listMessages = async folder => [...await previousMessages(folder), ...(folder === '/tmp/x'
          ? [{ id: 'project-card-message', role: 'coordinator', text: '我已接到原话，项目卡整理好了。', at: Date.now(), projectCard: card }] : [])];
        app.folderFor = id => id === project ? '/tmp/x' : id === projectId('/tmp/y') ? '/tmp/y' : null;
        app.ideas = async (action, scope, ref) => {
          assert.deepEqual([action, scope, ref], ['confirm', project, { id: card.id, version: card.version }]);
          card.status = 'grown'; card.ready = false; card.version++;
          app.log.push(['project-card', scope, ref.id]);
          return { project, name: card.title, request: 'r1' };
        };
        link.allowStart = false;
        link.notify('messages');
        const intake = page.locator('#list .project-intake');
        await intake.getByText('能看每日总量', { exact: true }).waitFor();
        assert.equal(await intake.locator('button').isEnabled(), false);
        await intake.getByText(/请在电脑上确认/).waitFor();
        link.allowStart = true;
        link.notify('messages');
        await page.waitForFunction(() => !document.querySelector('#list [data-project-intake]').disabled);
        await intake.locator('button').click();
        await page.locator('#detail.open').waitFor();
        assert.deepEqual(app.log.at(-1), ['project-card', project, card.id]);
        await page.click('#back');
        await page.waitForFunction(() => !document.querySelector('#detail').classList.contains('open'));
        await intake.getByText('已交给规划', { exact: true }).waitFor();
        assert.equal(await intake.locator('button').count(), 0);
        const port = Number(new URL(page.url()).port);
        await link.stop();
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.locator('#link.off').waitFor();
        assert.match(await page.locator('#link').textContent(), /电脑不在线/);
        await page.fill('#ask', '@1F建造层 电脑不在时写的需求');
        await page.click('#send');
        await page.locator('#queued:not([hidden])').waitFor();
        assert.match(await page.locator('#list .turn:last-child .me').innerText(), /^@1F建造层 电脑不在时写的需求/);
        await snap('7-offline');
        await link.start(port, '127.0.0.1');
        // back: the sentence goes to that floor, once
        await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        await page.locator('#queued').waitFor({ state: 'hidden' });
        await page.waitForTimeout(300);
        assert.equal(app.log.filter(x => x[0] === 'coordinator' && x[1] === '电脑不在时写的需求').length, 1);
        assert.deepEqual(app.log.filter(x => x[0] === 'coordinator').at(-1), ['coordinator', '电脑不在时写的需求', 'ground']);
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

'use strict';
// The phone's survey/writing report page and a stuck research round, in a real phone-sized Chromium against the real phone link
// (src/phone.js) with a fake computer behind it: the report shows its chapters, the 递单 it waits on and who took over; a step
// that stopped on an error is tried again, a line is added, one chapter is rewritten; a stuck round is tried again with a line.
// With SHOTS=<folder> it saves screenshots (light and dark).
//
//     node test/phone-report-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const { buildingBrief, experimentCard, answerExperiment } = require('../src/neighborhood');
const { PhoneLink, projectId, requestView } = require('../src/phone');

const FOLDER = '/tmp/tita';
function fakeApp() {
  const log = [];
  const requests = [
    { id: 's1', text: '调研机器人强化学习里温度参数的最新做法', outline: { versions: 0, approved: false }, work: null },
    { id: 'w1', text: '把实验结果写成一篇论文', outline: { versions: 0, approved: false }, work: null },
    { id: 'x1', text: '温度方向：找到更稳的温度调度', outline: { versions: 0, approved: false }, work: null },
    { id: 's2', text: '查找温度调度的对照研究' },
  ];
  const docs = {
    s2: { template: 'survey', status: 'waiting', step: 'draft', deep: { by: 'gemini-member', status: 'waiting', memberState: 'running' } },
    s1: { request: 's1', template: 'survey', goal: requests[0].text, status: 'waiting', step: 'review', error: '复核的 AI 这次超时了，没有交回结论',
      handoff: '', relays: [{ at: 2, step: '复核', from: 'deepseek', to: 'antigravity', reason: '额度用完' }], userNotes: [], waitingTickets: [] },
    w1: { request: 'w1', template: 'writing', goal: requests[1].text, status: 'waiting', step: 'draft',
      paper: { title: '自适应温度让四足机器人走得更稳', evidence: { facts: { F1: '0.93' } }, sections: [
        { title: '引言', body: '四足机器人在复杂地形上的稳定性仍是难题。\n我们提出一种自适应温度调度，成功率达到 {{F1}} [[S1]]。', author: 'claude', reviewer: 'codex' },
        { title: '方法', body: '温度随策略熵自动调整，不再手动设定。', author: 'claude', reviewer: 'codex', relayed: true },
        { title: '实验', body: '在三种地形上各跑 5 个随机种子。', proof: { decision: 'REVIEW', results: [] } },
        { title: '结论', body: '' },
      ] }, waitingTickets: [{ id: 't1', to: 'lab', toName: '研究层', text: '补一组不带经验回放的对照实验，写进实验一章', needsUser: true }] },
  };
  const stuck = { request: 'x1', folder: FOLDER, goal: requests[2].text, status: 'waiting', ask: { kind: 'stuck', words: '训练命令报错：找不到数据集 /Users/someone/tita/data/v1.npz' },
    roadmap: { thresholds: [{ key: 'reward', label: '平均奖励', op: '>=', target: 8, unit: '分' }] },
    rounds: [{ n: 3, title: '换成自适应温度', step: 'stuck', stuckAt: 'run' }] };
  const engine = { get: () => stuck, machineStore: { get: () => null },
    retry: (id, input) => { log.push(['retry', id, input]); stuck.ask = null; stuck.status = 'running'; }, choose() {}, resume() {} };
  function briefFor(folder, items) {
    const floors = [
      { id: 'look', level: 1, name: '调研层', template: 'survey', state: 'active', requests: ['s1', 's2'] },
      { id: 'lab', level: 2, name: '研究层', template: 'research', state: 'active', requests: ['x1'] },
      { id: 'pen', level: 3, name: '写作层', template: 'writing', state: 'active', requests: ['w1'] },
    ];
    return buildingBrief({ floors, views: items.map(item => requestView(item)), research: () => stuck, document: id => docs[id], running: () => false });
  }
  const app = {
    log, briefFor,
    appState: async () => ({ project: { name: 'tita', folder: FOLDER }, working: [], handsOff: 'watch' }),
    listProjects: async () => [{ folder: FOLDER, name: 'tita', current: true, items: requests, brief: briefFor(FOLDER, requests) }],
    listRequests: async () => requests.slice().reverse(),
    ownsRequest: async (f, id) => requests.some(r => r.id === id),
    researchRoom: () => experimentCard(stuck),
    answerResearch: (folder, id, version, option) => answerExperiment(engine, folder, id, version, option),
    officeAction: async (name, body) => {
      log.push([name, body]);
      if (name === 'ticket-decide') { docs.w1.waitingTickets = [{ ...docs.w1.waitingTickets[0], needsUser: false, decision: '研究层接下了，跑完自动交回' }]; return { ok: true }; }
      const d = docs[body.request];
      if (body.action === 'start') { d.error = null; d.status = 'running'; }
      if (body.action === 'revise-section') { d.paper.sections[body.input.index].body = ''; delete d.paper.sections[body.input.index].reviewer; d.status = 'running'; }
      return { ...d, waitingTickets: d.waitingTickets };
    },
    listMessages: async () => [],
  };
  return app;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-phone-report-'));
  const shots = process.env.SHOTS || null;
  const app = fakeApp();
  const link = new PhoneLink({ dataDir: dir, actions: app, interfaces: { lo: [{ family: 'IPv4', internal: false, address: '127.0.0.1' }] } });
  await link.start(0, '127.0.0.1');
  link.allowStart = true;
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  const project = projectId(FOLDER);
  try {
    for (const scheme of shots ? ['dark', 'light'] : ['light']) {   // dark only looks, so the light pass acts on the same fresh state
      const context = await browser.newContext({ ...devices['iPhone 13'], colorScheme: scheme, ...(shots ? {} : { deviceScaleFactor: 1 }) });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      const snap = async name => { if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, scheme + '-' + name + '.png') }); } };
      const origin = new URL(link.pairing().url).origin;
      await page.goto(link.pairing().url);
      await page.locator('#link-s.on').waitFor();
      // a notification's link opens the page afresh (openLink reads the address once, on load)
      const visit = async id => { await page.goto('about:blank'); await page.goto(origin + '/#open=' + project + ':' + id); };

      // the writing floor: chapters, a 递单 decided in place, one chapter rewritten
      await visit('w1');
      await page.locator('#detail.open .doc-sections').waitFor();
      const stream = page.locator('#stream');
      assert.match(await stream.innerText(), /已复核 2 \/ 4 章 · 1 章等你核对/);
      assert.match(await stream.textContent(), /成功率达到 0\.93 \[S1\]/);
      await stream.locator('.doc-section', { hasText: '方法' }).locator('summary').click();
      await snap('写作层');
      await stream.locator('.doc-tickets').scrollIntoViewIfNeeded();
      await snap('递单');
      if (scheme === 'light') {
        await stream.getByRole('button', { name: '同意，去做' }).click();
        await stream.getByText('研究层接下了，跑完自动交回').waitFor();
        const { floor, ticket, approve } = app.log.find(l => l[0] === 'ticket-decide')[1];
        assert.deepEqual({ floor, ticket, approve }, { floor: 'lab', ticket: 't1', approve: true });
        await stream.locator('.doc-section', { hasText: '引言' }).locator('summary').click();
        await stream.getByRole('button', { name: '提意见重写这一章…' }).first().click();
        await page.locator('#confirm:not([hidden])').waitFor();
        await page.fill('#confirm-note', '精简一些，补上实验环境');
        await snap('重写一章');
        await page.click('#confirm-yes');
        await page.getByText('好，这一章重写后会再复核').waitFor();
        assert.deepEqual(app.log.find(l => l[1].action === 'revise-section'), ['floor-document', { request: 'w1', action: 'revise-section', input: { index: 0, note: '精简一些，补上实验环境' } }]);
      }

      // the survey floor: it stopped on an error; tried again from the phone
      await visit('s1');
      await page.locator('#detail.open .doc-trouble').waitFor();
      assert.match(await stream.innerText(), /这一步出错停下了/);
      assert.match(await stream.innerText(), /Gemini 接着做/);
      await snap('调研层出错');
      if (scheme === 'light') {
        await stream.getByRole('button', { name: '重新试一次' }).click();
        await page.click('#confirm-yes');
        await page.getByText('好，接着做了').waitFor();
        assert.deepEqual(app.log.find(l => l[1].action === 'start'), ['floor-document', { request: 's1', action: 'start', input: null }]);
      }

      await visit('s2');
      await stream.getByText(/Gemini 正在调研，报告完成后自动接着做/).waitFor();
      assert.equal(await stream.locator('[data-doc]').count(), 0);

      // a stuck research round: 再试一次, with a line of what was missing
      await visit('x1');
      await page.getByRole('button', { name: '再试一次' }).waitFor();
      assert.match(await stream.innerText(), /找不到数据集 v1\.npz/);
      assert.doesNotMatch(await stream.innerText(), /Users/);
      await snap('研究层卡住');
      if (scheme === 'light') {
        await page.getByRole('button', { name: '再试一次' }).click();
        await page.fill('#confirm-note', '数据集在 data/v2');
        await page.click('#confirm-yes');
        await page.getByText('好，重新试这一步').waitFor();
        assert.deepEqual(app.log.find(l => l[0] === 'retry'), ['retry', 'x1', { note: '数据集在 data/v2' }]);
      }
      assert.deepEqual(errors, []);
      await context.close();
    }
    console.log('phone report e2e: ok');
  } finally {
    await browser.close();
    await link.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exit(1); });

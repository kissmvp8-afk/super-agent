'use strict';
// The phone's page in a real browser (Playwright, a phone-sized Chromium), against the real phone link (src/phone.js) with a fake
// app behind it. 2026-12-18 the phone keeps two things (用户：「手机端尽可能的轻量化，留两个功能就行了：白板和交流」):
//   聊天 — ask how every project stands: the answer comes with pictures (report-blocks.js) whose numbers are the computer's; say what
//          to change: it goes to that project's 总管 and the reply says to whom; what waits for you comes as decision cards.
//   白板 — one project's web at a time, the waiting one first, left and right for the others; a floor opens its step tree.
// With SHOTS=<folder> it also saves screenshots (light and dark); VIDEO=<folder> records it.
//
//     node test/phone-e2e.js            (Linux, macOS, Windows; no window needed)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { chromium, devices } = require('playwright');
const { buildingBrief } = require('../src/neighborhood');
const { districtReport } = require('../src/attention');
const { PhoneLink, projectId, requestView } = require('../src/phone');

const doing = require('../src/doing');
const { folderSite, documentSite } = require('../src/works-site');
const parts = require('../src/renderer/answer-parts');
const ANSWER = ['来得及，今晚 **11 点** 前能跑完。', ':::bars 每轮用时 unit=分钟 best=low', '方案甲 | 12 | 只用一张卡', '方案乙 | 20', ':::',
  ':::curve 刹车距离 unit=米 goal=0.5', '前馈 | 0.82 0.61 0.54', ':::', ':::sketch 一个会动的圆 h=120', '<svg viewBox="0 0 300 100"><circle id="c" cx="50" cy="50" r="30" fill="var(--accent)"/></svg>',
  "<script>document.getElementById('c').setAttribute('cx', 150);</script>", ':::', ':::fork 接下来怎么走', '收紧限幅再跑一轮 | 20 分钟 | 最可能补上差的那一点 | 推荐：花费最小', '就到这里 | 5 分钟 | 拿现在的结果去写', ':::'].join('\n');
const guideApp = text => (/按钮|颜色|保存/.test(text) ? { reply: '这是记账小工具的事。', choices: [{ project: projectId(LEDGER), name: '记账小工具' }] } : null);

const LEDGER = '/tmp/ledger', TOMATO = '/tmp/tomato';
const EXPERIMENT = { label: '刹车距离', unit: 'm', op: '<=', target: .5, figuresOf: 4,
  points: [.82, .618, .602, .612, .528].map((value, n) => ({ n, value, dots: [-.03, -.01, .01, .03].map(d => value + d), ...(n ? { title: ['加速度前馈', '前馈加大', '换种子重跑', '前馈加限幅'][n - 1] } : {}) })),
  figures: [...require('../src/research-figures').read([{ kind: 'matrix', title: '认得对不对', labels: ['裂缝', '接缝', '阴影'], values: [[91, 5, 4], [2, 95, 3], [6, 2, 92]] }]),
    { kind: 'images', title: '样例', items: [{ label: '桥墩', id: 'a', before: 'b' }, { label: '桥面', id: 'a' }] }] };
function fakeApp(root) {
  const log = [];
  const ledger = [
    { id: 'r1', text: '做一个记账小工具，能记每天花了多少钱', outline: { versions: 1, approved: true }, work: { done: 1, total: 3 },
      decisions: [{ number: 1, module: 1, status: 'going', question: '列表按天分组还是按类别分组？', why: '按天最符合“每天花了多少”的说法，以后还能加类别筛选。',
        options: [{ label: '按天分组', consequence: '一天一组，最新的在上面。' }, { label: '按类别分组', consequence: '吃饭、交通各一组。' }], recommended: 0, reversible: true }] },
    { id: 'r0', text: '把首页的按钮改成圆角', outline: { versions: 1, approved: true }, work: { done: 2, total: 2, finished: true, applied: true } },
  ];
  const tomato = [{ id: 'q1', text: '做个番茄钟', outline: { versions: 1, approved: true }, work: { done: 1, total: 3 } }];
  const run = (ai, model, effort) => ({ provider: ai.toLowerCase(), ai, model, effort });
  const floorsOf = folder => folder === LEDGER
    ? [{ id: 'ground', level: 1, name: '开发层', template: 'build', state: 'active', requests: ['r1', 'r0'] },
      { id: 'lab', level: 2, name: '调研层', template: 'survey', state: 'active', requests: [] }]
    : [{ id: 'g2', level: 1, name: '开发层', template: 'build', state: 'active', requests: ['q1'] }];
  function briefFor(folder, items) {
    const brief = buildingBrief({ floors: floorsOf(folder), views: items.map(item => requestView(item)), running: id => id === 'r1' || id === 'q1' });
    // 研究等你选下一轮: the round's conclusion as the brief carries it (neighborhood.js)
    if (app.fork && folder === TOMATO) { brief.floors[0].template = 'research'; brief.floors[0].rooms[0].need = { kind: 'choose', words: '等你选下一轮方案', round: 3, fork: { recommended: 0, options: app.fork } }; }
    // the step list each floor shows (floor-steps.js), as the computer has it while modules are written
    for (const f of brief.floors) {
      if (f.id === 'ground') f.steps = { request: 'r1', title: '记账小工具', steps: [
        { name: '记一笔', state: 'done', run: run('Claude', 'opus', 'high') },
        { name: '账本列表', state: 'doing', run: run('Claude', 'sonnet', 'medium'), check: { ai: 'Codex', model: 'gpt-6.2-sol' } },
        { name: '月底图表', state: 'todo' }] };
      if (f.id === 'lab') f.steps = { steps: [{ name: '查同类记账软件', state: 'done' }, { name: '写比较', state: 'todo' }] };
      if (f.id === 'g2') f.steps = { request: 'q1', steps: [{ name: '计时器', state: 'done' }, { name: '休息提示', state: 'doing', run: run('Codex', 'gpt-6.2-sol', 'low') }, { name: '统计', state: 'todo' }] };
    }
    if (app.lab) for (const f of brief.floors) if (f.steps?.request) f.template = 'research';
    return brief;
  }
  const projects = () => [{ folder: LEDGER, name: '记账小工具', current: true, items: ledger, brief: briefFor(LEDGER, ledger) },
    { folder: TOMATO, name: '番茄钟', current: false, items: tomato, brief: briefFor(TOMATO, tomato) }];
  const state = { project: { name: '记账小工具', folder: LEDGER }, budget: { spent: 18.6, limit: 100, reached: false, pending: [] }, working: [{ request: 'r1' }, { request: 'q1' }] };
  const asks = [];
  // 作品: two real little pages, served through the phone link like the computer's own
  const fixtures = path.join(__dirname, 'fixtures', 'works'), HOUR = 3600e3, pages = path.join(root, 'works');
  for (const [from, to] of [['ledger.html', 'ledger/index.html'], ['ledger.css', 'ledger/style.css'], ['ledger.js', 'ledger/app.js'], ['timer.html', 'timer/index.html']]) {
    fs.mkdirSync(path.dirname(path.join(pages, to)), { recursive: true });
    fs.copyFileSync(path.join(fixtures, from), path.join(pages, to));
  }
  const face = (back, words, ink) => 'data:image/svg+xml,' + encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="640" height="400"><rect width="640" height="400" fill="${back}"/><text x="60" y="180" font-size="72" font-weight="700" fill="${ink}">${words}</text></svg>`);
  const madeOf = (id, title, kind, hours, more) => ({ id, title, kind, project: title, at: Date.now() - hours * HOUR, fresh: false, shared: null, ...more });
  const works = [
    { item: madeOf('a'.repeat(16), '记账小程序', 'web', 2, { fresh: true }), site: folderSite(path.join(pages, 'ledger'), 'index.html'), shot: face('#fbfaf6', '¥2,846', '#22302a') },
    { item: madeOf('b'.repeat(16), '速度前馈让刹车更短', 'doc', 26, { look: 'paper', text: '双轮平衡机器人在急停时既要保持平衡又要尽快停下。'.repeat(6) }), site: documentSite('<!doctype html><html><head><title>t</title></head><body><h1>摘要</h1></body></html>', {}) },
    { item: madeOf('c'.repeat(16), '番茄钟', 'web', 70), site: folderSite(path.join(pages, 'timer'), 'index.html'), shot: face('#c94f3a', '17:04', '#fff') },
    { item: madeOf('d'.repeat(16), '刹车距离', 'chart', 90, { look: 'curve', metric: '刹车距离', goal: .6, points: [{ value: .82 }, { value: .66 }, { value: .61 }, { value: .54, best: true }] }), site: documentSite('<h1>x</h1>', {}) },
  ];
  const workOf = id => works.find(w => w.item.id === id);
  const app = {
    log,
    askWithFiles: async (text, project, history, ref, files) => {
      if (typeof files !== 'string') require('../src/attachments').validateAttachments(files);
      log.push(['files', text, project, typeof files === 'string' ? files : files.map(f => f.name + (f.video ? ' ' + f.video.frames.length : ''))]);
      return typeof files === 'string' ? { reply: '收到' } : { reply: '第 2 秒点了保存，放进哪个项目？', attachmentKey: 'chat-1', choices: [{ project: projectId(LEDGER), name: '记账小工具' }] };
    },
    works: async () => works.map(w => w.item),
    workShot: async id => workOf(id)?.shot || null,
    workSite: async id => ({ state: 'ready', site: workOf(id).site }),
    workSay: async (id, text) => { log.push(['work-say', workOf(id).item.title, text]); return { created: { id: 'r9' }, reply: '' }; },
    decisions: () => ledger[0].decisions,
    // each colour scheme starts from the same computer
    reset: () => { ledger.length = 2; Object.assign(ledger[0].decisions[0], { status: 'going' }); delete ledger[0].decisions[0].chosen; log.length = 0; },
    fork: null,
    researchRoom: () => ({ kind: 'choose', version: 'c'.repeat(64), options: app.fork }),
    answerResearch: (folder, id, version, option) => { log.push(['choose', folder, id, version, option]); app.fork = null; },
    asks: () => asks,
    askList: asks,
    answerAsk: (id, index, picked, always, said) => { log.push(['ask', index, picked, always, ...(said ? [said] : [])]); asks.length = 0; },
    appState: async () => state,
    listProjects: async () => projects(),
    listRequests: async folder => (folder === TOMATO ? tomato : ledger),
    briefFor,
    // takes a moment, like the real one, so its 正在汇总… step reaches the phone (doing.js reports at most every 600 ms)
    districtReport: async (named, list) => { await new Promise(r => setTimeout(r, 900)); return districtReport(list, state, id => (id === projectId(LEDGER) ? 12.4 : id === projectId(TOMATO) ? 6.2 : 0), named); },
    // the 小区总管's AI: a change to the ledger app is recognised as that project's
    guideIdea: async ({ text }) => {
      if (/来得及|我选|先把限幅/.test(text)) {   // an answer that draws while it is written (answer-view.js), as doing.js passes it on
        const body = /我选|先把限幅/.test(text) ? '好，**就这样**。' : ANSWER;
        for (let i = 40; i < body.length; i += 40) { doing.current()?.draft(body.slice(0, i)); await new Promise(r => setTimeout(r, 90)); }
        return { reply: parts.words(body), body, choices: [], links: [] };
      }
      return guideApp(text);
    },
    folderFor: async id => [LEDGER, TOMATO].find(f => projectId(f) === id),
    sendCoordinator: async (text, folder) => {
      log.push(['coordinator', text, folder]);
      const made = { id: 'r' + (ledger.length + 1), text, outline: { versions: 0, approved: false }, work: null };
      ledger.push(made);
      return { created: made, reply: '', floorName: '1 楼 · 开发层' };
    },
    // 研究层的曲线和图 (research-figures.js), real shapes with made-up numbers
    experiment: (folder, id) => { log.push(['experiment', folder, id]); return EXPERIMENT; },
    experimentImage: () => face('#a9a59d', '样例', '#333'),
    boardFor: async folder => ({ name: projects().find(p => p.folder === folder).name, floors: projects().find(p => p.folder === folder).brief.floors, asked: [] }),
    answer: async (id, card, choice, reason, folder) => {
      log.push(['answer', folder, id, card, choice, reason]);
      const c = ledger.find(r => r.id === id).decisions.find(d => d.number === card);
      Object.assign(c, { status: 'answered', chosen: choice });
      return { modules: [] };
    },
    workState: async () => null,
    ownsRequest: async (folder, id) => (folder === TOMATO ? tomato : ledger).some(r => r.id === id),
  };
  return app;
}

async function main() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-phone-e2e-'));
  const shots = process.env.SHOTS || null;
  const app = fakeApp(dir);
  const link = new PhoneLink({ dataDir: dir, actions: app, interfaces: { lo: [{ family: 'IPv4', internal: false, address: '127.0.0.1' }] } });
  await link.start(0, '127.0.0.1');
  // a sandboxed frame in a process of its own is drawn a third of its size under a phone's pixel ratio, and takes no taps: only this
  // stand-in for a phone does that, so here frames share the page's process (the sandbox itself is the same)
  const browser = await chromium.launch({ args: ['--disable-features=IsolateSandboxedIframes'], ...(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {}) });
  try {
    for (const scheme of shots ? ['light', 'dark'] : ['light']) {
      app.reset();
      const context = await browser.newContext({ ...devices['iPhone 13'], colorScheme: scheme,
        ...(process.env.VIDEO ? { recordVideo: { dir: process.env.VIDEO, size: { width: 780, height: 1328 } } } : {}) });   // VIDEO=<folder>: a recording of the run
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED/.test(m.text())) errors.push(m.text() + ' ' + m.location().url); });
      const snap = async name => { if (shots) { await page.waitForTimeout(900); await page.screenshot({ path: path.join(shots, scheme + '-' + name + '.png') }); } };

      // pair: only two pages, 聊天 and 白板 (one round button beside the box, showing the other one), and the chat starts empty with a few things to ask
      await page.goto(link.pairing().url);
      await page.locator('#app:not([hidden])').waitFor();
      assert.ok(!page.url().includes('pair='), 'the one-time code leaves the address bar');
      assert.deepEqual(await page.locator('.flip-btn').evaluateAll(bs => bs.map(b => [b.getAttribute('aria-label'), b.inert])), [['去聊天', true], ['去白板', false]]);
      await page.locator('#link.on').waitFor();
      await page.locator('#chat-empty:not([hidden])').waitFor();
      await page.locator('#decide-seal:not([hidden])[aria-label="有 1 件事等你拿主意"]').waitFor();   // a seal in the bar (2026-12-18)
      await snap('0-start');

      // 灵动岛 (2026-12-22 用户「电脑上灵动岛有的，手机上也要有」): the capsule in the bar. A new 等你 says its question and a tap opens
      // that very card; then it draws the work going on (one cell a module, the number beside it, a second dot for the other project)
      // a tap opens one row per project
      await page.locator('#isle:not([hidden])').waitFor();
      assert.equal(await page.locator('#isle.saying').count(), 0, 'what waited before the page opened is counted, not said as new');
      const cards = app.decisions();
      await page.evaluate(() => { const n = document.querySelector('.isle-say'); window.said = []; new MutationObserver(() => window.said.push(n.textContent)).observe(n, { childList: true }); });
      cards.push({ ...cards[0], number: 2, question: '要不要加登录？' });
      link.notify('requests', 'r1');
      await page.locator('#isle.saying.is-wait').waitFor();
      await page.locator('#isle:not(.saying)').waitFor();
      await page.waitForTimeout(300);
      assert.deepEqual((await page.evaluate(() => window.said)).filter(Boolean), ['要不要加登录？'], 'a new one is said once');
      cards.push({ ...cards[0], number: 3, question: '深色还是浅色？' });
      link.notify('requests', 'r1');
      await page.locator('#isle.saying.is-wait').waitFor();
      await page.click('#isle');
      await page.locator('#decide:not([hidden]) .dcard.is-focus').waitFor();
      await page.click('#veil');
      await page.locator('#decide').waitFor({ state: 'hidden' });
      cards.length = 1;
      // words too long for the capsule are said whole at the bottom
      const appState = app.appState, long = '电脑上还没有选项目文件夹，请先在电脑上选一个，再回来继续';
      app.appState = async () => { throw new Error(long); };
      link.notify('requests', 'r1');
      await page.locator('#toast.show', { hasText: long }).waitFor();
      assert.equal(await page.locator('#isle.saying').count(), 0);
      app.appState = appState;
      errors.length = 0;   // the refused read above is meant
      link.notify('requests', 'r1');
      await page.waitForFunction(() => document.querySelector('#decide-seal').getAttribute('aria-label') === '有 1 件事等你拿主意');
      await page.locator('#isle:not(.saying) .isle-live svg.k-cells').waitFor();
      assert.equal(await page.locator('#isle .isle-num').textContent(), '1/ 3');
      assert.equal(await page.locator('#isle .isle-two').count(), 1, 'two pieces of work: a second dot');
      await page.click('#isle');
      await page.locator('#isle-sheet:not([hidden])').waitFor();
      assert.deepEqual(await page.locator('#isle-body .isle-row b').allTextContents(), ['记账小工具', '番茄钟']);
      assert.equal(await page.locator('#isle .isle-wait, #isle-body .isle-go').count(), 0, 'how many wait is on the round button only');
      await snap('0b-isle');
      // 「等你 N」 at the end of a row opens that project's card at once; the rest of the row still opens its board (2026-12-26)
      assert.equal(await page.locator('#isle-body .isle-row .isle-row-tail').count(), 0, 'a button of its own, not one inside another');
      await page.locator('#isle-body .isle-row-tail', { hasText: '等你 1' }).click();
      await page.locator('#decide:not([hidden]) .dcard.is-focus').waitFor();
      await page.locator('#isle-sheet').waitFor({ state: 'hidden' });
      await page.click('#veil', { position: { x: 12, y: 12 } });
      await page.locator('#decide').waitFor({ state: 'hidden' });
      await snap('0a-isle-bar');

      // 所有项目进度: pictures whose numbers are the computer's (the same districtReport as the 小区总管 on the computer)
      await page.click('.starters button[data-say="所有项目进度怎么样了？"]');
      const report = page.locator('#chat .turn').last();
      await report.locator('.rb').waitFor();
      const truth = districtReport(await app.listProjects(), await app.appState(), id => (id === projectId(LEDGER) ? 12.4 : id === projectId(TOMATO) ? 6.2 : 0));
      const stats = truth.blocks.find(b => b.type === 'stats');
      const shown = await report.locator('.rb-stat').evaluateAll(ns => ns.map(n => n.querySelector('.rb-stat-n').textContent.replace(/\s+/g, '')));
      assert.equal(shown.length, stats.items.length);
      for (const [i, item] of stats.items.entries()) assert.equal(Number(shown[i].match(/\d+(?:\.\d+)?/)[0]), item.value, shown[i] + ' / ' + item.value);
      assert.equal(await report.locator('.rb-project').count(), 2);
      assert.match(await report.locator('.rb-project').first().innerText(), /记账小工具/);
      assert.equal(await report.locator('.rb-project').first().locator('.rb-floor').count(), 2);
      assert.equal(await report.locator('.rb-project').first().locator('.rb-seg.is-doing').count(), 1);
      assert.match(await report.locator('.rb-project').first().locator('.rb-who').first().innerText(), /Claude/);
      // a line each (2026-12-22): the one waiting for you stands open, the others open on a tap
      assert.deepEqual(await report.locator('.rb-list .rb-phead').evaluateAll(bs => bs.map(b => b.getAttribute('aria-expanded'))), ['true', 'false']);
      await report.locator('.rb-phead').nth(1).click();
      assert.equal(await report.locator('.rb-project').nth(1).locator('.rb-floor').first().isVisible(), true);
      await report.locator('.rb-phead').nth(1).click();
      assert.equal(await report.locator('.rb-phead').nth(1).getAttribute('aria-expanded'), 'false');
      assert.equal(await report.locator('.rb-need').count(), 1);
      assert.match(await report.locator('.rb-spend').innerText(), /12\.4/);
      // how it got there: every step it took, folded into one line that opens (work-steps.js)
      assert.match(await report.locator('.ws-head').innerText(), /用了 \d+ 步/);
      await report.locator('.ws-head').click();
      assert.ok(await report.locator('.ws-fold .ws-step').count() >= 2);
      assert.match(await report.locator('.ws-fold').innerText(), /理解你的意思[\s\S]*汇总/);
      await snap('1-report');

      // say what to change: the 小区总管 recognises the project and hands it to that project's 总管, saying to whom
      await page.fill('#ask', '记账小工具的保存按钮颜色改错了，换回原来的蓝色');
      // SLOWMO=<rate>: the send is filmed slowed down (VIDEO), to look at the flight out of the box
      const slow = Number(process.env.SLOWMO) || 0;
      if (slow) {   // every script animation from here on runs 1/SLOWMO times longer
        await page.waitForTimeout(600);
        await page.evaluate(k => { const own = Element.prototype.animate; window.__slowOwn = own;
          Element.prototype.animate = function (f, o) { const t = typeof o === 'number' ? { duration: o } : { ...(o || {}) }; t.duration = (Number(t.duration) || 0) / k; t.delay = (Number(t.delay) || 0) / k; return own.call(this, f, t); }; }, slow);
      }
      await page.click('#send');
      // the line flies up out of the box: while it does, it is lifted over the box
      assert.equal(await page.locator('#chat .me').last().evaluate(n => n.getAnimations().length > 0), true);
      if (slow) { await page.waitForTimeout(4500); await page.evaluate(() => { Element.prototype.animate = window.__slowOwn; }); }
      await page.locator('#chat .handed').waitFor();
      assert.match(await page.locator('#chat .handed').innerText(), /已发送给[\s\S]*记账小工具 · 1 楼 · 开发层/);
      assert.deepEqual(app.log.filter(l => l[0] === 'coordinator'), [['coordinator', '记账小工具的保存按钮颜色改错了，换回原来的蓝色', LEDGER]]);
      await snap('2-handed');

      // 照片、录屏、文件（2026-12-23）: 「＋」, the recording goes as the moments kept here on the phone; the project picked gets the same files
      await page.setInputFiles('#ask-picker', [{ name: 'recording.webm', mimeType: 'video/webm', buffer: fs.readFileSync(path.join(__dirname, 'fixtures', 'recording.webm')) }, { name: '需求.md', mimeType: 'text/markdown', buffer: Buffer.from('保存后要有提示') }]);
      await page.locator('#ask-files .is-video', { hasText: '0:06 · 4 张画面' }).waitFor();
      assert.equal(await page.locator('#ask-files .ref-thumb').count(), 2);
      assert.equal(await page.locator('#send').isEnabled(), true, 'files alone can be sent');
      await page.fill('#ask', '点保存没反应，看录屏');
      await snap('2c-files');
      await page.locator('#ask-files .is-video img').click();
      await page.locator('.shot img').waitFor();
      await snap('2d-moments');
      await page.locator('.shot').click();
      await page.locator('.shot').waitFor({ state: 'detached' });
      await page.click('#send');
      await page.locator('#chat .pick', { hasText: '记账小工具' }).click();
      await page.locator('#chat .ai', { hasText: '收到' }).waitFor();
      assert.deepEqual(app.log.filter(l => l[0] === 'files'), [['files', '点保存没反应，看录屏', null, ['recording.webm 4', '需求.md']], ['files', '点保存没反应，看录屏', projectId(LEDGER), 'chat-1']]);
      assert.equal(await page.locator('#ask-files').isHidden(), true);
      assert.match(await page.locator('#chat .me-files').innerText(), /recording\.webm、需求\.md/);
      assert.ok(!(await page.evaluate(() => JSON.stringify({ ...localStorage }))).includes('base64'));
      await page.setInputFiles('#ask-picker', { name: 'a.exe', mimeType: 'application/octet-stream', buffer: Buffer.from('x') });
      await page.locator('#ask-files').waitFor({ state: 'hidden' });
      await snap('2e-sent');

      // an answer that draws: pictures grow in the grey card while it is written, stay where they grew, and a way picked is said by you
      const errs = []; page.on('console', m => { if (m.type() === 'error') errs.push(m.text()); });
      await page.fill('#ask', '今晚来得及跑完吗？');
      await page.click('#send');
      await page.locator('#chat .doing .an-bar').first().waitFor();
      await page.locator('#chat .doing').evaluate(n => { n.querySelector('.an-bar').dataset.met = '1'; });
      if (process.env.SHOTS) await snap('2a-growing');
      const answer = page.locator('#chat .turn').last();
      await answer.locator('.an-way').nth(1).waitFor();
      assert.equal(await answer.locator('.an-bar[data-met]').count(), 1, 'the same picture, not drawn again');
      const box = await (await answer.locator('iframe.an-sketch').elementHandle()).contentFrame();
      await box.waitForFunction(() => document.getElementById('c')?.getAttribute('cx') === '150');   // it ran, in a box of its own
      assert.equal(await box.evaluate(() => { try { return String(parent.document.title); } catch { return 'shut out'; } }), 'shut out');
      await page.waitForTimeout(900);
      await snap('2b-drawn');
      await answer.locator('.an-way').first().click();
      await page.locator('#chat .me', { hasText: '我选「收紧限幅再跑一轮」' }).waitFor();
      await page.locator('#chat .ai', { hasText: '好，就这样' }).waitFor();
      // or neither of them, in the person's own words: the line opens under the ways, 取消 shuts it, and what is sent settles it
      await page.fill('#ask', '今晚来得及跑完吗？');
      await page.click('#send');
      const ownLine = page.locator('#chat .own-words:visible').last();
      await ownLine.locator('.own-words-open').tap();
      await ownLine.locator('input').fill('先不');
      await ownLine.locator('.own-words-back').tap();
      await ownLine.locator('.own-words-open').tap();
      await ownLine.locator('input').fill('先把限幅收到 0.8 再说');
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'nothing runs off the side');
      assert.ok((await ownLine.locator('.own-words-go').boundingBox()).height >= 44, 'big enough for a thumb');
      await snap('2ba-own-words');
      await ownLine.locator('.own-words-go').tap();
      await page.locator('#chat .an-own:visible', { hasText: '已回复 · 先把限幅收到 0.8 再说' }).waitFor();
      await page.locator('#chat .me', { hasText: '先把限幅收到 0.8 再说' }).waitFor();
      await page.locator('#chat .ai', { hasText: '好，就这样' }).nth(1).waitFor();
      await snap('2bb-own-said');
      assert.deepEqual(errs, []);

      // 分享到愚公: the same card as on the computer; only what is ticked goes, what is held back cannot be ticked
      const mayStart = link.allowStart; link.allowStart = true;
      app.askList.push({ id: 'ab'.repeat(12), message: '「记账小工具」做完了，有 2 件别人也用得上', detail: '', buttons: ['分享', '这次不了'], cancelId: 1, level: 'ask',
        share: { always: true, foot: '点「分享」就交给愚公审核，通过后按 MIT 许可证公开，任何人都可以使用', items: [
          { kind: '经验', name: '按本地日期分月，月底账单才不会算错', note: '已改写成通用的做法', held: false, text: '# 按本地日期分月，月底账单才不会算错\n\n## 触发场景\n跨时区记账。' },
          { kind: '模块', name: '重复点提交只记一笔', note: '4 个文件，已隐藏 1 处隐私', held: false, text: '【guard.js】\nexport function once(fn) {}' },
          { kind: '模块', name: '月度报表导出', note: '像客户名，先不放进去', held: true, text: '' }] } });
      link.notify('asks');
      const shareCard = page.locator('#ask-dock .ask-card');
      await shareCard.locator('.share-item').nth(2).waitFor();
      assert.equal(await shareCard.locator('.share-item input').nth(2).isDisabled(), true);
      await shareCard.getByRole('button', { name: '看看内容' }).tap();
      await shareCard.locator('.share-text', { hasText: '跨时区记账' }).waitFor();
      await shareCard.getByRole('button', { name: '收起内容' }).tap();
      await snap('2c-share');
      await shareCard.locator('.share-row').first().tap();
      await shareCard.getByRole('switch').tap();
      await shareCard.getByRole('button', { name: '分享 1 件' }).tap();
      await page.waitForFunction(() => document.getElementById('ask-dock').hidden);
      assert.deepEqual(app.log.filter(l => l[0] === 'ask'), [['ask', 0, [1], true]]);

      // a red line is answered here too (2026-12-26 用户「红线手机上也要能点」), but not by a tap that was already on its way when it came up
      app.askList.push({ id: 'cd'.repeat(12), message: '把做好的东西放进「记账小工具」文件夹？', detail: '会删除 1 个文件：\n删除  old/report.js', buttons: ['放进去', '先不了'], cancelId: 1, level: 'red' });
      link.notify('asks');
      const redCard = page.locator('#ask-dock[data-level="red"] .ask-card');
      await redCard.waitFor();
      await redCard.getByRole('button', { name: '放进去' }).evaluate(b => b.click());
      assert.equal(app.log.filter(l => l[0] === 'ask').length, 1, 'too soon');
      await page.waitForTimeout(700);
      await snap('2d-red');
      await redCard.getByRole('button', { name: '放进去' }).tap();
      await page.waitForFunction(() => document.getElementById('ask-dock').hidden);
      assert.deepEqual(app.log.filter(l => l[0] === 'ask').at(-1).slice(0, 2), ['ask', 0]);

      // 实例澄清: the example, the results and what it is about are read whole; 都不对 takes the person's own words in the card
      const example = require('./example-shipping').askView();
      app.askList.push(example);
      link.notify('asks');
      const exampleAsk = page.locator('#ask-dock .ask-card', { hasText: '包邮还是收运费' });
      await exampleAsk.waitFor();
      assert.equal(await exampleAsk.locator('.ask-detail').evaluate(n => n.textContent), example.detail);
      await page.waitForTimeout(700);
      await snap('2e-example');
      await exampleAsk.getByRole('button', { name: '都不对' }).tap();
      await exampleAsk.getByRole('button', { name: '返回' }).tap();
      await exampleAsk.getByRole('button', { name: '都不对' }).tap();
      const words = exampleAsk.locator('textarea'), sendWords = exampleAsk.getByRole('button', { name: '按我写的做' });
      assert.equal(await sendWords.isDisabled(), true);
      await words.fill('都不对，会员');
      link.notify('asks');   // the page draws again while they write: nothing is lost
      await page.waitForTimeout(400);
      assert.equal(await words.evaluate(n => n === document.activeElement && n.value), '都不对，会员');
      await words.pressSequentially('免邮');
      await snap('2f-words');
      await sendWords.tap();
      await page.waitForFunction(() => document.getElementById('ask-dock').hidden);
      assert.deepEqual(app.log.filter(l => l[0] === 'ask').at(-1), ['ask', 2, null, false, '都不对，会员免邮']);
      link.allowStart = mayStart;

      // what waits for you: a card with the options, what each leads to and the recommended one
      await page.click('#decide-seal');
      const card = page.locator('#decide .dcard').first();
      await card.waitFor();
      assert.match(await card.locator('.dopt.is-rec').innerText(), /按天分组[\s\S]*推荐/);
      assert.match(await card.locator('.dcard-why').innerText(), /为什么推荐/);
      await snap('3-decide');
      // the page behind steps back while a sheet is up; a short pull on the sheet springs back, it does not close (2026-12-18 动效)
      assert.equal(await page.evaluate(() => document.documentElement.classList.contains('sheet-up')), true);
      await page.waitForTimeout(700);
      assert.ok(Number(await page.evaluate(() => getComputedStyle(document.getElementById('app')).scale)) < .97);
      const cdp = await context.newCDPSession(page);
      const grab = await page.locator('#decide .sheet-grab').boundingBox();
      const touch = (type, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: grab.x + grab.width / 2, y }] });
      await touch('touchStart', grab.y + 10);
      for (let i = 1; i <= 6; i++) { await touch('touchMove', grab.y + 10 + i * 8); await page.waitForTimeout(40); }
      assert.ok(await page.evaluate(() => /translate/.test(document.getElementById('decide').style.transform)), 'the sheet follows the finger');
      await page.waitForTimeout(200);
      await touch('touchEnd');
      await page.waitForTimeout(700);
      assert.equal(await page.locator('#decide').isVisible(), true, 'a short slow pull springs back');
      // not the recommended one: a sentence of why first
      await card.locator('.dopt').nth(1).click();
      await card.locator('.dcard-reason').fill('我更习惯按类别看');
      await card.getByRole('button', { name: '确定' }).click();
      await page.locator('#decide').waitFor({ state: 'hidden' });
      assert.deepEqual(app.log.find(l => l[0] === 'answer'), ['answer', LEDGER, 'r1', 1, 1, '我更习惯按类别看']);
      await page.locator('#decide-seal').waitFor({ state: 'hidden' });

      // 研究的下一轮: picked on the phone, bound to the round as it is now (it used to send you to the computer)
      app.fork = [{ title: '收紧限幅再跑一轮', what: '约 20 分钟' }, { title: '就到这里', what: '拿现在的结果', stop: true }];
      await page.evaluate(() => window.dispatchEvent(new Event('online')));
      await page.locator('#decide-seal:not([hidden])').click();
      await card.locator('.dopt', { hasText: '收紧限幅再跑一轮' }).click();
      await page.locator('#decide').waitFor({ state: 'hidden' });
      assert.deepEqual(app.log.find(l => l[0] === 'choose'), ['choose', TOMATO, 'q1', 'c'.repeat(64), 0]);

      // 白板: one project as a tree, the one with work going on first; left and right for the others
      await page.click('#tab-board');
      await page.locator('#board-view:not([hidden])').waitFor();
      await page.locator('#board-host', { hasText: '开发层' }).waitFor();
      assert.equal(await page.locator('#board-dots .pdot').count(), 2);
      const first = await page.locator('#board-name').innerText();
      assert.ok(['记账小工具', '番茄钟'].includes(first));
      assert.ok(await page.locator('#board-host .tw-room').count() > 0);
      assert.equal(await page.locator('#board-host .tw-room.is-doing').first().isVisible(), true);
      // nothing sticks out of the screen: the tree only goes up and down
      await page.waitForFunction(() => [...document.querySelectorAll('.tw *')].every(n => { const b = n.getBoundingClientRect(); return !b.width || (b.left >= 0 && b.right <= innerWidth + 1); }));   // (once the pane has slid in)
      await snap('4-board');
      // a room opens the step tree of its floor, and the cross goes back to the tree
      await page.locator('#board-host .tw-room').first().click({ force: true });
      await page.locator('.tw-sheet .sf-card').first().waitFor();
      await page.waitForTimeout(900);
      await snap('4-steps');
      await page.click('.tw-back');
      await page.locator('.tw-sheet').waitFor({ state: 'detached' });
      // 研究层: above its steps the number and its curve; a tap brings the page up, a finger on the curve reads each round
      app.lab = true;
      await page.click('#tab-chat');
      if (await page.locator('#isle:not([hidden])').count()) {   // the row itself (not its 等你) opens that project's board
        await page.click('#isle');
        await page.locator('#isle-body .isle-row').first().click();
        await page.locator('#board-view:not([hidden])').waitFor();
        await page.locator('#isle-sheet').waitFor({ state: 'hidden' });
        await page.click('#tab-chat');
      }
      await page.click('#tab-board');
      await page.waitForTimeout(600);
      await page.locator('#board-host .tw-room').first().click({ force: true });
      const strip = page.locator('.tw-sheet .lab-card:not([hidden])');
      await strip.waitFor();
      assert.match(await strip.innerText(), /刹车距离\s*0\.528\s*m/);
      await snap('4-lab-strip');
      // how far the line has grown, frame by frame, and when the page around it has come to rest
      await page.evaluate(() => {
        window.grew = []; window.still = 0; let was = '';
        const look = () => {
          const l = document.querySelector('.rf-line'), b = document.querySelector('.rf-stage')?.getBoundingClientRect(), now = b ? [b.x, b.y, b.height].join() : '';
          if (l) window.grew.push(1 - parseFloat(l.style.strokeDashoffset) / parseFloat(l.style.strokeDasharray));
          window.still = b && now === was ? window.still + 1 : 0; was = now;
          if (document.querySelector('.lab-sheet') && !window.looked) requestAnimationFrame(look);
        };
        requestAnimationFrame(look);
      });
      await strip.click();
      const labPage = page.locator('#lab-sheet:not([hidden])'), stage = labPage.locator('.rf-stage'), bigNum = labPage.locator('.lab-num');
      const reads = want => page.waitForFunction(w => document.querySelector('.lab-num').textContent === w, want);
      await stage.waitFor();
      await page.waitForFunction(() => { const l = document.querySelector('.rf-line'); return l && parseFloat(l.style.strokeDashoffset) === 0 && window.still > 10; });
      const grew = await page.evaluate(() => { window.looked = true; return window.grew; });
      assert.ok(grew.filter(k => k > .02 && k < .98).length > 3, 'the curve grows although the page around it is still arriving');
      assert.ok(grew.every((k, i) => !i || k >= grew[i - 1] - 1e-6 || k < .01), 'and never goes back');
      await reads('0.528m');
      await snap('4-lab-curve');
      const area = await stage.boundingBox(), finger = await context.newCDPSession(page);
      const drag = (type, x) => finger.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: area.x + x, y: area.y + area.height / 2 }] });
      await drag('touchStart', area.width - 24); await drag('touchMove', area.width / 2); await drag('touchMove', 14);
      await reads('0.82m');
      assert.equal(await labPage.locator('.lab-when').innerText(), '基线 · 刹车距离');
      await drag('touchEnd');
      assert.equal(await labPage.evaluate(n => n.style.transform), '');   // the finger read the curve, it did not pull the page down
      await labPage.locator('.rf-tab', { hasText: '对错' }).click();
      await page.waitForTimeout(1800);
      assert.equal(await labPage.locator('.lab-when').innerText(), '阴影 认成 裂缝');
      assert.equal(await bigNum.innerText(), '6%');
      await snap('4-lab-matrix');
      await labPage.locator('.rf-tab', { hasText: '样例' }).click();
      await page.waitForFunction(() => document.querySelectorAll('.rf-img[src]').length === 2);
      await page.waitForTimeout(1700);
      await snap('4-lab-images');
      assert.ok(await page.evaluate(() => { const b = document.querySelector('#lab-sheet .rf').getBoundingClientRect(); return b.bottom <= innerHeight && b.right <= innerWidth; }), 'the page fits the screen');
      await page.keyboard.press('Escape');
      await page.locator('#lab-sheet').waitFor({ state: 'hidden' });
      await page.click('.tw-back');
      await page.locator('.tw-sheet').waitFor({ state: 'detached' });
      app.lab = false;
      // a swipe across the tree goes to the next project
      const swipe = await context.newCDPSession(page), w = page.viewportSize().width;
      const at = (type, x) => swipe.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: 400 }] });
      await at('touchStart', w - 60);
      for (let i = 1; i <= 8; i++) { await at('touchMove', w - 60 - i * 25); await page.waitForTimeout(16); }
      await at('touchEnd');
      await page.waitForFunction(was => document.querySelector('#board-name').textContent !== was, first);
      await page.waitForTimeout(700);
      await snap('5-board-next');
      await page.locator('#board-prev').evaluate(b => b.click());   // for a screen reader: not on the page to a finger
      await page.waitForFunction(was => document.querySelector('#board-name').textContent === was, first);
      // the board tab keeps the box: what is said there goes to the project on show
      assert.match(await page.getAttribute('#ask', 'placeholder'), /的总管说/);
      // the round button makes room while there are words in the box
      await page.fill('#ask', '换个颜色');
      await page.locator('.flip').waitFor({ state: 'hidden' });
      await page.fill('#ask', '');
      // 作品 (2026-12-22 用户选「手机也有，能打开用」): one card a work; a tap opens it, it is used here, and it keeps what it was told
      await page.click('#tab-works');
      await page.locator('#works-view:not([hidden]) .wcard').nth(3).waitFor();
      await page.locator('.wcard img.in').nth(1).waitFor();
      await snap('6-works');
      const work = page.frameLocator('#work-screen iframe');
      await page.locator('.wcard').first().click();
      await work.locator('#add').tap();
      await work.locator('li').nth(4).waitFor();
      assert.equal(await work.locator('body').evaluate(() => window.origin), 'null', 'a work has no identity of this page');
      await snap('7-work');
      await page.fill('#work-say', '把绿色换成蓝灰');
      await page.click('#work-send');
      await page.waitForFunction(() => !document.querySelector('#work-say').value);
      assert.deepEqual(app.log.filter(l => l[0] === 'work-say'), [['work-say', '记账小程序', '把绿色换成蓝灰']]);
      await page.click('#work-back');
      await page.locator('#work-view').waitFor({ state: 'hidden' });
      await page.locator('.wcard').first().click();
      await work.locator('li').nth(4).waitFor();
      await page.click('#work-back');
      await page.locator('#work-view').waitFor({ state: 'hidden' });
      await page.click('#tab-board');   // the round button goes back to the page 作品 was opened from
      await page.click('#tab-chat');
      await page.locator('#chat-view:not([hidden])').waitFor();
      assert.deepEqual(errors, []);
      await context.close();
    }

    // In Safari the camera is the way in, and the short code waits under the words for when scanning cannot work
    {
      const context = await browser.newContext({ ...devices['iPhone 13'], colorScheme: 'light' });
      const page = await context.newPage();
      await page.goto(link.addresses()[0] + '/');
      await page.locator('#pair:not([hidden]):not(.home)').waitFor();
      assert.match(await page.textContent('#pair-words'), /相机扫一下/);
      assert.match(await page.textContent('#pair-code-label'), /扫不了码/);
      if (shots) { await page.waitForTimeout(1200); await page.screenshot({ path: path.join(shots, 'browser-pair.png') }); }
      await context.close();
    }

    // From the home screen (2026-12-23): an iPhone's 「添加到主屏幕」 copy keeps storage apart from Safari and the camera cannot open a
    // link into it, so it asks for the short code shown under the QR code. Here the page is told it runs from the home screen.
    {
      app.reset();
      const context = await browser.newContext({ ...devices['iPhone 13'], colorScheme: 'dark' });
      await context.addInitScript(() => {
        Object.defineProperty(navigator, 'standalone', { get: () => true });
        const real = window.matchMedia.bind(window);
        window.matchMedia = q => /display-mode:\s*standalone/.test(q) ? { matches: true, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} } : real(q);
      });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', e => errors.push(e.message));
      page.on('console', m => { if (m.type() === 'error' && !/ERR_CONNECTION_REFUSED|status of 403/.test(m.text())) errors.push(m.text() + ' ' + m.location().url); });
      const snap = async name => { if (shots) { await page.waitForTimeout(1200); await page.screenshot({ path: path.join(shots, 'home-screen-' + name + '.png') }); } };
      await page.goto(link.addresses()[0] + '/');
      await page.locator('#pair:not([hidden]).home').waitFor();
      assert.match(await page.textContent('#pair-words'), /从主屏幕打开时扫码进不来.*配对码/);
      assert.match(await page.textContent('#pair .hint'), /Wi‑Fi.*在外面也能用/);
      await snap('1-ask-code');
      const pairing = link.pairing();
      await page.fill('#pair-code-input', pairing.short === 'AAAA-AAAA' ? 'BBBB-BBBB' : 'AAAA-AAAA');
      await page.click('#pair-code-go');
      await page.waitForFunction(() => /配对码不对/.test(document.querySelector('#pair-words').textContent));
      assert.ok(await page.locator('#app').isHidden(), 'a wrong code does not get in');
      await snap('2-wrong-code');
      await page.fill('#pair-code-input', pairing.short.toLowerCase());   // typed as it comes, small letters are fine
      await snap('3-typed');
      await page.press('#pair-code-input', 'Enter');
      await page.locator('#app:not([hidden])').waitFor();
      await page.locator('#link.on').waitFor();
      assert.ok(await page.evaluate(() => !!localStorage.getItem('sa.token')), 'this copy keeps its own token');
      assert.equal((await fetch(link.addresses()[0] + '/api/pair', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code: new URL(pairing.url).hash.slice(6) }) })).status, 403, 'the QR code of that pairing is used up too');
      await snap('4-in');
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

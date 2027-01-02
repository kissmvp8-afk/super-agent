'use strict';
// The two panes of the 白板 (workflow-pane.js, artifacts-pane.js) over a real review queue paused mid-run: who is on it and what it
// calls, a click on a person taking the pane below to that step, 证据链 both ways, and the 回放 figures. The renderer and the task
// projection are production modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { reviewSwarm } = require('../src/review-swarm');
const { compose } = require('../src/paper-review-panel');
const { collaboration } = require('../src/collaboration');
const { ModelChoices } = require('../src/model-choices');
const { forked, serial, worlds } = require('./pane-floors');

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce', deviceScaleFactor: process.env.SUPER_AGENT_E2E_SHOTS ? 2 : 1 });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const root = path.join(__dirname, '../src/renderer');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    await page.setContent('<html lang="zh-CN"><body>' + html.match(/<svg class="ico-sprite"[\s\S]*?<\/svg>/)[0] + html.match(/<section id="board-full"[\s\S]*?<\/section>/)[0] + '</body></html>');
    for (const name of ['tokens', 'style', 'icons', 'board', 'board-float', 'step-flow', 'swarm-figures', 'workflow-pane', 'artifacts-pane']) await page.addStyleTag({ path: path.join(root, name + '.css') });
    for (const name of ['../tool-words', 'icons', 'ai-face', 'step-flow', 'collab-stream', 'swarm-figures', 'collaboration', 'artifacts-pane', 'workflow-pane']) await page.addScriptTag({ path: path.join(root, name + '.js') });
    await page.evaluate(() => {
      document.querySelector('#board-full').hidden = false;
      const nameOf = id => ({ deepseek: 'DeepSeek', claude: 'Claude', codex: 'ChatGPT (Codex)', antigravity: 'Gemini' })[id];
      window.peers = [['codex', 'gpt-6.2-sol', 27, 32, 37, 15, 18, 21], ['claude', 'sonnet', 22, 32, 21, 17, 21, 50],
        ['antigravity', 'gemini-4-neon-high', 12, 14, 14, 9, 10, 14], ['deepseek', 'default', 7, 14, 9, 5, 9, 8]]
        .map(([provider, model, positive, votes, seconds, passed, checks, price]) =>
          ({ provider, model, positive, votes, ms: seconds * votes * 1000, checks, passed, runs: votes, cents: price * votes, kind: 'coder', sources: 3 }));
      window.artifacts = window.ArtifactsPane.mount(document.querySelector('#board-artifacts'), { nameOf, onOpen: id => { window.opened = id; } });
      window.workflow = window.WorkflowPane.mount(document.querySelector('#board-workflow'), { nameOf, onSelectNode: t => { window.target = t; window.artifacts.focusTarget(t); }, onOpenEvidence: t => { window.opened = t.request; }, onOpenWorld: w => { window.opened = w; } });
    });
    const { seats } = compose([], '公交线路优化与换乘时间');
    let now = new Date(2026, 1, 3, 10, 24).getTime();
    const swarm = reviewSwarm(seats, ['codex', 'antigravity'], () => {}, () => now);
    const gate = Promise.withResolvers();
    const ready = Promise.withResolvers();
    const collected = swarm.collect(async (seat, provider) => {
      if (seat === seats[2]) ready.resolve();
      if (seat !== seats[0]) await gate.promise;
      else { await Promise.resolve(); now += 18000; }
      return { comments: [{}, {}], model: provider === 'codex' ? 'gpt-6.3-astra' : 'gemini-4-neon-xhigh' };
    });
    await ready.promise;
    const lab = { id: 'lab', name: '研究层', level: 2, template: 'research', rooms: [] };
    const paper = { id: 'paper', name: '写作层', level: 3, template: 'writing', rooms: [] };
    for (let i = 0; i < 6; i++) {
      const raw = { id: 'r' + i, research: { confirmed: true, status: 'done', roadmap: {}, rounds: [{ n: 1, step: 'decided' }] } };
      lab.rooms.push({ id: raw.id, text: ['高峰时段换乘时间', '候车时间与班次密度', '不同线路的换乘距离', '客流量敏感性分析', '跨区域对照', '独立复现'][i],
        done: true, collaboration: collaboration(lab, raw, {}) });
    }
    const raw = { id: 'p', document: { status: 'done', paper: { index: 3, sections: ['研究方法', '实验结果', '讨论'].map(title => ({ title })) } } };
    raw.document.paper.evidence = { sources: ['公共交通换乘研究 · 走廊 A 早高峰调查'], facts: { F2: '第 2 轮 · 6.8 分钟', F4: '第 4 轮 · 5.2 分钟' },
      values: { F2: '6.8 分钟', F4: '5.2 分钟' },
      factInfo: { F2: { request: 'r0', key: '换乘等待时间', round: 2, checkpoint: 'da4eb17' },
        F4: { request: 'r0', key: '换乘等待时间', round: 4, checkpoint: 'c914b6a' } } };
    Object.assign(raw.document.paper.sections[1], { proofIdentity: 'demo', sourceChecks: [{ id: 'S1', supported: true, evidence: '样本覆盖工作日七点至九点的早高峰' }],
      proof: { identity: 'demo', results: [{ text: '工作日早高峰[[S1]]，平均换乘等待时间从 {{F2}} 降至 {{F4}}。', decision: 'ALLOW' },
        { text: '周末是否有同样的效果？', decision: 'REVIEW', reason: '缺少周末数据' }] } });
    raw.document.paper.evidence.texts = { S1: '样本覆盖工作日七点至九点的早高峰（第 6 页表 2）。' };
    Object.assign(raw.document.paper.sections[2], { title: '实验结果', body: '优化后等待 {{F4}}。周末另记为 {{F9}}。' });
    const data = collaboration(paper, raw, {});
    const t = now - 65000;
    data.history = [['codex', '研究方法 · 核查', 0, 15, 'returned'], ['antigravity', '实验结果 · 核查', 2, 34, 'returned'],
      ['claude', '讨论 · 起草', 5, 23, 'failed'], ['codex', '讨论 · 重试', 24, 38, 'returned'],
      ['claude', '讨论 · 核查', 38, 47, 'returned'], ['codex', '专家审稿 · 席位 1', 47, 65, 'returned'],
      ['antigravity', '专家审稿 · 席位 2', 47, null, 'working']].map(([provider, name, a, b, status]) =>
        ({ provider, name, queued: t + a * 1000, start: t + a * 1000, end: b ? t + b * 1000 : null, status,
          actions: [{ name: 'read', at: t + (a + 4) * 1000, count: 1 }] }));
    data.review = { ...swarm.view, status: 'running' };
    data.checks = [{ name: '原始记录', detail: '保留研究记录' }];
    paper.handoff = '保留交接摘要';
    paper.tickets = [{ from: 'lab', to: 'paper', status: 'done', text: '核对高峰时段' }];
    paper.rooms.push({ id: 'p', done: true, text: '城市公交换乘效率与线路优化', collaboration: data });
    const render = (floors = [paper, lab]) => page.evaluate(floors => { const snap = { project: { name: '城市公交' }, floors }; window.workflow.update(snap); window.artifacts.update(snap); }, floors);
    await page.setViewportSize({ width: 1420, height: 1040 });
    await render();
    const capture = async name => {
      if (!process.env.SUPER_AGENT_E2E_SHOTS) return;
      await page.mouse.move(25, 12);
      await page.evaluate(() => document.activeElement?.blur?.());
      await page.locator('#board-full').screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, name + '.png') });
    };
    const flow = page.locator('#board-workflow'), out = page.locator('#board-artifacts');
    const press = (where, name) => where.getByRole('button', { name, exact: true }).click();

    // 1. The lead, the tasks and the tools, and a person on it takes the pane below to the same task
    assert.match(await flow.locator('.wp-head .wp-title').innerText(), /个执行员 · \d+ 个工具/);
    const busy = flow.locator('.wp-node.is-agent.s-working').first();
    await busy.click();
    assert.equal(await page.evaluate(() => window.target.request), 'p');
    assert.match(await out.locator('.ap-title').innerText(), /城市公交换乘效率/);
    assert.ok(await flow.locator('.wp-wire.is-on').count() >= 1);
    await flow.locator('.wp-more').click();   // the six finished experiments are folded into one line
    assert.ok(await flow.locator('.wp-node.is-agent').count() >= 7);
    await capture('map');

    // 2. 执行: what was written down besides the steps, folded
    await press(out, '执行');
    assert.equal(await out.locator('.co-record').isVisible(), false);
    // unfolded and drawn anew in the same moment, before the browser has said 「toggle」
    await out.getByText('分工、会审与交接').evaluate(n => { n.click(); window.artifacts.refresh(); });
    assert.match((await out.locator('.co-fact').allInnerTexts()).join(' '), /责任编辑.*保留研究记录.*核对高峰时段.*保留交接摘要/s);
    await render();
    assert.ok(await out.locator('.co-record').isVisible(), 'a refresh keeps what was unfolded');
    await capture('record');

    // 3. 回放: the replay, the branches and the events
    await press(out, '回放');
    assert.deepEqual(await out.locator('.sw-tabs .sw-button').allInnerTexts(), ['执行回放', '任务关系', '实时动态']);
    await out.locator('.sw-lane').nth(2).click();
    assert.match(await out.locator('.sw-info').innerText(), /未交回/);
    await out.locator('.sw-cursor').press('End');
    await capture('replay');
    await press(out.locator('.sw-player'), '播放');
    await page.waitForFunction(() => Number(document.querySelector('.sw-cursor').value) > 0);
    await press(out.locator('.sw-player'), '暂停');
    await press(out, '实时动态');
    assert.equal(await out.locator('.cs-rail-svg').count(), 1);
    assert.equal(await out.locator('.cs-now').count(), 1);
    assert.ok(await out.locator('.cs-ev').count() >= 5, 'stream populates events');
    assert.equal(await out.locator('.cs-pcard:visible, .cs-pending-empty:visible').count(), 0, 'what waits for you is on 灵动岛, not here again');
    await out.locator('.cs-ev.has-detail .cs-ev-btn').first().click();
    assert.equal(await out.locator('.cs-ev.has-detail .cs-ev-btn').first().getAttribute('aria-expanded'), 'true');
    await capture('stream');
    await press(out, '任务关系');
    assert.equal(await out.locator('.sw-node[role=button]').count(), 5);
    assert.equal(await out.locator('.sw-node[role=button][data-state=working]').count(), 2);
    assert.equal(await out.locator('.sw-node[role=button][data-state=returned]').count(), 1);
    await out.locator('.sw-node[role=button]').nth(2).click();
    assert.match(await out.locator('.sw-info').innerText(), /可复现性/);
    await out.locator('.sw-node[role=button]').nth(3).click();
    await capture('branches');

    // 4. 证据链, in the same place as the map: a sentence to what it stands on, and a measurement to every sentence that cites it
    await press(flow, '证据链');
    assert.equal(await flow.locator('.wp-map').count(), 0);
    await flow.locator('.sw-node[role=button]').last().click();
    await capture('claims');
    await press(flow, '打开实验');
    assert.equal(await page.evaluate(() => window.opened), 'r0');
    await flow.locator('.sw-picker').selectOption({ index: 1 });
    assert.match(await flow.locator('.sw').innerText(), /缺少周末数据/);
    await flow.locator('.sw-bar').getByRole('button', { name: '从依据查原句' }).click();
    await flow.locator('.sw-picker').selectOption('F4');
    assert.match(await flow.locator('.sw-chart').textContent(), /2 句 · 2\/3 章/);
    assert.equal(await flow.locator('.sw-node[role=button]').count(), 4);
    await flow.locator('.sw-node[role=button]').nth(2).click();
    assert.match(await flow.locator('.sw-quote').innerText(), /第 3 章 · 实验结果.*优化后等待 5\.2 分钟/s);
    await flow.locator('.co-thread').filter({ hasText: '说不准的' }).locator('summary').click();
    assert.match(await flow.locator('.sw').innerText(), /F9 没有登记，1 句在引用/);
    await render();
    assert.equal(await flow.locator('.sw-picker').inputValue(), 'F4', 'a refresh keeps the chosen measurement');
    assert.match(await flow.locator('.sw').innerText(), /F9 没有登记/, 'and what was unfolded');
    await capture('reverse');
    await flow.locator('.sw-picker').selectOption('F2');
    assert.match(await flow.locator('.sw-chart').textContent(), /1 句 · 1\/3 章/);
    await flow.locator('.sw-picker').selectOption('S1');
    assert.match(await flow.locator('.sw-chart').textContent(), /第 6 页、表 2/);
    await press(flow, '看这一句的全部依据');
    assert.equal(await flow.locator('.sw-picker').evaluate(n => n.selectedIndex), 0);
    await flow.locator('.sw-node[role=button]').last().click();
    await press(flow, '还有哪些原句用到它');
    assert.equal(await flow.locator('.sw-picker').inputValue(), 'F4');

    // 5. Nothing runs over the edge, wide or narrow, light or dark
    for (const [width, colorScheme] of [[1260, 'light'], [760, 'dark'], [390, 'light']]) {
      await page.setViewportSize({ width, height: 840 });
      await page.emulateMedia({ colorScheme });
      for (const [where, label] of [[flow, '证据链'], [flow, '流程'], [out, '执行'], [out, '文稿'], [out, '回放']]) {
        await press(where, label);
        for (const pane of ['.wp-pane', '.ap-pane', '.ap-body']) assert.ok(await page.locator(pane).evaluate(n => n.scrollWidth <= n.clientWidth + 1), pane + label + width);
        await capture(label + '-' + width);
      }
    }

    // 6. It goes on: every branch comes back, and the one being looked at stays
    gate.resolve();
    await collected;
    await swarm.edit('codex', async () => ({ comments: [] }));
    data.review.status = 'completed';
    await render();
    assert.equal(await out.locator('.sw-node[role=button][data-state=returned]').count(), seats.length);
    assert.equal(await out.locator('.sw-node[role=button][aria-pressed=true]').getAttribute('data-key'), '3', 'a refresh keeps the chosen branch');
    await press(out, '执行');
    assert.match(await out.locator('.co-record').innerText(), /已汇总意见/);
    await render([]);
    assert.doesNotMatch(await page.locator('#board-full').innerText(), /城市公交换乘/);

    // 7. The flow: three plans side by side and where they meet, a task done in order, and 平行世界
    const shown = { project: { name: '识别精度' }, floors: [forked(), serial()], worlds };
    const flowNode = id => flow.locator('.wp-node[data-id="' + id + '"]');
    await page.evaluate(snap => { window.workflow.update(snap); window.artifacts.update(snap); }, shown);
    for (const [width, colorScheme] of [[1420, 'light'], [1420, 'dark']]) {
      await page.setViewportSize({ width, height: 1040 });
      await page.emulateMedia({ colorScheme });
      await capture('flow-' + colorScheme);
    }
    const ways = [0, 1, 2].map(i => 'q|fork:r2c' + i);
    // ResizeObserver can replace the entire map between boundingBox calls. Measure one layout together.
    const [lead, head, gather, ...boxes] = await flow.evaluate((root, ids) => ids.map(id => {
      const node = root.querySelector('.wp-node[data-id="' + id + '"]');
      if (!node?.checkVisibility()) throw Error('Missing or hidden workflow node: ' + id);
      return node.getBoundingClientRect().toJSON();
    }), ['lead', 'q|fork:2|head', 'q|gather:fork:2', ...ways]);
    assert.ok(lead.x + lead.width < head.x && boxes.every(b => head.x + head.width < b.x && b.x + b.width < gather.x), 'it reads from left to right');
    assert.ok(boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y);
    assert.deepEqual(await flow.locator('.is-agent[data-id*="fork:"] .wp-node-meta').allInnerTexts().then(all => all.map(t => t.replace(/\s+/g, ' '))), ['Opus 5.6 · 强度高', 'gpt-6.3-astra · 强度中', 'gemini-4-neon']);
    assert.deepEqual(await flow.locator('.is-agent[data-id*="fork:"] .wp-node-now').allInnerTexts(), ['审改动', '跑训练 · mAP 0.742', 'mAP 0.761，全部达标']);
    await flowNode(ways[1]).click();
    assert.deepEqual(await page.evaluate(() => [window.target.request, window.target.lane]), ['q', 'fork:r2c1']);
    assert.match(await out.locator('.ap-title').innerText(), /提高识别精度/);
    assert.match(await flow.locator('.wp-side').innerText(), /换损失函数.*思考强度 中.*focal loss，gamma 2/s);
    await flowNode('q|gather:fork:2').click();
    assert.match(await flow.locator('.wp-side').innerText(), /按门槛择优.*1 \/ 3 路交回/s);
    // a task done in order is one wide card; its steps are in the inspector, and one picked there goes to its row below
    assert.equal(await flow.locator('.wp-node.is-step').count(), 0);
    assert.equal(await flowNode('z|main').locator('.wp-track i').count(), 7);
    assert.equal(await flowNode('z|main').locator('.wp-node-now').innerText(), '跑训练');
    // side by side, no card is pressed and no word of model, effort or step is cut, however narrow: the whole flow is zoomed out until both its ends are in sight
    const words = '.wp-field .wp-node-model, .wp-field .wp-node-effort, .wp-field .wp-node-now';
    const cutOff = () => flow.locator(words).evaluateAll(all => all.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.textContent));
    for (const width of [1420, 1100, 860]) {
      await page.setViewportSize({ width, height: 1040 });
      await page.waitForTimeout(100);
      const widths = await flow.locator('.wp-node').evaluateAll(all => all.map(n => n.offsetWidth));
      assert.ok(widths.every(w => w >= 120), width + ': ' + widths);
      assert.deepEqual(await cutOff(), [], 'nothing cut at ' + width);
    }
    assert.ok(await flow.locator('.wp-map').evaluate(n => n.scrollWidth <= n.clientWidth + 1 && n.querySelector('.wp-field').getBoundingClientRect().width < n.querySelector('.wp-field').offsetWidth), 'too narrow for it, the flow is zoomed out, not cut off');
    await capture('flow-860');
    await page.setViewportSize({ width: 1420, height: 1040 });
    // the same pane in the upper frame of the 三框: the inspector is put away until asked for
    await page.evaluate(() => { document.querySelector('#board-workflow').id = 'ws-workflow'; });
    const framed = page.locator('#ws-workflow');
    const again = () => page.evaluate(snap => window.workflow.update(snap), shown);
    await again();
    assert.equal(await framed.locator('.wp-side').count(), 0);
    await framed.locator('.wp-node[data-id="z|main"]').click();
    await capture('flow-framed');
    assert.equal(await framed.locator('.wp-side').count(), 0, 'a task is told of below');
    await framed.getByRole('button', { name: '详情', exact: true }).click();
    assert.match(await framed.locator('.wp-side').innerText(), /实验层/);
    await page.keyboard.press('Escape');
    assert.equal(await framed.locator('.wp-side').count(), 0);
    await framed.locator('.wp-node[data-id="lead"]').click();
    assert.match(await framed.locator('.wp-side').innerText(), /项目总管/, 'the lead has no task below: it opens the inspector');
    await page.keyboard.press('Escape');
    await framed.locator('.wp-node[data-id="world:world-1"]').click();
    assert.match(await framed.locator('.wp-side').innerText(), /包邮吗/);
    await framed.getByRole('button', { name: '详情', exact: true }).click();
    assert.equal(await framed.locator('.wp-side').count(), 0);
    await page.evaluate(() => { document.querySelector('#ws-workflow').id = 'board-workflow'; });
    await again();
    await flowNode('z|main').click();
    await flow.locator('.wp-step-line', { hasText: '改配置' }).click();
    assert.match(await out.locator('.ap-title').innerText(), /学习率/);
    assert.equal(await out.locator('.ap-row.is-target').count(), 1);
    await flowNode('world:world-1').click();
    assert.match(await flow.locator('.wp-side').innerText(), /来自决定\s*包邮吗/);
    await flow.getByRole('button', { name: '去 Memory 打开' }).click();
    assert.deepEqual(await page.evaluate(() => window.opened), { id: 'world-1', at: 123 });
    await page.setViewportSize({ width: 390, height: 840 });
    await page.emulateMedia({ colorScheme: 'light' });
    const cut = await flow.locator('.wp-field .wp-node-model, .wp-field .wp-node-effort').evaluateAll(all => all.filter(n => n.scrollWidth > n.clientWidth + 1).map(n => n.textContent));
    assert.deepEqual(cut, [], 'no model and no effort is cut at 390px');
    assert.ok(await flow.locator('.wp-node-effort').count() >= 3);
    for (const box of ['.wp-pane', '.wp-body', '.wp-map']) assert.ok(await flow.locator(box).evaluate(n => n.scrollWidth <= n.clientWidth + 1), box + ' at 390px');
    await capture('flow-390');
    if (process.env.SUPER_AGENT_E2E_SHOTS) { await flowNode('z|main').scrollIntoViewIfNeeded(); await capture('flow-390-steps'); }

    // At a narrow width the model and its effort both fit, with the vendor still in the inspector.
    const build = { id: 'build', name: '开发层', template: 'build', rooms: [] };
    const task = { id: 'b', text: '测试模型副标', running: true };
    build.rooms.push({ ...task, collaboration: collaboration(build, task, { activity: [{ provider: 'codex', model: 'gpt-6.3-astra', effort: 'high' }] }) });
    await render([build]);
    const card = flow.locator('.wp-node.is-agent');
    const model = card.locator('.wp-node-model');
    assert.equal(await model.innerText(), 'gpt-6.3-astra');
    assert.ok(await model.evaluate(n => n.scrollWidth <= n.clientWidth + 1), 'the model fits at 390px');
    assert.equal(await card.locator('.wp-node-effort').innerText(), '· 强度高');
    await card.click();
    assert.match(await flow.locator('.wp-side').innerText(), /ChatGPT \(Codex\) · gpt-6.3-astra.*思考强度 高/s);
    assert.match(await out.locator('.ap-meta').innerText(), /ChatGPT \(Codex\) · gpt-6.3-astra.*强度高/s);

    // 模型体验 across projects is a page of 排行榜 now (研究实测): the same figure, on that page's own colours
    await page.evaluate(html => { document.querySelector('#board-full').hidden = true; document.body.insertAdjacentHTML('beforeend', html); }, html.match(/<section id="rank-sheet"[\s\S]*?<\/section>/)[0]);
    await page.addStyleTag({ path: path.join(root, 'leaderboard.css') });
    if (!await page.evaluate(() => Boolean(window.Motion))) await page.addScriptTag({ path: path.join(root, 'motion.js') });   // the app loads it before every page
    await page.addScriptTag({ path: path.join(root, 'leaderboard.js') });
    const boards = new ModelChoices(path.join(__dirname, 'no-such-file.json')).leaderboard();
    await page.evaluate(b => window.Leaderboard.open({ modelLeaderboard: async () => b, modelSamples: async () => ({ mine: [], others: window.peers, count: 3 }) }, null, { nameOf: id => ({ codex: 'Codex' })[id] }), boards);
    const sheet = page.locator('#rank-sheet');
    const pageTab = name => sheet.locator('.lb-pages').getByRole('tab', { name, exact: true });
    assert.equal(await pageTab('派活排名').getAttribute('aria-selected'), 'true');
    assert.ok(await sheet.locator('.lb-row').count() > 0);
    await pageTab('研究实测').click();
    assert.equal(await sheet.locator('.lb-list').isVisible(), false, 'the ranking is put away meanwhile');
    await sheet.getByRole('button', { name: /同伴 ·/ }).click();
    await sheet.getByRole('button', { name: '实验代码', exact: true }).click();
    await sheet.locator('.sw-dot').first().click();
    assert.equal(await sheet.locator('.sw-dot').count(), 4);
    assert.match(await sheet.locator('.sw-info').innerText(), /3 份汇总 ｜ 22 \/ 32 次满意/);
    for (const width of [1260, 760, 390]) {
      await page.setViewportSize({ width, height: 840 });
      assert.ok(await sheet.locator('.lb-panel').evaluate(n => n.scrollWidth <= n.clientWidth + 1), '研究实测 ' + width);
      if (process.env.SUPER_AGENT_E2E_SHOTS) await page.screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, 'field-' + width + '.png') });
    }
    await pageTab('派活排名').click();
    assert.ok(await sheet.locator('.lb-list').isVisible());
    assert.equal(await sheet.locator('.sw-dot').count(), 0);
    assert.deepEqual(errors, []);
    console.log('collaboration e2e: ok');
  } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

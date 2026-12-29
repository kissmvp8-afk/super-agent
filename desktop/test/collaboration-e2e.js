'use strict';
// Offline board with a real review queue paused mid-run. The renderer and the task projection are production modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { reviewSwarm } = require('../src/review-swarm');
const { compose } = require('../src/paper-review-panel');
const { collaboration } = require('../src/collaboration');
const { homeCards } = require('../src/pending-cards');
const { ModelChoices } = require('../src/model-choices');

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce', deviceScaleFactor: process.env.SUPER_AGENT_E2E_SHOTS ? 2 : 1 });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const root = path.join(__dirname, '../src/renderer');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    await page.setContent('<html lang="zh-CN"><body>' + html.match(/<svg class="ico-sprite"[\s\S]*?<\/svg>/)[0] + html.match(/<section id="board-full"[\s\S]*?<\/section>/)[0] + '</body></html>');
    for (const name of ['style', 'tokens', 'board', 'step-flow', 'board-float', 'swarm-figures', 'icons']) await page.addStyleTag({ path: path.join(root, name + '.css') });
    await page.addScriptTag({ path: path.join(root, '../tool-words.js') });
    await page.addScriptTag({ path: path.join(root, 'collab-stream.js') });
    await page.addScriptTag({ path: path.join(root, 'swarm-figures.js') });
    await page.addScriptTag({ path: path.join(root, 'collaboration.js') });
    await page.evaluate(() => {
      document.querySelector('#board-full').hidden = false;
      document.querySelector('#board-full').classList.add('show-team');
      document.querySelector('#board-team').setAttribute('aria-pressed', 'true');
      document.querySelector('#board-notes').setAttribute('aria-pressed', 'false');
      document.querySelector('#board-slot').hidden = true;
      document.querySelector('#board-hint').textContent = '离线演示 · 点任务查看步骤、分工和交接';
      const host = document.querySelector('#board-collaboration');
      host.hidden = false;
      window.acted = [];
      window.peers = [['codex', 'gpt-6.2-sol', 27, 32, 37, 15, 18, 21], ['claude', 'sonnet', 22, 32, 21, 17, 21, 50],
        ['antigravity', 'gemini-4-neon-high', 12, 14, 14, 9, 10, 14], ['deepseek', 'default', 7, 14, 9, 5, 9, 8]]
        .map(([provider, model, positive, votes, seconds, passed, checks, price]) =>
          ({ provider, model, positive, votes, ms: seconds * votes * 1000, checks, passed, runs: votes, cents: price * votes, kind: 'coder', sources: 3 }));
      window.board = window.Collaboration.mount(host, {
        open: id => { window.opened = id; },
        cards: (floor, request) => (window.waiting || []).filter(c => c.request === request),
        onPick: async (card, i, reason) => { window.acted.push([card.id, i, reason ?? null]); if (window.refuse) throw new Error(window.refuse); window.waiting = window.waiting.filter(c => c !== card); window.board.refresh(); return 'done'; },
        nameOf: id => ({ deepseek: 'DeepSeek', claude: 'Claude', codex: 'Codex', antigravity: 'Gemini' })[id] });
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
    // the cards themselves come from the same place as in the app
    const cards = homeCards([{ id: 'city:p:left', kind: 'accepting', request: 'p', module: 1, floorName: '写作层', project: 'city' }],
      [{ items: [{ id: 'p', text: '城市公交换乘效率与线路优化', modules: [{ index: 1, name: '实验结果', state: 'accepting' }],
        decisions: [{ number: 1, module: 1, status: 'waiting', question: '「实验结果」的数字和原文对得上吗？', why: '两处统计表都核对过了',
          options: [{ label: '对得上，放行', consequence: '这几句保留，接着往下写。' }, { label: '不对，退回去改', consequence: '带着你的原因重写这一章。' }], recommended: 0 }] }] }], { direct: true });
    await page.evaluate(list => { window.waiting = list; }, cards);
    const render = () => page.evaluate(floors => window.board.update('demo', floors, [], false), [paper, lab]);
    await render();
    await page.setViewportSize({ width: 1420, height: 1040 });
    const capture = async name => {
      if (!process.env.SUPER_AGENT_E2E_SHOTS) return;
      await page.mouse.move(25, 12);
      await page.evaluate(() => {
        document.activeElement?.blur?.();
        document.querySelector('#board-hint').textContent = '离线演示 · 全部数据均为示例';
      });
      await page.locator('#board-full').screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, name + '.png') });
    };
    const tab = label => page.locator('.sw-tabs').getByRole('button', { name: label }).click();
    // Default 1st tab is 实时动态: verify pending queue, live divider, SVG rail, and inline expansion
    assert.equal(await page.locator('.sw-tabs').getByRole('button', { name: '实时动态' }).getAttribute('aria-pressed'), 'true');
    assert.ok(await page.locator('.cs-rail-svg').count() === 1);
    assert.ok(await page.locator('.cs-now').count() === 1);
    assert.equal(await page.locator('.cs-now-pill.is-live:visible, .co-working-pill:visible').count(), 1);
    assert.equal(await page.locator('.co-working-pill').isVisible(), false);
    const facts = page.locator('.co-detail .co-fact:visible');
    assert.doesNotMatch((await facts.allInnerTexts()).join(' '), /责任编辑|核对高峰时段/);
    assert.match((await facts.allInnerTexts()).join(' '), /保留研究记录.*保留交接摘要/s);
    assert.ok(await page.locator('.cs-ev').count() >= 5, 'stream populates events');
    assert.ok(await page.locator('.cs-pcard').count() >= 1, 'pending review card rendered above 现在');
    await page.locator('.cs-pcard-toggle').first().click();
    assert.equal(await page.locator('.cs-pcard-toggle').first().getAttribute('aria-expanded'), 'true');
    await page.locator('.cs-ev.has-detail .cs-ev-btn').first().click();
    assert.equal(await page.locator('.cs-ev.has-detail .cs-ev-btn').first().getAttribute('aria-expanded'), 'true');
    await capture('stream');
    await tab('任务关系');
    assert.equal(await page.locator('.co-working-pill').isVisible(), true);
    assert.match((await facts.allInnerTexts()).join(' '), /责任编辑.*核对高峰时段/s);
    assert.equal(await page.locator('.sw-node[role=button]').count(), 5);
    await page.locator('.sw-node[role=button]').nth(2).click();
    assert.match(await page.locator('.sw-info').innerText(), /可复现性/);
    await capture('branches');
    await tab('执行回放');
    await page.locator('.sw-lane').nth(2).click();
    assert.match(await page.locator('.sw-info').innerText(), /未交回/);
    await page.locator('.sw-cursor').press('End');
    await capture('replay');
    await page.locator('.sw-player').getByRole('button', { name: '播放' }).click();
    await page.waitForFunction(() => Number(document.querySelector('.sw-cursor').value) > 0);
    await page.locator('.sw-player').getByRole('button', { name: '暂停' }).click();
    await tab('证据追溯');
    await page.locator('.sw-node[role=button]').last().click();
    await capture('claims');
    await page.getByRole('button', { name: '打开实验' }).click();
    assert.equal(await page.evaluate(() => window.opened), 'r0');
    await page.locator('.sw-picker').selectOption({ index: 1 });
    assert.match(await page.locator('.sw').innerText(), /缺少周末数据/);
    // the other way round: a measurement to every sentence that cites it, two chapters of one name kept apart
    await page.locator('.sw-bar').getByRole('button', { name: '从依据查原句' }).click();
    await page.locator('.sw-picker').selectOption('F4');
    assert.match(await page.locator('.sw-chart').textContent(), /2 句 · 2\/3 章/);
    assert.equal(await page.locator('.sw-node[role=button]').count(), 4);
    await page.locator('.sw-node[role=button]').nth(2).click();
    assert.match(await page.locator('.sw-quote').innerText(), /第 3 章 · 实验结果.*优化后等待 5\.2 分钟/s);
    await page.locator('.co-thread').filter({ hasText: '说不准的' }).locator('summary').click();
    assert.match(await page.locator('.sw').innerText(), /F9 没有登记，1 句在引用/);
    await render();
    assert.equal(await page.locator('.sw-picker').inputValue(), 'F4', 'a refresh keeps the chosen measurement');
    assert.match(await page.locator('.sw').innerText(), /F9 没有登记/, 'and what was unfolded');
    await capture('reverse');
    await page.locator('.sw-picker').selectOption('F2');
    assert.match(await page.locator('.sw-chart').textContent(), /1 句 · 1\/3 章/);
    await page.locator('.sw-picker').selectOption('S1');
    assert.match(await page.locator('.sw-chart').textContent(), /第 6 页、表 2/);
    await capture('reverse-source');
    await page.getByRole('button', { name: '看这一句的全部依据' }).click();
    assert.equal(await page.locator('.sw-picker').evaluate(n => n.selectedIndex), 0);
    await page.locator('.sw-node[role=button]').last().click();
    await page.getByRole('button', { name: '还有哪些原句用到它' }).click();
    assert.equal(await page.locator('.sw-picker').inputValue(), 'F4');
    assert.deepEqual(await page.locator('.sw-tabs .sw-button').allInnerTexts(), ['实时动态', '任务关系', '执行回放', '证据追溯'], 'the experience of every project is on 排行榜, not on one task');
    await tab('任务关系');
    assert.equal(await page.locator('.sw-node[role=button][data-state=working]').count(), 2);
    assert.equal(await page.locator('.sw-node[role=button][data-state=returned]').count(), 1);
    assert.equal(await page.locator('.co-fold .co-row').count(), 6, 'finished tasks fold into one line');
    await page.locator('.sw-node[role=button]').nth(3).click();
    await page.locator('.co-detail').evaluate(n => { n.scrollTop = 0; });
    for (const [width, colorScheme] of [[1260, 'light'], [760, 'dark'], [390, 'light']]) {
      await page.setViewportSize({ width, height: 840 });
      await page.emulateMedia({ colorScheme });
      for (const label of ['实时动态', '执行回放', '证据追溯', '任务关系']) {
        await tab(label);
        if (label === '实时动态') { await page.locator('.cs-pcard-toggle').first().click(); await capture('stream-' + width); }
        if (label === '证据追溯') await capture('reverse-' + width);
        assert.ok(await page.locator('.co-detail').evaluate(n => n.scrollWidth <= n.clientWidth + 1), label + width);
      }
      if (process.env.SUPER_AGENT_E2E_SHOTS)
        await page.screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, 'swarm-' + width + '.png') });
    }
    gate.resolve();
    await collected;
    await swarm.edit('codex', async () => ({ comments: [] }));
    data.review.status = 'completed';
    await render();
    assert.equal(await page.locator('.sw-node[role=button][data-state=returned]').count(), seats.length);
    assert.equal(await page.locator('.sw-node[role=button][aria-pressed=true]').getAttribute('data-key'), '3', 'a refresh keeps the chosen branch');
    assert.match(await page.locator('.co-detail').innerText(), /已汇总意见/);
    assert.equal(await page.locator('.co-row').count(), 7);
    // What waits for the person: done in place with one click; a refusal and a half-written reason stay on the card
    await page.setViewportSize({ width: 1260, height: 840 });
    await tab('实时动态');
    await page.locator('.cs-pcard-toggle').first().click();
    await render();
    assert.equal(await page.locator('.cs-pcard.is-open').count(), 1, 'still unfolded after a refresh');
    await page.locator('.cs-choice').nth(1).click();
    await page.locator('.cs-sendback-input').fill('周末的数据没写');
    await capture('send-back');
    await page.evaluate(() => { window.refuse = '这件事已经变了'; });
    await page.locator('.cs-sendback .cs-btn-warn').click();
    await page.getByText('这件事已经变了').waitFor();
    assert.equal(await page.locator('.cs-sendback-input').inputValue(), '周末的数据没写');
    await page.evaluate(() => { window.refuse = ''; });
    await page.locator('.cs-reason').first().click();
    await page.locator('.cs-pcard').waitFor({ state: 'detached' });
    assert.deepEqual(await page.evaluate(() => window.acted.map(a => a.slice(1))), [[1, '周末的数据没写'], [1, cards[0].options[1].reasons[0]]]);
    assert.ok(await page.locator('.cs-pending-empty').isVisible());
    await page.evaluate(() => window.board.update('other', [], [], false));
    assert.doesNotMatch(await page.locator('.co-view').innerText(), /城市公交/);

    // 模型体验 across projects is a page of 排行榜 now (研究实测): the same figure, on that page's own colours
    await page.evaluate(html => { document.querySelector('#board-full').hidden = true; document.body.insertAdjacentHTML('beforeend', html); }, html.match(/<section id="rank-sheet"[\s\S]*?<\/section>/)[0]);
    await page.addStyleTag({ path: path.join(root, 'leaderboard.css') });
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

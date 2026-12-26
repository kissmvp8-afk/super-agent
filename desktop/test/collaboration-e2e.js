'use strict';
// Offline board with a real review queue paused mid-run. The renderer and the task projection are production modules.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { reviewSwarm } = require('../src/review-swarm');
const { compose } = require('../src/paper-review-panel');
const { collaboration } = require('../src/collaboration');

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const root = path.join(__dirname, '../src/renderer');
    const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
    await page.setContent('<html lang="zh-CN"><body>' + html.match(/<svg class="ico-sprite"[\s\S]*?<\/svg>/)[0] + html.match(/<section id="board-full"[\s\S]*?<\/section>/)[0] + '</body></html>');
    for (const name of ['style', 'tokens', 'board', 'step-flow', 'board-float', 'swarm-figures', 'icons']) await page.addStyleTag({ path: path.join(root, name + '.css') });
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
      const others = [['codex', 'gpt-6.2-sol', 27, 32, 37, 15, 18, 21], ['claude', 'sonnet', 22, 32, 21, 17, 21, 50],
        ['antigravity', 'gemini-4-neon-high', 12, 14, 14, 9, 10, 14], ['deepseek', 'default', 7, 14, 9, 5, 9, 8]]
        .map(([provider, model, positive, votes, seconds, passed, checks, price]) =>
          ({ provider, model, positive, votes, ms: seconds * votes * 1000, checks, passed, runs: votes, cents: price * votes, kind: 'coder', sources: 3 }));
      window.board = window.Collaboration.mount(host, { samples: async () => ({ mine: [], others, count: 3 }),
        open: id => { window.opened = id; },
        onAction: async (action, payload, note) => { window.acted.push({ action, payload, note }); },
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
    Object.assign(raw.document.paper.sections[1], { proofIdentity: 'demo', sourceChecks: [{ id: 'S1', supported: true, evidence: '样本覆盖工作日七点至九点的早高峰。' }],
      proof: { identity: 'demo', results: [{ text: '工作日早高峰[[S1]]，平均换乘等待时间从 {{F2}} 降至 {{F4}}。', decision: 'ALLOW' },
        { text: '周末是否有同样的效果？', decision: 'REVIEW', reason: '缺少周末数据' }] } });
    const data = collaboration(paper, raw, {});
    const t = now - 65000;
    data.history = [['codex', '研究方法 · 核查', 0, 15, 'returned'], ['antigravity', '实验结果 · 核查', 2, 34, 'returned'],
      ['claude', '讨论 · 起草', 5, 23, 'failed'], ['codex', '讨论 · 重试', 24, 38, 'returned'],
      ['claude', '讨论 · 核查', 38, 47, 'returned'], ['codex', '专家审稿 · 席位 1', 47, 65, 'returned'],
      ['antigravity', '专家审稿 · 席位 2', 47, null, 'working']].map(([provider, name, a, b, status]) =>
        ({ provider, name, queued: t + a * 1000, start: t + a * 1000, end: b ? t + b * 1000 : null, status,
          actions: [{ name: 'read', at: t + (a + 4) * 1000, count: 1 }] }));
    data.review = { ...swarm.view, status: 'running' };
    paper.rooms.push({ id: 'p', done: true, text: '城市公交换乘效率与线路优化', collaboration: data });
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
    assert.ok(await page.locator('.cs-ev').count() >= 5, 'stream populates events');
    assert.ok(await page.locator('.cs-pcard').count() >= 1, 'pending review card rendered above 现在');
    await page.locator('.cs-pcard-toggle').first().click();
    assert.equal(await page.locator('.cs-pcard-toggle').first().getAttribute('aria-expanded'), 'true');
    await page.locator('.cs-ev.has-detail .cs-ev-btn').first().click();
    assert.equal(await page.locator('.cs-ev.has-detail .cs-ev-btn').first().getAttribute('aria-expanded'), 'true');
    await capture('stream');
    await tab('任务关系');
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
    await tab('模型体验');
    await page.getByRole('button', { name: /同伴 ·/ }).click();
    await page.getByRole('button', { name: '实验代码', exact: true }).click();
    await page.locator('.sw-dot').first().click();
    await capture('models');
    assert.equal(await page.locator('.sw-dot').count(), 4);
    await tab('任务关系');
    assert.equal(await page.locator('.sw-node[role=button][data-state=working]').count(), 2);
    assert.equal(await page.locator('.sw-node[role=button][data-state=returned]').count(), 1);
    assert.equal(await page.locator('.co-fold .co-row').count(), 6, 'finished tasks fold into one line');
    await page.locator('.sw-node[role=button]').nth(3).click();
    await page.locator('.co-detail').evaluate(n => { n.scrollTop = 0; });
    for (const [width, colorScheme] of [[1260, 'light'], [760, 'dark'], [390, 'light']]) {
      await page.setViewportSize({ width, height: 840 });
      await page.emulateMedia({ colorScheme });
      for (const label of ['实时动态', '执行回放', '证据追溯', '模型体验', '任务关系']) {
        await tab(label);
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
    // Verify inline pending review approve/send-back + undo + flush on project switch
    data.pending = [{
      id: 'e2e:proof:1',
      kind: 'paper-proof',
      scope: 'room',
      lane: 'main',
      title: '核对「实验结果」证据',
      summary: '早高峰数据已核对，等待放行或退回重写',
      basis: {
        text: '新增两处统计表修正。',
        files: [{ path: 'paper/results.tex', added: 24, removed: 6 }],
        metrics: [{ label: '已核查章节', value: '2 / 3', tone: 'ok' }],
      },
      actions: {
        mode: 'approve-sendback',
        undoable: true,
        primary: { label: '核对放行', action: 'doc-confirm-evidence', payload: { request: 'p', identity: 'demo' } },
        sendBack: { label: '退回重写', placeholder: '写一句修改意见…', required: true, action: 'doc-revise-section', payload: { request: 'p', index: 1 } },
        openFallback: true,
      },
    }];
    await render();
    await page.setViewportSize({ width: 1260, height: 840 });
    await tab('实时动态');
    await page.locator('.cs-pcard-toggle').first().click();
    assert.ok(await page.locator('.cs-diff-bar').count() === 1, 'diff bar rendered inside inline review card');
    await page.locator('.cs-btn-primary').first().click();
    await page.locator('.cs-toast:not([hidden])').waitFor();
    await page.locator('.cs-toast-undo').click();
    assert.equal(await page.locator('.cs-pcard').count(), 1, 'undo restored pending card');
    assert.equal(await page.evaluate(() => window.acted.length), 0, 'undo cancelled commit');
    await page.locator('.cs-btn-primary').first().click();
    await page.locator('.cs-toast:not([hidden])').waitFor();
    await page.evaluate(() => window.board.update('other', [], [], false));
    assert.equal(await page.evaluate(() => window.acted.length), 1, 'project switch flushed pending undo commit');
    assert.doesNotMatch(await page.locator('.co-view').innerText(), /城市公交/);
    assert.deepEqual(errors, []);
    console.log('collaboration e2e: ok');
  } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

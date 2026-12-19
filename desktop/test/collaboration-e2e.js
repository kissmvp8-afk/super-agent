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
    for (const name of ['style', 'tokens', 'board', 'icons']) await page.addStyleTag({ path: path.join(root, name + '.css') });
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
      window.board = window.Collaboration.mount(host, { nameOf: id => ({ claude: 'Claude', codex: 'Codex', antigravity: 'Gemini' })[id] });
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
      return { comments: [{}, {}], model: provider === 'codex' ? 'gpt-6.2-astra' : 'gemini-4-neon-xhigh' };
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
    const data = collaboration(paper, raw, {});
    data.review = { ...swarm.view, status: 'running' };
    paper.rooms.push({ id: 'p', done: true, text: '城市公交换乘效率与线路优化', collaboration: data });
    const render = () => page.evaluate(floors => window.board.update('demo', floors, [], false), [paper, lab]);
    await render();
    assert.equal(await page.locator('.co-working').count(), 2);
    assert.equal(await page.locator('.co-returned').count(), 1);
    await page.locator('.co-more summary').first().click();
    for (const [width, colorScheme] of [[1260, 'light'], [760, 'dark'], [390, 'light']]) {
      await page.setViewportSize({ width, height: 840 });
      await page.emulateMedia({ colorScheme });
      assert.ok(await page.locator('.co-detail').evaluate(n => n.scrollWidth <= n.clientWidth + 1));
      if (process.env.SUPER_AGENT_E2E_SHOTS)
        await page.screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, 'swarm-' + width + '.png') });
    }
    gate.resolve();
    await collected;
    await swarm.edit('codex', async () => ({ comments: [] }));
    data.review.status = 'completed';
    await render();
    assert.equal(await page.locator('.co-returned').count(), seats.length);
    assert.equal(await page.locator('.co-more[open]').count(), 1);
    assert.match(await page.locator('.co-detail').innerText(), /已汇总意见/);
    assert.equal(await page.locator('.co-row').count(), 7);
    await page.evaluate(() => window.board.update('other', [], [], false));
    assert.doesNotMatch(await page.locator('.co-view').innerText(), /城市公交/);
    assert.deepEqual(errors, []);
    console.log('collaboration e2e: ok');
  } finally { await browser.close(); }
}
main().catch(e => { console.error(e); process.exitCode = 1; });

'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { districtView, projectId } = require('../src/attention');
const { findings } = require('../src/patrol');

// Drive both the board and the street through the production snapshot; the browser clock measures the idle intervals.
module.exports = async function verifyStreet(browser) {
  const page = await browser.newPage({ viewport: { width: 900, height: 840 }, reducedMotion: 'no-preference' });
  try {
    const src = path.join(__dirname, '../src/renderer');
    await page.clock.install({ time: new Date('2026-11-27T12:00:00Z') });
    await page.setContent('<main id="neighborhood" class="city-host"></main>');
    await page.addStyleTag({ path: path.join(src, 'neighborhood.css') });
    for (const f of ['mascots', 'city-model', 'city-street', 'neighborhood'])
      await page.addScriptTag({ path: path.join(src, f + '.js') });
    const folders = ['/test/甲', '/test/乙', '/test/丙'];
    const projects = folders.map((folder, i) => ({
      folder,
      id: projectId(folder),
      name: ['甲', '乙', '丙'][i],
      items: [],
      brief: { floors: [{ id: 'f', template: 'build', name: '开发层', level: 1, state: 'active', rooms: [] }] },
    }));
    const now = Date.now(),
      old = now - 3600000;
    const evidence = {
      projects: folders.map((folder, i) => ({
        folder,
        steps: i === 0 ? [{ request: 'r1', step: 'write', name: '规划', lastActivity: old }] : [],
        training: i === 1 ? [{ request: 'r2', name: '训练', job: 'j', lastSeen: old }] : [],
        checks: i === 2 ? [{ request: 'r3', module: 0, name: '验收', signature: 'e', count: 2 }] : [],
      })),
      disks: [{ device: 4, folder: folders[2], total: 50e9, free: 20e6 }],
      quotas: [{ id: 'claude', name: 'Claude', left: 4, at: now, resetsAt: now + 60000 }],
    };
    const snapshot = () =>
      districtView(projects, {
        patrol: findings(evidence, { now }),
        patrolAt: now,
        budget: { reached: true, month: '2026-11', pending: [] },
      });
    const update = () => page.evaluate(([p, s]) => window.city.update(p, s), [projects, snapshot()]);
    await page.evaluate(() => {
      window.city = Neighborhood.mount(document.querySelector('main'), { onVisit() {} });
    });
    await update();
    await page.locator('.city-preview').click();
    const scene = page.locator('dialog .city-stage'),
      board = page.locator('dialog .city-card');
    await scene.locator('.city-flag').first().waitFor();
    const counts = () =>
      Promise.all(projects.map((p) => scene.locator('[data-project="' + p.id + '"] span').allTextContents()));
    assert.deepEqual(await counts(), [['1'], ['1'], ['2']]);
    await scene.locator('[data-project="' + projects[2].id + '"]').click();
    assert.equal(await page.locator(':focus').getAttribute('data-project'), projects[2].id);
    assert.equal(await board.locator('[data-entry]').count(), 6);
    evidence.projects[2].checks = [];
    evidence.disks = [];
    await update();
    assert.deepEqual(await counts(), [['1'], ['1'], []]);
    assert.equal(await board.locator('[data-entry]').count(), 4);
    assert.equal(await board.locator('[data-project="' + projects[2].id + '"]').count(), 0);
    await board.getByRole('button', { name: '收起卡片' }).click();
    await page.clock.pauseAt(new Date('2026-11-27T12:00:30Z'));
    const moving = () => scene.locator('[data-walking]').count();
    const where = (kind) => scene.locator('.city-' + kind).evaluate((b) => [b.style.left, b.style.top]);
    // Begin a fresh visible interval so no screenshot or browser startup time changes its deadline.
    const visibility = async (hidden) =>
      page.evaluate((h) => {
        Object.defineProperty(document, 'hidden', { configurable: true, value: h });
        document.dispatchEvent(new Event('visibilitychange'));
      }, hidden);
    await visibility(true);
    await visibility(false);
    const guardStart = await where('guard');
    await page.clock.fastForward(179900);
    assert.equal(await moving(), 0);
    await page.clock.runFor(1000);
    assert.equal(await scene.locator('.city-guard[data-walking]').count(), 1);
    assert.notDeepEqual(await where('guard'), guardStart);
    await page.clock.runFor(3500);
    assert.equal(await moving(), 0);
    const parked = await where('guard');
    await page.clock.fastForward(50000);
    assert.deepEqual(await where('guard'), parked);
    await page.clock.fastForward(5600);
    await page.clock.runFor(250);
    assert.equal(await scene.locator('.city-cleaner[data-walking]').count(), 1);
    await visibility(true);
    const held = await where('cleaner');
    await page.clock.fastForward(600000);
    assert.deepEqual(await where('cleaner'), held);
    assert.equal(await moving(), 0);
    await visibility(false);
    await page.emulateMedia({ reducedMotion: 'reduce' });
    // The media change reaches the page a moment later in real time; then the two stand at their fixed spots.
    await page.waitForFunction(() => matchMedia('(prefers-reduced-motion: reduce)').matches);
    await page.waitForTimeout(300);
    await page.clock.runFor(50);
    const calm = await where('guard');
    await page.clock.fastForward(900000);
    assert.deepEqual(await where('guard'), calm);
    assert.equal(await moving(), 0);
    await page.evaluate((p) => {
      window.city.update(p, { items: [] });
      window.city.board();
    }, projects);
    await board.getByText('暂时没有要你处理的事').waitFor();
    assert.equal(await scene.locator('.city-flag').count(), 0);
  } finally {
    await page.close();
  }
};

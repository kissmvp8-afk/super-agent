'use strict';
// No account needed. Run with CHROMIUM_PATH=/path/to/chromium node test/curve-cursor-e2e.js
const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');

async function main() {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ reducedMotion: 'reduce', timezoneId: 'UTC', viewport: { width: 360, height: 700 } });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setContent('<main></main><section></section>');
    const file = name => path.join(__dirname, '../src/renderer', name);
    for (const name of ['tokens', 'room', 'research-charts']) await page.addStyleTag({ path: file(name + '.css') });
    for (const name of ['room', 'research-charts']) await page.addScriptTag({ path: file(name + '.js') });
    await page.evaluate(() => {
      const host = document.querySelector('main');
      window.draw = (n, request = 'a') => {
        const rounds = [
          { n: 1, data: { curves: { loss: [[2, 1], [6, 0.7], [n, 0.2]] }, curveTimes: { loss: [null, Date.UTC(2026, 4, 6, 12, 3, 4), null] } } },
          { n: 2, data: { curves: { loss: [[2, 3], [9, 0.4]] } } },
        ];
        if (!ResearchCharts.afterDrag(host, () => window.draw(n, request)))
          host.replaceChildren(ResearchCharts.curveChart('loss', rounds, '损失', request));
      };
      window.draw(10);
      document.querySelector('section').append(Room.spark({ metric: { label: '距离', unit: '米' },
        points: [{ n: 0, value: 0.9 }, { n: 3, value: 0.4 }] }, 'msg', text => { window.draft = text; }));
    });
    const plot = page.locator('main [role=slider]');
    const text = () => plot.getAttribute('aria-valuetext');
    const box = await plot.boundingBox();
    await page.mouse.move(box.x + box.width * 0.97, box.y + 35);
    await page.mouse.down();
    await page.evaluate(() => window.draw(20));
    await page.mouse.move(box.x + box.width * 0.54, box.y + 16, { steps: 4 });
    await page.mouse.up();
    await page.waitForFunction(() => document.querySelector('.rs-curve').textContent.includes('20 步'));
    assert.match(await text(), /第 6 步.*第 1 轮 0.7（05\/06 12:03:04）.*第 2 轮 —/);
    await plot.press('ArrowRight');
    assert.match(await text(), /第 9 步.*第 1 轮 —.*第 2 轮 0.4/);
    await page.evaluate(() => window.draw(30, 'other'));
    assert.match(await text(), /第 30 步/);
    await page.evaluate(() => window.draw(30));
    assert.match(await text(), /第 9 步/);
    await page.locator('main').getByText('最新').click();
    await page.evaluate(() => window.draw(40));
    assert.match(await text(), /第 40 步/);
    const spark = page.locator('section [role=slider]');
    await spark.press('Home');
    assert.match(await spark.getAttribute('aria-valuetext'), /基线.*距离 0.9 米/);
    await page.getByText('追问这点').click();
    assert.match(await page.evaluate(() => window.draft), /基线.*0.9 米/);
    assert.deepEqual(errors, []);
    console.log('curve cursor e2e: ok');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exit(1); });

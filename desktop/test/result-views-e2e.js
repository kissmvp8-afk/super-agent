'use strict';
// The pages that show results, in a plain browser with made-up numbers: the experiment curves while a training log keeps arriving,
// the ranking page by keyboard, and a double click on a design picture. No account, no network. PW_CHROMIUM names another browser.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { ModelChoices } = require('../src/model-choices');
const { source } = require('./report-card-source');

const round = (n, value, curve) => ({ n, title: '第 ' + n + ' 次', step: 'decided', run: { tail: '', live: null },
  verdict: [{ key: 'ret', label: '回报', value, pass: value >= -110 }], data: { metrics: { ret: value }, curves: { val_error: curve } } });
const line = (points, k) => Array.from({ length: points }, (_, i) => [i * 10, k * (2 + Math.sin(i / 3))]);

// 聊天室汇报卡里的「实测图览」：真的 roundReportCard，配上电脑页面的全部样式。SUPER_AGENT_E2E_SHOTS=<文件夹> 存深色和浅色各一张。
async function reportCard(browser) {
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } }), errors = [];
  page.setDefaultTimeout(5000);
  page.on('pageerror', e => errors.push(e.message));
  const dir = path.join(__dirname, '../src/renderer'), html = fs.readFileSync(path.join(dir, 'index.html'), 'utf8');
  await page.setContent('<div id="chat" style="display:block;position:static;width:640px;height:auto"><div id="project-hub" class="project-hub"><div class="hub-stream"><div class="hub-msg floor has-ava" id="said"></div></div></div></div>'
    + html.match(/<div id="shot-modal"[\s\S]*?<img id="shot-img"[^>]*>\s*<\/div>\s*<\/div>/)[0]);
  for (const [, name] of html.matchAll(/<link rel="stylesheet" href="([\w-]+\.css)">/g)) await page.addStyleTag({ path: path.join(dir, name) });
  for (const name of ['motion', 'redraw', 'research-charts', 'room', 'result-figures']) await page.addScriptTag({ path: path.join(dir, name + '.js') });
  const figures = require('../src/research-figures').forChat([
    { kind: 'bars', title: '刹车距离', unit: 'm', items: [{ label: '基线', value: 0.8 }, { label: '去掉前馈', value: 0.64, err: 0.05 }, { label: '现在', value: 0.5, err: 0.02, main: true }] },
    { kind: 'matrix', title: '认得对不对', labels: ['裂缝', '接缝', '阴影'], values: [[91, 5, 4], [2, 95, 3], [6, 2, 92]] },
    { kind: 'images', title: '检测对比', items: [1, 2, 3].map(k => ({ label: ['雨天', '夜里', '很长很长的一个样例名字'][k - 1], id: 'job1/fig-' + String(k).repeat(16) + '.png' })) }]);
  await page.addScriptTag({ content: '{ const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };\n'
    + 'const button = (text, cls, fn) => { const b = el("button", cls, text); b.type = "button"; b.addEventListener("click", fn); return b; };\n'
    + 'const $ = id => document.getElementById(id), ui = { shotClose: $("shot-close") }, requestsById = new Map([["q1", {}]]), openById = () => {}, addChatDraft = () => {};\n'
    + 'const openShot = (src, title) => { $("shot-img").src = src; $("shot-title").textContent = title; $("shot-modal").hidden = false; };\n'
    + 'window.asked = []; const SIZES = [[640, 400], [300, 500], [900, 300]];\n'
    + 'const api = { researchFigureImage: async (request, id) => { window.asked.push(id); const [w, h] = SIZES[window.asked.length % 3], c = document.createElement("canvas"); c.width = w; c.height = h;'
    + ' const g = c.getContext("2d"); g.fillStyle = "#777"; g.fillRect(0, 0, w, h); g.fillStyle = "#ddd"; g.fillRect(w * .2, h * .3, w * .4, h * .4); return c.toDataURL("image/png"); } };\n'
    + source() + '\nwindow.draw = figures => { const m = { id: "m1", text: "第 2 轮做完了。", report: { request: "q1", round: 2, metric: { label: "刹车距离", unit: "m", op: "<=", target: 0.5 },'
    + ' points: [{ n: 0, value: .8 }, { n: 1, value: .64 }, { n: 2, value: .5 }], facts: [], ...(figures ? { figures } : {}) } };'
    + ' const card = roundReportCard(m, { template: "research" }); $("said").replaceChildren(card); return card; }; }' });
  await page.evaluate(list => { window.draw(list); }, figures);
  await page.waitForFunction(() => document.querySelectorAll('.rep-shot:not([hidden]) img').length === 3 && document.querySelectorAll('.rep-chart svg').length === 2);

  const look = () => page.evaluate(() => {
    const box = n => { const r = n.getBoundingClientRect(); return { x: r.x, y: r.y, r: r.right, w: r.width, h: r.height }; }, card = document.querySelector('.rep-card');
    return { card: box(card), wide: card.scrollWidth - card.clientWidth, charts: [...document.querySelectorAll('.rep-chart')].map(box), shots: [...document.querySelectorAll('.rep-shot img')].map(box),
      names: [...document.querySelectorAll('.rep-shot span')].map(n => n.getBoundingClientRect().width), ready: [...document.querySelectorAll('.rep-shot img')].every(i => i.complete && i.naturalWidth > 0),
      viz: box(document.querySelector('.rep-viz')), figs: box(document.querySelector('.rep-figs')) };
  });
  const fits = v => {
    assert.ok(v.wide <= 0, 'nothing sticks out of the card');
    assert.deepEqual(new Set(v.shots.map(s => Math.round(s.h))).size, 1, 'the pictures are equally high');
    for (const b of [...v.charts, ...v.shots]) assert.ok(b.w > 40 && b.x >= v.card.x && b.r <= v.card.r + .5, JSON.stringify(b));
    v.names.forEach((w, i) => assert.ok(w <= v.shots[i].w + .5, 'a long name does not widen its picture'));
  };
  const first = await look();
  fits(first);
  assert.ok(first.figs.y >= first.viz.y + first.viz.h, 'under the small curve');
  assert.ok(Math.abs(first.charts[0].y - first.charts[1].y) < 1, 'the small drawings stand side by side');

  // the room is redrawn: everything is there in the very next frame, as high as before, and nothing is fetched again
  const again = await page.evaluate(async list => {
    const was = document.querySelector('.rep-card').offsetHeight;
    window.draw(list);
    const now = document.querySelector('.rep-card').offsetHeight;
    await new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    return { was, now, then: document.querySelector('.rep-card').offsetHeight, ready: [...document.querySelectorAll('.rep-shot img')].every(i => i.complete && i.naturalWidth > 0), drawn: document.querySelectorAll('.rep-chart svg').length, asked: window.asked.length };
  }, figures);
  assert.deepEqual(again, { was: again.was, now: again.was, then: again.was, ready: true, drawn: 2, asked: 3 });

  // by keyboard: a picture opens large and the way out has the focus
  await page.locator('.rep-shot').first().focus();
  await page.keyboard.press('Enter');
  await page.locator('#shot-modal').waitFor();
  assert.equal(await page.locator('#shot-title').innerText(), '第 2 轮 · 雨天');
  assert.equal(await page.evaluate(() => document.activeElement.id), 'shot-close');
  await page.evaluate(() => { document.getElementById('shot-modal').hidden = true; });

  // black, white and grey only, day and night; a narrow chat wraps instead of spilling
  for (const colorScheme of ['light', 'dark']) {
    await page.emulateMedia({ colorScheme, reducedMotion: 'reduce' });
    const tints = await page.evaluate(() => [...document.querySelectorAll('.rep-figs, .rep-figs *')].flatMap(n => { const s = getComputedStyle(n); return [s.color, s.backgroundColor, s.borderTopColor, s.fill, s.stroke]; })
      .map(c => c.match(/^rgba?\((\d+), (\d+), (\d+)/)).filter(Boolean).filter(([, r, g, b]) => Math.max(r, g, b) - Math.min(r, g, b) > 6).map(m => m[0]));
    assert.deepEqual([...new Set(tints)], [], colorScheme);
    if (process.env.SUPER_AGENT_E2E_SHOTS) await page.locator('#said').screenshot({ path: path.join(process.env.SUPER_AGENT_E2E_SHOTS, 'report-card-' + colorScheme + '.png') });
  }
  await page.evaluate(list => { document.getElementById('chat').style.width = '320px'; window.draw(list); }, figures);
  await page.waitForFunction(() => document.querySelectorAll('.rep-chart svg').length === 2);
  const narrow = await look();
  fits(narrow);
  assert.ok(narrow.charts[1].y > narrow.charts[0].y, 'one under the other');

  // a message from before has no drawings
  await page.evaluate(() => { window.draw(null); });
  assert.equal(await page.locator('.rep-figs').count(), 0);
  assert.deepEqual(errors, []);
  await page.close();
}

async function main() {
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    const page = await browser.newPage({ viewport: { width: 1200, height: 900 } });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.setContent('<main id="research-page" class="research-page" style="display:block;height:800px"></main><div id="rank-sheet" class="lb" hidden></div><section></section>');
    const file = name => path.join(__dirname, '../src/renderer', name);
    for (const name of ['tokens', 'style', 'water', 'stage', 'floors', 'research-charts', 'round-card', 'result-figures', 'seal', 'fold-book', 'leaderboard']) await page.addStyleTag({ path: file(name + '.css') });
    for (const name of ['motion', 'seal', 'fold-book', 'research-charts', 'round-card', 'result-figures', 'line-compare', 'research-peers', 'material-supply', 'machine-form', 'research', 'leaderboard', 'design-wall']) await page.addScriptTag({ path: file(name + '.js') });

    // ---- the drawings of a round (result-figures.js): they grow each time, a key or the pointer reads one mark at a time
    const figures = require('../src/research-figures').read([
      { kind: 'bars', title: '距离', unit: 'm', items: [{ label: '基线', value: 0.8 }, { label: '去掉前馈', value: -0.2 }, { label: '完整', value: 0.5, main: true }] },
      { kind: 'heat', unit: '%', x: { label: '温度', values: [1, 2] }, y: { label: '用量', values: [3, 4] }, values: [[80, null], [84, 82]] },
      { kind: 'replay', x: { label: '位置', unit: 'm' }, tracks: [{ label: '甲', points: [[0, 0], [1, 1]] }] }]);
    await page.evaluate(list => { const host = document.querySelector('main'); host.style.width = '600px'; window.figs = window.ResultFigures.mount(host, { figures: list }); window.figs.play(); }, figures);
    const figure = page.locator('.rf-stage'), reading = () => page.locator('.rf-read').innerText().then(t => t.replace(/\s+/g, ' '));
    const rest = () => page.waitForFunction(() => { const w = document.querySelector('.rf-bar.is-main'), now = w.getAttribute('width'), same = now === window.was; window.was = now; return same && +now > 20; }, null, { polling: 120 });
    assert.ok(+await page.locator('.rf-bar.is-main').getAttribute('width') < 100, 'the bars start from nothing');
    await rest();
    assert.equal(await reading(), '完整 0.5m');
    await figure.focus();
    await page.keyboard.press('ArrowLeft');
    assert.equal(await reading(), '去掉前馈 -0.2m');
    assert.equal(await figure.getAttribute('aria-valuetext'), '去掉前馈 -0.2m');
    const at = await figure.boundingBox();
    await page.mouse.move(at.x + 100, at.y + 30);
    assert.equal(await reading(), '基线 0.8m');
    await page.mouse.move(at.x + 100, at.y - 40);
    assert.equal(await reading(), '完整 0.5m');
    await page.locator('.rf-tab', { hasText: '参数' }).click();
    await figure.focus();
    assert.match(await reading(), /温度 1 · 用量 4 84%/);
    await page.keyboard.press('ArrowLeft');
    assert.match(await reading(), /温度 2 · 用量 3 没测/);
    // a page drawn before it has a size draws once it has one
    await page.evaluate(list => { const host = document.querySelector('main'); host.replaceChildren(); host.style.display = 'none'; window.ResultFigures.mount(host, { figures: list }).play(); }, figures);
    assert.equal(await page.locator('.rf-stage svg').count(), 0);
    await page.evaluate(() => { document.querySelector('main').style.display = 'block'; });
    await page.locator('.rf-stage svg').waitFor();
    await page.evaluate(() => { const host = document.querySelector('main'); host.replaceChildren(); host.style.width = ''; });

    // ---- curves
    await page.evaluate(view => {
      window.data = view;
      window.view = window.ResearchView.mount(document.querySelector('main'), { api: { researchView: async () => structuredClone(window.data) } });
      return window.view.open({ id: 'r1', text: '目标' });
    }, { goal: '目标', roadmap: { thresholds: [{ key: 'ret', label: '回报', op: '>=', target: -110 }] }, best: 2, cycles: [], machines: [],
      curveLabels: { val_error: '验证误差' }, rounds: [round(1, -250, line(101, 1)), round(2, -200, line(41, 1.5))] });
    await page.locator('[data-fold="marks"] .leaf-spine').click();   // one leaf per round; the curves are on 成绩
    const curve = page.locator('.rs-curve');
    const drawn = () => curve.locator('.is-latest').evaluate(p => 1 - parseFloat(p.style.strokeDashoffset) / parseFloat(p.style.strokeDasharray));
    const settled = () => page.waitForFunction(() => !document.querySelector('.rs-live-readout.is-live'));

    // -250 → -200 on the way to -110 is 36% of it, not nearly there
    assert.equal(await page.locator('.rs-kpi-fill').evaluate(e => e.style.width), '36%');

    // log lines arriving while the line is being drawn do not send it back to the start
    let last = await drawn();
    for (let i = 0; i < 6; i++) {
      await page.evaluate(n => window.view.output('step ' + n, null), i);
      const now = await drawn();
      assert.ok(now >= last, 'the curve went back from ' + last + ' to ' + now);
      last = now;
    }
    await settled();

    // the roadmap does not say which way 验证误差 is good, so its change is not judged
    assert.equal(await curve.locator('.rs-live-delta').getAttribute('class'), 'rs-live-delta');
    // the second round stopped at step 400: at step ~930 it has no value and is not compared
    await curve.locator('svg').scrollIntoViewIfNeeded();
    const plot = await curve.locator('svg').boundingBox();
    await page.mouse.move(plot.x + plot.width * 0.9, plot.y + plot.height / 2);
    assert.match(await curve.locator('.rs-tip').innerText(), /第 2 轮\s*—$/);

    // what was set stays: through a log line, and through a new point that rebuilds the chart
    await curve.locator('.rs-smooth-range').fill('60');
    await curve.getByRole('button', { name: '线性' }).click();
    await curve.locator('.rs-key').first().click();
    const drag = async (from, to) => {
      const box = await curve.locator('svg').boundingBox(), y = box.y + box.height / 2;
      await page.mouse.move(box.x + box.width * from, y);
      await page.mouse.down();
      await page.mouse.move(box.x + box.width * to, y, { steps: 3 });
      await page.mouse.up();
    };
    // a plain drag moves the time cursor (measured values, not the smoothed ones); with 框选放大 on it picks a range
    await drag(0.6, 0.2);
    assert.match(await curve.locator('.rs-reading').innerText(), /^第 \d{2} 步/);
    assert.equal(await curve.getByRole('button', { name: '还原缩放' }).isVisible(), false);
    await curve.getByRole('button', { name: '框选放大' }).click();
    await drag(0.2, 0.5);
    assert.equal(await curve.getByRole('button', { name: '框选放大' }).getAttribute('aria-pressed'), 'false');
    const kept = async () => {
      assert.equal(await curve.locator('.rs-smooth-range').inputValue(), '60');
      assert.equal(await curve.getByRole('button', { name: '对数' }).getAttribute('aria-pressed'), 'true');
      assert.equal(await curve.getByRole('button', { name: '还原缩放' }).isVisible(), true);
      assert.equal(await curve.locator('.rs-key').first().getAttribute('aria-pressed'), 'true');
    };
    await kept();
    await page.evaluate(() => window.view.output('one more', null));
    await kept();
    await page.evaluate(() => { window.data.rounds[1].data.curves.val_error.push([410, 3]); return window.view.refresh(); });
    await kept();

    // a new point goes on from where the line was, also when the axes moved
    await curve.getByRole('button', { name: '还原缩放' }).click();
    await page.evaluate(() => { window.data.rounds[1].data.curves.val_error.push([1500, 9]); return window.view.refresh(); });
    assert.equal(await curve.locator('svg').getAttribute('data-stream'), 'append');
    assert.ok(await drawn() > 0.1);
    await settled();

    // opening the page again grows the lines again, but a chart the person already has hold of keeps its plot and its focus
    const held = await page.evaluate(async () => {
      const box = document.querySelector('.rs-curve'), svg = box.querySelector('.rs-scrub'), wait = ms => new Promise(r => setTimeout(r, ms));
      svg.focus();
      window.ResearchCharts.grow(box.parentNode);
      await wait(700);
      const kept = svg.isConnected && document.activeElement === svg && !box.classList.contains('is-seed');
      svg.blur();
      window.ResearchCharts.grow(box.parentNode);
      await wait(700);
      return [kept, svg.isConnected, box.querySelector('svg').getAttribute('data-stream')];
    });
    assert.deepEqual(held, [true, false, 'full']);
    await settled();

    // ---- the ranking page
    const boards = new ModelChoices(path.join(__dirname, 'no-such-file.json')).leaderboard();
    await page.evaluate(b => window.Leaderboard.open({ modelLeaderboard: async () => b }), boards);
    assert.equal(await page.locator('.lb-sorts').isVisible(), false);   // nothing changed by the person yet: one order only
    for (const i of [0, 1]) {
      await page.locator('.lb-row').nth(i).focus();
      await page.keyboard.press('Enter');
      await page.keyboard.press('Tab');   // still on the same row, now open: the next stop is its own button
      await page.keyboard.press('Enter');
      assert.equal(await page.locator('.lb-detail').count(), 1);
    }
    assert.equal(await page.locator('.lb-row.is-cmp').count(), 2);
    assert.equal(await page.locator('.lb-compare').isVisible(), true);
    // the first two rows are one model at two efforts: the comparison tells them apart
    const names = await page.locator('.lb-compare-name b').allInnerTexts();
    assert.notEqual(names[0], names[1]);
    assert.ok((await page.locator('.lb-compare-delta').innerText()).startsWith(names[0] + ' 领先'));
    await page.evaluate(b => { for (const x of Object.values(b.boards)) x.rows.forEach((r, i) => { r.own = i; }); return window.Leaderboard.open({ modelLeaderboard: async () => b }); }, boards);
    await page.locator('.lb-sorts').getByText('我的偏好').click();
    assert.equal(await page.locator('.lb-row').first().getAttribute('data-key'), boards.boards['write/'].rows.at(-1).key);
    await page.keyboard.press('Escape');
    await page.locator('#rank-sheet').waitFor({ state: 'hidden' });

    // ---- the version wall: 放大 opens the large picture and nothing behind it; a click still pins
    await page.evaluate(() => {
      const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
      window.DesignWall.draw(document.querySelector('section'), { folder: '/x', api: { designImage: async () => png } },
        [{ id: 'd1', name: '海报', versions: [{ n: 1, at: 0, options: [{ key: 'A', image: 'i', w: 800, h: 500 }] }], pins: [] }]);
    });
    await page.getByRole('button', { name: '放大', exact: true }).click();
    assert.equal(await page.locator('.dw-lightbox').count(), 1);
    assert.equal(await page.locator('.dw-pin-editor').count(), 0);
    await page.locator('.dw-lightbox').getByRole('button', { name: '关闭' }).click();
    await page.locator('.dw-figure .dw-picture').dblclick();
    assert.equal(await page.locator('.dw-lightbox').count(), 0);
    assert.equal(await page.locator('.dw-pin-editor').count(), 1);

    // two versions ticked: the wall is redrawn behind the comparison, whose pictures still load; the large picture fits its frame
    await page.evaluate(() => {
      const c = document.createElement('canvas'); c.width = 1200; c.height = 800; c.getContext('2d').fillRect(0, 0, 1200, 800);
      const png = c.toDataURL(), option = [{ key: 'A', image: 'i', w: 1200, h: 800 }];
      window.DesignWall.draw(document.querySelector('section'), { folder: '/x', api: { designImage: async () => png } },
        [{ id: 'd2', name: '海报', versions: [{ n: 1, at: 0, options: option }, { n: 2, at: 0, options: option }], pins: [] }]);
    });
    await page.getByLabel('对比 v1').check();
    await page.getByLabel('对比 v2').click();   // ticking the second one opens the comparison
    await page.waitForFunction(() => {
      const all = [...document.querySelectorAll('.dw-compare-pane img')];
      return all.length === 2 && all.every(i => i.naturalWidth);
    });
    await page.locator('.dw-compare-dialog').getByRole('button', { name: '大图缩放' }).click();
    await page.waitForFunction(() => document.querySelector('.dw-lightbox-img')?.naturalWidth);
    const [frame, large] = await Promise.all(['.dw-lightbox-stage', '.dw-lightbox-img'].map(s => page.locator(s).boundingBox()));
    assert.ok(large.y >= frame.y && large.y + large.height <= frame.y + frame.height, 'the whole picture is in view at 100%');

    assert.deepEqual(errors, []);
    await reportCard(browser);
    console.log('result views e2e: ok');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exit(1); });

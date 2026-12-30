'use strict';
// 同一层同时做着几件（需求单 453）：真的数据链（neighborhood.js → board-feed.js）在真浏览器里画出来。
//   电脑白板：一个方向一位执行员，做完的收着；点哪位，下面的成果与执行就换到哪一件。
//   研究页：点名字换方向，同一指标画在一张图里，指标不同的不进图，图能收起。
//   手机：一件一行，点哪件开哪件的步骤树；字不压到别的枝上。
// SHOTS=<folder> 另存截图（浅色、深色）。
//
//     node test/lines-e2e.js            (Linux, macOS, Windows; no window needed)
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { chromium } = require('playwright');
const { buildingBrief } = require('../src/neighborhood');

const SRC = path.join(__dirname, '../src'), SHOTS = process.env.SHOTS || '';
const names = ['速度前馈', '模型预测控制', '学习控制', '滑模', '模糊规则'];
const best = [[.82, .7, .61, .54], [.82, .79, .66, .6, .58], [.82, .76, .71], [.82, .8], null];
const threshold = i => (i === 3 ? { key: 'ms', label: '每步用时', op: '<=', target: 5, unit: 'ms' } : { key: 'd', label: '刹车距离', op: '<=', target: .5, unit: 'm' });
const research = i => ({ status: i === 0 ? 'waiting' : 'running', best: best[i] ? best[i].length - 1 : null, ask: i === 0 ? { kind: 'pivot', words: '定下一步' } : null, createdAt: 1,
  roadmap: { thresholds: [threshold(i)] }, confirmed: true, cycles: [], rounds: (best[i] || []).map((v, n) => ({ n, title: '第 ' + n + ' 轮', step: 'decided', data: { metrics: { [threshold(i).key]: v } } })) });
const ids = names.map((_, i) => 'q' + i);
const brief = buildingBrief({ goal: '缩短刹车距离', views: [...ids, 's1'].map(id => ({ id, text: id === 's1' ? '查综述' : names[ids.indexOf(id)] })),
  floors: [{ id: 'f1', level: 1, name: '调研层', template: 'survey', state: 'done', requests: ['s1'] },
    { id: 'f2', level: 2, name: '研究层', template: 'research', state: 'active', requests: ids, roomMeta: Object.fromEntries(ids.map((id, i) => [id, { direction: names[i] }])) }],
  research: id => (ids.includes(id) ? research(ids.indexOf(id)) : null), document: () => null, running: () => false, researchRunning: id => ids.indexOf(id) > 0 });

const linked = page => { const html = fs.readFileSync(path.join(SRC, page, 'index.html'), 'utf8'); return [...html.matchAll(/href="([\w-]+\.css)"/g)].map(m => m[1]); };
// the scripts in the order the page itself loads them: one that needs another must come after it
const ordered = (page, scripts) => { const html = fs.readFileSync(path.join(SRC, page, 'index.html'), 'utf8'), all = [...html.matchAll(/<script src="([\w-]+\.js)"/g)].map(m => m[1]); for (const n of scripts) assert.ok(all.includes(n), page + ' 没有引入 ' + n); return all.filter(n => scripts.includes(n)); };
const file = name => [path.join(SRC, 'mobile', name), path.join(SRC, 'renderer', name)].find(f => fs.existsSync(f));

async function open(browser, scheme, size, page, scripts, html) {
  const p = await browser.newPage({ viewport: size, colorScheme: scheme, deviceScaleFactor: SHOTS ? 2 : 1, bypassCSP: true }), errors = [];
  p.on('pageerror', e => errors.push(e.message));
  await p.goto(pathToFileURL(path.join(SRC, 'renderer/sketch.html')).href);   // a page of its own, so localStorage works
  await p.setContent('<!doctype html><html lang="zh"><body style="margin:0">' + html + '</body></html>');
  for (const n of linked(page)) await p.addStyleTag({ path: page === 'mobile' ? file(n) : path.join(SRC, 'renderer', n) });
  for (const n of ordered(page, scripts)) await p.addScriptTag({ path: file(n) });
  return { p, errors, shot: async n => { if (SHOTS) await p.screenshot({ path: path.join(SHOTS, n + '-' + scheme + '.png') }); } };
}

async function desktop(browser, scheme) {
  const { p, errors, shot } = await open(browser, scheme, { width: 1280, height: 820 }, 'renderer', ['icons.js', 'motion.js', 'ai-face.js', 'collaboration.js', 'artifacts-pane.js', 'workflow-pane.js'],
    '<div style="display:grid;grid-template-rows:400px 400px;gap:10px"><div id="w" style="min-height:0"></div><div id="a" style="min-height:0"></div></div>');
  await p.addScriptTag({ path: path.join(SRC, 'tool-words.js') });
  // the rooms of the same floors, as floors:list(true) names them
  const floors = [{ id: 'f1', name: '调研层', template: 'survey', state: 'done', tickets: [], rooms: [{ id: 's1', text: '查综述', done: true }] },
    { id: 'f2', name: '研究层', template: 'research', state: 'active', tickets: [], rooms: ids.map((id, i) => ({ id, text: names[i], direction: names[i], running: i > 0, ...(i === 0 ? { need: { kind: 'pivot', words: '定下一步' } } : {}) })) }];
  await p.evaluate(floors => {
    window.artifacts = window.ArtifactsPane.mount(document.getElementById('a'), {});
    window.workflow = window.WorkflowPane.mount(document.getElementById('w'), { onSelectNode: t => window.artifacts.focusTarget(t) });
    const snap = { project: { name: '刹车控制' }, floors }; window.workflow.update(snap); window.artifacts.update(snap);
  }, floors);
  const agents = p.locator('.wp-node.is-agent');
  assert.equal(await agents.count(), 5, '一个方向一位，做完的调研收着');
  assert.equal(await p.locator('.wp-node.is-agent.is-on').getAttribute('data-id'), 'q0|main', '先看等你的那一件');
  await p.locator('.wp-more').click();
  assert.equal(await agents.count(), 6, '点「已完成」全部露出来');
  await p.locator('.wp-node[data-id="q2|main"]').click();
  assert.match(await p.locator('.wp-task').innerText(), /研究层 · 学习控制/);
  assert.match(await p.locator('.ap-title').innerText(), /学习控制/, '下面跟着换到这一件');
  await shot('白板-换方向');
  await p.close();
  assert.deepEqual(errors, []);
}

async function researchPage(browser, scheme) {
  const { p, errors, shot } = await open(browser, scheme, { width: 1100, height: 420 }, 'renderer', ['motion.js', 'line-compare.js', 'research-peers.js'], '<div class="rp" id="h"></div>');
  await p.evaluate(rooms => { window.picked = []; const peers = rooms.map(r => ({ request: r.id, title: r.direction, state: r.need ? 'wait' : 'doing', words: '', score: r.score }));
    window.view = window.ResearchPeers.mount(document.getElementById('h'), { onPick: r => { window.picked.push(r); window.view.draw(peers, r); } }); window.view.draw(peers, 'q0'); }, brief.floors.find(f => f.id === 'f2').rooms);
  await p.waitForTimeout(1200);
  await shot('研究页-切换和对照');
  assert.equal(await p.locator('.rp-tabs button').count(), 5);
  assert.equal(await p.locator('.lc-line').count(), 3, '指标不同的（滑模）和还没成绩的（模糊规则）不进图');
  await p.locator('.rp-tabs button', { hasText: '学习控制' }).click();
  await p.locator('.lc-line[data-request="q1"] text').click();
  assert.deepEqual(await p.evaluate(() => window.picked), ['q2', 'q1']);
  await p.locator('.rp-fold').click();
  await p.waitForTimeout(700);
  assert.ok((await p.locator('.rp-chart').boundingBox()).height < 2, '图能收起');
  await p.close();
  assert.deepEqual(errors, []);
}

async function phone(browser, scheme) {
  const { p, errors, shot } = await open(browser, scheme, { width: 390, height: 844 }, 'mobile', ['motion.js', 'ai-face.js', 'line-compare.js', 'board-feed.js', 'step-flow.js', 'board-detail.js', 'tree.js'],
    '<div style="position:relative;height:844px"><div class="tree-scroll" id="h"></div></div>');
  await p.evaluate(floors => { window.tree = window.PhoneTree.mount(document.getElementById('h')); window.tree.update('p', { root: { name: '刹车控制' }, floors: window.BoardFeed.live(floors) }); }, brief.floors);
  await p.waitForTimeout(1500);
  await shot('手机白板');
  assert.equal(await p.locator('.tw-line').count(), 4);
  const boxes = await p.evaluate(() => [...document.querySelectorAll('.tw-floor')].map(x => x.getBoundingClientRect().toJSON()));
  assert.ok(boxes.every((a, i) => boxes.every((b, j) => i === j || a.bottom <= b.top + 1 || b.bottom <= a.top + 1 || a.right <= b.left + 1 || b.right <= a.left + 1)), '各层的字不互相压');
  await p.locator('.tw-more').click();
  assert.equal(await p.locator('.tw-line').count(), 5);
  await p.locator('.tw-line', { hasText: '模型预测控制' }).click();
  await p.waitForTimeout(900);
  assert.match(await p.locator('.sf-line-i.on').innerText(), /模型预测控制/);
  await shot('手机步骤树');
  await p.locator('.sf-line-i', { hasText: '学习控制' }).click();
  await p.waitForTimeout(500);
  assert.match(await p.locator('.sf-line-i.on').innerText(), /学习控制/);
  await p.close();
  assert.deepEqual(errors, []);
}

(async () => {
  if (SHOTS) fs.mkdirSync(SHOTS, { recursive: true });
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    for (const scheme of ['light', 'dark']) await Promise.all([desktop(browser, scheme), researchPage(browser, scheme), phone(browser, scheme)]);
  } finally { await browser.close(); }
  console.log('lines-e2e: ok');
})().catch(e => { console.error(e); process.exit(1); });

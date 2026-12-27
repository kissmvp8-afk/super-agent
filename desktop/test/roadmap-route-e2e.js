'use strict';
// 开跑前那一页的路线图（renderer/research-route.js）：真页面、真样式、编出来的一项研究。每样设置在它那一站，要答的那一站亮着，都齐了才能开跑。
//   PW_CHROMIUM=/path/to/chromium node test/roadmap-route-e2e.js      SUPER_AGENT_E2E_SHOTS=<dir> also saves screenshots, light and dark
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const ethics = require('../src/research-ethics');
const { screenEthics, validateCompliance } = require('../src/research-compliance');
const shots = process.env.SUPER_AGENT_E2E_SHOTS || null;
const src = name => path.join(__dirname, '../src/renderer', name);
const html = fs.readFileSync(src('index.html'), 'utf8');
const styles = [...html.matchAll(/<link[^>]+href="([\w-]+\.css)"/g)].map(m => m[1]);
const sprite = /<svg class="ico-sprite"[\s\S]*?<\/svg>/.exec(html)[0];
const LAB = { id: 'm', name: '实验室服务器', kind: 'ssh', host: 'lab' }, RENTED = { id: 'p', name: '租的显卡', kind: 'ssh', host: 'cloud', paid: true, price: 2 };

function study() {
  const screen = screenEthics({ goal: '疲劳', ai: { involvesHuman: false, involvesAnimal: false, involvesSensitivePersonalData: true, involvesHighRiskAlgorithm: true, why: '公开视频里有真人的脸' } });
  return { goal: '用公开驾驶员视频，识别疲劳驾驶时的打哈欠', confirmed: false, status: 'waiting', ask: { kind: 'roadmap', words: '看一下路线图' }, rounds: [], cycles: [], best: null, autoRounds: 3, machine: null, machines: [LAB, RENTED],
    roadmap: { goal: '用公开驾驶员视频，识别疲劳驾驶时的打哈欠', by: 'codex', thresholds: [{ key: 'f1', label: '打哈欠识别 F1', op: '>=', target: 0.85 }, { key: 'ms', label: '每帧用时', op: '<=', target: 30, unit: '毫秒' }],
      train: 'python3 train.py', eval: 'python3 eval.py', notes: '先用公开数据集跑通，再加嘴部时序特征。', hypothesis: { claim: '加上嘴部时序特征后，F1 比只看单帧高', falsification: '三个种子的平均 F1 没有比基线高' },
      components: ['嘴部时序特征', '人脸对齐'], comparators: [{ name: '方法一', why: '只看单帧' }, { name: '方法二', why: '看整段视频' }], ethicsScreen: { ...screen, at: 5 }, compliance: validateCompliance(screen.flags).compliance,
      ethicsAsk: { asked: true, ask: ethics.question({ question: '疲劳检测用哪种驾驶视频？', recommended: 0, why: '不用自己找人拍，结果也能和别人的论文比。', options: [
        { label: '公开的 YawDD 视频', consequence: '能直接下载；论文配图要核对授权。' }, { label: '我自己拍', consequence: '要先征得对方同意，多半要伦理批件。' }, { label: '单位给的录像', consequence: '要看授权，以及能不能认出是谁。' }] }) } } };
}

async function run(browser, scheme) {
  const page = await browser.newPage({ viewport: { width: 1240, height: 860 }, colorScheme: scheme, bypassCSP: true, deviceScaleFactor: shots ? 2 : 1 });
  page.setDefaultTimeout(8000);
  const errors = [], s = study();
  let judging = false;
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('file://' + src('sketch.html'));
  await page.setContent(sprite + '<main id="research-page" class="research-page" style="display:block;height:860px;overflow:auto;padding:0 40px"></main>');
  for (const name of styles) await page.addStyleTag({ path: src(name) });
  for (const name of ['icons', 'motion', 'seal', 'fold-book', 'research-charts', 'round-card', 'result-figures', 'research-design', 'research-route', 'line-compare', 'research-peers', 'material-supply', 'machine-form', 'research']) await page.addScriptTag({ path: src(name + '.js') });
  const view = () => JSON.parse(JSON.stringify({ ...s, ethics: ethics.view(s, judging) }));
  await page.exposeFunction('look', view);
  await page.exposeFunction('answer', async input => {
    if (input.how) ethics.decide(s.roadmap, input.how, input.ethics, 9);
    else { s.roadmap.ethicsAsk.answer = { text: 'YawDD', at: 7 }; judging = true; }
    return view();
  });
  await page.evaluate(() => {
    window.view = window.ResearchView.mount(document.querySelector('main'), { api: { researchView: () => window.look(), researchConfirm: async (_id, patch) => { window.confirmed = patch; },
      researchRetry: async (_id, patch) => { window.retried = patch; }, importFloorMaterial: async () => ({ relPath: 'notes.pdf' }), researchEthics: (_id, input) => window.answer(input) } });
    return window.view.open({ id: 'r1', text: '识别疲劳驾驶' });
  });
  const stop = key => page.locator('.rr [data-stop="' + key + '"]'), panel = key => page.locator('.rr-panel[data-panel="' + key + '"]'), go = page.locator('.rs-foot > .primary');
  const refresh = () => page.evaluate(() => window.view.refresh());
  const shot = async name => { if (!shots) return; await page.mouse.move(3, 3); await page.waitForTimeout(900); await page.screenshot({ path: path.join(shots, name + '-' + scheme + '.png') }); };
  const words = key => stop(key).locator('.rr-words').innerText();

  // one question lit, on its own stop; everything else is on the drawing, and the whole page fits without scrolling
  await panel('data').getByText('疲劳检测用哪种驾驶视频？').waitFor();
  assert.deepEqual(await page.locator('.rr-stop.need').evaluateAll(a => a.map(x => x.dataset.stop)), ['data']);
  assert.equal(await page.locator('.rr-panel:visible').count(), 1);
  assert.ok(await go.isDisabled());
  assert.match(await go.innerText(), /答完这一题就能开跑/);
  const foot = await page.locator('.rs-foot').boundingBox();
  assert.ok(foot.y + foot.height < 850, '开跑 is in sight without scrolling: ' + JSON.stringify(foot));
  await shot('1-等你选数据');
  await panel('data').locator('.rs-option.rec').click();
  await page.locator('.is-judging').waitFor();
  assert.equal(await words('data'), 'AI 在判断');
  s.roadmap.ethicsAsk.verdict = { needs: 'no', flags: {}, why: '只用公开视频做离线评测，不招募人', reason: '只使用公开数据集做离线评测，不招募受试者。', todo: '' }; judging = false;
  await refresh();
  await shot('2-理由写好了');
  await panel('data').locator('.rs-option', { hasText: '不用批件，就这样定' }).click();

  // answered: no light left on, the first machine is taken, one press starts it
  await page.getByText('都齐了，可以开跑').waitFor();
  assert.equal(await go.innerText(), '开跑');
  assert.ok(await go.isEnabled());
  assert.equal(await page.locator('.need').count(), 0);
  assert.match(await words('seed'), /凑满 3 次/);
  await shot('3-都齐了');

  // every setting opens on its stop, and the drawing follows at once
  await stop('loop').click();
  await panel('loop').locator('input[type=range]').fill('5');
  assert.match(await page.locator('.rr-back-words').innerText(), /最多连跑 5 轮/);
  const beads = panel('loop').locator('.rr-beads i');
  for (const n of [1, 4, 10]) { const b = await beads.nth(n - 1).boundingBox(); await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2); assert.equal(await panel('loop').locator('input').inputValue(), String(n), 'the bead under the pointer is the number'); }
  await panel('loop').locator('input[type=range]').fill('0');
  assert.match(await page.locator('.rr-back-words').innerText(), /没达标就问你/);
  await panel('loop').locator('input[type=range]').fill('5');
  await shot('4-连跑几轮');
  await refresh();
  assert.ok(await panel('loop').isVisible(), 'a refresh in the background does not turn the page away');
  await page.locator('.rr-number').first().click();
  await panel('gate').locator('.rs-th-num').first().fill('0.9');
  assert.match(await page.locator('.rr-number').first().innerText(), /0\.9/);
  await shot('5-达标');
  await stop('versus').click();
  await panel('versus').locator('label', { hasText: '方法二' }).click();
  assert.match(await words('versus'), /1 个已发表方法/);
  await shot('6-同场比');
  await stop('base').click();
  await panel('base').locator('summary').first().click();
  await panel('base').locator('textarea').nth(1).fill('');
  assert.ok(await go.isDisabled());
  assert.match(await go.innerText(), /补上命令/);
  await panel('base').locator('textarea').nth(1).fill('python3 eval.py');
  assert.equal(await go.innerText(), '开跑');
  await shot('7-基线');

  // said instead of clicked: Enter sends, and the page turns to what changed
  const say = page.locator('.rs-foot textarea');
  await say.fill('每帧用时改成 25');
  await say.press('Enter');
  await panel('gate').waitFor();
  assert.match(await page.locator('.rr-number').nth(1).innerText(), /25/);
  await page.getByRole('button', { name: '导入本地资料（PDF/文档/数据）' }).click();
  await page.locator('.material-chip', { hasText: 'notes.pdf' }).waitFor();
  await page.getByRole('button', { name: '移除 notes.pdf' }).click();

  // a rented machine: asked every round, nothing repeated by itself
  await stop('machine').click();
  await panel('machine').locator('.rs-machine', { hasText: '租的显卡' }).click();
  assert.match(await words('seed'), /不复现/);
  assert.match(await page.locator('.rr-back-words').innerText(), /每轮先问你/);
  await panel('machine').locator('.rs-machine', { hasText: '实验室服务器' }).click();
  await go.click();
  await page.waitForFunction(() => window.confirmed);
  const sent = await page.evaluate(() => window.confirmed);
  assert.equal('targetSeeds' in sent, false, 'left alone: the engine uses its own default');
  assert.deepEqual([sent.machine, sent.autoRounds, String(sent.thresholds[0].target), String(sent.thresholds[1].target), sent.comparators], ['m', 5, '0.9', '25', ['方法一']]);
  await stop('seed').click();
  await panel('seed').locator('input[type=checkbox]').click();
  assert.match(await words('seed'), /不复现/);
  await page.evaluate(() => { window.confirmed = null; });
  await go.click();
  await page.waitForFunction(() => window.confirmed);
  assert.equal((await page.evaluate(() => window.confirmed)).targetSeeds, 1, 'turned off by hand is said out loud');

  // collected by hand: no machine, no commands, no seeds on the road
  await stop('data').click();
  await panel('data').locator('.rs-collection input').click();
  assert.deepEqual(await page.locator('.rr-stop').evaluateAll(a => a.map(x => x.dataset.stop)), ['data', 'base', 'loop', 'gate']);
  assert.equal(await page.locator('.rr-ground').isVisible(), false);
  assert.equal(await go.innerText(), '开始录入实测');
  await shot('8-线下采集');
  await page.setViewportSize({ width: 700, height: 860 });
  await panel('data').locator('.rs-collection input').click();
  assert.ok(await page.evaluate(() => { const r = document.querySelector('.rr'); return r.scrollWidth <= r.clientWidth + 1; }), 'fits a narrow window');
  await shot('9-窄窗口');
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined, args: ['--no-sandbox'] });
  try { await Promise.all((shots ? ['light', 'dark'] : ['light']).map(s => run(browser, s))); console.log('roadmap route e2e ok'); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

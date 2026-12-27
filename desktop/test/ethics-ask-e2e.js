'use strict';
// 数据从哪来、要不要伦理批件，在研究页路线图「数据」那一站问 (research-design.js ethics): the real page and styles, the real questions (research-ethics.js), a made-up study.
//   PW_CHROMIUM=/path/to/chromium node test/ethics-ask-e2e.js      SUPER_AGENT_E2E_SHOTS=<dir> also saves screenshots, light and dark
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

const VERDICT = { needs: 'no', flags: {}, why: '只用公开视频做离线评测，不招募人', reason: '只使用公开数据集 YawDD 做离线评测，不招募受试者，也不用于真实驾驶；论文配图前逐个核对授权。', todo: '' };
function study() {
  const screen = screenEthics({ goal: '用公开驾驶员视频检测疲劳', ai: { involvesHuman: false, involvesAnimal: false, involvesSensitivePersonalData: true, involvesHighRiskAlgorithm: true, why: '公开视频里有真人的脸' } });
  return { goal: '用公开驾驶员视频检测疲劳', confirmed: false, status: 'waiting', ask: { kind: 'roadmap', words: '' }, rounds: [], cycles: [], best: null, autoRounds: 3, machine: 'm', machines: [{ id: 'm', name: '实验室服务器', kind: 'ssh', host: 'lab' }],
    roadmap: { goal: '识别疲劳驾驶', thresholds: [{ key: 'f1', label: 'F1', op: '>=', target: 0.8 }], train: 'python3 train.py', eval: 'python3 eval.py', notes: '', ethicsScreen: { ...screen, at: 5 }, compliance: validateCompliance(screen.flags).compliance,
      ethicsAsk: { asked: true, ask: ethics.question({ question: '疲劳检测用哪种驾驶视频？', recommended: 0, why: '不用自己找人拍，结果也能和别人的论文比。', options: [
        { label: '公开的 YawDD 视频', consequence: '能直接下载；拍到真人的脸，论文配图要核对授权。' }, { label: '我自己拍', consequence: '要先征得对方同意，多半要先拿到伦理批件。' }, { label: '单位给的录像', consequence: '要看有没有授权、能不能认出是谁。' }] }) } } };
}

async function run(browser, scheme) {
  const page = await browser.newPage({ viewport: { width: 1180, height: 860 }, colorScheme: scheme, bypassCSP: true, deviceScaleFactor: shots ? 2 : 1 });
  page.setDefaultTimeout(8000);
  const errors = [], sent = [], s = study();
  let judging = false;
  page.on('pageerror', e => errors.push(e.message));
  await page.goto('file://' + src('index.html').replace('index.html', 'sketch.html'));
  await page.setContent('<main id="research-page" class="research-page" style="display:block;height:820px;overflow:auto;padding:0 40px"></main>');
  for (const name of styles) await page.addStyleTag({ path: src(name) });
  for (const name of ['motion', 'seal', 'fold-book', 'research-charts', 'round-card', 'result-figures', 'research-design', 'research-route', 'line-compare', 'research-peers', 'material-supply', 'machine-form', 'research']) await page.addScriptTag({ path: src(name + '.js') });
  const view = () => JSON.parse(JSON.stringify({ ...s, ethics: ethics.view(s, judging) }));
  await page.exposeFunction('look', view);
  await page.exposeFunction('answer', async input => {
    sent.push(input);
    if (input.how === 'reopen') ethics.reopen(s.roadmap);
    else if (input.how) { try { ethics.decide(s.roadmap, input.how, input.ethics, 9); } catch (e) { return { fails: e.message }; } }
    else { s.roadmap.ethicsAsk.answer = { text: 'YawDD', at: 7 }; judging = true; }
    return view();
  });
  await page.evaluate(() => {
    window.view = window.ResearchView.mount(document.querySelector('main'), { api: { researchView: () => window.look(), researchConfirm: async (_id, patch) => { window.confirmed = patch; },
      researchEthics: async (_id, input) => { const r = await window.answer(input); if (r.fails) throw new Error(r.fails); return r; } } });
    return window.view.open({ id: 'r1', text: '识别疲劳驾驶' });
  });
  const card = page.locator('.rs-ethics'), pick = text => card.locator('.rs-option', { hasText: text }), start = page.getByRole('button', { name: '开跑', exact: true });
  const refresh = () => page.evaluate(() => window.view.refresh());
  const shot = async name => { if (!shots) return; await card.scrollIntoViewIfNeeded(); await page.waitForTimeout(700); await page.screenshot({ path: path.join(shots, name + '-' + scheme + '.png') }); };

  // asked on its stop of the drawing (research-route.js), 「开跑」 waits; no form, no box to untick, nothing to type
  await pick('公开的 YawDD').waitFor();
  assert.equal(await start.count(), 0);
  assert.equal(await page.getByText('涉及高风险算法').count(), 0);
  await shot('1-数据从哪来');
  // every tick box is a small square beside its words (they were stretched into long bars)
  for (const b of await page.locator('.rs input[type=checkbox]').all()) if (await b.isVisible()) { const r = await b.boundingBox(); assert.ok(r.width < 24 && Math.abs(r.width - r.height) < 2, JSON.stringify(r)); }
  await pick('公开的 YawDD').click();
  await card.locator('.is-judging').waitFor();
  assert.deepEqual(sent.shift(), { at: 5, pick: 0 });

  // judged: the reason is there, written; one tap and 「开跑」 is back
  s.roadmap.ethicsAsk.verdict = VERDICT; judging = false;
  await refresh();
  await pick('不用批件，就这样定').waitFor();
  assert.ok(await card.getByText('不招募受试者').isVisible());
  await shot('2-理由写好了');
  await pick('不用批件，就这样定').click();
  await start.waitFor();
  assert.equal(await card.count(), 0);
  await start.scrollIntoViewIfNeeded();
  if (shots) { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shots, '3-定好了-' + scheme + '.png') }); }

  // asked again; an approval is typed by the person, and what is missing is said on the spot
  await page.locator('.rr-stop[data-stop=data]').click();
  await page.locator('.rs-ethics-done button').click();
  s.roadmap.ethicsAsk.answer = { text: '我自己拍', at: 8 };
  s.roadmap.ethicsAsk.verdict = { needs: 'yes', flags: { involvesHuman: true }, why: '要拍真人开车', reason: '自己招募司机拍摄。', todo: '向学校伦理委员会提交申请' };
  await refresh();
  await pick('去申请，先停着').waitFor();
  await shot('4-需要批件');
  await pick('已经有批件').click();
  await card.getByLabel('审批机构').fill('校伦理委员会');
  await card.getByRole('button', { name: '登记批件' }).click();
  await card.locator('.rs-ethics-error', { hasText: '都填上' }).waitFor();
  assert.equal(await page.locator('.rs-top .error').count(), 0, 'said once, where it was pressed');
  assert.equal(await card.getByLabel('审批机构').inputValue(), '校伦理委员会');
  await card.getByLabel('批件号').fill('2026-01');
  await card.getByLabel('批准的方案版本').fill('V1');
  await card.getByRole('button', { name: '登记批件' }).click();
  await start.click();
  await page.waitForFunction(() => window.confirmed);
  assert.deepEqual(await page.evaluate(() => window.confirmed.compliance), { licenses: [] });
  assert.equal(s.roadmap.compliance.ethics.approvalNumber, '2026-01');
  assert.deepEqual(errors, []);
  await page.close();
}

(async () => {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined, args: ['--no-sandbox'] });
  try { await Promise.all((shots ? ['light', 'dark'] : ['light']).map(s => run(browser, s))); console.log('ethics ask e2e ok'); }
  finally { await browser.close(); }
})().catch(error => { console.error(error); process.exit(1); });

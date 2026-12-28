'use strict';
// 过程卡实时长出来的部分 (live-words.js → run-lanes.js speak → run-card.js): the real card in headless Chromium, fed by the real modules,
// with made-up work. What an AI writes and does comes in letter by letter; however much it writes the card keeps its height; a round's
// curve, results, findings and ways on are drawn on the card. SHOTS=<folder> saves screenshots, light, dark and phone-sized.
//
//   node test/run-card-live-e2e.js
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const { create } = require('../src/live-words');
const { floorSteps } = require('../src/floor-steps');
const { serial, speak } = require('../src/run-lanes');

const DIR = path.join(__dirname, '..', 'src', 'renderer'), file = f => fs.readFileSync(path.join(DIR, f), 'utf8');
const PAGE = `<!DOCTYPE html><html lang="zh"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><style>${['tokens.css', 'motion.css', 'ai-face.css', 'run-card.css'].map(file).join('\n')}
body{margin:0;padding:20px;background:var(--bg);font-family:sans-serif}#host{max-width:640px}</style><div id="host"></div>${['motion.js', 'ai-face.js', 'run-card.js'].map(f => '<script>' + file(f).replace(/<\/script/g, '<\\/script') + '</script>').join('')}`;

const T = Date.now() - 9e5;
const round = (n, title, v, more = {}) => ({ n, step: 'decided', title, verdict: [{ key: 'dist', label: '刹车距离', value: v, target: .5, op: '<=', pass: v <= .5 }], conclusion: { text: '', options: [] }, ...more });
const LONG = '只测了湿滑一种地面，换成干地或冰面以后，0.6 的增益很可能偏大，写进论文前要把这两种地面各补一组，每组三个种子，否则结论只能说在湿滑地面成立。另外评测脚本用的是最后一次存档，不是最好的那次。';
const state = (step, more = {}) => ({ goal: '湿滑地面把刹车距离降到 0.50 米以下', confirmed: true, status: 'running', createdAt: T, best: 5,
  roadmap: { goal: '湿滑地面刹得更短', thresholds: [{ key: 'dist', label: '刹车距离', op: '<=', target: .5, unit: '米' }] },
  rounds: [round(0, '基线', .79), round(1, '加大制动力矩', .66), round(2, '换大一点的网络', .71), round(3, '随机化地面摩擦', .6), round(4, '缩短控制周期', .58), round(5, '加打滑惩罚', .52), round(6, '延长训练', .55),
    { n: 7, step, title: '加速度前馈', plan: { title: '加速度前馈', what: '把目标减速度直接送进力矩指令，少等一次反馈，增益先取 0.6，其余设置和上一轮保持一致，这样两轮的成绩能直接比较' },
      change: { by: 'claude', summary: '控制器里加一条前馈支路，增益写进配置', files: ['controller.py', 'train.yaml'] }, ...more }] });
const curve = n => Array.from({ length: n }, (_, i) => [i * 10, .47 + .36 * Math.exp(-i / 9) + .01 * Math.sin(i), T]);
const card = (research, words) => {
  const room = { id: 'q', request: 'q', text: research.goal, research, running: true, startedAt: T, tokens: 48200 };
  return speak(serial('research', floorSteps({ template: 'research', rooms: [room] }), room, { running: true }), words.of('q'));
};

async function main() {
  const shots = process.env.SHOTS || null;
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const browser = await chromium.launch(process.env.PW_CHROMIUM ? { executablePath: process.env.PW_CHROMIUM } : {});
  try {
    for (const [name, opt, lines] of [['light', { viewport: { width: 720, height: 1100 } }, 4], ...(shots ? [['dark', { viewport: { width: 720, height: 1100 }, colorScheme: 'dark' }, 4]] : []), ['phone', { viewport: { width: 390, height: 1100 } }, 3]]) {
      const page = await browser.newPage({ ...opt, deviceScaleFactor: shots ? 2 : 1 }), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.setContent(PAGE);
      const pipe = [], words = create({ send: m => pipe.push(m) });
      const drain = async () => { for (const m of pipe.splice(0)) await page.evaluate(x => RunCard.hear(x), m); };
      const show = run => page.evaluate(r => { const n = RunCard.show('k', r, { fold() {}, near: () => false }); if (!n.parentNode) document.getElementById('host').append(n); }, run);
      const snap = async n => { if (shots) { await page.waitForTimeout(1300); await page.locator('.rn-card').screenshot({ path: path.join(shots, n + '-' + name + '.png') }); } };
      const lane = title => page.locator('.rn-lane', { has: page.locator('.rn-title', { hasText: title }) });
      const wait = ms => page.waitForTimeout(ms);

      // an AI at work: what it says and does comes in between two whole cards
      const s = words.begin({ request: 'q', step: 'review', name: '审改动', provider: 'codex' });
      const review = state('review');
      await show(card(review, words));
      s.text('先对照本轮方案，看改动有没有超出范围。');
      await wait(200); await drain(); await wait(60);
      const box = lane('审改动').locator('.rn-talk-box'), first = await box.innerText();
      assert.ok(first.length > 0 && first.length < 19, 'letter by letter: ' + first);
      await page.waitForFunction(() => document.querySelector('.rn-talk p').textContent.endsWith('超出范围。'));
      s.step({ kind: 'tool', name: 'Read', input: { file_path: '/home/me/wet/controller.py' } });
      s.step({ kind: 'tool', name: 'Read', input: { file_path: '/home/me/wet/train.yaml' } });
      await wait(200); await drain(); await wait(500);
      assert.deepEqual((await lane('审改动').locator('.rn-step .rn-tx').allInnerTexts()).slice(-3), ['先对照本轮方案，看改动有没有超出范围', '看文件：controller.py', '正在看文件：train.yaml']);
      assert.equal(await page.locator('.rn-talk').count(), 0, 'what it had written became one line');

      // a few thousand letters in the answer format the app asks for: only the words, and the card keeps its height
      const para = '逐行对照：只加了一条前馈支路，评测脚本和种子没有动，结果能和前几轮直接比。增益写在配置里，没有写死在代码中。';
      s.text('<<<REVIEW_JSON\n{"verdict":"revise","problems":["');
      for (let i = 0; i < 4; i++) s.text(para);
      await wait(200); await drain(); await wait(1500);
      const high = await page.locator('.rn-card').evaluate(n => n.offsetHeight);
      for (let i = 0; i < 60; i++) s.text(para);
      await wait(200); await drain();
      await page.waitForFunction(n => document.querySelector('.rn-talk p').textContent.length >= n, para.length * 64); await wait(500);
      assert.equal(await page.locator('.rn-card').evaluate(n => n.offsetHeight), high, 'the card is as high as before');
      const seen = await box.evaluate(n => ({ h: n.offsetHeight, line: parseFloat(getComputedStyle(n).lineHeight), all: n.scrollHeight, end: n.scrollHeight - n.scrollTop - n.clientHeight, text: n.textContent }));
      assert.ok(Math.abs(seen.h - seen.line * lines) < 2 && seen.all > seen.h * 5 && seen.end < 6, JSON.stringify({ ...seen, text: '' }));
      assert.ok(!/REVIEW_JSON|verdict|\{/.test(seen.text));
      await snap('long');
      await box.click(); await wait(500);
      assert.equal(await box.evaluate(n => n.offsetHeight), 320, 'all of it scrolls in its own frame');
      await box.click(); await wait(400);
      await show(card(review, words)); await wait(300);   // the whole card worked out again changes nothing
      assert.ok((await box.textContent()).length > 3000);
      s.end(); await drain();

      // training: the curve against its bar, growing between two cards; the rounds before, the best and the last four
      const run = card(state('run', { review: { by: 'codex', verdict: 'ok', problems: [] }, run: { startedAt: T + 6e5, live: { series: { loss: curve(12), dist: curve(20) } } } }), words);
      await show(run); await wait(1300);
      assert.match(await lane('跑训练').locator('.rn-read').innerText(), /刹车距离\s*0\.\d+\s*米\s*第 190 步/);
      assert.equal(await lane('跑训练').locator('.rn-goal').innerText(), '目标 0.5');
      assert.equal(await page.evaluate(p => RunCard.trace('q', { dist: p }), curve(41)), true);
      assert.match(await lane('跑训练').locator('.rn-read').innerText(), /第 400 步/);
      assert.equal(await page.evaluate(() => RunCard.trace('nobody', { dist: [[1, 1], [2, 2]] })), false);
      assert.deepEqual(await lane('前面 7 轮').locator('.rn-bar > span').allTextContents(), ['第 3 轮 · 随机化地面摩擦', '第 4 轮 · 缩短控制周期', '第 5 轮 · 加打滑惩罚', '第 6 轮 · 延长训练']);
      await snap('training');
      await lane('前面 7 轮').locator('.rn-rest').click();
      assert.equal(await lane('前面 7 轮').locator('.rn-bar').count(), 7);

      // the end of the round: every finding, two lines each, and the ways on
      await show(card(state('decided', { review: { by: 'codex', verdict: 'ok', problems: [] }, verdict: [{ key: 'dist', label: '刹车距离', value: .47, target: .5, op: '<=', pass: true }], run: { live: { series: { dist: curve(41) } } },
        critique: { by: 'codex', verdict: 'revise', problems: [LONG, '种子只有两个'] },
        conclusion: { by: 'claude', text: LONG, recommended: 0, options: [{ title: '补干地和冰面', what: LONG }, { title: '把增益调到 0.8', what: '可能再短一点，也可能重新打滑' }, { title: '就到这里，去写论文', what: '已经达标', stop: true }] } }), words));
      await wait(1600);
      assert.deepEqual(await page.locator('.rn-way b').allInnerTexts(), ['补干地和冰面推荐', '把增益调到 0.8', '就到这里，去写论文']);
      await lane('挑毛病').locator('.rn-head').click(); await lane('写结论').locator('.rn-head').click(); await wait(700);
      const found = lane('挑毛病').locator('.rn-two').first(), two = await found.evaluate(n => n.offsetHeight);
      await snap('round');
      await found.click(); await wait(700);
      assert.ok(await found.evaluate(n => n.offsetHeight) > two && await found.textContent() === LONG);
      assert.match(await lane('写结论').locator('.rn-bar').innerText(), /0\.47 米\s*过了 0\.5/);
      assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing runs out of the page');
      assert.deepEqual(errors, []);
      await page.close();
    }
    console.log('ok');
  } finally { await browser.close(); }
}
main().catch(error => { console.error(error); process.exit(1); });

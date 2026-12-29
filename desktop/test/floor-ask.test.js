'use strict';
// 层与层之间轻量互问（2026-12-26，floor-ask.js）：AI 翻完整记录来答，软件核对原句和数字；提问的 AI 自己定等不等。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { FloorAsks, researchRecords, documentRecords, readAnswer } = require('../src/floor-ask');
const paper = require('../src/paper'), paperWork = require('../src/paper-work');

const LAB = { goal: '去掉注意力模块还准不准', status: 'done', roadmap: { train: 'python train.py' }, rounds: [
  { n: 1, title: '主实验', step: 'decided', config: { lr: 0.001, steps: 600 }, data: { metrics: { acc: 0.86 } } },
  { n: 3, title: '消融', step: 'decided', config: { lr: 0.0005, batch: 32 }, data: { metrics: { acc: 0.81 }, curves: { acc: [[1, 0.123456]] } }, conclusion: { text: '去掉注意力后更差' } }] };
const wrapped = v => '<<<FLOOR_ANSWER\n' + JSON.stringify(v) + '\nFLOOR_ANSWER>>>';
const GOOD = { found: true, answer: '消融实验的学习率是 0.0005', quotes: [{ record: 'R3', quote: '"lr": 0.0005' }], settings: [{ name: '学习率', value: '0.0005', unit: '' }] };
const later = () => { let go; const p = new Promise(r => { go = r; }); return { p, go }; };

// 写作层在用，研究层已经做完；replies：答问题的 AI 依次交回什么
function building({ replies = [GOOD], records = () => researchRecords(LAB) } = {}) {
  const lab = { id: 'r', name: '研究层', template: 'research', state: 'done', requests: ['x'] }, desk = { id: 'w', name: '写作层', template: 'writing', state: 'active', requests: ['p'] };
  const dev = { id: 'd', name: '开发层', template: 'build', requests: ['b'] };
  const floors = { data: { projects: { P: { floors: [lab, desk, dev] } } }, save() {}, list: () => [lab, desk, dev], floor: (_, id) => [lab, desk, dev].find(f => f.id === id),
    floorOf: (_, r) => [lab, desk, dev].find(f => f.requests.includes(r)) };
  const runs = [], left = [...replies];
  const asks = new FloorAsks({ floors, records: async () => records(), quick: () => ({ provider: 'cheap' }), lead: (_f, out) => (out.includes('boss') ? null : { provider: 'boss' }),
    run: async (job, prompt, o) => { runs.push({ by: job.provider, prompt, light: o.light }); const r = left.length > 1 ? left.shift() : left[0]; const v = typeof r === 'function' ? await r() : r; return typeof v === 'string' ? v : wrapped(v); } });
  return { asks, runs, floors, stored: () => floors.data.projects.P.asks };
}
const Q = { floor: 'r', text: '消融实验的学习率是多少' };

test('做完的层也能答：完整记录里翻出来，带哪一轮和原句；同一句再问不重复花钱', async () => {
  const b = building();
  const a = await b.asks.ask('P', 'p', Q);
  assert.equal(a.status, 'done');
  assert.equal(a.by, 'cheap');
  assert.match(a.quotes[0].label, /第 3 轮/);
  assert.match(b.runs[0].prompt, /"steps": 600/, '每一轮的配置都在');
  assert.ok(!b.runs[0].prompt.includes('0.123456'), '曲线的点不塞进去');
  await b.asks.ask('P', 'p', Q);
  assert.equal(b.runs.length, 1);
  assert.equal(b.stored().length, 1);
});

test('那一层又有新记录，同一句会重新翻', async () => {
  let more = '';
  const b = building({ records: async () => [...await researchRecords(LAB), { label: '新', text: '新' + more }] });
  await b.asks.ask('P', 'p', Q); more = '一轮';
  await b.asks.ask('P', 'p', Q);
  assert.equal(b.runs.length, 2);
  assert.equal(b.stored().length, 1);
});

test('原句或数字对不上：先让它自己改一次，还不行换负责人，都不行就算没答上', async () => {
  const bad = { ...GOOD, answer: '学习率是 0.01' };
  const fixed = building({ replies: [bad, GOOD] });
  assert.equal((await fixed.asks.ask('P', 'p', Q)).status, 'done');
  assert.match(fixed.runs[1].prompt, /0\.01 不在你引用的记录里/);
  const relayed = building({ replies: [bad, bad, GOOD] });
  assert.equal((await relayed.asks.ask('P', 'p', Q)).by, 'boss');
  const never = building({ replies: [bad] });
  const a = await never.asks.ask('P', 'p', Q);
  assert.equal(a.status, 'failed');
  assert.ok(!JSON.stringify(a).includes('学习率是 0.01'), '没核对过的答案不留下');
});

test('便宜的 AI 拿不准就转给负责人', async () => {
  const b = building({ replies: [{ hand_up: true }, GOOD] });
  assert.equal((await b.asks.ask('P', 'p', Q)).by, 'boss');
  assert.deepEqual(b.runs.map(r => r.light), [true, false]);
});

test('编的原句、张冠李戴的数字、拿结果冒充设定都不收', async () => {
  const records = (await researchRecords(LAB)).map((r, i) => ({ ...r, id: 'R' + (i + 1) }));
  const read = v => readAnswer(wrapped(v), records);
  assert.throws(() => read({ ...GOOD, quotes: [{ record: 'R3', quote: '学习率取 0.0005' }] }), /不是 R3 里的原句/);
  assert.throws(() => read({ ...GOOD, answer: '学习率是 0.001' }), /0\.001 不在/, '主实验的数不能当成消融的');
  assert.throws(() => read({ ...GOOD, quotes: [] }), /缺少依据/);
  assert.equal(read(GOOD).facts.length, 1);
  assert.deepEqual(read({ ...GOOD, answer: '准确率 0.81', quotes: [{ record: 'R3', quote: '"acc": 0.81' }], settings: [{ name: '准确率', value: '0.81' }] }).facts, []);
});

test('记录太长时先看目录再挑', async () => {
  const b = building({ records: () => [{ label: '甲', text: '无关'.repeat(60000) }, { label: '乙', text: '学习率 0.0005' }],
    replies: [{ read: ['R2'] }, { ...GOOD, quotes: [{ record: 'R2', quote: '学习率 0.0005' }] }] });
  assert.equal((await b.asks.ask('P', 'p', Q)).status, 'done');
  assert.ok(b.runs[0].prompt.length < 5000 && /R1 甲/.test(b.runs[0].prompt));
  assert.ok(!b.runs[1].prompt.includes('无关无关'));
});

const step = (stage = 'draft', more = {}) => ({ stage, asks: {}, activity: { folder: 'P', request: 'p' }, ...more });
const block = wait => '<<<ASK_FLOOR\n' + JSON.stringify({ questions: [{ ...Q, wait }] }) + '\nASK_FLOOR>>>';
const REPORT = '<<<CHAPTER_JSON\n{}\nCHAPTER_JSON>>>';

test('要等的：答案到了接着做同一步；不等的：照常交稿，复核前等齐', async () => {
  const b = building(), prompts = [];
  const out = await b.asks.wrap(async (_id, prompt, o) => { assert.ok(!('asks' in o)); prompts.push(prompt); return { output: prompts.length === 1 ? block(true) : REPORT }; })('one', '写方法', step());
  assert.equal(out.output, REPORT);
  assert.match(prompts[0], /r（研究层）/);
  assert.ok(!prompts[0].includes('开发层'));
  assert.match(prompts[1], /答：消融实验的学习率是 0\.0005/);

  const slow = later(), c = building({ replies: [() => slow.p.then(() => GOOD)] }), seen = [];
  const run = c.asks.wrap(async (_id, prompt) => { seen.push(prompt); return { output: REPORT + (seen.length === 1 ? block(false) : '') }; });
  await run('one', '写方法', step());
  assert.equal(seen.length, 1, '不等，稿子已经交了');
  const review = run('two', '复核', step('check'));
  await new Promise(r => setTimeout(r, 10));
  assert.equal(seen.length, 1);
  slow.go(); await review;
  assert.match(seen[1], /答：消融实验的学习率[\s\S]*稿子写完才送到/);
});

test('一直重复问同一句：提醒一次就收，不会没完没了', async () => {
  const b = building(); let n = 0;
  await b.asks.wrap(async (_i, prompt) => { n++; if (n === 3) assert.match(prompt, /请不要再问/); return { output: block(true) }; })('one', '写', step());
  assert.equal(n, 3);
  assert.equal(b.runs.length, 1);
});

test('查不到就照实说，由提问的 AI 定；叫停时问到一半的作废，下次重新问', async () => {
  const none = building({ replies: [{ found: false, missing: '没有记种子数' }] });
  await none.asks.ask('P', 'p', Q);
  assert.match(none.asks.prompt('P', 'p'), /记录里没有：没有记种子数。怎么办由你定/);
  const stop = new AbortController(), b = building({ replies: [() => { stop.abort(); throw Object.assign(Error('停'), { aborted: true }); }] });
  await assert.rejects(b.asks.ask('P', 'p', Q, { signal: stop.signal }));
  assert.equal(b.stored().length, 0);
});

test('软件重开后，没答完的那句接着问', async () => {
  const b = building();
  b.floors.data.projects.P.asks = [{ id: 'old', from: 'w', to: 'r', source: 'p', text: Q.text, status: 'asking', at: 1 }];
  await b.asks.settled('P', 'p');
  assert.deepEqual(b.stored().map(a => a.status), ['done']);
});

test('没有别的层留下东西、开发层在问、没说能问的步骤：提示词一个字不加', async () => {
  const b = building(), got = [], run = b.asks.wrap(async (_i, p) => { got.push(p); return { output: '' }; });
  await run('one', 'A', { ...step(), activity: { folder: 'P', request: 'b' } });
  const { asks, ...quiet } = step(); await run('one', 'A', quiet);
  assert.deepEqual(got, ['A', 'A']);
});

test('论文真能用上：写到一半问学习率，拿到编号，正文引用，复核后交稿', async (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-ask-')); t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const b = building(), BODY = '资料指出，在仿真中固定起始速度后测量制动距离[[S1]]。', drafts = [];
  const engine = { handsOff: () => 'easy', maxParallelFor: () => null, swarmFor: () => null, context: () => '', manager: { context: () => '' }, save() {}, publish: async () => {}, paperRoot: root,
    who: author => ({ maker: 'a', checker: author === 'a' ? 'b' : 'a' }),
    paperEvidence: async () => ({ sources: ['论文A'], texts: { S1: '在仿真中固定起始速度后测量制动距离。' }, facts: { F1: '第 1 轮刹车距离为 0.42 米' }, factInfo: { F1: { key: 'd' } }, values: { F1: '0.42 米' }, experiments: [], registers: [] }),
    runAI: b.asks.wrap(async (_id, prompt, opts) => {
      if (opts.stage === 'check') return { output: '<<<CHAPTER_JSON\n' + JSON.stringify({ pass: true, note: '无误', sourceChecks: [{ id: 'S1', supported: true, evidence: '在仿真中固定起始速度后测量制动距离。' }], expertChecks: [] }) + '\nCHAPTER_JSON>>>' };
      drafts.push(prompt);
      const id = /学习率 \{\{(F\d+)\}\}/.exec(prompt)?.[1];
      return { output: id ? '<<<CHAPTER_JSON\n' + JSON.stringify({ body: BODY + '消融实验的学习率为 {{' + id + '}}。' }) + '\nCHAPTER_JSON>>>' : block(true) };
    }, (_f, source, evidence) => { if (evidence) paper.addAsked(evidence, b.asks.mine('P', source).filter(a => a.status === 'done')); }) };
  const s = { goal: '制动研究', folder: 'P', request: 'p', paper: { format: 'markdown', sections: [{ title: '方法', attempt: 0 }], index: 0, chapters: ['方法'] } };
  await require('./paper-export-fixture').deliver(engine, s, new AbortController().signal);
  assert.equal(drafts.length, 2);
  assert.match(s.paper.sections[0].body, /\{\{F2\}\}/);
  assert.equal(s.paper.evidence.values.F2, '0.0005');
  assert.equal(s.paper.sections[0].reviewer, 'b');
  const again = { facts: { F1: '' }, factMap: s.paper.evidence.factMap, values: {} };
  paper.addAsked(again, b.stored());
  assert.equal(again.values.F2, '0.0005', '证据重整后编号不变');
});

test('调研稿、读过的资料、论文每一章都算记录', () => {
  const out = documentRecords({ goal: '选数据集', template: 'survey', draft: { options: [{ title: '甲' }] }, sourceLedger: [{ source: 'https://a.b', text: '原文' }], paper: { sections: [{ title: '方法', body: '正文' }, { title: '空' }] } }, [{ title: '论文乙', link: 'https://c.d', result: '准' }]);
  assert.equal(out.length, 4);
  assert.match(out[3].label, /「方法」一章（还没复核过）/);
});

test('白板、幕后和聊天里都看得到', () => {
  const ask = { id: '1', from: 'w', to: 'r', source: 'p', text: Q.text, status: 'done', answer: GOOD.answer, quotes: [{ label: '第 3 轮', quote: 'lr' }], by: 'x', at: 5, doneAt: Date.now() };
  const [thread] = require('../src/backstage').collect({ floors: [{ id: 'w', name: '写作层' }, { id: 'r', name: '研究层' }], asks: [ask] });
  assert.equal(thread.title, '问研究层：' + Q.text);
  assert.equal(thread.state, '答了');
  assert.equal(thread.lines.length, 3);
  const { fold } = require('../src/renderer/room-fold'), floor = { id: 'w' };
  const list = [{ key: 'a', floor, backstage: { kind: 'lines' } }, { key: 'b', floor, backstage: { kind: 'lines' } }, { key: 'c', floor, backstage: thread }];
  assert.equal(fold(list, 'brief').at(-1).key, 'c');
  assert.equal(fold(list, 'brief').length, 2);
  assert.deepEqual(fold(list, 'result'), []);
  const { handoffs } = require('../src/renderer/board-feed');
  assert.equal(handoffs({ id: 'w', asks: [ask] })[0].answer, GOOD.answer);
  assert.equal(handoffs({ id: 'w', asks: [{ ...ask, status: 'asking', doneAt: undefined }] })[0].status, 'running');
  assert.deepEqual(handoffs({ id: 'w', asks: [{ ...ask, doneAt: 1 }] }), []);
});

test('装进软件里：写作层问已做完的研究层，记录从磁盘读，旧的 question 写法也走这里', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-ask-app-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj'); fs.mkdirSync(folder); fs.mkdirSync(path.join(dir, 'research'));
  const prompts = [];
  const app = require('../src/floor-actions').register({ handle() {}, dataDir: dir, projectInfo: () => ({ folder }), settings: { roles: {}, notesVault: () => null }, agents: () => [], send() {}, notify() {},
    secretOf: () => null, quickJob: () => ({ provider: 'claude', model: 'haiku' }), runAI: async (_id, prompt) => { prompts.push(prompt); return { output: wrapped(GOOD) }; } });
  app.floors.add(folder, [{ template: 'research', goal: '实验' }, { template: 'writing', goal: '论文' }]);
  const [lab, desk] = app.floors.data.projects[folder].floors;
  app.floors.assign(folder, lab.id, 'x'); app.floors.assign(folder, desk.id, 'p');
  app.research.save({ ...LAB, request: 'x', folder });
  const a = await app.asks.ask(folder, 'p', { floor: lab.id, text: Q.text });
  assert.equal(a.status, 'done', a.answer);
  assert.match(prompts[0], /"lr": 0\.0005/);
  assert.equal(app.asks.view(folder, app.floors.floor(folder, desk.id)).length, 1);
  await app.research.manager.deliver(folder, 'p', [{ to: '楼总管', kind: 'question', floor: lab.id, text: '消融用了多大的 batch' }]);
  await app.asks.settled(folder, 'p');
  assert.equal(app.asks.all(folder).length, 2);
  assert.ok(!(app.floors.floor(folder, desk.id).mail || []).length, '不再另外塞一段按关键词挑的话');
  const threads = require('../src/backstage').floorQuestions(app.asks.all(folder), app.floors.list(folder), x => x);
  assert.equal(threads.length, 2);
});

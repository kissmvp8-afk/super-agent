'use strict';
// 遇到限制自己改到合格，不停下（2026-12-25，用户：「软件在遇到限制时能不能自己更改然后使格式符合要求」）
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { usable } = require('../src/answer-repair');
const { convene, amendOutline } = require('../src/planning-review');
const { ResearchOffices } = require('../src/research-offices');
const { Research, MARKS } = require('../src/research');
const { Worker } = require('../src/worker');

const wrap = ([start, end], v) => start + '\n' + (typeof v === 'string' ? v : JSON.stringify(v)) + '\n' + end;
const temp = t => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'self-fix-')); t.after(() => fs.rmSync(d, { recursive: true, force: true })); return d; };

test('an answer with one thing wrong goes back to the same AI with that one thing named, and is read again', async () => {
  const asked = [];
  const read = t => { const v = JSON.parse(t); if (!v.options) throw Error('缺少 options。'); return v; };
  const ok = await usable('{"options":[1]}', read, async p => { asked.push(p); });
  assert.deepEqual([ok.fixed, asked.length], [false, 0], 'a readable answer costs nothing more');
  const out = await usable('{"conclusion":"涨了 3 分"}', read, async p => { asked.push(p); return '{"conclusion":"涨了 3 分","options":[]}'; }, { task: '写结论' });
  assert.equal(out.fixed, true);
  assert.match(asked[0], /原因是：缺少 options。\n[\s\S]*只改这一处[\s\S]*不能编[\s\S]*写结论[\s\S]*涨了 3 分/);
});

test('it is asked once only; a chat line, a pause and a stop are not "repaired"', async () => {
  const no = () => { throw Error('格式不对'); };
  let n = 0;
  const ask = async () => { n += 1; return '{}'; };
  await assert.rejects(usable('{', no, ask), /格式不对/);
  assert.equal(n, 1);
  await assert.rejects(usable('我先看看', no, ask), /格式不对/);
  await assert.rejects(usable('', no, ask), /格式不对/);
  const c = new AbortController(); c.abort();
  await assert.rejects(usable('{', no, ask, { signal: c.signal }), { name: 'AbortError' });
  assert.equal(n, 1);
});

test('putting the format right may not turn a refusal into a pass', async () => {
  const read = t => { const v = JSON.parse(t); if (!Array.isArray(v.problems)) throw Error('没有写问题'); return v; };
  await assert.rejects(usable('{"verdict":"changes"}', read, async () => '{"verdict":"ok","problems":[]}'), /没有写问题/);
  await assert.rejects(usable('{"verdict":"不通过"}', read, async () => '{"verdict":"ok","problems":[]}'), /没有写问题/);
  assert.equal((await usable('{"verdict":"changes"}', read, async () => '{"verdict":"changes","problems":["漏了基线"]}')).value.verdict, 'changes');
});

test('a hearing survives one unreadable reply from either side', async () => {
  const proposal = { goal: '保存条目', modules: [{ what: '记录日期', tech: '旧' }] }, calls = [];
  const items = [{ point: '结构', topic: 'detail', stance: 'disagree', reason: '便于迁移', amendment: { path: ['modules', 0, 'tech'], value: '新'.repeat(5000) } }];
  const answers = ['{"items":[{"point":"结构","stance":"disagree"}]}', JSON.stringify({ items }), '{"replies":[]}', '{"replies":[{"n":1,"reply":"adopt","replyReason":"对"}]}'];
  const out = await convene({ planner: 'claude', critic: 'codex', proposal, context: '', apply: amendOutline, validate: p => typeof p?.goal === 'string', outline: true,
    run: async id => { calls.push(id); return { tail: answers.shift() }; } });
  assert.deepEqual(calls, ['codex', 'codex', 'claude', 'claude']);
  assert.equal(out.proposal.modules[0].tech.length, 5000, 'a long amendment is taken whole');
});

test('when two leads both answered unusably, the last one puts its own answer right before the person hears of it', async () => {
  const ran = [], answers = ['{"a":1}', '{"b":1}', '{"steps":[1]}'];
  const offices = new ResearchOffices({ settings: { roles: { plan: 'claude', research: { provider: 'codex', model: 'gpt-6.3-astra' } } }, agents: () => [{ id: 'codex' }, { id: 'claude' }], secretOf: () => null,
    runAI: async id => { ran.push(id); return { output: answers.shift() }; } });
  const out = await offices.draft('research', 'p', '/p', 'r', '准备执行单', undefined, { check: t => { if (!JSON.parse(t).steps) throw Error('缺少步骤'); } });
  assert.equal(out.text, '{"steps":[1]}');
  assert.equal(ran.length, 3);
  assert.notEqual(ran[0], ran[1]);
  assert.equal(ran[1], ran[2]);
});

test('the research floor goes on when a roadmap has one field written wrong; the change is said in its log', async t => {
  const dir = temp(t), project = path.join(dir, 'study'), prompts = [];
  fs.mkdirSync(project);
  const good = { goal: '刹车', thresholds: [{ key: 'distance', op: '<=', target: 0.5 }], train: 'python3 a.py', eval: 'python3 b.py' };
  const answers = [{ ...good, thresholds: [{ key: '刹车距离', op: '<=', target: 0.5 }] }, good];
  const engine = new Research({ dir: path.join(dir, 'r'), machineStore: { get: () => null, list: () => [] }, who: () => ({ maker: 'claude', checker: 'codex' }),
    runAI: async (_id, prompt, o) => { prompts.push([prompt, o.mode, o.activity.step]); return { output: wrap(MARKS.roadmap, answers.shift()) }; } });
  const s = engine.create('r1', project, '缩短刹车距离');
  const check = raw => require('../src/research').normalizeRoadmap(raw);
  const got = await engine._ai('roadmap', '做路线图', { signal: new AbortController().signal, state: s, check });
  assert.match(got.output, /"distance"/);
  assert.equal(prompts.length, 2);
  assert.match(prompts[1][0], /指标的 key 只能用英文字母/);
  assert.equal(prompts[1][1], 'plan');
  assert.match(JSON.stringify(s.log), /只改那一处/);
});

test('a check whose report cannot be read is put right by the same checker in the same place; the ledger still decides', async () => {
  const calls = [], runs = [];
  const make = problem => new Worker({ workRoot: '/none', secretOf: () => null, call: async (m, p) => { calls.push(m); return { problem: problem(p.output) }; },
    run: async (id, prompt, o) => { runs.push([id, prompt, o]); return { tail: '{"fixed":1}' }; } });
  const at = { request: 'r', folder: '/p', step: { step: 3 }, prompt: '检查首页', provider: 'codex', options: { cwd: '/copy', mode: 'review', resume: 'x', signal: new AbortController().signal } };
  assert.equal(await make(o => o.includes('fixed') ? null : '检查员没有逐条判断验收标准').readableReview(at, '{"verdict":"ok"}'), '{"fixed":1}');
  assert.deepEqual([runs[0][0], runs[0][2].cwd, runs[0][2].resume], ['codex', '/copy', undefined]);
  assert.match(runs[0][1], /核对不了就写 fail/);
  assert.equal(await make(() => '还是不对').readableReview(at, '{"verdict":"ok"}'), '{"verdict":"ok"}', 'the first report goes to the ledger as before');
  assert.equal(await make(() => null).readableReview(at, '{"a":1}'), '{"a":1}');
  assert.equal(runs.length, 2);
  assert.ok(calls.every(m => m === 'work.report_problem'));
});

test('length alone no longer stops a chapter, an order, a research note, a floor or a finished run', t => {
  const paper = require('../src/paper'), data = { facts: {}, sources: [{ id: 'S1', title: 'a' }] };
  assert.throws(() => paper.checkBody(' ', data, '方法'), /没有交回正文/);
  assert.equal(paper.checkBody('方法说明。'.repeat(5000), data, '方法').length, 25000);
  const { validate } = require('../src/floor-orders');
  const steps = Array.from({ length: 20 }, (_, i) => ({ action: '做 ' + i, result: '放 ' + i }));
  assert.equal(validate({ steps, files: Array.from({ length: 40 }, (_, i) => 'src/f' + i + '.py') }, true).files.length, 40);
  assert.throws(() => validate({ steps, files: ['../x'] }, true), /允许改的项目文件/, 'a path outside the project is still refused');
  const method = require('../src/research-method');
  assert.equal(method.words('字'.repeat(9000)).length, 9000, 'kept whole');
  assert.throws(() => method.words(' '), /缺少说明/);
  const { FloorStore } = require('../src/floors');
  const store = new FloorStore(path.join(temp(t), 'floors.json')), [id] = store.add('/p', [{ template: 'build', name: '名'.repeat(50), goal: '目'.repeat(900) }]);
  const f = store.floor('/p', id);
  assert.deepEqual([f.name.length, f.goal.length], [30, 900]);
  const { readMetrics } = require('../src/machine');
  const read = readMetrics('\uFEFF{"metrics":{"reward":NaN,"loss":0.5},"curves":{"r":[[0,1],[1,Infinity],[2,3]]}}');
  assert.deepEqual(read.metrics, { loss: 0.5 }, 'a diverged value is no number, and never a pass');
  assert.deepEqual(read.curves.r, [[0, 1], [2, 3]]);
});

test('what one AI writes for the next is passed on whole: a design, a letter to the floor manager, a conclusion', () => {
  assert.equal(require('../src/research-rooms').words('设'.repeat(3000)).length, 3000);
  const letter = { to: '楼总管', floor: '调研层', kind: 'question', text: '问'.repeat(900) };
  const { messages } = require('../src/floor-mail').splitReport('<<<RESULT_JSON\n' + JSON.stringify({ messages: [letter] }) + '\nRESULT_JSON>>>');
  assert.equal(messages[0]?.text.length, 900, 'a long letter used to vanish without a word');
});

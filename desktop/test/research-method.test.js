'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const method = require('../src/research-method');
const fp = require('../src/field-papers');
const { Research, MARKS, parseRoadmap, parseConclusion } = require('../src/research');
const { readMetrics } = require('../src/machine');
const paper = require('../src/paper');
const work = require('../src/paper-work');
const tag = (name, data) => '<<<' + name + '\n' + JSON.stringify(data) + '\n' + name + '>>>';
const wrap = (marks, data) => marks[0] + '\n' + JSON.stringify(data) + '\n' + marks[1];
const signal = () => new AbortController().signal;
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-method-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
const source = 'https://example.org/controlled';
const quote = '控制初速度以后再测量制动距离。';
const thresholds = [{ key: 'brake', label: '距离', target: 0.5, op: '<=', unit: 'm' }];
const hypothesis = { claim: '降低初速度会缩短制动距离', falsification: '同一地面下低初速仍没有改善', prediction: '低初速更短', controls: ['地面摩擦'] };
const study = () => method.study({ mode: 'explore', question: '初速度还是摩擦主导', test: '固定地面，比较初速度', hypotheses: [hypothesis],
  analysis: '先比较每种工况再汇总', holdout: '独立初态保留到验证轮', stop: '先查能否区分解释', baseline: '原控制器' });
const notebook = () => method.survey({ question: '怎样缩短刹车距离', baseline: '已有控制器', hypotheses: [hypothesis],
  evidence: [{ claim: '资料采用受控测量', source, quote, relation: 'mentions', scope: '受控初速度' }], questions: ['低附着地面下是否仍有效'] },
  [{ link: source, excerpt: quote }], []);

test('three-pass reading selects actual sources, records deferred work, and never calls a reconstruction a replication', async () => {
  const calls = [], read = [];
  const texts = [quote + 'a'.repeat(1700) + '原文末尾写明不能跨地面泛化。', '与刹车无关的图像研究。'];
  const papers = [{ title: '原始刹车研究', link: source, doi: '10.1234/controlled', pdf: source }, { title: '不相关', link: 'https://example.org/skip' }];
  const notes = await fp.studyInPasses({ goal: 'tita 刹车', papers, signal: signal(), read: async url => {
    read.push(url); return { text: texts[0] };
  }, ai: async prompt => {
    calls.push(prompt);
    if (prompt.includes('READING_JSON')) return tag('READING_JSON', papers.map((p, i) => ({ n: i + 1,
      action: i ? 'defer' : 'reconstruct', reason: i ? '当前目标不需要它' : '比较机制的关键文献',
      overview: { category: '实验', context: '刹车', correctness: '未知', contribution: '对照', clarity: '待精读' } })));
    if (prompt.includes('PAPERS_JSON')) return tag('PAPERS_JSON', [{ n: 1, data: quote, result: quote, method: '受控测量方法', limits: '不能跨地面泛化' }]);
    assert.match(prompt, /原文末尾写明不能跨地面泛化/);
    return tag('RECONSTRUCTION_JSON', { assumptions: '地面条件相同', recipe: '固定初态再比较制动', checks: '另换地面作判别', gaps: '尚未实际复现' });
  } });
  assert.deepEqual(read, [source]);
  assert.equal(notes[0].link, 'https://doi.org/10.1234/controlled', 'a canonical citation URL must retain its original reading text');
  assert.equal(calls.length, 3);
  assert.equal(notes[0].reading.pass, 3);
  assert.match(notes[0].reading.reconstruction.gaps, /尚未/);
  assert.equal(notes[1].depth, '未读到'); assert.equal(notes[1].excerpt, undefined);
  const report = fp.landscapeMarkdown('tita', { verdict: 'worth', reason: '可探索', landscape: '未知边界', done: [], gaps: [] }, null, notes);
  assert.match(report, /思想重构（尚未实际复现）/); assert.match(report, /当前目标不需要它/);
  const snapshot = require('../src/survey-sources').buildSurveySnapshot({ goal: 'tita', papers: notes });
  assert.equal(snapshot.papers[0].reading.pass, 3);
});

test('screening does not invent missing choices; cancellation prevents any reading', async () => {
  const reading = require('../src/research-reading');
  assert.throws(() => reading.screen(tag('READING_JSON', []), [{}]), /每篇/);
  assert.equal(reading.screen(tag('READING_JSON', [{ n: 1, action: 'read', reason: '先读原文再判断' }]), [{}])[0].overview, undefined);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(fp.studyInPasses({ papers: [{}], signal: controller.signal, ai: () => assert.fail('no model') }), { name: 'AbortError' });
});

test('survey notebook checks original excerpts, source identity and withdrawal without banning competing explanations', () => {
  const n = notebook();
  assert.match(method.surveyText(n), /推翻条件/);
  const edge = { ...n.evidence[0] };
  const refused = (edges, notes, items, why) => {
    const kept = method.survey({ question: '问什么', evidence: edges }, notes, items);
    assert.equal(kept.evidence.length, edges.length - 1); assert.equal(kept.brief.question, '问什么');
    assert.equal(kept.dropped.length, 1); assert.match(kept.dropped[0].why, why); assert.match(method.surveyText(kept), /没有采用的条目/);
  };
  refused([edge, { ...edge, quote: '任意初态都稳定' }], [{ link: source, excerpt: quote }], [], /已读原文/);
  refused([{ ...edge, relation: 'supports' }], [{ link: source, excerpt: quote }], [{ link: source, retracted: true, abstract: '' }], /撤稿/);
  assert.equal(method.survey({ evidence: [edge] }, [{ link: source, excerpt: quote }], [{ link: source, abstract: '' }]).evidence.length, 1,
    'an empty duplicate search result cannot erase the original text');
  refused([edge], [], [{ link: source, abstract: quote, report: true }], /原文/);
  assert.throws(() => method.hypotheses([hypothesis, hypothesis]), /重复/);
});

test('the existing roadmap and next-option parsers retain design; a round freezes it before running and survives restart', t => {
  const dir = temp(t), engine = new Research({ dir });
  const road = parseRoadmap(wrap(MARKS.roadmap, { goal: '刹车', thresholds, train: 'python train.py', eval: 'python eval.py', study: study() }));
  const state = engine.create('r', dir, 'tita'); state.roadmap = road;
  const next = parseConclusion(wrap(MARKS.analyze, { conclusion: '区分两个解释', options: [{ title: '初速对照', what: '固定地面对照', study: study() }] }));
  engine._begin(state, { n: 1, plan: next.options[0] });
  const frozen = structuredClone(state.rounds[0].method);
  state.roadmap.study.mode = 'confirm'; state.rounds[0].plan.study.test = '看过结果后换检查';
  engine.save(state);
  assert.deepEqual(new Research({ dir }).get('r').rounds[0].method, frozen);
  assert.equal(frozen.mode, 'explore'); assert.equal(frozen.design.test, '固定地面，比较初速度');
  const takenOver = { roadmap: { thresholds, study: study() }, rounds: [{ n: 0, imported: true }, { n: 1, imported: true }] };
  assert.equal(method.freeze(takenOver, { plan: { title: '接着已有成果', what: '本次第一次实验' } }, 1).mode, 'explore');
  engine._begin(state, { n: 2, plan: { title: '看完数据再探索', what: '换个新想法' } });
  assert.equal(state.rounds.at(-1).method.mode, 'unspecified', 'later exploratory work cannot silently inherit confirmation');
  const old = { roadmap: { thresholds }, rounds: [] };
  const record = method.freeze(old, { plan: { title: '旧方案', what: '照旧验证' } }, 1);
  assert.equal(record.mode, 'unspecified');
  assert.match(method.roundText({ method: record }), /不能事后声称/);
});

test('analysis uses registered hypotheses and actual metrics; independent critique receives deviations and split audit', async t => {
  const dir = temp(t), prompts = [];
  let interpretation;
  const engine = new Research({ dir, who: () => ({ maker: 'claude', checker: 'codex' }), runAI: async (by, prompt) => {
    prompts.push([by, prompt]);
    return { output: prompt.includes('CRITIQUE_JSON') ? wrap(MARKS.critique, { verdict: 'ok', problems: [] }) : wrap(MARKS.analyze, interpretation) };
  } });
  const state = engine.create('r', dir, '刹车'); state.roadmap = { thresholds, study: study() };
  engine._begin(state, { n: 1, plan: { title: '试验', what: '固定地面对照' } });
  const r = state.rounds[0];
  r.data = readMetrics(JSON.stringify({ metrics: { brake: 0.6 }, splits: { unit: 'subject', train: ['private-a'], test: ['private-a'] } }));
  interpretation = { conclusion: '初速度不足以解释差距', options: [{ title: '摩擦', what: '改查摩擦' }],
    outcomes: [{ hypothesis: r.method.design.hypotheses[0].id, status: 'contradicted', metrics: ['brake'], reason: '该受控工况未改善' }],
    deviations: '温度高时追加冷却等待', surprises: '低附着的差距更大' };
  await engine._analyze(state, signal());
  assert.equal(r.conclusion.outcomes[0].status, 'contradicted');
  await engine._ai('critique', '<<<CRITIQUE_JSON', { state, signal: signal() });
  assert.equal(prompts.at(-1)[0], 'codex');
  assert.match(prompts.at(-1)[1], /温度高时追加冷却等待/);
  assert.match(prompts.at(-1)[1], /overlap/); assert.doesNotMatch(prompts.at(-1)[1], /private-a/);
  assert.throws(() => method.outcomes([{ ...interpretation.outcomes[0], metrics: ['invented'] }], r), /没有实测/);
  assert.throws(() => method.outcomes([{ ...interpretation.outcomes[0], hypothesis: 'unregistered' }], r), /未登记/);
  interpretation = { conclusion: '无额外偏离', options: [{ title: '继续', what: '保持对照' }], outcomes: null, deviations: '', surprises: null };
  await engine._analyze(state, signal());
  assert.equal(r.conclusion.outcomes, undefined);
  assert.equal(r.conclusion.deviations, undefined);
  assert.equal(r.conclusion.surprises, undefined);
});

test('dataset audit reports overlap, duplicates and missing coverage without retaining raw IDs or calling absent data safe', () => {
  const r = readMetrics(JSON.stringify({ metrics: { acc: 0.95 }, splits: { unit: 'subject', train: ['person-private', 'person-private'], validation: ['v'], test: ['person-private'] } }));
  assert.equal(r.splits.status, 'overlap'); assert.equal(r.splits.duplicate.train, 1);
  assert.equal(r.splits.overlap.find(x => x.a === 'train' && x.b === 'test').count, 1);
  assert.doesNotMatch(JSON.stringify(r), /person-private/);
  assert.equal(method.splitAudit({ unit: 'sample', train: ['a'], test: [] }).status, 'incomplete');
  assert.equal(method.splitAudit({ unit: 'sample', train: ['a'], test: ['b'] }).status, 'disjoint');
  assert.equal(readMetrics('{"metrics":{"acc":0.95}}').splits, undefined);
  assert.throws(() => readMetrics('{"metrics":{"acc":0.95},"splits":{"unit":"subject","train":[]}}'), /训练与测试/);
});

test('paper evidence carries the notebook and all attempts while only accepted measured rounds become facts', () => {
  const data = paper.evidence({ room: () => [{ template: 'survey', floor: 's', package: { method: notebook(), sources: [source] } },
    { template: 'research', floor: 'r' }], floor: () => ({ requests: ['lab'] }) }, '/project', 'write', { get: () => ({
    status: 'idle', goal: '尚未完成', rounds: [{ n: 1, step: 'run', executionErrors: [{ attempt: 'job', phase: 'train', exit: 2 }] }],
  }) });
  assert.equal(data.researchNotes[0].method.hypotheses.length, 1);
  assert.deepEqual(data.methods[0].rounds[0].errors, [{ attempt: 'job', phase: 'train', exitCode: 2 }]);
  assert.deepEqual(data.facts, {});
});

test('chapter drafting and independent review share an argument map; exports and revisions keep existing evidence gates', async t => {
  const dir = temp(t), calls = [];
  const ev = { sources: [source], texts: { S1: quote }, facts: {}, factInfo: {}, experiments: [],
    methods: [{ request: 'r', rounds: [{ round: 1, status: 'run', errors: [{ exitCode: 2 }] }] }], researchNotes: [{ method: notebook() }] };
  const argument = { claim: '采用受控测量', reason: '原文说明了方法', warrant: '控制初速可比较', qualification: '仅说明方法',
    counterargument: '未说明其他初态', sources: ['S1'], facts: [] };
  const engine = { paperRoot: dir, paperEvidence: async () => ev, context: () => '', manager: { context: () => '' }, save() {}, publish: async () => {},
    who: () => ({ maker: 'claude', checker: 'codex' }), runAI: async (by, prompt) => {
      calls.push([by, prompt]);
      return { output: tag('CHAPTER_JSON', by === 'claude' ? { body: quote + ' [[S1]]', argument }
        : { pass: true, note: '逐条核对', sourceChecks: [{ id: 'S1', supported: true, evidence: quote }] }) };
    } };
  const state = { request: 'p', folder: dir, goal: '受控测量方法', status: 'idle', step: 'draft' };
  work.configure(state, { format: 'markdown', chapters: ['方法'] });
  await require('./paper-export-fixture').deliver(engine, state, signal());
  assert.deepEqual(calls.map(c => c[0]), ['claude', 'codex']);
  assert.match(calls[0][1], /exitCode/); assert.match(calls[1][1], /控制初速可比较/);
  const files = paper.filesFor(state);
  assert.match(files.get('argument-map.md'), /仅说明方法/);
  assert.match(files.get('research-process.md'), /exitCode/);
  assert.throws(() => method.argument({ ...argument, sources: ['S999'] }, ev), /尚未读到/);
  state.paper.sections[0].sourceChecks[0].evidence = '伪造摘录';
  assert.throws(() => paper.filesFor(state), /核|依据|原文|摘录/);
  state.paper.sections[0].sourceChecks[0].evidence = quote;
  state.paper.anonymous = true; state.paper.authorNames = ['控制初速可比较']; state.paper.institutions = [];
  assert.doesNotMatch(paper.filesFor(state).get('argument-map.md'), /控制初速可比较/);
  state.status = 'done'; work.reviseSection(state, 0, '说明边界');
  assert.equal(state.paper.sections[0].argument, undefined); assert.match(state.paper.sections[0].previousBody, /控制初速度/);
});

test('managed experiment notes include the design and leave handwritten content untouched', t => {
  const vault = temp(t), obsidian = require('../src/obsidian');
  const round = { n: 1, title: '初速对照', step: 'decided', plan: { title: '初速对照', what: '改变初速' }, data: { metrics: { brake: 0.6 }, curves: {} } };
  round.method = method.freeze({ roadmap: { thresholds, study: study() }, rounds: [round] }, round, 1);
  const args = { project: 'tita', title: '刹车', round, state: { goal: '刹车', roadmap: { thresholds, goal: '刹车' }, rounds: [round] } };
  const written = obsidian.writeExperiment(vault, args);
  const file = path.join(written.dir, written.files[0]);
  assert.match(fs.readFileSync(file, 'utf8'), /事前设计与事后认识/);
  fs.appendFileSync(file, '\n我自己记下的摩擦条件。');
  round.conclusion = { text: '补充观察', options: [] };
  obsidian.writeExperiment(vault, args);
  assert.ok(fs.readFileSync(file, 'utf8').endsWith('我自己记下的摩擦条件。'));
});

test('double-blind JSON redacts Windows paths without corrupting keys, strips commits, and excludes internal notes from anonymous Overleaf ZIP', async t => {
  const dir = temp(t);
  const ev = { sources: [source], texts: { S1: quote }, facts: {}, factInfo: {}, experiments: [],
    methods: [{ request: 'secret-room', rounds: [{ round: 1, status: 'decided',
      trace: { commit: 'deadbeef1234567890abcdef1234567890abcdef', seed: 42, attempts: ['a1'] },
      deviations: 'log saved at C:\\Users\\An\\secret\\run.log by MIT team' }] }],
    researchNotes: [{ method: notebook() }] };
  const state = { request: 'dbl', folder: dir, goal: '受控测量方法', status: 'done', step: 'publish',
    paper: { format: 'neurips', title: '受控测量方法', chapters: ['方法'], anonymous: true, authorNames: ['An'], institutions: ['MIT'],
      evidence: ev, sections: [{ title: '方法', body: quote + ' [[S1]]', author: 'claude', reviewer: 'codex', reviewPass: true, review: '逐条核对',
        sourceChecks: [{ id: 'S1', supported: true, evidence: quote }],
        argument: { claim: '采用受控测量', reason: '原文说明', warrant: '可比较', qualification: '受控', sources: ['S1'], facts: [] } }] } };
  const files = paper.filesFor(state);
  const parsed = JSON.parse(files.get('research-process.json'));
  assert.equal(parsed.schema, 1);
  assert.equal(parsed.methods[0].request, 'room-1');
  assert.equal(parsed.methods[0].rounds[0].trace.commit, undefined);
  assert.doesNotMatch(files.get('research-process.json'), /C:\\\\Users|run\.log|MIT team|deadbeef1234/);
  assert.match(parsed.methods[0].rounds[0].deviations, /ONYMOUS_PATH|ANONYMIZED/);
  await require('./paper-export-fixture').approve(state);
  const bundle = await paper.build(dir, state, async () => { throw Object.assign(new Error('no tex'), { code: 'ENOENT' }); });
  state.paper.bundle = bundle;
  const zip = paper.exportZip(dir, state);
  assert.ok(!zip.files.includes('research-process.json'));
  assert.ok(!zip.files.includes('argument-map.md'));
});

test('null/blank optional fields, pass-3 failure recovery, and legacy chapters without argument maps do not crash', async t => {
  assert.equal(readMetrics('{"metrics":{"acc":0.9},"splits":null}').splits, undefined);
  assert.equal(fp.parseVerdict(tag('FIELD_JSON', { landscape: 'ok', reason: 'worth', verdict: 'worth', method: null })).method, undefined);
  assert.equal(method.survey({ question: '有效问题', risk: '', baseline: null, evidence: null, hypotheses: null, questions: null }, [], []).brief.question, '有效问题');
  assert.equal(method.study({ mode: 'explore', question: 'q', test: 't', analysis: '', stop: null, hypotheses: null }).analysis, undefined);
  assert.equal(method.argument({ claim: 'c', reason: 'r', warrant: 'w', qualification: 'q', counterargument: '', sources: [], facts: [] }, { texts: {}, facts: {} }).counterargument, undefined);
  assert.equal(parseRoadmap(wrap(MARKS.roadmap, { goal: 'g', thresholds, train: 't', eval: 'e', study: null })).study, undefined);
  assert.equal(parseConclusion(wrap(MARKS.analyze, { conclusion: 'c', options: [{ title: 'o', what: 'w', study: null }] })).options[0].study, undefined);

  const notes = await fp.studyInPasses({ goal: 'tita', papers: [{ title: 'P1', link: source, pdf: source }], signal: signal(),
    read: async () => ({ text: quote + 'a'.repeat(1700) }),
    ai: async prompt => {
      if (prompt.includes('READING_JSON')) return tag('READING_JSON', [{ n: 1, action: 'reconstruct', reason: '关键', overview: { category: '实验', clarity: '' } }]);
      if (prompt.includes('PAPERS_JSON')) return tag('PAPERS_JSON', [{ n: 1, data: quote, result: quote, method: 'm', limits: 'l' }]);
      return 'broken pass-3 reply without tags';
    } });
  assert.equal(notes.length, 1);
  assert.equal(notes[0].reading.pass, 2, 'pass-3 failure must preserve pass-2 note');
  assert.equal(notes[0].reading.overview.clarity, undefined);

  const dir = temp(t), reviewPrompts = [];
  const ev = { sources: [source], texts: { S1: quote }, facts: {}, factInfo: {}, experiments: [], methods: [], researchNotes: [] };
  const engine = { paperRoot: dir, paperEvidence: async () => ev, context: () => '', manager: { context: () => '' }, save() {}, publish: async () => {},
    who: () => ({ maker: 'claude', checker: 'codex' }), runAI: async (by, prompt) => {
      if (by === 'codex') reviewPrompts.push(prompt);
      return { output: tag('CHAPTER_JSON', by === 'claude' ? { body: quote + ' [[S1]]', argument: null }
        : { pass: true, note: 'ok', sourceChecks: [{ id: 'S1', supported: true, evidence: quote }] }) };
    } };
  const state = { request: 'legacy', folder: dir, goal: '受控测量方法', status: 'idle', step: 'draft' };
  work.configure(state, { format: 'markdown', chapters: ['方法'] });
  await require('./paper-export-fixture').deliver(engine, state, signal());
  assert.equal(reviewPrompts.length, 1);
  assert.doesNotMatch(reviewPrompts[0], /论证工作图.*undefined/);
});

test('a malformed optional note on the conclusion is left out with a log line instead of failing the round', async t => {
  const dir = temp(t), prompts = [];
  let interpretation;
  const engine = new Research({ dir, who: () => ({ maker: 'claude', checker: 'codex' }), runAI: async (by, prompt) => {
    prompts.push(prompt);
    return { output: wrap(MARKS.analyze, interpretation) };
  } });
  const state = engine.create('r', dir, 'CartPole'); state.roadmap = { thresholds };   // no registered study design
  engine._begin(state, { n: 1, plan: { title: '换种子', what: '用种子 5–9 复现' } });
  const r = state.rounds[0];
  r.data = readMetrics(JSON.stringify({ metrics: { brake: 0.6 } }));
  interpretation = { conclusion: '默认参数全部达标', options: [{ title: '停止加轮', what: '交给写作层' }],
    outcomes: [{ hypothesis: 'H1', status: 'contradicted', metrics: ['brake'], reason: '推翻' }],
    deviations: ['步数取整到 28672', '每个种子评估 100 集'], surprises: { what: 'x' } };
  await engine._analyze(state, signal());
  assert.doesNotMatch(prompts[0], /outcomes:/);   // nothing registered, so the prompt does not invite references to it
  assert.equal(r.step, 'critique');
  assert.equal(r.conclusion.outcomes, undefined);
  assert.equal(r.conclusion.deviations, '步数取整到 28672；每个种子评估 100 集');
  assert.equal(r.conclusion.surprises, undefined);
  assert.match(state.log.at(-2).text, /已略过[\s\S]*「H1」[\s\S]*未登记的假设[\s\S]*意外发现/);
});

test('03 reporting checks retain earlier overlap across rounds and replications', () => {
  const checks = require('../src/checklist-engine');
  const split = test => method.splitAudit({ unit: 'subject', train: ['a'], test: [test] });
  const bad = { n: 0, step: 'decided', data: { splits: split('a') } };
  const good = { n: 1, step: 'decided', data: { splits: split('b') } };
  const status = rounds => checks.evaluateChecklist({ paper: {} }, 'reforms-v1',
    checks.projectEvidence({ researchStates: [{ rounds }] })).items.filter(i => ['5c', '6a', '6b'].includes(i.id)).map(i => i.status);
  assert.deepEqual(status([good]), ['pass', 'pass', 'pass']);
  assert.deepEqual(status([bad, good]), ['fail', 'fail', 'fail']);
  assert.deepEqual(status([good, bad]), ['fail', 'fail', 'fail']);
  assert.equal(method.methodology({ rounds: [bad, good] }).splits.round, 0);
  assert.equal(method.methodology({ rounds: [{ data: {} }, good] }).splits.status, 'incomplete');
  const repeated = { ...good, trace: { commit: 'c' }, expertTrials: [{ commit: 'c', replicated: true, splits: split('a') }] };
  assert.deepEqual(status([repeated]), ['fail', 'fail', 'fail']);
});

test('a survey note whose milestones or risks come as a list is kept, joined into one line', () => {
  const m = require('../src/research-method').survey({ question: '问什么', milestones: ['M1 锁版本', 'M2 跑完', 7], risk: [] }, [], []);
  assert.equal(m.brief.milestones, 'M1 锁版本；M2 跑完');
  assert.equal(m.brief.question, '问什么');
  assert.equal(m.brief.risk, undefined);
});

test('a survey note split into sub-sections or with one bad entry never throws the whole verdict away (2026-12-23 实测)', () => {
  const m = method.survey({ question: '问什么',
    approach: { input: '单人连续面部视频', metrics: ['事件召回', '每小时误报'], 范围: '只做困倦' },
    resources: { hardware: '8 GB 内存', licenses: ['AGPL-3.0', 'MIT'] }, risk: 'x'.repeat(5000), milestones: {},
    hypotheses: [hypothesis, hypothesis, { claim: '没有推翻条件' }, 'not a record'], questions: ['继续查什么', ''] }, [], []);
  assert.equal(m.brief.approach, '单人连续面部视频；事件召回；每小时误报；范围：只做困倦');
  assert.equal(m.brief.resources, '8 GB 内存；AGPL-3.0；MIT');
  assert.equal(m.brief.risk.length, 5000, 'kept whole');
  assert.ok(!('milestones' in m.brief));
  assert.equal(m.hypotheses.length, 1);
  assert.deepEqual(m.questions, ['继续查什么']);
  assert.equal(m.dropped.length, 4);
  assert.deepEqual(method.survey(['wrong shape'], [], []).brief, {});
});

test('analysis and critique reuse only prior signed results, keeping failed targets and current measurements', async t => {
  const dir = temp(t), calls = [];
  const engine = new Research({ dir, who: () => ({ maker: 'claude', checker: 'codex' }), runAI: async (by, prompt, opts) => {
    const cwd = fs.mkdtempSync(path.join(dir, 'job-'));
    const note = opts.stageContext(cwd, by);
    const body = fs.readFileSync(path.join(cwd, 'verified-rounds.md'), 'utf8');
    calls.push({ by, prompt, note, body, inline: opts.stageContext(cwd, 'openai-compat') });
    return { output: by === 'codex' ? wrap(MARKS.critique, { verdict: 'ok', problems: [] })
      : wrap(MARKS.analyze, { conclusion: '当前仍未达标', options: [{ title: '调整', what: '改查摩擦' }] }) };
  } });
  const state = engine.create('r', dir, '刹车');
  state.roadmap = { goal: '刹车', thresholds };
  const prior = (title, extra = {}) => ({ n: state.rounds.length, title, step: 'decided', plan: { title, what: title },
    run: { ok: true }, verdict: [{ key: 'brake', label: '距离', value: 0.73, pass: false }], passed: false,
    conclusion: { by: 'claude', text: '先前实测没有达到目标。'.repeat(20) }, critique: { by: 'codex', verdict: 'ok' }, ...extra });
  for (let i = 0; i < 7; i++) state.rounds.push(prior('已核对的负结果' + i));
  for (const change of [{ basisChanged: '旧口径' }, { step: 'analyze' }, { critique: { verdict: 'changes' } },
    { expertProblems: ['待补测'] }, { imported: true }, { critique: null },
    { critique: { by: 'claude', verdict: 'ok' } }, { critique: { verdict: 'ok' } }]) state.rounds.push(prior('不可复用', change));
  engine._begin(state, { n: state.rounds.length, plan: { title: '当前实验', what: '固定地面对照' } });
  const r = state.rounds.at(-1);
  r.change = { summary: '调小初速' };
  r.run = { ok: true };
  r.data = readMetrics(JSON.stringify({ metrics: { brake: 0.61 } }));
  const change = engine._vars(state, r).history;
  assert.match(change, /已核对的负结果/);
  assert.doesNotMatch(change, /不可复用/);
  await engine._analyze(state, signal());
  await engine._critique(state, signal());
  assert.deepEqual(calls.map(c => c.by), ['claude', 'codex']);
  for (const call of calls) {
    assert.equal(call.body, change);
    assert.equal(call.inline, call.body);
    assert.match(call.prompt, /0\.61/);
    assert.doesNotMatch(call.prompt, /不可复用|已核对的负结果/);
    assert.match(call.note, /verified-rounds\.md/);
  }
});

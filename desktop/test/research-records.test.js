'use strict';
// Measurements that no training command produces (research-records.js): tables and typed numbers become round data, a research
// room with collection: 'manual' waits for each batch, and the paper cites each number with its record id.
const assert = require('node:assert/strict');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const records = require('../src/research-records');
const research = require('../src/research');
const paper = require('../src/paper');
const { floorSteps } = require('../src/floor-steps');
const { Workspace } = require('../src/workspace');

const hasGit = (() => { try { execFileSync('git', ['--version']); return true; } catch { return false; } })();
const temp = prefix => fs.mkdtempSync(path.join(os.tmpdir(), prefix));
const T = [{ key: 'satisfaction', label: '满意度', op: '>=', target: 4, unit: '分' }, { key: 'wait_min', label: '等待时间', op: '<=', target: 20, unit: '分钟' }];

test('tables: CSV with quotes and a BOM, TSV, full-width commas; bad tables are refused with the row and column', () => {
  assert.deepEqual(records.parseTable('\uFEFFid,"note, with comma",x\r\n1,"say ""hi""",2\r\n\r\n'), { header: ['id', 'note, with comma', 'x'], rows: [['1', 'say "hi"', '2']] });
  assert.deepEqual(records.parseTable('编号\t满意度\nP1\t4.5\n').rows, [['P1', '4.5']]);
  assert.deepEqual(records.parseTable('编号，满意度\nP1，4\n').header, ['编号', '满意度']);
  assert.throws(() => records.parseTable('只有表头'), /一行表头和一行数据/);
  assert.throws(() => records.parseTable('a,a\n1,2'), /重复/);
  assert.throws(() => records.parseTable('a,"b\n1,2'), /引号/);
  assert.throws(() => records.summarize(records.parseTable('编号,满意度\nP1,很好'), T), /第 2 行「满意度」不是数字/);
  assert.throws(() => records.summarize(records.parseTable('编号,身高\nP1,170'), T), /找不到要判断的指标列/);
});

test('missing marks of public tables: ? (UCI) and . (SAS/Stata) are blanks, not a refused row', () => {
  const t = [{ key: 'ca', label: '血管数', op: '<=', target: 1, unit: '' }];
  const r = records.build({ text: 'age,ca,thal\n63,0,6\n53,?,3\n57,.,？\n', thresholds: t, request: 'r' });
  assert.equal(r.record.blanks, 3);
  assert.equal(r.data.metrics.ca, 0);
});

test('summaries: label headers, one value per unit (repeats of one id are averaged), blanks are missing, two groups are compared', () => {
  const table = records.parseTable([
    '受试者,组别,满意度,等待时间（分钟）,备注',
    'P1,对照,3,30,迟到', 'P1,对照,4,,', 'P2,对照,3.5,28,', 'P3,干预,4.5,15,', 'P4,干预,5,12,', 'P5,干预,NA,14,',
  ].join('\n'));
  const out = records.summarize(table, [T[0], { ...T[1], label: '等待时间' }]);
  assert.deepEqual(out.columns, ['satisfaction', 'wait_min']);
  assert.deepEqual(out.ignored, ['备注']);
  assert.equal(out.units, 5);
  assert.equal(out.blanks, 2);
  assert.equal(out.data.replicates.satisfaction.independentN, 4);   // P1 measured twice counts once (3.5); P5 has no value
  assert.equal(out.data.metrics.satisfaction, (3.5 + 3.5 + 4.5 + 5) / 4);
  assert.deepEqual(Object.keys(out.data.groups), ['对照', '干预']);
  assert.equal(out.data.groups['干预'].wait_min.n, 3);
  const cmp = out.data.groupComparison;
  assert.deepEqual([cmp.reference, cmp.other], ['对照', '干预']);
  assert.ok(cmp.byKey.wait_min.improvement > 0);   // lower waiting time is better
  assert.match(records.groupLines(out.data, T), /干预 对 对照 的等待时间：差值 -/);
});

test('typed numbers: one list per metric becomes a table; the record id is stable for the same batch of the same round', () => {
  const a = records.build({ values: { satisfaction: '4, 4.5 5\n3.5', wait_min: '' }, kind: 'survey', thresholds: T, round: 0, request: 'q', now: 1 });
  assert.equal(a.raw, 'id,satisfaction\n1,4\n2,4.5\n3,5\n4,3.5\n');
  assert.equal(a.data.metrics.satisfaction, 4.25);
  assert.deepEqual(a.record.missing, ['wait_min']);
  assert.match(a.record.id, /^M-[0-9a-f]{8}$/);
  assert.equal(records.build({ values: { satisfaction: '4, 4.5 5\n3.5' }, kind: 'survey', thresholds: T, round: 0, request: 'q' }).record.id, a.record.id);
  assert.notEqual(records.build({ values: { satisfaction: '4, 4.5 5\n3.5' }, kind: 'survey', thresholds: T, round: 1, request: 'q' }).record.id, a.record.id);
  assert.throws(() => records.build({ values: {}, kind: 'survey', thresholds: T }), /至少填一个指标/);
  assert.throws(() => records.build({ values: { satisfaction: '4' }, kind: 'robot', thresholds: T }), /问卷、湿实验/);
  assert.equal(records.unitTrials({ data: a.data }).length, 4);
});

test('roadmap: collection manual drops the commands and the machine; confirm needs neither; a running study keeps its source', () => {
  const rm = research.normalizeRoadmap({ goal: '提升满意度', thresholds: T, train: 'python train.py', eval: 'x', collection: 'manual', instrument: '每位患者填一份问卷',
    optimization: { key: 'satisfaction', direction: 'max', rounds: 3, budgetKey: 'steps', budget: 10 } });
  assert.deepEqual([rm.collection, rm.train, rm.eval, rm.instrument, rm.optimization], ['manual', '', '', '每位患者填一份问卷', undefined]);
  assert.equal(research.normalizeRoadmap({ goal: 'g', thresholds: T, train: 't', eval: 'e', collection: '只有…才写 manual' }).collection, undefined);
  const dir = temp('sa-records-confirm-');
  try {
    const engine = new research.Research({ dir, machineStore: { get: () => null, list: () => [] } });
    const state = engine.create('q', dir, '提升满意度');
    state.roadmap = { goal: 'g', thresholds: T, train: 'python train.py', eval: 'python e.py', notes: '' };
    state.status = 'waiting'; state.ask = { kind: 'roadmap' };
    engine.save(state);
    assert.throws(() => engine.confirm('q', {}), /训练机/);
    engine.confirm('q', { collection: 'manual', instrument: '门诊问卷', seeds: [1, 2], targetSeeds: 3 });
    let s = engine.get('q');
    assert.deepEqual([s.confirmed, s.machine, s.roadmap.train, s.roadmap.targetSeeds, s.roadmap.instrument], [true, null, '', undefined, '门诊问卷']);
    assert.deepEqual(research.nextAction(s).plan.title, '第一批实测');
    engine._begin(s, research.nextAction(s));
    assert.equal(s.rounds[0].step, 'collect');
    s.ask = { kind: 'collect' };
    assert.deepEqual(research.nextAction(s), { kind: 'ask', ask: 'collect' });
    engine.save(s);
    assert.throws(() => engine.confirm('q', { collection: null, train: 't', eval: 'e' }), /换数据来源请新开/);
    const steps = floorSteps({ template: 'research', rooms: [{ id: 'q', text: 't', research: s }] }).steps;
    assert.deepEqual(steps.map(x => [x.name, x.state]), [['等你录入实测', 'wait'], ['写结论', 'todo'], ['挑毛病', 'todo'], ['定下一轮', 'todo']]);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('the whole manual loop: roadmap says manual, each round waits for a batch, the app judges, the paper cites the record id', { skip: !hasGit }, async () => {
  const root = temp('sa-records-loop-');
  try {
    const project = path.join(root, 'clinic'); fs.mkdirSync(project);
    fs.writeFileSync(path.join(project, 'README.md'), '门诊满意度课题\n');
    const prompts = [];
    const runAI = async (provider, prompt, { activity }) => {
      prompts.push({ step: activity.step, prompt });
      const m = (marks, v) => marks[0] + '\n' + JSON.stringify(v) + '\n' + marks[1];
      if (prompt.includes(research.MARKS.roadmap[0])) {
        assert.match(prompt, /问卷、湿实验、人工测量/);
        return m(research.MARKS.roadmap, { goal: '预约提醒让门诊更满意', thresholds: T, train: '', eval: '', collection: 'manual', instrument: '每位患者就诊后填一份问卷', notes: '线下问卷' });
      }
      if (prompt.includes(research.MARKS.analyze[0])) {
        assert.match(prompt, /实测记录 M-[0-9a-f]{8}（问卷/);
        return m(research.MARKS.analyze, { conclusion: '干预组更满意', options: [{ title: '扩大样本', what: '再采 30 位' }], recommended: 0 });
      }
      if (prompt.includes(research.MARKS.critique[0])) return m(research.MARKS.critique, { verdict: 'ok', problems: [] });
      throw new Error('unexpected prompt ' + activity.step);
    };
    const finished = [];
    const engine = new research.Research({ dir: path.join(root, 'research'), runAI, who: () => ({ maker: 'claude', checker: 'codex' }),
      workspaceFor: id => Workspace.for(path.join(root, 'work'), id), discard: d => Workspace.discard(d),
      machineStore: { get: () => null, list: () => [] }, machines: { release() {} }, finished: async (req, h) => finished.push(h) });
    engine.create('q1', project, '预约提醒能不能让门诊满意度提高');
    await engine.start('q1');
    assert.equal(engine.view('q1').roadmap.collection, 'manual');
    engine.confirm('q1', {});
    await engine.start('q1');
    let v = engine.view('q1');
    assert.equal(v.ask.kind, 'collect');
    assert.match(v.ask.words, /第 0 轮「第一批实测」等你录入实测数据：每位患者/);
    assert.throws(() => engine.record('q1', { text: '编号,身高\n1,170', kind: 'survey' }), /找不到要判断的指标列/);
    assert.equal(engine.get('q1').rounds[0].step, 'collect');   // a refused batch changes nothing
    engine.record('q1', { kind: 'survey', note: '第一周', file: 'C:\\data\\week1.csv',
      text: '编号,满意度,等待时间\nP1,3,30\nP2,3.5,26\nP3,3,28\n' });
    await engine.start('q1');
    v = engine.view('q1');
    // Not met: the recommended next batch starts by itself (nothing runs until the person enters it), and says what to collect.
    assert.equal(v.ask.kind, 'collect', JSON.stringify(v.ask));
    assert.match(v.ask.words, /第 1 轮「扩大样本」等你录入实测数据：再采 30 位/);
    const r0 = v.rounds[0];
    assert.equal(r0.record.file, 'week1.csv');
    assert.equal(r0.record.units, 3);
    assert.equal(fs.readFileSync(path.join(root, 'research', r0.record.path), 'utf8'), '编号,满意度,等待时间\nP1,3,30\nP2,3.5,26\nP3,3,28\n');
    assert.deepEqual(r0.verdict.map(t => t.pass), [false, false]);
    assert.equal(r0.statisticsByMetric.satisfaction.uniqueSeeds, 3);   // the critique counts the three patients
    engine.record('q1', { kind: 'survey', text: '编号,满意度,等待时间\nP4,4.5,12\nP5,4.2,15\nP6,4.8,10\n' }, { waitForOwner: true });
    const beforeRestart = prompts.length;
    await engine.restore(project, 'q1', { projectAvailable: true, jointRunning: false });
    assert.equal(prompts.length, beforeRestart);
    assert.equal(engine.get('q1').status, 'stopped');
    assert.equal(engine.get('q1').rounds.at(-1).step, 'analyze');
    await engine.start('q1');
    v = engine.view('q1');
    assert.equal(v.status, 'done', JSON.stringify(v.ask));
    assert.equal(finished[0].best.n, 1);
    assert.ok(v.rounds[1].baselineComparison.satisfaction.significant);   // three patients against three, Welch
    assert.ok(fs.existsSync(engine.reproFile('q1')));
    assert.ok(!prompts.some(p => ['change', 'review'].includes(p.step)));
    // The writing floor: every number of a manual round is a measurement fact that carries its record id.
    const floors = { room: () => [{ template: 'research', floor: 'f1', name: '研究层' }], floor: () => ({ requests: ['q1'] }) };
    const data = paper.evidence(floors, project, 'w1', engine);
    const manual = Object.entries(data.factInfo).filter(([, i]) => i.origin === 'manual');
    assert.ok(manual.length >= 4);
    const id = v.rounds[1].record.id;
    const [fid] = manual.find(([, i]) => i.round === 1 && i.key === 'satisfaction' && !i.scope);
    assert.match(data.facts[fid], new RegExp('第 1 轮的满意度为 4\\.5\\d*分（实测记录 ' + id + '，问卷，3 个独立样本的均值）'));
    assert.equal(data.factInfo[fid].record, id);
    assert.ok(Object.values(data.facts).some(f => f.includes('3 个独立样本的满意度均值为') && f.includes(id)));
    assert.deepEqual(data.experiments[0].rounds[1].independentValues.satisfaction, [4.5, 4.2, 4.8]);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

test('06 paper uses each metric’s valid units, including a single observation and technical repeats', () => {
  const { data, record } = records.build({ thresholds: T,
    text: '编号,满意度,等待时间\nP1,5,10\nP1,3,NA\nP2,4,NA\nP3,NA,NA' });
  const floors = { room: () => [{ name: '研究层', floor: 'lab', template: 'research' }], floor: () => ({ requests: ['r'] }) };
  const state = { status: 'done', roadmap: { thresholds: T }, rounds: [{ n: 0, data, record, step: 'decided', verdict: research.judge(T, data.metrics) }] };
  const facts = Object.values(paper.evidence(floors, 'test', 'paper', { get: () => state }).facts).join('\n');
  assert.match(facts, /满意度为 4分.*2 个独立样本的均值，共 3 个样本，缺测 1 个/);
  assert.match(facts, /等待时间为 10分钟.*1 个独立样本的均值，共 3 个样本，缺测 2 个/);
  assert.doesNotMatch(facts, /3 个独立样本的均值/);
});

test('07 overlap between groups keeps descriptive statistics but withholds independent inference', () => {
  const { data } = records.build({ thresholds: T,
    text: '编号,组别,满意度\nP1,A,1\nP2,A,3\nP1,B,5\nP3,B,3' });
  assert.equal(data.groupComparison, undefined);
  assert.equal(data.groups.A.satisfaction.mean, 2);
  assert.equal(data.groups.B.satisfaction.mean, 4);
  assert.match(records.groupLines(data, T), /配对测量/);
  assert.doesNotMatch(records.groupLines(data, T), /Welch|Cohen/);
});

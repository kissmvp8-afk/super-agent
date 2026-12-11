'use strict';
// The gates nobody should have to remember (docs/modules/research/agent.md): the roadmap arrives with its ethics flags judged,
// another AI reviews it before the card, a usable effect size becomes a power estimate, and confirming freezes the
// preregistration. The survey lead drafts the framing stress test with its verdict.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { execFileSync } = require('node:child_process');
const research = require('../src/research');
const compliance = require('../src/research-compliance');
const framing = require('../src/research-framing');
const fp = require('../src/field-papers');
const { Workspace } = require('../src/workspace');
const { venues } = require('../src/data/review-rubrics.json');

const hasGit = (() => {
  try {
    execFileSync('git', ['--version']);
    return true;
  } catch {
    return false;
  }
})();
const tag = (marks, v) => marks[0] + '\n' + JSON.stringify(v) + '\n' + marks[1];
const formal = { committee: 'Sample Board', approvalNumber: 'SYN-01', protocolVersion: 'V1', isFormalApproval: true };
const noFlags = { involvesHuman: false, involvesAnimal: false, involvesSensitivePersonalData: false, involvesHighRiskAlgorithm: false };

test('ethics screening: the AI answer and the goal words each set a flag; a missing answer falls back to the words', () => {
  const human = compliance.screenEthics({ goal: '招募 40 名大学生做问卷，比较两种提示的效果', ai: { ...noFlags, why: '只看了代码' } });
  assert.equal(human.flags.involvesHuman, true);
  assert.equal(human.by, 'ai+rules');
  assert.match(human.why, /招募/);
  // 2026-12-11, a real run: secondary use of a public clinical table set nothing, so nothing was on record
  const clinical = compliance.screenEthics({ goal: '用 UCI 心脏病公开数据检验哪些临床指标最有预测价值' });
  assert.equal(clinical.flags.involvesSensitivePersonalData, true);
  assert.match(clinical.why, /临床指标/);
  const mice = compliance.screenEthics({ goal: '给小鼠喂高脂饲料看体重' });
  assert.deepEqual([mice.flags.involvesAnimal, mice.by], [true, 'rules']);
  const ai = compliance.screenEthics({ goal: '比较两种推荐算法', ai: { ...noFlags, involvesSensitivePersonalData: true, why: '用到用户浏览记录' } });
  assert.deepEqual([ai.flags.involvesSensitivePersonalData, ai.by, ai.why], [true, 'ai', '用到用户浏览记录']);
  const plain = compliance.screenEthics({ goal: 'YOLO 在 COCO 上提速', ai: { ...noFlags, why: '公开数据集' } });
  assert.ok(Object.values(plain.flags).every((v) => v === false));
  // Words that only look similar in ML text do not trigger the rules.
  assert.equal(compliance.screenEthics({ goal: 'subject-driven image generation with a mouse cursor dataset' }).by, 'none');
  // A malformed AI answer is ignored rather than trusted.
  assert.equal(compliance.screenEthics({ goal: '纯仿真', ai: { involvesHuman: 'no' } }).by, 'none');
});

test('power suggestion: a usable effect size is estimated, not-applicable is recorded, junk is dropped', () => {
  const done = compliance.suggestedPower({ kind: 'two-sample-mean', effectSize: 0.5, source: 'Smith 2020' });
  assert.equal(done.status, 'completed');
  assert.equal(done.result.perGroup, 63);
  assert.equal(done.basis, 'Smith 2020');
  assert.match(compliance.suggestedPower({ applicable: false, why: '样本量由数据集决定' }).reason, /不适用/);
  assert.equal(compliance.suggestedPower({ kind: 'two-sample-mean' }), null);
  assert.equal(compliance.suggestedPower({ applicable: false }), null);
});

function lab(t, { roadmap, reviewer = 'codex' }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-auto-gates-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const project = path.join(root, 'study');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'run.py'), 'print(1)\n');
  const calls = [];
  const store = { list: () => [{ id: 'local', kind: 'local' }], get: (id) => (id === 'local' ? { id, kind: 'local' } : null) };
  const r = new research.Research({
    dir: path.join(root, 'research'),
    machineStore: store,
    who: () => ({ maker: 'claude', checker: reviewer }),
    workspaceFor: (id) => Workspace.for(path.join(root, 'work'), id),
    discard: (d) => Workspace.discard(d),
    runAI: async (id, prompt, opts) => {
      calls.push({ id, step: opts.activity?.step, prompt });
      if (prompt.includes(research.MARKS.roadmap[0])) return tag(research.MARKS.roadmap, roadmap);
      if (/立项前模拟二号审稿人/.test(prompt)) {
        const v = venues.find((x) => prompt.includes('"venueId":"' + x.id + '"'));
        return JSON.stringify({
          venueId: v.id,
          overallScore: v.overallScale.values[0],
          dimensions: v.dimensions.map((d) => ({ id: d.id, score: d.scale === 'qualitative' ? '待补' : 1, note: '请补对照' })),
          fatalRisks: v.fatalRejectReasons.slice(0, 3).map((reason) => ({
            severity: 'high', title: '缺少对照组说明', why: '路线图没写', mitigation: '补上', rubricReason: reason,
          })),
          limitationsCheck: '已核对',
          notViolatingOfficialExclusions: true,
        });
      }
      throw Error('unexpected prompt');
    },
  });
  return { r, calls, project };
}
const base = { goal: '比较两种提示', thresholds: [{ key: 'score', op: '>=', target: 1 }], train: 'python3 run.py', eval: 'python3 run.py', notes: '' };

test('a human study: flags prefilled, mock review before the card, approval number required, prereg frozen on confirm', { skip: !hasGit }, async (t) => {
  const { r, calls, project } = lab(t, {
    roadmap: {
      ...base,
      ethics: { ...noFlags, involvesHuman: true, why: '要招募受试者完成任务' },
      power: { kind: 'two-sample-mean', effectSize: 0.5, dropoutRate: 0.1, source: '前人研究 d=0.5' },
      venue: 'scientific-reports',
    },
  });
  r.create('q', project, '招募 60 名学生比较两种提示的学习效果');
  await r.start('q');
  const v = r.view('q');
  assert.equal(v.ask.kind, 'roadmap');
  assert.equal(v.roadmap.compliance.involvesHuman, true);
  assert.equal(v.roadmap.ethicsScreen.by, 'ai+rules');
  assert.match(v.roadmap.ethicsScreen.why, /受试者/);
  assert.equal(v.methodology.compliance.blocking, true);
  // the reviewer is another AI, on the track the roadmap named, and its risks reach the card
  assert.deepEqual(calls.filter((c) => c.step === 'mock-review').map((c) => c.id), ['codex']);
  assert.equal(v.methodology.audit.mockReview.status, 'completed');
  assert.equal(v.methodology.audit.mockReview.auto, true);
  assert.equal(v.methodology.mockReview.venueId, 'scientific-reports');
  assert.match(v.ask.words, /AI 判断涉及人体受试者/);
  assert.match(v.ask.words, /正式批件号/);
  assert.match(v.ask.words, /缺少对照组说明/);
  assert.equal(v.methodology.audit.power.status, 'completed');
  assert.equal(v.methodology.audit.power.source, 'ai');
  assert.equal(v.methodology.audit.power.result.totalWithDropout, 140);
  // a second start does not review the same roadmap again
  await r.start('q');
  assert.equal(calls.filter((c) => c.step === 'mock-review').length, 1);
  // no approval: blocked; clearing the AI's flag without a reason: blocked; with the number: goes
  assert.throws(() => r.confirm('q', { machine: 'local' }), /正式批件/);
  assert.throws(() => r.confirm('q', { machine: 'local', compliance: { involvesHuman: false } }), /写明理由/);
  r.confirm('q', { machine: 'local', compliance: { ethics: formal } });
  const s = r.get('q');
  assert.equal(s.confirmed, true);
  assert.equal(s.preregistration.timing, 'before-recorded-outcomes');
  assert.equal(s.preregistration.compliance.ethics.approvalNumber, 'SYN-01');
  assert.deepEqual([s.designAudit.preregistration.status, s.designAudit.preregistration.auto], ['prepared', true]);
});

test('clearing an AI flag with a reason is allowed and stays on record', { skip: !hasGit }, async (t) => {
  const { r, project } = lab(t, { roadmap: { ...base, ethics: { ...noFlags, why: '只用公开数据' } } });
  r.create('q', project, '用公开问卷数据集训练情感分类器');
  await r.start('q');
  assert.equal(r.view('q').roadmap.compliance.involvesHuman, true); // the goal's own words
  r.confirm('q', { machine: 'local', compliance: { involvesHuman: false }, ethicsOverride: '只用已发表的去标识公开数据集，不招募任何人' });
  const s = r.get('q');
  assert.equal(s.confirmed, true);
  assert.deepEqual(s.roadmap.ethicsScreen.override.flags, ['involvesHuman']);
  assert.match(s.roadmap.ethicsScreen.override.reason, /去标识/);
});

test('a computational study goes straight to the card; no second AI is recorded, not blocking', { skip: !hasGit }, async (t) => {
  const { r, calls, project } = lab(t, {
    reviewer: null,
    roadmap: { ...base, ethics: { ...noFlags, why: '纯仿真' }, power: { applicable: false, why: '样本量由仿真次数决定' } },
  });
  r.create('q', project, '在仿真里缩短机器人刹车距离');
  await r.start('q');
  const v = r.view('q');
  assert.equal(v.ask.kind, 'roadmap');
  assert.equal(v.methodology.compliance.blocking, false);
  assert.equal(v.methodology.audit.mockReview.status, 'unavailable');
  assert.equal(v.methodology.audit.power.status, 'skipped');
  assert.equal(calls.filter((c) => c.step === 'mock-review').length, 0);
  assert.doesNotMatch(v.ask.words, /伦理|批件/);
  r.confirm('q', { machine: 'local' });
  assert.equal(r.get('q').confirmed, true);
});

test('the survey verdict carries a framing draft; cross-checks only count for queries actually run', () => {
  const draft = {
    framework: 'engineering',
    fields: { goal: '提速', baseline: 'YOLOv8', metric: 'FPS', constraints: '边缘设备' },
    finer: { feasible: '可行', interesting: '有', novel: '量化+剪枝组合', ethical: '无人体数据', relevant: '工业检测' },
    gap: { type: 'methodological', rationale: '缺少边缘端系统比较' },
    crossChecks: [
      { query: 'YOLO pruning edge', finding: '3 篇只测 GPU', source: '[1]' },
      { query: 'invented query', finding: '编造', source: '' },
    ],
  };
  const out = fp.parseVerdict(
    '<<<FIELD_JSON\n' + JSON.stringify({ landscape: '现状', done: [], gaps: [], verdict: 'worth', reason: '有空白', framing: draft }) + '\nFIELD_JSON>>>',
    { queries: ['yolo pruning edge'] }
  );
  assert.equal(out.framing.status, 'completed');
  assert.deepEqual(out.framing.crossChecks.map((c) => c.query), ['YOLO pruning edge']);
  assert.equal(framing.fromAI({ ...draft, crossChecks: [] }, []).status, 'draft');
  assert.equal(framing.fromAI({ framework: 'nope' }), null);
  assert.match(fp.verdictPrompt('g', [], ''), /选题压测/);
});

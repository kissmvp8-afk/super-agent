'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { FloorStore } = require('../src/floors');
const { topicPlan, topicManager } = require('../src/research-topic');
const paper = require('../src/paper');
const { resolveSources } = require('../src/paper-sources');

test('published fact IDs keep their order and provenance when two rounds report the same value', () => {
  const threshold = { key: 'brake', label: '距离', unit: 'm', op: '<=', target: 0.5 };
  const round = (n, extra) => ({ n, step: 'decided', verdict: [], data: { metrics: { brake: 0.45 } }, ...extra });
  const ledgers = { room: () => [{ floor: 'lab', name: '实验', template: 'research' }], floor: () => ({ requests: ['r'] }) };
  const data = paper.evidence(ledgers, '/project', 'writing', { get: () => ({
    status: 'done', goal: '刹车', roadmap: { thresholds: [threshold] }, rounds: [
      round(0, { imported: true, checkpoint: 'pretrained', sources: ['日志甲'] }),
      round(1, { sharedResult: true }),
      round(2, { checkpoint: 'new', trace: { attempts: ['run-2'] } }),
    ],
  }) });
  assert.deepEqual(Object.keys(data.facts), ['F1', 'F2', 'F3']);
  assert.deepEqual(Object.keys(data.factInfo), Object.keys(data.facts));
  assert.deepEqual([data.factInfo.F1.origin, data.factInfo.F1.checkpoint, data.factInfo.F1.sources], ['takeover', 'pretrained', ['日志甲']]);
  assert.deepEqual([data.factInfo.F2.round, data.factInfo.F2.checkpoint, data.factInfo.F2.attempt], [2, 'new', 'run-2']);
  assert.equal(data.factInfo.F3.type, 'threshold');
  assert.deepEqual([data.facts.F1, data.facts.F2], ['实验（接手前）第 0 轮的距离为 0.45m', '实验第 2 轮的距离为 0.45m']);
  // One experiment: the paper's own sentences leave its room name out (paper-reading-text.test.js).
  assert.equal(paper.readable('{{F1}}，{{F2}}；{{F3}}', data),
    '接手前第 0 轮的距离为 0.45m，第 2 轮的距离为 0.45m；距离的验收门槛为 <= 0.5m');
});

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-topic-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
test('concurrent delivery starts each direction once and resumes only the unfinished room after a failed startup', async t => {
  const folder = temp(t);
  const floors = new FloorStore(path.join(folder, 'floors.json'));
  const [id] = floors.add(folder, [{ template: 'research' }]);
  const floor = floors.floor(folder, id);
  Object.assign(floor, { state: 'active', seed: 'a', requests: ['a', 'b'],
    roomMeta: { a: { goal: '温度' }, b: { goal: 'Actor' } } });
  floors.save();
  const wait = Promise.withResolvers(), starts = [];
  let fail = true;
  const topic = topicManager({ floors, notify() {}, startFloor: async (_, level, room) => {
    starts.push(room.id);
    if (room.id === 'a') await wait.promise;
    else if (fail) throw Error('测试中断');
  } });
  const first = topic.advance(folder), second = topic.advance(folder);
  const deliveries = Promise.allSettled([first, second]);
  await new Promise(resolve => setImmediate(resolve));
  wait.resolve();
  const outcomes = await deliveries;
  assert.deepEqual(starts, ['a', 'b']);
  assert.ok(outcomes.every(r => r.status === 'rejected'));
  assert.deepEqual(floors.floor(folder, id).startedRooms, ['a']);
  fail = false;
  await topic.advance(folder);
  assert.deepEqual(starts, ['a', 'b', 'b']);
  assert.equal(floor.dispatched, true);
});

test('one confirmation is replayable after a backend interruption; an inserted floor controls the next handoff', async (t) => {
  const folder = temp(t),
    file = path.join(folder, 'floors.json'),
    calls = [],
    starts = [];
  let interrupted = true;
  const backend = () => ({
    request: async (method, input) => {
      if (method === 'request.list') return calls.length ? [{ id: 'first' }] : [];
      calls.push(input);
      if (interrupted) {
        interrupted = false;
        throw new Error('interrupted');
      }
      return ['first', 'second', 'third'].map((id) => ({ id }));
    },
  });
  function reopen() {
    const floors = new FloorStore(file);
    const topics = topicManager({
      floors,
      backend,
      startFloor: (_f, fl, item) => starts.push([fl.template, item.id]),
      notify: () => {},
    });
    return { floors, topics };
  }
  let { floors, topics } = reopen();
  const plan = topicPlan('缩短 tita 的刹车距离，并写成论文');
  await assert.rejects(topics.confirm(folder, plan, paper.options()), /interrupted/);
  ({ floors, topics } = reopen());
  await Promise.all([topics.resume(folder), topics.resume(folder)]);
  assert.equal(calls[0].message_id, calls[1].message_id);
  assert.equal(calls.length, 2);
  assert.deepEqual(starts, [['survey', 'first']]);
  const [survey, research, writing] = floors.list(folder);
  assert.deepEqual(
    [survey, research, writing].map((f) => f.requests.length),
    [1, 1, 1],
  );
  const [inserted] = floors.add(folder, [{ template: 'build', goal: '整理评估脚本' }], { before: writing.id });
  floors.finish(folder, survey.id, { chosen: '方向甲' }, '推荐方向甲');
  await topics.advance(folder);
  assert.match(floors.stairs(folder, research.id), /方向甲/);
  floors.finish(folder, research.id, {}, '实测数据');
  await topics.advance(folder);
  assert.equal(floors.floor(folder, inserted).state, 'active');
  assert.equal(starts.length, 2);
  floors.remove(folder, writing.id);
  assert.ok(!floors.list(folder, ['third']).some((f) => f.requests.includes('third')));
  await assert.rejects(topics.confirm(folder, topicPlan('另一个研究课题'), paper.options()), /空项目/);
});

test('real source text is required for every citation; only reviewed measured rounds provide paper facts', async (t) => {
  const folder = temp(t);
  fs.writeFileSync(path.join(folder, '制动周报.md'), '控制初速度以后再测量制动距离。');
  const data = paper.evidence(
    {
      room: () => [
        { floor: 's', template: 'survey', package: { sources: ['制动周报', '未找到的出处'] } },
        { floor: 'r', template: 'research', name: '实测' },
      ],
      floor: () => ({ requests: ['lab'] }),
    },
    folder,
    'p',
    {
      get: () => ({
        status: 'done',
        goal: '制动实验',
        roadmap: { thresholds: [{ key: 'distance', label: '距离', op: '<=', target: 0.5, unit: '米' }] },
        rounds: [
          {
            step: 'decided',
            n: 0,
            verdict: [{}],
            data: {
              metrics: { distance: 0.45 },
              curves: {
                reward: [
                  [0, 12],
                  [10, 23],
                ],
              },
            },
          },
          { step: 'stuck', n: 1, expertProblems: ['未复核'], verdict: [{}], data: { metrics: { distance: 99 } } },
        ],
      }),
    },
  );
  data.texts = await resolveSources(data, [folder], null);
  assert.deepEqual(Object.keys(data.texts), ['S1']);
  assert.equal(data.experiments[0].rounds.length, 1);
  assert.match(paper.readable('{{F1}}', data), /0\.45米/);
  for (const text of ['距离为 0.90 米', '距离为零点九厘米', '距离为９９米', '详见 {{F9}}', '见 [[S3]]', '见[额外论文]']) {
    assert.throws(() => paper.checkBody(text + '。[[S1]]', data));
  }
  const body = '按同样的条件评估，{{F1}}。[[S1]]';
  assert.equal(paper.checkBody(body, data), body);
  const review = {
    pass: true,
    note: '核查原文',
    sourceChecks: [{ id: 'S1', supported: true, evidence: '控制初速度以后再测量制动距离' }],
  };
  assert.equal(paper.checkReview(review, body, data), '');
  assert.ok(
    paper.checkReview(
      { ...review, sourceChecks: [{ id: 'S1', supported: true, evidence: '杜撰的原文证据从未出现在记录中' }] },
      body,
      data,
    ),
  );
  assert.ok(paper.checkReview(review, body + '[[S2]]', data));
  assert.ok(paper.checkReview(review, body + '这一处也要复核。[[S1]]', data));
  const state = {
    request: 'paper',
    folder,
    goal: 'tita 制动',
    paper: {
      format: 'article', includeManifest: true,
      evidence: data,
      sections: [{ title: '实验', body, author: 'one', reviewer: 'two', review: review.note, sourceChecks: review.sourceChecks }],
    },
  };
  const root = path.join(folder, 'private');
  const missing = async () => {
    throw Object.assign(new Error(), { code: 'ENOENT' });
  };
  await require('./paper-export-fixture').approve(state);
  const first = await paper.build(root, state, missing);
  assert.equal(first.pdf, false);
  assert.match(first.reason, /MacTeX/);
  state.paper.bundle = first;
  const vault = path.join(folder, 'vault');
  fs.mkdirSync(vault);
  paper.sync(root, vault, state);
  const revisionDir = path.join(vault, 'Super Agent', path.basename(folder), '论文', 'paper', first.revision);
  const manifest = path.join(revisionDir, 'evidence-manifest.json');
  assert.ok(!JSON.parse(fs.readFileSync(manifest)).files.some(row => row.file === 'main.pdf'));
  const compiled = await paper.build(
    root,
    state,
    async (file, args, opts) => {
      assert.equal(file, 'xelatex');
      assert.ok(args.includes('-no-shell-escape'));
      fs.writeFileSync(path.join(opts.cwd, 'main.pdf'), '%PDF-fake');
    },
    true,
  );
  assert.ok(compiled.pdf);
  assert.equal(compiled.revision, first.revision);
  state.paper.bundle = compiled;
  paper.sync(root, vault, state);
  const pdfRow = JSON.parse(fs.readFileSync(manifest)).files.find(row => row.file === 'main.pdf');
  assert.equal(pdfRow.sha256, require('node:crypto').createHash('sha256').update('%PDF-fake').digest('hex'));
  fs.appendFileSync(manifest, '用户自己的备注');
  paper.sync(root, vault, state);
  assert.ok(fs.readFileSync(manifest, 'utf8').endsWith('用户自己的备注'));
  const section = path.join(
    vault,
    'Super Agent',
    path.basename(folder),
    '论文',
    'paper',
    compiled.revision,
    'chapters',
    '01.tex',
  );
  const result = fs.readFileSync(section, 'utf8');
  assert.doesNotMatch(paper.filesFor(state).get('references.bib'), /未找到的出处/);
  assert.match(result, /0\.45/);
  assert.doesNotMatch(result, /99/);
  assert.match(result, /includegraphics/);
  assert.match(result, /\\cite\{S1\}/);
  state.paper.format = 'markdown';
  state.paper.includeManifest = false;
  assert.deepEqual(
    [...paper.filesFor(state).keys()].filter((f) => !/\.(md|svg)$/.test(f)),
    [],
  );
});

test('supplying an original to a blocked chapter makes it citable and sends the revised chapter back through independent review',async t=>{
  const folder=fs.mkdtempSync(path.join(os.tmpdir(),'paper-supply-'));
  t.after(()=>fs.rmSync(folder,{recursive:true,force:true}));
  const material='资料室/低附着.md', sentence='在低附着条件下对两种制动方法进行了对照';
  fs.mkdirSync(path.join(folder,'资料室'));fs.writeFileSync(path.join(folder,material),sentence+'。');
  const { Documents }=require('../src/documents');
  const work=require('../src/paper-work');
  const engine=new Documents({dir:path.join(folder,'state'),changed(){},
    paperEvidence:()=>({sources:['已有来源'],facts:{},texts:{S1:'原先已核对的资料提供了一个基线'}}),
    paperSources:(_folder,evidence)=>resolveSources(evidence,[folder],null)});
  const state={folder,request:'test-paper',template:'writing',goal:'写论文',status:'waiting',error:'这一句缺少原文',
    paper:{index:0,sections:[{title:'方法',body:'未经核对的原稿',proof:{decision:'REVIEW'},reviewer:'审核方',signoff:{}}]}};
  engine.save(state);
  // Inspect the handoff immediately before the resumed writer receives its turn.
  let resumed=0;engine.resume=()=>{resumed++;};
  engine.supply(folder,state.request,{files:[material],note:'按原文修订这句'});
  const next=engine.get(state.request), chapter=next.paper.sections[0];
  assert.equal(resumed,1);assert.equal(chapter.body,null);assert.equal(chapter.previousBody,'未经核对的原稿');
  assert.equal(chapter.reviewer,undefined);assert.equal(chapter.signoff,undefined);
  const data=await work.evidenceFor(engine,next);
  assert.deepEqual(data.sources,['已有来源','[['+material+']]']);
  assert.equal(data.texts.S2,sentence+'。');
  assert.equal(paper.checkReview({pass:true,note:'核对通过',sourceChecks:[{id:'S2',supported:true,evidence:sentence}]},sentence+'。[[S2]]',data),'');
  next.paper.evidence=data;next.userNotes=[];
  engine.paperEvidence=()=>({sources:['已有来源','第二份调研资料'],facts:{},texts:{S2:'稍后交付的新来源'}});
  const updated=await work.evidenceFor(engine,next);
  assert.equal(updated.sources[1],data.sources[1]);assert.equal(updated.texts.S2,data.texts.S2);
  assert.equal(updated.texts.S3,'稍后交付的新来源');
});

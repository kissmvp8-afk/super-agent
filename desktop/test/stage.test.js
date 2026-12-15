'use strict';
// 项目主区（renderer/stage.js）：按项目类型选哪种视图、研究轮次怎么变成曲线上的点、模块落在哪一站、稿件的章节和页边批注。
const test = require('node:test');
const assert = require('node:assert/strict');
const Stage = require('../src/renderer/stage.js');

const floor = (id, template, requests, extra = {}) => ({ id, name: id, template, level: 1, state: 'active', requests, ...extra });

test('a project with a research floor opens on its curves; writing and build follow; a fresh project has no main area', () => {
  const floors = [floor('s', 'survey', ['a']), floor('r', 'research', ['b'], { research: { b: { status: 'idle' } } }), floor('w', 'writing', ['c'])];
  const items = [{ id: 'd', work: { total: 3, done: 1 } }];
  const views = Stage.available(floors, items);
  assert.deepEqual(views.map(v => v.id), ['lab', 'paper', 'build']);
  assert.deepEqual(views[0].requests, ['b']);
  assert.equal(Stage.pick(views, null), 'lab');
  assert.equal(Stage.pick(views, 'build'), 'build', 'what the person picked last time wins');
  assert.equal(Stage.pick(views, 'off'), 'off');
  assert.equal(Stage.pick(views, 'gone'), 'lab');
  assert.deepEqual(Stage.available([floor('f-default', 'build', ['x'])], [{ id: 'x', text: 'hi' }]), [], 'nothing started yet: plain chat');
  assert.deepEqual(Stage.available([floor('w', 'writing', ['c'], { state: 'shell' })], []), [], 'a writing floor still waiting for the floors below');
  const shown = Stage.available([], [{ id: 'old', work: { total: 2, applied: true, finished_at: 5 } }, { id: 'new', work: { total: 2, applied: true, finished_at: 9 } }]);
  assert.deepEqual(shown[0].requests, ['new'], 'all delivered: the latest one');
});

test('a research request becomes a line: finished rounds are points on the first threshold, the running round is its live tip', () => {
  const view = {
    request: 'b', goal: '刹车距离', status: 'running', running: true, best: 2, stepWords: { run: '跑训练' },
    roadmap: { thresholds: [{ key: 'dist', label: '刹车距离', op: '<=', target: 0.5, unit: 'm' }], hypothesis: { claim: '先压初速度' } },
    rounds: [
      { n: 1, title: '基线', startedAt: 10, verdict: [{ key: 'dist', value: 0.82, pass: false }] },
      { n: 2, title: '前馈', startedAt: 20, verdict: [{ key: 'dist', value: '0.61', pass: false }] },
      { n: 9, title: '消融', startedAt: 25, ablationId: 'x', verdict: [{ key: 'dist', value: 0.4, pass: true }] },
      { n: 3, title: '限幅', startedAt: 30, step: 'run' },
    ],
  };
  const line = Stage.labLine(view, '速度前馈');
  assert.deepEqual(line.points.map(p => [p.n, p.value]), [[1, 0.82], [2, 0.61]]);
  assert.equal(line.best.n, 2);
  assert.equal(line.live.n, 3);
  assert.equal(line.live.word, '跑训练');
  assert.ok(line.live.progress > 0 && line.live.progress < 1);
  assert.equal(line.claim, '先压初速度');
  assert.equal(line.ask, null);
});

test('a waiting choice hangs its options at the line tip, with the recommended one', () => {
  const view = {
    request: 'b', ask: { kind: 'choose', words: '下一轮怎么走' },
    roadmap: { thresholds: [{ key: 'acc', op: '>=', target: 0.9 }] },
    rounds: [{ n: 1, step: 'decided', verdict: [{ key: 'acc', value: 0.8 }], conclusion: { options: [{ title: '补对照', what: 'a' }, { title: '收尾', what: 'b', stop: true }], recommended: 1 } }],
  };
  const line = Stage.labLine(view, 'x');
  assert.equal(line.ask.kind, 'choose');
  assert.deepEqual(line.ask.options.map(o => [o.title, o.stop]), [['补对照', false], ['收尾', true]]);
  assert.equal(line.ask.recommended, 1);
});

test('the y range keeps the target inside; lines share one chart only when they measure the same thing', () => {
  const a = { metric: { key: 'd', unit: 'm', target: 0.5 }, points: [{ value: 0.8 }, { value: 0.6 }] };
  const [lo, hi] = Stage.domain([a]);
  assert.ok(lo < 0.5 && hi > 0.8);
  assert.ok(Stage.ticks(lo, hi).length >= 3);
  assert.equal(Stage.sameMetric([a, { metric: { key: 'd', unit: 'm' }, points: [] }]), true);
  assert.equal(Stage.sameMetric([a, { metric: { key: 'acc' }, points: [] }]), false);
});

test('modules sit at the stop their state puts them on', () => {
  const state = { modules: [
    { index: 0, name: '登录', state: 'done' },
    { index: 1, name: '记一笔', state: 'accepting', criteria: [{ text: 't', result: true }] },
    { index: 2, name: '预算', state: 'waiting', working: true },
    { index: 3, name: '分类', state: 'reviewing' },
    { index: 4, name: '报表', state: 'waiting', waiting_for: ['记一笔'] },
    { index: 5, name: '导出', state: 'failed' },
  ] };
  const caps = Stage.capsules([{ request: 'r', label: 'x', state }]);
  assert.deepEqual(caps.map(c => c.stop), ['done', 'gate', 'doing', 'doing', 'queue', 'gate']);
  assert.equal(caps[0].label, '', 'one request: no tag on each capsule');
  assert.equal(Stage.capsuleMeta(caps[1]), '1 项检查过了 · 等你验收');
  assert.equal(Stage.capsuleMeta(caps[4]), '等「记一笔」');
  assert.equal(Stage.capsuleMeta(caps[5]), '需要你看一下');
  const two = Stage.capsules([{ request: 'a', label: 'A', state }, { request: 'b', label: 'B', state }]);
  assert.equal(two[0].label, 'A');
  assert.equal(new Set(two.map(c => c.key)).size, two.length);
});

test('the manuscript opens on the chapter being written, with its notes in the margin', () => {
  const doc = { status: 'running', index: 1, title: '论文', sections: [
    { title: '引言', body: '第一段[[S1]]。', review: '', reviewPass: true, feedback: '', flagged: [] },
    { title: '实验', body: '基线是 0.82 米{{F1}}。', review: '数字要和图 3 一致', reviewPass: false, feedback: '', flagged: [{ text: '基线是 0.82 米{{F1}}', decision: 'REVIEW', reason: '请核对' }] },
    { title: '讨论', body: null, feedback: '用户修改意见：写短一点', flagged: [] },
  ] };
  const m = Stage.paperModel(doc);
  assert.equal(m.focus, 1);
  assert.deepEqual(m.chapters.map(c => c.state), ['done', 'writing', 'revising']);
  assert.equal(m.chapters[0].words, '第一段。'.length, 'source marks do not count as words');
  assert.deepEqual(m.notes.map(n => n.kind), ['check', 'block']);
  assert.equal(m.notes[0].anchor, '基线是 0.82 米');
  assert.equal(m.notes[1].revise, true);
  const picked = Stage.paperModel(doc, 2);
  assert.equal(picked.focus, 2);
  assert.deepEqual(picked.notes.map(n => n.kind), ['mine']);
  const plainDoc = Stage.paperModel({ status: 'done', title: '报告', document: '全文', reviews: [{ note: '好' }] });
  assert.equal(plainDoc.chapters.length, 1);
  assert.equal(plainDoc.paged, false);
});

test('a design-led project prefers its wall, other projects keep their research/writing view, saved choices are validated', () => {
  const design=[{id:'d-abc',versions:[]}];
  assert.equal(Stage.designFirst([],design),true);
  assert.equal(Stage.designFirst([floor('r','research',[])],design),false);
  assert.equal(Stage.available([],[],design)[0].id,'design');
  assert.equal(Stage.available([],[],[],true)[0].id,'design','a named design project gets an empty wall');
  assert.equal(Stage.available([],[],null).length,0);
  assert.equal(Stage.pick(Stage.available([],[],design),'../evil'),'design');
  assert.equal(Stage.pick(Stage.available([],[],design),{}),'design');
});

test('design chat references match exact version numbers and bounded text', () => {
  const {candidates,selection}=require('../src/renderer/design-wall');
  const design={id:'d-x',name:'海报',versions:[{n:1,options:[{key:'A'}]},{n:10,options:[{key:'A'}]}],chosen:{n:1,key:'A'}};
  assert.deepEqual(candidates([design],'海报 v10，标题请再大一点').map(r=>r.n),[10]);
  assert.deepEqual(candidates([design],null),[]);assert.deepEqual(candidates(null,'海报 v1'),[]);
  assert.deepEqual(candidates([design],'x'.repeat(20001)),[]);
  assert.equal(selection(design,1),'A');assert.equal(selection(design,10),null);
});

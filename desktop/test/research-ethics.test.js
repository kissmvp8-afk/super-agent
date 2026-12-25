'use strict';
// 数据从哪来、要不要伦理批件由软件问 (research-ethics.js): the question, the judgement with its reason written for you, your tap, what stays blocked.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const research = require('../src/research');
const ethics = require('../src/research-ethics');
const pending = require('../src/pending-cards');
const { buildingBrief } = require('../src/neighborhood');
const { districtView } = require('../src/attention');

const none = { involvesHuman: false, involvesAnimal: false, involvesSensitivePersonalData: false, involvesHighRiskAlgorithm: false };
const ask = { question: '疲劳检测用哪种驾驶视频？', options: [{ label: '公开的 YawDD', consequence: '能下载，但拍到真人的脸。' }, { label: '我自己拍', consequence: '要先征得同意，多半要批件。' }], recommended: 0, why: '省事，也能和别人比。' };
const roadmap = { goal: '疲劳检测', thresholds: [{ key: 'score', op: '>=', target: 1 }], train: 'python3 run.py', eval: 'python3 run.py', notes: '',
  ethics: { ...none, involvesSensitivePersonalData: true, involvesHighRiskAlgorithm: true, why: '有真人的脸', ask } };
const reply = v => ethics.MARKS[0] + '\n' + JSON.stringify(v) + '\n' + ethics.MARKS[1];
const NO = { needs: 'no', flags: none, why: '只用公开数据做离线评测', reason: '只用公开数据集 YawDD 做离线评测，不招募人，配图前核对授权。', todo: '' };

function lab(t, { judge = () => reply(NO), first = roadmap } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-ethics-')), project = path.join(root, 'p'), calls = [], seen = { roadmaps: 0, prompts: [] };
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'run.py'), 'print(1)\n');
  let now = 1000;
  const r = new research.Research({ dir: path.join(root, 'r'), now: () => ++now, machineStore: { list: () => [{ id: 'local', kind: 'local' }], get: id => (id === 'local' ? { id, kind: 'local' } : null) },
    who: () => ({ maker: 'claude', checker: null }), workspaceFor: () => ({ dir: project, prepare: async () => {} }), discard: async () => {},
    runAI: async (_id, prompt, opts) => {
      calls.push(opts.activity?.step); seen.prompts.push(prompt);
      if (opts.activity?.step === 'ethics') return judge(prompt);
      throw Error('unexpected ' + opts.activity?.step);
    } });
  const draw = raw => { const s = r.get('q'), rm = research.parseRoadmap ? research.parseRoadmap(ethicsTag(raw)) : null; assert.ok(rm); r._prefillGates(s, rm, raw); s.roadmap = { ...rm, by: 'claude' }; s.status = 'waiting'; s.ask = { kind: 'roadmap', words: '' }; r.save(s); };
  const ethicsTag = raw => research.MARKS.roadmap[0] + '\n' + JSON.stringify(raw) + '\n' + research.MARKS.roadmap[1];
  r.create('q', project, '用驾驶视频检测疲劳');
  draw(first);
  return { r, calls, seen, draw, project, view: () => r.view('q').ethics, at: () => r.get('q').roadmap.ethicsScreen.at };
}

test('the study asks in its own words; the answer is judged, the reason is written, one tap settles it and the floor can start', async t => {
  const { r, seen, view, at } = lab(t);
  assert.equal(view().step, 'source');
  assert.equal(view().question, ask.question);
  assert.deepEqual(view().options.map(o => o.pick), [0, 1]);
  assert.throws(() => r.confirm('q', { machine: 'local' }), e => /数据从哪来/.test(e.message) && !/true|。。|（.*（/.test(e.message));
  const { judged } = r.answerEthics('q', { pick: 0, at: at() });
  assert.equal(view().step, 'judging');
  assert.throws(() => r.confirm('q', { machine: 'local' }), /马上就好/);
  await judged;
  assert.match(seen.prompts.at(-1), /公开的 YawDD/);
  const v = view();
  assert.equal(v.step, 'confirm');
  assert.equal(v.options[v.recommended].how, 'none');
  assert.match(v.detail, /不招募人/);
  r.answerEthics('q', { how: 'none', at: at() });
  assert.equal(view(), null);
  r.confirm('q', { machine: 'local', compliance: { licenses: [] } });
  const s = r.get('q');
  assert.equal(s.confirmed, true);
  assert.equal(s.roadmap.compliance.involvesSensitivePersonalData, false);
  assert.equal(s.roadmap.ethicsScreen.override.reason, NO.reason, 'the reason stays on record, nobody typed it');
  assert.ok(s.userNotes.some(n => /数据来源：公开的 YawDD/.test(n.note)));
});

test('an approval is needed: stop is recommended, saying no is still yours, and a number is only ever yours', async t => {
  const { r, view, at } = lab(t, { judge: () => reply({ needs: 'yes', flags: { ...none, involvesHuman: true }, why: '要拍真人开车', reason: '自己招募司机拍摄。', todo: '向学校伦理委员会提交申请' }) });
  await r.answerEthics('q', { pick: 1, at: at() }).judged;
  assert.deepEqual(view().options.map(o => o.how), ['wait', 'have', 'public', 'none']);
  assert.equal(view().recommended, 0);
  r.answerEthics('q', { how: 'wait' });
  assert.equal(view().step, 'waiting');
  assert.throws(() => r.confirm('q', { machine: 'local' }), /批件/);
  assert.throws(() => r.answerEthics('q', { how: 'have', ethics: { committee: '校伦理委员会' } }), /都填上/);
  assert.equal(r.get('q').roadmap.compliance.ethics.approvalNumber, '');
  r.answerEthics('q', { how: 'have', ethics: { committee: '校伦理委员会', approvalNumber: 'X-1', protocolVersion: 'V1' } });
  assert.equal(view(), null);
  r.confirm('q', { machine: 'local' });
  const c = r.get('q').roadmap.compliance;
  assert.deepEqual([c.involvesHuman, c.ethics.approvalNumber], [true, 'X-1']);
});

test('no judgement (AI down, or a useless answer): nothing is claimed, your own words are the reason', async t => {
  for (const judge of [() => { throw Error('down'); }, () => '好的', () => reply({ needs: 'maybe' })]) {
    const { r, view } = lab(t, { judge });
    await r.answerEthics('q', { text: '导师给的录像，脸都打码了' }).judged;
    assert.equal(view().step, 'confirm');
    assert.equal(view().options[view().recommended].how, 'wait');
    assert.match(view().detail, /脸都打码了/);
  }
});

test('public data instead draws the roadmap again; what was settled is not asked twice unless something new comes up', async t => {
  const a = lab(t);
  await a.r.answerEthics('q', { pick: 0 }).judged;
  a.r.answerEthics('q', { how: 'none' });
  a.draw(roadmap);
  assert.equal(a.view(), null);
  a.draw({ ...roadmap, ethics: { ...roadmap.ethics, involvesAnimal: true } });
  assert.equal(a.view().step, 'source');
  const b = lab(t, { judge: () => reply({ needs: 'unsure', why: '不知道有没有同意书' }) });
  await b.r.answerEthics('q', { pick: 1 }).judged;
  assert.deepEqual(b.r.answerEthics('q', { how: 'public' }), { redraw: true });
  assert.equal(b.r.get('q').roadmap, null);
  assert.match(b.r.get('q').userNotes.at(-1).note, /公开/);
});

test('changing your mind asks again; a stale card and a second answer are turned down', async t => {
  const { r, view, at } = lab(t);
  assert.throws(() => r.answerEthics('q', { pick: 0, at: 1 }), /更新过/);
  assert.throws(() => r.answerEthics('q', { how: 'none' }), /已经变了/);
  assert.throws(() => r.answerEthics('q', { pick: 9 }), /选一个/);
  const { judged } = r.answerEthics('q', { pick: 0, at: at() });
  assert.throws(() => r.answerEthics('q', { pick: 1 }), /已经答过/);
  await judged;
  r.answerEthics('q', { how: 'none' });
  r.answerEthics('q', { how: 'reopen' });
  assert.equal(view().step, 'source');
  assert.equal(r.get('q').roadmap.ethicsScreen.override, undefined);
});

test('nothing to ask: a study with no such data goes straight to its roadmap', t => {
  const { r, view } = lab(t, { first: { ...roadmap, ethics: { ...none, why: '纯仿真' } } });
  assert.equal(view(), null);
  r.confirm('q', { machine: 'local' });
  // unclear without any flag is still asked, a broken question falls back to the plain one
  const b = lab(t, { first: { ...roadmap, ethics: { ...none, why: '看不出来源', ask: { question: '' } } } });
  assert.equal(b.view().question, ethics.SOURCE.question);
  assert.throws(() => b.r.confirm('q', { machine: 'local' }), /数据从哪来/);
});

test('on the island: the question comes before the roadmap, every step its own card, and is quiet while the AI looks', async t => {
  const { r, project, at } = lab(t);
  const card = () => {
    const brief = buildingBrief({ floors: [{ id: 'f', level: 1, name: '研究层', template: 'research', state: 'active', requests: ['q'] }], views: [{ id: 'q', text: '疲劳检测' }], goal: '',
      research: id => r.peek(id), document: () => null, running: () => false, ethicsOf: s => r.ethicsView(s) });
    const p = { folder: project, name: 'P', items: [{ id: 'q', text: '疲劳检测' }], brief };
    return pending.homeCards(districtView([p], { roadOf: () => '目标' }).items, [p], { direct: true })[0] || null;
  };
  const first = card();
  assert.equal(first.question, ask.question);
  assert.deepEqual(first.options[1].act, { do: 'ethics', at: at(), pick: 1 });
  const { judged } = r.answerEthics('q', { pick: 0 });
  assert.equal(card(), null);
  await judged;
  const second = card();
  assert.notEqual(second.id, first.id);
  assert.deepEqual(second.options.map(o => o.act.how || o.act.do), ['none', 'open', 'wait']);
  r.answerEthics('q', { how: 'none' });
  assert.equal(card().options[0].act.do, 'road');
});

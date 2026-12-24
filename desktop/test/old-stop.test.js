'use strict';
// 旧的「停下」不再拦住后面的活（2026-12-24 实测）：不存成补充说明，继续以后作废，答「已暂停」不换人重跑；
// 「恢复调研……同意按新角度继续」送到调研那件，新角度成为课题。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const stopWords = require('../src/stop-words');
const { ProjectStore } = require('../src/project-store');
const { Documents } = require('../src/documents');
const { HeldWork } = require('../src/held-work');
const { runWithRelay, requireReport } = require('../src/provider-relay');
const { mendable } = require('../src/mender');
const { formatNotesPrompt } = require('../src/floor-materials');
const coordinator = require('../src/coordinator');
const { make } = require('../src/stop-work');

const temp = t => { const root = fs.mkdtempSync(path.join(os.tmpdir(), 'old-stop-')); t.after(() => fs.rmSync(root, { recursive: true, force: true })); return root; };

test('words: an order to stop is told from a requirement that mentions stopping', () => {
  for (const s of ['停下', '用户要求暂停调研，保留当前进度', '先停一下，等我通知再继续', '暂停调研。先别做了']) assert.equal(stopWords.onlyStop(s), true, s);
  for (const s of ['连续 5 轮不涨就停止训练', '加两个按钮，开始，停止', '先停下，数据改用 2025 年的', '第三章先别写了', '停了吗？', '按钮文案改成：停止', '保留进度', '']) assert.equal(stopWords.onlyStop(s), false, s);
  assert.deepEqual(stopWords.goesOn('恢复调研，之前的材料都留着，同意按新角度继续'), { kind: 'survey', angle: true });
  assert.deepEqual(stopWords.goesOn('同意按新角度继续'), { kind: null, angle: true });
  assert.deepEqual(stopWords.goesOn('继续调研，只看 2024 年以后的'), { kind: 'survey', angle: false });
  for (const s of ['我不同意按新角度继续', '新角度是什么意思', '要按新角度继续吗？', '继续，把按钮改成蓝色', '换个角度拍这张照片', '恢复默认设置，再改标题']) assert.equal(stopWords.goesOn(s), null, s);
});

test('store: 「停下」 is not kept; an old one is left out; one with a requirement goes to the AI as past', t => {
  const s = new ProjectStore(path.join(temp(t), 'p.json'));
  s.attachSupplement('/p', 'r1', { id: 'm1', text: '停下' });
  assert.equal(s.supplementContext('/p', 'r1'), '');
  s.projects['/p'].supplements.r1 = [{ id: 'old', text: '用户要求暂停调研，保留进度' }, { id: 'n', text: '只看中文论文' }];
  assert.equal(s.supplementContext('/p', 'r1', { forAI: true }), '\n\n用户补充：\n只看中文论文');
  s.attachSupplement('/p', 'r1', { id: 'm2', text: '先停下，数据改用 2025 年的' });
  assert.match(s.supplementContext('/p', 'r1', { forAI: true }), /数据改用 2025 年的\n【软件说明】用户之后已经让这件事继续了/);
  assert.doesNotMatch(s.supplementContext('/p', 'r1'), /软件说明/, 'what the person sees has no such line');
});

test('notes of a floor: the same', async () => {
  assert.equal(await formatNotesPrompt(null, [{ note: '停下' }]), '');
  assert.match(await formatNotesPrompt(null, [{ note: '停下' }, { note: '先暂停第二组，改跑第三组' }]), /改跑第三组\n【软件说明】/);
});

test('relay: 「已暂停」 is asked once more of the same AI and never handed round', async () => {
  const asked = [], relays = [];
  const go = answers => runWithRelay({ provider: 'claude', candidates: ['codex', 'gemini'], onRelay: r => relays.push(r),
    run: async (id, extra) => { asked.push([id, extra]); return requireReport({ tail: answers.shift() }, 'DOCUMENT_JSON', id); } });
  const ok = await go(['已暂停，等你通知再继续。', '<<<DOCUMENT_JSON\n{}\nDOCUMENT_JSON>>>']);
  assert.equal(ok.provider, 'claude');
  assert.equal(asked[0][1], '');
  assert.match(asked[1][1], /不要回答「已暂停」/);
  asked.length = 0;
  let error; try { await go(['已暂停。', '已暂停。']); } catch (e) { error = e; }
  assert.match(error.message, /两次都只回答「已暂停」/);
  assert.deepEqual(asked.map(a => a[0]), ['claude', 'claude']);
  assert.equal(relays.length, 0);
  assert.equal(mendable({ type: 'document', cause: 'other', message: error.message, others: 2 }), false);
  asked.length = 0;
  await go(['没有写完', '<<<DOCUMENT_JSON\n{}\nDOCUMENT_JSON>>>']);
  assert.deepEqual(asked.map(a => a[0]), ['claude', 'codex'], 'any other missing report still goes to the next AI');
});

test('routing: 「恢复调研」 is not added to the writing request talked about last', async () => {
  const reqs = [{ id: 's1', text: '湿地行走的方向' }, { id: 'w1', text: '把论文写完' }], recent = [{ role: 'user', text: '第二章短一点', requestId: 'w1' }];
  const kindOf = id => (id === 's1' ? 'survey' : 'writing');
  assert.equal((await coordinator.routeRequest('接着把调研补一下', reqs, recent, async () => 'unsure', kindOf)).request, 's1');
  assert.equal((await coordinator.routeRequest('接着改短一点', reqs, recent, async () => 'unsure', kindOf)).request, 'w1');
  assert.equal(coordinator.explicitTaskRoute('恢复调研，同意按新角度继续', reqs), false);
  assert.equal(coordinator.explicitTaskRoute('把调研先停一停，数据回头给', reqs), false);
});

test('answer: the agreed angle becomes the question, in every step after it, and an old 「停下」 in the feedback is past', async t => {
  const prompts = [];
  const docs = new Documents({ dir: temp(t), who: () => ({ maker: 'claude', checker: 'codex' }), context: () => '', changed: () => {}, publish: async () => {},
    manager: { context: () => '', deliver: async () => {} }, runAI: async (_id, prompt) => { prompts.push(prompt); throw new Error('到这里就够了'); } });
  const field = { status: 'asked', verdict: 'pivot', suggestion: '改做楼梯', landscape: '平地做透了', reason: '重复', done: [], gaps: [] };
  docs.save({ folder: '/p', request: 's1', template: 'survey', goal: '机器人在平地行走', step: 'draft', drafts: 0, feedback: '', status: 'waiting', field });
  docs.answerField('/p', 's1', true);
  await docs.start('s1');
  const s = docs.get('s1');
  assert.equal(s.goal, '改做楼梯（原题：机器人在平地行走）');
  assert.match(prompts[0], /目标：改做楼梯（原题：机器人在平地行走）\n用户已经同意/);
  assert.match(prompts[0], /已经决定按新角度做，不用再征求同意/);
  s.feedback = '请补出处\n用户补充：停下'; s.status = 'idle';
  docs.save(s);
  await docs.start('s1');
  assert.match(prompts[1], /目标：改做楼梯/);
  assert.match(prompts[1], /那是当时的指令，现在不再有效/);
  assert.equal(docs.get('s1').goal, s.goal, 'changed once only');
  // agreed to in an older version, which left the question as it was
  docs.save({ folder: '/p', request: 's2', template: 'survey', goal: '旧题', step: 'draft', drafts: 0, feedback: '', status: 'idle', field: { ...field, status: 'done', answer: 'go' } });
  await docs.start('s2');
  assert.match(docs.get('s2').goal, /^改做楼梯（原题：旧题）/);
});

function engine(t, docs, running = []) {
  const held = new HeldWork(path.join(temp(t), 'h.json')), kept = [], did = [];
  const kinds = { s1: 'survey', s2: 'survey', w1: 'writing' }, ids = Object.keys(docs);
  const building = { research: { running: () => false, get: () => null }, documents: { running: id => running.includes(id), get: id => docs[id], start: id => did.push('start ' + id), answerField: (_f, id, go) => did.push('answer ' + id + ' ' + go) } };
  const w = make({ held, building: () => building, requests: async () => ids.map(id => ({ id, text: '事情' + id })), floorFor: (_f, id) => 'f-' + kinds[id], template: (_f, id) => kinds[id],
    worker: { current: () => false }, planning: { of: () => [] }, office: { of: () => [] }, goOnBuild: async () => true, ask: async () => ({ response: 1 }), tell: () => {}, keep: (_f, id, text) => kept.push([id, text]) });
  return { w, held, kept, did };
}
const asking = { status: 'waiting', field: { status: 'asked', verdict: 'pivot', suggestion: '改做楼梯' } };

test('resume: the survey that asks about the angle goes on with it, the writing is left alone', async t => {
  const f = engine(t, { s1: asking, w1: { status: 'idle' } });
  const res = await f.w.resume('/p', { kind: 'survey', angle: true, note: '恢复调研，同意按新角度继续' });
  assert.equal(res.did, true);
  assert.deepEqual(f.did, ['answer s1 true']);
  assert.deepEqual(f.kept, [['s1', '恢复调研，同意按新角度继续']]);
  const two = engine(t, { s1: asking, s2: asking });
  assert.equal((await two.w.resume('/p', { kind: 'survey', angle: true, note: 'x' })).did, false, 'which of the two is for the person to say');
  assert.deepEqual(two.did, []);
});

test('resume: said while it is running, it is kept and the truth is told', async t => {
  const f = engine(t, { s1: { status: 'running' } }, ['s1']);
  const res = await f.w.resume('/p', { floor: 'f-survey', note: '恢复调研，只看中文论文' });
  assert.match(res.text, /「事情s1」正在做，没有停着。你这句记下了/);
  assert.deepEqual(f.kept, [['s1', '恢复调研，只看中文论文']]);
  assert.match((await f.w.resume('/p', { floor: 'f-survey' })).text, /正在做，没有停着，不用恢复/);
});

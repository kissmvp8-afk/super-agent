'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { register } = require('../src/floor-actions');

const SYN = (summary) => '<<<SYNTHESIS_JSON {"summary":"' + summary + '","combination":"C"} SYNTHESIS_JSON>>>';
const AGREE = '<<<CRITIQUE_JSON {"agree":true,"issues":[]} CRITIQUE_JSON>>>';

function lab(t, runAI) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'synthesis-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'tita');
  fs.mkdirSync(folder);
  const notes = [];
  const b = register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), send() {}, notify: (f, title) => notes.push(title),
    settings: { roles: { plan: 'claude' }, projects: [], notesVault: () => null, critics: ['antigravity'] },
    agents: () => [{ id: 'codex' }, { id: 'antigravity' }], critic: () => 'antigravity', secretOf: () => null, runAI });
  const [research, writing] = b.floors.add(folder, [{ template: 'research' }, { template: 'writing' }]);
  for (const id of ['temp', 'actor']) { b.floors.assign(folder, research, id); b.research.create(id, folder, id); }
  const f = b.floors.floor(folder, research);
  f.roomMeta = { temp: { direction: '温度', shared: [], affects: [] }, actor: { direction: 'Actor', shared: [], affects: [] } };
  b.floors.save();
  const deliver = (id) => b.research.finished(id, { template: 'research', goal: id, best: null, deadEnds: [] }, id + ' 的结论');
  return { b, folder, research, writing, deliver, notes };
}

test('a stop during the synthesis: no critique, the floor does not hand over, and 重做综合 finishes it later', async (t) => {
  let release, calls = { draft: 0, critique: 0 };
  const gate = new Promise((r) => { release = r; });
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) { calls.critique++; return AGREE; }
    calls.draft++;
    if (calls.draft === 1) await gate;
    return SYN('综合');
  });
  await env.deliver('temp');
  const pending = env.deliver('actor');
  await new Promise((r) => setImmediate(r));
  assert.deepEqual(env.b.stopResearch(env.folder, 'actor'), { ok: true });
  release();
  await pending;
  assert.equal(calls.critique, 0);
  assert.notEqual(env.b.floors.floor(env.folder, env.research).state, 'done');
  assert.equal(env.b.floors.floor(env.folder, env.research).synthesisPending, 'stopped');
  const out = await env.b.actions['redo-synthesis'](env.folder, { floor: env.research });
  assert.equal(out.ok, true);
  const f = env.b.floors.floor(env.folder, env.research);
  assert.equal(f.state, 'done');
  assert.ok(f.handoff.startsWith('跨方向综合（点评已核对）：综合'));
  assert.ok(f.handoff.includes('【温度】temp 的结论') && f.handoff.includes('【Actor】actor 的结论'));
  assert.equal(f.synthesisPending, undefined);
});

test('a late two-office synthesis never replaces the newer three-office one', async (t) => {
  let release, n = 0;
  const gate = new Promise((r) => { release = r; });
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) return AGREE;
    n++;
    if (n === 1) { await gate; return SYN('两房'); }
    return SYN('三房');
  });
  await env.deliver('temp');
  const late = env.deliver('actor');              // two offices: held
  await new Promise((r) => setImmediate(r));
  env.b.floors.assign(env.folder, env.research, 'replay');
  env.b.research.create('replay', env.folder, 'replay');
  const f = env.b.floors.floor(env.folder, env.research);
  f.roomMeta.replay = { direction: '经验回放', shared: [], affects: [] };
  await env.deliver('replay');                    // three offices: delivered
  release();
  await late;
  const done = env.b.floors.floor(env.folder, env.research);
  assert.equal(done.state, 'done');
  assert.ok(done.handoff.includes('三房') && !done.handoff.includes('两房'));
  assert.equal(done.package.directions.length, 3);
});

test('a synthesis that failed is redone from the delivered handoffs, without new experiments', async (t) => {
  let fail = true;
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) return AGREE;
    if (fail) throw Object.assign(new Error('预算已用完'), { budget: true });
    return SYN('补上的综合');
  });
  await env.deliver('temp');
  await env.deliver('actor');
  const f = env.b.floors.floor(env.folder, env.research);
  assert.equal(f.state, 'done');
  assert.equal(f.synthesisPending, 'failed');
  assert.ok(env.notes.includes('跨方向综合没写成'));
  fail = false;
  await env.b.actions['redo-synthesis'](env.folder, { floor: env.research });
  const again = env.b.floors.floor(env.folder, env.research);
  assert.ok(again.handoff.startsWith('跨方向综合（点评已核对）：补上的综合'));
  assert.ok(again.package.synthesis);
});

test('the phone report page: only look, retry a step that stopped on an error, add a line, rewrite one chapter; another project cannot be read', async (t) => {
  const env = lab(t, async () => SYN('x'));
  const [survey] = env.b.floors.add(env.folder, [{ template: 'survey' }]);
  env.b.floors.assign(env.folder, survey, 's1');
  env.b.documents.create(env.folder, 's1', 'survey', '调研温度');
  const act = (action, input = null, folder = env.folder) => env.b.actions['floor-document'](folder, { request: 's1', action, input });
  assert.equal((await act('view')).goal, '调研温度');
  for (const action of ['configure', 'pdf', 'files', 'export-zip', 'sync', 'confirm-evidence'])
    await assert.rejects(act(action), /电脑上/);
  await assert.rejects(act('start'), /没有出错/);
  await assert.rejects(act('view', null, path.join(path.dirname(env.folder), 'other')), /没有这份报告/);
  const s = env.b.documents.get('s1');
  s.status = 'waiting'; s.error = '复核超时'; env.b.documents.save(s);
  s.deep = { by: 'gemini-member', status: 'waiting' };
  env.b.documents.save(s);
  assert.equal((await act('view')).deep.by, 'gemini-member');
  for (const action of ['start', 'supply', 'revise-section', 'member-open', 'member-import', 'member-skip']) {
    await assert.rejects(act(action, { note: '继续' }), { status: 403 });
  }
  delete s.deep;
  env.b.documents.save(s);
  const supplied = await act('supply', { note: '补上 2025 年的论文', files: ['../../etc/passwd'] });
  assert.deepEqual(supplied.userNotes.at(-1).files, []);
  assert.equal(supplied.userNotes.at(-1).note, '补上 2025 年的论文');
});

test('重做综合 updates the writing floor’s unused start draft and runs once for the same version', async (t) => {
  let fail = true, calls = 0;
  const env = lab(t, async (p, prompt) => {
    calls++;
    if (prompt.includes('CRITIQUE_JSON')) return AGREE;
    if (fail) throw new Error('预算已用完');
    return SYN('新的综合');
  });
  await env.deliver('temp');
  await env.deliver('actor');
  const before = env.b.floors.floor(env.folder, env.writing).relayDraft;
  assert.ok(before && !before.prompt.includes('新的综合'));
  fail = false;
  await env.b.actions['redo-synthesis'](env.folder, { floor: env.research });
  const after = env.b.floors.floor(env.folder, env.writing).relayDraft;
  assert.ok(after.summary.startsWith('跨方向综合（点评已核对）：新的综合'));
  assert.ok(after.prompt.includes('新的综合'));
  const n = calls;
  assert.deepEqual(await env.b.actions['redo-synthesis'](env.folder, { floor: env.research }), { ok: true });
  assert.equal(calls, n, 'the same version is not synthesized again');
});

test('evidence that keeps changing: after three tries the directions hand over and 重做综合 is offered', async (t) => {
  let drafts = 0, env;
  env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) return AGREE;
    drafts++;
    const f = env.b.floors.floor(env.folder, env.research);
    (f.talk ??= []).push({ id: 'm' + drafts, n: drafts, from: 'temp', to: 'actor', kind: 'question', text: '第 ' + drafts + ' 封信', at: drafts });
    return SYN('综合' + drafts);
  });
  await env.deliver('temp');
  await env.deliver('actor');
  const f = env.b.floors.floor(env.folder, env.research);
  assert.equal(drafts, 3);
  assert.equal(f.state, 'done');
  assert.equal(f.synthesisPending, 'stale');
  assert.ok(!f.handoff.includes('跨方向综合') && f.handoff.includes('【温度】'));
  assert.ok(env.notes.includes('跨方向综合先没写'));
});

test('two 重做 presses at once share one synthesis call', async (t) => {
  let fail = true, drafts = 0, release;
  const gate = new Promise((r) => { release = r; });
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) return AGREE;
    if (fail) throw new Error('预算已用完');
    drafts++;
    await gate;
    return SYN('一次');
  });
  await env.deliver('temp');
  await env.deliver('actor');
  fail = false;
  const both = [env.b.actions['redo-synthesis'](env.folder, { floor: env.research }), env.b.actions['redo-synthesis'](env.folder, { floor: env.research })];
  await new Promise((r) => setImmediate(r));
  release();
  const [a, b] = await Promise.all(both);
  assert.equal(drafts, 1);
  assert.deepEqual([a.ok, b.ok], [true, true]);
});

test('stop, then 重做: the named 补单 goes back to the office that asked for it', async (t) => {
  let release, drafts = 0;
  const gate = new Promise((r) => { release = r; });
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) return AGREE;
    drafts++;
    if (drafts === 1) await gate;
    return SYN('补测后的综合');
  });
  const resumed = [];
  env.b.research.get = ((get) => (id) => id === 'upper' ? { folder: env.folder, pivotTransfer: { id: 'pv1' } } : get(id))(env.b.research.get.bind(env.b.research));
  env.b.research.resumePivot = (...a) => resumed.push(a);
  const [upstairs] = env.b.floors.add(env.folder, [{ template: 'research' }]);
  env.b.floors.assign(env.folder, upstairs, 'upper');
  const f = env.b.floors.floor(env.folder, env.research);
  f.followups = [{ id: 't1', request: 'temp', originPivot: { request: 'upper', id: 'pv1' } }];
  env.b.floors.save();
  await env.deliver('temp');
  const pending = env.deliver('actor');
  await new Promise((r) => setImmediate(r));
  env.b.stopResearch(env.folder, 'actor');
  release();
  await pending;
  assert.equal(resumed.length, 0);
  await env.b.actions['redo-synthesis'](env.folder, { floor: env.research });
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0][0], 'upper');
  assert.ok(resumed[0][2].includes('补测后的综合'));
});

test('a reopened floor that delivers again refreshes the unused start draft above', async (t) => {
  const env = lab(t, async (p, prompt) => prompt.includes('CRITIQUE_JSON') ? AGREE : SYN(prompt.includes('经验回放') ? '三个方向' : '两个方向'));
  await env.deliver('temp');
  await env.deliver('actor');
  assert.ok(env.b.floors.floor(env.folder, env.writing).relayDraft.prompt.includes('两个方向'));
  env.b.floors.assign(env.folder, env.research, 'replay');
  env.b.research.create('replay', env.folder, 'replay');
  env.b.floors.floor(env.folder, env.research).roomMeta.replay = { direction: '经验回放', shared: [], affects: [] };
  await env.deliver('replay');
  const draft = env.b.floors.floor(env.folder, env.writing).relayDraft;
  assert.ok(draft.prompt.includes('三个方向') && draft.prompt.includes('经验回放'));
});

test('two offices upstairs each asked this floor for a supplement: both get their answer, once', async (t) => {
  const env = lab(t, async (p, prompt) => prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('补测综合'));
  const resumed = [];
  const get = env.b.research.get.bind(env.b.research);
  env.b.research.get = (id) => ({ up1: { folder: env.folder, pivotTransfer: { id: 'p1' } }, up2: { folder: env.folder, pivotTransfer: { id: 'p2' } } })[id] || get(id);
  env.b.research.resumePivot = (...a) => resumed.push(a[0]);
  const [upstairs] = env.b.floors.add(env.folder, [{ template: 'research' }]);
  env.b.floors.assign(env.folder, upstairs, 'up1');
  env.b.floors.assign(env.folder, upstairs, 'up2');
  env.b.floors.floor(env.folder, env.research).followups = [
    { id: 't1', request: 'temp', originPivot: { request: 'up1', id: 'p1' } },
    { id: 't2', request: 'actor', originPivot: { request: 'up2', id: 'p2' } }];
  env.b.floors.save();
  await env.deliver('temp');
  await env.deliver('actor');
  assert.deepEqual(resumed.sort(), ['up1', 'up2']);
  await env.b.actions['redo-synthesis'](env.folder, { floor: env.research });
  assert.equal(resumed.length, 2, 'no second resume');
});

test('each 补单 gets back the answer its direction delivered, even when the floor summary is long', async (t) => {
  const env = lab(t, async (p, prompt) => prompt.includes('CRITIQUE_JSON') ? AGREE : '<<<SYNTHESIS_JSON {"summary":"' + '综'.repeat(600) + '","combination":"' + '组'.repeat(400) + '"} SYNTHESIS_JSON>>>');
  const plans = {};
  const get = env.b.research.get.bind(env.b.research);
  env.b.research.get = (id) => ({ up1: { folder: env.folder, pivotTransfer: { id: 'p1' } }, up2: { folder: env.folder, pivotTransfer: { id: 'p2' } } })[id] || get(id);
  env.b.research.resumePivot = (request, pivot, handoff) => { plans[request] = handoff; };
  const [upstairs] = env.b.floors.add(env.folder, [{ template: 'research' }]);
  env.b.floors.assign(env.folder, upstairs, 'up1');
  env.b.floors.assign(env.folder, upstairs, 'up2');
  env.b.floors.floor(env.folder, env.research).followups = [
    { id: 't1', request: 'temp', originPivot: { request: 'up1', id: 'p1' } },
    { id: 't2', request: 'actor', originPivot: { request: 'up2', id: 'p2' } }];
  env.b.floors.save();
  const pad = '实验过程记录。'.repeat(130);
  await env.b.research.finished('temp', { template: 'research', goal: 'temp', deadEnds: [] }, pad + '答案：温度系数 0.023');
  await env.b.research.finished('actor', { template: 'research', goal: 'actor', deadEnds: [] }, pad + '答案：初始速度 0.87 米/秒');
  assert.ok(env.b.floors.floor(env.folder, env.research).handoff.length <= 4000);
  assert.ok(plans.up1.startsWith('本方向的交付：') && plans.up1.slice(0, 2500).includes('温度系数 0.023'));
  assert.ok(plans.up2.startsWith('本方向的交付：') && plans.up2.slice(0, 2500).includes('初始速度 0.87 米/秒'));
});

test('第六轮: an answer that fits the receipt comes back whole, even past 2400 characters', async (t) => {
  const env = lab(t, async (p, prompt) => prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合'));
  const plans = {};
  const get = env.b.research.get.bind(env.b.research);
  env.b.research.get = (id) => (id === 'up1' ? { folder: env.folder, pivotTransfer: { id: 'p1' } } : get(id));
  env.b.research.resumePivot = (request, pivot, handoff) => { plans[request] = handoff; };
  const [upstairs] = env.b.floors.add(env.folder, [{ template: 'research' }]);
  env.b.floors.assign(env.folder, upstairs, 'up1');
  env.b.floors.floor(env.folder, env.research).followups = [{ id: 't1', request: 'temp', originPivot: { request: 'up1', id: 'p1' } }];
  env.b.floors.save();
  const answer = '指标记录。'.repeat(510) + '答案：温度系数 0.023';
  assert.ok(answer.length > 2550 && answer.length < 3600);
  await env.b.research.finished('temp', { template: 'research', goal: 'temp', deadEnds: [] }, answer);
  await env.deliver('actor');
  assert.ok(plans.up1.includes('温度系数 0.023'));
});

test('第九轮: an ordinary 补单 (not a pivot) keeps its own direction\'s delivery, readable by its number', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  const f = env.b.floors.floor(env.folder, env.research);
  f.followups = [{ id: 'plain1', request: 'temp' }];
  env.b.floors.save();
  await env.deliver('temp');
  await env.deliver('actor');
  const t1 = env.b.floors.floor(env.folder, env.research).followups[0];
  assert.equal(t1.delivered, 'temp 的结论');
  assert.equal(t1.handoff, undefined, 'waking the asker stays with pivot tickets');
});

test('第十轮: a single office delivers, a second opens later: both deliveries are there and the floor hands over', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  const f = env.b.floors.floor(env.folder, env.research);
  f.requests = ['temp'];
  env.b.floors.save();
  await env.deliver('temp');
  assert.equal(env.b.floors.floor(env.folder, env.research).deliveries.temp.text, 'temp 的结论');
  env.b.floors.floor(env.folder, env.research).requests.push('actor');
  env.b.floors.save();
  await env.deliver('actor');
  const now = env.b.floors.floor(env.folder, env.research);
  assert.ok(now.handoff.includes('【温度】temp 的结论') && now.handoff.includes('【Actor】actor 的结论'));
});

test('第十轮: an office finished before deliveries were recorded is read back from its own record', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  const s = env.b.research.get('temp');
  s.status = 'done'; s.handoff = { template: 'research', goal: 'temp', best: null, deadEnds: [] };
  env.b.research.save(s);
  await env.deliver('actor');
  const now = env.b.floors.floor(env.folder, env.research);
  assert.ok(now.deliveries.temp && now.state === 'done');
});

test('第十轮: a floor delivering never writes into another floor\'s 补单 that carries the same request id', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  const w = env.b.floors.floor(env.folder, env.writing);
  w.followups = [{ id: 'elsewhere', request: 'temp', delivered: '原来的调研结论' }];
  env.b.floors.save();
  await env.deliver('temp');
  await env.deliver('actor');
  assert.equal(env.b.floors.floor(env.folder, env.writing).followups[0].delivered, '原来的调研结论');
});

test('第十一轮: a request moved off the floor that took a pivot 补单 and published elsewhere does not answer it', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  // the pivot ticket sits on the research floor for request "temp", which then moved to the writing floor
  const f = env.b.floors.floor(env.folder, env.research);
  f.followups = [{ id: 'pv', request: 'temp', originPivot: { request: 'upper', id: 'p1' } }];
  f.requests = f.requests.filter((id) => id !== 'temp');
  env.b.floors.floor(env.folder, env.writing).requests.push('temp');
  env.b.floors.save();
  // the writing floor publishes "temp": that must not answer the research floor's pivot ticket nor wake its office
  await env.b.documents.publish({ folder: env.folder, request: 'temp', template: 'writing', paper: true, draft: { title: 't', document: '排版结论' }, handoff: '写作稿：排版结论' });
  assert.equal(env.b.floors.floorOf(env.folder, 'temp').id, env.writing);
  const ticket = env.b.floors.floor(env.folder, env.research).followups[0];
  assert.equal(ticket.handoff, undefined);
  assert.equal(ticket.delivered, undefined);
});

test('第十一轮: an old floor whose two offices finished but never handed over offers 重做综合 on start', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  for (const id of ['temp', 'actor']) {
    const s = env.b.research.get(id);
    s.status = 'done'; s.handoff = { template: 'research', goal: id, best: null, deadEnds: [] };
    env.b.research.save(s);
  }
  // restart: a second registration over the same data directory
  const dir = path.dirname(env.folder);
  const again = register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder: env.folder }), send() {}, notify() {},
    settings: { roles: { plan: 'claude' }, projects: [], notesVault: () => null, critics: ['antigravity'] },
    agents: () => [{ id: 'codex' }, { id: 'antigravity' }], critic: () => 'antigravity', secretOf: () => null,
    runAI: async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')) });
  const f = again.floors.floor(env.folder, env.research);
  assert.equal(f.synthesisPending, 'unfinished');
  const out = await again.actions['redo-synthesis'](env.folder, { floor: env.research });
  assert.equal(out.ok, true);
  assert.equal(again.floors.floor(env.folder, env.research).state, 'done');
});

test('第十一轮: a development 补单 reports only the reviewed, applied version of each module', () => {
  const { finalSummaries } = require('../src/floor-actions');
  const work = { applied: true, modules: [
    { steps: [{ kind: 'write', outcome: 'ok', summary: '步长 48 毫秒' }, { kind: 'review', outcome: 'changes', summary: '太长' },
      { kind: 'write', outcome: 'ok', summary: '步长 24 毫秒' }, { kind: 'review', outcome: 'ok', summary: '通过' }] },
    { steps: [{ kind: 'write', outcome: 'ok', summary: '加日志' }, { kind: 'write', outcome: 'ok', role: '检查员', summary: '检查脚本' }] }] };
  assert.deepEqual(finalSummaries(work), ['步长 24 毫秒', '加日志', '检查脚本']);
  // an extra job that acted after the final main write keeps its result; the rejected first draft stays out
  const extra = { modules: [{ steps: [{ kind: 'write', outcome: 'ok', summary: '步长 48 毫秒' }, { kind: 'review', outcome: 'changes' },
    { kind: 'write', outcome: 'ok', summary: '步长 24 毫秒' }, { kind: 'write', outcome: 'ok', role: '采样标定员', summary: '实测 17 帧' },
    { kind: 'review', outcome: 'ok' }] }] };
  assert.deepEqual(finalSummaries(extra), ['步长 24 毫秒', '实测 17 帧']);
});

test('第十二轮: a 递单 taken by an office is not run nor answered once the office moved to another floor', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  const project = env.b.floors.data.projects[env.folder];
  const ticket = { id: 'tk1', from: env.writing, to: env.research, text: '请 A 层测量校准值', inRoom: true, work: 'temp', status: 'running', order: { steps: [{ text: '测校准值' }] } };
  project.tickets = [ticket];
  env.b.floors.save();
  const s = env.b.research.get('temp');
  s.confirmed = true;
  const normal = { kind: 'begin', n: 0 };
  assert.equal(env.b.research.manager.officeNext(s, normal).ticket, 'tk1');
  // the office moves to another research floor before (or while) it runs
  const [other] = env.b.floors.add(env.folder, [{ template: 'research' }]);
  const rf = env.b.floors.floor(env.folder, env.research);
  rf.requests = rf.requests.filter((id) => id !== 'temp');
  env.b.floors.floor(env.folder, other).requests.push('temp');
  env.b.floors.save();
  assert.equal(env.b.research.manager.officeNext(s, normal), normal);
  await env.b.research.manager.roundDecided(s, { n: 0, ticket: 'tk1', run: { ok: true }, data: { metrics: { calibration: 37 } } }, null).catch(() => {});
  assert.notEqual(ticket.status, 'done');
  assert.equal(ticket.result, undefined);
  assert.ok(!(env.b.floors.floor(env.folder, env.writing).mail || []).some((m) => /calibration|= 37/.test(m.text)));
});

test('第十二轮: 重做综合 pressed while a delivery is resuming joins it: one draft, one critique', async (t) => {
  let release, calls = [];
  const gate = new Promise((r) => { release = r; });
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) { calls.push('critique'); return AGREE; }
    calls.push('draft');
    await gate;
    return SYN('综合');
  });
  await env.deliver('temp');
  const pending = env.deliver('actor');
  await new Promise((r) => setImmediate(r));
  const f = env.b.floors.floor(env.folder, env.research);
  f.synthesisPending = 'unfinished';   // as marked on start before the resumed publish got to it
  const redo = env.b.actions['redo-synthesis'](env.folder, { floor: env.research });
  release();
  await pending;
  const out = await redo;
  assert.equal(out.ok, true);
  assert.deepEqual(calls, ['draft', 'critique']);
  assert.equal(env.b.floors.floor(env.folder, env.research).state, 'done');
});

test('第十三轮: an office the 递单 was taken from cannot answer it, even back on the floor and running the same request', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  const project = env.b.floors.data.projects[env.folder];
  // handed out again after a move (generation 1) and, by chance, to the same request id once it came back
  const ticket = { id: 'tk2', from: env.writing, to: env.research, text: '请 A 层测量校准值', inRoom: true, work: 'temp', gen: 1, status: 'running', order: { steps: [{ text: '测' }] } };
  project.tickets = [ticket];
  env.b.floors.save();
  const s = env.b.research.get('temp');
  await env.b.research.manager.roundDecided(s, { n: 3, ticket: 'tk2', run: { ok: true }, data: { metrics: { calibration: 37 } } }, null).catch(() => {});
  assert.notEqual(ticket.status, 'done');
  await env.b.research.manager.roundDecided(s, { n: 4, ticket: 'tk2', ticketGen: 1, run: { ok: true }, step: 'decided', data: { metrics: { calibration: 11 } } }, null).catch(() => {});
  assert.equal(ticket.status, 'done');
  assert.match(ticket.result, /11/);
});

test('第十三轮: a measurement 递单 run by an office opened for it is checked for its metric and precision', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  const project = env.b.floors.data.projects[env.folder];
  const ticket = { id: 'tk3', from: env.writing, to: env.research, text: '测校准值', work: 'temp', status: 'running', metric: 'calibration', scope: { precision: 2 }, order: { steps: [{ text: '测' }] } };
  project.tickets = [ticket];
  env.b.floors.save();
  const s = env.b.research.get('temp');
  s.rounds = [{ n: 0, step: 'decided', run: { ok: true }, data: { metrics: { calibration: 11 } } }];
  env.b.research.save(s);
  await env.deliver('temp');
  assert.equal(ticket.status, 'declined');
  assert.match(ticket.decision, /精度/);
});

test('第十三轮: 重做 pressed, then 停下: the stop stands', async (t) => {
  let release, calls = [];
  const gate = new Promise((r) => { release = r; });
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) { calls.push('critique'); return AGREE; }
    calls.push('draft');
    await gate;
    return SYN('综合');
  });
  await env.deliver('temp');
  const pending = env.deliver('actor');
  await new Promise((r) => setImmediate(r));
  const redo = env.b.actions['redo-synthesis'](env.folder, { floor: env.research });
  env.b.stopResearch(env.folder, 'actor');
  release();
  await pending;
  const out = await redo;
  assert.equal(out.stopped, true);
  const f = env.b.floors.floor(env.folder, env.research);
  assert.notEqual(f.state, 'done');
  assert.equal(f.synthesisPending, 'stopped');
  assert.deepEqual(calls, ['draft']);
});

test('第十三轮: the same evidence delivered twice at once is drafted and reviewed once', async (t) => {
  let release, calls = [];
  const gate = new Promise((r) => { release = r; });
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) { calls.push('critique'); return AGREE; }
    calls.push('draft');
    await gate;
    return SYN('综合');
  });
  await env.deliver('temp');
  const first = env.deliver('actor');
  await new Promise((r) => setImmediate(r));
  const second = env.deliver('actor');
  await new Promise((r) => setImmediate(r));
  release();
  await Promise.all([first, second]);
  assert.deepEqual(calls, ['draft', 'critique']);
  assert.equal(env.b.floors.floor(env.folder, env.research).state, 'done');
});

test('第十四轮: a 递单 handed back to an office that once had it runs again at the new generation', async (t) => {
  const env = lab(t, async (p, prompt) => (prompt.includes('CRITIQUE_JSON') ? AGREE : SYN('综合')));
  const project = env.b.floors.data.projects[env.folder];
  const ticket = { id: 'tk5', from: env.writing, to: env.research, text: '测', inRoom: true, work: 'temp', gen: 2, status: 'running', order: { steps: [{ text: '测' }] } };
  project.tickets = [ticket];
  env.b.floors.save();
  const s = env.b.research.get('temp');
  s.confirmed = true;
  s.rounds = [{ n: 0, step: 'decided', ticket: 'tk5', run: { ok: true }, data: { metrics: {} } }];   // its generation-0 round
  const next = env.b.research.manager.officeNext(s, { kind: 'begin', n: 1 });
  assert.equal(next.ticket, 'tk5');
  assert.equal(next.ticketGen, 2);
  assert.equal(env.b.research.manager.ticketCurrent(s, { ticket: 'tk5', ticketGen: 2 }), true);
  assert.equal(env.b.research.manager.ticketCurrent(s, { ticket: 'tk5' }), false);
});

test('第十四轮: two offices finishing together, then 停下: the waiting delivery does not undo the stop', async (t) => {
  let release, calls = [];
  const gate = new Promise((r) => { release = r; });
  const env = lab(t, async (p, prompt) => {
    if (prompt.includes('CRITIQUE_JSON')) { calls.push('critique'); return AGREE; }
    calls.push('draft');
    await gate;
    return SYN('综合');
  });
  await env.deliver('temp');
  const first = env.deliver('actor');
  await new Promise((r) => setImmediate(r));
  const second = env.deliver('actor');
  await new Promise((r) => setImmediate(r));
  env.b.stopResearch(env.folder, 'actor');
  release();
  await Promise.all([first, second]);
  const f = env.b.floors.floor(env.folder, env.research);
  assert.notEqual(f.state, 'done');
  assert.equal(f.synthesisPending, 'stopped');
  assert.deepEqual(calls, ['draft']);
});

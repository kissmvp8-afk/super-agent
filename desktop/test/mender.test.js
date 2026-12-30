'use strict';
// 出错时让 AI 诊断、换办法 (mender.js) with trouble-desk.js, trouble-actions.js and provider-relay.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
process.env.SUPER_AGENT_TROUBLE_WAITS = '20,20,20';
const { Mender, mendable, left, REWRITE } = require('../src/mender');
const { register } = require('../src/trouble-actions');
const { runWithRelay } = require('../src/provider-relay');

const PROVIDERS = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'ChatGPT（Codex）' }, { id: 'antigravity', name: 'Gemini' }];
const said = o => '<<<MEND_JSON\n' + JSON.stringify({ why: '少了字段', how: '补全字段', fix: '补上 verdict 字段', code: true, person: false, ...o }) + '\nMEND_JSON>>>';
const pick = ({ avoid = [], exclude = [] }) => { const p = PROVIDERS.find(x => !avoid.includes(x.id) && !exclude.includes(x.id)); return p ? { provider: p.id, model: null } : null; };
const wait = async (ok, what) => { for (let i = 0; i < 400; i++) { if (ok()) return; await new Promise(r => setTimeout(r, 10)); } assert.fail(what); };

// the floors, as far as trouble-actions.js looks at them; `again` is what doing the step again ends in
function world({ research = null, document = null, work = null, machine = null, answer = () => said({}), again = () => {} }) {
  const w = { asked: [], calls: [], sent: [] };
  w.mender = new Mender({ pick, ask: async p => { w.asked.push(p); return answer(w.asked.length); } });
  const report = () => (research ? w.api.research(research) : document ? w.api.document(document) : w.api.work('/p', 'r1'));
  const redo = async () => { await new Promise(r => setImmediate(r)); again(w); await report(); };
  w.api = register({ mender: w.mender, dir: fs.mkdtempSync(path.join(os.tmpdir(), 'sa-mend-')), handle: () => {}, providers: () => PROVIDERS, connected: () => PROVIDERS, quotas: () => ({}),
    building: () => ({ floors: { floorOf: () => ({ template: research ? 'research' : document ? 'survey' : 'build' }) }, machineStore: { get: () => machine },
      documents: { peek: () => document, get: () => document, save: () => {} },
      documentAction: async () => { w.calls.push('start'); document.status = 'running'; document.error = null; redo(); },
      research: { loop: {}, peek: () => research, get: () => research, save: () => {}, resume: () => redo(),
        retry: async () => { const r = research.rounds.at(-1); w.calls.push('retry'); r.step = r.stuckAt; r.fixes = 0; r.returns = 0; r.critiques = 0; research.ask = null; research.status = 'idle'; } } }),
    call: async (_f, method, params) => { if (method === 'work.state') return work; w.calls.push([method, params]); return {}; },
    permitted: () => true, goOn: async () => redo(), planning: () => false, runOutline: async () => {}, send: (...a) => w.sent.push(a), tellPhone: () => {},
    projectInfo: () => ({ folder: '/p' }), projects: () => ['/p'], openStorage: () => {} });
  w.view = (module = null) => w.api.of('r1', module);
  w.report = report;
  return w;
}
const stuckAt = (step, words, more = {}) => ({ folder: '/p', request: 'r1', status: 'waiting', machine: 'm', ask: { kind: 'stuck', words },
  rounds: [{ n: 2, step: 'stuck', stuckAt: step, fixes: 0, change: { by: 'claude' }, conclusion: { by: 'claude' }, ...more }] });
const stickAgain = (research, step, words) => () => { Object.assign(research, { status: 'waiting', ask: { kind: 'stuck', words } }); Object.assign(research.rounds[0], { step: 'stuck', stuckAt: step }); };

test('what an AI can mend, and how many ways are left', () => {
  const m = (cause, message = '', more = {}) => mendable({ type: 'research', cause, message, others: 1, ...more });
  assert.ok(m('other', 'AI 的汇报格式不对') && m('mem') && m('deps') && m('check') && m('login'));
  assert.ok(!m('login', '', { others: 0 }) && !m('disk') && !m('github') && !m('budget') && !m('check', '', { type: 'module' }));
  assert.ok(!m('other', '还没有连上能用的 AI，请先在「AI 助手」里连接'));
  assert.deepEqual([left({ cause: 'other' }), left({ cause: 'other', spent: 2 }), left({ cause: 'other', tried: ['a', REWRITE, 'b', 'c'] }), left({ cause: 'check', tried: ['a'] }), left({ cause: 'check', tried: [REWRITE] })],
    [3, 1, 0, 1, 0]);
});

test('an answer in the wrong form: the same AI is told what to put right, then another one, then another way; only then the person', async () => {
  const words = 'AI 的汇报格式不对', research = stuckAt('analyze', words), used = [];
  const run = () => ({ request: 'r1', stage: 'experiment', activity: { step: 'analyze', round: 2 } });
  const w = world({ research, answer: n => said({ how: '办法' + n }), again: w => {
    const g = w.mender.guide('claude', run());
    used.push([g?.provider || 'claude', g?.note]);
    w.mender.ran(run(), { provider: g?.provider || 'claude', tail: '坏的回答' });
    stickAgain(research, 'analyze', words)();
  } });
  w.mender.ran(run(), { provider: 'claude', tail: '坏的回答' });
  assert.equal(w.api.research(research), true);          // quiet: nobody is told to do anything
  assert.equal(w.view().mending, true);
  await wait(() => used.length === 3 && !w.view().quiet, 'three tries, then drawn');
  assert.deepEqual(used.map(u => u[0]), ['claude', 'codex', 'antigravity']);
  assert.match(used[0][1], /补上 verdict 字段/);
  assert.match(used[2][1], /换一个思路/);
  assert.match(w.asked[0], /坏的回答/);
  assert.match(w.asked[1], /办法1/);
  assert.match(w.view().advice, /自己修了 3 次（办法1、办法2、办法3），还是没成。少了字段/);
  assert.equal(w.sent.filter(a => a[0] === 'trouble:news').length, 1);
});

test('it got through: the note is not carried into the steps that follow', () => {
  const m = new Mender({ pick, ask: async () => '' }), rec = { key: 'k', request: 'r1' };
  const run = step => ({ request: 'r1', stage: 'experiment', activity: { step } });
  m.prepare(rec, { note: '改这里', avoid: [] }, { step: 'analyze' });
  assert.equal(m.guide('claude', run('change')), null);
  assert.equal(m.guide('claude', { ...run('analyze'), request: 'r2' }), null);
  assert.match(m.guide('claude', run('analyze')).note, /改这里/);
  assert.equal(m.guide('claude', run('critique')), null);
  assert.equal(m.guide('claude', run('analyze')), null);
});

test('only the person can supply it: said at once, with what is needed', async () => {
  const w = world({ research: stuckAt('roadmap', '数据集读不到'), answer: () => said({ person: true, why: '数据集要你先申请下载权限' }) });
  w.report();
  await wait(() => w.view() && !w.view().quiet, 'drawn');
  assert.equal(w.view().advice, '数据集要你先申请下载权限');
  assert.deepEqual(w.calls, []);
});

test('a crashed run goes back to be changed, once more after its own two repairs; on a rented machine never by itself', async () => {
  const words = '训练跑崩了（退出码 1）：KeyError', research = stuckAt('run', words, { fixes: 2, approvedRun: 'v1' });
  const seen = [];
  const w = world({ research, machine: { name: '实验室' }, again: () => { const r = research.rounds[0]; seen.push([r.step, r.fixes, r.approvedRun, r.problems[1]]); stickAgain(research, 'run', words)(); } });
  w.report();
  await wait(() => seen.length === 1 && !w.view().quiet, 'one more');
  assert.deepEqual(seen, [['change', 2, null, '补上 verdict 字段']]);
  const paid = world({ research: stuckAt('run', words), machine: { name: '租的', paid: true } });
  assert.equal(paid.report(), false);
  assert.deepEqual([paid.asked.length, paid.calls.length], [0, 0]);
});

test('never through its check: another AI writes it over once, whoever checks it is not touched', async () => {
  const doc = { folder: '/p', request: 'r1', status: 'waiting', step: 'draft', drafts: 0, author: 'claude', error: '三稿仍未通过复核：缺出处' }, seen = [];
  const w = world({ document: doc, again: w => {
    seen.push([doc.drafts, w.mender.guide('claude', { request: 'r1', stage: 'draft' })?.provider, w.mender.guide('claude', { request: 'r1', stage: 'check', excludeProviders: ['codex'] })]);
    Object.assign(doc, { status: 'waiting', error: '三稿仍未通过复核：还是缺出处' });
  } });
  w.report();
  await wait(() => seen.length === 1 && !w.view().quiet, 'once');
  assert.deepEqual(seen, [[2, 'codex', null]]);
  assert.equal(w.asked.length, 0);
  const research = stuckAt('review', '改动审了 3 次还没通过：没用配置', { review: { problems: ['没用配置'] } });
  const r = world({ research, again: () => { seen.push([research.rounds[0].step, research.rounds[0].returns, research.rounds[0].problems]); research.status = 'done'; } });
  r.report();
  await wait(() => seen.length === 2 && !r.view(), 'through');
  assert.deepEqual(seen[1], ['change', 2, ['没用配置']]);
});

test('the person stops or it goes on while the AI is still looking: nothing is started', async () => {
  let answer;
  const research = stuckAt('analyze', 'AI 的汇报格式不对');
  const w = world({ research, answer: () => new Promise(r => { answer = r; }) });
  w.report();
  await wait(() => answer, 'asked');
  w.report();                                              // said again meanwhile: still one look
  research.ask = null; research.status = 'stopped';
  w.report();
  answer(said({}));
  await new Promise(r => setTimeout(r, 30));
  assert.deepEqual([w.asked.length, w.calls.length, w.view()], [1, 0, null]);
});

test('a module: its own step gets the note; the second time another AI is handed it in the ledger', async () => {
  const work = { grant: { active: true }, modules: [{ index: 0, state: 'failed', reason: 'AI 连续 2 次没能完成这一步：汇报的格式不对', dispatch: { write: { provider: 'claude' }, review: { provider: 'codex' } }, steps: [] }] };
  const notes = [];
  const w = world({ work, again: w => { notes.push(w.mender.guide('claude', { request: 'r1', stage: 'code', part: 'module:0' })); } });
  w.mender.ran({ request: 'r1', stage: 'code', part: 'module:0' }, { provider: 'claude', tail: 'x' });
  await w.report();
  await wait(() => notes.length === 2 && !w.view(0).quiet, 'two tries');
  assert.ok(notes.every(n => n.note && !n.provider));
  assert.deepEqual(w.calls.map(c => c[1].handoff || null), [null, { provider: 'antigravity', model: null }]);
});

test('signed out, or a model it cannot use: another connected AI takes over, never one that costs extra; no network: nobody does', async () => {
  const go = (message, candidates) => runWithRelay({ provider: 'claude', candidates, run: async p => { if (p === 'claude') throw new Error(message); return p; } });
  assert.equal((await go('Claude 需要重新登录', ['deepseek', 'codex'])).provider, 'codex');
  assert.equal((await go('Claude 用不了指定的模型，这个模型不可用', ['codex'])).provider, 'codex');
  await assert.rejects(go('Claude 需要重新登录', ['deepseek']), /重新登录/);
  await assert.rejects(go('Claude 连不上，网络好像断了', ['codex']), /网络/);
});

test('waiting for a human claim sample does not start diagnosis or retry', () => {
  const audit = { pending: 'a', rows: [{ id: 'a', index: 0 }] };
  const document = { folder: '/p', request: 'r1', status: 'waiting', step: 'publish',
    error: '请逐项核对论断与原始依据，再封存终评', paper: { index: 0, finalEval: audit } };
  const w = world({ document });
  assert.equal(w.report(), false);
  assert.ok(!w.view());
  assert.deepEqual(w.asked, []);
  assert.deepEqual(w.calls, []);
});

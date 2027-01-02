'use strict';
// 调研查多深、读几篇由 AI 按任务定（2026-12-30，用户「篇数改由 AI 按任务定」）；/survey depth 说过的照用户的。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { DEPTH_TIERS } = require('../src/deep-research');
const { scopePrompt, parseScope } = require('../src/research-guidance');
const { Settings } = require('../src/settings');
const said = data => '<<<SURVEY_SCOPE_JSON\n' + JSON.stringify(data) + '\nSURVEY_SCOPE_JSON>>>';
const temp = t => { const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'survey-scope-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true })); return dir; };

test('the answer is taken as given; only a runaway count is held back and a missing one filled in', () => {
  assert.deepEqual(parseScope(said({ depth: 'quick', papers: 4, reason: '只查参数' }), DEPTH_TIERS), { depth: 'quick', papers: 4, reason: '只查参数' });
  assert.equal(parseScope(said({ depth: 'deep', papers: 9000 }), DEPTH_TIERS).papers, 100);
  assert.equal(parseScope(said({ depth: 'deep' }), DEPTH_TIERS).papers, 28);
  assert.throws(() => parseScope(said({ depth: 'toString', papers: 4 }), DEPTH_TIERS));
  assert.throws(() => parseScope('随便查查', DEPTH_TIERS));
  assert.match(scopePrompt('读 20 篇看看', DEPTH_TIERS), /读 20 篇看看[\s\S]*照用户说的定/);
});

test('what the old settings page kept no longer decides; /survey depth does, until auto', t => {
  const file = path.join(temp(t), 'settings.json');
  fs.writeFileSync(file, JSON.stringify({ surveyDepth: 'quick', surveyPapers: 12 }));
  const s = new Settings(file);
  assert.equal(s.surveyDepth, null);
  s.setSurveyDepth('deep');
  assert.equal(new Settings(file).surveyDepth, 'deep');
  s.setSurveyDepth('auto');
  assert.equal(new Settings(file).surveyDepth, null);
  assert.throws(() => s.setSurveyDepth('off'), /调研深度/);
});

test('one survey is asked about once: quick skips the deep research, deep uses it; no usable answer means the usual depth, which skips it too (2027-01-02)', async t => {
  const dir = temp(t), folder = path.join(dir, 'project');
  fs.mkdirSync(folder);
  let reply = '', asked = 0;
  const settings = { roles: { plan: 'claude', research: { provider: 'codex', model: 'astra' } }, critics: [], notesVault: () => null, surveyDepth: null, surveyEngine: 'gemini' };
  const b = require('../src/floor-actions').register({ dataDir: dir, handle() {}, projectInfo: () => ({ folder }), backend: () => ({ request: async () => [] }),
    settings, agents: () => ['codex', 'claude'].map(id => ({ id })), critic: p => (p === 'codex' ? 'claude' : 'codex'),
    secretOf: () => null, notify() {}, send() {}, expertServices: { offline: () => false },
    researchInDepth: async () => ({ by: 'gemini', text: '报告', links: [], tried: [] }),
    runAI: async (_, prompt) => { assert.match(prompt, /SURVEY_SCOPE_JSON/); asked++; return { output: reply }; } });
  const [floor] = b.floors.add(folder, [{ template: 'survey' }]);
  const go = async id => {
    b.floors.assign(folder, floor, id); b.documents.create(folder, id, 'survey', '车杆的杆长是多少');
    const s = b.documents.get(id);
    await b.documents.deepResearch(s, new AbortController().signal, () => {}).then(r => { s.result = r; });
    return s;
  };
  reply = said({ depth: 'quick', papers: 5, reason: '只查一个参数' });
  const quick = await go('one');
  assert.equal(quick.result.quick, true);
  assert.deepEqual([b.documents.get('one').scope.depth, b.documents.get('one').scope.papers], ['quick', 5], 'kept on the document');
  await b.documents.deepResearch(quick, new AbortController().signal, () => {});
  assert.equal(asked, 1, 'a retry does not ask again');
  reply = said({ depth: 'deep', papers: 60 });
  assert.equal((await go('two')).result.by, 'gemini');
  reply = '我先看看';
  const odd = await go('three');
  assert.equal(odd.result.quick, true);
  assert.equal(odd.scope, undefined);
  settings.surveyDepth = 'quick';
  const before = asked;
  assert.equal((await go('four')).result.quick, true);
  assert.equal(asked, before, 'the person said it: no AI is asked');
  Object.assign(settings, { surveyDepth: null, surveyEngine: 'papers-only' });
  assert.equal((await go('five')).result.papersOnly, true);
  assert.equal(asked, before, 'no deep research to choose for: the reading step asks');
});

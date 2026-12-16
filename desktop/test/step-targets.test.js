'use strict';
// 2026-12-15 用户：「不能选 swarm 或者 model 的时候全局应用到该代码上面，要细分到某一个步骤」，白板也要看得见。
// /model /effort 指定到某个模块、某一章、研究的某一步（request-tuning.js parts），/swarm 只并行某一步（swarm.js scope），
// 步骤清单一个模块一行并标出这些设定（floor-steps.js），命令块逐级列出能指定的步骤（slash-commands.js next）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const tuning = require('../src/request-tuning');
const slash = require('../src/slash-commands');
const swarm = require('../src/swarm');
const { floorSteps } = require('../src/floor-steps');
const { swarmView } = require('../src/swarm-view');

const OPUS = { provider: 'claude', model: 'opus', label: 'Claude Opus' };
const SOL = { provider: 'codex', model: 'sol', label: 'Codex sol' };

test('a step is named the way people type it: 模块2, M2, 第3章, C3, 改配置, and the half of a module or chapter', () => {
  assert.deepEqual(tuning.parseModel('模块2 opus 做完登录'), { model: OPUS, stage: null, part: 'module:1', text: '做完登录' });
  assert.equal(tuning.parseModel('M3 sol').part, 'module:2');
  assert.equal(tuning.parseModel('模块2 检查 sol').part, 'module:1:check');
  assert.equal(tuning.parseModel('模块2 编写 sol').part, 'module:1');
  assert.equal(tuning.parseModel('第3章 neon').part, 'chapter:2');
  assert.equal(tuning.parseModel('第3章 核稿 sol').part, 'chapter:2:check');
  assert.equal(tuning.parseModel('改配置 opus').part, 'step:change');
  assert.equal(tuning.parseEffort('挑毛病 xhigh').part, 'step:critique');
  assert.equal(tuning.parseEffort('第1章 high').effort, 'high');
  assert.match(tuning.parseModel('模块2 随便').error, /不认识「随便」/);
  assert.match(tuning.parseEffort('模块2 很高').error, /low、medium、high 或 xhigh/);
  assert.equal(tuning.parseModel('模块0 opus').part, undefined, 'modules count from 1');
  // a stage still works as before, and a step never swallows a stage word
  assert.deepEqual(tuning.parseModel('写代码 opus'), { model: OPUS, stage: 'code', text: '' });
  assert.equal(tuning.partName('module:1:check'), '模块 2的检查');
  assert.equal(tuning.partName('step:change'), '「改配置」这一步');
});

test('the step said for wins over the stage, the stage over the whole request; other modules keep the default', () => {
  const entry = { model: SOL, models: { code: { provider: 'antigravity', model: 'gemini-4-neon-high', label: 'Gemini' } }, effort: { code: 'low' },
    parts: { 'module:1': { model: OPUS, effort: 'xhigh' }, 'module:1:check': { effort: 'high' } } };
  assert.deepEqual(tuning.overrideFor(entry, 'code', 'module:1'), { provider: 'claude', model: 'opus', effort: 'xhigh' });
  assert.deepEqual(tuning.overrideFor(entry, 'code', 'module:0'), { provider: 'antigravity', model: 'gemini-4-neon-high', effort: 'low' });
  // module 2's check: only the effort said for it; its model stays with the app's checker (the writer's model does not follow)
  assert.deepEqual(tuning.overrideFor(entry, 'check', 'module:1:check'), { effort: 'high' });
  const run = tuning.tuneRun({ id: 'codex', options: { mode: 'write', stage: 'code', part: 'module:1', model: 'sol' }, entry });
  assert.equal(run.id, 'claude');
  assert.equal(run.options.model, 'opus');
  assert.equal(run.part, 'module:1');
});

test('checks stay independent: a chapter 核稿, a document 核稿 and research 审改动 / 挑毛病 do not follow /model 写稿, 实验 or 全部', () => {
  const entry = { model: OPUS, models: { draft: SOL, experiment: SOL } };
  const at = (step, template) => tuning.tuneRun({ id: 'antigravity', options: { activity: { step } }, entry, template });
  assert.equal(at('2-draft', 'writing').id, 'codex', 'chapter 3 drafting follows 写稿');
  assert.equal(at('2-draft', 'writing').part, 'chapter:2');
  assert.equal(at('2-review', 'writing').id, 'antigravity', 'its 核稿 keeps another AI');
  assert.equal(at('2-review', 'writing').stage, 'check');
  assert.equal(at('review', 'survey').id, 'antigravity');
  assert.equal(at('change', 'research').id, 'codex');
  assert.equal(at('review', 'research').id, 'antigravity');
  assert.equal(at('critique', 'research').id, 'antigravity');
  // …unless the check itself was named
  const named = { parts: { 'chapter:2:check': { model: SOL } } };
  assert.equal(tuning.tuneRun({ id: 'antigravity', options: { activity: { step: '2-review' } }, entry: named, template: 'writing' }).id, 'codex');
});

test('the steps said for are kept, cleaned on reading, and shown on the request tag and each line', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tuning-'));
  const file = path.join(dir, 'request-tuning.json');
  const store = new tuning.TuningStore(file);
  store.set('r1', { model: OPUS, part: 'module:1' });
  store.set('r1', { effort: { stage: null, level: 'high' }, part: 'module:1' });
  store.set('r1', { model: SOL, part: 'module:0:check' });
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  raw.items.r1.parts['module:abc'] = { model: OPUS };
  raw.items.r1.parts['step:nope'] = { effort: 'high' };
  fs.writeFileSync(file, JSON.stringify(raw));
  const again = new tuning.TuningStore(file).get('r1');
  assert.deepEqual(Object.keys(again.parts).sort(), ['module:0:check', 'module:1']);
  assert.deepEqual(again.parts['module:1'], { model: OPUS, effort: 'high' });
  assert.equal(tuning.label(again), '模块 1的检查 · Codex sol，模块 2 · Claude Opus · high');
  assert.deepEqual(tuning.partTags(again), { 'module:0:check': 'Codex sol', 'module:1': 'Claude Opus · high' });
});

test('/swarm can go side by side at one step only, and says when that step is not on the floor', () => {
  assert.deepEqual(slash.swarmArgs('3 分章 把论文写完'), { n: 3, note: null, scope: 'chapters', text: '把论文写完' });
  assert.equal(slash.swarmArgs('多种子').scope, 'seeds');
  assert.equal(slash.swarmArgs('4 全部 写').scope, null);
  assert.equal(slash.swarmArgs('4 全部 写').text, '写');
  assert.equal(slash.expand('/swarm 3 多模块 做登录').swarmScope, 'modules');
  assert.equal(slash.expand('/swarm 3 做登录').swarmScope, undefined);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-'));
  const store = new swarm.SwarmStore(path.join(dir, 'swarm.json'));
  store.set('r1', 3, 1000, 'seeds');
  store.set('r2', 4, 1000);
  const back = new swarm.SwarmStore(path.join(dir, 'swarm.json'));
  assert.equal(back.get('r1'), 3, 'the badge still shows 3');
  assert.equal(back.get('r1', 'seeds'), 3);
  assert.equal(back.get('r1', 'forks'), null, 'a round tries one plan at a time');
  assert.equal(back.get('r2', 'forks'), 4, 'without a step: every step that can');
  assert.equal(back.scope('r1'), 'seeds');
  assert.match(swarm.words({ titles: ['写论文'], n: 3, scope: 'chapters', floors: ['writing'] }), /只并行「论文分章」这一步/);
  assert.match(swarm.words({ titles: ['做登录'], n: 3, scope: 'chapters', floors: ['build'] }), /不在写作层上，用不上这一步/);
  const off = swarmView({ template: 'build', swarm: 3, scope: 'chapters', view: { stage: 'working', total: 3, done: 0 } });
  assert.equal(off.status, 'unsupported');
  assert.match(off.summary, /只并行「论文分章」/);
  assert.equal(swarmView({ template: 'build', swarm: 3, scope: 'modules', view: { stage: 'planning' } }).scope, '开发多模块');
});

test('build: once the work runs, one line per module, who is on it, and what was said for that module', () => {
  const view = { stage: 'working', done: 1, total: 3, modules: [
    { index: 0, name: '记账页面', state: 'done' }, { index: 1, name: '导出 Excel', state: 'waiting' }, { index: 2, name: '统计图', state: 'accepting' }] };
  const s = floorSteps({ template: 'build', rooms: [{ id: 'b1', text: '做个记账工具', view, running: true,
    workerSteps: [{ name: '导出 Excel', module: 1, provider: 'claude', kind: 'write' }], tuningParts: { 'module:1': 'Claude Opus', 'module:1:check': 'Codex sol' } }] });
  assert.deepEqual(s.steps.map(x => x.name), ['写大纲', '你确认大纲', '做模块 1「记账页面」', '做模块 2「导出 Excel」', '做模块 3「统计图」（等你验收）', '放进项目']);
  assert.deepEqual(s.steps.map(x => x.state), ['done', 'done', 'done', 'doing', 'wait', 'todo']);
  assert.equal(s.steps[3].who, 'Claude 在写');
  assert.equal(s.steps[3].tag, 'Claude Opus · 检查 Codex sol');
  assert.equal(s.lead, '正在做模块 2「导出 Excel」，接下来做模块 3「统计图」。');
  assert.deepEqual(s.parts.map(p => p.value), ['模块1', '模块2', '模块3']);
  assert.ok(s.parts.every(p => p.check));
  // before the work starts: the old five lines, and the outline's modules can still be named
  const planned = floorSteps({ template: 'build', rooms: [{ id: 'b2', text: '做个记账工具', view: { stage: 'outline', modules: [{ index: 0, name: '记账页面', state: 'planned' }] } }] });
  assert.equal(planned.steps.length, 5);
  assert.deepEqual(planned.parts.map(p => [p.value, p.note]), [['模块1', '还没开工']]);
});

test('writing chapters and research steps are nameable lines too', () => {
  const paper = floorSteps({ template: 'writing', rooms: [{ id: 'd1', text: '写论文', tuningParts: { 'chapter:1': 'Gemini 4 Neon High' },
    document: { status: 'running', paper: { index: 0, sections: [{ title: '引言' }, { title: '方法' }] } }, running: true }] });
  assert.deepEqual(paper.steps.map(x => x.part || null), ['chapter:0', 'chapter:1', null]);
  assert.equal(paper.steps[1].tag, 'Gemini 4 Neon High');
  assert.deepEqual(paper.parts.map(p => p.value), ['第1章', '第2章']);
  const research = floorSteps({ template: 'research', rooms: [{ id: 'r1', text: '刹车', running: true,
    research: { roadmap: {}, confirmed: true, status: 'running', rounds: [{ n: 1, step: 'change' }] } }] });
  assert.deepEqual(research.parts.map(p => p.value), ['改配置', '审改动', '写结论', '挑毛病']);
  assert.ok(research.parts.every(p => slash.partWord(p.value)), 'every value is a word /model reads back');
});

test('the command picker lists those steps, routes the sentence to their floor, then asks which half and which model', () => {
  const floors = [{ token: '@1F开发层', label: '1F 开发层', template: 'build', parts: [{ value: '模块1', title: '模块 1「记账页面」', note: '在做', check: true }] },
    { token: '@3F写作层', label: '3F 写作层', template: 'writing', parts: [{ value: '第2章', title: '写「方法」', note: '还没做', check: true }] }];
  const top = slash.next('model', '', { floors });
  assert.equal(top.title, '用在哪一环，或具体哪一步');
  const listed = top.items.filter(x => x.part);
  assert.deepEqual(listed.map(x => [x.value, x.at]), [['模块1', '@1F开发层'], ['第2章', '@3F写作层']]);
  assert.match(listed[0].note, /^1F 开发层 · /);
  // said to a floor: only that floor's steps, and the sentence stays with it
  const here = slash.next('model', '', { floors, at: '@1F开发层' }).items.filter(x => x.part);
  assert.deepEqual(here.map(x => [x.value, x.at]), [['模块1', undefined]]);
  assert.deepEqual(slash.next('model', '模块1 ', { floors }).items.slice(0, 2).map(x => x.value), ['编写', '检查']);
  assert.equal(slash.next('model', '模块1 检查 ', { floors }).title, '换成哪个模型');
  assert.equal(slash.next('model', '模块1 检查 sol ', { floors }).items[0].send, true);
  assert.equal(slash.next('model', '改配置 ').title, '换成哪个模型', 'a research step has no halves');
  assert.equal(slash.next('effort', '第2章 ').items[0].value, '编写');
  assert.deepEqual(slash.next('effort', '第2章 核稿 ').items.map(x => x.value), ['low', 'medium', 'high', 'xhigh', 'reset']);
  // /swarm: how many, then which step (the floor said to decides the recommended one), then the request or the one on hand
  assert.equal(slash.next('swarm', '3 ', { floors, at: '@3F写作层' }).items.find(x => x.on).value, '分章');
  assert.equal(slash.next('swarm', '3 ').items.find(x => x.on).value, '全部');
  assert.equal(slash.next('swarm', '3 多种子 ').items[0].send, true);
  assert.equal(slash.next('swarm', '3 多种子 做'), null);
});

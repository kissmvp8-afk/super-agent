'use strict';
// 「/」命令里真要动手的那几条（slash-actions.js）和一条需求的临时设定（request-tuning.js）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const slash = require('../src/slash-commands');
const tuning = require('../src/request-tuning');
const actions = require('../src/slash-actions');

test('the action commands reach the main process with their words; the phone is not offered the board ones', () => {
  assert.deepEqual(slash.expand('/effort 写代码 high 把登录做完'),
    { text: '写代码 high 把登录做完', swarm: null, panel: null, command: 'effort', action: 'effort' });
  assert.equal(slash.expand('/status').action, 'status');
  assert.equal(slash.expand('/pin').panel, 'pin');
  for (const name of ['model', 'effort', 'review', 'research', 'plan', 'rerun', 'pin', 'remember', 'status', 'stop'])
    assert.ok(slash.COMMANDS.some(c => c.name === name), name);
  assert.ok(slash.offered('').some(c => c.kind === 'panel'));
  assert.ok(!slash.offered('', { panels: false }).some(c => c.kind === 'panel'));
  assert.deepEqual(slash.COMMANDS.filter(c => c.go).map(c => c.name).sort(), ['help', 'machine', 'report', 'rerun', 'resume', 'review', 'status', 'stop']);
});

test('/effort and /model read a stage, a level and a model the way people type them', () => {
  assert.deepEqual(tuning.parseEffort('写代码 high 把登录做完'), { stage: 'code', effort: 'high', text: '把登录做完' });
  assert.deepEqual(tuning.parseEffort('high'), { stage: null, effort: 'high', text: '' });
  assert.deepEqual(tuning.parseEffort('检查 max'), { stage: 'check', effort: 'xhigh', text: '' });
  assert.equal(tuning.parseEffort('审稿 低').effort, 'low');
  assert.ok(tuning.parseEffort('写代码 很高').error);
  assert.ok(tuning.parseEffort('').error);
  assert.deepEqual(tuning.parseModel('opus 做登录页').model, { provider: 'claude', model: 'opus', label: 'Claude Opus' });
  assert.equal(tuning.parseModel('opus 做登录页').text, '做登录页');
  assert.equal(tuning.resolveModel('neon').provider, 'antigravity');
  assert.equal(tuning.resolveModel('sol').provider, 'codex');
  assert.equal(tuning.resolveModel('glm-flash').model, 'zhipuai/glm-5.3-flash');
  assert.equal(tuning.resolveModel('deepseek').model, 'deepseek/deepseek-flash');
  assert.equal(tuning.resolveModel('astra-pro-max!'), null);
  assert.match(tuning.parseModel('gpt5000x!').error, /不认识/);
});

test('a tuned run changes only the stage asked for; check and review keep another AI; a resumed session keeps its program', () => {
  const entry = { model: { provider: 'claude', model: 'opus', label: 'Claude Opus' }, effort: { code: 'high', check: 'xhigh' } };
  const write = tuning.tuneRun({ id: 'codex', options: { mode: 'write', stage: 'code', model: 'sol', level: 'normal' }, entry });
  assert.equal(write.id, 'claude');
  assert.equal(write.options.model, 'opus');
  assert.equal(write.options.effort, 'high');
  assert.equal(write.options.level, undefined);
  const check = tuning.tuneRun({ id: 'codex', options: { mode: 'review', stage: 'check', model: 'sol' }, entry });
  assert.equal(check.id, 'codex', 'the checker is not switched to the writer\'s model');
  assert.equal(check.options.effort, 'xhigh');
  const resumed = tuning.tuneRun({ id: 'codex', options: { mode: 'write', stage: 'code', resume: 's1', model: 'sol' }, entry });
  assert.equal(resumed.id, 'codex');
  const away = tuning.tuneRun({ id: 'codex', options: { mode: 'write', stage: 'code', model: 'sol' }, entry, canUse: () => false });
  assert.equal(away.id, 'codex', 'a model whose AI is not connected is left alone');
  assert.equal(away.options.effort, 'high');
  const paper = tuning.tuneRun({ id: 'antigravity', options: { activity: { step: 'paper-review' } }, entry: { effort: { review: 'low' } } });
  assert.equal(paper.stage, 'review');
  assert.equal(paper.options.effort, 'low');
  assert.equal(tuning.tuneRun({ id: 'claude', options: { activity: { step: '2-draft' } }, entry: { effort: { draft: 'high' } }, template: 'writing' }).options.effort, 'high');
  assert.equal(tuning.tuneRun({ id: 'claude', options: { activity: { step: 'x' } }, entry: { effort: { code: 'high' } }, template: null }).options.effort, undefined);
  const preset = tuning.tuneRun({ id: 'codex', options: { stage: 'plan', level: 'hard' }, entry: { model: { provider: 'claude', model: null, label: 'Claude' } },
    presetFor: (p, level) => p + ':' + level });
  assert.equal(preset.options.model, 'claude:hard');
});

test('the tuning store merges, survives a restart and labels the request', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tuning-')), 'request-tuning.json');
  const a = new tuning.TuningStore(file);
  a.set('r1', { effort: { stage: 'code', level: 'high' } });
  a.set('r1', { model: { provider: 'claude', model: 'opus', label: 'Claude Opus' } });
  a.set('r2', { effort: { stage: 'nope', level: 'high' } });
  a.set('r3', { planOnly: true });
  const b = new tuning.TuningStore(file);
  assert.equal(tuning.label(b.get('r1')), 'Claude Opus，写代码 · high');
  assert.equal(b.get('r2'), null);
  assert.equal(tuning.label(b.get('r3')), '只出方案');
});

// A small project for the commands: two floors, a few requests, a coordinator conversation.
function fixture(extra = {}) {
  const messages = [], decisions = [], stops = [], seen = { processTurn: [] };
  const requests = [
    { id: 'b2', text: '做导出 Excel' }, { id: 'r1', text: '训练 CartPole 到 475 分' }, { id: 'b1', text: '做登录页' },
  ];
  const floorOf = { b1: 'f1', b2: 'f1', r1: 'f2' };
  const floors = [
    { id: 'f1', name: '开发层', template: 'build', level: 1, state: 'active', requests: ['b1', 'b2'] },
    { id: 'f2', name: '研究层', template: 'research', level: 2, state: 'active', requests: ['r1'] },
  ];
  const research = {
    state: { rounds: [{ n: 3, title: '加大学习率', step: 'decided' }] }, chosen: null, resumed: 0,
    get: id => (id === 'r1' ? research.state : null), running: () => false,
    choose: (id, pick) => { research.chosen = pick; }, retry: async () => { research.retried = true; }, resume: () => { research.resumed += 1; },
  };
  const tunings = new tuning.TuningStore(path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'tuning-')), 't.json'));
  const deps = {
    projectStore: {
      appendMessage: (folder, m) => { const x = { id: 'm' + messages.length, ...m }; messages.push(x); return x; },
      saveMemory: (folder, { addDecision }) => decisions.push(addDecision),
    },
    send: () => {}, hubView: async () => ({}), appState: () => ({}),
    callIn: async (folder, method) => (method === 'request.list' ? requests.slice() : null),
    openForRouting: (folder, list) => list.filter(r => r.id !== 'b2'),
    floorFor: (folder, id) => floorOf[id],
    building: {
      floors: { list: () => floors, floorOf: (folder, id) => floors.find(f => f.id === floorOf[id]) },
      research, documents: { running: () => false, get: () => null, stop: () => {} },
      stopResearch: (folder, id) => stops.push(id),
    },
    worker: { current: id => (id === 'b1' ? { steps: [] } : null), stop: async id => { stops.push(id); }, workspace: () => ({ files: '/nope' }) },
    submitRequest: async (folder, text, images, floor, words, source, lane, kind) => {
      seen.submitted = { text, floor, kind };
      return { id: 's1', text, place: { floor: 'f3', added: { why: 'x' } } };
    },
    processTurn: async (project, text, images, floor) => {
      seen.processTurn.push({ text, floor });
      requests.unshift({ id: 'n1', text });
      floorOf.n1 = 'f1';
      return { created: { id: 'n1' } };
    },
    tunings, etaOf: async () => null,
    stopWork: { stop: async (_f, { floor }) => { stops.push('stop ' + (floor || 'all')); return { did: true, text: '已停下 ' + floor }; }, resume: async (_f, { floor }) => { stops.push('resume ' + floor); return { did: true, text: '接着做' }; } },
    ...extra,
  };
  return { deps, run: actions.make(deps), messages, decisions, stops, seen, research, tunings, requests };
}
const project = { folder: '/p', name: 'p' };
const go = (f, text, floor = null) => f.run.run(project, slash.expand(text), { floor, images: null, ref: null, attachmentKey: null, raw: text });
const lastSaid = f => f.messages.filter(m => m.role === 'coordinator').at(-1).text;

test('/remember writes a project decision; /remember alone asks what', async () => {
  const f = fixture();
  await go(f, '/remember 注释一律用中文');
  assert.deepEqual(f.decisions, ['注释一律用中文']);
  assert.match(lastSaid(f), /记下了：注释一律用中文/);
  assert.equal(f.messages.find(m => m.role === 'user').text, '/remember 注释一律用中文', 'the command stays in the room as typed');
  await go(f, '/remember');
  assert.equal(f.decisions.length, 1);
  assert.match(lastSaid(f), /记什么/);
});

test('/effort without a request tunes the newest open one on that floor, at its hardest stage', async () => {
  const f = fixture();
  const res = await go(f, '/effort high', 'f2');
  assert.deepEqual(res.tuned.requests, ['r1']);
  assert.deepEqual(f.tunings.get('r1').effort, { experiment: 'high' });
  assert.match(lastSaid(f), /「实验」这一环改成 high/);
  await go(f, '/effort 检查 xhigh');
  assert.deepEqual(f.tunings.get('r1').effort, { experiment: 'high', check: 'xhigh' }, 'no floor: the newest open request of the project');
  await go(f, '/effort 很高');
  assert.match(lastSaid(f), /low、medium、high 或 xhigh/);
});

test('/model and /plan with a request hand the words to the 总管 and tag what it made', async () => {
  const f = fixture();
  await go(f, '/model opus 做个设置页', 'f1');
  assert.deepEqual(f.seen.processTurn, [{ text: '做个设置页', floor: 'f1' }]);
  assert.equal(f.tunings.get('n1').model.label, 'Claude Opus');
  assert.match(lastSaid(f), /改用 Claude Opus/);
  const g = fixture();
  await go(g, '/plan 加一个导入功能');
  assert.equal(g.tunings.get('n1').planOnly, true);
  await go(g, '/plan');
  assert.match(lastSaid(g), /在 \/plan 后面写要做的事/);
});

test('a tuned sentence that waits on 新开还是补充 is adopted by the request made from the answer', async () => {
  const f = fixture({ processTurn: async () => ({ reply: { id: 'ask' } }) });
  const res = await go(f, '/effort 写代码 low 改个文案');
  assert.equal(res.tuned.waiting, true);
  assert.deepEqual(f.run.adopt('/p', 'x9').effort, { code: 'low' });
  assert.equal(f.run.adopt('/p', 'x10'), null, 'only once');
});

test('/research files the ask on the survey floor; /stop and /resume go through stop-work.js; /status counts each floor', async () => {
  const f = fixture();
  const res = await go(f, '/research 选哪个向量数据库');
  assert.deepEqual(f.seen.submitted, { text: '选哪个向量数据库', floor: null, kind: 'survey' });
  assert.equal(res.created.id, 's1');
  assert.match(lastSaid(f), /查完带出处交一份结论/);
  await go(f, '/stop');
  await go(f, '/stop', 'f2');
  assert.equal(lastSaid(f), '已停下 f2');
  await go(f, '/resume', 'f2');
  assert.deepEqual(f.stops, ['stop all', 'stop f2', 'resume f2'], 'the same as saying 停下 / 继续 (stop-work.js)');
  f.tunings.set('b1', { effort: { stage: 'code', level: 'high' } });
  await go(f, '/status');
  const said = lastSaid(f);
  assert.match(said, /2 楼「研究层」：在做 1 件/);
  assert.match(said, /1 楼「开发层」：在做 1 件，眼下是「做登录页」（写代码 · high）/);
  assert.ok(said.indexOf('2 楼') < said.indexOf('1 楼'), 'top floor first, as the building is drawn');
});

test('/rerun replays a finished round on a fresh seed, retries a stuck one, and says when there is nothing to rerun', async () => {
  const f = fixture();
  await go(f, '/rerun');
  assert.equal(f.research.chosen.newSeed, true);
  assert.match(f.research.chosen.what, /第 3 轮/);
  assert.equal(f.research.resumed, 1);
  assert.match(lastSaid(f), /换一个新种子再跑一次/);
  f.research.state.rounds[0].step = 'stuck';
  await go(f, '/rerun');
  assert.equal(f.research.retried, true);
  await go(f, '/rerun', 'f1');
  assert.match(lastSaid(f), /只用在研究层/);
});

test('options come level by level: /model stage → model, /effort stage → level, /stop which floor', () => {
  const floors = [{ token: '@2F研究层', label: '2F 研究层', template: 'research' }, { token: '@1F开发层', label: '1F 开发层', template: 'build' },
    { token: '@3F调研层', label: '3F 调研层', template: 'survey' }];
  const m0 = slash.next('model', '');
  assert.equal(m0.title, '用在哪一环');
  assert.deepEqual(m0.items.map(x => x.value), ['全部', '规划', '精读', '写代码', '检查', '实验', '挑毛病', '写稿', '审稿', '看成品', 'reset']);
  assert.equal(slash.next('model', '写').items.length, 2, '写代码 and 写稿 while 写 is typed');
  assert.equal(slash.next('model', '写代码 ').title, '换成哪个模型');
  assert.deepEqual(slash.next('model', '写代码 op').items.map(x => x.value), ['opus']);
  assert.equal(slash.next('model', '写代码 opus ').items[0].send, true, '就管手上那条 sends at once');
  assert.equal(slash.next('model', '写代码 opus 做登'), null, 'writing the request closes the options');
  assert.equal(slash.next('model', 'opus ').items[0].send, true, 'a model typed first is the whole request');
  assert.deepEqual(slash.next('effort', '默认 ').items.map(x => x.value), ['low', 'medium', 'high', 'xhigh', 'reset']);
  assert.equal(slash.next('effort', '').items.find(x => x.on).value, '默认');
  assert.equal(slash.next('swarm', '').items.find(x => x.on).value, String(slash.SWARM_DEFAULT));
  assert.ok(slash.next('rerun', '').items.every(x => x.send));
  const stop = slash.next('stop', '', { floors });
  assert.deepEqual(stop.items.map(x => x.at), ['', '@2F研究层', '@1F开发层', '@3F调研层']);
  assert.deepEqual(slash.next('review', '', { floors }).items.map(x => x.at), ['', '@2F研究层', '@1F开发层'], 'floors that have code, roadmap or paper to review');
  assert.equal(slash.next('remember', ''), null, 'free words: no options');
  assert.equal(slash.next('stop', '整个').items[0].title, '整个项目');
  assert.equal(slash.next('stop', '随便写'), null);
});

test('/model with a stage changes only that stage, check and review included; 默认 is the hardest stage for /effort', async () => {
  assert.deepEqual(tuning.parseModel('写代码 opus 做登录页'), { model: { provider: 'claude', model: 'opus', label: 'Claude Opus' }, stage: 'code', text: '做登录页' });
  assert.equal(tuning.parseModel('全部 sol').stage, null);
  assert.equal(tuning.parseModel('全部 sol').model.provider, 'codex');
  assert.deepEqual(tuning.parseEffort('默认 high 做'), { stage: null, effort: 'high', text: '做' });
  const entry = { models: { check: { provider: 'antigravity', model: 'gemini-4-neon-high', label: 'Gemini 4 Neon' } } };
  assert.equal(tuning.tuneRun({ id: 'claude', options: { mode: 'review', stage: 'check' }, entry }).id, 'antigravity');
  assert.equal(tuning.tuneRun({ id: 'claude', options: { mode: 'write', stage: 'code', model: 'sonnet' }, entry }).id, 'claude');
  const f = fixture();
  await go(f, '/model 检查 neon');
  assert.equal(f.tunings.get('r1').models.check.label, 'Gemini 4 Neon High');
  assert.equal(f.tunings.get('r1').model, undefined);
  assert.match(lastSaid(f), /「检查」这一环改用 Gemini 4 Neon High/);
  assert.equal(tuning.label(f.tunings.get('r1')), '检查 · Gemini 4 Neon High');
});

test('/rerun 换种子 and /rerun 卡住的那步 do only what they say', async () => {
  const f = fixture();
  await go(f, '/rerun 卡住的那步');
  assert.match(lastSaid(f), /没有卡住的步骤/);
  assert.equal(f.research.chosen, null);
  await go(f, '/rerun 换种子');
  assert.equal(f.research.chosen.newSeed, true);
  f.research.state.rounds[0].step = 'stuck';
  await go(f, '/rerun 换种子');
  assert.match(lastSaid(f), /先「\/rerun 卡住的那步」/);
  assert.equal(f.research.retried, undefined);
});

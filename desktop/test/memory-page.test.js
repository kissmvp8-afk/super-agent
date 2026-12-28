'use strict';
// Memory 页（src/memory-page.js）: everything kept about what the user likes in one view, each forgotten from there, and a new one taken back.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Memory } = require('../src/memory');
const { HabitStore } = require('../src/habits');
const { ModelChoices } = require('../src/model-choices');
const { PermitStore } = require('../src/permits');
const { Experts } = require('../src/experts');
const DecisionLog = require('../src/decision-log');
const MemoryPage = require('../src/memory-page');
const Page = require('../src/renderer/memory-page');

function setup() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'memory-page-'));
  let t = Date.now();
  const now = () => (t += 1000);
  const calls = {}, sent = [];
  const s = { dir, memory: new Memory(path.join(dir, 'memory.json'), { now }), habitStore: new HabitStore(path.join(dir, 'habits.json')),
    modelChoices: new ModelChoices(path.join(dir, 'choices.json'), { now }), permits: new PermitStore(path.join(dir, 'permits.json'), { now }),
    decisionLog: DecisionLog.create({ file: path.join(dir, 'decisions.json'), now }), experts: new Experts(path.join(dir, 'experts.json')) };
  const page = MemoryPage.register({ ...s, handle: (name, fn) => { calls[name] = fn; }, send: (name, m) => sent.push([name, m]), names: () => ({ claude: 'Claude' }) });
  return { ...s, page, sent, call: (name, arg) => calls[name](arg) };
}

test('what is said is counted, a rule keeps its count, and forgetting removes the words themselves from the disk', async () => {
  const s = setup();
  s.habitStore.note('金额要保留两位小数', 'adopt', 'r1');
  s.habitStore.note('金额少了一位，要保留两位小数', 'reject', 'r2');
  s.habitStore.note('按钮再大一点', 'reject', 'r2');
  s.habitStore.keep('金额要保留两位小数');
  assert.deepEqual((await s.call('memory:page')).said.map(x => [x.text, x.rule, x.times]), [['金额要保留两位小数', true, 2], ['按钮再大一点', false, 1]]);
  let v = await s.call('memory:page-forget', { type: 'said', text: '按钮再大一点' });
  assert.equal(v.said.length, 1);
  v = await s.call('memory:page-forget', { type: 'said', text: '金额要保留两位小数' });
  assert.deepEqual(v.said, []);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(s.dir, 'habits.json'), 'utf8')), { notes: [], rules: [], dismissed: [] });
});

test('a changed AI shows from the first change, and forgetting it goes back to the public table', async () => {
  const s = setup();
  const before = s.modelChoices.score('write', 'ui', 'codex');
  s.modelChoices.record({ role: 'write', kind: 'ui', from: { provider: 'claude', model: 'opus' }, to: { provider: 'codex', model: null } });
  s.modelChoices.record({ role: 'review', effort: 'high' });
  const cells = (await s.call('memory:page')).choices;
  assert.deepEqual(cells.map(c => [c.role, c.kind, c.from, c.to, c.effort, c.changes]), [['review', null, null, null, 'high', 1], ['write', 'ui', 'claude', 'codex', null, 1]]);
  const v = await s.call('memory:page-forget', { type: 'choice', role: 'write', kind: 'ui' });
  assert.deepEqual(v.choices.map(c => c.role), ['review'], 'only that job and kind');
  assert.equal(s.modelChoices.score('write', 'ui', 'codex'), before);
});

test('answered cards: yes and no by the button that says no, also for answers kept before that was known', async () => {
  const s = setup();
  s.decisionLog.add('/p/a', { message: '放进项目？', buttons: ['放进去', '先不了'], defaultId: 1, cancelId: 1 }, 0);
  s.decisionLog.add('/p/b', { message: '合并？', buttons: ['合并', '先不了'], defaultId: 1 }, 1);
  const rows = (await s.call('memory:page')).decisions;
  assert.deepEqual(rows.map(d => [d.project, d.answer, d.yes]), [['b', '先不了', false], ['a', '放进去', true]]);
  const v = await s.call('memory:page-forget', { type: 'decision', folder: '/p/b', at: rows[0].at });
  assert.deepEqual(v.decisions.map(d => d.project), ['a']);
  assert.deepEqual(s.decisionLog.list('/p/b'), []);
});

test('a look learned without a question is said once, and taking it back returns the colour it replaced', async () => {
  const s = setup();
  s.memory.noteRequest('做一个红色的网站');
  s.memory.noteRequest('做一个蓝色的记账工具，用 React');
  assert.deepEqual(s.sent.map(([n, m]) => [n, m.words]), [['memory:learned', '记下了：红色系'], ['memory:learned', '记下了：React、蓝色系']]);
  s.memory.noteRequest('还是蓝色的');
  assert.equal(s.sent.length, 2, 'nothing new, nothing said');
  assert.equal(await s.call('memory:undo', s.sent[1][1].id), true);
  assert.deepEqual((await s.call('memory:page')).looks.map(l => l.text), ['红色系']);
  assert.equal(await s.call('memory:undo', s.sent[1][1].id), false, 'only once');
});

test('what no longer asks is said, taken back or stopped from the page', async () => {
  const s = setup();
  let learned = null;
  for (let i = 0; i < 3; i++) learned = s.permits.record('apply', '/p/a', 'r' + i, true, '放进项目').learned;
  s.page.allowed(learned);
  assert.equal(s.sent[0][1].words, '以后不再问你：把做好的东西放进项目文件夹');
  const [rule] = (await s.call('memory:page')).allows;
  assert.equal(rule.project, 'a');
  assert.deepEqual((await s.call('memory:page-forget', { type: 'allow', id: rule.id })).allows, []);
  assert.equal(s.permits.decide('apply', '/p/a').ask, true);
});

test('a taste for an occasion is shown once and stays forgotten after the notes are written again', async () => {
  const s = setup();
  const id = s.experts.ids()[0];
  s.experts.seat('/p/a', 'r1', id);
  s.experts.rememberTaste(id, '场合：活动海报 · 大胆 · 用于：春日市集');
  assert.deepEqual((await s.call('memory:page')).scenes, [{ scene: '活动海报', text: '大胆', projects: ['春日市集'] }]);
  const vault = path.join(s.dir, 'vault');
  fs.mkdirSync(vault);
  s.experts.sync(vault, [id]);
  assert.equal(s.experts.learnedTastes().length, 1);
  assert.deepEqual((await s.call('memory:page-forget', { type: 'scene', scene: '活动海报', text: '大胆' })).scenes, []);
  s.experts.sync(vault, [id]);
  assert.deepEqual(s.experts.learnedTastes(), []);
});

test('an unknown kind is refused', async () => {
  await assert.rejects(setup().call('memory:page-forget', { type: 'constructor' }), /refused/);
});

test('the sample is drawn from the words', () => {
  assert.deepEqual(Page.styleOf([{ text: '蓝色系' }, { text: '深色界面' }, { text: '手机上也要好用' }]),
    { hue: '#2f6db5', dark: true, round: false, serif: false, big: false, airy: false, bold: false, phone: true });
  assert.deepEqual([Page.shapeOf('活动海报'), Page.shapeOf('论文写作'), Page.shapeOf('')], ['poster', 'paper', 'app']);
});

test('撤回过期的偏好不会复活与最新选择冲突的旧颜色', async t => {
  const s = setup();
  t.after(() => fs.rmSync(s.dir, { recursive: true, force: true }));
  const colour = text => ({ kind: 'colour', text });
  s.memory.learn([colour('红色系')], 'request');
  s.memory.learn([colour('蓝色系'), { kind: 'tech', text: 'React' }], 'request');
  s.memory.learn([colour('绿色系')], 'request');
  assert.equal(await s.call('memory:undo', s.sent[1][1].id), true, 'only React can still be taken back');
  assert.deepEqual(s.memory.list().map(i => i.text), ['绿色系']);
  assert.equal(await s.call('memory:undo', s.sent[0][1].id), false);
  assert.deepEqual(new Memory(path.join(s.dir, 'memory.json')).list().map(i => i.text), ['绿色系']);
});

test('写入失败不能假装忘掉，恢复写入后仍能重试原来的撤回', async t => {
  const s = setup();
  t.after(() => fs.rmSync(s.dir, { recursive: true, force: true }));
  const file = s.memory.file, lesson = '导出 CSV 必须加 UTF-8 BOM 否则 Excel 乱码';
  s.memory.noteGotcha('/p', lesson);
  s.memory.learn([{ kind: 'tech', text: 'React' }], 'request');
  const id = s.sent.at(-1)[1].id;
  s.memory.file = path.join(file, 'blocked.json'); // the parent is a file
  assert.throws(() => s.memory.forgetGotcha('/p', lesson), /原记录已保留/);
  assert.throws(() => s.memory.forget('React'), /原记录已保留/);
  await assert.rejects(s.call('memory:undo', id), /原记录已保留/);
  assert.deepEqual(s.memory.list(), new Memory(file).list());
  assert.deepEqual(s.memory.listGotchas('/p'), new Memory(file).listGotchas('/p'));
  s.memory.file = file;
  assert.equal(await s.call('memory:undo', id), true);
  assert.deepEqual(new Memory(file).list(), []);
});

'use strict';
// 项目总管熟悉软件全部功能（2026-12-18 用户：「项目总管应该要对我们软件所拥有的功能十分熟悉，能根据用户要求充分发挥我们软件的优势」）：
// roles/features.md + 从 slash-commands.js 现生成的命令速查进两位总管的提示词。同日用户：要用户拿主意时给选择题（选项、后果、推荐和理由），
// 不让用户填空（coordinator-choice.js）；选项可以是一条 / 命令，点了就执行。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const featureGuide = require('../src/feature-guide');
const slashCommands = require('../src/slash-commands');
const coordinator = require('../src/coordinator');
const { role } = require('../src/roles');
const { ProjectStore } = require('../src/project-store');
const coordinatorChoice = require('../src/coordinator-choice');

test('the guide names every command in the menu, so a new command needs no edit here', () => {
  const guide = featureGuide.guide();
  for (const c of slashCommands.COMMANDS) {
    if (c.short) assert.doesNotMatch(featureGuide.cheatSheet(), new RegExp('/' + c.name + ' ' + c.title), c.name + ' is a short way of writing another');
    else if (c.kind === 'panel') assert.doesNotMatch(featureGuide.cheatSheet(), new RegExp('/' + c.name + ' '), c.name + ' opens locally');
    else assert.match(guide, new RegExp('/' + c.name + ' ' + c.title), c.name);
  }
  assert.match(featureGuide.cheatSheet(), /\/settings 设置.*［仅电脑］/);
});

test('the handbook covers each kind of floor and the ways to go faster, better or cheaper', () => {
  const text = role('features');
  assert.doesNotMatch(text, /<!--|feature-guide\.js/, 'the editor note never reaches the model');
  for (const word of ['开发层', '调研层', '研究层', '写作层', '运营层', '设计稿', '/swarm', '/model', '/effort', '托管', '导图', '手机', '专家', 'GitHub'])
    assert.ok(text.includes(word), word);
});

test('both places the project coordinator speaks from carry the handbook', () => {
  const prompt = coordinator.coordinatorPrompt({ projectName: '测试', rollingContext: '', userMessage: '这批结果稳不稳？' });
  assert.ok(prompt.includes(featureGuide.guide()));
});

test('a choice is a real question: 2–4 different options, each with what it leads to, and a recommendation', () => {
  assert.equal(coordinatorChoice.clean(null), null);
  assert.equal(coordinatorChoice.clean({ question: '要补跑吗', options: [{ label: '补跑' }] }), null, 'one option is no choice');
  const c = coordinatorChoice.clean({ question: '第 3 组只跑了一个种子，要补跑再写吗？', recommended: 0, why: '差异可能是碰巧的',
    options: [
      { label: '补跑 3 个种子', consequence: '多花约 2 小时，结论站得住', say: '/rerun 换种子' },
      { label: '先写成初步结果', consequence: '今天就能写，但要注明只跑了一次', say: 'rm -rf /' },
      { label: '先写成初步结果', consequence: '重复的不算' },
      { label: '打开白板', say: '/board' },
      { label: '不写这组' }, { label: '第五个' },
    ] });
  assert.deepEqual(c.options.map(o => o.label), ['补跑 3 个种子', '先写成初步结果', '打开白板', '不写这组']);
  assert.equal(c.options[0].say, '/rerun 换种子', 'a command the app knows runs when pressed');
  assert.equal(c.options[1].say, '我选「先写成初步结果」', 'anything else is just the pick in words');
  assert.equal(c.options[2].say, '我选「打开白板」', 'a desktop panel is not run from the conversation');
  assert.equal(c.recommended, 0);
  assert.equal(coordinatorChoice.clean({ question: 'q', recommended: 9, options: [{ label: 'a' }, { label: 'b' }] }).recommended, null);
});

test('the coordinator asks with a choice card, and the pressed option comes back with its question', t => {
  const prompt = coordinator.coordinatorPrompt({ projectName: '测试', rollingContext: '', userMessage: '这批结果能直接写进论文吗？' });
  assert.match(prompt, /选择题/);
  assert.match(prompt, /"choice"/);
  const out = '<<<REPLY\n先别急，第 3 组只跑了一个种子。\nREPLY>>>\n<<<COORD_JSON\n' + JSON.stringify({ action: 'answer', choice: {
    question: '要补跑再写吗？', recommended: 0, why: '差异可能是碰巧的',
    options: [{ label: '补跑 3 个种子', consequence: '多花约 2 小时', say: '/rerun 换种子' }, { label: '先写成初步结果', consequence: '要注明只跑了一次' }] } }) + '\nCOORD_JSON>>>';
  const d = coordinator.parseCoordinatorOutput(out);
  assert.equal(d.choice.options.length, 2);
  assert.equal(coordinator.parseCoordinatorOutput('<<<COORD_JSON\n{"action":"answer","reply":"好"}\nCOORD_JSON>>>').choice, null);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-guide-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ProjectStore(path.join(dir, 'coord.json'));
  const m = store.appendMessage('/p', { role: 'coordinator', kind: 'answer', text: d.reply, choice: d.choice });
  assert.equal(m.choice.options[1].say, '我选「先写成初步结果」');
  assert.equal(store.appendMessage('/p', { role: 'user', text: 'x', choice: d.choice }).choice, undefined, 'only the 总管 asks');
  assert.equal(store.appendMessage('/p', { role: 'coordinator', text: 'y', choice: { question: 'q', options: [] } }).choice, undefined);

  const messages = store.get('/p').messages;
  assert.equal(coordinatorChoice.pick(messages, '随便说一句'), null);
  const hit = coordinatorChoice.pick(messages, '我选「先写成初步结果」');
  assert.equal(hit.message.id, m.id);
  assert.equal(hit.index, 1);
  assert.equal(coordinatorChoice.words(hit.message.choice, hit.index), '关于「要补跑再写吗？」，我选「先写成初步结果」（要注明只跑了一次）。');
  assert.ok(store.answerChoice('/p', m.id, 1));
  assert.equal(store.answerChoice('/p', m.id, 0), false, 'answered once');
  assert.equal(coordinatorChoice.pick(store.get('/p').messages, '我选「先写成初步结果」'), null, 'an answered card takes no second pick');
  // the tick survives a restart
  const again = new ProjectStore(path.join(dir, 'coord.json'));
  assert.equal(again.get('/p').messages.find(x => x.id === m.id).choiceAnswered, 1);
});

test('both 总管 roles ask with choices and carry the handbook', () => {
  for (const name of ['project', 'district']) assert.match(role(name), /选/, name);
  assert.match(role('project'), /选择题/);
  assert.match(role('district'), /推荐/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'idea-guide.js'), 'utf8');
  assert.equal((src.match(/role\('features'\)/g) || []).length, 2);
});

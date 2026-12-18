'use strict';
// 项目总管熟悉软件全部功能（2026-12-18 用户：「项目总管应该要对我们软件所拥有的功能十分熟悉，能根据用户要求充分发挥我们软件的优势」）：
// roles/features.md + 从 slash-commands.js 现生成的命令速查进总管提示词；总管可以备 0–2 条 / 命令，挂在回答下面一点就填进输入框。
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

test('the guide names every command the person can type, so a new command needs no edit here', () => {
  const guide = featureGuide.guide();
  for (const c of slashCommands.COMMANDS) {
    if (c.kind === 'panel') assert.doesNotMatch(featureGuide.cheatSheet(), new RegExp('/' + c.name + ' '), c.name + ' opens locally');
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
  assert.match(prompt, /"commands"/);
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'idea-guide.js'), 'utf8');
  assert.match(src, /role\('features'\)/);
});

test('only commands the app knows become buttons: two at most, no panels, no repeats', () => {
  assert.deepEqual(featureGuide.commandOffers(null), []);
  const got = featureGuide.commandOffers([
    '/swarm 3 多种子 复现第3组', { text: '／rerun 换种子' }, '/swarm 3 多种子 复现第3组', '/exp ablation',
  ]);
  assert.deepEqual(got.map(c => c.text), ['/swarm 3 多种子 复现第3组', '/rerun 换种子']);
  assert.equal(got[0].command, 'swarm');
  assert.equal(got[0].title, '子代理同时干');
  assert.deepEqual(featureGuide.commandOffers(['/nope 1', 'swarm 3', '/board', '/pin', 42, {}]), []);
  assert.deepEqual(featureGuide.commandOffers(['/settings']).map(c => c.desktopOnly), [true]);
  assert.ok(featureGuide.commandOffers(['/plan ' + 'x'.repeat(500)])[0].text.length <= 160);
});

test('the coordinator answer carries its commands and the conversation keeps them', t => {
  const out = '<<<REPLY\n只跑了一个种子，我建议多跑几个再下结论。\nREPLY>>>\n<<<COORD_JSON\n'
    + JSON.stringify({ action: 'answer', commands: ['/rerun 换种子', '/board'] }) + '\nCOORD_JSON>>>';
  const d = coordinator.parseCoordinatorOutput(out);
  assert.equal(d.reply, '只跑了一个种子，我建议多跑几个再下结论。');
  assert.deepEqual(d.commands.map(c => c.text), ['/rerun 换种子']);
  assert.deepEqual(coordinator.parseCoordinatorOutput('<<<COORD_JSON\n{"action":"answer","reply":"好"}\nCOORD_JSON>>>').commands, []);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'feature-guide-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ProjectStore(path.join(dir, 'coord.json'));
  const m = store.appendMessage('/p', { role: 'coordinator', kind: 'answer', text: '多跑几个种子吧。', commandOffers: d.commands });
  assert.deepEqual(m.commandOffers.map(c => c.text), ['/rerun 换种子']);
  // a hand-made entry is checked again before it is kept
  const forged = store.appendMessage('/p', { role: 'coordinator', kind: 'answer', text: '好。', commandOffers: [{ text: 'rm -rf /' }] });
  assert.equal(forged.commandOffers, undefined);
});

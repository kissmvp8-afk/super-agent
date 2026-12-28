'use strict';
// 一句话里有几件事、各放哪一层（request-split.js）：AI 拆、关键词兜底只有一个先后顺序、按 AI 说的层放，楼里没有就加一层。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const split = require('../src/request-split');
const { floorForWords, neededFloor } = require('../src/floor-actions');
const coordinator = require('../src/coordinator');

const floor = (id, template, state = 'active') => ({ id, template, state, requests: [] });

test('the keywords have one order: writing, then survey, then research, for finding a floor and for adding one', () => {
  assert.equal(split.kindOf('把实验结果写成论文的摘要'), 'writing');
  assert.equal(split.kindOf('调研一下奖励函数怎么设计'), 'survey');
  assert.equal(split.kindOf('再跑一轮训练'), 'research');
  assert.equal(split.kindOf('加一个导出按钮'), null);
  assert.deepEqual(split.kindsOf('调研相关文献，跑消融实验，然后撰写论文'), ['writing', 'survey', 'research']);
  // 以前：已有层里找先看调研，新建层先看写作，同一句话会落到不同的层
  const both = '调研一下相关文献，再把结论撰写成综述的一章';
  const building = [floor('b', 'build'), floor('s', 'survey'), floor('w', 'writing')];
  assert.equal(floorForWords(building, both).template, neededFloor(both).template);
  assert.equal(neededFloor(both).template, 'writing');
});

test('words that name a kind the building lacks leave the floor to be added, not to the active floor of another kind', () => {
  const building = [floor('r', 'research')];   // a research building with no build floor and no survey floor
  assert.equal(floorForWords(building, '调研一下四足机器人步态的相关工作'), null);
  assert.equal(neededFloor('调研一下四足机器人步态的相关工作').template, 'survey');
  assert.equal(floorForWords(building, '整理一下进度').id, 'r');
});

test('the project coordinator is asked for a floor per task, and its answer keeps it', () => {
  const prompt = coordinator.coordinatorPrompt({ projectName: 'p', rollingContext: '', userMessage: '调研竞品再做个页面', proposeFirst: false });
  assert.match(prompt, /survey 调研层/);
  const parsed = coordinator.parseCoordinatorOutput('<<<COORD_JSON\n' + JSON.stringify({ action: 'propose', reply: '拆成两条',
    suggestions: [{ title: 'a', text: '调研竞品', mode: 'plan', floor: 'survey' }, { title: 'b', text: '做个页面', mode: 'plan', floor: 'x' }],
    floor: 'writing' }) + '\nCOORD_JSON>>>');
  assert.equal(parsed.suggestions[0].floor, 'survey');
  assert.equal(parsed.suggestions[1].floor, undefined);
  assert.equal(parsed.floor, 'writing');
});

test('placed(): the AI\'s kind wins over the words, a missing floor is added, and "build" stays on the build floor', async t => {
  const { Research } = require('../src/research');
  const { Documents } = require('../src/documents');
  const { Takeover } = require('../src/takeover');
  t.mock.method(Research.prototype, 'start', async () => {});
  t.mock.method(Documents.prototype, 'start', async () => {});
  t.mock.method(Takeover.prototype, 'preview', async () => ({}));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'split-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'proj');
  fs.mkdirSync(folder);
  const ids = [];
  const building = require('../src/floor-actions').register({ handle() {}, dataDir: dir, projectInfo: () => ({ folder }),
    settings: { roles: {}, projects: [], notesVault: () => null }, agents: () => [], send() {}, notify() {},
    backend: () => ({ request: async () => ids.map(id => ({ id })) }) });
  const put = async (id, text, kind) => { ids.push(id); return building.placed(folder, { id, text }, null, text, kind); };

  // words say research (训练), the AI says survey: the survey floor is added and takes it
  const a = await put('r1', '看看别人怎么训练四足机器人的步态', 'survey');
  assert.equal(a.template, 'survey');
  assert.equal(a.added.name, '调研层');
  // the same kind again: the floor is reused, not added twice
  const b = await put('r2', '再比较两种步态方案', 'survey');
  assert.equal(b.floor, a.floor);
  assert.equal(b.added, undefined);
  // the AI says build although the words say 实验: plain building work
  const c = await put('r3', '给实验结果页加一个导出按钮', 'build');
  assert.equal(c.template, 'build');
  assert.equal(c.floor, null);
  // no AI judgement: the keywords, in the one order (writing before survey)
  const d = await put('r4', '把调研结论撰写成论文的一章', null);
  assert.equal(d.template, 'writing');
  assert.equal(d.added.name, '写作层');
  const kinds = building.floors.data.projects[folder].floors.map(f => f.template).sort();
  assert.deepEqual(kinds, ['survey', 'writing']);
});

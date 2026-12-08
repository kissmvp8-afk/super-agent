'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Experts, profile, selectKnowledge } = require('../src/experts');
const { RESEARCH_EXPERT_SEEDS: seeds } = require('../src/research-experts-seeds');
const { pack } = require('../src/expert-public');
const tastes = require('../src/expert-tastes');

const residents = {
  survey: ['survey-sources', 'research-integrity-ai'],
  research: ['research-design-stats', 'experiment-rigor', 'research-integrity-ai'],
  writing: ['research-integrity-ai', 'paper-standards'],
};
const specialists = ['peer-review-rebuttal', 'scientific-figures', 'ml-leakage-benchmark',
  'systematic-review-meta', 'reward-design', 'biomed-clinical', 'llm-top-venue', 'qualitative-social'];
const legacy = {
  'survey-sources': '调研取证', 'experiment-rigor': '实验严谨性',
  'reward-design': '强化学习奖励设计', 'paper-standards': '论文规范',
};

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-research-experts-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = path.join(dir, 'experts.json');
  const vault = path.join(dir, 'vault');
  fs.mkdirSync(vault);
  return { store, vault, experts: new Experts(store) };
}

test('the thirteen reviewed profiles retain their IDs and note paths and fit the public format', () => {
  const expected = new Set([...Object.values(residents).flat(), ...specialists]);
  assert.ok(Object.isFrozen(seeds));
  assert.equal(seeds.length, 13);
  assert.deepEqual(new Set(seeds.map(p => p.id)), expected);
  for (const p of seeds) {
    if (legacy[p.id]) assert.equal(p.name, legacy[p.id]);
    assert.equal(p.knowledge.length, 8);
    const checked = profile(p);
    assert.deepEqual(checked.checks, p.checks);
    assert.deepEqual(checked.knowledge, p.knowledge);
    const published = pack({ ...checked, used: 0, blocked: 0 }, { series: '0123456789abcdef', version: 1, author: 'tester' });
    assert.ok(published.prompt.length <= 4000);
    assert.deepEqual(checked.tastes, []);
    assert.deepEqual(tastes.choose(checked.tastes, '测试', '项目'), {});
  }
});

test('exactly seven original criteria bind machine evidence, and human red lines remain visible', () => {
  const expected = [
    ['survey-sources', 'must', '列出至少两个可比较的方案及可核查的出处', 'options'],
    ['experiment-rigor', 'must', '指标来自实际完成的评估', 'measured'],
    ['experiment-rigor', 'advice', '保留基线或对照组', 'baseline'],
    ['experiment-rigor', 'advice', '用多个随机种子复核结论', 'seeds'],
    ['reward-design', 'must', '提供奖励指标或训练曲线', 'reward'],
    ['reward-design', 'advice', '把奖励变化与任务指标一起比较', 'comparison'],
    ['paper-standards', 'must', '结论标明出处，交由另一家 AI 核查', 'sources'],
  ];
  const bound = [];
  for (const p of seeds) {
    assert.ok(p.checks.some(c => c.text.startsWith('【硬红线】')));
    for (const c of p.checks) {
      if (c.rule) bound.push([p.id, c.level, c.text, c.rule]);
      else assert.equal(c.level, 'advice');
    }
  }
  assert.deepEqual(bound.sort(), expected.sort());
});

test('five resident experts follow their floor and eight specialists require both template and topic', t => {
  const { experts } = fixture(t);
  for (const [floor, ids] of Object.entries(residents)) {
    const hits = experts.match('project', 'r', floor, '例行事项').map(p => p.id);
    assert.deepEqual(hits.filter(id => seeds.some(p => p.id === id)).sort(), [...ids].sort());
    for (const id of specialists) {
      const p = experts.get(id);
      const hit = experts.match('project', 'r', floor, p.triggers[0]).some(m => m.id === id);
      assert.equal(hit, p.templates.includes(floor), id + ' ' + floor);
    }
    const evidence = { options: 2, sources: ['文献'], measured: true, independent: true, baseline: true, seeds: 3 };
    assert.deepEqual(experts.inspect({ folder: 'project', request: 'r', template: floor, goal: '例行事项',
      scope: 's', attempt: 1, evidence }).problems, []);
  }
});

test('early matching knowledge reaches the prompt while the two most recent lessons stay pinned', t => {
  const { experts } = fixture(t);
  for (const [id, goal, index] of [['survey-sources', 'FINER', 0], ['survey-sources', '撤稿', 1],
    ['peer-review-rebuttal', '预印本', 0], ['research-integrity-ai', 'Prompt Injection', 0]]) {
    const card = experts.get(id);
    const rows = [...card.knowledge, { text: '手写教训' }, { text: '项目复核' }];
    const selected = selectKnowledge(rows, goal);
    assert.equal(selected.length, 6);
    assert.ok(selected.includes(rows[index]), id + ' ' + goal);
    assert.deepEqual(selected.slice(-2), rows.slice(-2));
    assert.ok(experts.prompt('project', 'r', card.templates[0], [card.triggers[0], goal].join(' ')).includes(rows[index].text));
    assert.deepEqual(selectKnowledge(rows, 'unmatchedword'), rows.slice(-6));
  }
  const rows = Array.from({ length: 8 }, (_, i) => ({ text: String(i) }));
  assert.deepEqual(selectKnowledge(rows, '', 0), []);
  assert.deepEqual(selectKnowledge(rows, '', 1), rows.slice(-1));
  assert.deepEqual(selectKnowledge(null), []);
  assert.deepEqual(selectKnowledge(rows.slice(0, 2)), rows.slice(0, 2));
});

test('Obsidian gets five notes for every research expert and keeps handwritten knowledge and checks across sync', t => {
  const { store, vault, experts } = fixture(t);
  experts.sync(vault);
  for (const p of seeds) {
    assert.deepEqual(fs.readdirSync(path.join(vault, ...experts.folder(p.id, p.name))).sort(),
      ['出场条件.md', '口味.md', '履历.md', '知识.md', '验收清单.md'].sort());
    assert.equal(experts.get(p.id).problem, undefined);
  }
  const dir = path.join(vault, ...experts.folder('survey-sources', legacy['survey-sources']));
  fs.appendFileSync(path.join(dir, '知识.md'), '- 自己补记的证据\n');
  fs.appendFileSync(path.join(dir, '验收清单.md'), '- 必须：本项目要求附页码\n');
  const reloaded = new Experts(store);
  reloaded.sync(vault);
  const card = reloaded.get('survey-sources');
  assert.equal(card.checks.find(c => c.text === '本项目要求附页码').level, 'must');
  assert.equal(card.knowledge.filter(k => k.text === '自己补记的证据').length, 1);
  assert.ok(reloaded.prompt('project', 'r', 'survey', '核查').includes('自己补记的证据'));
});

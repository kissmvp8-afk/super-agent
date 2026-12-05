'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { Memory, fromWords } = require('../src/memory');
const { ProjectStore } = require('../src/project-store');
const coordinator = require('../src/coordinator');
const requestSplit = require('../src/request-split');

test('memory.fromWords handles longer clause negation without mislearning preferences', () => {
  assert.deepEqual(fromWords('我不太想用那种深色界面'), []);
  assert.deepEqual(fromWords('千万别做成红色系，而且不喜欢 React'), []);
  assert.deepEqual(fromWords('做个简洁的工具，用蓝色的'), [
    { kind: 'colour', text: '蓝色系' },
    { kind: 'look', text: '简洁的界面' },
  ]);
});

test('memory.forPlanning reserves dedicated quota for verified project gotchas', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-mem-quota-'));
  try {
    const mem = new Memory(path.join(dir, 'memory.json'));
    for (let i = 0; i < 12; i += 1) {
      mem.learn([{ kind: 'answer', text: '全局偏好条目 ' + i }], 'answer');
    }
    mem.noteGotcha('/tmp/proj-a', 'SQLite 并发写需要 BEGIN IMMEDIATE');
    const lines = mem.forPlanning('/tmp/proj-a', ['项目目标：高并发账本']);
    assert.ok(lines.some(l => l.includes('SQLite 并发写需要 BEGIN IMMEDIATE')), lines.join('\n'));
    assert.ok(lines.some(l => l.includes('项目目标：高并发账本')), lines.join('\n'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ProjectStore.buildRollingContext injects matched project gotchas', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pstore-gotchas-'));
  try {
    const store = new ProjectStore(path.join(dir, 'projects.json'));
    const ctx = store.buildRollingContext('/tmp/proj-b', {
      query: '登录报错',
      gotchas: [{ text: '不要硬编码回调端口，改读环境变量' }],
    });
    assert.match(ctx, /【本项目已验证避坑经验】/);
    assert.match(ctx, /不要硬编码回调端口/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('coordinator.heuristicTriage does not route short high-impact refactors to fast lane', () => {
  const res = coordinator.heuristicTriage({ text: '重构一下鉴权系统', overview: null, proposeFirst: false });
  assert.equal(res.action, 'create_request');
  assert.equal(res.mode, 'plan');

  const small = coordinator.heuristicTriage({ text: '把首页按钮颜色改成蓝色', overview: null, proposeFirst: false });
  assert.equal(small.mode, 'fast');
});

test('requestSplit.normalizeKind and coordinator accept ops floor consistently', () => {
  assert.equal(requestSplit.normalizeKind('ops'), 'ops');
  const parsed = coordinator.parseCoordinatorOutput(
    coordinator.COORD_START + '\n' + JSON.stringify({
      action: 'create_request',
      reply: '已安排到运营层',
      request_text: '每天定时巡检日志',
      mode: 'plan',
      floor: 'ops',
      suggestions: [],
      memory_note: null,
    }) + '\n' + coordinator.COORD_END,
  );
  assert.equal(parsed.floor, 'ops');
});

test('memory.fromWords still learns a liking when 别 is part of another word (特别、分别、别忘了)', () => {
  assert.deepEqual(fromWords('我特别喜欢蓝色'), [{ kind: 'colour', text: '蓝色系' }]);
  assert.deepEqual(fromWords('别忘了用蓝色'), [{ kind: 'colour', text: '蓝色系' }]);
  assert.deepEqual(fromWords('别用蓝色'), []);
});

test('idea handoff fills the new project brief through ProjectStore.setBrief, keeping what the person wrote', async () => {
  const ideaActions = require('../src/idea-actions');
  const src = fs.readFileSync(path.join(__dirname, '..', 'src', 'main.js'), 'utf8');
  assert.match(src, /ideaActions\.planter\(\{[^\n]*\n\s*settings,projectStore,/, 'main.js hands projectStore to the planter');
  assert.match(fs.readFileSync(path.join(__dirname, '..', 'src', 'idea-actions.js'), 'utf8'), /projectStore\.setBrief\(/);
  assert.equal(typeof ProjectStore.prototype.setBrief, 'function');
  assert.equal(typeof ideaActions.planter, 'function');
});

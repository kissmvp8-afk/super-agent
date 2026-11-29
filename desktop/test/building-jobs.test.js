'use strict';
// A floor's office calls each AI by its job on that floor: only a build floor 写代码 (2026-11-29: a survey room showed Claude 写代码).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

function load() {
  const window = { matchMedia: () => ({ matches: true }) };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../src/renderer/building.js'), 'utf8'), { window, document: {}, performance: { now: () => 0 }, setTimeout, clearTimeout, requestAnimationFrame: () => 0 });
  return window.Building;
}

test('a room keeps the job its floor gave; a build module still 写代码', () => {
  const Building = load();
  const survey = Building.model({ modules: [{ index: 0, name: '调研', state: 'waiting', steps: [],
    dispatch: { write: { provider: 'codex', job: '调研' }, review: { provider: 'antigravity', job: '点评' } } }] });
  assert.equal(JSON.stringify(survey.modules[0].team.map(t => [t.provider, t.job])), JSON.stringify([['codex', '调研'], ['antigravity', '点评']]));
  const build = Building.model({ modules: [{ index: 0, name: '导出', state: 'waiting', steps: [],
    dispatch: { write: { provider: 'claude' }, review: { provider: 'codex' } } }] });
  assert.equal(JSON.stringify(build.modules[0].team.map(t => t.job)), JSON.stringify(['写代码', '检查']));
});

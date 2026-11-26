'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const info = require('../src/model-info');

test('Claude: the model and the effort the app sets', () => {
  assert.equal(info.describe('claude', 'opus', { label: 'Opus' }), 'Opus · 思考强度 高');
  assert.equal(info.describe('claude', 'sonnet', { label: 'Sonnet' }), 'Sonnet · 思考强度 中');
});

test("Codex's default model and effort, from its settings or else its last session; plain words when unknown", () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'mi-'));
  const env = {};
  assert.deepEqual(info.codexDefaults({ env, home }), { model: null, effort: null });
  assert.equal(info.describe('codex', null, { codex: { model: null } }), 'Codex 自己的默认模型（用过一次后这里会显示具体名字）');
  const day = path.join(home, '.codex', 'sessions', '2026', '11', '23');
  fs.mkdirSync(day, { recursive: true });
  fs.writeFileSync(path.join(day, 'rollout-2026-11-23T01-00-00-a.jsonl'), JSON.stringify({ type: 'turn_context', payload: { model: 'old', effort: 'low' } }) + '\n');
  fs.writeFileSync(path.join(day, 'rollout-2026-11-23T09-00-00-b.jsonl'), [
    JSON.stringify({ type: 'session_meta', payload: { id: 'x' } }),
    JSON.stringify({ type: 'turn_context', payload: { model: 'gpt-x', effort: 'medium' } })].join('\n') + '\n');
  assert.deepEqual(info.codexDefaults({ env, home }), { model: 'gpt-x', effort: 'medium' });
  fs.writeFileSync(path.join(home, '.codex', 'config.toml'), '# mine\nmodel = "gpt-y"\n[profiles.fast]\nmodel_reasoning_effort = "low"\n');
  assert.deepEqual(info.codexDefaults({ env, home }), { model: 'gpt-y', effort: 'medium' }, 'settings first; a [section] is not the top level');
  assert.equal(info.describe('codex', null, { codex: { model: 'gpt-y', effort: 'medium' } }), 'gpt-y · 思考强度 中');
  assert.equal(info.describe('codex', null, { codex: { model: 'gpt-y', effort: null } }), 'gpt-y · 思考强度 按 Codex 默认');
  assert.equal(info.describe('antigravity', null), '它自己的默认模型（以它的设置为准）');
});

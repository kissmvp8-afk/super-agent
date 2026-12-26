'use strict';
// Model names are checked against what each program really offers (src/model-catalog.js).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ModelCatalog, choose, codexIds, agyIds, prefixed } = require('../src/model-catalog');

// what the programs printed on 2026-11-28 (codex-cli 0.172.0, opencode 1.19.6)
const CODEX = JSON.stringify({ models: ['gpt-6.2-sol', 'gpt-6.2-astra', 'gpt-6-astra', 'gpt-6.1-sol', 'gpt-6.1-terra', 'gpt-6-sol', 'gpt-6-luna', 'gpt-5.6-sol', 'gpt-5.5']
  .map(slug => ({ slug, display_name: slug.toUpperCase() })) });
const DEEPSEEK = 'deepseek/deepseek-flash\ndeepseek/deepseek-v4-pro\n';
const ZHIPU = 'zhipuai/glm-5.2\nzhipuai/glm-5.3\nzhipuai/glm-5.3-flash\nzhipuai/glm-5.3-flashx\n';

test('a preset the program lists is kept; one it does not is matched to the closest of the same kind', () => {
  const codex = codexIds(CODEX);
  assert.deepEqual(choose('codex', 'gpt-6.2-astra', codex), { model: 'gpt-6.2-astra', changed: false });
  assert.deepEqual(choose('codex', 'astra', codex), { model: 'gpt-6.2-astra', changed: true });          // the bare family name
  assert.deepEqual(choose('codex', 'gpt-7-nova', codex), { model: null, changed: true });               // nothing like it: Codex's own default
  const ds = prefixed(DEEPSEEK, 'deepseek/');
  // DeepSeek is V4.1 Flash only (2026-11-30): never swapped to Pro or any other model, even one the list has
  assert.deepEqual(choose('deepseek', 'deepseek/deepseek-v4-flash', ds), { model: 'deepseek/deepseek-flash', changed: true, missing: false });
  assert.deepEqual(choose('deepseek', 'deepseek/deepseek-v4-pro', ds), { model: 'deepseek/deepseek-flash', changed: true, missing: false });
  assert.deepEqual(choose('deepseek', 'deepseek/deepseek-v9-ultra', ds).model, 'deepseek/deepseek-flash');
  assert.deepEqual(choose('deepseek', 'deepseek/deepseek-flash', ['deepseek/deepseek-v4-pro']), { model: 'deepseek/deepseek-flash', changed: false, missing: true });
  assert.deepEqual(choose('deepseek', null, null), { model: 'deepseek/deepseek-flash', changed: true, missing: false });
  assert.equal(choose('glm', 'zhipuai/glm-5.3-flash', prefixed(ZHIPU, 'zhipuai/')).changed, false);
  // a Google plan without Gemini 4 Neon: the same thinking level of the model it has
  const agy = agyIds('Available models:\n  gemini-4-hydrogen-low\n  gemini-4-hydrogen-high  (default)\n  gemini-3.8-flash-high\n');
  assert.deepEqual(choose('antigravity', 'gemini-4-neon-high', agy), { model: 'gemini-4-hydrogen-high', changed: true });
  assert.deepEqual(choose('antigravity', 'gemini-4-hydrogen-high', agy), { model: 'gemini-4-hydrogen-high', changed: false });
  assert.deepEqual(choose('codex', 'astra', null), { model: 'astra', changed: false });                 // no list: left as it is
});

test('each program is asked once for its list; Codex\'s own cache is read first', async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-catalog-'));
  try {
    const ran = [];
    const outputs = { opencode: DEEPSEEK, agy: '', codex: CODEX };
    const catalog = new ModelCatalog({ home, envFor: () => ({}), resolve: async command => ({ file: '/bin/' + command, path: '/bin', shell: false }),
      run: async (file, args) => { ran.push(path.basename(file) + ' ' + args.join(' ')); return outputs[path.basename(file)]; } });
    assert.equal((await catalog.choose('deepseek', 'deepseek/deepseek-v4-flash')).model, 'deepseek/deepseek-flash');
    await catalog.choose('deepseek', 'deepseek/deepseek-v4-pro');
    assert.deepEqual(ran, ['opencode models deepseek']);
    assert.equal((await catalog.choose('antigravity', 'gemini-4-neon-high')).model, 'gemini-4-neon-high');   // agy printed nothing: kept
    assert.equal((await catalog.choose('claude', 'opus')).model, 'opus');                                    // aliases: not looked up
    fs.mkdirSync(path.join(home, '.codex'));
    fs.writeFileSync(path.join(home, '.codex', 'models_cache.json'), CODEX);
    assert.equal((await catalog.choose('codex', 'astra')).model, 'gpt-6.2-astra');
    assert.ok(!ran.some(r => r.startsWith('codex')));
  } finally { fs.rmSync(home, { recursive: true, force: true }); }
});

'use strict';
const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { loadCatalog } = require('../src/catalog-loader');
const { writeStateJson } = require('../src/state-json');

function temporaryCatalog(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-catalog-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return path.join(dir, 'catalog.json');
}

test('the bundled catalog is immutable and covers registered providers, roles and presets', () => {
  const { PROVIDERS, ROLES } = require('../src/providers');
  const catalog = loadCatalog();
  assert.deepEqual(Object.keys(catalog.prices).sort(), PROVIDERS.map(p => p.id).sort());
  assert.deepEqual(Object.keys(catalog.ranking).sort(), ROLES.map(r => r.id).sort());
  assert.throws(() => { catalog.models.deepseek.options[0][0] = 'bad'; }, TypeError);
  assert.throws(() => { catalog.prices.claude.opus.rate = 0; }, TypeError);
  assert.throws(() => catalog.ranking.write.pop(), TypeError);
});

test('invalid overrides fall back as a unit and warnings contain neither paths nor file contents', t => {
  const file = temporaryCatalog(t);
  const warnings = [];
  const fallback = name => assert.equal(loadCatalog(name, msg => warnings.push(msg)), loadCatalog());
  fallback(file);
  fallback('relative.json');
  fs.writeFileSync(file, '{private');
  fallback(file);
  fs.writeFileSync(file, ' '.repeat(256 * 1024) + JSON.stringify(loadCatalog()));
  fallback(file);
  const broken = [
    c => { c.version++; },
    c => { c.handoff.deepseek = 'unknown'; },
    c => { c.models.deepseek.hard = 'deepseek/deepseek-v4-pro'; },
    c => { c.models.deepseek.options.push(['zhipuai/other', 'wrong']); },
    c => { c.models.deepseek.options.push(c.models.deepseek.options[0]); },
    c => { c.models.glm.normal = 'bad --flag'; },
    c => { c.prices.glm.null.rate = -1; },
    c => { delete c.prices.claude.opus; },
    c => { c.prices.codex.null.tier = 4; },
    c => { c.ranking.write[1] = c.ranking.write[0]; },
    c => { c.models.deepseek.command = 'private'; },
  ];
  for (const change of broken) {
    const catalog = structuredClone(loadCatalog());
    change(catalog);
    writeStateJson(file, catalog);
    fallback(file);
  }
  assert.equal(warnings.length, broken.length + 4);
  assert.doesNotMatch(warnings.join(''), /sa-catalog-|private/);
});

test('an explicit Pro preset reaches routing, saved choices, slash commands, OpenCode and the direct API together', t => {
  const file = temporaryCatalog(t);
  const catalog = structuredClone(loadCatalog());
  const pro = 'deepseek/deepseek-v4-pro';
  catalog.models.deepseek.options.push([pro, 'V4 Pro']);
  catalog.models.deepseek.hard = catalog.models.deepseek.normal = pro;
  catalog.prices.deepseek[pro].rate = 1.23;
  catalog.ranking.review.reverse();
  catalog.handoff.deepseek = 'codex';
  writeStateJson(file, catalog);
  // Start a separate process so other tests never observe this process-wide override.
  execFileSync(process.execPath, ['-e', `
    const assert = require('node:assert/strict');
    const p = require('./providers');
    const pro = 'deepseek/deepseek-v4-pro';
    assert.equal(p.hasHardModel('deepseek'), true);
    assert.equal(p.MODELS.deepseek.options[1][0], pro);
    assert.equal(p.modelFor('deepseek', 'light'), 'deepseek/deepseek-flash');
    assert.equal(p.modelFor('deepseek', 'hard'), pro);
    assert.equal(p.allowedModel('deepseek', 'old').model, pro);
    assert.equal(require('./model-catalog').choose('deepseek', pro, [pro]).model, pro);
    assert.equal(require('./request-tuning').resolveModel('deepseek').model, pro);
    assert.equal(require('./costs').rateOf('deepseek', pro), 1.23);
    assert.deepEqual(p.RANKING.review.slice(0, 2), ['openai-compat', 'kimi']);
    const { pickQuickJob } = require('./costs');
    assert.equal(pickQuickJob(['antigravity', 'codex'], { handoffFrom: 'deepseek', modelFor: p.modelFor }).provider, 'codex');
    const { selectJob } = require('./research-roles');
    const opts = { settings: { roles: {} }, agents: () => ['deepseek', 'antigravity', 'codex'].map(id => ({ id })),
      available: id => id !== 'deepseek' };
    assert.equal(selectJob('runner', opts).provider, 'codex');
    assert.equal(selectJob('runner', { ...opts, exclude: ['codex'] }).provider, 'antigravity');
    assert.equal(require('./floor-actions').relayOrder(['antigravity', 'codex'], 'light')[0], 'codex');
    for (const mode of ['plan', 'write', 'review']) {
      const args = require('./planner').argsFor('deepseek', mode);
      assert.equal(args[args.indexOf('-m') + 1], pro);
    }
    require('./cleaner').meteredText('deepseek', '整理', {
      model: pro, secret: 'fake', timeout: 500, signal: new AbortController().signal,
      fetcher: async (_, init) => {
        assert.equal(JSON.parse(init.body).model, 'deepseek-v4-pro');
        return { ok: true, json: async () => ({ choices: [{ message: { content: 'ok' } }] }) };
      },
    }).catch(err => { console.error(err); process.exitCode = 1; });
  `], { cwd: path.resolve(__dirname, '../src'), env: { ...process.env, SUPER_AGENT_MODELS_CATALOG: file } });
});

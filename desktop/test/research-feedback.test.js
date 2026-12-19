'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Cells } = require('../src/score-cells');
const { Settings } = require('../src/settings');
const { ResearchOffices } = require('../src/research-offices');
const { modelFor } = require('../src/providers');
const { results, rate } = require('../src/research-feedback');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-vote-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  let time = Date.now();
  const file = path.join(dir, 'cells');
  const cells = new Cells(file, () => time);
  const settings = new Settings(path.join(dir, 'settings'));
  const offices = new ResearchOffices({ settings, grades: () => cells, agents: () => [{ id: 'claude' }, { id: 'codex' }] });
  return { cells, file, settings, offices, expire: () => { time += 91 * 86400000; } };
}
function result(request) {
  return { folder: '/private', request, roadmap: { by: 'claude', model: 'opus', goal: 'private', train: 'private' },
    rounds: [{ n: 1, change: { by: 'app' }, conclusion: { by: 'claude', model: 'opus', text: 'private' } }] };
}

test('personal routing is opt-in, restricted to the evaluated task, model and eligible providers', t => {
  const { cells, file, offices, settings, expire } = fixture(t);
  for (const id of ['a', 'b', 'c']) {
    const s = result(id);
    const rows = results(s, cells);
    assert.deepEqual(rows.map(r => r.kind), ['research', 'analysis']);
    rate(s, cells, rows[0].key, 'success');
    rate(s, cells, rows[0].key, 'success');
  }
  assert.equal(offices.roundJob(null, 'roadmap').maker, 'codex');
  settings.setRole('research', null);
  assert.equal(new Settings(settings.file).personalRouting, true);
  assert.equal(offices.roundJob(null, 'roadmap').maker, 'claude');
  assert.match(offices.roundJob(null, 'roadmap').reason, /3\/3/);
  assert.equal(offices.roundJob(null, 'analyze').maker, 'codex');
  assert.equal(offices.job('research').provider, 'codex');
  assert.equal(offices.roundJob('claude', 'critique').checker, 'codex');
  offices.available = id => id !== 'claude';
  assert.equal(offices.roundJob(null, 'roadmap').maker, 'codex');
  offices.available = () => true;
  assert.doesNotMatch(fs.readFileSync(file, 'utf8'), /private/);
  assert.deepEqual(cells.report(), []);
  assert.equal(results(result('c'), new Cells(file))[0].vote, 'success');
  expire();
  assert.equal(offices.roundJob(null, 'roadmap').maker, 'codex');
  const current = result('c');
  assert.equal(results(current, cells)[0].vote, 'unknown');
  rate(current, cells, results(current, cells)[0].key, 'success');
  assert.equal(results(current, cells)[0].total, 1);
  settings.setRole('research', { provider: 'claude', model: 'opus' });
  assert.equal(new Settings(settings.file).personalRouting, false);
});

test('code ratings respect the experiment model tier and a fixed executor', t => {
  const { cells, offices, settings } = fixture(t);
  const model = modelFor('claude', 'normal');
  settings.setRole('research', null);
  for (const id of ['a', 'b', 'c']) {
    const s = result(id);
    s.rounds[0].change = { by: 'claude', model, commit: id };
    const code = results(s, cells).find(x => x.kind === 'coder');
    rate(s, cells, code.key, 'success');
  }
  const job = offices.roundJob(null, 'change');
  assert.equal(job.maker, 'claude');
  assert.equal(job.model, model);
  assert.match(job.reason, /实验代码/);
  settings.setRole('runner', { provider: 'codex', model: modelFor('codex', 'normal') });
  assert.equal(offices.roundJob(null, 'change').maker, 'codex');
});

test('votes are reversible and cannot be submitted on behalf of a replacement model', t => {
  const { cells } = fixture(t);
  const s = result('one'), key = results(s, cells)[0].key;
  rate(s, cells, key, 'success');
  rate(s, cells, key, 'failure');
  assert.equal(results(s, cells)[0].total, 1);
  assert.equal(results(s, cells)[0].positive, 0);
  rate(s, cells, key, 'unknown');
  assert.equal(results(s, cells)[0].total, 0);
  s.roadmap.model = 'different';
  assert.throws(() => rate(s, cells, key, 'failure'), /更新/);
  assert.throws(() => rate(s, cells, key, true), /选择/);
});

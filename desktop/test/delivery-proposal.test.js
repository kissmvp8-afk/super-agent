'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Workspace } = require('../src/workspace');
const { classifyDelivery } = require('../src/risk-classifier');
const { codeTarget } = require('../src/target-digest');

const stale = { code: 'STALE_PROPOSAL' };
async function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-delivery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project'), backups = path.join(dir, 'backups');
  fs.mkdirSync(project);
  const original = path.join(project, 'app.js');
  fs.writeFileSync(original, 'original');
  const ws = new Workspace(path.join(dir, 'work'));
  const base = await ws.create(project);
  const commit = text => {
    fs.writeFileSync(path.join(ws.files, 'app.js'), text);
    return ws.commit(text);
  };
  const head = await commit('A');
  const review = { commit: head, evidence: 'checked' };
  const proposal = await ws.propose(project, () => review);
  const apply = () => ws.apply(project, backups, { proposal });
  const read = () => fs.readFileSync(original, 'utf8');
  return { ws, project, original, backups, base, head, review, proposal, apply, commit, read };
}

test('unchanged approval writes pinned A once and records the same version and evidence in the backup', async t => {
  const { ws, proposal, base, head, read, apply } = await setup(t);
  assert.equal(proposal.targetDigest, codeTarget(base, head));
  assert.throws(() => { proposal.files[0].path = 'other'; }, TypeError);
  fs.writeFileSync(path.join(ws.files, 'app.js'), 'uncommitted');
  const writing = apply();
  await assert.rejects(apply(), stale);
  const { backup } = await writing;
  assert.equal(read(), 'A');
  assert.equal(fs.readFileSync(path.join(backup, 'app.js'), 'utf8'), 'original');
  const receipt = JSON.parse(fs.readFileSync(path.join(backup, '.super-agent-backup.json')));
  for (const key of ['proposalId', 'targetDigest', 'reviewDigest', 'expiresAt']) assert.equal(receipt[key], proposal[key]);
  assert.equal(receipt.appliedCommit, head);
  await assert.rejects(apply(), stale);
});

test('same path and same risk, new B after the card invalidates A even when B lands during blob reads', async t => {
  for (const duringRead of [false, true]) {
    const { ws, proposal, apply, commit, read, backups } = await setup(t);
    if (duringRead) {
      const blob = ws.blob.bind(ws);
      ws.blob = async (head, file) => {
        assert.equal(head, proposal.headCommit);
        await commit('B');
        return blob(head, file);
      };
    } else await commit('B');
    await assert.rejects(apply(), stale);
    const { files } = await ws.changes();
    assert.deepEqual(files, proposal.files);
    assert.equal(classifyDelivery(files).level, classifyDelivery(proposal.files).level);
    assert.equal(read(), 'original');
    assert.ok(!fs.existsSync(backups));
  }
});

test('an original edited during a blob read is preserved, with no backup or partial apply', async t => {
  const { ws, apply, original, read, backups } = await setup(t);
  const blob = ws.blob.bind(ws);
  ws.blob = async (...args) => {
    fs.writeFileSync(original, 'user edit');
    return blob(...args);
  };
  await assert.rejects(apply(), { conflicts: ['app.js'] });
  assert.equal(read(), 'user edit');
  assert.ok(!fs.existsSync(backups));
});

test('changed evidence or a replaced base invalidates the same head', async t => {
  const first = await setup(t);
  first.review.evidence = 'withdrawn';
  await assert.rejects(first.apply(), stale);
  const second = await setup(t);
  fs.writeFileSync(path.join(second.ws.root, 'base.json'), JSON.stringify({ ...second.ws.base(), commit: second.head }));
  await assert.rejects(second.apply(), stale);
  assert.equal(first.read(), 'original');
  assert.equal(second.read(), 'original');
});

test('missing, deserialized, restarted and expired proposals fail closed', async t => {
  const { ws, project, backups, proposal, apply, read } = await setup(t);
  await assert.rejects(ws.apply(project, backups), stale);
  await assert.rejects(ws.apply(project, backups, { proposal: structuredClone(proposal) }), stale);
  await assert.rejects(new Workspace(ws.root).apply(project, backups, { proposal }), stale);
  t.mock.method(Date, 'now', () => proposal.expiresAt);
  await assert.rejects(apply(), stale);
  assert.equal(read(), 'original');
});

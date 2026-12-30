'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const os = require('node:os');
const { Worlds } = require('../src/parallel-worlds');
const { create } = require('../src/decision-log');
const { codeTarget } = require('../src/target-digest');
const put = (dir, name, text) => fs.writeFileSync(path.join(dir, name), text);
const get = (dir, name) => fs.readFileSync(path.join(dir, name), 'utf8');
const yes = () => ({ response: 0 });

async function setup(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'worlds-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const folder = path.join(root, 'shop');
  fs.mkdirSync(folder);
  put(folder, '结算页', '旧结算');
  put(folder, 'shipping.js', 'module.exports = 5;\n');
  put(folder, '.env', 'private');
  const events = [];
  const actions = Object.fromEntries(['pay','publish','send','approve','paidCompute'].map(k => [k, () => events.push(k)]));
  const document = { draft: { document: '原稿' }, approved: true, actions };
  const layers = () => ({ designs: [{ id: 'design', chosen: { n: 2 } }], requests: [{ id: 'parent',
    document, arena: { 1: { picked: 'b', approval: true } },
    study: { ...actions, rounds: [{ n: 1, step: 'done', publishingOffice: actions }], spent: 9, ask: actions } }] });
  const restart = () => new Worlds({ root: path.join(root, 'worlds'), layers,
    decisions: create({ file: path.join(root, 'decisions.json'), now: () => 123 }) });
  const w = restart();
  w.decisions.add(folder, { message: '包邮吗', buttons: ['否', '是'] }, 1);
  await w.capture(folder, 123);
  const id = await w.fork(folder, 123);
  return { folder, id, w, restart, document, events, branch: w.code(folder, id).files };
}

test('历史决定冻结代码和跨层摘要，重启后私有草稿、会话、候选仍隔离', async t => {
  const { folder, id, w, restart, document, branch } = await setup(t);
  put(folder, '结算页', '新结算');
  document.draft.document = '改稿';
  put(branch, '结算页', '分支改动');
  w.save(folder, id, '私稿', '会话一');
  w.stores(folder, id).arena.set(id, 1, { winner: 'private' });
  const other = await w.fork(folder, 123), next = restart();
  assert.equal(get(next.code(folder, other).files, '结算页'), '旧结算');
  assert.equal(get(next.code(folder, id).files, '结算页'), '分支改动');
  assert.equal(fs.existsSync(path.join(branch, '.env')), false);
  const first = next.state(folder, id), second = next.state(folder, other);
  assert.equal(first.draft, '私稿');
  assert.equal(second.draft, '原稿');
  assert.equal(second.designs[0].version, 2);
  assert.equal(second.races[0].picked, 'b');
  assert.equal(first.session.forkOf.commit, first.baseCommit);
  assert.deepEqual(first.session.log, ['会话一']);
  assert.deepEqual(second.session.log, []);
  assert.equal(next.stores(folder, id).arena.get(id, 1).winner, 'private');
  assert.equal(next.stores(folder, other).arena.get(id, 1), null);
  assert.equal((await next.list(folder, 123)).worlds.length, 2);
  assert.equal(document.draft.document, '改稿');
  assert.throws(() => next.state(folder, '../'), /编号/);
});

test('真实工作副本三方合回运费，冲突阻断，独立验收、并发与重启幂等，无外部重放', async t => {
  const { folder, id, w, restart, events, branch } = await setup(t);
  put(folder, '结算页', '主线新结算');
  put(branch, '结算页', '另一结算');
  put(branch, 'shipping.js', 'module.exports = 0;\n');
  const { head } = await w.changes(folder, id);
  const selection = { head, paths: ['shipping.js'] };
  assert.deepEqual((await w.merge(folder, id, { head, paths: ['结算页', ...selection.paths] }, assert.fail)).conflicts, ['结算页']);
  assert.equal(get(folder, 'shipping.js'), 'module.exports = 5;\n');
  let old;
  await w.merge(folder, id, selection, p => { old = p; return { response: 1 }; });
  assert.equal(get(folder, 'shipping.js'), 'module.exports = 5;\n');
  const [a, b] = await Promise.all([w.merge(folder, id, selection, (p, diff) => {
    assert.notEqual(p.proposalId, old.proposalId);
    assert.equal(p.targetDigest, codeTarget(p.baseCommit, p.headCommit));
    assert.match(diff, /module.exports = 0/);
    return yes();
  }), w.merge(folder, id, selection, assert.fail)]);
  assert.deepEqual(a, b);
  assert.equal(get(folder, '结算页'), '主线新结算');
  assert.equal(get(folder, 'shipping.js'), 'module.exports = 0;\n');
  put(folder, 'shipping.js', '后续主线');
  put(branch, 'shipping.js', '后续分支');
  assert.deepEqual(await restart().merge(folder, id, selection, assert.fail), a);
  assert.equal(await w.code(folder, id).head(), head);
  assert.equal(get(folder, 'shipping.js'), '后续主线');
  assert.equal(fs.readdirSync(path.join(w.project(folder), 'deliveries')).length, 1);
  assert.doesNotMatch(JSON.stringify(w.state(folder, id)), /approved|approval|spent|publishingOffice|paidCompute/);
  assert.deepEqual(events, []);
});

test('验收时主线或分支再变更不能写入', async t => {
  const { folder, id, w, branch } = await setup(t);
  put(branch, 'shipping.js', '改');
  const selection = { head: (await w.changes(folder, id)).head, paths: ['shipping.js'] };
  await assert.rejects(w.merge(folder, id, selection, () => { put(folder, 'shipping.js', '主线再改'); return yes(); }));
  assert.equal(get(folder, 'shipping.js'), '主线再改');
  put(folder, 'shipping.js', 'module.exports = 5;\n');
  await assert.rejects(w.merge(folder, id, selection, () => { put(branch, 'shipping.js', '再改'); return yes(); }));
  assert.equal(get(folder, 'shipping.js'), 'module.exports = 5;\n');
});

test('取消只清理私有垃圾，保留其他成果索引引用的实测记录', async t => {
  const { folder, id, w, document, branch } = await setup(t);
  const evidence = w.evidence(folder, id);
  const sibling = await w.fork(folder, 123);
  w.save(folder, sibling, '保留实测记录 M-variant', '');
  put(evidence, 'M-variant.csv', '另一个分支');
  put(evidence, 'M-real', '实测');
  put(evidence, 'unused', '垃圾');
  document.paper = { evidence: { facts: { F1: '实测记录 M-real' } }, sections: [{ body: '结果 {{F1}}。' }] };
  assert.deepEqual((await w.changes(folder, id)).files, []);
  assert.deepEqual(w.cancel(folder, id).sort(), ['M-real', 'M-variant.csv']);
  assert.equal(fs.existsSync(branch), false);
  assert.equal(get(path.join(w.project(folder), 'retained', id), 'M-real'), '实测');
});

test('同一文件相隔的改动由三方合成，新增和删除只写勾选项', async t => {
  const { folder, id, w, branch } = await setup(t);
  const before = 'a\nb\nc\nd\ne\n';
  put(folder, 'bill', before);
  const next = create({ now: () => 456 });
  w.decisions = next;
  next.add(folder, { message: '保留折扣吗', buttons: ['保留'] }, 0);
  await w.capture(folder, 456);
  const second = await w.fork(folder, 456), copy = w.code(folder, second).files;
  put(folder, 'bill', before.replace('a', '折扣'));
  put(copy, 'bill', before.replace('e', '运费'));
  put(copy, 'extra', '新');
  fs.unlinkSync(path.join(copy, '结算页'));
  const { head } = await w.changes(folder, second);
  const out = await w.merge(folder, second, { head, paths: ['bill', 'extra', '结算页'] }, yes);
  assert.equal(out.files.length, 3);
  assert.equal(get(folder, 'bill'), '折扣\nb\nc\nd\n运费\n');
  assert.equal(get(folder, 'extra'), '新');
  assert.equal(fs.existsSync(path.join(folder, '结算页')), false);
  assert.equal(get(branch, '结算页'), '旧结算');
  assert.equal(w.state(folder, id).decision.at, 123);
});

test('旧决定没有快照时拒绝冒充历史，移除快照不影响现有私有副本', async t => {
  const { folder, id, w, branch } = await setup(t);
  await w.drop(folder, 123);
  assert.equal((await w.list(folder, 123)).bytes, null);
  await assert.rejects(w.fork(folder, 123));
  w.decisions.forget(folder, 123);
  assert.equal((await w.list(folder, 123)).worlds[0].id, id);
  assert.equal(get(branch, '结算页'), '旧结算');
});

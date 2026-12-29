'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const routineSchedule = require('../src/renderer/routine-schedule');
const routines = require('../src/routines');
const paperWork = require('../src/paper-work');
const { Documents } = require('../src/documents');
const { Research } = require('../src/research');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pr-a-'));

test('routine-schedule and Routines support external paper/repo/CVE watch end-to-end', async () => {
  const sched = routineSchedule.schedule('每周五 09:00 监控新论文和依赖漏洞');
  assert.equal(sched.source, 'external');
  assert.ok(routineSchedule.words(sched).includes('新论文'));

  const cmp = routines.compare('external', {
    ids: ['paper:10.1/a'],
    findings: [{ id: 'paper:10.1/a', kind: 'new_paper', actionable: true, title: '发现相关新论文：Sparse RL', link: 'https://doi.org/10.1/a', suggestion: '交由调研层评估' }],
    alert: '外部巡检发现 1 项新动态',
  }, ['paper:10.1/old']);
  assert.deepEqual(cmp.ids, ['paper:10.1/a']);
  assert.ok(cmp.body.includes('Sparse RL'));
  assert.equal(cmp.alert, '外部巡检发现 1 项新动态');
  // The very first check only records the papers that already exist (no flood of "new" papers)
  const first = routines.compare('external', { ids: ['paper:10.1/a'], findings: [{ id: 'paper:10.1/a', kind: 'new_paper', actionable: true, title: '论文' }], alert: 'x' }, []);
  assert.deepEqual(first, { ids: ['paper:10.1/a'], body: '', alert: '' });

  const floor = {
    id: 'f-ops', name: '外部巡检', goal: '每周监控新论文', state: 'active', createdAt: 0,
    routine: { enabled: true, schedule: sched, status: 'scheduled', known: [], reports: [] },
  };
  let seenFloor = null;
  let alerted = null;
  const store = { data: { projects: { '/tmp/proj': { floors: [floor] } } }, save() {} };
  const engine = new routines.Routines({
    store,
    read: async (_folder, source, f) => {
      seenFloor = f;
      assert.equal(source, 'external');
      return { ids: ['vuln:npm:pkg:CVE-1'], findings: [{ id: 'vuln:npm:pkg:CVE-1', kind: 'security_vuln', actionable: true, title: 'CVE-1', suggestion: '升级依赖' }], alert: '发现漏洞 CVE-1' };
    },
    write: async () => 'AI 摘要',
    changed: () => {},
    notify: (_folder, _title, body) => { alerted = body; },
    now: () => Date.UTC(2026, 11, 4, 10, 0, 0),
  });
  await engine.run('/tmp/proj', floor, true);
  assert.equal(seenFloor, floor);
  assert.equal(floor.routine.status, 'done');
  assert.equal(floor.routine.reports.length, 1);
  assert.ok(floor.routine.reports[0].body.includes('CVE-1'));
  assert.equal(alerted, 'CVE-1');
});

test('paper-work & Documents wire numeric consistency audit, rebuttal plan/update, and includeManifest rebuild', async () => {
  const dir = tmpDir();
  const paperRoot = path.join(dir, 'papers');
  try {
    const docs = new Documents({
      dir,
      paperRoot,
      changed: () => {},
      paperEvidence: async () => ({
        sources: ['Real Ref'],
        texts: { S1: '控制初速度后测制动距离' },
        facts: { F1: '实测刹车距离为 0.45 米' },
        factInfo: { F1: { type: 'measurement', key: 'brake' } },
        experiments: [{ name: '刹车', thresholds: [{ key: 'brake', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }], rounds: [{ n: 1, metrics: { brake: 0.45 }, curves: {} }] }],
        registers: [], executions: [], attempts: [],
      }),
    });
    const quote = '控制初速度后测制动距离';
    const s = {
      request: 'p-reb',
      folder: dir,
      template: 'writing',
      goal: '制动研究',
      status: 'done',
      step: 'publish',
      paper: {
        format: 'markdown',
        chapters: ['实验'],
        sections: [{
          title: '实验',
          body: quote + '[[S1]]。{{F1}}。',
          author: 'claude',
          reviewer: 'codex',
          review: '核对通过',
          reviewPass: true,
          sourceChecks: [{ id: 'S1', supported: true, evidence: quote }],
        }],
        evidence: null,
        bundle: { revision: 'init', files: ['paper.md'], pdf: false },
      },
    };
    s.paper.evidence = await require('../src/paper-work').evidenceFor(docs,s);
    await require('./paper-export-fixture').approve(s);
    docs.save(s);

    // rebuildPaper with includeManifest: true runs auditNumericConsistency and writes evidence-manifest.json
    const rebuilt = await docs.rebuildPaper(dir, 'p-reb', { format: 'markdown', includeManifest: true });
    assert.equal(rebuilt.paper.includeManifest, true);
    assert.ok(rebuilt.paper.bundle.files.includes('evidence-manifest.json'));
    assert.equal(rebuilt.paper.numericAudit.ok, true);
    assert.deepEqual(rebuilt.paper.numericAudit.issues, []);

    // Rebuttal plan + status update
    const planned = docs.planRebuttal(dir, 'p-reb', '1. Missing ablation study on seed variance.\n2. Please cite related work on MPC.');
    assert.equal(planned.paper.rebuttal.items.length, 2);
    assert.ok(planned.paper.rebuttal.items[0].actions.includes('research:补实验'));
    assert.ok(planned.paper.rebuttal.items[1].actions.includes('survey:补文献对比'));

    const updated = docs.updateRebuttalItem(dir, 'p-reb', 'R1', { status: 'done', response: 'Added 3-seed ablation.' });
    assert.equal(updated.paper.rebuttal.items[0].status, 'done');
    assert.equal(updated.paper.rebuttal.items[0].response, 'Added 3-seed ablation.');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Research invokes lookupFailure on training crash self-fix and injects open-source hints into r.problems', async () => {
  const dir = tmpDir();
  try {
    let seenError = '';
    const engine = new Research({
      dir,
      runAI: async () => ({ output: '' }),
      who: () => ({ maker: 'claude', checker: 'codex' }),
      workspaceFor: () => ({ files: dir, exists: () => true, base: () => ({ commit: 'abc' }), changesBetween: async () => ({ files: [] }), blob: async () => Buffer.from('') }),
      machines: {
        claim: () => true,
        release: () => 0,
        send: async () => {},
        start: async () => ({ token: 'tok-1', folder: dir, dir: '.super-agent-run/tok-1' }),
        status: async () => ({ done: true, alive: false, exits: { train: 1 }, tail: 'RuntimeError: NCCL error in distributed init', elapsedMs: 100 }),
      },
      machineStore: { get: () => null },
      lookupFailure: async err => {
        seenError = err;
        return { items: [{ source: 'GitHub Issues', title: 'Fix NCCL error by setting NCCL_P2P_DISABLE=1', link: 'https://github.com/org/repo/issues/9' }] };
      },
      pollMs: 5,
    });
    const state = {
      request: 'r-crash',
      folder: dir,
      goal: 'test crash hints',
      status: 'running',
      roadmap: { train: 'python train.py', eval: 'python eval.py', thresholds: [{ key: 'acc', label: 'acc', op: '>=', target: 0.8, unit: '' }] },
      rounds: [{ n: 1, title: 'try1', step: 'run', fixes: 0, change: { commit: 'c1', summary: 'edit' } }],
    };
    await engine._run(state, { id: 'm1', name: 'local', kind: 'local', folder: dir, paid: false }, new AbortController().signal);
    const r = state.rounds[0];
    assert.ok(seenError.includes('NCCL error'));
    assert.equal(r.step, 'change');
    assert.equal(r.failureHints.length, 1);
    assert.ok(r.problems[0].includes('Fix NCCL error by setting NCCL_P2P_DISABLE=1'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

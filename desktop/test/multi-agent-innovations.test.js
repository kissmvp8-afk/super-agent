'use strict';
// Unit tests for multi-agent collaboration innovations:
//   1. Cross-floor Downstairs Escalation (floors.js requestReopen / resolveReopen, auto cap <= 2, paid/large approval gate)
//   2. Just-in-Time Floor Unshelling (floors.js finish -> relayDraft -> cleared on assign/dismissRelay)
//   3. Neighborhood Guild (neighborhood-guild.js zero-overhead cross-building verified gotchas & modules, zero path leaks)
//   4. Micro-Benchmark Probe (preflight.js .super-agent/probes.json deterministic numeric evaluation from project folder only)

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { FloorStore, FloorError, MAX_AUTO_REOPENS } = require('../src/floors');
const { collectGuildContext } = require('../src/neighborhood-guild');
const preflight = require('../src/preflight');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('FloorStore Just-in-Time Unshelling creates relayDraft when downstairs finishes and clears on assign/dismiss', () => {
  const dir = tmpDir('sa-floors-relay-');
  try {
    const store = new FloorStore(path.join(dir, 'floors.json'));
    const proj = path.join(dir, 'robot');
    const [f1, f2] = store.add(proj, [
      { template: 'research', name: '策略研究层', goal: '找出 1m/s 刹车最稳的参数' },
      { template: 'build', name: '部署开发层', goal: '把最优参数写进控制脚本' },
    ]);

    const nextId = store.finish(proj, f1, { best: 3 }, '最优权重 k_brake=0.42，刹车距离 0.18m');
    assert.equal(nextId, f2);

    const floor2 = store.floor(proj, f2);
    assert.equal(floor2.state, 'active');
    assert.ok(floor2.relayDraft);
    assert.equal(floor2.relayDraft.fromFloorId, f1);
    assert.match(floor2.relayDraft.prompt, /把最优参数写进控制脚本/);
    assert.match(floor2.relayDraft.prompt, /k_brake=0\.42/);

    // Dismissing clears relayDraft
    store.dismissRelay(proj, f2);
    assert.equal(store.floor(proj, f2).relayDraft, null);

    // Assigning also clears relayDraft when present
    const [f3] = store.add(proj, [{ template: 'build', name: '界面层', goal: '可视化曲线面板' }]);
    store.finish(proj, f2, null, '控制脚本已封装成 controller.py');
    assert.ok(store.floor(proj, f3).relayDraft);
    store.assign(proj, f3, 'req-ui-1');
    assert.equal(store.floor(proj, f3).relayDraft, null);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('FloorStore Downstairs Escalation auto-reopens up to MAX_AUTO_REOPENS, and escalates paid/large/3rd to user approval', () => {
  const dir = tmpDir('sa-floors-reopen-');
  try {
    const store = new FloorStore(path.join(dir, 'floors.json'));
    const proj = path.join(dir, 'robot');
    const [f1, f2] = store.add(proj, [
      { template: 'research', name: '研究层', goal: '标定参数' },
      { template: 'build', name: '开发层', goal: '接进程序' },
    ]);
    store.finish(proj, f1, null, '完成初版标定');

    // Upstairs cannot be reopened by downstairs
    assert.throws(() => store.requestReopen(proj, f1, { fromFloorId: f1, note: '自指' }), FloorError);

    // 1st & 2nd free small supplements auto-reopen
    for (let i = 1; i <= MAX_AUTO_REOPENS; i++) {
      const res = store.requestReopen(proj, f1, { fromFloorId: f2, note: '补测湿滑地面场景 #' + i });
      assert.equal(res.reopened, true);
      assert.equal(res.needsApproval, false);
      assert.equal(store.floor(proj, f1).state, 'active');
      store.finish(proj, f1, null, '补测完成 #' + i);
    }

    // 3rd time exceeds cap -> requires user approval
    const third = store.requestReopen(proj, f1, { fromFloorId: f2, note: '第三次补测坡道' });
    assert.equal(third.reopened, false);
    assert.equal(third.needsApproval, true);
    assert.equal(store.floor(proj, f1).state, 'done');
    assert.ok(store.floor(proj, f1).pendingReopen);

    // Rejecting clears ticket without reopening
    const rej = store.resolveReopen(proj, f1, false);
    assert.equal(rej.reopened, false);
    assert.equal(store.floor(proj, f1).pendingReopen, null);
    assert.equal(store.floor(proj, f1).state, 'done');

    // Paid machine always requires user approval even on fresh floor
    const [f3, f4] = store.add(proj, [
      { template: 'research', name: '付费实验层', goal: '云显卡训练' },
      { template: 'build', name: '集成层', goal: '集成' },
    ]);
    store.finish(proj, f3, null, '首版完成');
    const paidRes = store.requestReopen(proj, f3, { fromFloorId: f4, note: '加跑一轮', paid: true });
    assert.equal(paidRes.reopened, false);
    assert.equal(paidRes.needsApproval, true);
    assert.match(paidRes.ticket.reason, /付费/);

    // Approving reopens the floor
    const ok = store.resolveReopen(proj, f3, true);
    assert.equal(ok.reopened, true);
    assert.equal(store.floor(proj, f3).state, 'active');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Neighborhood Guild shares matched cross-building gotchas & verified modules with zero overhead on unrelated queries', () => {
  const projA = '/workspace/secret-owner/chart-studio';
  const projB = '/workspace/secret-owner/budget-app';
  const fakeMemory = {
    listGotchas: folder => folder === projA
      ? [{ text: 'Canvas 绘图必须乘以 devicePixelRatio，否则高分屏模糊' }, { text: '导出 CSV 要带 UTF-8 BOM 防止 Excel 乱码' }]
      : [{ text: '当前项目自己的坑不要重复' }],
  };
  const fakeLibrary = {
    list: () => [{ id: 'mod-1', name: 'Canvas 折线图表组件', summary: '自适应 DPR 的轻量折线与面积图', tags: ['canvas', 'chart'] }],
  };

  // Unrelated query -> zero overhead
  const none = collectGuildContext({
    currentFolder: projB,
    query: '修改顶部导航栏的字体颜色',
    projects: [projA, projB],
    lessonsFor: fakeMemory.listGotchas,
    localLibrary: fakeLibrary,
  });
  assert.equal(none, '');

  // Matched query -> pulls sibling building gotcha + verified module without leaking paths
  const hit = collectGuildContext({
    currentFolder: projB,
    query: '用 canvas 画一个每月花销折线图表并支持导出 CSV',
    projects: [projA, projB],
    lessonsFor: fakeMemory.listGotchas,
    localLibrary: fakeLibrary,
  });
  assert.match(hit, /小区共享馆/);
  assert.match(hit, /chart-studio/);
  assert.match(hit, /devicePixelRatio/);
  assert.match(hit, /Canvas 折线图表组件/);
  assert.equal(hit.includes('/workspace/secret-owner'), false);
  assert.equal(hit.includes('当前项目自己的坑'), false);
});

test('Micro-Benchmark Probe in preflight evaluates user-declared .super-agent/probes.json deterministically from gatesFrom', async () => {
  const dir = tmpDir('sa-preflight-probe-');
  try {
    const projectDir = path.join(dir, 'project');
    const workCopy = path.join(dir, 'workcopy');
    fs.mkdirSync(path.join(projectDir, '.super-agent'), { recursive: true });
    fs.mkdirSync(workCopy, { recursive: true });

    fs.writeFileSync(path.join(projectDir, '.super-agent', 'probes.json'), JSON.stringify({
      probes: [{
        name: '渲染帧率',
        metricsFile: 'super_agent_metrics.json',
        thresholds: [
          { key: 'p95_ms', label: 'P95 帧耗时', op: '<=', target: 16, unit: 'ms' },
          { key: 'fps', label: '平均帧率', op: '>=', target: 55, unit: 'fps' },
        ],
      }],
    }));
    fs.writeFileSync(path.join(workCopy, 'app.js'), 'const ok = 1;\n');

    // Failing metric -> preflight blocks with exact numeric deficit
    fs.writeFileSync(path.join(workCopy, 'super_agent_metrics.json'), JSON.stringify({ metrics: { p95_ms: 24.5, fps: 48 } }));
    const failRes = await preflight.run({ cwd: workCopy, files: ['app.js'], gatesFrom: projectDir });
    assert.equal(failRes.ok, false);
    assert.match(failRes.summary, /渲染帧率/);
    assert.match(failRes.summary, /24\.5/);

    // Passing metric -> preflight succeeds with verifiable evidence
    fs.writeFileSync(path.join(workCopy, 'super_agent_metrics.json'), JSON.stringify({ metrics: { p95_ms: 6.2, fps: 60 } }));
    const passRes = await preflight.run({ cwd: workCopy, files: ['app.js'], gatesFrom: projectDir });
    assert.equal(passRes.ok, true);
    assert.match(passRes.summary, /微实验探针「渲染帧率」通过/);
    assert.match(passRes.summary, /6\.2/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

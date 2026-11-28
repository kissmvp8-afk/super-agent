'use strict';
// Unit tests for desktop workbench improvements: background OS notifications (notify.js) and plain-Chinese activity summaries (activity.js).
const test = require('node:test');
const assert = require('node:assert/strict');

const { Notifier, messageFor } = require('../src/notify');
const Activity = require('../src/renderer/activity');

test('notify: fires only when window is unfocused, deduplicates within cooldown, and routes click to onOpen', () => {
  const shown = [];
  const opened = [];
  let focused = false;
  let clock = 10000;
  class FakeNotification {
    constructor(opts) { this.opts = opts; this.handlers = {}; }
    static isSupported() { return true; }
    on(event, fn) { this.handlers[event] = fn; }
    show() { shown.push(this); }
  }
  const n = new Notifier({
    Notification: FakeNotification,
    isFocused: () => focused,
    onOpen: info => opened.push(info),
    now: () => clock,
    cooldownMs: 8000,
  });

  // Unfocused -> sends notification
  assert.equal(n.tell('paused', { folder: '/proj', request: 'r1', action: 'wait_person' }), true);
  assert.equal(shown.length, 1);
  assert.match(shown[0].opts.body, /等你验收/);

  // Same event within 8s cooldown -> suppressed
  clock += 3000;
  assert.equal(n.tell('paused', { folder: '/proj', request: 'r1', action: 'wait_person' }), false);
  assert.equal(shown.length, 1);

  // After cooldown -> fires again
  clock += 6000;
  assert.equal(n.tell('paused', { folder: '/proj', request: 'r1', action: 'wait_person' }), true);
  assert.equal(shown.length, 2);

  // Clicking notification routes back to project/request
  shown[1].handlers.click();
  assert.deepEqual(opened, [{ folder: '/proj', request: 'r1' }]);

  // Focused window -> never spams
  focused = true;
  clock += 10000;
  assert.equal(n.tell('paused', { folder: '/proj', request: 'r1', action: 'finished' }), false);
  assert.equal(shown.length, 2);

  // User-initiated stop never notifies even when unfocused
  focused = false;
  assert.equal(n.tell('paused', { folder: '/proj', request: 'r1', action: 'stopped' }), false);
  assert.equal(messageFor('outline', { name: '记账' }).body, '「记账」的大纲写好了，回来确认后就能开工');
});

test('activity: formats elapsed time and summarizes parallel runs, recent file changes, and trouble items', () => {
  assert.equal(Activity.elapsedWords(0), '0 秒');
  assert.equal(Activity.elapsedWords(45), '45 秒');
  assert.equal(Activity.elapsedWords(120), '2 分');
  assert.equal(Activity.elapsedWords(135), '2 分 15 秒');
  assert.equal(Activity.elapsedWords(3665), '1 小时 1 分');
  assert.equal(Activity.elapsedWords(-1), '');

  const workState = {
    finished: false,
    applied: false,
    runs: [
      { step: 3, module: 1, kind: 'write', provider: 'claude', model: 'opus', started_at: 960 },
      { step: 4, module: 2, kind: 'review', provider: 'codex', model: 'gpt-5', started_at: 980 },
    ],
    modules: [
      {
        index: 0, name: '记一笔账', done: true, state: 'done',
        steps: [
          { step_no: 1, kind: 'write', provider: 'claude', outcome: 'ok', started_at: 900, finished_at: 920, file_count: 3, summary: '完成存储逻辑\n怎么试：打开网页' },
          { step_no: 2, kind: 'review', provider: 'codex', outcome: 'ok', started_at: 921, finished_at: 930, file_count: 0, summary: '没有发现问题' },
        ],
      },
      { index: 1, name: '按月看总数', done: false, state: 'waiting', steps: [] },
      { index: 2, name: '导出 Excel', done: false, state: 'accepting', steps: [] },
    ],
  };

  const names = id => ({ claude: 'Claude', codex: 'ChatGPT' }[id] || id);
  const feed = Activity.summary(workState, { providerName: names, now: 1000 });
  assert.equal(feed.doneCount, 1);
  assert.equal(feed.totalCount, 3);
  assert.equal(feed.runningCount, 2);
  assert.match(feed.headline, /2 家 AI 并行推进中 · 已完成 1 \/ 3 个模块/);
  assert.equal(feed.running[0].elapsed, '40 秒');
  assert.equal(feed.running[1].elapsed, '20 秒');
  assert.equal(feed.recent[0].badge, '检查通过');
  assert.equal(feed.recent[1].badge, '写好了');
  assert.equal(feed.recent[1].fileCount, 3);
  assert.equal(feed.recent[1].summary, '完成存储逻辑');
  assert.equal(feed.trouble.length, 1);
  assert.equal(feed.trouble[0].kind, 'accepting');
});

test('backend round trip: work.message and work.retry with handoff through real Python backend', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Backend, findPython, repositoryRoot } = require('../src/backend');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-wb-'));
  const project = path.join(tmp, 'proj');
  fs.mkdirSync(project);
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(tmp, 'data') });
  try {
    const req = await backend.request('request.submit', { folder: project, text: '做一个记账工具' });
    const outline = {
      goal: '记账工具',
      modules: [
        {
          name: '记账录入', what: '录入一笔账', folder: 'entry', level: 'normal',
          criteria: [{ text: '保存成功', check: 'auto' }],
          dispatch: { write: { provider: 'claude', model: null }, review: { provider: 'codex', model: null } },
        },
      ],
    };
    const v = await backend.request('outline.edit', { folder: project, request: req.id, outline });
    await backend.request('outline.approve', { folder: project, request: req.id, version: v.version, digest: v.digest });
    await backend.request('work.start', { folder: project, request: req.id });

    // User sends steering message to module 0
    const afterMsg = await backend.request('work.message', { folder: project, request: req.id, module: 0, text: '金额按分存' });
    assert.equal(afterMsg.messages.length, 1);
    assert.equal(afterMsg.messages[0].from_name, '你');
    assert.equal(afterMsg.messages[0].text, '金额按分存');

    // Step fails MAX_FAILURES (2) times -> failed -> user hands off to codex
    for (let i = 0; i < 2; i++) {
      const next = await backend.request('work.next', { folder: project, request: req.id });
      if (i === 0) assert.match(next.prompt, /来自「你（用户补充）」：金额按分存/);
      await backend.request('work.finish', { folder: project, request: req.id, step: next.step, outcome: 'failed', message: '失败' });
    }
    const list = await backend.request('request.list', { folder: project });
    assert.deepEqual(list[0].attention, { accepting: 0, failed: 1 });
    const retried = await backend.request('work.retry', {
      folder: project, request: req.id, module: 0, note: '换种做法',
      handoff: { provider: 'codex', model: 'gpt-5.3-codex' },
    });
    assert.equal(retried.modules[0].state, 'waiting');
    assert.deepEqual(retried.modules[0].rescuer, { provider: 'codex', model: 'gpt-5.3-codex' });
    const handoffStep = await backend.request('work.next', { folder: project, request: req.id });
    assert.equal(handoffStep.provider, 'codex');
    assert.equal(handoffStep.model, 'gpt-5.3-codex');
    assert.match(handoffStep.prompt, /用户已改派你接手这个模块/);
  } finally {
    backend.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('attention-first autonomy: quiet notifications, settings.autopilot persistence, and Worker silent transient retry', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Settings } = require('../src/settings');
  const { Worker } = require('../src/worker');

  // 1. Quiet mode suppresses intermediate critique noise while notifying when the outline is ready and when all is done
  assert.equal(messageFor('critique', { name: '记账', quiet: true }), null);
  assert.equal(messageFor('applied', { name: '记账' }), null, 'nothing is ever put into the project folder by itself');
  assert.match(messageFor('paused', { name: '记账', action: 'finished' }).body, /回来看一眼/);
  assert.match(messageFor('outline_ready', { name: '记账' }).body, /大纲已自动打磨完毕/);

  // 2. Settings.autopilot persists cleanly across restarts
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-auto-'));
  try {
    const file = path.join(tmp, 'settings.json');
    const s1 = new Settings(file);
    assert.equal(s1.autopilot, false);
    s1.setAutopilot(true);
    const s2 = new Settings(file);
    assert.equal(s2.autopilot, true);
    s2.setAutopilot(false);
    assert.equal(new Settings(file).autopilot, false);
    // one switch, three levels; the earlier on/off switch reads as the middle level
    const s3 = new Settings(file);
    assert.equal(s3.handsOff, 'watch');
    s3.setHandsOff('full');
    assert.equal(new Settings(file).handsOff, 'full');
    assert.equal(new Settings(file).autopilot, true);
    assert.throws(() => s3.setHandsOff('max'));
    fs.writeFileSync(file, JSON.stringify({ autopilot: true }));
    assert.equal(new Settings(file).handsOff, 'easy');

    // 3. Worker silently retries once on a transient network blip without reporting failure to backend
    const project = path.join(tmp, 'proj');
    fs.mkdirSync(project);
    const { Backend, findPython, repositoryRoot } = require('../src/backend');
    const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(tmp, 'data') });
    try {
      const req = await backend.request('request.submit', { folder: project, text: '测试自动恢复' });
      const outline = {
        goal: '测试自动恢复',
        modules: [{
          name: '核心', what: '核心逻辑', folder: 'core', level: 'normal',
          criteria: [{ text: '视觉清晰', check: 'screenshot' }],
          dispatch: { write: { provider: 'claude', model: null }, review: { provider: 'codex', model: null } },
        }],
      };
      const v = await backend.request('outline.edit', { folder: project, request: req.id, outline });
      await backend.request('outline.approve', { folder: project, request: req.id, version: v.version, digest: v.digest });
      // Start with defer_person=true (hands-free mode)
      await backend.request('work.start', { folder: project, request: req.id, defer_person: true });
      let writeCalls = 0;
      const worker = new Worker({ owner: { assertWork() {} },
        call: (method, params) => backend.request(method, { folder: project, ...params }),
        workRoot: path.join(tmp, 'work'),
        secretOf: () => null,
        retryDelayMs: 10,
        run: async (provider, _prompt, options) => {
          if (options.mode === 'write') {
            writeCalls += 1;
            if (writeCalls === 1) throw new Error('fetch failed: ECONNRESET');
            fs.mkdirSync(path.join(options.cwd, 'modules', 'core'), { recursive: true });
            fs.writeFileSync(path.join(options.cwd, 'modules', 'core', 'app.js'), 'export const ok = true;\n');
            return { tail: '<<<RESULT_JSON\n{"summary":"做好了","how_to_try":"直接跑"}\nRESULT_JSON>>>' };
          }
          return { tail: '<<<REVIEW_JSON\n{"verdict":"ok","problems":[],"criteria":[{"index":1,"result":"pass","evidence":"检查通过"}]}\nREVIEW_JSON>>>' };
        },
      });
      await worker.begin(project, req.id);
      const st = await backend.request('work.state', { folder: project, request: req.id });
      assert.equal(writeCalls, 2, 'transient network error retried once silently');
      assert.equal(st.finished, true, 'defer_person finished end-to-end without stopping for wait_person');
      assert.equal(st.modules[0].steps.filter(x => x.outcome === 'failed').length, 0, 'no failed step recorded for transient blip');
      assert.equal(st.modules[0].criteria[0].decided_by, 'ai');
    } finally {
      backend.stop();
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('backend round trip: work.decide_all and work.defer_person mid-flight handover', async () => {
  const fs = require('node:fs');
  const os = require('node:os');
  const path = require('node:path');
  const { Backend, findPython, repositoryRoot } = require('../src/backend');
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-auto-rpc-'));
  const project = path.join(tmp, 'proj');
  fs.mkdirSync(project);
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir: path.join(tmp, 'data') });
  try {
    const req = await backend.request('request.submit', { folder: project, text: '测试一键验收' });
    const outline = {
      goal: '测试一键验收',
      modules: [
        {
          name: 'M1', what: 'M1', folder: 'm1', level: 'normal',
          criteria: [{ text: 'C1', check: 'screenshot' }, { text: 'C2', check: 'person' }],
          dispatch: { write: { provider: 'claude', model: null }, review: { provider: 'codex', model: null } },
        },
        {
          name: 'M2', what: 'M2', folder: 'm2', level: 'normal',
          criteria: [{ text: 'C3', check: 'person' }],
          dispatch: { write: { provider: 'claude', model: null }, review: { provider: 'codex', model: null } },
        },
      ],
    };
    const v = await backend.request('outline.edit', { folder: project, request: req.id, outline });
    await backend.request('outline.approve', { folder: project, request: req.id, version: v.version, digest: v.digest });
    await backend.request('work.start', { folder: project, request: req.id });
    for (const count of [2, 1]) {
      const w = await backend.request('work.next', { folder: project, request: req.id });
      await backend.request('work.finish', {
        folder: project, request: req.id, step: w.step, outcome: 'ok', commit: 'a'.repeat(40),
        output: '<<<RESULT_JSON\n{"summary":"ok","how_to_try":"try"}\nRESULT_JSON>>>',
      });
      const r = await backend.request('work.next', { folder: project, request: req.id });
      const items = Array.from({ length: count }, (_, i) => ({ index: i + 1, result: 'pass', evidence: 'ok' }));
      await backend.request('work.finish', {
        folder: project, request: req.id, step: r.step, outcome: 'ok',
        output: '<<<REVIEW_JSON\n' + JSON.stringify({ verdict: 'ok', problems: [], criteria: items }) + '\nREVIEW_JSON>>>',
      });
    }
    const afterM1 = await backend.request('work.decide_all', { folder: project, request: req.id, module: 0 });
    assert.deepEqual(afterM1.modules.map(m => m.state), ['done', 'accepting']);
    const afterDefer = await backend.request('work.defer_person', { folder: project, request: req.id, enabled: true, promote: true });
    assert.equal(afterDefer.defer_person, true);
    // never simply passed: the module waiting for the user is checked again by its checker under the hands-free rules
    assert.deepEqual(afterDefer.modules.map(m => m.state), ['done', 'reviewing']);
  } finally {
    backend.stop();
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

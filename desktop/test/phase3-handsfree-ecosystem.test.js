'use strict';
// Phase 3 unit & integration tests:
// - #9 Non-blocking Side Chat (per-project isolation, bounded turns, read-only prompt, clear)
// - #18 Lazy-Attach Companion Directories (0 overhead on unmatched tasks, read-only staged digest on match, overwrite safe)
// - #24 Project-level Scheduled Routine Tasks (CRUD, cadence nextRunAt, due tick(), overlap guard, failure reporting)
// - #26 Phone Coordinator Dispatch (/api/coordinator, /api/coordinator-send, slim view without paths/keys, idempotent draft)
// - Worker integration with stageLazyRefs

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');

const { SideChatStore, SideChatError, MAX_TURNS } = require('../src/side-chat');
const { ScheduleStore, ScheduleError } = require('../src/scheduler');
const { LazyRefStore, LazyRefError } = require('../src/lazy-refs');
const { PhoneLink, coordinatorView } = require('../src/phone');
const { Worker } = require('../src/worker');
const { messageFor } = require('../src/notify');

function tmpDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

// ---- #9 Side Chat ----------------------------------------------------------------------------------------------------------

test('SideChatStore isolates threads per project, enforces MAX_TURNS, builds read-only prompt, and persists', () => {
  const dir = tmpDir('sa-p3-sidechat-');
  try {
    const file = path.join(dir, 'side-chat.json');
    const store = new SideChatStore(file);
    assert.deepEqual(store.list('/proj/a'), []);
    assert.throws(() => store.append('/proj/a', 'user', '   '), SideChatError);

    for (let i = 0; i < MAX_TURNS + 4; i++) {
      store.append('/proj/a', i % 2 === 0 ? 'user' : 'assistant', 'msg-' + i);
    }
    store.append('/proj/b', 'user', 'other-project-question');

    assert.equal(store.list('/proj/a').length, MAX_TURNS);
    assert.equal(store.list('/proj/b').length, 1);

    const prompt = store.buildPrompt('/proj/b', {
      projectName: 'Demo',
      question: '数据库怎么分表？',
      briefGoal: '轻量化记账',
      projectFiles: ['index.js', 'db.js'],
      activeSummary: '1 条运行中',
    });
    assert.match(prompt, /旁路顾问/);
    assert.match(prompt, /不要修改任何文件/);
    assert.match(prompt, /轻量化记账/);
    assert.match(prompt, /数据库怎么分表/);

    // Reload from disk
    const reloaded = new SideChatStore(file);
    assert.equal(reloaded.list('/proj/b').length, 1);
    reloaded.clear('/proj/b');
    assert.deepEqual(reloaded.list('/proj/b'), []);
    assert.equal(reloaded.list('/proj/a').length, MAX_TURNS);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- #18 Lazy-Attach Companion Directories ---------------------------------------------------------------------------------

test('LazyRefStore incurs zero overhead on unmatched tasks and stages read-only digest when keywords match', () => {
  const dir = tmpDir('sa-p3-lazyref-');
  try {
    const mainProj = path.join(dir, 'frontend');
    const backendProj = path.join(dir, 'backend-api');
    const workLane = path.join(dir, 'lane');
    fs.mkdirSync(mainProj, { recursive: true });
    fs.mkdirSync(path.join(backendProj, 'src'), { recursive: true });
    fs.mkdirSync(workLane, { recursive: true });
    fs.writeFileSync(path.join(backendProj, 'README.md'), '# Backend API\nGET /api/orders returns list');
    fs.writeFileSync(path.join(backendProj, 'src', 'orders.js'), 'module.exports = {};');

    const store = new LazyRefStore(path.join(dir, 'lazy-refs.json'));
    assert.throws(() => store.add(mainProj, { folder: mainProj, keywords: 'self' }), LazyRefError);
    assert.throws(() => store.add(mainProj, { folder: path.join(dir, 'nonexistent') }), LazyRefError);

    const ref = store.add(mainProj, { folder: backendProj, keywords: '后端, api, schema', note: '订单服务端仓库' });
    assert.equal(ref.name, 'backend-api');
    assert.deepEqual(ref.keywords, ['后端', 'api', 'schema']);

    // Unrelated query -> 0 overhead, no .super-agent-refs created
    const unmatched = store.stageMatched(mainProj, '调整登录页按钮圆角颜色', workLane);
    assert.equal(unmatched, '');
    assert.equal(fs.existsSync(path.join(workLane, '.super-agent-refs')), false);

    // Matched query -> read-only digest staged, companion directory untouched
    const matched = store.stageMatched(mainProj, '接入后端订单 API 列表接口', workLane);
    assert.match(matched, /\.super-agent-refs\/linked-/);
    assert.match(matched, /订单服务端仓库/);
    const stagedFile = path.join(workLane, '.super-agent-refs', 'linked-' + ref.id + '.md');
    assert.equal(fs.existsSync(stagedFile), true);
    const content = fs.readFileSync(stagedFile, 'utf8');
    assert.match(content, /src\/orders\.js/);
    assert.match(content, /GET \/api\/orders/);

    // Re-staging over an existing 0o444 file must succeed without EACCES
    const matchedAgain = store.stageMatched(mainProj, '再查一下 api schema', workLane);
    assert.match(matchedAgain, /linked-/);

    store.remove(mainProj, ref.id);
    assert.deepEqual(store.list(mainProj), []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- #24 Project-level Scheduled Routine Tasks -----------------------------------------------------------------------------

test('ScheduleStore runs due tasks via tick(), guards concurrent runs, and records failure summaries', async () => {
  const dir = tmpDir('sa-p3-sched-');
  try {
    const project = path.join(dir, 'proj');
    fs.mkdirSync(project, { recursive: true });

    let clock = 1_700_000_000_000;
    const calls = [];
    let releaseFirst = null;
    const store = new ScheduleStore(path.join(dir, 'schedules.json'), {
      now: () => clock,
      executor: async task => {
        calls.push(task.id);
        if (task.kind === 'health_check') {
          await new Promise(resolve => { releaseFirst = resolve; });
          return { status: 'ok', summary: '全部 12 个测试通过' };
        }
        throw new Error('模拟依赖扫描报错');
      },
    });

    assert.throws(() => store.add(project, { kind: 'coordinator_prompt', prompt: '' }), ScheduleError);
    assert.throws(() => store.add(project, { kind: 'shell_exec' }), ScheduleError);

    const t1 = store.add(project, { name: '每小时体检', kind: 'health_check', cadence: 'hourly' });
    const t2 = store.add(project, { name: '依赖巡检', kind: 'dependency_audit', cadence: 'daily' });
    const t3 = store.add(project, { name: '手动体检', kind: 'health_check', cadence: 'manual' });
    assert.equal(t3.nextRunAt, null);

    // Not due yet
    assert.equal((await store.tick()).length, 0);

    // Overlap guard: concurrent runNow on the same task throws ScheduleError
    const firstPromise = store.runNow(project, t1.id);
    await new Promise(r => setImmediate(r));
    await assert.rejects(() => store.runNow(project, t1.id), ScheduleError);
    releaseFirst();
    const res1 = await firstPromise;
    assert.equal(res1.task.lastStatus, 'ok');
    assert.match(res1.task.lastSummary, /12 个测试通过/);

    // Advance 25 hours -> t2 (daily) becomes due; t1 (hourly) also due; t3 (manual) skipped
    store.toggle(project, t1.id, false); // pause t1 so only t2 runs
    clock += 25 * 60 * 60 * 1000;
    const ran = await store.tick();
    assert.equal(ran.length, 1);
    assert.equal(ran[0].task.id, t2.id);
    assert.equal(ran[0].task.lastStatus, 'failed');
    assert.match(ran[0].task.lastSummary, /模拟依赖扫描报错/);

    // Verify notification formatter handles schedule_alert
    const note = messageFor('schedule_alert', { name: '每日体检', reason: '2 个测试失败' });
    assert.ok(note && note.body.includes('每日体检') && note.body.includes('2 个测试失败'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- #26 Phone Coordinator Dispatch ----------------------------------------------------------------------------------------

test('PhoneLink /api/coordinator and /api/coordinator-send return slim view without paths and dedupe offline drafts', async () => {
  const dir = tmpDir('sa-p3-phone-');
  const sentTexts = [];
  const messages = [{ id: 'm1', role: 'coordinator', text: '欢迎，随时可以派活', at: 1000 }];
  const fakeHub = () => ({
    folder: '/Users/secret/private-project',
    mode: 'project',
    brief: { goal: '做一个极简记账应用', redlines: 'secret-token-should-not-leak' },
    overview: { attentionCount: 1 },
    messages,
  });

  const phone = new PhoneLink({
    dataDir: dir,
    interfaces: { eth0: [{ family: 'IPv4', address: '192.168.1.50', internal: false }] },
    actions: {
      appState: async () => ({ project: '记账', projectFolder: '/Users/secret/private-project', working: [] }),
      listProjects: async () => [{ folder: '/Users/secret/private-project', name: '记账', current: true, items: [] }],
      listRequests: async () => [],
      coordinatorState: async () => fakeHub(),
      sendCoordinator: async text => {
        sentTexts.push(text);
        messages.push({ id: 'm' + (messages.length + 1), role: 'user', text, at: 2000 });
        messages.push({ id: 'm' + (messages.length + 1), role: 'coordinator', text: '收到，已安排：' + text, at: 2001 });
        return { hub: fakeHub() };
      },
    },
  });

  try {
    const addr = await phone.start(0, '127.0.0.1');
    const base = 'http://127.0.0.1:' + addr.port;
    const { url } = phone.pairing();
    const code = url.split('#pair=')[1];

    const pairRes = await fetch(base + '/api/pair', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, name: 'TestPhone' }),
    });
    const { token } = await pairRes.json();
    const auth = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token };

    // GET coordinator state
    const cRes = await fetch(base + '/api/coordinator', { method: 'POST', headers: auth, body: '{}' });
    assert.equal(cRes.status, 200);
    const cView = await cRes.json();
    assert.equal(cView.mode, 'project');
    assert.equal(cView.goal, '做一个极简记账应用');
    assert.equal(cView.attentionCount, 1);
    assert.equal(cView.messages.length, 1);
    // Must never leak local file path or redlines/keys
    assert.equal(JSON.stringify(cView).includes('/Users/secret'), false);
    assert.equal(JSON.stringify(cView).includes('secret-token'), false);

    // Send message with draft id; resend same draft id must be idempotent
    const payload = JSON.stringify({ text: '帮我把导出 CSV 加上', draft: 'draft_coord_1234' });
    const s1 = await (await fetch(base + '/api/coordinator-send', { method: 'POST', headers: auth, body: payload })).json();
    const s2 = await (await fetch(base + '/api/coordinator-send', { method: 'POST', headers: auth, body: payload })).json();
    assert.equal(sentTexts.length, 1);
    assert.equal(s1.messages.length, 3);
    assert.equal(s2.messages.length, 3);
    assert.match(s1.messages[2].text, /帮我把导出 CSV 加上/);

    // Sanity check coordinatorView on null
    assert.deepEqual(coordinatorView(null), { mode: 'simple', goal: '', attentionCount: 0, messages: [] });
  } finally {
    await phone.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Worker + stageLazyRefs integration ------------------------------------------------------------------------------------

test('Worker invokes stageLazyRefs with project folder and task prompt and appends staged note to AI prompt', async () => {
  const dir = tmpDir('sa-p3-worker-lazy-');
  try {
    const proj = path.join(dir, 'app');
    const comp = path.join(dir, 'shared-schema');
    fs.mkdirSync(proj, { recursive: true });
    fs.mkdirSync(comp, { recursive: true });
    fs.writeFileSync(path.join(proj, 'index.js'), 'console.log(1);\n');
    fs.writeFileSync(path.join(comp, 'README.md'), '# Shared Schema\nUser { id, email }');

    const lazyStore = new LazyRefStore(path.join(dir, 'lazy.json'));
    lazyStore.add(proj, { folder: comp, keywords: 'schema, 字段', note: '公共数据定义' });

    const seenPrompts = [];
    let stepCalls = 0;
    const worker = new Worker({
      workRoot: path.join(dir, 'work'),
      secretOf: () => null,
      stageLazyRefs: (folder, query, cwd) => lazyStore.stageMatched(folder, query, cwd),
      call: async (method) => {
        if (method === 'work.next') {
          if (stepCalls++ === 0) {
            return {
              action: 'write',
              module: 0,
              name: '用户表单',
              step: 's1',
              provider: 'claude',
              prompt: '根据 schema 字段实现用户表单',
              reuse: [],
            };
          }
          return { action: 'finished' };
        }
        if (method === 'work.finish') return { ok: true };
        return {};
      },
      run: async (_provider, prompt, opts) => {
        seenPrompts.push({ prompt, cwd: opts.cwd });
        fs.writeFileSync(path.join(opts.cwd, 'form.js'), 'export const ok = true;\n');
        return { tail: 'DONE' };
      },
      preflight: async () => ({ ok: true, checks: [] }),
    });

    await worker.begin(proj, 'req-lazy-1');

    assert.equal(seenPrompts.length, 1);
    assert.match(seenPrompts[0].prompt, /按需挂载的关联参考目录/);
    assert.match(seenPrompts[0].prompt, /公共数据定义/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

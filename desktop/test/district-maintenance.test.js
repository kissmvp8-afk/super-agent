'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Cleaner, team, PERIOD } = require('../src/cleaner');
const { START, END, readLessons } = require('../src/obsidian');
const { districtView, projectId } = require('../src/attention');
const { findings } = require('../src/patrol');

function fixture(t) {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-district-'));
  t.after(() => fs.rmSync(temp, { recursive: true, force: true }));
  const root = path.join(temp, 'vault');
  fs.mkdirSync(root);
  const project = { folder: '/work/甲', name: '甲' };
  let now = Date.UTC(2026, 10, 27, 12);
  const calls = [],
    approvals = [];
  const deps = {
    sites: () => [{ root, projects: [project], experts: true }],
    frequency: () => 'weekly',
    idle: () => true,
    busy: () => false,
    now: () => now,
    models: () => team(['codex', 'glm'], {}),
    confirm: async (_, names) => {
      approvals.push(names);
      return true;
    },
    async ask(job, prompt) {
      calls.push({ job, prompt });
      if (prompt.includes('<<<AUDIT_JSON')) return '<<<AUDIT_JSON {"pass":true} AUDIT_JSON>>>';
      const input = JSON.parse(prompt.split('\n').at(-1));
      return '<<<CLEAN_JSON ' + JSON.stringify({ body: input.规则整理草案 }) + ' CLEAN_JSON>>>';
    },
    changed() {},
  };
  const file = (parts, body) => {
    const dest = path.join(root, ...parts);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const bytes = Buffer.from(
      '\uFEFF我的前言  \r\n' +
        START +
        '\r\n' +
        body.replace(/\r?\n/g, '\r\n') +
        '\r\n' +
        END +
        '\r\n\r\n手写的密钥在这里，不发给模型  \t\r\n',
    );
    fs.writeFileSync(dest, bytes);
    return { dest, bytes, rel: parts.join('/') };
  };
  return {
    root,
    project,
    temp,
    deps,
    cleaner: new Cleaner(deps),
    calls,
    approvals,
    file,
    advance: (days = 8) => {
      now += days * 86400000;
    },
  };
}
const handoff = ['Super Agent', '甲', '资料室', '研究层.md'];
test('cleanup validates two vendors, preserves original bytes, and leaves an Obsidian receipt beside the archive', async (t) => {
  const x = fixture(t);
  x.file(
    ['Super Agent', '甲', '需求', '实验', '总览.md'],
    '## 模块\n- [[模块 1 正在用]] · 做好了 · `modules/live/`\n\n## 接手指南\n- 做好的东西已经放进项目文件夹',
  );
  const note = x.file(
    handoff,
    '# 交接包\n- 必须测 3 次，出处 https://example.org/ex\n- 必须测 3 次，出处 https://example.org/ex\n- 旧版记录使用 `modules/old/`\n\n```json\n{"value":3}\n```',
  );
  const card = x.file(
    ['Super Agent', '专家公寓', '实验专家', '知识.md'],
    '- 【项目验证】必须留存 3 次观测\n- 【项目验证】必须留存 3 次观测',
  );
  const untouched = x.file(['Super Agent', '甲', '个人日记.md'], '- 一样\n- 一样');
  await x.cleaner.tick();
  assert.deepEqual(
    x.calls.map((c) => c.job.id),
    ['codex', 'glm', 'codex', 'glm'],
  );
  assert.ok(
    x.calls.every(
      (c) => !c.prompt.includes('手写的密钥') && !c.prompt.includes(x.root) && !c.prompt.includes('"value":3'),
    ),
  );
  const saved = fs.readFileSync(note.dest, 'utf8'),
    original = note.bytes.toString();
  assert.equal(saved.split(START)[0], original.split(START)[0]);
  assert.equal(saved.split(END)[1], original.split(END)[1]);
  assert.equal(saved.match(/必须测 3 次/g).length, 1);
  assert.match(saved, /modules\/old\/`〔已过时/);
  assert.ok(saved.includes('```json\r\n{"value":3}\r\n```'));
  const { last, pending } = x.cleaner.view();
  assert.deepEqual(pending, []);
  assert.match(last.summary, /整理了 2 篇.*合并 2 条.*标记 1 条/);
  assert.equal(x.approvals.length, 1);
  for (const n of [card, note]) assert.deepEqual(fs.readFileSync(path.join(x.root, last.archive, n.rel)), n.bytes);
  assert.deepEqual(fs.readFileSync(untouched.dest), untouched.bytes);
  const logdir = path.join(x.root, 'Super Agent', '清洁记录');
  const receipt = fs.readFileSync(path.join(logdir, fs.readdirSync(logdir)[0]), 'utf8');
  assert.ok(receipt.includes(note.rel) && receipt.includes(last.archive));
  x.advance();
  const restarted = new Cleaner(x.deps);
  await restarted.tick();
  assert.equal(x.calls.length, 4);
  assert.equal(x.approvals.length, 1);
  assert.equal(fs.readdirSync(logdir).length, 1);
});
test('a missing requirement, measurement, source or negative independent audit keeps the complete original and reports once', async (t) => {
  for (const omit of ['必须进行复核', '20 毫秒', 'https://example.org/paper', 'audit']) {
    const x = fixture(t),
      n = x.file(handoff, '- 必须进行复核\n- 延迟 20 毫秒\n- 出处 https://example.org/paper\n- 核对\n- 核对');
    const normal = x.deps.ask;
    x.deps.ask = async (...args) => {
      const data = await normal(...args);
      return omit === 'audit' ? data.replace('"pass":true', '"pass":false') : data.replace(omit, '省略');
    };
    await x.cleaner.tick();
    assert.deepEqual(fs.readFileSync(n.dest), n.bytes);
    const failure = x.cleaner.view().pending[0];
    assert.ok(failure, omit);
    assert.equal(failure.folder, x.project.folder);
    x.advance();
    const again = new Cleaner(x.deps);
    await again.tick();
    assert.equal(x.calls.length, 2);
    assert.equal(again.view().pending.length, 1);
    await again.keep(failure.id);
    assert.deepEqual(again.view().pending, []);
    assert.deepEqual(fs.readFileSync(n.dest), n.bytes);
  }
});
test('deduplicates verified lesson cards within one project and retains the original facts through the linked card', async (t) => {
  const x = fixture(t),
    body = '已验证的经验：必须保留出处 https://example.org/guide 并记录 3 次';
  const names = ['a'.repeat(20), 'b'.repeat(20)].map((id) =>
    x.file(['Super Agent', '甲', '经验库', id + '.md'], body),
  );
  await x.cleaner.tick();
  assert.equal(readLessons(x.root, '甲').length, 1);
  assert.match(fs.readFileSync(names[1].dest, 'utf8'), /已并入：\[\[a+\]\]/);
  assert.ok(x.calls.at(-1).prompt.includes(body));
  assert.deepEqual(
    fs.readFileSync(path.join(x.root, x.cleaner.view().last.archive, names[1].rel)),
    names[1].bytes,
  );
});
test('offline, disabled, occupied and unchanged vaults never start a model; changes during review are preserved', async (t) => {
  const x = fixture(t),
    n = x.file(handoff, '- 重复条目\n- 重复条目');
  const away = path.join(x.temp, 'disconnected');
  fs.renameSync(x.root, away);
  await x.cleaner.tick();
  assert.equal(fs.existsSync(x.root), false);
  fs.renameSync(away, x.root);
  x.deps.busy = () => true;
  await x.cleaner.tick();
  x.deps.busy = () => false;
  x.deps.frequency = () => 'off';
  await x.cleaner.tick();
  x.deps.frequency = () => 'weekly';
  x.deps.idle = () => false;
  await x.cleaner.tick();
  assert.equal(x.calls.length, 0);
  x.deps.idle = () => true;
  const normal = x.deps.ask;
  x.deps.ask = async (...args) => {
    const result = await normal(...args);
    if (args[1].includes('<<<AUDIT_JSON')) fs.appendFileSync(n.dest, '正在写的旁注');
    return result;
  };
  await x.cleaner.tick();
  assert.ok(fs.readFileSync(n.dest, 'utf8').endsWith('正在写的旁注'));
  assert.deepEqual(x.cleaner.view().pending, []);
  assert.equal(fs.existsSync(path.join(x.root, 'Super Agent', '归档')), false);
  x.advance();
  x.deps.ask = normal;
  await x.cleaner.tick();
  assert.equal(x.calls.length, 4);
  assert.ok(fs.readFileSync(n.dest, 'utf8').endsWith('正在写的旁注'));
});
test('notes behind links, hard links, unmarked text, and credentials never enter prompts or writes', async (t) => {
  const x = fixture(t),
    outside = path.join(x.temp, 'outside');
  fs.mkdirSync(outside);
  const n = x.file(handoff, '- 里面有 password: SECRET123\n- 里面有 password: SECRET123');
  const dir = path.dirname(n.dest),
    target = path.join(outside, 'user.md');
  fs.writeFileSync(target, START + '\n- 重复\n- 重复\n' + END);
  fs.symlinkSync(target, path.join(dir, 'link.md'));
  fs.linkSync(target, path.join(dir, 'hard.md'));
  fs.writeFileSync(path.join(dir, 'private.md'), '没有标记\n- 重复\n- 重复');
  await x.cleaner.tick();
  assert.equal(x.calls.length, 0);
  assert.equal(x.approvals.length, 0);
  assert.deepEqual(fs.readFileSync(n.dest), n.bytes);
});
test('three building flags share the actionable module, floor, budget, audit and five patrol findings', () => {
  const now = Date.now(),
    old = now - 30 * 60000;
  const folders = ['/machine/A', '/machine/B', '/machine/C'];
  const projects = folders.map((folder, i) => ({
    folder,
    name: ['甲', '乙', '丙'][i],
    items: [],
    brief: { floors: [] },
  }));
  const floor = {
    id: 'ground',
    name: '建造层',
    template: 'build',
    level: 1,
    rooms: [{ id: 'req', text: '开工' }],
  };
  projects[0].brief.floors = [floor];
  projects[0].items = [
    {
      id: 'req',
      text: '开工',
      work: {},
      waitingModules: [
        { state: 'failed', index: 0, name: '保存' },
        { state: 'accepting', index: 1, name: '按钮' },
      ],
    },
  ];
  projects[1].brief.floors = [
    {
      id: 'r',
      name: '研究层',
      level: 2,
      template: 'research',
      rooms: [{ id: 'train', text: '训练', need: { kind: 'paid', words: '批准这一轮租机' } }],
      reopenTickets: [{ id: 'ticket', note: '多测一次' }],
    },
  ];
  const evidence = {
    projects: folders.map((folder, i) => ({
      folder,
      steps: i === 0 ? [{ request: 'req', step: 'w', name: '写', lastActivity: old }] : [],
      training: i === 1 ? [{ request: 'train', name: '训练机', job: 'j', lastSeen: old }] : [],
      checks: i === 2 ? [{ request: 'c', module: 0, signature: 's', count: 2, name: '检查' }] : [],
    })),
    disks: [{ device: 7, total: 50e9, free: 1e6, folder: folders[2] }],
    quotas: [{ id: 'claude', name: 'Claude', left: 5, resetsAt: now + 60000, at: now }],
  };
  const state = {
    budget: { reached: true, month: '2026-11', pending: [{ id: 'pay', amount: 1, label: '下一次调用' }] },
    cleaner: { pending: [{ id: 'audit-id', folder: folders[0], name: '研究交接.md' }] },
    patrol: findings(evidence, { now }),
  };
  const snapshot = () => districtView(projects, state).items;
  const counts = (rows) =>
    [...folders.map(projectId), null].map((id) => rows.filter((row) => row.project === id).length);
  const rows = snapshot();
  assert.deepEqual(counts(rows), [4, 3, 2, 3]);
  assert.equal(rows.filter((row) => row.kind === 'patrol').length, 5);
  assert.equal(new Set(rows.map((r) => r.id)).size, rows.length);
  assert.equal(JSON.stringify(rows).includes('/machine/'), false);
  assert.equal(rows.find((r) => r.kind === 'accepting').module, 1);
  assert.equal(rows.find((r) => r.kind === 'paid').mobile, true);
  assert.equal(rows.find((r) => r.kind === 'reopen').floor, 'r');
  assert.equal(rows.find((r) => r.kind === 'audit').mobile, false);
  evidence.projects[2].checks = [];
  evidence.disks = [];
  state.patrol = findings(evidence, { now });
  const after = snapshot();
  assert.deepEqual(counts(after), [4, 3, 0, 3]);
  assert.deepEqual(
    after.map((r) => r.id),
    rows.filter((r) => r.project !== projectId(folders[2])).map((r) => r.id),
  );
});
test('a long handoff is summarized in bounded sections with a separate reviewer for each; unchanged text costs nothing', async (t) => {
  const x = fixture(t),
    paragraph = '保留原始曲线，用它比较每一轮的结果。'.repeat(48);
  const note = x.file(
    handoff,
    Array(45).fill(paragraph).join('\n') + '\n必须引用官方出处 https://example.org/lab',
  );
  const mock = x.deps.ask;
  x.deps.ask = async (...args) => {
    const reply = await mock(...args);
    if (args[1].includes('<<<AUDIT_JSON')) return reply;
    const raw = JSON.parse(args[1].split('\n').at(-1)).原文;
    const summary =
      '保留原始曲线，逐轮比较。' + (raw.includes('必须引用') ? '\n必须引用官方出处 https://example.org/lab' : '');
    return '<<<CLEAN_JSON ' + JSON.stringify({ body: summary }) + ' CLEAN_JSON>>>';
  };
  await x.cleaner.tick();
  assert.ok(x.calls.length >= 6);
  assert.ok(x.calls.every((c) => c.prompt.length < 30000));
  assert.equal(x.cleaner.view().pending.length, 0);
  assert.ok(fs.readFileSync(note.dest, 'utf8').length < note.bytes.length / 8);
  const count = x.calls.length;
  x.advance();
  await x.cleaner.tick();
  assert.equal(x.calls.length, count);
});
test('work starting during review defers the note; a refused vault or exhausted monthly budget never changes it', async (t) => {
  const x = fixture(t),
    n = x.file(handoff, '- 重复\n- 重复'),
    normal = x.deps.ask;
  let busy = false;
  x.deps.busy = () => busy;
  x.deps.ask = async (...args) => {
    const r = await normal(...args);
    if (args[1].includes('<<<AUDIT_JSON')) busy = true;
    return r;
  };
  await x.cleaner.tick();
  assert.deepEqual(fs.readFileSync(n.dest), n.bytes);
  busy = false;
  x.advance();
  x.deps.confirm = async () => false;
  await x.cleaner.tick();
  assert.equal(x.calls.length, 2);
  x.advance();
  x.deps.confirm = async () => true;
  const { MonthlyBudget } = require('../src/budget'),
    budget = new MonthlyBudget(path.join(x.temp, 'test-budget.json'));
  budget.setLimit(0);
  x.deps.ask = async (job, prompt, signal) =>
    (
      await budget.runAI(
        job.id,
        prompt,
        { model: job.model, signal },
        {
          name: job.id,
          timeout: 1000,
          run: async () => ({ output: await normal(job, prompt) }),
          usage: { record() {} },
        },
      )
    ).output;
  const task = x.cleaner.tick();
  await new Promise((resolve) => setImmediate(resolve));
  const pending = budget.view().pending;
  assert.equal(pending.length, 1);
  assert.equal(x.calls.length, 3);
  assert.equal(districtView([], { budget: budget.view() }).items.filter((i) => i.payment).length, 1);
  budget.answer(pending[0].id, false);
  await task;
  assert.deepEqual(fs.readFileSync(n.dest), n.bytes);
  assert.deepEqual(x.cleaner.view().pending, []);
});
test('cleaner selects a cheap available subscription and an independent reviewer, respecting exhausted quotas', () => {
  assert.deepEqual(
    team(['claude', 'glm', 'codex', 'deepseek', 'kimi'], { codex: { left: 0 }, claude: { left: 4 } }).map(
      (j) => j.id,
    ),
    ['kimi', 'glm', 'deepseek', 'claude'],
  );
  assert.equal(PERIOD.weekly, 7 * 86400000);
});
test('a notice leaves the list once seen; a decision stays, marked seen and moved after the new ones', () => {
  const now = Date.UTC(2026, 10, 28, 12);
  const state = {
    budget: { reached: true, month: '2026-11', pending: [{ id: 'pay', amount: 1, label: '下一次调用' }] },
    patrol: findings({ projects: [], disks: [], quotas: [{ id: 'claude', name: 'Claude', left: 2, resetsAt: now + 60000, at: now }] }, { now }),
  };
  const first = districtView([], state);
  const notice = first.items.find((r) => r.kind === 'patrol');
  const decision = first.items.find((r) => r.kind !== 'patrol');
  assert.ok(notice && notice.notice && !notice.seen);
  assert.ok(decision && !decision.notice);
  assert.equal(first.unseen, first.items.length);
  const seen = Object.fromEntries(first.ids.map((id) => [id, true]));
  const later = districtView([], { ...state, seen });
  assert.equal(later.items.some((r) => r.id === notice.id), false);
  assert.equal(later.items.find((r) => r.id === decision.id).seen, true);
  assert.equal(later.unseen, 0);
  assert.ok(later.ids.includes(notice.id));
  // a new notice arriving later is shown before the decision already looked at
  state.patrol = findings({ projects: [], disks: [], quotas: [{ id: 'claude', name: 'Claude', left: 1, resetsAt: now + 99000, at: now }] }, { now });
  const next = districtView([], { ...state, seen });
  assert.equal(next.items[0].kind, 'patrol');
  assert.equal(next.items[0].seen, false);
  assert.equal(next.unseen, 1);
});

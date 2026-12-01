'use strict';
const { checkedOptions } = require('./survey-fixture');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { FloorStore } = require('../src/floors');
const { register } = require('../src/floor-actions');
const { splitReport } = require('../src/floor-mail');
const { Patrol, findings } = require('../src/patrol');
const { readLessons, writeLesson } = require('../src/obsidian');
const { collectGuildContext } = require('../src/neighborhood-guild');
const { Documents } = require('../src/documents');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-handoff-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('five evidence-based patrol rules, silence when healthy, no duplicate notification after restart', async t => {
  const dir = temp(t), now = Date.now(), old = now - 30 * 60000;
  const empty = { projects: [], disks: [], quotas: [] };
  const sample = {
    projects: [{
      folder: '/project',
      steps: [{ name: '编写', request: 'r', step: 3, lastActivity: old }],
      training: [{ name: '训练机', request: 't', job: 'j', lastSeen: old }],
      checks: [{ request: 'r', module: 0, signature: 'missing data', count: 2, name: '导入' }],
    }],
    disks: [{ device: 7, folder: '/project', total: 50e9, free: 20e6 }],
    quotas: [{ id: 'claude', name: 'Claude', left: 5, at: now, resetsAt: now + 60000 }],
  };
  assert.deepEqual(findings(empty), []);
  assert.deepEqual(findings(sample).map(x => x.key.split(':')[0]), ['step', 'train', 'check', 'disk', 'quota']);
  const sent = [];
  let evidence = sample;
  const open = () => new Patrol(path.join(dir, 'seen.json'), { read: async () => evidence, report: i => sent.push(i), changed() {} });
  const guard = open();
  await guard.check();
  await guard.check();
  await open().check();
  assert.equal(sent.length, 5);
  evidence = empty;
  await guard.check();
  assert.deepEqual(guard.items, []);
  assert.equal(sent.length, 5);
});

test('the guild reads relevant managed vault text, respects private annotations and forgets retired cards', t => {
  const vault = temp(t), a = '/projects/甲', b = '/projects/乙';
  const source = 'Canvas 绘图要乘 devicePixelRatio，否则高分屏模糊，文件 /home/name/secret.js';
  writeLesson(vault, '甲', source);
  const [card] = readLessons(vault, '甲');
  const file = path.join(vault, 'Super Agent', '甲', '经验库', card.id + '.md');
  fs.appendFileSync(file, '我的私密观察，不要分享。');
  writeLesson(vault, '甲', source);
  const saved = fs.readFileSync(file, 'utf8');
  assert.match(saved, /我的私密观察/);
  assert.doesNotMatch(saved, /\/home\/name/);
  const search = query => collectGuildContext({
    currentFolder: b, query, projects: [a, b], lessonsFor: folder => readLessons(vault, path.basename(folder)),
  });
  assert.match(search('Canvas 绘图'), /devicePixelRatio/);
  assert.doesNotMatch(search('Canvas 绘图'), /我的私密观察/);
  assert.equal(search('清算银行的利息'), '');
  writeLesson(vault, '甲', source, { retire: true });
  writeLesson(vault, '甲', source, { onlyMissing: true });
  assert.equal(search('Canvas 绘图'), '');
});

test('the building manager delivers supplements and exchanges questions without waking a model', async t => {
  const root = temp(t), folder = path.join(root, 'tita');
  fs.mkdirSync(folder);
  const handlers = {}, items = new Map(), plans = [];
  const backend = { async request(method, args) {
    if (method === 'request.list') return [...items.values()];
    if (method !== 'request.submit_suggestions') assert.fail(method);
    const key = args.message_id;
    if (!items.has(key)) items.set(key, { id: 'r' + (items.size + 1), text: args.suggestions[0].text });
    return [items.get(key)];
  } };
  const app = register({
    handle: (id, fn) => { handlers[id] = fn; }, dataDir: root, projectInfo: () => ({ folder }), backend: () => backend,
    settings: { notesVault: () => null, roles: {} }, runAI: () => assert.fail('read-only questions must not start another model'),
    secretOf: () => null, agents: () => [], critic: () => null, send() {}, notify() {}, planRequest: (_, id) => plans.push(id),
  });
  const [lower, upper] = app.floors.add(folder, [{ template: 'build', goal: '测刹车' }, { template: 'build', goal: '定方案' }]);
  app.floors.assign(folder, upper, 'writer');
  app.floors.assign(folder, lower, 'engineer');
  const lowerFloor = () => app.floors.floor(folder, lower);
  const upperFloor = () => app.floors.floor(folder, upper);
  const finish = () => app.floors.finish(folder, lower, { distance: 1.2 }, '制动距离是 1.2 米。');
  const ask = (kind, text, extra) => app.manager.deliver(folder, 'writer', [{ kind, text, floor: lower, ...extra }]);
  finish();
  await ask('question', '制动距离是多少');
  assert.match(upperFloor().mail.at(-1).text, /1.2/);
  await ask('question', '校准温度区间');
  const pending = lowerFloor().mail.at(-1);
  assert.match(pending.text, /校准温度/);
  await app.manager.deliver(folder, 'engineer', [{ kind: 'answer', floor: upper, replyTo: pending.key, text: '本批次为 20～25 ℃。' }]);
  assert.match(upperFloor().mail.at(-1).text, /20～25/);

  for (let i = 1; i <= 2; i++) {
    await ask('reopen', '补第 ' + i + ' 张图');
    assert.equal(lowerFloor().state, 'active');
    assert.equal(items.size, i);
    finish();
  }
  await ask('reopen', '再补一张图');
  assert.equal(items.size, 2);
  const first = lowerFloor().pendingReopen.id;
  await ask('reopen', '复核新增的设备', { large: true });
  const resolve = (approve, ticket) => handlers['floors:resolve-reopen'](lower, approve, ticket);
  await resolve(true, first);
  const next = lowerFloor().pendingReopen;
  assert.equal(next.note, '复核新增的设备');
  await assert.rejects(resolve(true, first), /已处理/);
  await resolve(false, next.id);
  assert.deepEqual([...items.values()].map(x => x.text), ['补第 1 张图', '补第 2 张图', '再补一张图']);
  assert.equal(plans.length, 3);
});

test('manager mail leaves the original module messages in the report', () => {
  const moduleMail = { to: '报表', text: '字段已经更新' };
  const floorMail = { to: '楼总管', floor: 'f-lower', kind: 'reopen', text: '请补量程' };
  const marked = '<<<RESULT_JSON\n' + JSON.stringify({ summary: '完成', messages: [moduleMail, floorMail] }) + '\nRESULT_JSON>>>';
  const { clean, messages } = splitReport(marked);
  assert.deepEqual(messages, [floorMail]);
  assert.deepEqual(JSON.parse(clean.split('\n')[1]).messages, [moduleMail]);
});

test('the reviewer must be independent and the next floor receives the reviewed sources', async t => {
  const root = temp(t), floors = new FloorStore(path.join(root, 'floors.json')), folder = path.join(root, 'tita');
  fs.mkdirSync(folder);
  const [survey, research] = floors.add(folder, [{ template: 'survey' }, { template: 'research' }]);
  floors.assign(folder, survey, 'r');
  const sources = ['制动周报'];
  fs.writeFileSync(path.join(folder,'制动周报.md'),'调摩擦和调奖励均可在现有仿真下验证。');
  const draft = { options: [{ title: '调摩擦', tradeoff: '可能降低稳定性' }, { title: '调奖励', tradeoff: '可快速验证' }],
    chosen: '调奖励', reason: '能在现有仿真条件下验证', sources };
  const calls = [];
  let checker = 'claude';
  const docs = new Documents({
    dir: path.join(root, 'reports'), who: () => ({ maker: 'claude', checker }), context: () => '',
    manager: { context: () => '', deliver() {} }, changed() {},
    runAI: async id => {
      calls.push(id);
      const obj = id === 'claude' ? draft : { pass: true, note: '两种方案均有依据', checks: checkedOptions(['调摩擦','调奖励'],'调摩擦和调奖励均可在现有仿真下验证') };
      return { tail: '<<<DOCUMENT_JSON\n' + JSON.stringify(obj) + '\nDOCUMENT_JSON>>>' };
    },
    publish: s => floors.finish(folder, survey, s.draft, s.handoff),
  });
  docs.create(folder, 'r', 'survey', '缩短 tita 刹车距离');
  await Promise.all([docs.start('r'), docs.start('r')]);
  assert.equal(docs.get('r').status, 'waiting');
  assert.deepEqual(calls, ['claude']);
  checker = 'codex';
  await docs.start('r');
  assert.equal(docs.get('r').status, 'done');
  assert.deepEqual(calls, ['claude', 'codex']);
  const handoff = floors.room(folder, research)[0].package;
  assert.equal(handoff.chosen, '调奖励');
  assert.deepEqual(handoff.sources, sources);
});

test('floors:topic confirm preserves user-edited per-floor tasks and falls back when blank', async t => {
  const root = temp(t), folder = path.join(root, 'topic-edit');
  fs.mkdirSync(folder);
  const handlers = {}, submitted = [];
  const backend = { async request(method, args) {
    if (method === 'request.list') return submitted;
    if (method !== 'request.submit_suggestions') assert.fail(method);
    const created = args.suggestions.map((s, i) => ({ id: 'req-' + (submitted.length + i + 1), text: s.text }));
    submitted.push(...created);
    return created;
  } };
  register({
    handle: (id, fn) => { handlers[id] = fn; }, dataDir: root, projectInfo: () => ({ folder }), backend: () => backend,
    settings: { notesVault: () => null, roles: {} }, runAI: () => assert.fail('unexpected AI call'),
    secretOf: () => null, agents: () => [], critic: () => null, send() {}, notify() {}, planRequest() {},
  });
  const preview = await handlers['floors:topic']('preview', { goal: '缩短 tita 刹车距离并写论文' });
  assert.equal(preview.tasks.length, 3);
  const edited = preview.tasks.map((task, idx) => idx === 0
    ? { ...task, text: '先重点调研 2024 年以后的轮足机器人制动文献' }
    : idx === 1 ? { ...task, text: '   ' } : task);
  await handlers['floors:topic']('confirm', { ...preview, tasks: edited });
  assert.equal(submitted[0].text, '先重点调研 2024 年以后的轮足机器人制动文献');
  assert.equal(submitted[1].text, preview.tasks[1].text);
  assert.equal(submitted[2].text, preview.tasks[2].text);
});


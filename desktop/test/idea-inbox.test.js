'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { IdeaInbox } = require('../src/idea-inbox');
const { Experts } = require('../src/experts');
const { DISTRICT, PROJECT, PLANNER, sharedSetting } = require('../src/guide-experts');
const { plannerNotes, handoff } = require('../src/idea-actions');
const { districtReport, districtView, projectId } = require('../src/attention');
const { FloorStore } = require('../src/floors');
const { districtInquiry, deliver, instructions } = require('../src/floor-mail');
const { askAssistant } = require('../src/phone');
const { END } = require('../src/obsidian');
const marked = (v) => ({ output: '<<<IDEA_JSON\n' + JSON.stringify(v) + '\nIDEA_JSON>>>', by: '测试模型' });
// A scripted model, not the production fallback: lifecycle tests exercise explicit structured decisions.
const defaults = { who: '你自己', problem: '记录信息', first: '先记录一条并查看', success: ['能保存并查看记录'], skip: '暂不扩展其他功能' };
function sample(text) {
  return ['今天天气好','谢谢'].includes(text) ? { kind: 'chat', reply: '今天心情不错。' } : text === '你定吧'
    ? { kind: 'idea', reply: '先按这些可改的建议，你看一眼再建。', guesses: defaults,
        accept: { mode: 'delegate', fields: Object.keys(defaults), quote: text } }
    : { kind: 'idea', reply: '我猜你想先自己用，对吗？', ask: 'who', guesses: { who: '你自己' },
        research: text === 'tita 能不能自己上楼梯', facts: { problem: { value: text, quote: text } } };
}
function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'idea-box-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const vault = path.join(root, 'vault');
  fs.mkdirSync(vault);
  const experts = new Experts(path.join(root, 'experts.json'), { defaultVault: () => vault });
  const projects = ['甲楼', '乙楼'].map((name) => ({ id: projectId(name), name, brief: { goal: name + '的目标' } }));
  const inputs = [],
    planted = [];
  const services = {
    experts,
    vault: () => vault,
    allowNotes: async () => true,
    projects: async () => projects,
    model: async (p, _scope, _readable, opts) => {
      inputs.push(p);
      return marked(sample(opts.text));
    },
    plant: async (c) => {
      planted.push(handoff(c));
      return { project: c.target || 'new', name: c.title, request: 'r1' };
    },
  };
  const file = path.join(root, 'ideas.json'),
    inbox = new IdeaInbox(file, services);
  return { inbox, experts, vault, services, file, inputs, planted, projects, root };
}
test('一句话先落卡，换设备补齐，只能确认当前版本，重复点击重用同一份交接', async (t) => {
  const { inbox, services, file, vault, experts, planted } = fixture(t);
  const raw = '想做个记录喝水的东西';
  const a = await inbox.turn({ text: raw });
  assert.equal(a.card.originals[0], raw);
  assert.deepEqual(Object.keys(a.seed), ['name','core','repo']);
  assert.equal(a.card.ready, true);
  assert.equal(a.reply.match(/[？?]/g).length, 1);
  const note = path.join(vault, 'Super Agent', '灵感箱', inbox.cards[a.card.id].file);
  assert.ok(fs.readFileSync(note, 'utf8').includes(raw));
  assert.equal((await inbox.turn({ text: raw, ref: {id:a.card.id,version:a.card.version-1} })).card.id, a.card.id);
  const desktop = new IdeaInbox(file, services);
  const res = await askAssistant(
    { listProjects: async () => [], appState: async () => ({}), guideIdea: (i) => desktop.turn(i) },
    { text: '你定吧', ref: desktop.list()[0] },
  );
  assert.equal(res.card.ready, true);
  assert.match(res.card.known, /总管定的，可改/);
  await assert.rejects(desktop.act('confirm', null, a.card), /更新/);
  const receipt = await desktop.act('confirm', null, res.card);
  assert.equal(receipt.request, 'r1');
  assert.equal(desktop.list(receipt.project)[0].id, res.card.id);
  const received = await desktop.act('read', receipt.project, res.card);
  assert.equal(received.known, res.card.known);
  assert.equal(received.readOnly, true);
  await assert.rejects(desktop.act('read', 'another-project', res.card), /没有这张卡/);
  assert.deepEqual(await new IdeaInbox(file, services).act('confirm', null, res.card), receipt);
  assert.equal(planted.length, 1);
  assert.ok(planted[0].includes(res.card.known));
  assert.equal(experts.get(DISTRICT).ideas.grown, 1);
  assert.equal(desktop.list()[0].status, 'grown');
});
test('三轮补齐标准和第一版范围，模型不能把没说过的数字当成用户确认，也不会提前建楼', async (t) => {
  const { inbox, services, planted } = fixture(t);
  const replies = [
    {
      kind: 'idea',
      reply: '你想记录喝水，我猜是给你自己用的，对吗？',
      ask: 'who',
      guesses: { who: '你自己' },
      facts: { problem: { value: '记录喝水', quote: '记录喝水' }, success: { value: ['每天要喝 2000 毫升'], quote: '喝水' } },
    },
    {
      kind: 'idea',
      reply: '第一版你想先做什么？',
      ask: 'first',
      facts: {
        who: { value: '给我自己用', quote: '给我自己用' },
        success: { value: ['每天能看到总饮水量'], quote: '每天能看到总饮水量' },
      },
    },
    {
      kind: 'idea',
      reply: '明白了。',
      facts: { first: { value: '一键记一杯', quote: '一键记一杯' }, skip: { value: '提醒', quote: '先不做提醒' } },
    },
  ];
  services.model = async () => marked(replies.shift());
  const a = await inbox.turn({ text: '想做个记录喝水的东西' });
  assert.equal(a.card.ready, true, 'knowing the idea is enough to build, without inventing the project brief');
  assert.equal(inbox.cards[a.card.id].facts.success, undefined);
  const b = await inbox.turn({ text: '给我自己用，每天能看到总饮水量', ref: a.card });
  assert.match(b.reply, /第一版/);
  const c = await inbox.turn({ text: '一键记一杯，先不做提醒', ref: b.card });
  assert.equal(c.card.ready, true);
  assert.doesNotMatch(c.card.known, /2000/);
  assert.equal(planted.length, 0);
  await inbox.act('confirm', null, c.card);
  assert.deepEqual(planted.length, 1);
});
test('手改专家笔记下次生效；AI 怎么问就怎么说给用户（2026-12-11 松绑，不再剪掉多的问题）、不重问；漏了手写必须项不能建；归档保留整份手写正文', async (t) => {
  const { inbox, services, vault, experts } = fixture(t);
  experts.sync(vault);
  const expertDir = path.join(vault, ...experts.folder(DISTRICT, '小区总管'));
  fs.appendFileSync(path.join(expertDir, '验收清单.md'), '\n- 必须：说明需要谁知情\n');
  fs.appendFileSync(path.join(expertDir, '知识.md'), '\n- 我喜欢先看一张草图\n');
  const prompts = [];
  services.model = async (p) => {
    prompts.push(p);
    const text = JSON.parse(p.split('本轮用户原话 ')[1].split('\n')[0]);
    return marked({ ...sample(text), reply: '给谁？做啥？还有呢？' });
  };
  const a = await inbox.turn({ text: '想做个记录喝水的东西' });
  assert.equal(prompts.length, 1, 'one AI run, not asked for again');
  assert.match(prompts[0], /我喜欢先看一张草图/);
  assert.equal(a.reply, '给谁？做啥？还有呢？');
  const c = inbox.cards[a.card.id];
  const file = path.join(vault, 'Super Agent', '灵感箱', c.file),
    personal = '\r\n手写的段落 \t \r\n';
  fs.appendFileSync(file, personal);
  const b = await inbox.turn({ text: '你定吧', ref: a.card });
  assert.deepEqual(b.card.missing, ['说明需要谁知情']);
  await assert.rejects(inbox.act('confirm', null, b.card), /缺/);
  services.model = async () => marked({ kind: 'idea', reply: '记下了。', extra: { 说明需要谁知情: '只有家人知情' } });
  const ready = await inbox.turn({ text: '只有家人知情', ref: b.card });
  assert.ok(ready.card.ready);
  await inbox.act('archive', null, ready.card);
  const archived = path.join(vault, 'Super Agent', '灵感箱', '归档', c.file);
  assert.ok(!fs.existsSync(file));
  assert.ok(fs.readFileSync(archived, 'utf8').endsWith(personal));
  assert.match(fs.readFileSync(archived, 'utf8'), /只有家人知情/);
  assert.equal(experts.get(DISTRICT).ideas.archived, 1);
});
test('沟通习惯跨楼；其他楼的摘要仅供关系判断，手写口味不跨楼', async (t) => {
  const { inbox, projects, services, experts, vault } = fixture(t);
  const [a, b] = projects;
  const x = await inbox.turn({ scope: a.id, text: '想做个克制风格的工具' });
  await inbox.turn({ scope: a.id, text: '你定吧', ref: x.card });
  assert.ok(experts.get(DISTRICT).tastes.includes(sharedSetting));
  const personal = path.join(vault, ...experts.folder(PROJECT, '项目总管'), '口味.md');
  fs.appendFileSync(personal, '\n- 场合：海报 · 大胆的橙色 · 用于：甲楼\n');
  let seen;
  services.model = async (prompt, _scope, _readable, opts) => {
    seen = prompt;
    return marked(sample(opts.text));
  };
  await inbox.turn({ scope: b.id, text: '想试试一个新的展板' });
  assert.ok(seen.includes(sharedSetting));
  assert.doesNotMatch(seen, /大胆的橙色/);
  assert.match(seen, /克制风格/);
  const notes = JSON.parse(seen.split('工作笔记 ')[1].split('\n')[0]);
  assert.doesNotMatch(JSON.stringify(notes), /克制风格/);
  await assert.rejects(inbox.act('read', b.id, x.card), /没有这张卡/);
  const again = await inbox.turn({ scope: a.id, text: '想研究机器人' });
  assert.ok(seen.includes('大胆的橙色'));
  assert.equal(again.card.scope, a.id);
});
test('不把闲聊变成项目，离线或拒绝外写仍可续聊；相关新想法只连同一灵感箱', async (t) => {
  const { inbox, vault, services, projects } = fixture(t);
  await inbox.turn({ text: '谢谢' });
  await inbox.turn({ text: '今天天气好', classify: true });
  assert.equal(inbox.list().length, 0);
  services.allowNotes = async () => false;
  const a = await inbox.turn({ text: 'tita 能不能自己上楼梯' });
  assert.equal(a.card.research, true);
  assert.ok(!fs.existsSync(path.join(vault, 'Super Agent', '灵感箱')));
  services.model = async () =>
    marked({ kind: 'idea', title: '稳定性', new: true, related: [a.card.id], reason: '同一台机器人，但另研究站立稳定性。', reply: '上楼梯之后也要站稳，对吗？' });
  const b = await inbox.turn({ text: '想研究 tita 上楼梯后的稳定性' });
  assert.notEqual(a.card.id, b.card.id);
  assert.deepEqual(b.card.related, [a.card.id]);
  services.model = async (_p, _scope, _readable, opts) => marked({ ...sample(opts.text), target: projects[0].id });
  const c = await inbox.turn({ text: projects[0].name + '想做个小工具' });
  const ready = await inbox.turn({ text: '你定吧', ref: c.card });
  assert.match(ready.card.action, /加进「甲楼」/);
  fs.renameSync(vault, vault + '-offline');
  const x = await inbox.act('sync', null, b.card);
  assert.match(x.sync, /电脑/);
  assert.ok(!fs.existsSync(vault));
});
test('公告栏与总管的待处理相同，展示各楼和未归楼的账目', (t) => {
  const projects = ['甲', '乙', '丙'].map((name, i) => ({
    name,
    folder: name,
    brief: { total: i + 1, done: i, working: 1, floors: [] },
    items: [{ id: name, attention: { failed: 1 } }],
  }));
  const state = { budget: { month: '2026-11', spent: 6.5, reached: true } };
  const board = districtView(projects, state);
  const reply = districtReport(projects, state, () => 1);
  assert.match(reply.reply, new RegExp('有 ' + board.items.length + ' 件事'));
  for (const p of projects) assert.ok(reply.reply.includes('「' + p.name + '」'));
  assert.match(reply.reply, /小区.*3.50/);
  assert.match(reply.reply, /一共花了约 ¥6.50/);
  // 小区总管按「要你拍板 / 有风险 / 顺利在做」分组，说成人话，最后给一条建议
  assert.match(reply.reply, /有点风险的：\n- 「甲」/);
  assert.doesNotMatch(reply.reply, /要你拍板的：/);
  assert.match(reply.reply, /我建议先处理「小区」这件：本月花钱已到上限/);
  assert.match(reply.reply, /^你手上一共 3 个项目，6 条需求里已交付 3 条/);
  assert.match(reply.reply, /「甲」1 条需求交付了 0 条，1 条在做，这个月花了约 ¥1.00/);
  const quiet = districtReport([{ name: '丁', folder: '丁', brief: { total: 2, done: 2, working: 0 }, items: [] }], {}, () => 0);
  assert.match(quiet.reply, /眼下没有要你处理的事/);
  assert.match(quiet.reply, /「丁」2 条需求都交付了/);
  assert.match(quiet.reply, /都在正常推进/);
});
test('小区总管的设定来自 roles/district.md，维护注释不进提示词，项目总管看不到', () => {
  const { prompt } = require('../src/idea-guide');
  const base = { text: '我有个想法', card: null, shared: null, projects: [], otherCards: [], history: [], corrections: [] };
  const district = prompt({ ...base, guide: { id: DISTRICT, name: '小区总管' } });
  assert.match(district, /靠谱的项目顾问/);
  assert.match(district, /留给项目总管去理/);
  assert.doesNotMatch(district, /<!--|改设定只改这里/);
  const project = prompt({ ...base, guide: { id: PROJECT, name: '项目总管' } });
  assert.doesNotMatch(project, /靠谱的项目顾问/);
});
test('跨楼只转交发布的成果，未找到的提问和回复均经小区总管，重复询问复用记录', (t) => {
  const { root } = fixture(t);
  const floors = new FloorStore(path.join(root, 'floors.json')),
    projects = ['甲楼', '乙楼'].map((name) => ({ folder: name, name }));
  const [to] = floors.add('甲楼', [{ template: 'build' }]),
    [from] = floors.add('乙楼', [{ template: 'research' }]);
  floors.assign('乙楼', from, 'rB');
  const text = '甲楼想用乙楼的研究成果';
  const pending = districtInquiry(floors, projects, text);
  assert.match(pending, /小区总管/);
  const mail = floors.floor('乙楼', from).mail[0];
  assert.equal(mail.recipient, '甲楼');
  assert.match(instructions(floors, '乙楼', 'rB'), /小区总管/);
  return deliver({
    floors,
    folder: '乙楼',
    request: 'rB',
    messages: [{ kind: 'answer', floor: '小区总管', replyTo: mail.key, text: '刹车距离为 0.42 米' }],
  }).then(() => {
    assert.match(districtInquiry(floors, projects, text), /0.42/);
    assert.equal(floors.floor('乙楼', from).mail.length, 1);
    floors.finish('乙楼', from, { decision: '保留制动方案' }, '研究结论：刹车距离为 0.42 米');
    assert.match(districtInquiry(floors, projects, '甲楼需要乙楼的刹车结论'), /0.42/);
    assert.ok(floors.floor('甲楼', to).mail.every((m) => m.district));
  });
});
test('按量调用和租机写入同一个月账，旧账只计入小区总额', async (t) => {
  const { root, projects } = fixture(t);
  const { MonthlyBudget } = require('../src/budget');
  let now = new Date(2026, 10, 5).getTime();
  const b = new MonthlyBudget(path.join(root, 'budget.json'), { now: () => now });
  const start = (id) => b.begin(1, 60000, b.terms(1).key, id);
  const a = start(projects[0].id),
    other = start(null);
  now += 30000;
  b.finish(a);
  b.finish(other);
  const rental = start(projects[1].id);
  now += 60000;
  b.finish(rental);
  const spending = b.spendingByProject();
  assert.equal(b.totals().spent, 2);
  assert.equal(spending(projects[0].id), 0.5);
  assert.equal(spending(projects[1].id), 1);
});
test('自定义规划角色的要求进入规划专家，模型身份不写入知识和口味', (t) => {
  const { experts, vault } = fixture(t);
  const role = {
    id: 'architect',
    name: '架构师',
    summary: '先定接口',
    prompt: '按边界拆分模块',
    ai: { provider: 'private-model-pin' },
  };
  const prompt = plannerNotes(experts, '甲楼', 'r1', role);
  assert.match(prompt, /按边界拆分模块/);
  assert.doesNotMatch(prompt, /private-model-pin/);
  experts.sync(vault, [PLANNER]);
  const file = path.join(vault, ...experts.folder(PLANNER, '规划'), '知识.md');
  fs.appendFileSync(file, '\n- 每个模块标出责任人\n');
  assert.match(plannerNotes(experts, '甲楼', 'r2', role), /每个模块标出责任人/);
  assert.ok(fs.readFileSync(file, 'utf8').includes(END));
});
test('楼里说得清楚的改动照常记成需求，只有还没想好的念头进灵感角', async (t) => {
  const { inbox, projects } = fixture(t);
  const scope = projects[0].id;
  assert.equal(await inbox.turn({ scope, strict: true, text: '我想给大纲页加个导出按钮' }), null);
  assert.equal(await inbox.turn({ scope, strict: true, text: '想要一个导出 PDF 的功能' }), null);
  const loose = await inbox.turn({ scope, strict: true, text: '有个想法，也许可以让大纲页自己整理重复的模块' });
  assert.equal(loose.card.scope, scope);
});
test('总管的回答读不懂时交给下一位；都失败时不生成卡片', async (t) => {
  const { inbox, services } = fixture(t);
  const asked = [];
  // like main.js model: each coordinator is asked once, an unreadable answer goes on to the next
  services.model = async (p, scope, readable = () => true) => {
    for (const [by, output] of [['Gemini', '好的，我想一想'], ['Claude', marked({ kind: 'idea', reply: '给谁用？', title: '喝水记录' }).output]]) {
      asked.push(by);
      if (readable(output)) return { output, by };
    }
    return null;
  };
  const a = await inbox.turn({ text: '想做个记录喝水的东西' });
  assert.deepEqual(asked, ['Gemini', 'Claude']);
  assert.equal(a.by, 'Claude');
  // Both the initial coordinator and the escalated retry must fail before reporting the card unchanged.
  asked.length = 0;
  services.model = async (p, scope, readable = () => true) => {
    asked.push('Gemini');
    return readable('好的，我想一想') ? { output: '好的，我想一想', by: 'Gemini' } : null;
  };
  await assert.rejects(inbox.turn({ text: '想做个记步数的东西' }), /请重试/);
  assert.deepEqual(asked, ['Gemini', 'Gemini']);
  assert.equal(inbox.list().length, 1);
});
test('详细需求的后续答案仍由 AI 理解，不再通过字数或两轮阈值凑齐卡片', async (t) => {
  const { inbox, services, inputs } = fixture(t);
  const text = '我想找 3–5 篇有实验验证的轮足机器人低速停车判别论文，看它们如何用轮编码器、IMU 和独立机身速度真值区分真实蠕行、打滑与估速偏差，并给出用现有日志可做的最小对照，而不是只建议调奖励或延长训练。';
  const replies = [
    { kind: 'idea', research: true, reply: '最小对照要能区分哪几种情况？', ask: 'success' },
    { kind: 'idea', reply: '记下了。', facts: { success: { value: ['说明现有日志支持什么、排除什么'], quote: '说明现有日志支持什么、排除什么' } } },
    { kind: 'chat', reply: 'IMU 是惯性测量单元，用来测量加速度和角速度。' },
  ];
  services.model = async (p) => { inputs.push(p); return marked(replies.shift()); };
  const a = await inbox.turn({ text, classify: true });
  assert.equal(a.card.ready, false);
  assert.deepEqual(inbox.cards[a.card.id].facts, {});
  const b = await inbox.turn({ text: '说明现有日志支持什么、排除什么', ref: a.card });
  assert.equal(b.card.ready, false);
  assert.match(b.card.known, /排除什么/);
  const c = await inbox.turn({ text: 'IMU 是什么', ref: b.card });
  assert.equal(c.card.ready, false);
  assert.equal(inputs.length, 3);
  assert.deepEqual(inbox.cards[a.card.id].facts, { success: { value: ['说明现有日志支持什么、排除什么'], quote: '说明现有日志支持什么、排除什么', source: '用户说的' } });
  assert.equal(c.reply, 'IMU 是惯性测量单元，用来测量加速度和角速度。');
});
test('模型把长回答换行引用仍能记下，未说明的字段不自动猜成事实', async (t) => {
  const { inbox, services } = fixture(t);
  const a = await inbox.turn({ text: '想做个记录喝水的东西' });
  services.model = async () => marked({ kind: 'idea', reply: '记下了。', facts: { who: { value: '给我和家人用', quote: '给我和家人\n用' } } });
  const b = await inbox.turn({ text: '给我和家人 用', ref: a.card });
  assert.match(b.card.known, /给我和家人/);
  assert.equal(b.card.ready, true);
  assert.equal(inbox.cards[b.card.id].facts.success, undefined);
});
test('一句话同时给成功指标和数据集来源：不跳过 AI、拆进资料线索、不把数据集混进怎么算成功', async (t) => {
  const { inbox, services, inputs, planted } = fixture(t);
  const replies = [
    {
      kind: 'idea',
      title: '基于YOLO的飞行员疲劳检测研究',
      reply: '明白了，先做文献调研再跑一个 YOLO 检测基线。交回什么结果，你就觉得这次做成了？',
      ask: 'success',
      research: true,
      facts: {
        problem: { value: '飞行员疲劳检测研究', quote: '飞行员疲劳检测研究' },
        who: { value: '写论文', quote: '写论文' },
        first: { value: '用公开数据集跑通 YOLO 检测基线', quote: '用公开数据集跑通 YOLO 检测基线' },
        skip: { value: '先不做真实航班部署', quote: '先不做真实航班部署' },
      },
    },
    {
      kind: 'idea',
      reply: '记下了，目标是精度高于 90%，也会先核实 IEEE sensor 数据集。',
      facts: {
        success: { value: ['精度高于90%'], quote: '精读高于百分之90' },
      },
      sources: [
        { value: 'IEEE sensor 数据集（待核实）', quote: '貌似数据集IEEE sensor貌似是有的' },
      ],
    },
  ];
  services.model = async (p) => {
    inputs.push(p);
    const next = replies.shift();
    return next ? marked(next) : null;
  };
  const a = await inbox.turn({
    text: '我想做基于 YOLO 的飞行员疲劳检测研究用来写论文，第一版用公开数据集跑通 YOLO 检测基线，先不做真实航班部署',
    classify: true,
  });
  assert.deepEqual(a.card.missing, []);
  assert.equal(inbox.cards[a.card.id].facts.success, undefined);
  const b = await inbox.turn({ text: '精读高于百分之90，貌似数据集IEEE sensor貌似是有的', ref: a.card });
  assert.equal(inputs.length, 2, 'mixed goal + dataset source answer must invoke AI instead of raw-dumping');
  assert.equal(b.card.ready, true);
  assert.deepEqual(inbox.cards[b.card.id].facts.success.value, ['精度高于90%']);
  assert.equal(b.seed.success, undefined, 'the district preview remains a short handoff');
  assert.deepEqual(inbox.cards[b.card.id].sources, ['IEEE sensor 数据集（待核实）']);
  assert.match(b.card.known, /资料与线索：\n- IEEE sensor 数据集（待核实）/);
  await inbox.act('confirm', null, b.card);
  assert.match(planted[0], /资料与线索：\n- IEEE sensor 数据集（待核实）/);
});
test('离线、解析失败不改已有卡片或笔记，重试仍从同一版本继续', async (t) => {
  const { inbox, services, file, vault } = fixture(t);
  const a = await inbox.turn({ text: '想做个记录喝水的东西' });
  const before = fs.readFileSync(file);
  const note = path.join(vault, 'Super Agent', '灵感箱', inbox.cards[a.card.id].file);
  const noteBefore = fs.readFileSync(note);
  for (const reply of [null, { output: '格式不完整' }]) {
    services.model = async () => reply;
    await assert.rejects(inbox.turn({ text: '准确率 95% 以上，FPS 是什么意思', ref: a.card }), /请重试/);
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(fs.readFileSync(note), noteBefore);
  }
  services.model = async () => marked({ kind: 'idea', reply: 'FPS 是每秒处理的画面数。', facts: { success: { value: ['准确率 95% 以上'], quote: '准确率 95% 以上' } } });
  const b = await inbox.turn({ text: '准确率 95% 以上，FPS 是什么意思', ref: a.card });
  assert.equal(b.card.version, a.card.version + 1);
  assert.equal(inbox.cards[a.card.id].facts.who, undefined);
  assert.match(b.card.known, /准确率 95% 以上/);
});
test('笔误纠正可以放行，但改掉意思（高于↔低于、多一个或少一个「不」）的改写退回用户原话', () => {
  const guide = require('../src/idea-guide');
  const fresh = () => ({ originals: [], facts: {}, guesses: {}, extra: {}, corrections: [], related: [], experts: [], asked: 'success', missing: ['success'] });
  const run = (value, quote) => {
    const c = fresh();
    guide.apply(c, quote, { kind: 'idea', reply: '记下了。', facts: { success: { value: [value], quote } } }, { checks: [] }, [], null, []);
    return c.facts.success.value;
  };
  assert.deepEqual(run('精度高于90%', '精读高于百分之90'), ['精度高于90%']);
  assert.deepEqual(run('精度低于90%', '精度高于90%'), ['精度高于90%']);
  assert.deepEqual(run('精度低于90%', '精度不低于90%'), ['精度不低于90%']);
  assert.deepEqual(run('不支持离线使用', '支持离线使用'), ['支持离线使用']);
});
test('AI 能引用旧原话更正卡片，补来源不隐式重写目标，显式清空字段后项目总管仍需补齐', async (t) => {
  const { inbox, services } = fixture(t);
  // Seed a legacy ready card whose success field already mixed in the dataset clue (like cards saved before #178)
  const seedLegacy = (id) => {
    inbox.cards[id] = {
      id,
      scope: null,
      floor: null,
      version: 2,
      status: 'open',
      title: '基于YOLO的飞行员疲劳检测研究',
      file: id + '.md',
      originals: [
        '基于YOLO的飞行员疲劳检测研究，写论文',
        '精读高于百分之90，貌似数据集IEEE sensor貌似是有的',
      ],
      facts: {
        who: { value: '写论文', source: '用户说的', quote: '写论文' },
        problem: { value: '基于YOLO的飞行员疲劳检测研究', source: '用户说的', quote: '基于YOLO的飞行员疲劳检测研究' },
        first: { value: '用公开数据集跑通 YOLO 检测基线', source: '总管定的，可改' },
        skip: { value: '先不做真实航班部署', source: '总管定的，可改' },
        success: {
          value: ['精读高于百分之90，貌似数据集IEEE sensor貌似是有的'],
          source: '用户说的',
          quote: '精读高于百分之90，貌似数据集IEEE sensor貌似是有的',
        },
      },
      guesses: {},
      sources: [],
      extra: {},
      corrections: [],
      related: [],
      experts: [],
      missing: [],
      asked: null,
      research: true,
      created: Date.now(),
      updated: Date.now(),
    };
    return { id, version: 2 };
  };

  // Case A: User says "ieee sensor是数据集来源"; model trims success by quoting the earlier turn's kept words
  const refA = seedLegacy('legacy-a');
  services.model = async () =>
    marked({
      kind: 'idea',
      reply: '改好了，已把 IEEE Sensor 移到资料线索，成功标准只保留精度高于 90%。你看一眼，合适就建。',
      facts: {
        success: { value: ['精度高于90%'], quote: '精读高于百分之90' },
      },
      sources: [{ value: 'IEEE Sensor 数据集（待核实）', quote: 'ieee sensor是数据集来源' }],
    });
  const resA = await inbox.turn({ text: 'ieee sensor是数据集来源', ref: refA });
  assert.deepEqual(inbox.cards[refA.id].facts.success.value, ['精度高于90%']);
  assert.deepEqual(inbox.cards[refA.id].sources, ['IEEE Sensor 数据集（待核实）']);
  assert.match(resA.reply, /移到资料线索/, 'must keep contextual AI reply instead of repeating canned ready text');

  // Case B: Sources are independent updates; only an explicit AI correction can rewrite an existing goal.
  const refB = seedLegacy('legacy-b');
  services.model = async () =>
    marked({
      kind: 'idea',
      reply: '记下了，已放到资料线索里。',
      sources: [{ value: 'IEEE Sensor 数据集（待核实）', quote: 'ieee sensor是数据集来源' }],
    });
  const resB = await inbox.turn({ text: 'ieee sensor是数据集来源', ref: refB });
  assert.deepEqual(inbox.cards[refB.id].facts.success.value, ['精读高于百分之90，貌似数据集IEEE sensor貌似是有的']);
  assert.deepEqual(inbox.cards[refB.id].sources, ['IEEE Sensor 数据集（待核实）']);

  // Case C: User says "不是怎么算成功" and model explicitly clears success with null -> card re-asks instead of auto-guessing
  const refC = seedLegacy('legacy-c');
  inbox.cards[refC.id].guesses.success = ['旧的错误目标'];
  services.model = async () =>
    marked({
      kind: 'idea',
      reply: '明白，已清掉原来的成功标准。那交回什么结果，你就觉得这次做成了？',
      ask: 'success',
      correction: '旧记录把资料线索当成成功标准，清掉错误字段',
      facts: { success: null },
      // Even contradictory accept metadata cannot bring back the field explicitly cleared in this response.
      accept: { mode:'confirm', fields:['success'], quote:'不是怎么算成功' },
    });
  const resC = await inbox.turn({ text: '不是怎么算成功', ref: refC });
  assert.equal(resC.card.ready, true, 'the district may hand over the idea but cannot claim a completed project brief');
  assert.equal(inbox.cards[refC.id].facts.success, undefined);
  assert.ok(require('../src/idea-guide').missing({...inbox.cards[refC.id],scope:'project'}).includes('怎么算成功'));
  assert.match(resC.reply, /交回什么结果/);
});
test('小区总管松绑：允许模型按自然顺序问缺项、直接回答中途疑问，并把原文和轮次传给模型路由', async (t) => {
  const { inbox, services } = fixture(t);
  const seenOpts = [];
  const replies = [
    {
      kind: 'idea',
      title: '飞行员疲劳检测',
      // Ask `success` directly instead of rigidly forcing `who` first
      reply: '听起来像偏研究的论文项目。你大概希望检测精度或评估指标做到什么程度才算成功？',
      ask: 'success',
      research: true,
    },
    {
      kind: 'idea',
      // User asks a question mid-conversation; AI answers directly without a question mark -> must NOT be discarded
      reply: 'IEEE Sensors 和 IEEE DataPort 上有几套驾驶/飞行员眼动与面部疲劳公开数据集，建好项目后调研层会自动去查并核对下载链接。',
      ask: null,
    },
  ];
  services.model = async (p, scope, readable, opts) => {
    seenOpts.push(opts);
    return marked(replies.shift());
  };
  const a = await inbox.turn({ text: '想研究基于 YOLO 的飞行员疲劳检测' });
  assert.match(a.reply, /精度或评估指标/, 'must keep AI reply even when ask order differs from default field order');
  assert.equal(inbox.cards[a.card.id].asked, 'success');
  assert.equal(seenOpts[0].text, '想研究基于 YOLO 的飞行员疲劳检测');
  assert.equal(seenOpts[0].turns, 0);

  const b = await inbox.turn({ text: 'IEEE Sensor 上一般有什么疲劳数据集？', ref: a.card });
  assert.match(b.reply, /调研层会自动去查/, 'must preserve direct answer to user question instead of boilerplate');
  assert.equal(seenOpts[1].hasCard, true);
  assert.equal(seenOpts[1].turns, 1);
});


test('截图回归：资料线索、95% 目标和 FPS 疑问分别处理，三轮都调用 AI，旧的 asked 不决定字段', async (t) => {
  const { inbox, services, inputs } = fixture(t);
  const replies = [
    { kind:'idea', title:'基于 YOLO 的飞行员疲劳检测', research:true, ask:'success',
      reply:'先核对数据集和训练条件，你希望检测准确率达到多少？',
      facts:{problem:{value:'飞行员疲劳检测',quote:'飞行员疲劳检测'},first:{value:'跑一个 YOLO 基线',quote:'跑一个 YOLO 基线'},skip:{value:'暂不做机载部署',quote:'暂不做机载部署'}} },
    { kind:'idea', ask:'success', reply:'IEEE Sensors 先记为待核实的线索。检测准确率希望达到多少？',
      sources:[{value:'IEEE Sensors 相关数据集（待核实）',quote:'数据集ieee的sensor貌似是有的'}] },
    { kind:'idea', reply:'FPS 是每秒能处理多少帧画面，数值越高通常越流畅；它和检测准确率是两回事。我先记下准确率至少 95%，具体评估口径交给调研层核实。',
      facts:{success:{value:['检测准确率达到百分之95以上'],quote:'检测准确率达到百分之95以上'}} },
  ];
  services.model = async p => { inputs.push(p); return marked(replies.shift()); };
  const a = await inbox.turn({text:'想研究飞行员疲劳检测，跑一个 YOLO 基线，暂不做机载部署'});
  const b = await askAssistant({guideIdea:i=>inbox.turn(i)}, {text:'数据集ieee的sensor貌似是有的',ref:a.card});
  assert.equal(inbox.cards[a.card.id].facts.success, undefined);
  // Reproduce a pre-fix card whose saved asked disagrees with the assistant's last actual question.
  inbox.cards[a.card.id].asked = 'who';
  const c = await askAssistant({guideIdea:i=>inbox.turn(i)}, {text:'检测准确率达到百分之95以上，fps是什么意思',ref:b.card});
  assert.equal(inputs.length,3);
  assert.match(inputs[2], /IEEE Sensors/);
  assert.match(inputs[2], /检测准确率希望达到多少/);
  assert.match(c.reply, /FPS 是每秒/);
  assert.equal(inbox.cards[a.card.id].facts.who,undefined);
  assert.deepEqual(inbox.cards[a.card.id].facts.success.value,['检测准确率达到百分之95以上']);
  assert.match(c.card.known,/资料与线索：\n- IEEE Sensors 相关数据集（待核实）/);
  assert.equal(c.card.research,true);
  assert.equal(c.card.ready,true);
  assert.equal(c.seed.success,undefined);
  // a research topic needs its question and success test, not an audience or a first-version scope
  assert.deepEqual(require('../src/idea-guide').missing({...inbox.cards[c.card.id],scope:'project'}), []);
  assert.ok(require('../src/idea-guide').missing({...inbox.cards[c.card.id],research:false,scope:'project'}).includes('给谁用'));
});
test('AI 纠正已错位的旧卡：把源头从成功标准移走、把 95% 从使用者移回，不按轮数补空', async (t) => {
  const { inbox, services } = fixture(t);
  const a = await inbox.turn({text:'想研究飞行员疲劳检测'});
  Object.assign(inbox.cards[a.card.id], {
    originals:['想研究飞行员疲劳检测','数据集ieee的sensor貌似是有的','检测准确率达到百分之95以上，fps是什么意思'],
    facts:{who:{value:'检测准确率达到百分之95以上，fps是什么意思',source:'用户说的'}, success:{value:['数据集ieee的sensor貌似是有的'],source:'用户说的'}},
    missing:[],research:false,asked:null,
  });
  services.model = async () => marked({kind:'idea',research:true,reply:'我把使用者和成功标准分错了，已改正。FPS 是每秒处理的画面数。',
    correction:'旧卡错误地按回答顺序填字段',facts:{who:null,success:{value:['检测准确率达到百分之95以上'],quote:'检测准确率达到百分之95以上'}},
    sources:[{value:'IEEE sensor 数据集（待核实）',quote:'数据集ieee的sensor貌似是有的'}]});
  const b = await inbox.turn({text:'看一下哪里记错了',ref:a.card});
  assert.equal(inbox.cards[a.card.id].facts.who,undefined);
  assert.match(b.card.known,/怎么算成功：\n- 检测准确率达到百分之95以上/);
  assert.equal(b.card.research,true);
  assert.equal(b.card.ready,false);
  assert.equal(inbox.cards[a.card.id].corrections.at(-1),'旧卡错误地按回答顺序填字段');
});
test('短确认也交给 AI，只确认它所指的建议；新提议不能冒充用户确认', async (t) => {
  const { inbox, services } = fixture(t);
  const a = await inbox.turn({text:'想做个记录喝水的东西'});
  let calls = 0;
  services.model = async () => { calls++; return marked({kind:'idea',reply:'好，先给你自己用。',guesses:{skip:'暂不提醒'},
    accept:{mode:'confirm',fields:['who','skip'],quote:'好'}}); };
  const b = await inbox.turn({text:'好',ref:a.card});
  assert.equal(calls,1);
  assert.equal(inbox.cards[a.card.id].facts.who.source,'用户确认');
  assert.equal(inbox.cards[a.card.id].facts.skip,undefined);
  services.model = async () => marked({kind:'chat',reply:'可以先想想，不需要现在决定。'});
  const c = await inbox.turn({text:'我不是让你定，我想知道还能怎么做',ref:b.card});
  assert.equal(c.card.id,a.card.id);
  assert.equal(c.card.ready,true);
  assert.ok(require('../src/idea-guide').missing({...inbox.cards[a.card.id],scope:'project'}).includes('第一版先不做'));
  assert.equal(inbox.cards[a.card.id].facts.skip,undefined);
});
test('AI 判断是否另开想法；提问里出现“想做”不会自动换卡或把闲聊建成项目', async (t) => {
  const { inbox, services } = fixture(t);
  const a = await inbox.turn({text:'想做个记录喝水的东西'});
  services.model = async () => marked({kind:'chat',reply:'可以先记录一杯水。'});
  const b = await inbox.turn({text:'我想做这个是不是很难',ref:a.card});
  assert.equal(b.card.id,a.card.id);
  assert.equal(inbox.list().length,1);
  services.model = async () => marked({kind:'idea',new:true,reason:'天气提醒与记录喝水是两个不同方向。',title:'天气提醒',reply:'这是另一个想法，先单独记下来。',facts:{problem:{value:'天气提醒',quote:'天气提醒'}}});
  const c = await inbox.turn({text:'再想做个天气提醒',ref:b.card});
  assert.notEqual(c.card.id,a.card.id);
  assert.deepEqual(inbox.cards[a.card.id].originals,['想做个记录喝水的东西','我想做这个是不是很难']);
  services.model = async () => marked({kind:'chat',reply:'随便聊聊也可以。'});
  const d = await inbox.turn({text:'我想做个白日梦哈哈'});
  assert.equal(d.card,undefined);
  assert.equal(inbox.list().length,2);
});
test('信息还没齐时，AI 回复里说「可以建成项目/开工」的句子被去掉，其余回答保留', () => {
  const guide = require('../src/idea-guide');
  const c = { originals: [], facts: {}, guesses: {}, extra: {}, corrections: [], related: [], experts: [], asked: null, missing: [] };
  guide.apply(c, '做个记账工具', { kind: 'idea', reply: '记账工具挺实用。这个想法已经可以建成项目了。先说说给谁用？' }, { checks: [] }, [], null, []);
  assert.ok(c.missing.length);
  assert.equal(c.last, '记账工具挺实用。先说说给谁用？');
  const d = { originals: [], facts: {}, guesses: {}, extra: {}, corrections: [], related: [], experts: [], asked: null, missing: [] };
  guide.apply(d, '做个记账工具', { kind: 'idea', reply: '马上就能开工！' }, { checks: [] }, [], null, []);
  assert.doesNotMatch(d.last, /开工|建成项目/);
  assert.match(d.last, /还差/);
});
test('已有成功标准时，用户点头确认总管补充的第二条标准（如 ≥30 FPS）必须合并写入灵感卡', async (t) => {
  const { inbox, services } = fixture(t);
  // Seed a card that already has one confirmed success criterion and all other fields filled.
  services.model = async () =>
    marked({
      kind: 'idea',
      reply: '之前只把“检测准确率达到95%以上”记进了成功标准。你看直接把“实时检测帧率 ≥30 FPS（越高越好）”作为第二条成功标准，可以吗？',
      facts: {
        who: { value: '机组少人化改进', quote: '机组少人化改进' },
        problem: { value: '飞行员疲劳检测', quote: '飞行员疲劳检测' },
        first: { value: '基于YOLO跑通基础检测原型', quote: '基于YOLO跑通基础检测原型' },
        skip: { value: '暂不涉及机载硬件适配', quote: '暂不涉及机载硬件适配' },
        success: { value: ['检测准确率达到95%以上'], quote: '检测准确率达到95%以上' },
      },
      guesses: {
        success: ['实时检测帧率 ≥30 FPS（越高越好）'],
      },
    });
  const a = await inbox.turn({
    text: '我想做个飞行员疲劳检测，给机组少人化改进用，基于YOLO跑通基础检测原型，暂不涉及机载硬件适配，检测准确率达到95%以上',
  });
  assert.match(a.card.known, /检测准确率达到95%以上/);

  // Case 1: Model uses accept.confirm on already-populated success field
  services.model = async () =>
    marked({
      kind: 'idea',
      reply: '好，已将“实时检测帧率 ≥30 FPS（越高越好）”正式记入成功标准。',
      accept: { mode: 'confirm', fields: ['success'], quote: '好的' },
    });
  const b = await inbox.turn({ text: '好的', ref: a.card });
  // The district card only shows name + idea now; the full criteria live in the card's known facts.
  assert.match(b.card.known, /检测准确率达到95%以上/);
  assert.match(b.card.known, /30 FPS/);

  // Case 2: Previous reply proposed ≥30 FPS without writing guesses.success, and model puts it in facts with quote "好的"
  const guide = require('../src/idea-guide');
  const c = {
    originals: ['检测准确率达到95%以上'],
    facts: {
      who: { value: '飞行员', source: '用户说的', quote: '飞行员' },
      problem: { value: '疲劳检测', source: '用户说的', quote: '疲劳检测' },
      first: { value: 'YOLO 原型', source: '用户说的', quote: 'YOLO 原型' },
      skip: { value: '硬件适配', source: '用户说的', quote: '硬件适配' },
      success: { value: ['检测准确率达到95%以上'], source: '用户说的', quote: '检测准确率达到95%以上' },
    },
    guesses: {},
    sources: [],
    extra: {},
    corrections: [],
    related: [],
    experts: [],
    asked: null,
    missing: [],
    last: '你看直接把“实时检测帧率 ≥30 FPS（越高越好）”作为第二条成功标准，可以吗？',
  };
  guide.apply(
    c,
    '好的',
    {
      kind: 'idea',
      reply: '好，已将“实时检测帧率（FPS）达到 ≥30 FPS（越高越好）”正式记入成功标准。',
      facts: {
        success: {
          value: ['检测准确率达到95%以上', '实时检测帧率（FPS）达到 ≥30 FPS（越高越好）'],
          quote: '好的',
        },
      },
    },
    { checks: [] },
    [],
    null,
    [],
  );
  assert.equal(c.facts.success.value.length, 2);
  assert.match(c.facts.success.value[1], /30 FPS/);
});

test('用户点头确认时，旧的没再提过的猜测不能覆盖用户自己说过的答案', () => {
  const guide = require('../src/idea-guide');
  const base = () => ({
    originals: ['给机组用'],
    facts: { who: { value: '机组成员', source: '用户说的', quote: '机组' } },
    guesses: { who: '航空公司运控' },
    sources: [], extra: {}, corrections: [], related: [], experts: [], asked: null, missing: [],
    last: '那第一步先跑通 YOLO 检测原型，可以吗？',
  });
  const c = base();
  guide.apply(c, '可以', { kind: 'idea', reply: '好的。', accept: { mode: 'confirm', fields: ['who'], quote: '可以' } }, { checks: [] }, [], null, []);
  assert.equal(c.facts.who.value, '机组成员');
  // When the replacement was the suggestion shown last turn, agreeing does replace it.
  const d = base();
  d.last = '用的人改成“航空公司运控”更合适，可以吗？';
  guide.apply(d, '可以', { kind: 'idea', reply: '好的。', accept: { mode: 'confirm', fields: ['who'], quote: '可以' } }, { checks: [] }, [], null, []);
  assert.equal(d.facts.who.value, '航空公司运控');
  // A value the user states in the same turn wins over the agreement.
  const e = base();
  e.last = '用的人改成“航空公司运控”更合适，可以吗？';
  guide.apply(e, '可以，不过用的人是安全部门', {
    kind: 'idea', reply: '好的。', facts: { who: { value: '安全部门', quote: '安全部门' } },
    accept: { mode: 'confirm', fields: ['who'], quote: '可以' },
  }, { checks: [] }, [], null, []);
  assert.equal(e.facts.who.value, '安全部门');
});

const promptJSON = (prompt, label) => JSON.parse(prompt.split(label + ' ')[1].split('\n')[0]);

test('换说法的延伸由 AI 并回旧卡：摘要包含已确认要点和最近原话，不按第一句字词选择', async t => {
  const { inbox, services } = fixture(t);
  const first = await inbox.turn({text:'想做个记录喝水的东西'});
  const raw = inbox.cards[first.card.id];
  raw.facts.who = {value:'我的父亲',source:'用户说的',quote:'我的父亲'};
  raw.originals.push('我的父亲', '他常常忘记补水');
  const distractor = await inbox.turn({text:'想给宠物做相册'});
  let calls = 0;
  services.model = async (prompt, scope, validate) => {
    calls++;
    const old = promptJSON(prompt, '同一灵感箱里的其他想法').find(c => c.id === first.card.id);
    assert.equal(old.known.who,'我的父亲');
    assert.deepEqual(old.recent,['想做个记录喝水的东西','我的父亲','他常常忘记补水']);
    assert.match(prompt, /延伸、补充和换一种说法默认并入旧卡/);
    const answer = marked({kind:'idea',match:old.id,reason:'仍是帮父亲养成补水习惯，增加温柔提醒。',
      reply:'这还是父亲的补水小工具，我把提醒补在原想法里。',facts:{first:{value:'渴之前轻轻提示一下',quote:'渴之前轻轻提示一下'}}});
    assert.equal(validate(answer.output).match,old.id);
    return answer;
  };
  const result = await inbox.turn({text:'渴之前轻轻提示一下',ref:distractor.card});
  assert.equal(result.card.id,first.card.id);
  assert.equal(result.card.version,first.card.version+1);
  assert.equal(inbox.cards[first.card.id].facts.who.value,'我的父亲');
  assert.equal(inbox.cards[first.card.id].facts.first.value,'渴之前轻轻提示一下');
  assert.deepEqual(inbox.cards[distractor.card.id].originals,['想给宠物做相册']);
  assert.equal(result.card.relationReason,'仍是帮父亲养成补水习惯，增加温柔提醒。');
  assert.equal(inbox.list().length,2);
  assert.equal(calls,1);
});

test('归档卡可被识别：拿不准先问一句，明确接着聊才重开，并保留笔记手写部分', async t => {
  const { inbox, services, vault } = fixture(t);
  const first = await inbox.turn({text:'想做个记录喝水的东西'});
  const raw = inbox.cards[first.card.id];
  const note = path.join(vault,'Super Agent','灵感箱',raw.file);
  fs.appendFileSync(note,'\r\n手写：别改这一行。\t\r\n');
  await inbox.act('archive',null,first.card);
  const archived = path.join(path.dirname(note),'归档',raw.file);
  const before = fs.readFileSync(archived);
  const state = JSON.stringify(inbox.cards);
  services.model = async (prompt, scope, validate) => {
    const old = promptJSON(prompt,'同一灵感箱里的其他想法')[0];
    assert.equal(old.status,'archived');
    assert.equal(old.title,raw.title);
    assert.equal(old.summary,raw.understanding);
    assert.equal(old.recent,undefined);
    const answer = marked({kind:'chat',uncertain:true,reason:'像之前放下的补水想法，但不清楚是否要重启。',
      reply:'是接着之前归档的补水想法聊吗？'});
    validate(answer.output);
    return answer;
  };
  const question = await inbox.turn({text:'上回那件事能接着弄吗'});
  assert.equal(question.card,undefined);
  assert.equal(JSON.stringify(inbox.cards),state);
  assert.equal(question.reply.match(/[?？]/g).length,1);
  assert.deepEqual(fs.readFileSync(archived),before);
  services.model = async prompt => {
    assert.deepEqual(promptJSON(prompt,'首页最近的聊天（仅作上下文，AI 的话不是用户已确认的要求）'),[
      {role:'me',text:'上回那件事能接着弄吗'},{role:'ai',text:question.reply},
    ]);
    return marked({kind:'idea',match:raw.id,reason:'用户明确要继续原来的补水工具。',reply:'好，接着原来的想法。'});
  };
  const resumed = await inbox.turn({text:'对，就是那个',history:[{role:'me',text:'上回那件事能接着弄吗'},{role:'ai',text:question.reply}]});
  assert.equal(resumed.card.id,raw.id);
  assert.equal(resumed.card.status,'open');
  assert.equal(fs.existsSync(archived),false);
  assert.ok(fs.readFileSync(note,'utf8').endsWith('\r\n手写：别改这一行。\t\r\n'));
  assert.deepEqual(resumed.card.originals,['想做个记录喝水的东西','对，就是那个']);
});

test('完全无关的新想法即使用词高度重合也不硬挂相关，特别不会被当成否定', async t => {
  const { inbox, services } = fixture(t);
  const old = await inbox.turn({text:'想做个机器人刹车训练数据分析工具'});
  services.model = async () => marked({kind:'idea',new:true,related:[],reason:'这是机器人主题电影海报，和实验分析工具是不同方向。',
    reply:'特别大胆的电影海报，单独记下来。',facts:{problem:{value:'机器人刹车训练电影海报要特别大胆',quote:'机器人刹车训练电影海报要特别大胆'}}});
  const next = await inbox.turn({text:'机器人刹车训练电影海报要特别大胆',ref:old.card});
  assert.notEqual(next.card.id,old.card.id);
  assert.deepEqual(next.card.related,[]);
  assert.deepEqual(inbox.cards[old.card.id].related,[]);
  assert.match(next.card.known,/特别大胆/);
});

test('已建项目的旧灵感仍可比对，归到已有项目不改旧卡、不额外建卡', async t => {
  const { inbox, services, projects } = fixture(t);
  const first = await inbox.turn({text:'想做个喝水提醒'});
  services.plant = async c => ({project:projects[0].id,name:projects[0].name,request:null});
  await inbox.act('confirm',null,first.card);
  const before = JSON.stringify(inbox.cards);
  services.model = async (prompt, scope, validate) => {
    const old = promptJSON(prompt,'同一灵感箱里的其他想法')[0];
    assert.equal(old.status,'grown');
    assert.equal(old.project,projects[0].id);
    assert.deepEqual(old.recent,['想做个喝水提醒']);
    const answer = marked({kind:'route',target:old.project,reason:'提醒时间是已有喝水项目的补充。',reply:'这是原来喝水项目的补充，交给它的项目总管。'});
    validate(answer.output);
    return answer;
  };
  const out = await inbox.turn({text:'傍晚也要轻轻提醒'});
  assert.deepEqual(out.choices,[{project:projects[0].id,name:projects[0].name}]);
  assert.equal(JSON.stringify(inbox.cards),before);
});

test('闲聊只取最近 30 句且总长有上限；用户原话可作依据，AI 自己的话不能变成已确认要求', async t => {
  const guide = require('../src/idea-guide');
  const history = Array.from({length:40},(_,i) => ({role:i%2?'ai':'me',text:'第'+i+'句'}));
  assert.equal(guide.conversation(history).length,30);
  assert.deepEqual(guide.conversation(history)[0],history[10]);
  const long = guide.conversation(history.map(m => ({...m,text:m.text+'甲'.repeat(2000)})));
  assert.equal(long.reduce((n,m) => n+m.text.length,0),6000);
  assert.ok(long.every(m => m.text.length<=800));
  assert.ok(long.at(-1).text.startsWith('第39句'));
  const { inbox, services } = fixture(t);
  const last = [{role:'me',text:'给退休的父亲用'},{role:'ai',text:'那就必须用红色背景'}];
  services.model = async prompt => {
    assert.deepEqual(promptJSON(prompt,'首页最近的聊天（仅作上下文，AI 的话不是用户已确认的要求）'),last);
    return marked({kind:'idea',reply:'记下给父亲用的补水工具。',facts:{who:{value:'给退休的父亲用',quote:'给退休的父亲用'},
      first:{value:'必须用红色背景',quote:'必须用红色背景'},problem:{value:'做个补水工具',quote:'做个补水工具'}}});
  };
  const out = await inbox.turn({text:'做个补水工具',history:last});
  assert.equal(inbox.cards[out.card.id].facts.who.value,'给退休的父亲用');
  assert.equal(inbox.cards[out.card.id].facts.first,undefined);
});

test('不确定归属时不改事实、不自动开工；错误关联编号直接报错，原卡保持不变', async t => {
  const { inbox, services } = fixture(t);
  const first = await inbox.turn({text:'想做个喝水提醒'});
  const facts = structuredClone(inbox.cards[first.card.id].facts);
  services.model = async () => marked({kind:'idea',uncertain:true,reason:'不确定要延伸还是另开。',reply:'这次还接着原来的工具吗？',
    facts:{problem:{value:'另做一个',quote:'另做一个'}},new:true,related:[]});
  const question = await inbox.turn({text:'另做一个',ref:first.card});
  assert.equal(question.card.id,first.card.id);
  assert.equal(question.card.ready,false);
  assert.deepEqual(inbox.cards[first.card.id].facts,facts);
  await assert.rejects(inbox.act('confirm',null,question.card),/先回答/);
  const before = JSON.stringify(inbox.cards);
  for (const decision of [
    {match:'nonexistent',reason:'不存在的卡'},
    {new:true,related:['another-scope'],reason:'跨灵感箱编号'},
    {kind:'route',target:'nonexistent',reason:'不存在的项目'},
    {new:true},
  ]) {
    services.model = async () => marked({kind:'idea',reply:'记下了。',...decision});
    await assert.rejects(inbox.turn({text:'先这样',ref:question.card}),/卡片|记录|项目|理由/);
    assert.equal(JSON.stringify(inbox.cards),before);
  }
});

function projectFixture(t) {
  const f = fixture(t);
  const seed = f.inbox.legacy({ name: '合成目录', core: '整理公开目录' });
  const card = f.inbox.receive(f.inbox.cards[seed.id], '目录样本', f.projects[0].id);
  return { ...f, card, scope: f.projects[0].id };
}

test('项目卡缺项或已齐但未确认时，回复不能声称已交给规划', t => {
  const { inbox, card, scope } = projectFixture(t);
  const raw = inbox.cards[card.id], guide = require('../src/idea-guide');
  delete raw.facts.first;
  const apply = reply => guide.apply(raw, '合成补充', { kind: 'idea', reply }, { checks: [] }, [], scope, []);
  apply('参考目录已记下。我这就把项目卡交给规划去出大纲。');
  assert.match(raw.last, /参考目录已记下/);
  assert.match(raw.last, /项目卡还差「给谁用」/);
  assert.doesNotMatch(raw.last, /我这就/);
  for (const [key, value] of Object.entries(defaults)) raw.facts[key] = { value, source: '用户说的' };
  apply('现在已经交给了规划，正在出大纲。');
  assert.deepEqual(raw.missing, []);
  assert.match(raw.last, /点下方按钮即可正式交给规划/);
  assert.doesNotMatch(raw.last, /已经交给|正在出大纲/);
  assert.equal(raw.status, 'open');
});

test('短确认/委托可恢复四项提议，改写的确认引文、遗漏引文和拒绝均按真实来源处理', t => {
  const { inbox, card, scope } = projectFixture(t);
  const guide = require('../src/idea-guide');
  const guesses = { who:'读者', first:'浏览公开目录', skip:'个性推荐', success:['找到 3 条记录'] };
  for (const mode of ['confirm', 'delegate']) {
    const base = structuredClone(inbox.cards[card.id]);
    delete base.facts.first;
    base.guesses = guesses;
    base.last = '给读者，先浏览公开目录，暂缓个性推荐，找到 3 条记录，可以吗？';
    const text = mode === 'confirm' ? '好，就按这个定' : '你定吧';
    const model = { kind:'idea', reply:'四项都齐了。', accept:{mode,fields:Object.keys(guesses),...(mode === 'confirm' ? {quote:'好的，就按这个定'} : {})},
      facts:Object.fromEntries(Object.entries(guesses).map(([key,value]) => [key, {value,quote:text}])) };
    const reduce = (c, words) => guide.apply(c, words, model, {checks:[]}, [], scope, []);
    const no = structuredClone(base);
    reduce(no,'好，但是先不要定'); assert.equal(no.facts.who, undefined);
    const invented = structuredClone(base);
    invented.guesses.success = ['找到 30 条记录'];
    reduce(invented, text); assert.equal(invented.facts.success, undefined);
    reduce(base,text);
    for (const [key,value] of Object.entries(guesses)) {
      assert.deepEqual(base.facts[key].value,value);
      assert.equal(base.facts[key].source,mode === 'confirm' ? '用户确认' : '总管定的，可改');
      assert.equal(base.facts[key].quote,text);
    }
  }
});

test('剩下的你定吧能补齐新字段，同时拦截无出处的数字指标', async t => {
  const text = '剩下的你定吧';
  const delegatedFact = value => ({ value, source: '总管定的，可改', quote: text });
  for (const withMetric of [false, true]) {
    const { inbox, services, projects } = fixture(t);
    const idea = await inbox.turn({ text: '我想整理公开目录' });
    const scope = projects[0].id;
    const card = inbox.receive(inbox.cards[idea.card.id], '目录样本', scope);
    assert.deepEqual(inbox.cards[card.id].guesses, { who: '你自己' });

    const guesses = { who: '访客', first: withMetric ? '每 10 分钟同步一次公开条目' : '列出公开条目', skip: '暂缓个性推荐',
      success: [withMetric ? '检索耗时低于 3 秒' : '可以按名称找到条目'] };
    services.model = async () => marked({
      kind: 'idea', reply: '已整理可改的默认值。', guesses,
      facts: { first: { value: '开启个性推荐', quote: text } },
      accept: { mode: 'delegate', fields: Object.keys(guesses), quote: text },
    });
    await inbox.turn({ scope, text, ref: card });
    const { facts } = inbox.cards[card.id];
    assert.deepEqual(facts.first, delegatedFact(guesses.first));
    assert.deepEqual(facts.skip, delegatedFact(guesses.skip));
    assert.deepEqual(facts.success, withMetric ? undefined : delegatedFact(guesses.success));
    assert.deepEqual(facts.who, delegatedFact('你自己'));
  }
});

test('项目卡短资料补充在非法 JSON 后升档，第二次核验成功才写入来源', async t => {
  const { services, inbox, card, scope } = projectFixture(t);
  const options = [], reasons = [];
  const text = '数据集来源在公开示例目录里';
  services.parseDiagnostic = meta => reasons.push(meta);
  services.model = async (prompt, _scope, readable, opts) => {
    options.push(opts);
    if (options.length === 1) { assert.equal(readable('broken synthetic output'), null); return null; }
    assert.match(prompt, /JSON 格式不完整/);
    return marked({ kind:'idea', reply:'已补入资料线索。', sources:[{value:'公开示例目录',quote:'公开示例目录'}] });
  };
  await inbox.turn({scope,text,ref:card});
  assert.deepEqual(options.map(o=>[o.light,o.escalate]),[[true,false],[true,true]]);
  assert.deepEqual(inbox.cards[card.id].sources,['公开示例目录']);
  assert.deepEqual(reasons,[{attempt:1,reason:'JSON 格式不完整',projectCard:true}]);
});

test('两次结构校验失败只记录类别，项目卡的版本与内容保持完整', async t => {
  const { services, inbox, card, scope } = projectFixture(t);
  const before = structuredClone(inbox.cards[card.id]), reasons = [];
  services.parseDiagnostic = meta => reasons.push(meta);
  services.model = async (_prompt, _scope, readable) => {
    const bad = marked({kind:'idea',new:true,reply:'这是合成示例。'}).output;
    assert.equal(readable(bad),null); return null;
  };
  await assert.rejects(inbox.turn({scope,text:'一条简短补充',ref:card}), e =>
    /项目卡.*缺少 reason.*项目卡没有改动/.test(e.message) && !/灵感卡/.test(e.message));
  assert.deepEqual(inbox.cards[card.id],before);
  assert.deepEqual(reasons.map(r => r.reason),['缺少 reason（关系判断理由）','缺少 reason（关系判断理由）']);
});

test('超时可重试，取消不会重新派给模型', async t => {
  const { services, inbox, card, scope } = projectFixture(t);
  let calls = 0;
  services.model = async () => { calls++; throw Error('模型超时'); };
  await assert.rejects(inbox.turn({scope,text:'公开目录补充',ref:card}), /项目卡.*模型超时.*项目卡没有改动/);
  assert.equal(calls,2);
  services.model = async () => { calls++; throw Error('已取消'); };
  await assert.rejects(inbox.turn({scope,text:'公开目录补充',ref:card}), /已取消/);
  assert.equal(calls,3);
});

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
    projects: async (scope) => projects.filter((p) => !scope || scope === p.id),
    model: async (p) => {
      inputs.push(p);
      return null;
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
  assert.equal(a.seed, null);
  assert.equal(a.reply.match(/[？?]/g).length, 1);
  const note = path.join(vault, 'Super Agent', '灵感箱', inbox.cards[a.card.id].file);
  assert.ok(fs.readFileSync(note, 'utf8').includes(raw));
  assert.equal((await inbox.turn({ text: raw })).card.id, a.card.id);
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
      facts: { success: { value: ['每天要喝 2000 毫升'], quote: '喝水' } },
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
  assert.equal(a.card.seed, null);
  assert.ok(a.card.missing.includes('怎么算成功'));
  const b = await inbox.turn({ text: '给我自己用，每天能看到总饮水量', ref: a.card });
  assert.match(b.reply, /第一版/);
  const c = await inbox.turn({ text: '一键记一杯，先不做提醒', ref: b.card });
  assert.equal(c.card.ready, true);
  assert.doesNotMatch(c.card.known, /2000/);
  assert.equal(planted.length, 0);
  await inbox.act('confirm', null, c.card);
  assert.deepEqual(planted.length, 1);
});
test('手改专家笔记下次生效；问题过多就地只留第一个、不再重问；漏了手写必须项不能建；归档保留整份手写正文', async (t) => {
  const { inbox, services, vault, experts } = fixture(t);
  experts.sync(vault);
  const expertDir = path.join(vault, ...experts.folder(DISTRICT, '小区总管'));
  fs.appendFileSync(path.join(expertDir, '验收清单.md'), '\n- 必须：说明需要谁知情\n');
  fs.appendFileSync(path.join(expertDir, '知识.md'), '\n- 我喜欢先看一张草图\n');
  const prompts = [];
  services.model = async (p) => {
    prompts.push(p);
    return marked({ kind: 'idea', reply: '给谁？做啥？还有呢？' });
  };
  const a = await inbox.turn({ text: '想做个记录喝水的东西' });
  assert.equal(prompts.length, 1, 'one AI run: the extra questions are cut, not asked for again');
  assert.match(prompts[0], /我喜欢先看一张草图/);
  assert.equal((a.reply.match(/[?？]/g) || []).length, 1);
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
test('沟通习惯跨楼，楼里的想法和手写场合只有本楼看得到', async (t) => {
  const { inbox, projects, services, experts, vault } = fixture(t);
  const [a, b] = projects;
  const x = await inbox.turn({ scope: a.id, text: '想做个克制风格的工具' });
  await inbox.turn({ scope: a.id, text: '你定吧', ref: x.card });
  assert.ok(experts.get(DISTRICT).tastes.includes(sharedSetting));
  const personal = path.join(vault, ...experts.folder(PROJECT, '项目总管'), '口味.md');
  fs.appendFileSync(personal, '\n- 场合：海报 · 大胆的橙色 · 用于：甲楼\n');
  let seen;
  services.model = async (prompt) => {
    seen = prompt;
    return null;
  };
  await inbox.turn({ scope: b.id, text: '想试试一个新的展板' });
  assert.ok(seen.includes(sharedSetting));
  assert.doesNotMatch(seen, /大胆的橙色|克制风格/);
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
    marked({ kind: 'idea', title: '稳定性', related: [a.card.id], reply: '上楼梯之后也要站稳，对吗？' });
  const b = await inbox.turn({ text: '想研究 tita 上楼梯后的稳定性' });
  assert.notEqual(a.card.id, b.card.id);
  assert.deepEqual(b.card.related, [a.card.id]);
  services.model = async () => null;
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
  assert.match(reply.reply, /本月合计约 ¥6.50/);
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
test('总管的回答读不懂时交给下一位，不会再问同一位；兜底话术不署名', async (t) => {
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
  // nobody gave a readable answer: one round only, and the plain fallback is not signed by anyone
  asked.length = 0;
  services.model = async (p, scope, readable = () => true) => {
    asked.push('Gemini');
    return readable('好的，我想一想') ? { output: '好的，我想一想', by: 'Gemini' } : null;
  };
  const b = await inbox.turn({ text: '想做个记步数的东西' });
  assert.deepEqual(asked, ['Gemini']);
  assert.equal(b.by, null);
});
test('写得很完整的调研需求：只问一次成功标准，答了就能建，不再问「试用」，答完不再等 AI', async (t) => {
  const { inbox, services, inputs } = fixture(t);
  const ask =
    '我想找 3–5 篇有实验验证的轮足机器人低速停车判别论文，看它们如何用轮编码器、IMU 和独立机身速度真值区分真实蠕行、打滑与估速偏差，' +
    '并给出用现有日志可做的最小对照，而不是只建议调奖励或延长训练。';
  const replies = [
    {
      kind: 'idea',
      reply: '我先猜成功标准是：论文附原文链接，最小对照能区分三种情况。这两条合适吗？',
      ask: 'success',
      research: true,
      guesses: { success: ['3–5 篇论文附原文链接', '最小对照能区分三种情况'] },
    },
  ];
  const lightCalls = [];
  services.model = async (p, scope, readable, opts) => {
    inputs.push(p);
    lightCalls.push(Boolean(opts?.light));
    const next = replies.shift();
    return next ? marked(next) : null;
  };
  const a = await inbox.turn({ text: ask, classify: true });
  assert.equal(a.card.ready, false);
  assert.deepEqual(a.card.missing, ['怎么算成功']);
  const answer =
    '第一条合适，第二条要改：验收标准是能说明现有日志支持什么、排除什么、还有什么分不清，而不是必须三选一。\n' +
    '1. 论文：3–5 篇，每篇给可核验原文、实验工况、所用信号、独立真值来源和判别方法。\n' +
    '2. 最小对照：把同一时间段的机身真值、轮速换算速度和策略实际读到的速度对齐，再分别判断。';
  const b = await inbox.turn({ text: answer, ref: a.card });
  assert.equal(b.card.ready, true);
  assert.doesNotMatch(b.reply, /试用|[？?]/);
  assert.match(b.card.known, /排除什么/);
  // the answer completed the card on its own: no second AI call was made
  assert.equal(inputs.length, 1);
  assert.deepEqual(lightCalls, [false]);
});
test('模型把长回答换了行再引用，仍算用户说的；最多答两轮，剩下的总管先猜', async (t) => {
  const { inbox, services } = fixture(t);
  const replies = [
    { kind: 'idea', reply: '你想记录喝水。我猜是给你自己用的，对吗？', ask: 'who', guesses: { who: '你自己' } },
    {
      kind: 'idea',
      reply: '记下了。你试用时，看到什么结果就觉得做成了？',
      ask: 'success',
      facts: { who: { value: '给我和家人用', quote: '给我和家人\n用' } },
    },
    { kind: 'idea', reply: '好的，第一版先做什么？', ask: 'first' },
  ];
  services.model = async () => marked(replies.shift());
  const a = await inbox.turn({ text: '想做个记录喝水的东西' });
  const b = await inbox.turn({ text: '给我和家人 用', ref: a.card });
  assert.equal(b.card.ready, false);
  assert.match(b.card.known, /给我和家人/);
  const c = await inbox.turn({ text: '每天能看到全家喝了多少', ref: b.card });
  assert.equal(c.card.ready, true);
  assert.match(c.card.known, /总管定的，可改/);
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
  assert.deepEqual(a.card.missing, ['怎么算成功']);
  const b = await inbox.turn({ text: '精读高于百分之90，貌似数据集IEEE sensor貌似是有的', ref: a.card });
  assert.equal(inputs.length, 2, 'mixed goal + dataset source answer must invoke AI instead of raw-dumping');
  assert.equal(b.card.ready, true);
  assert.equal(b.seed.success, '精度高于90%');
  assert.doesNotMatch(b.seed.success, /IEEE|数据集/);
  assert.equal(b.seed.sources, 'IEEE sensor 数据集（待核实）');
  assert.match(b.card.known, /资料与线索：\n- IEEE sensor 数据集（待核实）/);
  await inbox.act('confirm', null, b.card);
  assert.match(planted[0], /资料与线索：\n- IEEE sensor 数据集（待核实）/);
});
test('无 AI 或模型整句照抄时，仍能把数据集线索从怎么算成功里拆出来；已就绪卡片继续聊也会更新', async (t) => {
  const { inbox, services, inputs } = fixture(t);
  // 1) Offline / model returns null on the mixed follow-up
  let round = 0;
  services.model = async (p) => {
    inputs.push(p);
    round++;
    if (round === 1) {
      return marked({
        kind: 'idea',
        title: '飞行员疲劳检测',
        reply: '交回什么结果，你就觉得这次做成了？',
        ask: 'success',
        research: true,
        facts: {
          who: { value: '写论文', quote: '写论文' },
          first: { value: '跑通 YOLO 基线', quote: '跑通 YOLO 基线' },
          skip: { value: '先不做真实航班部署', quote: '先不做真实航班部署' },
        },
      });
    }
    if (round === 2) return null;
    // 3) User refines the already-ready card via 「再聊聊」
    return marked({
      kind: 'idea',
      reply: '好的，已经把目标改成精度高于 95%。',
      facts: {
        success: { value: ['精度高于95%'], quote: '目标改成精度高于95%' },
      },
      sources: [
        { value: 'Kaggle 疲劳驾驶数据集', quote: '也可以看看 Kaggle 疲劳驾驶数据集' },
      ],
    });
  };
  const a = await inbox.turn({ text: '想研究飞行员疲劳检测来写论文，先跑通 YOLO 基线，先不做真实航班部署', classify: true });
  const b = await inbox.turn({ text: '精读高于百分之90，貌似数据集IEEE sensor貌似是有的', ref: a.card });
  assert.equal(b.card.ready, true);
  assert.equal(b.seed.success, '精读高于百分之90');
  assert.doesNotMatch(b.seed.success, /IEEE|数据集/);
  assert.match(b.seed.sources, /IEEE sensor/);

  // Clicking 「再聊聊」 on an already-ready card must still call the AI and update the card
  const c = await inbox.turn({ text: '目标改成精度高于95%，也可以看看 Kaggle 疲劳驾驶数据集', ref: b.card });
  assert.equal(round, 3);
  assert.equal(c.seed.success, '精度高于95%');
  assert.match(c.seed.sources, /IEEE sensor/);
  assert.match(c.seed.sources, /Kaggle 疲劳驾驶数据集/);
});
test('笔误纠正可以放行，但改掉意思（高于↔低于、多一个或少一个「不」）的改写退回用户原话', () => {
  const guide = require('../src/idea-guide');
  const fresh = () => ({ originals: [], facts: {}, guesses: {}, extra: {}, corrections: [], related: [], experts: [], asked: 'success', missing: ['success'] });
  const run = (value, quote) => {
    const c = fresh();
    guide.apply(c, quote, { kind: 'idea', facts: { success: { value: [value], quote } } }, { checks: [] }, [], null, []);
    return c.facts.success.value;
  };
  assert.deepEqual(run('精度高于90%', '精读高于百分之90'), ['精度高于90%']);
  assert.deepEqual(run('精度低于90%', '精度高于90%'), ['精度高于90%']);
  assert.deepEqual(run('精度低于90%', '精度不低于90%'), ['精度不低于90%']);
  assert.deepEqual(run('不支持离线使用', '支持离线使用'), ['支持离线使用']);
});
test('纠正已保存的旧卡片（引用先前原话精简、或仅补充资料线索、或清空字段）都能真正改掉卡片并保留模型回复', async (t) => {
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
  assert.equal(resA.seed.success, '精度高于90%');
  assert.equal(resA.seed.sources, 'IEEE Sensor 数据集（待核实）');
  assert.match(resA.reply, /移到资料线索/, 'must keep contextual AI reply instead of repeating canned ready text');

  // Case B: Model forgets to resend facts.success and only returns sources; existing polluted success is still cleaned
  const refB = seedLegacy('legacy-b');
  services.model = async () =>
    marked({
      kind: 'idea',
      reply: '记下了，已放到资料线索里。',
      sources: [{ value: 'IEEE Sensor 数据集（待核实）', quote: 'ieee sensor是数据集来源' }],
    });
  const resB = await inbox.turn({ text: 'ieee sensor是数据集来源', ref: refB });
  assert.equal(resB.seed.success, '精读高于百分之90');
  assert.doesNotMatch(resB.seed.success, /IEEE|数据集/);
  assert.equal(resB.seed.sources, 'IEEE Sensor 数据集（待核实）');

  // Case C: User says "不是怎么算成功" and model explicitly clears success with null -> card re-asks instead of auto-guessing
  const refC = seedLegacy('legacy-c');
  services.model = async () =>
    marked({
      kind: 'idea',
      reply: '明白，已清掉原来的成功标准。那交回什么结果，你就觉得这次做成了？',
      ask: 'success',
      facts: { success: null },
    });
  const resC = await inbox.turn({ text: '不是怎么算成功', ref: refC });
  assert.equal(resC.card.ready, false);
  assert.deepEqual(resC.card.missing, ['怎么算成功']);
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



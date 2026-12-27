'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ProjectStore } = require('../src/project-store');
const { RoomLog } = require('../src/room-log');
const { ServerTools } = require('../src/server-tools');
const { replyWithRelay } = require('../src/provider-relay');
const { createLookup } = require('../src/project-lookup');
const { forTurn } = require('../src/coordinator-lookup');
const { coordinatorPrompt } = require('../src/coordinator');

function setup(t) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'project-lookup-')));
  const folder = path.join(dir, 'project');
  fs.mkdirSync(path.join(folder, 'src', 'account'), { recursive: true });
  fs.writeFileSync(path.join(folder, 'src/account/entry.ts'), 'export function login(token) { /* 登录 */ return verify(token) }');
  const server = new ServerTools({ store: { list: () => [] }, file: path.join(dir, 'servers.json'), dir: path.join(dir, 'bridge') });
  t.after(() => { server.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const projectStore = new ProjectStore(path.join(dir, 'projects.json'));
  const lab = { folder, request: 'lab', goal: '优化分类实验', status: 'waiting', roadmap: {}, ask: { kind: 'roadmap', words: '改用患者分组吗' },
    designAudit: { mockReview: { status: 'completed' } }, mockReviews: [{ fatalRisks: [{ title: '患者重叠' }, { title: '缺跨院验证' }] }],
    rounds: [{ n: 2, title: '调参', step: 'decided', change: { summary: '学习率 0.0087' }, decision: '因验证损失振荡改为 0.0013' }] };
  const requests = [{ id: 'lab', text: lab.goal }];
  const floor = { id: 'f', name: '研究层', template: 'research', requests: ['lab'] };
  const building = { floors: { list: () => [floor] }, research: { peek: () => lab },
    tickets: { all: () => [{ from: 'f', to: 'g', text: '复核实验设置' }] }, asks: { all: () => [] } };
  const reached = [];
  const stopReasons = require('../src/stop-reasons').make({ requests: () => requests, floorOf: () => floor,
    researchOf: () => lab, live: () => false, reachOf: () => { reached.push('试了一次'); return '训练机「小钢炮」现在连不上'; } });
  const decisionLog = require('../src/decision-log').create({ file: path.join(dir, 'decisions.json') });
  const source = { projectStore, folder, requests, building, decisionLog, stopReasons };
  const prompt = async q => coordinatorPrompt({ projectName: '测试', userMessage: q, rollingContext: projectStore.buildRollingContext(folder,
    { overview: { buckets: { waiting: [{ ...requests[0], badge: '等确认' }] } }, projectFiles: ['src/'] }) }) + await stopReasons.text(folder, { summary: true });
  return { source, prompt, dir, folder, server, lab, reached, query: createLookup(source).query };
}
const done = (reply, action = 'answer') => ({ tail: '<<<COORD_JSON\n' + JSON.stringify({ action, reply }) + '\nCOORD_JSON>>>' });
const ask = args => ({ tail: '<<<PROJECT_QUERY\n' + JSON.stringify(args) + '\nPROJECT_QUERY>>>' });
const call = (env, tool, args) => fetch('http://' + env.SUPER_AGENT_SERVERS + (tool ? '/act' : '/tools'), {
  method: 'POST', headers: { 'x-token': env.SUPER_AGENT_SERVERS_TOKEN }, body: JSON.stringify({ tool, args }),
});

test('两种接法从摘要里没有的原文作答，归档聊天跨页可查', async t => {
  const { source, prompt, dir, folder, server } = setup(t);
  const log = source.projectStore.roomLog = new RoomLog(dir, { active: 10, block: 10 });
  for (let i = 0; i < 65; i++) log.append(folder, { id: 'c-' + String(i).padStart(12, '0'), role: 'user', from: 'user', to: null,
    text: i ? '后来聊的事 ' + i : '报告请交双栏 PDF，表格另附 ODS', at: Date.now() - 7 * 86400000 + i });
  assert.ok(JSON.parse(fs.readFileSync(log.file(folder))).archives.length);
  for (const [id, q, args, expected] of [
    ['codex', '第 2 轮实验的学习率是多少，为什么后来换了？', { tool: 'project_read', path: 'tasks/lab/rounds/2' }, ['学习率 0.0087', '因验证损失振荡改为 0.0013']],
    ['kimi', '上周我说过报告要用什么格式？', { tool: 'project_find', path: 'chat', query: '报告' }, ['双栏 PDF，表格另附 ODS']],
    ['grok', '登录是在哪个文件里写的？', { tool: 'project_find', path: 'files', query: 'login' }, ['src/account/entry.ts']],
    ['antigravity', '研究层在等我定什么，预审提了哪几条风险？', { tool: 'project_read', path: 'tasks/lab' }, ['改用患者分组吗', '患者重叠', '缺跨院验证']],
  ]) {
    const reports = [], answer = forTurn(source, w => reports.push(w));
    let calls = 0;
    const run = (by, text, options) => server.run(by, text, options, async (_, input, o) => {
      if (!calls++) for (const part of expected) assert.ok(!input.includes(part), part);
      let data;
      if (o.servers) data = (await (await call(o.servers.env, args.tool, args)).json()).text;
      else if (calls === 1) return ask(args);
      else data = input.split('上次查询和返回的资料').at(-1);
      return done(expected.map(part => data.match(new RegExp(part, 'u'))?.[0]).join('；'));
    });
    const result = await answer(run, id, await prompt(q), { folder });
    assert.equal(result.reply, expected.join('；'));
    assert.ok(result.known.includes(expected.at(-1)));
    assert.equal(calls, id === 'codex' ? 1 : 2);
    assert.equal(reports.length, 1);
    if (id === 'codex') assert.equal(reports[0], '在翻第 2 轮实验的记录');
  }
});

test('打招呼、道谢和目录已能回答的问题不追加调用', async t => {
  const { source, prompt, folder } = setup(t);
  for (const q of ['你好', '谢谢', '有哪件事等确认？']) {
    let calls = 0;
    const answer = forTurn(source, () => assert.fail('不需要查'));
    await answer(async (_, text) => { calls++; assert.match(text, /优化分类实验/); return done('好'); }, 'kimi', await prompt(q), { folder });
    assert.equal(calls, 1);
  }
});

test('列目录、任务、交接、决定、记忆和翻页；查不到就直说', async t => {
  const { query, source, folder } = setup(t);
  source.decisionLog.add(folder, { message: '验收日期', buttons: ['周五'] }, 0);
  source.projectStore.memoryView = (f, opts) => { assert.equal(f, folder); assert.ok(opts.forPrompt); return { entries: [{ id: 'm', text: '术语表放附录' }] }; };
  for (const [key, words] of [['tasks', 'tasks/lab'], ['files/src', 'account/'], ['floors/f', '复核实验设置'], ['decisions/0', '周五'], ['memory/m', '术语表放附录']]) {
    const result = await query(['tasks', 'files/src'].includes(key) ? 'project_list' : 'project_read', { path: key });
    assert.ok(result.text.includes(words), result.text);
  }
  const content = '甲'.repeat(7999) + '🔬乙'.repeat(5000);
  fs.writeFileSync(path.join(folder, '长文'), content);
  let all = '', offset = 0;
  do {
    const page = await query('project_read', { path: 'files/长文', offset });
    assert.ok(page.text.isWellFormed());
    all += page.text; offset = page.next;
  } while (offset);
  assert.equal(all, content);
  for (const key of ['tasks/别人的任务', 'tasks/lab/rounds/3', 'files/不存在', 'chat/other']) {
    assert.equal((await query('project_read', { path: key })).text, '没有这条记录');
  }
});

test('文件不能越界、跟随链接或读密钥，命中后也要检查完整文件', async t => {
  const { dir, folder, query } = setup(t);
  const outside = path.join(dir, 'outside');
  fs.writeFileSync(outside, '不应读到');
  const names = ['.env', '.env.test', 'server.pem', 'id_rsa', 'short.lnk', 'short.url'];
  for (const n of names) fs.writeFileSync(path.join(folder, n), '不应读到');
  fs.writeFileSync(path.join(folder, 'ordinary'), '不应读到' + ' '.repeat(100000) + '-----BEGIN PRIVATE KEY-----');
  fs.linkSync(outside, path.join(folder, 'hard'));
  fs.symlinkSync(dir, path.join(folder, 'escape'), 'junction');
  if (process.platform !== 'win32') fs.symlinkSync(outside, path.join(folder, 'link'));
  for (const name of [...names, 'ordinary', 'hard', 'link', 'escape/outside', '../outside', '..\\outside', outside]) {
    assert.equal((await query('project_read', { path: 'files/' + name })).text, '没有这条记录', name);
  }
  assert.equal((await query('project_find', { path: 'files', query: '不应读到' })).text, '没有这条记录');
  assert.doesNotMatch((await query('project_list', { path: 'files' })).text, /env|server.pem|id_rsa|short|escape|hard|link/);
});

test('四家按次接工具，只暴露只读白名单，与原服务器工具共存，结束立即失效', async t => {
  const { source, server, folder } = setup(t);
  for (const id of ['claude', 'codex', 'deepseek', 'glm']) {
    const answer = forTurn(source);
    const mode = ['claude', 'codex'].includes(id) ? 'text' : 'plan';
    let env;
    server.store.list = () => id === 'glm' ? [{ kind: 'ssh', name: '测试机器' }] : [];
    await answer((by, text, opts) => server.run(by, text, opts, async (_, input, { servers, mode: actualMode }) => {
      assert.equal(actualMode, mode);
      env = servers.env;
      const { tools } = await (await call(env)).json();
      assert.deepEqual(tools.map(x => x.name), [...(id === 'glm' ? ['server_list', 'server_look'] : []), 'project_list', 'project_find', 'project_read']);
      assert.ok(tools.every(x => x.annotations.readOnlyHint && !x.annotations.destructiveHint));
      for (const tool of ['server_run', 'project_write', 'server_upload', 'project_delete']) assert.equal((await (await call(env, tool, {})).json()).error, '没有这个工具');
      return done('好');
    }), id, '问题', { folder, mode, serverTalk: '测试机器' });
    assert.equal((await call(env)).status, 403);
  }
});

test('换家后仍可读，翻完资料照样能动手；停止不再查、不再代答', async t => {
  const { source, folder } = setup(t);
  const askRead = ask({ tool: 'project_read', path: 'tasks/lab/rounds/2' });
  const answer = forTurn(source);
  let count = 0;
  const got = await replyWithRelay({ provider: 'claude' }, () => ({ provider: 'grok' }), job => answer(async (id, text, options) => {
    if (id === 'claude') { await options.projectLookup.call('project_list', {}); throw Error('连接故障'); }
    if (!count++) return askRead;
    assert.match(text, /0\.0087/);
    return done('原因看明白了，我让它接着做', 'resume');
  }, job.provider, '问题', { folder }));
  assert.equal(got.job.provider, 'grok');
  assert.equal(got.value.action, 'resume');
  assert.equal(got.value.reply, '原因看明白了，我让它接着做');
  const controller = new AbortController();
  const stopped = forTurn(source, () => controller.abort());
  let calls = 0;
  await assert.rejects(replyWithRelay({ provider: 'kimi' }, () => assert.fail('不能换家'), job =>
    stopped(async () => { calls++; return askRead; }, job.provider, '问题', { folder, signal: controller.signal })), { aborted: true });
  assert.equal(calls, 1);
});

test('从项目聊天入口发问，寒暄零调用，连续查到的资料只进入本次回答', async t => {
  const { folder, source } = setup(t);
  const project = { name: '验证项目', folder };
  const noop = () => {};
  let calls = 0;
  source.building.experts = { data: {}, projectLabel: noop };
  const { processTurn } = require('../src/core/engine').create({
    ...source, path, settings: { projects: [folder] }, doing: require('../src/doing'), coordinator: require('../src/coordinator'),
    intents: require('../src/assistant-intents'), snooze: require('../src/request-snooze'), pendingCards: require('../src/pending-cards'),
    offerProfessional: noop, projectHubView: noop, appState: noop, send: noop, calmNotify: noop, ideas: { pending: noop }, projectId: noop,
    across: { names: () => [], directory: noop }, handover: noop, openForRouting: () => [],
    callIn: async (_, action) => { assert.equal(action, 'request.list'); return source.requests; },
    projectOverview: async () => ({ requests: source.requests, overview: {} }), agents: () => [],
    coordinatorJobFor: () => ({ provider: 'kimi' }), coordRunning: new Set(), teamRules: () => [], listProjectFilesShallow: () => [],
    projectBrief: noop, memory: { matchGotchas: () => [] }, guideExperts: { guidance: () => ({}) }, stopWork: { standing: () => '' },
    chatReferenceOptions: () => ({}), secretOf: noop, replyWithRelay, stopDecision: (_, q, d) => d, spoken: (_, d) => ({ text: d.reply }),
    runAI: async (_, input) => {
      calls++;
      if (calls === 1) return ask({ tool: 'project_find', path: 'files', query: 'login' });
      if (calls === 2) {
        assert.match(input, /src\/account\/entry.ts/);
        return ask({ tool: 'project_read', path: 'files/src/account/entry.ts' });
      }
      assert.match(input, /return verify/);
      return done('在 src/account/entry.ts');
    },
  });
  for (const q of ['你好', '谢谢']) await processTurn(project, q);
  assert.equal(calls, 0);
  assert.equal((await processTurn(project, '登录是在哪个文件里写的？')).reply.text, '在 src/account/entry.ts');
  assert.equal(calls, 3);
  assert.doesNotMatch(JSON.stringify(source.projectStore.get(folder).messages), /return verify|PROJECT_QUERY/);
});

test('查询前后多说一句、包在代码块里、一次写几条都查得成；写坏的让它重写', async t => {
  const { source, folder } = setup(t);
  const q = ask({ tool: 'project_find', path: 'files', query: 'login' }).tail, round = ask({ tool: 'project_read', path: 'tasks/lab/rounds/2' }).tail;
  for (const [said, expected] of [['我先查一下。\n' + q + '\n稍等', /entry\.ts/], ['```\n' + q + '\n```', /entry\.ts/], [q + '\n' + round, /entry\.ts[\s\S]*0\.0087/],
    [q.replace('"files"', 'files'), /不是合格的 JSON/]]) {
    let calls = 0;
    const got = await forTurn(source)(async (_, input) => { if (!calls++) return { tail: said }; assert.match(input, expected); return done('好'); }, 'antigravity', '问题', { folder });
    assert.equal(got.reply, '好');
    assert.equal(calls, 2);
  }
  const bad = q.replace('"files"', 'files');
  let calls = 0;
  assert.match((await forTurn(source)(async () => { assert.ok(calls++ < 60, '写坏的查询也算次数'); return { tail: bad + bad }; }, 'kimi', '问题', { folder })).reply, /不足/);
});

test('搜文件不进依赖和构建目录，指到里面仍可查', async t => {
  const { folder, query } = setup(t);
  for (const dir of ['node_modules/a', 'dist', '.venv/lib']) {
    fs.mkdirSync(path.join(folder, dir), { recursive: true });
    fs.writeFileSync(path.join(folder, dir, 'x.js'), 'login()');
  }
  const found = (await query('project_find', { path: 'files', query: 'login' })).text;
  assert.match(found, /src\/account\/entry\.ts/);
  assert.doesNotMatch(found, /node_modules|dist|venv/);
  assert.match((await query('project_find', { path: 'files/node_modules', query: 'login' })).text, /node_modules\/a\/x\.js/);
  assert.match((await query('project_list', { path: 'files' })).text, /files\/node_modules\//);
});

test('单读一条研究才去试训练机；目录写明能怎么做，不带原文', async t => {
  const { prompt, query, reached } = setup(t);
  assert.match(await prompt('怎么停了'), /详情见 tasks\/lab[\s\S]*「resume」/);
  await query('project_find', { query: '学习率' });
  assert.equal(reached.length, 0);
  assert.match((await query('project_read', { path: 'tasks/lab' })).text, /「小钢炮」现在连不上/);
  assert.equal(reached.length, 1);
});

test('目录点明伦理没过和有几条风险；第一页就是逐条全文，没有剪短版', async t => {
  const { source, prompt, query, lab } = setup(t);
  const long = (k, n) => (k + '同一位患者的多次住院记录可能分进两边，').repeat(20).slice(0, n) + '【' + k + '完】';
  const risks = ['患者重叠', '缺跨院验证', '基线过弱', '样本量不足', '标签由规则生成'].map((title, i) => ({ severity: i < 2 ? 'high' : 'medium', title,
    why: long('原因' + i, 330), mitigation: long('改法' + i, 260) }));
  lab.roadmap = { compliance: { involvesSensitivePersonalData: true }, ethicsScreen: { why: '有人脸' } };
  lab.mockReviews = [{ overallScore: '旧', fatalRisks: [{ title: '早就改掉的风险' }] }, { overallScore: '大修', fatalRisks: risks }];
  const said = await prompt('研究层现在在等我决定什么？');
  assert.match(said, /在等用户确认路线图。记录里还有：伦理这一关还没过、另一家 AI 预审提的 5 条风险（2 条严重）/);
  assert.ok(!said.includes('患者重叠'), '目录不带原文');
  const page = (await query('project_read', { path: 'tasks/lab' })).text;
  for (const r of risks) assert.ok(page.includes(r.why) && page.includes(r.mitigation), r.title);
  assert.doesNotMatch(page, /…/);
  assert.match(page, /必须先过伦理这一关/);
  assert.ok(!page.includes('早就改掉的风险') || page.indexOf('早就改掉的风险') > page.indexOf('标签由规则生成'));
  assert.match((await source.stopReasons.text(source.folder)), /风险 5：标签由规则生成/, '单层对话那份照旧');
});

test('防失控上限按整条消息计算，换家不能重置；中途取消立即拒绝口令', async t => {
  const { source, server, folder } = setup(t);
  let count = 0;
  const answer = forTurn(source, () => count++);
  const request = ask({ tool: 'project_list' });
  const repeat = async () => request;
  assert.match((await answer(repeat, 'kimi', '问题', { folder })).reply, /不足/);
  const total = count;
  assert.ok(total > 1);
  await answer(repeat, 'grok', '问题', { folder });
  assert.equal(count, total);
  const stop = new AbortController();
  await assert.rejects(forTurn(source)((id, text, opts) => server.run(id, text, opts, async (_, input, { servers }) => {
    stop.abort();
    assert.equal((await call(servers.env, 'project_list', {})).status, 403);
    return done('好');
  }), 'codex', '问题', { folder, signal: stop.signal }), { aborted: true });
});

test('按项目的任务编号读开发步骤和稿件，不能指定别的项目', async t => {
  const { source, query, folder } = setup(t);
  source.requests.push({ id: 'code', text: '开发任务', outline: { versions: 1 }, work: { done: 1, total: 1 } }, { id: 'draft', text: '调研' });
  source.building.floors.list = () => [{ id: 'dev', template: 'build', requests: ['code'] }, { id: 'doc', template: 'survey', requests: ['draft'] }];
  source.building.documents = { peek: () => ({ folder, template: 'survey', goal: '调研', step: 'review', draft: { body: '原稿正文' } }) };
  source.building.manager = { papers: () => [{ title: '原始论文', excerpt: '摘录内容' }] };
  const read = createLookup({ ...source, callIn: async (f, name, { request }) => {
    assert.equal(f, folder);
    assert.equal(request, 'code');
    return { 'outline.state': { goal: '核对目标' }, 'work.state': { modules: [{ steps: ['模块实测记录'] }] } }[name];
  } }).query;
  const code = await read('project_read', { path: 'tasks/code', folder: '另一个项目' });
  assert.match(code.text, /核对目标/);
  assert.match(code.text, /模块实测记录/);
  assert.match(code.text, /写大纲/);
  const draft = await query('project_read', { path: 'tasks/draft' });
  assert.match(draft.text, /原稿正文/);
  assert.match(draft.text, /摘录内容/);
  assert.equal((await read('project_read', { path: 'tasks/foreign' })).text, '没有这条记录');
});

test('已加入项目的成员手机也不能调用总管或查询工具', async t => {
  const { dir, folder } = setup(t);
  const { PhoneLink, projectId } = require('../src/phone');
  const link = new PhoneLink({ dataDir: dir, actions: { sendCoordinator: () => assert.fail('成员不能问总管') } });
  const phone = { id: 'member', role: 'member', projects: [projectId(folder)] };
  link.phones.push(phone);
  for (const action of ['ask', 'chat', 'project_read', 'project_find', 'project_list']) {
    await assert.rejects(link._act(action, { project: projectId(folder), text: '找报告' }, phone), /成员只能/);
  }
});

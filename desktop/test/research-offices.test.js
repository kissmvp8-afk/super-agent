'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { FloorStore } = require('../src/floors');
const { topicManager, topicPlan } = require('../src/research-topic');
const rooms = require('../src/research-rooms');
const { ResearchOffices } = require('../src/research-offices');
const { selectJob, seats } = require('../src/research-roles');
const { FloorTickets } = require('../src/floor-tickets');
const { districtView } = require('../src/attention');
function building(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'direction-test-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  const floors = new FloorStore(path.join(folder, 'floors.json'));
  const ids = floors.add(folder, [{ template: 'survey' }, { template: 'research' }, { template: 'writing' }]);
  const [survey, lab, paper] = ids.map((id) => floors.floor(folder, id));
  lab.requests = ['a', 'b'];
  survey.requests = ['s'];
  paper.requests = ['w'];
  lab.roomMeta = {
    a: { direction: '温度', shared: ['entropy_coef'], affects: [] },
    b: { direction: 'Actor', shared: ['entropy_coef'], affects: [] },
  };
  floors.save();
  return { folder, floors, lab, survey, paper };
}
const deps = {
  settings: { roles: { plan: 'claude' } },
  agents: () => ['codex', 'claude', 'antigravity'].map((id) => ({ id })),
  secretOf: () => null,
  available: () => true,
  changed() {},
};
test('research and algorithm decision makers, independent fallback, and single-provider second perspective', () => {
  assert.deepEqual(selectJob('research', deps), { provider: 'codex', model: 'gpt-6.3-astra', level: 'hard', effort: 'high' });
  assert.equal(selectJob('algorithm', deps).provider, 'claude');
  assert.equal(seats(selectJob('research', deps), deps).critic, 'antigravity');
  const lone = { ...deps, agents: () => [{ id: 'codex' }] };
  assert.equal(selectJob('algorithm', lone).substitution.expected, 'claude');
  assert.equal(seats(selectJob('algorithm', lone), lone).selfReview, true);
  const noDefault = {
    ...deps,
    agents: () => [{ id: 'glm' }, { id: 'deepseek' }],
    cells: { counts: ({ provider }) => ({ success: provider === 'glm' ? 9 : 2, failure: 2 }) },
  };
  assert.equal(selectJob('research', noDefault).provider, 'glm');
});
test('the research code change never runs on a light model, even when the 执行员 is set to one', () => {
  // 2026-12-12 实测: Haiku rewrote the CartPole training code
  const claudeOnly = { ...deps, agents: () => [{ id: 'claude' }] };
  assert.deepEqual(selectJob('coder', claudeOnly), { provider: 'claude', model: 'sonnet', level: 'normal', effort: 'medium' });
  assert.equal(selectJob('runner', claudeOnly).model, 'haiku');
  const pinned = { ...claudeOnly, settings: { roles: { plan: 'claude', runner: { provider: 'claude', model: 'haiku' } } } };
  assert.equal(selectJob('coder', pinned).model, 'sonnet');
  assert.equal(selectJob('runner', pinned).model, 'haiku');
  const opus = { ...claudeOnly, settings: { roles: { plan: 'claude', runner: { provider: 'claude', model: 'opus' } } } };
  assert.equal(selectJob('coder', opus).model, 'opus');
  const gemini = { ...deps, agents: () => [{ id: 'antigravity' }] };
  assert.equal(selectJob('coder', gemini).model, 'gemini-4-neon-high');
  const offices = new ResearchOffices(claudeOnly);
  assert.equal(offices.roundJob(null, 'change').model, 'sonnet');
  assert.equal(offices.roundJob(null, 'change').level, 'normal');
});
test('an experiment respects the chosen critic, the actual author and the reviewer’s own model', () => {
  const offices = new ResearchOffices({ ...deps, settings: { ...deps.settings, critics: ['claude'] } });
  assert.deepEqual(offices.roundJob('codex', 'critique'), { checker: 'claude', model: 'opus', level: 'hard' });
  assert.equal(offices.roundJob('claude', 'review').checker, 'antigravity');
  offices.available = id => id === 'claude';
  assert.throws(() => offices.roundJob('claude', 'review'), /独立复核/);
});

test('an unavailable astra falls back once and a financial decision cannot be retried under another provider', async () => {
  const calls = [];
  const offices = new ResearchOffices({
    ...deps,
    runAI: async (id) => {
      calls.push(id);
      if (id === 'codex') throw Error('model_not_found');
      return '方案';
    },
  });
  const result = await offices.draft('research', 'fixture', 'project', 'room', '拟方案');
  assert.deepEqual(calls, ['codex', 'claude']);
  assert.equal(result.job.substitution.expectedModel, 'gpt-6.3-astra');
  offices.runAI = async (id) => {
    calls.push(id);
    throw Error('预算可能超支，请先确认');
  };
  await assert.rejects(offices.draft('research', 'fixture', 'project', 'room', '拟方案'), /预算/);
  assert.deepEqual(calls, ['codex', 'claude', 'codex']);
});
test('one confirm creates three floors and one durable request per edited direction', async (t) => {
  const { folder } = building(t),
    floors = new FloorStore(path.join(folder, 'topic.json'));
  const ids = new Map(),
    runs = [];
  const backend = () => ({
    request: async (method, x) => {
      if (method === 'request.list') return [];
      if (!ids.has(x.message_id))
        ids.set(
          x.message_id,
          x.suggestions.map((s, i) => ({ id: 'room-' + ids.size + '-' + i, text: s.text })),
        );
      return ids.get(x.message_id);
    },
  });
  const manager = topicManager({
    floors,
    backend,
    startFloor: async (_, f, i) => runs.push([f.template, i.id]),
    notify() {},
  });
  const plan = {
    ...topicPlan('给 tita 做刹车实验'),
    directions: [
      { direction: '温度', goal: '改变熵', shared: ['entropy_coef'], affects: [{ room: 'Actor', why: '观察动作' }] },
      { direction: 'Actor', goal: '训练 Actor', shared: ['entropy_coef'] },
    ],
  };
  await manager.confirm(folder, plan, {});
  await manager.confirm(folder, plan, {});
  const [s, l, w] = floors.data.projects[folder].floors;
  assert.deepEqual([s.template, l.template, w.template], ['survey', 'research', 'writing']);
  assert.equal(l.requests.length, 2);
  assert.equal(l.roomMeta[l.requests[0]].affects[0].room, l.requests[1]);
  floors.finish(folder, s.id, {}, '已确认的调研结论');
  await manager.advance(folder);
  assert.deepEqual(
    runs.map((r) => r[0]),
    ['survey', 'research', 'research'],
  );
});
const metric = { key: 'reward', target: 100, op: '>=' };
function sample(f, id, n, at, value, old, next) {
  return rooms.record(
    f,
    { request: id, roadmap: { thresholds: [metric] }, pivotSettings: { improvement: 0.02 } },
    {
      step: 'decided',
      n,
      endedAt: at,
      run: { ok: true },
      data: { metrics: { reward: value } },
      change: { keys: old == null ? [] : [{ key: 'entropy_coef', old, value: next }] },
      conclusion: { text: '记录了本轮表现。' },
    },
    n,
  );
}
test('briefs and shared-key alerts have verifiable measurements, correlate without waking peers, and detect opposing changes', (t) => {
  const { lab } = building(t);
  sample(lab, 'b', 0, 100, 10);
  sample(lab, 'a', 1, 200, 4, 1, 2);
  assert.deepEqual(
    rooms.inbox(lab, 'b').map((x) => x.kind),
    ['result', 'heads-up'],
  );
  assert.match(rooms.context(lab, 'b'), /entropy_coef/);
  sample(lab, 'b', 1, 300, 14, 2, 1);
  assert.match(lab.roomMeta.a.affects[0].why, /10 变为 14/);
  sample(lab, 'a', 2, 400, 6, 2, 3);
  const proposal = sample(lab, 'b', 2, 500, 15, 1, 0.8);
  assert.deepEqual(proposal.rooms, ['b', 'a']);
  const count = lab.talk.length;
  sample(lab, 'b', 2, 500, 15, 1, 0.8);
  assert.equal(lab.talk.length, count);
  const out = rooms.letters(lab, 'a', 4, Array(4).fill({ to: 'b', kind: 'joint', text: '一起设计下一轮' }));
  assert.equal(out, null);
  assert.equal(lab.talk.filter((m) => m.author === 'ai').length, 3);
  const n = lab.talk.at(-1).n;
  assert.deepEqual(rooms.letters(lab, 'b', 4, [{ to: 'a', kind: 'answer', text: '同意', reply_to: n, agree: true }]), [
    'a',
    'b',
  ]);
  rooms.letters(lab, 'b', 4, [{ to: 'a', kind: 'question', text: '第五条' }]);
  assert.equal(lab.talk.filter((m) => m.author === 'ai').length, 4);
});
test('joint proposal has one review, one consent and measured results recorded in both offices', async (t) => {
  const { folder, floors, lab } = building(t),
    calls = [];
  const states = Object.fromEntries(
    ['a', 'b'].map((request) => [
      request,
      {
        folder,
        request,
        confirmed: true,
        machine: 'm',
        rounds: [],
        roadmap: { thresholds: [metric], train: 'train {checkpoint}' },
      },
    ]),
  );
  const engine = { get: (id) => states[id], resume() {}, stop() {} };
  const offices = new ResearchOffices({
    ...deps,
    floors,
    research: () => engine,
    runAI: async (p, prompt, opts) => {
      calls.push([p, opts.model]);
      if (prompt.includes('PANEL_CRITIC_JSON'))
        return '{"items":[{"point":"顺序","stance":"agree","reason":"两项可对比","topic":"detail"}]}';
      if (prompt.includes('PANEL_REPLY_JSON')) return '{"replies":[{"n":1,"reply":"adopt","replyReason":"采用顺序"}]}';
      return JSON.stringify({
        title: '先温度再 Actor',
        stages: [{ room: 'a', fix: 'Actor', train: '温度', gate: '奖励达到 100', thresholds: [metric] }],
      });
    },
  });
  const plan = await offices.propose(folder, lab, ['a', 'b'], '温度有影响');
  assert.deepEqual(
    calls.map((x) => x[0]),
    ['codex', 'antigravity'],   // the critic agreed with everything: nothing left for the planner to answer
  );
  assert.equal(calls[0][1], 'gpt-6.3-astra');
  function attention() {
    return districtView(
      [{ name: 'tita', folder, brief: { floors: [{ ...lab, level: 2, rooms: [], ...offices.view(lab) }] } }],
      {},
    ).items;
  }
  assert.equal(attention().filter((x) => x.kind === 'joint-plan').length, 1);
  offices.decide(folder, { floor: lab.id, joint: plan.id, approve: true });
  assert.equal(attention().length, 0);
  assert.throws(() => offices.decide(folder, { floor: lab.id, joint: plan.id, approve: true }), { status: 409 });
  assert.equal(offices.next(states.b, { kind: 'finish' }).kind, 'joint-wait');
  const action = offices.next(states.a, { kind: 'finish' });
  assert.equal(action.joint.stage, 1);
  await offices.decided(
    states.a,
    {
      n: 0,
      step: 'decided',
      joint: action.joint,
      run: { ok: true, job: { folder: 'work' } },
      change: {},
      data: { metrics: { reward: 111 } },
      checkpoint: 'best.pt',
      endedAt: 12,
    },
    0,
  );
  assert.equal(lab.joint.status, 'done');
  assert.ok(offices.receive(states.b));
  assert.equal(states.b.rounds[0].data.metrics.reward, 111);
  assert.equal(states.b.jointBase.checkpoint, 'best.pt');
  assert.equal(offices.receive(states.b), false);
  const nextPlan = await offices.propose(folder, lab, ['a', 'b'], '再对照一次');
  offices.decide(folder, { floor: lab.id, joint: nextPlan.id, approve: true });
  offices.stop(folder, { floor: lab.id, joint: nextPlan.id });
  assert.equal(lab.joint.status, 'stopped');
  const next = { kind: 'begin', n: 2 };
  assert.equal(offices.next(states.b, next), next);
  assert.throws(() => offices.stop(folder, { floor: lab.id, joint: nextPlan.id }), { status: 409 });
});
test('tickets read an existing measurement first, restrict new steps, return results and keep unpaid work off attention', async (t) => {
  const { folder, floors, lab, paper } = building(t);
  const calls = [],
    reports = [];
  const engine = {
    get: (id) =>
      id === 'a' ? { rounds: [{ n: 5, step: 'decided', run: { ok: true }, data: { metrics: { reward: 6 } } }] } : null,
  };
  const offices = {
    job: () => ({ provider: 'glm' }),
    draft: async () => {
      calls.push('proposal');
      return {
        job: { provider: 'codex', model: 'gpt-6.3-astra' },
        text: JSON.stringify({
          status: 'accept',
          reason: '需要新指标',
          steps: ['运行 600 步，返回表格'],
          paid: calls.length === 2,
        }),
      };
    },
  };
  const tickets = new FloorTickets({
    floors,
    offices,
    research: () => engine,
    changed() {},
    dispatch: async (_, t) => {
      reports.push(t.order.steps[0].text);
      return '第 6 轮，结果表已登记';
    },
  });
  const raw = { floor: lab.id, kind: 'data', text: '查奖励', why: '实验章节', metric: 'reward', round: 5 };
  assert.match((await tickets.request(folder, 'w', raw)).result, /6/);
  assert.equal(tickets.all(folder).length, 0);
  const done = await tickets.request(folder, 'w', { ...raw, text: '补充另一组', metric: 'brake' });
  assert.equal(done.status, 'done');
  assert.match(paper.mail.at(-1).text, /第 6 轮/);
  assert.equal(reports.length, 1);
  const wait = await tickets.request(folder, 'w', { ...raw, kind: 'experiment', text: '租机做对照', metric: 'z' });
  assert.equal(wait.needsUser, true);
  await tickets.decide(folder, { floor: lab.id, ticket: wait.id, approve: false });
  await assert.rejects(tickets.decide(folder, { floor: lab.id, ticket: wait.id, approve: true }), { status: 409 });
  assert.equal(reports.length, 1);
});
test('a joint plan whose first lead answered with a chat line is drafted by the next and still reviewed by another AI', async (t) => {
  const { folder, floors, lab } = building(t),
    calls = [];
  let lonely = 0;
  const metric = { key: 'reward', op: '>=', target: 100 };
  const engine = { get: () => ({ rounds: [], roadmap: { thresholds: [metric] } }), resume() {}, stop() {} };
  const offices = new ResearchOffices({
    ...deps,
    agents: () => [{ id: 'codex' }, { id: 'claude' }],
    single: () => lonely++,
    floors,
    research: () => engine,
    runAI: async (p, prompt) => {
      calls.push([p, prompt.includes('PANEL_CRITIC_JSON') ? 'critic' : prompt.includes('PANEL_REPLY_JSON') ? 'reply' : 'draft']);
      if (prompt.includes('PANEL_CRITIC_JSON'))
        return '{"items":[{"point":"顺序","stance":"agree","reason":"两项可对比","topic":"detail"}]}';
      if (prompt.includes('PANEL_REPLY_JSON')) return '{"replies":[{"n":1,"reply":"adopt","replyReason":"采用顺序"}]}';
      if (p === 'codex') return '好的，我先看一下两个房间的结果，再给你方案。';
      return JSON.stringify({ title: '先温度', stages: [{ room: 'a', fix: 'Actor', train: '温度', gate: '奖励 100', thresholds: [metric] }] });
    },
  });
  await offices.propose(folder, lab, ['a', 'b'], '温度有影响');
  assert.deepEqual(calls.filter((c) => c[1] === 'draft').map((c) => c[0]), ['codex', 'claude']);
  const critics = calls.filter((c) => c[1] === 'critic').map((c) => c[0]);
  assert.deepEqual(critics, ['codex']);
  assert.equal(lonely, 0, 'two AIs are connected: never the "only one AI" warning');
  assert.equal(lab.joint.lead.provider, 'claude');
  assert.equal(lab.joint.lead.substitution, undefined);
  assert.equal(lab.joint.lead.answerRelay.from, 'codex');
});
test('a cross-floor ticket answered with {} or null goes to the next lead, who decides it without the person', async (t) => {
  for (const empty of ['{}', 'null', '{"status":"accept"}']) {
    const { folder, floors, lab } = building(t);
    const asked = [], reports = [];
    const offices = new ResearchOffices({
      ...deps,
      floors,
      research: () => ({ get: () => null }),
      runAI: async (p) => {
        asked.push(p);
        if (p === 'codex') return empty;
        return JSON.stringify({ status: 'accept', reason: '补一组对照', steps: ['跑 3 次 1000 步对照'], room: 'a', paid: false });
      },
    });
    const tickets = new FloorTickets({ floors, offices, research: () => ({ get: () => null }), changed() {},
      dispatch: async (_, tk) => { reports.push(tk.order.steps[0].text); return '对照已登记'; } });
    const out = await tickets.request(folder, 'w', { floor: lab.id, kind: 'experiment', text: '补对照', why: '实验章节', metric: 'm' + empty.length });
    assert.deepEqual(asked, ['codex', 'claude'], empty);
    assert.equal(out.needsUser, undefined, empty);
    assert.equal(out.status, 'done', empty);
    assert.deepEqual(reports, ['跑 3 次 1000 步对照']);
  }
});
test('an order Claude answers with a chat line and Codex cannot take for its limit goes on to Gemini, never back to Claude', async () => {
  const asked = [];
  const offices = new ResearchOffices({
    ...deps,
    runAI: async (p) => {
      asked.push(p);
      if (p === 'claude') return '好的，我先看一下项目结构。';
      if (p === 'codex') throw Object.assign(Error('Error: 429 rate limit reached'), { status: 429 });
      return '{"steps":[1]}';
    },
  });
  const out = await offices.draft('algorithm', '写执行单', '/tmp', 'r', '执行单', undefined, { check: (t) => JSON.parse(t) });
  assert.deepEqual(asked, ['claude', 'codex', 'antigravity']);
  assert.equal(out.job.provider, 'antigravity');
  assert.equal(out.relayedFrom, 'claude');
});
test('an experiment order without a real amount goes back to the lead; "600 步" goes to the runner', async (t) => {
  const { countedRun } = require('../src/floor-tickets');
  assert.equal(countedRun('不知道多少步，之后再说'), false);
  assert.equal(countedRun('按已批准协议跑 600 步'), true);
  // a million steps and a time budget are amounts too
  assert.equal(countedRun('训练 1M 步'), true);
  assert.equal(countedRun('每个方向跑 2 小时'), true);
  assert.equal(countedRun('跑几步看看'), false);
  const { folder, floors, lab } = building(t);
  const answers = ['不知道多少步，之后再说', '按已批准协议跑 600 步'], prompts = [], reports = [];
  const offices = {
    job: () => ({ provider: 'glm' }),
    draft: async (kind, prompt) => {
      prompts.push(prompt);
      return { job: { provider: 'codex' }, text: JSON.stringify({ status: 'accept', reason: '补对照', steps: [answers[prompts.length - 1]], room: 'a', paid: false }) };
    },
  };
  const tickets = new FloorTickets({ floors, offices, research: () => ({ get: () => null }), changed() {},
    dispatch: async (_, tk) => { reports.push(tk.order.steps[0].text); return '已登记'; } });
  const out = await tickets.request(folder, 'w', { floor: lab.id, kind: 'experiment', text: '补对照', why: '实验章节', metric: 'm' });
  assert.equal(prompts.length, 2);
  assert.match(prompts[1], /请补全/);
  assert.deepEqual(reports, ['按已批准协议跑 600 步']);
  assert.equal(out.status, 'done');
});

test('an experiment order cannot spend time from a previous run or a zero allowance', () => {
  const { countedRun } = require('../src/floor-tickets');
  for (const description of ['先读取第1轮结果，再训练，训练多少步尚未决定','跑 0 步','不要执行 600 步试验，具体预算未定','训练 -2 小时'])
    assert.equal(countedRun(description), false, description);
  for (const description of ['按 2 小时上限训练','跑 1M 步','按对照条件训练 6,000 步'])
    assert.equal(countedRun(description), true, description);
});

test('综合室: the critic objection comes first, conditions and units reach the lead, the package fits', async (t) => {
  const { folder, lab, floors } = building(t);
  const prompts = [];
  const states = {
    a: { roadmap: { goal: '让 tita 在 1 米/秒下刹车距离不超过 0.5 米。', thresholds: [{ key: 'brake', op: '<=', target: 0.5 }] },
      rounds: [{ n: 1, step: 'decided', title: '调温度', data: { metrics: { brake: 0.6 } }, passed: false, change: { keys: [{ key: 'entropy_coef', old: 0.01, value: 0.2 }] } }] },
    b: { roadmap: { goal: 'Actor', thresholds: [] }, rounds: [] },
  };
  const offices = new ResearchOffices({
    ...deps,
    floors,
    runAI: async (p, prompt) => {
      prompts.push(prompt);
      if (prompt.includes('CRITIQUE_JSON')) return '<<<CRITIQUE_JSON {"agree":false,"issues":["联合实验一次都没做，请撤回这条推荐"]} CRITIQUE_JSON>>>';
      return '<<<SYNTHESIS_JSON {"summary":"联合配置已实测成功","combination":"温度 0.2 配 Actor 两层","interactions":[],"conflicts":[],"untested":[]} SYNTHESIS_JSON>>>';
    },
  });
  const { synthesisInput, synthesisText, fitPackage } = require('../src/research-offices');
  const long = 'x'.repeat(5000);
  const deliveries = { a: { text: '温度房结论' + long, pkg: { best: { n: 1 } } }, b: { text: 'Actor 房结论', pkg: {} } };
  const input = synthesisInput(lab, deliveries, (id) => states[id]);
  assert.ok(input.includes('"value":0.2') && input.includes('1 米/秒下刹车距离不超过 0.5 米'));
  const s = await offices.synthesize(folder, lab, input, () => 'claude');
  assert.ok(prompts[0].includes('"value":0.2'));
  assert.ok(prompts[1].includes('"value":0.2'), 'the critic reads the same conditions');
  assert.deepEqual(s.review, { by: 'claude', agree: false, issues: ['联合实验一次都没做，请撤回这条推荐'] });
  const text = synthesisText(s, ['【温度】' + deliveries.a.text, '【Actor】' + deliveries.b.text]);
  assert.ok(text.length <= 4000);
  for (const n of [240, 600]) assert.ok(text.slice(0, n).includes('联合实验一次都没做'), 'the objection is within the first ' + n);
  assert.ok(text.indexOf('联合实验一次都没做') < text.indexOf('联合配置已实测成功'));
  assert.ok(text.includes('【Actor】Actor 房结论'));
  // a critique with no clear answer stays unknown
  offices.runAI = async (p, prompt) => prompt.includes('CRITIQUE_JSON') ? '<<<CRITIQUE_JSON {} CRITIQUE_JSON>>>' : '<<<SYNTHESIS_JSON {"summary":"S","combination":"C"} SYNTHESIS_JSON>>>';
  assert.equal((await offices.synthesize(folder, lab, input, () => 'claude')).review.agree, null);
  // a stop before the critique: no critique call is made
  const ctl = new AbortController(); let critiques = 0;
  offices.runAI = async (p, prompt) => { if (prompt.includes('CRITIQUE_JSON')) critiques++; ctl.abort(); return '<<<SYNTHESIS_JSON {"summary":"S","combination":"C"} SYNTHESIS_JSON>>>'; };
  await assert.rejects(offices.synthesize(folder, lab, input, () => 'claude', ctl.signal));
  assert.equal(critiques, 0);
  // eight long directions still fit the floor package
  const dead = Array.from({ length: 26 }, (_, n) => ({ n, title: '第 ' + n + ' 轮试了一个方向', why: 'y'.repeat(300) }));
  const pkg = fitPackage({ template: 'research', directions: Array.from({ length: 8 }, (_, i) => ({ request: 'r' + i, best: { conclusion: 'z'.repeat(1000) }, deadEnds: dead })), synthesis: s }, 59000);
  assert.ok(JSON.stringify(pkg).length <= 59000);
  assert.ok(pkg.directions.every((d) => d.moreDeadEnds > 0 && d.request));
  // without a synthesis every direction still gets its share
  const plain = synthesisText(null, ['【A】' + long, '【B】' + long, '【C】' + long]);
  assert.ok(plain.length <= 4000 && plain.includes('【C】'));
});

test('lessonText keeps Chinese physical units and still hides real paths', () => {
  const { lessonText } = require('../src/redaction');
  for (const said of ['让 tita 在 1 米/秒下刹车距离不超过 0.5 米。', '角速度 1.2 弧度/秒，速度 2 km/h'])
    assert.equal(lessonText(said), said);
  assert.equal(lessonText('日志在 /home/kiss/tita'), '日志在 [本地路径]');
  assert.equal(lessonText('见~/proj/a'), '见[本地路径]');
});

test('综合输入: numbers and acceptance are apart; takeover, incomplete protocol and expert returns are not counted as met', () => {
  const { synthesisInput } = require('../src/research-offices');
  const lab = { requests: ['a'], roomMeta: { a: { direction: '温度' } } };
  const thresholds = [{ key: 'brake', op: '<=', target: 0.5 }];
  const state = { roadmap: { goal: 'g', thresholds }, rounds: [
    { n: 0, imported: true, sources: ['runs/old.csv'], step: 'decided', title: 'old（接手前）', data: { metrics: { brake: 0.4 } }, passed: false, change: { summary: '接手前' } },
    { n: 1, step: 'decided', run: { ok: true }, title: '调温度', data: { metrics: { brake: 0.6 } }, passed: false, change: { summary: '把 entropy_coef 改成 0.2', own: [{ key: 'entropy_coef', old: 0.01, value: 0.2 }] } },
    { n: 2, step: 'decided', run: { ok: true }, title: '少一个指标', data: { metrics: { other: 1 } }, change: { summary: '改了奖励' } },
    { n: 3, step: 'decided', run: { ok: true }, title: '专家退回', data: { metrics: { brake: 0.3 } }, expertProblems: ['要求补测 D 模式'], change: { summary: 'x', own: [{ key: 'lr', old: 1, value: 2 }] } },
    { n: 4, step: 'decided', run: { ok: true }, title: '读不出', data: { metrics: { brake: 0.45 } }, change: { summary: '改了 actor.lr', own: [{ key: 'batch', old: 64, value: 128 }], unreadable: ['train.py'] } },
  ] };
  const v = JSON.parse(synthesisInput(lab, { a: { text: 't', pkg: {} } }, () => state)).offices[0];
  const row = (n) => v.rounds.find((r) => r.n === n);
  assert.equal(row(0).source, 'takeover');
  assert.deepEqual([row(0).numbers, row(0).accepted], ['met', 'met']);
  assert.deepEqual([row(1).numbers, row(1).accepted], ['missed', 'missed']);
  assert.deepEqual(row(1).changes, [{ key: 'entropy_coef', old: 0.01, value: 0.2 }]);
  assert.equal(row(2).accepted, 'unclear');
  assert.equal(row(2).valuesUnverified, true);
  assert.deepEqual([row(3).numbers, row(3).accepted, row(3).expert], ['met', 'returned', ['要求补测 D 模式']]);
  assert.equal(row(4).valuesUnverified, true);
  assert.deepEqual([v.acceptedMet, v.numbersMet, v.notAccepted], [2, 3, 2]);
  // with a confirmed protocol, a run without a complete measurement is not accepted, whatever its number
  const withProtocol = { ...state, protocol: { id: 'p1', type: 'groups', groups: [{ id: 'g' }] } };
  const p = JSON.parse(synthesisInput(lab, { a: { text: 't', pkg: {} } }, () => withProtocol)).offices[0];
  assert.equal(p.protocol, 'p1');
  assert.deepEqual([p.rounds.find((r) => r.n === 0).numbers, p.rounds.find((r) => r.n === 0).accepted], ['met', 'incomplete']);
  assert.equal(p.acceptedMet, 0);
});

test('configChanges keeps the config hierarchy, drops a private subtree, and names a file it could not read', async () => {
  const files = {
    'a.yaml': ['actor:\n  lr: 0.001\n  batch: 64\ncritic:\n  lr: 0.001\nprivate_notes:\n  tag: alpha\napi_key: aaa\ntemperature: 0.01\n',
      'actor:\n  lr: 0.0005\n  batch: 128\ncritic:\n  lr: 0.001\nprivate_notes:\n  tag: beta\napi_key: bbb\ntemperature: 0.2\n'],
    'b.json': ['{"model":{"actor":{"lr":0.1}},"notes":{"who":"me"}}', '{"model":{"actor":{"lr":0.2}},"notes":{"who":"you"}}'],
    'c.yaml': ['private_notes:\n  tag: a\n', 'private_notes:\n  tag: b\n'],
    'train.py': ['net = Net(lr=0.1)\n', 'net = Net(lr=0.2)\n'],
  };
  const ws = { changesBetween: async () => ({ files: Object.keys(files).map((path) => ({ path, status: 'M' })) }),
    blob: async (rev, file) => Buffer.from(files[file][rev === 'old' ? 0 : 1]) };
  const { changes, unreadable } = await rooms.configChanges(ws, 'old', 'new');
  assert.deepEqual(bare(changes), [
    { key: 'actor.lr', file: 'a.yaml', old: 0.001, value: 0.0005 }, { key: 'actor.batch', file: 'a.yaml', old: 64, value: 128 }, { key: 'temperature', file: 'a.yaml', old: 0.01, value: 0.2 },
    { key: 'model.actor.lr', file: 'b.json', old: 0.1, value: 0.2 }, { key: 'net', file: 'train.py', old: null, value: null, unverified: true },
  ]);
  assert.ok(!JSON.stringify(changes).includes('beta') && !JSON.stringify(changes).includes('bbb') && !JSON.stringify(changes).includes('you'));
  assert.deepEqual(unreadable, [], 'a private-only change is not flagged; a changed computed value is marked on its key');
  // each version of a JSON file is parsed once, however many keys it has
  const big = Object.fromEntries(Array.from({ length: 240 }, (_, i) => ['k' + i, i]));
  let parses = 0;
  const parse = JSON.parse;
  JSON.parse = (...a) => { parses++; return parse(...a); };
  try {
    const one = { changesBetween: async () => ({ files: [{ path: 'big.json', status: 'M' }] }),
      blob: async (rev) => Buffer.from(JSON.stringify(rev === 'old' ? big : { ...big, k3: 99 })) };
    assert.deepEqual(bare((await rooms.configChanges(one, 'old', 'new')).changes), [{ key: 'k3', file: 'big.json', old: 3, value: 99 }]);
    await rooms.differences(one, 'old', 'new', Object.keys(big));
  } finally { JSON.parse = parse; }
  assert.ok(parses <= 4, 'parsed ' + parses + ' times');
});

test('fitPackage keeps a floor of twelve one-round directions with many metrics within the floor limit', () => {
  const { fitPackage } = require('../src/research-offices');
  const metrics = Object.fromEntries(Array.from({ length: 60 }, (_, i) => ['tita_braking_metric_with_a_long_descriptive_name_' + i, 0.123456789 + i]));
  const pkg = { template: 'research', synthesis: { summary: 's'.repeat(600), combination: 'c'.repeat(400), interactions: [], conflicts: [], untested: [] },
    directions: Array.from({ length: 12 }, (_, i) => ({ request: 'r' + i, goal: 'g'.repeat(300), best: { n: 0, title: 't', metrics, conclusion: 'z'.repeat(800), curves: [] }, deadEnds: [], rounds: 1 })) };
  const out = fitPackage(pkg, 59000);
  assert.ok(JSON.stringify(out).length <= 59000);
  assert.ok(out.directions.every((d) => d.request));
});

test('lessonText hides Chinese absolute paths, keeps unit and list slashes, and a lesson with such a path cannot be shared', async () => {
  const { lessonText } = require('../src/redaction');
  assert.equal(lessonText('数据在 /实验记录/曲线.csv'), '数据在 [本地路径]');
  assert.equal(lessonText('见/实验记录/曲线.csv'), '见[本地路径]');
  assert.equal(lessonText('看速度/角速度/加速度三个指标'), '看速度/角速度/加速度三个指标');
  assert.equal(lessonText('请参见 /实验记录/曲线.csv 本轮刹车距离为 0.45 米。'), '请参见 [本地路径] 本轮刹车距离为 0.45 米。');
  assert.equal(lessonText('见 /Users/me/My Project/run.py 好'), '见 [本地路径] 好');
  const { uploadLesson } = require('../src/share');
  await assert.rejects(uploadLesson('曲线在 /实验记录/曲线.csv', { submit: () => { throw Error('must not upload'); } }), /私人信息/);
});

test('综合输入: with the D/S protocol, 19 of 20 cases passing is missed, 20 of 20 met, a partial list incomplete', () => {
  const { synthesisInput } = require('../src/research-offices');
  const protocol = { id: 'tita-ds', type: 'cases', checkpoints: ['ck'] };
  const rows = (passed, total = 20) => Array.from({ length: total }, (_, i) => ({ checkpoint: 'ck', initial: Math.floor(i / 2) + 1,
    mode: i % 2 ? 'S' : 'D', chosen: 'a', status: i < passed ? 'passed' : 'below' }));
  const coverage = (passed, total = 20) => ({ protocol: 'tita-ds', planned: 20, rows: rows(passed, total),
    counts: { passed, below: total - passed, unrun: 20 - total, missing: 0, error: 0 } });
  const round = (n, cov) => ({ n, step: 'decided', run: { ok: true }, title: 'r' + n, data: { metrics: { brake: 0.4 } }, coverage: cov, change: { summary: 's' } });
  const state = { protocol, roadmap: { goal: 'g', thresholds: [{ key: 'brake', op: '<=', target: 0.5 }] },
    rounds: [round(1, coverage(19)), round(2, coverage(20)), round(3, coverage(15, 15))] };
  const v = JSON.parse(synthesisInput({ requests: ['a'], roomMeta: {} }, { a: { text: 't', pkg: {} } }, () => state)).offices[0];
  assert.deepEqual(v.rounds.map((r) => [r.numbers, r.accepted]), [['met', 'missed'], ['met', 'met'], ['met', 'incomplete']]);
  assert.deepEqual(v.rounds.map((r) => r.metrics.brake), [0.4, 0.4, 0.4]);
  assert.equal(v.rounds[0].cases, '19/20');
  assert.deepEqual([v.acceptedMet, v.acceptedMissed, v.notAccepted], [1, 1, 1]);
});

test('ownDifferences: a Chinese private section stays out, nested shared keys keep their full path, computed values are marked', async () => {
  const files = {
    'a.yaml': ['training:\n  lr: 0.01\n备注:\n  label: 甲\nactor:\n  learning_rate: 0.01\nbatch_size: 64\n',
      'training:\n  lr: 0.02\n备注:\n  label: 乙\nactor:\n  learning_rate: 0.02\nbatch_size: 128\n'],
    't.py': ['lr = 0.01\n', 'lr = schedule(0.01)\n'],
  };
  const ws = { changesBetween: async () => ({ files: Object.keys(files).map((path) => ({ path, status: 'M' })) }),
    blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
  const out = await rooms.ownDifferences(ws, 'old', 'new', ['actor.learning_rate']);
  assert.deepEqual(bare(out.keys), [{ key: 'actor.learning_rate', path: 'actor.learning_rate', file: 'a.yaml', old: 0.01, value: 0.02 }]);
  assert.deepEqual(bare(out.own), [{ key: 'training.lr', file: 'a.yaml', old: 0.01, value: 0.02 }, { key: 'batch_size', file: 'a.yaml', old: 64, value: 128 },
    { key: 'lr', file: 't.py', old: 0.01, value: null, unverified: true }]);
  assert.ok(!/label|甲|乙|备注/.test(JSON.stringify(out)));
  const { synthesisInput } = require('../src/research-offices');
  const state = { roadmap: { goal: 'g', thresholds: [] }, rounds: [{ n: 1, step: 'decided', run: { ok: true }, title: 't', data: { metrics: { x: 1 } }, change: { summary: 's', keys: out.keys, own: out.own } }] };
  const row = JSON.parse(synthesisInput({ requests: ['a'], roomMeta: {} }, { a: { text: 't', pkg: {} } }, () => state)).offices[0].rounds[0];
  assert.equal(row.valuesUnverified, true);
  assert.ok(row.changes.some((c) => c.key === 'actor.learning_rate' && c.shared) && row.changes.some((c) => c.key === 'batch_size'));
});

test('lessonText hides a quoted path with spaces up to its quote and keeps what follows', () => {
  const { lessonText } = require('../src/redaction');
  assert.equal(lessonText('见 "/Users/Example/Research Data/Brake Trial 1.csv" 刹车 0.45 米'), '见 "[本地路径]" 刹车 0.45 米');
  assert.equal(lessonText('说"速度/角速度"'), '说"速度/角速度"');
});

test('a joint plan is proposed only when two offices move the same full setting in opposite directions', () => {
  const run = (paths) => {
    const f = { id: 'f', requests: ['a', 'b'], roomMeta: { a: { direction: 'A', shared: ['learning_rate'], affects: [] }, b: { direction: 'B', shared: ['learning_rate'], affects: [] } } };
    const st = (id) => ({ request: id, roadmap: { thresholds: [{ key: 'x', op: '>=', target: 1 }] } });
    const round = (n, path, old, value) => ({ n, step: 'decided', run: { ok: true }, endedAt: n, data: { metrics: { x: 0.5 } },
      change: { keys: [{ key: 'learning_rate', path, old, value }] } });
    let out;
    for (const n of [1, 2]) {
      out = rooms.record(f, st('a'), round(n, paths[0], 0.01 * n, 0.01 * n + 0.01)) || out;
      out = rooms.record(f, st('b'), round(n, paths[1], 0.01 * n + 0.01, 0.01 * n)) || out;
    }
    return out;
  };
  assert.equal(run(['actor.learning_rate', 'critic.learning_rate']), undefined);
  assert.deepEqual(run(['actor.learning_rate', 'actor.learning_rate'])?.rooms?.sort(), ['a', 'b']);
});

test('configChanges: a commented 备注 section stays private, a shared name cannot bring it back, a changed schedule is marked', async () => {
  const files = {
    'a.yaml': ['training:\n  lr: 0.01\n备注:  # 私有\n  label: 甲\nbatch_size: 64\nlr2: schedule(0.01)\nlr3: schedule(0.5)\n',
      'training:\n  lr: 0.02\n备注:  # 私有\n  label: 乙\nbatch_size: 128\nlr2: schedule(0.02)\nlr3: schedule(0.5)\n'],
  };
  const ws = { changesBetween: async () => ({ files: [{ path: 'a.yaml', status: 'M' }] }), blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
  const out = await rooms.ownDifferences(ws, 'old', 'new', ['label']);
  assert.deepEqual(bare(out.keys), []);
  assert.deepEqual(bare(out.own), [{ key: 'training.lr', file: 'a.yaml', old: 0.01, value: 0.02 }, { key: 'batch_size', file: 'a.yaml', old: 64, value: 128 },
    { key: 'lr2', file: 'a.yaml', old: null, value: null, unverified: true }]);
  assert.ok(!/甲|乙|label|备注|schedule/.test(JSON.stringify(out)));
});

test('a measured protocol failure counts as missed even when the summary number is missing; all passing stays unclear', () => {
  const { synthesisInput } = require('../src/research-offices');
  const protocol = { id: 'tita-ds', type: 'cases', checkpoints: ['ck'] };
  const cov = (passed) => ({ protocol: 'tita-ds', planned: 20, counts: { passed, below: 20 - passed, unrun: 0, missing: 0, error: 0 },
    rows: Array.from({ length: 20 }, (_, i) => ({ checkpoint: 'ck', initial: Math.floor(i / 2) + 1, mode: i % 2 ? 'S' : 'D', chosen: 'a', status: i < passed ? 'passed' : 'below' })) });
  const state = { protocol, roadmap: { goal: 'g', thresholds: [{ key: 'brake', op: '<=', target: 0.5 }] },
    rounds: [1, 2].map((n) => ({ n, step: 'decided', run: { ok: true }, title: 'r', data: { metrics: { seconds: 30 } }, coverage: cov(n === 1 ? 19 : 20), change: { summary: 's' } })) };
  const v = JSON.parse(synthesisInput({ requests: ['a'], roomMeta: {} }, { a: { text: 't', pkg: {} } }, () => state)).offices[0];
  assert.deepEqual(v.rounds.map((r) => [r.numbers, r.accepted]), [['unclear', 'missed'], ['unclear', 'unclear']]);
  assert.equal(v.acceptedMissed, 1);
});

test('第六轮: TOML private section with a comment, Python classes, a declared shared key past the cap', async () => {
  const files = {
    'a.toml': ['[training]\nlr = 0.01\n[private_notes] # 实验员随记\nlabel = "甲"\n', '[training]\nlr = 0.02\n[private_notes] # 实验员随记\nlabel = "乙"\n'],
    'b.py': ['class ActorConfig:\n    learning_rate = 0.01\nclass CriticConfig:\n    learning_rate = 0.01\nbatch_size = 64\n',
      'class ActorConfig:\n    learning_rate = 0.02\nclass CriticConfig:\n    learning_rate = 0.01\nbatch_size = 128\n'],
    'c.yaml': [Array.from({ length: 40 }, (_, i) => 'joint' + i + ': 1').join('\n') + '\nentropy_coef: 0.01\n',
      Array.from({ length: 40 }, (_, i) => 'joint' + i + ': 2').join('\n') + '\nentropy_coef: 0.02\n'],
  };
  const ws = { changesBetween: async () => ({ files: Object.keys(files).map((path) => ({ path, status: 'M' })) }), blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
  const out = await rooms.ownDifferences(ws, 'old', 'new', ['entropy_coef']);
  assert.deepEqual(bare(out.keys), [{ key: 'entropy_coef', path: 'entropy_coef', file: 'c.yaml', old: 0.01, value: 0.02 }]);
  assert.deepEqual(bare(out.own.slice(0, 3)), [{ key: 'training.lr', file: 'a.toml', old: 0.01, value: 0.02 }, { key: 'ActorConfig.learning_rate', file: 'b.py', old: 0.01, value: 0.02 }, { key: 'batch_size', file: 'b.py', old: 64, value: 128 }]);
  assert.ok(out.more > 0);
  assert.ok(!/甲|乙|label|private/.test(JSON.stringify(out)));
});

test('第六轮: a run that returned only trials is a complete protocol; a summary number missing is said apart', () => {
  const { synthesisInput } = require('../src/research-offices');
  const protocol = { id: 'tita-ds', type: 'cases', checkpoints: ['ck'] };
  const cov = (passed) => ({ protocol: 'tita-ds', planned: 20, counts: { passed, below: 20 - passed, unrun: 0, missing: 0, error: 0 },
    rows: Array.from({ length: 20 }, (_, i) => ({ checkpoint: 'ck', initial: Math.floor(i / 2) + 1, mode: i % 2 ? 'S' : 'D', chosen: 'a', status: i < passed ? 'passed' : 'below' })) });
  const state = { protocol, roadmap: { goal: 'g', thresholds: [{ key: 'brake', op: '<=', target: 0.5 }] },
    rounds: [19, 20].map((p, i) => ({ n: i + 1, step: 'decided', run: { ok: true }, title: 'r', data: { metrics: {} }, coverage: cov(p), change: { summary: 's' } })) };
  const v = JSON.parse(synthesisInput({ requests: ['a'], roomMeta: {} }, { a: { text: 't', pkg: {} } }, () => state)).offices[0];
  assert.deepEqual(v.rounds.map((r) => [r.protocol, r.accepted, r.summaryMissing]), [['complete', 'missed', true], ['complete', 'unclear', true]]);
  assert.equal(v.acceptedMissed, 1);
});

test('第六轮: joint plans compare every common full setting across the four changes', () => {
  const run = (aPaths, bPaths) => {
    const f = { id: 'f', requests: ['a', 'b'], roomMeta: { a: { direction: 'A', shared: ['learning_rate'], affects: [] }, b: { direction: 'B', shared: ['learning_rate'], affects: [] } } };
    const st = (id) => ({ request: id, roadmap: { thresholds: [{ key: 'x', op: '>=', target: 1 }] } });
    const round = (n, list) => ({ n, step: 'decided', run: { ok: true }, endedAt: n, data: { metrics: { x: 0.5 } },
      change: { keys: list.map(([path, dir]) => ({ key: 'learning_rate', path, old: 0.01, value: 0.01 + dir * 0.01 })) } });
    let out;
    for (const n of [0, 1]) {
      out = rooms.record(f, st('a'), round(n + 1, aPaths[n])) || out;
      out = rooms.record(f, st('b'), round(n + 1, bPaths[n])) || out;
    }
    return out;
  };
  // A raises actor and critic both rounds, B lowers critic both rounds: critic conflicts twice
  assert.ok(run([[['actor.lr', 1], ['critic.lr', 1]], [['actor.lr', 1], ['critic.lr', 1]]], [[['critic.lr', -1]], [['critic.lr', -1]]]));
  // actor conflicts in round one, critic in round two: no setting conflicts twice
  assert.equal(run([[['actor.lr', 1]], [['critic.lr', 1]]], [[['actor.lr', -1]], [['critic.lr', -1]]]), undefined);
});

test('第七轮: a YAML list item keeps its own fields; a private field first in the item still keeps its children out', async () => {
  const item = (first, lr, note) => first === 'notes'
    ? 'experiments:\n  - private_notes:\n      label: ' + note + '\n    name: run1\n    learning_rate: ' + lr + '\n'
    : 'experiments:\n  - name: run1\n    private_notes:\n      label: ' + note + '\n    learning_rate: ' + lr + '\n';
  for (const first of ['notes', 'name']) {
    const files = { 'e.yaml': [item(first, 0.01, 'Sample Alpha'), item(first, 0.02, 'Sample Beta')] };
    const ws = { changesBetween: async () => ({ files: [{ path: 'e.yaml', status: 'M' }] }), blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
    const out = await rooms.configChanges(ws, 'old', 'new');
    assert.deepEqual(bare(out.changes), [{ key: 'experiments.0.learning_rate', file: 'e.yaml', old: 0.01, value: 0.02 }], first);
    assert.ok(!/Sample|label/.test(JSON.stringify(out)), first);
  }
  // two items are two settings, compact lists (no indent before the dash) too; a scalar item does not adopt the next lines
  const two = (a, b) => 'runs:\n- lr: ' + a + '\n  tag: x\n- lr: ' + b + '\nseeds:\n  - 1\n  - 2\nbatch: 64\n';
  const files = { 'r.yaml': [two(0.1, 0.2), two(0.1, 0.3)] };
  const ws = { changesBetween: async () => ({ files: [{ path: 'r.yaml', status: 'M' }] }), blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
  assert.deepEqual(bare((await rooms.configChanges(ws, 'old', 'new')).changes), [{ key: 'runs.1.lr', file: 'r.yaml', old: 0.2, value: 0.3 }]);
});

test('第七轮: a local value in a Python function is nobody\'s setting, and ends the class above it', async () => {
  const src = (v) => 'class ActorCfg:\n    learning_rate = 0.01\n\ndef critic_probe_rate():\n    learning_rate = ' + v + '\n    return learning_rate\nbatch: int = 64\n';
  const files = { 'cfg.py': [src(0.02), src(0.03)], 'b.py': ['class A:\n    lr: float = 0.1\n    def f(self):\n        lr = 1\n    gamma = 0.9\n', 'class A:\n    lr: float = 0.2\n    def f(self):\n        lr = 2\n    gamma = 0.9\n'] };
  const ws = { changesBetween: async () => ({ files: Object.keys(files).map((path) => ({ path, status: 'M' })) }), blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
  const out = await rooms.configChanges(ws, 'old', 'new');
  assert.deepEqual(bare(out.changes), [{ key: 'A.lr', file: 'b.py', old: 0.1, value: 0.2 }]);
  assert.ok(!out.unreadable.includes('b.py'));
});

test('第七轮: the same setting name in two files is two settings; a joint plan needs the same file', () => {
  const run = (files) => {
    const f = { id: 'f', requests: ['a', 'b'], roomMeta: { a: { direction: 'A', shared: ['learning_rate'], affects: [] }, b: { direction: 'B', shared: ['learning_rate'], affects: [] } } };
    const st = (id) => ({ request: id, roadmap: { thresholds: [{ key: 'x', op: '>=', target: 1 }] } });
    const round = (n, file, dir) => ({ n, step: 'decided', run: { ok: true }, endedAt: n, data: { metrics: { x: 0.5 } },
      change: { keys: [{ key: 'learning_rate', path: 'optimizer.learning_rate', file, old: 0.01, value: 0.01 + dir * 0.01 }] } });
    let out;
    for (const n of [1, 2]) {
      out = rooms.record(f, st('a'), round(n, files[0], 1)) || out;
      out = rooms.record(f, st('b'), round(n, files[1], -1)) || out;
    }
    return out;
  };
  assert.equal(run(['actor.json', 'critic.json']), undefined);
  assert.ok(run(['train.json', 'train.json']));
});

test('第七轮: every declared shared setting reaches the synthesis; own ones cut for room are counted', () => {
  const { synthesisInput } = require('../src/research-offices');
  const keys = Array.from({ length: 13 }, (_, i) => ({ key: i === 12 ? 'entropy_coef' : 's' + i, path: i === 12 ? 'entropy_coef' : 's' + i, old: 1, value: 2 }));
  const own = [{ key: 'o1', old: 1, value: 2 }, { key: 'o2', old: 1, value: 2 }];
  const state = { roadmap: { goal: 'g', thresholds: [] }, rounds: [{ n: 1, step: 'decided', run: { ok: true }, title: 't', data: { metrics: { x: 1 } }, change: { summary: 's', keys, own, more: 1 } }] };
  const row = JSON.parse(synthesisInput({ requests: ['a'], roomMeta: {} }, { a: { text: 't', pkg: {} } }, () => state)).offices[0].rounds[0];
  assert.equal(row.changes.length, 13);
  assert.ok(row.changes.some((c) => c.key === 'entropy_coef' && c.shared));
  assert.equal(row.moreChanges, 3);
});

test('第七轮: two 补单 asking the same metric each get their own delivery when the office asks by number', async () => {
  const floorMail = require('../src/floor-mail');
  const answer = (v) => '刹车距离实验记录。'.repeat(360) + '最终速度 ' + v + ' 米/秒。';
  const research = { id: 'res', name: '研究层', level: 2, mail: [] };
  const lower = { id: 'low', name: '方向层', level: 1, state: 'done', requests: ['ra', 'rb'], mail: [],
    followups: [{ id: 're-aaa', request: 'ra', originPivot: { request: 'x', id: 'p1' } }, { id: 're-bbb', request: 'rb', originPivot: { request: 'y', id: 'p2' } }],
    deliveries: { ra: { text: answer(0.87) }, rb: { text: answer(0.63) } } };
  const floors = { data: { projects: { P: { floors: [lower, research] } } }, list: () => [lower, research], floor: (_, id) => (id === 'low' ? lower : research),
    floorOf: () => research, room: () => [{ floor: 'low', text: '最终速度 0.87 米/秒。最终速度 0.63 米/秒。' }], save() {} };
  const ask = (text) => floorMail.deliver({ floors, folder: 'P', request: 'x', messages: [{ kind: 'question', floor: 'low', text }], reopen: async () => ({}), brief: () => '' });
  await ask('补单 re-bbb 的最终速度是多少？');
  await ask('研究记录 ra 的最终速度是多少？');
  const [b, a] = research.mail.slice(-2).map((m) => m.text);
  assert.ok(b.includes('0.63') && !b.includes('0.87'), b.slice(-80));
  assert.ok(a.includes('0.87') && !a.includes('0.63'), a.slice(-80));
  assert.ok(a.length > 3000);
});

function bare(xs) { return xs.map(({ fileId, ...x }) => x); }

test('第八轮: a YAML block of private text stays out even when it looks like a TOML section; TOML and Python multi-line strings too', async () => {
  const yaml = (v) => 'training:\n  lr: ' + v + '\nprivate_notes: |\n  [training]\n  label: Sample Beta ' + v + '\n  lr: 9\nbatch: 64\n';
  const toml = (v) => '[training]\nlr = ' + v + '\nprivate_notes = """\n[training]\nlabel = "Sample ' + v + '"\n"""\nbatch = 64\n';
  const py = (v) => 'LR = ' + v + '\nNOTES = """\nlabel = "Sample ' + v + '"\n"""\nBATCH = 64\n';
  const files = { 'a.yaml': [yaml(0.1), yaml(0.2)], 'b.toml': [toml(0.1), toml(0.2)], 'c.py': [py(0.1), py(0.2)] };
  const ws = { changesBetween: async () => ({ files: Object.keys(files).map((path) => ({ path, status: 'M' })) }), blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
  const out = await rooms.configChanges(ws, 'old', 'new');
  assert.deepEqual(out.changes.map((c) => [c.key, c.old, c.value]), [['training.lr', 0.1, 0.2], ['training.lr', 0.1, 0.2], ['LR', 0.1, 0.2]]);
  assert.ok(!/Sample|label/.test(JSON.stringify(out)));
});

test('第八轮: two configs with the same name in different folders are two files; a value set in __post_init__ is kept, to check', async () => {
  const cfg = (d, n) => 'from dataclasses import dataclass\n@dataclass\nclass EnvCfg:\n    decimation: int = 2\n    num_envs: int = ' + n + '\n    def __post_init__(self):\n        self.decimation = ' + d + '\n        tmp = 7\n';
  const files = { 'env.py': [cfg(2, 1024), cfg(4, 2048)], 'configs/actor/optimizer.json': ['{"lr":0.1}', '{"lr":0.2}'], 'configs/critic/optimizer.json': ['{"lr":0.1}', '{"lr":0.2}'] };
  const ws = { changesBetween: async () => ({ files: Object.keys(files).map((path) => ({ path, status: 'M' })) }), blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
  const out = await rooms.ownDifferences(ws, 'old', 'new', ['decimation']);
  assert.deepEqual(out.keys.map((c) => [c.path, c.unverified]), [['EnvCfg.decimation', true]]);
  assert.ok(out.own.some((c) => c.key === 'EnvCfg.num_envs' && c.value === 2048));
  assert.ok(!out.own.some((c) => /tmp/.test(c.key)));
  const lr = out.own.filter((c) => c.key === 'lr');
  assert.equal(lr.length, 2);
  assert.notEqual(lr[0].fileId, lr[1].fileId);
  assert.ok(lr.every((c) => c.file === 'optimizer.json'));
});

test('第八轮: a named 补单 not back yet says so; several named answer each in the order asked', async () => {
  const floorMail = require('../src/floor-mail');
  const research = { id: 'res', name: '研究层', level: 2, mail: [] };
  const lower = { id: 'low', name: '方向层', level: 1, state: 'active', requests: ['req-a', 'req-b', 'req-c'], mail: [],
    followups: [{ id: 're-aaa', request: 'req-a' }, { id: 're-bbb', request: 'req-b' }, { id: 're-ccc', request: 'req-c' }],
    deliveries: { 'req-a': { text: '测得的初始速度是 0.87 米每秒。' }, 'req-c': { text: '重开后测得初始速度 0.72 米每秒。' } } };
  const floors = { data: { projects: { P: { floors: [lower, research] } } }, list: () => [lower, research], floor: (_, id) => (id === 'low' ? lower : research),
    floorOf: (_, req) => (lower.requests.includes(req) ? lower : research), room: () => [{ floor: 'low', text: '测得的初始速度是 0.87 米每秒。' }], save() {} };
  const ask = (text) => floorMail.deliver({ floors, folder: 'P', request: 'x', messages: [{ kind: 'question', floor: 'low', text }], reopen: async () => ({}), brief: () => '' });
  await ask('补单 re-bbb 测得的初始速度是多少？');
  assert.match(research.mail.at(-1).text, /re-bbb.*还没有交回/);
  assert.ok(!research.mail.some((m) => m.text.includes('0.87')));
  lower.deliveries['req-b'] = { text: '测得的初始速度是 0.63 米每秒。' };
  await ask('补单 re-bbb 测得的初始速度是多少？');
  assert.match(research.mail.at(-1).text, /re-bbb.*0\.63/);
  const before = research.mail.length;
  await ask('核对本次补单 re-ccc 的初始速度，上次补单 re-aaa 是旧条件，留作对照');
  const [first, second] = research.mail.slice(before).map((m) => m.text);
  assert.match(first, /re-ccc.*0\.72/);
  assert.match(second, /re-aaa.*0\.87/);
});

test('第九轮: a named 补单 waiting for approval, declined, or ordinary and delivered is answered by its own state', async () => {
  const floorMail = require('../src/floor-mail');
  const research = { id: 'res', name: '研究层', level: 2, mail: [] };
  const lower = { id: 'low', name: '调研层', level: 1, state: 'done', requests: ['s1'], mail: [],
    followups: [{ id: 're-old', request: 'req-old', delivered: '补充资料选择先做摩擦补偿。' }],
    pendingReopen: { id: 're-p1', note: '补测初始速度' }, reopenQueue: [{ id: 're-p2', note: '再补测一次' }], declinedTickets: [{ id: 're-no' }] };
  const floors = { data: { projects: { P: { floors: [lower, research] } } }, list: () => [lower, research], floor: (_, id) => (id === 'low' ? lower : research),
    floorOf: (_, req) => (lower.requests.includes(req) ? lower : research), room: () => [{ floor: 'low', text: '基线测得的初始速度是 0.87 米每秒。' }], save() {} };
  const ask = (text) => floorMail.deliver({ floors, folder: 'P', request: 'x', messages: [{ kind: 'question', floor: 'low', text }], reopen: async () => ({}), brief: () => '' });
  await ask('补单 re-old 的结论是什么？');
  assert.match(research.mail.at(-1).text, /re-old.*摩擦补偿/);
  await ask('补单 re-p1 测得的初始速度是多少？');
  assert.match(research.mail.at(-1).text, /re-p1.*等用户批准/);
  await ask('补单 re-p2 测得的初始速度是多少？');
  assert.match(research.mail.at(-1).text, /re-p2.*等用户批准/);
  await ask('补单 re-no 测得的初始速度是多少？');
  assert.match(research.mail.at(-1).text, /re-no.*没有被用户批准/);
  assert.ok(!research.mail.some((m) => m.text.includes('0.87')));
  // approved: the same sentence asked again gets the new state, not the old answer kept by the duplicate check
  lower.pendingReopen = lower.reopenQueue.shift();
  lower.followups.push({ id: 're-p1', request: 'req-p1' });
  lower.requests.push('req-p1');
  lower.state = 'active';
  await ask('补单 re-p1 测得的初始速度是多少？');
  assert.match(research.mail.at(-1).text, /re-p1.*已开工/);
});

test('第九轮: a nested attribute set in a method (self.sim.dt) is kept as its full path, to check', async () => {
  const cfg = (dt, n) => 'class EnvCfg:\n    num_envs = ' + n + '\n    def __post_init__(self):\n        self.sim.dt = ' + dt + '\n';
  const files = { 'env.py': [cfg(0.005, 1024), cfg(0.01, 2048)] };
  const ws = { changesBetween: async () => ({ files: [{ path: 'env.py', status: 'M' }] }), blob: async (rev, f) => Buffer.from(files[f][rev === 'old' ? 0 : 1]) };
  const out = await rooms.ownDifferences(ws, 'old', 'new', ['sim.dt']);
  assert.deepEqual(out.keys.map((c) => [c.key, c.path, c.unverified]), [['sim.dt', 'EnvCfg.sim.dt', true]]);
  const { synthesisInput } = require('../src/research-offices');
  const state = { roadmap: { goal: 'g', thresholds: [] }, rounds: [{ n: 1, step: 'decided', run: { ok: true }, title: 't', data: { metrics: { x: 1 } }, change: { summary: 's', keys: out.keys, own: out.own } }] };
  const row = JSON.parse(synthesisInput({ requests: ['a'], roomMeta: {} }, { a: { text: 't', pkg: {} } }, () => state)).offices[0].rounds[0];
  assert.ok(row.changes.every((c) => c.fileId && c.file === 'env.py'));
});

test('第十轮: a 补单 number with no record still ends at that number; an old one is read from what was published', async () => {
  const floorMail = require('../src/floor-mail');
  const research = { id: 'res', name: '研究层', level: 2, mail: [] };
  const lower = { id: 'low', name: '调研层', level: 1, state: 'done', requests: ['req-a'], mail: [], followups: [{ id: 're-a', request: 'req-a' }] };
  const floors = { data: { projects: { P: { floors: [lower, research] } } }, list: () => [lower, research], floor: (_, id) => (id === 'low' ? lower : research),
    floorOf: (_, req) => (lower.requests.includes(req) ? lower : research), room: () => [{ floor: 'low', text: '基线测得的初始速度是 0.87 米每秒。' }], save() {} };
  const ask = (text, delivered) => floorMail.deliver({ floors, folder: 'P', request: 'x', messages: [{ kind: 'question', floor: 'low', text }],
    reopen: async () => ({}), brief: () => '', delivered });
  await ask('补单 re-0123456789 测得的初始速度是多少？');
  assert.match(research.mail.at(-1).text, /查不到补单 re-0123456789/);
  await ask('补单 re-a 的结论？', async (folder, floor, req) => (floor === 'low' && req === 'req-a' ? '推荐先做摩擦补偿。' : null));
  assert.match(research.mail.at(-1).text, /re-a.*摩擦补偿/);
  await ask('补单 re-a 的结论是什么呢？');
  assert.match(research.mail.at(-1).text, /re-a.*查不到本单的交付记录/);
  assert.ok(!research.mail.some((m) => m.text.includes('0.87')));
});

test('第十轮: a document moved to another kind of floor still answers for the floor it was published on', () => {
  const fs = require('fs'), os = require('os'), path = require('path');
  const { Documents } = require('../src/documents');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'docs-'));
  try {
    const docs = new Documents({ dir, changed() {} });
    docs.save({ folder: 'P', request: 'r1', template: 'survey', status: 'done', handoff: '推荐「摩擦补偿」。' });
    assert.equal(docs.delivered('r1', 'survey'), '推荐「摩擦补偿」。');
    docs.create('P', 'r1', 'writing', '写报告');
    assert.equal(docs.get('r1').template, 'writing');
    assert.equal(docs.delivered('r1', 'survey'), '推荐「摩擦补偿」。');
    assert.equal(docs.delivered('r1', 'writing'), null);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});

test('第十二轮: an old development receipt is read again from the applied ledger', async () => {
  const floorMail = require('../src/floor-mail');
  const research = { id: 'res', name: '研究层', level: 2, mail: [] };
  const build = { id: 'dev', name: '开发层', template: 'build', level: 1, state: 'done', requests: ['req-d'], mail: [],
    followups: [{ id: 're-d', request: 'req-d', originPivot: { request: 'x', id: 'p' }, handoff: '步长 48 毫秒\n步长 24 毫秒' }] };
  const floors = { data: { projects: { P: { floors: [build, research] } } }, list: () => [build, research], floor: (_, id) => (id === 'dev' ? build : research),
    floorOf: (_, req) => (build.requests.includes(req) ? build : research), room: () => [], save() {} };
  await floorMail.deliver({ floors, folder: 'P', request: 'x', messages: [{ kind: 'question', floor: 'dev', text: '补单 re-d 的步长？' }],
    reopen: async () => ({}), brief: () => '', delivered: async (f, floor, req) => (floor === 'dev' && req === 'req-d' ? '步长 24 毫秒' : null) });
  const text = research.mail.at(-1).text;
  assert.ok(text.includes('24') && !text.includes('48'), text);
});

test('第十三轮: a development receipt that could not be checked says so; once checked, the same question gets the corrected answer', async () => {
  const floorMail = require('../src/floor-mail');
  const research = { id: 'res', name: '研究层', level: 2, mail: [] };
  const build = { id: 'dev', name: '开发层', template: 'build', level: 1, state: 'done', requests: ['req-d'], mail: [],
    followups: [{ id: 're-d', request: 'req-d', originPivot: { request: 'x', id: 'p' }, handoff: '步长 48 毫秒\n步长 24 毫秒' }] };
  const floors = { data: { projects: { P: { floors: [build, research] } } }, list: () => [build, research], floor: (_, id) => (id === 'dev' ? build : research),
    floorOf: (_, req) => (build.requests.includes(req) ? build : research), room: () => [], save() {} };
  let ledger = null;
  const ask = () => floorMail.deliver({ floors, folder: 'P', request: 'x', messages: [{ kind: 'question', floor: 'dev', text: '补单 re-d 的步长？' }],
    reopen: async () => ({}), brief: () => '', delivered: async () => ledger });
  await ask();
  assert.match(research.mail.at(-1).text, /待核/);
  ledger = '步长 24 毫秒';
  await ask();
  const text = research.mail.at(-1).text;
  assert.ok(text.includes('24') && !text.includes('48') && !text.includes('待核'), text);
  assert.equal(build.followups[0].handoff, '步长 24 毫秒');
  // the request moved off the development floor since: the checked receipt still answers
  ledger = null;
  build.requests = [];   // moved to another floor
  research.mail.length = 0;
  await floorMail.deliver({ floors, folder: 'P', request: 'x', messages: [{ kind: 'question', floor: 'dev', text: '再问补单 re-d' }], reopen: async () => ({}), brief: () => '', delivered: async () => null });
  assert.ok(!research.mail.at(-1).text.includes('48'));
});

test('第十四轮: a long unchecked receipt says so first; a corrected answer replaces the earlier one in what the next run reads', async () => {
  const floorMail = require('../src/floor-mail');
  const research = { id: 'res', name: '研究层', level: 2, mail: [] };
  const long = '说明。'.repeat(1300) + '步长 48 毫秒\n步长 24 毫秒';
  const build = { id: 'dev', name: '开发层', template: 'build', level: 1, state: 'done', requests: ['req-d'], mail: [],
    followups: [{ id: 're-d', request: 'req-d', originPivot: { request: 'x', id: 'p' }, handoff: long }] };
  const floors = { data: { projects: { P: { floors: [build, research] } } }, list: () => [build, research], floor: (_, id) => (id === 'dev' ? build : research),
    floorOf: (_, req) => (req === 'x' ? research : build.requests.includes(req) ? build : research), room: () => [], save() {} };
  let ledger = null;
  const ask = () => floorMail.deliver({ floors, folder: 'P', request: 'x', messages: [{ kind: 'question', floor: 'dev', text: '补单 re-d 的步长？' }],
    reopen: async () => ({}), brief: () => '', delivered: async () => ledger });
  await ask();
  assert.match(research.mail.at(-1).text, /^「开发层」补单 re-d.*完整交付：【未能和已应用的记录核对/);
  ledger = '步长 24 毫秒';
  await ask();
  const seen = floorMail.instructions(floors, 'P', 'x');
  assert.ok(seen.includes('步长 24 毫秒') && !seen.includes('48'), seen.slice(-200));
});

test('第十四轮: a measurement for a named office is not taken from another office', () => {
  const { measurement } = require('../src/floor-tickets');
  const r = { n: 1, step: 'decided', run: { ok: true }, data: { metrics: { calibration: 11 } } };
  assert.ok(measurement({ request: 'roomA' }, r, { metric: 'calibration', room: 'roomA' }));
  assert.equal(measurement({ request: 'roomB' }, r, { metric: 'calibration', room: 'roomA' }), null);
});

test('lessonText keeps a bare relative path such as a public repository file', () => {
  const { lessonText } = require('../src/redaction');
  assert.equal(lessonText('Zoo 的参数在 hyperparams/ppo.yml 里'), 'Zoo 的参数在 hyperparams/ppo.yml 里');
  assert.equal(lessonText('数据在 Users/wang/实验/a.csv 和 桌面/草稿/b.txt'), '数据在 [本地路径] 和 [本地路径]');
  assert.equal(lessonText('改了 src/home/page.js'), '改了 src/home/page.js');
  assert.equal(lessonText('日志在 /home/kiss/tita/run.log'), '日志在 [本地路径]');
});
test('the survey floor looking a point up itself is never declined by its own lead and is not shown as a 递单', async (t) => {
  // 2026-12-12 实测: 「规划方把单子递给了自己」
  const { folder, floors, survey } = building(t);
  const prompts = [], ran = [];
  const offices = {
    job: () => ({ provider: 'glm' }),
    draft: async (_kind, prompt, _f, _r, purpose) => {
      prompts.push([prompt, purpose]);
      return { job: { provider: 'claude' }, text: JSON.stringify({ status: 'decline', reason: '本层不接自己的单' }) };
    },
  };
  const tickets = new FloorTickets({ floors, offices, research: () => null, changed() {},
    dispatch: async (_, tk) => { ran.push(tk.order); return '读到 2 篇原文'; } });
  const out = await tickets.request(folder, 's', { kind: 'literature', text: '核对 CartPole PPO 的奖励塑形对照', why: '补证据' });
  assert.equal(out.status, 'done');
  assert.equal(out.self, true);
  assert.equal(ran.length, 1);
  assert.ok(ran[0].search && ran[0].steps.length);
  assert.match(prompts[0][0], /本层自己要补查/);
  assert.equal(prompts[0][1], '本层补查文献');
  assert.equal(tickets.view(folder, survey).length, 0);
  assert.match(survey.mail.at(-1).text, /^本层补查「/);
});

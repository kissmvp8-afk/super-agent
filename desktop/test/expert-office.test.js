'use strict';
const { checkedOptions } = require('./survey-fixture');
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { Experts, hash } = require('../src/experts');
const { ExpertLibrary, pack } = require('../src/expert-public');
const { expertActions } = require('../src/expert-actions');
const { Documents } = require('../src/documents');
const { rentalQuote, nextAction } = require('../src/research');

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-expert-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const vault = path.join(dir, 'vault');
  fs.mkdirSync(vault);
  return { dir, vault, experts: new Experts(path.join(dir, 'experts.json')) };
}
test('the same expert retains project-verified knowledge when the employee and building change', (t) => {
  const { dir, vault, experts } = fixture(t);
  const base = {
    folder: 'A',
    request: 'r',
    template: 'research',
    goal: 'tita 奖励',
    scope: 'round',
    evidence: { measured: true, baseline: true, seeds: 1, metrics: 1 },
  };
  for (const attempt of [1, 2]) {
    const res = experts.inspect({ ...base, attempt });
    assert.ok(res.problems.some((v) => v.includes('奖励指标')));
    assert.ok(res.advice.some((v) => v.includes('随机种子')));
    assert.equal(experts.get('reward-design').blocked, 1);
  }
  const passed = experts.inspect({ ...base, attempt: 3, evidence: { ...base.evidence, reward: true } });
  assert.deepEqual(passed.problems, []);
  assert.ok(passed.advice.length);
  experts.sync(vault);
  const file = path.join(vault, ...experts.folder('reward-design', '强化学习奖励设计'), '知识.md');
  fs.appendFileSync(file, '- 先确认每个关节的坐标系\n');
  const another = new Experts(path.join(dir, 'experts.json'));
  assert.match(another.prompt('B', 'other', 'research', '用另一个模型做 tita'), /关节的坐标系/);
  assert.match(another.prompt('B', 'other', 'research', 'tita'), /返工后通过/);
  assert.equal(another.get('reward-design').used, 2);
  assert.ok(!another.prompt('B', 'doc', 'survey', 'tita').includes('关节的坐标系'));
  another.dismiss('B', 'reward-design');
  assert.ok(!another.prompt('B', 'other', 'research', 'tita').includes('强化学习奖励设计'));
  another.sync(vault);
  assert.equal((fs.readFileSync(file, 'utf8').match(/先确认每个关节/g) || []).length, 1);
  assert.match(fs.readFileSync(path.join(path.dirname(file), '履历.md'), 'utf8'), /请过 2 次，挡下 1 个问题/);
});
test('an expert-requested paid rerun invalidates the prior approval, even for an identical machine and amount', () => {
  const machine = { name: '租机', paid: true, price: 3, maxHours: 1 };
  const round = { n: 1, step: 'run', change: { commit: 'same' } };
  const state = { request: 'experiment', confirmed: true, roadmap: { train: 'train', eval: 'evaluate' }, rounds: [round] };
  const current = rentalQuote(state, machine);
  round.expertTrials = [{ metrics: { reward: 10 } }];
  assert.notEqual(rentalQuote(state, machine).version, current.version);
  assert.deepEqual(nextAction(state, { paid: true }), { kind: 'ask', ask: 'paid' });
});

test('a mandatory custom criterion consumes the existing three reviews; advice permits delivery', async (t) => {
  const { dir, experts } = fixture(t);
  const id = experts.propose(
    {
      name: '交付标准',
      templates: ['survey'],
      checks: [
        { level: 'must', text: '给出数据采样方式' },
        { level: 'advice', text: '注明时区' },
      ],
    },
    '用户习惯',
  );
  experts.keep(id, true);
  let count = 0,
    ready = false,
    delivered = 0;
  const draft = {
    chosen: '甲',
    options: [
      { title: '甲', tradeoff: '稳定' },
      { title: '乙', tradeoff: '成本' },
    ],
    reason: '有实测支持',
    sources: ['实验日志'],
  };
  const docs = new Documents({
    dir: path.join(dir, 'documents'),
    who: () => ({ maker: 'author', checker: 'checker' }),
    runAI: async (p) => {
      if (p !== 'author') count++;
      const value =
        p === 'author'
          ? draft
          : {
              pass: true,
              note: '已独立核对', checks: checkedOptions(['甲','乙'],'方法甲同步采样偏稳定，方法乙离线方案成本较低'),
              expertChecks: [{ id: id + '.' + hash('给出数据采样方式'), pass: ready, note: '先核实采样时钟' }],
            };
      return { output: '<<<DOCUMENT_JSON\n' + JSON.stringify(value) + '\nDOCUMENT_JSON>>>' };
    },
    changed: () => {},
    context: () => '',
    publish: async () => {
      delivered++;
    },
    manager: {
      context: () => '',
      inspect: (folder, request, scope, attempt, evidence, checks) =>
        experts.inspect({ folder, request, scope, attempt, evidence, checks, template: 'survey', goal: '测试' }),
    },
  });
  fs.writeFileSync(path.join(dir,'实验日志.md'),'方法甲同步采样偏稳定，方法乙离线方案成本较低。');
  docs.create(dir, 'one', 'survey', '比较采样方式');
  await docs.start('one');
  assert.equal(count, 3);
  assert.equal(delivered, 0);
  assert.match(docs.get('one').error, /三稿/);
  ready = true;
  await docs.start('one');
  assert.equal(delivered, 1);
  assert.ok(docs.get('one').advice.some((v) => v.includes('时区')));
  assert.match(
    experts
      .get(id)
      .knowledge.map((k) => k.text)
      .join(''),
    /采样时钟/,
  );
});
test('public transfer selects each rewritten item, records no private install and applies updates only on acceptance', async (t) => {
  const writer = fixture(t),
    reader = fixture(t);
  const p = {
    ...writer.experts.get('reward-design'),
    knowledge: [
      { text: 'tita 的样机 123 需要校准', source: '项目验证' },
      { text: '测试重复开展', source: '私人经验' },
    ],
    tastes: ['曲线用蓝色'],
    used: 8,
    blocked: 2,
  };
  let role,
    posts = 0;
  const records = new Map();
  const services = {
    account: async () => ({ login: 'Owner' }),
    confirm: async () => true,
    prepareSubmission: async () => ({ submission: { type: 'role', problem: '校准设备', reproduction: '按照检查清单校准，再重复测试。' } }),
    upload: async (r) => {
      role = r;
      records.set(r.id, r);
      return 'published';
    },
    catalog: () => ({ refresh: async () => ({}), roles: () => [...records.values()], getRole: async (id) => records.get(id) }),
    api: async (args) => {
      if (args.includes('POST')) {
        posts++;
        return {};
      }
      if (args[0].startsWith('search/')) return { items: [{ number: 1, user: { login: 'Owner' } }] };
      return [{ body: 'unrelated', user: { login: 'someone' } }];
    },
  };
  const library = new ExpertLibrary(writer.experts, services),
    incoming = new ExpertLibrary(reader.experts, services);
  const preview = await library.prepare(p, async (texts) => texts.map((t) => t.replace('样机', '设备')), ['/private/tita']);
  assert.ok(!JSON.stringify(preview.knowledge).includes('123'));
  assert.ok(!JSON.stringify(preview.knowledge).includes('tita'));
  await library.upload({ token: preview.token, knowledge: [0], tastes: [] });
  const first = role.id;
  assert.equal(JSON.parse(role.prompt.slice(role.prompt.indexOf('{'))).knowledge.length, 1);
  assert.ok(!role.prompt.includes('曲线用蓝色'));
  assert.ok(!role.prompt.includes('重复开展'));
  const peek = await incoming.preview(first);
  assert.equal(peek.adoptions, 0);
  assert.equal(peek.origin.author, 'Owner');
  const pinned = new ExpertLibrary({}, {
    catalog: () => ({
      frozen: (folder, asset) => {
        assert.equal(folder, '/project');
        assert.equal(asset, 'roles/' + first + '.json');
        return { ...role, trust: 'official' };
      },
    }),
    api: () => assert.fail('a frozen official expert needs no GitHub lookup, even without an offline flag'),
  });
  assert.equal((await pinned.preview(first, '/project')).origin.role, first);
  const id = await incoming.adopt({ id: first, knowledge: [0], tastes: [] });
  assert.equal(posts, 0);
  assert.equal(reader.experts.get(id).used, 0);
  assert.equal(reader.experts.get(id).blocked, 0);
  assert.equal(reader.experts.get(id).knowledge[0].source, '来自公共库');
  reader.experts.sync(reader.vault);
  const checks = path.join(reader.vault, ...reader.experts.folder(id, p.name), '验收清单.md');
  fs.appendFileSync(checks, '- 建议：自己的验收条件\n');
  const next = await library.prepare({ ...p, checks: [{ level: 'must', text: '验证策略的收敛性' }] }, async (a) => a, []);
  await library.upload({ token: next.token, knowledge: [], tastes: [] });
  assert.equal(reader.experts.get(id).origin.version, 1);
  await incoming.adopt({ id: role.id, knowledge: [], tastes: [] });
  reader.experts.sync(reader.vault);
  const updated = reader.experts.get(id);
  assert.equal(updated.origin.version, 2);
  assert.ok(updated.checks.some((c) => c.text === '验证策略的收敛性'));
  assert.ok(updated.checks.some((c) => c.text === '自己的验收条件'));
  assert.equal((fs.readFileSync(checks, 'utf8').match(/自己的验收条件/g) || []).length, 1);
  assert.throws(() => pack({ ...p, triggers: ['/home/user/项目'] }, preview.metadata), /路径|私人/);
});
test('official documentation is read before drafting and a candidate is saved only after Keep', async (t) => {
  const { experts } = fixture(t);
  const doc = 'The time step is measured in seconds for a complete simulation.';
  const profile = {
    name: '仿真时步',
    templates: ['research'],
    triggers: ['仿真'],
    checks: [{ level: 'must', text: '核对仿真时步单位' }],
    quote: doc,
  };
  let calls = 0;
  const office = expertActions({
    experts,
    services: { readOfficial: async () => doc },
    who: () => ({ maker: 'provider' }),
    secretOf: () => null,
    notify: () => {},
    runAI: async (_p, prompt) => {
      calls++;
      assert.ok(prompt.includes(doc));
      return '<<<EXPERT_JSON\n' + JSON.stringify(profile) + '\nEXPERT_JSON>>>';
    },
  });
  const candidate = { name: profile.name, url: 'https://example.org/manual' };
  await Promise.all([office.suggest('A', 'r', candidate), office.suggest('A', 'r', candidate)]);
  assert.equal(calls, 1);
  assert.ok(!experts.match('A', 'r', 'research', '仿真').some((p) => p.name === profile.name));
  const [draft] = experts.list('A').drafts;
  await office.action('A', 'keep', { id: draft.id });
  assert.ok(experts.match('B', 's', 'research', '仿真').some((p) => p.name === profile.name));
});

test('non-research scenario experts seat automatically across UI build, backend API, and ops templates without blocking existing delivery', (t) => {
  const { experts } = fixture(t);
  const ui = experts.match('B', 'req-ui', 'build', '优化网页弹窗界面和按钮布局');
  assert.ok(ui.some((p) => p.id === 'frontend-ui' && p.name === '界面与交互规范'));
  assert.ok(ui.some((p) => p.id === 'delivery-review'));
  const api = experts.match('B', 'req-api', 'build', '新增导出接口并校验登录鉴权权限');
  assert.ok(api.some((p) => p.id === 'backend-security' && p.name === '接口与安全审计'));
  const ops = experts.match('B', 'req-ops', 'ops', '每日接口异常与延迟巡检');
  assert.ok(ops.some((p) => p.id === 'ops-watch' && p.name === '例行运维与巡检'));
  const res = experts.inspect({ folder: 'B', request: 'req-ui', template: 'build', goal: '优化网页弹窗界面', scope: 'module', attempt: 1, evidence: { reviewed: true } });
  assert.deepEqual(res.problems, []);
  assert.ok(res.advice.some((a) => a.includes('窄屏')));
});

test('an expert that came with others in one pull request is still verified, by the merged pull request that first added its file', async () => {
  const id = 'r-' + 'a'.repeat(16), first = '1'.repeat(40), calls = [];
  const pull = (login, extra = {}) => ({ number: 64, merged_at: '2026-12-19', user: { login }, base: { repo: { full_name: 'kissmvp8-afk/yu-gong' } }, ...extra });
  let pulls = [pull('Owner')];
  const library = () => new ExpertLibrary({}, { publicRead: async (endpoint) => {
    calls.push(endpoint);
    if (endpoint.startsWith('search/')) return { items: [] };   // the branch is not named after this one expert
    if (endpoint.includes('/commits?')) return [{ sha: '2'.repeat(40) }, { sha: first }];
    return pulls;
  } });
  assert.equal(await library().pull(id, 'owner'), 64);
  assert.match(calls[1], new RegExp('path=roles/' + id));
  assert.match(calls[2], new RegExp('/commits/' + first + '/pulls$'));
  for (const bad of [[pull('someone')], [pull('Owner', { merged_at: null })], [pull('Owner', { base: { repo: { full_name: 'Owner/Yu-Gong' } } })], []]) {
    pulls = bad;
    await assert.rejects(library().pull(id, 'owner'), /暂未能核实/);
  }
});

'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { register } = require('../src/floor-actions');
const { FloorOrders, applyFiles } = require('../src/floor-orders');
const { perform } = require('../src/literature-order');
const { PhoneLink } = require('../src/phone');
function project(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'floor-runner-'));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}
test('a new plan must address each shared-key change; the floor supervisor gets exactly one rewrite', async (t) => {
  const folder = project(t),
    calls = [];
  const building = register({
    dataDir: folder,
    handle() {},
    settings: { roles: { plan: 'claude' }, notesVault: () => null },
    agents: () => [{ id: 'codex' }, { id: 'claude' }],
    critic: (p) => (p === 'codex' ? 'claude' : 'codex'),
    send() {},
    notify() {},
    secretOf: () => null,
    runAI: async (provider, prompt, o) => {
      calls.push([provider, prompt, o.model]);
      return JSON.stringify({
        plan: '固定旧值进行对照',
        responses: calls.length === 1 ? [] : [{ n: 1, decision: 'pin', why: '隔离温度变化' }],
      });
    },
  });
  const [id] = building.floors.add(folder, [{ template: 'research' }]),
    f = building.floors.floor(folder, id);
  f.requests = ['a', 'b'];
  f.roomMeta = {
    a: { direction: '温度', shared: ['entropy_coef'], affects: [] },
    b: { direction: 'Actor', shared: ['entropy_coef'], affects: [] },
  };
  require('../src/research-rooms').send(f, 'a', 'b', 0, 'heads-up', 'entropy_coef 从 1 改为 2', {
    key: 'entropy_coef',
  });
  building.floors.save();
  const s = building.research.create('b', folder, '比较动作'),
    r = { n: 1, plan: { what: '测主指标', title: '对照' } };
  s.rounds.push(r);
  await building.manager.planMail(s, r);
  assert.deepEqual(
    calls.map((c) => [c[0], c[2]]),
    [
      ['codex', 'gpt-6.3-astra'],
      ['codex', 'gpt-6.3-astra'],
    ],
  );
  assert.match(calls[0][1], /entropy_coef/);
  assert.match(r.plan.what, /隔离温度变化/);
  assert.equal(f.talk[0].handled, true);
  await building.manager.planMail(s, r);
  assert.equal(calls.length, 2);
  const single = { ...f, requests: ['b'] };
  assert.equal(building.enrich(folder, single, { rooms: [{ id: 'b' }] }).talk, undefined);
});
test('only declared regular files travel from the disposable runner workspace to the project copy', async (t) => {
  const root = project(t),
    sandbox = path.join(root, 'sandbox'),
    dest = path.join(root, 'copy');
  for (const d of [sandbox, dest]) fs.mkdirSync(d);
  fs.writeFileSync(path.join(sandbox, 'allowed.py'), 'new');
  fs.writeFileSync(path.join(sandbox, 'outside.py'), 'extra');
  await assert.rejects(applyFiles(sandbox, dest, ['allowed.py'], ['outside.py']), /单子以外/);
  assert.deepEqual(fs.readdirSync(dest), []);
  await applyFiles(sandbox, dest, ['allowed.py'], ['allowed.py']);
  assert.deepEqual(fs.readdirSync(dest), ['allowed.py']);
  const f = { id: 'lab' },
    writes = [];
  const orders = new FloorOrders({
    floors: { floorOf: () => f, save() {} },
    offices: {
      // like ResearchOffices.draft: the answer is checked, the next lead is asked once, then it stops in plain words
      draft: async (kind, prompt, folder, request, purpose, signal, { check } = {}) => {
        for (const provider of ['claude', 'codex']) {
          writes.push(provider);
          try { check('{"steps":[],"files":[]}'); return { job: { provider }, text: '{"steps":[],"files":[]}' }; } catch { /* next */ }
        }
        throw Object.assign(Error(require('../src/research-offices').unusableWords(['claude', 'codex'], purpose)), { unusableAnswer: true });
      },
      job: () => ({ provider: 'codex' }),
    },
    changed() {},
  });
  await assert.rejects(
    orders.prepare({ folder: root, request: 'r' }, 'r-1', 'algorithm', '缺少训练步数', { filesNeeded: true }),
    /Claude 和 ChatGPT（Codex） 都没有按要求交回「准备本层执行单」/,
  );
  assert.deepEqual(writes, ['claude', 'codex']);
  assert.equal(f.orders['r-1'].status, 'waiting');
});
test('literature runner reads the ordered open full text and delivers a sourced table into the selected vault', async (t) => {
  const folder = project(t),
    vault = path.join(folder, 'vault');
  fs.mkdirSync(vault);
  const tkt = {
    id: 'lit',
    source: 's',
    why: '方法章节',
    runner: { provider: 'glm' },
    order: { sources: ['https://arxiv.org/abs/2311.12345'] },
  };
  const prepared = {
    title: 'Braking',
    authors: 'A',
    year: '2024',
    method: 'measure',
    data: 'samples',
    result: 'qualified',
    relevance: 'braking',
    trust: 'preprint',
    quote: 'measured braking distance',
  };
  const result = await perform({
    folder,
    t: tkt,
    vault,
    allow: async () => true,
    read: async (url) => {
      assert.equal(url, 'https://arxiv.org/pdf/2311.12345');
      return { text: 'measured braking distance in 20 trials', body: Buffer.from('%PDF-example'), extension: 'pdf' };
    },
    offices: {
      call: async (job, prompt) => {
        assert.equal(job.provider, 'glm');
        assert.match(prompt, /measured/);
        return JSON.stringify(prepared);
      },
    },
  });
  assert.match(result, /https:\/\/arxiv.org/);
  assert.ok(fs.existsSync(path.join(vault, tkt.papers[0].fullText)));
  const note = path.join(vault, 'Super Agent', path.basename(folder), '资料室', '文献-lit.md');
  assert.match(fs.readFileSync(note, 'utf8'), /preprint/);
});
test('a robotics literature order uses an arXiv search and can read an explicitly supplied local paper offline', async (t) => {
  const [hit] = await require('../src/literature-order').search('robot braking', 1, async (u) => {
    assert.equal(u.hostname, 'export.arxiv.org');
    return {
      ok: true,
      text: async () =>
        '<feed><entry><id>http://arxiv.org/abs/2311.12345</id><title>Braking</title><author><name>Author</name></author><published>2024-01-10</published></entry></feed>',
    };
  });
  assert.equal(hit.download, 'https://arxiv.org/pdf/2311.12345');
  const folder = project(t);
  fs.writeFileSync(path.join(folder, 'manual.md'), 'approved local material');
  const tkt = { id: 'notes', why: '论文对照', runner: { provider: 'codex' }, order: { sources: ['[[manual.md]]'] } };
  const result = await perform({
    folder,
    t: tkt,
    offline: true,
    offices: {
      call: async (_, prompt) => {
        assert.match(prompt, /approved local material/);
        return JSON.stringify({
          title: 'Manual',
          method: '观察',
          data: '材料',
          result: '摘录',
          relevance: '相关',
          trust: '待复核',
          quote: 'approved local material',
        });
      },
    },
  });
  assert.match(result, /manual\.md/);
});
test('a publisher PDF is read only under an active open license for that same version', async () => {
  const { openSource, openDoi } = require('../src/literature-order');
  const source = openSource('https://doi.org/10.1234/example');
  const record = {
    DOI: '10.1234/example',
    license: [
      { URL: 'https://creativecommons.org/licenses/by/4.0/', 'content-version': 'am', start: { timestamp: 0 } },
    ],
    link: [
      { URL: 'https://journals.example.edu/paper.pdf', 'content-type': 'application/pdf', 'content-version': 'vor' },
    ],
  };
  const fetcher = async () => ({ ok: true, json: async () => ({ message: record }) });
  await assert.rejects(openDoi(source, fetcher), /许可/);
  record.link[0]['content-version'] = 'am';
  assert.equal((await openDoi(source, fetcher)).download, record.link[0].URL);
});
test('paired phone enforces start permission and forwards decisions to the same project-scoped office ledger', async () => {
  const received = [],
    phone = Object.create(PhoneLink.prototype);
  phone.actions = {
    folderFor: (id) => (id === '1234567890123456' ? '/p' : null),
    officeAction: async (name, b, folder) => {
      received.push([name, folder]);
      return { ok: true };
    },
  };
  const body = { project: '1234567890123456', floor: 'f', joint: 'joint', approve: true };
  phone.allowStart = false;
  await assert.rejects(phone._act('research-joint', body), { status: 403 });
  await assert.rejects(phone._act('machine-power', { project: body.project, machine: 'm', on: true }), { status: 403 });
  phone.allowStart = true;
  assert.deepEqual(await phone._act('research-joint', body), { ok: true });
  assert.deepEqual(received, [['research-joint', '/p']]);
  await assert.rejects(
    phone._act('ticket-decide', { project: body.project, ticket: 'x', floor: 'a', approve: 'yes' }),
    { status: 400 },
  );
});

test('an order prepared earlier runs with the runner chosen now, and a finished order keeps no old problem', async () => {
  const { FloorOrders: Orders } = require('../src/floor-orders');
  const floor = { id: 'f1', orders: {} };
  const order = { key: 'k', steps: [{ action: '做', result: '这里', done: false }], status: 'waiting', problem: 'unknown provider',
    runner: { provider: 'deepseek', model: 'deepseek/deepseek-flash' } };   // saved before the runner had a level
  const orders = new Orders({ floors: { floorOf: () => floor, save() {} }, changed() {},
    offices: { job: kind => (kind === 'runner' ? { provider: 'antigravity', model: 'gemini-4-hydrogen-low', level: 'light' } : null) } });
  let given = null;
  await orders.run({ folder: '/tmp/p', request: 'r' }, order, async job => { given = job; return 'ok'; });
  assert.deepEqual(given, { provider: 'antigravity', model: 'gemini-4-hydrogen-low', level: 'light' });
  assert.equal(order.status, 'done');
  assert.equal(order.problem, undefined);
});
test('a lead that answers with a chat line instead of the order is replaced once, then the person hears it in plain words', async () => {
  const { ResearchOffices } = require('../src/research-offices');
  const calls = [];
  const order = '<<<OFFICE_ORDER_JSON\n{"steps":[{"action":"跑评估","result":"metrics.json"}],"files":[]}\nOFFICE_ORDER_JSON>>>';
  const make = (answers) => new ResearchOffices({
    settings: { roles: { plan: 'claude' } },
    agents: () => [{ id: 'claude' }, { id: 'codex' }, { id: 'antigravity' }],
    secretOf: () => null,
    runAI: async (provider, prompt) => { calls.push([provider, /上一位的回答没法用/.test(prompt)]); return { output: answers[provider] ?? '好的，我先看看。' }; },
  });
  const f = { id: 'lab' };
  const floors = { floorOf: () => f, save() {} };
  // Claude (the 算法 seat) chats; the next lead writes the order, and is told what was wrong with the first answer
  let orders = new FloorOrders({ floors, offices: make({ codex: order, antigravity: order }), changed() {} });
  const ready = await orders.prepare({ folder: '/p', request: 'r' }, 'k1', 'algorithm', '第 0 轮');
  assert.equal(ready.status, 'ready');
  assert.equal(calls[0][0], 'claude');
  assert.notEqual(calls[1][0], 'claude');
  assert.equal(calls[1][1], true);
  assert.equal(ready.by.provider, calls[1][0]);
  // nobody hands back an order: the floor stops once, with who and what, never a JSON parser's message
  calls.length = 0;
  orders = new FloorOrders({ floors, offices: make({}), changed() {} });
  await assert.rejects(orders.prepare({ folder: '/p', request: 'r' }, 'k2', 'algorithm', '第 1 轮'), (e) =>
    /都没有按要求交回「准备本层执行单」/.test(e.message) && !/JSON|token/.test(e.message));
  assert.equal(calls.length, 2);
  assert.equal(f.orders.k2.status, 'waiting');
});
test('the order sees the person\'s notes, and a lead that cannot do the task as confirmed says so instead of failing as a bad answer', async () => {
  const { ResearchOffices } = require('../src/research-offices');
  const prompts = [];
  const blocked = '<<<OFFICE_ORDER_JSON\n{"blocked":"方案要把种子换成 5–9，但训练命令里写死了 0–4"}\nOFFICE_ORDER_JSON>>>';
  const order = '<<<OFFICE_ORDER_JSON\n{"steps":[{"action":"在 train_ppo.py 里把种子平移 5","result":"train_ppo.py"}],"files":["train_ppo.py"]}\nOFFICE_ORDER_JSON>>>';
  let answer = blocked;
  const offices = new ResearchOffices({
    settings: { roles: { plan: 'claude' } }, agents: () => [{ id: 'claude' }, { id: 'codex' }], secretOf: () => null,
    runAI: async (provider, prompt) => { prompts.push(prompt); return { output: answer }; },
  });
  const f = { id: 'lab' };
  const orders = new FloorOrders({ floors: { floorOf: () => f, save() {} }, offices, changed() {} });
  const s = { folder: '/p', request: 'r' };
  await assert.rejects(orders.prepare(s, 'k', 'algorithm', '第 2 轮', { filesNeeded: true }), (e) =>
    /做不了：方案要把种子换成 5–9/.test(e.message) && /带着补充再试/.test(e.message) && !/换一家/.test(e.message));
  assert.equal(prompts.length, 1);   // the person decides; no second AI is asked the same thing
  assert.match(prompts[0], /SUPER_AGENT_SEED/);
  s.userNotes = [{ note: '允许在代码里把种子平移 5', files: [] }];
  answer = order;
  const ready = await orders.prepare(s, 'k', 'algorithm', '第 2 轮', { filesNeeded: true });
  assert.equal(ready.status, 'ready');
  assert.match(prompts.at(-1), /用户的补充说明[\s\S]*允许在代码里把种子平移 5/);
  assert.equal(ready.key, 'k-notes1');
});

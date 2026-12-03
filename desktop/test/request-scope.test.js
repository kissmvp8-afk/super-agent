'use strict';
// 一条需求只做一件事（request-scope.js）：超出范围的补充交回总管另开；写代码 AI 发现的别的事合成勾选卡片。
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const scope = require('../src/request-scope');
const { ProjectStore } = require('../src/project-store');
const { Worker } = require('../src/worker');

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sa-scope-'));

test('the writer lists other work in a 范围外 block; it is taken out of the reply, cleaned, deduplicated and capped', () => {
  const reply = '模块写好了，测试都过了。\n\n' + scope.OUT_START + '\n- 登录页的记住密码也该修一下\n- 登录页的记住密码也该修一下\n'
    + '2. 首页加载慢，可以加缓存\n* 无\n- 导出改成按周\n- 第四条不该留下\n' + scope.OUT_END + '\n';
  const { items, clean } = scope.parseOutOfScope(reply);
  assert.deepEqual(items, ['登录页的记住密码也该修一下', '首页加载慢，可以加缓存', '导出改成按周']);
  assert.equal(clean, '模块写好了，测试都过了。');
  assert.equal(items.length, scope.MAX_ITEMS);

  // nothing listed, an empty block, a block without its end: the reply stays as it is
  assert.deepEqual(scope.parseOutOfScope('都做完了'), { items: [], clean: '都做完了' });
  assert.deepEqual(scope.parseOutOfScope(scope.OUT_START + '\n- 无\n' + scope.OUT_END).items, []);
  assert.deepEqual(scope.parseOutOfScope('a ' + scope.OUT_START + '\n- 修登录页').items, []);
  assert.deepEqual(scope.parseOutOfScope(null), { items: [], clean: '' });
  // the writer is told the format it is read back in
  assert.ok(scope.WRITER_NOTE.includes(scope.OUT_START) && scope.WRITER_NOTE.includes(scope.OUT_END));
});

test('a supplement is checked against the request: plain follow-ups stay, a clearly other thing goes back, doubt stays', async () => {
  const request = { title: '按月导出发票', goal: '把发票按月导出成表格', modules: [{ name: '导出表格', what: '生成 xlsx' }, { name: '月份筛选' }] };
  let asked = 0;
  const never = async () => { asked++; return 'out'; };
  // no AI needed: a short fix, a correction, naming a module of this request
  for (const text of ['还是不行，点了没反应', '改成蓝色', '导出表格里金额按分存', '']) {
    assert.equal(await scope.checkScope(text, request, never), 'in', text);
  }
  assert.equal(asked, 0);
  // naming a module but saying it is another thing still goes to the AI
  assert.equal(scope.quickScope('顺便把导出表格以外的登录页也改了', request), null);

  const ask = answer => async prompt => {
    asked++;
    assert.ok(prompt.includes('按月导出发票') && prompt.includes('导出表格：生成 xlsx') && prompt.length < 3000);
    if (answer instanceof Error) throw answer;
    return answer;
  };
  const text = '顺手把登录页的忘记密码也做了';
  assert.equal(await scope.checkScope(text, request, ask('out')), 'out');
  assert.equal(await scope.checkScope(text, request, ask('OUT')), 'out');
  assert.equal(await scope.checkScope(text, request, ask('in')), 'in');
  assert.equal(await scope.checkScope(text, request, ask('unsure')), 'in');
  assert.equal(await scope.checkScope(text, request, ask('outline')), 'in');
  assert.equal(await scope.checkScope(text, request, ask(new Error('预算已到上限'))), 'in');
  assert.equal(asked, 6);

  // the new request says where it came from; the suggestion card speaks in the coordinator's format
  assert.match(scope.spinOffText(text, '按月导出发票'), /^顺手把登录页的忘记密码也做了\n\n（从「按月导出发票」里提出/);
  assert.deepEqual(scope.suggestion('首页加缓存', '导出表格'), { title: '首页加缓存', text: '首页加缓存', mode: 'plan', reason: '写「导出表格」时发现的' });
});

test('ProjectStore merges a request\'s out-of-scope suggestions into one unticked card, moves it down, and starts a new one when full', () => {
  const dir = tmpDir();
  try {
    let now = 1000;
    const store = new ProjectStore(path.join(dir, 'p.json'), { now: () => now++ });
    const folder = path.join(dir, 'proj');
    const opts = { maxCard: scope.MAX_CARD, cardText: scope.cardText };
    const s = (...texts) => texts.map(t => scope.suggestion(t, '导出表格'));

    const first = store.addScopeSuggestions(folder, 'r1', '按月导出发票', s('修登录页', '首页加缓存'), opts);
    assert.equal(first.kind, 'scope-propose');
    assert.equal(first.requestId, 'r1');
    assert.match(first.text, /做「按月导出发票」时发现 2 件不属于它的事/);

    store.appendMessage(folder, { role: 'user', text: '别的话' });
    // the same line again adds nothing; a new one joins the same card, which moves to the bottom
    assert.equal(store.addScopeSuggestions(folder, 'r1', '按月导出发票', s('修登录页'), opts), null);
    const merged = store.addScopeSuggestions(folder, 'r1', '按月导出发票', s('修登录页', '导出改按周'), opts);
    assert.equal(merged.id, first.id);
    assert.deepEqual(merged.suggestions.map(x => x.text), ['修登录页', '首页加缓存', '导出改按周']);
    assert.match(merged.text, /发现 3 件/);
    const msgs = store.get(folder).messages;
    assert.equal(msgs.at(-1).id, first.id);
    assert.equal(msgs.filter(m => m.kind === 'scope-propose').length, 1);

    // another request has its own card
    const other = store.addScopeSuggestions(folder, 'r2', '绘制机场地图', s('修登录页'), opts);
    assert.notEqual(other.id, first.id);

    // a full card (the backend takes five per card) starts a new one; so does a card whose items were all launched
    const next = store.addScopeSuggestions(folder, 'r1', '按月导出发票', s('甲事情要做', '乙事情要做', '丙事情要做'), opts);
    assert.notEqual(next.id, first.id);
    store.markSuggestionsLaunched(folder, next.id, next.suggestions.map((_, index) => ({ index, id: 'n' + index })));
    const after = store.addScopeSuggestions(folder, 'r1', '按月导出发票', s('丁事情要做'), opts);
    assert.notEqual(after.id, next.id);
    assert.equal(after.suggestions.length, 1);

    // kept across a restart
    const reloaded = new ProjectStore(path.join(dir, 'p.json'));
    assert.equal(reloaded.get(folder).messages.filter(m => m.kind === 'scope-propose').length, 4);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Worker: a writer is told to leave other work alone, and what it lists is handed on and kept out of its report', async () => {
  const dir = tmpDir();
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'app.txt'), 'hello\n');
  const steps = [
    { action: 'write', step: 1, module: 0, name: '导出表格', round: 1, provider: 'claude', model: 'sonnet', prompt: '做导出表格', reuse: [] },
    { action: 'finished' },
  ];
  let next = 0;
  const prompts = [], finished = [], found = [];
  const worker = new Worker({
    workRoot: path.join(dir, 'work'),
    secretOf: () => null,
    call: async (method, params) => {
      if (method === 'work.interrupted') return { steps: [] };
      if (method === 'work.next') return steps[Math.min(next++, steps.length - 1)];
      if (method === 'work.finish') { finished.push(params); return { outcome: 'ok' }; }
      return {};
    },
    run: async (_provider, prompt, opts) => {
      prompts.push(prompt);
      fs.writeFileSync(path.join(opts.cwd, 'out.txt'), 'ok');
      const tail = '写好了。\n' + scope.OUT_START + '\n- 登录页也该修\n' + scope.OUT_END;
      return { output: tail, tail };
    },
    onOutOfScope: found.push.bind(found),
  });
  try {
    await worker.begin(project, 'req-1');
    assert.equal(prompts.length, 1);
    assert.ok(prompts[0].includes(scope.OUT_START), 'the writer is told how to list other work');
    assert.deepEqual(found, [{ request: 'req-1', folder: project, module: 0, name: '导出表格', items: ['登录页也该修'] }]);
    assert.equal(finished[0].output, '写好了。');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('Worker without the hook leaves the prompt as it was', async () => {
  const dir = tmpDir();
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project);
  fs.writeFileSync(path.join(project, 'app.txt'), 'hello\n');
  const steps = [{ action: 'write', step: 1, module: 0, name: 'A', round: 1, provider: 'claude', model: null, prompt: '做A', reuse: [] }, { action: 'finished' }];
  let next = 0;
  const prompts = [];
  const worker = new Worker({
    workRoot: path.join(dir, 'work'), secretOf: () => null,
    call: async method => method === 'work.next' ? steps[Math.min(next++, 1)] : method === 'work.interrupted' ? { steps: [] } : { outcome: 'ok' },
    run: async (_p, prompt, opts) => { prompts.push(prompt); fs.writeFileSync(path.join(opts.cwd, 'x.txt'), '1'); return { output: 'ok', tail: 'ok' }; },
  });
  try {
    await worker.begin(project, 'req-2');
    assert.ok(!prompts[0].includes(scope.OUT_START));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

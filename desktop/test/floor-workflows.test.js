'use strict';
const { checkedOptions } = require('./survey-fixture');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { importMaterial, stageMaterials, formatNotesPrompt } = require('../src/floor-materials');
const { Research } = require('../src/research');
const { MachineStore, Machines } = require('../src/machine');
const { Workspace } = require('../src/workspace');
const { Documents } = require('../src/documents');
const { FloorStore } = require('../src/floors');
const { FloorTickets, publicTicket } = require('../src/floor-tickets');
const floorTalk = require('../src/floor-talk');

function tmpDir(t, name = 'floor-wf-') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), name));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('floor-materials imports local documents safely, deduplicates identical content, stages snapshots, and extracts text', async (t) => {
  const dir = tmpDir(t);
  const project = path.join(dir, 'proj');
  const outside = path.join(dir, 'outside');
  const snap = path.join(dir, 'snap');
  fs.mkdirSync(project, { recursive: true });
  fs.mkdirSync(outside, { recursive: true });
  fs.mkdirSync(snap, { recursive: true });

  const paperA = path.join(outside, 'brake_notes.md');
  const paperB = path.join(outside, 'brake_notes_v2.md');
  fs.writeFileSync(paperA, '# 刹车控制资料\n目标速度 1.0 m/s 下刹车距离阈值 <= 0.5m。');
  fs.writeFileSync(paperB, '# 刹车控制资料 v2\n更新：同时要求角速度稳定。');

  const first = importMaterial(project, paperA);
  assert.equal(first.relPath, '资料室/brake_notes.md');
  assert.equal(first.wikiRef, '[[资料室/brake_notes.md]]');
  assert.equal(fs.existsSync(path.join(project, '资料室', 'brake_notes.md')), true);

  // Identical content reuses the same relative path
  const dup = importMaterial(project, paperA);
  assert.equal(dup.relPath, first.relPath);

  // Colliding name with different bytes never overwrites existing file
  const renamedSrc = path.join(outside, 'sub', 'brake_notes.md');
  fs.mkdirSync(path.dirname(renamedSrc), { recursive: true });
  fs.writeFileSync(renamedSrc, '# 不同版本的资料\n新内容');
  const collision = importMaterial(project, renamedSrc);
  assert.equal(collision.relPath, '资料室/brake_notes-2.md');
  assert.match(fs.readFileSync(path.join(project, '资料室', 'brake_notes.md'), 'utf8'), /0\.5m/);
  assert.match(fs.readFileSync(path.join(project, '资料室', 'brake_notes-2.md'), 'utf8'), /新内容/);

  // Sensitive filename rejected
  const secretFile = path.join(outside, 'secret_keys.txt');
  fs.writeFileSync(secretFile, 'top secret');
  assert.throws(() => importMaterial(project, secretFile), /敏感词/);

  // Staging copies into snapshot without disturbing existing snapshot files
  const staged = stageMaterials(project, [first.relPath], snap);
  assert.match(staged, /资料室\/brake_notes\.md/);
  assert.equal(fs.existsSync(path.join(snap, '资料室', 'brake_notes.md')), true);

  const formatted = await formatNotesPrompt(project, [{ note: '重点看阈值定义', files: [first.relPath] }]);
  assert.match(formatted, /重点看阈值定义/);
  assert.match(formatted, /\[\[资料室\/brake_notes\.md\]\]/);
  assert.match(formatted, /0\.5m/);
});

test('research.retry() with supplied notes and files unblocks stuck steps, stages files, and supports roadmap regeneration', async (t) => {
  const dir = tmpDir(t, 'rs-supply-');
  const project = path.join(dir, 'repo');
  const workRoot = path.join(dir, 'work');
  fs.mkdirSync(project, { recursive: true });
  fs.writeFileSync(path.join(project, 'train.py'), 'print("train")\n');
  const { execFileSync } = require('node:child_process');
  execFileSync('git', ['init', '-q'], { cwd: project });
  execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: project });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: project });
  execFileSync('git', ['add', '.'], { cwd: project });
  execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: project });

  const outsideDoc = path.join(dir, 'dataset_guide.md');
  fs.writeFileSync(outsideDoc, '数据集放在 /data/tita_v2，评估脚本读 metrics.json');
  const imported = importMaterial(project, outsideDoc);

  const machineStore = new MachineStore(path.join(dir, 'machines.json'));
  const machines = new Machines({ store: machineStore });
  const prompts = [];
  let failOnce = true;

  const research = new Research({
    dir: path.join(dir, 'research'),
    who: () => ({ maker: 'claude', checker: 'gemini', model: 'sonnet', level: 'normal' }),
    workspaceFor: id => Workspace.for(workRoot, id),
    discard: d => Workspace.discard(d),
    machines,
    machineStore,
    stageRefs: (_req, cwd) => '\n已附带参考图：.super-agent-refs/ref-1.png',
    runAI: async (_provider, prompt, opts) => {
      prompts.push({ prompt, hasMaterialInCwd: opts.cwd ? fs.existsSync(path.join(opts.cwd, imported.relPath)) : false });
      if (failOnce) {
        failOnce = false;
        throw new Error('缺少数据集说明和环境路径');
      }
      return '<<<ROADMAP_JSON\n' + JSON.stringify({
        goal: '训练刹车控制器',
        thresholds: [{ key: 'brake', label: '刹车距离', op: '<=', target: 0.5, unit: 'm' }],
        train: 'python train.py',
        eval: 'python super_agent_eval.py',
        notes: '已读到数据集说明',
      }) + '\nROADMAP_JSON>>>';
    },
  });

  research.create('req-1', project, '缩短刹车距离');
  await research.start('req-1');
  let view = research.view('req-1');
  assert.equal(view.status, 'waiting');
  assert.equal(view.ask.kind, 'stuck');

  // Supply missing material + note and retry
  await research.retry('req-1', { note: '数据集在 /data/tita_v2', files: [imported.relPath] });
  await research.start('req-1');
  view = research.view('req-1');
  assert.equal(view.ask.kind, 'roadmap');
  assert.equal(view.userNotes.length, 1);
  // the roadmap card waits for the automatic mock review (another AI) before it reaches the person
  assert.match(prompts.at(-1).prompt, /立项前模拟二号审稿人/);
  const roadmapPrompt = prompts.findLast(p => p.prompt.includes('ROADMAP_JSON'));
  assert.equal(roadmapPrompt.hasMaterialInCwd, true);
  assert.match(roadmapPrompt.prompt, /数据集在 \/data\/tita_v2/);
  assert.match(roadmapPrompt.prompt, /已附带参考图/);

  // User supplies extra notes and regenerates unconfirmed roadmap
  await research.retry('req-1', { note: '阈值改为 0.4m', regenRoadmap: true });
  await research.start('req-1');
  view = research.view('req-1');
  assert.equal(view.ask.kind, 'roadmap');
  assert.equal(view.userNotes.length, 2);
  assert.match(prompts.findLast(p => p.prompt.includes('ROADMAP_JSON')).prompt, /阈值改为 0\.4m/);
});

test('documents.supply() injects materials/notes and re-runs failed or finished survey/writing documents', async (t) => {
  const dir = tmpDir(t, 'doc-supply-');
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project, { recursive: true });
  const src = path.join(dir, 'survey_ref.txt');
  fs.writeFileSync(src, 'SAC-Lagrangian 相比 PPO 在带约束控制上收敛更稳。');
  const imported = importMaterial(project, src);

  const floors = new FloorStore(path.join(dir, 'floors.json'));
  const [fId] = floors.add(project, [{ template: 'survey', name: '调研层', goal: '对比算法' }]);
  floors.assign(project, fId, 'doc-1');

  const prompts = [];
  let published = false;
  const docs = new Documents({
    dir: path.join(dir, 'docs'),
    who: (_author, _tpl, step) => ({ maker: 'claude', checker: 'gemini', model: 'sonnet', checkerModel: 'pro' }),
    context: () => '',
    manager: { context: () => '', waitingTickets: () => false, deliver: async () => {} },
    publish: async () => { published = true; },
    changed: () => {},
    runAI: async (_provider, prompt, opts) => {
      prompts.push(prompt);
      if (prompts.length === 1) throw new Error('报告缺少可以复核的出处');
      if (opts.activity.step === 'draft') {
        return { tail: '<<<DOCUMENT_JSON\n' + JSON.stringify({
          options: [{ title: 'SAC-Lagrangian', tradeoff: '稳定但超参多' }, { title: 'PPO', tradeoff: '实现简单但波动大' }],
          chosen: 'SAC-Lagrangian',
          reason: '依据资料室文件收敛更稳',
          sources: [imported.wikiRef],
        }) + '\nDOCUMENT_JSON>>>' };
      }
      return { tail: '<<<DOCUMENT_JSON\n' + JSON.stringify({ pass: true, note: '出处清晰可靠', checks: checkedOptions(['SAC-Lagrangian','PPO'],'SAC-Lagrangian 相比 PPO 在带约束控制上收敛更稳') }) + '\nDOCUMENT_JSON>>>' };
    },
  });

  docs.create(project, 'doc-1', 'survey', '对比算法');
  await docs.start('doc-1');
  assert.equal(docs.get('doc-1').status, 'waiting');
  assert.match(docs.get('doc-1').error, /出处/);

  docs.supply(project, 'doc-1', { note: '请参考资料室这份对比说明', files: [imported.relPath] });
  await docs.running('doc-1');
  // Wait for background resume promise if active
  for (let i = 0; i < 40 && docs.running('doc-1'); i++) await new Promise(r => setTimeout(r, 20));
  const done = docs.get('doc-1');
  assert.equal(done.status, 'done');
  assert.equal(published, true);
  assert.equal(done.userNotes.length, 1);
  assert.ok(prompts.some(p => p.includes('SAC-Lagrangian 相比 PPO')));
});

test('literature FloorTickets without an open full text go back to the asking floor instead of asking the person', async (t) => {
  const dir = tmpDir(t, 'ticket-mat-');
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project, { recursive: true });
  const localPaper = path.join(dir, 'private_paper.md');
  fs.writeFileSync(localPaper, '方法：使用双时间尺度奖励缩放；数据：1000 episodes；结果：刹车距离降至 0.42m。');
  const imported = importMaterial(project, localPaper);

  const floors = new FloorStore(path.join(dir, 'floors.json'));
  const [surveyId, researchId] = floors.add(project, [
    { template: 'survey', name: '调研层', goal: '调研方法' },
    { template: 'research', name: '研究层', goal: '跑实验' },
  ]);
  floors.assign(project, researchId, 'res-1');

  const litOrder = require('../src/literature-order');
  let deliveredText = '';
  const tickets = new FloorTickets({
    floors,
    research: () => ({ get: () => null }),
    changed: () => {},
    offices: {
      job: () => ({ provider: 'claude', model: 'haiku' }),
      draft: async () => ({
        job: { provider: 'claude', model: 'sonnet' },
        text: JSON.stringify({
          status: 'accept',
          reason: '去查这篇闭源 DOI 文献',
          steps: ['检索并摘录方法与实测结果'],
          sources: ['https://doi.org/10.1000/closed-paper'],
        }),
      }),
      call: async () => JSON.stringify({
        title: 'Private Brake Control Paper',
        authors: 'Test Author',
        year: '2026',
        method: '双时间尺度奖励缩放',
        data: '1000 episodes',
        result: '0.42m',
        relevance: '直接支持当前刹车任务',
        trust: '用户提供的本地全文',
        quote: '结果：刹车距离降至 0.42m。',
      }),
    },
    dispatch: async (folder, ticket) => {
      return litOrder.perform({
        folder,
        t: ticket,
        vault: null,
        offices: tickets.offices,
        allow: async () => true,
        offline: true,
      });
    },
  });
  tickets.receipt = (_folder, _from, ticket) => { deliveredText = ticket.result || ticket.decision; };

  const created = await tickets.request(project, 'res-1', {
    floor: surveyId,
    kind: 'literature',
    text: '查闭源论文的奖励缩放公式',
    why: '下一轮调整奖励权重',
  });
  // No open full text: the person is not asked to find the paper; the ticket goes back to the floor that asked, saying why.
  // Offline is retryable: it waits a minute by itself (nobody is asked), then goes back if it still cannot be read.
  assert.equal(Boolean(created.needsUser), false);
  const raw = tickets.all(project)[0];
  assert.equal(publicTicket(raw).needsMaterial, undefined);
  assert.equal(raw.status, 'asked');
  assert.ok(raw.retryAt);
  await tickets.retryDue(project, false, raw.retryAt + 1);
  assert.equal(raw.status, 'declined');
  assert.equal(raw.returned, true);
  assert.match(deliveredText, /先退回来/);
  assert.match(deliveredText, /没读到原文：https:\/\/doi\.org\/10\.1000\/closed-paper，离线时无法下载/);
  assert.match(deliveredText, /换个检索方向/);
  // An earlier version left such tickets waiting for the person: they are settled between the floors now.
  Object.assign(raw, { status: 'asked', needsUser: true, needsMaterial: true, returned: false });
  await tickets.settleWaiting(project);
  assert.equal(raw.status, 'declined');
  assert.equal(raw.needsUser, false);
  assert.equal(raw.returned, true);
  void imported;
});

test('floor-talk keeps ops routine floors in answer mode and blocks request creation', () => {
  const floor = { id: 'f-ops', level: 3, name: '运营层', template: 'ops', goal: '每周总结实验', routine: { note: '关注退步', reports: [] } };
  const prompt = floorTalk.floorPrompt({ projectName: 'proj', floor, view: null, open: [], userMessage: '总结一下最近情况' });
  assert.match(prompt, /例行运营巡检层/);
  assert.match(prompt, /关注退步/);
  const parsed = floorTalk.parseFloorOutput('<<<COORD_JSON\n{"action":"create_request","request_text":"新建需求","reply":"好"}\nCOORD_JSON>>>', [], floor);
  assert.equal(parsed.action, 'answer');
});

test('project B receives its bulletin attachment even when project A is open; only the native selection is imported', async t => {
  const dir = tmpDir(t), a = path.join(dir, 'a'), b = path.join(dir, 'b');
  fs.mkdirSync(a); fs.mkdirSync(b);
  const selected = path.join(dir, 'report.md');
  fs.writeFileSync(selected, '只给 B 的对照资料');
  const handlers = {}, picked = [];
  let chosen = selected;
  require('../src/floor-actions').register({
    handle: (name, action) => { handlers[name] = action; }, dataDir:dir, projectInfo:()=>({folder:a}),
    folderForProject:id=>id==='B' ? b : null, pickMaterial:async folder=>{ picked.push(folder); return chosen; },
    settings:{roles:{},notesVault:()=>null}, agents:()=>[], send(){}, notify(){},
  });
  const attach = handlers['floors:import-material'];
  const result = await attach({project:'B', filePath:path.join(dir,'unselected.md')});
  assert.equal(fs.readFileSync(path.join(b,result.relPath),'utf8'),'只给 B 的对照资料');
  assert.equal(fs.existsSync(path.join(a,'资料室')),false);
  await assert.rejects(attach({project:'removed'}),/找不到/);
  chosen = null;
  assert.deepEqual(await attach({filePath:selected}), {canceled:true});
  assert.deepEqual(picked,[b,a]);
});

test('an import after fifty name collisions returns the newly imported bytes and never replaces an older copy', t => {
  const root = tmpDir(t), project = path.join(root,'project'), dest = path.join(project,'资料室');
  fs.mkdirSync(dest,{recursive:true});
  for (let n=1; n<=50; n++) fs.writeFileSync(path.join(dest,'note' + (n===1?'':'-'+n) + '.md'),String(n));
  const source = path.join(root,'note.md');
  fs.writeFileSync(source,'另一份原文');
  const saved = importMaterial(project, source);
  assert.equal(fs.readFileSync(path.join(project,saved.relPath),'utf8'),'另一份原文');
  assert.equal(importMaterial(project,source).relPath,saved.relPath);
  assert.equal(fs.readFileSync(path.join(dest,'note-50.md'),'utf8'),'50');
  assert.equal(fs.readdirSync(dest).length,51);
});

test('a temporary literature outage has one automatic retry after reconnect, including across a restart', async t => {
  const project = tmpDir(t), file = path.join(project,'floors.json');
  let floors = new FloorStore(file), available = false, attempts = 0;
  const [survey,lab] = floors.add(project,[{template:'survey'},{template:'research'}]); floors.assign(project,lab,'req');
  const services = () => ({floors,changed(){},research:()=>({get:()=>null}),offices:{
    draft:async()=>({job:{},text:JSON.stringify({status:'accept',reason:'核对范围',steps:['查基线'],search:'baseline',limit:1})}),
    job:()=>({provider:'test'}),
  },dispatch:async()=>{ attempts++; if (!available) throw Object.assign(Error('全文检索超时'),{needsMaterial:true,retryable:true}); return '已找回原文'; }});
  let tickets = new FloorTickets(services());
  const {id} = await tickets.request(project,'req',{kind:'literature',floor:survey,text:'找原文',why:'核对基线'});
  let row = tickets.all(project).find(t=>t.id===id);
  assert.equal(row.needsUser,false);
  await tickets.retryDue(project,false,row.retryAt-1);
  await tickets.retryDue(project,true,row.retryAt+1);
  assert.equal(attempts,1);
  floors = new FloorStore(file); tickets = new FloorTickets(services());
  row=tickets.all(project)[0]; available=true;
  await tickets.retryDue(project,false,row.retryAt);
  await tickets.retryDue(project,false,Number.MAX_SAFE_INTEGER);
  assert.equal(attempts,2); assert.equal(row.status,'done');
});

test('a literature order preserves both the annotated arXiv source and the open PMLR original for its executor', async (t) => {
  const { sourceKey } = require('../src/research-evidence');
  const { openSource } = require('../src/literature-order');
  const written = 'https://arxiv.org/abs/1801.01290 （Haarnoja 等，SAC，ICML 2018。§5.2 只核对了摘要）';
  assert.equal(sourceKey(written), sourceKey('https://arxiv.org/abs/1801.01290'));   // the read paper now counts for this source
  assert.equal(openSource(written).url, 'https://arxiv.org/abs/1801.01290');

  const dir = tmpDir(t, 'ticket-src-');
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project, { recursive: true });
  const floors = new FloorStore(path.join(dir, 'floors.json'));
  const [surveyId] = floors.add(project, [{ template: 'survey', name: '调研层', goal: '调研方法' }]);
  floors.assign(project, surveyId, 'svy-1');
  const dispatched = [];
  const tickets = new FloorTickets({
    floors, research: () => ({ get: () => null }), changed: () => {},
    offices: {
      job: () => ({ provider: 'antigravity', model: 'gemini-4-hydrogen-low', level: 'light' }),
      draft: async () => ({ job: { provider: 'codex', model: 'gpt-6.3-astra' }, text: JSON.stringify({
        status: 'accept', reason: '读这两篇原文', steps: ['下载并摘录两篇原文'],
        sources: [written, 'https://proceedings.mlr.press/v80/haarnoja18b.html'], search: 'soft actor critic temperature', limit: 3 }) }),
    },
    dispatch: async (folder, ticket) => { dispatched.push(ticket); return '读到了'; },
  });
  tickets.receipt = () => {};
  const created = await tickets.request(project, 'svy-1', { floor: surveyId, kind: 'literature', text: '需补可打开的对照依据：' + written, why: '核对调研方向' });
  assert.notEqual(created.needsUser, true, 'the person is not asked while the executor can still fetch the papers');
  assert.equal(dispatched.length, 1);
  assert.deepEqual(dispatched[0].order.sources, ['https://arxiv.org/abs/1801.01290', 'https://proceedings.mlr.press/v80/haarnoja18b.html']);
  assert.equal(dispatched[0].runner.level, 'light');   // collecting goes to the fast, cheap seat
});

test('the survey reads an arXiv source written with words after its link', async () => {
  const { readSurveySource } = require('../src/literature-order');
  const seen = [];
  const pd = require('../src/public-document');
  const original = pd.readOfficial;
  pd.readOfficial = async url => { seen.push(url); return { text: '原文' }; };
  try {
    delete require.cache[require.resolve('../src/literature-order')];
    const fresh = require('../src/literature-order');
    assert.equal(await fresh.readSurveySource('https://arxiv.org/abs/1812.05905 （Soft Actor-Critic Algorithms and Applications。§5）'), '原文');
    assert.deepEqual(seen, ['https://arxiv.org/pdf/1812.05905']);
  } finally {
    pd.readOfficial = original;
    delete require.cache[require.resolve('../src/literature-order')];
    require('../src/literature-order');
  }
  void readSurveySource;
});

// 2026-12-03: a writing floor asked the research floor for baseline numbers and the lead stopped with "两间办公室仅提供了 ID".
function baselineFixture(t, reply) {
  const dir = tmpDir(t, 'ticket-brief-');
  const project = path.join(dir, 'proj');
  fs.mkdirSync(project, { recursive: true });
  const floors = new FloorStore(path.join(dir, 'floors.json'));
  const [lab, paper] = floors.add(project, [{ template: 'research', name: '研究层', goal: '刹车控制' }, { template: 'writing', name: '写作层', goal: '写论文' }]);
  floors.assign(project, lab, 'room-a');
  floors.assign(project, lab, 'room-b');
  floors.assign(project, paper, 'doc-1');
  const states = {
    'room-a': { request: 'room-a', goal: 'PPO 基线：在 brake-v1 上评估刹车距离', status: 'idle', confirmed: true, machine: 'm1',
      roadmap: { goal: '刹车距离降到 0.5m 以下', thresholds: [{ key: 'brake_m', op: '<=', target: 0.5 }], train: 'python train.py --env brake-v1', eval: 'python eval.py --episodes 100', notes: '' },
      protocol: { id: 'p-1', type: 'tita-braking-v1', trainingSeed: 7, evaluationSeed: 11, checkpoints: ['ckpt/base.pt'] },
      rounds: [{ n: 0, title: '基线', step: 'decided', run: { ok: true }, data: { metrics: { brake_m: 0.73 } }, trace: { seed: 7 }, checkpoint: 'ckpt/base.pt' }] },
    'room-b': { request: 'room-b', goal: 'SAC 对照', status: 'idle', confirmed: false, rounds: [] },
  };
  const prompts = [], dispatched = [];
  const tickets = new FloorTickets({
    floors, research: () => ({ get: (id) => states[id] || null }), changed: () => {}, handsOff: () => 'full',
    offices: { job: () => ({ provider: 'claude', model: 'haiku' }),
      draft: async (_kind, prompt) => { prompts.push(prompt); return { job: { provider: 'claude', model: 'sonnet' }, text: JSON.stringify(reply) }; } },
    dispatch: async (folder, ticket) => { dispatched.push(ticket); },
  });
  return { project, lab, tickets, prompts, dispatched };
}

test('a cross-floor order shows the lead each office\'s commands, protocol and measured rounds, not just its id', async (t) => {
  const f = baselineFixture(t, { status: 'accept', reason: '用基线办公室已批准的命令跑', room: 'room-a', steps: ['按 room-a 已批准命令跑 100 回合评测'] });
  const created = await f.tickets.request(f.project, 'doc-1', { floor: f.lab, kind: 'experiment', text: '提供基线实测结果', why: '写论文的实验表' });
  const prompt = f.prompts[0];
  for (const fact of ['PPO 基线', 'python train.py --env brake-v1', 'python eval.py --episodes 100', '"brake_m":0.73', '"trainingSeed":7', '写论文', '"room-b"'])
    assert.ok(prompt.includes(fact), 'the lead sees ' + fact);
  assert.notEqual(created.needsUser, true);
  assert.equal(f.dispatched.length, 1);
  assert.equal(f.dispatched[0].room, 'room-a');
});

test('an order the office records already answer is delivered from them; an invented number is not', async (t) => {
  const ok = baselineFixture(t, { status: 'accept', reason: '已有基线', room: 'room-a', steps: ['引用已有实测记录'], answer: '办公室 room-a 第 0 轮基线：brake_m = 0.73，种子 7' });
  const row = await ok.tickets.request(ok.project, 'doc-1', { floor: ok.lab, kind: 'data', text: '提供基线实测结果', why: '写论文的实验表' });
  const done = ok.tickets.all(ok.project).find((x) => x.id === row.id);
  assert.equal(done.status, 'done');
  assert.match(done.result, /0\.73/);
  assert.equal(ok.dispatched.length, 0);

  const made = baselineFixture(t, { status: 'accept', reason: '已有基线', room: 'room-a', steps: ['按 room-a 已批准命令跑 100 回合评测'], answer: 'brake_m = 0.41' });
  const row2 = await made.tickets.request(made.project, 'doc-1', { floor: made.lab, kind: 'experiment', text: '提供基线实测结果', why: '写论文的实验表' });
  assert.notEqual(made.tickets.all(made.project).find((x) => x.id === row2.id).status, 'done');
  assert.equal(made.dispatched.length, 1, 'an answer with a number not in the records goes on to a real run');
});

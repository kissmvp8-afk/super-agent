'use strict';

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
  assert.equal(prompts.at(-1).hasMaterialInCwd, true);
  assert.match(prompts.at(-1).prompt, /数据集在 \/data\/tita_v2/);
  assert.match(prompts.at(-1).prompt, /已附带参考图/);

  // User supplies extra notes and regenerates unconfirmed roadmap
  await research.retry('req-1', { note: '阈值改为 0.4m', regenRoadmap: true });
  await research.start('req-1');
  view = research.view('req-1');
  assert.equal(view.ask.kind, 'roadmap');
  assert.equal(view.userNotes.length, 2);
  assert.match(prompts.at(-1).prompt, /阈值改为 0\.4m/);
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
      return { tail: '<<<DOCUMENT_JSON\n' + JSON.stringify({ pass: true, note: '出处清晰可靠' }) + '\nDOCUMENT_JSON>>>' };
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

test('literature FloorTickets pause as needsMaterial when offline/missing open-access and resume after local file attachment', async (t) => {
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
  assert.equal(created.needsUser, true);
  assert.equal(created.needsMaterial, true);
  const raw = tickets.all(project)[0];
  assert.equal(publicTicket(raw).needsMaterial, true);
  assert.equal(raw.status, 'asked');

  // Now user imports local file and decides to resume the ticket
  await tickets.decide(project, { floor: surveyId, ticket: raw.id, approve: true, files: [imported.relPath] });
  assert.equal(raw.status, 'done');
  assert.equal(raw.needsMaterial, undefined);
  assert.match(deliveredText, /Private Brake Control Paper/);
});

test('floor-talk keeps ops routine floors in answer mode and blocks request creation', () => {
  const floor = { id: 'f-ops', level: 3, name: '运营层', template: 'ops', goal: '每周总结实验', routine: { note: '关注退步', reports: [] } };
  const prompt = floorTalk.floorPrompt({ projectName: 'proj', floor, view: null, open: [], userMessage: '总结一下最近情况' });
  assert.match(prompt, /例行运营巡检层/);
  assert.match(prompt, /关注退步/);
  const parsed = floorTalk.parseFloorOutput('<<<COORD_JSON\n{"action":"create_request","request_text":"新建需求","reply":"好"}\nCOORD_JSON>>>', [], floor);
  assert.equal(parsed.action, 'answer');
});

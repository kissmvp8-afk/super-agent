'use strict';
const { checkedOptions } = require('./survey-fixture');

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { EventEmitter } = require('node:events');

const { createZip } = require('../src/zip');
const paper = require('../src/paper');
const paperWork = require('../src/paper-work');
const { Documents } = require('../src/documents');
const { Machines } = require('../src/machine');
const { updateLiveMetrics } = require('../src/live-metrics');
const { runWithRelay } = require('../src/provider-relay');
const { writeProgressBrief, sanitizeText } = require('../src/progress-brief');
const { districtView } = require('../src/attention');
const { buildingBrief, experimentCard } = require('../src/neighborhood');
const { PhoneLink, projectId } = require('../src/phone');
const { register } = require('../src/floor-actions');

function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cap-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('desktop and phone sign the same paper revision once and keep confirmed work resumable', async t => {
  const dir = temp(t), folder = path.join(dir, 'project');
  fs.mkdirSync(folder);
  const handlers = new Map();
  const b = register({ dataDir: dir, projectInfo: () => ({ folder }), handle: (name, fn) => handlers.set(name, fn),
    settings: { roles: {}, projects: [], notesVault: () => null }, agents: () => [], send() {}, notify() {} });
  const [floor] = b.floors.add(folder, [{ template: 'writing' }]);
  const id = 'manuscript', receipt = 'review-edition-1';
  b.floors.assign(folder, floor, id);
  const old = { folder, request: id, goal: '测试文稿', template: 'writing', status: 'waiting',
    paper: { index: 0, sections: [{ title: '实验', body: '范围已经核对。', proof: {
      decision: 'REVIEW', identity: receipt, results: [{ decision: 'REVIEW', text: '范围已经核对。' }] } }] } };
  const resume = t.mock.method(b.documents, 'resume', () => Promise.resolve());
  b.documents.save(structuredClone(old));
  const desktop = (action, input) => handlers.get('floors:document')(id, action, input);
  await assert.rejects(b.confirmPaperEvidence(folder, id, 'old-edition'), { status: 409 });
  await assert.rejects(desktop('confirm-evidence', { identity: 'old-edition' }), { status: 409 });
  assert.equal(b.documents.get(id).paper.sections[0].signoff, undefined);
  assert.deepEqual(await b.confirmPaperEvidence(folder, id, receipt), { ok: true });
  let saved = b.documents.get(id);
  assert.equal(saved.status, 'running');
  assert.deepEqual(saved.paper.sections[0].signoff.clauses, ['范围已经核对。']);
  await assert.rejects(desktop('confirm-evidence'), /待.*核对|已经处理/);
  assert.equal(resume.mock.callCount(), 1);

  b.documents.save(structuredClone(old));
  saved = await desktop('confirm-evidence'); // the original desktop IPC omits an edition
  assert.ok(saved.paper.sections[0].signoff);
  await assert.rejects(b.confirmPaperEvidence(folder, id, receipt), { status: 409 });
  const blocked = structuredClone(old);
  blocked.paper.sections[0].proof.decision = 'BLOCK';
  b.documents.save(blocked);
  await assert.rejects(desktop('confirm-evidence', { identity: receipt }), /待.*核对|已经处理/);
  assert.equal(resume.mock.callCount(), 2);
});

function fakeChild(stdout, code = 0) {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = () => {};
  setImmediate(() => {
    if (stdout) child.stdout.emit('data', Buffer.from(stdout));
    child.emit('close', code);
  });
  return child;
}

test('1. Paper single-chapter revision skips untouched chapters, hot-switches template, and exports a valid Overleaf ZIP', async t => {
  const root = temp(t), folder = path.join(root, 'proj');
  fs.mkdirSync(folder);
  const paperRoot = path.join(root, 'papers');
  const calls = [];
  const evidence = {
    sources: ['测试资料：制动周报'],
    texts: { S1: '控制初速度后再测量制动距离，可明显减少误差。' },
    facts: { F1: '第 0 轮的距离为 0.45米', F2: '距离的验收门槛为 <= 0.5米' },
    factInfo: {
      F1: { type: 'measurement', request: 'r1', round: 0, key: 'distance', unit: '米' },
      F2: { type: 'threshold', key: 'distance', unit: '米', scope: '门槛' },
    },
    experiments: [{ name: '实测', thresholds: [{ key: 'distance', label: '距离', op: '<=', target: 0.5, unit: '米' }], rounds: [{ n: 0, metrics: { distance: 0.45 }, curves: { reward: [[0, 1], [10, 5]] } }] }],
    registers: [], executions: [], attempts: [],
  };

  const docs = new Documents({
    dir: path.join(root, 'docs'),
    paperRoot,
    who: author => ({ maker: 'claude', checker: author === 'claude' ? 'codex' : 'claude' }),
    context: () => '',
    manager: { context: () => '', deliver() {} },
    changed() {},
    paperEvidence: async () => evidence,
    paperSources: async () => evidence.texts,
    publish: async () => {},
    runAI: async (provider, prompt) => {
      const reviewing = prompt.includes('独立复核');
      const chapterMatch = prompt.match(/本章：([^\n]+)/);
      calls.push({ provider, reviewing, chapter: chapterMatch?.[1] });
      const payload = reviewing
        ? { pass: true, note: '原文支持该论断', sourceChecks: [{ id: 'S1', supported: true, evidence: '控制初速度后再测量制动距离' }] }
        : { body: prompt.includes('精简') ? '{{F2}}。{{F1}}。[[S1]]' : '{{F1}}。[[S1]]' };
      return { tail: '<<<CHAPTER_JSON\n' + JSON.stringify(payload) + '\nCHAPTER_JSON>>>' };
    },
  });

  docs.create(folder, 'p1', 'writing', '写一篇研究论文', { chapters: ['引言', '实验'], format: 'article' });
  await docs.start('p1');
  {
    const pending = docs.get('p1');
    await require('./paper-export-fixture').approve(pending);
    docs.save(pending);
    await docs.start('p1');
  }
  assert.equal(docs.get('p1').status, 'done');
  assert.equal(calls.length, 4); // 2 chapters * (draft + review)

  // Revise ONLY chapter 0 ('引言'); chapter 1 ('实验') must be skipped without re-invoking AI!
  calls.length = 0;
  const s = docs.get('p1');
  paperWork.reviseSection(s, 0, '请把引言写得更精简');
  docs.save(s);
  await docs.start('p1');
  {
    const pending = docs.get('p1');
    await require('./paper-export-fixture').approve(pending);
    docs.save(pending);
    await docs.start('p1');
  }
  assert.equal(docs.get('p1').status, 'done');
  assert.equal(calls.length, 2, 'only revised chapter drafted + reviewed; untouched chapter skipped');
  assert.deepEqual(calls.map(c => c.chapter), ['引言', '引言']);
  assert.match(docs.get('p1').paper.sections[0].body, /\{\{F2\}\}/);

  // Hot-switch template without calling AI
  const doneState = docs.get('p1');
  paperWork.reformat(doneState, 'ieee');
  const ieeeFiles = paper.filesFor(doneState);
  assert.match(ieeeFiles.get('main.tex'), /\\documentclass\[conference\]\{IEEEtran\}/);

  // Export valid Overleaf ZIP and verify with Python's zipfile module
  const zipInfo = paper.exportZip(paperRoot, doneState);
  assert.ok(fs.existsSync(zipInfo.file));
  assert.ok(!zipInfo.files.includes('bundle.json'));
  const listed = JSON.parse(execFileSync('python3', ['-c',
    'import zipfile, sys, json; z=zipfile.ZipFile(sys.argv[1]); assert z.testzip() is None; print(json.dumps(sorted(z.namelist())))',
    zipInfo.file]).toString());
  assert.ok(listed.includes('main.tex'));
  assert.ok(listed.includes('chapters/01.tex'));
  assert.ok(listed.includes('references.bib'));
  assert.throws(() => createZip([{ name: '../escape.txt', data: 'bad' }]), /不安全/);

  // The source resolver returns only missing texts. Rebuilding keeps material already in the current evidence.
  const modelCalls = calls.length;
  docs.paperSources = async () => ({});
  const rebuilt = await docs.rebuildPaper(folder, 'p1', { format: 'markdown' });
  assert.equal(rebuilt.paper.evidence.texts.S1, evidence.texts.S1);
  assert.equal(calls.length, modelCalls);
  // Evidence is fetched afresh. A withdrawn source cannot survive from the saved bundle.
  docs.paperEvidence = async () => ({ ...evidence, texts: {} });
  await assert.rejects(docs.rebuildPaper(folder, 'p1'));
  assert.equal(docs.get('p1').paper.bundle.revision, rebuilt.paper.bundle.revision);

  const reading = Promise.withResolvers(), release = Promise.withResolvers();
  docs.paperEvidence = async () => { reading.resolve(); await release.promise; return evidence; };
  const exportInProgress = docs.rebuildPaper(folder, 'p1');
  await reading.promise;
  const edit = docs.get('p1');
  paperWork.reviseSection(edit, 0, '保留刚改的这句话');
  docs.save(edit);
  release.resolve();
  await assert.rejects(exportInProgress, { status: 409 });
  assert.match(docs.get('p1').paper.sections[0].feedback, /保留刚改/);
});

test('2. Machine pre-flight check surfaces GPU/disk/Python health and live-metrics extracts trends & early-stop alerts', async () => {
  const machines = new Machines({
    spawnFn: () => fakeChild('ok\nDISK_KB=2097152\nGPU=NVIDIA RTX 4090, 512, 24576, 98\nPYTHON=NONE\n'),
  });
  const res = await machines.check({ kind: 'ssh', host: 'me@gpu', os: 'unix', folder: '/work', paid: true });
  assert.equal(res.ok, true);
  assert.equal(res.health.diskFreeGb, 2);
  assert.equal(res.health.gpu.name, 'NVIDIA RTX 4090');
  assert.equal(res.health.python, null);
  assert.equal(res.health.warnings.length, 3);
  assert.match(res.words, /RTX 4090/);
  assert.match(res.words, /磁盘剩余 2 GB/);

  // Backwards-compatible simple mock that only prints "ok"
  const simple = new Machines({ spawnFn: () => fakeChild('ok\n') });
  const simpleRes = await simple.check({ kind: 'ssh', host: 'me@gpu', os: 'unix', folder: '/work', paid: false });
  assert.equal(simpleRes.ok, true);
  assert.deepEqual(simpleRes.health.warnings, []);

  // Live training log parsing + deduplication + collapse & NaN detection
  let live = null;
  live = updateLiveMetrics(live, [
    'iter 10 | mean_reward: 5.0 | loss: 0.8',
    'iter 20 | mean_reward: 8.0 | loss: 0.6',
    'iter 30 | mean_reward: 10.0 | loss: 0.4',
    'iter 40 | mean_reward: 9.5 | loss: 0.35',
  ].join('\n'));
  assert.equal(live.series.mean_reward.length, 4);
  assert.equal(live.latest.mean_reward, 9.5);
  assert.equal(live.alert, null);

  // Overlapping tail with reward collapse across 4 consecutive points
  live = updateLiveMetrics(live, [
    'iter 40 | mean_reward: 9.5 | loss: 0.35',
    '{"step": 50, "mean_reward": 2.0, "loss": 1.2}',
    '{"step": 60, "mean_reward": 1.5, "loss": 1.5}',
    '{"step": 70, "mean_reward": 1.2, "loss": 1.8}',
    '{"step": 80, "mean_reward": 1.0, "loss": 2.1}',
  ].join('\n'));
  assert.equal(live.series.mean_reward.length, 8);
  assert.equal(live.alert?.kind, 'collapse');

  const oom = updateLiveMetrics(null, 'RuntimeError: CUDA out of memory. Tried to allocate 2.00 GiB');
  assert.equal(oom.alert?.kind, 'fatal');
});

test('3. Rate-limit auto-relay switches seamlessly while preserving independent reviewer and budget boundaries', async t => {
  const tried = [];
  const out = await runWithRelay({
    provider: 'codex',
    exclude: ['claude'], // author is claude: must NEVER relay review back to claude
    candidates: ['claude', 'deepseek', 'antigravity'],
    allow: pid => pid !== 'deepseek', // e.g., deepseek blocked by monthly budget cap
    run: async pid => {
      tried.push(pid);
      if (pid === 'codex') throw new Error('HTTP 429 Too Many Requests: rate limit reached');
      return 'ok-from-' + pid;
    },
  });
  assert.deepEqual(tried, ['codex', 'antigravity']);
  assert.equal(out.provider, 'antigravity');
  assert.deepEqual(out.relayed, { from: 'codex', to: 'antigravity' });

  // End-to-end inside Documents: codex review hits 429 -> relays to antigravity -> completes cleanly
  const root = temp(t);
  const docs = new Documents({
    dir: path.join(root, 'docs'),
    who: () => ({ maker: 'claude', checker: 'codex' }),
    relay: ({ exclude }) => ({ candidates: ['claude', 'codex', 'antigravity'].filter(x => !exclude.includes(x)), allow: () => true }),
    context: () => '',
    manager: { context: () => '', deliver() {} },
    changed() {},
    publish: async () => {},
    runAI: async pid => {
      if (pid === 'codex') throw new Error('429 usage limit reached');
      const obj = pid === 'claude'
        ? { options: [{ title: '甲', tradeoff: '快' }, { title: '乙', tradeoff: '稳' }], chosen: '甲', reason: '合适', sources: ['资料A'] }
        : { pass: true, note: '两方案有出处', checks: checkedOptions(['甲','乙'],'方法甲偏重速度，方法乙偏重稳定性') };
      return { tail: '<<<DOCUMENT_JSON\n' + JSON.stringify(obj) + '\nDOCUMENT_JSON>>>' };
    },
  });
  fs.writeFileSync(path.join(root,'资料A.md'),'方法甲偏重速度，方法乙偏重稳定性。');
  docs.create(root, 's1', 'survey', '调研制动方案');
  await docs.start('s1');
  const final = docs.get('s1');
  assert.equal(final.status, 'done');
  assert.equal(final.author, 'claude');
  assert.equal(final.reviewer, 'antigravity');
  assert.equal(final.relays.length, 1);
  assert.equal(final.relays[0].from, 'codex');
  assert.equal(final.relays[0].to, 'antigravity');
});

test('4. Mobile endpoints handle paper-confirm, expert-draft, and research-stop safely without leaking paths', async t => {
  const root = temp(t), folder = path.join(root, 'project-a');
  fs.mkdirSync(folder);
  const pid = projectId(folder);

  // Verify districtView emits paper-proof, expert-draft, and patrol as mobile:true with zero paths
  const brief = buildingBrief({
    floors: [{ id: 'f3', level: 3, name: '写作层', template: 'writing', state: 'active', requests: ['doc1'] }],
    views: [{ id: 'doc1', text: '写论文', words: '等你核对' }],
    document: () => ({
      status: 'waiting',
      paper: {
        index: 0,
        sections: [{ title: '实验', body: '正文', proof: { decision: 'REVIEW', identity: 'id-abc', results: [{ decision: 'REVIEW', reason: '无法自动核实', text: '我们在真实地面也进行了测试。' }] } }],
      },
    }),
    research: () => null,
    running: () => false,
  });
  const dist = districtView([{ folder, name: 'tita', brief, items: [] }], {
    expertDrafts: [{ id: 'exp-1', name: '强化学习专家', triggers: ['Isaac Lab'], checks: [{ level: 'must', text: '多随机种子' }] }],
    patrol: [{ key: 'train:r1:job1', text: '「训练」的训练已超过 3 分钟没有心跳', folder, request: 'r1' }],
  });
  const kinds = Object.fromEntries(dist.items.map(i => [i.kind, i]));
  assert.equal(kinds['paper-proof'].mobile, true);
  assert.equal(kinds['paper-proof'].identity, 'id-abc');
  assert.equal(kinds['expert-draft'].mobile, true);
  assert.equal(kinds.patrol.mobile, true);
  assert.ok(!JSON.stringify(dist).includes(folder), 'no filesystem paths leaked to district projection');

  // Verify experimentCard includes live metrics without paths
  const expCard = experimentCard({
    request: 'r1', goal: '优化刹车', status: 'running',
    rounds: [{ n: 1, title: '调参', step: 'run', run: { phase: '训练', live: { latest: { reward: 4.2 }, series: { reward: [[1, 1], [2, 4.2]] }, alert: null } } }],
  });
  assert.equal(expCard.live.latest.reward, 4.2);

  // Verify PhoneLink routes for paper-confirm (allowStart gated), expert-draft, and research-stop (always allowed)
  const calls = [];
  const link = new PhoneLink({
    // a fixed LAN address, so the test does not depend on the machine it runs on having a network
    interfaces: { en0: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }] },
    dataDir: root,
    allowStart: false,
    actions: {
      appState: async () => ({ project: { folder } }),
      folderFor: async id => (id === pid ? folder : null),
      ownsRequest: async () => true,
      confirmPaperEvidence: async (f, r, id) => { calls.push(['paper-confirm', f, r, id]); },
      decideExpertDraft: async (d, k) => { calls.push(['expert-draft', d, k]); },
      stopResearch: async (f, r) => { calls.push(['research-stop', f, r]); },
    },
  });
  const { port } = await link.start(0, '127.0.0.1');
  t.after(() => link.stop());
  const code = new URL(link.pairing().url).hash.slice('#pair='.length);
  const paired = await (await fetch(`http://127.0.0.1:${port}/api/pair`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code, name: '测试手机' }),
  })).json();
  const token = paired.token;
  const post = async (name, body) => {
    const r = await fetch(`http://127.0.0.1:${port}/api/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: 'Bearer ' + token },
      body: JSON.stringify(body),
    });
    return { status: r.status, body: await r.json() };
  };

  // allowStart is false -> paper-confirm blocked (403), but research-stop & expert-draft succeed!
  assert.equal((await post('paper-confirm', { project: pid, request: 'doc1', identity: 'id-abc' })).status, 403);
  assert.equal((await post('research-stop', { project: pid, request: 'r1' })).status, 200);
  assert.equal((await post('expert-draft', { draft: 'exp-1', keep: true })).status, 200);
  link.allowStart = true;
  assert.equal((await post('paper-confirm', { project: pid, request: 'doc1', identity: 'id-abc' })).status, 200);
  assert.deepEqual(calls.map(c => c[0]), ['research-stop', 'expert-draft', 'paper-confirm']);
});

test('5. Progress brief exports a sanitized, self-contained HTML report with SVG charts and zero path/secret leaks', async t => {
  const root = temp(t);
  assert.equal(sanitizeText('见 /Users/alice/secret/run.py 和 sk-1234567890abcdef'), '见 <本地路径> 和 <已脱敏密钥>');
  const out = writeProgressBrief(root, 'req-42', {
    projectName: 'tita-brake',
    floorName: '研究层',
    goal: '把刹车距离压到 0.5 米以内 <script>alert(1)</script>',
    survey: { chosen: '调整阻尼奖励', reason: '仿真可控', sources: ['制动周报 /home/alice/notes.md'] },
    best: 1,
    cycles: [{ n: 1, rounds: [0, 1], best: { round: 1 } }],
    state: {
      status: 'done',
      roadmap: {
        thresholds: [{ key: 'distance', label: '刹车距离', op: '<=', target: 0.5, unit: '米' }],
        train: 'python /Users/alice/tita/train.py --key sk-abcdef1234567890',
        eval: 'python eval.py',
      },
      rounds: [
        { n: 0, title: '基线', data: { metrics: { distance: 0.82 }, curves: { reward: [[0, 1], [10, 4]] } }, conclusion: { text: '基线偏长' } },
        { n: 1, title: '增加阻尼项', data: { metrics: { distance: 0.43 }, curves: { reward: [[0, 2], [10, 9]] } }, verdict: [{ key: 'distance', pass: true }], trace: { commit: 'abcdef123456', seed: 42 }, conclusion: { text: '达标' } },
      ],
    },
  });
  const html = fs.readFileSync(out.file, 'utf8');
  assert.match(html, /<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
  assert.match(html, /0\.43米/);
  assert.match(html, /已达标/);
  assert.doesNotMatch(html, /<script>alert\(1\)<\/script>/);
  assert.doesNotMatch(html, /\/Users\/alice/);
  assert.doesNotMatch(html, /\/home\/alice/);
  assert.doesNotMatch(html, /sk-abcdef1234567890/);
});

test('a reviewer that ends without its report hands the step to another AI instead of leaving it stuck', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-noreport-'));
  const docs = new Documents({
    dir: path.join(root, 'docs'),
    who: () => ({ maker: 'claude', checker: 'antigravity' }),
    relay: ({ exclude }) => ({ candidates: ['antigravity', 'codex', 'claude'].filter(x => !exclude.includes(x)), allow: () => true }),
    context: () => '',
    manager: { context: () => '', deliver() {} },
    changed() {},
    publish: async () => {},
    runAI: async pid => {
      if (pid === 'antigravity') return { output: '我先用命令查一下版本号', tail: '我先用命令查一下版本号' };   // stopped before answering
      const obj = pid === 'claude'
        ? { options: [{ title: '甲', tradeoff: '快' }, { title: '乙', tradeoff: '稳' }], chosen: '甲', reason: '合适', sources: ['资料A'] }
        : { pass: true, note: '两方案有出处', checks: checkedOptions(['甲','乙'],'方法甲偏重速度，方法乙偏重稳定性') };
      return { tail: '<<<DOCUMENT_JSON\n' + JSON.stringify(obj) + '\nDOCUMENT_JSON>>>' };
    },
  });
  try {
    fs.writeFileSync(path.join(root,'资料A.md'),'方法甲偏重速度，方法乙偏重稳定性。');
    docs.create(root, 's1', 'survey', '调研制动方案');
    await docs.start('s1');
    const final = docs.get('s1');
    assert.equal(final.status, 'done');
    assert.equal(final.author, 'claude');
    assert.equal(final.reviewer, 'codex');   // never the author: independence still holds
    assert.equal(final.relays.length, 1);
    assert.equal(final.relays[0].from, 'antigravity');
    assert.match(final.relays[0].reason, /没有交回完整报告/);
    assert.match(final.relays[0].detail, /查一下版本号/);
    assert.ok(final.runStartedAt <= final.relays[0].at);
  } finally { fs.rmSync(root, { recursive: true, force: true }); }
});

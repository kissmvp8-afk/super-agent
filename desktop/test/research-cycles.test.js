'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const direction = require('../src/research-cycles');
const { Research, nextAction, judge, MARKS } = require('../src/research');
const { writeExperiment } = require('../src/obsidian');
const { readMetrics } = require('../src/machine');

const threshold = { key: 'brake', label: '刹车距离', op: '<=', target: 0.5, unit: '米' };
const round = (n, brake) => ({
  n, title: '测量', plan: { title: '测量', what: '测刹车距离' }, step: 'decided', run: { ok: true },
  verdict: judge([threshold], { brake }), data: { metrics: { brake }, curves: {} }, critiques: 0, problems: [],
  change: { by: 'claude', summary: '改了参数' },
  conclusion: { by: 'claude', text: '完成测量', options: [{ title: '再试', what: '再试一次' }], recommended: 0 },
});
const stateFor = (...values) => ({ request: 'research1', folder: '/example', goal: '刹车', confirmed: true,
  machine: 'gpu', status: 'idle', autoRounds: 0, sinceUser: 0,
  roadmap: { goal: '刹车', train: 'train', eval: 'eval', thresholds: [threshold] }, rounds: values.map((v,i) => round(i,v)) });
const proposal = { kind: 'survey', floor: 'survey1', reason: '现有奖励改动没有改善', question: '寻找高速防滑方法' };
const review = () => ({ planner: 'claude', critic: 'antigravity', standIn: false, items: [
  { id: 'i1', point: '下一步', reason: '现有文献值得重看', stance: 'disagree', reply: 'reject',
    replyReason: '先看训练方法', key: true, choice: null },
] });
function engine(t, manager, notes = async () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-pivot-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return new Research({ dir, manager: { context: () => '', ...manager }, notes,
    who: () => ({maker: 'claude', checker: 'codex'}), machineStore: { get: () => ({ id: 'gpu', name: 'GPU' }), list: () => [] },
    runAI: async () => MARKS.critique[0] + '\n{"verdict":"ok","problems":[]}\n' + MARKS.critique[1] });
}
test('directional checks use measured evidence, separate technical faults, and respect floor settings', () => {
  const s = stateFor(0.55,0.551,0.55);
  assert.equal(direction.signal(s).rule, 'plateau');
  assert.equal(direction.signal(stateFor(0.7,0.6,0.55)), null);
  assert.equal(direction.signal(stateFor(1.9)).rule, 'far');
  assert.equal(direction.signal({...stateFor(0.55,0.55), pivotSettings: { rounds: 2 }}).rule, 'plateau');
  assert.throws(() => direction.settings({rounds: 1}), /连续/);
  const newest = s.rounds.at(-1);
  for (const step of ['stuck','run']) { newest.step = step; assert.equal(direction.signal(s), null); }
  newest.step = 'decided'; newest.run.ok = false; assert.equal(direction.signal(s), null);
  newest.run.ok = true; newest.data.metrics = {}; assert.equal(direction.signal(s), null);
  const grouped = stateFor(0.9,0.8,0.7);
  grouped.protocol = {id: 'p'};
  for (const r of grouped.rounds) r.coverage = { protocol:'p', planned:2, counts:{passed:1,below:1},
    rows:[{checkpoint:'high-speed',initial:1,mode:'S',status:'below'}] };
  assert.equal(direction.signal(grouped).rule, 'same-group');
  for (const status of ['missing','unrun','error']) {
    grouped.rounds.at(-1).coverage = { protocol:'p', planned:2, counts:{passed:0,below:0}, rows:[{checkpoint:'high-speed',initial:1,mode:'S',status}] };
    assert.equal(direction.signal(grouped), null);
  }
  for (const r of grouped.rounds) r.mustAssessments = [{attempt:'attempt'+r.n,items:['评估种子须独立']}];
  assert.equal(direction.signal(grouped).rule, 'same-must');
  grouped.rounds[1].mustAssessments[0].items = [];
  assert.equal(direction.signal(grouped), null);
});
test('one paid judgement per light across restart, one human decision per item, resume only after the matched handoff', async t => {
  const calls = [], transfers = [];
  const alt = { ...proposal, question:'寻找低摩擦路面的对照试验' };
  const vault = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-cycle-vault-'));
  t.after(() => fs.rmSync(vault, {recursive:true,force:true}));
  const e = engine(t, {
    async judgePivot(s,p) { calls.push(p.id); return { verdict:proposal, review:review(), choices:{i1:alt} }; },
    async reopenPivot(s,p) { transfers.push(p.verdict.question); return {floor:'survey1',request:'supplement1'}; },
  }, async (_,r,s) => writeExperiment(vault,{project:'tita',title:'刹车',state:s,round:r}));
  const state = stateFor(0.7, 0.551, 0.55, 0.552);
  state.rounds[0].imported=true;
  state.rounds[2].checkpoint='weights/round2.pt'; state.rounds[2].config='cfg/round2.yaml';
  state.rounds.at(-1).step='critique';
  e.save(state);
  await e.start(state.request);
  const p = e.get(state.request).pivot;
  assert.equal(p.rule, 'plateau'); assert.equal(p.status,'asked');
  await e.start(state.request); assert.equal(calls.length,1);
  await assert.rejects(e.decidePivot(state.request,p.id,true),/分歧/);
  await e.resolvePivotReview(state.request,'i1','critic');
  await assert.rejects(e.resolvePivotReview(state.request,'i1','planner'),{status:409});
  await e.decidePivot(state.request,p.id,true);
  await assert.rejects(e.decidePivot(state.request,p.id,true),{status:409});
  assert.deepEqual(transfers,[alt.question]);
  assert.equal(nextAction(e.get(state.request)).ask, 'transfer');
  await e.start(state.request);
  assert.equal(e.get(state.request).rounds.length,4);
  assert.equal(e.resumePivot(state.request,'wrong','别的补单'), false);
  assert.equal(e.resumePivot(state.request,p.id,'低摩擦下分段减速'), true);
  await e.start(state.request);
  const out = e.get(state.request);
  assert.deepEqual(out.cycles.map(c=>[c.n,c.rounds,c.best?.round]), [[0,[0],0],[1,[1,2,3],2],[2,[],undefined]]);
  assert.ok(Math.abs(out.cycles[1].best.gap.brake-0.05)<1e-12);
  assert.equal(out.cycles[2].review.items[0].choice,'critic');
  assert.match(out.roadmap.notes,/第 2 个大循环，接着第 2 轮的最好结果/);
  assert.match(out.roadmap.notes,/低摩擦下分段减速/);
  assert.equal(out.cycleResume.checkpoint,'weights/round2.pt');
  assert.equal(out.ask.kind,'roadmap'); // the original command did not authorize consuming a different checkpoint
  assert.equal(e.resumePivot(state.request,p.id,'重复回调'), false);
  const note = fs.readFileSync(path.join(vault,'Super Agent','tita','实验日志','刹车','路线图.md'),'utf8');
  assert.match(note,/第 2 个大循环/); assert.match(note,/现有文献值得重看/);
  assert.equal(calls.length,1);
});
test('a room pivot with an explicitly recorded single-provider review sends one reminder and leaves the floor in place', async t => {
  const notices=[];
  const verdict={kind:'room',room:'temperature',floor:null,reason:'共享熵系数影响两组',question:'请测固定温度基线'};
  const e=engine(t,{judgePivot:async()=>({verdict,review:{planner:'codex',critic:'codex',standIn:false,selfReview:true,items:[]}}),
    roomPivot:(s,p)=>notices.push([s.request,p.verdict.room,p.verdict.question]),
    reopenPivot:()=>assert.fail('room messages must not reopen a floor')});
  const s=stateFor(0.55,0.55,0.55);s.rounds.at(-1).step='critique';e.save(s);
  await e.start(s.request);
  const p=e.get(s.request).pivot;
  assert.equal(p.verdict.kind,'room');assert.equal(notices.length,0);
  await e.decidePivot(s.request,p.id,true);
  await assert.rejects(e.decidePivot(s.request,p.id,true),{status:409});
  await e.start(s.request);
  assert.deepEqual(notices,[[s.request,'temperature','请测固定温度基线']]);
});
test('declining preserves the ordinary choice and a restart during judgement never spends a second call', async t => {
  let calls=0;
  const e=engine(t,{ judgePivot: async () => { calls++; throw Error('no spending'); } });
  const s=stateFor(0.55,0.55,0.55);
  s.rounds.at(-1).step='critique'; e.save(s);
  await e.start(s.request);
  let p=e.get(s.request).pivot;
  assert.equal(p.status,'asked'); assert.equal(p.verdict,null);
  await e.decidePivot(s.request,p.id,false); await e.start(s.request);
  let out=e.get(s.request);
  assert.equal(out.rounds.at(-1).pivotDecision,'用户选择继续');
  assert.equal(out.ask.kind,'choose'); assert.equal(calls,1);
  out.pivot.status='judging'; e.save(out);
  await e.start(s.request); p=e.get(s.request).pivot;
  assert.equal(p.status,'asked'); assert.match(p.words,/中断/); assert.equal(calls,1);
});
test('only safe round-specific artifact references are accepted from the evaluation file', () => {
  assert.equal(readMetrics('{"metrics":{"x":1},"checkpoint":"runs/2.pt"}').checkpoint,'runs/2.pt');
  assert.equal(readMetrics('{"metrics":{"x":1},"checkpoint":"../2.pt","config":"private.pem"}').checkpoint,undefined);
  assert.equal(readMetrics('{"metrics":{"x":1},"config":"private.pem"}').config,undefined);
});
test('first training in the new cycle restores the best configuration and opens that checkpoint on the selected machine', async t => {
  const { Workspace } = require('../src/workspace');
  const { Machines } = require('../src/machine');
  const root = fs.mkdtempSync(path.join(os.tmpdir(),'sa-real-checkpoint-'));
  t.after(() => fs.rmSync(root,{recursive:true,force:true}));
  const folder = path.join(root,'project');
  fs.mkdirSync(folder);
  fs.writeFileSync(path.join(folder,'config.yaml'),'gain: 1\n');
  const ws = Workspace.for(root,'work');
  await ws.create(folder);
  fs.writeFileSync(path.join(ws.files,'config.yaml'),'gain: 2\n');
  const selected = await ws.commit('best');
  fs.writeFileSync(path.join(ws.files,'config.yaml'),'gain: 3\n');
  const last = await ws.commit('latest');
  fs.writeFileSync(path.join(ws.files,'best.pt'),'round two weights');
  const machine = { id:'gpu',kind:'local',name:'gpu' };
  let command;
  const e = new Research({dir:path.join(root,'research'),who:()=>({maker:'claude',checker:'codex'}),workspaceFor:()=>ws,
    machineStore:{get:()=>machine},machines:{
      claim:()=>true,release:()=>{},send:async()=>{},
      reference: Machines.prototype.reference, async start(_,job) { command=job.commands[0].command; return {token:job.token,folder:ws.files,dir:'job'}; },
      status: async()=>({done:true,exits:{train:0,eval:0},tail:''}),metrics:async()=>({metrics:{brake:0.49},curves:{}}),
    },runAI:async(_,prompt,{cwd})=>{
      assert.match(prompt,/第 2 个大循环/);
      assert.equal(fs.readFileSync(path.join(cwd,'config.yaml'),'utf8'),'gain: 2\n');
      return MARKS.change[0]+'\n{"summary":"接续配置"}\n'+MARKS.change[1];
    }});
  const s=stateFor(0.7,0.55,0.56);
  s.folder=folder; s.lastSent=last; s.roadmap.train='train --from {checkpoint} --config {config}';
  s.cycleResume={n:1,commit:selected,checkpoint:'best.pt',config:'config.yaml',machine:'gpu'};
  s.cycleStarts=[{n:2, reason:'补单',pivot:'light'}];
  e._begin(s,{n:3,plan:{title:'第 2 个大循环',what:'低摩擦下分段减速'},auto:false});
  const signal=new AbortController().signal;
  await e._change(s,signal);
  await e._run(s,machine,signal);
  assert.ok(command.includes(path.join(ws.files,'best.pt'))); assert.ok(command.includes(path.join(ws.files,'config.yaml')));
  assert.equal(s.rounds.at(-1).data.metrics.brake,0.49);
  assert.equal(fs.readFileSync(path.join(folder,'config.yaml'),'utf8'),'gain: 1\n');
});
test('a failed transfer is visible, retries are bounded, and a retry after lost acknowledgement does not duplicate the ticket', async t => {
  const tickets = new Set(), calls = [];
  let connected = false;
  const e = engine(t, { async reopenPivot(_,p) {
    calls.push(p.id);
    tickets.add(p.id); // durable lower-floor insert, then the connection drops before the receipt
    if (!connected) throw Error('offline');
    return {floor:'survey1',request:'ticket1'};
  } });
  e.pollMs = 1;
  const s = stateFor(0.55,0.55,0.55);
  s.pivot = {id:'light',rule:'plateau',status:'asked',words:'停滞',verdict:proposal,review:null};
  e.save(s);
  await e.decidePivot(s.request,'light',true);
  let out = e.get(s.request);
  assert.equal(calls.length,2); assert.equal(out.pivot.status,'accepted');
  assert.equal(nextAction(out).ask,'stuck'); assert.match(out.ask.words,/补单还没有送达/);
  assert.equal(out.rounds.at(-1).step,'decided');
  await e.recoverPivot(s.request); assert.equal(calls.length,2);
  await assert.rejects(e.decidePivot(s.request,'light',true),{status:409});
  connected = true;
  await Promise.all([e.retry(s.request),e.recoverPivot(s.request)]);
  out = e.get(s.request);
  assert.equal(tickets.size,1); assert.equal(calls.length,3);
  assert.equal(out.pivotTransfer.request,'ticket1'); assert.equal(out.ask.kind,'transfer');
});
test('a partial or outdated manifest cannot beat a full round or supply its checkpoint to a new cycle', t => {
  const e = engine(t,{});
  const s = stateFor(0.55, 0.20, 0.10);
  s.protocol={type:'groups', id:'v1', groups:Array.from({length:20},(_,i)=>'group'+i)};
  const batch=(protocol,passed,below)=>({protocol,planned:20,counts:{passed,below,missing:20-passed-below},
    rows:s.protocol.groups.map((checkpoint,i)=>({ checkpoint, initial:null, mode:null, chosen:i<passed+below?'attempt':null,
      status:i<passed?'passed':i<passed+below?'below':'missing' })) });
  s.rounds[0].coverage=batch('v1',19,1);
  s.rounds[1].coverage=batch('v1',1,0);
  s.rounds[2].coverage=batch('old',20,0);
  for(const r of s.rounds) r.checkpoint='round'+r.n+'.pt';
  assert.equal(direction.cycles(s)[0].best.round,0);
  assert.ok(Math.abs(direction.cycles(s)[0].best.gap.brake-0.05)<1e-12);
  assert.equal(direction.cycles({...s,rounds:s.rounds.slice(1)})[0].best,null);
  s.pivot={ id:'p1',status:'accepted',rule:'same-group',words:'待补单',verdict:proposal,review:null };
  s.pivotTransfer={id:'p1',floor:'survey1'}; e.save(s);
  e.resumePivot(s.request,'p1','新结论');
  assert.equal(e.get(s.request).cycleResume.checkpoint,'round0.pt');
  assert.equal(e.get(s.request).rounds[1].data.metrics.brake,0.20);
});

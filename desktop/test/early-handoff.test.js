'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const { FloorStore } = require('../src/floors');
const { EarlyHandoff, context } = require('../src/early-handoff');
const { topicManager, topicPlan } = require('../src/research-topic');
const { nextAction, best, normalizeRoadmap } = require('../src/research');
const paper = require('../src/paper');
const work = require('../src/paper-work');
const { parseCoordinatorOutput } = require('../src/coordinator');

const signal = new AbortController().signal;
const offer = { fixed: '使用甲数据集', changing: '还在核对采集许可', start: '拟路线图' };
const roadmap = () => normalizeRoadmap({ goal: '比较误差', datasets: ['A'], train: 'train', eval: 'eval',
  thresholds: [{ key:'error', op:'<=', target:1 }] });
const keep = id => ({id, action:'keep'});

async function setup(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), '接力-'));
  t.after(() => fs.rmSync(folder,{recursive:true,force:true}));
  const file = path.join(folder,'floors.json');
  const states = {}, starts = [], resumed = [], calls = [], answers = [], stop = [];
  const engine = {
    peek:id => states[id], save:s => { states[s.request] = s; },
    resting:() => false, resume:(id,ready) => { if (ready()) resumed.push(id); },
  };
  const app = { folder, states, starts, resumed, calls, answers, stop, engine };
  function boot() {
    const floors = new FloorStore(file);
    const topics = topicManager({ floors, notify() {}, backend:() => ({
      request: async op => op === 'request.list' ? [] : ['q1','q2','q3'].map(id => ({ id })),
    }), startFloor: async (folder,f,{id:request,text:goal}) => {
      starts.push(request);
      const s = states[request] = {folder, request, goal, status:'idle'};
      if (f.template === 'research') Object.assign(s,{rounds:[],confirmed:false});
      if (f.template === 'writing') work.configure(s,{chapters:['引言','方法','结果']});
    }});
    const early = new EarlyHandoff({ floors, advance:topics.advance, engine:() => engine,
      ask: async (_,prompt) => { calls.push(prompt); assert.ok(answers.length,'意外调用核对'); return JSON.stringify(answers.shift()); },
      reopen:work.reopen, validate:normalizeRoadmap, stop:(_,id) => stop.push(id), changed() {} });
    Object.assign(app,{ early, floors, topics, boot });
  }
  boot();
  await app.topics.confirm(folder,topicPlan('比较误差并写成论文'));
  app.list = () => app.floors.data.projects[folder].floors;
  app.give = async (s,value) => { app.early.record(s,value,s.draft); await app.early.deliver(s); };
  app.finish = async (f,text,pkg=null) => {
    const next = app.floors.finish(folder,f.id,pkg,text);
    app.early.delivered(folder,f);
    await app.topics.advance(folder);
    return next;
  };
  return app;
}

test('调研先交，研究先拟，定稿只增加复核记录时不再问 AI，也不开写作层',async t => {
  const a = await setup(t), [survey,lab,writing] = a.list();
  const s = a.states.q1;
  s.draft = {chosen:'甲', options:[{title:'甲'}],reason:'许可齐全',sources:['报告']};
  await a.give(s,offer);
  assert.equal(survey.state,'active');
  assert.equal(survey.handoff,'');
  assert.ok(!survey.package);
  const r = a.states.q2;
  await a.early.sync(r,signal);
  assert.match(r.stairs,/初步结论/);
  r.roadmap = roadmap();
  assert.equal(nextAction(r).kind,'early-wait');
  assert.throws(()=>a.floors.finish(a.folder,lab.id),/核对/);
  assert.equal(await a.finish(survey,'甲，已核对原文',{...s.draft,checks:[{}]}),null);
  assert.ok(a.resumed.includes('q2'));
  await a.early.sync(r,signal);
  assert.equal(nextAction(r).ask,'roadmap');
  assert.doesNotMatch(r.stairs,/初步结论/);
  assert.equal(writing.state,'shell');
  assert.equal(a.calls.length,0);
  assert.deepEqual(a.starts,['q1','q2']);
});

test('数据集换了只改原稿和确认卡，实验不删，作废轮不能获选或进论文',async t => {
  const a = await setup(t), [survey,lab,w] = a.list();
  await a.give(a.states.q1,offer);
  const r = a.states.q2;
  await a.early.sync(r,signal);
  r.roadmap = roadmap(); r.confirmed = true;
  r.rounds = [{n:0,step:'decided',verdict:[],data:{metrics:{error:0.12345}},title:'甲'}];
  assert.equal(best(r).n,0);
  await a.finish(survey,'改用乙');
  a.answers.push({items:[
    {id:'roadmap',action:'edit',patch:{datasets:['B']},reason:'采集许可改变'},
    {id:0,action:'discard',reason:'甲数据集不再可用'}],changes:['数据集从甲改成乙'],summary:'换用乙数据集，评估脚本不用改'});
  await a.early.sync(r,signal);
  assert.equal(r.confirmed,false);
  assert.deepEqual(r.reconfirm,['数据集从甲改成乙']);
  assert.deepEqual(r.roadmap.datasets,['B']);
  assert.equal(r.roadmap.eval,'eval');
  assert.equal(r.rounds[0].basisChanged,'甲数据集不再可用');
  assert.equal(best(r),null);
  assert.equal(nextAction(r).ask,'roadmap');
  r.status='done';
  await a.finish(lab,'正式结果');
  const data = paper.evidence(a.floors,a.folder,w.id,{ get:()=>r });
  assert.doesNotMatch(JSON.stringify(data),/0\.12345/);
  assert.equal(a.calls.length,1);
});

test('研究分方向先交，写作仅退回受影响的章，保留独立复核和原稿',async t => {
  const a = await setup(t), [survey,lab,w] = a.list();
  lab.requests.push('other');
  lab.roomMeta={q2:{direction:'基线'},other:{direction:'对照'}};
  await a.finish(survey,'甲');
  await a.give(a.states.q2,{...offer,start:'准备引言和方法'});
  const s = a.states.q3;
  a.answers.push({items:[],ready:[1,2]});
  await a.early.sync(s,signal);
  assert.match(context(s),/基线/);
  assert.deepEqual(s.early.ready,[1,2]);
  assert.equal(lab.state,'active');
  assert.throws(()=>a.floors.finish(a.folder,w.id),/初步/);
  for (const c of s.paper.sections.slice(0,2)) Object.assign(c,{body:c.title+'正文',author:'甲',reviewer:'乙'});
  const first = structuredClone(s.paper.sections[0]);
  lab.deliveries = {q2:{text:'方案一'},other:{text:'对照二'}};
  await a.finish(lab,'综合后换了方法');
  a.answers.push({items:[keep(1),{id:2,action:'edit',reason:'改用对照二'}],ready:[2,3],summary:'只改方法章节'});
  await a.early.sync(s,signal);
  assert.deepEqual(s.paper.sections[0],first);
  assert.equal(s.paper.sections[1].previousBody,'方法正文');
  assert.equal(s.paper.sections[1].feedback,'改用对照二');
  assert.equal(s.paper.sections[1].body,null);
  assert.ok(!s.early);
  assert.equal(a.calls.length,2);
});

test('没交初步、总管记住等定稿、手动加层，均走原流程',async t => {
  const a = await setup(t), [survey,lab] = a.list();
  await a.give(a.states.q1,undefined);
  assert.equal(lab.state,'shell');
  const decision = parseCoordinatorOutput('<<<COORD_JSON\n{"action":"answer","reply":"等调研做完再开","waitForFinal":true}\nCOORD_JSON>>>');
  a.early.preference(a.folder,decision.waitForFinal);
  a.boot();
  await a.give(a.states.q1,offer);
  assert.equal(a.list()[1].state,'shell');
  a.early.preference(a.folder,false);
  delete a.list()[1].seed;
  assert.equal(a.early.instruction(a.states.q1),'');
  a.list()[1].seed='q2';
  await a.finish(a.list()[0],survey.name);
  assert.deepEqual(a.starts,['q1','q2']);
  assert.ok(!a.list()[1].early);
});

test('中断在交出后、核对后未写入任务，两次重启不重复开工，核对决定仍生效',async t => {
  const a = await setup(t);
  a.early.record(a.states.q1,offer);
  a.boot(); await a.early.restore(a.folder);
  const r = a.states.q2;
  await a.early.sync(r,signal); r.roadmap=roadmap();
  await a.give(a.states.q1,{...offer,changing:'只差核对署名'});
  a.answers.push({items:[{id:'roadmap',action:'edit',patch:{notes:'保留出处'},reason:'核对署名'}],changes:[]});
  const before = structuredClone(r);
  const save = a.engine.save;
  a.engine.save = () => { throw Error('断电'); };
  await assert.rejects(a.early.sync(r,signal),/断电/);
  a.states.q2=before; a.engine.save=save;
  a.boot(); await a.early.restore(a.folder);
  await a.early.sync(before,signal);
  assert.equal(before.roadmap.notes,'保留出处');
  assert.equal(a.calls.length,1);
  assert.deepEqual(a.starts,['q1','q2']);
});

test('撤回、停住、换方向时静候，未确认不跑、提前不付费、不写入初步设定',async t => {
  const a = await setup(t), s = a.states.q1;
  await a.give(s,offer);
  const r = a.states.q2;
  await a.early.sync(r,signal);
  r.roadmap=roadmap(); r.early.readyToConfirm=true;
  assert.equal(nextAction(r).ask,'roadmap');
  r.confirmed=true;
  r.rounds=[{step:'run',n:0}];
  assert.equal(nextAction(r,{paid:true,envelopeOk:true}).kind,'early-wait');
  assert.equal(nextAction(r,{paid:true}).kind,'early-wait');
  const data = {facts:{}};
  paper.addAsked(data,[{preliminary:true,facts:[{label:'基线',name:'轮次',value:'9'}]}]);
  assert.deepEqual(data.facts,{});
  for (const issue of [{status:'stopped'},{error:'复核失败'},{pivot:{status:'asked'}}]) {
    Object.assign(s,issue);
    assert.equal(await a.early.sync(r,signal),false);
    assert.equal(r.status,'idle');
    Object.assign(s,{status:'running',error:null,pivot:null});
  }
  await a.give(s,false);
  assert.equal(await a.early.sync(r,signal),false);
  await a.give(s,offer);
  assert.equal(await a.early.sync(r,signal),true);
  assert.equal(r.rounds[0].step,'run');
  assert.equal(a.calls.length,0);
});

test('真实分章流程先写两章，定稿后只重写方法并完成独立复核，补实验单不阻塞研究交付', async t => {
  const a = await setup(t), [survey,lab] = a.list();
  await a.finish(survey,'调研已完成');
  await a.give(a.states.q2,{fixed:'分组评估',changing:'对照方案',start:'先写背景'});
  const s = a.states.q3, log = [], tickets=[];
  Object.assign(s.paper,{format:'markdown',sections:s.paper.sections.slice(0,2),chapters:['引言','方法']});
  let published = 0;
  const source = () => s.early ? '在仿真中固定起始速度后测量制动距离' : '采用配对试验对比不同制动方法';
  const engine = {
    handsOff:()=> 'easy', maxParallelFor:()=>null, swarmFor:()=>null, context:()=>'', save:a.engine.save,
    manager:{ early:a.early, context:()=>'', ticket:async (_,id,ticket)=>tickets.push(ticket), waitingTickets:()=>false },
    publish:async()=>{ published++; },paperRoot:a.folder,
    who: author => ({maker:'a',checker:author==='a'?'b':'a'}),
    paperEvidence: async()=>({sources:['论文甲'],texts:{S1:'在仿真中固定起始速度后测量制动距离。采用配对试验对比不同制动方法。'},facts:{},factInfo:{},values:{},experiments:[],registers:[]}),
    runAI:async (provider,prompt,opts)=>{
      const review = opts.stage === 'check';
      log.push(provider);
      const reply = review ? {pass:true,note:'无误',sourceChecks:[{id:'S1',supported:true,evidence:source()+'。'}],expertChecks:[]}
        : {body:'资料指出，'+source()+'[[S1]]。',tickets:log.length===1?[{kind:'experiment',floor:lab.id,text:'补一组'}]:[]};
      return {output:'<<<CHAPTER_JSON\n'+JSON.stringify(reply)+'\nCHAPTER_JSON>>>'};
    },
  };
  a.answers.push({items:[],ready:[1,2]});
  await a.early.sync(s,signal);
  await work.advance(engine,s,signal);
  assert.equal(published,0);
  assert.deepEqual(tickets,[]);
  assert.equal(s.status,'idle');
  assert.ok(!s.paper.bundle);
  const intro = s.paper.sections[0].body;
  assert.deepEqual(log,['a','b','a']);
  assert.ok(!s.paper.sections[1].reviewer);
  await a.finish(lab,'采用新的对照方案');
  a.answers.push({items:[keep(1),{id:2,action:'edit',reason:'对照方法换了'}],ready:[2],summary:'方法改一处'});
  await a.early.sync(s,signal);
  await require('./paper-export-fixture').deliver(engine,s,signal);
  assert.equal(tickets.length,1);
  assert.equal(s.paper.sections[0].body,intro);
  assert.match(s.paper.sections[1].body,/配对试验/);
  assert.equal(published,1);
  assert.deepEqual(log,['a','b','a','a','b']);
  assert.equal(s.paper.sections[1].reviewer,'b');
});

test('训练中只有负责人要求停止才请用户决定，继续跑的进度不会被核对覆盖',async t => {
  const a = await setup(t);
  await a.give(a.states.q1,offer);
  const r=a.states.q2;
  await a.early.sync(r,signal);
  r.roadmap=roadmap(); r.confirmed=true;
  r.rounds=[{n:1,step:'run',run:{job:{ended:false}}}];
  a.engine.training=()=>true;
  a.answers.push({items:[keep('roadmap'),keep(1)],changes:[],stopTraining:true});
  await a.give(a.states.q1,{...offer,changing:'需重新采集'});
  await new Promise(resolve=>setImmediate(resolve));
  assert.deepEqual(a.stop,['q2']);
  assert.equal(r.rounds[0].run.job.ended,false);
  r.rounds[0].step='analyze';
  await a.early.sync(r,signal);
  assert.equal(r.rounds[0].step,'analyze');
  assert.equal(a.calls.length,1);
});

test('等待定稿在步骤树中不是等人拍板',async t=>{
  const a=await setup(t);
  await a.give(a.states.q1,offer);
  const r=a.states.q2;
  await a.early.sync(r,signal);
  r.roadmap=roadmap();
  a.early.wait(r);
  const steps=require('../src/floor-steps').floorSteps({template:'research',rooms:[{id:r.request,text:r.goal,research:r}]});
  assert.equal(steps.standing,'preliminary');
  assert.match(steps.lead,/等调研层定稿/);
  assert.ok(steps.steps.every(x=>x.state!=='wait'));
  assert.match(steps.about[0].v,/还可能变/);
});

test('研究驱动用假 AI 拟路线图，没确认不跑，确认后租机仍不出付费卡',async t => {
  const a = await setup(t);
  await a.give(a.states.q1,offer);
  const events = [], calls = [];
  const {Research} = require('../src/research');
  const lab = new Research({
    dir:path.join(a.folder,'实验'), manager:{early:a.early,context:()=>''},
    machineStore:{get:()=>({id:'rent',paid:true,price:10,maxHours:1})},
    onEvent:(kind,payload)=>{ if (kind==='research:ask') events.push(payload.ask); },
  });
  a.early.engine = f => f.template === 'research' ? lab : a.engine;
  lab.create('q2',a.folder,'评估误差');
  lab._roadmap = async s => {
    calls.push('路线图');
    assert.match(s.stairs,/初步结论/);
    s.roadmap=roadmap();
    s.early.readyToConfirm=true;
  };
  lab._run=async()=>{calls.push('训练'); throw Error('不应开机');};
  await lab.start('q2');
  const s=lab.get('q2');
  assert.equal(s.ask.kind,'roadmap');
  assert.match(s.ask.words,/调研还在复核.*采集许可/);
  assert.equal(s.rounds.length,0);
  s.confirmed=true; s.machine='rent'; s.ask=null; s.rounds=[{n:0,step:'run'}];
  lab.save(s);
  await lab.start('q2');
  assert.equal(lab.get('q2').status,'idle');
  assert.equal(lab.get('q2').ask,null);
  assert.deepEqual(events.map(e=>e.kind),['roadmap']);
  assert.deepEqual(calls,['路线图']);
  await assert.rejects(lab.end('q2'),/核对/);
});

test('换方向后等新依据，签过的目标和门槛没变时只带入下一轮',async t=>{
  const a=await setup(t);
  await a.give(a.states.q1,offer);
  const r=a.states.q2;
  await a.early.sync(r,signal);
  r.roadmap=roadmap(); r.confirmed=true;
  a.states.q1.goal='改从采集方式比较';
  assert.equal(await a.early.sync(r,signal),false);
  await a.give(a.states.q1,{...offer,changing:'还在核对采样方式'});
  a.answers.push({items:[{id:'roadmap',action:'edit',patch:{train:'其他命令'},reason:'下一轮补采样记录'}],changes:[],summary:'补采样记录，指标不变'});
  assert.equal(await a.early.sync(r,signal),true);
  assert.equal(r.confirmed,true);
  assert.equal(r.roadmap.train,'train');
  assert.equal(r.relayAdjustment,'下一轮补采样记录');
  assert.ok(!r.reconfirm);
});

test('互问拿到的初步设定没有事实编号，正式交接后即使材料哈希不变也重新核对',async t=>{
  const a=await setup(t), [survey,lab,w]=a.list();
  await a.finish(survey,'调研结论');
  await a.give(a.states.q2,offer);
  const s=a.states.q3;
  a.answers.push({items:[],ready:[]});
  await a.early.sync(s,signal);
  const {FloorAsks}=require('../src/floor-ask');
  let asked=0;
  const asks=new FloorAsks({
    floors:a.floors, quick:()=>({provider:'quick'}),lead:()=>null,
    records:async()=>[{label:'基线',text:'学习率为 0.001'}],
    run:async()=>{
      asked++;
      return '<<<FLOOR_ANSWER\n'+JSON.stringify({found:true,answer:'学习率为 0.001',quotes:[{record:'R1',quote:'学习率为 0.001'}],
        settings:[{name:'学习率',value:'0.001',unit:''}]})+'\nFLOOR_ANSWER>>>';
    },
  });
  const question={floor:lab.id,text:'基线的学习率是多少'};
  const pending=await asks.ask(a.folder,w.seed,question);
  assert.equal(pending.status,'done');
  assert.equal(pending.preliminary,true);
  const data=paper.addAsked({facts:{},values:{}},[pending]);
  assert.deepEqual(data.facts,{});
  assert.throws(()=>paper.checkBody('学习率为 0.001。',data),/手写的数字/);
  assert.throws(()=>paper.checkBody('学习率为 {{F1}}。',data),/实验记录没有/);
  await a.finish(lab,offer.fixed);
  await a.early.sync(s,signal);
  const verified=await asks.ask(a.folder,w.seed,question);
  assert.equal(asked,2);
  assert.equal(paper.addAsked(data,[verified]).values.F1,'0.001');
});

test('只改调研出处时，写作负责人核对直接引用，不重拟研究结论',async t=>{
  const a=await setup(t), [survey,lab]=a.list();
  await a.finish(survey,'调研依据',{sources:['文献甲']});
  await a.give(a.states.q2,offer);
  const s=a.states.q3;
  a.answers.push({items:[],ready:[1]});
  await a.early.sync(s,signal);
  const c=s.paper.sections[0];
  Object.assign(c,{body:'先前的依据[[S1]]。',sourceChecks:[{id:'S1'}]});
  survey.package.sources=['文献乙'];
  a.early.delivered(a.folder,survey);
  a.answers.push({items:[{id:1,action:'edit',reason:'直接引用的文献甲已撤回'}],ready:[1]});
  await a.early.sync(s,signal);
  assert.equal(c.previousBody,'先前的依据[[S1]]。');
  assert.equal(a.calls.length,2);
  assert.match(a.calls[1],/文献甲.*\n.*文献乙/);
  assert.equal(lab.state,'active');
  assert.ok(s.early);
});

test('作废的一轮是对比实验的完整方法时整组作废，历史和成绩都不再当它有效',async t=>{
  const a=await setup(t), [survey]=a.list();
  await a.give(a.states.q1,offer);
  const r=a.states.q2;
  await a.early.sync(r,signal);
  r.roadmap=roadmap(); r.confirmed=true; r.study={status:'started'};
  r.rounds=[{n:0,step:'decided',verdict:[],run:{ok:true},data:{metrics:{error:0.5}}},
    {n:1,step:'decided',verdict:[],run:{ok:true},data:{metrics:{error:0.4}},ablationId:'A1'}];
  r.ablation={status:'running',seeds:[1],variants:[{id:'A0',role:'full',round:0,status:'done'},{id:'A1',role:'ablation',round:1,status:'done'}]};
  await a.finish(survey,'改用乙');
  a.answers.push({items:[keep('roadmap'),{id:0,action:'discard',reason:'数据集换了'},keep(1)],changes:[],summary:'基线重做'});
  await a.early.sync(r,signal);
  assert.ok(!r.ablation && !r.study);
  assert.deepEqual(r.rounds.map(x=>x.basisChanged),['数据集换了','数据集换了']);
  assert.equal(nextAction(r,{handsOff:'easy'}).kind,'begin');
  assert.equal(require('../src/research-cycles').cycles(r)[0].best,null);
  assert.deepEqual(require('../src/research-report').mainSeries(r).points,[]);
  assert.equal(require('../src/research').rentalQuote(r,{paid:true,price:1,maxHours:1}),null);
});

test('提前确认时卡上照样有目标，定稿后去掉还在复核的话',async t=>{
  const a=await setup(t), [survey]=a.list();
  a.states.q1.draft={chosen:'甲',options:[],reason:'齐',sources:[]};
  await a.give(a.states.q1,offer);
  const r=a.states.q2;
  await a.early.sync(r,signal);
  const {relayWords}=require('../src/early-handoff');
  r.roadmap=roadmap(); r.ask={kind:'roadmap',relay:relayWords(r),words:'x'};
  assert.match(r.ask.relay,/^调研还在复核，可能变的是还在核对采集许可$/);
  await a.finish(survey,'甲',{...a.states.q1.draft});
  await a.early.sync(r,signal);
  assert.ok(!r.ask.relay);
  assert.doesNotMatch(r.ask.words,/还在复核/);
  assert.equal(a.calls.length,0);
});

test('上一层停住又恢复，结论没变也接着做没做完的；改口不用等定稿后，之前交的那份接着用',async t=>{
  const a=await setup(t);
  a.early.preference(a.folder,false);
  a.early.record(a.states.q1,offer);
  a.early.preference(a.folder,true);
  await a.early.deliver(a.states.q1);
  assert.equal(a.list()[1].state,'shell');
  a.early.preference(a.folder,false);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(a.list()[1].state,'active');
  const r=a.states.q2;
  await a.early.sync(r,signal);
  r.status='idle';
  a.states.q1.status='stopped'; a.early.sourceChanged(a.states.q1);
  a.resumed.length=0;
  a.states.q1.status='running'; a.early.sourceChanged(a.states.q1);
  assert.deepEqual(a.resumed,['q2']);
});

test('补的单子递不成也不耽误交付论文，单子不重复递',async t=>{
  const s={folder:'f',request:'w',deferredTickets:[{text:'一'},{text:'二'}],paper:{sections:[]}}, tried=[];
  const engine={save(){},manager:{ticket:async(_f,_r,x)=>{ tried.push(x.text); if(x.text==='一')throw Error('写不清'); },waitingTickets:()=>true}};
  await work.advance(engine,s,signal);
  assert.deepEqual(tried,['一','二']);
  assert.ok(!s.deferredTickets);
  assert.equal(s.status,'waiting');
});

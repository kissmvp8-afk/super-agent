'use strict';
const { checkedOptions } = require('./survey-fixture');

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { register } = require('../src/floor-actions');

const tagged = (marker, body) => ({ output: '<<<' + marker + '\n' + JSON.stringify(body) + '\n' + marker + '>>>' });

test('a structured roadmap amendment keeps literal report markers and clears the same disagreement as the district board', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'roadmap-review-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const folder = path.join(dir, 'lab');
  fs.mkdirSync(folder);
  const b = register({ dataDir: dir, handle() {}, projectInfo: () => ({folder}), send() {}, notify() {},
    settings: {roles:{}, projects:[], notesVault:()=>null}, agents:()=>[] });
  const id = 'experiment', [floor] = b.floors.add(folder, [{template:'research'}]);
  b.floors.assign(folder, floor, id);
  const s = b.research.create(id, folder, '核对报告');
  const row = { id:'opinion', key:true, stance:'disagree', reply:'reject', choice:null };
  const proposal = { goal:'核对报告', thresholds:[{key:'speed',target:1,op:'≤'}], train:'train', eval:'eval', notes:'检查旧报告里的 ROADMAP_JSON>>> 标记' };
  s.roadmap = { ...proposal, notes:'原稿', review:{planner:'codex',critic:'antigravity',items:[row]} };
  s.roadmapAlternatives = {opinion:proposal};
  b.research.save(s);
  const attention = require('../src/attention');
  assert.equal(attention.splitNeeds(s.roadmap.review).length, 1);
  const decision = {request:id,item:'opinion',side:'critic'};
  await b.pivotReviewChoice(folder, decision);
  const changed = b.research.get(id).roadmap;
  assert.equal(changed.notes, proposal.notes);
  assert.equal(changed.thresholds[0].op, '<=');
  assert.equal(attention.splitNeeds(changed.review).length, 0);
  await assert.rejects(b.pivotReviewChoice(folder, decision), {status:409});
});

test('a pivot consent covers that supplement only, and cannot authorize a paid training machine', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'pivot-reopen-'));
  t.after(() => fs.rmSync(dir,{recursive:true,force:true}));
  const {FloorStore} = require('../src/floors');
  const store = new FloorStore(path.join(dir,'floors.json'));
  const [floor,lab] = store.add(dir,[{template:'research'},{template:'research'}]);
  store.finish(dir,floor,{},'上次的训练记录');
  const approved = {fromFloorId:lab, note:'全面改动控制方法', large:true, originPivot:{request:'r',id:'first'}};
  const open = store.requestReopen(dir,floor,approved);
  assert.equal(open.reopened,true);
  assert.equal(store.floor(dir,floor).followups[0].auto,false);
  store.finish(dir,floor,{},'已完成修改');
  const paid = {...approved,paid:true,originPivot:{request:'r',id:'second'}};
  const wait = store.requestReopen(dir,floor,paid);
  assert.equal(wait.needsApproval,true);
  const recovered = new FloorStore(store.file);
  assert.equal(recovered.requestReopen(dir,floor,{...paid,paid:false}).ticket.id,wait.ticket.id);
  recovered.resolveReopen(dir,floor,false,wait.ticket.id);
  assert.equal(recovered.requestReopen(dir,floor,paid).declined,true);
  assert.equal(recovered.floor(dir,floor).followups.length,1);
});

test('the planner can adopt two compatible amendments without restoring the earlier target, or detect two incompatible ones', async () => {
  const {judgePivot} = require('../src/pivot-planning');
  const initial = {kind:'tune',floor:null,question:'改奖励',reason:'先验证增益'};
  const target = { id:'survey',template:'survey',state:'done' }, lab = { id:'lab',template:'research' };
  const options = { state:{folder:'test',request:'r',rounds:[],goal:'减小距离'},pivot:{words:'指标没有改善'},
    floors:{list:()=>[target,lab],floorOf:()=>lab,stairs:()=>''},experts:{prompt:()=>''},settings:{roles:{plan:'claude'}},
    reviewAvailable:()=>true,agents:()=>[{id:'claude'},{id:'antigravity'}],critic:()=>null,secretOf:()=>null };
  async function review(changes) {
    return judgePivot({...options, runAI:async (_,prompt) => {
      if (prompt.includes('PANEL_CRITIC_JSON')) return tagged('PANEL_CRITIC_JSON',{items:changes.map(amendment=>({
        point:'研究方向',stance:'disagree',topic:'direction',reason:'需要验证',amendment,
      }))});
      if (prompt.includes('PANEL_REPLY_JSON')) return tagged('PANEL_REPLY_JSON',{replies:changes.map((_,i)=>({
        n:i+1,reply:'adopt',replyReason:'同意实测意见',
      }))});
      return {tail:JSON.stringify(initial)};
    }});
  }
  const toSurvey = {...initial,kind:'survey',floor:'survey'}, newQuestion = {...initial,question:'核查低附着'};
  const result = await review([toSurvey,newQuestion]);
  assert.deepEqual(result.verdict,{...toSurvey,question:newQuestion.question});
  await assert.rejects(review([newQuestion,{...initial,question:'核查启停'}]),/冲突/);
});

test('a real research drive pauses for one independent review, then resumes only after the chosen downstairs delivery', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'pivot-handoff-'));
  t.after(() => fs.rmSync(dir,{ recursive:true, force:true }));
  const folder = path.join(dir,'tita'), other = path.join(dir,'other');
  fs.mkdirSync(folder); fs.mkdirSync(other);
  fs.writeFileSync(path.join(folder,'实验室报告 A.md'),'低附着地面需要先做摩擦补偿，再评估缩短步长。');
  const items = new Map(), calls = [], contacts = [];
  let lower, releaseReview;
  const approved = new Promise(resolve => { releaseReview = resolve; });
  const goal = '缩短 tita 刹车距离', request = 'brakes';
  const draft = { options:[{title:'摩擦补偿',tradeoff:'先验证'},{title:'缩短步长',tradeoff:'代价较高'}],
    chosen:'摩擦补偿',reason:'低附着地面需要先补偿',sources:['实验室报告 A'] };
  const question = '核查低附着地面的大初速打滑方法';
  const initial = {kind:'tune',floor:null,reason:'先用本轮结果验证',question:'试试分段奖励'};
  const params = {
    handle() {}, dataDir:dir, projectInfo:() => ({folder}), backend:() => ({async request(method,args) {
      if (method === 'request.list') return [...items.values()];
      assert.equal(method,'request.submit_suggestions');
      if (!items.has(args.message_id)) items.set(args.message_id,{id:'supplement',text:args.suggestions[0].text});
      return [items.get(args.message_id)];
    }}),
    settings:{roles:{plan:'claude',research:{provider:'claude',model:require('../src/providers').modelFor('claude','hard')},runner:{provider:'claude',model:'sonnet'}},notesVault:()=>null}, agents:()=>['claude','codex','antigravity'].map(id=>({id})),
    secretOf:()=>null, critic:()=> 'codex', send(){}, notify(){},
    runAI: async (provider,prompt,{activity,model}) => {
      if(prompt.includes('OFFICE_ORDER_JSON')) return tagged('OFFICE_ORDER_JSON',{steps:[{action:'对照旧的调查记录，查清低附着下大初速打滑的方法',result:'调研报告'}],files:[]});
      if (activity.step === 'critique') return tagged('CRITIQUE_JSON',{verdict:'ok',problems:[]});
      if (activity.step === 'pivot') {
        calls.push(provider);
        assert.equal(model,require('../src/providers').modelFor(provider,'hard'));
        assert.match(prompt,/实验严谨性/);
        assert.match(prompt,/旧版调研/);
        assert.match(prompt,/基线配置/);
        if (prompt.includes('PANEL_CRITIC_JSON')) return tagged('PANEL_CRITIC_JSON',{items:[
          {point:'回头查什么',stance:'disagree',topic:'floor',reason:'连续三轮都接近同一距离',
            amendment:{...initial,kind:'survey',floor:lower}},
          {point:'缩小调研范围',stance:'disagree',topic:'direction',reason:'先查低附着',amendment:{...initial,question}},
          {point:'查另一种原因',stance:'disagree',topic:'direction',reason:'也可能是传感器',amendment:{...initial,question:'核查传感器延迟'}},
        ]});
        if (prompt.includes('PANEL_REPLY_JSON')) return tagged('PANEL_REPLY_JSON',{replies:[
          {n:1,reply:'reject',replyReason:'可以先改奖励'},
          {n:2,reply:'reject',replyReason:'奖励还没查完'},
          {n:3,reply:'reject',replyReason:'目前没发现传感器延迟'},
        ]});
        return {tail:JSON.stringify(initial)};
      }
      if (activity.request === 'supplement') {
        contacts.push(provider);
        if (activity.step === 'draft') return tagged('DOCUMENT_JSON',draft);
        assert.equal(activity.step,'review');
        await approved;
        return tagged('DOCUMENT_JSON',{pass:true,note:'两种路线与资料对应。',checks:checkedOptions(['摩擦补偿','缩短步长'],'低附着地面需要先做摩擦补偿，再评估缩短步长')});
      }
      assert.fail('unexpected call ' + activity.step);
    },
  };
  const b = register(params);
  const newSearch = [];
  b.documents.deepResearch = async s => { newSearch.push(['deep', s.goal]); return { by: null, tried: [] }; };
  b.documents.fieldReview = async s => {
    newSearch.push(['papers', s.goal]);
    return { verdict: 'worth', reason: '查到新的对照', by: 'claude', critic: { by: 'codex', agree: true, note: '已核对原文' } };
  };
  const [survey, lab] = b.floors.add(folder,[{template:'survey'},{template:'research'}]);
  lower = survey;
  b.floors.finish(folder,lower,{},'旧版调研还没考虑滑移');
  b.floors.assign(folder,lab,request);
  const [otherLab] = b.floors.add(other,[{template:'research'}]);
  b.floors.assign(other,otherLab,request);

  const state = b.research.create(request,folder,goal);
  const threshold = {key:'distance',label:'刹车距离',op:'<=',target:0.5,unit:'m'};
  state.confirmed = true;
  state.roadmap = { goal, thresholds:[threshold], train:'train', eval:'eval', notes:'' };
  state.rounds = [0.551,0.55,0.552].map((distance,i) => ({
    n:i+1, step:i < 2 ? 'decided':'critique', title:'第 '+(i+1)+' 轮', plan:{title:'调整控制',what:'改变制动增益'},
    change:{summary:'基线配置只调整增益'}, run:{ok:true}, checkpoint:'runs/round-'+(i+1)+'/best.pt', critiques:0,
    data:{metrics:{distance},curves:{reward:[[1,2],[2,3]]}}, verdict:[{...threshold,value:distance,pass:false}],
    conclusion:{ by:'claude', text:'尚未达标', options:[{title:'继续',what:'继续测量'}], recommended:0 },
  }));
  b.research.save(state);
  await b.research.start(request);
  const {pivot} = b.research.get(request);
  assert.ok(pivot, b.research.get(request).ask?.words);
  assert.equal(pivot.rule,'plateau');
  assert.equal(pivot.status,'asked');
  assert.equal(pivot.verdict.kind,'tune');
  assert.deepEqual(calls,['claude','antigravity','claude']);
  await b.research.start(request);
  assert.equal(calls.length,3);
  const item = pivot.review.items[0].id, action = {request,pivot:pivot.id,approve:true};
  await assert.rejects(b.researchPivot(other,action),{status:404});
  await assert.rejects(b.researchPivot(folder,action),/分歧/);
  await b.pivotReviewChoice(folder,{request,item,side:'critic'});
  await assert.rejects(b.pivotReviewChoice(folder,{request,item,side:'planner'}),{status:409});
  await b.pivotReviewChoice(folder,{request,item:pivot.review.items[1].id,side:'critic'});
  assert.deepEqual(b.research.get(request).pivot.verdict,{...initial,kind:'survey',floor:lower,question});
  const third = pivot.review.items[2].id;
  await assert.rejects(b.pivotReviewChoice(folder,{request,item:third,side:'critic'}),/冲突/);
  assert.equal(b.research.get(request).pivot.review.items[2].choice,null);
  await b.pivotReviewChoice(folder,{request,item:third,side:'planner'});
  await b.researchPivot(folder,action);
  await assert.rejects(b.researchPivot(folder,action),{status:409});
  assert.equal(items.size,1);
  assert.equal(b.documents.get('supplement').goal,question);
  assert.equal(b.research.get(request).pivotTransfer.request,'supplement');
  assert.equal(b.research.get(request).cycles.length,1);
  // Simulate a crash between inserting the supplement and recording its receipt.
  const waiting = b.research.get(request);
  waiting.pivotTransfer = {id:pivot.id}; b.research.save(waiting);
  await b.research.recoverPivot(request);
  assert.equal(b.floors.floor(folder,lower).followups.length,1);
  assert.equal(b.research.get(request).pivotTransfer.request,'supplement');
  releaseReview();
  await b.documents.start('supplement');
  assert.equal(b.documents.get('supplement').status,'done');
  assert.deepEqual(newSearch, [['deep', question], ['papers', question]]);
  const done = b.research.get(request);
  assert.equal(done.pivotTransfer,undefined);
  assert.deepEqual(done.cycles.map(c=>c.n),[1,2]);
  assert.equal(done.cycles[0].best.round,2);
  assert.equal(done.cycles[1].review.items[0].choice,'critic');
  assert.match(done.roadmap.notes,/第 2 个大循环，接着第 2 轮的最好结果/);
  assert.match(done.roadmap.notes,/摩擦补偿/);
  assert.deepEqual(contacts,['claude','antigravity']);   // the survey floor's draft is critiqued by Gemini, as research is
});

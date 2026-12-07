'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { IdeaInbox } = require('../src/idea-inbox');
const { planter } = require('../src/idea-actions');
const { Experts } = require('../src/experts');
const { ProjectStore } = require('../src/project-store');
const { projectId } = require('../src/attention');
const defaults = { who:'我自己',first:'记录一杯水并看每日总量',skip:'暂不做社交',success:['能保存记录并看到每日总量'] };
const answer = body => ({output:'<<<IDEA_JSON\n'+JSON.stringify({kind:'idea',...body})+'\nIDEA_JSON>>>',by:'测试模型'});

function fixture(t) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'project-intake-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const file=path.join(root,'ideas.json'), projects=new Map(), requests=[], topics=[], calls=[], refs=[], notes=[];
  const store=new ProjectStore(path.join(root,'projects.json'));
  const experts=new Experts(path.join(root,'experts.json'));
  let inbox;
  const services={experts, vault:()=>null, folderFor:id=>projects.get(id),
    projects:async()=>[...projects].map(([id,folder])=>({id,name:path.basename(folder),floors:[]})),
    model:async(prompt,scope,readable,opts)=>{
      calls.push({prompt,scope,...opts});
      if (!scope) return answer({title:'喝水记录',reply:'先建项目，由项目总管接着整理细节。',facts:{problem:{value:opts.text,quote:opts.text}}});
      return answer({reply:'我会接着已有的想法整理，第一版先记录并看总量，可以吗？',guesses:defaults,
        ...(opts.text==='你定吧'?{accept:{mode:'delegate',fields:Object.keys(defaults),quote:opts.text}}:{})});
    },
    projectCard:(c,text)=>{notes.push(c);if(text) store.appendMessage(projects.get(c.scope),{role:'user',text});
      store.appendMessage(projects.get(c.scope),{role:'coordinator',kind:'project-card',text:c.reply,projectCard:c.id});},
  };
  services.plant=planter({home:()=>path.join(root,'projects'),folderFor:id=>projects.get(id),
    settings:{setProject:folder=>projects.set(projectId(folder),folder)},projectStore:store,
    receive:(c,folder,id)=>inbox.receive(c,folder,id),
    building:{experts,checkFloor(){},placed:async()=>{},floors:{floorOf:()=>null,floor:()=>({seed:'survey-request'})},
      topics:{confirm:async(folder,plan,paper)=>{topics.push({folder,plan,paper});return{floors:['survey']};}}},
    backend:()=>({request:async(method,params)=>{assert.equal(method,'request.submit_suggestions');requests.push(params);return[{id:'request-'+requests.length,text:params.suggestions[0].text}];}}),
    attachReferences:(source,request)=>refs.push({source,request}),log:(folder,m)=>store.appendMessage(folder,m),notify(){},publish:async()=>{throw Error('not selected');},
  });
  inbox=new IdeaInbox(file,services);
  return {get inbox(){return inbox;},reload(){inbox=new IdeaInbox(file,services);},root,projects,store,requests,topics,calls,refs,notes,services};
}

test('district builds only the project; project coordinator receives originals and references, then authors its own card', async t=>{
  const f=fixture(t);
  const first=await f.inbox.turn({text:'想做个喝水记录',attachmentKey:'private-files'});
  assert.equal(first.card.ready,true);
  assert.deepEqual(Object.keys(first.seed),['name','core','repo']);
  assert.match(f.calls[0].prompt,/不要为了建项目追问/);
  const before=structuredClone(f.inbox.cards[first.card.id]);
  const made=await f.inbox.act('confirm',null,first.card);
  assert.equal(made.request,null);
  assert.equal(f.requests.length,0);
  assert.equal(f.topics.length,0);
  assert.equal(f.store.get(made.folder).brief.goal,'');
  assert.equal(f.projects.size,1);
  const received=f.inbox.cards[made.intake.id];
  assert.equal(received.kind,'project');
  assert.deepEqual(received.originals,before.originals);
  assert.equal(received.attachmentKey,'private-files');
  assert.equal(f.inbox.openCount(),0,'project cards do not inflate the district inspiration count');
  await assert.rejects(f.inbox.act('confirm',made.project,made.intake),/项目总管整理/);
  const prepared=await f.inbox.prepare(made.project,made.intake);
  assert.match(f.calls.at(-1).prompt,/具体项目卡由你建立/);
  assert.match(f.calls.at(-1).prompt,/想做个喝水记录/);
  assert.equal(f.calls.at(-1).scope,made.project);
  assert.equal(f.calls.at(-1).attachmentKey,'private-files');
  assert.equal(prepared.prepared,true);
  assert.equal(prepared.ready,false,'an AI suggestion is not a confirmed requirement');
  await assert.rejects(f.inbox.act('confirm',made.project,prepared),/缺/);
  const ready=await f.inbox.turn({text:'你定吧',scope:made.project,ref:prepared});
  assert.equal(ready.card.ready,true);
  assert.equal(f.inbox.cards[first.card.id].facts.first,undefined,'project decisions never rewrite the district card');
  const done=await f.inbox.act('confirm',made.project,ready.card);
  assert.equal(done.request,'request-1');
  assert.match(f.requests[0].suggestions[0].text,/能保存记录并看到每日总量/);
  assert.deepEqual(f.refs,[{source:'private-files',request:'request-1'}]);
  assert.equal(f.store.get(made.folder).brief.verify,defaults.success[0]);
  assert.equal(f.services.experts.get('project-guide').ideas.grown,1,'the handoff and its project card count as one outcome');
  const count=f.calls.length;
  assert.deepEqual(await f.inbox.act('confirm',null,first.card),made);
  assert.deepEqual(await f.inbox.act('confirm',made.project,ready.card),done);
  assert.equal(f.requests.length,1);
  assert.equal(f.calls.length,count);
  f.reload();
  assert.deepEqual(await f.inbox.act('confirm',made.project,ready.card),done);
  assert.equal(f.projects.size,1);
});

test('offline project coordinator keeps a resumable handoff; retries and concurrent preparation do not build or invoke twice', async t=>{
  const f=fixture(t);
  const first=await f.inbox.turn({text:'想做个喝水记录'});
  const made=await f.inbox.act('confirm',null,first.card);
  const model=f.services.model;
  f.services.model=async()=>null;
  const failed=await f.inbox.prepare(made.project,made.intake);
  assert.equal(failed.prepared,false);
  assert.match(failed.reply,/项目已建好/);
  assert.equal(f.projects.size,1);
  f.reload();
  let release,entered;
  const started=new Promise(r=>entered=r), wait=new Promise(r=>release=r);
  f.services.model=async(...args)=>{entered();await wait;return model(...args);};
  const a=f.inbox.prepare(made.project,made.intake);
  await started;
  const b=await f.inbox.prepare(made.project,made.intake);
  assert.equal(b.prepared,false);
  release();
  const ready=await a;
  assert.equal(ready.prepared,true);
  assert.equal(f.calls.length,2,'one district run, one successful project preparation');
  assert.equal(f.requests.length,0);
  await assert.rejects(f.inbox.prepare('another-project',{id:ready.id,version:ready.version}),/没有这张卡/);
});

test('a research seed cannot start three floors until its project card is confirmed; legacy clients keep their paper options', async t=>{
  const f=fixture(t);
  const seed={name:'tita',core:'研究刹车',who:'研究人员',success:'刹车距离小于 0.5 米',skip:'暂不实机部署'};
  const directions=[{direction:'温度',goal:'比较温度调度',shared:['entropy_coef'],affects:[]},
    {direction:'Actor',goal:'比较 Actor 收敛',shared:['entropy_coef'],affects:[]}];
  const card=f.inbox.legacy(seed,{format:'markdown',chapters:['方法','实验'],directions});
  const made=await f.inbox.act('confirm',null,card);
  assert.equal(f.topics.length,0);
  assert.equal(f.requests.length,0);
  const prepared=await f.inbox.prepare(made.project,made.intake);
  assert.equal(prepared.ready,true);
  assert.match(prepared.seed.floors,/调研层.*研究层.*写作层/);
  assert.equal(prepared.seed.directions,'温度、Actor');
  assert.match(f.calls.at(-1).prompt,/比较温度调度/);
  await f.inbox.act('confirm',made.project,prepared);
  assert.equal(f.topics.length,1);
  assert.deepEqual(f.topics[0].paper,{format:'markdown',chapters:['方法','实验']});
  assert.deepEqual(f.topics[0].plan.directions,directions);
  assert.ok(f.topics[0].plan.tasks.every(t=>t.text.includes('刹车距离小于 0.5 米')));
});

test('sending an idea to an existing project neither replaces its standing brief nor starts another request', async t=>{
  const f=fixture(t), folder=path.join(f.root,'existing');fs.mkdirSync(folder);
  const id=projectId(folder);f.projects.set(id,folder);
  f.store.setBrief(folder,{goal:'原目标',verify:'原标准',redlines:'原红线',extra:'手写补充'});
  const first=await f.inbox.turn({text:'想做个喝水记录'});
  f.inbox.cards[first.card.id].target=id;
  const made=await f.inbox.act('confirm',null,first.card);
  assert.equal(made.folder,folder);
  assert.equal(f.projects.size,1);
  assert.equal(f.requests.length,0);
  const next=await f.inbox.prepare(id,made.intake);
  const ready=await f.inbox.turn({text:'你定吧',scope:id,ref:next});
  await f.inbox.act('confirm',id,ready.card);
  assert.deepEqual(f.store.get(folder).brief,{goal:'原目标',verify:'原标准',redlines:'原红线',extra:'手写补充'});
});

test('project cards sync to their own notes and preserve handwriting when updated or archived', async t=>{
  const f=fixture(t);
  const first=await f.inbox.turn({text:'想做个喝水记录'});
  const made=await f.inbox.act('confirm',null,first.card);
  const vault=path.join(f.root,'notes');fs.mkdirSync(vault);
  f.services.vault=()=>vault;
  f.services.allowNotes=async()=>true;
  const prepared=await f.inbox.prepare(made.project,made.intake);
  const name=f.inbox.cards[prepared.id].file;
  const file=path.join(vault,'Super Agent','项目卡','项目',made.project,name);
  const handwritten='\r\n我的手写补充：先在自己手机上试。\t\r\n';
  fs.appendFileSync(file,handwritten);
  const ready=await f.inbox.turn({text:'你定吧',scope:made.project,ref:prepared});
  assert.ok(fs.readFileSync(file,'utf8').endsWith(handwritten));
  assert.match(fs.readFileSync(file,'utf8'),/能保存记录并看到每日总量/);
  await f.inbox.act('archive',made.project,ready.card);
  const archived=path.join(vault,'Super Agent','项目卡','归档','项目',made.project,name);
  assert.ok(fs.readFileSync(archived,'utf8').endsWith(handwritten));
  assert.equal(f.requests.length,0);
});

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
    projects:async()=>[...projects].map(([id,folder])=>({id,name:path.basename(folder),brief:store.get(folder).brief,floors:[]})),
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
  assert.match(f.calls[0].prompt,/留给项目总管去理/);
  const before=structuredClone(f.inbox.cards[first.card.id]);
  const made=await f.inbox.act('confirm',null,first.card);
  assert.equal(made.request,null);
  assert.equal(f.requests.length,0);
  assert.equal(f.topics.length,0);
  assert.equal(f.store.get(made.folder).brief.goal,'');
  assert.equal(f.projects.size,1);
  const received=f.inbox.cards[made.intake.id];
  assert.equal(received.kind,'project');
  assert.deepEqual(f.inbox.waiting().map(c=>[c.project,c.id,c.prepared]),[[projectId(made.folder),made.intake.id,false]]);
  assert.deepEqual(received.originals,before.originals);
  assert.equal(received.attachmentKey,'private-files');
  assert.equal(f.inbox.openCount(),0,'project cards do not inflate the district inspiration count');
  await assert.rejects(f.inbox.act('confirm',made.project,made.intake),/项目总管整理/);
  const prepared=await f.inbox.prepare(made.project,made.intake);
  assert.match(f.calls.at(-1).prompt,/具体项目卡由你建立/);
  assert.ok(f.calls.at(-1).prompt.includes(require("../src/roles").role("project")));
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

function redirectFixture(t) {
  const f = fixture(t);
  const oldFolder = path.join(f.root,'旧的 tita 项目');
  fs.mkdirSync(oldFolder);
  const oldId = projectId(oldFolder);
  f.projects.set(oldId,oldFolder);
  f.store.setBrief(oldFolder,{goal:'比较四足机器人高速制动的效果',verify:'保持原来的门槛',redlines:'原红线',extra:'手写内容'});
  const originalBrief = structuredClone(f.store.get(oldFolder).brief);
  const oldSeed = f.inbox.legacy({name:'tita 刹车',core:'研究四足机器人刹车',who:'我自己',success:'刹车距离小于半米',skip:'暂不上实机'});
  const old = f.inbox.receive(f.inbox.cards[oldSeed.id],oldFolder,oldId);
  f.inbox.cards[old.id].status = 'archived';
  f.inbox.cards[old.id].understanding = '已有制动实验，后来先放下了';
  const floors = new (require('../src/floors').FloorStore)(path.join(f.root,'floors.json'));
  let activeFolder, pending = [];
  f.services.transfer = require('../src/idea-actions').transfer({building:{floors},folderFor:id=>f.projects.get(id),
    backend:()=>({request:async(method,params)=>{assert.equal(method,'request.list');assert.equal(params.all,true);return pending;}}),
    settings:{setProject:folder=>{activeFolder=folder;}},receive:(...args)=>f.inbox.receive(...args)});
  f.services.model = async (prompt,scope,validate,options) => {
    f.calls.push({prompt,scope,...options});
    let result;
    if (!scope) result = answer({new:true,related:[],reason:'小区总管这次未识别出已有的刹车课题。',title:'机器人紧急停车',reply:'可以先建项目，再整理具体项目卡。',
      facts:{problem:{value:options.text,quote:options.text}},sources:[{value:'论文线索 https://example.org/braking',quote:'论文线索 https://example.org/braking'}]});
    else if (scope !== oldId) {
      const projects = JSON.parse(prompt.split('本次可见的项目 ')[1].split('\n')[0]);
      const target = projects.find(p=>p.id===oldId);
      assert.equal(target.goal,originalBrief.goal);
      assert.equal(target.ideas[0].status,'archived');
      assert.equal(target.ideas[0].summary,'已有制动实验，后来先放下了');
      result = answer({kind:'route',target:oldId,reason:'这是已有 tita 刹车课题的高速初态补充。',reply:'旧项目也在研究这个问题，要转回旧项目，还是继续新建？'});
    } else result = answer({reply:'收到新增的高速初态和资料，继续按旧项目整理。'});
    validate(result.output);
    return result;
  };
  return {...f,get inbox(){return f.inbox;},reload:()=>f.reload(),oldFolder,oldId,originalBrief,floors,
    get activeFolder(){return activeFolder;},set pending(value){pending=value;}};
}

test('小区漏判后项目总管用同一提示提出转回：确认前不转交，确认后原话、事实和资料进入旧项目，新项目归档', async t=>{
  const f=redirectFixture(t);
  const attachments = new (require('../src/attachments').AttachmentStore)(path.join(f.root,'attachments'));
  const key=attachments.capture([{name:'实验资料.txt',dataUrl:'data:text/plain;base64,'+Buffer.from('记录：已有制动实验').toString('base64')}]);
  const text='研究机器人紧急停车，论文线索 https://example.org/braking';
  const first=await f.inbox.turn({text,attachmentKey:key});
  assert.equal(f.inbox.cards[first.card.id].target,null);
  const made=await f.inbox.act('confirm',null,first.card);
  const marker=path.join(made.folder,'用户的文件.txt');fs.writeFileSync(marker,'原文件不要动');
  const source=f.inbox.cards[made.intake.id];
  source.facts.success={value:['停稳且不翻倒'],source:'用户说的',quote:'停稳且不翻倒'};
  source.originals.push('停稳且不翻倒');
  const prepared=await f.inbox.prepare(made.project,made.intake);
  assert.deepEqual(prepared.redirect,{project:f.oldId,name:path.basename(f.oldFolder),reason:'这是已有 tita 刹车课题的高速初态补充。',choice:null});
  assert.equal(prepared.ready,false);
  assert.equal(f.inbox.archived(made.project),null);
  assert.equal(f.floors.data.projects[f.oldFolder],undefined);
  await assert.rejects(f.inbox.act('confirm',made.project,prepared),/先选择/);
  await assert.rejects(f.inbox.act('transfer',made.project,{id:prepared.id}),/最新版/);
  const before=structuredClone(f.inbox.cards[prepared.id]);
  const receipt=await f.inbox.act('transfer',made.project,prepared);
  assert.equal(receipt.project,f.oldId);
  assert.equal(receipt.request,null);
  assert.equal(f.activeFolder,f.oldFolder);
  const received=f.inbox.cards[receipt.intake.id];
  assert.deepEqual(received.originals,before.originals);
  assert.deepEqual(received.facts,before.facts);
  assert.deepEqual(received.sources,before.sources);
  assert.equal(received.attachmentKey,key);
  assert.equal(received.redirect,undefined);
  assert.equal(received.establish,false);
  assert.equal(attachments.list(received.attachmentKey)[0].name,'实验资料.txt');
  assert.equal(f.inbox.cards[prepared.id].status,'archived');
  assert.equal(f.inbox.archived(made.project).id,prepared.id);
  assert.equal(fs.readFileSync(marker,'utf8'),'原文件不要动');
  assert.deepEqual(f.store.get(f.oldFolder).brief,f.originalBrief);
  for(const folder of [made.folder,f.oldFolder]) {
    const mail=f.floors.data.projects[folder].mail;
    assert.equal(mail.length,1);
    assert.equal(mail[0].idea,received.id);
    assert.equal(mail[0].from,made.folder);
    assert.equal(mail[0].to,f.oldFolder);
    assert.match(mail[0].text,/高速初态补充/);
  }
  const oldCard=await f.inbox.prepare(f.oldId,receipt.intake);
  assert.equal(oldCard.prepared,true);
  assert.match(f.calls.at(-1).prompt,/停稳且不翻倒/);
  assert.match(f.calls.at(-1).prompt,/example.org\/braking/);
  assert.equal(f.calls.at(-1).attachmentKey,key);
  assert.equal(f.requests.length,0,'transfer does not start planning or create a second request');
  f.reload();
  assert.deepEqual(await f.inbox.act('transfer',made.project,prepared),receipt);
  assert.equal(f.floors.data.projects[f.oldFolder].mail.length,1,'retries do not redeliver');
  assert.equal(f.inbox.list(f.oldId).filter(c=>c.id===received.id).length,1);
});

test('用户选择继续新建后不归档、不转交，后续提示尊重决定，旧卡摘要不能覆盖当前要求', async t=>{
  const f=redirectFixture(t);
  const first=await f.inbox.turn({text:'想研究机器人急停'});
  const made=await f.inbox.act('confirm',null,first.card);
  const prepared=await f.inbox.prepare(made.project,made.intake);
  const stayed=await f.inbox.act('stay',made.project,prepared);
  assert.equal(stayed.status,'open');
  assert.equal(stayed.redirect.choice,'stay');
  assert.equal(f.inbox.archived(made.project),null);
  assert.equal(f.floors.data.projects[f.oldFolder],undefined);
  await assert.rejects(f.inbox.act('transfer',made.project,prepared),/更新/);
  f.services.model=async prompt=>{
    assert.match(prompt, /"choice":"stay"/);
    assert.match(prompt, /不要把其中的口味、事实或标准套到当前项目/);
    return answer({reply:'按你选的留在这个项目里。'});
  };
  const next=await f.inbox.turn({text:'特别希望独立研究',scope:made.project,ref:stayed});
  assert.equal(next.card.id,prepared.id);
  assert.equal(next.card.redirect.choice,'stay');
  assert.equal(f.requests.length,0);
  // A model that proposes the old project again breaks the contract: it is an unreadable answer, not a user-facing rule.
  f.services.model=async (prompt,scope,validate)=>{
    const result=answer({kind:'route',target:f.oldId,reason:'还是旧课题的延伸。',reply:'要转回旧项目吗？'});
    assert.equal(validate(result.output), null);
    return null;
  };
  const before=structuredClone(f.inbox.cards[prepared.id]);
  await assert.rejects(f.inbox.turn({text:'再看看',scope:made.project,ref:next.card}),e=>e.code==='IDEA_UNAVAILABLE');
  assert.deepEqual(f.inbox.cards[prepared.id],before);
});

test('转交必须成功才归档；断线、已开工和写交接记录失败时保留源卡，可按同一编号重试', async t=>{
  const f=redirectFixture(t);
  const first=await f.inbox.turn({text:'想研究机器人急停'});
  const made=await f.inbox.act('confirm',null,first.card);
  const prepared=await f.inbox.prepare(made.project,made.intake);
  f.pending=[{id:'started'}];
  await assert.rejects(f.inbox.act('transfer',made.project,prepared),/已经有任务/);
  assert.equal(f.inbox.cards[prepared.id].status,'open');
  f.pending=[];
  f.projects.delete(f.oldId);
  await assert.rejects(f.inbox.act('transfer',made.project,prepared),/接回/);
  f.projects.set(f.oldId,f.oldFolder);
  const save=f.floors.save.bind(f.floors);
  f.floors.save=()=>{throw Error('磁盘暂时不可写');};
  await assert.rejects(f.inbox.act('transfer',made.project,prepared),/不可写/);
  assert.equal(f.inbox.cards[prepared.id].status,'open');
  assert.equal(f.inbox.cards[prepared.id].redirect.choice,null);
  f.floors.save=save;
  const result=await f.inbox.act('transfer',made.project,prepared);
  assert.equal(f.inbox.archived(made.project).id,prepared.id);
  const onDisk=JSON.parse(fs.readFileSync(f.floors.file,'utf8'));
  assert.equal(onDisk.projects[f.oldFolder].mail.length,1);
  assert.equal(f.inbox.list(f.oldId).filter(c=>c.id===result.intake.id).length,1);
});

test('项目总管第一次拿不准时只问一句，保持交接内容，回答后继续整理而非报模型失败', async t=>{
  const f=fixture(t);
  const first=await f.inbox.turn({text:'想做个喝水记录'});
  const made=await f.inbox.act('confirm',null,first.card);
  const facts=structuredClone(f.inbox.cards[made.intake.id].facts);
  f.services.model=async()=>answer({uncertain:true,reason:'和另一项目的用途相似，还不能确定。',reply:'这次是给同一群人用吗？',facts:{problem:{value:'别的东西',quote:'别的东西'}}});
  const prepared=await f.inbox.prepare(made.project,made.intake);
  assert.equal(prepared.reply,'这次是给同一群人用吗？');
  assert.equal(prepared.prepared,true);
  assert.equal(prepared.ready,false);
  assert.deepEqual(f.inbox.cards[made.intake.id].facts,facts);
  f.services.model=async()=>answer({reply:'知道了，这是独立的项目。'});
  const next=await f.inbox.turn({text:'这是给另一个家庭用的',scope:made.project,ref:prepared});
  assert.equal(f.inbox.cards[next.card.id].uncertain,false);
  assert.equal(next.card.id,prepared.id);
});

test('项目整理的调用错误直接报出，不伪装成 AI 离线或丢掉交接内容', async t=>{
  const f=fixture(t);
  const first=await f.inbox.turn({text:'想做个喝水记录'});
  const made=await f.inbox.act('confirm',null,first.card);
  const before=structuredClone(f.inbox.cards[made.intake.id]);
  f.services.model=async()=>{throw new TypeError('调用参数写错');};
  await assert.rejects(f.inbox.prepare(made.project,made.intake),/调用参数写错/);
  assert.deepEqual(f.inbox.cards[made.intake.id],before);
});

test('首次整理不能用 match 偷换交接卡而丢失原话与附件；同楼旧卡只作背景', async t=>{
  const f=fixture(t);
  const seed=f.inbox.legacy({name:'已有想法',core:'记录饮水'});
  const made=await f.inbox.act('confirm',null,seed);
  const older=f.inbox.cards[made.intake.id];
  older.prepared=true;
  const another=f.inbox.legacy({name:'晚间提醒',core:'夜里记得补水'});
  const received=f.inbox.receive({...f.inbox.cards[another.id],attachmentKey:'new-materials',target:made.project},made.folder,made.project);
  const before=JSON.stringify(f.inbox.cards);
  f.services.model=async()=>answer({match:older.id,reason:'同楼已有饮水项目卡。',reply:'并入旧卡。'});
  await assert.rejects(f.inbox.prepare(made.project,received),/收到的项目卡/);
  assert.equal(JSON.stringify(f.inbox.cards),before);
});

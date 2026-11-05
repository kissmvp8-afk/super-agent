// Executes the pinned upstream reducer and SQLite store with the local patch.
// All keys, app IDs, callbacks and identities are synthetic; no network is used.
import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import { mkdtempSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
const base=process.env.PROVENANCE_FIXTURE;
const load=p=>import(pathToFileURL(`${base}/${p}`).href);
const {empty}=await load('kernel/evolve.ts');
const {decide}=await load('kernel/decide.ts');
const {commit,commitLatest,readLog,rebuild,openView}=await load('kernel/store.ts');
const {jobOf}=await load('kernel/query.ts');
const {digest}=await load('kernel/credentials.ts');
const {createHandler}=await load('kernel/http.ts');
const at=Date.parse('2026-11-05T13:00:00Z');
const env={secret:'synthetic-test-secret',publicUrl:''};
function setup({answerers=['ou_owner'],filename=':memory:',initialState='open',kind='ask'}={}) {
 const db=new DatabaseSync(filename);
 const rules={timezone:'UTC',sources:{user:{name:'User'}},agents:{a:{name:'Mock',worker:'worker',use:'mock',access:'read'}},
  channels:{feishu:{name:'Decision',...(answerers===null?{}:{answerers})}},askFirst:[],elsewhere:[],
  rules:[{name:'r',when:{source:'user',types:['*']},to:'a',cwd:'/tmp',group:'g',tell:'needed'}]};
 const changes=[{table:'config',key:'rules',row:{version:1,value:rules}},
 {table:'keys',key:'channel:feishu',row:{kind:'channel',name:'feishu',hash:digest('synthetic-channel')}},
 {table:'keys',key:'owner:owner',row:{kind:'owner',name:'owner',hash:digest('synthetic-owner')}}];
 for(let id=1;id<=2;id++) {
  changes.push({table:'cards',key:String(id),row:{id,key:`question-${id}`,kind,title:'Choose',text:'Question',options:JSON.stringify(['Windows','Linux']),
   about:`task:question:${id}`,state:initialState,version:1,lane:'',grp:'g',rule:'r',source:'user',agent:'a',session:null,run_id:null,
   choice:null,answer:null,by:null,created_at:new Date(at).toISOString()}});
  changes.push({table:'deliveries',key:`${id}:feishu`,row:{card_id:id,channel:'feishu',version:1,ref:`om_${id}`,given_up:0,not_before:null}});
 }
 let view=commit(db,empty(db),()=>[{version:1,seq:1,at,type:'fixture',changes}]);
 return {db,get view(){return view;},answer(id,given){let result;view=commitLatest(db,'',latest=>{result=decide(latest,{type:'answer',args:[id,given]},at,env);return result.facts;});return result.value;}};
}
const given=(extra={})=>({channel:'feishu',ref:'om_1',by:'ou_owner',choice:0,
 platformEvidence:{platform:'lark',eventId:'event-1',appId:'app',tenantKey:'tenant',operatorTenantKey:'tenant'},...extra});

test('first accepted answer and provenance share one durable fact and rebuild',()=>{
 const s=setup();try {
  assert.equal(s.answer(1,given()).changed,true);
  const card=s.view.get('cards',1),proof=card.answer_provenance;
  assert.equal(proof.kind,'channel_reported');assert.equal(proof.channel,'feishu');assert.equal(proof.ref,'om_1');
  assert.equal(proof.cardVersion,1);assert.equal(proof.about,'task:question:1');assert.equal(card.version,2);
  const fact=readLog(s.db).at(-1);
  const change=fact.changes.find(c=>c.table==='cards'&&c.key==='1');
  assert.equal(change.row.choice,0);assert.deepEqual(change.row.answer_provenance,proof);
  assert.ok(fact.changes.some(c=>c.table==='seen'&&c.row.kind==='answer-provenance'));
  assert.deepEqual(rebuild(s.db).get('cards',1).answer_provenance,proof);
  const run=s.view.select('runs',{})[0];assert.ok(run);
  const job=jobOf(s.view,run,env);assert.deepEqual(job.context.answers[0].provenance,proof);
 } finally{s.db.close();}
});

test('closed or decided cards never overwrite first answer provenance',()=>{
 const s=setup();try{
  s.answer(1,given());const card=s.view.get('cards',1);const count=readLog(s.db).length;
  assert.equal(s.answer(1,given({choice:1,platformEvidence:{not:'valid'}})).changed,false);
  assert.deepEqual(s.view.get('cards',1),card);assert.equal(readLog(s.db).length,count);
 }finally{s.db.close();}
});

test('event reused for another open card is refused atomically',()=>{
 const s=setup();try{s.answer(1,given());const count=readLog(s.db).length;
  assert.throws(()=>s.answer(2,given({ref:'om_2'})),/already belongs/);
  assert.equal(s.view.get('cards',2).state,'open');assert.equal(readLog(s.db).length,count);
 }finally{s.db.close();}
});

test('wrong ref actor and malformed evidence cannot create answer or provenance',()=>{
 for(const change of [{ref:'wrong'},{by:'ou_other'},{platformEvidence:{platform:'lark'}},
  {platformEvidence:{...given().platformEvidence,operatorTenantKey:'other'}},
  {platformEvidence:{...given().platformEvidence,token:'must-not-store'}}]){
  const s=setup();try{assert.throws(()=>s.answer(1,given(change)));assert.equal(s.view.get('cards',1).state,'open');assert.equal(readLog(s.db).length,1);}finally{s.db.close();}
 }
});

test('new reported evidence requires explicit answerers without changing legacy path',()=>{
 const s=setup({answerers:null});try{
  assert.throws(()=>s.answer(1,given()),/explicitly allowed/);
  const old=given();delete old.platformEvidence;s.answer(1,old);
  assert.equal(s.view.get('cards',1).answer_provenance.kind,'channel_legacy');
 }finally{s.db.close();}
});

test('owner link and unattributed callers are not platform identity',()=>{
 for(const [answerOrigin,expected] of [['owner_api','owner_credential'],['card_link','bearer_link'],[undefined,'internal_unattributed']]){
  const s=setup();try{s.answer(1,{choice:0,by:'本人',answerOrigin});const p=s.view.get('cards',1).answer_provenance;assert.equal(p.kind,expected);assert.equal(p.channel,null);assert.equal(p.ref,null);assert.equal(p.platformEvidence,undefined);}finally{s.db.close();}
 }
});

test('projection failure rolls back facts answer provenance and replay index',()=>{
 const s=setup();try{
  s.db.exec("CREATE TEMP TRIGGER reject_card BEFORE UPDATE ON projections WHEN NEW.collection='cards' AND json_extract(NEW.data,'$.state')='decided' BEGIN SELECT RAISE(ABORT,'injected failure'); END");
  assert.throws(()=>s.answer(1,given()),/injected failure/);
  assert.equal(readLog(s.db).length,1);assert.equal(s.view.get('cards',1).state,'open');
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM projections WHERE collection='seen' AND json_extract(data,'$.kind')='answer-provenance'").get().n,0);
  s.db.exec('DROP TRIGGER reject_card');assert.equal(s.answer(1,given()).changed,true);
 }finally{s.db.close();}
});


test('actual HTTP door derives channel from credential and ignores forged owner provenance',async()=>{
 for(const [token,expected] of [['synthetic-channel','channel_reported'],['synthetic-owner','owner_credential']]){
  const s=setup();try{
   const handle=createHandler({now:()=>at,view:()=>s.view,environment:env,commit:'offline-fixture',
    dispatch:(type,args)=>{assert.equal(type,'answer');return s.answer(...args);}});
   const body={...given(),channel:'forged-channel',answerOrigin:'card_link'};
   const response=await handle(new Request('http://offline.test/v1/cards/1/answer',{
    method:'POST',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},body:JSON.stringify(body)}));
   assert.equal(response.status,200);const p=s.view.get('cards',1).answer_provenance;
   assert.equal(p.kind,expected);
   if(expected==='channel_reported')assert.equal(p.channel,'feishu');
   else{assert.equal(p.channel,null);assert.equal(p.actor,'本人');assert.equal(p.platformEvidence,undefined);}
  }finally{s.db.close();}
 }
});

test('unauthenticated HTTP body cannot assert a channel or platform identity',async()=>{
 const s=setup();try{
  const handle=createHandler({now:()=>at,view:()=>s.view,environment:env,commit:'offline-fixture',
   dispatch:()=>{throw Error('unauthenticated request must not dispatch');}});
  const response=await handle(new Request('http://offline.test/v1/cards/1/answer',{
   method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(given())}));
  assert.equal(response.status,401);assert.equal(s.view.get('cards',1).state,'open');
 }finally{s.db.close();}
});


test('old closed history without provenance remains unattributed and unchanged',()=>{
 for(const initialState of ['closed','decided']){
  const s=setup({initialState});try{
   const old=s.view.get('cards',1);assert.equal(old.answer_provenance,undefined);
   assert.equal(s.answer(1,given()).changed,false);
   assert.deepEqual(s.view.get('cards',1),old);assert.equal(readLog(s.db).length,1);
  }finally{s.db.close();}
 }
});

function childAnswer(file,crash) {
 const code=`import {DatabaseSync} from 'node:sqlite';
 import {decide} from ${JSON.stringify(pathToFileURL(`${base}/kernel/decide.ts`).href)};
 import {commitLatest} from ${JSON.stringify(pathToFileURL(`${base}/kernel/store.ts`).href)};
 const db=new DatabaseSync(${JSON.stringify(file)});
 ${crash?`db.function('exit_now',()=>process.exit(81));db.exec("CREATE TEMP TRIGGER crash_projection BEFORE UPDATE ON projections WHEN NEW.collection='cards' AND json_extract(NEW.data,'$.state')='decided' BEGIN SELECT exit_now(); END");`:''}
 commitLatest(db,'',view=>decide(view,{type:'answer',args:[1,${JSON.stringify(given())}]},${at},${JSON.stringify(env)}).facts);
 process.exit(82);`;
 return spawnSync(process.execPath,['--input-type=module','-e',code],{encoding:'utf8',timeout:15000});
}

test('real process exit during projection rolls back answer provenance and fact',()=>{
 const dir=mkdtempSync(join(tmpdir(),'hub-provenance-'));const file=join(dir,'hub.db');
 try{
  const seeded=setup({filename:file});seeded.db.close();const child=childAnswer(file,true);assert.equal(child.status,81,child.stderr);
  const db=new DatabaseSync(file);try{
   const view=openView(db,'');assert.equal(readLog(db).length,1);assert.equal(view.get('cards',1).state,'open');
   assert.equal(view.get('cards',1).answer_provenance,undefined);
   assert.equal(view.select('seen',{kind:'answer-provenance'}).length,0);
   const committed=commitLatest(db,'',latest=>decide(latest,{type:'answer',args:[1,given()]},at,env).facts);
   assert.equal(committed.get('cards',1).answer_provenance.kind,'channel_reported');
  }finally{db.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test('real process exit after commit persists first source and duplicate does not replace it',()=>{
 const dir=mkdtempSync(join(tmpdir(),'hub-provenance-'));const file=join(dir,'hub.db');
 try{
  const seeded=setup({filename:file});seeded.db.close();const child=childAnswer(file,false);assert.equal(child.status,82,child.stderr);
  const db=new DatabaseSync(file);try{
   const before=openView(db,'').get('cards',1);const count=readLog(db).length;let response;
   const view=commitLatest(db,'',latest=>{const r=decide(latest,{type:'answer',args:[1,given({choice:1})]},at,env);response=r.value;return r.facts;});
   assert.equal(response.changed,false);assert.deepEqual(view.get('cards',1),before);assert.equal(readLog(db).length,count);
  }finally{db.close();}
 }finally{rmSync(dir,{recursive:true,force:true});}
});


test('notice refuses new evidence without writes but preserves legacy close',()=>{
 for(const evidence of [{not:'valid'},given().platformEvidence]){
  const s=setup({kind:'notice'});try{
   assert.throws(()=>s.answer(1,given({platformEvidence:evidence})),/only supported for ask/);
   assert.equal(s.view.get('cards',1).state,'open');assert.equal(readLog(s.db).length,1);
   assert.equal(s.view.select('seen',{kind:'answer-provenance'}).length,0);
   assert.equal(s.answer(1,given({platformEvidence:undefined})).state,'closed');
   assert.equal(s.view.get('cards',1).answer_provenance,undefined);
  }finally{s.db.close();}
 }
});

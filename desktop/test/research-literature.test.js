'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { register } = require('../src/floor-actions');
const { perform } = require('../src/literature-order');
const { evidenceGap, surveySources, surveyChecks } = require('../src/research-evidence');
const { checkedOptions } = require('./survey-fixture');

const gap = '尚无低附着地面的对照或反例，无法判断该方向是否比传统控制器值得投入。';
const source = '[[低附着.md]]';
const quote = '低附着工况下传统控制器比改奖励的制动距离更短';
const answer = text => ({ output:text, tail:text });
const tagged = (tag, data) => answer('<<<' + tag + '\n' + JSON.stringify(data) + '\n' + tag + '>>>');

function setup(t, { pause = false, decline = false, lone = false, blind = false, widen = false, pushy = false, limited = false, stubborn = false, panelChange = null, twoGaps = false, explore = false } = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'research-evidence-'));
  t.after(() => fs.rmSync(dir, { recursive:true, force:true }));
  const folder = path.join(dir, 'tita'), vault = path.join(dir, 'vault');
  fs.mkdirSync(folder); fs.mkdirSync(vault);
  fs.writeFileSync(path.join(folder, 'train.py'), '# synthetic research project');
  fs.writeFileSync(path.join(vault, '低附着.md'), quote + '。');
  const calls = [];
  const proposal = { goal:'验证刹车方向', thresholds:[{ key:'distance', label:'距离', op:'<=', target:0.5, unit:'米' }],
    train:'echo train', eval:'echo evaluate', notes:gap };
  const options = [{ title:'改奖励', tradeoff:'需要实测' }, { title:'传统控制', tradeoff:'先比较基线' }];
  const b = register({ dataDir:dir, handle(){}, projectInfo:()=>({folder}),
    backend:()=>({request:async()=>[]}), settings:{ roles:{plan:'claude',research:{provider:'codex',model:'astra'}}, critics:[], notesVault:()=>vault },
    agents:()=>['codex','antigravity','claude'].map(id=>({id})), critic:a=>a==='antigravity'?'claude':'antigravity',
    secretOf:()=>null, notify(){}, send(){}, confirmExternal:async()=>true, expertServices:{offline:()=>true},
    runAI:async(provider, prompt, {activity})=>{
      const call = kind => calls.push({kind,provider,prompt});
      if (prompt.includes('PANEL_CRITIC_JSON')) { call('panel'); return tagged('PANEL_CRITIC_JSON',{items:[panelChange
        ? {point:'能否稳定停车',stance:'disagree',reason:'认为结论已确定',topic:'direction',amendment:{...proposal,notes:'任何初态受外力扰动时都能稳定停车，已经证实'}}
        : {point:'低附着对照',stance:'agree',reason:'纳入对照',topic:'detail'}]}); }
      if (prompt.includes('PANEL_REPLY_JSON')) return tagged('PANEL_REPLY_JSON',{replies:[{n:1,reply:panelChange || 'adopt',replyReason:'先复测传统控制'}]});
      if (prompt.includes('你是收单层的拍板方')) { call('ticket'); return answer(JSON.stringify({
        status:decline?'decline':pause?'unsure':'accept',reason:'核对直接对照',steps:['读低附着对照'],sources:[source],paid:false })); }
      if (activity.name==='核对文献结论') {
        if (limited) throw Error('Error: 429 rate limit reached');
        return JSON.stringify(widen?{supported:false,kept:'低附着工况下传统控制器制动距离更短',unsupported:'任何初态受外力扰动时都能稳定停车'}:{supported:true,kept:quote,unsupported:''});
      }
      if (activity.name==='核对文献依据') {
        call('claim-check');
        return JSON.stringify(/任何初态|外力扰动时都能/.test(prompt.split('方案：')[1]||'')?{ok:false,restated:['任何初态受外力扰动时都能稳定停车']}:{ok:true,restated:[]});
      }
      if (activity.name==='整理开放文献') { call('extract'); assert.match(prompt,new RegExp(quote)); return answer(JSON.stringify({
        title:'低附着对照',method:'同初速试验',data:'台架',result:quote,relevance:'用于选择基线',trust:'限于台架',quote })); }
      if (prompt.includes('OFFICE_ORDER_JSON')) return tagged('OFFICE_ORDER_JSON',{steps:[{action:'比较两个控制方案',result:'调研报告'}],files:[]});
      if (activity.request==='survey') {
        if (activity.step==='draft') {
          call('survey-draft');
          const sources=prompt.includes(quote)?[source,source]:['[[不存在.md]]'];
          return tagged('DOCUMENT_JSON',{options,reason:'先做基线',chosen:'传统控制',sources});
        }
        call('survey-review');
        assert.match(prompt,new RegExp(quote));
        return tagged('DOCUMENT_JSON',{pass:true,note:'按工况比较',checks:blind?[]:checkedOptions(options.map(o=>o.title),quote)});
      }
      if (activity.step==='roadmap') {
        call('roadmap');
        if (!prompt.includes('刚收到的文献回单')) return tagged('ROADMAP_JSON',proposal);
        const tickets = b.tickets.all(folder).filter(row => row.source === 'research');
        if (explore) return tagged('ROADMAP_JSON', { ...proposal, notes: '公开资料未覆盖，先在已批准范围内做探索性对照',
          evidenceDecisions: tickets.map(t => ({ ticket: t.id, action: 'test', reason: '没有取得对应工况原文，不能声称有效',
            hypothesis: '降低初速度可能减少滑移', test: '先在本机仿真比较两档初速度，沿用已批准门槛与协议' })) });
        if (twoGaps && tickets.length === 1) return tagged('ROADMAP_JSON', { ...proposal, notes: '还需核对控制延迟',
          evidenceGap: '控制延迟是否改变基线的优势，需要查独立的延迟对照' });
        assert.match(prompt,new RegExp(quote));
        const restate = pushy && (stubborn || !prompt.includes('上一版方案把这些没有证据'));
        return tagged('ROADMAP_JSON',{...proposal,notes:'低附着工况先复测传统控制基线',evidenceDecisions:tickets.map(t =>
          ({ticket:t.id,action:'change',source:'S1',quote:blind?'从未出现在原文的句子':quote,reason:restate?'文献表明任何初态受外力扰动时都能稳定停车，保留原方案':'新增同初速的传统控制基线'}))});
      }
      throw Error('unexpected '+activity.step);
    }});
  const layers=b.floors.add(folder,(lone?['research']:['survey','research']).map(template=>({template})));
  const lab=layers.at(-1), survey=lone?null:layers[0];
  const start=async()=>{
    b.floors.assign(folder,lab,'research'); b.research.create('research',folder,'研究 tita 刹车');
    await b.research.start('research');
  };
  return {b,folder,lab,survey,calls,start};
}

test('a plain-language decision gap orders literature, then the research lead and panel both see the counterexample', async t=>{
  const {b,folder,lab,survey,calls,start}=setup(t);
  await start();
  const ticket=b.tickets.all(folder)[0], s=b.research.get('research');
  assert.equal(ticket.from,lab);assert.equal(ticket.to,survey);assert.equal(ticket.status,'done');
  assert.deepEqual(calls.map(c=>c.kind),['roadmap','ticket','extract','roadmap','panel']);
  assert.match(calls.at(-1).prompt,new RegExp(quote));
  assert.equal(s.ask.kind,'roadmap');assert.equal(s.roadmap.evidenceDecisions[0].action,'change');
  assert.equal(s.rounds.length,0);
  await b.research.start('research');assert.equal(calls.length,5);
});

test('a new gap after a literature receipt is sent downstairs automatically and both receipts reach the roadmap', async t => {
  const { b, folder, calls, start } = setup(t, { twoGaps: true });
  await start();
  const state = b.research.get('research');
  assert.equal(state.ask.kind, 'roadmap');
  assert.equal(state.rounds.length, 0);
  assert.equal(b.tickets.all(folder).length, 2);
  assert.equal(state.roadmap.evidenceDecisions.length, 2);
  assert.equal(calls.filter(c => c.kind === 'roadmap').length, 3);
  assert.equal(calls.filter(c => c.kind === 'ticket').length, 2);
});

test('unavailable literature can become a reviewed exploratory hypothesis without inventing evidence or starting training', async t => {
  const { b, calls, start } = setup(t, { decline: true, explore: true });
  await start();
  const state = b.research.get('research');
  assert.equal(state.ask.kind, 'roadmap');
  assert.equal(state.roadmap.evidenceDecisions[0].action, 'test');
  assert.ok(state.roadmap.untested.includes('降低初速度可能减少滑移'));
  assert.equal(calls.filter(c => c.kind === 'claim-check').length, 1);
  assert.equal(calls.filter(c => c.kind === 'panel').length, 1);
  assert.equal(state.confirmed, false);
  assert.equal(state.rounds.length, 0);
});

// 「拍板方没把握」 but with steps: between floors the ticket goes ahead as recommended, nobody is asked, and the room that sent it
// wakes on the receipt; the same order and review are used once.
test('an unsure ticket with steps goes ahead without the person; the room wakes on the receipt once', async t=>{
  const {b,folder,calls,start}=setup(t,{pause:true,lone:true});
  await start();
  const ticket=b.tickets.all(folder)[0];
  assert.equal(ticket.from,ticket.to);
  assert.equal(Boolean(ticket.needsUser),false);
  assert.equal(ticket.status,'done');
  await b.research.start('research');
  assert.equal(b.research.get('research').ask.kind,'roadmap');
  assert.equal(b.tickets.all(folder).length,1);
  assert.equal(calls.filter(c=>c.kind==='ticket').length,1);
  assert.equal(calls.filter(c=>c.kind==='panel').length,1);
});

test('declined material and an invented supporting quote cannot unlock training', async t=>{
  for (const settings of [{decline:true},{blind:true}]) {
    const {b,calls,start}=setup(t,settings);
    await start();
    const s=b.research.get('research');
    assert.equal(s.ask.kind,'stuck');assert.equal(s.roadmap,null);assert.equal(s.rounds.length,0);
    assert.equal(calls.filter(c=>c.kind==='panel').length,0);
  }
});

test('a survey replaces an unreadable source by fetching primary material for itself and sends verified comparisons upstairs',async t=>{
  const {b,folder,survey,lab,calls}=setup(t);
  b.floors.assign(folder,survey,'survey');
  b.documents.create(folder,'survey','survey','比较低附着刹车');
  await b.documents.start('survey');
  const state=b.documents.get('survey');
  assert.equal(state.status,'done',state.error);assert.deepEqual(state.draft.sources,[source]);
  assert.equal(state.draft.checks.length,2);assert.match(b.floors.stairs(folder,lab),new RegExp(quote));
  assert.deepEqual(calls.map(c=>c.kind),['survey-draft','ticket','extract','survey-draft','survey-review']);
});

test('a yes without source-specific comparisons never publishes a survey',async t=>{
  const {b,folder,survey}=setup(t,{blind:true});
  b.floors.assign(folder,survey,'survey');b.documents.create(folder,'survey','survey','对照');
  await b.documents.start('survey');
  assert.equal(b.documents.get('survey').status,'waiting');
  assert.ok(!b.floors.floor(folder,survey).handoff);assert.equal(b.tickets.all(folder).length,1);
});

test('alternative searches reuse papers across catalogues and keep partial work for the next attempt',async ()=>{
  const queries=[],reads=[], t={order:{search:'specific',alternative:'broader',limit:6,minimum:2,sources:[]},source:'r',why:'对比研究'};
  const one={url:'https://arxiv.org/abs/2411.00001',download:'one'}, two={url:'https://arxiv.org/abs/2411.00002',download:'two'};
  let enough=false;
  const deps={t,folder:os.tmpdir(),lookup:async q=>{queries.push(q);return q==='broader'?[{...one,url:one.url.replace('/abs/','/pdf/')},...(enough?[two]:[])]:[one];},
    read:async addr=>{reads.push(addr);return {text:addr + " " + quote};},
    offices:{call:async()=>JSON.stringify({title:'对照',data:'合成',method:'对照',result:quote,trust:'合成',relevance:'考虑',quote})}};
  assert.match(await perform(deps),/^已读 1 篇（检索上限 6 篇），比要的少 1 篇。/);   // handed over as it is, with what is short
  assert.deepEqual(queries,['specific','broader']);assert.deepEqual(reads,['one']);
  enough=true;assert.match(await perform(deps),/已读 2 篇/);assert.deepEqual(reads,['one','two']);
});

test('source aliases count once, failed reads cannot back a decision, ordinary uncertainties remain notes',async()=>{
  const {records,missing}=await surveySources(['A','[[A.md]]','B','missing'],[],async()=>({S1:quote,S2:quote}));
  assert.equal(records.length,1);assert.deepEqual(missing,['missing']);
  assert.equal(surveyChecks({options:[{title:'A'}]},{checks:checkedOptions(['A'],'原文里找不到这句话')},records),null);
  assert.equal(evidenceGap({evidenceGap:'无'},'设置已确认'),'');
  assert.ok(evidenceGap({},gap));assert.equal(evidenceGap({},'尚无奖励曲线，先按确认的计划跑基线。'),'');
});


test('a single passage must identify both alternatives before it can back both comparisons',()=>{
  const { comparisonGap }=require('../src/research-evidence');
  const titles=['改奖励','传统控制'];
  function check(text) {
    return surveyChecks({options:titles.map(title=>({title}))},{checks:checkedOptions(titles,text)},[{id:'S1',source,text}]);
  }
  assert.match(comparisonGap(check('只在干燥平面上控制了初速度')),/重复引用/);
  assert.equal(comparisonGap(check(quote)),'');
});

test('two different catalogue records with identical original text count as one and cost one extraction',async()=>{
  let extractions=0;
  const t={order:{sources:[],search:'braking',limit:2,minimum:2},why:'比较方法'};
  assert.match(await perform({t,folder:os.tmpdir(),lookup:async()=>[1,2].map(n=>({url:'https://arxiv.org/abs/0000.0000'+n,download:'paper'+n})),
    read:async()=>({text:quote}),offices:{call:async()=>{extractions++; return JSON.stringify({method:'对照',data:'实测',result:quote,relevance:'选方向',trust:'台架',quote});}}}),
    /^已读 1 篇（检索上限 2 篇），比要的少 1 篇。/);
  assert.equal(extractions,1);
});

test('an old saved roadmap and receipt are rechecked from the primary note before confirmation',async t=>{
  const {b,folder,calls,start}=setup(t);
  await start();
  const state=b.research.get('research');
  delete state.roadmap.evidenceReviewed;
  delete state.roadmap.evidenceDecisions;
  const old=b.tickets.all(folder)[0];
  delete old.papers[0].excerpt;
  b.floors.save();
  state.status='stopped'; b.research.save(state);
  const prior=calls.length;
  await b.research.restore(folder,'research',{});
  assert.equal(calls.length,prior,'a deliberately stopped room must stay stopped');
  state.status='waiting'; b.research.save(state);
  assert.throws(()=>b.research.confirm('research'),/先等补充资料/);
  await b.research.start('research');
  const checked=b.research.get('research');
  assert.equal(checked.roadmap.evidenceDecisions[0].quote,quote);
  assert.equal(checked.ask.kind,'roadmap');assert.equal(checked.rounds.length,0);
  assert.equal(calls.filter(c=>c.kind==='extract').length,1);
});

test('the public full-text reader negotiates XML at the Europe PMC endpoint',async t=>{
  const https=require('node:https');
  const { PassThrough }=require('node:stream');
  const { EventEmitter }=require('node:events');
  t.mock.method(https,'get',(_url,opts,receive)=>{
    const req=new EventEmitter();
    process.nextTick(()=>{
      const res=new PassThrough();
      res.statusCode=opts.headers.Accept==='application/xml'?200:406;
      res.headers={'content-type':'application/xml'};
      receive(res); res.end('<article>Measured on a test bench</article>'); req.emit('close');
    });
    return req;
  });
  const official=require('../src/public-document');
  const result=await official.readOfficial('https://www.ebi.ac.uk/europepmc/webservices/rest/PMC123/fullTextXML',0,true);
  assert.equal(result.extension,'xml'); assert.equal(result.text,'Measured on a test bench');
});

test('a declined source stays unresolved after a text-only retry; a readable attachment can support a fresh decision',async t=>{
  const {b,calls,start}=setup(t,{decline:true});
  await start();
  b.research.retry('research',{note:'再试一次'}); await b.research.start('research');
  assert.equal(b.research.get('research').ask.kind,'stuck');
  assert.equal(calls.filter(c=>c.kind==='roadmap').length,3, 'the lead may propose exploration, but this fixture still tries to cite the unavailable source');
  b.research.retry('research',{note:'补上对照原文',files:['低附着.md']}); await b.research.start('research');
  const s=b.research.get('research');
  assert.equal(s.ask.kind,'roadmap');assert.equal(s.roadmap.evidenceDecisions[0].quote,quote);
  assert.equal(calls.filter(c=>c.kind==='panel').length,1);
});

test('a shorter model suggestion cannot override the requested number of papers; a ceiling remains a ceiling',()=>{
  const { requiredSources }=require('../src/literature-order');
  const order={limit:6,minimum:1,sources:[]};
  assert.equal(requiredSources(order,{why:'查六篇原文以选方向'}),6);
  assert.equal(requiredSources(order,{text:'至少 6 篇不同的原文'}),6);
  assert.equal(requiredSources(order,{text:'最多查六篇，有直接对照即可'}),1);
  assert.equal(requiredSources(order,{text:'最多 6 篇，有直接对照即可'}),1);
  assert.equal(requiredSources(order,{text:'换一种方法'}),1);
});

test('a full page of unavailable arXiv hits still falls through to readable Europe PMC originals',async()=>{
  const queries=[],read=[];
  const t={why:'查制动对照',order:{search:'braking',limit:1,sources:[]}};
  await perform({t,folder:os.tmpdir(),fetcher:async url=>{
    queries.push(url.hostname);
    return url.hostname==='export.arxiv.org'
      ? {ok:true,text:async()=>'<feed><entry><id>http://arxiv.org/abs/2501.00001</id></entry></feed>'}
      : {ok:true,json:async()=>({resultList:{result:[{isOpenAccess:'Y',pmcid:'PMC123',title:'同初态对照'}]}})};
  },read:async url=>{
    read.push(url);
    if(url.startsWith('https://arxiv.org/')) throw Error('这份全文不可读');
    return {text:quote};
  },offices:{call:async()=>JSON.stringify({method:'对照',data:'低附着',result:quote,relevance:'比较',trust:'台架',quote})}});
  assert.deepEqual(queries,['export.arxiv.org','www.ebi.ac.uk']);
  assert.equal(read.length,2);
  assert.equal(t.papers.length,1); assert.match(t.papers[0].link,/PMC123$/);
});

test('an invented quote is a failed excerpt and a widened conclusion is cut back to what the original tested',async()=>{
  const original='本文只研究了受控初态下的制动，没有测试外力扰动。实验在平地上重复 20 次，全部在两秒内停稳。';
  const widened='任何初态均能稳定停车，包括外力扰动';
  const calls=[];
  const offices={
    job:(kind,skip=[])=>{const id=['deepseek','antigravity','claude'].find(p=>!skip.includes(p)); if(!id) throw Error('没有可用的 AI'); return {provider:id};},
    call:async(job,prompt,folder,source,purpose)=>{
      calls.push([job.provider,purpose]);
      if(purpose==='核对文献结论'){
        assert.match(prompt,new RegExp(widened));assert.match(prompt,/受控初态/);
        return JSON.stringify({supported:false,kept:'受控初态下能在两秒内停稳',unsupported:'任何初态、外力扰动下也能停车'});
      }
      // the first 执行员 quotes a sentence the paper never wrote; the next one quotes the real limitation
      return JSON.stringify({method:'台架对照',data:'20 次',result:widened,relevance:'刹车方向',trust:'台架',
        quote: job.provider==='glm' ? '任何初态下都能稳定停车' : '本文只研究了受控初态下的制动，没有测试外力扰动。'});
    }};
  const t={order:{sources:['https://arxiv.org/abs/2411.00009'],limit:1},source:'r',why:'刹车',runner:{provider:'glm'}};
  const receipt=await perform({t,folder:os.tmpdir(),read:async()=>({text:original}),offices});
  assert.deepEqual(calls,[['glm','整理开放文献'],['deepseek','整理开放文献'],['antigravity','核对文献结论']]);
  const [p]=t.papers;
  assert.equal(p.excerpt,'本文只研究了受控初态下的制动，没有测试外力扰动。');
  assert.equal(p.result,'受控初态下能在两秒内停稳');
  assert.equal(p.gap,'任何初态、外力扰动下也能停车');
  assert.equal(p.checkedBy,'antigravity');
  assert.match(receipt,/缺证据：任何初态/);
  assert.doesNotMatch(receipt.split('（缺证据')[0],/任何初态/);
  const { ticketEvidence }=require('../src/research-evidence');
  const s1=ticketEvidence({id:'x',text:'q',papers:t.papers}).sources[0];
  assert.equal(s1.result,'受控初态下能在两秒内停稳');assert.match(s1.gap,/^缺证据：/);
  // a conclusion the original supports stays as it is
  const t2={order:{sources:['https://arxiv.org/abs/2411.00010'],limit:1},source:'r',why:'刹车',runner:{provider:'deepseek'}};
  await perform({t:t2,folder:os.tmpdir(),read:async()=>({text:original}),offices:{...offices,call:async(job,prompt,f,s,purpose)=>purpose==='核对文献结论'
    ? JSON.stringify({supported:true,kept:'受控初态下两秒内停稳',unsupported:''})
    : JSON.stringify({method:'台架',data:'20 次',result:'受控初态下两秒内停稳',relevance:'刹车',trust:'台架',quote:'全部在两秒内停稳'})}});
  assert.equal(t2.papers[0].result,'受控初态下两秒内停稳');assert.equal(t2.papers[0].gap,undefined);
  // both 执行员 invent the quote: nothing is kept
  const t3={order:{sources:['https://arxiv.org/abs/2411.00011'],limit:1},source:'r',why:'刹车',runner:{provider:'glm'}};
  await assert.rejects(perform({t:t3,folder:os.tmpdir(),read:async()=>({text:original}),offices:{...offices,call:async()=>JSON.stringify({method:'a',data:'b',result:widened,relevance:'c',trust:'d',quote:'任何初态下都能稳定停车'})}}),/原文|文献/);
  assert.equal((t3.papers||[]).length,0);
  // a quote copied with other typesetting (straight quotes and commas, a word broken across a PDF line) still counts
  const t4={order:{sources:['https://arxiv.org/abs/2411.00012'],limit:1},source:'r',why:'刹车',runner:{provider:'deepseek'}};
  await perform({t:t4,folder:os.tmpdir(),read:async()=>({text:'The “brake con- troller” stops within 2 s, under controlled starts.'}),offices:{...offices,call:async(job,prompt,f,s,purpose)=>purpose==='核对文献结论'
    ? JSON.stringify({supported:true,kept:'x',unsupported:''})
    : JSON.stringify({method:'a',data:'b',result:'stops within 2 s',relevance:'c',trust:'d',quote:'The "brake controller" stops within 2 s'})}});
  // what is kept is the original's own passage, not the reader's copy
  assert.equal(t4.papers.length,1);assert.equal(t4.papers[0].excerpt,'The “brake con- troller” stops within 2 s');
  // a number changed in the copy never matches: "2- 5 m" is not "25 m", "10³ N" is not "103 N"
  for (const [text, quote] of [['Stopping distance was 2- 5 m on dry ground.','Stopping distance was 25 m on dry ground'],
    ['The peak brake force reached 10³ N in all trials.','The peak brake force reached 103 N in all trials']]) {
    const tn={order:{sources:['https://arxiv.org/abs/2411.00013'],limit:1},source:'r',why:'刹车',runner:{provider:'deepseek'}};
    await assert.rejects(perform({t:tn,folder:os.tmpdir(),read:async()=>({text}),offices:{...offices,call:async(job,prompt,f,s,purpose)=>purpose==='核对文献结论'
      ? JSON.stringify({supported:true,kept:'x',unsupported:''})
      : JSON.stringify({method:'a',data:'b',result:'r',relevance:'c',trust:'d',quote})}}),/跳过|原文/, quote);
    assert.equal((tn.papers||[]).length,0, quote);
  }
});
// one paper whose excerpt cannot be checked against its text is left out; the other papers of the order are still read
test('a paper with no checkable excerpt is skipped, not the whole order',async()=>{
  const texts={'https://arxiv.org/abs/2411.00020':'第一篇：受控初态下两秒内停稳，重复二十次。','https://arxiv.org/abs/2411.00021':'第二篇：低附着路面制动距离更长，重复十次。'};
  let reading='';
  const offices={job:(kind,skip=[])=>{const id=['deepseek','antigravity'].find(p=>!skip.includes(p)); if(!id) throw Error('没有可用的 AI'); return {provider:id};},
    call:async(job,prompt,f,s,purpose)=>purpose==='核对文献结论'?JSON.stringify({supported:true,kept:'x',unsupported:''})
      :JSON.stringify({method:'a',data:'b',result:'r',relevance:'c',trust:'d',quote:reading.startsWith('第一篇')?'从来没有写过的一句话':'低附着路面制动距离更长'})};
  const t={order:{sources:Object.keys(texts),limit:2},source:'r',why:'刹车',runner:{provider:'deepseek'}};
  assert.match(await perform({t,folder:os.tmpdir(),read:async(url)=>{reading=texts[url.replace('/pdf/','/abs/').replace(/\.pdf$/,'')]||Object.values(texts)[Object.keys(texts).indexOf(url)]||'';return {text:reading};},offices}),/^已读 1 篇[^\n]*还没读到原文的指定资料：https:\/\/arxiv\.org\/abs\/2411\.00020/);
  assert.equal(t.papers.length,1);assert.match(t.papers[0].excerpt,/低附着/);
});

test('a claim the literature did not support never reaches the roadmap as evidence, and an unchecked one is not evidence either',async t=>{
  // the lead restates the rejected claim: told once, it rewrites; the claim stays only as a question still to test
  {
    const {b,calls,start}=setup(t,{widen:true,pushy:true});
    await start();
    const s=b.research.get('research');
    assert.equal(calls.filter(c=>c.kind==='claim-check').length,2);
    assert.equal(s.ask.kind,'roadmap');assert.equal(s.rounds.length,0);
    assert.doesNotMatch(s.roadmap.evidenceDecisions[0].reason,/任何初态/);
    assert.deepEqual(s.roadmap.untested,['任何初态受外力扰动时都能稳定停车']);
    assert.match(s.roadmap.notes,/待测（文献未证实）：任何初态/);
  }
  // still restated after being told: the room stops before the person's confirmation, no training
  {
    const {b,start}=setup(t,{widen:true,pushy:true,stubborn:true});
    await start();
    const s=b.research.get('research');
    assert.equal(s.ask.kind,'stuck');assert.equal(s.roadmap,null);assert.equal(s.rounds.length,0);
  }
  // both literature checkers rate-limited: the result goes into the receipt as unchecked, not as evidence
  {
    const {b,folder,calls,start}=setup(t,{limited:true});
    await start();
    const [p]=b.tickets.all(folder)[0].papers;
    assert.equal(p.unchecked,true);
    const { ticketEvidence }=require('../src/research-evidence');
    const s1=ticketEvidence(b.tickets.all(folder)[0]).sources[0];
    assert.equal(s1.result,undefined);assert.match(s1.unverified,/^未经核对：/);
    assert.ok(calls.some(c=>c.kind==='claim-check'));
    assert.deepEqual(b.research.get('research').roadmap.untested,[quote]);
  }
  // a note saved before the check existed (an order half read before this version) counts as unchecked too
  const { paperClaim }=require('../src/research-evidence');
  assert.deepEqual(paperClaim({result:'旧结论'}),{unverified:'未经核对：旧结论',checked:false});
  assert.deepEqual(paperClaim({result:'新结论',checkedBy:'claude'}),{result:'新结论'});
});

test('unsupported scope cannot enter the final roadmap through an adopted or user-selected amendment', async t => {
  for (const reply of ['adopt', 'reject']) {
    const {b, folder, start} = setup(t, { widen:true, panelChange:reply });
    await start();
    const state = b.research.get('research');
    if (reply === 'adopt') {
      assert.equal(state.ask.kind, 'stuck');
      assert.match(state.ask.words, /没有证据/);
      assert.ok(!state.roadmap);
    } else {
      const item = state.roadmap.review.items[0].id;
      const choice = { request:'research', item };
      await assert.rejects(b.pivotReviewChoice(folder, {...choice, side:'critic'}), /没有证据/);
      assert.deepEqual(b.research.get('research').roadmap, state.roadmap);
      await b.pivotReviewChoice(folder, {...choice, side:'planner'});
      assert.equal(b.research.get('research').roadmap.review.items[0].choice, 'planner');
    }
  }
});

test('a mixed order keeps every named source and searches for the exact missing original', async () => {
  const {openSource, requiredSources} = require('../src/literature-order');
  const {sourceKey} = require('../src/research-evidence');
  const dois = ['https://doi.org/10.1016/S0004-3702(98)00076-1','https://doi.org/10.1016/S0004-3702(99)00001-1'];
  assert.deepEqual(dois.map(s => openSource('[' + s + ']（原论文）').url), dois);
  assert.equal(requiredSources({sources:dois}), 2);
  const pmlr = 'https://proceedings.mlr.press/v70/example.html';
  assert.equal(sourceKey(openSource(pmlr).download), sourceKey(pmlr));
  const first = 'https://arxiv.org/abs/2411.00001', target = 'https://publisher.example/paper/comparison';
  const t = { autoRetried:true, order:{sources:[first], unresolved:[target], search:'braking comparison', limit:2} };
  const calls = [], read = [];
  let available = false;
  const deps = { t, folder:os.tmpdir(), read:async url => {if (url === target) throw Error('要登录才能看'); read.push(url); return {text:url+' '+quote};},
    offices:{call:async()=>JSON.stringify({title:'对照', method:'比较',data:'论文',result:quote,trust:'台架',relevance:'验证基线',quote})},
    lookup:async q => {calls.push(q); return [{url:dois[0],download:'open.pdf',aliases: available ? [target] : []}];} };
  // not found anywhere: what was read is handed over with one other paper in its place, and the one missing is named, never passed off as read
  assert.match(await perform(deps), /^已读 2 篇[^\n]*还没读到原文的指定资料：https:\/\/publisher\.example\/paper\/comparison（要登录才能看）。其中 1 篇是另外找来的/);
  assert.deepEqual([t.unread, t.papers[1].requested], [[target], undefined]);
  t.papers.length = 1; read.length = 1;
  available = true;
  assert.match(await perform(deps), /^已读 2 篇（检索上限 2 篇）。\n/);
  assert.equal(t.papers[1].requested,target); assert.equal(t.unread,undefined);
  assert.ok(calls.includes('braking comparison'));
  assert.deepEqual(read,['https://arxiv.org/pdf/2411.00001','open.pdf']);
});

// Only one AI connected: the plan is still checked (by that AI, with a fresh read) instead of the floor stopping for good.
test('the claim check falls back to the plan author when no other AI is connected', async()=>{
  const { Research } = require('../src/research');
  const asked = [];
  const self = { who: () => null, relay: () => ({ candidates: [], allow: () => true }),
    runAI: async (pid) => { asked.push(pid); return '{"ok":true,"restated":[]}'; } };
  await Research.prototype._claimCheck.call(self, { folder: '/tmp/x', request: 'r' }, 'claude', [{ claim: '外力扰动下也能停' }], { goal: 'g' });
  assert.deepEqual(asked, ['claude']);
});

// 2026-12-04, the person: the floor searches for itself, and asks for literature only when what it found is really not enough.
const longAbstract = 'We study driver and pilot fatigue detection with a YOLO detector on cockpit video. ' + quote + '。 ' + 'Results on a simulator dataset are reported with precision and recall. '.repeat(3);
const extractor = { call:async()=>JSON.stringify({title:'对照',data:'模拟器',method:'YOLO',result:quote,trust:'模拟',relevance:'可引用',quote}) };

test('a fatigue-dataset ticket searches public sources when the reviewer asks the person for an identifier', async t => {
  const { b, folder, lab } = setup(t);
  b.floors.floor(folder, lab).goal = '基于YOLO的飞行员疲劳检测';
  b.floors.assign(folder, lab, 'research');
  let paid = false;
  b.tickets.offices.draft = async () => ({ job: { provider: 'codex' }, text: JSON.stringify({
    status: 'unsure', reason: '请申请方提供数据集名称、论文标题或 DOI', paid,
    ...(paid ? { steps: ['在需要付费的文献库核对原文'], search: 'pilot fatigue detection', limit: 2 } : {}),
  }) });
  const queries = [];
  const abstract = 'This paper reports pilot drowsiness detection in a flight simulator. It describes a cockpit-video dataset '
    + 'with video-level annotations of eye closure. The dataset does not supply bounding boxes and the participants were not assessed during real flights.';
  b.tickets.dispatch = (root, row) => perform({ folder: root, t: row,
    lookup: async query => { queries.push(query); return []; },
    wide: { openalex: async () => [{ title: 'Pilot drowsiness in a simulator', year: 2025,
      link: 'https://doi.org/10.1234/pilot', doi: '10.1234/pilot', abstract }] },
    offices: { call: async () => JSON.stringify({ title: '飞行模拟器', method: '摄像头', data: '模拟器',
      result: abstract, trust: '仅模拟器', relevance: '候选数据', quote: abstract }) },
  });
  const ask = (text) => b.tickets.request(folder, 'research', { kind: 'literature', text, why: '核对证据范围' });
  const result = await ask('请核对原始论文和数据发布页，注明受试者是否包含飞行员，以及有无框标注');
  assert.equal(result.status, 'done', result.decision);
  assert.equal(result.needsUser, undefined);
  assert.equal(queries[0], 'pilot drowsiness detection dataset');
  assert.match(result.result, /仅据摘要/);
  const searched = queries.length;
  const named = await ask('基于YOLO的飞行员疲劳检测，只核对指定文献 https://doi.org/10.1234/target');
  assert.notEqual(named.status, 'done');
  paid = true;
  const gated = await ask('基于YOLO的飞行员疲劳检测，查公开数据集的使用条件');
  assert.equal(gated.needsUser, true);
  assert.equal(queries.length, searched);
});

test('a reading limit is not a demand: one checkable paper answers an order with no stated minimum', async()=>{
  const t={order:{sources:[],search:'braking',limit:6},why:'比较方法'};
  const result=await perform({t,folder:os.tmpdir(),wide:{},lookup:async()=>[{url:'https://arxiv.org/abs/2411.00001',download:'one'}],
    read:async()=>({text:quote}),offices:extractor});
  assert.match(result,/已读 1 篇/);
});

test('before asking the person, the wider scholarly indexes are searched and an abstract can be read and checked', async()=>{
  const asked=[];
  const t={order:{sources:[],search:'YOLO pilot fatigue detection',alternative:'driver drowsiness detection deep learning',limit:3,minimum:2},why:'论文引用'};
  const wide={
    openalex:async(q,n,from)=>{asked.push(['openalex',q,from]);return [
      {title:'Pilot fatigue detection with YOLO',year:2023,doi:'10.1234/pilot.1',link:'https://doi.org/10.1234/pilot.1',abstract:longAbstract},
      {title:'No abstract here',year:2022,doi:'10.1234/none',link:'https://doi.org/10.1234/none',abstract:''},
    ];},
    arxiv:async(q)=>{asked.push(['arxiv',q]);return [{title:'Drowsy driver YOLOv8',year:2024,arxiv:'2401.00002',link:'https://arxiv.org/abs/2401.00002',abstract:longAbstract.replace('YOLO detector','YOLOv8 model')}];},
    semanticscholar:async()=>{throw Error('Semantic Scholar 暂时不可用（429）');},
  };
  const reads=[];
  const result=await perform({t,folder:os.tmpdir(),lookup:async()=>[],wide,read:async addr=>{reads.push(addr);return {text:'full text of the arXiv paper. '+quote};},offices:extractor});
  assert.match(result,/已读 2 篇/);
  assert.match(result,/仅据摘要/);
  assert.deepEqual(reads,['https://arxiv.org/pdf/2401.00002'],'only an open archive is downloaded; a DOI paper is read from its abstract');
  assert.equal(t.papers.find(p=>p.link==='https://doi.org/10.1234/pilot.1').depth,'摘要');
  assert.ok(asked[0][2] <= new Date().getFullYear()-10,'the wide search looks back further than the last few years');
});

test('only when every library came back short is the person asked, and the message says where the floor looked', async()=>{
  const t={order:{sources:[],search:'YOLO pilot fatigue detection',alternative:'pilot drowsiness',limit:3},why:'论文引用'};
  const wide={openalex:async()=>[],semanticscholar:async()=>[]};
  await assert.rejects(perform({t,folder:os.tmpdir(),lookup:async()=>[],wide,read:async()=>({text:quote}),offices:extractor}),
    e=>e.needsMaterial && /已用「YOLO pilot fatigue detection」「pilot drowsiness」在/.test(e.message) && /OpenAlex/.test(e.message));
});

test('papers the floor already holds are looked up first, and every connected library is asked side by side', async()=>{
  const asked=[];
  const t={order:{sources:[],search:'pilot fatigue',limit:2,minimum:2},why:'论文引用'};
  const lib=name=>async q=>{asked.push(name);return name==='crossref'?[{title:'Pilot fatigue with YOLO',doi:'10.1234/pilot.1',link:'https://doi.org/10.1234/pilot.1',abstract:longAbstract}]:[];};
  const wide=Object.fromEntries(['openalex','semanticscholar','dblp','pubmed','hal','zenodo','crossref','core'].map(id=>[id,lib(id)]));
  const seeds=[{title:'Fatigue detection from cockpit video',arxiv:'2402.00003',link:'https://arxiv.org/abs/2402.00003'}];
  const reads=[];
  const result=await perform({t,folder:os.tmpdir(),lookup:async()=>[],wide,seeds,read:async a=>{reads.push(a);return {text:'cockpit video. '+quote};},offices:extractor});
  assert.match(result,/已读 2 篇/);
  assert.deepEqual(reads,['https://arxiv.org/pdf/2402.00003']);
  assert.equal(asked.length,8);
});

'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {convene, selectCritic, amendOutline, pending} = require('../src/planning-review');

test('seat honors user preference, Gemini, then independent fallback', () => {
  const choose = (preferred,available) => selectCritic('claude', {preferred,available,fallback:() => 'deepseek'});
  assert.deepEqual(choose(['claude','codex'],['antigravity','claude','codex']),{critic:'codex',standIn:false});
  assert.deepEqual(choose([],['claude','codex','antigravity']),{critic:'antigravity',standIn:false});
  // DeepSeek (V4.1 Flash only) has no strong model for a hard review: another AI is chosen while one can be
  assert.deepEqual(choose([],['claude','codex','deepseek']),{critic:'codex',standIn:true});
  assert.deepEqual(choose([],['claude','deepseek']),{critic:'deepseek',standIn:true});
  assert.deepEqual(choose(['deepseek'],['claude','codex','deepseek']),{critic:'deepseek',standIn:false});
  assert.equal(choose(['claude'],['claude']),null);
});

const proposal = {goal:'保存条目', modules:[{what:'记录日期', tech:'沿用旧格式'}]};
const rows = [
  {point:'门槛',topic:'threshold',stance:'disagree',reason:'需要验证',amendment:{path:['goal'],value:'通过统一协议验证'}},
  {point:'结构',topic:'detail',stance:'disagree',reason:'便于迁移',amendment:{path:['modules',0,'tech'],value:'兼容旧版本'}},
  {point:'用词',topic:'detail',stance:'disagree',reason:'便于理解',amendment:{path:['modules',0,'what'],value:'记下日期'}},
  {point:'划分',topic:'detail',stance:'agree',reason:'各模块有独立的验收标准'},
];
const replies = rows.map((_,i) => ({n:i+1,reply:['reject','adopt','reject','adopt'][i],replyReason:'检查过了'}));
const options = {planner:'claude',critic:'antigravity',proposal,context:'验证保存协议',apply:amendOutline,
  validate:plan => typeof plan?.goal === 'string',outline:true};

test('one critic turn and one planner reply apply an adopted change; only key disagreements wait', async () => {
  const calls = [];
  const result = await convene({...options,run:async (id,prompt) => {
    calls.push(id);
    return prompt.includes('PANEL_CRITIC_JSON') ? JSON.stringify({items:rows}) : JSON.stringify({replies});
  }});
  assert.deepEqual(calls,['antigravity','claude']);
  assert.equal(proposal.modules[0].tech,'沿用旧格式');
  assert.equal(result.proposal.modules[0].tech,'兼容旧版本');
  const undecided = result.review.items.filter(pending);
  assert.equal(undecided.length,1);
  assert.equal(result.alternatives[undecided[0].id].goal, '通过统一协议验证');
  assert.equal(result.alternatives[undecided[0].id].modules[0].tech,'兼容旧版本');
  assert.deepEqual(Object.keys(result.review).sort(),['critic','items','planner','standIn']);
  assert.deepEqual(Object.keys(undecided[0]).sort(),['choice','id','key','point','reason','reply','replyReason','stance']);
});

test('live reviewer quota failure selects one replacement; malformed or incomplete replies do not loop', async () => {
  const calls = [];
  const run = async (id,prompt) => {
    calls.push(id);
    if (id === 'antigravity') throw new Error('Gemini 的额度用完了');
    return JSON.stringify(prompt.includes('PANEL_CRITIC_JSON') ? {items:rows} : {replies});
  };
  const result = await convene({...options,run,replacement:()=>'codex'});
  assert.deepEqual([result.review.critic,result.review.standIn], ['codex',true]);
  assert.deepEqual(calls,['antigravity','codex','claude']);
  await assert.rejects(convene({...options,run:async id => JSON.stringify(id === 'claude' ? {replies:[]} : {items:rows})}),/逐条回应/);
  await assert.rejects(convene({...options,run:async () => 'bad'}),/格式/);
});

test('review strips credentials from opinions and cannot change providers or authorization through design patches', async () => {
  const row = {point:'验证格式',stance:'agree',topic:'detail',reason:'secret=never-keep-this'};
  const result = await convene({...options,run:async id => JSON.stringify(id === 'claude'
    ? {replies:[{n:1,reply:'adopt',replyReason:'token=remove-me'}]} : {items:[row]})});
  assert.doesNotMatch(JSON.stringify(result.review),/never-keep|remove-me/);
  for (const path of [['modules',0,'dispatch'], ['professional','interfaces'],['__proto__'],['modules.0','tech']]) {
    assert.throws(()=>amendOutline(proposal,{path,value:'new'}),/分配|约束/);
  }
  assert.throws(()=>amendOutline(proposal,{path:['goal'],value:'ghp_' + 'a'.repeat(35)}),/凭证/);
});

test('a definite expired session or unavailable service gets a single stand-in; approval, cancellation and ambiguous failures do not', async () => {
  const {failureWords} = require('../src/planner');
  for (const message of ['401 Unauthorized',failureWords('Gemini','503 service unavailable'),failureWords('Gemini','login required')]) {
    const visited = [];
    const result = await convene({...options, replacement:() => 'codex', run:async id => {
      visited.push(id);
      if (id === 'antigravity') throw new Error(message);
      return JSON.stringify(id === 'claude' ? {replies} : {items:rows});
    }});
    assert.equal(result.review.standIn,true);
    assert.deepEqual(visited,['antigravity','codex','claude']);
  }
  for (const message of ['已取消','预算变化，quota','permission denied',failureWords('Gemini','unknown exit')]) {
    let attempts = 0;
    await assert.rejects(convene({...options,replacement:() => 'codex',run:async () => {attempts++;throw new Error(message);}}));
    assert.equal(attempts,1);
  }
});

test('conflicting edits cannot overwrite each other; private data and extra fields never become stored alternatives', async () => {
  const first = {...rows[0], stance:'disagree', amendment:{path:['goal'],value:'一个方案'}};
  const alternate = {...first, amendment:{path:['goal'],value:'另一个方案'}};
  let asked = '';
  const result = await convene({...options,run:async (_, prompt) => {
    if (prompt.includes('PANEL_CRITIC_JSON')) return JSON.stringify({items:[first,alternate]});
    asked = prompt;
    return JSON.stringify({replies:[{n:1,reply:'adopt',replyReason:'更清楚'},{n:2,reply:'adopt',replyReason:'也对'}]});
  }});
  assert.doesNotMatch(asked,/另一个方案/, 'only the first change to one place can be applied; the other stays an opinion');
  assert.equal(result.proposal.goal,'一个方案');
  assert.deepEqual(result.review.items.map(x => x.reply),['adopt','reject']);
  for (const value of ['token=unquoted-secret','Bearer abc123','/home/alice/private/items','gho_' + 'Q'.repeat(30)]) {
    assert.throws(() => amendOutline(proposal,{path:['goal'],value}),/凭证/);
  }
  assert.throws(() => amendOutline(proposal,{path:['goal'],value:'新目标',prompt:'hidden prompt'}),/修改不完整/);
});

// 能收就收、检查按难度 (2026-12-23)
test('a hearing survives badly written opinions, and the planner is not asked when nothing is left to answer', async () => {
  let runs = 0;
  const agree = {point:'顺序',topic:'detail',stance:'agree',reason:'合理'};
  const hear = items => convene({...options,run:async () => {runs++; return JSON.stringify({items});}});
  const settled = await hear([agree,{point:'没有立场'},{...agree,topic:'没听过的分类'}]);
  assert.equal(runs,1);
  assert.deepEqual(settled.review.items.map(x => [x.reply,x.stance]),[['adopt','agree'],['adopt','agree']]);
  assert.deepEqual(settled.changes,{});
  assert.equal((await hear([])).review.items.length,0, '没有意见也是一种意见');
  await assert.rejects(hear([{point:'只有这句'}]),/没有写清/);
});

// 托管: a key split is settled without the person. A stricter threshold/protocol takes the critic's check; a disputed change of
// direction keeps the plan's course. Nothing is left waiting, and the record says it was 托管仲裁.
test('托管 arbitration settles key splits by the steadier side and leaves nothing for the person', async () => {
  const split = [
    {point:'门槛',topic:'threshold',stance:'disagree',reason:'需要更严',amendment:{path:['goal'],value:'通过统一协议验证'}},
    {point:'方向',topic:'direction',stance:'disagree',reason:'换个方向',amendment:{path:['modules',0,'what'],value:'改做别的'}},
  ];
  const run = async (_, prompt) => JSON.stringify(prompt.includes('PANEL_CRITIC_JSON') ? {items:split}
    : {replies:[{n:1,reply:'reject',replyReason:'原门槛够用'},{n:2,reply:'reject',replyReason:'方向已验证'}]});
  const result = await convene({...options,run,arbitrate:true});
  assert.equal(result.review.items.filter(pending).length,0);
  assert.deepEqual(Object.keys(result.changes),[]);
  const [gate, course] = result.review.items;
  assert.equal(gate.arbitrated,'critic');
  assert.equal(gate.reply,'adopt');
  assert.match(gate.replyReason,/^托管仲裁：采纳点评意见.*原门槛够用/);
  assert.equal(result.proposal.goal,'通过统一协议验证');
  assert.equal(course.arbitrated,'planner');
  assert.equal(course.key,false);
  assert.match(course.replyReason,/^托管仲裁：维持原方案/);
  assert.equal(result.proposal.modules[0].what,'记录日期');
  // 我盯着: the same split still waits for the person.
  const watched = await convene({...options,run});
  assert.equal(watched.review.items.filter(pending).length,2);
});

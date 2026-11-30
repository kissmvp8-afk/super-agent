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
  const alternate = {...rows[0], amendment:{path:['goal'],value:'另一个方案'}};
  let seen = 0;
  await assert.rejects(convene({...options,run:async () => {seen++; return JSON.stringify({items:[rows[0],alternate]});}}), /重复的修改/);
  assert.equal(seen,1, 'the conflict is caught before requesting a planner reply');
  for (const value of ['token=unquoted-secret','Bearer abc123','/home/alice/private/items','gho_' + 'Q'.repeat(30)]) {
    assert.throws(() => amendOutline(proposal,{path:['goal'],value}),/凭证/);
  }
  assert.throws(() => amendOutline(proposal,{path:['goal'],value:'新目标',prompt:'hidden prompt'}),/修改不完整/);
});

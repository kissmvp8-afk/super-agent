'use strict';
// 楼层里的简单问话交给便宜快速的模型，要研究判断的才请研究员（2026-12-24 用户同意）：floor-talk.js askFloor。
const test = require('node:test');
const assert = require('node:assert/strict');
const { askFloor, floorPrompt, parseFloorOutput } = require('../src/floor-talk');
const { classifyCoordinatorTurn, COORD_START, COORD_END } = require('../src/coordinator');

const QUICK = { provider: 'antigravity', model: 'gemini-4-hydrogen-low' }, LEAD = { provider: 'codex', model: 'gpt-6.3-astra' }, OTHER = { provider: 'claude', model: 'opus' };
const lead = exclude => [LEAD, OTHER].find(j => !exclude.includes(j.provider)) || null;
function setup(answers = {}, extra = {}) {
  const asked = [];
  return { asked, run: text => askFloor({ text, quick: () => QUICK, lead, ...extra,
    ask: async (j, how) => { asked.push([j.provider, how.mayHandUp, how.handedUp]); const a = answers[j.provider]; if (a instanceof Error) throw a; return a === undefined ? { reply: j.provider } : a; } }) };
}

test('a simple question on a floor is answered by the quick AI alone', async () => {
  for (const text of ['现在到哪了？', '实验跑到第几轮了，训练还要多久才能跑完？', '这个指标是什么意思', '停下']) {
    const s = setup();
    assert.equal((await s.run(text)).job, QUICK, text);
    assert.deepEqual(s.asked, [['antigravity', true, false]], text);
  }
});

test('what the quick AI hands up goes to the lead, who may not hand it on', async () => {
  const s = setup({ antigravity: { handUp: true } });
  const got = await s.run('第二轮为什么没过线？');
  assert.equal(got.job, LEAD);
  assert.equal(got.from, null);   // nothing failed: no 「代答」 note
  assert.deepEqual(s.asked, [['antigravity', true, false], ['codex', false, true]]);
});

test('a plainly hard sentence, an attachment and server work go straight to the lead', async () => {
  for (const text of ['下一轮的实验设计你觉得怎么安排比较合理？', '不是这个意思，我说的是验证集']) {
    const s = setup();
    assert.equal((await s.run(text)).job, LEAD, text);
    assert.equal(s.asked.length, 1);
  }
  assert.equal((await setup({}, { attached: true }).run('看看这个')).job, LEAD);
  assert.equal((await setup({}, { server: ['codex'] }).run('服务器还有多少空间')).job, OTHER);
});

test('the lead stands in when the quick AI fails or there is none; nobody left is null', async () => {
  const broken = await setup({ antigravity: new Error('usage limit') }).run('到哪了');
  assert.equal(broken.job, LEAD);
  assert.equal(broken.from.provider, 'antigravity');
  assert.equal((await setup({}, { quick: () => null }).run('到哪了')).job, LEAD);
  assert.equal(await setup({}, { quick: () => null, lead: () => null }).run('到哪了'), null);
  // one AI company only: its light model turned down, its strong one still answers
  const one = [], only = { provider: 'codex', model: 'gpt-6-luna' };
  const got = await askFloor({ text: '到哪了', quick: () => only, lead: out => (out.includes('codex') ? null : LEAD),
    ask: async j => { one.push(j.model); if (j === only) throw new Error('model_not_found'); return { reply: 'ok' }; } });
  assert.equal(got.job, LEAD);
  assert.deepEqual(one, ['gpt-6-luna', 'gpt-6.3-astra']);
  const stopped = setup({ antigravity: Object.assign(new Error('已停下'), { aborted: true }) });
  await assert.rejects(stopped.run('到哪了'), /已停下/);
  assert.equal(stopped.asked.length, 1);
});

test('only the quick AI is told about handing up, and only its hand-up counts', () => {
  const ask = mayHandUp => floorPrompt({ projectName: 'p', floor: { name: '研究层', template: 'research' }, open: [], userMessage: '到哪了', mayHandUp });
  assert.match(ask(true), /"action":"hand_up"/);
  assert.doesNotMatch(ask(false), /hand_up/);
  const up = COORD_START + '\n{"action":"hand_up"}\n' + COORD_END;
  assert.deepEqual(parseFloorOutput(up, [], null, { mayHandUp: true }), { handUp: true });
  assert.deepEqual(parseFloorOutput(up, [], { template: 'ops' }, { mayHandUp: true }), { handUp: true });
  assert.equal(parseFloorOutput(up, []), null);
});

test('a hard question is the research lead\'s own; its real work is still shared out by quota', () => {
  const { selectJob, DEFAULT_RESEARCH } = require('../src/research-roles');
  const at = task => selectJob('research', { settings: { roles: { plan: 'claude', research: DEFAULT_RESEARCH } }, agents: () => [{ id: 'claude' }, { id: 'codex' }],
    quotas: { claude: { left: 90 }, codex: { left: 30 } }, work: { codex: 10 }, task });
  assert.equal(at('talk').model, 'gpt-6.3-astra');
  assert.equal(at(null).provider, 'claude');
});

test('the project 总管 still treats experiment talk as high stakes', () => {
  const text = '实验跑到第几轮了，训练还要多久才能跑完？';
  assert.equal(classifyCoordinatorTurn(text).tier, 'deep');
  assert.equal(classifyCoordinatorTurn(text, { floor: true }).tier, 'fast');
});

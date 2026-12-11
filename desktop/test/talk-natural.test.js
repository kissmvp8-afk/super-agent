'use strict';
// 和两位总管说话更自然（2026-12-11，用户：「总是少一点感觉」；要有人味、能陪聊谈心；给 AI 松绑，引导而不是禁锢）：
// 先说话、后给动作并边写边显示（reply-draft.js、doing.js、planner.js），「记住」一按就记，设定不写死切换规则。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const replyDraft = require('../src/reply-draft');
const coordinator = require('../src/coordinator');
const ideaGuide = require('../src/idea-guide');
const doing = require('../src/doing');
const { claudeStream } = require('../src/planner');
const { role } = require('../src/roles');
const { ProjectStore } = require('../src/project-store');

const { REPLY_START: RS, REPLY_END: RE } = replyDraft;

test('the words come before the JSON and are read from there', () => {
  const out = RS + '\n改好了，就等你看一眼。\n' + RE + '\n<<<COORD_JSON\n{"action":"answer"}\nCOORD_JSON>>>';
  assert.equal(replyDraft.replyOf(out), '改好了，就等你看一眼。');
  const d = coordinator.parseCoordinatorOutput(out);
  assert.equal(d.action, 'answer');
  assert.equal(d.reply, '改好了，就等你看一眼。');
  // an older answer (or a stand-in AI) still puts the words in the JSON
  assert.equal(coordinator.parseCoordinatorOutput('<<<COORD_JSON\n{"action":"answer","reply":"好"}\nCOORD_JSON>>>').reply, '好');
  // the format line in the prompt is never taken for an answer
  assert.equal(replyDraft.replyOf(RS + '\n（这里写你对用户说的话）\n' + RE), '');
  assert.equal(coordinator.parseCoordinatorOutput(RS + '\n只有话\n' + RE), null, 'no action: not an answer');
});

test('the 小区总管 also speaks first, and the prompt asks for it in plain words', () => {
  const out = RS + '\n这个挺暖的。我猜是到点提醒她吃，对吗？\n' + RE + '\n<<<IDEA_JSON\n{"kind":"idea","title":"吃药提醒"}\nIDEA_JSON>>>';
  const v = ideaGuide.parse(out, true);
  assert.equal(v.reply, '这个挺暖的。我猜是到点提醒她吃，对吗？');
  const prompt = ideaGuide.prompt({ text: '想做个吃药提醒', card: null, guide: { id: 'district-guide', name: '小区总管', checks: [] }, shared: {}, projects: [],
    otherCards: [], history: [], corrections: [] });
  assert.ok(prompt.indexOf(RS) < prompt.indexOf('<<<IDEA_JSON'));
  const coord = coordinator.coordinatorPrompt({ projectName: 'p', rollingContext: '', userMessage: 'x' });
  assert.ok(coord.indexOf(RS) < coord.indexOf('<<<COORD_JSON'));
  assert.doesNotMatch(coord, /2-4 句/);
});

test('a draft shows what has been written so far, never a half end marker or the format line', () => {
  assert.equal(replyDraft.draftOf('思考中'), '');
  assert.equal(replyDraft.draftOf(RS + '\n改好'), '改好');
  assert.equal(replyDraft.draftOf(RS + '\n改好了。\nREP'), '改好了。');
  assert.equal(replyDraft.draftOf(RS + '\n改好了。\n' + RE + '\n<<<COORD_JSON {"a":1'), '改好了。');
  assert.equal(replyDraft.draftOf(RS + '\n（这里写'), '');
});

test('Claude\'s pieces of text reach onDelta as it writes; the answer is unchanged', () => {
  const pieces = [];
  const stream = claudeStream(null, t => pieces.push(t));
  const ev = text => ({ type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'text_delta', text } } });
  const lines = [ev(RS + '\n改'), ev('好了'), { type: 'stream_event', event: { type: 'content_block_delta', delta: { type: 'thinking_delta', thinking: 'x' } } },
    { type: 'result', result: '最终' }].map(x => JSON.stringify(x)).join('\n') + '\n';
  assert.equal(stream.push(lines), '');
  assert.deepEqual(pieces, [RS + '\n改', '好了']);
  assert.equal(stream.end().result, '最终');
});

test('a coordinator run reports its draft, a little at a time, and never after it ended', async () => {
  const seen = [];
  await doing.track(now => seen.push(now), async () => {
    const run = doing.watchRun('claude');
    run.text(RS + '\n今天');
    run.text('先歇会儿吧。');
    await new Promise(r => setTimeout(r, doing.DRAFT_GAP + 60));
    run.text('\n' + RE);
  });
  const drafts = seen.filter(x => x.draft).map(x => x.draft);
  assert.deepEqual(drafts, ['今天先歇会儿吧。']);
  const r = doing.reporter(now => seen.push(now));
  r.draft('晚了');
  r.end();
  await new Promise(res => setTimeout(res, doing.DRAFT_GAP + 40));
  assert.ok(!seen.some(x => x.draft === '晚了'));
});

test('「记住」is one press or one 「好」, never a typed command', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-natural-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ProjectStore(path.join(dir, 'coord.json'));
  const m = store.appendMessage('/p', { role: 'coordinator', kind: 'answer', text: '那就用微信支付。', memoryOffer: '支付用微信支付' });
  assert.equal(m.memoryOffer, '支付用微信支付');
  assert.doesNotMatch(m.text, /记住：/);
  assert.equal(store.keepOffer('/p', m.id), '支付用微信支付');
  assert.match(store.get('/p').memory.index, /支付用微信支付/);
  assert.equal(store.keepOffer('/p', m.id), null, 'kept once');
  for (const yes of ['好', '记住吧', '好的，记下来', '可以']) assert.ok(coordinator.yesToRemember(yes), yes);
  for (const no of ['好的，把按钮改蓝', '不用了', '先别记']) assert.ok(!coordinator.yesToRemember(no), no);
  // a 「好」 after an offer is not small talk
  assert.equal(coordinator.smallTalk('好的', { role: 'coordinator', kind: 'answer', text: '那就用微信支付。', memoryOffer: '支付用微信支付' }), null);
});

test('the coordinator sees enough of the recent conversation to remember its own last answer', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'talk-natural-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new ProjectStore(path.join(dir, 'coord.json'));
  const long = '我先说结论。' + '这一段很长的解释'.repeat(60) + '最后问你：先做哪个？';
  store.appendMessage('/p', { role: 'coordinator', kind: 'answer', text: long });
  assert.match(store.buildRollingContext('/p'), /这一段很长的解释这一段很长的解释/);
  assert.ok(store.buildRollingContext('/p').includes(long.slice(0, 700)));
});

test('both 总管 are described as people, with example talks, and no switching rules or sentence limits', () => {
  for (const id of ['project', 'district']) {
    const text = role(id);
    assert.match(text, /幽默/);
    assert.match(text, /心里话/);
    assert.match(text, /示例对话/);
    assert.match(text, /专业帮助/);
    assert.doesNotMatch(text, /什么时候切换|何时切换|一次最多问两个/);
  }
});

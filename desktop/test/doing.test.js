'use strict';
// 「总管正在做什么」: the plain line a coordinator shows while it works (doing.js), and what Claude's event stream tells it.
const test = require('node:test');
const assert = require('node:assert/strict');
const doing = require('../src/doing');
const { claudeStream } = require('../src/planner');

test('tool calls become short plain lines, never the AI\'s own answer', () => {
  assert.equal(doing.fromTool('WebSearch', { query: 'SAC 温度系数 自动调节' }), '正在查资料：SAC 温度系数 自动调节');
  assert.equal(doing.fromTool('WebFetch', { url: 'https://www.arxiv.org/abs/1812.05905' }), '正在看网页：arxiv.org');
  assert.equal(doing.fromTool('Read', { file_path: '/Users/x/project/notes/plan.md' }), '正在看文件：plan.md');
  assert.equal(doing.fromTool('Grep', { pattern: 'alpha' }), '正在翻找相关的文件');
  assert.equal(doing.fromTool('Bash', { command: 'rm -rf /' }), '正在运行一条命令');   // the command itself is not shown
  assert.equal(doing.fromTool('mcp__obsidian__search', {}), '正在用 obsidian 查');
  assert.match(doing.fromTool('WebSearch', { query: '很长'.repeat(40) }), /^正在查资料：.{1,24}$/u);
});

test('other programs: only recognisable tool lines are read', () => {
  assert.equal(doing.fromLine('google_web_search("SAC temperature coefficient")'), '正在查资料：SAC temperature coeffic…');
  assert.equal(doing.fromLine('Searching the web for "replay buffer size"'), '正在查资料：replay buffer size');
  assert.equal(doing.fromLine('read_file notes/idea.md'), '正在看文件：idea.md');
  assert.equal(doing.fromLine('我觉得这个想法主要是给你自己沉淀结论用的。'), null);
  assert.equal(doing.fromLine(''), null);
});

test('Claude\'s stream-json tool events reach onStep and the answer is unchanged', () => {
  const steps = [];
  const stream = claudeStream(e => steps.push(e));
  const lines = [
    { type: 'assistant', message: { content: [{ type: 'thinking', thinking: '...' }] } },
    { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'WebSearch', input: { query: 'SAC alpha' } }] } },
    { type: 'assistant', message: { content: [{ type: 'text', text: '好的' }] } },
    { type: 'result', result: '最终回答' },
  ].map(x => JSON.stringify(x)).join('\n') + '\n';
  stream.push(lines);
  assert.equal(stream.end().result, '最终回答');
  assert.deepEqual(steps.map(s => s.kind), ['think', 'tool', 'text']);
  assert.deepEqual(steps[1], { kind: 'tool', name: 'WebSearch', input: { query: 'SAC alpha' } });
  assert.doesNotThrow(() => claudeStream().push(lines));   // without a listener, as before
});

test('the reporter sends the latest line, at most every GAP ms, never the same twice, and a tool line gives way to the stage', () => {
  let t = 0;
  const seen = [];
  const r = doing.reporter(x => seen.push(x), { now: () => t, gap: 0 });
  r.say('正在理解这个想法');
  r.say('正在理解这个想法');
  r.who('Antigravity');
  r.act('正在查资料：SAC');
  r.think();
  r.end();
  r.say('结束后不再说');
  assert.deepEqual(seen, [
    { words: '正在理解这个想法', who: null },
    { words: '正在理解这个想法', who: 'Antigravity' },
    { words: '正在查资料：SAC', who: 'Antigravity' },
    { words: '正在理解这个想法', who: 'Antigravity' },
  ]);
});

test('track() reaches what runs inside it (through awaits) and nothing outside it', async () => {
  const seen = [];
  const inner = async () => { await new Promise(r => setTimeout(r, 5)); doing.say('正在整理灵感卡'); return 7; };
  assert.equal(await doing.track(x => seen.push(x.words), async () => { doing.say('正在理解你的意思'); return inner(); }), 7);
  await new Promise(r => setTimeout(r, doing.GAP + 50));
  doing.say('外面没人听');
  assert.equal(doing.current(), null);
  assert.equal(seen[0], '正在理解你的意思');
  // the second line comes once GAP has passed, unless the answer came first (then the line is gone anyway)
  assert.ok(seen.length <= 2 && !seen.includes('外面没人听'));
});

test('watchRun: Claude through its events, the others through their printed lines', async () => {
  const seen = [];
  await doing.track(x => seen.push(x.words), async () => {
    const claude = doing.watchRun('claude');
    claude.progress('（WebSearch）\n');                 // ignored: Claude's events come through step()
    claude.step({ kind: 'tool', name: 'WebSearch', input: { query: '经验回放 大小' } });
    await new Promise(r => setTimeout(r, doing.GAP + 20));
    const other = doing.watchRun('antigravity');
    other.progress('Searching the web for "SAC 温');
    other.progress('度系数"\n普通回答文字\n');
    await new Promise(r => setTimeout(r, doing.GAP + 20));
  });
  assert.deepEqual(seen, ['正在查资料：经验回放 大小', '正在查资料：SAC 温度系数']);
  assert.equal(doing.watchRun('claude'), null);   // nobody asking: nothing watched
});

test('停 by the input box: track() carries a signal that what runs inside it can read, and nothing outside it', async () => {
  assert.equal(doing.signal(), null);
  const stop = new AbortController();
  let seen = null;
  await doing.track(() => {}, async () => {
    await Promise.resolve();
    seen = doing.signal();
    stop.abort();
    assert.equal(doing.signal().aborted, true);
  }, { signal: stop.signal });
  assert.equal(seen, stop.signal);
  assert.equal(doing.signal(), null);
  await doing.track(() => {}, async () => { assert.equal(doing.signal(), null); });   // no signal given: none
});

test('谁/模型: who answers comes with its model and effort, and a new model is a new line even with the same words', () => {
  const seen = [];
  const r = doing.reporter(x => seen.push(x), { now: () => 0, gap: 0 });
  r.say('正在想');
  r.who('Claude', { model: 'claude-opus-5-5', effort: 'high' });
  r.who('Claude', { model: 'claude-sonnet-5-5', effort: 'low' });
  r.end();
  assert.deepEqual(seen.slice(1), [
    { words: '正在想', who: 'Claude', run: { ai: 'Claude', model: 'claude-opus-5-5', effort: 'high' } },
    { words: '正在想', who: 'Claude', run: { ai: 'Claude', model: 'claude-sonnet-5-5', effort: 'low' } },
  ]);
});

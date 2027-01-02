'use strict';
// 「AI 返回的内容太长了」只拦真正太长的：正文超过 2 MB，或事件流失控超过 64 MB。逐字、思考、工具结果外面包的 JSON 不算正文。
// 2026-12 实机：正文几 KB，事件流过了 2 MB 就被掐断重跑（Claude 的 stream-json；ChatGPT 和 ACP 的逐段回答）。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const planner = require('../src/planner');
const fp = require('../src/field-papers');

const MB = 1024 * 1024;
const TOO_LONG = /AI 返回的内容太长了/;
const ANSWER = '<<<FIELD_JSON\n' + JSON.stringify({ verdict: 'worth', reason: '有空白'.repeat(900) }) + '\nFIELD_JSON>>>';

// A stand-in for claude, codex (exec and app-server) and kimi (acp). FAKE_KIND says what it prints on the way to the answer.
const PROGRAM = `#!/usr/bin/env node
const MB = 1024 * 1024, kind = process.env.FAKE_KIND, answer = process.env.FAKE_ANSWER, argv = process.argv.slice(2);
require('fs').appendFileSync(process.env.FAKE_LOG, 'run\\n');
const raw = s => process.stdout.write(s), say = m => raw(JSON.stringify(m) + '\\n');
const times = (total, event) => { const one = JSON.stringify(event) + '\\n', many = one.repeat(Math.ceil(65536 / one.length)); for (let n = 0; n < total; n += many.length) raw(many); };
const words = '字'.repeat(1000);
if (argv[0] === 'app-server' || argv[0] === 'acp') {
  const codex = argv[0] === 'app-server';
  const piece = text => codex ? { method: 'item/agentMessage/delta', params: { threadId: 't1', delta: text } }
    : { method: 'session/update', params: { sessionId: 't1', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } };
  const noise = text => codex ? { method: 'item/reasoning/textDelta', params: { threadId: 't1', delta: text } }
    : { method: 'session/update', params: { sessionId: 't1', update: { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text } } } };
  const whole = text => say({ method: 'item/completed', params: { threadId: 't1', item: { type: 'agentMessage', text } } });
  require('readline').createInterface({ input: process.stdin }).on('line', l => {
    const m = JSON.parse(l);
    if (m.method === 'initialize') say({ id: m.id, result: {} });
    if (m.method === 'thread/start' || m.method === 'session/new') say({ id: m.id, result: { thread: { id: 't1' }, sessionId: 't1' } });
    if (m.method === 'turn/start' || m.method === 'session/prompt') {
      if (codex) say({ id: m.id, result: {} });
      if (kind === 'events') { times(3 * MB, noise('想')); say(noise('x'.repeat(3 * MB))); }
      if (kind === 'runaway') times(66 * MB, noise('x'.repeat(4000)));
      if (kind === 'words') times(3 * MB, piece(words));
      if (kind === 'whole') whole('x'.repeat(3 * MB));
      else { say(piece(answer)); if (codex) whole(answer); }
      say(codex ? { method: 'turn/completed', params: { threadId: 't1', turn: { status: 'completed' } } } : { id: m.id, result: { stopReason: 'end_turn' } });
    }
  });
} else {
  require('fs').readFileSync(0, 'utf8');
  const codex = argv[0] === 'exec', result = text => codex ? say({ type: 'item.completed', item: { id: 'a', type: 'agent_message', text } })
    : say({ type: 'result', subtype: 'success', is_error: false, result: text, usage: { input_tokens: 5, output_tokens: 7 } });
  const noise = text => codex ? { type: 'item.updated', item: { id: 'c', type: 'command_execution', command: 'cat', aggregated_output: text } }
    : { type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: text } } };
  const tool = text => codex ? noise(text) : { type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't', content: text }] } };
  if (kind === 'plain') { for (let n = 0; n < 48; n++) raw('x'.repeat(65536)); return; }
  if (kind === 'events') { times(3 * MB, noise('想')); say(tool('x'.repeat(3 * MB))); }
  if (kind === 'runaway') times(66 * MB, noise('x'.repeat(4000)));
  if (kind === 'words') times(3 * MB, { type: 'assistant', message: { content: [{ type: 'text', text: words }] } });
  result(kind === 'whole' ? 'x'.repeat(3 * MB) : answer);
  if (codex) say({ type: 'turn.completed', usage: { input_tokens: 5, output_tokens: 7 } });
}
`;
async function ask(id, kind, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'output-limit-')), log = path.join(dir, 'log');
  for (const name of ['claude', 'codex', 'kimi']) fs.writeFileSync(path.join(dir, name), PROGRAM, { mode: 0o755 });
  const env = { ...process.env, PATH: dir + path.delimiter + path.dirname(process.execPath) + path.delimiter + process.env.PATH, FAKE_KIND: kind, FAKE_ANSWER: ANSWER,
    FAKE_LOG: log, SHELL: '/bin/sh' };
  let result = null, error = null;
  try { result = await planner.run(id, '问题', { env, secret: 'k', timeout: 60000, ...options }); } catch (e) { error = e; }
  const runs = fs.readFileSync(log, 'utf8').trim().split('\n').length;
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  return { result, error, runs };
}
const skip = process.platform === 'win32' ? 'the stand-in is a script with a #! line' : false;
// How each of them is run: [name, program, options]
const PRINTS = [['Claude stream-json', 'claude', { onWords: () => {} }], ['Codex exec --json', 'codex', { onStep: () => {} }]];
const TALKS = [['Codex app-server', 'codex', { onText: () => {} }], ['ACP', 'kimi', { onText: () => {} }]];

for (const [name, id, options] of [...PRINTS, ...TALKS]) {
  test(name + '：事件流 6 MB、正文几 KB，不误杀，交回完整的答复', { skip }, async () => {
    const { result, error, runs } = await ask(id, 'events', options);
    assert.equal(error, null);
    assert.equal(result.output, ANSWER);
    assert.equal(runs, 1, 'asked once, not again');
  });
  test(name + '：真正超过 2 MB 的正文、超过 64 MB 的失控事件流仍然拦下', { skip }, async () => {
    // Codex exec says its words only in whole messages, so there the long text is the whole message below
    const kinds = id === 'codex' && options.onStep ? ['whole', 'runaway'] : id === 'kimi' ? ['words', 'runaway'] : ['words', 'whole', 'runaway'];
    for (const { error } of await Promise.all(kinds.map(kind => ask(id, kind, options)))) {
      assert.match(String(error?.message), TOO_LONG);
      assert.equal(error.provider, id);
    }
  });
}

test('不带事件的纯文字照旧按打印的字数算', { skip }, async () => {
  const all = await Promise.all([ask('codex', 'plain'), ask('claude', 'plain')]);
  for (const { error } of all) assert.match(String(error?.message), TOO_LONG);
});

// ---- the parsers themselves: on every system
const bulk = 'x'.repeat(MB);
for (const [name, make, event, answer] of [
  ['claudeStream', planner.claudeStream, { type: 'user', message: { content: [{ type: 'tool_result', content: bulk.repeat(3) }] } },
    { type: 'result', subtype: 'success', result: ANSWER }],
  ['codexStream', planner.codexStream, { type: 'item.completed', item: { id: 'c', type: 'command_execution', command: 'cat', aggregated_output: bulk.repeat(3) } },
    { type: 'item.completed', item: { id: 'a', type: 'agent_message', text: ANSWER } }],
]) {
  const inPieces = (s, text) => { let said = ''; for (let i = 0; i < text.length; i += 65536) said += s.push(text.slice(i, i + 65536)); return said; };
  test(name + '：一行就有 3 MB 的工具结果是合法的事件，Windows 换行也一样', () => {
    for (const eol of ['\n', '\r\n']) {
      const s = make();
      const said = inPieces(s, JSON.stringify(event) + eol + JSON.stringify(answer) + eol);
      assert.ok(said.length < 10000, 'the tool result is not among the words');
      assert.equal(s.over(), false);
      assert.equal(s.end().result, ANSWER);
    }
  });
  test(name + '：没有换行的一行不会无限攒下去', () => {
    const words = make();
    for (let n = 0; n < 2; n++) words.push(bulk);
    assert.equal(words.over(), false);
    words.push('x');
    assert.equal(words.over(), true, 'words: 2 MB');
    words.push(bulk);
    assert.equal(words.end().rest.trim(), '', 'what went over is let go');

    const events = make();
    events.push('  {"type":"');
    for (let n = 0; n < 63; n++) events.push(bulk);
    assert.equal(events.over(), false);
    events.push(bulk);
    assert.equal(events.over(), true, 'an event: 64 MB');
  });
}

// ---- the verdict and critique prompts: a hint, not a ban
test('判断值不值得做：请它优先用已有材料，缺了再少量核查；不禁工具，JSON 格式不变', () => {
  const hint = '前序多路检索与阅读已将主要论文、开源项目与趋势整理在下方材料中；请优先直接基于这些材料完成判断，仅在发现关键信息缺口或存疑事实（如许可证、关键基准数值）时再少量定向核查，不必把方向全网重搜一遍。';
  const notes = [{ title: '一篇论文', year: 2025, venue: '某会议', link: 'https://example.org/p', depth: '未读到' }];
  const prompt = fp.verdictPrompt('目标', notes, '深度报告正文');
  assert.equal(prompt.split(hint).length, 2, 'said once');
  const at = prompt.indexOf(hint);
  assert.ok(prompt.indexOf('下面是刚读过的相关论文摘录') < at && at < prompt.indexOf('一篇论文') && at < prompt.indexOf('深度报告正文'), 'before the material it speaks of');
  assert.doesNotMatch(prompt, /(?:禁止|不得|不要|不准|不许)(?:再)?(?:联网|上网|搜索|使用工具|调用工具)/);
  assert.ok(prompt.endsWith('用 <<<FIELD_JSON 和 FIELD_JSON>>> 两行包住 JSON {landscape,done:[],gaps:[],verdict,reason,suggestion}。'));
});

test('独立点评：同样请它优先核对已有材料，缺口写进 missingQueries；不禁工具，JSON 格式不变', () => {
  const hint = '请优先基于上方已收集的论文摘录、平台线索和反证材料逐条核对主判断；需要进一步补查的缺口直接写进 missingQueries 交由软件定向补搜，不必自行把整个方向全网重搜一遍。';
  const notes = [{ title: '一篇论文', year: 2025, venue: '某会议', link: 'https://example.org/p', depth: '未读到' }];
  const prompt = fp.critiquePrompt('目标', notes, { verdict: 'worth' }, { counterFindings: '反证正文' });
  assert.equal(prompt.split(hint).length, 2, 'said once');
  const at = prompt.indexOf(hint);
  for (const above of ['一篇论文', '反证正文', '{"verdict":"worth"}']) assert.ok(prompt.indexOf(above) >= 0 && prompt.indexOf(above) < at, 'after the material it speaks of');
  assert.doesNotMatch(prompt, /(?:禁止|不得|不要|不准|不许)(?:再)?(?:联网|上网|搜索|使用工具|调用工具)/);
  assert.ok(prompt.endsWith('两行包住 JSON {agree:true或false,note:"具体意见，不同意时说清楚哪条有问题、漏了哪些流派或反例、你会怎么判断",missingQueries:["可选：建议补搜的检索词"],value:{novelty:{score,reason},significance:{score,reason},feasibility:{score,reason},scoop:{score,reason}}}。'));
});

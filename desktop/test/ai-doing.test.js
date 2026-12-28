'use strict';
// 「AI 在干什么」: what an AI's events and printed lines count as, and what the page hears of it (src/ai-doing.js, renderer/doing-ring.js).
const test = require('node:test'), assert = require('node:assert/strict');
const { Doing, kindOf, kindOfLine, KINDS } = require('../src/ai-doing');
const ring = require('../src/renderer/doing-ring');
const tool = (name, input = {}) => kindOf({ kind: 'tool', name, input });

test('a tool call is counted by what it does', () => {
  assert.equal(tool('Read'), 'read');
  assert.equal(tool('Grep'), 'find');
  assert.equal(tool('WebSearch', { query: 'x' }), 'web');
  assert.equal(tool('WebFetch'), 'web');
  assert.equal(tool('Edit'), 'edit');
  assert.equal(tool('Task'), 'agent');
  assert.equal(tool('TodoWrite'), 'plan');
  assert.equal(tool('mcp__super-agent__server_run'), 'server');
  assert.equal(tool('mcp__super-agent__project_read'), 'read');
  assert.equal(tool('mcp__figma__get_file'), 'tool');
  assert.equal(kindOf({ kind: 'think' }), 'think');
  assert.equal(kindOf({ kind: 'text' }), 'think');
  assert.equal(kindOf({ kind: 'result' }), null);
  assert.equal(kindOf(null), null);
});

test('a command says python or a test run only when it is one', () => {
  for (const c of ['python3 train.py', 'cd a && python -m x', '/usr/bin/python3.11 a.py', 'uv run a.py', 'torchrun --nproc 2 t.py']) assert.equal(tool('Bash', { command: c }), 'python', c);
  for (const c of ['python -m pytest -q', 'npm test', 'npm run test', 'node --test test/', 'go test ./...', 'cargo test', 'npx vitest']) assert.equal(tool('Bash', { command: c }), 'test', c);
  for (const c of ['ls -la', 'git status', 'cat python.md', 'pip install pythonnet', 'npm run testify', 'rm -rf build', undefined]) assert.equal(tool('Bash', { command: c }), 'run', String(c));
});

test('a program without events is read from its clear lines only', () => {
  assert.equal(kindOfLine('随便一句话'), null);
  assert.equal(kindOfLine(''), null);
  assert.equal(kindOfLine('Thinking...'), 'think');
  assert.equal(kindOfLine('web_search: SAC 温度系数'), 'web');
  assert.equal(kindOfLine('reading src/main.py'), 'read');
  assert.equal(kindOfLine('grep: config'), 'find');
});

test('the page hears the kind, never the command, the file or the words; and hears when it is over', () => {
  const heard = [], due = [];
  let at = 1000;
  const doing = new Doing(m => heard.push(m), { now: () => at++, later: fn => { due.push(fn); return {}; } });
  const flush = () => due.splice(0).forEach(fn => fn());
  const run = doing.begin({ folder: '/p', request: 'r1', root: 'r1', provider: 'claude' });
  run.step({ kind: 'tool', name: 'Read', input: {} });
  flush();
  assert.deepEqual(heard, [], 'nothing before it has started');
  run.start(); flush();
  assert.equal(heard.at(-1).runs[0].kind, null, 'started, not known what at');
  run.step({ kind: 'tool', name: 'Bash', input: { command: 'python3 /secret/key.py --token abc' } });
  run.step({ kind: 'tool', name: 'Bash', input: { command: 'python3 b.py' } });
  assert.equal(due.length, 1, 'said once however many steps');
  flush();
  assert.deepEqual(Object.keys(heard.at(-1).runs[0]).sort(), ['ai', 'at', 'kind', 'request', 'root']);
  assert.equal(heard.at(-1).runs[0].kind, 'python');
  assert.ok(!JSON.stringify(heard).includes('secret') && !JSON.stringify(heard).includes('token'));
  const other = doing.begin({ folder: '/p', request: 'r2', provider: 'codex' });
  other.start(); other.step({ kind: 'tool', name: 'Edit' }); flush();
  assert.deepEqual(heard.at(-1).runs.map(r => r.ai), ['codex', 'claude'], 'the latest at something first');
  run.line('正在思考\n');
  assert.equal(doing.view('/p').find(r => r.ai === 'claude').kind, 'python', 'printed lines do not speak over events');
  run.end(); other.end(); run.end(); flush();
  assert.deepEqual(heard.at(-1), { folder: '/p', runs: [] });
  assert.deepEqual(doing.all(), []);
  run.step({ kind: 'think' }); assert.equal(due.length, 0, 'late words of a run that is over');
});

test('every kind has words, and a picture unless the ring stays empty for it', () => {
  for (const k of KINDS) { assert.ok(ring.SAYS[k], k); assert.ok(k === 'think' || ring.ICON[k], k); }
  for (const s of Object.values(ring.STATES)) { assert.ok(s.words); if (s.icon) assert.ok(ring.ICON[s.icon]); }
});

test('an icon stays long enough to be seen', () => {
  let s = ring.settle(null, 'read', 0);
  assert.deepEqual(s, { kind: 'read', at: 0, wait: 0 });
  s = ring.settle(s, 'run', 200);
  assert.equal(s.kind, 'read'); assert.equal(s.wait, ring.HOLD - 200);
  s = ring.settle(s, 'edit', ring.HOLD);
  assert.deepEqual(s, { kind: 'edit', at: ring.HOLD, wait: 0 });
});

test('who and what in words: one line for each AI, and one request alone', () => {
  const runs = [{ ai: 'Claude', kind: 'run', request: 'a' }, { ai: 'Codex', kind: null, request: 'b', root: 'a' }, { ai: 'Claude', kind: 'read', request: 'c' }];
  assert.equal(ring.wordsOf(runs), 'Claude 在跑命令，Codex 在干活');
  assert.equal(ring.wordsOf(ring.about(runs, 'c')), 'Claude 在看文件');
  assert.equal(ring.about(runs, 'a').length, 2);
});

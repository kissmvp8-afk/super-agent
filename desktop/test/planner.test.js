'use strict';
// The planning runner with fake programs standing in for the vendors' CLIs (Unix). Nothing real is run or signed in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync, spawn } = require('node:child_process');
const { getEventListeners, once } = require('node:events');
const { test } = require('node:test');

const planner = require('../src/planner');
const providers = require('../src/providers');

const unix = process.platform !== 'win32';

function sandbox() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-planner-'));
  const home = path.join(dir, 'home');
  const bin = path.join(dir, 'bin');
  const log = path.join(dir, 'log');
  fs.mkdirSync(home);
  fs.mkdirSync(bin);
  fs.writeFileSync(path.join(home, '.profile'), `export PATH='${bin}':"$PATH"\n`);
  // Every fake records its argv, working folder, the keys it can see, and what it was given; then answers with a marked block.
  const fake = name => fs.writeFileSync(path.join(bin, name), `#!/bin/sh
{ printf 'argv:'; for a in "$@"; do printf ' [%s]' "$a"; done; echo
  echo "cwd:$(pwd)"; echo "deepseek:\${DEEPSEEK_API_KEY:-none} zhipu:\${ZHIPU_API_KEY:-none}"
  if [ -f request.md ]; then echo "file:$(head -c 40 request.md)"; fi; } >> '${log}'
input=$(cat)
echo "stdin:$(printf '%s' "$input" | head -c 40)" >> '${log}'
if [ -n "$FAKE_FAIL" ]; then exit 3; fi
if [ -n "$FAKE_SILENT" ]; then exit 0; fi
if [ -n "$FAKE_SLEEP" ]; then sleep "$FAKE_SLEEP"; fi
echo "思考中……"
echo "<<<OUTLINE_JSON"
echo '{"goal": "ok"}'
echo "OUTLINE_JSON>>>"
`, { mode: 0o755 });
  ['claude', 'codex', 'agy', 'kimi', 'grok', 'opencode'].forEach(fake);
  const env = { PATH: '/usr/bin:/bin', HOME: home, SHELL: '/bin/sh', DEEPSEEK_API_KEY: 'stray-key', ZHIPU_API_KEY: 'stray-key-2' };
  return { dir, bin, log, env, cleanup: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('a program found in the app PATH also runs from there, with one version check and no extra login shell', { skip: !unix }, async t => {
  const box = sandbox();
  t.after(box.cleanup);
  const file = path.join(box.bin, 'agy');
  const shell = path.join(box.dir, 'login-shell');
  fs.writeFileSync(shell, '#!/bin/sh\necho shell >> "$TEST_CALLS"\nexit 1\n', { mode: 0o755 });
  fs.writeFileSync(file, `#!/bin/sh
if [ "$1" = "--version" ]; then
  echo version >> "$TEST_CALLS"
  echo "agy 2.1.0"
else
  echo work >> "$TEST_CALLS"
  echo "做好了"
fi
`, { mode: 0o755 });
  const env = { ...box.env, SHELL: shell, PATH: box.bin + path.delimiter + '/usr/bin:/bin', TEST_CALLS: box.log };
  const found = await providers.detect('antigravity', { env });
  assert.deepEqual([found.installed, found.path, found.version], [true, file, 'agy 2.1.0']);
  assert.equal(found.copies.find(c => c.path === file).version, '2.1.0');
  const run = await planner.run('antigravity', '写一段文字', { env });
  assert.match(run.output, /做好了/);
  assert.deepEqual(fs.readFileSync(box.log, 'utf8').trim().split('\n'), ['version', 'work']);
});

test('Windows program lookup retains the first absolute executable or batch file in where order', { skip: !unix }, async t => {
  const box = sandbox();
  t.after(box.cleanup);
  fs.writeFileSync(path.join(box.bin, 'where'), '#!/bin/sh\nprintf "%s\\n" "$TEST_LIST"\n', { mode: 0o755 });
  const exe = 'C:\\AI Tools\\agy.exe';
  const batch = 'C:\\工具\\agy.cmd';
  for (const [first, shell] of [[batch, true], [exe, false]]) {
    const env = { PATH: box.bin, TEST_LIST: ['C:\\agy.ps1', 'relative.cmd', first, exe].join('\r\n') };
    assert.deepEqual(await planner.resolve('agy', { platform: 'win32', env }), { file: first, shell, path: box.bin });
  }
});

test('each provider gets its constant command line, the prompt through stdin or request.md, in an empty temporary folder', { skip: !unix }, async () => {
  const box = sandbox();
  const prompt = '用户的需求：做一个记账小工具 $(rm -rf /) `x` "quoted"';
  try {
    for (const id of ['claude', 'codex', 'antigravity', 'kimi', 'grok', 'deepseek', 'glm']) {
      fs.writeFileSync(box.log, '');
      const secret = ['deepseek', 'glm'].includes(id) ? 'sk-planner-test-1' : null;
      const result = await planner.run(id, prompt, { env: box.env, secret });
      assert.match(result.tail, /<<<OUTLINE_JSON/);
      const log = fs.readFileSync(box.log, 'utf8');
      const argv = log.match(/^argv:(.*)$/m)[1];
      assert.equal(argv, planner.HEADLESS[id].args.map(a => ` [${a}]`).join(''), id + ': the command line is exactly the constant one');
      assert.ok(!argv.includes('记账'), id + ': the user\'s words are never on the command line');
      const cwd = log.match(/^cwd:(.*)$/m)[1];
      assert.match(path.basename(cwd), /^super-agent-plan-/);
      assert.equal(fs.existsSync(cwd), false, id + ': the temporary folder is removed afterwards');
      const keys = log.match(/^deepseek:(.*)$/m)[1];
      assert.equal(keys, id === 'deepseek' ? 'sk-planner-test-1 zhipu:none' : id === 'glm' ? 'none zhipu:sk-planner-test-1' : 'none zhipu:none');
      if (planner.HEADLESS[id].input === 'stdin') assert.match(log, /stdin:用户的需求：做一个记账/);
      assert.match(log, /file:用户的需求：做一个记账/);   // request.md is there for every program
    }
  } finally { box.cleanup(); }
});

test('cleaner subscription calls use stdin in an isolated folder without project files or vendor tools', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    for (const id of ['claude','codex','kimi']) {
      fs.writeFileSync(box.log,'');
      await planner.run(id,'只核对这段文字', { env:box.env,mode:'text' });
      const log = fs.readFileSync(box.log,'utf8');
      assert.match(log,/stdin:只核对这段文字/);
      assert.doesNotMatch(log,/^file:/m);
      assert.equal(fs.existsSync(log.match(/^cwd:(.*)$/m)[1]),false);
      if (id === 'claude') assert.match(log,/\[--tools\] \[\]/);
      if (id === 'codex') assert.ok(log.includes('[read-only]') && log.includes('[--disable] [view_image]'));
      if (id === 'kimi') assert.ok(log.includes('[--agent-file] [agent.yaml]'));
    }
  } finally { box.cleanup(); }
});

test('a failing, missing, slow or cancelled program ends with a plain message and nothing left behind', { skip: !unix }, async () => {
  const before = new Set(fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('super-agent-plan-')));
  const box = sandbox();
  try {
    await assert.rejects(planner.run('claude', 'x', { env: { ...box.env, FAKE_FAIL: '1' } }), /没有正常完成/);
    fs.rmSync(path.join(box.bin, 'agy'));
    await assert.rejects(planner.run('antigravity', 'x', { env: box.env }), /没有找到 Antigravity（Gemini） 的程序/);
    await assert.rejects(planner.run('claude', 'x', { env: { ...box.env, FAKE_SLEEP: '30' }, timeout: 1500 }), /太久没有完成/);
    const controller = new AbortController();
    const running = planner.run('codex', 'x', { env: { ...box.env, FAKE_SLEEP: '30' }, signal: controller.signal,
      onProgress: () => controller.abort() });
    setTimeout(() => controller.abort(), 3000).unref();
    await assert.rejects(running, /已取消/);
    await assert.rejects(planner.run('unknown', 'x', { env: box.env }), /不能用来做规划/);
    await assert.rejects(planner.run('deepseek', 'x', { env: box.env }), /missing key/);
    const left = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('super-agent-plan-') && !before.has(n));
    assert.deepEqual(left, []);
  } finally { box.cleanup(); }
});

test('stopping a program also ends what it started, even when that does not listen', { skip: !unix }, async () => {
  const child = spawn('/bin/sh', ['-c', "(trap '' TERM; echo ready; sleep 30) & wait"], { stdio: ['ignore', 'pipe', 'ignore'], detached: true });
  const alive = () => execFileSync('ps', ['-eo', 'pgid=,stat=']).toString().split('\n').map(l => l.trim().split(/\s+/))
    .some(([group, state]) => group === String(child.pid) && !state.startsWith('Z'));   // a dead one nobody collected yet does not count
  try {
    await once(child.stdout, 'data');
    const exited = once(child, 'exit');
    planner.killTree(child, process.platform, 300);
    await exited;
    assert.equal(alive(), true, 'SIGTERM alone leaves it running');
    for (let i = 0; i < 50 && alive(); i++) await new Promise(r => setTimeout(r, 100));
    assert.equal(alive(), false);
  } finally { try { process.kill(-child.pid, 'SIGKILL'); } catch { /* gone */ } }
});

test('cancelled work never starts a program or replaces an existing task file', { skip: !unix }, async t => {
  const box = sandbox();
  t.after(box.cleanup);
  const env = { ...box.env, PATH: box.bin + path.delimiter + box.env.PATH };
  const file = path.join(box.dir, planner.TASK_FILE);
  fs.writeFileSync(file, '已有工作');
  for (const cancelBefore of [true, false]) {
    const controller = new AbortController();
    if (cancelBefore) controller.abort();
    let staged = 0;
    await assert.rejects(planner.run('codex', '继续', {
      mode: 'write', cwd: box.dir, env, signal: controller.signal,
      stageRefs: () => { staged++; controller.abort(); },
    }), error => error.aborted === true && error.message === '已取消');
    assert.equal(staged, cancelBefore ? 0 : 1);
    assert.equal(fs.readFileSync(file, 'utf8'), '已有工作');
    assert.equal(fs.existsSync(box.log), false);
  }
});

test('a timed-out AI releases its abort listener before the caller tries another model', { skip: !unix }, async t => {
  const box = sandbox();
  t.after(box.cleanup);
  const env = { ...box.env, PATH: box.bin + path.delimiter + box.env.PATH, FAKE_SLEEP: '30' };
  const { signal } = new AbortController();
  await assert.rejects(planner.run('claude', '继续', { env, signal, timeout: 70 }), /太久没有完成/);
  assert.equal(getEventListeners(signal, 'abort').length, 0);
});

test('instruction arguments contain no spaces, so cmd.exe on Windows cannot split them', () => {
  for (const [id, spec] of Object.entries(planner.HEADLESS)) {
    for (const arg of spec.args) assert.ok(!/\s/.test(arg), id + ': ' + arg);
  }
});

test('Claude\'s event stream becomes the same answer text, its progress and the tokens of the run; plain lines still pass through', () => {
  const s = planner.claudeStream();
  const events = [
    { type: 'system', subtype: 'init' },
    { type: 'assistant', message: { content: [{ type: 'text', text: '先看看文件' }, { type: 'tool_use', name: 'Read', input: {} }] } },
    { type: 'result', subtype: 'success', is_error: false, result: '<<<OUTLINE_JSON\n{"goal":"ok"}\nOUTLINE_JSON>>>',
      usage: { input_tokens: 12, cache_creation_input_tokens: 3000, cache_read_input_tokens: 20000, output_tokens: 400 } },
  ].map(e => JSON.stringify(e)).join('\n');
  const half = Math.floor(events.length / 2);
  const progress = s.push('一行普通文字\n') + s.push(events.slice(0, half)) + s.push(events.slice(half) + '\n');
  assert.match(progress, /一行普通文字\n先看看文件\n（Read）\n/);
  const end = s.end();
  assert.equal(end.result, '<<<OUTLINE_JSON\n{"goal":"ok"}\nOUTLINE_JSON>>>');
  assert.deepEqual(end.tokens, { input: 23012, output: 400, cached: 20000 });
  assert.equal(end.failed, false);
  assert.deepEqual(planner.codexTokens('…\ntokens used\n12,345\n'), { total: 12345 });
  assert.equal(planner.codexTokens('没有数字'), null);
  assert.equal(planner.tokensOf(null), null);
});

test('a run tells how long its prompt was and, for Claude, the answer text without the events', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    fs.writeFileSync(path.join(box.bin, 'claude'), `#!/bin/sh
cat > /dev/null
echo '{"type":"assistant","message":{"content":[{"type":"text","text":"想一想"}]}}'
echo '{"type":"result","is_error":false,"result":"<<<OUTLINE_JSON\\\\n{}\\\\nOUTLINE_JSON>>>","usage":{"input_tokens":100,"output_tokens":20}}'
`, { mode: 0o755 });
    const seen = [];
    const run = await planner.run('claude', '十个字的提示词呀呀', { env: box.env, onProgress: t => seen.push(t) });
    assert.equal(run.output, '<<<OUTLINE_JSON\n{}\nOUTLINE_JSON>>>');
    assert.deepEqual(run.tokens, { input: 100, output: 20, cached: 0 });
    assert.equal(run.promptChars, 9);
    assert.match(seen.join(''), /想一想/);
  } finally { box.cleanup(); }
});

test('OpenCode (DeepSeek, GLM): -f and its one file come last, so the message is not read as a second file', () => {
  for (const mode of ['plan', 'write', 'review']) for (const id of ['deepseek', 'glm']) {
    for (const model of [null, id === 'deepseek' ? 'deepseek/deepseek-flash' : 'zhipuai/glm-5.3-flash']) {
      const args = planner.argsFor(id, mode, model);
      assert.equal(args.indexOf('-f'), args.length - 2, id + ' ' + mode + ': -f is followed only by its file');
      assert.ok(!args.slice(args.indexOf('-f') + 1).some(a => /\s|[^\x00-\x7f]/.test(a)), id + ' ' + mode + ': nothing after -f looks like a message');
    }
  }
});

test('a run that ends "successfully" with no answer, or runs past its time, fails so another AI can take over', { skip: !unix }, async () => {
  const { isUnusableError } = require('../src/provider-relay');
  const { canSubstitute } = require('../src/planning-review');
  const box = sandbox();
  try {
    const silent = await planner.run('antigravity', 'x', { env: { ...box.env, FAKE_SILENT: '1' } }).catch(e => e);
    assert.ok(silent instanceof planner.PlannerError);
    assert.match(silent.message, /什么都没有交回/);
    assert.equal(silent.noReport, true);
    assert.ok(isUnusableError(silent) && canSubstitute(silent));
    const slow = await planner.run('codex', 'x', { env: { ...box.env, FAKE_SLEEP: '5' }, timeout: 300 }).catch(e => e);
    assert.equal(slow.timedOut, true);
    assert.equal(slow.aborted, false);
    assert.ok(isUnusableError(slow) && canSubstitute(slow));
  } finally { box.cleanup(); }
});

test('Claude writing code may run the project tests and nothing else; planning and other programs are unchanged', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    const work = fs.mkdtempSync(path.join(box.dir, 'work-'));
    await planner.run('claude', 'x', { mode: 'write', cwd: work, env: box.env });
    const argv = fs.readFileSync(box.log, 'utf8').match(/^argv:(.*)$/m)[1];
    const tail = ' [--allowedTools]' + planner.CLAUDE_TEST_COMMANDS.map(a => ` [${a}]`).join('');
    assert.ok(argv.endsWith(tail), argv);
    assert.ok(planner.CLAUDE_TEST_COMMANDS.every(rule => /^Bash\((?:npm|pnpm|yarn|node --test|npx (?:tsc --noEmit|vitest run|jest)|pytest|python3? -m (?:pytest|unittest)|uv run pytest|go test|cargo (?:test|check))\b/.test(rule)));
    fs.writeFileSync(box.log, '');
    await planner.run('claude', 'x', { env: box.env });
    assert.ok(!fs.readFileSync(box.log, 'utf8').includes('--allowedTools'));
  } finally { box.cleanup(); }
});

test('OpenCode is started with PWD set to its working folder, where it looks for the -f file', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    // A fake that, like OpenCode, reads files named by -f from $PWD (sh would correct a wrong PWD itself, so this one is node).
    fs.writeFileSync(path.join(box.bin, 'opencode'), `#!${process.execPath}
const fs = require('fs'), path = require('path');
const file = process.argv[process.argv.indexOf('-f') + 1];
const full = path.resolve(process.env.PWD || '/', file);
if (!fs.existsSync(full)) { console.error('Error: File not found: ' + file); process.exit(1); }
console.log('<<<OUTLINE_JSON\\n{"goal":"ok"}\\nOUTLINE_JSON>>>');
`, { mode: 0o755 });
    const result = await planner.run('deepseek', 'x', { env: { ...box.env, PWD: '/' }, secret: 'sk-test' });
    assert.match(result.tail, /OUTLINE_JSON/);
  } finally { box.cleanup(); }
});

const SID = '0199a213-81c0-7800-8aa1-bbab2a035a53';

test('a writer can go on in its own session: Claude --resume, Codex exec resume, everything else refused', () => {
  const claude = planner.argsFor('claude', 'write', null, null, SID);
  assert.deepEqual(claude.slice(-2), ['--resume', SID]);
  const codex = planner.argsFor('codex', 'write', 'gpt-6.2', 'high', SID);
  assert.deepEqual(codex.slice(-3), ['resume', SID, '-'], 'the prompt still comes from stdin');
  const at = codex.indexOf('resume');
  for (const flag of ['-s', '-m', '-c', '--skip-git-repo-check']) assert.ok(codex.indexOf(flag) < at, flag + ' goes before resume');
  assert.deepEqual(planner.argsFor('codex', 'write', null, null, null), planner.WRITE.codex.args, 'without a session nothing changes');
  for (const [id, mode] of [['claude', 'review'], ['codex', 'review'], ['claude', 'plan'], ['kimi', 'write'], ['antigravity', 'write']]) {
    assert.throws(() => planner.argsFor(id, mode, null, null, SID), planner.PlannerError, id + ' ' + mode + ' never goes on with a session');
  }
  for (const bad of ['--dangerously-skip-permissions', 'abc def', '', '-1234567890', 'x'.repeat(70)]) {
    assert.throws(() => planner.argsFor('claude', 'write', null, null, bad), /会话编号不对/, JSON.stringify(bad));
  }
  assert.equal(require('../src/session-ids').codexSession('OpenAI Codex v0.9\n--------\nworkdir: /w\nsession id: ' + SID + '\n--------'), SID);
  assert.equal(require('../src/session-ids').codexSession('没有'), null);
});

test('Claude\'s session id is read from its events; a run tells which session it ran in', { skip: !unix }, async () => {
  const s = planner.claudeStream();
  s.push(JSON.stringify({ type: 'system', subtype: 'init', session_id: SID }) + '\n');
  assert.equal(s.end().session, SID);
  const box = sandbox();
  try {
    fs.writeFileSync(path.join(box.bin, 'claude'), `#!/bin/sh
printf 'argv:' >> '${box.log}'; for a in "$@"; do printf ' [%s]' "$a" >> '${box.log}'; done; echo >> '${box.log}'
cat > /dev/null
echo '{"type":"system","subtype":"init","session_id":"${SID}"}'
echo '{"type":"result","is_error":false,"result":"好了","session_id":"${SID}"}'
`, { mode: 0o755 });
    const work = fs.mkdtempSync(path.join(box.dir, 'work-'));
    const first = await planner.run('claude', 'x', { mode: 'write', cwd: work, env: box.env });
    assert.equal(first.session, SID);
    assert.equal(first.resumed, false);
    const again = await planner.run('claude', 'y', { mode: 'write', cwd: work, env: box.env, resume: SID });
    assert.equal(again.resumed, true);
    assert.match(fs.readFileSync(box.log, 'utf8'), new RegExp('\\[--resume\\] \\[' + SID + '\\]'));
    const checked = await planner.run('claude', 'x', { mode: 'review', cwd: work, env: box.env });
    assert.equal(checked.session, null, 'a checker\'s session is never kept');
  } finally { box.cleanup(); }
});

test('a session the program no longer has is said as such, so the caller starts afresh', { skip: !unix }, async () => {
  const box = sandbox();
  try {
    fs.writeFileSync(path.join(box.bin, 'codex'), `#!/bin/sh
cat > /dev/null
echo "Error: no rollout found for thread id ${SID}" >&2
exit 1
`, { mode: 0o755 });
    const work = fs.mkdtempSync(path.join(box.dir, 'work-'));
    const error = await planner.run('codex', 'x', { mode: 'write', cwd: work, env: box.env, resume: SID }).catch(e => e);
    assert.equal(error.resumeMissing, true);
    const plain = await planner.run('codex', 'x', { mode: 'write', cwd: work, env: box.env }).catch(e => e);
    assert.ok(!plain.resumeMissing, 'only when a session was asked for');
  } finally { box.cleanup(); }
});

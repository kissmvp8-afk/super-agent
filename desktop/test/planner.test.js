'use strict';
// The planning runner with fake programs standing in for the vendors' CLIs (Unix). Nothing real is run or signed in.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const planner = require('../src/planner');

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
    const left = fs.readdirSync(os.tmpdir()).filter(n => n.startsWith('super-agent-plan-'));
    assert.deepEqual(left, []);
  } finally { box.cleanup(); }
});

test('instruction arguments contain no spaces, so cmd.exe on Windows cannot split them', () => {
  for (const [id, spec] of Object.entries(planner.HEADLESS)) {
    for (const arg of spec.args) assert.ok(!/\s/.test(arg), id + ': ' + arg);
  }
});

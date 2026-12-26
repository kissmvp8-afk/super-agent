'use strict';
// 调研、比较方案、复核、补查时每家 AI 都能联网（web-access.js）：各家要的开关真的交给了程序，别的运行不变，也不因此多出写文件、跑命令的权限。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const planner = require('../src/planner');
const { ResearchOffices } = require('../src/research-offices');

const unix = process.platform !== 'win32';

// Stand-ins that write down how they were started, and answer.
function box() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'web-access-')), log = path.join(dir, 'log');
  for (const name of ['claude', 'codex', 'agy', 'kimi', 'grok', 'opencode']) {
    fs.writeFileSync(path.join(dir, name), `#!${process.execPath}
const { env, argv } = process;
require('fs').writeFileSync(${JSON.stringify(log)}, JSON.stringify({ argv: argv.slice(2), fetch: env.GROK_WEB_FETCH, exa: env.OPENCODE_ENABLE_EXA, config: env.OPENCODE_CONFIG_CONTENT }));
console.log('ok');
`, { mode: 0o755 });
  }
  const env = { ...process.env, PATH: dir + path.delimiter + process.env.PATH };
  for (const k of ['GROK_WEB_FETCH', 'OPENCODE_ENABLE_EXA', 'OPENCODE_CONFIG_CONTENT']) delete env[k];
  return { env, run: async (id, options = {}) => {
    await planner.run(id, 'x', { env, secret: 'k', ...options });
    return JSON.parse(fs.readFileSync(log, 'utf8'));
  }, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const after = (argv, name) => argv.slice(argv.indexOf(name) + 1);

test('web: true switches on search and page reading for each program, and nothing that writes or runs', { skip: !unix }, async t => {
  const b = box();
  t.after(b.done);
  const claude = (await b.run('claude', { web: true })).argv;
  assert.deepEqual(after(claude, '--allowedTools'), ['WebSearch', 'WebFetch']);
  assert.equal(after(claude, '--permission-mode')[0], 'plan');
  assert.deepEqual(after(claude, '--disallowedTools').slice(0, 2), ['Bash', '--allowedTools']);

  const codex = (await b.run('codex', { web: true })).argv;
  assert.equal(codex[0], 'exec');
  assert.ok(codex.includes('web_search="live"') && codex.includes('read-only'));
  assert.equal(codex.at(-1), '-');

  const grok = await b.run('grok', { web: true });
  assert.equal(grok.fetch, '1');
  assert.equal(after(grok.argv, '--allow')[0], 'WebFetch', 'without it the first page it opens ends the whole run');
  assert.ok(grok.argv.includes('run_terminal_command'));

  for (const id of ['deepseek', 'glm']) {
    const env = { ...b.env, OPENCODE_CONFIG_CONTENT: JSON.stringify({ theme: 'mine', permission: { webfetch: 'ask', read: 'allow' } }) };
    const ran = await b.run(id, { web: true, env });
    const config = JSON.parse(ran.config);
    assert.equal(ran.exa, '1');
    assert.equal(config.theme, 'mine');
    assert.deepEqual(config.permission, { webfetch: 'allow', read: 'allow', websearch: 'allow', bash: 'deny', edit: 'deny', task: 'deny' });
  }
  // these two already may; nothing to add
  for (const id of ['kimi', 'antigravity']) assert.deepEqual((await b.run(id, { web: true })).argv, (await b.run(id)).argv);
});

test('other runs are started as before', { skip: !unix }, async t => {
  const b = box();
  t.after(b.done);
  for (const id of ['claude', 'codex', 'grok', 'deepseek']) {
    const ran = await b.run(id);
    assert.ok(!/WebFetch|WebSearch|web_search|disallowed/.test(ran.argv.join(' ')), id);
    assert.equal(ran.fetch, undefined);
    assert.equal(ran.exa, undefined);
    assert.equal(ran.config, undefined);
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'web-work-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  assert.ok(!(await b.run('claude', { web: true, mode: 'write', cwd: work })).argv.includes('WebFetch'), 'only for read-only runs');
});

test('Claude keeps the server tools it was given beside the web tools', { skip: !unix }, async t => {
  const b = box();
  t.after(b.done);
  const { argv } = await b.run('claude', { web: true, servers: { node: 'node', script: 's.js', env: {}, tools: ['server_look'], note: '', act: false } });
  assert.equal(argv.filter(a => a === '--allowedTools').length, 1);
  assert.deepEqual(after(argv, '--allowedTools'), ['mcp__servers__server_look', 'WebSearch', 'WebFetch']);
});

test('reading, judging and checking go online; writing code orders does not', async () => {
  const asked = [];
  const offices = Object.create(ResearchOffices.prototype);
  Object.assign(offices, { secretOf: () => null, runAI: async (id, prompt, options) => { asked.push([options.activity.step, Boolean(options.web)]); return 'ok'; } });
  for (const step of ['plan', 'draft', 'review', 'algorithm']) await offices.runJob({ provider: 'claude' }, 'p', '/f', 'r', 'x', undefined, step);
  assert.deepEqual(asked, [['plan', true], ['draft', true], ['review', true], ['algorithm', false]]);
});

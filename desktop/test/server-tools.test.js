'use strict';
// 各层自己用服务器 (server-tools.js, server-bridge.js, server-mcp.js): the tools through a stand-in ssh and scp that run on this computer,
// what is asked and when, the background task that calls the AI back, and what each AI program is given.
const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Machines, MachineStore } = require('../src/machine');
const { ServerTools } = require('../src/server-tools');
const { wiring, canUse } = require('../src/server-bridge');
const { MonthlyBudget } = require('../src/budget');

const posix = { skip: process.platform === 'win32' ? 'the stand-in server is a POSIX shell' : false };

function setup(t, { answers = () => true, paid = false, operator, budget = null, machines: many = 1 } = {}) {
  const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'servers-')));
  const server = path.join(dir, 'server'), cwd = path.join(dir, 'work');
  fs.mkdirSync(server); fs.mkdirSync(cwd);
  // ssh <options> host line → the line in a shell here; scp <options> from to → a copy
  const spawnFn = (file, args, options) => {
    if (file === 'ssh') return spawn('sh', ['-c', args.at(-1)], { ...options, env: { ...process.env, HOME: server } });
    if (file === 'scp') return spawn('cp', args.slice(-2).map(a => a.replace(/^me@box\d?:/, '')), options);
    return spawn(file, args, options);
  };
  const store = new MachineStore(path.join(dir, 'machines.json')), machines = new Machines({ store, spawnFn });
  const list = Array.from({ length: many }, (_, i) => store.put({ name: '机器' + (i + 1), kind: 'ssh', host: 'me@box' + (i || ''), os: 'unix', folder: server, ...(paid ? { paid: true, price: 6, maxHours: 4 } : {}) }));
  const asked = [], options = { file: path.join(dir, 'servers.json'), dir: path.join(dir, 'bridge'), machines, store, pollMs: 150, askMs: 60, budget,
    ask: async q => { asked.push(q); return answers(q); }, ...(operator ? { operator } : {}) };
  const tools = new ServerTools(options);
  t.after(() => { tools.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const run = (more = {}) => ({ access: 'act', by: 'claude', scope: 'p\nr\nmodule:0', folder: '/p/项目', request: 'r', cwd, options: {}, ...more });
  return { dir, server, cwd, store, machines, tools, asked, options, list, run, act: (name, args = {}, more) => tools.act(run(more), name, args).then(r => r.text) };
}

test('a project is asked about once for a machine, then only what is dangerous; a refusal is not asked again', posix, async t => {
  let yes = true;
  const s = setup(t, { answers: () => yes });
  assert.match(await s.act('server_run', { command: 'echo hello $SUPER_AGENT_PROJECT_ROOT' }), new RegExp('退出码 0\nhello ' + s.server));
  assert.match(await s.act('server_run', { command: 'pwd; false' }), /退出码 1\n.*super-agent-work\//);
  assert.equal(s.asked.length, 1);
  assert.ok(!s.asked[0].red);
  assert.match(await s.act('server_run', { command: 'echo x > a; rm a; ls' }), /退出码 0/);
  assert.equal(s.asked.length, 2);
  assert.ok(s.asked[1].red);
  yes = false;
  await assert.rejects(s.act('server_run', { command: 'sudo true' }), /没有同意/);
  await assert.rejects(s.act('server_run', { command: 'sudo true' }), /没有同意/);
  assert.equal(s.asked.length, 3);
  // taken back in 设置: asked again
  s.tools.revoke('/p/项目', s.list[0].id);
  await assert.rejects(s.act('server_run', { command: 'ls' }), /没有同意这个项目用/);
  assert.equal(s.asked.length, 4);
});

test('files go up and come back inside the work folder only, without keys', posix, async t => {
  const s = setup(t);
  fs.mkdirSync(path.join(s.cwd, 'src'));
  fs.writeFileSync(path.join(s.cwd, 'src', 'a b.py'), 'print(1)');
  fs.writeFileSync(path.join(s.cwd, '.env'), 'KEY=1');
  const said = await s.act('server_upload', { paths: ['.'] });
  assert.match(said, /src\/a b\.py/);
  assert.doesNotMatch(said, /\.env/);
  assert.match(await s.act('server_run', { command: 'cat "src/a b.py" && echo done > out.txt' }), /print\(1\)/);
  await s.act('server_download', { path: 'out.txt', to: 'results/out.txt' });
  assert.equal(fs.readFileSync(path.join(s.cwd, 'results', 'out.txt'), 'utf8'), 'done\n');
  await assert.rejects(s.act('server_download', { path: 'out.txt', to: '../out.txt' }), /相对路径/);
  await assert.rejects(s.act('server_upload', { paths: ['../machines.json'] }), /只能传/);
  await assert.rejects(s.act('server_look', { what: 'read', path: '~/.ssh/id_rsa' }), /密钥/);
  await assert.rejects(s.act('server_run', { command: 'nohup python a.py &' }), /server_job_start/);
});

test('a background task: the step is put down, and the same AI goes on with the result', posix, async t => {
  const s = setup(t), prompts = [], states = [];
  let waited = 0;
  const once = async (id, prompt, options) => {
    prompts.push({ prompt, resume: options.resume });
    if (prompts.length === 1) {
      const run = [...s.tools.bridge.runs.values()].at(-1);
      assert.match((await s.tools.act(run, 'server_job_start', { name: '训练', command: 'sleep 1; echo acc 0.91', hours: 1 })).text, /还在跑/);
    }
    return { tail: '汇报 ' + prompts.length, session: '0199aaaa-0000-7000-8000-000000000001' };
  };
  const result = await s.tools.run('claude', '写代码', { mode: 'write', folder: '/p/项目', request: 'r', cwd: s.cwd, onServerWait: () => { waited++; }, onServerState: v => states.push(v) }, once);
  assert.equal(result.tail, '汇报 2');
  assert.equal(waited, 1);
  assert.equal(states[0].name, '训练');
  assert.equal(states.at(-1), null);
  assert.match(prompts[1].prompt, /跑完了[\s\S]*acc 0\.91/);
  assert.equal(prompts[1].resume, '0199aaaa-0000-7000-8000-000000000001');
});

test('closed while it runs: the task goes on, and the step hears of it next time; stopped by the person: it is stopped', posix, async t => {
  const s = setup(t), stop = new AbortController();
  const start = (tools, hours) => async () => { await tools.act([...tools.bridge.runs.values()].at(-1), 'server_job_start', { name: '训练', command: 'sleep 2; echo acc 0.93', hours }); return { tail: 'x' }; };
  const options = { mode: 'write', folder: '/p/项目', request: 'r', cwd: s.cwd };
  const first = s.tools.run('claude', '写代码', options, start(s.tools, 1));
  setTimeout(() => s.tools.leaving(), 700);
  await assert.rejects(first, e => e.aborted === true);
  assert.equal(s.tools.data.jobs[0].state, 'running');
  s.tools.close();
  const again = new ServerTools(s.options), prompts = [];
  t.after(() => again.close());
  await again.run('claude', '写代码', options, async (id, prompt) => { prompts.push(prompt); return { tail: 'ok' }; });
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /做到一半[\s\S]*acc 0\.93/);
  const second = again.run('claude', '写代码', { ...options, signal: stop.signal }, start(again, 2));
  setTimeout(() => stop.abort(), 700);
  await assert.rejects(second, e => e.aborted === true);
  assert.equal(again.data.jobs.at(-1).state, 'cancelled');
});

test('a question nobody has answered yet does not hold the AI: it is called back with the answer', posix, async t => {
  let answer;
  const s = setup(t, { answers: q => (q.red ? new Promise(r => { answer = r; }) : true) }), heard = [];
  const once = async (id, prompt) => {
    heard.push(prompt);
    const run = [...s.tools.bridge.runs.values()].at(-1), go = () => s.tools.act(run, 'server_run', { command: 'touch b; rm b; echo gone' });
    if (heard.length === 1) { await assert.rejects(go(), /还没有回答/); setTimeout(() => answer(true), 50); return { tail: '在等' }; }
    assert.match((await go()).text, /gone/);
    await assert.rejects(go(), /还没有回答/);   // a yes is for one time
    answer(false);
    return { tail: '好了' };
  };
  await s.tools.run('claude', 'x', { mode: 'write', folder: '/p/项目', request: 'r', cwd: s.cwd }, once).catch(() => {});
  assert.match(heard[1], /同意/);
});

test('a rented machine: every task is asked about with its price, and counts in the month', posix, async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'budget-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const budget = new MonthlyBudget(path.join(dir, 'budget.json'), {});
  const s = setup(t, { paid: true, budget });
  await s.act('server_job_start', { name: '训练', command: 'echo ok', hours: 9 });
  assert.match(s.asked[1].message, /最多 4 小时、¥24/);
  assert.equal(budget.data.charges.length, 1);
});

test('who gets them: work that writes may act, checks look only once a server is in use, others get nothing', posix, async t => {
  const s = setup(t);
  const a = (id, o) => s.tools.accessOf(id, { folder: '/p/项目', ...o });
  assert.equal(a('deepseek', { mode: 'write' }), 'act');
  assert.equal(a('claude', { mode: 'plan', stage: 'draft' }), 'act');
  assert.equal(a('kimi', { mode: 'write' }), null);
  assert.equal(a('claude', { mode: 'review', stage: 'check', request: 'r' }), null);
  assert.equal(a('claude', { mode: 'plan' }), null);
  assert.equal(a('claude', { mode: 'plan', serverTalk: '服务器上显卡空着吗' }), 'look');
  await s.act('server_run', { command: 'true' });
  assert.equal(a('claude', { mode: 'review', stage: 'check', request: 'r' }), 'look');
  assert.deepEqual(s.tools.toolsFor({ access: 'look' }).map(x => x.name), ['server_list', 'server_look']);
  assert.equal(canUse('gemini'), false);
});

test('server_do: DeepSeek does it with the same tools through the same checks', posix, async t => {
  const s = setup(t, { operator: () => ({ provider: 'deepseek', model: 'v4' }), answers: q => !q.red });
  fs.writeFileSync(path.join(s.cwd, 'a.txt'), 'hi');
  let got;
  const once = async (id, prompt, options) => {
    got = { id, prompt, options };
    const run = [...s.tools.bridge.runs.values()].at(-1);
    assert.ok(!s.tools.toolsFor(run).some(x => x.name === 'server_do'));
    await s.tools.act(run, 'server_upload', { paths: ['a.txt'] });
    await assert.rejects(s.tools.act(run, 'server_run', { command: 'rm a.txt' }), /没有同意/);
    return { tail: '做好了' };
  };
  assert.ok(s.tools.toolsFor(s.run()).some(x => x.name === 'server_do'));
  assert.ok(!s.tools.toolsFor(s.run({ by: 'deepseek' })).some(x => x.name === 'server_do'));
  assert.match(await s.act('server_do', { goal: '装环境' }, { once }), /做好了/);
  assert.equal(got.id, 'deepseek');
  assert.equal(got.options.servers.only, true);
  assert.notEqual(got.options.cwd, s.cwd);
});

test('the MCP server passes calls on with its own token only', posix, async t => {
  const s = setup(t), door = await s.tools.bridge.open(s.run());
  const child = spawn(process.execPath, [door.spec.script], { env: { ...process.env, ...door.spec.env }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(() => child.kill());
  let text = '';
  const wait = id => new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('no answer: ' + text)), 8000); const look = () => { const line = text.split('\n').find(l => l.includes('"id":' + id + ',') || l.includes('"id":' + id + '}')); if (line) { clearTimeout(timer); resolve(JSON.parse(line)); } else setTimeout(look, 20); }; look(); });
  child.stdout.on('data', d => { text += d; });
  const say = m => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  say({ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
  assert.equal((await wait(1)).result.serverInfo.name.length > 0, true);
  say({ id: 2, method: 'tools/list' });
  assert.ok((await wait(2)).result.tools.some(x => x.name === 'server_run'));
  say({ id: 3, method: 'tools/call', params: { name: 'server_run', arguments: { command: 'echo through' } } });
  assert.match((await wait(3)).result.content[0].text, /through/);
  door.close();
  say({ id: 4, method: 'tools/call', params: { name: 'server_run', arguments: { command: 'echo late' } } });
  const late = await wait(4);
  assert.ok(late.error || late.result.isError);
});

test('what each program is given', () => {
  const spec = { node: '/n', script: '/s.js', act: true, only: false, note: '', tools: ['server_list', 'server_run'], env: { A: 'b' } };
  const claude = wiring('claude', spec, {});
  assert.deepEqual(claude.allow, ['mcp__servers__server_list', 'mcp__servers__server_run']);
  assert.ok(!JSON.stringify(claude.env).includes('"A"'));
  assert.ok(wiring('codex', spec, {}).front.includes('mcp_servers.servers.command="/n"'));
  const open = JSON.parse(wiring('deepseek', spec, { OPENCODE_CONFIG_CONTENT: '{"theme":"x"}' }).env.OPENCODE_CONFIG_CONTENT);
  assert.equal(open.theme, 'x');
  assert.equal(open.permission.bash['ssh *'], 'deny');
  assert.equal(JSON.parse(wiring('deepseek', { ...spec, only: true }, {}).env.OPENCODE_CONFIG_CONTENT).permission.bash, 'deny');
  assert.equal(wiring('kimi', spec, {}), null);
});

test('a Windows machine: output in its own code page is read, and a command goes through a batch file as written', () => {
  const { decodeText, inBatch, powershell } = require('../src/machine');
  const gbk = Buffer.from([0xD1, 0xB5, 0xC1, 0xB7]);   // 训练
  assert.equal(decodeText(Buffer.concat([Buffer.from('第 1 轮 🚀\n'), gbk, Buffer.from('\nok')])), '第 1 轮 🚀\n训练\nok');
  assert.equal(inBatch('a && python -c "print(1>2)" | more 5%'), 'cmd /s /c ^"a ^&^& python -c ^"print^(1^>2^)^" ^| more 5%%^"');
  assert.match(powershell("'x'"), /^powershell [\w -]+ -EncodedCommand [\w+/=]+$/);
});

test('a Windows machine that said nothing, or was cut off, is asked once more; one that cannot be reached is not', async () => {
  const { heard } = require('../src/machine');
  const asked = async replies => { let n = 0; const r = await heard(async () => replies[n++]); return [n, r.tail]; };
  assert.deepEqual(await asked([{ code: 0, tail: 'a.py' }]), [1, 'a.py']);
  assert.deepEqual(await asked([{ code: 1, tail: '' }, { code: 0, tail: 'a.py' }]), [2, 'a.py']);
  assert.deepEqual(await asked([{ code: 0, tail: '\r\n' }, { code: 0, tail: '' }]), [2, '']);
  assert.deepEqual(await asked([{ code: 255, tail: '' }]), [1, '']);
  assert.deepEqual(await asked([{ code: 255, tail: 'client_loop: send disconnect: Connection reset' }, { code: 0, tail: 'STARTED' }]), [2, 'STARTED']);
});

test('loss of contact and an unconfirmed stop retain the original token across restarts without launching', async t => {
  const s = setup(t);
  const job = { id: 'j1', state: 'running', scope: s.run().scope, machine: s.list[0].id, startedAt: 1, hours: 1,
    config: s.list[0], job: { token: 'known' }, command: 'echo example', name: 'example', folder: s.cwd };
  s.tools.data.jobs.push(job);
  let starts = 0;
  s.machines.start = async () => { starts++; };
  s.machines.status = async () => { throw Error('offline'); };
  await s.tools.poll(job);
  assert.equal(job.state, 'unverifiable');
  assert.equal(job.endedAt, undefined);
  s.machines.exec = async () => ({ code: 255, tail: 'offline' });
  await s.tools.stopJob(job);
  assert.equal(job.state, 'stop_unknown');
  assert.match(s.tools.jobWords(job), /无法确认已停止/);
  s.tools.close();
  const restored = new ServerTools(s.options);
  t.after(() => restored.close());
  const kept = restored.data.jobs[0];
  await restored.launch(kept);
  assert.equal(kept.job.token, 'known');
  s.machines.status = async () => ({ alive: true });
  await restored.poll(kept);
  assert.equal(kept.state, 'stop_unknown');
  s.machines.status = async () => ({ gone: true });
  await restored.poll(kept);
  assert.equal(kept.state, 'cancelled');
  const reopened = new ServerTools(s.options);
  t.after(() => reopened.close());
  await reopened.launch(reopened.data.jobs[0]);
  assert.equal(reopened.data.jobs[0].state, 'cancelled');
  assert.equal(starts, 0);
});

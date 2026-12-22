// Stand-in for every AI program (claude, codex, agy, opencode, kimi, grok) in floors-e2e.js's all-AI run (FLOORS_E2E_ALL_AI=1). It
// reads its command line the way the real program does (task file in the working folder, OpenCode's -f against $PWD, modes, models,
// API keys) and stops with the real program's kind of error when something is off, so a wrong command or folder shows up as a failed
// call in the log. Otherwise it answers through the shared fixtures: claude-real drafts and writes, codex-real checks; which one
// answers depends only on what is asked, never on which AI was asked. Every call is one JSON line in $SIM_LOG.
//   <work>/fail-<program>     the program fails (its content: what it prints, default a 429)
//   <work>/garbage-<program>  it answers with a chat line instead of the marked report (its content: a regex of report markers)
'use strict';
const fs = require('node:fs'), path = require('node:path'), { spawnSync } = require('node:child_process');
const { identify, isReview } = require('./fixtures/research-chain/answers');
const { respond } = require('./fixtures/research-chain/respond');
const [, , provider, ...argv] = process.argv;
const bin = process.env.SIM_BIN;
const logFile = process.env.SIM_LOG;
const entry = { provider, argv, cwd: process.cwd(), pwd: process.env.PWD || null, at: Date.now() };
const log = more => fs.appendFileSync(logFile, JSON.stringify({ ...entry, ...more }) + '\n');
const die = (msg, code = 1) => { log({ ok: false, error: msg }); process.stderr.write(msg + '\n'); process.exit(code); };
const stdinText = () => { try { return fs.readFileSync(0, 'utf8'); } catch { return ''; } };
const val = flag => { const i = argv.indexOf(flag); return i >= 0 ? argv[i + 1] : null; };
if (argv[0] === '--version' || argv[0] === '-v') { console.log('9.9.9 (fake ' + provider + ')'); process.exit(0); }
if (provider === 'codex' && argv[0] !== 'exec') { console.log('gpt-6.3-astra\ngpt-6.2-astra\ngpt-6.2'); process.exit(0); }
if (provider === 'agy' && argv[0] === 'models') { console.log('gemini-4-hydrogen-low\ngemini-4-neon-high\ngemini-4-neon-xhigh'); process.exit(0); }
if (provider === 'agy' && val('-p') === '/usage') { console.log('{}'); process.exit(0); }
if (provider === 'opencode' && argv[0] === 'models') { console.log('deepseek/deepseek-flash\nzhipuai/glm-5.3-flash\nzhipuai/glm-5.3\nzhipuai/glm-5.4'); process.exit(0); }
// A chat over ACP (acp-live.js): the same answer as a one-shot run in this folder (the app leaves request.md there too), in pieces.
if (argv[0] === 'acp') {
  const say = m => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const MODELS = { opencode: ['deepseek/deepseek-flash', 'zhipuai/glm-5.3-flash', 'zhipuai/glm-5.3', 'zhipuai/glm-5.4'],
    agy: ['hydrogen', 'neon'].flatMap(n => ['low', 'medium', 'high', 'xhigh'].map(e => 'gemini-4-' + n + '-' + e)), kimi: ['k3'] }[provider];
  let chosen = null;
  require('node:readline').createInterface({ input: process.stdin }).on('line', l => {
    const { id, method, params } = JSON.parse(l);
    if (method === 'initialize') return say({ id, result: { protocolVersion: 1 } });
    if (method === 'session/new') return say({ id, result: { sessionId: 's', configOptions: [{ id: 'model', category: 'model', options: MODELS.map(value => ({ value })) }] } });
    if (method === 'session/set_config_option') { chosen = params.value; return say({ id, result: {} }); }
    if (method !== 'session/prompt') return die(provider + ' acp: ' + method);
    if (!params.prompt[0].text.startsWith(fs.readFileSync('request.md', 'utf8'))) return die(provider + ' acp: not the question that was left in the folder');
    const m = chosen ? [provider === 'agy' ? '--model' : '-m', chosen] : [];
    const args = { opencode: ['run', ...m, '看附件', '-f', 'request.md'], agy: ['--mode', 'plan', ...m, '-p', '读 request.md'], kimi: [...m, '-p', '读 request.md'] }[provider];
    const r = spawnSync(process.execPath, [__filename, provider, ...args], { encoding: 'utf8', env: process.env });
    if (r.status !== 0) return say({ id, error: { code: -32603, message: 'Internal error', data: { details: r.stderr.slice(-600) } } });
    for (const text of r.stdout.match(/[^]{1,40}/gu) || []) say({ method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    say({ id, result: { stopReason: 'end_turn' } });
  });
  return;
}
const failFlag = path.join(bin, '..', 'fail-' + provider);
let input = null, write = false, model = null;
if (provider === 'claude' || provider === 'codex') {
  input = stdinText();
  model = val(provider === 'claude' ? '--model' : '-m');
  write = argv.includes('acceptEdits') || argv.includes('workspace-write');
  if (provider === 'codex' && argv.includes('read-only') === false && !write) die('codex: no sandbox given');
} else if (provider === 'opencode') {
  if (argv[0] !== 'run') die('opencode: unknown command ' + argv[0]);
  model = val('-m');
  if (!/^(deepseek\/deepseek-flash|zhipuai\/glm-5\.3(-flash)?|zhipuai\/glm-5\.4)$/.test(model || '')) die('Error: model not found: ' + model);
  const fi = argv.indexOf('-f');
  if (fi < 0) die('opencode: no -f');
  const files = argv.slice(fi + 1);
  for (const f of files) {   // real OpenCode resolves -f against $PWD
    const p = path.resolve(process.env.PWD || '/', f);
    if (!fs.existsSync(p)) die('Error: File not found: ' + f);
  }
  const msg = argv.slice(1, fi).filter((a, i, all) => a !== '-m' && all[i] !== model).join(' ');
  if (!msg) die('opencode: message missing (message must come before -f)');
  input = fs.readFileSync(path.resolve(process.env.PWD, files[0]), 'utf8');
  write = /完成工作/.test(msg);
  if (/deepseek/.test(model) && !process.env.DEEPSEEK_API_KEY) die('Error: DEEPSEEK_API_KEY missing');
  if (/zhipuai/.test(model) && !process.env.ZHIPU_API_KEY) die('Error: ZHIPU_API_KEY missing');
} else if (provider === 'agy') {
  const msg = val('-p'); if (!msg) die('agy: -p needs a message');
  const mode = val('--mode'); if (!['plan', 'accept-edits'].includes(mode)) die('agy: unknown mode ' + mode);
  model = val('--model');
  if (model && !/^gemini-4-(hydrogen|neon)-(low|medium|high|xhigh)$/.test(model)) die('agy: unknown model ' + model);
  const name = /\.super-agent-task\.md/.test(msg) ? '.super-agent-task.md' : 'request.md';
  if (!fs.existsSync(name)) die('agy: ' + name + ' not in ' + process.cwd());
  input = fs.readFileSync(name, 'utf8'); write = mode === 'accept-edits';
} else if (provider === 'kimi') {
  if (argv.includes('--print')) input = stdinText();
  else {
    const msg = val('-p'); if (!msg) die('kimi: -p needs a message');
    const name = /\.super-agent-task\.md/.test(msg) ? '.super-agent-task.md' : 'request.md';
    if (!fs.existsSync(name)) die('kimi: ' + name + ' not found');
    input = fs.readFileSync(name, 'utf8'); write = argv.includes('-y');
  }
  model = val('-m');
} else if (provider === 'grok') {
  const f = val('--prompt-file'); if (!f || !fs.existsSync(f)) die('grok: prompt file missing ' + f);
  input = fs.readFileSync(f, 'utf8'); write = val('--permission-mode') === 'acceptEdits'; model = val('-m');
} else die('unknown fake ' + provider);
const answer = identify(input);
if (!answer) die('fake-ai: 未识别的提示词（前 300 字）\n' + input.slice(0, 300));
const marker = answer.marker;
const review = isReview(input, marker, write);
const head = input.slice(0, 160).replace(/\s+/g, ' ');
if (fs.existsSync(failFlag)) {
  const how = fs.readFileSync(failFlag, 'utf8').trim() || 'Error: 429 rate limit reached';
  log({ ok: false, marker, write, review, model, forcedFail: how, head }); process.stderr.write(how + '\n'); process.exit(1);
}
const garbage = path.join(bin, '..', 'garbage-' + provider);
if (fs.existsSync(garbage) && (!fs.readFileSync(garbage, 'utf8').trim() || new RegExp(fs.readFileSync(garbage, 'utf8').trim()).test(marker || ''))) {
  log({ ok: true, marker, write, review, model, garbage: true, head }); console.log('好的，我先看一下项目结构，然后再给你执行单。'); process.exit(0);
}
const target = review ? ['codex', ['exec', '--skip-git-repo-check', '-s', 'read-only', '-']]
  : ['claude', ['-p', '--permission-mode', write ? 'acceptEdits' : 'plan']];
if (process.env.SIM_SCENARIO === 'research-chain' || ['FIELD_JSON','SURVEY_PLAN_JSON','plan-review','ticket-plan'].includes(marker)) {
  try {
    const output = respond(answer, { input, review, write, work: path.dirname(bin) });
    log({ ok:true, marker, write, review, model, head, fixture:true });
    process.stdout.write(output); process.exit(0);
  } catch(error) { die('fake-ai fixture: ' + error.message); }
}
const r = spawnSync(path.join(bin, target[0] + '-real'), target[1], { input, encoding: 'utf8', env: process.env });
log({ ok: r.status === 0, marker, write, review, model, effort: val('--effort'), via: target[0], head, out: String(r.stdout || '').slice(-200) });
process.stdout.write(String(r.stdout || ''));
process.stderr.write(String(r.stderr || ''));
process.exit(r.status ?? 1);

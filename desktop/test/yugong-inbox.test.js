'use strict';
// Sharing with Yu-Gong without a GitHub account: the app's key and signing (yugong-inbox.js), the route share.js takes, how an
// anonymous expert is verified (expert-public.js), and the inbox itself (relay/yugong-inbox/worker.js) end to end with a fake GitHub.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Inbox, config, anonId, isAnon } = require('../src/yugong-inbox');
const share = require('../src/share');
const lib = require('../src/library');
const contract = require('../src/public-submission');
const { Experts } = require('../src/experts');
const { ExpertLibrary, pack, unpack } = require('../src/expert-public');

const ENV = { SUPER_AGENT_INBOX: 'https://inbox.example.workers.dev', SUPER_AGENT_INBOX_BOT: 'yugong-inbox[bot]' };
const info = type => ({ type, problem: '避免重复提交', reproduction: '使用相同输入提交两次，检查只生成一份结果。' });
const lesson = '# 重复提交产生两条结果\n\n## 触发场景\n同一输入被连续提交两次。\n\n## 常见误区\n- 每次提交都新建编号。\n\n## 正确做法\n1. 相同输入使用相同编号，提交前先查已有结果。\n\n## 验证标准\n- 连续提交两次只保存一份结果。';
const noGh = async () => null;

function dir(t) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'yugong-inbox-'));
  t.after(() => fs.rmSync(d, { recursive: true, force: true }));
  return d;
}

// ---- the inbox, with a fake GitHub and KV --------------------------------------------------------------------------------------
async function inboxServer(t, { now = () => Date.now() } = {}) {
  const worker = await import(pathToFileURL(path.join(__dirname, '..', '..', 'relay', 'yugong-inbox', 'worker.js')).href);
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pem = privateKey.export({ type: 'pkcs1', format: 'pem' });
  const kv = new Map();
  const github = { refs: new Set(), files: {}, pulls: [], calls: [] };
  const sha1 = text => crypto.createHash('sha1').update('blob ' + Buffer.byteLength(text) + '\0').update(text).digest('hex');
  const env = {
    APP_ID: '123', APP_PRIVATE_KEY: pem, INSTALLATION_ID: '9',
    INBOX: { get: async k => kv.get(k) ?? null, put: async (k, v) => { kv.set(k, v); } },
    fetch: async (url, init) => {
      const { pathname, search } = new URL(url), method = init.method, body = init.body ? JSON.parse(init.body) : null;
      github.calls.push(method + ' ' + pathname);
      const json = (status, value) => new Response(JSON.stringify(value), { status });
      if (pathname === '/app/installations/9/access_tokens') {
        const [head, claims, sig] = init.headers.Authorization.slice(7).split('.');
        const ok = crypto.verify('sha256', Buffer.from(head + '.' + claims), crypto.createPublicKey(privateKey), Buffer.from(sig, 'base64url'));
        assert.ok(ok, 'the app token request is signed with the app key');
        assert.equal(JSON.parse(Buffer.from(claims, 'base64url')).iss, '123');
        return json(201, { token: 'installation-token' });
      }
      assert.equal(init.headers.Authorization, 'Bearer installation-token');
      if (pathname.endsWith('/git/ref/heads/main')) return json(200, { object: { sha: 'a'.repeat(40) } });
      if (pathname.endsWith('/git/refs')) {
        if (github.refs.has(body.ref)) return json(422, { message: 'Reference already exists' });
        github.refs.add(body.ref);
        return json(201, {});
      }
      if (pathname.includes('/contents/') && method === 'PUT') {
        const file = pathname.split('/contents/')[1], text = Buffer.from(body.content, 'base64').toString('utf8');
        github.files[file] = { text, sha: sha1(text), branch: body.branch };
        return json(201, {});
      }
      if (pathname.includes('/contents/')) return json(200, { sha: github.files[pathname.split('/contents/')[1]].sha });
      if (pathname.endsWith('/pulls') && method === 'POST') {
        const number = github.pulls.length + 1;
        github.pulls.push({ number, title: body.title, body: body.body, head: { ref: body.head }, state: 'open', html_url: 'https://github.com/kissmvp8-afk/Yu-Gong/pull/' + number });
        return json(201, github.pulls.at(-1));
      }
      const pr = github.pulls[Number(pathname.split('/').pop()) - 1];
      if (method === 'PATCH') { Object.assign(pr, { title: body.title, body: body.body }); return json(200, pr); }
      if (method === 'GET' && pr) return json(200, pr);
      throw new Error('unexpected GitHub call ' + method + ' ' + pathname + search);
    },
  };
  let ip = '203.0.113.1';
  const fetch = async (url, init) => worker.handle(new Request(url, { ...init, headers: { ...init.headers, 'CF-Connecting-IP': ip } }), env, now());
  return { worker, env, kv, github, fetch, setIp: v => { ip = v; } };
}

test('the anonymous route stays off until the inbox is deployed, and sharing behaves as before', async (t) => {
  assert.equal(config({}), null, 'nothing is configured in this build');
  assert.equal(config({ SUPER_AGENT_INBOX: 'http://evil.example', SUPER_AGENT_INBOX_BOT: 'x[bot]' }), null, 'plain http is refused');
  assert.equal(config({ SUPER_AGENT_INBOX: 'https://a.example', SUPER_AGENT_INBOX_BOT: 'someone' }), null, 'the opener must be an app');
  const inbox = new Inbox(path.join(dir(t), 'key.json'), { env: {} });
  assert.equal(inbox.ready(), false);
  await assert.rejects(share.uploadLesson(lesson, { resolve: noGh, submission: info('lesson'), inbox }), /没有找到 GitHub 的程序/);
  await assert.rejects(inbox.send('submit', {}), /还没开通/);
});

test('the submission key is made once, kept in a private file, and names the author anon-<16 hex>', (t) => {
  const file = path.join(dir(t), 'key.json');
  const a = new Inbox(file, { env: ENV }).author();
  assert.ok(isAnon(a) && /^anon-[0-9a-f]{16}$/.test(a));
  assert.equal(new Inbox(file, { env: ENV }).author(), a, 'the same key on the next start');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  const raw = Buffer.from(crypto.createPublicKey(crypto.createPrivateKey(JSON.parse(fs.readFileSync(file, 'utf8')).privateKey)).export({ format: 'jwk' }).x, 'base64url');
  assert.equal(anonId(raw), a);
  fs.writeFileSync(file, 'damaged');
  assert.throws(() => new Inbox(file, { env: ENV }).author(), /读不出来/, 'a damaged key is never silently replaced');
});

test('without GitHub the share goes through the inbox, which opens the PR in Yu-Gong; feedback and repairs need no account', async (t) => {
  const server = await inboxServer(t);
  const inbox = new Inbox(path.join(dir(t), 'key.json'), { env: ENV, fetch: server.fetch });
  const receipt = await share.uploadLesson(lesson, { resolve: noGh, submission: info('lesson'), inbox });
  assert.equal(receipt.via, 'inbox');
  assert.equal(receipt.target, 'kissmvp8-afk/Yu-Gong');
  assert.equal(receipt.url, 'https://github.com/kissmvp8-afk/Yu-Gong/pull/1');
  const pr = server.github.pulls[0];
  assert.equal(pr.title, '[经验] 重复提交产生两条结果');
  assert.equal(pr.head.ref, receipt.item.branch);
  assert.equal(server.github.files[receipt.item.file].text, receipt.item.content);
  assert.deepEqual(contract.blocks(pr.body).map(b => b.file), [receipt.item.file], 'the PR body carries the same three notes the gate checks');

  // The check's feedback is read from the public API.
  const reads = [];
  const report = { head: 'h'.repeat(40), bodyHash: contract.bodyHash(pr.body), state: 'rejected', errors: [{ file: receipt.item.file, field: 'reproduction', reason: '缺复现步骤' }] };
  const publicRead = async endpoint => {
    reads.push(endpoint);
    if (endpoint.includes('/comments')) return [{ user: { login: 'github-actions[bot]', type: 'Bot' }, body: contract.block({ ...report, bodyHash: contract.bodyHash(pr.body) }, contract.FEEDBACK) }];
    return { state: 'open', merged_at: null, body: pr.body, head: { sha: 'h'.repeat(40), ref: pr.head.ref, repo: { full_name: 'kissmvp8-afk/Yu-Gong' } } };
  };
  const resolve = async () => { throw new Error('GitHub\'s program must not be needed'); };
  assert.equal((await share.inspect(receipt, { resolve, publicRead })).state, 'rejected');
  assert.ok(reads.every(e => e.startsWith('repos/kissmvp8-afk/Yu-Gong/')));

  const fixed = { ...info('lesson'), reproduction: '1. 连续提交同一输入两次。2. 检查结果列表只有一条。' };
  const next = await share.resubmit(receipt, fixed, { resolve, publicRead, inbox });
  assert.equal(server.github.files[receipt.item.file].text, next.item.content);
  assert.match(server.github.files[receipt.item.file].text, /检查结果列表只有一条/);
  assert.equal(pr.body, share.prBody(next.item));

  // Only the computer that sent it can repair it.
  const other = new Inbox(path.join(dir(t), 'other.json'), { env: ENV, fetch: server.fetch });
  await assert.rejects(share.resubmit(receipt, info('lesson'), { resolve, publicRead, inbox: other }), /当初投稿的那台电脑/);
});

test('with GitHub signed in the share still goes through the user\'s own account', async (t) => {
  let sent = 0;
  const inbox = { ready: () => true, send: async () => { sent++; return {}; } };
  const gh = { file: process.execPath, path: '' };
  // A gh stand-in that fails at login: the app falls back to the inbox only when the program is missing or signed out.
  await assert.rejects(share.uploadLesson(lesson, { resolve: async () => gh, submission: info('lesson'), inbox, via: 'github' }), /请先登录 GitHub/);
  assert.equal(sent, 0, 'via github never falls back');
});

test('the inbox refuses forged, replayed, oversized, off-format and over-limit submissions', async (t) => {
  let clock = Date.now();
  const server = await inboxServer(t, { now: () => clock });
  const inbox = new Inbox(path.join(dir(t), 'key.json'), { env: ENV, fetch: server.fetch, now: () => clock });
  const file = n => 'lessons/' + String(n).padStart(20, '0') + '.md';
  const body = n => ({ file: file(n), content: '# 标题\n内容 ' + n, title: '[经验] 第 ' + n + ' 条', body: '说明' });

  const post = async (envelope, route = '/submit') => {
    const res = await server.fetch('https://inbox.example.workers.dev' + route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(envelope) });
    return { status: res.status, ...(await res.json()) };
  };
  // forged: a valid key, a signature over other bytes
  const { privateKey } = crypto.generateKeyPairSync('ed25519');
  const x = crypto.createPublicKey(privateKey).export({ format: 'jwk' }).x;
  const payload = JSON.stringify({ action: 'submit', at: clock, ...body(1) });
  assert.equal((await post({ payload, key: x, signature: crypto.sign(null, Buffer.from(payload + ' '), privateKey).toString('base64') })).status, 401);
  // replayed
  const envelope = { payload, key: x, signature: crypto.sign(null, Buffer.from(payload), privateKey).toString('base64') };
  assert.equal((await post(envelope)).status, 200);
  assert.equal((await post(envelope)).status, 409);
  // stale clock
  const old = JSON.stringify({ action: 'submit', at: clock - 11 * 60 * 1000, ...body(2) });
  assert.match((await post({ payload: old, key: x, signature: crypto.sign(null, Buffer.from(old), privateKey).toString('base64') })).error, /时间/);

  await assert.rejects(inbox.send('submit', { ...body(3), file: 'README.md' }), /规定名称/);
  await assert.rejects(inbox.send('submit', { ...body(3), file: '.github/workflows/x.yml' }), /规定名称/);
  await assert.rejects(inbox.send('submit', { ...body(3), title: '随便写的标题' }), /标题/);
  await assert.rejects(inbox.send('submit', { ...body(3), title: '[模块] 混了类别' }), /类别/);
  await assert.rejects(inbox.send('submit', { ...body(3), content: 'x'.repeat(1024 * 1024 + 1) }), /过长/);
  await assert.rejects(inbox.send('submit', body(1)), /已经有人交过/, 'the same content id twice');

  // per key per day: 5 (one already spent by the identical-content try above, which counted before GitHub refused it)
  for (let n = 10; n < 14; n++) await inbox.send('submit', body(n));
  await assert.rejects(inbox.send('submit', body(20)), /这台电脑今天已经投了 5 份/);
  // per network per day: 10 (6 so far); a second computer on the same network
  const second = new Inbox(path.join(dir(t), 'second.json'), { env: ENV, fetch: server.fetch, now: () => clock });
  for (let n = 30; n < 34; n++) await second.send('submit', body(n));
  await assert.rejects(second.send('submit', body(40)), /这个网络今天投稿太多了/);
  // the next day the counters start over
  clock += 86400 * 1000;
  await second.send('submit', body(41));
  assert.ok(server.github.calls.every(c => !c.includes('/contents/.github') && !c.includes('/contents/README')));
});

test('the inbox only takes an expert card whose author is the sender\'s own key', async (t) => {
  const server = await inboxServer(t);
  const inbox = new Inbox(path.join(dir(t), 'key.json'), { env: ENV, fetch: server.fetch });
  const author = inbox.author();
  const role = lib.roleFile({ name: '核对员', summary: '专家公寓 · ' + 'a'.repeat(16) + ' · v1 · @someone · first', steps: ['plan', 'write', 'review'], prompt: '检查。', ai: null });
  const item = r => ({ file: 'roles/' + r.id + '.json', content: lib.canonical({ format: 1, ...r, submission: info('role') }), title: '[角色] 核对员', body: '说明' });
  await assert.rejects(inbox.send('submit', item(role)), /作者和投稿钥匙对不上/);
  const mine = lib.roleFile({ ...role, summary: '专家公寓 · ' + 'a'.repeat(16) + ' · v1 · @' + author + ' · first' });
  assert.equal((await inbox.send('submit', item(mine))).author, author);
  // a plain team role (not an expert card) has no author and goes through
  const plain = lib.roleFile({ name: '审查', summary: '查代码', steps: ['review'], prompt: '看改动。', ai: null });
  await inbox.send('submit', item(plain));
});

test('the GitHub App key is read as GitHub hands it out (PKCS#1) and as PKCS#8', async (t) => {
  const { worker } = await inboxServer(t);
  const { privateKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const pkcs8 = privateKey.export({ type: 'pkcs8', format: 'der' });
  assert.deepEqual(Buffer.from(worker.pkcs8(privateKey.export({ type: 'pkcs1', format: 'pem' }))), pkcs8);
  assert.deepEqual(Buffer.from(worker.pkcs8(privateKey.export({ type: 'pkcs8', format: 'pem' }))), pkcs8);
});

test('phone-like digits are exempt only in validated expert IDs on publish and read', t => {
  const experts = new Experts(path.join(dir(t), 'experts.json'));
  const p = { ...experts.get('reward-design'), knowledge: [], tastes: [], used: 1, blocked: 0 };
  const phone = '13912345678', id = 'ab' + phone + 'cde';
  const metadata = { series: id, version: 2, author: 'anon-' + id, root: 'r-' + id };
  const role = pack(p, metadata);
  const { origin } = unpack(role);
  assert.deepEqual(origin, { ...metadata, role: role.id });
  for (const author of [phone, 'anon-' + phone, 'anon-' + id + 'x']) {
    assert.throws(() => pack(p, { ...metadata, author }), /私人信息/);
    assert.throws(() => unpack({ ...role, summary: role.summary.replace(metadata.author, author) }), /私人信息/);
  }
  assert.throws(() => pack(p, { ...metadata, series: phone }), /作者或版本/);
  assert.throws(() => unpack({ ...role, summary: role.summary + ' ' + phone }), /找不到/);
  for (const text of [phone, id, metadata.author, metadata.root]) {
    assert.throws(() => pack({ ...p, name: text }, metadata), /私人信息/);
    assert.throws(() => pack({ ...p, knowledge: [{ text }] }, metadata), /私人信息/);
    assert.throws(() => unpack({ ...role, name: text }), /私人信息/);
    assert.throws(() => unpack({ ...role, prompt: role.prompt.replace('"knowledge":[]', '"knowledge":["' + text + '"]') }), /私人信息/);
  }
});

test('an anonymous expert is published under its key, and only a PR opened by the inbox counts as its first version', async (t) => {
  const d = dir(t);
  const experts = new Experts(path.join(d, 'experts.json'));
  const inbox = new Inbox(path.join(d, 'key.json'), { env: ENV });
  const records = new Map();
  let opener = 'yugong-inbox[bot]', via = null, account = null;
  const services = {
    account: async () => account, inbox, confirm: async () => true,
    prepareSubmission: async () => ({ submission: info('role') }),
    upload: async (r, s, how) => { via = how; records.set(r.id, r); return 'https://github.com/kissmvp8-afk/Yu-Gong/pull/1'; },
    catalog: () => ({ refresh: async () => ({}), roles: () => [...records.values()], getRole: async id => records.get(id) }),
    publicRead: async endpoint => endpoint.startsWith('search/') ? { items: [{ number: 1, user: { login: opener } }] } : [],
  };
  const library = new ExpertLibrary(experts, services);
  const p = { ...experts.get('reward-design'), knowledge: [], tastes: [], used: 1, blocked: 0 };
  const preview = await library.prepare(p, null, []);
  assert.equal(preview.metadata.author, inbox.author());
  await library.upload({ token: preview.token, knowledge: [], tastes: [] });
  assert.equal(via, 'inbox');
  const first = [...records.keys()][0];
  assert.equal((await library.preview(first)).origin.author, inbox.author());
  // Signing in to GitHub later does not change who the expert's author is.
  account = { login: 'alice' };
  const next = await library.prepare(p, null, []);
  assert.equal(next.metadata.author, inbox.author());
  assert.equal(next.metadata.version, 2);
  // A GitHub user who copied the anonymous author into their own PR is not believed.
  opener = 'mallory';
  const fresh = new ExpertLibrary(experts, services);
  await assert.rejects(fresh.preview(first), /暂未能核实公共库作者/);
  // A first version under a GitHub account never moves to the inbox.
  const d2 = dir(t), other = new Experts(path.join(d2, 'experts.json'));
  other.data.publications = { 'reward-design': { version: 1, root: 'r-' + 'b'.repeat(16) } };
  account = null;
  await assert.rejects(new ExpertLibrary(other, services).prepare(p, null, []), /首版是用 GitHub 账号交的/);
  assert.ok(pack);
});

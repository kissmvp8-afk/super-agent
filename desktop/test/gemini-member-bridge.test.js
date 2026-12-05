'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { GeminiMemberBridge } = require('../src/gemini-member-bridge');

const origin = 'chrome-extension://' + 'a'.repeat(32);
const another = 'chrome-extension://' + 'b'.repeat(32);
const document = { folder: '/private/project', request: 'r1', question: '请比较飞行员疲劳检测的研究证据。' };
const url = 'https://gemini.google.com/app/abcdef01';
const text = '公开研究对不同人群分别进行了测量，现有证据不足以说明所有方法都能直接推广。';
const links = ['https://arxiv.org/abs/2401.00001'];

async function fixture(t, options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-gemini-member-'));
  let bridge = new GeminiMemberBridge({ dir, port: 0, ...options });
  await bridge.start();
  t.after(async () => { await bridge.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  let token;
  const post = (route, body, headers = {}) => new Promise((resolve, reject) => {
    const req = http.request('http://127.0.0.1:' + bridge.status().port + '/v1/' + route, {
      method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin, ...(token && { Authorization: 'Bearer ' + token }), ...headers },
    }, res => {
      let data = '';
      res.setEncoding('utf8');
      res.on('data', part => { data += part; });
      res.on('end', () => resolve({ code: res.statusCode, data: JSON.parse(data) }));
    });
    req.on('error', reject);
    req.end(JSON.stringify(body));
  });
  const pair = async () => {
    const response = await post('pair', { code: bridge.pairing().code });
    assert.equal(response.code, 200);
    token = response.data.token;
    return token;
  };
  async function restart() {
    await bridge.close();
    bridge = new GeminiMemberBridge({ dir, port: 0, ...options });
    await bridge.start();
  }
  return { get bridge() { return bridge; }, dir, post, pair, restart, event: (id, type, data = {}) => post('event', { id, type, ...data }) };
}

test('only the paired Chromium extension on the exact loopback host can claim one research question', async t => {
  const f = await fixture(t);
  const { id } = f.bridge.enqueue({ ...document, mode: 'normal' });
  assert.equal(f.bridge.enqueue({ ...document, mode: 'normal' }).id, id);
  assert.throws(() => f.bridge.enqueue({ ...document, mode: 'deep' }), { status: 409 });
  assert.equal((await f.post('next', {})).code, 401);
  for (const headers of [{ Origin: '' }, { Origin: 'https://gemini.google.com' }, { Host: 'elsewhere.test' }]) {
    assert.equal((await f.post('pair', { code: f.bridge.pairing().code }, headers)).code, 403);
  }
  const token = await f.pair();
  assert.equal(f.bridge.status().paired, true);
  assert.equal((await f.post('next', {}, { Origin: another })).code, 401);
  assert.equal((await f.post('next', { folder: document.folder })).code, 400);
  const both = await Promise.all([f.post('next', {}), f.post('next', {})]);
  assert.deepEqual(both.map(r => r.data.job.phase).sort(), ['queued', 'queued']);
  for (const response of both) assert.deepEqual(Object.keys(response.data.job).sort(), ['id', 'mode', 'phase', 'question']);
  assert.equal(both[0].data.job.mode, 'normal');
  assert.ok(!fs.readFileSync(path.join(f.dir, 'gemini-member-bridge.json'), 'utf8').includes(token));
  f.bridge.disconnect();
  assert.equal((await f.post('next', {})).code, 401);
  await f.pair();
  assert.equal((await f.post('next', {}, { Authorization: 'Bearer ' + token })).code, 401);
  assert.equal((await f.post('next', {})).data.job.phase, 'queued');
  const prepares = await Promise.all([f.event(id, 'prepared'), f.event(id, 'prepared')]);
  assert.deepEqual(prepares.map(r => r.code).sort(), [200, 409]);
  assert.equal((await f.post('next', {})).data.job.phase, 'prepared');
});

test('pairing codes expire, cap guesses and are used once', async t => {
  let now = 1000;
  const f = await fixture(t, { now: () => now });
  const first = f.bridge.pairing();
  for (let n = 0; n < 5; n++) assert.equal((await f.post('pair', { code: 'wrong' })).code, 403);
  assert.deepEqual(f.bridge.pairing(), first);
  assert.equal((await f.post('pair', { code: first.code })).code, 403);
  now = first.expiresAt;
  assert.equal((await f.post('pair', { code: first.code })).code, 403);
  const fresh = f.bridge.pairing().code;
  assert.equal((await f.post('pair', { code: fresh })).code, 200);
  assert.equal((await f.post('pair', { code: fresh })).code, 403);
});

test('pins one private thread, validates order and size, and holds the recovered report until the document accepts it', async t => {
  let waiting = false;
  const received = [];
  const f = await fixture(t, { onReport: async report => { if (!waiting) return false; received.push(report); return true; } });
  await f.pair();
  const { id } = f.bridge.enqueue(document);
  f.bridge.enqueue({ ...document, request: 'r2' });
  assert.equal((await f.post('next', {})).data.job.id, id);
  assert.equal((await f.event(id, ['prepared'])).code, 400);
  assert.equal((await f.event(id, 'started', { url })).code, 409);
  assert.equal((await f.event(id, 'prepared')).code, 200);
  await f.restart();
  assert.deepEqual((await f.post('next', {})).data.job, { id, question: document.question, phase: 'prepared', mode: 'deep' });
  assert.equal((await f.event(id, 'prepared')).code, 409);
  for (const wrong of ['https://gemini.google.com/app', url + '?auth=secret', url + '#fragment', url.replace('google.com', 'google.example')]) {
    assert.equal((await f.event(id, 'started', { url: wrong })).code, 400);
  }
  assert.equal((await f.event(id, 'started', { url })).code, 200);
  assert.deepEqual((await f.post('next', {})).data.job, { id, question: document.question, phase: 'started', mode: 'deep', url });
  assert.equal((await f.event(id, 'report', { text, url: url + 'different' })).code, 400);
  assert.equal((await f.event(id, 'report', { text: 'abc', url })).code, 400);
  assert.equal((await f.event(id, 'report', { text: 'a'.repeat(1100000), url })).code, 413);
  assert.equal((await f.event(id, 'report', { url, text, links: ['https://x.test/?token=secret'] })).code, 400);
  assert.equal((await f.event(id, 'report', { url, text, links })).code, 200);
  assert.equal((await f.event(id, 'report', { url, text, links })).code, 409);
  assert.equal(f.bridge.job(document.folder, 'r1').phase, 'report');
  await f.restart();
  assert.equal(f.bridge.job(document.folder, 'r1').phase, 'report');
  waiting = true;
  await Promise.all([f.bridge.retryReports(), f.bridge.retryReports()]);
  assert.deepEqual(received, [{ ...document, id, url, text, links, mode: 'deep' }]);
  assert.equal(f.bridge.job(document.folder, 'r1').phase, 'done');
  assert.equal(f.bridge.enqueue(document).id, id);
  assert.ok(!fs.readFileSync(path.join(f.dir, 'gemini-member-bridge.json'), 'utf8').includes(text));
  const second = (await f.post('next', {})).data.job.id;
  assert.notEqual(second, id);
  await f.event(second, 'prepared');
  assert.equal((await f.event(second, 'started', { url })).code, 409);
});

test('a blocked run is resubmitted only when no send was authorized, otherwise resumes its thread or requires reconciliation', async t => {
  const f = await fixture(t);
  const job = f.bridge.enqueue(document);
  const id = job.id;
  await f.pair();
  await f.post('next', {});
  await f.event(id, 'blocked', { reason: '还未登录' });
  assert.equal(f.bridge.retry(document.folder, document.request).phase, 'queued');
  await f.post('next', {});
  await f.event(id, 'prepared');
  await f.event(id, 'blocked', { reason: '标签页意外关闭' });
  assert.throws(() => f.bridge.retry(document.folder, document.request), { status: 409 });
  f.bridge.skip(document.folder, document.request);
  assert.deepEqual((await f.post('next', {})).data, { job: null });
  const newJob = f.bridge.enqueue({ ...document, question: '另一个研究问题' });
  assert.notEqual(newJob.id, id);
  await f.post('next', {});
  await f.event(newJob.id, 'prepared');
  await f.event(newJob.id, 'started', { url });
  await f.event(newJob.id, 'blocked', { reason: '需要重新登录' });
  assert.equal(f.bridge.retry(document.folder, document.request).phase, 'started');
  assert.equal((await f.post('next', {})).data.job.url, url);
  f.bridge.skip(document.folder, document.request);
  assert.equal((await f.event(newJob.id, 'report', { url, text })).code, 409);
});

test('job generations and current desktop eligibility survive retries without dispatching a stale job', async t => {
  let permitted = '';
  const f = await fixture(t, { beforeNext: job => job.request === permitted });
  await f.pair();
  const first = f.bridge.enqueue({ ...document, generation: '1' });
  const second = f.bridge.enqueue({ ...document, request: 'r2', generation: '1' });
  assert.equal((await f.post('next', {})).data.job, null);
  permitted = 'r2';
  assert.equal((await f.post('next', {})).data.job.id, second.id);
  permitted = 'r1';
  assert.equal((await f.event(second.id, 'prepared')).code, 409);
  assert.equal((await f.post('next', {})).data.job, null);
  f.bridge.skip(document.folder, 'r2');
  assert.equal((await f.post('next', {})).data.job.id, first.id);
  await f.event(first.id, 'blocked', { reason: '请先登录' });
  assert.equal(f.bridge.enqueue({ ...document, generation: '1' }).id, first.id);
  const fresh = f.bridge.enqueue({ ...document, generation: '2' });
  assert.notEqual(fresh.id, first.id);
  assert.deepEqual(f.bridge.pending().map(j => [j.id, j.generation]), [[fresh.id, '2']]);
  assert.throws(() => f.bridge.enqueue({ ...document, question: '请阅读 https://example.com/report?access_token=private' }), { status: 400 });
  await f.restart();
  assert.equal(f.bridge.job(document.folder, document.request).generation, '2');
});

test('an occupied port can be retried after it becomes free', async t => {
  const f = await fixture(t);
  const connection = new GeminiMemberBridge({ dir: f.dir, port: f.bridge.status().port });
  t.after(() => connection.close());
  await assert.rejects(() => connection.start(), { code: 'EADDRINUSE' });
  await f.bridge.close();
  assert.equal((await connection.start()).listening, true);
});

test('unreadable or damaged task history disables only the member bridge and preserves its original evidence', async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-member-damaged-'));
  const file = path.join(root, 'gemini-member-bridge.json');
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (const contents of ['{"version":1,"jobs":[', '{"version":1,"jobs":[{"phase":"prepared"}],"pairing":null}']) {
    fs.writeFileSync(file, contents);
    const bridge = new GeminiMemberBridge({ dir: root, port: 0 });
    assert.equal(bridge.status().available, false);
    assert.equal(bridge.status().paired, false);
    assert.deepEqual(bridge.pending(), []);
    await assert.rejects(() => bridge.start(), { status: 503 });
    assert.throws(() => bridge.pairing(), { status: 503 });
    assert.throws(() => bridge.enqueue(document), { status: 503 });
    await bridge.close();
    assert.equal(fs.readFileSync(file, 'utf8'), contents);
  }
  fs.rmSync(file);
  fs.mkdirSync(file);
  const unavailable = new GeminiMemberBridge({ dir: root });
  assert.equal(unavailable.status().available, false);
  assert.ok(fs.statSync(file).isDirectory());
});

test('restoring a skipped question preserves the send boundary and its original conversation', async t => {
  const f = await fixture(t);
  await f.pair();
  const { id } = f.bridge.enqueue(document);
  const skip = () => f.bridge.skip(document.folder, document.request);
  const restore = () => f.bridge.restoreSkipped(document.folder, document.request, document.question, 'deep');
  assert.equal(skip().skippedFrom, 'queued');
  assert.equal(restore().id, id);
  await f.post('next', {});
  await f.event(id, 'prepared');
  skip();
  assert.throws(restore, { status: 409 });
  const next = f.bridge.enqueue({ ...document, generation: 'another' });
  await f.post('next', {});
  await f.event(next.id, 'prepared');
  await f.event(next.id, 'started', { url });
  assert.equal(skip().skippedFrom, 'started');
  await f.restart();
  assert.throws(() => f.bridge.restoreSkipped(document.folder, document.request, '不同题目', 'deep'), { status: 409 });
  assert.equal(restore().phase, 'started');
  assert.deepEqual((await f.post('next', {})).data.job, { id: next.id, question: document.question, mode: 'deep', phase: 'started', url });
});

test('the exact account and conversation stay bound when resuming a multi-account Gemini tab', async t => {
  const f = await fixture(t);
  const { id } = f.bridge.enqueue(document);
  await f.pair();
  await f.post('next', {});
  await f.event(id, 'prepared');
  const account = 'https://gemini.google.com/u/1/app/abcd';
  for (const wrong of [account.replace('/1/', '/other/'), account.replace('/1/', '/00/'), account + '/settings', account + '?auth=secret']) {
    assert.equal((await f.event(id, 'started', { url: wrong })).code, 400);
  }
  assert.equal((await f.event(id, 'started', { url: account })).code, 200);
  await f.restart();
  assert.equal((await f.post('next', {})).data.job.url, account);
  assert.equal((await f.event(id, 'report', { url: account.replace('/1/', '/2/'), text, links })).code, 400);
  assert.equal((await f.event(id, 'report', { url: account, text, links })).code, 200);
});

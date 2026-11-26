'use strict';
// The phone link (src/phone.js): pairing, who may call, the fixed list of actions, the slim views and live updates.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { PhoneLink, isLocalAddress, isAddressHost, isTailnetAddress, tailnetAddress, lanAddress, requestView, workView, PAIR_MINUTES } = require('../src/phone');

const LAN = { en0: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }] };

function fakeActions(log = []) {
  const requests = [{ id: 'r1', text: '做一个记账小工具', state: 'accepted', outline: { versions: 1, approved: false }, work: null }];
  const record = name => (...args) => { log.push([name, ...args]); };
  return {
    log,
    requests,
    appState: async () => ({ project: { name: '记账', folder: '/Users/someone/secret/记账' }, working: [] }),
    listRequests: async () => requests,
    submitRequest: async text => {
      const item = { id: 'r' + (requests.length + 1), text, state: 'pending', outline: { versions: 0, approved: false }, work: null };
      requests.push(item);
      log.push(['submit', text]);
      return item;
    },
    outlineState: async () => ({ latest: { version: 2, digest: 'x', outline: { goal: '记账', modules: [{ name: '录入', what: '记一笔', folder: 'entry',
      criteria: [{ text: '能记一笔', check: 'auto' }] }], questions: [] } }, approval: null, running: false }),
    startWords: async () => ({ title: '按第 2 版大纲开工？', detail: 'Claude 写，Codex 检查。', covered: false, requestWords: '只管这一条需求。' }),
    approveOutline: async (...a) => { record('approve')(...a); return { approved: true }; },
    workState: async () => null,
    startWork: async (...a) => { record('start')(...a); return { started: true }; },
    stopWork: async (...a) => { record('stop')(...a); return { stopped: true }; },
    decide: async (...a) => { record('decide')(...a); return null; },
    retry: async (...a) => { record('retry')(...a); return null; },
  };
}

async function setup(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-phone-'));
  let clock = 1_000_000;
  const actions = fakeActions();
  const link = new PhoneLink({ dataDir: dir, actions, interfaces: LAN, now: () => clock, ...options });
  const { port } = await link.start(0, '127.0.0.1');
  const call = (method, pathname, { body, token, host = '127.0.0.1:' + port, type = 'application/json' } = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: {
      Host: host, ...(data ? { 'Content-Type': type, 'Content-Length': data.length } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}),
    } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, text, json });
      });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
  const pair = async () => {
    const code = new URL(link.pairing().url).hash.slice('#pair='.length);
    const res = await call('POST', '/api/pair', { body: { code, name: 'iPhone' } });
    assert.equal(res.status, 200, res.text);
    return res.json.token;
  };
  const cleanup = async () => { await link.stop(); fs.rmSync(dir, { recursive: true, force: true }); };
  return { dir, link, actions, call, pair, port, tick: ms => { clock += ms; }, cleanup };
}

test('who may call: private and link-local addresses only; the Host header must be an address', () => {
  for (const a of ['192.168.0.5', '10.1.2.3', '172.16.0.1', '172.31.255.255', '127.0.0.1', '::1', '::ffff:192.168.1.9', 'fe80::1', 'fd12::1']) {
    assert.equal(isLocalAddress(a), true, a);
  }
  for (const a of ['8.8.8.8', '172.32.0.1', '100.64.0.1', '2001:db8::1', '', null]) assert.equal(isLocalAddress(a), false, String(a));
  assert.equal(isAddressHost('192.168.1.20:5173'), true);
  assert.equal(isAddressHost('[fe80::1]:80'), true);
  for (const h of ['evil.example', 'localhost:80', '192.168.1.20.evil.example', undefined]) assert.equal(isAddressHost(h), false, String(h));
  assert.equal(lanAddress(LAN), '192.168.1.20');
  assert.equal(lanAddress({ lo: [{ family: 'IPv4', internal: true, address: '127.0.0.1' }] }), null);
});

test('Tailscale: its addresses are known, and the QR code carries the Tailscale address when the computer has one', async () => {
  for (const a of ['100.64.0.1', '100.101.102.103', '100.127.255.254', '::ffff:100.100.1.1', 'fd7a:115c:a1e0::1']) assert.equal(isTailnetAddress(a), true, a);
  for (const a of ['100.63.0.1', '100.128.0.1', '192.168.1.2', 'fd7a:115c:a1e1::1', null]) assert.equal(isTailnetAddress(a), false, String(a));
  assert.equal(isLocalAddress('100.101.102.103'), false, 'not the local network: let in only while the computer is on a tailnet');
  const both = { en0: LAN.en0, tailscale0: [{ family: 'IPv4', internal: false, address: '100.101.102.103' }] };
  assert.equal(tailnetAddress(both), '100.101.102.103');
  assert.equal(tailnetAddress(LAN), null);
  const t = await setup({ interfaces: both });
  try {
    const pair = t.link.pairing();
    assert.equal(pair.via, 'tailscale');
    assert.match(pair.url, /^http:\/\/100\.101\.102\.103:\d+\/#pair=/);
  } finally {
    await t.cleanup();
  }
  const lanOnly = await setup();
  try {
    assert.equal(lanOnly.link.pairing().via, 'lan');
  } finally {
    await lanOnly.cleanup();
  }
});

test('the page is served with strict headers; a name in the Host header is refused (DNS rebinding)', async () => {
  const t = await setup();
  try {
    const page = await t.call('GET', '/');
    assert.equal(page.status, 200);
    assert.match(page.text, /<script src="app.js"><\/script>/);
    assert.match(page.headers['content-security-policy'], /script-src 'self'/);
    assert.equal(page.headers['x-content-type-options'], 'nosniff');
    assert.equal((await t.call('GET', '/app.js')).status, 200);
    assert.equal((await t.call('GET', '/../phone.js')).status, 404);
    assert.equal((await t.call('GET', '/', { host: 'evil.example' })).status, 403);
    assert.equal((await t.call('POST', '/api/state', { body: {}, host: 'evil.example' })).status, 403);
  } finally {
    await t.cleanup();
  }
});

test('pairing: the code works once and for five minutes; only a hash of the token is kept; the API needs the token', async () => {
  const t = await setup();
  try {
    assert.equal((await t.call('POST', '/api/state', { body: {} })).status, 401);
    const url = t.link.pairing().url;
    assert.match(url, /^http:\/\/192\.168\.1\.20:\d+\/#pair=[A-Za-z0-9_-]{20,}$/);
    const code = new URL(url).hash.slice(6);
    assert.equal((await t.call('POST', '/api/pair', { body: { code: code + 'x' } })).status, 403);
    const ok = await t.call('POST', '/api/pair', { body: { code, name: 'iPhone' } });
    assert.equal(ok.status, 200);
    assert.equal((await t.call('POST', '/api/pair', { body: { code } })).status, 403, 'one use');
    const saved = fs.readFileSync(path.join(t.dir, 'phones.json'), 'utf8');
    assert.ok(!saved.includes(ok.json.token), 'the token itself is never written down');
    assert.equal((await t.call('POST', '/api/state', { body: {}, token: ok.json.token })).status, 200);
    assert.equal((await t.call('POST', '/api/state', { body: {}, token: 'A'.repeat(43) })).status, 401);

    const late = new URL(t.link.pairing().url).hash.slice(6);
    t.tick(PAIR_MINUTES * 60000 + 1);
    assert.equal((await t.call('POST', '/api/pair', { body: { code: late } })).status, 403, 'expired');

    assert.deepEqual(t.link.devices().map(d => d.name), ['iPhone']);
    assert.equal(t.link.forget(t.link.devices()[0].id), true);
    assert.equal((await t.call('POST', '/api/state', { body: {}, token: ok.json.token })).status, 401, 'forgotten');
  } finally {
    await t.cleanup();
  }
});

test('a paired phone survives a restart of the app', async () => {
  const t = await setup();
  try {
    const token = await t.pair();
    await t.link.stop();
    const again = new PhoneLink({ dataDir: t.dir, actions: t.actions, interfaces: LAN });
    const { port } = await again.start(0, '127.0.0.1');
    const res = await new Promise(resolve => {
      const req = http.request({ host: '127.0.0.1', port, method: 'POST', path: '/api/state',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token } }, r => { r.resume(); r.on('end', () => resolve(r.statusCode)); });
      req.end('{}');
    });
    assert.equal(res, 200);
    await again.stop();
  } finally {
    await t.cleanup();
  }
});

test('the phone sees a slim view: the project name, never its folder', async () => {
  const t = await setup();
  try {
    const token = await t.pair();
    const state = await t.call('POST', '/api/state', { body: {}, token });
    assert.deepEqual({ ...state.json, projectId: undefined }, { project: '记账', projectId: undefined, working: [], allowStart: true });
    assert.match(state.json.projectId, /^[0-9a-f]{16}$/);
    assert.ok(!state.text.includes('/Users/'));
    const list = await t.call('POST', '/api/requests', { body: {}, token });
    assert.deepEqual(list.json, [{ id: 'r1', text: '做一个记账小工具', stage: 'outline', words: '大纲等你确认', done: 0, total: 0 }]);
    const outline = await t.call('POST', '/api/outline', { body: { request: 'r1' }, token });
    assert.equal(outline.json.version, 2);
    assert.deepEqual(outline.json.modules, [{ index: 0, name: '录入', what: '记一笔', criteria: ['能记一笔'],
      who: { write: null, review: null }, parts: [], reuse: [] }]);
    assert.ok(!outline.text.includes('entry'), 'no folders');
  } finally {
    await t.cleanup();
  }
});

test('a request sent again after the computer was away is kept once', async () => {
  const t = await setup();
  try {
    const token = await t.pair();
    const body = { text: '  加一个导出按钮  ', draft: 'd-abc12345' };
    const one = await t.call('POST', '/api/submit', { body, token });
    const two = await t.call('POST', '/api/submit', { body, token });
    assert.equal(one.status, 200);
    assert.deepEqual(one.json, two.json);
    assert.deepEqual(t.actions.log.filter(l => l[0] === 'submit'), [['submit', '加一个导出按钮']]);
    assert.equal((await t.call('POST', '/api/submit', { body: { text: '  ' }, token })).json.error, '请先写下你想做什么');
    assert.equal((await t.call('POST', '/api/submit', { body: { text: 'x'.repeat(4001) }, token })).status, 400);
    assert.equal((await t.call('POST', '/api/submit', { body: 'x'.repeat(17000), token })).status, 413);
    assert.equal((await t.call('POST', '/api/submit', { body: '{}', token, type: 'text/plain' })).status, 415);
  } finally {
    await t.cleanup();
  }
});

test('actions: only the fixed list, arguments checked; a "not right" needs a reason; the start can be turned off', async () => {
  const t = await setup();
  try {
    const token = await t.pair();
    const ok = async (name, body) => { const r = await t.call('POST', '/api/' + name, { body, token }); assert.equal(r.status, 200, name + ' ' + r.text); return r.json; };
    const words = await ok('start-words', { request: 'r1' });
    assert.equal(words.title, '按第 2 版大纲开工？');
    assert.deepEqual(words.scopes.map(s => s.kind), ['project', 'request', 'hours'], 'the same three scopes as the computer');
    assert.equal(words.requestWords, '只管这一条需求。');
    assert.deepEqual(await ok('approve', { request: 'r1', version: 2, scope: 'request' }), { approved: true });
    assert.deepEqual(await ok('start', { request: 'r1' }), { started: true });
    assert.deepEqual(await ok('stop', { request: 'r1' }), { stopping: true });
    await ok('decide', { request: 'r1', module: 0, criterion: 1, passed: true });
    await ok('decide', { request: 'r1', module: 0, criterion: 1, passed: false, reason: '按钮没反应' });
    await ok('retry', { request: 'r1', module: 0, note: '' });
    assert.deepEqual(t.actions.log, [
      ['approve', 'r1', { version: 2, scope: 'request' }], ['start', 'r1', { scope: null }], ['stop', 'r1'],
      ['decide', 'r1', 0, 1, true, null], ['decide', 'r1', 0, 1, false, '按钮没反应'], ['retry', 'r1', 0, ''],
    ]);
    const refused = async (name, body, status) => assert.equal((await t.call('POST', '/api/' + name, { body, token })).status, status, name);
    await refused('decide', { request: 'r1', module: 0, criterion: 1, passed: false }, 400);
    await refused('decide', { request: 'r1', module: -1, criterion: 1, passed: true }, 400);
    await refused('approve', { request: 'r1' }, 400);
    await refused('approve', { request: 'r1', version: 2, scope: 'forever' }, 400);
    await refused('stop', { request: 5 }, 400);
    await refused('apply', { request: 'r1' }, 404);   // putting the result into the project folder: only on the computer
    await refused('terminal', {}, 404);
    assert.equal((await t.call('GET', '/api/state', { token })).status, 405);
  } finally {
    await t.cleanup();
  }
  const off = await setup({ allowStart: false });
  try {
    const token = await off.pair();
    assert.equal((await off.call('POST', '/api/approve', { body: { request: 'r1', version: 2 }, token })).status, 403);
    assert.equal((await off.call('POST', '/api/start', { body: { request: 'r1' }, token })).status, 403);
    assert.deepEqual(off.actions.log, []);
  } finally {
    await off.cleanup();
  }
});

test('an error from the app reaches the phone in its own words; anything else stays generic', async () => {
  const t = await setup();
  try {
    const token = await t.pair();
    t.actions.stopWork = async () => { throw new Error('另一条需求正在做，请等它停下'); };
    t.actions.retry = async () => { throw new Error('ENOENT /Users/someone/secret'); };
    assert.equal((await t.call('POST', '/api/stop', { body: { request: 'r1' }, token })).json.error, '另一条需求正在做，请等它停下');
    const r = await t.call('POST', '/api/retry', { body: { request: 'r1', module: 0 }, token });
    assert.equal(r.json.error, '电脑上出了点问题，请稍后再试');
  } finally {
    await t.cleanup();
  }
});

test('live updates: a paired phone gets an event when something changes', async () => {
  const t = await setup();
  try {
    const token = await t.pair();
    const got = await new Promise((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: t.port, path: '/api/events', headers: { Authorization: 'Bearer ' + token } }, res => {
        assert.equal(res.headers['content-type'], 'text/event-stream; charset=utf-8');
        let text = '';
        res.on('data', c => {
          text += c;
          if (text.includes(': hello')) t.link.notify('work', 'r1');
          const line = text.split('\n').find(l => l.startsWith('data: '));
          if (line) { req.destroy(); resolve(JSON.parse(line.slice(6))); }
        });
      });
      req.on('error', e => { if (e.code !== 'ECONNRESET') reject(e); });
      req.end();
    });
    assert.equal(got.kind, 'work');
    assert.equal(got.request, 'r1');
  } finally {
    await t.cleanup();
  }
});

test('the QR code is drawn here, as an SVG of the pairing address', () => {
  const svg = require('../src/phone').qrSvg('http://192.168.1.20:47613/#pair=abc');
  assert.match(svg, /^<svg[^>]*viewBox/);
  assert.ok(!svg.includes('<script'));
});

test('a taken port: the link moves to a free one', async () => {
  const a = await setup();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-phone-'));
  const b = new PhoneLink({ dataDir: dir, actions: fakeActions(), interfaces: LAN });
  try {
    const { port } = await b.start(a.port, '127.0.0.1');
    assert.notEqual(port, a.port);
    assert.ok(b.running());
  } finally {
    await b.stop();
    await a.cleanup();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('views: request stages in plain words, module colours as on the computer', () => {
  assert.equal(requestView({ id: 'a', text: 't', outline: { versions: 0, approved: false }, work: null }).words, '还在规划');
  assert.equal(requestView({ id: 'a', text: 't', outline: { versions: 1, approved: true }, work: null }).stage, 'approved');
  assert.equal(requestView({ id: 'a', text: 't', work: { done: 1, total: 3, finished: false, applied: false } }).words, '做了 1 / 3 个模块');
  assert.equal(requestView({ id: 'a', text: 't', work: { done: 3, total: 3, finished: true, applied: true } }).stage, 'applied');
  const w = workView({ goal: 'g', grant: { active: true, expires_at: 9 }, modules: [
    { index: 0, name: 'a', what: '', state: 'done', plain: '已完成', criteria: [], problems: [], folder: 'secret', commit: 'abc' },
    { index: 1, name: 'b', what: '', state: 'accepting', plain: '等你验收', criteria: [{ index: 1, text: 'c', result: null }], problems: [] },
    { index: 2, name: 'c', what: '', state: 'failed', plain: '需要你看一下', reason: '跑不起来', criteria: [], problems: [{ text: 'p' }] },
  ] });
  assert.deepEqual(w.modules.map(m => m.tone), ['done', 'wait', 'need']);
  assert.deepEqual(w.modules[2].problems, ['p']);
  assert.ok(!JSON.stringify(w).includes('secret') && !JSON.stringify(w).includes('abc'));
});

test('projects: the phone sees every project by name and a short id (never a path), and looks into any of them', async () => {
  const other = [{ id: 'q1', text: '做个番茄钟', outline: { versions: 1, approved: false }, work: null },
    { id: 'q2', text: '加深色模式', outline: { versions: 1, approved: true }, work: { done: 2, total: 2, finished: true, applied: true } }];
  const asked = [];
  const t = await setup();
  try {
    const a = t.actions;
    a.listProjects = async () => [
      { folder: '/Users/someone/secret/记账', name: '记账', current: true, items: a.requests },
      { folder: '/Users/someone/secret/番茄钟', name: '番茄钟', current: false, items: other },
    ];
    a.listRequests = async folder => { asked.push(folder); return folder === '/Users/someone/secret/番茄钟' ? other : a.requests; };
    const submit = a.submitRequest;
    a.submitRequest = async (text, folder) => { asked.push(['submit', folder]); return submit(text); };
    const token = await t.pair();
    const list = await t.call('POST', '/api/projects', { token, body: {} });
    assert.equal(list.status, 200, list.text);
    assert.doesNotMatch(list.text, /secret|Users/);
    assert.deepEqual(list.json.map(p => [p.name, p.current, p.total, p.done, p.waiting]), [['记账', true, 1, 0, 1], ['番茄钟', false, 2, 1, 1]]);
    const state = await t.call('POST', '/api/state', { token, body: {} });
    assert.equal(state.json.projectId, list.json[0].id);
    const tomato = list.json[1].id;
    assert.match(tomato, /^[0-9a-f]{16}$/);
    const there = await t.call('POST', '/api/requests', { token, body: { project: tomato } });
    assert.deepEqual(there.json.map(r => r.id), ['q2', 'q1']);
    await t.call('POST', '/api/submit', { token, body: { project: tomato, text: '加个提示音' } });
    assert.deepEqual(asked, ['/Users/someone/secret/番茄钟', ['submit', '/Users/someone/secret/番茄钟']]);
    assert.equal((await t.call('POST', '/api/requests', { token, body: { project: 'ffffffffffffffff' } })).status, 404);
    assert.equal((await t.call('POST', '/api/requests', { token, body: { project: '../etc' } })).status, 400);
  } finally { await t.cleanup(); }
});

test('the phone input box is the computer one: a question gets the coordinator answer and nothing is written down', async () => {
  const t = await setup();
  try {
    const asked = [];
    t.actions.sendCoordinator = async (text, folder) => {
      asked.push(text);
      return /进度/.test(text) ? { created: null, reply: '当前项目总览：后台正在推进 1 条。' }
        : { created: { id: 'r-new', text, state: 'pending', plain: '已记下' }, reply: '' };
    };
    const token = await t.pair();
    const answer = await t.call('POST', '/api/submit', { body: { text: '现在进度怎么样', draft: 'd-q1234567' }, token });
    assert.deepEqual(answer.json, { reply: '当前项目总览：后台正在推进 1 条。' });
    const again = await t.call('POST', '/api/submit', { body: { text: '现在进度怎么样', draft: 'd-q1234567' }, token });
    assert.deepEqual(again.json, answer.json);
    const made = await t.call('POST', '/api/submit', { body: { text: '加一个导出按钮' }, token });
    assert.equal(made.json.id, 'r-new');
    assert.deepEqual(asked, ['现在进度怎么样', '加一个导出按钮']);
    assert.equal(t.actions.log.filter(l => l[0] === 'submit').length, 0);
  } finally {
    await t.cleanup();
  }
});

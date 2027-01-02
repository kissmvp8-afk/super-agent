'use strict';
// The phone link (src/phone.js): pairing, who may call, the fixed list of actions, the slim views and live updates.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');

const { slugOf } = require('../src/live-rooms');
const { PhoneLink, isLocalAddress, isAddressHost, isTailnetAddress, tailnetAddress, lanAddress, requestView, workView, needOf, projectId, assistantRoute, PAIR_MINUTES } = require('../src/phone');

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
    answer: async (...a) => { record('answer')(...a); return null; },
  };
}

async function setup(options = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-phone-'));
  let clock = 1_000_000;
  const actions = fakeActions();
  const link = new PhoneLink({ dataDir: dir, actions, interfaces: LAN, now: () => clock, ...options });
  const { port } = await link.start(0, '127.0.0.1');
  const call = (method, pathname, { body, token, host = '127.0.0.1:' + port, type = 'application/json', encoding } = {}) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(typeof body === 'string' ? body : JSON.stringify(body));
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers: {
      Host: host, ...(encoding ? { 'Accept-Encoding': encoding } : {}), ...(data ? { 'Content-Type': type, 'Content-Length': data.length } : {}), ...(token ? { Authorization: 'Bearer ' + token } : {}),
    } }, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => {
        const bytes = Buffer.concat(chunks);
        const text = bytes.toString('utf8');
        let json = null;
        try { json = JSON.parse(text); } catch { /* not json */ }
        resolve({ status: res.statusCode, headers: res.headers, bytes, text, json });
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

test('room-page checks project/cursor/page limits and strips private metadata without start permission', async () => {
  const folder = '/tmp/room-phone-project', project = projectId(folder);
  const t = await setup();
  try {
    const { RoomLog } = require('../src/room-log');
    const log = new RoomLog(t.dir);
    log.append(folder, { id: 'fc-one', at: 1, from: 'floor:f-one', to: 'floor:f-one', role: 'floor', kind: 'message', text: '统一记录', privatePath: '/private/example' });
    t.actions.folderFor = async id => id === project ? folder : null;
    t.actions.roomPage = async (at, options) => log.page(at, options);
    const token = await t.pair();
    const api = body => t.call('POST', '/api/room-page', { token, body });
    const result = await api({ project, limit: 20 });
    assert.equal(result.status, 200);
    assert.equal(result.json.entries[0].id, 'fc-one');
    assert.equal(result.json.entries[0].seq, log.find(folder, 'fc-one').seq);
    assert.equal(result.json.entries[0].privatePath, undefined);
    for (const body of [{ project, before: '../bad' }, { project, limit: 201 }, { project, limit: '20' }, { project, filter: { to: 'f-one' } }]) assert.equal((await api(body)).status, 400);
    assert.equal((await api({ project: projectId('missing') })).status, 404);
    assert.notEqual((await api({ project, before: 'fc-foreign' })).status, 200);
    assert.equal(log.page(folder).entries.length, 1);
  } finally { await t.cleanup(); }
});

test('an opened work: its own short-lived address, only its own files, no origin, and nothing after the phone is removed', async () => {
  const t = await setup();
  try {
    const at = path.join(t.dir, 'project');
    fs.mkdirSync(at);
    fs.writeFileSync(path.join(at, 'index.html'), '<!doctype html><html><head><title>账</title></head><body><script src="a.js"></script></body></html>');
    fs.writeFileSync(path.join(at, 'a.js'), 'let a = 1;');
    fs.writeFileSync(path.join(at, '.env'), 'KEY=secret');
    const site = require('../src/works-site').folderSite(at, 'index.html'), id = 'a'.repeat(16), said = [];
    Object.assign(t.actions, { works: async () => [{ id, title: '账', runs: 'page', versions: [1] }], workShot: async () => null,
      workSite: async () => ({ state: 'ready', site }), workSay: async (...a) => { said.push(a); return { created: null, reply: '好' }; } });
    const token = await t.pair(), api = (name, body = {}) => t.call('POST', '/api/' + name, { token, body });
    assert.deepEqual((await api('works')).json, [{ id, title: '账' }]);
    for (const bad of ['../../etc', '', 7]) assert.equal((await api('work-open', { id: bad })).status, 400);
    assert.equal((await t.call('POST', '/api/work-open', { body: { id } })).status, 401);
    const { path: page } = (await api('work-open', { id })).json, base = page.slice(0, page.lastIndexOf('/') + 1);
    assert.ok(!page.includes(token));
    const got = await t.call('GET', page);
    assert.equal(got.status, 200);
    assert.match(got.headers['content-security-policy'], /^sandbox (?!.*allow-same-origin)/);
    assert.ok(got.text.includes('saWork') && !got.text.includes(token));
    assert.equal((await t.call('GET', base + 'a.js')).text, 'let a = 1;');
    for (const out of ['.env', '../phone.json', '%2e%2e/phone.json']) assert.equal((await t.call('GET', base + out)).status, 404, out);
    assert.equal((await t.call('POST', page, { body: {} })).status, 404);
    assert.equal((await t.call('GET', page.replace(/[^/]{32}/, 'x'.repeat(32)))).status, 404);
    assert.equal((await api('work-say', { id, text: ' ' })).status, 400);
    assert.deepEqual((await api('work-say', { id, text: '改大一点' })).json, { created: false, reply: '好' });
    assert.deepEqual(said, [[id, '改大一点']]);
    t.link.forget(t.link.phones[0].id);
    assert.equal((await t.call('GET', page)).status, 404, 'a removed phone keeps nothing open');
    t.link.phones = []; await t.pair();
    t.link.tickets.set('y'.repeat(32), { site, phone: t.link.phones[0].id, until: 0 });
    assert.equal((await t.call('GET', '/w/' + 'y'.repeat(32) + '/index.html')).status, 404, 'an old address is over');
  } finally { await t.cleanup(); }
});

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

test('every home-screen icon the page names is served as what it says it is; the iPhone one is a PNG', async () => {
  const t = await setup();
  try {
    const page = (await t.call('GET', '/')).text;
    const touch = page.match(/<link rel="apple-touch-icon" href="([^"]+)">/)[1];
    const { icons } = JSON.parse((await t.call('GET', '/manifest.webmanifest')).text);
    const named = [{ src: touch, sizes: '180x180', type: 'image/png' }, ...icons];
    for (const { src, sizes, type } of named) {
      const got = await t.call('GET', '/' + src);
      assert.equal(got.status, 200, src);
      assert.equal(got.headers['content-type'], type, src);
      if (type === 'image/png') assert.equal(got.bytes.readUInt32BE(16) + 'x' + got.bytes.readUInt32BE(20), sizes, src);
    }
  } finally {
    await t.cleanup();
  }
});

test('only bundled public assets negotiate br/gzip and concurrent phones receive the original bytes', async (t) => {
  const phone = await setup();
  t.after(phone.cleanup);
  const zlib = require('node:zlib');
  const root = await phone.call('GET', '/');
  assert.match(root.text, /<link rel="stylesheet" href="mobile-kit\.css">/);
  assert.match(root.text, /<script src="mobile-kit\.js"><\/script>/);
  assert.match(root.text, /<script src="app\.js"><\/script>/);
  for (const assetPath of ['/', '/mobile-kit.css', '/mobile-kit.js', '/app.js', '/step-flow.css', '/icon.svg', '/apple-touch-icon.png']) {
    const plain = await phone.call('GET', assetPath);
    assert.equal(plain.status, 200);
    const brCopies = await Promise.all(['br, GZIP;q=0.8', '*'].map(encoding => phone.call('GET', assetPath, { encoding })));
    for (const copy of brCopies) {
      assert.equal(copy.headers['content-encoding'], 'br');
      assert.equal(copy.headers.vary, 'Accept-Encoding');
      assert.equal(copy.headers['content-length'], String(copy.bytes.length));
      assert.deepEqual(zlib.brotliDecompressSync(copy.bytes), plain.bytes);
      for (const key of ['content-security-policy', 'cross-origin-resource-policy', 'cache-control', 'content-type'])
        assert.equal(copy.headers[key], plain.headers[key]);
    }
    const gzCopies = await Promise.all(['gzip', 'br;q=0.5, gzip;q=0.9', '*;q=1, br;q=0'].map(encoding => phone.call('GET', assetPath, { encoding })));
    for (const copy of gzCopies) {
      assert.equal(copy.headers['content-encoding'], 'gzip');
      assert.equal(copy.headers.vary, 'Accept-Encoding');
      assert.equal(copy.headers['content-length'], String(copy.bytes.length));
      assert.deepEqual(zlib.gunzipSync(copy.bytes), plain.bytes);
    }
  }
  for (const encoding of ['*;q=1, br;q=0, gzip;q=0', 'gzip;q=0.1, identity;q=0.9', 'br;q=0, gzip;q=0.5, *;q=0.8', 'deflate']) {
    const reply = await phone.call('GET', '/', { encoding });
    assert.equal(reply.status, 200);
    assert.equal(reply.headers['content-encoding'], undefined);
  }
  assert.equal((await phone.call('GET', '/', { encoding: '*;q=0' })).status, 406);
  assert.equal((await phone.call('GET', '/', { encoding: 'identity;q=0' })).status, 406);
  const token = await phone.pair();
  const privateReply = await phone.call('POST', '/api/state', { body: {}, token, encoding: 'br, gzip' });
  assert.equal(privateReply.status, 200);
  assert.equal(privateReply.headers['content-encoding'], undefined);
  assert.equal(privateReply.headers['cache-control'], 'no-store');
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

test('pairing by the short code (2026-12-23): typed in where the camera cannot scan; same five minutes, one use for both codes', async () => {
  const { normalShort } = require('../src/phone');
  assert.equal(normalShort(' abcd-2345 '), 'ABCD2345', 'case, spaces and the dash do not matter');
  assert.equal(normalShort('ABCD 2345'), 'ABCD2345');
  assert.equal(normalShort('ABCD-0O1I'), null, 'letters that are easily mixed up are never in a code');
  assert.equal(normalShort('A'.repeat(22)), null, 'the long QR code is not a short code');
  const t = await setup();
  try {
    const first = t.link.pairing();
    assert.match(first.short, /^[A-HJKMNP-Z2-9]{4}-[A-HJKMNP-Z2-9]{4}$/);
    const saved = () => fs.existsSync(path.join(t.dir, 'phones.json')) ? fs.readFileSync(path.join(t.dir, 'phones.json'), 'utf8') : '';
    const wrong = await t.call('POST', '/api/pair', { body: { code: first.short === 'AAAA-AAAA' ? 'BBBB-BBBB' : 'AAAA-AAAA' } });
    assert.equal(wrong.status, 403);
    assert.match(wrong.json.error, /配对码不对/);
    const ok = await t.call('POST', '/api/pair', { body: { code: first.short.toLowerCase().replace('-', ' '), name: 'iPhone' } });
    assert.equal(ok.status, 200);
    assert.equal((await t.call('POST', '/api/state', { body: {}, token: ok.json.token })).status, 200);
    assert.ok(!saved().includes(first.short.replace('-', '')), 'the short code is never written down');
    const qr = new URL(first.url).hash.slice(6);
    assert.equal((await t.call('POST', '/api/pair', { body: { code: qr } })).status, 403, 'the QR code of the same pairing is used up too');
    assert.equal((await t.call('POST', '/api/pair', { body: { code: first.short } })).status, 403, 'one use');

    const second = t.link.pairing();
    assert.equal((await t.call('POST', '/api/pair', { body: { code: first.short } })).status, 403, 'a new code ends the old one');
    assert.equal((await t.call('POST', '/api/pair', { body: { code: new URL(second.url).hash.slice(6), name: 'iPad' } })).status, 200);
    assert.equal((await t.call('POST', '/api/pair', { body: { code: second.short } })).status, 403, 'scanning used the short code up');

    const late = t.link.pairing();
    t.tick(PAIR_MINUTES * 60000 + 1);
    assert.equal((await t.call('POST', '/api/pair', { body: { code: late.short } })).status, 403, 'expired');

    // forty bits, and twenty wrong tries lock pairing until the computer shows a new code: guessing does not get in
    const locked = t.link.pairing();
    const guess = locked.short.startsWith('A') ? 'BBBB-BBBB' : 'AAAA-AAAA';
    for (let i = 0; i < 20; i++) assert.equal((await t.call('POST', '/api/pair', { body: { code: guess } })).status, 403);
    assert.equal((await t.call('POST', '/api/pair', { body: { code: locked.short } })).status, 429, 'even the right code waits for a new one');
    const fresh = t.link.pairing();
    assert.equal((await t.call('POST', '/api/pair', { body: { code: fresh.short, name: 'iPhone 2' } })).status, 200);
    assert.deepEqual(t.link.devices().map(d => d.name), ['iPhone', 'iPad', 'iPhone 2']);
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
    assert.deepEqual({ ...state.json, projectId: undefined, addresses: undefined }, { project: '记账', projectId: undefined, addresses: undefined, working: [], ideas: 0, allowStart: true, handsOff: 'watch', canHandsOff: false });
    assert.deepEqual(state.json.addresses, ['http://192.168.1.20:' + t.port]);   // where else this computer answers: addresses, never folders
    assert.match(state.json.projectId, /^[0-9a-f]{16}$/);
    assert.ok(!state.text.includes('/Users/'));
    const list = await t.call('POST', '/api/requests', { body: {}, token });
    assert.deepEqual(list.json, [{ id: 'r1', text: '做一个记账小工具', stage: 'outline', words: '大纲等你确认', done: 0, total: 0,
      need: { kind: 'outline', words: '大纲写好了，等你确认开工' }, at: 0 }]);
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
    await ok('answer', { request: 'r1', card: 3, choice: 0 });
    await ok('answer', { request: 'r1', card: 3, choice: 1, reason: '数字太小' });
    assert.deepEqual(t.actions.log, [
      ['approve', 'r1', { version: 2, scope: 'request' }], ['start', 'r1', { scope: null }], ['stop', 'r1'],
      ['decide', 'r1', 0, 1, true, null], ['decide', 'r1', 0, 1, false, '按钮没反应'], ['retry', 'r1', 0, ''],
      ['answer', 'r1', 3, 0, null], ['answer', 'r1', 3, 1, '数字太小'],
    ]);
    const refused = async (name, body, status) => assert.equal((await t.call('POST', '/api/' + name, { body, token })).status, status, name);
    await refused('decide', { request: 'r1', module: 0, criterion: 1, passed: false }, 400);
    await refused('decide', { request: 'r1', module: -1, criterion: 1, passed: true }, 400);
    await refused('answer', { request: 'r1', card: 3, choice: 1 }, 400);   // the other option needs a sentence of why
    await refused('answer', { request: 'r1', card: '3', choice: 0 }, 400);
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

test('待你处理: the same four things the computer lists', () => {
  const item = (o) => ({ id: 'r', text: 't', outline: { versions: 1, approved: false }, work: null, attention: { accepting: 0, failed: 0 }, ...o });
  assert.equal(needOf(item({})).kind, 'outline');
  assert.equal(needOf(item({}), true), null, 'still being planned: not yet');
  const work = { done: 1, total: 3, finished: false, applied: false };
  assert.equal(needOf(item({ work })), null);
  assert.equal(needOf(item({ work, attention: { accepting: 2, failed: 0 } })).words, '2 个模块等你验收');
  assert.equal(needOf(item({ work, attention: { accepting: 1, failed: 1 } })).kind, 'failed');
  assert.equal(needOf(item({ work: { ...work, finished: true } })).kind, 'finished');
  assert.equal(needOf(item({ work: { ...work, finished: true, applied: true } })), null);
  assert.equal(requestView(item({})).need.kind, 'outline');
});

test('a paired phone picks stored suggestions in the selected project, with no project-wide request scans', async () => {
  const t = await setup();
  const folder = '/tmp/番茄钟';
  const project = projectId(folder);
  const scans = [], calls = [];
  const card = { id: 'c-pick', role: 'coordinator', text: '选接下来要做的事', suggestions: [
    { text: '提示音', launched: true, requestId: 'q-old' }, { text: '休息计时' }] };
  t.actions.listProjects = async options => { scans.push(options); return [{ folder }]; };
  t.actions.listMessages = async at => { assert.equal(at, folder); return [card]; };
  try {
    const token = await t.pair();
    const post = (name, body) => t.call('POST', '/api/' + name, { token, body });
    const pick = { project, message: card.id, indices: [1] };
    assert.equal((await post('launch-suggestions', pick)).status, 404);
    assert.equal((await post('messages', { project })).json[0].createdIndices, undefined);
    t.actions.launchSuggestions = async (...args) => { calls.push(args); return 1; };
    const [message] = (await post('messages', { project })).json;
    assert.deepEqual(message.choices, ['提示音', '休息计时']);
    assert.deepEqual(message.createdIndices, [0]);
    for (const indices of [[], [null], ['1'], [-1], [5]]) {
      assert.equal((await post('launch-suggestions', { ...pick, indices })).status, 400);
    }
    assert.equal((await post('launch-suggestions', { ...pick, project: null })).status, 400);
    assert.equal((await post('launch-suggestions', { ...pick, project: projectId('/other') })).status, 404);
    assert.equal((await post('launch-suggestions', { ...pick, message: '' })).status, 400);
    assert.deepEqual((await post('launch-suggestions', { ...pick, indices: [1, 1] })).json, { created: 1 });
    assert.deepEqual(calls, [[folder, card.id, [1]]]);
    assert.ok(scans.every(options => options.withItems === false));
  } finally { await t.cleanup(); }
});

test('the conversation: the coordinator answers in order with the requests; the switch of 托管 is the computer one', async () => {
  const t = await setup();
  const level = [];
  Object.assign(t.actions, {
    listMessages: async () => [
      { id: 'c-1', role: 'user', text: '现在做到哪了', at: 2_000_000 },
      { id: 'c-2', role: 'coordinator', text: '第一条需求的大纲等你确认。', at: 2_000_001, kind: 'answer' },
      { id: 'c-3', role: 'report', text: '模块做完了', at: 2_000_002 },
    ],
    setHandsOff: async l => { level.push(l); },
  });
  try {
    const token = await t.pair();
    const first = await t.call('POST', '/api/requests', { token, body: {} });
    assert.equal(first.json[0].at, 0, 'there before anything was kept: older than the conversation');
    t.tick(5000);
    await t.call('POST', '/api/submit', { token, body: { text: '再加个导出' } });
    const list = await t.call('POST', '/api/requests', { token, body: {} });
    assert.equal(list.json[0].text, '再加个导出');
    assert.equal(list.json[0].at, 1_005_000);
    const messages = await t.call('POST', '/api/messages', { token, body: {} });
    assert.deepEqual(messages.json.map(m => m.role), ['user', 'coordinator'], 'progress reports stay on the computer');
    assert.equal(messages.json[1].text, '第一条需求的大纲等你确认。');
    const state = await t.call('POST', '/api/state', { token, body: {} });
    assert.equal(state.json.canHandsOff, true);
    assert.equal((await t.call('POST', '/api/hands-off', { token, body: { level: 'easy' } })).json.handsOff, 'easy');
    assert.equal((await t.call('POST', '/api/hands-off', { token, body: { level: 'all' } })).status, 400);
    assert.deepEqual(level, ['easy']);
  } finally {
    await t.cleanup();
  }
});

test('notifications: a phone turns them on; only what newly waits is told, once, with a link to it', async () => {
  const sent = [];
  let answer = 'sent';
  const push = { publicKey: 'BPUBLIC', notify: async (sub, message) => { sent.push({ sub, message }); return answer; } };
  const t = await setup({ push });
  const folder = '/Users/someone/secret/记账';
  Object.assign(t.actions, { listProjects: async () => [{ folder, name: '记账', current: true, items: t.actions.requests }] });
  const sub = { endpoint: 'https://web.push.apple.com/QGx', keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'), auth: Buffer.alloc(16, 2).toString('base64url') } };
  try {
    const token = await t.pair();
    assert.deepEqual((await t.call('POST', '/api/push-key', { token, body: {} })).json, { key: 'BPUBLIC', on: false });
    assert.equal((await t.call('POST', '/api/push-subscribe', { token, body: { subscription: { ...sub, endpoint: 'https://evil.example/x' } } })).status, 400);
    const on = await t.call('POST', '/api/push-subscribe', { token, body: { subscription: sub } });
    assert.deepEqual(on.json, { on: true, sent: true });
    assert.equal(sent[0].message.title, '通知开好了');
    assert.equal((await t.call('POST', '/api/push-key', { token, body: {} })).json.on, true);
    await t.link.checkNow();   // learns that r1's outline already waits: nothing told again
    assert.equal(sent.length, 1);
    t.actions.requests[0].outline.versions = 2;   // same thing, still waiting: told once
    await t.link.checkNow();
    assert.equal(sent.length, 1);
    t.actions.requests.push({ id: 'r2', text: '做一个番茄钟', outline: { versions: 1, approved: true }, work: { done: 2, total: 3, finished: false },
      attention: { accepting: 1, failed: 0 } });
    const told = await t.link.checkNow();
    assert.equal(told.length, 1);
    assert.deepEqual(sent[1].message, { title: '做好了，等你验收', body: '记账 · 做一个番茄钟', url: '/#open=' + projectId(folder) + ':r2', tag: projectId(folder) + 'r2' });
    assert.ok(!JSON.stringify(sent).includes('/Users/'), 'never a path');
    // kept across a restart: nothing told twice
    const again = new PhoneLink({ dataDir: t.dir, actions: t.actions, interfaces: LAN, push });
    assert.equal((await again.checkNow()).length, 0);
    // 免打扰 in that project: nothing
    t.actions.muted = () => true;
    t.actions.requests[1].attention = { accepting: 0, failed: 1 };
    assert.equal((await t.link.checkNow()).length, 0);
    t.actions.muted = () => false;
    t.actions.requests[1].attention = { accepting: 0, failed: 2 };
    answer = 'gone';   // the phone turned them off: forgotten
    await t.link.checkNow();
    assert.equal((await t.call('POST', '/api/push-key', { token, body: {} })).json.on, false);
    assert.ok(!fs.readFileSync(path.join(t.dir, 'phones.json'), 'utf8').includes('push.apple.com'));
  } finally {
    await t.cleanup();
  }
});

test('the approved browser actions are readable in the phone outline without changing its criteria list', async () => {
  const t = await setup();
  const criterion = { text: '保存后可见', check: 'auto', trial: [{ op: 'click', target: '保存' }, { op: 'see', text: '已保存' }] };
  t.actions.outlineState = async () => ({ latest: { version: 1, outline: { modules: [{ criteria: [criterion] }] } } });
  try {
    const token = await t.pair();
    const outline = await t.call('POST', '/api/outline', { token, body: { request: 'r1' } });
    assert.deepEqual(outline.json.modules[0].criteria, ['保存后可见']);
    assert.deepEqual(outline.json.modules[0].trials, [{ criterion: '保存后可见', steps: ['点「保存」', '看到「已保存」'] }]);
  } finally { await t.cleanup(); }
});

test('the trial run pictures: which modules have them, then one picture at a time', async () => {
  const t = await setup();
  Object.assign(t.actions, {
    workState: async () => ({ goal: 'g', modules: [{ index: 0, name: '录入', state: 'accepting' }, { index: 1, name: '图表', state: 'waiting' }] }),
    shots: async () => ({ 0: { captured: true, mobileFile: 'm0-mobile.png', desktopFile: 'm0-desktop.png', errors: ['x'], at: 5 }, '0-cand': { captured: true, mobileFile: 'x' } }),
    shot: async (request, module, which) => (module === 0 ? 'data:image/png;base64,AAAA' + which : 'file:///etc/passwd'),
  });
  try {
    const token = await t.pair();
    const work = await t.call('POST', '/api/work', { token, body: { request: 'r1' } });
    assert.deepEqual(work.json.modules[0].shot, { mobile: true, desktop: true, blank: false, errors: 1, at: 5 });
    assert.equal(work.json.modules[1].shot, null);
    assert.equal((await t.call('POST', '/api/shot', { token, body: { request: 'r1', module: 0, which: 'mobile' } })).json.src, 'data:image/png;base64,AAAAmobile');
    assert.equal((await t.call('POST', '/api/shot', { token, body: { request: 'r1', module: 1, which: 'mobile' } })).json.src, null);
    assert.equal((await t.call('POST', '/api/shot', { token, body: { request: 'r1', module: 0, which: 'raw' } })).status, 400);
  } finally {
    await t.cleanup();
  }
});

test('point feedback exposes only visible anchors and checks the delivered version and phone start permission', async () => {
  const t = await setup({ allowStart: false });
  const anchor = { label: '保存', tag: 'button', rect: [0, 0, 1, 0.5] };
  const m = { index: 0, state: 'accepting', commit: 'abc12345', steps: [{ step_no: 4 }] };
  const calls = [];
  Object.assign(t.actions, {
    workState: async () => ({ modules: [m], finished: m.state === 'done' }),
    shots: async () => ({ 0: { commit: 'abc123', at: 5, points: { mobile: [{ ...anchor, selector: '#private', source: 'src/ui.html' }] } } }),
    pointFeedback: async (...args) => calls.push(args),
  });
  try {
    const token = await t.pair();
    const api = (action, fields) => t.call('POST', '/api/' + action, { token, body: { request: 'r1', module: 0, at: 5, ...fields } });
    const feedback = { step: 4, points: [{ view: 'mobile', index: 0, note: '按钮大一点', criterion: 0 }] };
    assert.deepEqual((await api('shot-points', { which: 'mobile' })).json, { step: 4, anchors: [anchor] });
    assert.equal((await api('shot-points', { which: 'mobile', at: 3 })).status, 409);
    assert.equal((await api('point-feedback', feedback)).status, 200);
    assert.equal(calls[0].at(-1), false);
    m.state = 'done';
    assert.equal((await api('point-feedback', { ...feedback, allowFinished: true })).status, 403);
    assert.equal(calls.length, 1);
    t.link.allowStart = true;
    assert.equal((await api('point-feedback', feedback)).status, 200);
    assert.equal(calls[1].at(-1), true);
  } finally { await t.cleanup(); }
});

test('a project on GitHub: the phone sees its pull request (never a folder), and 合并 goes through its own confirm', async () => {
  const t = await setup();
  const merged = [], approval = { number: 3, targetDigest: 'b'.repeat(64) };
  Object.assign(t.actions, {
    workState: async () => ({ goal: 'g', finished: true, applied: true, modules: [{ index: 0, name: '首页', state: 'done' }],
      github: { link: { owner: 'mvp', repo: 'shop', branch: 'main', url: 'https://github.com/mvp/shop', folder: '/Users/x/shop' }, delivering: false,
        pr: { folder: '/Users/x/shop', state: 'open', ...approval, head: 'a'.repeat(40), url: 'https://github.com/mvp/shop/pull/3', files: [{ status: 'M', path: 'index.html' }], left: [] } } }),
    mergePr: async (request, bound) => { assert.deepEqual(bound, approval); merged.push(request); return { merged: true, synced: true, words: null }; },
    githubView: async () => ({ installed: true, login: 'mvp', repoDefault: true }),
  });
  try {
    const token = await t.pair();
    const work = await t.call('POST', '/api/work', { token, body: { request: 'r1' } });
    assert.deepEqual(work.json.github, { repo: 'mvp/shop', branch: 'main', url: 'https://github.com/mvp/shop', delivering: false,
      pr: { state: 'open', ...approval, head: 'a'.repeat(40), url: 'https://github.com/mvp/shop/pull/3', files: [{ status: 'M', path: 'index.html' }], count: 1, error: null, synced: true } });
    assert.ok(!work.text.includes('/Users/'), 'never a folder');
    assert.deepEqual((await t.call('POST', '/api/state', { token, body: {} })).json.github, { login: 'mvp', repoDefault: true });
    assert.equal((await t.call('POST', '/api/merge', { token, body: { request: 'r1' } })).status, 400);
    assert.deepEqual((await t.call('POST', '/api/merge', { token, body: { request: 'r1', ...approval } })).json, { merged: true, synced: true, words: null });
    assert.deepEqual(merged, ['r1']);
    const { requestView } = require('../src/phone');
    const view = requestView({ id: 'r1', text: 't', work: { applied: true, finished: true, done: 1, total: 1 }, pr: { state: 'open', number: 3 } });
    assert.deepEqual([view.stage, view.need && view.need.kind], ['merge', 'merge']);
  } finally {
    await t.cleanup();
  }
});

test('the project assistant: a project named goes to its coordinator; a question about all is answered here; anything else asks where', async () => {
  const v = (id, need, stage = 'outline') => ({ id, text: '需求' + id, stage, words: '', need: need ? { kind: 'outline', words: need } : null });
  const list = [{ id: 'a', name: '记账', views: [v('r1', '大纲写好了，等你确认开工'), v('r2', null, 'finished')], working: 0 },
    { id: 'b', name: '记账小工具', views: [], working: 1 }];
  assert.equal(assistantRoute('记账小工具做到哪了？', list).project.id, 'b', 'the longest name that fits');
  const sum = assistantRoute('有什么要我看的？', list);
  assert.equal(sum.kind, 'summary');
  assert.match(sum.reply, /2 个项目，2 条需求里做完了 1 条。现在有 1 条正在做。有 1 件事等你看一眼/);
  assert.deepEqual(sum.links.map(l => [l.project, l.request]), [['a', 'r1'], ['b', null]]);
  const where = assistantRoute('做一个记录喝水的小程序', list);
  assert.equal(where.kind, 'ask');
  assert.deepEqual(where.choices.map(c => c.name), ['记账', '记账小工具']);

  const t = await setup();
  const folder = '/Users/someone/secret/记账';
  const sent = [];
  Object.assign(t.actions, {
    listProjects: async () => [{ folder, name: '记账', current: true, items: t.actions.requests }],
    sendCoordinator: async (text, at) => { sent.push([text, at]); return { created: null, reply: '大纲等你确认。' }; },
  });
  try {
    const token = await t.pair();
    const named = await t.call('POST', '/api/assistant', { token, body: { text: '记账怎么样了' } });
    assert.deepEqual(named.json, { reply: '大纲等你确认。', from: '记账', forwarded: { project: projectId(folder), name: '记账' }, links: [{ project: projectId(folder), request: null, name: '记账', words: '打开这个项目', text: '' }], choices: [] });
    assert.deepEqual(sent, [['记账怎么样了', folder]]);
    const all = await t.call('POST', '/api/assistant', { token, body: { text: '现在进度如何？' } });
    assert.equal(all.json.links[0].request, 'r1');
    assert.ok(!all.text.includes('/Users/'), 'never a path');
    const picked = await t.call('POST', '/api/assistant', { token, body: { text: '加个导出', project: projectId(folder) } });
    assert.equal(picked.json.from, '记账');
    assert.equal((await t.call('POST', '/api/assistant', { token, body: { text: 'x', project: 'ffffffffffffffff' } })).status, 404);
    assert.equal((await t.call('POST', '/api/assistant', { token, body: { text: ' ' } })).status, 400);
  } finally {
    await t.cleanup();
  }
});

test('the idea assistant: a passing thought is talked into a seed, an idea for a project points there, and a seed becomes a project', async () => {
  const t = await setup();
  const folder = '/Users/someone/secret/记账';
  const asked = [];
  let answer = { reply: '老人用智能手机吗？', seed: null, project: null };
  const founded = [];
  const foundWith = [];
  Object.assign(t.actions, {
    listProjects: async () => [{ folder, name: '记账', current: true, items: t.actions.requests }],
    ideaTurn: async input => { asked.push(input); return { ...answer, by: 'Gemini' }; },
    foundProject: async (seed, opts) => { founded.push(seed); foundWith.push(opts); return { folder: '/Users/someone/Documents/Super Agent 项目/' + seed.name, name: seed.name, request: 'r9' }; },
  });
  try {
    const token = await t.pair();
    const first = await t.call('POST', '/api/assistant', { token, body: { text: '想做个吃药提醒' } });
    assert.deepEqual(first.json, { reply: '老人用智能手机吗？', idea: true, by: 'Gemini', seed: null, links: [], choices: [] });
    assert.deepEqual(asked[0].projects, ['记账']);
    // an answer that ends in a question mark still belongs to the idea, not to a status question
    answer = { reply: '我理成了一个雏形。', seed: { name: '吃药打卡', who: '老人', core: '到点没拍照就提醒子女', skip: '识别药名', size: '小项目' }, project: null };
    const history = [{ role: 'me', text: '想做个吃药提醒' }, { role: 'ai', text: '老人用智能手机吗？', idea: true }];
    const second = await t.call('POST', '/api/assistant', { token, body: { text: '用，会微信吗？', history } });
    assert.equal(second.json.seed.name, '吃药打卡');
    assert.equal(asked[1].history.length, 2);
    answer = { reply: '这是给「记账」加的吧？', seed: null, project: '记账' };
    const third = await t.call('POST', '/api/assistant', { token, body: { text: '加一个深色模式' } });
    assert.deepEqual(third.json.choices.map(c => c.name), ['记账']);
    assert.ok(!third.text.includes('/Users/'), 'never a path');
    const made = await t.call('POST', '/api/assistant-found', { token, body: { seed: second.json.seed } });
    assert.deepEqual(made.json, { project: projectId('/Users/someone/Documents/Super Agent 项目/吃药打卡'), name: '吃药打卡', request: 'r9',
      github: null, githubError: null });
    // 「在 GitHub 上建个私有仓库放代码」 ticked: the name goes along; a name that is not plain letters is refused
    await t.call('POST', '/api/assistant-found', { token, body: { seed: second.json.seed, repo: 'pill-check' } });
    assert.deepEqual(foundWith.at(-1), { repo: 'pill-check' });
    assert.deepEqual(foundWith[0], { repo: null });
    assert.equal((await t.call('POST', '/api/assistant-found', { token, body: { seed: second.json.seed, repo: '吃药' } })).status, 400);
    assert.equal(founded[0].core, '到点没拍照就提醒子女');
    assert.equal((await t.call('POST', '/api/assistant-found', { token, body: { seed: { name: '', core: 'x' } } })).status, 400);
    // without an AI (or an answer that cannot be read) the old way stays: which project is it for?
    t.actions.ideaTurn = async () => null;
    const where = await t.call('POST', '/api/assistant', { token, body: { text: '做一个记录喝水的小程序' } });
    assert.deepEqual(where.json.choices.map(c => c.name), ['记账']);
  } finally {
    await t.cleanup();
  }
});

test('project cards reach the phone without private state; creating a project is distinct from starting its first request', async () => {
  const t = await setup({ allowStart: false });
  const folder = '/Users/someone/secret/记账', project = projectId(folder), calls = [];
  const card = { id: 'project-idea-1', version: 2, title: '喝水记录', kind: 'project', prepared: true,
    ready: true, status: 'open', scope: project, missing: [], action: '确认项目卡，交给规划', seed: { core: '记录每天喝水量' },
    attachmentKey: 'private-reference', vault: '/private/notes', originals: ['private original'] };
  Object.assign(t.actions, {
    folderFor: id => id === project ? folder : null,
    listMessages: async () => [{ id: 'm1', role: 'coordinator', kind: 'project-card', text: '项目卡整理好了。', projectCard: card }],
    ideas: async (action, scope, ref) => {
      calls.push({ action, scope, ref });
      return action === 'confirm' ? { project, name: '喝水记录', request: scope ? 'new-request' : null } : card;
    },
  });
  try {
    const token = await t.pair(), api = (action, body) => t.call('POST', '/api/' + action, { token, body });
    const shown = await api('messages', { project });
    assert.equal(shown.json[0].projectCard.id, card.id);
    assert.equal(shown.json[0].projectCard.seed.core, card.seed.core);
    assert.doesNotMatch(shown.text, /private-reference|private\/notes|private original/);
    const ref = { id: card.id, version: card.version };
    assert.equal((await api('ideas', { action: 'confirm', ref: { id: 'idea-1', version: 1 } })).json.request, null);
    assert.equal((await api('ideas', { action: 'prepare', project, ref })).status, 200);
    const blocked = await api('ideas', { action: 'confirm', project, ref });
    assert.equal(blocked.status, 403);
    assert.equal(calls.length, 2, 'a phone without start permission cannot create the planning request');
    assert.equal((await api('ideas', { action: 'prepare', project: 'another-project', ref })).status, 404);
    t.link.allowStart = true;
    const made = await api('ideas', { action: 'confirm', project, ref });
    assert.equal(made.json.request, 'new-request');
    assert.deepEqual(calls.at(-1), { action: 'confirm', scope: project, ref });
  } finally { await t.cleanup(); }
});

test('an idea is read from the AI only between its marks, and a seed needs a name and its heart', () => {
  const coordinator = require('../src/coordinator');
  assert.equal(coordinator.parseIdeaOutput('no marks'), null);
  const out = coordinator.parseIdeaOutput('blah <<<IDEA_JSON {"reply":"好","seed":{"name":"吃药/打卡","who":"老人","core":"提醒"},"project":null} IDEA_JSON>>>');
  assert.deepEqual(out, { reply: '好', seed: { name: '吃药打卡', who: '老人', core: '提醒', skip: '', size: '' }, project: null });
  assert.equal(coordinator.cleanSeed({ name: '名字' }), null);
  assert.equal(coordinator.seedRequest({ name: '吃药打卡', core: '提醒子女', who: '老人' }), '吃药打卡：提醒子女。\n给谁用：老人。');
  assert.match(coordinator.ideaPrompt({ text: '想法', projects: ['记账'] }), /「记账」[\s\S]*<<<IDEA_JSON/);
});


test('a neighborhood link keeps its project for previews and decisions; a mismatched request cannot stop or merge work', async () => {
  const t = await setup(), a = '/known/one', b = '/known/two', id = projectId(b);
  t.actions.listProjects = async () => [{ folder: a }, { folder: b }];
  t.actions.ownsRequest = async (folder, request) => folder === b && request === 'two';
  t.actions.outlineState = async (request, folder) => { assert.deepEqual([request,folder], ['two',b]); return {}; };
  t.actions.mergePr = async (request, approval, folder) => { t.actions.log.push(['merge',request,folder]); return { merged: true }; };
  try {
    const token = await t.pair();
    const call = (name, body) => t.call('POST', '/api/' + name, { token, body: { project: id, request: 'two', ...body } });
    assert.equal((await call('outline')).status, 200);
    assert.equal((await call('stop', { project: projectId(a) })).status, 404);
    const approved = { number: 1, targetDigest: 'b'.repeat(64) };
    assert.equal((await call('merge', { request: 'one', ...approved })).status, 404);
    assert.equal((await call('merge', approved)).json.merged, true);
    assert.deepEqual(t.actions.log, [['merge','two',b]]);
  } finally { await t.cleanup(); }
});

test('a phone sees the same pending research and outline decisions as the district and answers each in its own project', async () => {
  const { buildingBrief, districtBrief, experimentCard } = require('../src/neighborhood');
  const { districtView } = require('../src/attention');
  const folder = '/known/lab', project = projectId(folder);
  const review = { planner: 'claude', critic: 'antigravity', standIn: false, items: [
    { id: 'protocol', point: '协议要改吗', stance: 'disagree', reason: '应该补测', reply: 'reject', replyReason: '先保持可比性', key: true, choice: null },
    { id: 'caption', point: '图题', stance: 'disagree', reason: '短一些', reply: 'reject', replyReason: '保留术语', key: false, choice: null },
  ] };
  const pivot = { id: 'after-3', status: 'asked', rule: 'plateau', words: '三轮刹车距离没有变短', review: null,
    verdict: { kind: 'survey', floor: 'survey', reason: '要查打滑原因', question: '初速如何影响打滑' } };
  const cycles = [{ n: 1, rounds: [1, 2, 3], best: { round: 2, metrics: { braking: 0.55 }, gap: { braking: 0.05 } }, reason: '', pivot: null }];
  const experiment = { request: 'training', rounds: [], cycles, pivot, privateLog: 'not for the phone' };
  const items = [{ id: 'design', text: '写评估脚本', outline: { versions: 1, approved: false, review } }, { id: 'training', text: '测刹车' }];
  const floors = ['build', 'research'].map((template, i) => ({ id: template, name: template, level: i+1, template, requests: [items[i].id] }));
  const brief = () => buildingBrief({ floors, views: items.map(item => requestView(item)), running: () => false, research: () => experiment });
  const buildings = () => [{ name: '实验室', folder, items, brief: brief() }];
  const t = await setup();
  Object.assign(t.actions, {
    appState: () => ({ project: { folder }, working: [] }), listProjects: buildings,
    ownsRequest: (at, id) => at === folder && items.some(item => item.id === id),
    outlineState: () => ({ latest: { outline: { review } } }),
    researchRoom: () => experimentCard(experiment),
    researchPivot: (answer, at) => {
      assert.deepEqual([answer, at], [{ request: 'training', pivot: pivot.id, approve: false }, folder]);
      if (pivot.status !== 'asked') throw Error('已经选过了');
      pivot.status = 'declined';
    },
    reviewChoice: (answer, at) => {
      assert.deepEqual([answer, at], [{ request: 'design', item: 'protocol', side: 'critic' }, folder]);
      if (review.items[0].choice) throw Error('已经选过了');
      review.items[0].choice = answer.side;
    },
  });
  try {
    const token = await t.pair();
    const call = (name, body = {}) => t.call('POST', '/api/' + name, { body, token });
    const board = async () => (await call('projects', { district: true })).json.district.items;
    const snapshot = await board();
    assert.deepEqual(snapshot, districtView(buildings(), {}).items);
    assert.deepEqual(snapshot.map(i => [i.kind, i.mobile, i.project, i.request]), [
      ['review-split', true, project, 'design'], ['pivot', true, project, 'training'],
    ]);
    assert.deepEqual(districtBrief(brief()).floors.map(f => f.rooms[0].need.kind), ['review-split', 'pivot']);
    const [split, flag] = snapshot;
    assert.deepEqual([split.item, split.planner, split.critic, split.plannerBy, split.criticBy], ['protocol', '先保持可比性', '应该补测', 'Claude', 'Gemini']);
    assert.match(flag.text, /三轮刹车距离没有变短，规划建议回调研层，要查打滑原因/);
    assert.deepEqual((await call('outline', { project, request: 'design' })).json.review, review);
    const card = (await call('research', { project, request: 'training' })).json;
    assert.deepEqual([card.cycles, card.pivot], [cycles, pivot]);
    assert.doesNotMatch(JSON.stringify(card), /privateLog|not for the phone/);
    const pick = { request: 'design', item: split.item, side: 'critic' };
    const decline = { project, request: 'training', pivot: flag.pivot, approve: false };
    assert.equal((await call('review-choice', { ...pick, side: 'other' })).status, 400);
    assert.equal((await call('research-pivot', { ...decline, approve: 'false' })).status, 400);
    assert.equal((await call('research-pivot', { ...decline, project: projectId('/different') })).status, 404);
    assert.equal((await call('research-pivot', { ...decline, request: 'missing' })).status, 404);
    t.link.allowStart = false;
    assert.equal((await call('research-pivot', decline)).status, 403);
    assert.deepEqual((await call('review-choice', pick)).json, { ok: true });
    t.link.allowStart = true;
    assert.deepEqual((await call('research-pivot', decline)).json, { ok: true });
    for (const [name, body] of [['review-choice', pick], ['research-pivot', decline]]) {
      const result = await call(name, body);
      assert.deepEqual([result.status, result.json.error], [409, '已经选过了']);
    }
    assert.deepEqual((await board()).map(i => i.kind), ['outline']);
  } finally { await t.cleanup(); }
});

test('district name is a shared local setting, counts only open inbox cards, and publishes once per write', async t => {
  const p = await setup();
  t.after(p.cleanup);
  const { Settings } = require('../src/settings');
  const { IdeaInbox } = require('../src/idea-inbox');
  const settingsFile = path.join(p.dir, 'settings.json'), settings = new Settings(settingsFile);
  const ideas = new IdeaInbox(path.join(p.dir, 'ideas.json'), {});
  ideas.cards = Object.fromEntries(['open', 'planting', 'archived', 'grown'].map(status => [status, { scope: null, status }]));
  ideas.cards.corner = { scope: 'another-project', status: 'open' };
  const events = [];
  p.link.notify = kind => events.push(kind);
  Object.assign(p.actions, {
    districtName: () => settings.districtName, setDistrictName: name => settings.setDistrictName(name),
    districtInputs: () => ({ districtName: settings.districtName }), listProjects: async () => [], ideaCount: () => ideas.openCount(),
  });
  const token = await p.pair();
  const call = (name, body = {}) => p.call('POST', '/api/' + name, { body, token });
  assert.equal((await call('district-name')).json.name, '我的小区');
  assert.equal((await call('state')).json.ideas, 2);
  const long = '🌿'.repeat(20);
  assert.equal((await call('district-name', { name: '  ' + long + '尾巴  ' })).json.name, long);
  assert.equal(new Settings(settingsFile).districtName, long);
  assert.equal((await call('projects', { district: true })).json.district.name, long);
  for (const bad of [null, 3, '字'.repeat(61)]) {
    const response = await call('district-name', { name: bad });
    assert.equal(response.status, 400);
    assert.match(response.text, /请求格式不对/);
  }
  assert.equal((await call('district-name', { name: '  ' })).json.name, '我的小区');
  assert.deepEqual(events, ['district', 'district']);
});

test('route question on a phone carries the original message id and forwards only a valid choice to that project', async () => {
  const t = await setup();
  try {
    const token = await t.pair(), msg = 'c-original', folder = '/projects/tita';
    const project = projectId(folder);
    const api = (action, body) => t.call('POST', '/api/' + action, {token, body});
    t.actions.folderFor = id => id === project ? folder : null;
    const ask = { message:msg, request:'r1', title:'刹车距离' };
    t.actions.listMessages = () => [{id:'c-question', role:'coordinator', text:'补进刹车距离吗？', kind:'route-ask',
      routeAsk:{...ask, hidden:folder}, routeAnswered:'skipped'}];
    const listed = await api('messages', {project});
    assert.deepEqual(listed.json[0].routeAsk, ask);
    assert.equal(listed.json[0].routeAnswered, 'skipped');
    const calls = [];
    t.actions.routeChoice = (at, message, choice) => {
      calls.push([at, message, choice]);
      return {ok:true, request:choice === 'new' ? 'r2' : 'r1'};
    };
    for (const choice of ['add', 'new']) {
      const res = await api('route-choice', {project, message:msg, choice});
      assert.equal(res.status, 200);
      assert.deepEqual(res.json, {ok:true, request: choice === 'new' ? 'r2' : 'r1'});
    }
    assert.equal((await api('route-choice', {project, message:msg, choice:'skip'})).status, 400);
    assert.deepEqual(calls, [[folder, msg, 'add'], [folder, msg, 'new']]);
  } finally { await t.cleanup(); }
});

test('the report page of a survey or writing floor: the phone looks without paths; acting needs the start permission and only four actions pass', async () => {
  const t = await setup({ allowStart: false });
  const calls = [];
  const doc = { folder: '/Users/someone/secret/记账', request: 'r1', template: 'writing', goal: '写论文', status: 'idle', step: 'draft', error: '复核超时',
    handoff: '', author: 'claude', reviewer: 'codex', feedback: '可以', relays: [{ at: 5, step: '写作', from: 'deepseek', to: 'claude', reason: '额度用完' }],
    userNotes: [{ at: 1, note: '见 [[materials/私密/论文.pdf]]', files: ['materials/私密/论文.pdf'] }],
    paper: { title: 'T', evidence: { facts: { F1: '0.93' } }, sections: [{ title: '引言', body: '成功率 {{F1}} [[S1]]', author: 'claude', reviewer: 'codex', existing: { path: '/Users/someone/secret/draft.tex' } },
      { title: '方法', body: '', proof: { decision: 'REVIEW', results: [] } }] },
    waitingTickets: [{ id: 't1', to: 'f2', toName: '研究层', text: '补实验', needsUser: true, needsDetail: true }] };
  t.actions.officeAction = async (name, body, folder) => { calls.push([name, body, folder]); return doc; };
  try {
    const token = await t.pair();
    const api = fields => t.call('POST', '/api/floor-document', { token, body: { request: 'r1', ...fields } });
    const view = await api({});
    assert.equal(view.status, 200, view.text);
    assert.doesNotMatch(view.text, /Users|secret|私密\/|draft\.tex/);
    assert.equal(view.json.paper.sections[0].body, '成功率 0.93 [S1]');
    assert.equal(view.json.paper.sections[1].proof, true);
    assert.deepEqual(view.json.notes, [{ note: '见 「论文.pdf」', files: 1 }]);
    assert.equal(view.json.relay.to, 'claude');
    assert.deepEqual(view.json.tickets[0], { id: 't1', to: 'f2', toName: '研究层', text: '补实验', decision: '', needsUser: true, needsDetail: true });
    assert.deepEqual(calls[0].slice(0, 2), ['floor-document', { request: 'r1', action: 'view', input: null }]);
    assert.equal((await api({ action: 'start' })).status, 403);
    t.link.allowStart = true;
    for (const bad of [{ action: 'configure' }, { action: 'pdf' }, { action: 'member-open' }, { action: 'member-import' }, { action: 'member-skip' },
      { action: 'supply' }, { action: 'supply', note: 'x'.repeat(1300) },
      { action: 'revise-section', note: '短一点' }, { action: 'revise-section', note: '短一点', index: -1 }, { request: '../x' }])
      assert.equal((await api(bad)).status, 400, JSON.stringify(bad));
    assert.equal((await api({ action: 'supply', note: '补上出处', files: ['/etc/passwd'] })).status, 200);
    assert.deepEqual(calls.at(-1)[1], { request: 'r1', action: 'supply', input: { note: '补上出处' } });
    assert.equal((await api({ action: 'revise-section', note: '精简', index: 0 })).status, 200);
    assert.deepEqual(calls.at(-1)[1], { request: 'r1', action: 'revise-section', input: { index: 0, note: '精简' } });
    doc.template = 'survey';
    doc.status = 'waiting';
    doc.deep = { by: 'gemini-member', status: 'waiting', memberState: 'running', file: '/private/report.md', url: 'https://private.example/secret' };
    const waiting = await api({ action: 'view' });
    assert.deepEqual(waiting.json.deep, { by: 'gemini-member', status: 'waiting', memberState: 'running' });
    assert.doesNotMatch(waiting.text, /private\.example|private\/report/);
  } finally { await t.cleanup(); }
});

test('重做综合 from the phone names a floor and needs the start permission', async () => {
  const t = await setup({ allowStart: false });
  const calls = [];
  t.actions.officeAction = async (name, body) => { calls.push([name, body]); return { ok: true }; };
  try {
    const token = await t.pair();
    const api = body => t.call('POST', '/api/redo-synthesis', { token, body });
    assert.equal((await api({ floor: 'f1' })).status, 403);
    t.link.allowStart = true;
    assert.equal((await api({ floor: '../x' })).status, 400);
    const ok = await api({ floor: 'f1' });
    assert.equal(ok.status, 200, ok.text);
    assert.deepEqual(calls, [['redo-synthesis', { floor: 'f1' }]]);
  } finally { await t.cleanup(); }
});

test('one QR code, every address: the computer lists its addresses, and a paired phone moves to another with a one-time code', async () => {
  const t = await setup();
  try {
    const token = await t.pair();
    t.link.setPublic('https://super-agent.tail1234.ts.net');
    const state = await t.call('POST', '/api/state', { token, body: {} });
    assert.equal(state.json.addresses[0], 'https://super-agent.tail1234.ts.net');
    assert.deepEqual(state.json.addresses.slice(1), ['http://192.168.1.20:' + t.port]);
    const page = await t.call('GET', '/');
    assert.match(page.headers['content-security-policy'], /img-src 'self' data: https:\/\/super-agent\.tail1234\.ts\.net/);
    assert.equal((await t.call('POST', '/api/handoff', { body: {} })).status, 401);
    const { code } = (await t.call('POST', '/api/handoff', { token, body: {} })).json;
    const moved = await t.call('POST', '/api/resume', { body: { code } });
    assert.equal(moved.status, 200, moved.text);
    assert.notEqual(moved.json.token, token);
    assert.equal((await t.call('POST', '/api/state', { token: moved.json.token, body: {} })).status, 200);
    assert.equal((await t.call('POST', '/api/state', { token, body: {} })).status, 200, 'the old address keeps working');
    assert.equal((await t.call('POST', '/api/resume', { body: { code } })).status, 403, 'one use');
    assert.equal(t.link.devices().length, 1, 'still one phone');
    const late = (await t.call('POST', '/api/handoff', { token, body: {} })).json.code;
    t.tick(121000);
    assert.equal((await t.call('POST', '/api/resume', { body: { code: late } })).status, 403, 'two minutes');
    t.link.forget(t.link.devices()[0].id);
    assert.equal((await t.call('POST', '/api/state', { token: moved.json.token, body: {} })).status, 401, '断开 forgets every address');
  } finally { await t.cleanup(); }
});

test('the Android app\'s notifications: it turns them on, then fetches what was told since, without paths', async () => {
  const t = await setup();
  const folder = '/Users/someone/secret/记账';
  Object.assign(t.actions, { listProjects: async () => [{ folder, name: '记账', current: true, items: t.actions.requests }] });
  try {
    const token = await t.pair();
    const api = (name, body) => t.call('POST', '/api/' + name, { token, body });
    assert.equal((await api('inbox', { after: 0 })).status, 403, 'not turned on yet');
    assert.equal((await api('inbox-on', { on: 'yes' })).status, 400);
    assert.deepEqual((await api('inbox-on', { on: true })).json, { on: true, seq: 0 });
    await t.link.checkNow();   // learns what already waits
    assert.deepEqual((await api('inbox', { after: 0 })).json, { seq: 0, messages: [] });
    t.actions.requests.push({ id: 'r2', text: '做一个番茄钟', outline: { versions: 1, approved: true }, work: { done: 2, total: 3, finished: false },
      attention: { accepting: 1, failed: 0 } });
    await t.link.checkNow();
    const got = (await api('inbox', { after: 0 })).json;
    assert.equal(got.seq, 1);
    assert.equal(got.messages[0].title, '做好了，等你验收');
    assert.equal(got.messages[0].url, '/#open=' + projectId(folder) + ':r2');
    assert.deepEqual(got.messages[0].live, [slugOf(folder, 'r2')], 'the Live Update it is about, so Android 16 tells once');
    assert.ok(!JSON.stringify(got).includes('/Users/'));
    assert.deepEqual((await api('inbox', { after: 1 })).json.messages, []);
    // kept across a restart
    const again = new PhoneLink({ dataDir: t.dir, actions: t.actions, interfaces: LAN });
    assert.equal(again.inbox.at(-1).seq, 1);
    assert.deepEqual((await api('inbox-on', { on: false })).json, { on: false, seq: 1 });
    assert.equal((await api('inbox', { after: 0 })).status, 403);
  } finally { await t.cleanup(); }
});

test('安卓灵动岛: the Android app reads each task in progress as one Live Update, without paths', async () => {
  const t = await setup();
  const folder = '/Users/someone/secret/记账';
  const phase = { step: 2, total: 4, labels: ['规划', '开发', '验收', '完成'], label: '在写代码' };
  const brief = { floors: [{ rooms: [
    { id: 'r1', text: '做一个番茄钟', phase, running: true, live: { kind: 'cells', done: 3, total: 8 } },
    { id: 'r2', text: '记账导出', phase, need: { words: '有模块等你验收' } },
    { id: 'r3', text: '停着的', phase },
    { id: 'r4', text: '做完的', phase: { ...phase, step: 4, label: '已交付' } },
  ] }] };
  Object.assign(t.actions, { listProjects: async opts => (assert.equal(opts?.allRooms, true), [{ folder, name: '记账', current: true, brief }]) });
  try {
    assert.equal((await t.call('POST', '/api/live', { body: {} })).status, 401, 'a paired phone only');
    const token = await t.pair();
    const got = (await t.call('POST', '/api/live', { token, body: {} })).json;
    assert.deepEqual(got.items.map(i => [i.task, i.tone, i.chip]), [['记账导出', 'wait', '等你'], ['做一个番茄钟', 'run', '3/8']], 'waiting first; a task standing still is not shown');
    assert.equal(got.items[0].url, '/#open=' + projectId(folder) + ':r2');
    assert.equal(got.items[1].url, '/');
    assert.deepEqual(got.items[1].bar, { max: 8, value: 3 });
    assert.deepEqual(got.ended.map(e => [e.task, e.tone, e.state]), [['做完的', 'done', '已交付']]);
    assert.equal(got.partial, false);
    assert.ok(!JSON.stringify(got).includes('/Users/'));
  } finally { await t.cleanup(); }
});

test('首页的普通聊天和同名项目也交给 AI 判断，历史原样交给共用的限长流程', async () => {
  const { askAssistant } = require('../src/phone');
  const history=[{role:'me',text:'上次的饮水工具'},{role:'ai',text:'想加什么？'}];
  const seen=[];
  const a={guideIdea:async input=>{seen.push(input);return{reply:'这是原想法的补充。',links:[],choices:[]};},
    listProjects:async()=>{throw Error('不该先按项目名字路由');}};
  for(const text of ['谢谢','喝水记录里再加一项','我觉得特别好']) await askAssistant(a,{text,history});
  assert.equal(seen.length,3);
  assert.ok(seen.every(x=>x.history===history));
});

test('手机项目卡可选转回或继续新建，转回不需要开工权限，也不泄露文件夹和资料句柄', async () => {
  const t=await setup({allowStart:false});
  const folder='/Users/someone/new', oldFolder='/Users/someone/old';
  const project=projectId(folder), old=projectId(oldFolder), calls=[];
  const card={id:'project-new',version:3,title:'急停研究',kind:'project',prepared:true,ready:false,status:'open',scope:project,missing:[],seed:{core:'补充研究'},
    redirect:{project:old,name:'刹车研究',reason:'这是旧课题的延伸。',choice:null},attachmentKey:'private-files',vault:'/private/vault'};
  Object.assign(t.actions,{
    folderFor:id=>id===project?folder:id===old?oldFolder:null,
    listProjects:async()=>[{folder,name:'急停研究',archived:true,items:[]},{folder:oldFolder,name:'刹车研究',items:[]}],
    listMessages:async()=>[{id:'m',role:'coordinator',kind:'project-card',text:'选择项目去向。',projectCard:card}],
    ideas:async(action,scope,ref)=>{calls.push({action,scope,ref});return action==='transfer'
      ? {project:old,name:'刹车研究',folder:oldFolder,request:null,intake:{id:'private-card',version:0}} : {...card,redirect:{...card.redirect,choice:'stay'}};},
  });
  try {
    const token=await t.pair();
    const api=(name,body)=>t.call('POST','/api/'+name,{token,body});
    const shown=await api('messages',{project});
    assert.deepEqual(shown.json[0].projectCard.redirect,card.redirect);
    assert.doesNotMatch(shown.text,/private-files|\/private\/vault/);
    const list=await api('projects',{});
    assert.equal(list.json.find(p=>p.id===project).archived,true);
    const ref={id:card.id,version:card.version};
    const moved=await api('ideas',{action:'transfer',project,ref});
    assert.equal(moved.status,200);
    assert.equal(moved.json.project,old);
    assert.equal(moved.json.request,null);
    assert.doesNotMatch(moved.text,/Users|private-card/);
    assert.equal((await api('ideas',{action:'stay',project,ref})).json.redirect.choice,'stay');
    assert.deepEqual(calls.map(c=>c.action),['transfer','stay']);
  } finally {await t.cleanup();}
});

test('a notification says the question and the recommended way; a permission request is told once it has waited', async () => {
  const sent = [];
  const push = { publicKey: 'BPUBLIC', notify: async (_sub, message) => { sent.push(message); return 'sent'; } };
  let clock = 1_800_000_000_000;
  const t = await setup({ push, now: () => clock });
  const folder = '/Users/someone/secret/倒立摆';
  let need = null;
  const asks = [];
  Object.assign(t.actions, { asks: () => asks, listProjects: async () => [{ folder, name: '倒立摆', current: true, items: [],
    brief: { total: 1, done: 0, working: 0, floors: [{ id: 'a1', level: 1, name: '研究层', rooms: [{ id: 'c1', text: '奖励做到 475', need }] }] } }] });
  const sub = { endpoint: 'https://web.push.apple.com/QGx', keys: { p256dh: Buffer.concat([Buffer.from([4]), Buffer.alloc(64, 1)]).toString('base64url'), auth: Buffer.alloc(16, 2).toString('base64url') } };
  try {
    const token = await t.pair();
    await t.call('POST', '/api/push-subscribe', { token, body: { subscription: sub } });
    await t.link.checkNow();
    sent.length = 0;
    need = { kind: 'choose', words: '等你选下一轮方案', round: 3, fork: { recommended: 0, options: [{ title: '收紧限幅再跑一轮', what: '约 20 分钟' }, { title: '就到这里', what: '拿现在的结果', stop: true }] } };
    await t.link.checkNow();
    assert.deepEqual(sent.splice(0), [{ title: '这一轮做完了，下一步怎么走？', body: '倒立摆 · 奖励做到 475\n推荐：收紧限幅再跑一轮\n也可以：就到这里',
      url: '/#open=' + projectId(folder) + ':c1', tag: projectId(folder) + 'c1' }]);
    // answered at the computer within seconds: never told
    asks.push({ id: 'a'.repeat(24), at: clock, message: '要开工吗？', detail: '改 /Users/someone/secret', buttons: ['开工', '不做'], cancelId: 1, level: 'ask' });
    await t.link.checkNow();
    assert.equal(sent.length, 0);
    clock += 21000;
    await t.link.checkNow();
    await t.link.checkNow();
    assert.deepEqual(sent.splice(0), [{ title: '要开工吗？', body: '电脑在等你点头，点开就能选：开工 / 不做', url: '/', tag: 'ask' + 'a'.repeat(24) }]);
    // a red line is told too, but says where it is answered
    asks.splice(0, 1, { id: 'b'.repeat(24), at: clock - 30000, message: '删掉旧版本？', detail: '', buttons: ['删掉', '不删'], cancelId: 1, level: 'red' });
    await t.link.checkNow();
    assert.equal(sent[0].body, '电脑在等你点头，点开就能选：删掉 / 不删');
    assert.ok(!JSON.stringify(sent).includes('/Users/'));
  } finally { await t.cleanup(); }
});

test('files from a phone (2026-12-23): only the sentence to the 总管 may be large, and the app gets them with the project', async () => {
  const t = await setup(), got = [];
  try {
    t.actions.listProjects ||= async () => [];
    t.actions.askWithFiles = async (text, project, history, ref, files) => {
      if (typeof files !== 'string') require('../src/attachments').validateAttachments(files);
      got.push({ text, project, history, files }); return { reply: '看到了', attachmentKey: 'chat-1', choices: [{ project: 'p1', folder: '/secret', name: '甲' }] };
    };
    const token = await t.pair(), post = (name, body) => t.call('POST', '/api/' + name, { token, body });
    const photo = { name: '照片.jpg', dataUrl: 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([255, 216, 255, 224]), Buffer.alloc(3e6)]).toString('base64') };
    const res = await post('assistant', { text: '这是什么', history: [{ role: 'me', text: '早', extra: 1 }], files: [photo] });
    assert.equal(res.status, 200, res.text);
    assert.equal(res.json.files, 'chat-1');
    assert.deepEqual(res.json.choices, [{ project: 'p1', name: '甲' }]);
    assert.equal(got[0].files[0].dataUrl, photo.dataUrl);
    assert.deepEqual(got[0].history, [{ role: 'me', text: '早', idea: false }]);
    assert.equal((await post('assistant', { text: '放这里', project: 'p1', files: 'chat-1' })).status, 200);
    assert.deepEqual([got[1].project, got[1].files], ['p1', 'chat-1']);
    const bad = await post('assistant', { text: '看看', files: [{ name: 'a.exe', dataUrl: 'data:;base64,AAAA' }] });
    assert.equal(bad.status, 400); assert.match(bad.json.error, /暂不支持/);
    assert.equal((await post('assistant', { text: ' ', files: [photo] })).status, 400);
    assert.notEqual((await post('projects', { pad: 'x'.repeat(20000) }).catch(() => ({ status: 0 }))).status, 200, 'anything else stays small');
    assert.notEqual((await t.call('POST', '/api/assistant', { body: { text: '看', files: [photo] } }).catch(() => ({ status: 0 }))).status, 200, 'and only a paired phone');
  } finally { await t.cleanup(); }
});

test('红线手机上也能点: a red card and a paid card are answered on the phone; without the start permission neither is', async () => {
  const t = await setup(), done = [];
  t.actions.asks = () => [{ id: 'a'.repeat(24), message: '删掉这些文件？', detail: '', buttons: ['删除', '先不'], cancelId: 1, level: 'red' }];
  t.actions.answerAsk = (...args) => done.push(args.slice(0, 2));
  t.actions.cardAct = async input => { done.push(input.act.do); return { how: 'done', words: '' }; };
  t.actions.districtInputs = () => ({ working: [], seen: {}, budget: { pending: [{ id: 'b1', amount: 3, version: 'v', label: '一次调用', words: '' }] } });
  t.actions.listProjects = async () => [];
  try {
    const token = await t.pair(), call = (name, body) => t.call('POST', '/api/' + name, { token, body });
    assert.equal((await call('ask-answer', { id: 'a'.repeat(24), index: 0 })).status, 200);
    const card = (await call('projects', { district: true })).json.district.cards.find(c => c.kind === 'budget');
    assert.deepEqual(card.options.map(o => o.act.do), ['pay', 'pay']);
    assert.equal(card.recommended, null, 'money is never recommended');
    assert.equal((await call('card-act', { act: card.options[0].act })).status, 200);
    assert.equal((await call('card-act', { act: { do: 'start' } })).status, 400, 'only what the phone shows this way');
    assert.equal((await call('card-act', { request: 'survey1', act: { do: 'member-skip' } })).status, 200, '跳过会员报告，继续查论文');
    t.link.allowStart = false;
    assert.equal((await call('card-act', { request: 'survey1', act: { do: 'member-skip' } })).status, 403);
    assert.equal((await call('card-act', { act: card.options[0].act })).status, 403);
    assert.equal((await call('ask-answer', { id: 'a'.repeat(24), index: 0 })).status, 403);
    assert.deepEqual(done, [['a'.repeat(24), 0], 'pay', 'member-skip']);
  } finally { await t.cleanup(); }
});

test('实例澄清: the phone gets the example of a card as the computer has it, and may send 都不对 with the person\'s own words', async () => {
  const { exampleSpec, exampleCard, nextExample } = require('../src/decision-cards');
  const t = await setup(), heard = [], shown = [];
  try {
    const token = await t.pair(), call = (name, body = {}) => t.call('POST', '/api/' + name, { token, body });
    const ChatAsk = require('../src/chat-ask');
    const ask = ChatAsk.create({ dialog: { showMessageBox: () => assert.fail('native') }, getWindow: () => ({ webContents: { id: 7 } }), send: (_, cards) => shown.push(...cards), onAnswer: (view, index, via, more) => heard.push([index, via, more]) });
    ask.ready(7);
    t.actions.asks = ask.list;
    t.actions.answerAsk = (id, index, picked, always, said) => ask.answer(id, index, 'phone', picked, always, said);
    const spec = exampleSpec(require('./example-shipping').SHIPPING);
    const back = ChatAsk.picker(ask.dialog.showMessageBox)({ ...exampleCard(spec, nextExample(spec)), recommended: 0, folder: '/Users/x/shop' });
    const [card] = (await call('state')).json.asks, { at: _, ...same } = shown[0];
    assert.deepEqual(card, same);
    assert.doesNotMatch(JSON.stringify(card), /Users/, 'which folder asked stays on the computer');
    assert.equal((await call('ask-answer', { id: card.id, index: card.free, said: 'x'.repeat(501) })).status, 400);
    assert.equal((await call('ask-answer', { id: card.id, index: card.free, said: '都不对，会员免邮' })).status, 200);
    assert.deepEqual(await back, { said: '都不对，会员免邮' });
    assert.deepEqual(heard, [[2, 'phone', { folder: '/Users/x/shop', said: '都不对，会员免邮' }]]);
  } finally { await t.cleanup(); }
});

test('a desktop click racing the paired phone on one delivery card writes once and clears both views', async () => {
  const { Workspace } = require('../src/workspace');
  const t = await setup();
  try {
    const token = await t.pair(), call = (name, body = {}) => t.call('POST', '/api/' + name, { token, body });
    let now = Date.now(), desktop;
    const ask = require('../src/chat-ask').create({
      dialog: { showMessageBox: () => assert.fail('expected a shared card') },
      getWindow: () => ({ webContents: { id: 7 } }), now: () => now,
      send: (_, cards) => { desktop = cards; },
    });
    ask.ready(7);
    t.actions.asks = ask.list;
    t.actions.answerAsk = (id, index) => ask.answer(id, index, 'phone');
    const project = path.join(t.dir, 'project'), backups = path.join(t.dir, 'backups');
    fs.mkdirSync(project);
    const ws = new Workspace(path.join(t.dir, 'work'));
    await ws.create(project);
    for (const first of ['page', 'phone']) {
      fs.writeFileSync(path.join(ws.files, 'app.js'), first);
      await ws.commit(first);
      const proposal = await ws.propose(project);
      const result = ask.dialog.showMessageBox({ proposal, redline: true, buttons: ['放进去', '先不了'] })
        .then(answer => answer.response === 0 && ws.apply(project, backups, { proposal }));
      const [phone] = (await call('state')).json.asks;
      assert.deepEqual(phone.proposal, desktop[0].proposal);
      assert.equal(phone.id, proposal.proposalId);
      assert.equal(phone.proposal.targetDigest, proposal.targetDigest);
      assert.ok(!('files' in phone.proposal));
      const click = () => { now += 500; ask.input(); return ask.answer(phone.id, 0); };
      const remote = call('ask-answer', { id: phone.id, index: 0 });
      if (first === 'page') {
        assert.ok(click());
        assert.equal((await remote).status, 409);
      } else {
        assert.equal((await remote).status, 200);
        assert.throws(click, /答过/);
      }
      assert.ok((await result).restoreId);
      assert.deepEqual(desktop, []);
      assert.deepEqual((await call('state')).json.asks, []);
      assert.equal(fs.readFileSync(path.join(project, 'app.js'), 'utf8'), first);
      assert.equal(Workspace.listBackups(backups).length, first === 'page' ? 1 : 2);
    }
  } finally { await t.cleanup(); }
});

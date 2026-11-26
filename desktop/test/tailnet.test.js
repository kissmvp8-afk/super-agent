'use strict';
// 在外面也能用 (src/tailnet.js): the app's own Tailscale program is started, read and stopped; only checked values get through;
// the phone link lets in exactly the public host name, and the QR code carries the https address.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const { Tailnet, hostOf } = require('../src/tailnet');
const { PhoneLink } = require('../src/phone');

// a fake program: prints the given lines (one every 30 ms), then waits until stdin closes
function fakeProgram(dir, lines) {
  const file = path.join(dir, 'fake-tailnet.js');
  fs.writeFileSync(file, `const lines = ${JSON.stringify(lines)};
let i = 0; const t = setInterval(() => { if (i < lines.length) process.stdout.write(lines[i++] + '\\n'); else clearInterval(t); }, 30);
process.stdin.on('end', () => process.exit(0)); process.stdin.resume();`);
  return file;
}
const spawnNode = (file, args, options) => require('node:child_process').spawn(process.execPath, [file, ...args], options);

function until(get, ms = 3000) {
  const end = Date.now() + ms;
  return new Promise((resolve, reject) => {
    const t = setInterval(() => {
      const v = get();
      if (v) { clearInterval(t); resolve(v); } else if (Date.now() > end) { clearInterval(t); reject(new Error('timed out')); }
    }, 20);
  });
}

test('states: sign in, allow Funnel, public; strange lines and foreign links are dropped', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-tailnet-'));
  const seen = [];
  const program = fakeProgram(dir, [
    '{"state":"starting"}',
    'not json',
    '{"state":"login","url":"https://evil.example/a/1"}',
    '{"state":"login","url":"https://login.tailscale.com/a/abc123"}',
    '{"state":"no-funnel","error":"x","url":"https://login.tailscale.com/f/funnel?node=nXyZ"}',
    '{"state":"public","url":"https://evil.example"}',
    '{"state":"public","url":"https://super-agent.tail1234.ts.net"}',
  ]);
  const t = new Tailnet({ dir: path.join(dir, 'state'), program, onChange: s => seen.push(s), spawnFn: (f, args, o) => spawnNode(f, args, o) });
  try {
    t.start(47613);
    await until(() => t.state().state === 'public');
    assert.deepEqual(seen.map(s => s.state), ['starting', 'starting', 'login', 'no-funnel', 'public']);
    assert.equal(seen[2].url, 'https://login.tailscale.com/a/abc123');
    assert.equal(seen[3].url, 'https://login.tailscale.com/f/funnel?node=nXyZ');
    assert.equal(hostOf(t.state()), 'super-agent.tail1234.ts.net');
  } finally {
    t.stop();
    assert.equal(t.state().state, 'off');
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('no program in this build: the switch says so and nothing starts', () => {
  const t = new Tailnet({ dir: os.tmpdir(), program: null });
  t.start(47613);
  assert.equal(t.state().state, 'missing');
});

test('the phone link with a public address: the QR code carries https, and only that exact host gets in through 127.0.0.1', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-tailnet-'));
  const link = new PhoneLink({ dataDir: dir, actions: { appState: async () => ({ project: null, working: [] }) },
    interfaces: { en0: [{ family: 'IPv4', internal: false, address: '192.168.1.20' }] } });
  const { port } = await link.start(0, '127.0.0.1');
  const get = host => new Promise(resolve => {
    http.get({ host: '127.0.0.1', port, path: '/', headers: { Host: host } }, r => { r.resume(); resolve(r.statusCode); });
  });
  try {
    assert.equal(await get('super-agent.tail1234.ts.net'), 403, 'not public yet');
    link.setPublic('https://evil.example');
    assert.equal(link.publicUrl, null);
    link.setPublic('https://super-agent.tail1234.ts.net');
    assert.match(link.pairing().url, /^https:\/\/super-agent\.tail1234\.ts\.net\/#pair=/);
    assert.equal(link.pairing().via, 'public');
    assert.equal(await get('super-agent.tail1234.ts.net'), 200);
    assert.equal(await get('other.tail1234.ts.net'), 403);
    link.setPublic(null);
    assert.equal(await get('super-agent.tail1234.ts.net'), 403, 'off again');
  } finally {
    await link.stop();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

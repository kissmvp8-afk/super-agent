'use strict';
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const zlib = require('node:zlib');
const {
  DiagnosticLog,
  installCrashGuards,
  buildBundle,
  register,
  cleanLine,
} = require('../src/diagnostics');

function unzipEntries(buf) {
  const out = {};
  let pos = 0;
  while (pos + 30 <= buf.length && buf.readUInt32LE(pos) === 0x04034b50) {
    const method = buf.readUInt16LE(pos + 8);
    const compLen = buf.readUInt32LE(pos + 18);
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const name = buf.subarray(pos + 30, pos + 30 + nameLen).toString('utf8');
    const dataStart = pos + 30 + nameLen + extraLen;
    const raw = buf.subarray(dataStart, dataStart + compLen);
    out[name] = (method === 8 ? zlib.inflateRawSync(raw) : raw).toString('utf8');
    pos = dataStart + compLen;
  }
  return out;
}

test('diagnostics: scrubs secrets, PII, and user paths while preserving internal app frames', () => {
  const line = cleanLine(
    'Failed with api_key="sk-1234567890abcdefghij" for alice@corp.io at /Users/alice/secret-proj/db.py and /opt/app/desktop/src/worker.js:214:9',
  );
  assert.ok(!line.includes('sk-1234567890abcdefghij'), line);
  assert.ok(!line.includes('alice@corp.io'), line);
  assert.ok(!line.includes('/Users/alice/secret-proj'), line);
  assert.ok(line.includes('[app:src:worker.js:214]'), line);
});

test('diagnostics: rotates rolling JSONL log and hydrates across restarts', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-diag-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const log = new DiagnosticLog(dir, { maxBytes: 450, maxMemory: 10 });
  for (let i = 0; i < 8; i++) {
    log.record('ipc_error', { message: `step-${i} failed token=secret_value_${i}`, meta: { channel: 'work:start', secret: 'drop-me' } });
  }
  assert.ok(fs.existsSync(path.join(dir, 'diagnostics.jsonl')));
  assert.ok(fs.existsSync(path.join(dir, 'diagnostics.1.jsonl')));

  const diskLines = log.readDiskLines();
  assert.ok(diskLines.length >= 4);
  for (const raw of diskLines) {
    assert.ok(!raw.includes('secret_value_'));
    assert.ok(!raw.includes('drop-me'));
  }

  const reopened = new DiagnosticLog(dir, { maxBytes: 450, maxMemory: 10 });
  assert.ok(reopened.entries.length >= 1);
  assert.equal(reopened.entries.at(-1).kind, 'ipc_error');
});

test('diagnostics: crash guards capture exceptions, rejections, and renderer crashes with reload cooldown', t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-crash-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const log = new DiagnosticLog(dir);
  const fakeProc = new EventEmitter();
  const fakeApp = new EventEmitter();
  let reloads = 0;
  let clock = 50_000;
  const fakeContents = { reload: () => { reloads += 1; } };
  const fakeWin = { isDestroyed: () => false, webContents: fakeContents };
  const notices = [];

  const detach = installCrashGuards({
    log,
    processObj: fakeProc,
    app: fakeApp,
    getWindow: () => fakeWin,
    send: (ch, payload) => notices.push({ ch, payload }),
    now: () => clock,
  });
  t.after(detach);

  fakeProc.emit('uncaughtException', new Error('boom sk-abcdefghijklmnopqrstuvwx'));
  fakeProc.emit('unhandledRejection', 'async timeout in /Users/bob/private/main.py');
  fakeApp.emit('render-process-gone', {}, fakeContents, { reason: 'clean-exit', exitCode: 0 });
  assert.equal(reloads, 0);

  fakeApp.emit('render-process-gone', {}, fakeContents, { reason: 'crashed', exitCode: 139 });
  assert.equal(reloads, 1);
  // Immediate second crash within cooldown does not trigger infinite reload loop
  clock += 1000;
  fakeApp.emit('render-process-gone', {}, fakeContents, { reason: 'crashed', exitCode: 139 });
  assert.equal(reloads, 1);
  // After cooldown expires, recovery reload is allowed again
  clock += 15_000;
  fakeApp.emit('render-process-gone', {}, fakeContents, { reason: 'oom', exitCode: 9 });
  assert.equal(reloads, 2);

  fakeApp.emit('child-process-gone', {}, { type: 'GPU', reason: 'crashed', exitCode: 1 });

  const st = log.status();
  assert.equal(st.crashes, 6);
  assert.equal(notices.length, 1);
  assert.ok(!notices[0].payload.message.includes('sk-abcdefghijklmnopqrstuvwx'));
});

test('diagnostics: IPC handlers rate-limit client reports and export a valid redacted zip bundle', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-export-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));

  const log = new DiagnosticLog(path.join(dir, 'logs'));
  const handlers = new Map();
  const outZip = path.join(dir, 'out.zip');
  let revealed = null;

  register({
    log,
    handle: (ch, fn) => handlers.set(ch, fn),
    dialog: { showSaveDialog: async () => ({ canceled: false, filePath: outZip }) },
    shell: { showItemInFolder: p => { revealed = p; } },
    getWindow: () => null,
    appVersion: '0.5.1',
    getSnapshot: () => ({
      offline: false,
      backendAlive: true,
      activeWorkCount: 2,
      providers: [{ id: 'claude', connected: true, apiKey: 'sk-should-not-appear-ever-123456' }],
    }),
    now: () => new Date('2026-12-03T08:00:00Z'),
  });

  for (let i = 0; i < 25; i++) {
    const r = handlers.get('diagnostics:report')('renderer_error', `UI error ${i} ghp_123456789012345678901234567890ab`, 'at /home/me/app.js:1:1');
    if (i < 20) assert.equal(r.recorded, true);
    else assert.equal(r.recorded, false);
  }

  const res = await handlers.get('diagnostics:export')();
  assert.equal(res.saved, true);
  assert.equal(res.file, 'out.zip');
  assert.equal(revealed, outZip);

  const zipBuf = fs.readFileSync(outZip);
  const files = unzipEntries(zipBuf);
  assert.ok(files['README.txt'].includes('脱敏诊断包'));
  const summary = JSON.parse(files['summary.json']);
  assert.equal(summary.appVersion, '0.5.1');
  assert.equal(summary.backendAlive, true);
  assert.deepEqual(summary.providers, [{ id: 'claude', connected: true }]);
  assert.ok(!files['summary.json'].includes('sk-should-not-appear'));
  assert.ok(!files['recent-logs.jsonl'].includes('ghp_1234567890'));
  assert.ok(!files['recent-logs.jsonl'].includes('/home/me/app.js'));

  const direct = buildBundle({ log, appVersion: '0.5.1', now: new Date('2026-12-03T08:00:00Z') });
  assert.match(direct.filename, /^super-agent-diagnostics-\d{8}-\d{6}\.zip$/);
});

test('诊断日志也隐藏邮箱和手机号，但保留代码行号', () => {
  const { cleanLine } = require('../src/diagnostics');
  const out = cleanLine('登录失败 bob.lee@example.com 电话 13812345678 +86 13912345678 at [app:src:worker.js:12] code 1234567');
  assert.ok(!out.includes('example.com'), out);
  assert.ok(!out.includes('13812345678'), out);
  assert.ok(!out.includes('13912345678'), out);
  assert.ok(out.includes('[邮箱]') && out.includes('[手机号]'), out);
  assert.ok(out.includes('worker.js:12'), out);
  assert.ok(out.includes('1234567'), out);
});

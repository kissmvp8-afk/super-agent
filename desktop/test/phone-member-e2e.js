'use strict';
// Disposable phone, real local backend and POSIX quarantine. PW_CHROMIUM can select a system browser.
const { chromium } = require('playwright');
const { PhoneLink, projectId } = require('../src/phone');
const { Backend, findPython, repositoryRoot } = require('../src/backend');
const { MAX_BYTES } = require('../src/member-quarantine');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path');
const assert = require('node:assert/strict');

async function run() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-mobile-intake-'));
  const dataDir = path.join(root, 'data'), folder = path.join(root, 'experiment');
  const backend = new Backend({ python: findPython(), repository: repositoryRoot(), dataDir });
  let values, browser;
  const link = new PhoneLink({ dataDir: root, interfaces: { en0: [{ family: 'IPv4', address: '192.168.1.20', internal: false }] },
    actions: {
      folderFor: key => key === projectId(folder) && folder,
      listRequests: async () => [{ id: 'study' }],
      memberRound: () => values ? null : { round: 0, keys: ['score'] },
      memberManual: (_at, _id, _round, input) => { values = input; },
      memberUpload: params => backend.request('member.quarantine', params),
    } });
  try {
    const { port } = await link.start(0, '127.0.0.1');
    const { url } = link.pairing({ role: 'member', projects: [projectId(folder)] });
    browser = await chromium.launch({ executablePath: process.env.PW_CHROMIUM || undefined });
    const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
    const errors = [], calls = [];
    page.on('pageerror', e => errors.push(e.message));
    page.on('request', r => { const route = new URL(r.url()).pathname; if (route.startsWith('/api/')) calls.push(route); });
    await page.goto('http://127.0.0.1:' + port + '/' + new URL(url).hash);
    const score = page.getByLabel('score');
    await score.waitFor();
    await page.reload();
    await score.fill('1 2 3');
    assert.equal(await page.locator('#app').isVisible(), false);
    const buffer = Buffer.alloc(MAX_BYTES);
    buffer.write('%PDF-1.4');
    await page.locator('.member-intake input').setInputFiles({ name: 'private.pdf', mimeType: 'application/pdf', buffer });
    const receipt = page.waitForResponse(r => r.url().endsWith('/api/member-upload'));
    await page.getByText('上传到隔离区', { exact: false }).click();
    const { id, size } = await (await receipt).json();
    assert.equal(size, MAX_BYTES);
    const file = path.join(dataDir, 'member-quarantine', id + '.quarantine');
    assert.equal(fs.statSync(file).mode & 0o777, 0o600);
    assert.ok(fs.readFileSync(file).equals(buffer));
    await page.getByText('提交本轮实测').click();
    await page.getByText('当前没有等待录入的实测。').waitFor();
    assert.deepEqual(values, { score: '1 2 3' });
    assert.deepEqual(errors, []);
    assert.deepEqual([...new Set(calls)], ['/api/pair', '/api/state', '/api/member-upload', '/api/manual']);
    console.log('Member pairing, reload, full-size quarantine and manual intake passed');
  } finally {
    await browser?.close();
    await link.stop();
    backend.stop();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
run().catch(error => { console.error(error); process.exitCode = 1; });

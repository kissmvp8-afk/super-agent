'use strict';
// A disposable Electron profile, fake safeStorage and a loopback SSE server. No external credentials.
const { _electron } = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const os = require('node:os');
const { once } = require('node:events');

async function check() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'direct-e2e-'));
  const data = path.join(home, 'profile');
  fs.mkdirSync(data);
  const requests = [];
  const server = http.createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    assert.doesNotMatch(raw, /fake-test-key|discarded-test-key/);
    requests.push({ url: req.url, key: req.headers.authorization, model: JSON.parse(raw).model });
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    res.end('data: ' + JSON.stringify({ choices: [{ delta: { content: '直连回复成功' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 100, completion_tokens: 50 } }) + '\n\ndata: [DONE]\n\n');
  });
  let app, page;
  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const baseUrl = 'http://127.0.0.1:' + server.address().port + '/v1';
    const cwd = path.resolve(__dirname, '..');
    app = await _electron.launch({ executablePath: require('electron'), cwd,
      args: ['--no-sandbox', '--ozone-platform=headless', '--disable-gpu', cwd],
      env: { HOME: home, PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', SHELL: '/bin/sh', SUPER_AGENT_USER_DATA: data,
        SUPER_AGENT_OFFLINE: '1', NPM_CONFIG_OFFLINE: 'true' } });
    await app.evaluate(({ safeStorage }) => Object.assign(safeStorage, {
      isEncryptionAvailable: () => true, getSelectedStorageBackend: () => 'test',
      encryptString: s => Buffer.from(s), decryptString: b => b.toString(),
    }) && true);
    page = await app.firstWindow();
    page.setDefaultTimeout(10000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.locator('#direct-start').click();
    await page.locator('#direct-protocol').selectOption('chat');
    await page.locator('#direct-model').fill('local-model');
    await page.locator('#direct-url').fill(baseUrl);
    await page.locator('#direct-form summary').click();
    await page.locator('#direct-input').fill('10');
    await page.locator('#direct-output').fill('20');
    await page.locator('#direct-form button').click();
    await page.locator('#secret-card #direct-key').fill('discarded-test-key');
    await page.locator('#secret-card [type=button]').click();
    await page.waitForFunction(() => document.getElementById('direct-key').value === '');
    await page.locator('#direct-form button').click();
    await page.locator('#secret-card #direct-key').fill('fake-test-key');
    await page.locator('#secret-card [type=submit]').click();
    await page.locator('#helper-list .ready[data-id="openai-compat"]').waitFor();
    assert.equal(await page.locator('#direct-key').inputValue(), '');
    const state = await page.evaluate(() => window.superAgent.state());
    assert.equal(state.directApi.model, 'local-model');
    assert.equal(state.roles.find(r => r.id === 'plan').provider, 'openai-compat');
    assert.ok(!JSON.stringify(state).includes('fake-test-key'));
    await page.locator('#settings-close').click();
    await page.locator('#welcome-new-project').click();
    await page.locator('#proj-create-name').fill('直连测试');
    await page.locator('#proj-create-submit').click();
    await page.locator('#crumb-project', { hasText: '直连测试' }).waitFor();
    await page.locator('#input').fill('请用一句话解释数据库的索引有什么作用');
    await page.locator('#input').press('Enter');
    await page.waitForFunction(() => window.superAgent.state().then(s => s.usage['openai-compat']), null, { timeout: 10000 });
    assert.deepEqual(requests[0], { url: '/v1/chat/completions', key: 'Bearer fake-test-key', model: 'local-model' });
    const runs = JSON.parse(fs.readFileSync(path.join(data, 'usage.json'), 'utf8'));
    assert.equal(runs.find(r => r.provider === 'openai-compat').tokenCost, 0.002);
    const report = require('../src/flow-stats').create({ file: path.join(data, 'flow-stats.json') }).report(
      cwd, 'offline-card', { started: 1, finished: Date.now() / 1000 }, new (require('../src/usage').Usage)(path.join(data, 'usage.json')));
    assert.ok(report);
    fs.writeFileSync(path.join(data, 'report.json'), JSON.stringify(report));
    // Inspect every app record (including chat, usage/logs and SQLite WALs), and the JSON returned for export.
    for (const name of fs.readdirSync(data, { recursive: true })) {
      const file = path.join(data, name);
      if (!fs.lstatSync(file).isFile()) continue;
      const bytes = fs.readFileSync(file);
      for (const key of ['fake-test-key', 'discarded-test-key']) for (const encoding of ['utf8', 'utf16le'])
        assert.equal(bytes.includes(Buffer.from(key, encoding)), false, name);
    }
    await page.evaluate(() => window.superAgent.removeKey('openai-compat'));
    assert.equal(await page.evaluate(async () => (await window.superAgent.state()).providers.find(p => p.method === 'http').ready), false);
    assert.deepEqual(errors, []);
    console.log('Direct API onboarding, loopback request, token bill and disconnect passed');
  } catch (error) {
    if (page) console.error(await page.locator('body').innerText().then(t => t.slice(0, 600)).catch(() => ''));
    throw error;
  } finally {
    await app?.close();
    server.close();
    fs.rmSync(home, { recursive: true, force: true });
  }
}
check().catch(error => { console.error(error); process.exitCode = 1; });

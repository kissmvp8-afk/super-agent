'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ServerBridge } = require('../src/server-bridge');
const { LeadTools } = require('../src/lead-tools');

test('the bridge exposes only this run’s LeadTools list, never internal aliases or a revoked token', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lead-bridge-'));
  const bridge = new ServerBridge({ dir, tools: run => run.tools,
    act: async (run, name, args) => ({ text: await run.call(name, args) }) });
  t.after(() => { bridge.stop(); fs.rmSync(dir, { recursive: true, force: true }); });
  let checks = 0;
  const lead = new LeadTools({ on: () => true });
  const step = lead.forStep({ check: () => { checks++; return { files: [] }; } });
  const one = await bridge.open(step), two = await bridge.open(lead.forStep({}));
  const address = one.spec.env.SUPER_AGENT_SERVERS;
  assert.match(address, /^127\.0\.0\.1:\d+$/);
  const token = run => run.spec.env.SUPER_AGENT_SERVERS_TOKEN;
  assert.notEqual(token(one), token(two));
  const post = async (run, tool) => {
    const response = await fetch('http://' + address + (tool ? '/act' : '/tools'), {
      method: 'POST', headers: run ? { 'x-token': token(run) } : {}, body: JSON.stringify({ tool, args: {} }),
    });
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await post(null)).status, 403);
  assert.deepEqual((await post(one)).body, { tools: step.tools });
  for (const [run, name] of [[one, 'verify.preflight'], [two, 'check_run']])
    assert.deepEqual((await post(run, name)).body, { error: '没有这个工具' });
  assert.match((await post(one, 'check_run')).body.text, /没有可以自动检查的内容/);
  one.close();
  assert.equal((await post(one, 'check_run')).status, 403);
  assert.equal((await post(two)).status, 200);
  assert.equal(checks, 1);
});

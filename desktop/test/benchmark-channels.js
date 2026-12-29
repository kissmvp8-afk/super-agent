'use strict';
// Exercise the real model runner, budget ledger, HTTP adapter and SSE parser on independent
// loopback listeners. Each listener can execute exactly one task at a time. No vendor connection.
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { once } = require('node:events');
const { configOf, keySlot } = require('../src/transports/http-transport');
const { SwarmRouter } = require('../src/swarm-router');
const { MonthlyBudget } = require('../src/budget');
const { Usage } = require('../src/usage');
const { create } = require('../src/core/ai-runner');
const providers = require('../src/providers');
const planner = require('../src/planner');
const { Gate } = require('../src/quit-work');
const id = 'openai-compat', model = 'local-test', primaryKey = 'primary-only-fixture';

async function trial({ count = 9, width = 3, replicas = 2, latency = 30, pressure = false, projectCap = null, flowStats } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'swarm-channels-'));
  const servers = [], calls = [];
  let active = 0, peak = 0;
  try {
    for (let i = 0; i < 3; i++) {
      let previous = Promise.resolve();
      const server = http.createServer(async (req, res) => {
        let data = '';
        for await (const chunk of req) data += chunk;
        const body = JSON.parse(data);
        const task = body.messages[0].content;
        calls.push({ port: server.address().port, i, key: req.headers.authorization, task, model: body.model, url: req.url });
        previous = previous.then(async () => {
          peak = Math.max(peak, ++active);
          await delay(latency);
          active--;
          res.writeHead(200, { 'content-type': 'text/event-stream' });
          const frame = { choices: [{ delta: { content: task }, finish_reason: 'stop' }],
            usage: { prompt_tokens: 100, completion_tokens: 20 } };
          res.end('data: ' + JSON.stringify(frame) + '\n\ndata: [DONE]\n\n');
        });
      });
      servers.push(server);
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
    }
    const ports = servers.map(s => s.address().port);
    const directApi = configOf({ model, protocol: 'chat', baseUrl: 'http://127.0.0.1:' + ports[0] + '/v1',
      prices: { input: 1, output: 2 } });
    const usage = new Usage(path.join(folder, 'usage.json'), { flowReport: flowStats?.enabled });
    const budget = new MonthlyBudget(path.join(folder, 'budget.json'), { runs: () => usage.runs });
    const router = new SwarmRouter();
    const runner = create({
      settings: { directApi, available: [id] }, ready: () => true, secrets: { get: key => {
        assert.equal(key, keySlot(directApi));
        return primaryKey;
      } },
      localReplicas: JSON.stringify({ ...directApi, ports: ports.slice(1, replicas + 1) }),
      fetcher: fetch, keySlot, budget, usage, flowStats, providers, planner, swarmRouter: router,
      swarmFor: req => req === 'root' && width > 1 ? width : null,
      projectStore: { get: () => ({ pacing: { maxParallel: projectCap } }) },
      swarmResources: () => ({ available: [id], held: [], quotas: {}, budgetRatio: pressure ? 0.9 : 0 }),
      tuningOf: () => null, send() {}, doing: { signal: () => null, watchRun: () => null }, quitGate: new Gate(),
    });
    const prompts = Array.from({ length: count }, (_, i) => '任务-' + i);
    const start = performance.now();
    const results = await Promise.all(prompts.map((prompt, i) =>
      runner.runAI(id, prompt, { model, mode: 'plan', folder, request: 'root-r1c' + i })));
    const ms = Math.round(performance.now() - start);
    assert.deepEqual(results.map(r => r.output), prompts);
    assert.deepEqual(calls.map(c => c.task).sort(), [...prompts].sort());
    for (const call of calls) {
      assert.equal(call.key, 'Bearer ' + (call.i === 0 ? primaryKey : 'local-replica'));
      assert.equal(call.model, model);
      assert.equal(call.url, '/v1/chat/completions');
    }
    const spent = usage.forRequest('root');
    assert.equal(spent.runs, count);
    assert.equal(spent.tokens, count * 120);
    assert.equal(spent.costCounted, count);
    assert.equal(budget.totals().reserved, 0);
    assert.equal(router.activeProviders().size, 0);
    assert.equal(runner.requestRuns.size, 0);
    return { endpoints: new Set(calls.map(c => c.port)).size, peak, calls: spent.runs, tokens: spent.tokens, ms };
  } finally {
    for (const s of servers) { s.closeAllConnections(); s.close(); }
    fs.rmSync(folder, { recursive: true, force: true });
  }
}

async function main() {
  const cases = [{ replicas: 0 }, { replicas: 2 }, { replicas: 2, pressure: true }];
  const rows = cases.map(() => ({ times: [] }));
  for (let round = 0; round < 6; round++) {
    for (const i of (round % 2 ? [2, 1, 0] : [0, 1, 2])) {
      const { ms, ...result } = await trial(cases[i]);
      if (round) rows[i].times.push(ms);
      if (rows[i].result) assert.deepEqual(result, rows[i].result);
      rows[i].result = result;
    }
  }
  console.table(rows.map(({ result, times }, i) => ({ scenario: ['one', 'three', 'tight budget'][i],
    ...result, medianMs: times.sort((a, b) => a - b)[2] })));
}
if (require.main === module) main().catch(e => { console.error(e); process.exitCode = 1; });
module.exports = { trial };

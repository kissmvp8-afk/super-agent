'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const { setImmediate: flush } = require('node:timers/promises');
const { Documents } = require('../src/documents');
const { GeminiMemberSurveys } = require('../src/gemini-member-surveys');

const question = '比较公开试验中的轨迹误差，逐项记录评价环境和数据来源';
const text = '研究发现两组实验的控制条件不同，不能直接从平均结果推断不同轨迹都有同等稳定性。';
const link = 'https://arxiv.org/abs/2501.01234';
const url = 'https://gemini.google.com/app/testing123';

function setup(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-surveys-'));
  const project = path.join(dir, 'project');
  const steps = [];
  const state = { enabled: true, template: 'survey', calls: 0, time: Date.now() };
  const floors = { floorOf: (folder, request) => folder === project && request === 'survey1' ? { template: state.template } : null };
  const open = (port = 0) => {
    const docs = new Documents({
      dir: path.join(dir, 'documents'), manager: {}, changed: s => service.track(s),
      deepResearch: s => { state.calls++; return service.begin(s, question, 'normal'); },
      fieldReview: async (_s, report) => {
        steps.push(report);
        return { verdict: 'pivot', reason: '需要确认角度', papers: 1 };
      },
    });
    const service = new GeminiMemberSurveys({ dir, port, now: () => state.time, documents: docs, floors, enabled: () => state.enabled });
    return { docs, service };
  };
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return { dir, project, steps, open, state };
}

async function http(service, route, body, token) {
  const res = await fetch('http://127.0.0.1:' + service.status().port + '/v1/' + route, {
    method: 'POST', headers: { Origin: 'chrome-extension://' + 'c'.repeat(32), 'Content-Type': 'application/json',
      ...(token ? { Authorization: 'Bearer ' + token } : {}) }, body: JSON.stringify(body),
  });
  const json = await res.json();
  assert.ok(res.ok, JSON.stringify(json));
  return json;
}

test('browser pairing activates only the current survey, accepts its receipt once and resumes the field review', async t => {
  const env = setup(t);
  const { service, docs } = env.open();
  t.after(() => service.close());
  docs.create(env.project, 'survey1', 'survey', question);
  await docs.start('survey1');
  assert.equal(docs.running(), false);
  assert.equal(docs.get('survey1').deep.memberState, 'connect');
  const { code } = await service.pair();
  const { token } = await http(service, 'pair', { code });
  assert.equal(docs.get('survey1').deep.memberState, 'running');
  env.state.enabled = false;
  service.refresh();
  assert.equal(docs.get('survey1').deep.memberState, 'blocked');
  assert.match(docs.get('survey1').deep.reason, /恢复/);
  assert.equal((await http(service, 'next', {}, token)).job, null, 'switching engine/offline suppresses external dispatch');
  env.state.enabled = true;
  env.state.time += 5 * 60 * 1000;
  service.refresh();
  assert.equal(docs.get('survey1').deep.memberState, 'running');
  assert.match(docs.get('survey1').deep.reason, /浏览器/);
  const { job } = await http(service, 'next', {}, token);
  assert.deepEqual([job.id, job.mode, job.question], [docs.get('survey1').deep.job, 'normal', question]);
  const envelope = { id: job.id, folder: env.project, request: 'survey1', question, text, links: [link] };
  for (const wrong of [{ folder: env.project + '-other' }, { request: 'other' }, { question: '更改的课题' }, { id: 'stale' }])
    assert.equal(service._deliver({ ...envelope, ...wrong }), false);
  assert.equal(docs.get('survey1').deep.status, 'waiting');
  const event = (type, fields = {}) => http(service, 'event', { type, id: job.id, ...fields }, token);
  await event('prepared');
  await event('started', { url });
  await event('report', { url, text, links: [link] });
  await service.bridge.retryReports();
  await docs.start('survey1');
  const answer = docs.get('survey1');
  assert.equal(answer.deep.job, job.id);
  assert.equal(answer.deep.source, 'extension');
  assert.equal(fs.readFileSync(answer.deep.file, 'utf8'), text);
  assert.equal(env.steps.length, 1);
  assert.deepEqual(env.steps[0].links, [link]);
  assert.equal(service.bridge.job(env.project, 'survey1').phase, 'done');
  assert.equal((await http(service, 'next', {}, token)).job, null);
  const replay = { id: job.id, folder: env.project, request: 'survey1', question, text, links: [link] };
  assert.equal(service._deliver(replay), true, 'restart between the document save and bridge acknowledgement');
  assert.equal(service._deliver({ ...replay, id: 'old' }), false);
  assert.equal(env.steps.length, 1);
});

test('aborted enqueue-to-document acknowledgement restarts on the same generation; a moved room cannot dispatch it', async t => {
  const env = setup(t);
  const first = env.open();
  first.docs.create(env.project, 'survey1', 'survey', question);
  const initial = first.docs.get('survey1');
  initial.status = 'running';
  initial.deep = { status: 'running', by: null, at: 173 };
  first.docs.save(initial);
  const saved = first.service.begin(initial, question, 'normal');
  await first.service.close();
  const { docs, service } = env.open();
  t.after(() => service.close());
  await service.startIfPaired();
  await docs.restore(env.project, 'survey1', 'survey');
  assert.equal(docs.get('survey1').deep.job, saved.memberJob);
  assert.equal(service.bridge.pending().length, 1);
  env.state.template = 'writing';
  const { code } = await service.pair(), { token } = await http(service, 'pair', { code });
  assert.equal((await http(service, 'next', {}, token)).job, null);
  assert.equal(service.bridge.job(env.project, 'survey1').phase, 'skipped');
  assert.equal(docs.get('survey1').deep.status, 'waiting', 'a moved floor is never changed by the browser bridge');
  env.state.template = 'survey';
  service.track(docs.get('survey1'));
  await flush();
  assert.equal((await http(service, 'next', {}, token)).job.id, saved.memberJob, 'returning to the floor safely restores an unsubmitted job');
});

test('blocked mission is surfaced, can retry before submit and is revoked by a document-level skip', async t => {
  const env = setup(t);
  const { docs, service } = env.open();
  t.after(() => service.close());
  docs.create(env.project, 'survey1', 'survey', question);
  await docs.start('survey1');
  const { code } = await service.pair(), { token } = await http(service, 'pair', { code });
  const { job } = await http(service, 'next', {}, token);
  await http(service, 'event', { id: job.id, type: 'blocked', reason: '请在 Gemini 登录' }, token);
  await flush();
  assert.equal(docs.get('survey1').deep.memberState, 'blocked');
  assert.match(docs.get('survey1').deep.reason, /登录/);
  service.retry(env.project, 'survey1');
  await flush();
  assert.equal(docs.get('survey1').deep.memberState, 'running');
  assert.equal(service.bridge.job(env.project, 'survey1').phase, 'queued');
  service.disconnect();
  await flush();
  assert.equal(docs.get('survey1').deep.memberState, 'connect');
  service.skip(env.project, 'survey1');
  await docs.start('survey1');
  assert.equal(docs.get('survey1').deep.skipped, true);
  assert.equal(service.bridge.job(env.project, 'survey1').phase, 'skipped');
  assert.throws(() => service.skip(env.project, 'survey1'), { status: 409 });
});

test('a saved pairing survives port contention; retry restarts the listener without resubmitting the survey', async t => {
  const env = setup(t);
  const first = env.open();
  first.docs.create(env.project, 'survey1', 'survey', question);
  await first.docs.start('survey1');
  const bound = first.docs.get('survey1').deep.job;
  const { code } = await first.service.pair();
  const { token } = await http(first.service, 'pair', { code });
  await first.service.close();
  const other = net.createServer();
  await new Promise(resolve => other.listen(0, '127.0.0.1', resolve));
  t.after(() => { if (other.listening) other.close(); });
  const { service, docs } = env.open(other.address().port);
  t.after(() => service.close());
  await service.startIfPaired();
  await flush();
  assert.equal(docs.get('survey1').deep.memberState, 'blocked');
  assert.match(docs.get('survey1').deep.reason, /本机/);
  await new Promise(resolve => other.close(resolve));
  await service.retry(env.project, 'survey1');
  assert.equal(docs.get('survey1').deep.memberState, 'running');
  assert.equal((await http(service, 'next', {}, token)).job.id, bound);
  assert.equal(env.state.calls, 1);
});

test('losing access to the bridge ledger preserves it and leaves the survey open for an explicit fallback', async t => {
  const env = setup(t);
  const file = path.join(env.dir, 'gemini-member-bridge.json');
  fs.writeFileSync(file, '{unreadable');
  const { service, docs } = env.open();
  t.after(() => service.close());
  docs.create(env.project, 'survey1', 'survey', question);
  await service.startIfPaired();
  await docs.start('survey1');
  const s = docs.get('survey1');
  assert.equal(s.deep.status, 'waiting');
  assert.equal(s.deep.memberState, 'blocked');
  assert.equal(service.status().available, false);
  service.skip(env.project, 'survey1');
  await docs.start('survey1');
  assert.equal(docs.get('survey1').deep.skipped, true);
  assert.equal(fs.readFileSync(file, 'utf8'), '{unreadable');
});

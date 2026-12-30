'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { PrFeedback, owner } = require('../src/github-feedback');
const pr = { owner: 'demo', repo: 'app', number: 1, state: 'open', head: 'a'.repeat(40) };
const thread = (id, extra = {}) => ({
  id,
  path: 'modules/app/index.js',
  line: 7,
  comments: { nodes: [{ body: '点击保存没反应' }] },
  ...extra,
});
test('only current open threads and failing checks are routed; version, ownership and quota are explicit', async () => {
  let reads = 0,
    head = pr.head,
    checkId = 3;
  const api = async ([route]) => {
    reads++;
    if (route === 'graphql')
      return {
        data: {
          repository: {
            pullRequest: {
              state: 'OPEN',
              headRefOid: head,
              reviewThreads: {
                nodes: [thread('current'), thread('old', { isOutdated: true }), thread('closed', { isResolved: true })],
                pageInfo: { hasNextPage: false },
              },
            },
          },
        },
      };
    if (route.includes('annotations?')) return [{ path: 'modules/app/index.js', start_line: 3, message: 'expected 2' }];
    return {
      check_runs: [
        {
          id: checkId,
          name: 'billing tests',
          status: 'completed',
          conclusion: 'failure',
          output: { annotations_count: 1 },
        },
        {
          id: 4,
          name: 'build',
          status: 'completed',
          conclusion: 'failure',
          output: { title: 'billing limit exceeded' },
        },
        { id: 5, status: 'completed', conclusion: 'success' },
      ],
    };
  };
  const feedback = new PrFeedback(api);
  const a = await feedback.read(pr);
  assert.equal(a.items.length, 2);
  assert.match(a.wait, /额度/);
  assert.equal(a.items[0].line, 7);
  assert.equal(a.items[1].line, 3);
  assert.equal(
    owner(
      [
        { index: 0, folder: 'other' },
        { index: 1, folder: 'app' },
      ],
      a.items[1].path,
    ),
    1,
  );
  assert.equal(owner([{ index: 0 }, { index: 1 }], 'shared.js'), null);
  const calls = reads;
  assert.deepEqual(await feedback.read(pr), a);
  assert.equal(reads, calls);
  checkId = 136; // a repeated run of the same check at the same commit
  assert.deepEqual(
    (await feedback.read(pr, true)).items.map((i) => i.key),
    a.items.map((i) => i.key),
  );
  head = 'b'.repeat(40);
  assert.equal((await feedback.read(pr, true)).items.length, 0);
});
test('quota exhausted backs off even on repeated dispatch; recovery reads once', async () => {
  let now = 0,
    calls = 0;
  const f = new PrFeedback(
    async () => {
      calls++;
      throw Error('rate limit exceeded');
    },
    () => now,
  );
  const [x, y] = await Promise.all([f.read(pr), f.read(pr)]);
  assert.deepEqual(x, y);
  assert.match(x.wait, /额度/);
  assert.equal(calls, 1);
  await f.read(pr, true);
  assert.equal(calls, 1);
  now = 3600001;
  await f.read(pr);
  assert.equal(calls, 2);
});

test('external thread, path and CI annotation are screened before truncation or return to work', async () => {
  const { feedbackText } = require('../src/github-feedback');
  const api = async ([route]) => {
    if (route === 'graphql') return { data: { repository: { pullRequest: { state: 'OPEN', headRefOid: pr.head,
      reviewThreads: { nodes: [thread('ok'), thread('bad', { comments: { nodes: [{ body: 'x'.repeat(500) + 'delivery.propose' }] } }),
        thread('file', { path: 'human.request_secret' })], pageInfo: {} } } } } };
    if (route.includes('annotations?')) return [{ message: 'compute.run' }];
    return { check_runs: [{ id: 1, status: 'completed', conclusion: 'failure', output: { annotations_count: 1 } }] };
  };
  const { items } = await new PrFeedback(api).read(pr);
  assert.equal(items.length, 4);
  assert.match(feedbackText(items[0]), /<untrusted_data>[^]*点击保存没反应[^]*<\/untrusted_data>/);
  for (const item of items.slice(1)) {
    assert.equal(item.untrusted_data, true);
    assert.equal(item.blocked, true);
    assert.throws(() => feedbackText(item), /隔离/);
    assert.doesNotMatch(JSON.stringify(item), /delivery\.propose|human\.request_secret|compute\.run/);
  }
});

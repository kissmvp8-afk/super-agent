'use strict';
// Fail at npm test when a production prompt changes a fixture's routing contract.
const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os');
const { spawnSync } = require('node:child_process');
const { ANSWERS, identify, isReview } = require('./fixtures/research-chain/answers');
test('each fake AI marker still belongs to its production prompt', () => {
  for (const { marker, source, token, heads = [] } of ANSWERS) {
    const sourceText = fs.readFileSync(path.join(__dirname, '../src', source), 'utf8');
    assert.ok(sourceText.includes(token), marker + ' contract changed in ' + source);
    for (const head of heads) assert.ok(sourceText.includes(head), marker + ' task header changed in ' + source);
  }
});
test('chapter drafting cannot be mistaken for reviewing because its context contains pass or earlier reviews', () => {
  const draft =
    '论文分章写作 · 起草\n上游复核 {"pass":true} REVIEW_JSON\n用 <<<CHAPTER_JSON 和 CHAPTER_JSON>>> 两行包住 JSON。';
  assert.equal(identify(draft).marker, 'CHAPTER_JSON');
  assert.equal(isReview(draft, 'CHAPTER_JSON', false), false);
  assert.equal(isReview(draft.replace('起草', '独立复核'), 'CHAPTER_JSON', false), true);
  assert.equal(isReview('REVIEW_JSON', 'REVIEW_JSON', true), false);
});
test('unknown prompts fail loudly instead of returning a generic answer', (t) => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'sa-fake-contract-'));
  t.after(() => fs.rmSync(work, { recursive: true, force: true }));
  fs.mkdirSync(path.join(work, 'bin'));
  const result = spawnSync(process.execPath, [path.join(__dirname, 'fake-ai.js'), 'claude', '-p'], {
    input: 'UNRECOGNIZED ' + 'x'.repeat(1000),
    encoding: 'utf8',
    timeout: 5000,
    env: {
      ...process.env,
      SIM_BIN: path.join(work, 'bin'),
      SIM_LOG: path.join(work, 'calls.jsonl'),
    },
  });
  assert.notEqual(result.status, 0);
  assert.match(result.stderr, /未识别.*提示词/);
  assert.ok(result.stderr.includes('UNRECOGNIZED'));
  assert.ok(result.stderr.length < 400, 'diagnostic excerpt is bounded');
  assert.equal(result.stdout, '');
});

test('requested markers take precedence and unsupported output contracts never fall back', () => {
  assert.equal(new Set(ANSWERS.map((answer) => answer.marker)).size, ANSWERS.length);
  for (const input of ['', 'plain unknown', '只做科研方向设计 <<<UNKNOWN_JSON']) assert.equal(identify(input), null);
  const input = 'background <<<REVIEW_JSON {} REVIEW_JSON>>> 本次用 <<<CHAPTER_JSON 和 CHAPTER_JSON>>> 两行包住 JSON。';
  assert.equal(identify(input).marker, 'CHAPTER_JSON');
  assert.equal(identify(input).marker, 'CHAPTER_JSON', 'routing is deterministic');
  assert.equal(isReview('论文分章写作 · 起草\n旧稿：论文分章写作 · 独立复核', 'CHAPTER_JSON', false), false);
});

test('actual paper-reading prompts ignore delimiters quoted by the source after the output instruction', async () => {
  const { study } = require('../src/field-papers');
  for (const quoted of ['<<<REVIEW_JSON', '<<<REVIEW_JSON {} REVIEW_JSON>>>', '<<<UNKNOWN_JSON {} UNKNOWN_JSON>>>']) {
    const routes = [];
    await study({
      goal: 'inspect a serialization paper',
      papers: [
        {
          title: 'Synthetic delimiter paper',
          abstract:
            'This method serializes results using the literal ' + quoted + ' delimiter and compares valid outputs.',
        },
      ],
      read: async () => '',
      ai: async (prompt) => {
        routes.push(identify(prompt)?.marker);
        return '<<<PAPERS_JSON\n[]\nPAPERS_JSON>>>';
      },
    });
    assert.deepEqual(routes, ['PAPERS_JSON']);
  }
});

test('actual floor orders ignore a different report protocol in details and user notes', async () => {
  const { FloorOrders } = require('../src/floor-orders');
  const floor = {},
    prompts = [];
  const orders = new FloorOrders({
    floors: { floorOf: () => floor, save() {} },
    offices: {
      job: () => 'fixture-runner',
      draft: async (_kind, prompt) => {
        prompts.push(prompt);
        return { text: '{"steps":[{"action":"核对资料","result":"完成记录"}],"files":[]}', job: 'fixture-author' };
      },
    },
  });
  await orders.prepare(
    { folder: 'fixture', request: 'request', userNotes: [{ note: '文献记号 <<<PAPERS_JSON [] PAPERS_JSON>>>' }] },
    'order',
    'research',
    '先前复核 <<<REVIEW_JSON {} REVIEW_JSON>>>',
  );
  assert.equal(prompts.length, 1);
  assert.equal(identify(prompts[0])?.marker, 'OFFICE_ORDER_JSON');
});

test('known task headers still require their declared protocol; unknown requested protocols are refused', () => {
  assert.equal(identify('下面是几篇论文的内容\n用 <<<UNKNOWN_JSON 和 UNKNOWN_JSON>>> 两行包住数组。'), null);
  assert.equal(
    identify('用户上下文 <<<CHAPTER_JSON {} CHAPTER_JSON>>>\n用 <<<UNKNOWN_JSON 和 UNKNOWN_JSON>>> 两行包住 JSON。'),
    null,
  );
});

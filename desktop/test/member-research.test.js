'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Documents } = require('../src/documents');
const dr = require('../src/deep-research');
const { floorSteps } = require('../src/floor-steps');
const { checkedOptions } = require('./survey-fixture');

const question = '比较两种降落轨迹的实验设置和可复现性';
const source = 'https://arxiv.org/abs/2501.01234';
const quote = '方法甲偏重速度，方法乙偏重稳定性';
const text = '# 两项降落轨迹对照\n研究发现两组实验的控制条件不同，不能直接从平均结果推断所有轨迹都有同等稳定性。\n'
  + '[论文](' + source + ') 和补充原文 https://flight.example.org/methods 。\n联系 author@flight.example。';

function survey(t, deep = () => ({ member: true, question })) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'member-research-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const project = path.join(dir, 'project');
  const log = { deep: 0, fields: [], prompts: [], saves: [], deliveries: [] };
  const deps = {
    dir: path.join(dir, 'documents'), changed: s => log.saves.push([s.status, s.deep?.status]),
    deepResearch: () => { log.deep++; return deep(); },
    fieldReview: async (_s, report) => { log.fields.push(report); return { offline: true }; },
    who: () => ({ maker: 'codex', checker: 'claude' }), manager: { context: () => '' }, context: () => '',
    surveyTexts: async () => ({ S1: quote }),
    runAI: async (provider, prompt) => {
      log.prompts.push(prompt);
      const doc = provider === 'codex'
        ? { options: [{ title: '甲', tradeoff: '快' }, { title: '乙', tradeoff: '稳' }], chosen: '乙', reason: '对照', sources: [source] }
        : { pass: true, note: '按出处逐项核对', checks: checkedOptions(['甲', '乙'], quote) };
      return { output: '<<<DOCUMENT_JSON\n' + JSON.stringify(doc) + '\nDOCUMENT_JSON>>>' };
    },
    publish: async s => log.deliveries.push(s.handoff),
  };
  const docs = new Documents(deps);
  docs.create(project, 'survey1', 'survey', question);
  return { docs, deps, log, project };
}
const steps = s => floorSteps({ template: 'survey', rooms: [{ id: 'survey1', document: s }] }).steps;

test('member mode releases the worker, survives reopen, and requires report text for the correct project', async t => {
  const { docs, deps, log, project } = survey(t);
  await docs.start('survey1');
  const waiting = docs.get('survey1');
  assert.deepEqual([waiting.status, waiting.deep.status, waiting.deep.by, waiting.deep.question],
    ['waiting', 'waiting', 'gemini-member', question]);
  assert.equal(docs.running(), false);
  assert.equal(steps(waiting)[0].state, 'doing');
  assert.equal(steps(waiting)[1].state, 'todo');
  const reopened = new Documents(deps);
  const saves = log.saves.length;
  await reopened.restore(project, 'survey1', 'survey');
  await reopened.start('survey1');
  assert.equal(log.saves.length, saves);
  assert.equal(log.deep, 1);
  assert.equal(log.fields.length, 0);
  assert.equal(log.prompts.length, 0);
  assert.throws(() => reopened.acceptMemberReport(project + '-other', 'survey1', text), { status: 404 });
  assert.throws(() => reopened.skipMemberReport(project + '-other', 'survey1'), { status: 404 });
  assert.throws(() => reopened.acceptMemberReport(project, 'survey1', question), /剪贴板里还是课题/);
  for (const invalid of [null, '', source, '[打开报告](' + source + ')', text.repeat(Math.ceil(dr.MEMBER_REPORT_LIMIT / text.length) + 1),
    text + ' https://example.org/download?access_token=example-credential']) {
    assert.throws(() => reopened.acceptMemberReport(project, 'survey1', invalid), { status: 400 });
  }
  assert.deepEqual(reopened.get('survey1'), waiting);
  const answer = reopened.acceptMemberReport(project, 'survey1', text);
  assert.equal(answer.deep.status, 'done');
  assert.equal(answer.status, 'running');
  assert.equal(answer.deep.by, 'gemini-member');
  assert.ok(!JSON.stringify(answer).includes('平均结果'));
  assert.equal(answer.deep.source, 'clipboard');
  assert.deepEqual(answer.deep.links, [source, 'https://flight.example.org/methods']);
  assert.equal(fs.readFileSync(answer.deep.file, 'utf8'), text);
  if (process.platform !== 'win32') assert.equal(fs.statSync(answer.deep.file).mode & 0o777, 0o600);
  assert.throws(() => reopened.acceptMemberReport(project, 'survey1', text), { status: 409 });
  assert.throws(() => reopened.skipMemberReport(project, 'survey1'), { status: 409 });
  await reopened.start('survey1');
  assert.equal(reopened.get('survey1').status, 'done');
  assert.deepEqual(log.fields.map(x => [x.by, x.links]), [['gemini-member', [source]]]);
  assert.match(log.fields[0].text, /不能直接从平均结果推断/);
  assert.doesNotMatch(log.fields[0].text, /author@flight/);
  assert.match(log.prompts[0], /Gemini Deep Research（用户提供的会员报告）/);
  assert.doesNotMatch(log.prompts[1], /Gemini Deep Research（用户提供的会员报告）/);
  assert.equal(log.deliveries.length, 1);
  assert.deepEqual(fs.readdirSync(path.dirname(answer.deep.file)), [path.basename(answer.deep.file)]);
});

test('an authorized browser delivers its own linked report after reconnect, independent of the active worker', async t => {
  const { docs, deps, log, project } = survey(t, () => ({ member: true, question, memberState: 'connect', reason: '请连接浏览器扩展', memberJob: 'current' }));
  await docs.start('survey1');
  assert.match(steps(docs.get('survey1'))[0].name, /连接/);
  assert.equal(docs.get('survey1').deep.job, 'current');
  const restarted = new Documents(deps);
  restarted.memberProgress(project, 'survey1', 'blocked', '请在网页上确认');
  const n = log.saves.length;
  restarted.memberProgress(project, 'survey1', 'blocked', '请在网页上确认');
  assert.equal(n, log.saves.length);
  assert.equal(steps(restarted.get('survey1'))[0].state, 'wait');
  assert.throws(() => restarted.memberProgress('other', 'survey1', 'running'), { status: 404 });
  restarted.memberProgress(project, 'survey1', 'running');
  assert.equal(restarted.get('survey1').deep.reason, undefined);
  assert.equal(steps(restarted.get('survey1'))[0].state, 'doing');
  const doi = 'https://doi.org/10.5555/flight(12)';
  const html = '研究发现两组实验的控制条件不同，不能直接从平均结果推断所有轨迹都有同等稳定性。[1]';
  assert.throws(() => restarted.memberProgress(project, 'survey1', 'blocked', '旧对话', 'stale'), { status: 409 });
  assert.throws(() => restarted.acceptMemberReport(project, 'survey1', html, { source: 'extension', jobId: 'stale' }), { status: 409 });
  assert.throws(() => restarted.acceptMemberReport(project, 'survey1', html, { source: 'extension' }), { status: 409 });
  assert.equal(restarted.get('survey1').deep.status, 'waiting');
  const answer = restarted.acceptMemberReport(project, 'survey1', html, {
    source: 'extension', jobId: 'current', links: [doi, doi, 'https://gitlab.com/example/flight', 'https://flight.internal/data', 'file:///etc/private', 'https://127.0.0.1/test', 'https://example.org/?access_token=fake'],
  });
  assert.equal(answer.deep.source, 'extension');
  assert.equal(restarted.get('survey1').deep.job, 'current');
  assert.deepEqual(answer.deep.links, [doi, 'https://gitlab.com/example/flight']);
  assert.match(steps(answer)[0].name, /扩展已取回/);
  assert.throws(() => restarted.memberProgress(project, 'survey1', 'blocked', '迟到的消息'), { status: 409 });
  assert.throws(() => restarted.acceptMemberReport(project, 'survey1', html, { source: 'extension' }), { status: 409 });
  await restarted.start('survey1');
  assert.equal(restarted.get('survey1').status, 'done');
  assert.equal(log.fields[0].source, 'extension');
  assert.deepEqual(log.fields[0].links, [doi]);
  assert.match(log.prompts[0], /Gemini Deep Research（会员浏览器扩展）/);
  assert.ok(log.prompts[0].includes(doi));
  assert.equal(log.deep, 1);
  assert.equal(log.deliveries.length, 1);
});

test('a job attached after the membership wait survives restart and permits manual recovery for that job', async t => {
  const { docs, deps, project } = survey(t);
  await docs.start('survey1');
  docs.memberProgress(project, 'survey1', 'running', '', 'assigned-after-wait');
  const restarted = new Documents(deps);
  assert.equal(restarted.get('survey1').deep.job, 'assigned-after-wait');
  assert.throws(() => restarted.acceptMemberReport(project, 'survey1', text, { jobId: 'old' }), { status: 409 });
  const result = restarted.acceptMemberReport(project, 'survey1', text, { jobId: 'assigned-after-wait' });
  assert.equal(result.deep.job, 'assigned-after-wait');
  assert.equal(result.deep.source, 'clipboard');
  await restarted.start('survey1');
});

test('an answer delivered during the waiting notification resumes once after the active drive releases', async t => {
  const { docs, deps, log, project } = survey(t);
  const saved = deps.changed;
  docs.changed = s => {
    saved(s);
    if (s.deep?.status === 'waiting') docs.skipMemberReport(project, 'survey1');
  };
  await docs.start('survey1');
  await docs.start('survey1');
  const final = docs.get('survey1');
  assert.equal(final.deep.status, 'none');
  assert.equal(final.deep.skipped, true);
  assert.equal(final.deep.by, 'gemini-member');
  assert.equal(final.status, 'done');
  assert.equal(log.deep, 1);
  assert.deepEqual(log.fields, [null]);
  assert.equal(log.prompts.length, 2);
  assert.equal(log.deliveries.length, 1);
  assert.match(steps(final)[0].name, /你已跳过/);
  assert.throws(() => docs.acceptMemberReport(project, 'survey1', text), { status: 409 });
  assert.equal(fs.existsSync(path.join(deps.dir, 'member-reports')), false);
});

test('explicit papers-only preference searches without waiting for membership', async t => {
  const { docs, log } = survey(t, () => ({ by: null, papersOnly: true }));
  await docs.start('survey1');
  const final = docs.get('survey1');
  assert.equal(final.status, 'done');
  assert.equal(final.deep.papersOnly, true);
  assert.equal(steps(final)[0].name, '按设置直接检索论文');
  assert.deepEqual(log.fields, [null]);
});

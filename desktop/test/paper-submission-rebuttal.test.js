'use strict';
const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const submission = require('../src/paper-submission'),
  rebuttal = require('../src/paper-rebuttal'),
  work = require('../src/paper-work');
const { AcademicProviderRegistry } = require('../src/survey-providers');
const { assertArchiveClean } = require('../src/redaction');
const candidate = {
  name: 'Example Journal',
  issn: '2045-2322',
  publisher: 'Example Press',
  apc: 'USD 800',
  selfCitation: 20,
};
const at = Date.parse('2026-12-08T06:00:00Z'),
  mockKey = 'test-wos-value-for-offline-check';
function registryFixture(hasKey = true) {
  const requests = [];
  const secrets = { has: (k) => hasKey && k === 'academic-wos', get: () => mockKey };
  const fetchImpl = async (value, init) => {
    const u = new URL(value);
    requests.push({
      host: u.host,
      pathname: u.pathname,
      query: u.searchParams.get('q'),
      key: new Headers(init.headers).get('x-apikey'),
    });
    if (u.host === 'doaj.org')
      return Response.json({ results: [{ bibjson: { title: candidate.name, pissn: candidate.issn } }] });
    if (u.host === 'api.crossref.org')
      return Response.json({ message: { title: candidate.name, ISSN: [candidate.issn] } });
    if (u.host === 'api.clarivate.com')
      return Response.json({
        metadata: { total: 1 },
        hits: [
          {
            title: 'An indexed article',
            identifiers: { doi: '10.1234/linked' },
            source: { publishYear: '2026', sourceTitle: candidate.name },
          },
        ],
      });
    throw Error('Unexpected provider');
  };
  const registry = new AcademicProviderRegistry({ secrets, fetchImpl, now: () => at, sleep: async () => {} });
  return { registry, requests, secrets, fetchImpl };
}
function document() {
  return {
    request: 'manuscript',
    folder: '/home/team/private-lab',
    goal: 'Evaluation under drift',
    paper: {
      title: 'Evaluation under drift',
      format: 'nature',
      bundle: { revision: 'submission' },
      sections: [
        { id: 'method', title: 'Methods', body: 'Opening\nPrior comparison.\nEnd.' },
        { id: 'discussion', title: 'Discussion', body: 'Limitations.' },
      ],
      evidence: {
        facts: { F1: 'Observed accuracy was 0.72.', F2: 'Target accuracy 0.99.', F3: 'Unverified 1.00.' },
        factInfo: {
          F1: { type: 'measurement', origin: 'machine' },
          F2: { type: 'threshold' },
          F3: { type: 'measurement', origin: 'takeover' },
        },
        sources: ['Lee et al., Example Journal, distribution shift.', 'A bibliography-only record.'],
        texts: { S1: 'Full text of the related article.' },
      },
      aiDisclosure: {
        manualEntries: [
          {
            category: 'writing_rewrite',
            tool: 'Example Editor',
            vendor: 'Example',
            version: 'vA',
            affected: ['Discussion'],
            dateRange: 'December',
            summary: 'Rephrased sentences',
            humanVerification: 'Author checked each change.',
            privacyConfirmed: true,
          },
        ],
      },
    },
  };
}
test('真实学术库适配器按 ISSN 留存双时点结果，区分元数据、索引与官方 On Hold', async () => {
  const { registry, requests } = registryFixture();
  const first = await submission.auditJournals([candidate], { registry, now: () => at });
  const check = first[0].checks.planning;
  assert.deepEqual(
    requests.map((x) => x.host),
    ['doaj.org', 'api.crossref.org', 'api.clarivate.com']
  );
  assert.equal(requests[2].key, mockKey);
  assert.equal(requests[2].query, 'IS=(2045-2322)');
  assert.deepEqual(
    check.sources.map((x) => x.indexed),
    [true, null, null]
  );
  assert.equal(check.sources[1].title, candidate.name);
  assert.ok(check.sources[2].note);
  assert.equal(check.at, new Date(at).toISOString());
  assert.ok(!check.alerts.some((a) => a.includes('20%')));
  const [row] = await submission.auditJournals(
    [
      {
        ...candidate,
        selfCitation: 20.1,
        institutionChecked: true,
        unitPolicy: 'Unit circular sec. B',
        tier: '第二梯队',
        wosStatus: 'on-hold',
        wosSource: 'Master Journal List · Dec 9',
        promisedAcceptanceDays: 14,
        observations: '邮箱收稿；虚假IF；录用后突发收费。',
        diligence: { peerReview: true },
      },
    ],
    { registry, now: () => at + 86400000, previous: first, stage: 'preSubmit' }
  );
  assert.equal(row.history.length, 2);
  assert.deepEqual(row.checks.planning, check);
  assert.equal(row.checks.preSubmit.at, new Date(at + 86400000).toISOString());
  assert.equal(row.checks.preSubmit.diligence.peerReview, true);
  assert.equal(row.tier, '第二梯队');
  for (const alert of [...Object.values(submission.flags), '自引率超过 20%'])
    assert.ok(row.alerts.includes(alert), alert);
  assert.match(row.alerts.join(), /On Hold/);
  assert.doesNotMatch(JSON.stringify(row), new RegExp(mockKey));
  assert.match(submission.policyNotice, /本单位最新现行红头文件目录与报销政策/);
});
test('离线、未配密钥和未命中各自保留；候选数量、重复 ISSN 和无出处人工认定受检', async () => {
  const { registry, requests } = registryFixture(false);
  const [r] = await submission.auditJournals([candidate], { registry });
  assert.equal(requests.length, 2);
  assert.equal(r.checks.planning.sources[2].status, 'unconfigured');
  const offline = {
    listStatus: () => [],
    lookupIssn: async (id) => {
      if (id === 'crossref') throw Error('offline');
      return { indexed: false };
    },
  };
  const [unchecked] = await submission.auditJournals(
    [{ ...candidate, promisedAcceptanceDays: 15, observations: '未发现虚假IF。' }],
    { registry: offline }
  );
  assert.equal(unchecked.checks.planning.sources[0].indexed, false);
  assert.deepEqual(unchecked.checks.planning.sources[1], { id: 'crossref', status: 'unavailable', indexed: null });
  assert.equal(unchecked.redFlags.rapidAcceptance, false);
  assert.equal(unchecked.redFlags.fakeImpactFactor, false);
  for (const rows of [
    [],
    Array(6).fill(candidate),
    [candidate, candidate],
    [{ ...candidate, issn: '1234-5670' }],
    [{ ...candidate, selfCitation: -1 }],
    [{ ...candidate, wosStatus: 'on-hold' }],
  ])
    await assert.rejects(submission.auditJournals(rows, { registry: offline }));
  const ac = new AbortController();
  ac.abort();
  await assert.rejects(submission.auditJournals([candidate], { registry: offline, signal: ac.signal }), {
    name: 'AbortError',
  });
});
test('预印本逐项核对专利、双盲及 DOI 的两个披露位置', () => {
  const p = {
    status: 'posted',
    patentPlanned: true,
    blindPolicy: 'restricted',
    doi: 'https://doi.org/10.1234/my-preprint',
    letterDisclosed: true,
  };
  assert.deepEqual(
    submission.checkPreprintConflicts(p).checks.map((c) => c.status),
    ['risk', 'risk', 'risk']
  );
  const ok = submission.checkPreprintConflicts({
    ...p,
    patentPlanned: false,
    blindPolicy: 'permitted',
    formDisclosed: true,
  });
  assert.throws(() => submission.checkPreprintConflicts({ status: 'none', doi: ok.doi }), /不一致/);
  assert.equal(ok.doi, '10.1234/my-preprint');
  assert.ok(ok.checks.every((c) => c.status === 'checked'));
  assert.ok(submission.checkPreprintConflicts({ status: 'none' }).checks.every((c) => c.status === 'na'));
  assert.ok(submission.checkPreprintConflicts({}).checks.every((c) => c.status === 'needs_human'));
  assert.throws(() => submission.checkPreprintConflicts({ ...p, doi: 'not a DOI' }));
});
test('中英投稿信结合五要素、已读来源、正式伦理号及对应期刊 AI 路由；作者确认须显式提供', () => {
  const s = document(),
    rooms = [
      {
        compliance: {
          involvesHuman: true,
          ethics: { isFormalApproval: true, committee: 'Board', approvalNumber: 'BOARD-AX', protocolVersion: 'A' },
        },
      },
      { compliance: { involvesAnimal: true, ethics: { approvalNumber: 'NOT-FORMAL' } } },
    ];
  for (const language of ['en', 'zh']) {
    const input = {
      venueId: 'nature-flagship',
      language,
      articleType: 'Article',
      fit: 'Directly relevant to this readership.',
      references: ['S1', 'Smith, selected by the author.'],
      interests: 'None declared by the authors.',
      preprint: { status: 'posted', doi: '10.1234/posted' },
      reviewerNote: 'Expert in drift.',
      explicitFinding: 'Confirmed external replication.',
    };
    const l = submission.coverLetter(s, input, { rooms });
    assert.equal(l.elements.length, 5);
    assert.deepEqual(l.factIds, ['F1']);
    for (const txt of [
      'Evaluation under drift',
      '0.72',
      'readership',
      'Lee et al.',
      'Smith',
      'BOARD-AX',
      'Example Editor',
      '10.1234/posted',
      'Expert in drift',
      'Confirmed external replication',
    ])
      assert.ok(l.text.includes(txt), txt);
    assert.doesNotMatch(l.text, /NOT-FORMAL|0\.99|1\.00/);
    assert.ok(l.wordCount > 0);
    assert.match(l.text, /Authors to confirm|待作者确认/);
    const long = submission.coverLetter(
      s,
      {
        ...input,
        fit: language === 'en' ? 'measurement '.repeat(400) : '测'.repeat(650),
        originalityConfirmed: true,
      },
      { rooms }
    );
    assert.ok(long.wordCount > long.limit);
    assert.ok(long.warnings.length);
    assert.match(long.text, /authors confirm|作者已确认/);
  }
  for (const bad of [
    { factIds: ['F2'] },
    { factIds: ['F3'] },
    { references: ['S2'] },
    { references: ['a', 'b', 'c'] },
  ])
    assert.throws(() => submission.coverLetter(s, { venueId: 'nature-flagship', ...bad }));
  const l = submission.coverLetter(s, {
    venueId: 'neurips',
    language: 'en',
    factIds: [],
    fit: 'Check /home/team/private-lab and research-owner@lab.example api_key=secret-test',
  });
  assert.match(l.text, /Verified main finding needed/);
  assert.doesNotMatch(l.text, /private-lab|research-owner|secret-test/);
  assertArchiveClean(new Map([['letter.md', l.text]]));
  s.paper.anonymous = true;
  s.paper.authorNames = ['Hidden Author'];
  const blind = submission.coverLetter(s, {
    venueId: 'nature-flagship',
    fit: 'Hidden Author reviewed the manuscript.',
  });
  assert.doesNotMatch(blind.text, /Hidden Author/);
});
test('完整保留长评论和空白，拆出独立编号；边缘分的核心问题优先派单', () => {
  const long = 'Please clarify the selection criteria. ' + 'context '.repeat(130) + ' end.';
  const a = '1. Could you compare the controls? Why omit the ablation?',
    raw = 'Reviewer 1 (score: 6):\r\n1. ' + long + '\r\nReviewer 2 (score: 4):\r\n' + a + '  \r\n';
  const s = document(),
    r = work.planRebuttal(s, raw, { venueId: 'neurips' });
  assert.equal(r.originalText, raw);
  assert.equal(r.items[0].comment, '1. ' + long);
  assert.equal(r.items[1].comment, a + '  ');
  assert.deepEqual(
    r.items[1].subItems.map((x) => x.id),
    ['R2-Q1a', 'R2-Q1b']
  );
  assert.equal(r.items[0].priority, 'normal');
  assert.equal(r.items[1].priority, 'high');
  assert.equal(rebuttal.routeItems(s)[0].id, 'R2-Q1a');
  const standalone = rebuttal.splitReviewerComments(
    '[R1]\nOverall rating: 4/6\nWeakness 1: Please add an experiment.\nWeakness 2: Explain the notation.',
    { venueId: 'neurips' }
  );
  assert.equal(standalone.length, 2);
  assert.equal(standalone[0].priority, 'high');
  assert.equal(standalone[0].score, '4');
  work.updateRebuttalItem(s, 'R2-Q1a', { status: 'in_progress', tickets: ['ticket-A'] });
  assert.equal(rebuttal.routeItems(s)[0].id, 'R2-Q1b');
  work.planRebuttal(s, raw, { venueId: 'neurips', reviewers: { R2: '5' } });
  assert.equal(r.items[1].priority, 'normal');
  work.planRebuttal(s, raw);
  assert.equal(s.paper.rebuttal.items[1].score, '5');
  assert.deepEqual(r.items[1].subItems[0].tickets, ['ticket-A']);
  const multi = document();
  work.planRebuttal(multi, 'Please compare the experiment with a cited reference.');
  work.updateRebuttalItem(multi, 'R1', { tickets: ['t'], sentActions: ['research:补实验'] });
  assert.deepEqual(rebuttal.routeItems(multi)[0].actions, ['survey:补文献对比']);
  work.planRebuttal(
    s,
    'R1/Q1: Please justify the method and report the baseline.\nR2/Q1: Please cite the reference.'
  );
  assert.equal(s.paper.rebuttal.history[0].originalText, raw);
  assert.equal(s.paper.rebuttal.items[0].subItems.length, 2);
  assert.equal(s.paper.rebuttal.items[1].reviewer, 'R2');
});
test('立场、编辑取舍和逐行修订摘录均可独立核对，透明评议仅扫作者回复', () => {
  const s = document();
  const a = '1. Please report the ablation? Why expand the discussion?';
  work.planRebuttal(s, 'Reviewer 1:\n' + a + '\nReviewer 2:\n1. Please shorten the discussion.', {
    venueId: 'nature-flagship',
    reviewers: { R1: 'borderline reject' },
  });
  s.paper.sections[0].body = 'Opening\nNew comparison.\nEnd.';
  work.updateRebuttalItem(s, 'R1-Q1a', {
    stance: 'agree',
    response: 'We added a controlled comparison.',
    sectionIndex: 0,
    sectionRef: 'Methods §B',
    revisionKind: 'experiment',
    conflictWith: 'R2',
    decision: 'Retain the controlled comparison.',
    rationale: 'It explains the design.',
  });
  work.updateRebuttalItem(s, 'R1-Q1b', {
    stance: 'partial',
    response: 'The reviewer clearly failed to read our note.',
    sectionRef: 'Discussion §A',
  });
  assert.throws(() =>
    work.updateRebuttalItem(s, 'R2', { conflictWith: 'R2', decision: 'reject', rationale: 'duplicate' })
  );
  const l = work.rebuttalLetter(s);
  assert.ok(l.transparent);
  assert.deepEqual(l.missing, ['R2']);
  assert.equal(l.warnings.length, 1);
  assert.match(l.warnings[0], /R1-Q1b/);
  for (const txt of [
    a,
    'Response: We agree.',
    'We agree in part.',
    'Executive Summary of Major Revisions',
    'Experiments',
    'original lines 2 / revised lines 2',
    'Prior comparison.',
    'New comparison.',
    'Retain the controlled comparison.',
  ])
    assert.ok(l.text.includes(txt), txt);
  assert.equal(l.summary.length, 1);
  assert.match(l.conflictCoverLetter, /R1-Q1a \/ R2/);
  assert.match(l.markedDiff, /@@ -2,1 \+2,1 @@\n- Prior comparison\.\n\+ New comparison\./);
  assert.equal(s.paper.rebuttal.items[0].subItems[0].diffExcerpt.beforeExcerpt, 'Prior comparison.');
  const response = l.responses.find((q) => q.id === 'R1-Q1a');
  assert.equal(response.stance, 'agree');
  assert.equal(response.afterExcerpt, 'New comparison.');
  assert.match(response.sectionRef, /original lines 2/);
  work.updateRebuttalItem(s, 'R1-Q1b', {
    stance: 'respectful_disagree',
    response: 'We retain the scope to match the design.',
  });
  assert.equal(s.paper.rebuttal.letter, undefined);
  assert.equal(work.rebuttalLetter(s).warnings.length, 0);
});
test('相隔的两处修改须选具体区块，章节增删与旧项目 previousBody 都能生成可追踪对照', () => {
  const s = document();
  s.paper.sections[0].body = 'A\nfirst\nB\nsecond\nC';
  work.planRebuttal(s, 'Please clarify the second condition.');
  s.paper.sections[0].body = 'A\nupdated first\nB\nupdated second\nC';
  s.paper.sections.splice(1, 1);
  s.paper.sections.unshift({ title: 'New abstract', body: 'Additional context.' });
  work.updateRebuttalItem(s, 'R1', {
    sectionIndex: 1,
    sectionRef: 'Methods §C',
    response: 'We clarified the second condition.',
    stance: 'agree',
    revisionKind: 'structure',
  });
  let letter = work.rebuttalLetter(s);
  assert.deepEqual(letter.missingDetails, ['R1']);
  assert.match(letter.text, /Select the revision hunk/);
  work.updateRebuttalItem(s, 'R1', { diffIndex: 1 });
  letter = work.rebuttalLetter(s);
  assert.deepEqual(letter.missingDetails, []);
  assert.match(letter.text, /original lines 4 \/ revised lines 4/);
  s.paper.sections[1].body = s.paper.sections[1].body.replace('updated second', 'An unrelated edit.');
  assert.ok(work.rebuttalLetter(s).missingDetails.includes('R1'));
  assert.equal(work.rebuttalLetter(s).responses[0].afterExcerpt, null);
  for (const t of ['+ Additional context.', '- Limitations.', '+ updated first'])
    assert.ok(letter.markedDiff.includes(t));
  const old = {
    paper: {
      sections: [{ title: 'Methods', previousBody: 'Before', body: 'After' }],
      rebuttal: { items: [{ id: 'R1', comment: 'Please clarify.', status: 'pending' }] },
    },
  };
  work.updateRebuttalItem(old, 'R1', { response: 'Clarified.', status: 'done', tickets: ['t', 1] });
  assert.deepEqual(old.paper.rebuttal.items[0].tickets, ['t']);
  const legacy = work.rebuttalLetter(old);
  assert.deepEqual(legacy.missing, []);
  assert.ok(legacy.text.includes('Clarified.'));
  assert.match(legacy.markedDiff, /- Before\n\+ After/);
  const repeated = document();
  repeated.paper.sections = [{ title: 'Repeated', body: 'A\nold\nB\nold\nC' }];
  work.planRebuttal(repeated, 'Please clarify the second item.');
  repeated.paper.sections[0].body = 'A\nnew\nB\nnew\nC';
  work.updateRebuttalItem(repeated, 'R1', { sectionIndex: 0, diffIndex: 1, stance: 'agree', response: 'Changed.' });
  assert.match(work.rebuttalLetter(repeated).responses[0].sectionRef, /original lines 4/);
  const equal = rebuttal.lineDiff('A', 'A');
  assert.deepEqual(equal, []);
  assert.equal(rebuttal.lineDiff('A', 'A\nB')[0].afterStart, 2);
});
test('拒稿三路径与申诉凭据门禁，创新度分歧或欠缺出处只能建议改投', () => {
  const fit = submission.triageRejection({
    kind: 'fit',
    reason: '创新度分歧',
    reportsTravel: false,
    unitListed: false,
    downgrade: true,
  });
  assert.deepEqual(
    fit.paths.map((p) => p.id),
    ['resubmit', 'cascade', 'appeal']
  );
  assert.equal(fit.appealAllowed, false);
  assert.equal(
    submission.triageRejection({
      kind: 'fit',
      noveltyOnly: true,
      evidence: [{ kind: 'factual', description: 'Innovation assessment', reference: 'Letter' }],
    }).appealAllowed,
    false
  );
  assert.match(fit.paths[1].text, /未列入/);
  assert.match(fit.paths[2].text, /建议改投/);
  const partial = submission.triageRejection({
    kind: 'quality',
    evidence: [{ kind: 'factual', description: 'Different data.' }],
  });
  assert.equal(partial.appealAllowed, false);
  assert.equal(partial.evidence.length, 1);
  assert.match(partial.paths[0].text, /修复/);
  for (const kind of ['factual', 'conflict', 'procedural'])
    assert.equal(
      submission.triageRejection({
        kind: 'quality',
        evidence: [{ kind, description: 'Documented issue.', reference: 'Decision §C' }],
      }).appealAllowed,
      true
    );
  assert.equal(
    submission.triageRejection({
      kind: 'fit',
      evidence: [{ kind: 'novelty', description: 'Preference', reference: 'Letter' }],
    }).appealAllowed,
    false
  );
});
test('72h 以实际接收时间计时，作者逐项检查、每条 AQ、存档许可和通俗摘要均保留人工状态', () => {
  const init = submission.postAcceptanceChecklist();
  assert.equal(init.deadline, null);
  assert.equal(init.complete, false);
  const v = submission.postAcceptanceChecklist({
    receivedAt: '2026-12-09T23:30:00+08:00',
    queries: [{ question: 'Confirm units.' }],
  });
  assert.equal(v.deadline, '2026-12-12T15:30:00.000Z');
  assert.match(v.redLine, /禁止更改核心数据、结论或作者名单/);
  assert.throws(() => submission.postAcceptanceChecklist({ checks: { queries: true } }, v), /待答复/);
  assert.throws(
    () => submission.postAcceptanceChecklist({ checks: { greenOA: true }, oaVersion: 'VoR' }, v),
    /许可/
  );
  assert.throws(() => submission.postAcceptanceChecklist({ checks: { plainSummary: true } }, v), /通俗摘要/);
  assert.throws(
    () => submission.postAcceptanceChecklist({ queries: [{ question: 'Units?', done: true }] }, v),
    /问题和答复/
  );
  assert.throws(() => submission.postAcceptanceChecklist({ receivedAt: '2026-12-09T23:30:00' }, v), /接收时间/);
  const author = {
    name: 'Example Author',
    affiliation: 'Example Lab',
    email: 'author@example.invalid',
    orcid: '0000-0002-1825-0097',
  };
  assert.throws(() => submission.postAcceptanceChecklist({ authors: [author, author] }, v), /重复/);
  assert.throws(
    () => submission.postAcceptanceChecklist({ authors: [{ ...author, orcid: '0000-0002-1825-0091' }] }, v),
    /校验位/
  );
  const proof = submission.postAcceptanceChecklist(
    {
      authors: [author],
      fundingRef: 'Grant A',
      checks: Object.fromEntries(Object.keys(submission.proofItems).map((k) => [k, true])),
      queries: [{ question: 'Confirm units.', answer: 'Milliseconds, checked in Table A.', done: true }],
      oaVersion: 'Post-print',
      permission: 'Licence §C, after embargo.',
      plainSummary: 'The method tests robustness.',
    },
    v
  );
  assert.equal(proof.complete, true);
  assert.equal(proof.deadline, v.deadline);
  assert.equal(proof.queries[0].done, true);
  assert.equal(proof.oaVersion, 'Post-print');
});
test('真实写作楼层五项动作保存及重读项目状态，只导出当前稿的脱敏本地文件', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'submission-floor-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const handlers = {},
    opened = [],
    { secrets, fetchImpl, requests } = registryFixture(false);
  let folder = path.join(dir, 'current'),
    delayNextAudit;
  fs.mkdirSync(folder);
  const app = require('../src/floor-actions').register({
    dataDir: dir,
    handle: (k, fn) => (handlers[k] = fn),
    projectInfo: () => ({ folder }),
    credentials: secrets,
    fetcher: async (...args) => {
      if (delayNextAudit) {
        const gate = delayNextAudit;
        delayNextAudit = null;
        gate.started.resolve();
        await gate.release.promise;
      }
      return fetchImpl(...args);
    },
    agents: () => [],
    send() {},
    notify() {},
    openArtifact: async (d) => opened.push(d),
    settings: { roles: {}, projects: [], notesVault: () => null },
  });
  const [floor] = app.floors.add(folder, [{ template: 'writing' }]);
  app.floors.assign(folder, floor, 'ms');
  app.documents.create(folder, 'ms', 'writing', '研究论文', { format: 'nature' });
  const s = app.documents.get('ms');
  Object.assign(s.paper, document().paper);
  app.documents.save(s);
  const call = (action, input) => handlers['floors:document']('ms', action, input);
  let state = await call('journal-audit', {
    stage: 'planning',
    candidates: [candidate],
    venueId: 'nature-flagship',
    preprint: { status: 'none' },
  });
  assert.equal(state.paper.submission.journals[0].checks.planning.sources[0].indexed, true);
  assert.ok(state.submissionOptions.venues.length);
  state = await call('cover-letter', {
    language: 'en',
    venueId: 'nature-flagship',
    references: ['S1'],
    fit: 'Contact private-person@example.invalid api_key=unshared-value',
    export: true,
  });
  const cover = fs.readFileSync(path.join(opened[0], 'cover-letter-en.md'), 'utf8');
  assert.match(cover, /Observed accuracy was 0.72/);
  assert.doesNotMatch(cover, /private-person|unshared-value/);
  await call('plan-rebuttal', {
    text: 'Reviewer 1:\n1. Please report the comparison.\nReviewer 2:\n1. Remove the comparison.',
    venueId: 'nature-flagship',
  });
  const revised = app.documents.get('ms');
  revised.paper.sections[0].body = 'Opening\nNew outcome.\nEnd.';
  app.documents.save(revised);
  await call('rebuttal-response', {
    id: 'R1',
    stance: 'agree',
    response: 'Updated the measurement.',
    sectionIndex: 0,
    revisionKind: 'experiment',
    conflictWith: 'R2',
    decision: 'Retain the evidence.',
    rationale: 'The method requires a comparison.',
  });
  await call('rebuttal-diff', {});
  assert.deepEqual(fs.readdirSync(opened[1]).sort(), [
    'marked-diff.md',
    'response-letter.md',
    'revision-cover-letter.md',
  ]);
  assert.match(fs.readFileSync(path.join(opened[1], 'marked-diff.md'), 'utf8'), /\+ New outcome\./);
  await call('rejection-triage', { kind: 'fit' });
  await call('galley-checklist', { receivedAt: '2026-12-09T00:00:00Z', checks: { names: true } });
  state = await call('view');
  assert.ok(state.paper.submission.galley.checks.names);
  assert.equal(state.paper.submission.rejection.appealAllowed, false);
  assert.ok(state.paper.submission.coverLetter.text);
  assert.deepEqual(
    requests.map((c) => c.host),
    ['doaj.org', 'api.crossref.org']
  );
  assert.equal(opened.length, 2);
  const gate = { started: Promise.withResolvers(), release: Promise.withResolvers() };
  delayNextAudit = gate;
  const audit = call('journal-audit', { stage: 'preSubmit', candidates: [candidate] });
  await gate.started.promise;
  try {
    await call('rejection-triage', { kind: 'quality', reason: 'New decision while audit was open.' });
  } finally {
    gate.release.resolve();
  }
  await assert.rejects(audit, /投稿资料已更新/);
  assert.equal((await call('view')).paper.submission.rejection.kind, 'quality');
  assert.equal((await call('view')).paper.submission.journals[0].checks.preSubmit, undefined);
  folder = path.join(dir, 'other');
  fs.mkdirSync(folder);
  await assert.rejects(call('view'));
});

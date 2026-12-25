'use strict';
const { venues } = require('./data/review-rubrics.json');
const disclosure = require('./ai-disclosure');
const { validateCompliance } = require('./research-compliance');
const { cleanText } = require('./research-design-export');
const { assertArchiveClean } = require('./redaction');
const policyNotice = '原中科院期刊分区表已停更，请以本单位最新现行红头文件目录与报销政策为准。';
const diligence = {
  peerReview: '已核对同行评议流程',
  editors: '已独立核对编委与出版商身份',
  archive: '已核对收录与长期保存渠道',
  fees: '已核对公开收费、许可与退款条款',
};
const flags = {
  rapidAcceptance: '承诺两周内录用',
  emailOnly: '仅通过邮箱收稿',
  fakeImpactFactor: '虚假影响因子',
  unexpectedFees: '录用后突发收费',
};
const proofItems = {
  names: '逐人核对作者姓名、拼写和次序',
  affiliations: '作者单位及对应关系',
  emails: '通讯邮箱',
  orcid: '逐人核对唯一 ORCID',
  funding: '基金名称与项目号',
  tables: '表格小数点、单位与舍入',
  equations: '公式符号、上下标与正负号',
  figures: '插图清晰度、图序与图注',
  queries: '逐条答复 Author Queries',
  minorOnly: '修正限于排版、拼写及可核实的小错误',
  greenOA: '核对绿色 OA 可存档版本、许可与禁运期',
  plainSummary: '核对通俗摘要草稿',
};
const redLine = '清样限于微创纠错，禁止更改核心数据、结论或作者名单。有实质问题请单独联系编辑。';
const str = (v) => (typeof v === 'string' ? v.trim() : '');
function venue(id) {
  const entry = venues.find((v) => v.id === id);
  if (!entry) throw Error('请选择封板表中的目标刊会');
  return entry;
}
function exportText(s, text, { anonymous = s?.paper?.anonymous } = {}) {
  const p = s?.paper || {},
    extraSensitive = [
      s?.folder,
      ...(anonymous
        ? [
            s?.request,
            ...(p.authorNames || []),
            ...(p.institutions || []),
            ...(p.authorship || []).map((a) => a.name),
          ]
        : []),
    ].filter(Boolean);
  const safe = cleanText(text, { anonymous: !!anonymous, extraSensitive });
  assertArchiveClean(new Map([['draft.md', safe]]));
  return safe;
}
function journalSignals(c) {
  const days =
    c.promisedAcceptanceDays == null || c.promisedAcceptanceDays === '' ? null : Number(c.promisedAcceptanceDays);
  if (days !== null && (!Number.isInteger(days) || days < 1)) throw Error('承诺录用天数须为正整数');
  // Free-text markers describe reported signals. Do not treat a promise of fast peer review as acceptance.
  const notes = str(c.observations)
    .split(/[。；;\n]/)
    .filter((t) => !/(?:没有|并非|排除|未发现|无此|no evidence of|does not)/i.test(t));
  const patterns = {
    rapidAcceptance: /两周(?:内|极速)(?:保证)?录用|guaranteed acceptance within (?:14 days|two weeks)/i,
    emailOnly: /仅?(?:以|通过)?邮箱收稿|email.only submission/i,
    fakeImpactFactor: /虚假\s*(?:IF|影响因子)|fake impact factor/i,
    unexpectedFees: /录用后(?:突发|突然|额外|临时)(?:收费|加收)|unexpected (?:post.acceptance )?fees/i,
  };
  return {
    promisedAcceptanceDays: days,
    redFlags: Object.fromEntries(
      Object.entries(patterns).map(([k, re]) => [
        k,
        c.redFlags?.[k] === true ||
          (k === 'rapidAcceptance' && days !== null && days <= 14) ||
          notes.some((t) => re.test(t)),
      ])
    ),
  };
}
function normalizeJournal(c) {
  if (!c || !str(c.name) || !str(c.publisher)) throw Error('候选期刊须填写刊名与出版商');
  const issn = str(c.issn).toUpperCase();
  if (
    !/^\d{4}-\d{3}[\dX]$/.test(issn) ||
    [...issn.replace('-', '')].reduce((n, ch, i) => n + (ch === 'X' ? 10 : Number(ch)) * (8 - i), 0) % 11
  )
    throw Error('请核对 ISSN 和校验位');
  const selfCitation = c.selfCitation == null || c.selfCitation === '' ? null : Number(c.selfCitation);
  if (selfCitation !== null && (!Number.isFinite(selfCitation) || selfCitation < 0 || selfCitation > 100))
    throw Error('自引率请填 0 至 100 的百分数');
  const wosStatus = c.wosStatus || 'unknown',
    wosSource = str(c.wosSource);
  if (!['unknown', 'on-hold', 'listed'].includes(wosStatus) || (wosStatus !== 'unknown' && !wosSource))
    throw Error('手工核对 WoS 状态须记录来源及日期');
  return {
    wosStatus,
    wosSource,
    tier: str(c.tier),
    diligence: Object.fromEntries(Object.keys(diligence).map((k) => [k, c.diligence?.[k] === true])),
    name: str(c.name),
    publisher: str(c.publisher),
    issn,
    apc: str(c.apc),
    selfCitation,
    institutionChecked: c.institutionChecked === true,
    unitPolicy: str(c.unitPolicy),
    observations: str(c.observations),
    ...journalSignals(c),
  };
}
async function auditJournals(
  candidates,
  { registry, stage = 'planning', previous = [], now = Date.now, signal } = {}
) {
  if (
    !Array.isArray(candidates) ||
    !candidates.length ||
    candidates.length > 5 ||
    !['planning', 'preSubmit'].includes(stage)
  )
    throw Error('请选择 1–5 本候选期刊和核查时点');
  const rows = candidates.map(normalizeJournal);
  if (new Set(rows.map((c) => c.issn)).size !== rows.length) throw Error('相同 ISSN 不应重复登记');
  const wos = registry.listStatus().find((p) => p.id === 'wos-clarivate')?.keyConfigured;
  const prior = new Map(previous.map((c) => [c.issn, c]));
  const output = [];
  for (const c of rows) {
    const sources = [];
    for (const id of ['doaj', 'crossref', 'wos-clarivate']) {
      signal?.throwIfAborted();
      if (id === 'wos-clarivate' && !wos) {
        sources.push({ id, status: 'unconfigured', indexed: null });
        continue;
      }
      try {
        const hit = await registry.lookupIssn(id, c.issn, { signal });
        sources.push({
          id,
          status: 'queried',
          title: hit?.title || null,
          indexed: hit?.indexed ?? null,
          note: hit?.note || null,
          records: hit?.records?.length ?? null,
        });
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error;
        sources.push({ id, status: 'unavailable', indexed: null });
      }
    }
    const alerts = Object.entries(flags)
      .filter(([k]) => c.redFlags[k])
      .map(([, v]) => v);
    if (c.wosStatus === 'on-hold') alerts.push('人工查到 WoS On Hold，请提交前再核对官方目录');
    if (c.selfCitation > 20) alerts.push('自引率超过 20%');
    if (!c.institutionChecked) alerts.push('本单位现行目录和报销政策待核对');
    const at = new Date(now()).toISOString(),
      old = prior.get(c.issn);
    const check = {
      stage,
      at,
      sources,
      alerts: [...alerts],
      wosStatus: c.wosStatus,
      wosSource: c.wosSource,
      institutionChecked: c.institutionChecked,
      unitPolicy: c.unitPolicy,
      diligence: c.diligence,
      observations: c.observations,
    };
    const history = [...(old?.history || []), check],
      checks = { ...old?.checks, [stage]: check };
    output.push({ ...c, alerts, checks, history });
  }
  return output;
}
function checkPreprintConflicts(input = {}) {
  const status = input.status || 'unknown';
  if (!['unknown', 'none', 'planned', 'posted'].includes(status)) throw Error('预印本状态无效');
  const doi = str(input.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, '');
  if (doi && !/^10\.\d{4,9}\/[^\s]+$/i.test(doi)) throw Error('预印本 DOI 格式无效');
  if (status === 'none' && (doi || input.letterDisclosed === true || input.formDisclosed === true))
    throw Error('无预印本与已填写的 DOI 或披露状态不一致');
  const blind = input.blindPolicy || 'unknown';
  if (!['unknown', 'permitted', 'restricted'].includes(blind)) throw Error('匿名期政策无效');
  const relevant = status === 'posted' || status === 'planned';
  const verdict = (key, condition, pending, text) => ({
    key,
    status: status === 'none' ? 'na' : condition ? 'risk' : !relevant || pending ? 'needs_human' : 'checked',
    text,
  });
  const checks = [
    verdict(
      'patent',
      relevant && input.patentPlanned === true,
      typeof input.patentPlanned !== 'boolean',
      '申请专利前公开可能影响新颖性，请核对公开时点。'
    ),
    verdict(
      'anonymousPeriod',
      relevant && blind === 'restricted',
      blind === 'unknown',
      '核对目标刊会当期的发布及匿名自引限制。'
    ),
    verdict(
      'disclosure',
      status === 'posted' && (!doi || input.letterDisclosed !== true || input.formDisclosed !== true),
      status !== 'posted',
      '已发布预印本需在投稿信及表单分别披露 DOI。'
    ),
  ];
  return {
    status,
    doi,
    blindPolicy: blind,
    patentPlanned: typeof input.patentPlanned === 'boolean' ? input.patentPlanned : null,
    letterDisclosed: input.letterDisclosed === true,
    formDisclosed: input.formDisclosed === true,
    checks,
  };
}
function coverLetter(s, input = {}, context = {}) {
  const p = s.paper,
    guide = venue(input.venueId || p.submission?.venueId),
    english = input.language === 'en';
  if (!['en', 'zh'].includes(input.language || 'zh')) throw Error('请选择中英文稿');
  const pick = (zh, en) => (english ? en : zh),
    data = p.evidence || {},
    findings = [];
  const sources =
    input.factIds ??
    Object.keys(data.facts || {})
      .filter((k) => data.factInfo?.[k]?.type === 'measurement' && ['machine', 'manual'].includes(data.factInfo[k].origin))
      .slice(0, 2);
  if (!Array.isArray(sources) || sources.some((id) => typeof id !== 'string'))
    throw Error('请选择有效的实测发现编号');
  for (const id of [...new Set(sources)]) {
    const info = data.factInfo?.[id];
    if (info?.type !== 'measurement' || !['machine', 'manual'].includes(info.origin) || typeof data.facts?.[id] !== 'string')
      throw Error('只能引用已核实的实测发现');
    const source = data.facts[id];
    findings.push(
      english && /[\u3400-\u9fff]/.test(source) ? 'Verified finding (original wording): “' + source + '”.' : source
    );
  }
  if (str(input.explicitFinding)) findings.push(str(input.explicitFinding));
  const refs = input.references || [];
  if (!Array.isArray(refs) || refs.length > 2) throw Error('请指定至多两篇目标刊关联文献');
  const literature = refs.map((ref) => {
    const id = str(ref);
    if (/^S\d+$/.test(id)) {
      const label = data.sources?.[Number(id.slice(1)) - 1];
      if (!label || !str(data.texts?.[id])) throw Error('该关联文献没有已读材料');
      return label;
    }
    const label = str(ref?.citation || ref);
    if (!label) throw Error('请填写指定文献');
    return label;
  });
  const policyId =
    {
      'nature-flagship': 'springer-nature',
      'scientific-reports': 'springer-nature',
      'ieee-transactions': 'ieee',
      'iclr-2026': 'iclr',
      'iclr-2027': 'iclr',
    }[guide.id] || guide.id;
  const disclosureRoute = disclosure.forPaper({
    ...s,
    paper: { ...p, aiDisclosure: { ...p.aiDisclosure, venueId: policyId } },
  });
  const ai =
    disclosureRoute.statements?.[english ? 'en' : 'zh'] ||
    pick('AI 使用情况待核实。', 'AI use awaits author verification.');
  const ethics = (context.rooms || p.reportingEvidence?.rooms || [])
    .map((r) => r.compliance)
    .filter(Boolean)
    .map(validateCompliance);
  const approvals = [
    ...new Set(ethics.filter((e) => e.ok && e.compliance.ethics.isFormalApproval && e.compliance.ethics.approvalNumber).map((e) => e.compliance.ethics.approvalNumber)),
  ];
  const pre = checkPreprintConflicts(input.preprint || p.submission?.preprint || {});
  const declaration =
    input.originalityConfirmed === true
      ? pick(
          '作者已确认原创性、未同时送审及全体作者同意提交。',
          'The authors confirm originality, exclusive consideration and approval by all authors.'
        )
      : pick(
          '【待作者确认原创性、未同时送审及全体同意】',
          '[Authors to confirm originality, exclusive consideration and approval.]'
        );
  const exactVenue = {
    'scientific-reports': 'Scientific Reports',
    neurips: 'NeurIPS',
    'iclr-2026': 'ICLR',
    'iclr-2027': 'ICLR',
    cvpr: 'CVPR',
  }[guide.id];
  const title = require('./paper').paperTitle(s),
    target = str(input.journal) || exactVenue || pick('【具体目标期刊】', '[target journal]'),
    type = str(input.articleType) || pick('研究论文', 'research article');
  const lines = [
    pick('尊敬的编辑：', 'Dear Editor,'),
    pick(
      '谨向 ' + target + ' 提交' + type + '《' + title + '》。',
      'We submit “' + title + '” to ' + target + ' as a ' + type + '.'
    ),
    findings.length ? findings.join(' ') : pick('【待填经核实的核心发现】', '[Verified main finding needed.]'),
    str(input.fit) ||
      pick('【待说明与贵刊读者和近期主题的契合度】', '[Describe the fit with the journal and its readership.]'),
    literature.length
      ? pick('相关文献：', 'Related work: ') + literature.join(' / ')
      : pick('【待指定相关文献】', '[Related article to be supplied.]'),
    declaration,
    str(input.interests)
      ? pick('利益冲突：', 'Competing interests: ') + str(input.interests)
      : pick('【待作者声明利益冲突】', '[Author declaration of competing interests needed.]'),
    approvals.length
      ? pick('正式伦理批件：', 'Ethics approval: ') + approvals.join(', ')
      : pick('【待核对伦理审批适用性】', '[Verify applicability of ethics approval.]'),
    pre.status === 'posted' && pre.doi
      ? pick('预印本 DOI：', 'Preprint DOI: ') + pre.doi
      : pre.status === 'none'
        ? pick('作者登记无预印本。', 'The authors report no preprint.')
        : pick('【待核对预印本状态】', '[Verify preprint status.]'),
    input.patentNote ? str(input.patentNote) : '',
    ai,
    str(input.reviewerNote)
      ? pick('审稿人建议或回避理由：', 'Reviewer suggestions or exclusions: ') + str(input.reviewerNote)
      : '',
    pick('此致\n作者', 'Sincerely,\nThe authors'),
  ].filter(Boolean);
  const text = exportText(s, lines.join('\n\n')),
    wordCount = english
      ? (text.match(/[\p{L}\p{N}]+(?:[-'][\p{L}\p{N}]+)*/gu) || []).length
      : [...text.replace(/\s/g, '')].length;
  const limit = english ? 350 : 600;
  const warnings =
    wordCount > limit
      ? [pick('超过一页建议长度，请精简。', 'Above the one-page word budget; please shorten.')]
      : [];
  if (english && findings.some((t) => /[\u3400-\u9fff]/.test(t)))
    warnings.push('The source finding is quoted in its original language. Verify its English wording.');
  if (disclosureRoute.blockingViolations?.length)
    warnings.push(pick('AI 台账有待处理的禁止项，请核实。', 'Resolve blocked entries in the AI ledger.'));
  return {
    text,
    language: english ? 'en' : 'zh',
    venueId: guide.id,
    elements: guide.coverLetterElements,
    required: guide.coverLetterRequired,
    wordCount,
    limit,
    warnings,
    factIds: [...new Set(sources)],
  };
}
const appealKinds = { factual: '重大客观事实或技术错误', conflict: '利益冲突', procedural: '严重违背程序' };
function triageRejection(input = {}) {
  if (!['fit', 'quality'].includes(input.kind)) throw Error('请选择范围/优先级或方法/证据问题');
  const supplied = Array.isArray(input.evidence) ? input.evidence : [];
  const evidence = supplied
    .filter((e) => Object.hasOwn(appealKinds, e?.kind) && (str(e.description) || str(e.reference)))
    .map((e) => ({ kind: e.kind, description: str(e.description), reference: str(e.reference) }));
  const cascade = {
    reportsTravel: input.reportsTravel ?? null,
    unitListed: input.unitListed ?? null,
    downgrade: input.downgrade ?? null,
  };
  const noveltyOnly = input.noveltyOnly === true;
  const appealAllowed = !noveltyOnly && evidence.some((e) => e.description && e.reference);
  return {
    kind: input.kind,
    noveltyOnly,
    reason: str(input.reason),
    evidence,
    cascade,
    appealAllowed,
    paths: [
      {
        id: 'resubmit',
        text:
          input.kind === 'quality'
            ? '先修复方法或证据硬伤，再改投下一梯队。'
            : '整理范围与读者契合点，改投匹配的期刊。',
      },
      {
        id: 'cascade',
        text:
          cascade.unitListed === false
            ? '推荐刊未列入单位目录，需重新评估。'
            : '核对审稿报告是否随行、单位目录及是否降级分流。',
      },
      {
        id: 'appeal',
        text: appealAllowed
          ? '已登记可核对的申诉依据，交由作者评估是否申诉。'
          : '缺少三类可核验依据，建议改投。仅有创新度分歧不能启动申诉。',
      },
    ],
  };
}
function proofAuthors(rows, checks) {
  if (!Array.isArray(rows)) throw Error('清样作者资料须为列表');
  const seen = new Set();
  return rows.map((row) => {
    const author = {
      name: str(row?.name),
      affiliation: str(row?.affiliation),
      email: str(row?.email),
      orcid: str(row?.orcid)
        .replace(/^https?:\/\/orcid\.org\//i, '')
        .toUpperCase(),
    };
    if (
      (checks.names && !author.name) ||
      (checks.affiliations && !author.affiliation) ||
      (checks.emails && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(author.email))
    )
      throw Error('已勾选的姓名、单位或邮箱需要逐人核实');
    if (checks.orcid && !author.orcid) throw Error('已勾选 ORCID 核对，请逐人录入标识');
    if (author.orcid) {
      const id = author.orcid.replace(/-/g, ''),
        sum = [...id.slice(0, 15)].reduce((s, d) => (s + Number(d)) * 2, 0),
        digit = (12 - (sum % 11)) % 11;
      if (
        !/^\d{4}-\d{4}-\d{4}-\d{3}[\dX]$/.test(author.orcid) ||
        id.at(-1) !== (digit === 10 ? 'X' : String(digit))
      )
        throw Error('ORCID 格式或校验位有误');
      if (seen.has(id)) throw Error('不同作者不可重复使用同一 ORCID');
      seen.add(id);
    }
    return author;
  });
}
function postAcceptanceChecklist(input = {}, previous = {}, now = Date.now()) {
  const received =
    input.receivedAt || previous.receivedAt || (input.startNow === true ? new Date(now).toISOString() : null);
  if (received && (!/(?:Z|[+-]\d{2}:\d{2})$/i.test(received) || !Number.isFinite(Date.parse(received))))
    throw Error('请填写有效的清样接收时间');
  const checks = { ...previous.checks };
  for (const [k, v] of Object.entries(input.checks || {})) {
    if (!Object.hasOwn(proofItems, k) || typeof v !== 'boolean') throw Error('清样核对项无效');
    checks[k] = v;
  }
  const authors = proofAuthors(input.authors ?? previous.authors ?? [], checks),
    fundingRef = str(input.fundingRef ?? previous.fundingRef);
  const queries = input.queries ?? previous.queries ?? [];
  if (!Array.isArray(queries) || queries.some((q) => !str(q.question) || (q.done === true && !str(q.answer))))
    throw Error('已完成的 Author Query 需逐条填写问题和答复');
  const oaVersion = input.oaVersion ?? previous.oaVersion ?? '';
  if (!['', 'Preprint', 'Post-print', 'VoR'].includes(oaVersion)) throw Error('请选择绿色 OA 版本');
  const permission = str(input.permission ?? previous.permission),
    summary = str(input.plainSummary ?? previous.plainSummary);
  if (checks.queries && queries.some((q) => !q.done)) throw Error('仍有待答复的 Author Queries');
  if (checks.greenOA && (!oaVersion || !permission)) throw Error('须核对可存档版本及许可依据');
  if (checks.plainSummary && !summary) throw Error('请先填写通俗摘要草稿');
  const deadline = received ? new Date(Date.parse(received) + 72 * 3600000).toISOString() : null;
  return {
    receivedAt: received ? new Date(received).toISOString() : null,
    deadline,
    checks,
    authors,
    fundingRef,
    queries: queries.map((q) => ({ question: str(q.question), answer: str(q.answer), done: q.done === true })),
    oaVersion,
    permission,
    plainSummary: summary,
    redLine,
    complete: !!received && Object.keys(proofItems).every((k) => checks[k]),
  };
}
module.exports = {
  policyNotice,
  diligence,
  flags,
  proofItems,
  appealKinds,
  venue,
  exportText,
  auditJournals,
  checkPreprintConflicts,
  coverLetter,
  triageRejection,
  postAcceptanceChecklist,
};

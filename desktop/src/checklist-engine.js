'use strict';
const { checkedPair } = require('./research-design-export');
const { methodology } = require('./research-method');
const catalog = [
  'reforms-v1',
  'neurips-paper-checklist',
  'top-2025',
  'prisma-2020-core',
  'equator-biomed-core',
].map((id) => require('./data/checklists/' + id + '.json'));
const defs = new Map(catalog.map((d) => [d.id, d]));
for (const d of catalog) {
  if (
    d.schemaVersion !== 1 ||
    new Set(d.items.map((i) => i.id)).size !== d.items.length ||
    !d.items.every((i) => i.title && i.requirement && ['auto', 'hybrid', 'manual'].includes(i.auditMode))
  )
    throw Error('无效报告清单 ' + d.id);
}
function listChecklists() {
  return catalog.map(({ id, name, applicableStudyTypes, items }) => ({
    id,
    name,
    applicableStudyTypes,
    count: items.length,
  }));
}
function definition(id) {
  const v = defs.get(id);
  if (!v) throw Error('未知报告清单');
  return v;
}
function projectEvidence({ researchStates = [], surveyDocs = [] } = {}, snapshotOf = () => null) {
  const rooms = researchStates.map((s) => {
    const snap = snapshotOf(s.request),
      summary =
        snap?.environment?.computeSummary ||
        (s.repro ? { totalRuns: s.repro.totalRuns, totalElapsedMs: s.repro.totalElapsedMs } : null);
    const rounds = s.rounds || [];
    return {
      request: s.request,
      patchStatus: snap?.codePatch?.status || s.repro?.patchStatus,
      computeSummary: summary,
      commands: !!(snap?.commands && Object.values(snap.commands).some((v) => typeof v === 'string' && v.trim())),
      frozen: !!(snap || s.repro?.sha256),
      splits: methodology(s).splits,
      controls: rounds.findLast((r) => r.data?.controls)?.data.controls,
      uncertainty: rounds.some(
        (r) =>
          r.step === 'decided' &&
          r.critique?.verdict === 'ok' &&
          r.data?.controls?.ok !== false &&
          !r.expertProblems?.length &&
          [r.statistics, ...Object.values(r.statisticsByMetric || {})].some(
            (v) => v?.uniqueSeeds > 1 && Number.isFinite(v.ci95)
          )
      ),
      ablation: !!s.ablation?.variants?.some((v) => v.role !== 'full' && v.status === 'done'),
      compliance: s.roadmap?.compliance || null,
      power: s.designAudit?.power?.status === 'completed',
      prereg: s.preregistration ? { at: s.preregistration.preparedAt, timing: s.preregistration.timing } : null,
    };
  });
  return {
    rooms,
    surveys: surveyDocs.map((d) => ({
      request: d.request,
      searches: (d.prismaSearch || []).map(({ database, query, date, totalHits, status }) => ({
        database,
        query,
        date,
        totalHits,
        status,
      })),
      screened: (d.prismaScreening || []).length,
      batches: (d.prismaBatches || []).length,
    })),
  };
}
const result = (status, ...evidence) => ({ status, evidence });
function machine(guide, item, ctx, disclosure = {}) {
  const key = guide + '/' + item,
    rooms = ctx.rooms || [],
    surveys = ctx.surveys || [];
  const roomCheck = (test, field, bad = () => false) => {
    const rejected = rooms.filter(bad),
      hits = rooms.filter(test);
    const refs = (rs) => rs.map((r, i) => (r.request || 'research ' + (i + 1)) + ' / ' + field);
    return rejected.length
      ? result('fail', ...refs(rejected))
      : hits.length
        ? result(hits.length === rooms.length ? 'pass' : 'warn', ...refs(hits))
        : result('needs_human');
  };
  const any = (keys) => keys.includes(key),
    splitBad = (r) => r.splits?.temporalLeak === true || r.splits?.status === 'overlap';
  if (key === 'reforms-v1/2b')
    return roomCheck((r) => r.frozen && r.patchStatus === 'ok', 'reproSnapshot.codePatch');
  if (any(['reforms-v1/2c', 'neurips-paper-checklist/8']))
    return roomCheck(
      (r) =>
        r.computeSummary?.totalRuns > 0 &&
        Number.isFinite(r.computeSummary?.totalElapsedMs) &&
        r.computeSummary.totalElapsedMs > 0,
      'environment.computeSummary'
    );
  if (any(['reforms-v1/2e', 'neurips-paper-checklist/4']))
    return roomCheck((r) => r.frozen && r.patchStatus === 'ok' && r.commands, 'reproSnapshot.commands / codePatch');
  if (any(['reforms-v1/6a', 'reforms-v1/6b', 'reforms-v1/5c', 'equator-biomed-core/TA5']))
    return roomCheck(
      (r) =>
        r.splits?.status === 'disjoint' &&
        !r.splits.temporalLeak &&
        (item !== 'TA5' || r.splits.unit === 'subject'),
      'methodology.splits',
      splitBad
    );
  if (any(['reforms-v1/7b', 'neurips-paper-checklist/7']))
    return roomCheck((r) => r.uncertainty, 'round.statistics.ci95');
  if (key === 'reforms-v1/7c') {
    const check = roomCheck((r) => r.ablation, 'ablation.variants');
    return check.status === 'pass' ? { ...check, status: 'warn' } : check;
  }
  if (key === 'neurips-paper-checklist/12')
    return roomCheck(
      (r) => r.compliance?.licenses?.length && r.compliance.licenses.every((l) => l.asset && l.spdx),
      'roadmap.compliance.licenses'
    );
  if (any(['neurips-paper-checklist/15', 'equator-biomed-core/A8', 'equator-biomed-core/TA9'])) {
    const gate = require('./research-compliance').validateCompliance;
    const c = roomCheck(
      (r) => r.compliance && gate(r.compliance).needsApproval && gate(r.compliance).ok,
      'roadmap.compliance.ethics',
      (r) => r.compliance && !gate(r.compliance).ok
    );
    return guide.startsWith('equator') && c.status === 'pass' ? { ...c, status: 'warn' } : c;
  }
  if (key === 'neurips-paper-checklist/16') {
    const entries = (disclosure.ledger || disclosure.entries || []).filter((e) => e.category === 'core_method');
    if (!entries.length) return result('needs_human');
    const valid = entries.every(
      (e) =>
        e.humanVerification && e.privacyConfirmed && (e.placements || []).some((v) => /method|checklist/i.test(v))
    );
    return result(valid ? 'pass' : 'warn', 'paper.aiDisclosure.ledger / placements');
  }
  if (any(['equator-biomed-core/C6', 'equator-biomed-core/A2']))
    return roomCheck((r) => r.power, 'designAudit.power');
  if (guide === 'prisma-2020-core' && ['P6', 'P7', 'P16', 'S1', 'S2', 'S5', 'S6'].includes(item)) {
    const rows = surveys.flatMap((s) => s.searches || []),
      known = rows.length > 0 && rows.every((r) => r.database);
    const checked = {
      P6: known,
      S1: known,
      P7: known && rows.every((r) => r.query),
      S2: known && rows.every((r) => r.query),
      S5: known && rows.every((r) => r.date && !isNaN(Date.parse(r.date))),
      S6: known && rows.every((r) => Number.isInteger(r.totalHits)) && surveys.some((s) => s.batches),
      P16: surveys.some((s) => s.screened && s.batches),
    };
    return result(
      checked[item] ? 'pass' : rows.length ? 'warn' : 'needs_human',
      ...surveys.filter((s) => s.searches?.length).map((s) => s.request + ' / PRISMA-S')
    );
  }
  if (guide === 'top-2025' && ['T1', 'T2', 'T3'].includes(item) && rooms.some((r) => r.prereg))
    return result('warn', 'research.preregistration · 已有本地草稿，公开注册时间与 PID 须查验');
  if (any(['neurips-paper-checklist/6', 'reforms-v1/5d']) && rooms.some((r) => r.controls || r.ablation))
    return result('warn', 'research.controls / ablation · 有实验记录，须核对论文披露');
  return result('needs_human');
}
function updateChecklistItem(s, id, itemId, input = {}) {
  const d = definition(id);
  if (!s?.paper) throw Error('需要分章论文');
  const item = d.items.find((i) => i.id === itemId);
  if (!item) throw Error('清单没有该条目');
  const { status = 'pending', sectionRef = '', naReason = '', level = null } = input;
  if (
    !['done', 'na', 'pending'].includes(status) ||
    typeof sectionRef !== 'string' ||
    typeof naReason !== 'string' ||
    sectionRef.length > 600 ||
    naReason.length > 2000
  )
    throw Error('清单填报格式无效');
  if (status === 'done' && !sectionRef.trim()) throw Error('完成项需填写章节或页码');
  if (status === 'na' && (!item.naAllowed || !naReason.trim())) throw Error('此项不允许豁免或缺少理由');
  if (level != null && (!item.levels || !Object.hasOwn(item.levels, level))) throw Error('TOP 等级无效');
  const verification = String(input.verification || '').trim();
  if (status === 'done' && item.levels && (!level || (+level >= 2 && !verification)))
    throw Error('请登记 TOP 等级及相应的仓储引用或独立核验凭据');
  const rows = ((s.paper.reporting ??= {})[id] ??= {});
  rows[itemId] = { status, sectionRef: sectionRef.trim(), naReason: naReason.trim(), level, verification };
  return rows[itemId];
}
function evaluateChecklist(s, id, ctx = s?.paper?.reportingEvidence || {}) {
  if (id === 'claims') return claimReport(s.paper.finalEval);
  const d = definition(id),
    stored = s?.paper?.reporting?.[id] || {};
  const items = d.items.map((item) => {
    const check =
      item.auditMode === 'manual' ? result('needs_human') : machine(id, item.id, ctx, s?.paper?.aiDisclosure);
    const human = stored[item.id] || { status: 'pending' };
    const confirmed =
      (human.status === 'done' && human.sectionRef) || (human.status === 'na' && item.naAllowed && human.naReason);
    const status = check.status === 'fail' ? 'fail' : confirmed ? 'pass' : check.status;
    return {
      ...item,
      machineStatus: check.status,
      evidence: check.evidence,
      human,
      status,
      complete: status === 'pass' && (item.auditMode === 'auto' || !!confirmed),
    };
  });
  const done = items.filter((i) => i.complete).length;
  return {
    id,
    name: d.name,
    version: d.version,
    applicableStudyTypes: d.applicableStudyTypes,
    items,
    done,
    total: items.length,
    complete: done === items.length,
  };
}
function renderChecklistMarkdown(report) {
  return [
    '# ' + report.name,
    report.version,
    report.done + ' / ' + report.total + ' 已核对',
    ...report.items.map((i) =>
      [
        '## ' + i.id + ' · ' + i.title,
        i.requirement,
        '机检 ' + i.machineStatus + ' · 人工 ' + i.human.status,
        ...i.evidence,
        i.human.sectionRef,
        i.human.naReason,
        i.human.level && 'TOP ' + i.human.level + ' · ' + i.levels[i.human.level],
        i.human.verification,
      ]
        .filter(Boolean)
        .join('\n\n')
    ),
  ].join('\n\n');
}
function exportChecklist(s, id) {
  const report = evaluateChecklist(s, id),
    name = 'reporting-checklist-' + id;
  const p = s.paper,
    terms = [
      s.folder,
      ...(p.anonymous
        ? [
            s.request,
            s.goal,
            ...(p.institutions || []),
            ...(p.authorNames || []),
            ...(p.authorship || []).map((a) => a.name),
            ...(p.reportingEvidence?.rooms || []).map((r) => r.request),
            ...(p.reportingEvidence?.surveys || []).map((r) => r.request),
          ]
        : []),
    ].filter(Boolean);
  return checkedPair(name + '.json', name + '.md', report, renderChecklistMarkdown, {
    anonymous: !!p.anonymous,
    extraSensitive: terms,
  });
}
module.exports = {
  claimSample,
  listChecklists,
  definition,
  projectEvidence,
  evaluateChecklist,
  updateChecklistItem,
  renderChecklistMarkdown,
  exportChecklist,
};

// One fixed, reproducible sample per frozen manuscript. Include every yellow and key claim.
function claimSample(rows) {
  const { digest } = require('./research-protocol');
  const passed = rows.filter(r => r.verdict === 'supported' && !r.yellow && !r.key);
  const ranked = passed.map(row => ({ row, rank: digest([row.id,row.text]) })).sort((a,b) => a.rank.localeCompare(b.rank));
  const chosen = new Set(ranked.slice(0, Math.ceil(passed.length / 10)).map(x => x.row));
  return rows.filter(r => r.key || r.yellow || r.verdict !== 'supported' || chosen.has(r));
}
function claimReport(audit) {
  const items = claimSample(audit.rows).map(r => ({
    id: r.id, title: r.text, requirement: r.verdict, machineStatus: r.verdict,
    evidence: r.where || [], human: r.human || { status: 'pending' },
    complete: r.human?.status === 'done' && r.human.sectionRef === r.id && Number.isFinite(r.human.at) && r.human.at > 0,
  }));
  const done = items.filter(i => i.complete).length;
  const rate = (truth, predicted) => {
    const checked = items.filter(i => i.human.status === truth);
    return checked.length ? checked.filter(predicted).length / checked.length : null;
  };
  return { id: 'claims', version: audit.identity, name: '论断支持抽检', items, done, total: items.length,
    complete: done === items.length, falseNegativeRate: rate('done', i => i.machineStatus !== 'supported'),
    falsePositiveRate: rate('rejected', i => i.machineStatus === 'supported') };
}

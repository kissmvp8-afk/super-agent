'use strict';
const CREDIT_ROLES = [
  'Conceptualization',
  'Data curation',
  'Formal analysis',
  'Funding acquisition',
  'Investigation',
  'Methodology',
  'Project administration',
  'Resources',
  'Software',
  'Supervision',
  'Validation',
  'Visualization',
  'Writing – original draft',
  'Writing – review & editing',
];
const ICMJE = {
  contribution: '构思、设计、获取或分析数据的实质贡献',
  drafting: '撰写或实质性修订',
  approval: '亲自认可最终稿',
  accountability: '同意对工作负责',
};
const publishers = {
  elsevier: { min: 3, max: 5, chars: 85 },
  cell: { min: 3, max: 4, chars: 85 },
  agu: { min: 1, max: 3, chars: 140 },
};
function checkIntroCARS(input = '') {
  const sections = input?.paper?.sections || input?.sections;
  const text =
    typeof input === 'string'
      ? input
      : (sections || [])
          .filter((c) => /引言|绪论|introduction/i.test(c.title))
          .map((c) => c.body || '')
          .join('\n');
  const moves = {
    territory:
      /重要|广泛|关键|广受关注|核心挑战|important|widely|critical|central|essential|significant|plays? a .*role/i.test(
        text
      ),
    niche:
      /然而|但是|尚不清楚|尚未|仍不明确|仍然缺乏|研究空白|however|nevertheless|\byet\b|remains? (?:unclear|unknown)|little is known|gap in/i.test(
        text
      ),
    contribution:
      /本文|本研究|我们(?:提出|研究|评估|旨在)|our (?:aim|goal|contribution)|we (?:propose|introduce|evaluate|investigate|aim|test)|this (?:study|paper|work)/i.test(
        text
      ),
  };
  const warnings = [];
  if (!moves.territory) warnings.push('CARS Move 1 · 交代领域重要性');
  if (!moves.niche) warnings.push('CARS Move 2 · 说明已有研究留下的具体空白');
  if (!moves.contribution) warnings.push('CARS Move 3 · 写明本研究目标或贡献');
  return { ok: !warnings.length, moves, warnings };
}
function validateHighlights(input, venue, defined = []) {
  const obj = Array.isArray(input) ? { items: input, publisher: venue } : input || {},
    id = String(obj.publisher || 'elsevier')
      .toLowerCase()
      .replace(/^cell press$/, 'cell');
  const rule = publishers[id];
  if (!rule) throw Error('未知 Highlights 出版商');
  if (!Array.isArray(obj.items) || obj.items.some((v) => typeof v !== 'string'))
    throw Error('Highlights 须逐条填写文本');
  const items = obj.items.map((v) => v.trim()),
    warnings = [],
    counts = items.map((v) => [...v].length);
  if (items.length < rule.min || items.length > rule.max)
    warnings.push('要求 ' + rule.min + '–' + rule.max + ' 条 Highlights');
  const known = new Set(['AI', 'ML', 'DNA', 'RNA', 'CPU', 'GPU', 'MRI', 'CI', 'PDF', ...defined]);
  items.forEach((v, i) => {
    if (!v || counts[i] > rule.chars || /[\r\n]/.test(v))
      warnings.push('第 ' + (i + 1) + ' 条须为 1–' + rule.chars + ' 个字符的单行文本');
    if (/\[\[?S?\d+(?:[-–,\s]+\d+)*\]|\bet al\.|\\cite|\bdoi:|\([^)]*(?:19|20)\d{2}[a-z]?\)/i.test(v))
      warnings.push('第 ' + (i + 1) + ' 条包含文献引用');
    for (const a of new Set(v.match(/\b[A-Z][A-Z0-9]{2,}\b/g) || []))
      if (!known.has(a) && !v.includes('(' + a + ')')) warnings.push('第 ' + (i + 1) + ' 条须展开缩写 ' + a);
  });
  return { ok: !warnings.length, publisher: id, items, counts, rule, warnings };
}
function validateAuthorship(input = []) {
  if (!Array.isArray(input) || input.length > 250) throw Error('作者须逐人登记');
  const names = new Set(),
    warnings = [];
  const authors = input.map((a) => {
    const name = typeof a?.name === 'string' ? a.name.trim() : '';
    if (!name || name.length > 160 || /[\r\n\0]/.test(name) || names.has(name))
      throw Error('作者姓名不能为空或重复');
    names.add(name);
    if (!Array.isArray(a.roles) || a.roles.some((r) => !CREDIT_ROLES.includes(r)))
      throw Error('请选择 CRediT 的有效贡献角色');
    const icmje = Object.fromEntries(Object.keys(ICMJE).map((k) => [k, a.icmje?.[k] === true]));
    const eligible = Object.values(icmje).every(Boolean);
    if (!eligible) warnings.push(name + ' 尚未具备四项 ICMJE 确认，建议列入致谢');
    return { name, icmje, roles: [...new Set(a.roles)], eligible };
  });
  return {
    ok: !warnings.length,
    authors,
    eligible: authors.filter((a) => a.eligible),
    acknowledgments: authors.filter((a) => !a.eligible),
    warnings,
  };
}
function formatCreditStatement(input, { anonymous = false } = {}) {
  const record = validateAuthorship(input);
  if (anonymous) return 'Author contributions withheld for double-blind review.';
  return record.eligible
    .map((a) => a.name + ' — ' + (a.roles.join(', ') || 'Contributions pending') + '.')
    .join('\n');
}
module.exports = {
  checkIntroCARS,
  validateHighlights,
  validateAuthorship,
  formatCreditStatement,
  CREDIT_ROLES,
  ICMJE,
  publishers,
};

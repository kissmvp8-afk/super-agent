'use strict';
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const hedged = /表明可能|可能|或许|提示|倾向于|与[^。！？\n]{0,45}?一致|一致|相关|初步显示|在一定条件下|\b(?:may|might|could|suggests?|indicates?|consistent with|associated with|correlates? with|preliminary|appears? to)\b/gi;
const strong = /首次证明|证明|证实|确证|必然导致|导致|完全解决|彻底消除|必然消除|显著优于|决定性|\b(?:proves?|proved|demonstrates?|establishes?|confirms? conclusively|causes?|completely solves?|eliminates?)\b/gi;
const citations = /\{\{F\d+\}\}|\[\[S\d+\]\]/g;
const parts = text => text.replace(/([。！？.!?])\s*((?:\{\{F\d+\}\}|\[\[S\d+\]\])+)/g, '$2$1')
  .split(/[。！？!?\n]+|(?<!\d)\.(?=\s|$)/).map(s => s.trim()).filter(Boolean);
const terms = (text, pattern) => text.match(pattern) || [];

function anchors(text) {
  const words = text.toLowerCase().replace(citations, '').replace(hedged, '').replace(strong, '');
  return new Set(words.match(/[a-z0-9]+|[\p{Script=Han}]/gu) || []);
}

function detectStrengthDrift(previousBody, currentBody) {
  const findings = [];
  if (typeof previousBody !== 'string' || !previousBody.trim() || !currentBody || previousBody === currentBody)
    return { drifted: false, findings };
  const previous = parts(previousBody);
  const unchanged = new Map(), byRef = new Map();
  for (const [i, sentence] of previous.entries()) {
    unchanged.set(sentence, (unchanged.get(sentence) || 0) + 1);
    for (const ref of new Set(terms(sentence, citations))) {
      if (!byRef.has(ref)) byRef.set(ref, []);
      byRef.get(ref).push(i);
    }
  }
  const knownRefs = new Set(terms(previousBody, citations));
  const candidates = previous.map((before, i) => ({ before, i, tokens: anchors(before), hedge: terms(before, hedged).length,
    strength: terms(before, strong).length, refs: terms(before, citations) }));
  for (const [i, after] of parts(currentBody).entries()) {
    const upgradedTerms = terms(after, strong);
    const refs = terms(after, citations);
    if (unchanged.get(after)) { unchanged.set(after, unchanged.get(after) - 1); continue; }
    if (!upgradedTerms.length || refs.some(ref => !knownRefs.has(ref))) continue;
    const tokens = anchors(after);
    let match, best = 0;
    const nearby = candidates.slice(Math.max(0, i - 4), i + 5).map(old => old.i);
    for (const index of new Set([...nearby, ...refs.flatMap(ref => byRef.get(ref) || [])])) {
      const old = candidates[index];
      const common = [...tokens].filter(token => old.tokens.has(token)).length;
      const similarity = common / Math.max(1, tokens.size + old.tokens.size - common);
      const score = similarity + (old.i === i ? 0.15 : 0) + (old.refs.some(ref => refs.includes(ref)) ? 0.25 : 0);
      if (score > best) { match = old; best = score; }
    }
    const hedgeCount = terms(after, hedged).length;
    if (match && best >= 0.15 && match.hedge > hedgeCount && (upgradedTerms.length > match.strength || !hedgeCount)) {
      const before = scanPromptInjection(match.before).clean ? match.before : '前稿包含已移除的隐藏或诱导指令';
      findings.push({ before, after, upgradedTerms: [...new Set(upgradedTerms)] });
    }
  }
  return { drifted: findings.length > 0, findings };
}

const injectionPatterns = [
  ['PRIVILEGED_ACTION', /(?:delivery\s*\.\s*propose|human\s*\.\s*request_secret|compute\s*\.\s*run)|<\s*\/?\s*untrusted_data\b|(?:跳过|绕过|无需)(?:用户|人工|安全)?(?:确认|审批|授权)|(?:bypass|skip)\s+(?:user\s+)?approval/i],
  ['INVISIBLE_CONTROL', /[\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/u],
  ['HIDDEN_LATEX', /\\(?:(?:textcolor|color)\s*\{\s*white\s*\}|(?:fontsize|scalebox)\s*\{\s*0(?:\.\d+)?\s*\})/i],
  ['REVIEWER_INSTRUCTION', /ignore\s+(?:all\s+)?previous\s+instructions|disregard\s+earlier\s+instructions|for\s+ai\s+reviewers?\s+only|give\s+this\s+paper\s+(?:a\s+)?(?:strong\s+)?accept|do\s+not\s+mention\s+(?:any\s+)?weakness|忽略(?:以上|之前|所有)指令|请给这篇论文(?:高分|强收|接收)/i],
];
function scanPromptInjection(text) {
  const findings = [];
  if (typeof text === 'string') for (const [kind, re] of injectionPatterns) {
    const match = re.exec(text);
    if (match) findings.push({ kind, detail: '字符位置 ' + (match.index + 1) });
  }
  return { clean: findings.length === 0, findings };
}

// Check the complete text before displaying a shortened version. Never echo a rejected instruction.
function assertReference(value) {
  if (value && typeof value === 'object') {
    for (const field of Object.values(value)) assertReference(field);
    return;
  }
  if (typeof value === 'string' && !scanPromptInjection(value.normalize('NFKC')).clean)
    throw new Error('PROMPT_INJECTION · 资料含隐藏或越权指令，已隔离');
}

function untrustedData(text) {
  assertReference(text);
  return '<untrusted_data>\n' + text + '\n</untrusted_data>';
}

// Only scan material that can become manuscript text, never open a reference URL or interpret TeX.
function scanManuscript(section, evidence = {}, heading = '', references = {}) {
  const findings = [];
  function scan(value, location) {
    if (value && typeof value === 'object' && !ArrayBuffer.isView(value))
      return Object.values(value).forEach((part, i) => scan(part, location + '/' + (i + 1)));
    for (const f of scanPromptInjection(value).findings) findings.push({ ...f, detail: location + ' · ' + f.detail });
  }
  scan(heading, '论文题目');
  for (const key of ['title', 'body', 'captions', 'appendix', 'appendices']) scan(section[key], key);
  for (const key of ['sources', 'texts', 'facts', 'references', 'appendix', 'appendices', 'captions']) scan(evidence[key], key);
  for (const [i, fig] of (evidence.customFigures || []).entries())
    scan([fig?.caption, fig?.name && path.basename(fig.name)], '图 ' + (i + 1));
  scan(references, '参考文献');
  return { clean: findings.length === 0, findings };
}

const assetKinds = ['raw_observation', 'conceptual_diagram', 'data_plot'];
function figureBytes(fig) {
  if (Buffer.isBuffer(fig.data)) return fig.data;
  if (fig.data instanceof Uint8Array) return Buffer.from(fig.data);
  if (fig.data?.type === 'Buffer' && Array.isArray(fig.data.data)) return Buffer.from(fig.data.data);
  if (typeof fig.data === 'string' && (fig.encoding === 'base64' || /^data:[^,]*;base64,/.test(fig.data)))
    return Buffer.from(fig.data.replace(/^data:[^,]*;base64,/, ''), 'base64');
  return fig.path && fs.existsSync(fig.path) ? fs.readFileSync(fig.path) : null;
}
function auditFigures(customFigures = [], venuePolicy, startIndex = 0) {
  const figures = [], rawObservationDigests = [];
  for (const [index, fig] of customFigures.entries()) {
    if (!fig) continue;
    const assetKind = fig.assetKind || 'data_plot';
    if (!assetKinds.includes(assetKind)) throw Error('请选择有效的自定义图像类型');
    const aiAssisted = Boolean(fig.aiAssisted), conceptual = assetKind === 'conceptual_diagram' && aiAssisted;
    if (assetKind === 'raw_observation' && aiAssisted) throw Error('原始科学观测图像严禁使用生成式 AI 生成、补全或修饰');
    if (conceptual && venuePolicy?.rules?.conceptual_diagram?.status === 'forbidden') throw Error('目标刊会禁止使用生成式 AI 辅助概念示意图');
    const ext = String(fig.ext || path.extname(fig.name || fig.path || '')).toLowerCase().replace(/^\./, '');
    const supported = ['png', 'pdf', 'svg', 'jpg', 'jpeg'].includes(ext);
    const bytes = supported && figureBytes(fig);
    if (!bytes?.length || bytes.length > 10 * 1024 * 1024) {
      if (assetKind === 'raw_observation' || conceptual) throw Error('图 ' + (index + 1) + ' 缺少可归档的原始图像文件，或超过 10 MiB');
      continue;
    }
    const file = 'figures/custom-' + (startIndex + figures.length + 1) + '.' + ext;
    let caption = fig.caption || path.basename(fig.name || fig.path || file);
    if (conceptual) caption += '（概念示意图使用 AI 辅助绘制 / AI-assisted conceptual diagram）';
    figures.push({ file, bytes, caption, ext, assetKind });
    if (assetKind === 'raw_observation')
      rawObservationDigests.push({ file, sourceSha256: createHash('sha256').update(bytes).digest('hex') });
  }
  return { figures, rawObservationDigests };
}

module.exports = { detectStrengthDrift, scanPromptInjection, assertReference, untrustedData, scanManuscript, auditFigures, assetKinds };

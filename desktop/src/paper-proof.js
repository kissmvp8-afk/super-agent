'use strict';
const registry = require('./protocol-registry');
const { digest } = require('./research-protocol');
const { scanManuscript, detectStrengthDrift } = require('./paper-integrity');
const messages = {
  PROMPT_INJECTION: '稿件含隐藏控制字符、不可见排版或审稿诱导指令，请清除后重新核查',
  STRENGTH_DRIFT: '润色后论断强度上升，未增加对应依据，请核对原句与改写句',
  OUTSIDE_SCOPE: '现有证据只覆盖较小的范围',
  COUNTEREXAMPLE: '同一范围内已有实测反例',
  NO_REGISTER: '缺少事前实验清单，无法确认全部实验',
  INCOMPLETE: '清单中仍有未测、缺值或出错的组',
  UNCHECKED: '这一句缺少能支持它的原文或实测记录',
  DIFFERENT_MEASURE: '指标、统计方式或数值的性质不一致',
  SOURCE_CHANGED: '原文或实验记录有变动，需要重新核查',
  REJECTED: '上一轮独立审核或专家必须项没有通过',
  MISMATCH: '数值、单位、区间或引用位置与原始依据不一致',
  BAD_QUOTE: '出处或引文未通过核对',
  FORMAT: '正文格式或占位符有问题',
};
const scopes = [
  /实机|真实机器人|物理机器人|real.world/gi,
  /仿真|模拟器|simulation/gi,
  /外力|外部扰动|external force/gi,
  /受控|控制环境|controlled/gi,
  /训练种子|training seed/gi,
  /评测种子|评估种子|evaluation seed/gi,
  /峰值|瞬时最大|peak/gi,
  /窗口均值|窗口平均|window mean/gi,
  /门槛|阈值|threshold/gi,
  /实测|测得|measured/gi,
  /存活|surviv/gi,
  /任务通过|任务达标|task.pass/gi,
  /[Ll]\d+\b/g,
  /(?:模式\s*([DS])\b|\b([DS])\s*模式)/g,
  /zero.?shot|零样本/gi,
  /few.?shot|少样本/gi,
  /out.of.distribution|\bood\b|分布外/gi,
  /in.vivo|体内实验/gi,
  /in.vitro|体外实验/gi,
  /临床|clinical/gi,
];
const universal = /任意|任何|总是|所有|全部|均达标|无论|always|every|all\b/i;
const restricted = /这些|上述|受控|所测|已测|协议内|本次|本组|该组|这组/;
const clean = (s) => s.replace(/\s+|[「」“”"'，,。.!！：:；;]/g, '').toLowerCase();
function tags(text) {
  return scopes.flatMap((re, i) =>
    [...text.matchAll(re)].map((m) =>
      i === 12 ? 'checkpoint:' + m[0].toUpperCase() : i === 13 ? 'mode:' + (m[1] || m[2]) : String(i)
    )
  );
}
// A short lead-in that only says which measurement the cited fact is (基线实验中、Zoo 组的结果是、复现实验换用新种子后) makes no
// claim of its own: the fact carries the number. A real run (2026-12-11) stopped every chapter on such clauses. Anything that
// compares, concludes, generalises or explains still goes to the person.
const claim = /优于|劣于|好于|差于|胜过|超越|超过|超出|高于|低于|不如|提高|提升|增加|增长|降低|减少|下降|改善|达到|达标|未达|没有|没|不|未|无|非|证明|说明|表明|显示|反证|证实|支持|推翻|稳定|显著|明显|可靠|有效|更|最|较|因为|由于|导致|因此|所以|如果|可能|应该|必须|均|都|全|所有|只|仅|才|首次|唯一|better|worse|more|less|higher|lower|than|\bnot?\b|only|because|prove|show|suggest|stable|significant/i;
function factLabel(words) {
  const lead = String(words).replace(/[\s（）()，,、：:；;。.]/g, '');
  return lead.length <= 16 && !/\p{Number}/u.test(lead) && !claim.test(lead) && !universal.test(lead);
}
function normalize(s) {
  return clean(s)
    .replace(/(?:固定|控制|限定)(?:机器人的)?(?:起始速度|初始速度|初速度)/g, '控初速')
    .replace(/制动距离|停车距离|刹停距离/g, '刹车距离')
    .replace(/测量|测定|测出/g, '测')
    .replace(/以后|之后|随后|然后|再|后/g, '')
    .replace(/资料记载|资料指出|原文指出|文中记载|本研究|我们|在相同条件下/g, '');
}
// The sentences a chapter's text is checked by. claim-links.js reads a chapter that has no finished check yet with the same cut.
function sentences(value) {
  // The existing editor permits a citation immediately after the full stop.
  return String(value).replace(/([。！？])\s*((?:\[\[S\d+\]\])+)/g, '$2$1')
    .split(/(?:[。！？；;\n]+|(?<!\d)\.(?=\s|$))/)
    .map((x) => x.trim())
    // a small section's heading (章 → 小节, swarm-tree.js mergeBody): a short title, not a claim
    .filter((x) => x && !/^#{3,6}\s+[^\[{#]{1,40}$/.test(x));
}
// Page, table and figure numbers as the source states them. A number nobody wrote down is not guessed.
const SPOTS = [
  [/第\s*(\d+(?:\s*[-–—~～至到]\s*\d+)?)\s*页|(?:\b(?:pages?|pp?\.)\s*|#page=)(\d+(?:\s*[-–—]\s*\d+)?)(?!\.?\d)/gi, n => '第 ' + n + ' 页'],
  [/(?<![代发列])表\s*(\d+[a-z]?)(?!\.?\d)|\btable\s*(\d+[a-z]?)(?!\.?\d)/gi, n => '表 ' + n],
  [/图\s*(\d+[a-z]?)(?!\.?\d)|\bfig(?:ure|\.)?\s*(\d+[a-z]?)(?!\.?\d)/gi, n => '图 ' + n],
];
const spots = text => [...new Set(SPOTS.flatMap(([re, say]) => [...String(text || '').matchAll(re)].map(m => say((m[1] || m[2]).replace(/\s+/g, '')))))];
// The source's own sentence around a checked quote: 「(Table 2)」 often stands just outside the words that were quoted.
const END = /[。！？]|(?<!\b(?:[Tt]able|[Ff]ig(?:ure)?)\.?\s*\d{1,3}[a-z]?)[.!?](?=\s+[A-Z\u4e00-\u9fff])/g;
function around(source, quote) {
  const at = quote ? String(source || '').indexOf(quote) : -1;
  if (at < 0) return quote;
  const from = Math.max(0, at - 400), near = source.slice(from, at + quote.length + 400), start = at - from;
  const ends = [...near.matchAll(END)].map(m => m.index + 1);
  return near.slice(ends.findLast(e => e <= start) || 0, ends.find(e => e >= start + quote.length) || near.length);
}

// Preserve signs, units and interval order. Never compare numbers as substrings.
function quantities(text) {
  return String(text).normalize('NFKC').replace(/[−]/g, '-').replace(/(\d)\s*[-–—~～至到]\s*(?=\d)/g, '$1~')
    .match(/[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?(?:\s*(?:[%‰℃°]|[a-zA-Zμµ]+(?:\/[a-zA-Z]+)?|毫秒|秒|分钟|小时|千克|公斤|克|毫米|厘米|米|倍|次|人|例|分))?/g)
    ?.map(x => x.replace(/\s/g, '')) || [];
}
function matchesNumbers(words, evidence) {
  const claims = quantities(words);
  if (!claims.length) return true;
  return evidence.some(q => {
    const values = quantities(SPOTS.reduce((text,[re]) => text.replace(re,''), String(q)));
    return values.some((_, i) => claims.every((n, j) => values[i+j] === n));
  });
}
function assess(
  section,
  data,
  { draft = false, heading = '', references, appendix } = {}
) {
  const { title = '', body = '', previousBody, sourceChecks = [], reviewPass = true, expertProblems = [], captions = [], rejectedBodies = [] } = section;
  const injection = scanManuscript(section, data, heading, [references, appendix]);
  if (!injection.clean) return { decision: 'BLOCK', reason: 'PROMPT_INJECTION', identity: digest(injection.findings),
    results: injection.findings.map(f => ({ text: f.detail, relation: 'unsafe', decision: 'BLOCK', code: 'PROMPT_INJECTION', reason: messages.PROMPT_INJECTION })) };
  const drift = detectStrengthDrift(previousBody, body);
  const driftPair = drift.drifted ? digest([previousBody, body]) : null;
  const results = [];
  if (driftPair && section.signoff?.driftPair !== driftPair)
    for (const f of drift.findings) add(f.before + ' → ' + f.after, 'insufficient', 'REVIEW', 'STRENGTH_DRIFT');
  function add(text, relation, decision, code) {
    results.push({ text, relation, decision, code, reason: messages[code] || '' });
  }
  if (reviewPass === false || expertProblems?.length || rejectedBodies.includes(digest([body, captions])))
    add('', 'insufficient', 'BLOCK', 'REJECTED');
  let offset = 0;
  function clause(text, location) {
    const refs = [...text.matchAll(/\[\[(S\d+)\]\]/g)].map((m) => m[1]);
    const facts = [...text.matchAll(/\{\{(F\d+)\}\}/g)].map((m) => m[1]);
    const words = text.replace(/\[\[S\d+\]\]|\{\{F\d+\}\}/g, '').trim();
    const { fold } = require('./paper-sources');
    const quotes = refs.map((id) => {
      const check = sourceChecks[offset++];
      if (draft) return data.texts?.[id] || '';
      const rawSrc = data.texts?.[id] || '';
      const ev = typeof check?.evidence === 'string' ? check.evidence.trim() : '';
      if (
        check?.id !== id ||
        check.supported !== true ||
        ev.length < 8 ||
        !(rawSrc.includes(ev) || fold(rawSrc).text.includes(fold(ev).text))
      )
        return '';
      return ev;
    });
    if (!draft && quotes.some((q) => !q)) return add(text, 'insufficient', 'BLOCK', 'BAD_QUOTE');
    if (facts.some((id) => !Object.hasOwn(data.facts, id))) return add(text, 'insufficient', 'BLOCK', 'FORMAT');
    if (location !== 'body' && !refs.length && !facts.length) {
      const label =
        /^(?:摘要|引言|相关工作|方法|方法设计|实验|实验设置|实验结果|消融实验|分析|讨论|结论|局限|局限性|背景|附录|致谢|参考文献|abstract|introduction|related work|background|methods?|methodology|experiments?|experimental setup|results?|ablation(?:\s+study)?|analysis|discussion|limitations?|conclusions?|appendix|acknowledgments?|references?)$/i;
      const goal =
        /^(?:根据调研出处和实测结果分章撰写论文，回答「[^」]+」|(?:请|目标是|旨在|如何|能否|探索|研究能否|写一篇|撰写).+)$/;
      const topic = registry.list().some(plugin => plugin.descriptiveTitle?.(words));
      // Domain-agnostic descriptive academic title (no universal claims, no fabricated numbers, no outcome assertions)
      // Only for the paper and chapter titles: a figure caption describes results, so it still needs its evidence.
      const genericAcademicTitle = (location === 'title' || location === 'heading') && words.length >= 2 && words.length <= 100
        && !universal.test(words)
        && !/\p{Number}/u.test(words)
        && !/(?:优于|超越|提高|提升|降低|减少|达到|实现|证明|解决|稳定|鲁棒|安全|可靠|有效|高效|精确|准确|显著|更快|更好|最优|领先|outperform|achiev|improv|reduc|beat|sota|best|stable|robust|safe|reliabl|effective|efficient|accurate|significant|faster|better|superior|optimal)/i.test(words)
        && /(?:研究|分析|评估|方法|架构|框架|模型|算法|系统|设计|综述|调查|对比|基准|协议|study|analysis|method|framework|model|architecture|algorithm|survey|benchmark|evaluation|protocol|towards|for|on)\b|(?:研究|分析|评估|方法|架构|框架|模型|算法|系统|设计|综述|调查|对比|基准|协议)$/i.test(words);
      if (label.test(words) || goal.test(words) || topic || genericAcademicTitle) return;
    }
    const evidence = [...quotes, ...facts.map((id) => data.facts[id] + ' ' + (data.factInfo?.[id]?.scope || ''))];
    const locations = quotes.flatMap((q,i) => spots(data.sources?.[Number(refs[i].slice(1))-1] + ' ' + around(data.texts?.[refs[i]],q)));
    const measured = SPOTS.reduce((text,[re]) => text.replace(re,''), words).replace(/\b[A-Za-z]+\d+\b/gi,'');
    const mismatch = facts.some(id => {
      const shown = (section.factStyle === 'value' ? data.values?.[id] : null) ?? data.prose?.[id] ?? data.facts[id];
      return !data.facts[id] || !matchesNumbers(shown, [data.facts[id]]);
    });
    if (!draft && (mismatch || spots(words).some(place => !locations.includes(place)) ||
        refs.some(id => !data.sources?.[Number(id.slice(1))-1]) || (evidence.length && !matchesNumbers(measured,evidence))))
      return add(text, 'contradicted', 'BLOCK', 'MISMATCH');
    for (const id of facts) {
      const info = data.factInfo?.[id];
      if (info?.type !== 'measurement' || info.alternative || info.value != null || !data.values?.[id]) continue;
      const round = data.experiments?.find(e => e.request === info.request)?.rounds?.find(r => r.n === info.round);
      const value = round?.metrics?.[info.key];
      if (!Number.isFinite(value) || String(data.values[id]).replace(/\s/g,'') !== Number(value.toPrecision(6)) + (info.unit || '').replace(/\s/g,''))
        return add(text, 'contradicted', 'BLOCK', 'MISMATCH');
    }
    let registers = (data.registers || []).filter(Boolean);
    const bindings = facts.map((id) => data.factInfo?.[id]).filter((f) => f?.register);
    if (bindings.length)
      registers = registers.filter((r) => bindings.some((f) => f.register === r.protocol && f.request === r.request));
    else if (registers.length > 1) registers = [];
    const tokens = tags(words);
    const wide = universal.test(words);
    if (wide) {
      const checkpoints = tokens.filter((t) => t.startsWith('checkpoint:')).map((t) => t.slice(11));
      const modes = tokens.filter((t) => t.startsWith('mode:')).map((t) => t.slice(5));
      // A test in simulation cannot disprove a claim about real hardware, or vice versa.
      const compatible = registers.filter((r) =>
        tokens.filter((t) => ['0', '1', '2', '3', '4', '5'].includes(t)).every((t) => tags(r.scope || '').includes(t))
      );
      const selected = compatible
        .flatMap((r) => r.rows)
        .filter(
          (r) => (!checkpoints.length || checkpoints.includes(r.checkpoint)) && (!modes.length || modes.includes(r.mode))
        );
      const decisions = compatible.map(reg => registry.get(reg.type)?.proofRule?.(words, reg, bindings,
        selected.filter(row => reg.rows.includes(row))));
      const contrary = decisions.includes('contradicted');
      if (contrary) return add(text, 'contradicted', 'BLOCK', 'COUNTEREXAMPLE');
      if (!compatible.length || !selected.length)
        return add(text, 'insufficient', 'REVIEW', registers.length ? 'OUTSIDE_SCOPE' : 'NO_REGISTER');
      if (selected.some((r) => !['passed', 'below'].includes(r.status)))
        return add(text, 'insufficient', 'REVIEW', 'INCOMPLETE');
      if (!restricted.test(words) || /任何|任意|总是|无论/.test(words))
        return add(text, 'insufficient', 'REVIEW', 'OUTSIDE_SCOPE');
      if (decisions.length === 1 && decisions[0] === 'supported')
        return add(text, 'supported', 'ALLOW', '');
      return add(text, 'insufficient', 'REVIEW', 'UNCHECKED');
    }
    if (tokens.some((t) => !evidence.some((q) => tags(q).includes(t))))
      return add(text, 'insufficient', 'REVIEW', 'DIFFERENT_MEASURE');
    if (
      !words ||
      (facts.length &&
        /^(?:按同样的条件评估|评估记录显示|实测记录显示|实验记录显示|结果为|结果|实测|记录|其中|本轮|，|,|\s)*$/.test(words))
    )
      return add(text, 'supported', 'ALLOW', '');
    if (facts.length && !refs.length && factLabel(words)) return add(text, 'supported', 'ALLOW', '');
    if (evidence.some((q) => fold(q).text.split(/[。！？]/).some((sentence) => normalize(sentence) === normalize(fold(words).text))))
      return add(text, 'supported', 'ALLOW', '');
    // 「我们做了两轮实验」 only says how the study ran: allowed when the count is the number of rounds an experiment kept
    // (a real run, 2026-12-12, sent it to the person to sign off).
    const ran = !facts.length && !refs.length && /^(?:我们|本文|本研究|本实验)?(?:一共|总共|共|先后)?(?:做|进行|开展|跑|完成)了?\s*([一二两三四五六七八九十]|\d{1,2})\s*(?:轮|次)(?:对照|独立)?(?:实验|训练|测试)?$/.exec(words);
    if (ran) {
      const n = /\d/.test(ran[1]) ? Number(ran[1]) : ' 一二三四五六七八九十'.indexOf(ran[1].replace('两', '二'));
      if ((data.experiments || []).some((exp) => exp.rounds?.length === n)) return add(text, 'supported', 'ALLOW', '');
    }
    if (
      !facts.length &&
      !refs.length &&
      /^(?:下文介绍|详见下文|本章小结|材料不足|尚待验证|有待进一步验证|本文结构如下|本章安排如下|接下来介绍|如下所示|如图所示|如表所示|详见附录|具体设置如下|综上|总而言之|下面分析|下面讨论|下面给出|以下说明|据此)[。！：:]?$/.test(words)
    )
      return;
    return add(text, 'insufficient', 'REVIEW', 'UNCHECKED');
  }
  function scan(value, location) {
    const { fold } = require('./paper-sources');
    for (const s of sentences(value)) {
      const sRefs = [...s.matchAll(/\[\[(S\d+)\]\]/g)].map((m) => m[1]);
      const sWords = s.replace(/\[\[S\d+\]\]|\{\{F\d+\}\}/g, '').trim();
      // Do not break a cited compound sentence on "并且/and/therefore" when the whole sentence already matches a cited source sentence.
      const wholeMatched = sRefs.length > 0 && !universal.test(sWords) && sRefs.some((id) => {
        const folded = fold(data.texts?.[id] || '').text;
        return folded.split(/[。！？]/).some((orig) => normalize(orig) === normalize(fold(sWords).text));
      });
      if (wholeMatched) {
        clause(s, location);
        continue;
      }
      for (const line of s.split(/(?:并且|而且|因此|所以|从而|\band\b|\btherefore\b)/i).filter((x) => x.trim()))
        clause(line.trim(), location);
    }
  }
  scan(body, 'body');
  scan(title, 'title');
  scan(heading, 'heading');
  for (const cap of captions) scan(cap, 'caption');
  const decision = results.some((r) => r.decision === 'BLOCK')
    ? 'BLOCK'
    : results.some((r) => r.decision === 'REVIEW')
      ? 'REVIEW'
      : 'ALLOW';
  return {
    decision,
    ...(decision === 'REVIEW' && results.some(r => r.code === 'STRENGTH_DRIFT') ? { reason: 'STRENGTH_DRIFT' } : {}),
    ...(driftPair ? { driftPair } : {}),
    results,
    identity: digest([
      body,
      title,
      heading,
      captions,
      sourceChecks,
      data.facts,
      data.texts,
      data.registers,
      reviewPass,
      expertProblems,
      ...(driftPair ? [driftPair] : []),
    ]),
  };
}
function feedback(gate) {
  return [
    ...new Set(
      gate.results
        .filter((r) => r.decision !== 'ALLOW')
        .map(
          (r) =>
            (r.relation === 'contradicted' ? '有实测反例' : r.decision === 'BLOCK' ? '格式或审核未通过' : '材料还不够') +
            '：' +
            r.reason +
            (r.text ? '（' + r.text + '）' : '')
        )
    ),
  ].join('\n');
}
// REVIEW means the software cannot verify a sentence by itself. The person reads those sentences once and signs them off; the
// sign-off covers exactly that text and those sentences. BLOCK (a counterexample, a rejected review, a bad quote) is never
// signed away.
const signed = (c, heading) => digest([c.body, c.captions || [], heading || '']);
function waitingSection(state) {
  const section = state?.paper?.sections?.[state.paper.index];
  return state?.status === 'waiting' && section?.body && section.proof?.decision === 'REVIEW' ? section : null;
}
function signoff(c, gate, heading) {
  if (gate?.decision !== 'REVIEW') throw new Error('这一章没有待你核对的句子');
  return { body: signed(c, heading), ...(gate.driftPair ? { driftPair: gate.driftPair } : {}), clauses: gate.results.filter((r) => r.decision === 'REVIEW').map((r) => r.text), at: Date.now() };
}
function accepted(c, gate, heading) {
  if (gate?.decision === 'ALLOW') return true;
  if (gate?.decision !== 'REVIEW' || !c.signoff || c.signoff.body !== signed(c, heading)) return false;
  if (gate.driftPair && c.signoff.driftPair !== gate.driftPair) return false;
  return gate.results.filter((r) => r.decision === 'REVIEW').every((r) => c.signoff.clauses.includes(r.text));
}
// A sentence as the person reads it: each {{F}} spelled out as it reads in the paper, each [[S]] as [S]. A fact the evidence
// does not hold stays as written, so a broken placeholder is still visible (the to-do card showed 「{{F25}」, 2026-12-12).
function spelled(text, data = {}) {
  return String(text || '')
    .replace(/\{\{(F\d+)\}\}/g, (m, id) => data.prose?.[id] ?? data.facts?.[id] ?? m)
    .replace(/\[\[(S\d+)\]\]/g, '[$1]');
}
module.exports = { around, spots, universal, assess, sentences, feedback, signoff, accepted, waitingSection, spelled };

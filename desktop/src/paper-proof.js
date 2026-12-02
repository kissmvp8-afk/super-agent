'use strict';
const { digest } = require('./research-protocol');
const messages = {
  OUTSIDE_SCOPE: '现有证据只覆盖较小的范围',
  COUNTEREXAMPLE: '同一范围内已有实测反例',
  NO_REGISTER: '缺少事前实验清单，无法确认全部实验',
  INCOMPLETE: '清单中仍有未测、缺值或出错的组',
  UNCHECKED: '这一句缺少能支持它的原文或实测记录',
  DIFFERENT_MEASURE: '指标、统计方式或数值的性质不一致',
  SOURCE_CHANGED: '原文或实验记录有变动，需要重新核查',
  REJECTED: '上一轮独立审核或专家必须项没有通过',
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
function normalize(s) {
  return clean(s)
    .replace(/(?:固定|控制|限定)(?:机器人的)?(?:起始速度|初始速度|初速度)/g, '控初速')
    .replace(/制动距离|停车距离|刹停距离/g, '刹车距离')
    .replace(/测量|测定|测出/g, '测')
    .replace(/以后|之后|随后|然后|再|后/g, '')
    .replace(/资料记载|资料指出|原文指出|文中记载|本研究|我们|在相同条件下/g, '');
}
function assess(
  { title = '', body = '', sourceChecks = [], reviewPass = true, expertProblems = [], captions = [], rejectedBodies = [] },
  data,
  { draft = false, heading = '' } = {}
) {
  const results = [];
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
      const topic = /^(?:(?:tita|sac|机器人)\s*)?(?:制动|刹车|停车|仿真|控制)(?:研究|评估|实验|协议|方法|分析)?$/i;
      // Domain-agnostic descriptive academic title (no universal claims, no fabricated numbers, no outcome assertions)
      // Only for the paper and chapter titles: a figure caption describes results, so it still needs its evidence.
      const genericAcademicTitle = (location === 'title' || location === 'heading') && words.length >= 2 && words.length <= 100
        && !universal.test(words)
        && !/\p{Number}/u.test(words)
        && !/(?:优于|超越|提高|提升|降低|减少|达到|实现|证明|解决|稳定|鲁棒|安全|可靠|有效|高效|精确|准确|显著|更快|更好|最优|领先|outperform|achiev|improv|reduc|beat|sota|best|stable|robust|safe|reliabl|effective|efficient|accurate|significant|faster|better|superior|optimal)/i.test(words)
        && /(?:研究|分析|评估|方法|架构|框架|模型|算法|系统|设计|综述|调查|对比|基准|协议|study|analysis|method|framework|model|architecture|algorithm|survey|benchmark|evaluation|protocol|towards|for|on)\b|(?:研究|分析|评估|方法|架构|框架|模型|算法|系统|设计|综述|调查|对比|基准|协议)$/i.test(words);
      if (label.test(words) || goal.test(words) || topic.test(words) || genericAcademicTitle) return;
    }
    const evidence = [...quotes, ...facts.map((id) => data.facts[id] + ' ' + (data.factInfo?.[id]?.scope || ''))];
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
      const survival = /存活|surviv/i.test(words),
        task = /任务通过|任务达标/.test(words);
      const stopping = /停车|刹车|制动|达标|通过/.test(words);
      const contrary = selected.some((r) => {
        const a = r.history.find((h) => r.chosen != null && h.attempt === r.chosen);
        if (!a || r.status !== 'below') return false;
        if (survival || task) return (survival && a.survived === false) || (task && a.taskPass === false);
        return stopping && (a.taskPass === false || /指标|达标/.test(words));
      });
      if (contrary) return add(text, 'contradicted', 'BLOCK', 'COUNTEREXAMPLE');
      if (!compatible.length || !selected.length)
        return add(text, 'insufficient', 'REVIEW', registers.length ? 'OUTSIDE_SCOPE' : 'NO_REGISTER');
      if (selected.some((r) => !['passed', 'below'].includes(r.status)))
        return add(text, 'insufficient', 'REVIEW', 'INCOMPLETE');
      if (!restricted.test(words) || /任何|任意|总是|无论/.test(words))
        return add(text, 'insufficient', 'REVIEW', 'OUTSIDE_SCOPE');
      if (
        /^(?:在)?(?:所测|已测|本次|这些|上述|协议内)(?:受控)?(?:初态|轨迹|实验|组|中|下|的|，|\s)*(?:全部|均)(?:存活|任务通过|任务达标)$/.test(
          words
        ) &&
        compatible.length === 1 &&
        (!survival || bindings.some((f) => f.key === 'survived')) &&
        (!task || bindings.some((f) => f.key === 'taskPassed')) &&
        bindings.some((f) => f.register === compatible[0].protocol) &&
        (task || survival) &&
        selected.every((r) => {
          const a = r.history.find((h) => h.attempt === r.chosen);
          return (!task || a?.taskPass) && (!survival || a?.survived);
        })
      )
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
    if (evidence.some((q) => fold(q).text.split(/[。！？]/).some((sentence) => normalize(sentence) === normalize(fold(words).text))))
      return add(text, 'supported', 'ALLOW', '');
    if (
      !facts.length &&
      !refs.length &&
      /^(?:下文介绍|详见下文|本章小结|材料不足|尚待验证|有待进一步验证|本文结构如下|本章安排如下|接下来介绍|如下所示|如图所示|如表所示|详见附录|具体设置如下|综上|总而言之|下面分析|下面讨论|下面给出|以下说明|据此)[。！：:]?$/.test(words)
    )
      return;
    return add(text, 'insufficient', 'REVIEW', 'UNCHECKED');
  }
  function scan(value, location) {
    // The existing editor permits a citation immediately after the full stop.
    const { fold } = require('./paper-sources');
    const text = String(value).replace(/([。！？])\s*((?:\[\[S\d+\]\])+)/g, '$2$1');
    for (const sentence of text
      .split(/(?:[。！？；;\n]+|(?<!\d)\.(?=\s|$))/)
      .filter((x) => x.trim())) {
      const s = sentence.trim();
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
  return { body: signed(c, heading), clauses: gate.results.filter((r) => r.decision === 'REVIEW').map((r) => r.text), at: Date.now() };
}
function accepted(c, gate, heading) {
  if (gate?.decision === 'ALLOW') return true;
  if (gate?.decision !== 'REVIEW' || !c.signoff || c.signoff.body !== signed(c, heading)) return false;
  return gate.results.filter((r) => r.decision === 'REVIEW').every((r) => c.signoff.clauses.includes(r.text));
}
module.exports = { assess, feedback, signoff, accepted, waitingSection };

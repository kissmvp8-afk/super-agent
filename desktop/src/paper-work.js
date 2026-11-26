'use strict';
const paper = require('./paper');
const { splitReport } = require('./floor-mail');
function configure(s, value) {
  const opts = paper.options(value);
  if (s.paper?.sections?.some((c) => c.body) || s.status === 'running' || s.status === 'done')
    throw new Error('本稿已开始写作，请在开写前调整章节');
  s.paper = { ...opts, sections: opts.chapters.map((title) => ({ title, attempt: 0 })), index: 0 };
}
async function advance(engine, s, signal) {
  const p = s.paper;
  p.evidence ??= await engine.paperEvidence(s.folder, s.request);
  if (engine.paperSources) p.evidence.texts = { ...p.evidence.texts, ...(await engine.paperSources(s.folder, p.evidence)) };
  const sourceList = p.evidence.sources
    .map((text, i) => {
      const id = 'S' + (i + 1);
      return id + ' ' + text + '\n原文：' + (p.evidence.texts?.[id]?.slice(0, 3500) || '原文暂不可读，此出处不能用于支持断言');
    })
    .join('\n');
  engine.save(s);
  while (p.index < p.sections.length) {
    const c = p.sections[p.index],
      feedback = c.feedback || '';
    const reviewing = Boolean(c.body);
    const { maker, checker } = engine.who(c.author);
    const provider = reviewing ? checker : maker;
    if (!provider || (reviewing && provider === c.author)) throw new Error('需要连接另一家 AI 独立复核这一章');
    const instructions = reviewing
      ? '按正文顺序逐处核对引用。同一出处提到两次也要分别核对所支持的论断，给出原文依据。证据不足或数据陈述不成立须退回。返回 {pass,note,sourceChecks:[{id:"S1",supported:true,evidence:"逐字引用能支持该论断的一段原文"}],expertChecks:[]}。\n待审正文：' +
        c.body
      : '写这一章的完整正文。引用用 [[S编号]]，实验数字只能用 {{F编号}}，每个 F 会展开成含轮次、指标和单位的完整实测短句。不要手写数字。软件会插入实测图表。材料不足时说明局限。返回 {body:"正文"}。';
    const prompt =
      '论文分章写作 · ' +
      (reviewing ? '独立复核' : '起草') +
      '\n目标：' +
      s.goal +
      '\n本章：' +
      c.title +
      '\n目录：' +
      p.chapters.join('、') +
      '\n调研出处：\n' +
      sourceList +
      '\n核准实测记录：\n' +
      JSON.stringify(p.evidence.facts) +
      '\n上次意见：' +
      feedback +
      '\n' +
      instructions +
      engine.manager.context(s.folder, s.request) +
      '\n用 <<<CHAPTER_JSON 和 CHAPTER_JSON>>> 两行包住 JSON。';
    const result = await engine.runAI(provider, prompt, {
      mode: 'plan',
      signal,
      purpose: s.goal.slice(0, 40) + ' · ' + c.title + ' · ' + (reviewing ? '复核' : '起草'),
      activity: { folder: s.folder, request: s.request, step: p.index + '-' + (reviewing ? 'review' : 'draft'), name: c.title },
    });
    signal.throwIfAborted();
    const report = splitReport(result.tail || result.output || '');
    const match = report.clean.match(/<<<CHAPTER_JSON\s*([\s\S]+?)\s*CHAPTER_JSON>>>/);
    let issue = '';
    if (!reviewing) c.attempt++;
    try {
      if (!match) throw new Error('本章报告格式不完整');
      const answer = JSON.parse(match[1]);
      if (!reviewing) {
        c.author = provider;
        c.body = paper.checkBody(answer.body, p.evidence);
        s.step = 'review';
      } else {
        issue = paper.checkReview(answer, c.body, p.evidence);
        if (answer.expertCandidate) engine.manager.suggest?.(s.folder, s.request, answer.expertCandidate);
        const assessed = engine.manager.inspect?.(
          s.folder,
          s.request,
          'chapter-' + p.index,
          c.attempt,
          { sources: paper.refs(c.body), independent: true },
          answer.expertChecks,
        );
        if (assessed) {
          issue = [issue, ...assessed.problems].filter(Boolean).join('；');
          c.advice = assessed.advice;
        }
        if (!issue) {
          c.reviewer = provider;
          c.sourceChecks = answer.sourceChecks;
          c.review = answer.note;
          p.index++;
          s.step = 'draft';
        }
      }
    } catch (e) {
      issue = e instanceof SyntaxError ? '本章报告格式不完整' : e.message;
    }
    if (issue) {
      c.feedback = issue;
      c.body = null;
      s.step = 'draft';
      if (c.attempt >= 3) {
        c.attempt = 0;
        engine.save(s);
        throw new Error('「' + c.title + '」三稿未通过：' + issue);
      }
    }
    engine.save(s);
    if (report.messages.length) await engine.manager.deliver(s.folder, s.request, report.messages);
  }
  s.step = 'publish';
  p.bundle = await paper.build(engine.paperRoot, s);
  s.draft = {
    title: s.goal,
    chapters: p.chapters,
    sources: paper.citedSources(p.sections, p.evidence).map((s) => s.text),
    revision: p.bundle.revision,
    paper: '../论文/' + s.request + '/论文.md',
  };
  s.handoff = s.goal + '\n' + p.chapters.join('、') + '\n参考文献：' + s.draft.sources.join('、');
  s.advice = [...new Set(p.sections.flatMap((c) => c.advice || []))];
  await engine.publish(s);
  s.status = 'done';
  engine.save(s);
}
module.exports = { configure, advance };

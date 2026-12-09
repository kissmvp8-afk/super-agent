'use strict';
const paper = require('./paper');
const proof = require('./paper-proof');
const disclosure = require('./ai-disclosure');
const { assetKinds, scanPromptInjection } = require('./paper-integrity');
const { splitReport } = require('./floor-mail');
const { runWithRelay, requireReport } = require('./provider-relay');
function configure(s, value) {
  const opts = paper.options(value);
  if (s.paper?.sections?.some((c) => c.body) || s.status === 'running' || s.status === 'done')
    throw new Error('本稿已开始写作，请在开写前调整章节');
  s.paper = { ...Object.fromEntries(['aiDisclosure','reporting','highlights','authorship','figureColumns'].filter(k=>s.paper?.[k]!==undefined).map(k=>[k,s.paper[k]])), ...opts, sections: opts.chapters.map((title) => ({ title, attempt: 0 })), index: 0 };
}
function reviseSection(s, index, note) {
  if (!s?.paper?.sections) throw new Error('这份文档不是分章论文');
  if (s.status === 'running') throw new Error('正在写作中，请等这一步停下后再修改章节');
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= s.paper.sections.length) throw new Error('找不到这一章');
  const words = typeof note === 'string' ? note.trim() : '';
  if (!words || words.length > 1200) throw new Error('请用 1～1200 字说明这一章想怎么改');
  const c = s.paper.sections[i];
  if (!c.body && !c.previousBody) throw new Error('这一章还没有初稿');
  if (c.body) c.previousBody = c.body;
  for (const [step, by, model, at] of [['draft', c.author, c.authorModel, c.authoredAt], ['review', c.reviewer || c.checker, c.checkerModel, c.reviewedAt]]) {
    if (typeof by === 'string' && !(c.aiCalls || []).some(call => call.step === step && call.by === by))
      (c.aiCalls ??= []).push({ step, by, model, at });
  }
  c.feedback = '用户修改意见：' + words;
  c.body = null;
  c.attempt = 0;
  delete c.author;
  delete c.reviewer;
  delete c.review;
  delete c.reviewPass;
  delete c.sourceChecks;
  delete c.proof;
  delete c.proofIdentity;
  delete c.signoff;
  delete c.argument;
  delete c.expertProblems;
  s.paper.index = i;
  s.step = 'draft';
  s.status = 'idle';
  s.error = null;
  return s;
}
function reformat(s, format) {
  if (!s?.paper?.bundle || s.status !== 'done') throw new Error('请等论文交付后再切换模板');
  if (!Object.hasOwn(paper.CLASSES, format)) throw new Error('不支持这种论文模板');
  s.paper.format = format;
  if(s.paper.figureColumns==='oneAndHalf' && !['nature','science','cell'].includes(format))s.paper.figureColumns='single';
  return s;
}
function correctEvidence(s, input) {
  const c = s.paper?.sections[s.paper.index];
  if (!c?.proof || c.proof.decision === 'ALLOW' || s.status !== 'waiting') throw new Error('这一章没有待核实的正文');
  if (!scanPromptInjection(input.body).clean) throw Error('PROMPT_INJECTION · 请先清除正文中的隐藏或诱导指令');
  const body = paper.checkBody(input.body, s.paper.evidence);
  if (typeof input.title === 'string' && input.title.trim() && input.title.length <= 300) s.paper.title = input.title.trim();
  if (Array.isArray(input.captions) && input.captions.every(t => typeof t === 'string' && t.length <= 300)) c.captions = input.captions.slice(0, 8);
  c.previousBody ||= c.body;
  c.body = body;
  delete c.argument;
  delete c.sourceChecks;
  delete c.reviewPass;
  delete c.proof;
  delete c.proofIdentity;
  delete c.reviewer;
  delete c.signoff;
  s.step = 'review';
}

function confirmEvidence(s, input) {
  const c = proof.waitingSection(s);
  if (!c) throw Object.assign(new Error('这一章已经处理过或暂时没有待核对的句子'), { status: 409 });
  if (Object.hasOwn(input, 'identity') && (typeof input.identity !== 'string' || input.identity !== c.proof.identity)) {
    throw Object.assign(new Error('正文或材料已更新，请看最新的一版再确认'), { status: 409 });
  }
  c.signoff = proof.signoff(c, c.proof, s.paper.title || s.goal);
}

async function evidenceFor(engine, s) {
  const evidence = await engine.paperEvidence(s.folder, s.request);
  if (!evidence.customFigures) evidence.customFigures = s.paper?.evidence?.customFigures || s.paper?.customFigures || [];
  const { normalizeFiles } = require('./floor-materials');
  const { LOCAL_TEXT } = require('./paper-sources');
  const attachments = (s.userNotes || []).flatMap(n => normalizeFiles(n.files)).filter(file => LOCAL_TEXT.test(file));
  if (attachments.length || s.paper?.supplementSources?.length) {
    const additions = [...new Set([...(s.paper.supplementSources || []), ...attachments.map(file => '[[' + file + ']]')])];
    s.paper.supplementSources = additions;
    // Preserve citation numbers in existing chapters when a later floor delivers another source.
    const current = [...new Set([...evidence.sources, ...additions])];
    const sources = (s.paper.evidence?.sources || []).map(label => current.includes(label) ? label : '');
    for (const label of current) if (!sources.includes(label)) sources.push(label);
    const texts = {};
    for (const [i, label] of evidence.sources.entries()) {
      const text = evidence.texts?.['S' + (i + 1)];
      if (text) texts['S' + (sources.indexOf(label) + 1)] = text;
    }
    Object.assign(evidence, { sources, texts });
  }
  if (!engine.paperSources) return evidence;
  const resolved = await engine.paperSources(s.folder, evidence);
  return { ...evidence, texts: { ...evidence.texts, ...resolved } };
}

function planRebuttal(s, text) {
  if (!s?.paper?.bundle) throw new Error('请等论文成品生成后再拆解审稿意见');
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw || raw.length > 20000) throw new Error('请粘贴 1～20000 字的审稿意见');
  const items = paper.bib.buildRebuttalPlan(raw);
  if (!items.length) throw new Error('未能从输入中拆出具体的审稿意见条款');
  s.paper.rebuttal = { at: Date.now(), items };
  return s.paper.rebuttal;
}

function updateRebuttalItem(s, itemId, patch = {}) {
  const list = s?.paper?.rebuttal?.items;
  if (!Array.isArray(list)) throw new Error('还没有拆解审稿意见');
  const item = list.find(x => x.id === itemId);
  if (!item) throw new Error('找不到这条审稿意见');
  if (patch.status && ['pending', 'in_progress', 'done'].includes(patch.status)) item.status = patch.status;
  if (typeof patch.response === 'string') item.response = patch.response.trim().slice(0, 2000);
  if (Array.isArray(patch.tickets)) item.tickets = patch.tickets.filter(t => typeof t === 'string').slice(0, 4);
  return item;
}

// The reply to the reviewers, point by point, from what the user wrote for each comment. Nothing is invented:
// a comment without an answer yet says so, so the letter is never sent with a silent gap.
function rebuttalLetter(s) {
  const items = s?.paper?.rebuttal?.items;
  if (!Array.isArray(items) || !items.length) throw new Error('还没有拆解审稿意见');
  const english = !/[\u4e00-\u9fff]/.test(items.map(x => x.comment).join(''));
  const lines = english
    ? ['Dear Reviewers,', '', 'We thank the reviewers for their careful reading and constructive comments. Below we respond to each point.', '']
    : ['尊敬的审稿人：', '', '感谢各位审稿人的仔细审阅和宝贵意见。以下逐条回复。', ''];
  for (const item of items) {
    lines.push((english ? '**' + item.id + ' (Reviewer comment).** ' : '**' + item.id + '（审稿意见）** ') + item.comment, '');
    lines.push((english ? '**Response.** ' : '**回复：** ') + (item.response || (english ? '[TODO: response not written yet]' : '【待补：这一条还没写回复】')), '');
  }
  lines.push(english ? 'Sincerely,' : '此致', english ? 'The Authors' : '作者');
  s.paper.rebuttal.letter = { at: Date.now(), text: lines.join('\n'), missing: items.filter(x => !x.response).map(x => x.id) };
  return s.paper.rebuttal.letter;
}

function refreshDisclosure(engine, s) {
  const p = s.paper;
  const config = p.aiDisclosure ??= {};
  if (engine.disclosureSources) config.upstreamEntries = disclosure.collectLedger({
    ...engine.disclosureSources(s.folder, s.request), paperDoc: { folder: s.folder, paper: {} } });
  const route = disclosure.forPaper(s);
  Object.assign(config, { ledger: route.entries, warnings: route.warnings, blockingViolations: route.blockingViolations,
    placements: route.placements, statements: route.statements, effectiveVenue: route.venueId });
  return config;
}

function updateDisclosure(engine, s, action, input = {}) {
  if (!s.paper || s.status === 'running') throw Error('请在论文写作暂停后更新合规记录');
  const config = refreshDisclosure(engine, s);
  if (action === 'figure-meta-update') {
    const figures = s.paper.evidence?.customFigures || s.paper.customFigures || [];
    const fig = Number.isInteger(input.index) && figures[input.index];
    if (!fig || !assetKinds.includes(input.assetKind) || typeof input.aiAssisted !== 'boolean')
      throw Error('请选择有效的自定义图、类型以及 AI 辅助状态');
    Object.assign(fig, { assetKind: input.assetKind, aiAssisted: input.aiAssisted, aiTool: String(input.aiTool || '').slice(0, 100) });
  } else {
    if (Object.hasOwn(input, 'venueId')) {
      if (input.venueId !== '' && !disclosure.venues.has(input.venueId)) throw Error('目标刊会无效');
      config.venueId = input.venueId;
    }
    const normalize = entry => disclosure.normalizeEntry(entry, { context: { extraSensitive: [s.folder] } });
    if (Object.hasOwn(input, 'manualEntries')) {
      if (!Array.isArray(input.manualEntries)) throw Error('手工台账格式不对');
      config.manualEntries = input.manualEntries.map(normalize);
    }
    if (input.entry) {
      const entry = normalize(input.entry);
      config.manualEntries = [...(config.manualEntries || []).filter(e => e.id !== entry.id && e.id !== input.replaceId), entry];
    }
    if (input.removeId) config.manualEntries = (config.manualEntries || []).filter(e => e.id !== input.removeId);
    if (input.confirmation) {
      const c = input.confirmation, entry = config.ledger.find(e => e.id === c.id);
      if (!entry || c.verificationKey && c.verificationKey !== entry.verificationKey) throw Error('AI 使用记录已更新，请刷新后核验');
      const checked = normalize({ ...entry, humanVerification: c.humanVerification, privacyConfirmed: c.privacyConfirmed });
      (config.confirmations ??= {})[entry.id] = { verificationKey: entry.verificationKey, humanVerification: checked.humanVerification, privacyConfirmed: checked.privacyConfirmed };
    }
  }
  return refreshDisclosure(engine, s);
}

async function buildBundle(engine, s, retryPdf = false) {
  refreshDisclosure(engine, s);
  const refs = {};
  for (const { id, text } of paper.citedSources(s.paper.sections, s.paper.evidence)) {
    const prior = s.paper.references?.[id];
    if (prior?.source === text) refs[id] = prior;
    else if (engine.paperReference) {
      const meta = await engine.paperReference(id, text);
      if (meta) refs[id] = { source: text, meta };
    }
  }
  s.paper.references = refs;
  const secMap = Object.fromEntries((s.paper.sections || []).map(c => [c.title, c]));
  s.paper.numericAudit = paper.bib.auditNumericConsistency(secMap, s.paper.evidence);
  // Before submission: page budget, double-blind, formula delimiters, a limitations section (shown on the paper page).
  if(engine.reportingContext && s.paper.reporting) s.paper.reportingEvidence=engine.reportingContext(s.folder,s.request);
  s.paper.preflight = paper.CLASSES[s.paper.format] ? paper.preflightManuscript(s) : null;
  return paper.build(engine.paperRoot, s, undefined, retryPdf);
}

async function advance(engine, s, signal) {
  const p = s.paper;
  p.evidence = await evidenceFor(engine, s);
  paper.checkManuscript(s);
  const sourceList = p.evidence.sources
    .map((text, i) => {
      const id = 'S' + (i + 1);
      return id + ' ' + text + '\n原文：' + (p.evidence.texts?.[id]?.slice(0, 3500) || '原文暂不可读，此出处不能用于支持断言');
    })
    .join('\n');
  for(let i=0;i<p.index;i++) {
    const old=p.sections[i];
    if(!old.proofIdentity)continue;
    const gate=proof.assess(old,p.evidence,{heading:p.title||s.goal});
    if(gate.identity!==old.proofIdentity || !proof.accepted(old,gate,p.title||s.goal)) {
      p.index=i;
      old.proof=gate;
      delete old.proofIdentity;
      engine.save(s);
      if(!proof.accepted(old,gate,p.title||s.goal))throw new Error(proof.feedback(gate));
      break;
    }
  }
  engine.save(s);
  while (p.index < p.sections.length) {
    if(engine.manager?.waitingTickets?.(s.folder,s.request)){s.waitingForTicket=true;s.status='waiting';engine.save(s);return;}
    delete s.waitingForTicket;
    const c = p.sections[p.index],
      feedback = c.feedback || '';
    if(c.body && c.proof?.decision && c.proof.decision!=='ALLOW') {
      c.proof=proof.assess(c,p.evidence,{draft:!c.sourceChecks,heading:p.title||s.goal});
      if(!proof.accepted(c,c.proof,p.title||s.goal)) throw new Error(proof.feedback(c.proof));
      // Signed off after the independent review: the chapter is done, no second review call.
      if(c.reviewer && c.proofIdentity===c.proof.identity) { p.index++; s.step='draft'; engine.save(s); continue; }
    }
    // When revising an earlier chapter, skip subsequent chapters that are already independently reviewed and still valid.
    if (c.body && c.reviewer && c.author && c.reviewer !== c.author) {
      const gate = proof.assess(c, p.evidence, { heading: p.title || s.goal });
      if ((!c.proofIdentity || c.proofIdentity === gate.identity) && proof.accepted(c, gate, p.title || s.goal)) {
        c.proof = gate;
        c.proofIdentity = gate.identity;
        p.index++;
        s.step = 'draft';
        engine.save(s);
        continue;
      }
    }
    const reviewing = Boolean(c.body);
    const { maker, checker, model, checkerModel } = engine.who(c.author,'writing',reviewing?'review':'draft');
    let provider = reviewing ? checker : maker;
    let usedModel;
    const stepModel = reviewing ? checkerModel : model;
    if (!provider || (reviewing && provider === c.author)) throw new Error('需要连接另一家 AI 独立复核这一章');
    const instructions = reviewing
      ? '按正文顺序逐处核对引用。同一出处提到两次也要分别核对所支持的论断，给出逐字原文依据。只有在引用与原文不符、实测陈述失真或存在逻辑硬伤时才退回（pass:false）；忠于原意的正常学术衔接与概括应放行。返回 {pass,note,sourceChecks:[{id:"S1",supported:true,evidence:"逐字引用能支持该论断的一段原文"}],expertChecks:[]}。\n待审正文：' +
        [c.body,...(c.captions||[])].join('\n')
      : '写这一章连贯规范的学术正文。外部文献引用用 [[S编号]]，实测数字只能用 {{F编号}}（每个 F 会展开成含轮次、指标和单位的实测短句），不要手写实验结果数字；年份、章节/图表编号、模型名和符号公式可正常书写。软件会自动插入实测图表。材料不足处如实说明局限，无需过度堆砌免责套话。返回 {body:"正文"}。';
    const userNotesText = s.userNotes?.length
      ? await require('./floor-materials').formatNotesPrompt(s.folder, s.userNotes, engine.vaultOf?.(s.folder))
      : '';
    const prompt =
      '论文分章写作 · ' +
      (reviewing ? '独立复核' : '起草') +
      '\n目标：' +
      s.goal + (engine.context?.(s.folder,s.request) || '') +
      '\n本章：' +
      c.title + (c.existing ? '\n用户确认过的本章初稿（'+c.existing.path+'）。沿用原文，核对证据，只补缺项：\n'+c.existing.body : '') +
      '\n目录：' +
      p.chapters.join('、') +
      '\n调研出处：\n' +
      sourceList +
      '\n核准实测记录：\n' +
      JSON.stringify(p.evidence.facts) +
      '\n研究过程与事前/事后记录（AI 判断不当作实测；失效和失败尝试同样保留）：\n' + JSON.stringify(p.evidence.methods || []).slice(0, 16000) +
      '\n研究问题与证据地图：\n' + JSON.stringify(p.evidence.researchNotes || []).slice(0, 12000) +
      '\n上次意见：' +
      feedback + (c.previousBody ? '\n保留已经核实的部分，只修订指出的问题：'+c.previousBody : '') +
      userNotesText +
      '\n' +
      instructions +
      (reviewing ? (c.argument ? '\n本章的论证工作图，请核对主张、推理桥梁和限定条件：' + JSON.stringify(c.argument) : '')
        : '\n' + require('./research-method').ARGUMENT_PROMPT) +
      engine.manager.context(s.folder, s.request) +
      '\n用 <<<CHAPTER_JSON 和 CHAPTER_JSON>>> 两行包住 JSON。';
    const exclude = reviewing ? [c.author] : [];
    const run=async(job,extra='')=>{
      const relayCfg = engine.relay ? engine.relay({ exclude, level: job.level }) : { candidates: [], allow: () => false };
      const out=await runWithRelay({provider:job.provider,exclude,candidates:relayCfg.candidates||[],allow:relayCfg.allow||(()=>true),note:relayCfg.note,signal,
        run:pid=>{
          usedModel = pid === job.provider ? job.model : relayCfg.modelFor?.(pid);
          return engine.runAI(pid,prompt+extra,{mode:'plan',model:usedModel,signal,...(['light','normal','hard'].includes(job.level)?{level:job.level}:{}),
          purpose:s.goal.slice(0,40)+' · '+c.title+' · '+(reviewing?'复核':'起草'),
          activity:{folder:s.folder,request:s.request,step:p.index+'-'+(reviewing?'review':'draft'),name:c.title}})
          .then(r=>requireReport(r,'CHAPTER_JSON',pid));
        },
        onRelay:info=>{(s.relays??=[]).push({step:c.title+(reviewing?'·复核':'·起草'),from:info.from,to:info.to,reason:String(info.reason||'').slice(0,120),...(info.detail?{detail:info.detail}:{}),at:Date.now()});engine.save(s);}});
      provider=out.provider;
      if(out.relayed)c.relayed=out.relayed;return out.result;};
    const order=!reviewing && engine.manager.orders?await engine.manager.orders.prepare(s,s.request+'-chapter-'+p.index+'-'+c.attempt,'algorithm',
      JSON.stringify({goal:s.goal,chapter:c.title,chapterList:p.chapters,sources:p.evidence.sources,facts:p.evidence.facts,feedback}),{signal}):null;
    const result=order?await engine.manager.orders.run(s,order,run):await run({provider,model:stepModel});
    signal.throwIfAborted();
    (c.aiCalls ??= []).push({ by: provider, model: usedModel || '', at: Date.now(), step: reviewing ? 'review' : 'draft' });
    const report = splitReport(result.tail || result.output || '');
    const match = report.clean.match(/<<<CHAPTER_JSON\s*([\s\S]+?)\s*CHAPTER_JSON>>>/);
    let issue = '';
    if (!reviewing) c.attempt++;
    try {
      if (!match) throw new Error('本章报告格式不完整');
      const answer = JSON.parse(match[1]);
      for(const t of (answer.tickets || []).slice(0,3)) await engine.manager?.ticket?.(s.folder,s.request,t);
      if (!reviewing) {
        c.author = provider;
        if (!c.previousBody && c.existing?.body) c.previousBody = c.existing.body;
        // Keep the original bytes of an unsafe draft for the blocking verdict, before checkBody trims the text.
        const unsafe = typeof answer.body === 'string' && !scanPromptInjection(answer.body).clean;
        c.body = unsafe ? answer.body : paper.checkBody(answer.body, p.evidence);
        delete c.argument;
        if (answer.argument != null) c.argument = require('./research-method').argument(answer.argument, p.evidence);
        if(Array.isArray(answer.captions)) c.captions=answer.captions.filter(t=>typeof t==='string'&&t.length<=300).slice(0,8);
        delete c.reviewPass; delete c.sourceChecks; delete c.expertProblems; delete c.signoff; delete c.reviewer; delete c.proofIdentity;
        c.proof=proof.assess(c,p.evidence,{draft:true,heading:p.title||s.goal});
        s.step = 'review';
      } else {
        issue = paper.checkReview(answer, [c.body,...(c.captions||[])].join('\n'), p.evidence);
        c.reviewPass=answer.pass;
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
          c.advice = assessed.advice; c.expertProblems=assessed.problems;
        }
        if (answer.pass===false || c.expertProblems?.length) {
          (c.rejectedBodies ??= []).push(require('./research-protocol').digest([c.body,c.captions||[]]));
        }
        if (!issue) {
          c.reviewer = provider;
          c.sourceChecks = answer.sourceChecks;
          c.review = answer.note;
          c.proof=proof.assess(c,p.evidence,{heading:p.title||s.goal});
          c.proofIdentity=c.proof.identity;
          if(proof.accepted(c,c.proof,p.title||s.goal)) p.index++;
          s.step = 'draft';
        }
      }
    } catch (e) {
      issue = e instanceof SyntaxError ? '本章报告格式不完整' : e.message;
    }
    if (issue) {
      c.feedback = issue;
      c.previousBody ||= c.body;
      c.body = null; delete c.proof;
      s.step = 'draft';
      if (c.attempt >= 3) {
        c.attempt = 0;
        engine.save(s);
        throw new Error('「' + c.title + '」三稿未通过：' + issue);
      }
    }
    const hands = typeof engine.handsOff === 'function' ? engine.handsOff() : (engine.handsOff || 'watch');
    if (!reviewing && !issue && c.proof?.decision === 'REVIEW' && hands !== 'watch' && (c.proofRetries || 0) < 2) {
      c.proofRetries = (c.proofRetries || 0) + 1;
      c.feedback = '以下句子缺少原文或实测支持，请改写为严格忠于 [[S编号]] 原文或 {{F编号}} 实测记录的表述，或删去无依据断言后重写本章：\n' + proof.feedback(c.proof);
      c.previousBody ||= c.body;
      c.body = null;
      delete c.proof;
      s.step = 'draft';
      engine.save(s);
      continue;
    }
    engine.save(s);
    if(c.proof && !proof.accepted(c,c.proof,p.title||s.goal)) throw new Error(proof.feedback(c.proof));
    if (report.messages.length) await engine.manager.deliver(s.folder, s.request, report.messages);
  }
  s.step = 'publish';
  p.bundle = await buildBundle(engine, s);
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
module.exports = { updateDisclosure, refreshDisclosure, configure, reviseSection, reformat, correctEvidence, confirmEvidence, planRebuttal, updateRebuttalItem, rebuttalLetter, evidenceFor, buildBundle, advance };

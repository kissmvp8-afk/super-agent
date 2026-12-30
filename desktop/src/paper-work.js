'use strict';
const paper = require('./paper');
const { reference } = require('./shared-context');
const proof = require('./paper-proof');
const { canonical } = require('./providers');
const disclosure = require('./ai-disclosure');
const codeText = require('./paper-code');
const { assetKinds, scanPromptInjection } = require('./paper-integrity');
const { splitReport } = require('./floor-mail');
const { runWithRelay, requireReport } = require('./provider-relay');
function configure(s, value) {
  const opts = paper.options(value);
  if (s.paper?.sections?.some((c) => c.body) || s.status === 'running' || s.status === 'done')
    throw new Error('本稿已开始写作，请在开写前调整章节');
  s.paper = { ...Object.fromEntries(['aiDisclosure','reporting','highlights','authorship','figureColumns','submission'].filter(k=>s.paper?.[k]!==undefined).map(k=>[k,s.paper[k]])), ...opts, sections: opts.chapters.map((title) => ({ title, attempt: 0 })), index: 0 };
}
function reviseSection(s, index, note) {
  if (!s?.paper?.sections) throw new Error('这份文档不是分章论文');
  if (s.status === 'running') throw new Error('正在写作中，请等这一步停下后再修改章节');
  const i = Number(index);
  if (!Number.isInteger(i) || i < 0 || i >= s.paper.sections.length) throw new Error('找不到这一章');
  const words = typeof note === 'string' ? note.trim() : '';
  if (!words) throw new Error('请说说这一章想怎么改');
  if (words.length > 8000) throw new Error('这段说明太长了（现在 ' + words.length + ' 字，最多 8000 字），长材料请放进附件');
  if (!s.paper.sections[i].body && !s.paper.sections[i].previousBody) throw new Error('这一章还没有初稿');
  reopen(s, i, '用户修改意见：' + words);
}
// Send one written chapter back to be rewritten and reviewed again, keeping its text for the writer.
function reopen(s, i, feedback) {
  const c = s.paper.sections[i];
  if (c.body) c.previousBody = c.body;
  if (s.paper.rebuttal) delete s.paper.rebuttal.letter;
  for (const [step, by, model, at] of [['draft', c.author, c.authorModel, c.authoredAt], ['review', c.reviewer || c.checker, c.checkerModel, c.reviewedAt]]) {
    if (typeof by === 'string' && !(c.aiCalls || []).some(call => call.step === step && call.by === by))
      (c.aiCalls ??= []).push({ step, by, model, at });
  }
  c.feedback = feedback;
  c.body = null;
  c.attempt = 0;
  delete c.author;
  delete c.reviewer;
  delete c.review;
  delete c.reviewPass;
  delete c.reviewRepair;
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
  const body = paper.checkBody(input.body, s.paper.evidence, c.title);
  if (typeof input.title === 'string' && input.title.trim() && input.title.length <= 300) s.paper.title = input.title.trim();
  if (Array.isArray(input.captions) && input.captions.every(t => typeof t === 'string' && t.length <= 300)) c.captions = input.captions.slice(0, 8);
  c.previousBody ||= c.body;
  c.body = body;
  delete c.argument;
  delete c.sourceChecks;
  delete c.reviewPass;
  delete c.reviewRepair;
  delete c.proof;
  delete c.proofIdentity;
  delete c.reviewer;
  delete c.signoff;
  s.step = 'review';
}

function confirmEvidence(s, input) {
  if (input.sample) return confirmSample(s, input);
  const c = proof.waitingSection(s);
  if (!c) throw Object.assign(new Error('这一章已经处理过或暂时没有待核对的句子'), { status: 409 });
  if (Object.hasOwn(input, 'identity') && (typeof input.identity !== 'string' || input.identity !== c.proof.identity)) {
    throw Object.assign(new Error('正文或材料已更新，请看最新的一版再确认'), { status: 409 });
  }
  c.signoff = proof.signoff(c, c.proof, paper.proofHeading(s));
}

async function evidenceFor(engine, s, signal) {
  const evidence = await engine.paperEvidence(s.folder, s.request, { signal,
    factMap: s.paper?.factMap || s.paper?.evidence?.factMap || null,
    previousEvidence: s.paper?.evidence || null,
  });
  if (evidence.factMap && s.paper) s.paper.factMap = evidence.factMap;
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

const length = require('./paper-length');
const rebuttal = require('./paper-rebuttal');
function planRebuttal(s,text,options) { return rebuttal.planRebuttal(s,text,options); }
function updateRebuttalItem(s,itemId,patch) { return rebuttal.updateRebuttalItem(s,itemId,patch); }
function rebuttalLetter(s) { return rebuttal.buildNobleResponseLetter(s); }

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

async function buildBundle(engine, s, retryPdf = false, signal = null) {
  await sealFinal(engine, s, signal);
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
  const build = again => paper.build(engine.paperRoot, s, engine.paperCompile, again);
  if (!paper.CLASSES[s.paper.format]) return build(retryPdf);
  const bundle = await require('./paper-layout').tidy(engine, s, build, { signal, retry: retryPdf });
  const pages = length.measured(s.paper, bundle);
  if (pages) s.paper.pages = pages; else delete s.paper.pages;
  s.paper.preflight = paper.preflightManuscript(s);
  return bundle;
}

// One AI call for chapter i (a draft or its independent review). True once the chapter is reviewed and signed off.
async function chapterRound(engine, s, i, signal, sourceList, pool, lease) {
  const p = s.paper;
  const c = p.sections[i],
    feedback = c.feedback || '';
  const reviewing = Boolean(c.body);
  const exclude = reviewing ? paper.chapterAuthors(c) : [];
  const independent = c.author && c.reviewer && !exclude.includes(canonical(c.reviewer));
  if(c.body && c.proof?.decision && c.proof.decision!=='ALLOW') {
    c.proof=proof.assess(c,p.evidence,{draft:!c.sourceChecks,heading:paper.proofHeading(s)});
    if(!proof.accepted(c,c.proof,paper.proofHeading(s))) throw new Error(proof.feedback(c.proof));
    // Signed off after the independent review: the chapter is done, no second review call.
    if(independent && c.proofIdentity===c.proof.identity) { s.step='draft'; engine.save(s); return true; }
  }
  // When revising an earlier chapter, skip subsequent chapters that are already independently reviewed and still valid.
  if (reviewing && independent) {
    const gate = proof.assess(c, p.evidence, { heading: paper.proofHeading(s) });
    if ((!c.proofIdentity || c.proofIdentity === gate.identity) && proof.accepted(c, gate, paper.proofHeading(s))) {
      c.proof = gate;
      c.proofIdentity = gate.identity;
      s.step = 'draft';
      engine.save(s);
      return true;
    }
  }
  const reviewBody = reviewing ? [c.body, ...(c.captions || [])].join('\n') : '';
  const citations = paper.refs(reviewBody);
  const needed = citations.length ? new Set([...citations, ...(c.argument?.sources || [])]) : null;
  const phase = reviewing ? 'review' : 'draft';
  const attempt = reviewing ? Math.max(1, Number(c.attempt) || 1) : (Number(c.attempt) || 0) + 1;
  let accepted = false;
  const whoInfo = engine.who(c.author, 'writing', phase) || {};
  let provider = reviewing ? whoInfo.checker : whoInfo.maker;
  let usedModel;
  let stepModel = reviewing ? whoInfo.checkerModel : whoInfo.model;
  let jobLevel = reviewing ? whoInfo.checkerLevel : whoInfo.level;
  let jobEffort;
  let difficulty;
  let reason;
  let spreadFrom;
  const defaultJob = { provider, model: stepModel ?? null, ...(jobLevel ? { level: jobLevel } : {}) };
  let picked = null;
  if (typeof engine.pickChapterJob === 'function') {
    const raw = engine.pickChapterJob({
      lease,
      section: c,
      index: i,
      phase,
      exclude,
      attempt,
      defaultJob,
      document: s,
    });
    if (raw && typeof raw === 'object') picked = raw;
  }
  if (picked) {
    if (picked.provider && !exclude.includes(canonical(picked.provider))) {
      if (picked.provider !== provider && !picked.spreadFrom && provider) spreadFrom = provider;
      provider = picked.provider;
      if (picked.model !== undefined) stepModel = picked.model;
      else if (picked.provider !== defaultJob.provider) stepModel = undefined;
    } else if (!picked.provider && picked.model !== undefined) {
      stepModel = picked.model;
    }
    if (picked.level) jobLevel = picked.level;
    if (picked.effort) jobEffort = picked.effort;
    if (picked.difficulty) difficulty = picked.difficulty;
    if (picked.reason) reason = picked.reason;
    if (picked.spreadFrom) spreadFrom = picked.spreadFrom;
  }
  if (!reviewing && attempt >= 2 && jobLevel !== 'hard') {
    jobLevel = 'hard';
    if (!difficulty) difficulty = '重';
    if (!reason) reason = '第 ' + attempt + ' 稿返工重修，升至重度档位';
  }
  if (!provider || exclude.includes(canonical(provider))) throw new Error('需要连接另一家 AI 独立复核这一章');
  // (11th CartPole run) evidence that carries each fact's value (paper.evidence values) gets chapters whose {{F}} reads as the value
  // alone; the sentence names the round and the metric, the whole statement goes to the appendix. Older evidence keeps whole statements.
  const valueStyle = Boolean(p.evidence.values && typeof p.evidence.values === 'object');
  const factHow = valueStyle
    ? '每个 F 在正文里只换成它的数值（必要时带单位，如「498.2」「30000 步」），所以句子要自己写清是哪一组、第几轮、什么指标，例如「默认组第 2 轮的最低种子回报为 {{F12}}」；完整的事实描述软件会列进附录，不要在正文里再照抄一遍'
    : '每个 F 在正文里会展开成「第 N 轮的某指标为 数值单位」这样的实测短句，句子要能接住这个短句';
  const instructions = reviewing
    ? '按正文顺序逐处核对引用。同一出处提到两次也要分别核对所支持的论断，给出逐字原文依据。' + (valueStyle ? '正文里每个 {{F编号}} 只显示数值，请核对它前后写的组别、轮次和指标与核准实测记录里这一条一致。' : '') + '只有在引用与原文不符、实测陈述失真或存在逻辑硬伤时才退回（pass:false）；忠于原意的正常学术衔接与概括应放行。返回 {pass,note,sourceChecks:[{id:"S1",supported:true,evidence:"逐字引用能支持该论断的一段原文"}],expertChecks:[]}。\n待审正文：' +
      reviewBody
    : '写这一章连贯规范的学术正文。外部文献引用用 [[S编号]]，实测数字只能用 {{F编号}}（' + factHow + '），不要手写实验结果数字；样本数、折数、超参数、显著性水平、软件版本等实验设定也用「实验设定」类的 {{F编号}}，没有对应记录就用文字描述，不要换成中文数字绕开；年份、章节/图表编号、模型名和符号公式可正常书写。软件会自动插入实测图表。材料不足处如实说明局限，无需过度堆砌免责套话。返回 {body:"正文"}。';
  const userNotesText = s.userNotes?.length
    ? await require('./floor-materials').formatNotesPrompt(s.folder, s.userNotes, engine.vaultOf?.(s.folder))
    : '';
  // the chapters that say how the method works are written from, and checked against, the code that really ran (paper-code.js)
  let code = null;
  if (codeText.isMethod(c.title) && engine.paperCode) try { code = engine.paperCode(s.folder, s.request); } catch { /* no readable snapshot: written as before */ }
  const related = reference('chapters', reviewing ? '' : siblingText(s, i, pool.signed), { inline: !pool.split || isSummary(c) });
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
    (needed ? sourcesText(p, needed) : sourceList) +
    '\n核准实测记录：\n' +
    JSON.stringify(p.evidence.facts) +
    // (6th CartPole run) every paragraph read 「第 0 轮的 X 为 Y。第 1 轮的 X 为 Y。」: say how a marker reads, and ask for variety
    (valueStyle ? '\n正文里 {{F编号}} 会换成下面的数值：\n' + JSON.stringify(p.evidence.values).slice(0, 8000) +
      '\n同一段里别让「第 N 轮的 X 为 Y」一句接一句：几条数可以并进一句比较，或者只引关键的一两条，其余交给结果表。'
      : p.evidence.prose && Object.keys(p.evidence.prose).length ? '\n正文里 {{F编号}} 会换成下面这句话（不要再自己重复一遍）：\n' + JSON.stringify(p.evidence.prose).slice(0, 8000) +
      '\n同一段里别让「第 N 轮的 X 为 Y」一句接一句：几条数可以并进一句比较，或者只引关键的一两条，其余交给结果表。' : '') +
    '\n研究过程与事前/事后记录（AI 判断不当作实测；失效和失败尝试同样保留）：\n' + JSON.stringify(p.evidence.methods || []).slice(0, 16000) +
    '\n研究问题与证据地图：\n' + JSON.stringify(p.evidence.researchNotes || []).slice(0, 12000) +
    (p.evidence.ablations?.length && !reviewing ? comparisonText(p.evidence.ablations) : '') +
    (code ? codeText.material(code) : '') +
    related.text +
    '\n上次意见：' +
    feedback + (!reviewing && c.brief ? '\n这一稿必须做到：' + c.brief : '') + (c.previousBody ? '\n保留已经核实的部分，只修订指出的问题：'+c.previousBody : '') +
    userNotesText +
    '\n' +
    (reviewing && c.reviewRepair ? '上一轮复核漏交依据。请按正文、图注顺序返回全部 ' + citations.length + ' 处引用的核查，重复引用也要逐条核实。若依据不足请退回。\n' : '') +
    instructions +
    (code ? '\n' + (reviewing ? codeText.reviewNote : codeText.draftNote) : '') +
    (reviewing ? (c.argument ? '\n本章的论证工作图，请核对主张、推理桥梁和限定条件：' + JSON.stringify(c.argument) : '')
      : '\n' + require('./research-method').ARGUMENT_PROMPT) +
    require('./early-handoff').context(s) + engine.manager.context(s.folder, s.request) +
    '\n用 <<<CHAPTER_JSON 和 CHAPTER_JSON>>> 两行包住 JSON。';
  const chosenJob = {
    provider,
    model: stepModel,
    ...(jobLevel ? { level: jobLevel } : {}),
    ...(jobEffort ? { effort: jobEffort } : {}),
  };
  const useOverride = Boolean(picked || (!reviewing && attempt >= 2));
  // leaf: one small section of a chapter split up (swarm-tree.js), drafted beside the others; its own activity line and purpose.
  const run=async(job,extra='',leaf=null)=>{
    const effectiveLevel = ['light', 'normal', 'hard'].includes(job.level) ? job.level : undefined;
    const relayCfg = engine.relay ? engine.relay({ exclude, level: effectiveLevel }) : { candidates: [], allow: () => false };
    const out=await gate(pool,()=>(leaf?.onStart?.(),runWithRelay({provider:job.provider,exclude,candidates:relayCfg.candidates||[],allow:relayCfg.allow||(()=>true),note:relayCfg.note,signal,
      run:(pid,again='')=>{
        usedModel = pid === job.provider ? job.model : relayCfg.modelFor?.(pid);
        const usedEffort = pid === job.provider ? job.effort : undefined;
        c.runInfo = {
          provider: pid,
          ...(usedModel ? { model: usedModel } : {}),
          ...(effectiveLevel ? { level: effectiveLevel } : {}),
          ...(usedEffort ? { effort: usedEffort } : {}),
          ...(difficulty ? { difficulty } : {}),
          ...(reason ? { reason } : {}),
          phase,
          ...(spreadFrom || pid !== job.provider ? { spread: true } : {}),
          ...(attempt >= 2 ? { escalated: true } : {}),
        };
        chapterStep(c, { phase, ai: pid });
        engine.save(s);
        return engine.runAI(pid,prompt+extra+again,{mode:'plan',asks:{evidence:p.evidence},model:usedModel,signal,stage:reviewing?'check':'draft',...(effectiveLevel?{level:effectiveLevel}:{}),...(usedEffort?{effort:usedEffort}:{}),...(exclude.length?{excludeProviders:exclude}:{}),
        ...related.options,
        purpose:s.goal.slice(0,40)+' · '+c.title+(leaf?' · '+leaf.title:'')+' · '+(reviewing?'复核':'起草'),
        activity:{folder:s.folder,request:s.request,step:i+'-'+(reviewing?'review':'draft')+(leaf?'-'+leaf.key:''),name:c.title+(leaf?' · '+leaf.title:'')}})
        .then(r=>requireReport(r,'CHAPTER_JSON',pid));
      },
      onRelay:info=>{(s.relays??=[]).push({step:c.title+(leaf?' · '+leaf.title:'')+(reviewing?'·复核':'·起草'),from:info.from,to:info.to,reason:String(info.reason||'').slice(0,120),...(info.detail?{detail:info.detail}:{}),at:Date.now()});engine.save(s);}})));
    if(leaf)return out;
    // a /model override (request-tuning.js tuneRun) can run another provider or model than the one asked: record what really ran
    provider=out.result?.actualProvider || out.provider;
    if (out.result?.actualModel || (out.result && Object.hasOwn(out.result, 'model') && out.result.model)) {
      usedModel = out.result.actualModel || out.result.model;
      if (c.runInfo) c.runInfo.model = usedModel;
    }
    if (c.runInfo && provider && c.runInfo.provider !== provider) c.runInfo.provider = provider;
    if(out.relayed){ c.relayed=out.relayed; if (c.runInfo) c.runInfo.spread = true; }
    return out.result;};
  // 按难度: a hard chapter is thought through and written by one strong AI; the others keep the order and a cheaper writer
  const order=!reviewing && engine.manager.orders?jobLevel==='hard'?engine.manager.orders.direct(s,s.request+'-chapter-'+i+'-'+c.attempt,'algorithm',chosenJob):await engine.manager.orders.prepare(s,s.request+'-chapter-'+i+'-'+c.attempt,'algorithm',
    JSON.stringify({goal:s.goal,chapter:c.title,chapterList:p.chapters,sources:p.evidence.sources,facts:p.evidence.facts,feedback}),{signal}):null;
  // 层层细分：a chapter written with /swarm is first split into small sections, drafted side by side and put together in order;
  // the checker then reviews the whole chapter as usual (swarm-tree.js). Any leaf that fails: the chapter is drafted whole.
  const leafResult=!reviewing && !order ? await draftSplit(engine,s,i,signal,pool,chosenJob,run) : null;
  if(leafResult)provider=leafResult.provider;
  const result=leafResult
    ? leafResult.result
    : order
      ? await engine.manager.orders.run(s,order,run,useOverride?{jobOverride:chosenJob}:undefined)
      : await run(chosenJob);
  signal.throwIfAborted();
  (c.aiCalls ??= []).push({ by: provider, model: usedModel || '', at: Date.now(), step: phase, ...(jobLevel ? { level: jobLevel } : {}) });
  // A relay or request-level override can differ from the reviewer the router chose.
  if (exclude.includes(canonical(provider))) throw new Error('「' + c.title + '」实际复核者参与了起草，请换一家 AI 独立复核');
  const report = splitReport(result.tail || result.output || '');
  const match = report.clean.match(/<<<CHAPTER_JSON\s*([\s\S]+?)\s*CHAPTER_JSON>>>/);
  let issue = '';
  let incomplete = false;
  const repairing = reviewing && c.reviewRepair;
  delete c.reviewRepair;
  if (!reviewing) c.attempt++;
  try {
    if (!match) throw new Error('本章报告格式不完整');
    const answer = JSON.parse(match[1]);
    for(const t of (answer.tickets || []).slice(0,3)) {
      // 不让未交付的研究层为先写的章节开补实验或付费单。正式核对后沿原入口递单。
      if (s.early && ((t.ticketKind || t.kind) === "experiment" || t.floor === s.early.from)) {
        (s.deferredTickets ??= []).push(t);
        continue;
      }
      try { await engine.manager?.ticket?.(s.folder,s.request,t); } catch { /* bonus ticket failure must not discard a drafted chapter */ }
    }
    if (!reviewing) {
      c.author = provider;
      // Old split authors do not own a later whole-chapter draft.
      if (!leafResult && c.tree?.nodes && !c.tree.fallback) delete c.tree;
      if (!c.previousBody && c.existing?.body) c.previousBody = c.existing.body;
      // Keep the original bytes of an unsafe draft for the blocking verdict, before checkBody trims the text.
      const unsafe = typeof answer.body === 'string' && !scanPromptInjection(answer.body).clean;
      c.body = unsafe ? answer.body : paper.checkBody(answer.body, p.evidence, c.title);
      if (valueStyle) c.factStyle = 'value'; else delete c.factStyle;
      delete c.argument;
      if (answer.argument != null) c.argument = require('./research-method').argument(answer.argument, p.evidence);
      if(Array.isArray(answer.captions)) c.captions=answer.captions.filter(t=>typeof t==='string'&&t.length<=300).slice(0,8);
      delete c.reviewPass; delete c.sourceChecks; delete c.expertProblems; delete c.signoff; delete c.reviewer; delete c.proofIdentity;
      c.proof=proof.assess(c,p.evidence,{draft:true,heading:paper.proofHeading(s)});
      s.step = 'review';
    } else {
      issue = paper.checkReview(answer, reviewBody, p.evidence);
      if (answer.expertCandidate) engine.manager.suggest?.(s.folder, s.request, answer.expertCandidate);
      const assessed = engine.manager.inspect?.(
        s.folder,
        s.request,
        'chapter-' + i,
        c.attempt,
        // (6th CartPole run) the reviewer let the 实验 chapter through without citations, then the must rule 「结论标明出处」 sent it
        // back and the writer stuck a [S1] in: a chapter on this project's own measurements cites its facts, not the survey.
        { sources: paper.refs(c.body), independent: true, ownWork: paper.ownWork(c.title) },
        answer.expertChecks,
      );
      if (assessed) {
        issue = [issue, ...assessed.problems].filter(Boolean).join('；');
        c.advice = assessed.advice; c.expertProblems=assessed.problems;
      }
      const rejected = answer.pass === false || Boolean(c.expertProblems?.length);
      const checks = answer.sourceChecks ?? [];
      // A positive verdict without all the checks is not a verdict on the author.
      incomplete = !rejected && Array.isArray(checks) && checks.length <= citations.length &&
        (checks.length < citations.length || checks.some(item => typeof item?.evidence !== 'string' || !item.evidence.trim())) &&
        checks.every(item => item?.supported === true && citations.includes(item.id));
      if (!incomplete) c.reviewPass = answer.pass;
      if (rejected) {
        (c.rejectedBodies ??= []).push(require('./research-protocol').digest([c.body,c.captions||[]]));
      }
      if (!issue) {
        c.reviewer = provider;
        c.sourceChecks = answer.sourceChecks;
        c.review = answer.note;
        if (code) c.codeCheck = { commits: code.commits, files: code.files.length, by: provider, at: Date.now() }; else delete c.codeCheck;
        c.proof=proof.assess(c,p.evidence,{heading:paper.proofHeading(s)});
        c.proofIdentity=c.proof.identity;
        accepted = proof.accepted(c,c.proof,paper.proofHeading(s));
        if (accepted) delete c.brief;
        s.step = 'draft';
      }
      // Record only an accepted first draft or an actual rejection, once per chapter.
      if ((accepted || rejected) && attempt === 1 && !c.graded && c.author) {
        c.graded = true;
        const draft = c.aiCalls.filter(x => x.step === 'draft' && x.by === c.author).at(-1);
        engine.manager.grade?.(s.folder, s.request + '-chapter-' + i, 'chapter', { provider: c.author, model: draft?.model || null, level: draft?.level },
          accepted ? 'success' : 'failure');
      }
    }
  } catch (e) {
    issue = e instanceof SyntaxError ? '本章报告格式不完整' : e.message;
  }
  if (incomplete) {
    // Go through normal dispatch, cancellation and budget checks again. Never rewrite solely for missing checks.
    if (repairing) throw new Error('「' + c.title + '」两次复核均漏交引用依据，已保留原稿，请重新独立复核');
    c.reviewRepair = true;
    s.step = 'review';
  } else if (issue) {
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
    return false;
  }
  engine.save(s);
  if(c.proof && !proof.accepted(c,c.proof,paper.proofHeading(s))) throw new Error(proof.feedback(c.proof));
  if (report.messages.length) await engine.manager.deliver(s.folder, s.request, report.messages);
  return accepted;
}

// Chapters are written side by side (分章并行) when the request was sent with /swarm N (slash-commands.js, swarm.js): each chapter
// runs its own draft → independent review loop, at most N at once (and not past the project's cap). Without /swarm: one at a time.
// Summary chapters (摘要、结论…) wait for the others and get their text, so they sum up what was actually written.
// ---- 层层细分（swarm-tree.js）：章 → 小节 → 更小的小节 ------------------------------------------------------------------------------
// A pool shared by every AI call of one writing pass: with /swarm N no more than N calls at once, whether they are whole chapters or
// the small sections of a split chapter (多出来的排队).
function makePool(limit) {
  let busy = 0;
  const queue = [];
  const pool = { limit, split: limit >= 2, signed: limit >= 2 ? new Map() : null,
    async run(fn) {
      if (busy >= limit) await new Promise((ok) => queue.push(ok));
      busy++;
      try { return await fn(); } finally { busy--; queue.shift()?.(); }
    } };
  return pool;
}
const gate = (pool, fn) => (pool ? pool.run(fn) : fn());
const tree = require('./swarm-tree');

// The chapter's small sections, asked of this floor's 协调者 once (a light call), or null when it is not split: no /swarm on chapters,
// a summary chapter, a chapter being revised or taken over from the user's draft, or one the user said 「不细分」.
async function splitChapter(engine, s, i, signal, pool, job) {
  const p = s.paper, c = p.sections[i];
  if (!pool?.split || isSummary(c) || c.body || c.previousBody || c.existing || c.feedback || c.attempt) return null;
  const splits = typeof engine.swarmSplits === 'function' ? engine.swarmSplits(s.request) : null;
  if (tree.want(splits, c.title) === 'none') { c.tree = { none: true, at: Date.now(), why: '你说过这一章不细分' }; return null; }
  if (c.tree?.nodes) return c.tree;
  if (c.tree?.none) return null;
  const prompt = tree.sectionPrompt({ goal: s.goal, chapter: c.title, chapters: p.chapters, splits, more: tree.want(splits, c.title) === 'more' });
  let parsed = null;
  try {
    const out = await gate(pool, () => engine.runAI(job.provider, prompt, { mode: 'plan', model: job.model, level: 'light', signal,
      purpose: s.goal.slice(0, 40) + ' · ' + c.title + ' · 拆小节', activity: { folder: s.folder, request: s.request, step: i + '-split', name: c.title + ' · 拆小节' } }));
    parsed = tree.parseSections(typeof out === 'string' ? out : out?.tail || out?.output || '', { splits });
  } catch (e) {
    if (signal?.aborted) throw e;
  }
  if (!parsed || tree.count(parsed.nodes) < 2) { c.tree = { none: true, at: Date.now() }; engine.save(s); return null; }
  c.tree = { nodes: parsed.nodes, ...(parsed.trimmed.length ? { trimmed: parsed.trimmed } : {}), by: job.provider, at: Date.now(), state: {} };
  engine.save(s);
  return c.tree;
}

// Draft every small section at once (each one AI call through the pool), then put them together under their headings. Returns
// { result, provider } shaped like one whole-chapter draft, or null to draft the chapter whole (not split, or a section failed).
async function draftSplit(engine, s, i, signal, pool, job, run) {
  const t = await splitChapter(engine, s, i, signal, pool, job);
  if (!t) return null;
  const c = s.paper.sections[i];
  const list = tree.leaves(t.nodes);
  const per = Math.max(300, Math.floor(9000 / list.length));
  const titles = list.map((l) => l.path.join(' › ')).join('；');
  t.state = Object.fromEntries(list.map((l) => [l.key, 'waiting']));
  engine.save(s);
  const bodies = {}, captions = [], by = {};
  let failed = null;
  await Promise.all(list.map(async (leaf) => {
    try {
      const extra = '\n\n本章由几位执行者分小节同时起草，你只写其中一节：' + leaf.path.join(' › ') + (leaf.brief ? '。这一节要讲清：' + leaf.brief : '')
        + '\n本章的全部小节：' + titles + '\n不要写小节标题，不要写其他小节的内容，篇幅 ' + per + ' 字以内。返回 {body:"这一小节的正文"}。';
      const out = await run({ ...job }, extra, { ...leaf, onStart: () => { t.state[leaf.key] = 'drafting'; engine.save(s); } });
      const report = splitReport(out.result?.tail || out.result?.output || '');
      const m = report.clean.match(/<<<CHAPTER_JSON\s*([\s\S]+?)\s*CHAPTER_JSON>>>/);
      const answer = m ? JSON.parse(m[1]) : null;
      if (!answer || typeof answer.body !== 'string' || !answer.body.trim()) throw new Error('「' + leaf.title + '」没有交回正文');
      bodies[leaf.key] = answer.body.replace(/^\s*#{1,6}\s.*\n+/, '');
      if (Array.isArray(answer.captions)) captions.push(...answer.captions);
      by[leaf.key] = out.result?.actualProvider || out.provider;
      t.state[leaf.key] = 'done';
      (c.aiCalls ??= []).push({ by: by[leaf.key], at: Date.now(), step: 'draft-' + leaf.key });
    } catch (e) {
      if (signal?.aborted) throw e;
      t.state[leaf.key] = 'failed';
      failed ||= String(e?.message || e).slice(0, 120);
    }
    engine.save(s);
  }));
  signal.throwIfAborted();
  t.by = by;
  if (failed) { t.fallback = failed; engine.save(s); return null; }
  const counts = Object.values(by).reduce((a, x) => ({ ...a, [x]: (a[x] || 0) + 1 }), {});
  const provider = Object.entries(counts).sort((a, b) => b[1] - a[1])[0][0];
  const body = tree.mergeBody(t.nodes, bodies);
  return { provider, result: { output: '<<<CHAPTER_JSON\n' + JSON.stringify({ body, ...(captions.length ? { captions: captions.slice(0, 8) } : {}) }) + '\nCHAPTER_JSON>>>' } };
}

const SUMMARY = /^(?:摘要|内容提要|abstract|总结|结论|结语|结论与展望|总结与展望|conclusions?|summary)$/i;
const MAX_PARALLEL = 6;
const isSummary = (c) => SUMMARY.test(String(c.title || '').trim().replace(/^[一二三四五六七八九十\d]+[、.．\s]*/, ''));
function chapterLimit(engine, s) {
  const asked = Number(typeof engine.swarmFor === 'function' ? engine.swarmFor(s.request, 'chapters') : null);
  if (!Number.isInteger(asked) || asked < 2) return 1;
  const cap = Number(typeof engine.maxParallelFor === 'function' ? engine.maxParallelFor(s.folder) : null);
  return Math.min(asked, MAX_PARALLEL, Number.isInteger(cap) && cap >= 1 ? cap : MAX_PARALLEL);
}
// One chapter's steps with their times, for the 并行过程卡 (run-lanes.js): c.log = [{ phase, ai, at, end?, ok?, note? }], the newest 12.
function chapterStep(c, what, cut = false, now = Date.now()) {
  const last = c.log?.at(-1);
  if (what === 'end') {
    if (!last || last.end) return;
    last.end = now;
    if (cut) last.cut = true;
    else { last.ok = last.phase === 'review' ? Boolean(c.reviewer) : Boolean(c.body); if (!last.ok && c.feedback) last.note = String(c.feedback).slice(0, 160); }
    return;
  }
  if (last && !last.end && last.phase === what.phase) { last.ai = what.ai; return; }   // another AI took it over, or a small section of the same draft
  c.log = [...(c.log || []), { phase: what.phase, ai: what.ai, at: now }].slice(-12);
}

async function writeChapters(engine, s, signal, sourceList) {
  const p = s.paper;
  const total = p.sections.length;
  const done = new Set();
  // Every chapter goes through its round: one already signed off and still valid is recognised there without an AI call.
  // (p.index can point past a chapter that is not done yet: a summary chapter waits for the others.)
  const pending = [...Array(total).keys()].filter(i => !s.early || s.early.ready?.includes(i + 1));
  const waves = [pending.filter((i) => !isSummary(p.sections[i])), pending.filter((i) => isSummary(p.sections[i]))];
  // How many chapters this pass really writes at once: fixed per wave when it starts, so a /swarm raised later shows as waiting
  // for the next pass (swarm-view.js), while /swarm off or lower maxParallel shrinks immediately before pulling the next chapter.
  const limit = chapterLimit(engine, s);
  p.parallel = limit;
  // Resuming a final evidence check must retain the original chapter timing window.
  if (!p.run || (p.run.endedAt && p.sections.some(c => !c.body || !c.reviewer || !c.proofIdentity)))
    p.run = { at: Date.now() };
  const pool = makePool(limit);
  const active = new Set();
  const failures = [];
  let waiting = false;
  const mark = () => {
    p.active = [...active].sort((a, b) => a - b);
    let first = 0;
    while (done.has(first)) first++;
    p.index = Math.min(first, total);
    const cur = p.sections[p.index];
    if (cur) s.step = cur.body && !cur.reviewer ? 'review' : 'draft';
  };
  const ticketWait = () => Boolean(engine.manager?.waitingTickets?.(s.folder, s.request));
  const stale = () => s.early && engine.manager.early.stale(s);
  const one = async (i) => {
    active.add(i); mark(); engine.save(s);
    const c = p.sections[i];
    try {
      // 方法章可先写，独立复核等正式交付时拿获胜轮代码一起对。保留原稿也不会漏掉这一步。
      let accepted = false;
      while (!(s.early && c.body && codeText.isMethod(c.title))) {
        const lease = {};
        try {
          accepted = await chapterRound(engine, s, i, signal, sourceList, pool, lease);
        } finally { lease.release?.(); }
        if (accepted) break;
        chapterStep(c, 'end');
        signal.throwIfAborted();
        if (stale()) return;
        if (ticketWait()) { waiting = true; return; }
      }
      // Only publish after the gate in this pass. Never share an early draft or a rejected revision.
      if (accepted && pool.signed && c.body && c.reviewer && c.proofIdentity) {
        pool.signed.set(i, { title: c.title, body: c.body, identity: c.proofIdentity });
      }
      done.add(i);
    } catch (e) {
      failures.push({ i, e });
    } finally {
      chapterStep(c, 'end', signal.aborted);
      active.delete(i); mark(); engine.save(s);
    }
  };
  for (const wave of waves) {
    if (!wave.length) continue;
    const queue = [...wave];
    const startLimit = chapterLimit(engine, s);
    p.parallel = startLimit;
    const lanes = Array.from({ length: Math.min(startLimit, queue.length) }, async () => {
      while (queue.length && !waiting && !signal.aborted && !stale()) {
        if (ticketWait()) { waiting = true; return; }
        // Re-read concurrency cap before pulling the next chapter so /swarm off or lower maxParallel shrinks immediately.
        if (active.size >= chapterLimit(engine, s)) return;
        const next = queue.shift();
        if (next === undefined) return;
        await one(next);
      }
    });
    await Promise.all(lanes);
    if (failures.length || waiting || signal.aborted || wave.some((i) => !done.has(i))) break;
  }
  if (done.size === total) p.run.endedAt ??= Date.now();
  delete p.active;
  delete p.parallel;
  signal.throwIfAborted();
  if (waiting) {
    s.waitingForTicket = true;
    s.status = 'waiting';
    engine.save(s);
  }
  if (failures.length) {
    // The page, the user's corrections and sign-offs all act on p.index: point it at the chapter that stopped.
    const { i, e } = failures.reduce((a, b) => (b.i < a.i ? b : a));
    p.index = i;
    engine.save(s);
    throw e;
  }
  if (waiting) return false;
  delete s.waitingForTicket;
  if (!s.early) p.index = total;
  return true;
}
// The controlled comparison run after the thresholds passed (research-ablation.js): which row is which, and what to say about it.
function comparisonText(list) {
  return '\n受控对比（同一份代码出发、同样的数据、训练量和种子；A0 是我们的完整方法，B 开头是已发表的方法，其余是去掉一个部件的版本。格子里是 {{F编号}}）：\n' +
    JSON.stringify(list.map(({ request, primaryKey, rows, missing, skipped }) => ({ request, primaryKey, rows, missing, skipped }))).slice(0, 8000) +
    '\n写实验、结果、讨论这类章节时要讲清和已发表方法相比好多少或差多少、每个部件各起多大作用，区间跨过 0 的如实写成差别不确定；引用已发表方法时用它在调研出处里的 [[S编号]]。没跑成的写进局限，不推断结果。表和效应量图由软件插入，不要自己画表。';
}
// A stable view of accepted work. The live section can already be changing again when another worker starts.
function siblingText(s, i, signed) {
  const p = s.paper, summary = isSummary(p.sections[i]);
  const each = summary ? 4000 : 1200, cap = summary ? 20000 : 8000;
  let out = '', room = cap;
  for (const [j, section] of p.sections.entries()) {
    const c = signed ? signed.get(j) : section;
    if (j === i || !c?.body || room <= 0) continue;
    if (signed && (section.proofIdentity !== c.identity || section.body !== c.body)) continue;
    const piece = '\n【' + c.title + '】' + String(c.body).slice(0, Math.min(each, room));
    out += piece; room -= piece.length;
  }
  if (!out) return '';
  return summary
    ? '\n其他各章已经写好（本章要概括它们实际写了什么，不要引入正文没有的新结论）：' + out
    : '\n其他章节正在同时写，已写好的部分节选如下（术语、符号和口吻保持一致，不要重复它们的内容）：' + out;
}
// Chapters as they passed review, put back when a rewrite the software asked for did not work out. What the AIs were called for
// stays on the record. A chapter whose old text no longer passes against today's evidence is left as it is.
function restore(s, kept) {
  const p = s.paper, back = [];
  for (const { index, section } of kept) {
    const now = p.sections[index];
    if (!now || now.title !== section.title || !section.body) continue;
    const c = structuredClone(section), gate = proof.assess(c, p.evidence, { heading: paper.proofHeading(s) });
    if (!c.reviewer || !proof.accepted(c, gate, paper.proofHeading(s))) continue;
    delete c.brief;
    Object.assign(c, { proof: gate, proofIdentity: gate.identity });
    if (now.aiCalls?.length) c.aiCalls = structuredClone(now.aiCalls);
    if (now.texRepair) c.texRepair = now.texRepair;
    p.sections[index] = c;
    back.push(index);
  }
  return back;
}
// New sources change what every chapter's proof was bound to. The ones that still pass are bound again, without another review.
function rebind(s) {
  for (const c of s.paper.sections) {
    if (!c.body || !c.reviewer) continue;
    const gate = proof.assess(c, s.paper.evidence, { heading: paper.proofHeading(s) });
    if (proof.accepted(c, gate, paper.proofHeading(s))) Object.assign(c, { proof: gate, proofIdentity: gate.identity });
  }
}
// Rewrite some finished chapters for a reason of the software's own (too many pages, a missing citation). True when they all passed
// review again, false when the old text was put back, 'waiting' when a ticket has to come back first.
async function rewrite(engine, s, signal, sourceList, notes) {
  const p = s.paper, kept = notes.map(({ index }) => ({ index, section: structuredClone(p.sections[index]) }));
  rebind(s);
  for (const { index, note } of notes) { reopen(s, index, note); p.sections[index].brief = note; }
  p.index = Math.min(...notes.map((x) => x.index));
  p.rewriting = kept;   // survives a pause: the old text is still there when the pass goes on later
  s.status = 'running';
  engine.save(s);
  return finish(engine, s, signal, sourceList);
}
async function finish(engine, s, signal, sourceList) {
  const p = s.paper;
  let ok;
  try { ok = await writeChapters(engine, s, signal, sourceList); } catch (e) {
    if (signal?.aborted || !p.rewriting) throw e;
    const kept = p.rewriting;
    delete p.rewriting;
    if (restore(s, kept).length < kept.length) throw e;
    p.index = p.sections.length;
    Object.assign(s, { status: 'running', step: 'draft', error: null });
    engine.save(s);
    return false;
  }
  if (!ok) return 'waiting';
  delete p.rewriting;
  return true;
}
// Over the page limit of a venue that turns such papers away: the longest chapters are shortened and the PDF set again.
async function shorten(engine, s, signal, sourceList) {
  const p = s.paper;
  while (length.over(p) && (p.trim?.rounds || 0) < length.ROUNDS) {
    const plan = length.plan(p, isSummary);
    if (!plan.length) break;
    const from = p.trim?.from || p.pages.body;
    p.trim = { from, format: p.format, rounds: (p.trim?.rounds || 0) + 1, sections: [...new Set([...(p.trim?.sections || []), ...plan.map((x) => p.sections[x.index].title)])], at: Date.now() };
    const done = await rewrite(engine, s, signal, sourceList, plan);
    if (done === 'waiting') return false;
    s.step = 'publish';
    if (!done) { p.trim.rounds = length.ROUNDS; engine.save(s); break; }
    p.bundle = await buildBundle(engine, s, false, signal);
    engine.save(s);
  }
  if (p.trim) p.trimmed = { from: p.trim.from, to: p.pages?.body ?? null, format: p.trim.format, sections: p.trim.sections, at: Date.now() };
  delete p.trim;
  return true;
}
// Keep the full catalogue. Keep originals for chapter citations, captions and the argument map.
const sourcesText = (p, cited = null) => p.evidence.sources
  .map((text, i) => {
    const id = 'S' + (i + 1);
    if (cited && !cited.has(id)) return id + ' ' + text;
    return id + ' ' + text + '\n原文：' + (p.evidence.texts?.[id]?.slice(0, 3500) || '原文暂不可读，此出处不能用于支持断言');
  })
  .join('\n');
async function advance(engine, s, signal) {
  const p = s.paper;
  if (!s.early && s.deferredTickets?.length) {
    const tickets = s.deferredTickets;
    delete s.deferredTickets;
    for (const t of tickets) {
      try { await engine.manager.ticket(s.folder, s.request, t); } catch { /* 和起草时一样：单子没递成，不耽误正文 */ }
    }
    if (engine.manager.waitingTickets(s.folder, s.request)) {
      s.waitingForTicket = true;
      s.status = 'waiting';
      engine.save(s);
      return;
    }
  }
  const previous = p.evidence;
  p.evidence = await evidenceFor(engine, s, signal);
  // comparisons already measured when the first chapter is written are part of this draft: they are not news to rewrite it for later
  if (!p.followed && !p.sections.some((c) => c.body || c.previousBody) && p.evidence.ablations?.length)
    p.followed = { ablation: Object.fromEntries(p.evidence.ablations.map((a) => [a.request, a.key])) };
  paper.checkManuscript(s);
  let sourceList = sourcesText(p);
  const { digest } = require('./research-protocol');
  if (previous && digest(previous) !== digest(p.evidence)) {
    const { gates, review, reason, fingerprints } = require('./claim-links').reviewPlan(p, previous, paper.proofHeading(s));
    p.incremental = { review, reason, checked: gates.length, fingerprints };
    for (const [i,c] of p.sections.entries()) {
      if (!c.body || !c.reviewer) continue;
      if (review.includes(i)) {
        delete c.reviewer;
        delete c.proofIdentity;
        delete c.signoff;
        delete c.proof;
      } else Object.assign(c, { proof: gates[i], proofIdentity: gates[i].identity });
    }
  }
  engine.save(s);
  if (s.early) {
    if (await writeChapters(engine, s, signal, sourceList)) {
      engine.manager.early.wait(s);
      engine.save(s);
    }
    return;
  }
  if (await finish(engine, s, signal, sourceList) === 'waiting') return;
  if (paper.CLASSES[p.format]) {
    const cited = await require('./paper-cites').ensure(engine, s, signal, {
      evidence: () => evidenceFor(engine, s), rebind: () => rebind(s),
      rewrite: (notes) => { sourceList = sourcesText(p); return rewrite(engine, s, signal, sourceList, notes); } });
    if (cited === 'waiting') return;
    sourceList = sourcesText(p);
  }
  await require('./paper-method-figure').ensure(engine, s, signal);
  s.step = 'publish';
  engine.save(s);
  p.bundle = await buildBundle(engine, s, false, signal);
  // a formula only the text can put right sends its chapter back once with what is wrong, then through its review as usual
  const repair = p.layoutCheck?.repair;
  if (repair && !p.sections[repair.section]?.texRepair) {
    reopen(s, repair.section, repair.note);
    p.sections[repair.section].texRepair = Date.now();
    s.status = 'running';
    engine.save(s);
    if (!(await writeChapters(engine, s, signal, sourceList))) return;
    s.step = 'publish';
    p.bundle = await buildBundle(engine, s, false, signal);
  }
  if (paper.CLASSES[p.format] && !(await shorten(engine, s, signal, sourceList))) return;
  if (p.cites) p.cites.key = require('./paper-cites').keyOf(p);
  s.draft = {
    title: paper.paperTitle(s),
    chapters: p.chapters,
    sources: paper.citedSources(p.sections, p.evidence).map((s) => s.text),
    revision: p.bundle.revision,
    paper: '../论文/' + s.request + '/论文.md',
  };
  s.handoff = s.goal + '\n' + p.chapters.join('、') + '\n参考文献：' + s.draft.sources.join('、');
  s.advice = [...new Set(p.sections.flatMap((c) => c.advice || []))];
  await engine.publish(s);
  s.status = 'done'; s.doneAt = Date.now();
  engine.save(s);
}
module.exports = { sealFinal, reopen, updateDisclosure, refreshDisclosure, configure, reviseSection, reformat, correctEvidence, confirmEvidence, planRebuttal, updateRebuttalItem, rebuttalLetter, evidenceFor, buildBundle, restore, advance };

async function sealFinal(engine, s, signal) {
  const mock = require('./paper-mock-review');
  const checklist = require('./checklist-engine');
  const p = s.paper, input = paper.finalInput(s);
  if (p.finalEval?.identity === input.identity && p.finalEval.seal) return paper.assertFinal(s);
  if (p.finalEval?.identity !== input.identity) {
    const base = mock.baseOf({ paper: { sections: p.sections.map(({ title,body }) => ({ title,body })) } }, {});
    for (const row of input.rows) {
      signal?.throwIfAborted();
      const authors = paper.chapterAuthors(p.sections[row.index]);
      const result = row.excerpts.length ? await mock.judgeClaim({ text: row.text, excerpts: row.excerpts }, authors, engine, signal)
        : { verdict: 'uncertain', votes: [] };
      Object.assign(row, result);
    }
    signal?.throwIfAborted();
    const changed = mock.changedChapters(s, base);
    if (changed.length || paper.finalInput(s).identity !== input.identity)
      throw Error('核验期间正文或材料已变化，请重新核验' + changed.map(c => '「' + c.title + '」').join(''));
    if (p.incremental?.reason === 'indexed' && input.rows.some(r =>
        !p.incremental.review.includes(r.index) && r.verdict !== 'supported')) {
      invalidateSkipped(p);
      engine.save(s);
      if (!await writeChapters(engine, s, signal, sourcesText(p))) throw Error('等待全量复核完成');
      return sealFinal(engine, s, signal);
    }
    if (p.finalEval?.stats) {
      const { identity, stats, rows } = p.finalEval;
      (p.claimAudits ??= []).push({ identity, stats, checked: rows.filter(r => r.human).map(({ id, verdict, human }) => ({ id, verdict, human })) });
    }
    p.finalEval = input;
  }
  const audit = p.finalEval;
  if (audit.rows.some(r => !Array.isArray(r.votes) || r.verdict !== mock.mergeSeats(r.votes, [], true)))
    throw Error('盲审票与判定不一致，请重新核验');
  const pending = checklist.claimSample(audit.rows).find(r => r.human?.status !== 'done');
  if (pending) {
    audit.pending = pending.id;
    p.index = pending.index;
    throw Error(pending.human ? '人工核对未通过，请修订本章' : '请逐项核对论断与原始依据，再封存终评');
  }
  delete audit.pending;
  audit.at = Date.now();
  audit.seal = require('./research-protocol').digest([audit.identity, audit.rows, audit.at]);
  paper.assertFinal(s);
}
function invalidateSkipped(p) {
  p.incremental.reason = 'miss';
  p.incremental.review = p.sections.map((_, i) => i);
  for (const c of p.sections) {
    delete c.reviewer;
    delete c.proofIdentity;
    delete c.signoff;
    delete c.proof;
  }
  p.index = 0;
}
function confirmSample(s, input) {
  const audit = s.paper.finalEval;
  const row = audit && require('./checklist-engine').claimSample(audit.rows).find(r => r.human?.status !== 'done');
  if (s.status !== 'waiting' || !row || row.human || audit.pending !== row.id || row.id !== input.sample || row.index !== s.paper.index ||
      audit.identity !== input.identity || audit.identity !== paper.finalInput(s).identity || typeof input.supported !== 'boolean')
    throw Error('抽检记录已变更，请重新核对');
  row.human = { status: input.supported ? 'done' : 'rejected', sectionRef: row.id, at: Date.now() };
  if (!input.supported && s.paper.incremental?.reason === 'indexed' && !s.paper.incremental.review.includes(row.index))
    invalidateSkipped(s.paper);
  const report = require('./checklist-engine').evaluateChecklist(s, 'claims');
  const { done, total, falseNegativeRate, falsePositiveRate } = report;
  audit.stats = { done, total, falseNegativeRate, falsePositiveRate };
  if (input.supported && !report.complete) {
    audit.pending = report.items.find(item => !item.complete).id;
    s.paper.index = audit.rows.find(r => r.id === audit.pending).index;
    return true;
  }
  delete audit.pending;
}

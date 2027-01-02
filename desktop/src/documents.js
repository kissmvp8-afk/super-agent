'use strict';
const { writeStateJson } = require('./state-json');
const stepTrail = require('./step-trail');
const { FloorRuns } = require('./floor-runs');
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const vaultFiles = require('./vault-files');
const paperWork = require('./paper-work');
const paper = require('./paper');
const evidence = require('./research-evidence');
const { linksIn } = require('./source-link');
const ledger = require('./source-ledger');
const { reference } = require('./shared-context');
const templates = require('./templates');
const { splitReport } = require('./floor-mail');
const { runWithRelay, requireReport } = require('./provider-relay');
const { goOnNote } = require('./stop-words');
const deepResearch = require('./deep-research');
const fieldPapers = require('./field-papers');

const isDocument = id => id === 'survey' || id === 'writing';
function memberJobId(id) {
  if (id == null) return null;
  if (typeof id !== 'string' || !id.trim() || id.length > 256 || /[\x00-\x1f]/.test(id))
    throw Object.assign(new Error('会员调研任务编号无效'), { status: 400 });
  return id;
}
// 交回的稿子能收就收（2026-12-25 实测：一处超过 1800 字，跑了四分钟的整份比较被退回，提示还分不清是空了还是长了）。
// Length is never a reason to send a report back. What is empty or cannot be told apart is, by name; `answer` marks the error as being
// about what the AI handed in, so that its text is kept (keepReturned) and nobody looks for the cause elsewhere (mender.js).
const unusable = message => Object.assign(new Error(message), { answer: true });
function flat(value) {
  if (typeof value === 'string') return value.trim();
  if (typeof value === 'number') return String(value);
  if (Array.isArray(value)) return value.map(flat).filter(Boolean).join('；');
  if (value && typeof value === 'object') return Object.entries(value).map(([k, v]) => [k, flat(v)]).filter(([, v]) => v).map(([k, v]) => k + '：' + v).join('；');
  return '';
}
function words(value, what) {
  const text = flat(value);
  if (!text) throw unusable(what + '是空的');
  return text;
}
const sourceText = s => (s && typeof s === 'object' && !Array.isArray(s) && [s.title || s.name, s.url || s.link || s.doi].map(flat).filter(Boolean).join(' ')) || flat(s);
// The pick is one of the options, also when its name was written a little differently (quotes, a word more or less).
function chosenOf(options, chosen) {
  const plain = t => flat(t).toLowerCase().replace(/[\s「」『』“”"'《》。.，,、：:]/g, '');
  const name = plain(chosen), same = options.filter(o => plain(o.title) === name);
  if (same.length === 1) return same[0].title;
  const near = name ? options.filter(o => plain(o.title) && (name.includes(plain(o.title)) || plain(o.title).includes(name))) : [];
  return near.length === 1 ? near[0].title : null;
}
const CHECKED_SOURCES = 24;   // as many as a review can hold against the originals; the rest stay listed, marked as not checked
// unsourced: a survey whose lookups are used up may cite nothing; what it could not back is listed as 待核实 instead (openPoint)
// facts: a fact check lists what it looked up, one entry per point; a single point is enough and none of them is a loser.
function packageOf(template, draft, { unsourced = false, facts = false } = {}) {
  const listed = (Array.isArray(draft?.sources) ? draft.sources : draft?.sources ? [draft.sources] : []).map(sourceText).filter(Boolean);
  if (!listed.length && !unsourced) throw unusable('报告缺少可以复核的出处');
  if (template === 'writing') return { title: words(draft.title, '标题'), document: words(Array.isArray(draft.document) ? draft.document.map(flat).join('\n\n') : draft.document, '正文'), sources: listed };
  const raw = Array.isArray(draft.options) ? draft.options : [];
  if (facts && !raw.length) throw unusable('没有写出核查到的条目');
  if (!facts && raw.length < 2) throw unusable(raw.length ? '只写了 1 个方案，至少要有两个才能比较' : '没有写出可以比较的方案');
  const options = raw.map((o, i) => ({ title: words(o?.title, '第 ' + (i + 1) + (facts ? ' 个核查项的名称' : ' 个方案的名称')),
    tradeoff: words(o?.tradeoff, '第 ' + (i + 1) + (facts ? ' 个核查项的结论' : ' 个方案的「收益与代价」')) }));
  if (new Set(options.map(o => o.title)).size !== options.length) throw unusable(facts ? '有两个核查项重名，分不清说的是哪一个' : '有两个方案重名，分不清推荐的是哪一个');
  if (!facts) words(draft.chosen, '推荐的方案');
  const chosen = chosenOf(options, draft.chosen) || (facts ? options[0].title : null);
  if (!chosen) throw unusable('推荐的方案和列出的方案名对不上');
  const sources = [...new Set(listed)], more = sources.slice(CHECKED_SOURCES);
  return { options, chosen, reason: words(draft.reason, facts ? '核查结论' : '推荐理由'), discarded: facts ? [] : options.filter(o => o.title !== chosen), ...(facts ? { factCheck: true } : {}), sources: sources.slice(0, CHECKED_SOURCES),
    ...(more.length ? { moreSources: more } : {}) };
}
// 事实核查和立项调研分开（2027-01-02，用户）: looking up one dataset's licence went through the whole worth-doing review, half an hour and
// half the quota. Only an explicit mark counts, never the words of the goal: a 递单 that opens a lookup sets it (floor-actions.js
// lookupFor), or the AI that plans the survey says so (research-guidance.js scopePrompt, planPrompt). A new direction is never one.
const isFactCheckSurvey = s => s?.template === 'survey' && s.factCheck === true && !s.reResearch;
const FACT_CHECK = '这是事实核查子任务，跳过选题立项压测，直接核对原文';
const FACT_DRAFT = '\n这次是事实核查，不是比较方向，前面「比较 2～3 个方向」「给出推荐」的要求不适用。只查目标里点名的对象：直接打开官方发布页、许可文件、论文原文或仓库逐项核对，不扩展到选题价值、发文趋势或别的方法。'
  + '返回的 JSON 字段名不变，含义换成：options 每条是一个核查项，title 写核查项（只有一项也可以），tradeoff 写查到的结论、依据的原文和适用范围；chosen 填最关键的那个核查项；'
  + 'reason 写总的核查结论，把每一项的结果都说到；sources 列实际打开过的原文。查不到的写明未知，不要推测。';
const FACT_REVIEW = '\n这份稿子是事实核查，不是方案比较：options 每条是一个核查项，tradeoff 是它的结论。逐项对照原文，看结论与原文是否一致、有没有把未知写成已知；不要因为没有比较方案、没有推荐方向或没谈选题价值而退回。几个核查项可以引用同一段原文。';
// How hard this survey is (2027-01-02, the user: 调研层按档位合理分派模型). 'normal' by itself: a fact check, a quick or standard survey, one whose
// depth is not settled yet. null: hard, a strong model weighs it: a deep survey, and any survey that did not come out right the first time
// (the review sent a draft back; needsStrong: a draft could not be used, or the person asked for the written report again).
// said: the depth the person fixed with /survey depth, which wins over what the AI chose for this one.
const surveySize = (s, said = null) => {
  if (s.template !== 'survey') return null;
  if (s.reviewHistory?.length || s.needsStrong) return null;
  return !isFactCheckSurvey(s) && (said || s.scope?.depth) === 'deep' ? null : 'normal';
};
// 前序选题评估做完了，写报告时先用手上的材料（2027-01-02，用户）: a hint beside the findings, only when there are findings; no tool is taken away.
const { LATER } = require('./research-guidance');
const USE_FIELD = '\n前序选题评估已完成检索、阅读与独立点评，结论见下方领域现状；请优先直接基于已有材料整理成简洁可执行的交付报告，无需重复全网翻搜相同方向。';
const fieldReady = s => s.template === 'survey' && s.field?.status === 'done' && Boolean(s.field.landscape);

function handoff(template, data) {
  const comparison = (data.checks || []).map(c => c.option + '：' + c.reason + '（' + c.source + '：「' + c.quote + '」）');
  const body = (template === 'writing' ? data.title + '\n\n' + data.document : data.factCheck ? '核查结论：' + data.reason + '\n'
    + (data.unverified?.length ? '待核实（没拿到原文，先别当结论用）：' + data.unverified.join('；') + '\n' : '')
    + data.options.map(o => '「' + o.title + '」：' + o.tradeoff).join('\n') : '推荐「' + data.chosen + '」。' + data.reason + '\n'
    + (data.unverified?.length ? '待核实（没拿到原文，先别当结论用）：' + data.unverified.join('；') + '\n' : '')
    + (data.later?.length ? LATER + '：' + data.later.join('；') + '\n' : '')
    + data.discarded.map(o => '暂不选「' + o.title + '」：' + o.tradeoff).join('\n')) + (comparison.length ? '\n核对依据：\n' + comparison.join('\n') : '');
  const sources = (data.sources.length ? '\n出处：' + data.sources.join('、') : '')
    + (data.moreSources?.length ? '\n另列的出处（没有逐条核对）：' + data.moreSources.join('、') : '')
    + (data.abstractOnly?.length ? '\n其中只读到摘要的：' + data.abstractOnly.join('、') : '')
    + (data.leftOut?.sources.length ? '\n读到过、这一稿没有引用的重要出处：' + data.leftOut.sources.join('、') + (data.leftOut.why ? '（' + data.leftOut.why + '）' : '') : '')
    + (data.ownNotes?.length ? '\n另参考项目笔记（待验证，不算出处）：' + data.ownNotes.join('、') : '');
  const limit = 4000;
  if (body.length + sources.length <= limit) return body + sources;
  const srcBudget = Math.min(sources.length, 1000);
  const bodyBudget = Math.max(200, limit - srcBudget - 1);
  return body.slice(0, bodyBudget) + '…' + sources.slice(0, srcBudget);
}

function compactFieldLive(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const clip = (v, max) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
  const step = clip(raw.step, 80);
  const basis = clip(raw.basis, 360);
  const action = clip(raw.action, 80);
  const who = clip(raw.who, 40);
  const trail = Array.isArray(raw.trail)
    ? raw.trail.slice(0, 10).filter(t => t && t.label).map(t => ({
        id: clip(t.id, 32),
        label: clip(t.label, 60),
        state: ['done', 'doing', 'todo'].includes(t.state) ? t.state : 'todo',
        ...(t.basis ? { basis: clip(t.basis, 240) } : {}),
        ...(t.who ? { who: clip(t.who, 40) } : {}),
      }))
    : [];
  return {
    step,
    basis,
    ...(action ? { action } : {}),
    ...(who ? { who } : {}),
    updatedAt: Number.isFinite(raw.updatedAt) ? raw.updatedAt : Date.now(),
    ...(trail.length ? { trail } : {}),
  };
}

// 「按新角度继续」: the new angle is the question from here on. It used to be only in the feedback, which the next review or lookup writes
// over, so the AI held on to the old question and asked the person to agree once more (2026-12-24).
function takeAngle(s) {
  if (s.field?.answer !== 'go' || s.field.verdict !== 'pivot' || !s.field.suggestion || s.askedGoal) return false;
  s.askedGoal = s.goal;
  s.goal = s.field.suggestion + '（原题：' + s.askedGoal.replace(/\s+/g, ' ').trim().slice(0, 200) + '）';
  return true;
}
// 补查最多两轮（2026-12-25，用户「改」；原来六轮，一次实机的比较和复核用了 97 分钟）: each round asks for everything missing at once.
const LOOKUPS = 2;
// 补不到的证据标「待核实」继续（2026-12-24，用户选定）: the lookup was already made, or both rounds were. The point is kept on the document,
// told to the AIs and printed in the report; stopping here helped nobody, a retry met the same history and stopped again.
// cut: the rounds ran out before this one was looked for; the report says so instead of 查过没有. One question may hold several gaps.
function openPoint(s, text, kind = 'gap', cut = false) {
  const list = (s.unverified ??= []);
  for (const part of kind === 'gap' ? String(text).split(/[；;\n]+/) : [String(text)]) {
    const point = part.replace(/\s+/g, ' ').trim().replace(/[。.；;]+$/, '').slice(0, 200);
    if (point && !list.some(p => p.text === point) && list.length < 12) list.push({ text: point, kind, ...(cut ? { cut: true } : {}) });
  }
}
const pointText = p => p.text + (p.cut && p.kind === 'gap' ? '（补查满 ' + LOOKUPS + ' 轮，这一处没再查）' : '');
const lookupsNote = s => {
  const left = LOOKUPS - (s.surveySearchHistory?.length || 0) - (s.surveySearch?.used ? 1 : 0);
  return left > 0 ? '\n补查一共 ' + LOOKUPS + ' 轮，还剩 ' + left + ' 轮：确实缺关键依据时，把缺的几处一次写全在 evidenceGap 里，用「；」隔开，最影响结论的写在前面。'
    : '\n补查已经用完，不会再查。仍然缺的照样写进 evidenceGap，软件会把它标成「待核实」；其余照现有材料做完。';
};
// 只重写受影响的部分（2026-12-25，用户「改」）: what came back from a lookup or a review touches one or two options, so the writer hands
// back only those and the rest stays word for word. An answer with full `options` is still a whole new comparison.
function revised(base, answer) {
  if (!base || (Array.isArray(answer?.options) && answer.options.length)) return answer;
  if (!['changed', 'dropped', 'chosen', 'reason', 'sources', 'evidenceGap'].some(k => answer?.[k]?.length)) return answer;
  const changed = new Map((Array.isArray(answer.changed) ? answer.changed : []).filter(o => typeof o?.title === 'string').map(o => [o.title.trim(), o]));
  const dropped = Array.isArray(answer.dropped) ? answer.dropped : [];
  const options = base.options.filter(o => !dropped.includes(o.title)).map(o => ({ title: o.title, tradeoff: changed.get(o.title)?.tradeoff || o.tradeoff }));
  for (const [title, o] of changed) if (!base.options.some(b => b.title === title)) options.push({ title, tradeoff: o.tradeoff });
  return { ...answer, options, chosen: answer.chosen || base.chosen, reason: answer.reason || base.reason,
    sources: Array.isArray(answer.sources) && answer.sources.length ? answer.sources : [...base.sources, ...(base.moreSources || [])] };
}
const reviseNote = ({ draft, only }) => '\n这次不用整份重写。上一稿：' + JSON.stringify(draft)
  + '\n只改受上面的意见和新材料影响的方案' + (only.length ? '（点名的是：' + only.map(t => '「' + t + '」').join('、') + '）' : '') + '，别的方案软件会一字不动地留着，不要再写一遍。'
  + '返回的 JSON 换成 {"changed":[{"title":"方案原名（新加的方案写新名）","tradeoff":"改后的收益与代价"}],"dropped":["要去掉的方案原名，没有就空"],"chosen":"推荐的方案名","reason":"改后的选择理由","sources":["改后全部出处"]}。'
  + '只有新材料推翻了整个比较，才按前面的格式把 options 全部重写。';
const baseOf = d => ({ options: d.options.map(o => ({ title: o.title, tradeoff: o.tradeoff })), chosen: d.chosen, reason: d.reason, sources: d.sources, ...(d.moreSources ? { moreSources: d.moreSources } : {}) });
// What a draft or review was written for: when any of it has changed since, the answer sent back is no longer the one to repair.
const askedFor = s => createHash('sha256').update(JSON.stringify([s.step, s.goal, s.feedback, s.drafts])).digest('hex').slice(0, 16);
const KEPT_RETURNS = 5;
const named = (draft, list) => draft.options.map(o => o.title).filter(t => Array.isArray(list) && list.includes(t));
const openNote = s => (s.unverified?.length ? '\n下面几处没有拿到原文，也不会再查，按「待核实」处理：' + s.unverified.map(p => '「' + p.text + '」').join('、')
  + '。不要再索要这些材料，evidenceGap 里别再写这几处；报告里照实写明待核实，不把它们写成已证实。只因为这几处缺原文，不算不通过。' : '');
const agreed = s => (s.askedGoal ? '\n用户已经同意从原题换成现在这个角度，直接按新角度做，不用再征求同意。' : '');

class Documents extends FloorRuns {
  constructor({ dir, who, runAI, relay, context, publish, changed, manager, paperEvidence, paperCode = null, paperEyes = null, paperCompile = undefined, paperPages = null, paperFind = null, disclosureSources, paperSources, paperReference, surveyTexts, paperRoot, paperDrafts, vaultOf = null, deepResearch = null, fieldReview = null, followup = null, experienceFor = null, onExperience = null, handsOff = () => 'watch', maxParallelFor = null, swarmFor = null, pickChapterJob = null, swarmSplits = null, planOnlyFor = null, tokensOf = null, surveyDepth = null }) {
    super();
    Object.assign(this, { dir, who, runAI, relay, context, publish, changed, manager, paperEvidence, paperCode, paperEyes, paperCompile, paperPages, paperFind, disclosureSources, paperSources, paperReference, surveyTexts, paperRoot, paperDrafts, vaultOf, deepResearch, fieldReview, followup, experienceFor, onExperience, handsOff, maxParallelFor, swarmFor, pickChapterJob, swarmSplits, planOnlyFor, tokensOf, surveyDepth });
    this._peekCache = new Map();
  }
  _handsOff(id = null) {
    if (id && this.planOnlyFor?.(id)) return 'watch';
    const level = typeof this.handsOff === 'function' ? this.handsOff() : this.handsOff;
    return ['watch', 'easy', 'full'].includes(level) ? level : 'watch';
  }
  file(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('需求编号不对');
    return path.join(this.dir, id + '.json');
  }
  get(id) {
    try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  // Stat-validated read-only snapshot for brief/status polling; callers must not mutate the returned document.
  peek(id) {
    const file = this.file(id);
    try {
      const st = fs.statSync(file);
      const cached = this._peekCache.get(id);
      if (cached && cached.mtimeMs === st.mtimeMs && cached.ctimeMs === st.ctimeMs && cached.size === st.size && cached.ino === st.ino) {
        return cached.state;
      }
      const state = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (this._peekCache.size >= 64) this._peekCache.clear();
      this._peekCache.set(id, { mtimeMs: st.mtimeMs, ctimeMs: st.ctimeMs, size: st.size, ino: st.ino, state });
      return state;
    } catch (e) {
      this._peekCache.delete(id);
      if (e.code === 'ENOENT') return null;
      throw e;
    }
  }
  // The handoff a request published on a floor of this kind: its state, or the copy archived when it moved to another kind.
  // peek: the cached read-only snapshot (polling callers that only read, like delivered()); others get their own copy.
  recordFor(id, template, { peek = false } = {}) {
    let s = peek ? this.peek(id) : this.get(id);
    if (s && s.template !== template) {
      try { s = JSON.parse(fs.readFileSync(this.file(id) + '.' + template, 'utf8')); } catch { s = null; }
    }
    return s?.template === template ? s : null;
  }
  delivered(id, template) {
    const s = this.recordFor(id, template, { peek: true });
    return s?.status === 'done' && s.handoff ? s.handoff : null;
  }
  save(s) {
    s.updatedAt = Date.now();
    stepTrail.note(s, s.updatedAt);
    fs.mkdirSync(this.dir, { recursive: true });
    writeStateJson(this.file(s.request), s);
    this._peekCache.delete(s.request);
    this.changed(s);
  }
  // factCheck: the caller knows this is a lookup for another floor, not a topic of its own
  create(folder, request, template, goal, options, { factCheck = false } = {}) {
    if (!isDocument(template)) throw new Error('不支持这一种楼层');
    const previous = this.get(request);
    if (previous?.template === template) return;
    const file = this.file(request);
    if (previous) fs.copyFileSync(file, file + '.' + previous.template);
    const archived = file + '.' + template;
    const fresh = fs.existsSync(archived) ? JSON.parse(fs.readFileSync(archived, 'utf8')) :
      { folder, request, template, goal, step: 'draft', drafts: 0, feedback: '', status: 'idle', createdAt: Date.now() };
    if (template === 'survey' && factCheck) fresh.factCheck = true;
    if (template === 'writing' && !fresh.paper && (options || /论文|research paper/i.test(goal))) {
      paperWork.configure(fresh, options);
      if (!options && this._handsOff(request) === 'watch') fresh.status = 'setup';
    }
    if(fresh.paper) this.attachDrafts(fresh);
    this.save(fresh);
  }
  attachDrafts(s) {
    const imported=this.paperDrafts?.(s.folder)||[];
    for(const c of s.paper.sections){
      const match=imported.find(d=>d.title.trim().toLowerCase()===c.title.trim().toLowerCase());
      if(match && !c.body)c.existing={path:match.path,body:match.draft};
    }
  }
  _document(folder, id) {
    const state = this.get(id);
    if (!state || state.folder !== folder) throw Object.assign(new Error('这个项目里没有这份论文'), { status: 404 });
    return state;
  }

  editPaper(folder, id, action, input = {}) {
    const s = this._document(folder, id);
    switch (action) {
      case 'configure':
        paperWork.configure(s, input);
        this.attachDrafts(s);
        break;
      case 'revise-section': paperWork.reviseSection(s, input.index, input.note); break;
      case 'correct-evidence': paperWork.correctEvidence(s, input); break;
      case 'confirm-evidence':
        if (paperWork.confirmEvidence(s, input)) return this.save(s);
        break;
      default: throw new Error('操作不对');
    }
    s.status = 'running';
    s.error = null;
    this.save(s);
    this.resume(id);
  }

  supply(folder, id, input = {}) {
    const s = this._document(folder, id);
    if (s.status === 'running') throw new Error('正在整理中，请等这一步停下后再补充资料');
    const { cleanNoteText, normalizeFiles } = require('./floor-materials');
    const note = cleanNoteText(typeof input === 'string' ? input : input.note);
    const files = normalizeFiles(typeof input === 'object' ? input.files : null);
    if (!note && !files.length) throw new Error('请先填写补充说明或导入本地资料');
    s.userNotes = [...(s.userNotes || []), { at: Date.now(), note, files }].slice(-20);
    const line = [note, files.length ? '附带资料：' + files.map(f => '[[' + f + ']]').join('、') : ''].filter(Boolean).join('；');
    if (s.paper) {
      if (s.status === 'setup') {
        this.save(s);
        return s;
      }
      const c = s.paper.sections[s.paper.index];
      if (s.status === 'done') throw new Error('请在要修改的章节上补充意见');
      if (c?.body && s.error) paperWork.reviseSection(s, s.paper.index, line.slice(0, 1200));
      else if (c) c.feedback = [c.feedback, '用户补充：' + line].filter(Boolean).join('\n');
    } else {
      s.feedback = [s.feedback, '用户补充：' + line].filter(Boolean).join('\n');
      if (s.draft) s.needsStrong = true;   // a report was there and the person wants it done again
      s.step = 'draft';
      s.drafts = 0;
      delete s.surveySearch;
      delete s.surveySearchHistory;
      delete s.unverified;
      delete s.revise;
      delete s.keptChecks;
      delete s.openRedraft;
      delete s.openReturned;
    }
    s.error = null;
    if (s.deep?.status === 'waiting') {
      this.save(s);
      return s;
    }
    s.status = 'idle';
    this.save(s);
    this.resume(id);
    return s;
  }

  planRebuttal(folder, id, text, options) {
    const s = this._document(folder, id);
    paperWork.planRebuttal(s, text, options);
    this.save(s);
    return s;
  }

  updateRebuttalItem(folder, id, itemId, patch = {}) {
    const s = this._document(folder, id);
    paperWork.updateRebuttalItem(s, itemId, patch);
    this.save(s);
    return s;
  }

  rebuttalLetter(folder, id) {
    const s = this._document(folder, id);
    paperWork.rebuttalLetter(s);
    this.save(s);
    return s;
  }

  rebuttalRouted(folder, id, routed) {
    const s = this._document(folder, id);
    if (s.paper?.rebuttal) s.paper.rebuttal.routed = { at: Date.now(), ...routed };
    this.save(s);
    return s;
  }

  updateDisclosure(folder, id, action, input) {
    const s = this._document(folder, id);
    paperWork.updateDisclosure(this, s, action, input);
    this.save(s);
    return s;
  }

  async rebuildPaper(folder, id, options = {}) {
    const s = this._document(folder, id);
    const original = JSON.stringify(s);
    if (Object.hasOwn(options, 'format')) {
      paperWork.reformat(s, options.format);
      if (Object.hasOwn(options, 'anonymous') || Object.hasOwn(options, 'includeManifest')) {
        const opts = paper.options({ ...s.paper, ...options });
        Object.assign(s.paper, { anonymous: false, authorNames: [], institutions: [], includeManifest: false }, opts);
      }
    }
    else if (s.status !== 'done' || !s.paper?.bundle) throw new Error('请等论文交付后再生成 PDF');
    s.paper.evidence = await paperWork.evidenceFor(this, s);
    s.paper.bundle = await paperWork.buildBundle(this, s, true);
    if (JSON.stringify(this.get(id)) !== original) {
      throw Object.assign(new Error('文稿已更新，请看最新的一版再生成'), { status: 409 });
    }
    this.save(s);
    return s;
  }

  _awaitingMember(folder, id) {
    const s = this._document(folder, id);
    if (s.request !== id || s.template !== 'survey' || s.status !== 'waiting' ||
        s.deep?.status !== 'waiting' || s.deep.by !== 'gemini-member')
      throw Object.assign(new Error('这份调研现在没有等会员报告'), { status: 409 });
    return s;
  }

  memberProgress(folder, id, memberState, reason = '', jobId = null) {
    const s = this._awaitingMember(folder, id);
    const job = memberJobId(jobId);
    if (s.deep.job && job && s.deep.job !== job) throw Object.assign(new Error('会员调研任务已经变更'), { status: 409 });
    if (!['running', 'connect', 'blocked'].includes(memberState)) throw Object.assign(new Error('会员调研状态无效'), { status: 400 });
    const note = require('./redaction').lessonText(reason, 200);
    if (s.deep.memberState !== memberState || (s.deep.reason || '') !== note || (job && s.deep.job !== job)) {
      s.deep.memberState = memberState;
      if (job) s.deep.job = job;
      if (note) s.deep.reason = note;
      else delete s.deep.reason;
      this.save(s);
    }
    return s;
  }

  acceptMemberReport(folder, id, input, { source = 'clipboard', links = [], jobId = null } = {}) {
    const s = this._awaitingMember(folder, id);
    const job = memberJobId(jobId);
    if (s.deep.job && s.deep.job !== job) throw Object.assign(new Error('这份报告不属于当前会员调研任务'), { status: 409 });
    if (typeof input === 'string' && input.length <= deepResearch.MEMBER_REPORT_LIMIT &&
        input.trim().replace(/\s+/g, ' ') === s.deep.question.trim().replace(/\s+/g, ' '))
      throw Object.assign(new Error('剪贴板里还是课题，请先复制 Gemini 生成的报告正文'), { status: 400 });
    const automatic = source === 'extension';
    const report = deepResearch.memberReport(input, automatic ? links : []);
    // Publish the complete private file before referencing it. A retry after a crash reuses
    // identical content, and a later requested re-research cannot overwrite the earlier original.
    const hash = createHash('sha256').update(report.text).digest('hex');
    const parts = ['member-reports', id + '-' + hash + '.md'];
    vaultFiles.write(this.dir, parts, report.text, { onlyMissing: true });
    s.deep = { status: 'done', by: 'gemini-member', source: automatic ? 'extension' : 'clipboard', ...(job ? { job } : {}),
      file: vaultFiles.locate(this.dir, parts), links: report.links, at: Date.now() };
    return this._continueSurvey(s);
  }

  skipMemberReport(folder, id) {
    const s = this._awaitingMember(folder, id);
    s.deep = { status: 'none', by: 'gemini-member', skipped: true, ...(s.deep.job ? { job: s.deep.job } : {}), at: Date.now() };
    return this._continueSurvey(s);
  }

  // The paired browser did not come back (gemini-member-surveys.js): the same depth of research by another way, not a skipped one.
  // `memberAway` lasts until that research is done, a restart included.
  memberAway(folder, id, reason) {
    const s = this._awaitingMember(folder, id);
    delete s.deep;
    s.memberAway = String(reason).slice(0, 200);
    return this._continueSurvey(s);
  }

  _continueSurvey(s) {
    s.status = 'running';
    s.error = null;
    this.save(s);
    this.resume(s.request);
    return s;
  }

  _factDeep(s) {
    delete s.memberAway;
    s.deep = { status: 'none', by: null, quick: true, factCheck: true, why: FACT_CHECK, tried: [], at: Date.now() };
    this.save(s);
    return true;
  }
  // followup: no 「读最新论文」「判断值不值得做」 lines for what was not done (floor-steps.js)
  _factField(s) {
    s.field = { status: 'done', followup: true, factCheck: true, why: FACT_CHECK, at: Date.now() };
    console.info('[survey] ' + s.request + '：' + FACT_CHECK);
    this.save(s);
    return true;
  }

  // 深度研究 (deep-research.js): once per survey, before its first comparison; a redraft reads the same report. s.deep keeps who
  // did it and where the report is, not the report itself (it can be long).
  async researchFirst(s, signal) {
    if (s.deep?.status === 'waiting') return false;
    if (s.template !== 'survey' || !this.deepResearch || s.step !== 'draft' || s.deep?.status === 'done' || s.deep?.status === 'none') return true;
    if (!s.reResearch && this.followup?.(s)) return true;
    if (isFactCheckSurvey(s)) return this._factDeep(s);
    // Keep the generation if the app stopped after enqueue but before recording the waiting job.
    const at = s.deep?.status === 'running' && Number.isFinite(s.deep.at) ? s.deep.at : Date.now();
    s.deep = { status: 'running', by: null, at };
    this.save(s);
    let result;
    try {
      result = await this.deepResearch(s, signal, by => { s.deep.by = by; this.save(s); });
    } catch (error) {
      if (signal.aborted) { delete s.deep; this.save(s); throw error; }
      result = { by: null, tried: [{ by: s.deep.by, error: String(error?.message || error).slice(0, 200) }] };
    }
    signal.throwIfAborted();
    if (result?.factCheck) { s.factCheck = true; return this._factDeep(s); }   // said by the AI that set the depth
    delete s.memberAway;
    if (result?.member) {
      const memberState = ['blocked', 'connect'].includes(result.memberState) ? result.memberState : 'running';
      const job = memberJobId(result.memberJob);
      s.deep = { status: 'waiting', by: 'gemini-member', question: result.question, memberState, ...(job ? { job } : {}), at };
      if (result.reason) s.deep.reason = require('./redaction').lessonText(result.reason, 200);
      s.status = 'waiting';
      this.save(s);
      return false;
    }
    s.deep = result?.text
      ? { status: 'done', by: result.by, ...(result.model ? { model: result.model } : {}), file: result.file || null, note: result.note || null, url: result.url || '', links: (result.links || []).slice(0, 80),
        tried: result.tried || [], at: Date.now() }
      : { status: 'none', by: null, tried: result?.tried || [], ...(result?.offline ? { offline: true } : {}), ...(result?.quick ? { quick: true } : {}),
        ...(result?.papersOnly ? { papersOnly: true } : {}), at: Date.now() };
    this.save(s);
    return true;
  }
  // 领域现状 (field-papers.js): after the deep research, before the first comparison. The newest related papers are read and the
  // research lead judges whether the direction is still worth doing. 「值得做」 that the critic does not dispute goes straight on;
  // anything else waits for the person on the board (answerField). Returns false while the floor waits.
  updateFraming(folder,id,input) {
    const state=this._document(folder,id);
    if(state.template!=='survey' || this.running(id)) throw Error('请在调研暂停时登记选题压测');
    state.framing={...require('./research-framing').validateFraming(input),at:Date.now()};
    this.save(state);
    return state;
  }
  exportPrismaSLog(folder,id,options) {
    const state=this._document(folder,id);
    if(state.template!=='survey') throw Error('这不是调研文稿');
    return require('./research-framing').exportPrismaSLog(state,options);
  }
  async fieldFirst(s, signal) {
    if (s.template !== 'survey' || s.step !== 'draft' || s.paper) return true;
    // a question already put to the person stays theirs
    if (!['done', 'asked', 'stopped'].includes(s.field?.status) && isFactCheckSurvey(s)) return this._factField(s);
    if (!this.fieldReview) return true;
    if (s.field?.status === 'done') return true;
    // A minor follow-up skips re-judging, unless s.reResearch requests a fresh multi-platform survey (e.g. research pivot to a new direction).
    if (!s.reResearch && this.followup?.(s)) { s.field = { status: 'done', followup: true, at: Date.now() }; this.save(s); return true; }
    if (s.field?.status === 'asked' || s.field?.status === 'stopped') { s.status = 'waiting'; s.error = null; this.save(s); return false; }
    // startedAt / stages / tokens: what the 并行过程卡 shows (run-lanes.js)
    const startedAt = Date.now(), spent = () => { const n = this.tokensOf?.(s.request, startedAt); return n ? { tokens: n } : {}; };
    delete s.fieldStopped;
    s.field = { status: 'running', stage: 'find', at: startedAt, startedAt, stages: { find: startedAt } };
    this.save(s);
    const deep = this._reportForResearch(s);
    let r;
    try {
      r = await this.fieldReview(s, deep, signal, stage => {
        if (!stage || typeof stage !== 'object') return;
        if(stage.searchEvent) (s.prismaSearch ??=[]).push(stage.searchEvent);
        else if(stage.searchBatch) (s.prismaBatches ??=[]).push(stage.searchBatch);
        else if(stage.screeningBatch) (s.prismaScreening ??=[]).push(...stage.screeningBatch);
        else {
          const patch = stage.live ? { ...stage, live: compactFieldLive(stage.live) } : stage;
          Object.assign(s.field, patch, spent());
          if (stage.stage) s.field.stages[stage.stage] ??= Date.now();
        }
        this.save(s);
      });
    } catch (error) {
      if (signal.aborted) { s.fieldStopped = { ...s.field, endedAt: Date.now() }; delete s.field; this.save(s); throw error; }
      s.field = { ...s.field, status: 'failed', error: String(error?.message || error).slice(0, 200), at: Date.now() };
      // 说清停在哪一步：判断没收下不是论文没读成
      const doing = { judge: '判断值不值得做没做成：', collision: '撞车检查没做成：' }[s.field.stage] || '开工前读论文没做成：';
      throw new Error(doing + s.field.error);
    }
    signal.throwIfAborted();
    if (r?.factCheck) { s.factCheck = true; return this._factField(s); }   // said by the AI that planned the search
    if (r?.offline) { s.field = { status: 'done', offline: true, at: Date.now() }; this.save(s); return true; }
    const criticOk = r.critic?.agree === true && r.critic.by !== r.by && Boolean(r.critic.note?.trim());
    const planOnly = Boolean(this.planOnlyFor?.(s.request));
    const singleOk = this._handsOff(s.request) === 'full' && r.singleAI === true && !r.critic;
    // 「值得做」 on zero papers read is a guess, not a finding (2026-12-11 实测: 读了 0 篇 still went straight on): the person decides.
    const thin = Number.isFinite(r.read) && r.read === 0;
    // 选题价值关口（topic-value.js）：四项分数、两家分歧、撞车检查和空白出处都过了才自动往下
    const valueOk = r.valueGate?.pass !== false;
    const worthy = !planOnly && r.verdict === 'worth' && !r.measurementIssue && !thin && valueOk && (criticOk || singleOk);
    s.field = { ...(s.field.searchTeam ? { searchTeam: s.field.searchTeam } : {}), startedAt, stages: s.field.stages, ...spent(), endedAt: Date.now(), status: worthy ? 'done' : 'asked', verdict: r.verdict, reason: r.reason, suggestion: r.suggestion, landscape: r.landscape,
      done: r.done, gaps: r.gaps, route: r.route || [], critic: r.critic || null, by: r.by, ...(r.model ? { model: r.model } : {}), file: r.file || null, snapshotFile: r.snapshotFile || null, note: r.note || null,
      papers: r.papers, read: r.read, fulltext: r.fulltext, found: r.found, down: r.down || [], downDetails: r.downDetails || [],
      repos: r.repos || [], quality: r.quality || null, ...(r.inquiry ? { inquiry: r.inquiry } : {}), ...(thin ? { thin: true } : {}),
      ...(r.unread ? { unread: r.unread } : {}),
      ...(r.method ? { method: r.method } : {}), ...(r.reading ? { reading: r.reading } : {}),
      ...(r.valueGate ? { value: r.value || null, criticValue: r.criticValue || null, collision: r.collision || null, trend: r.trend || [], valueGate: r.valueGate } : {}),
      at: Date.now() };
    // The AI's framing draft fills an empty or AI-written slot; what the person saved stays theirs.
    if (r.framing && (!s.framing || s.framing.by)) s.framing = { ...r.framing, by: r.by, at: Date.now() };
    if (!worthy) { s.status = 'waiting'; s.error = null; }
    this.save(s);
    return worthy;
  }
  // The person's answer on the board: go on with the direction (as it is, or the suggested angle), or stop here.
  answerField(folder, id, go) {
    const s = this._document(folder, id);
    if (s.field?.status !== 'asked' && s.field?.status !== 'stopped') throw new Error('这一层现在不需要你决定');
    if (go) {
      s.field.status = 'done'; s.field.answer = 'go';
      if (takeAngle(s)) { delete s.revise; delete s.keptChecks; s.feedback = '用户同意换角度：' + s.field.suggestion; }
      s.status = 'running'; s.error = null;
      this.save(s);
      this.resume(id);
    } else {
      s.field.status = 'stopped'; s.field.answer = 'stop';
      s.status = 'idle'; s.error = null;
      this.save(s);
    }
    return s;
  }
  // One card for several surveys on a floor (attention.js mergeFieldVerdicts): the answer reaches each of them still asking.
  answerFields(folder, ids, go) {
    const asking = [...new Set(ids)].filter(id => { const s = this.get(id); return s?.folder === folder && ['asked', 'stopped'].includes(s.field?.status); });
    if (!asking.length) throw new Error('这一层现在不需要你决定');
    for (const id of asking) this.answerField(folder, id, go);
    return asking;
  }
  _reportForResearch(s) {
    if (s.deep?.status !== 'done' || !s.deep.file) return null;
    let text;
    try { text = fs.readFileSync(s.deep.file, 'utf8'); } catch { return null; }
    let links = s.deep.links || [];
    if (s.deep.by === 'gemini-member') {
      const scrubbed = require('./redaction').scrubText(text);
      text = require('./survey-sources').sanitizeUntrustedText(scrubbed?.text || '', deepResearch.MEMBER_REPORT_LIMIT).text;
      // The report retains all its public citations. Send the automatic literature fetcher only
      // canonical sources it already knows how to read, even when the clipboard supplied the URL.
      const { openSource } = require('./literature-order');
      links = links.flatMap(link => {
        try { return [openSource(link).url]; } catch { return []; }
      });
    }
    return { by: s.deep.by, source: s.deep.source, text, links };
  }

  researchText(s) {
    const report = this._reportForResearch(s);
    return report ? deepResearch.forPrompt({ ...report, links: report.by === 'gemini-member' ? report.links : [] }) : '';
  }

  async restore(folder, id, template) {
    const state = this.get(id);
    if (state?.folder === folder && state.request === id && state.template === template &&
        (state.status === 'running' || (state.waitingForTicket && !this.manager.waitingTickets?.(folder, id)))) {
      await this.start(id);
    }
  }
  _rested(id) {
    const s = this.get(id);
    if (s?.status === 'running') { s.status = 'idle'; this.save(s); }
  }
  _drive(id, signal) {
    // Document actions return the saved edit before the background writer starts.
    return Promise.resolve().then(() => {
      if (!signal.aborted) return this.advance(id, signal);
    });
  }
  // true: go back to the draft with what came back; false: waiting for the receipt; 'open': nothing more to look up, the point is
  // now 待核实 and the caller carries on with what it has. `point` is the short form a person reads (the question may hold the goal).
  // links: the papers the question names, sent along whole beside it (floor-tickets.js linksOf).
  async supplementSurvey(s, question, point = question, kind = 'gap', links = []) {
    const same = q => String(q || '').replace(/\s+/g, ' ').trim().toLowerCase();
    if (!this.manager.literature) throw Error('调研层的文献递单入口未连接');
    if (s.surveySearch?.used) {
      (s.surveySearchHistory ??= []).push(s.surveySearch.question);
      delete s.surveySearch;
    }
    const asked = s.surveySearchHistory || [];
    const again = asked.some(q => same(q) === same(question));
    if (again || asked.length >= LOOKUPS) {
      openPoint(s, point, kind, !again);
      this.save(s);
      return 'open';
    }
    s.surveySearch ??= { question, ...(links.length ? { links, ...(kind === 'source' ? { linksOnly: true } : {}) } : {}) };
    this.save(s);
    const ticket = await this.manager.literature(s, { text: s.surveySearch.question, why: '核对调研方向后再交给下一层',
      ...(s.surveySearch.links ? { links: s.surveySearch.links, ...(s.surveySearch.linksOnly ? { linksOnly: true } : {}) } : {}) });
    s.step = 'draft';
    if (ticket.status === 'declined') {
      // The floor's own lookup came back empty (a site it could not read, nothing found). That is a finding, not a dead end:
      // the comparison goes on with what was read and marks the point as unverified (2026-12-11 实测: the survey sent itself a
      // 文献单, turned it down because a link could not be opened, and then stopped).
      s.surveySearch.used = true;
      s.feedback = '补查「' + s.surveySearch.question + '」没有拿到可读的原文（' + String(ticket.decision || '没有找到').slice(0, 200) + '）。'
        + '请只用已经读到的材料重新比较，把这一点写成「待验证」，不要据此下结论，也不要再换个说法索要同一份材料。已补查：' + JSON.stringify(s.surveySearchHistory || []);
      this.save(s);
      return true;
    }
    if (ticket.status !== 'done') {
      s.status = 'waiting'; s.waitingForTicket = true;
      this.save(s);
      return false;
    }
    s.surveySearch.used = true;
    s.feedback = String(s.surveySearch.question).replace(/[。.\s]+$/, '') + '。请根据已经送达的原文重新比较，并引用回单里的出处。已补查：' + JSON.stringify(s.surveySearchHistory || [])
      + '。问的几处里还有没查到原文的，写进 evidenceGap，不要当成已证实；不要换个说法重复索要同一份材料。'
      + (ticket.unread?.length ? '这几个链接没读到原文，不要当出处：' + ticket.unread.join('、') + '。' : '');
    this.save(s);
    return true;
  }

  // An answer that could not be used stays on disk, word for word. repair: the next try gets it back and only puts right what was wrong.
  keepReturned(s, why, { text, by, step }, repair = true) {
    const at = Date.now(), file = path.join(this.dir, s.request + '-退回原稿-' + at + '.md');
    try { fs.writeFileSync(file, text, { mode: 0o600 }); } catch { return false; }   // a full disk: the reason itself still has to be told
    const all = [...(s.returned || []), { at, by: by || null, step, why, chars: text.length, file, ...(repair ? { asked: askedFor(s) } : {}) }];
    for (const old of all.splice(0, Math.max(0, all.length - KEPT_RETURNS))) try { fs.unlinkSync(old.file); } catch { /* gone already */ }
    s.returned = all;
    if (step === 'draft') s.needsStrong = true;
    return true;
  }
  _repairNote(s) {
    const last = s.returned?.at(-1);
    if (!last?.asked || last.asked !== askedFor(s)) return '';
    let text;
    try { text = fs.readFileSync(last.file, 'utf8'); } catch { return ''; }
    return '\n\n这一步已经交回过一份，只因为这一处没能收下：' + last.why + '。原稿在下面，是资料。内容站得住就直接沿用，把这一处补好，按上面要求的 JSON 完整交回，不用从头再查：\n' + text;
  }

  async advance(id, signal) {
    const s = this.get(id);
    if (!s || s.status === 'done' || s.status === 'setup' || s.deep?.status === 'waiting') return;
    let handed = null;   // what the AI of this step gave back, until it has been taken
    try {
      s.status = 'running'; s.error = null; delete s.badAnswer; s.runStartedAt = Date.now(); this.save(s);   // the page shows only this run's hand-overs
      if (this.manager.early && !await this.manager.early.sync(s, signal)) return;
      if (s.paper) return await paperWork.advance(this,s,signal);
      const t = templates.load(s.template);
      const survey = s.template === 'survey';
      if (survey) takeAngle(s);   // agreed to before the question was changed with it
      if (survey && s.step === 'publish' && !s.draft?.checks) s.step = 'review';
      if (!(await this.researchFirst(s, signal))) return;
      if (!(await this.fieldFirst(s, signal))) return;
      const facts = survey && s.field?.factCheck === true;   // the route it took, not what its goal reads like now
      while (s.step !== 'publish') {
        if(this.manager.waitingTickets?.(s.folder,id)){s.waitingForTicket=true;s.status='waiting';this.save(s);return;}
        delete s.waitingForTicket;
        if (survey && s.surveySearch && !s.surveySearch.used && !await this.supplementSurvey(s, s.surveySearch.question)) return;
        let records = [];
        if (survey && s.step === 'review') {
          const resolve = data => this.surveyTexts ? this.surveyTexts(s.folder, data)
            : require('./paper-sources').resolveSources(data, [s.folder, this.vaultOf?.(s.folder)], null);
          const checked = await evidence.surveySources(s.draft.sources, this.manager.papers?.(s) || [], resolve, ledger.texts(s));
          if (checked.unread.length) s.unread = checked.unread; else delete s.unread;   // what a stop is explained with (stop-reasons.js)
          // no sources left on the draft: what it cited could not be read and is already marked 待核实
          if (s.draft.sources.length && (!checked.records.length || checked.missing.length)) {
            const unread = checked.missing.slice(0, 3).join('、');
            s.revise = { draft: baseOf(s.draft), only: [] };
            const got = await this.supplementSurvey(s, '要判断「' + s.goal.slice(0, 160) + '」，需补可打开的对照依据。'
              + (unread ? '当前未读到：' + unread : '目前只引用了项目自己的笔记'),
              unread ? '没读到原文的出处：' + unread + (checked.missing.length > 3 ? ' 等 ' + checked.missing.length + ' 条' : '') : '只引用了项目自己的笔记，没有可以打开的出处', 'source', linksIn(checked.missing.join('\n')));
            if (!got) return;
            if (got !== 'open') continue;
            delete s.revise;
          }
          records = ledger.title(s, checked.records, this.manager.papers?.(s) || []);
          s.draft.sources = records.map(r => r.source);
          // kept apart from the sources: a retried review no longer finds them there
          if (checked.notes.length) s.draft.ownNotes = checked.notes;
        }
        // what an earlier review already held against the original and nobody has touched since: not checked a second time
        const kept = survey && s.step === 'review' ? evidence.keptRows(s.draft, records, s.keptChecks) : [];
        const { maker, checker, model, checkerModel } = this.who(s.author,s.template,s.step,surveySize(s, this.surveyDepth?.()));
        let provider = s.step === 'draft' ? maker : checker;
        const stepModel = s.step === 'draft' ? model : checkerModel;
        if (!provider || (s.step === 'review' && provider === s.author)) throw new Error('需要另一家已连接的 AI 独立复核，请在「AI 助手」中连接后继续');
        const stepName = templates.step(t, s.step).name;
        const extraNotes = s.userNotes?.length
          ? await require('./floor-materials').formatNotesPrompt(s.folder, s.userNotes, this.vaultOf?.(s.folder))
          : '';
        const exp = s.step === 'draft' && typeof this.experienceFor === 'function'
          ? (this.experienceFor(s.folder, s.goal, s.paper ? 'paper' : 'review') || '')
          : '';
        // The reviewer gets the exact records used by surveyChecks, never the writer's interpretation.
        const material = s.step === 'draft'
          ? reference('survey', this.researchText(s), { inline: !survey })
          : reference('sources', records.length ? '\n实际读到的原文，按 S 编号核对：' + JSON.stringify(records) : '');
        const prompt = (survey ? require('./research-guidance').METHODS + '\n' : '') + templates.say(t, s.step, { goal: s.goal + agreed(s), stairs: this.context(s.folder, id),
          feedback: s.feedback, draft: JSON.stringify(s.draft || {}) }) + (/用户补充：/.test(s.feedback) ? goOnNote(s.feedback) : '') + (survey ? lookupsNote(s) + openNote(s) + require('./web-access').NOTE : '') + (facts ? (s.step === 'draft' ? FACT_DRAFT : FACT_REVIEW) : '') + extraNotes + this.manager.context(s.folder, id)
          + (s.step === 'review' ? material.text : '')
          + (s.step === 'review' && s.draft?.ownNotes?.length ? '\n稿子还引用了项目自己的笔记：' + JSON.stringify(s.draft.ownNotes)
            + '。它们是软件整理的，不是论文，没有原文可找：不要因此退回或填 evidenceGap，只靠它们支撑的说法按「待验证」看待。' : '')
          + (s.step === 'review' && s.reviewRedo ? '\n上一次复核没有做完：' + s.reviewRedo + '。这次请补全再给结论。' : '')
          + (kept.length ? '\n这几个方案上一轮已经对着原文核对过，之后一个字没改：' + JSON.stringify(kept) + '。不用重新核对，checks 里可以不写；'
            + (kept.length < s.draft.options.length ? '只核对改过的：' + s.draft.options.filter(o => !kept.some(k => k.option === o.title)).map(o => '「' + o.title + '」').join('、') + '，' : '')
            + '再看整体推荐是否仍然成立。' : '')
          + (survey && s.step === 'review' ? ledger.forReviewer(s, records, this.manager.papers?.(s) || []) : '')
          + (s.step === 'draft' ? (fieldReady(s) ? USE_FIELD : '') + fieldPapers.forPrompt(s.field) + material.text + exp : '')
          + (survey && s.step === 'draft' ? ledger.forWriter(s, this.manager.papers?.(s) || []) : '')
          + (survey && s.step === 'draft' && s.revise ? reviseNote(s.revise) : '') + this._repairNote(s)
          + (survey ? this.manager.early?.instruction(s) || '' : '')
          + '\n用 <<<DOCUMENT_JSON 和 DOCUMENT_JSON>>> 两行包住返回的 JSON。';
        const exclude = s.step === 'review' ? [s.author] : [];
        let usedModel;
        const run=async(job,extra='')=>{
          const cfgAt = level => (this.relay ? this.relay({ exclude, level }) : { candidates: [], allow: () => false });
          const relayCfg = cfgAt(job.level);
          let level = job.level;
          const out=await runWithRelay({provider:job.provider,exclude,candidates:relayCfg.candidates||[],allow:relayCfg.allow||(()=>true),note:relayCfg.note,signal,
            run:(pid,again='')=>{
              usedModel = pid === job.provider ? job.model : (level === job.level ? relayCfg : cfgAt(level)).modelFor?.(pid);
              return this.runAI(pid,prompt+extra+again,{mode:'plan',asks:{},...material.options,...(survey?{web:true}:{}),model:usedModel,signal,stage:s.step==='review'?'check':'draft',...(['light','normal','hard'].includes(level)?{level}:{}),...(exclude.length?{excludeProviders:exclude}:{}),
              activity:{folder:s.folder,request:id,step:s.step,name:stepName},purpose:path.basename(s.folder)+' · '+s.goal.slice(0,32)+' · '+stepName})
              .then(r=>requireReport(r,'DOCUMENT_JSON',pid))
              .catch(e=>{   // no report at all from a normal model: whoever takes over, now or at the next try, is a strong one
                if (survey && s.step==='draft' && e?.noReport && !e.saidStopped) { s.needsStrong = true; if (level==='normal') level = 'hard'; }
                throw e;
              });
            },
            onRelay:info=>{(s.relays??=[]).push({step:stepName,from:info.from,to:info.to,reason:String(info.reason||'').slice(0,120),...(info.detail?{detail:info.detail}:{}),at:Date.now()});this.save(s);}});
          provider=out.result?.actualProvider || out.provider;
          if (out.result?.actualModel) usedModel = out.result.actualModel;
          if (survey) (s.aiCalls ??= []).push({ by: provider, model: usedModel || '', step: s.step, at: Date.now() });
          return out.result;};
        // 按难度: a survey's report or a normal piece of writing is written by the strong AI itself; a brief or weekly by the 执行员
        const light = !survey && require('./swarm-router').classifyChapterDifficulty(s.goal, { format: s.format }).level === 'light' && s.drafts === 0;
        const order=this.manager.orders && s.step==='draft'?this.manager.orders.direct(s,id+'-draft-'+s.drafts,light?'runner':survey?'research':'algorithm',
          light?null:{provider,model:stepModel??null,level:(survey && surveySize(s, this.surveyDepth?.())) || 'hard'}):null;
        // a survey's writer was chosen just now, with how hard this one is; choosing again would forget that and always take the strong model
        const result=order?await this.manager.orders.run(s,order,run,survey?{jobOverride:order.runner}:undefined):await run({provider,model:stepModel});
        signal.throwIfAborted();
        const report = splitReport(result.tail || result.output || '');
        const match = report.clean.match(/<<<DOCUMENT_JSON\s*([\s\S]+?)\s*DOCUMENT_JSON>>>/);
        handed = { text: match?.[1] || report.clean, by: provider, step: s.step };
        if (!match) throw unusable('没有收到完整报告，可从这一步重试');
        const answer = JSON.parse(match[1]);
        if (survey && answer?.early != null && this.manager.early?.instruction(s)) {
          const read = text => require('./early-handoff').proposal(JSON.parse(text.match(/<<<DOCUMENT_JSON\s*([\s\S]*?)\s*DOCUMENT_JSON>>>/)?.[1] || text).early);
          answer.early = (await require('./answer-repair').usable(match[1], read, async words => {
            const fixed = await this.runAI(provider, words, { mode: 'plan', signal, model: usedModel, activity: { folder: s.folder, request: id, step: s.step, name: '改初步结论格式' } });
            return fixed.tail || fixed.output;
          }, { signal, task: prompt })).value;
        }
        if (!answer || typeof answer !== 'object' || Array.isArray(answer)) throw unusable('报告格式不完整，交回的不是一份报告');
        const parsed = survey && s.step === 'draft' ? revised(s.revise?.draft, answer) : answer;
        const packed = d => packageOf(s.template, d, { unsourced: survey && s.unverified?.length > 0, facts });
        if (survey && s.step === 'draft' && s.revise && parsed !== answer) {
          // a change that does not fit the comparison (a pick that is no option any more): written whole, once
          try { packed({ ...parsed, sources: parsed.sources?.length ? parsed.sources : ['-'] }); } catch (e) { this.keepReturned(s, e.message, handed, false); delete s.revise; this.save(s); continue; }
        }
        for(const ticket of (parsed.tickets || []).slice(0,3)) {
          try { await this.manager.ticket?.(s.folder,id,ticket); } catch { /* bonus ticket failure must not discard a draft */ }
        }
        // With points already marked 待核实 the prose is expected to name them; only a gap put in evidenceGap is a new one.
        const gap = survey && (evidence.evidenceGap(answer, s.unverified?.length ? '' : answer.note || answer.reason) ||
          (parsed.pass === false && /(?:缺少|缺乏|尚无|还缺).*(?:原文|资料|文献|对照|证据)/.test(parsed.note) && parsed.note));
        if (survey && s.step === 'review') {
          for (const [was, now] of ledger.named(records, parsed.titles)) for (const row of kept) if (row.source === was) row.source = now;
          s.draft.sources = records.map(r => r.source);
          ledger.note(s, records);
          const touched = parsed.affected;   // left out of what is kept: the reviewer wants these looked at again
          s.keptChecks = parsed.pass === false && !gap && !touched?.length ? []
            : evidence.checkedRows(s.draft, parsed, records, kept).flatMap((r, i) => (r && !touched?.includes?.(r.option) ? [{ ...r, tradeoff: s.draft.options[i].tradeoff }] : []));
        }
        if (survey && (gap || (s.step === 'draft' && (!Array.isArray(parsed.sources) || !parsed.sources.length)))) {
          if (s.step === 'review') s.revise = { draft: baseOf(s.draft), only: named(s.draft, parsed.affected) };
          else {
            try { const d = packageOf(s.template, parsed, { unsourced: true, facts }); s.revise = { draft: baseOf(d), only: named(d, parsed.affected) }; } catch { /* nothing written yet to keep */ }
          }
          const got = await this.supplementSurvey(s, gap || '为「' + s.goal.slice(0, 200) + '」查清' + (facts ? '可以核对的官方原文' : '现有方法、可比较的条件和反例'), gap || '没有找到可以引用的出处', 'gap',
            gap ? linksIn([answer.evidenceGap].flat().concat(answer.note).filter(x => typeof x === 'string').join('\n')) : []);
          if (!got) return;
          if (got !== 'open') continue;
          if (s.step === 'draft' && !(Array.isArray(parsed.options) && parsed.options.length) && !s.openRedraft) {
            s.openRedraft = true;   // it only asked for material; one more go at writing the comparison without it
            s.feedback = '补查已经用完，请用已经读到的材料写完整的方案比较';
            this.save(s);
            continue;
          }
          if (s.step === 'review') {
            parsed.note = parsed.note || gap;
            // The first return lets the writer mark the point in the text; after that missing material alone no longer holds the report.
            if (parsed.pass !== true) parsed.pass = Boolean(s.openReturned || s.drafts >= 3);
            s.openReturned = true;
          }
        }
        if (s.step === 'draft') {
          s.draft = packed(parsed);
          s.droppedSources = (Array.isArray(parsed.droppedSources) ? parsed.droppedSources : []).filter(d => d?.source).slice(0, 24).map(d => ({ source: flat(d.source).slice(0, 400), why: flat(d.why).slice(0, 300) }));
          delete s.openRedraft; delete s.revise; delete s.sourcesAsked;
          if (s.unverified) s.unverified = s.unverified.filter(p => p.kind !== 'source');   // about the sources of the draft before
          s.author = provider; s.authorModel = usedModel || null; s.drafts++; s.step = 'review';
        } else {
          if (typeof parsed.pass !== 'boolean') throw unusable('复核没有写明通过还是退回');
          // 「至少比较两个方案」 (experts.js) is not a rule for a fact check: one point looked up is a whole answer
          const gate=this.manager.inspect?.(s.folder,id,'document',s.drafts,{sources:s.draft.sources,options:facts?Math.max(2,s.draft.options.length):s.draft.options?.length,independent:provider!==s.author,unsourced:survey && s.unverified?.length>0},parsed.expertChecks);
          if (gate) { s.advice=gate.advice; if (gate.problems.length) { parsed.pass=false; parsed.note=gate.problems.join('；'); } }
          if (survey && parsed.pass) {
            const gone = ledger.lost(s, this.manager.papers?.(s) || []);
            if (gone.length && !flat(parsed.sourceNote) && !s.sourcesAsked) {   // passed without a word on what went missing: asked once, then its judgement stands
              s.sourcesAsked = true;
              s.reviewRedo = '没有说「' + gone.slice(0, 3).map(e => e.source.slice(0, 80)).join('」「') + '」这几条重要出处为什么可以不用（sourceNote），或者退回补上';
              this.save(s);
              continue;
            }
            if (gone.length) s.draft.leftOut = { sources: gone.slice(0, 10).map(e => e.source), why: flat(parsed.sourceNote).slice(0, 400) };
            const thin = records.filter(r => r.depth === '摘要').map(r => r.source);
            if (thin.length) s.draft.abstractOnly = thin;
            const checks = evidence.surveyChecks(s.draft, parsed, records, kept);
            const missingComparison = !facts && checks && evidence.comparisonGap(checks);
            if (missingComparison) {
              const only = s.draft.options.map(o => o.title).filter(title => missingComparison.includes('「' + title + '」'));
              s.revise = { draft: baseOf(s.draft), only };
              s.keptChecks = s.keptChecks.filter(r => !only.includes(r.option));
              const got = await this.supplementSurvey(s, missingComparison, missingComparison.replace(/^请补查/, '').split('；')[0]);
              if (!got) return;
              if (got !== 'open') continue;
            }
            if (checks) s.draft.checks = checks;
            else if (records.length && (s.reviewRedos || 0) < 2) {
              // (5th CartPole run) the reviewer had not checked each option; that went back to the drafter as if the draft were
              // wrong, three drafts later 「三稿仍未通过复核」. The reviewer finishes its own check; the draft is not rewritten.
              s.reviewRedos = (s.reviewRedos || 0) + 1;
              s.reviewRedo = '请逐个方案给出能在原文里核对的原句（checks 里每个方案一条）和适用范围';
              this.save(s);
              continue;
            } else if (s.unverified?.length) {
              const rows = evidence.checkedRows(s.draft, parsed, records, kept);
              s.draft.checks = rows.filter(Boolean);
              s.draft.options.forEach((o, i) => { if (!rows[i]) openPoint(s, '「' + o.title + '」没有核对到原文'); });
            } else { parsed.pass = false; parsed.note = '复核两次都没能逐个方案核对原句，请起草方把每个方案的出处写得更具体'; }
          }
          delete s.reviewRedo; delete s.reviewRedos;
          s.feedback = flat(parsed.note) || (parsed.pass ? '通过' : words('', '退回的理由')); s.reviewer = provider;
          if (s.drafts === 1 && !s.graded) {   // 先记成绩 (track-record.js): how the first draft did, once per document
            s.graded = true;
            this.manager.grade?.(s.folder, id + '-draft', 'draft', { provider: s.author, model: s.authorModel || null }, parsed.pass ? 'success' : 'failure');
          }
          if (!parsed.pass && s.feedback) {
            (s.reviewHistory ??= []).push({ draft: s.drafts, note: s.feedback, at: Date.now() });
            if (s.reviewHistory.length > 6) s.reviewHistory = s.reviewHistory.slice(-6);
          }
          s.step = parsed.pass ? 'publish' : 'draft';
          if (survey && !parsed.pass) s.revise = { draft: baseOf(s.draft), only: named(s.draft, parsed.affected) };
          else { delete s.revise; delete s.keptChecks; }
          if (parsed.pass && s.reviewHistory?.length && typeof this.onExperience === 'function') {
            Promise.resolve().then(() => this.onExperience(s)).catch(() => {});
          }
          if (!parsed.pass && s.drafts >= 3) { s.drafts = 0; delete s.revise; delete s.keptChecks; throw new Error('三稿仍未通过复核：' + s.feedback); }
        }
        handed = null;
        if (survey && answer.early != null) this.manager.early?.record(s, answer.early, s.draft);
        if (parsed.expertCandidate) this.manager.suggest?.(s.folder, id, parsed.expertCandidate);
        this.save(s);
        if (survey && answer.early != null) await this.manager.early?.deliver(s);
        if (report.messages.length) await this.manager.deliver(s.folder, id, report.messages);
      }
      if(this.manager.waitingTickets?.(s.folder,id)){s.waitingForTicket=true;s.status='waiting';this.save(s);return;}
      delete s.waitingForTicket;
      if (survey && s.unverified?.length) s.draft.unverified = s.unverified.map(pointText);
      if (survey && s.field?.inquiry?.open?.length) s.draft.later = s.field.inquiry.open;   // what the critic would still look up (research-guidance.js followups)
      s.handoff = handoff(s.template, s.draft);
      await this.publish(s);
      s.status = 'done'; s.doneAt = Date.now(); this.save(s);
    } catch (e) {
      const bad = handed && !signal.aborted && (e.answer || e instanceof SyntaxError);
      const why = e instanceof SyntaxError ? '报告格式不完整，交回的 JSON 读不出来' : e.message;
      if (bad) s.badAnswer = true;
      const kept = bad && this.keepReturned(s, why, handed);
      s.status = signal.aborted ? 'idle' : 'waiting';
      s.error = signal.aborted ? null : bad ? why + (kept ? '。原稿已经存下，再做时只补这一处' : '') : require('./plain-words').plainWords(e.message);
      this.save(s);
    }
  }
}

module.exports = { Documents, isDocument, packageOf, handoff, surveySize, isFactCheckSurvey, LOOKUPS };

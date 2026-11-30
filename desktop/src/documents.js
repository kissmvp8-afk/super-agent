'use strict';
const { writeStateJson } = require('./state-json');
const { FloorRuns } = require('./floor-runs');
const fs = require('node:fs');
const path = require('node:path');
const paperWork = require('./paper-work');
const paper = require('./paper');
const templates = require('./templates');
const { splitReport } = require('./floor-mail');
const { runWithRelay, requireReport } = require('./provider-relay');
const deepResearch = require('./deep-research');
const fieldPapers = require('./field-papers');

const isDocument = id => id === 'survey' || id === 'writing';
function words(value, max = 1800) {
  if (typeof value !== 'string' || !value.trim() || value.length > max) throw new Error('报告内容不完整，请重新生成');
  return value.trim();
}
function packageOf(template, draft) {
  if (!Array.isArray(draft?.sources) || !draft.sources.length || draft.sources.length > 24) throw new Error('报告缺少可以复核的出处');
  const sources = draft.sources.map(s => words(s, 800));
  if (template === 'writing') return { title: words(draft.title, 120), document: words(draft.document, 28000), sources };
  if (!Array.isArray(draft.options) || draft.options.length < 2 || draft.options.length > 3) throw new Error('请列出两到三个方案');
  const options = draft.options.map(o => ({ title: words(o.title, 120), tradeoff: words(o.tradeoff) }));
  if (new Set(options.map(o => o.title)).size !== options.length || !options.some(o => o.title === draft.chosen)) throw new Error('推荐方向需要对应一个候选方案');
  return { options, chosen: draft.chosen, reason: words(draft.reason), discarded: options.filter(o => o.title !== draft.chosen), sources };
}
function handoff(template, data) {
  return (template === 'writing' ? data.title + '\n\n' + data.document : '推荐「' + data.chosen + '」。' + data.reason + '\n'
    + data.discarded.map(o => '暂不选「' + o.title + '」：' + o.tradeoff).join('\n')) + '\n出处：' + data.sources.join('、');
}

class Documents extends FloorRuns {
  constructor({ dir, who, runAI, relay, context, publish, changed, manager, paperEvidence, paperSources, paperRoot, paperDrafts, deepResearch = null, fieldReview = null, followup = null }) {
    super();
    Object.assign(this, { dir, who, runAI, relay, context, publish, changed, manager, paperEvidence, paperSources, paperRoot, paperDrafts, deepResearch, fieldReview, followup });
  }
  file(id) {
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('需求编号不对');
    return path.join(this.dir, id + '.json');
  }
  get(id) {
    try { return JSON.parse(fs.readFileSync(this.file(id), 'utf8')); } catch (e) { if (e.code === 'ENOENT') return null; throw e; }
  }
  save(s) {
    s.updatedAt = Date.now();
    fs.mkdirSync(this.dir, { recursive: true });
    writeStateJson(this.file(s.request), s);
    this.changed(s);
  }
  create(folder, request, template, goal, options) {
    if (!isDocument(template)) throw new Error('不支持这一种楼层');
    const previous = this.get(request);
    if (previous?.template === template) return;
    const file = this.file(request);
    if (previous) fs.copyFileSync(file, file + '.' + previous.template);
    const archived = file + '.' + template;
    const fresh = fs.existsSync(archived) ? JSON.parse(fs.readFileSync(archived, 'utf8')) :
      { folder, request, template, goal, step: 'draft', drafts: 0, feedback: '', status: 'idle' };
    if (template === 'writing' && !fresh.paper && (options || /论文|research paper/i.test(goal))) { paperWork.configure(fresh,options); if (!options) fresh.status='setup'; }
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
      case 'confirm-evidence': paperWork.confirmEvidence(s, input); break;
      default: throw new Error('操作不对');
    }
    s.status = 'running';
    s.error = null;
    this.save(s);
    this.resume(id);
  }

  async rebuildPaper(folder, id, options = {}) {
    const s = this._document(folder, id);
    const original = JSON.stringify(s);
    if (Object.hasOwn(options, 'format')) paperWork.reformat(s, options.format);
    else if (s.status !== 'done' || !s.paper?.bundle) throw new Error('请等论文交付后再生成 PDF');
    s.paper.evidence = await paperWork.evidenceFor(this, s);
    s.paper.bundle = await paper.build(this.paperRoot, s, undefined, true);
    if (JSON.stringify(this.get(id)) !== original) {
      throw Object.assign(new Error('文稿已更新，请看最新的一版再生成'), { status: 409 });
    }
    this.save(s);
    return s;
  }

  // 深度研究 (deep-research.js): once per survey, before its first comparison; a redraft reads the same report. s.deep keeps who
  // did it and where the report is, not the report itself (it can be long).
  async researchFirst(s, signal) {
    if (s.template !== 'survey' || !this.deepResearch || s.step !== 'draft' || s.deep?.status === 'done' || s.deep?.status === 'none') return;
    if (this.followup?.(s)) return;
    s.deep = { status: 'running', by: null, at: Date.now() };
    this.save(s);
    let result;
    try {
      result = await this.deepResearch(s, signal, by => { s.deep.by = by; this.save(s); });
    } catch (error) {
      if (signal.aborted) { delete s.deep; this.save(s); throw error; }
      result = { by: null, tried: [{ by: s.deep.by, error: String(error?.message || error).slice(0, 200) }] };
    }
    signal.throwIfAborted();
    s.deep = result?.text
      ? { status: 'done', by: result.by, file: result.file || null, note: result.note || null, url: result.url || '', links: (result.links || []).slice(0, 80),
        tried: result.tried || [], at: Date.now() }
      : { status: 'none', by: null, tried: result?.tried || [], ...(result?.offline ? { offline: true } : {}), at: Date.now() };
    this.save(s);
  }
  // 领域现状 (field-papers.js): after the deep research, before the first comparison. The newest related papers are read and the
  // research lead judges whether the direction is still worth doing. 「值得做」 that the critic does not dispute goes straight on;
  // anything else waits for the person on the board (answerField). Returns false while the floor waits.
  async fieldFirst(s, signal) {
    if (s.template !== 'survey' || !this.fieldReview || s.step !== 'draft' || s.paper) return true;
    if (s.field?.status === 'done') return true;
    // A follow-up the floor took after its first delivery (a 补充 from upstairs, a pivot's question) answers one narrow question:
    // the direction was judged with the floor's first request.
    if (this.followup?.(s)) { s.field = { status: 'done', followup: true, at: Date.now() }; this.save(s); return true; }
    if (s.field?.status === 'asked' || s.field?.status === 'stopped') { s.status = 'waiting'; s.error = null; this.save(s); return false; }
    s.field = { status: 'running', stage: 'find', at: Date.now() };
    this.save(s);
    let deep = null;
    if (s.deep?.status === 'done' && s.deep.file) try { deep = { text: fs.readFileSync(s.deep.file, 'utf8'), links: s.deep.links || [] }; } catch { deep = null; }
    let r;
    try {
      r = await this.fieldReview(s, deep, signal, stage => { Object.assign(s.field, stage); this.save(s); });
    } catch (error) {
      if (signal.aborted) { delete s.field; this.save(s); throw error; }
      s.field = { status: 'failed', error: String(error?.message || error).slice(0, 200), at: Date.now() };
      throw new Error('开工前读论文没做成：' + s.field.error);
    }
    signal.throwIfAborted();
    if (r?.offline) { s.field = { status: 'done', offline: true, at: Date.now() }; this.save(s); return true; }
    const worthy = r.verdict === 'worth' && r.critic?.agree !== false;
    s.field = { status: worthy ? 'done' : 'asked', verdict: r.verdict, reason: r.reason, suggestion: r.suggestion, landscape: r.landscape,
      done: r.done, gaps: r.gaps, critic: r.critic || null, by: r.by, file: r.file || null, note: r.note || null,
      papers: r.papers, read: r.read, fulltext: r.fulltext, found: r.found, down: r.down || [], at: Date.now() };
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
      if (s.field.suggestion && s.field.verdict === 'pivot') s.feedback = '用户同意换角度：' + s.field.suggestion;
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
  researchText(s) {
    if (s.deep?.status !== 'done' || !s.deep.file) return '';
    let text = '';
    try { text = fs.readFileSync(s.deep.file, 'utf8'); } catch { return ''; }
    return deepResearch.forPrompt({ by: s.deep.by, text, links: [] });
  }

  async restore(folder, id, template) {
    const state = this.get(id);
    if (state?.folder === folder && state.request === id && state.template === template && state.status === 'running') {
      await this.start(id);
    }
  }
  _drive(id, signal) {
    // Document actions return the saved edit before the background writer starts.
    return Promise.resolve().then(() => {
      if (!signal.aborted) return this.advance(id, signal);
    });
  }
  async advance(id, signal) {
    const s = this.get(id);
    if (!s || s.status === 'done' || s.status === 'setup') return;
    try {
      s.status = 'running'; s.error = null; s.runStartedAt = Date.now(); this.save(s);   // the page shows only this run's hand-overs
      if (s.paper) return await paperWork.advance(this,s,signal);
      const t = templates.load(s.template);
      await this.researchFirst(s, signal);
      if (!(await this.fieldFirst(s, signal))) return;
      while (s.step !== 'publish') {
        if(this.manager.waitingTickets?.(s.folder,id)){s.waitingForTicket=true;s.status='waiting';this.save(s);return;}
        delete s.waitingForTicket;
        const { maker, checker, model, checkerModel } = this.who(s.author,s.template,s.step);
        let provider = s.step === 'draft' ? maker : checker;
        const stepModel = s.step === 'draft' ? model : checkerModel;
        if (!provider || (s.step === 'review' && provider === s.author)) throw new Error('需要另一家已连接的 AI 独立复核，请在「AI 助手」中连接后继续');
        const stepName = templates.step(t, s.step).name;
        const prompt = templates.say(t, s.step, { goal: s.goal, stairs: this.context(s.folder, id),
          feedback: s.feedback, draft: JSON.stringify(s.draft || {}) }) + this.manager.context(s.folder, id)
          + (s.step === 'draft' ? fieldPapers.forPrompt(s.field) + this.researchText(s) : '')
          + '\n用 <<<DOCUMENT_JSON 和 DOCUMENT_JSON>>> 两行包住返回的 JSON。';
        const exclude = s.step === 'review' ? [s.author] : [];
        const run=async(job,extra='')=>{
          const relayCfg = this.relay ? this.relay({ exclude, level: job.level }) : { candidates: [], allow: () => false };
          const out=await runWithRelay({provider:job.provider,exclude,candidates:relayCfg.candidates||[],allow:relayCfg.allow||(()=>true),note:relayCfg.note,signal,
            run:pid=>this.runAI(pid,prompt+extra,{mode:'plan',model:pid===job.provider?job.model:relayCfg.modelFor?.(pid),signal,...(['light','normal','hard'].includes(job.level)?{level:job.level}:{}),
              activity:{folder:s.folder,request:id,step:s.step,name:stepName},purpose:path.basename(s.folder)+' · '+s.goal.slice(0,32)+' · '+stepName})
              .then(r=>requireReport(r,'DOCUMENT_JSON',pid)),
            onRelay:info=>{(s.relays??=[]).push({step:stepName,from:info.from,to:info.to,reason:String(info.reason||'').slice(0,120),...(info.detail?{detail:info.detail}:{}),at:Date.now()});this.save(s);}});
          provider=out.provider;return out.result;};
        const order=this.manager.orders && s.step==='draft'?await this.manager.orders.prepare(s,id+'-draft-'+s.drafts,s.template==='survey'?'research':'algorithm',
          JSON.stringify({goal:s.goal,context:this.context(s.folder,id),feedback:s.feedback}),{signal}):null;
        const result=order?await this.manager.orders.run(s,order,run):await run({provider,model:stepModel});
        signal.throwIfAborted();
        const report = splitReport(result.tail || result.output || '');
        const match = report.clean.match(/<<<DOCUMENT_JSON\s*([\s\S]+?)\s*DOCUMENT_JSON>>>/);
        if (!match) throw new Error('没有收到完整报告，可从这一步重试');
        const parsed = JSON.parse(match[1]);
        for(const ticket of (parsed.tickets || []).slice(0,3)) await this.manager.ticket?.(s.folder,id,ticket);
        if (s.step === 'draft') {
          s.draft = packageOf(s.template, parsed); s.author = provider; s.drafts++; s.step = 'review';
        } else {
          if (typeof parsed.pass !== 'boolean') throw new Error('复核缺少明确结论');
          const gate=this.manager.inspect?.(s.folder,id,'document',s.drafts,{sources:s.draft.sources,options:s.draft.options?.length,independent:provider!==s.author},parsed.expertChecks);
          if (gate) { s.advice=gate.advice; if (gate.problems.length) { parsed.pass=false; parsed.note=gate.problems.join('；'); } }
          s.feedback = words(parsed.note); s.reviewer = provider;
          s.step = parsed.pass ? 'publish' : 'draft';
          if (!parsed.pass && s.drafts >= 3) { s.drafts = 0; throw new Error('三稿仍未通过复核：' + s.feedback); }
        }
        if (parsed.expertCandidate) this.manager.suggest?.(s.folder, id, parsed.expertCandidate);
        this.save(s);
        if (report.messages.length) await this.manager.deliver(s.folder, id, report.messages);
      }
      if(this.manager.waitingTickets?.(s.folder,id)){s.waitingForTicket=true;s.status='waiting';this.save(s);return;}
      delete s.waitingForTicket;
      s.handoff = handoff(s.template, s.draft);
      await this.publish(s);
      s.status = 'done'; this.save(s);
    } catch (e) {
      s.status = signal.aborted ? 'idle' : 'waiting';
      s.error = signal.aborted ? null : e instanceof SyntaxError ? '报告格式不完整，请从这一步重试' : e.message;
      this.save(s);
    }
  }
}

module.exports = { Documents, isDocument, packageOf, handoff };

'use strict';

// This read-only projection is the district's only list. Its IDs contain no filesystem paths.
const { createHash } = require('node:crypto');
const { pending } = require('./planning-review');
const { PROVIDERS } = require('./providers');
const { goingNeeds } = require('./decision-cards');
const { plainWords } = require('./plain-words');
const { districtBlocks } = require('./district-blocks');
const hash = (value) => createHash('sha256').update(value).digest('hex');
const projectId = (folder) => hash('project\u0000' + String(folder)).slice(0, 16);
const patrolId = (key) => hash(key).slice(0, 24);

const providerNames = new Map(PROVIDERS.map(({ id, name }) => [id, name]));
providerNames.set('antigravity', 'Gemini');

function splitNeeds(review) {
  return (review?.items || []).filter(pending).map(item => ({
    kind: 'review-split', words: '请决定这条意见听谁的', text: item.point, item: item.id,
    planner: item.replyReason, critic: item.reason,
    plannerBy: providerNames.get(review.planner) || review.planner,
    criticBy: providerNames.get(review.critic) || review.critic,
  }));
}

function pivotNeeds(pivot) {
  if (!pivot || !['judging', 'asked'].includes(pivot.status)) return [];
  const splits = splitNeeds(pivot.review);
  if (splits.length || pivot.status !== 'asked') return splits;
  if (!pivot.verdict) return [{ kind: 'pivot', pivot: pivot.id, words: '请确认要不要按原计划继续',
    text: '会审还没有给出完整建议，你可以选择先照原样继续。', continueOnly: true }];
  const action = { tune: '继续调参', survey: '回调研层', floor: '回其他楼层补充', room:'提醒同层办公室', stop: '停下来重定目标' }[pivot.verdict.kind];
  // One reason from the record, short enough to read on the board.
  const sentence = s => String(s || '').split(/[。！？\r\n]/, 1)[0];
  return [{ kind: 'pivot', pivot: pivot.id, words: '请确认下一轮研究怎么走',
    text: [sentence(pivot.words), '规划建议' + action, sentence(pivot.verdict.reason)].filter(Boolean).join('，') + '。' }];
}

function memberReportState(document) {
  if (document?.deep?.by !== 'gemini-member' || document.deep.status !== 'waiting') return null;
  return ['running', 'connect', 'blocked'].includes(document.deep.memberState) ? document.deep.memberState : 'manual';
}

function memberReportNeed(state) {
  if (state === 'connect') return { kind: 'gemini-member-connect', words: '请在电脑上连接 Gemini 会员浏览器扩展' };
  if (state === 'blocked') return { kind: 'gemini-member-report', words: 'Gemini 会员调研暂时无法继续，请在电脑上查看原因' };
  if (state === 'manual') return { kind: 'gemini-member-report', words: '请带回 Gemini 网页会员的调研报告' };
  return null;
}

function requestNeeds(item, planning = false) {
  const work = item.work,
    attention = item.attention || {};
  if (work?.applied) return item.pr?.state === 'open' ? [{ kind: 'merge', words: 'GitHub 上的改动等你合并' }] : [];
  const cards = goingNeeds(item);   // 决定卡片 that went on as recommended: nothing stopped, but the person still has the say
  if (item.waitingModules?.length)
    return [...cards, ...item.waitingModules.map((m) => ({
      kind: m.state,
      module: m.index,
      words: m.state === 'failed' ? '请查看「' + m.name + '」的失败原因' : '请验收「' + m.name + '」',
    }))];
  const needs = [];
  if (attention.failed) needs.push({ kind: 'failed', words: attention.failed + ' 个模块需要你看一下' });
  if (attention.accepting)
    needs.push({
      kind: 'accepting',
      words: attention.accepting > 1 ? attention.accepting + ' 个模块等你验收' : '做好了，等你验收',
    });
  if (needs.length || cards.length) return [...cards, ...needs];
  if (work?.finished) return [{ kind: 'finished', words: '全部做好了，在电脑上放进项目' }];
  if (!work && !item.outline?.approved) {
    const splits = splitNeeds(item.outline?.review);
    if (splits.length) return splits;
  }
  if (!work && item.outline?.versions > 0 && !item.outline.approved && !planning)
    return [{ kind: 'outline', words: '大纲写好了，等你确认开工' }];
  return [];
}

// Several surveys on one floor read the papers for the same topic and each asked 「要继续吗」: one card, one answer for all of
// them (the answer reaches every request in `requests`; each goes on with its own suggested angle). Rooms set aside stay apart.
const FIELD_WORDS = { worth: '还缺独立点评', pivot: '建议换个角度再做', drop: '觉得这个方向不值得做' };
function mergeFieldVerdicts(rooms) {
  const asking = rooms.filter(r => r.needs.some(n => n.kind === 'field-verdict'));
  if (asking.length < 2) return rooms;
  const needs = asking.map(r => ({ room: r.room, need: r.needs.find(n => n.kind === 'field-verdict') }));
  const verdicts = new Set(needs.map(x => x.need.verdict));
  const verdict = verdicts.size === 1 ? needs[0].need.verdict : 'mixed';
  const papers = needs.reduce((sum, x) => sum + (Number(x.need.papers) || 0), 0);
  const marks = '①②③④⑤⑥⑦⑧⑨⑩';
  const merged = {
    kind: 'field-verdict', verdict, merged: true,
    requests: needs.map(x => x.room.id),
    words: '这一层 ' + needs.length + ' 项调研' + (papers ? '共读完 ' + papers + ' 篇最新论文' : '都读完了论文') + '，'
      + (verdict === 'mixed' ? '结论不一样' : '都' + (FIELD_WORDS[verdict] || '需要你决定')) + '，要继续吗',
    text: needs.map((x, i) => (marks[i] || (i + 1) + '.') + String(x.room.text || '').slice(0, 24) + '：' + (x.need.brief || x.need.text || '').slice(0, 120))
      .join(' ').slice(0, 400),
    // the whole of each, under 「看完整内容」 (pending-cards.js)
    detail: needs.map((x, i) => [(marks[i] || (i + 1) + '.') + String(x.room.text || '').slice(0, 120),
      x.need.reason && '评估理由：' + x.need.reason, x.need.suggestion && '新角度：' + x.need.suggestion, x.need.criticNote && '点评：' + x.need.criticNote,
      !x.need.reason && !x.need.suggestion && x.need.text].filter(Boolean).join('\n')).join('\n\n').slice(0, 3000),
  };
  const first = asking[0];
  return rooms.map(r => !asking.includes(r) ? r : { ...r, needs: [...r.needs.filter(n => n.kind !== 'field-verdict'), ...(r === first ? [merged] : [])] });
}

// Kinds that only tell the person something: seen once is enough. Everything else waits for an answer.
const NOTICE_KINDS = new Set(['patrol', 'audit']);
const REDLINE_KINDS = new Set(['paid', 'budget', 'machine-release']);
const DIRECTION_KINDS = new Set(['roadmap', 'pivot', 'field-verdict', 'choose', 'joint-plan', 'review-split', 'outline', 'project-card', 'choice']);
function decisionTier(kind, notice) {
  if (notice || kind === 'finished' || kind === 'merge') return 'notice';
  if (REDLINE_KINDS.has(kind)) return 'redline';
  if (DIRECTION_KINDS.has(kind)) return 'direction';
  return 'review';
}

function districtView(projects, state) {
  const items = [],
    places = new Map(),
    planning = new Set(state.planningNow || []);
  function add(id, kind, label, place = {}, extra = {}) {
    // what the person reads: no [[S1]] / {{F2}} markers, no doubled stops
    for (const k of ['text', 'words', 'detail', 'why']) if (typeof extra[k] === 'string') extra = { ...extra, [k]: plainWords(extra[k]) };
    items.push({
      id,
      kind,
      label: plainWords(label),
      project: null,
      projectName: '小区',
      floor: null,
      floorName: '',
      request: null,
      mobile: false,
      ...place,
      ...extra,
    });
  }
  // Requests set aside by 「这条先放 3 天」 (request-snooze.js): folder -> [request id]. What they wait for leaves the list until the
  // day; its ids are kept apart (held) so the phone does not take it for news when it comes back (the reminder says it once).
  const held = new Set();
  // 出错 (trouble-desk.js): what the app is trying again by itself is not here yet (held, like the ones set aside); the rest carries
  // what the picture needs. A request with several stopped modules in one entry shows the one that needs the person.
  const troubleFor = (request, need) => {
    if (!['failed', 'stuck'].includes(need.kind)) return null;
    const all = (state.troubles || []).filter(t => t.request === request && (!Number.isInteger(need.module) || t.module === need.module));
    return all.find(t => !t.quiet) || all[0] || null;
  };
  for (const p of projects) {
    const project = projectId(p.folder),
      place = { project, projectName: p.name },
      aside = new Set(state.snoozed?.[p.folder] || []);
    places.set(p.folder, { place, rooms: new Map() });
    const rooms = places.get(p.folder).rooms,
      raw = new Map((p.items || []).map((r) => [r.id, r]));
    function roomNeeds(room, floor, needs) {
      const at = { ...place, ...floor, request: room.id };
      rooms.set(room.id, at);
      for (const need of needs) {
        // Pairing the extension once unblocks every survey on this computer. Keep one stable notification linked to a waiting room.
        const connection = need.kind === 'gemini-member-connect';
        const key = connection ? need.kind : [project, room.id, need.kind, need.ethics?.step ?? need.card ?? need.item ?? need.pivot ?? need.module ?? need.round ?? (need.requests ? need.requests.join('+') : '')].join(':');
        if (connection && items.some(it => it.id === key)) continue;
        const trouble = troubleFor(room.id, need);
        if (aside.has(room.id) || trouble?.quiet) { held.add(key); continue; }
        held.delete(key);
        add(key, need.kind, need.words, at, {
          text: need.text || (need.issues?.length ? need.issues.join('；') : String(room.text || '').slice(0, 180)),
          module: need.module ?? trouble?.module ?? null,
          ...(trouble ? { trouble } : {}),
          ...(need.card ? { card: need.card, options: need.options, recommended: need.recommended } : {}),
          mobile: Boolean(trouble) || ['decision', 'choose', 'paid', 'accepting', 'failed', 'outline', 'merge', 'pivot', 'review-split', 'paper-proof', 'paper-left', 'field-verdict'].includes(need.kind),
          ...(need.verdict ? { verdict: need.verdict } : {}),
          ...(need.requests ? { requests: need.requests, ...(need.detail ? { detail: need.detail } : {}) } : {}),
          ...(need.kind === 'field-verdict' ? { reason: need.reason || '', suggestion: need.suggestion || '', ...(need.criticNote ? { criticNote: need.criticNote } : {}), ...(need.valueNote ? { valueNote: need.valueNote } : {}) } : {}),
          ...(need.pivot ? { pivot: need.pivot } : {}),
          ...(need.go ? { go: need.go } : {}),   // the one button to press there
          ...(need.fork ? { fork: need.fork } : {}),   // the ways the next round can go (isle-live.js)
          ...(need.kind === 'paid' && state.rentOf?.(room.id) ? { rent: state.rentOf(room.id) } : {}),   // this round's price and what it binds to
          ...(need.ethics ? { ethics: need.ethics } : {}),   // asked before the roadmap itself (research-ethics.js)
          ...(need.kind === 'roadmap' && !need.ethics && state.roadOf?.(room.id) ? { road: state.roadOf(room.id) } : {}),
          ...(need.identity ? { chapter: need.chapter, identity: need.identity, issues: need.issues || [] } : {}),
          // No complete recommendation yet: the only valid answer is to carry on as planned.
          ...(need.continueOnly ? { continueOnly: true } : {}),
          ...(need.item ? { item: need.item, planner: need.planner, critic: need.critic,
            plannerBy: need.plannerBy, criticBy: need.criticBy } : {}),
        });
      }
    }
    const floorNames = new Map((p.brief?.floors || []).map((f) => [f.id, f.level + ' 楼 · ' + f.name]));
    for (const f of p.brief?.floors || []) {
      const floor = { floor: f.id, floorName: f.level + ' 楼 · ' + f.name };
      const floorRooms = f.rooms.map(r => {
        const item = raw.get(r.id);
        raw.delete(r.id);
        return { room: r, needs: f.template === 'build' && item ? requestNeeds(item, planning.has(item.id)) : r.needs || (r.need ? [r.need] : []) };
      });
      const open = mergeFieldVerdicts(floorRooms.filter(r => !aside.has(r.room.id)));
      for (const r of floorRooms) roomNeeds(r.room, floor, aside.has(r.room.id) ? r.needs : open.find(x => x.room === r.room).needs);
      if(f.joint?.status==='asked'){
        const request=f.joint.rooms[0],extra={...place,...floor,request};
        const splits=splitNeeds(f.joint.review);
        for(const x of splits)add(project+':'+x.item,'review-split',x.words,extra,{...x,mobile:true});
        if(!splits.length)add(project+':'+f.joint.id,'joint-plan','请确认这份联合训练方案',extra,{joint:f.joint.id,text:f.joint.why,mobile:true});
      }
      if(f.synthesisPending)add(project+':synthesis:'+f.id,'synthesis','跨方向综合还没写成',{...place,...floor},
        {text:f.synthesisPending==='stale'?'综合时一直有新结果进来，各方向的结论先交了。点「重做综合」会用现在的结论重写，不重跑实验。':f.synthesisPending==='stopped'?'各方向都交了，综合被你停下了。点「重做综合」会用已交的结论重写，不重跑实验。':f.synthesisPending==='unfinished'?'各方向都做完了，但跨方向综合还没写，上一层还在等。点「重做综合」会用已交的结论写综合并交上去，不重跑实验。':'各方向都交了，但综合没写成。点「重做综合」会用已交的结论重写，不重跑实验。',mobile:true});
      for(const t of f.tickets||[])if(t.to===f.id && t.needsUser)add(project+':'+t.id,'ticket','请确认这张递单', {...place,...floor},{ticket:t.id,text:t.text,mobile:true,fromName:floorNames.get(t.from)||'',ticketKind:t.kind||'',why:t.why||'',...(t.needsDetail?{needsDetail:true}:{}),...(t.needsMaterial?{needsMaterial:true}:{})});
      for(const r of f.rooms)if(r.modelError)add(project+':model:'+r.id,'model-copy-failed','有一份模型未能取回',{...place,...floor,request:r.id},{text:r.modelError,mobile:true});
      for(const m of f.releases||[])if(!items.some(x=>x.kind==='machine-release' && x.machine===m.machine && x.project===project))add(project+':release:'+m.machine,'machine-release','释放前还有模型未取回',place,{machine:m.machine,left:m.left,text:'还有 '+m.left+' 份模型保存在训练机',mobile:true});
      for (const t of f.reopenTickets || [])
        add(
          project + ':' + t.id,
          'reopen',
          '请确认是否重开这一层补充需求',
          { ...place, ...floor },
          { text: t.note, ticket: t.id },
        );
    }
    // the project card the coordinator wrote: until it is filled in and confirmed nothing starts, so it waits here like the rest
    for (const c of p.archived ? [] : (state.projectCards || []).filter(c => c.project === project))
      add(project + ':project-card:' + c.id, 'project-card', c.moveTo ? '请决定转到旧项目还是继续新建' : !c.prepared ? '项目卡还没整理好，请让项目总管接着整理'
        : c.ready ? '项目卡整理好了，等你确认' : c.missing.length ? '项目卡还差「' + c.missing.join('」「') + '」' : '项目总管有一句话要问你', place,
      { text: c.reply || '', title: c.title, missing: c.missing, prepared: c.prepared, ready: c.ready, moveTo: c.moveTo, intake: { id: c.id, version: c.version } });
    // a question the project's 总管 asked in the conversation (coordinator-choice.js): only where the page asks for it (main.js questionsNow)
    for (const c of p.archived ? [] : (state.choices || []).filter(c => c.project === project))
      add(project + ':choice:' + c.id, 'choice', c.question, place, { message: c.id, options: c.options, recommended: c.recommended, why: c.why });
    for (const r of raw.values()) roomNeeds(r, {}, requestNeeds(r, planning.has(r.id)));
    // an outline that was not written leaves nothing in the ledger
    for (const t of state.troubles || []) {
      const at = t.type === 'outline' && !t.quiet && rooms.get(t.request);
      if (at) roomNeeds((p.items || []).find(r => r.id === t.request), { floor: at.floor ?? null, floorName: at.floorName ?? '' }, [{ kind: 'failed', words: '大纲没写成' }]);
    }
  }
  const spending = state.budget;
  if (spending?.error || spending?.reached)
    add('budget:' + (spending.month || ''), 'budget', spending.error || '本月花钱已到上限，请查看预算', {},
      spending.error ? {} : { limit: spending.limit, spent: spending.spent });
  for (const p of spending?.pending || [])
    add('pay:' + p.id, 'budget', '请确认这次付费调用，最多约 ¥' + p.amount, {}, { text: [p.label, p.words].filter(Boolean).join('。'), payment: p.id, amount: p.amount, terms: p.version });
  for (const d of state.expertDrafts || []) {
    const summary = [
      d.triggers?.length ? '出场：' + d.triggers.slice(0, 3).join('、') : '',
      d.checks?.length ? d.checks.slice(0, 2).map(c => (c.level === 'must' ? '[必须] ' : '[建议] ') + c.text).join('；') : '',
    ].filter(Boolean).join(' · ');
    add('expert-draft:' + d.id, 'expert-draft', '新起草的专家「' + d.name + '」等你决定要不要留下', {}, {
      draft: d.id,
      name: d.name,
      text: summary || 'AI 根据当前工作起草了专家卡片，点头后放进专家公寓。',
      mobile: true,
    });
  }
  for (const issue of state.patrol || []) {
    const p = places.get(issue.folder);
    const [patrol, provider] = issue.key.split(':');
    const action =
      { step: '，请查看进展', train: '，请查看训练机', disk: '，请查看项目所在磁盘', quota: '，请查看额度' }[
        patrol
      ] || '';
    add('patrol:' + patrolId(issue.key), 'patrol', issue.text + action, p?.rooms.get(issue.request) || p?.place, {
      request: issue.request || null,
      patrol,
      module: issue.module ?? null,
      mobile: true,
      ...(patrol === 'quota' ? { provider } : {}),
    });
  }
  for (const failure of state.cleaner?.pending || []) {
    const p = places.get(failure.folder);
    add('audit:' + failure.id, 'audit', '请查看清洁工保留原文的原因', p?.place, {
      text: [failure.name, failure.reason].filter(Boolean).join(' · '),
      audit: failure.id,
    });
  }
  // What the person has already seen (state.seen: entry id -> true, kept by the app). A notice (something to know, nothing to
  // decide: a quota running low, a patrol finding, why the cleaner kept a note) is done once seen and leaves the list; it comes back
  // only if it goes away and happens again. A decision stays until it is made (then it leaves by itself, everywhere: the board,
  // 待你处理 and the phone read this one list), marked as seen and put after the ones not looked at yet.
  const seen = state.seen || {};
  for (const it of items) {
    // a lost training machine keeps its 「停下本轮」 button until it is answered
    it.notice = NOTICE_KINDS.has(it.kind) && !(it.kind === 'patrol' && it.patrol === 'train' && it.request);
    it.decisionTier = decisionTier(it.kind, it.notice);
    it.seen = Boolean(seen[it.id]);
  }
  const shown = items.filter(it => !(it.notice && it.seen));
  const rank = (k) =>
    ['budget', 'patrol', 'audit', 'failed', 'stuck'].includes(k) ? 0 : ['finished', 'merge'].includes(k) ? 2 : 1;
  shown.sort((a, b) => Number(a.seen) - Number(b.seen) || rank(a.kind) - rank(b.kind));
  return {
    items: shown,
    unseen: shown.filter(it => !it.seen).length,
    ids: [...items.map(it => it.id), ...held],
    held: [...held],
    name: state.districtName || '我的小区',
    patrolAt: state.patrolAt || null,
    cleaning: state.cleaner?.last || null,
    cleaningStatus: state.cleaner?.status || '',
  };
}
// The assistant reads precisely the same entries as the board, including decisions with no building. Buildings are grouped the
// way the 小区总管 answers (roles/district.md): 需要你拍板 first, then 有风险, then 正常推进, and one suggestion at the end.
// 2026-12-12 (the user: 总管汇报也要说人话): told in plain sentences, the way a colleague sums things up, not read off a dashboard.
const RISK_KINDS = new Set(['failed', 'stuck', 'patrol', 'audit']);
const yuan = n => '¥' + (Number.isFinite(n) ? n : 0).toFixed(2);
function districtReport(projects, state, spentFor, named = null) {
  const entries = districtView(projects,state).items;
  const links = [], groups = { decide: [], risk: [], normal: [] };
  const selected = named ? projects.filter(p => projectId(p.folder) === named) : projects;
  let first = null;
  for (const p of selected) {
    const id = projectId(p.folder), items = entries.filter(i => i.project === id), b = p.brief;
    const total = b?.total || 0, done = b?.done || 0, working = b?.working || 0;
    const progress = b?.unavailable ? '进度这会儿读不到' : !total ? '还没有需求'
      : done >= total ? total + ' 条需求都交付了' : total + ' 条需求交付了 ' + done + ' 条' + (working ? '，' + working + ' 条在做' : '');
    const decide = items.filter(i => !RISK_KINDS.has(i.kind)), risk = items.filter(i => RISK_KINDS.has(i.kind));
    const group = decide.length ? 'decide' : risk.length || b?.unavailable ? 'risk' : 'normal';
    const needs = [...decide, ...risk].slice(0, 3).map(i => i.label);
    const more = items.length > needs.length ? '等 ' + items.length + ' 件' : '';
    groups[group].push('- 「' + p.name + '」' + progress + '，这个月花了约 ' + yuan(spentFor(id)) + '。' +
      (needs.length ? '\n  ' + (decide.length ? '等你看：' : '卡在：') + needs.join('；') + more : ''));
    if (!first && decide.length) first = { name: p.name, label: decide[0].label };
    for (const i of items) links.push({project:id,folder:p.folder,name:p.name,request:i.request,floor:i.floor,floorName:i.floorName,words:i.label,text:i.text || ''});
    if (!items.length) links.push({project:id,folder:p.folder,name:p.name,request:null,words:progress,text:''});
  }
  const lines = [];
  for (const [key, title] of [['decide', '要你拍板的：'], ['risk', '有点风险的：'], ['normal', '顺利在做的：']])
    if (groups[key].length) lines.push(title, ...groups[key]);
  if (!named) {
    const district = entries.filter(i => !i.project);
    const spent = state.budget?.spent || 0;
    const rest = Math.max(0,spent - projects.reduce((sum,p) => sum + spentFor(projectId(p.folder)),0));
    const total = projects.reduce((n,p)=>n+(p.brief?.total || 0),0), done = projects.reduce((n,p)=>n+(p.brief?.done || 0),0);
    lines.unshift('你手上一共 ' + projects.length + ' 个项目，' + total + ' 条需求里已交付 ' + done + ' 条，'
      + (entries.length ? '有 ' + entries.length + ' 件事等你处理' : '眼下没有要你处理的事') + '。这个月一共花了约 ' + yuan(spent) + '。');
    if (district.length || rest >= 0.01) lines.push('小区这边：' + [...district.map(i => i.label),...(rest >= 0.01 ? ['还没分到各楼的花费约 ' + yuan(rest)] : [])].join('；') + '。');
    first ||= district.find(i => !RISK_KINDS.has(i.kind)) && { name: '小区', label: district.find(i => !RISK_KINDS.has(i.kind)).label };
  }
  if (first) lines.push('我建议先处理「' + first.name + '」这件：' + first.label + '。');
  else if (groups.risk.length) lines.push('没有要你拍板的，不过有风险的那几个值得先看一眼。');
  else if (selected.length) lines.push('都在正常推进，你不用操心。');
  // 图文汇报（district-blocks.js）：同一份条目、简报和花费，画成图块；数字和上面那段话出自同一处
  const blocks = districtBlocks(projects.map(p => ({ ...p, id: projectId(p.folder) })), { entries: named ? entries.filter(i => i.project === named) : entries,
    spentFor, spent: state.budget?.spent || 0, named });
  return {reply:lines.join('\n'),links,choices:[],blocks};
}
module.exports = { NOTICE_KINDS, decisionTier, mergeFieldVerdicts, districtView, districtReport, requestNeeds, memberReportState, memberReportNeed, pivotNeeds, splitNeeds, projectId, patrolId };

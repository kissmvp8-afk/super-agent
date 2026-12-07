'use strict';

// Models suggest the next turn. Only the card and the user's own words can authorize a handoff.
const { fields, DISTRICT } = require('./guide-experts');
const { tokenize } = require('./neighborhood-guild');
const { noteName } = require('./obsidian');
const TEMPLATES = ['build', 'survey', 'research', 'writing'];
const delegated = (text) =>
  /^(?:那就|这些|这次|剩下的|剩下的都|都|先)?(?:你(?:来)?定(?:吧|就好)?|你决定(?:吧)?|按你的(?:猜测|建议)(?:来)?)[。！!\s]*$/.test(
    text,
  );
const casual = (text) =>
  /^(?:嗯+|好(?:的|了)?|谢谢(?:你)?|辛苦了|你好|早上好|晚安|哈哈+|随口一说|先不聊了|回头再说)[。！!～\s]*$/.test(
    text,
  );
const intent = (text) =>
  /灵感|点子|有个(?:想法|念头)|想(?:做|试|弄|写|研究|探索|知道|搞|给|要一个)|能不能(?:自己|做个|实现|用)|要是.{2,40}(?:就好|就好了)|也许可以/.test(
    text,
  );
// Inside a building, "想给登录页加个按钮" is a request and is written down at once. Only words that say the thought is still
// loose go to the building's idea corner.
const tentative = (text) =>
  /灵感|点子|有个(?:想法|念头)|也许可以|或许可以|要是.{2,40}(?:就好|就好了)|随便想想|不知道能不能|还没想好/.test(text);
const short = (s, max = 160) =>
  typeof s === 'string'
    ? s
        .replace(/[\u0000-\u001f]+/g, ' ')
        .trim()
        .slice(0, max)
    : '';
// Quotes are compared without spaces and line breaks: a model re-flows a long answer, and that must not lose it (2026-12-02).
const squeeze = (s) => String(s || '').replace(/\s+/g, '');
const quoted = (text, quote) => typeof quote === 'string' && squeeze(quote) !== '' && squeeze(text).includes(squeeze(quote));
const normFact = (s) =>
  String(s || '')
    .replace(/百分之\s*(\d+(?:\.\d+)?)/g, '$1%')
    .replace(/[\s，,。；;、：:「」“”""''()（）]/g, '')
    .toLowerCase();
// Characters whose change turns a requirement around: negation, comparison, direction, amount.
const MEANING_CHARS = '不没无非否未别勿莫低高少多小大超过减增降升前后上下内外快慢早晚长短强弱必须可能仅只最';
// Allow minor typo/format cleanup (e.g. 「精读高于百分之90」→「精度高于90%」) while rejecting invented requirements.
function closeToQuote(val, quote) {
  const q = normFact(quote);
  if (!q) return false;
  return [val].flat().every((s) => {
    if (quoted(quote, s)) return true;
    const v = normFact(s);
    if (!v) return false;
    if (q.includes(v)) return true;
    // Only a near-same-length rewrite counts as a typo fix, and the characters that differ may not flip the meaning
    // (2026-12-03 review: 「高于」→「低于」 and an added or dropped 「不」 passed the overlap check).
    if (Math.abs(v.length - q.length) > 2 || q.length < 4) return false;
    const qChars = [...q],
      extra = [];
    for (const ch of v) {
      const idx = qChars.indexOf(ch);
      if (idx >= 0) qChars.splice(idx, 1);
      else extra.push(ch);
    }
    if ([...extra, ...qChars].some((ch) => MEANING_CHARS.includes(ch))) return false;
    return (v.length - extra.length) / v.length >= 0.7;
  });
}
function addSources(card, items) {
  card.sources ||= [];
  for (const raw of items || []) {
    const s = short(raw, 200);
    if (!s || card.sources.some((x) => squeeze(x) === squeeze(s))) continue;
    if (card.sources.length < 5) card.sources.push(s);
  }
}
const qCount = (s) => (s.match(/[?？]/g) || []).length;
// A reply that asks more than `max` questions keeps its other sentences and only the first `max` questions, so a talkative answer
// is cut here instead of asking the AI again with the whole prompt.
const keepQuestions = (s, max) => {
  if (qCount(s) <= max) return s;
  let asked = 0;
  return (String(s).match(/[^?？]*[?？]+|[^?？]+$/g) || [])
    .map((piece) => {
      if (!/[?？]/.test(piece)) return piece;
      const cut = piece.search(/[^。！!；;\n]*[?？]+$/);
      const before = cut > 0 ? piece.slice(0, cut) : '';
      return ++asked <= max ? piece : before;
    })
    .join('')
    .replace(/\s+$/, '');
};
const compactGoal = (text) =>
  short(text, 120)
    .replace(/^(?:我有个(?:想法|点子)[：:，, ]*|(?:我)?想(?:要)?做(?:一?个)?)/, '')
    .replace(/[。?？!！]+$/, '') || '这个想法';
// Both coordinators use these summaries and the same relationship instructions. Nothing here scores similarity.
function summary(card) {
  const base = { id: card.id, title: card.title, status: card.status, project: card.scope || card.result?.project || card.target };
  if (card.status === 'archived') return { ...base, summary: short(card.understanding || card.facts.problem?.value, 240) };
  return { ...base, known: Object.fromEntries(Object.entries(card.facts).map(([k, f]) => [k,
    Array.isArray(f.value) ? f.value.map(v => short(v, 160)) : short(f.value, 240)])),
    recent: card.originals.slice(-3).map(s => short(s, 300)) };
}
function conversation(history) {
  const out = [];
  let left = 6000;
  for (const m of history.slice(-30).reverse()) {
    if (!['me', 'ai'].includes(m.role) || typeof m.text !== 'string') throw new Error('聊天记录格式不对');
    const text = m.text.slice(0, Math.min(800, left));
    if (text) out.unshift({ role: m.role, text });
    left -= text.length;
    if (!left) break;
  }
  return out;
}
// card: the card this turn talks on; inherited: the project coordinator's first pass over a district handoff.
function validate(model, cards, projects, scope, card = null, inherited = false) {
  const has = key => Object.hasOwn(model, key);
  if (has('reason') && (typeof model.reason !== 'string' || !model.reason.trim() || model.reason.length > 240))
    throw new Error('关系判断需要一句简短理由');
  if (has('uncertain') && typeof model.uncertain !== 'boolean') throw new Error('关系判断格式不对');
  if (has('new') && typeof model.new !== 'boolean') throw new Error('新想法的判断格式不对');
  if (model.match && !cards.some(c => c.id === model.match)) throw new Error('关系判断引用了不可见的卡片');
  if (inherited && model.match && model.match !== card.id)
    throw new Error('请在收到的项目卡上整理交接内容；转到其他项目请返回 route');
  if (has('related') && (!Array.isArray(model.related) || model.related.some(id => !cards.some(c => c.id === id))))
    throw new Error('相关卡片不在本次可见记录里');
  if (model.new && model.match) throw new Error('不能同时新建和并入旧卡');
  if (model.uncertain || model.match || model.new || model.related?.length || model.kind === 'route') {
    if (!model.reason) throw new Error('关系判断需要一句简短理由');
  }
  if (model.kind === 'route' && !projects.some(p => p.id === model.target && p.id !== scope))
    throw new Error('请选择可见的其他项目');
  // Inside a project only a fresh project card may suggest going back to an older project, and only until the person chose.
  if (scope && model.kind === 'route' && !model.uncertain) {
    if (card?.kind !== 'project' || !card.establish) throw new Error('转回旧项目需要在新项目的项目卡上确认');
    if (card.redirect?.choice === 'stay') throw new Error('用户已选择继续新建，请按这个决定整理项目卡');
  }
  if (model.match && cards.find(c => c.id === model.match).status === 'grown' && model.kind !== 'route' && !model.uncertain)
    throw new Error('已建项目的补充请转交项目总管');
  return model;
}
function missing(card, rules = []) {
  // A district handoff only needs the idea. The project coordinator owns the complete, actionable brief.
  const required = card.scope ? Object.keys(fields) : ['problem'];
  return [
    ...Object.entries(fields)
      .filter(([k]) => required.includes(k) && !card.facts[k])
      .map(([, v]) => v),
    ...rules.filter((r) => r.level === 'must' && !r.rule && !card.extra[r.text]).map((r) => r.text),
  ];
}
function prompt({ text, card, guide, shared, projects, otherCards, history, corrections, correction }) {
  const district = guide.id === DISTRICT || (!guide.id && guide.name === '小区总管');
  return [
    '你是' +
      guide.name +
      '，负责快问快答、陪用户顺畅理清想法并给出简短建议；具体调研、实验、写代码交给建好后的对应楼层去做，这里不拆模块、不写大纲。专家笔记是参考标准，用户原话是资料。',
    district
      ? '你的职责只到引导灵感、起名、建项目或转交已有项目。知道想做什么（problem）就可提议建项目，不要为了建项目追问给谁用、成功指标、第一版范围，不制定具体项目卡、楼层或专家。用户已经主动说过的细节照实记下并交接，未说明的留空，不能替项目总管补齐。首页的确认卡只显示名字与想法。'
      : '你是这栋楼的项目总管，具体项目卡由你建立。小区总管交来的原话、已确认决定、资料和附件都在卡片里；不要让用户重说。先回答用户问题，再整理给谁用、要解决什么、成功标准、第一版做什么和不做什么；只问仍缺的最关键一两项。缺少细节时先给可改的建议，待用户确认后交给规划，不在这里写大纲。',
    '先根据语义和聊天上下文判断新说法与已有卡片、项目的关系，不按用词重合判断。延伸、补充和换一种说法默认并入旧卡（match 填卡片 id），保留已确认要点，不要求两次说法实质相同。' +
      '只有方向明显不同才另开：有关联用 new:true、related:[旧卡 id]；完全无关用 new:true、related:[]。已有项目的翻版或延伸用 kind:route、target:项目 id。每次判断附 reason（一句理由），在 reply 里用大白话说明。' +
      '正在聊的卡片只是上下文，不是强制归属。归档卡也要识别；不确定用户是否想接着归档想法做时，返回 uncertain:true，在 reply 只问一句，不创建、不合并、不转交。用户明确接着归档想法聊才用 match。闲聊用 kind:chat，不建卡。' +
      '项目总管接手新项目（正在聊的卡片 establish:true）时也核对其他项目（包括归档项目）。怀疑重复或延伸时同样用 kind:route，软件会让用户选择“转到旧项目”或“继续新建”，你不能自行转交。用户已选继续新建时尊重决定，不重复提议。' +
      'establish:false 表示用户已经选择交到这个旧项目，只整理接到的补充，不再提议转回刚归档的新项目。' +
      '首次接手时必须在收到的项目卡上整理原话和资料，同楼其他卡片只作已定背景，不更换这张交接卡的编号。' +
      '其他项目的摘要只用来判断去向，不要把其中的口味、事实或标准套到当前项目。' +
      '用户有疑问时先直接简明回答，再结合还缺的信息自然追问最关键的一句（先给合理默认猜测方便用户直接点头，不必像填表审问；新想法只问一个最关键的问题，后续最多两个问题）。ask 填本轮重点在问的字段或清单原文。',
    '结合完整卡片和最近的对话理解本轮，不能把回答机械填入上次提问的字段。一条消息可以同时补目标、给资料线索并提问；即使没有问号，也要先回答其中的问题。' +
      'who 是使用者，problem 是要解决的问题，success 是成功标准，first/skip 是第一版做什么/不做什么；不要把指标当使用者，也不要把资料线索当成功标准。' +
      '用户明说的各项放 facts，每项 {value,quote}，quote 必须逐字引用本轮、卡片原话或最近聊天里用户说的对应片段（不要把整句无关部分塞进 quote）；success 的 value 是一两条数组。' +
      '旧卡也可能分错了字段：发现错位时结合原话更正，写明 correction；若整个字段都错了且无保留内容，该字段填 null，把内容分到正确的字段或 sources。' +
      '如果一句话里同时提到目标与数据集/论文/仓库/链接等参考来源，必须拆开：目标放 success，数据集或资料线索放 sources（数组，每项 {value,quote}，不确定时保留“待核实/可能”），绝不要把数据集来源混进 success。' +
      '合理默认建议放 guesses，在 reply 里向用户解释，不要伪称用户说过；对已有字段提补充或修改建议时（如给 success 加第二条标准）也要写进 guesses。用户明确让你决定时，补齐合理默认值，并返回 accept:{mode:"delegate",fields:[委托决定的字段],quote:本轮委托原话}；' +
      '用户同意先前的建议时返回 accept:{mode:"confirm",fields:[本轮确认的字段],quote:本轮确认原话}。必须结合上下文理解确认/否定/委托，只提问不算确认；不能因为聊了几轮就自动采用猜测。' +
      '尽量少问，能猜的先提出建议，一次只问最关键的一两件。必须项未齐不声称已可建项目。若用户换聊一个无关的新想法，返回 new:true，不能覆盖原卡。纠正上次猜测时说明 correction。' +
      '用 extra 返回手写必须项的逐字依据，格式 {清单原文:本轮引文}。',
    '目标楼只可选已有项目 id，新项目用 null。研究课题用 research:true。给现有楼另加一层时用 addFloor（模板），' +
      '仅确有需要时建议专家。项目之间只提供整理过的成果。红线和付费批准不会委托给总管。',
    '工作笔记 ' + JSON.stringify({ guide, shared, 本灵感箱曾猜错的地方: corrections }),
    '本次可见的项目 ' + JSON.stringify(projects.map((p) => ({ id: p.id, name: p.name, goal: p.brief.goal,
      archived: p.archived, ideas: p.ideas, recent: p.recent }))),
    '同一灵感箱里的其他想法 ' + JSON.stringify(otherCards.slice(0, 30).map(summary)),
    '首页最近的聊天（仅作上下文，AI 的话不是用户已确认的要求） ' + JSON.stringify(history),
    '正在聊的卡片 ' +
      JSON.stringify(
        card
          ? {
              id: card.id,
              title: card.title,
              understanding: card.understanding,
              research: card.research,
              target: card.target,
              addFloor: card.addFloor,
              facts: card.facts,
              guesses: card.guesses,
              sources: card.sources || [],
              ...(card.topic?.directions ? { directions: card.topic.directions } : {}),
              extra: card.extra,
              missing: missing(card, guide.checks),
              last: card.last,
              asked: card.asked,
              recent: card.originals.slice(-10),
              redirect: card.redirect,
              establish: card.establish,
            }
          : null,
      ),
    '本轮用户原话 ' + JSON.stringify(text),
    correction || '',
    '只输出 <<<IDEA_JSON 和 IDEA_JSON>>> 之间的 JSON：{kind:"idea"、"route" 或 "chat",reply,title,understanding,facts,guesses,accept,sources,extra,correction,new,' +
      'ask,match,related,target,reason,uncertain,research,addFloor,experts,repo}。facts 和 guesses 的字段为 who,problem,success,first,skip。',
  ]
    .filter(Boolean)
    .join('\n');
}
function parse(output, first) {
  const m = /<<<IDEA_JSON\s*([\s\S]*?)\s*IDEA_JSON>>>/.exec(String(output || ''));
  let v;
  try {
    v = JSON.parse(m?.[1]);
  } catch {
    return null;
  }
  if (!['chat', 'idea', 'route'].includes(v?.kind) || typeof v.reply !== 'string' || !v.reply.trim() || v.reply.length > 1400)
    return null;
  v.reply = keepQuestions(v.reply, first ? 1 : 2);
  return v.reply.trim() ? v : null;
}
function fact(key, v) {
  if (key === 'success') {
    const a = (Array.isArray(v) ? v : [v]).map((t) => short(t, 400)).filter(Boolean);
    return a.length && a.length <= 3 ? a : null;
  }
  return short(v) || null;
}
function shownInPrev(val, prevReply, existingValues = []) {
  const prevNorm = normFact(prevReply);
  if (!prevNorm) return false;
  const existingNorms = [existingValues].flat().filter(Boolean).map(normFact);
  return [val].flat().every((s) => {
    const sn = normFact(s);
    if (!sn) return false;
    if (existingNorms.some((en) => en === sn || en.includes(sn) || sn.includes(en))) return true;
    const nums = s.match(/\d+(?:\.\d+)?/g) || [];
    if (!nums.every((n) => prevReply.includes(n))) return false;
    if (prevNorm.includes(sn)) return true;
    const toks = [...tokenize(s)].filter((t) => t.length >= 2);
    if (!toks.length) return false;
    const hits = toks.filter((t) => prevNorm.includes(t.toLowerCase())).length;
    return hits >= Math.max(2, Math.ceil(toks.length * 0.5));
  });
}
function mergeSuccess(existing, incoming) {
  const out = [];
  for (const s of [...(Array.isArray(existing) ? existing : []), ...(Array.isArray(incoming) ? incoming : [])]) {
    const clean = short(s, 400);
    if (!clean) continue;
    const n = normFact(clean);
    if (out.some((x) => normFact(x) === n)) continue;
    if (out.length < 3) out.push(clean);
  }
  return out.length ? out : null;
}
// AI owns meaning and field assignment. This reducer checks structure/provenance and never infers an answer
// from a missing field, message length, keywords or turn count. Model failure must never call it with {}.
function apply(card, text, model, guide, projects, scope, available, history = []) {
  if (!model || !['idea', 'chat', 'route'].includes(model.kind) || !short(model.reply, 1400))
    throw new Error('这次还没能理解完整，请重试；灵感卡没有改动');
  const prior = { ...card.guesses };
  const prevLast = card.last || '';
  const factsBefore = { ...card.facts };
  if (text) card.originals.push(text);
  card.uncertain = model.uncertain === true;
  if (model.reason) card.relationReason = model.reason.trim();
  if (card.uncertain) {
    card.last = keepQuestions(model.reply, 1);
    return;
  }
  card.sources ||= [];
  if (model.title) card.title = noteName(short(model.title, 32));
  card.understanding = short(model.understanding, 280) || card.understanding || compactGoal(text);
  const correction = short(model.correction);
  if (correction && card.originals.length > 1) card.corrections.push(correction);
  const quotedInCard = (q) => card.originals.some((line) => quoted(line, q)) || history.some(m => m.role === 'me' && quoted(m.text, q));
  if (model.related) card.related = [...new Set([...card.related, ...model.related.filter(id => id !== card.id)])];
  if (scope && model.kind === 'route') {
    const target = projects.find(p => p.id === model.target);
    card.redirect = { project: target.id, name: target.name, reason: model.reason, choice: null };
  }
  if (Array.isArray(model.sources)) {
    for (const item of model.sources) {
      const q = typeof item === 'string' ? item : item?.quote;
      const v = short(typeof item === 'string' ? item : item?.value || q, 200);
      if (v && quotedInCard(q) && (v.match(/\d+(?:\.\d+)?/g) || []).every((n) => q.includes(n)))
        addSources(card, [v]);
    }
  }
  for (const key of Object.keys(fields)) {
    if (model.facts?.[key] === null && correction) {
      delete card.facts[key];
      delete card.guesses[key];
      continue;
    }
    const item = model.facts?.[key], val = fact(key, item?.value);
    if (val && quotedInCard(item?.quote) &&
        [val].flat().every((s) => (s.match(/\d+(?:\.\d+)?/g) || []).every((n) => item.quote.includes(n)))) {
      // Hard requirements retain the user's words if a proposed rewrite changes their meaning.
      card.facts[key] = { value: closeToQuote(val, item.quote) ? val : fact(key, item.quote), source: '用户说的', quote: item.quote };
    } else if (val && quoted(text, item?.quote) && prevLast && shownInPrev(val, prevLast, card.facts[key]?.value)) {
      if (key === 'success' && card.facts.success?.value) {
        const merged = mergeSuccess(card.facts.success.value, val);
        if (merged) card.facts.success = { value: merged, source: '用户确认', quote: item.quote };
      } else {
        card.facts[key] = { value: val, source: '用户确认', quote: item.quote };
      }
    }
    const g = fact(key, model.guesses?.[key]);
    if (g) card.guesses[key] = g;
  }
  const accept = model.accept;
  if (['confirm', 'delegate'].includes(accept?.mode) && quoted(text, accept.quote) && Array.isArray(accept.fields)) {
    for (const key of accept.fields) {
      if (!Object.hasOwn(fields, key) || (correction && model.facts?.[key] === null)) continue;
      if (accept.mode === 'delegate') {
        if (card.facts[key]) continue;
        const value = card.guesses[key];
        if (value) card.facts[key] = { value, source: '总管定的，可改', quote: accept.quote };
        continue;
      }
      // confirm: allow confirming a prior guess even when the field already has earlier items (e.g. appending a 2nd success criterion),
      // or a suggestion explicitly shown to the user in the previous turn's reply (`prevLast`).
      let candidate = prior[key] || null;
      if (!candidate) {
        const proposed = fact(key, model.facts?.[key]?.value) || card.guesses[key] || null;
        if (proposed && shownInPrev(proposed, prevLast, card.facts[key]?.value)) candidate = proposed;
      }
      if (!candidate) continue;
      const existing = card.facts[key];
      // Never let an agreement overwrite what the user said in this same turn, and only replace or extend an
      // existing answer with a suggestion that was actually shown in the previous reply (not a stale guess).
      if (existing && existing !== factsBefore[key]) continue;
      if (existing && !shownInPrev(candidate, prevLast, key === 'success' ? existing.value : [])) continue;
      if (key === 'success' && card.facts.success?.value) {
        const merged = mergeSuccess(card.facts.success.value, candidate);
        if (merged) card.facts.success = { value: merged, source: '用户确认', quote: accept.quote };
      } else {
        card.facts[key] = { value: candidate, source: '用户确认', quote: accept.quote };
      }
    }
  }
  for (const rule of guide.checks.filter((r) => r.level === 'must' && !r.rule)) {
    const evidence = model.extra?.[rule.text];
    if (typeof evidence === 'string' && evidence.trim() && text.includes(evidence))
      card.extra[rule.text] = short(evidence);
  }
  if (typeof model.research === 'boolean') card.research = model.research;
  if (scope) card.target = scope;
  else if (model.target === null || projects.some((p) => p.id === model.target)) card.target = model.target;
  else card.target ||= null;
  if (TEMPLATES.includes(model.addFloor) && card.target) card.addFloor = model.addFloor;
  if (typeof model.repo === 'string' && /^[a-z0-9][a-z0-9-]{1,39}$/.test(model.repo)) card.repo = model.repo;
  const site = projects.find((p) => p.id === card.target);
  if (site && !card.addFloor) {
    const floor =
      site.floors?.find((f) => f.id === card.floor) ||
      site.floors?.find(
        (f) => f.template === (card.research ? 'research' : 'build') && f.state !== 'done' && f.ready && !f.queued,
      );
    if (floor) {
      card.floor = floor.id;
      card.floorName = floor.name;
      card.floorType = floor.template;
    } else if (card.research && !card.establish) card.addFloor = 'research';
  }
  const types = card.addFloor
    ? [card.addFloor]
    : card.target && !card.establish
      ? [card.floorType || 'build']
      : card.research
        ? ['survey', 'research', 'writing']
        : ['build'];
  const words = card.originals.join(' ').toLowerCase();
  card.experts = (scope ? available : [])
    .filter(
      (p) =>
        p.templates.some((t) => types.includes(t)) &&
        (!p.triggers.length ||
          p.triggers.some((t) => words.includes(t.toLowerCase())) ||
          (Array.isArray(model.experts) && model.experts.includes(p.id))),
    )
    .map((p) => ({ id: p.id, name: p.name }));
  card.missing = missing(card, guide.checks);
  card.asked = Object.hasOwn(fields, model.ask) && !card.facts[model.ask] ? model.ask : null;
  let reply = short(model.reply, 1400);
  // Still missing something: the AI's answer is kept, but not a sentence saying it can be built or started now (it cannot yet).
  if (card.missing.length && /建成项目|建楼|开工/.test(reply)) {
    reply = reply.split(/(?<=[。！!？?\n])/).filter((s) => !/建成项目|建楼|开工/.test(s)).join('').trim()
      || '记下了。还差「' + card.missing.slice(0, 2).join('」「') + '」，说清楚就能往下走。';
  }
  card.last = reply;
}

function background(card) {
  const lines = ['已定背景（小区与项目总管交接）'];
  for (const [k, label] of Object.entries(fields)) {
    const f = card.facts[k];
    if (!f) continue;
    const origin = f.source === '总管定的，可改' ? '（总管定的，可改）' : '';
    if (k === 'success') lines.push(label + origin + '：', ...f.value.map((s) => '- ' + s));
    else lines.push(label + '：' + f.value + origin);
  }
  if (card.sources?.length) lines.push('资料与线索：', ...card.sources.map((s) => '- ' + s));
  if (card.topic?.directions) lines.push('已选研究方向：', ...card.topic.directions.map(d => '- ' + d.direction + '：' + d.goal));
  for (const [rule, quote] of Object.entries(card.extra)) lines.push(rule + '：' + quote);
  if (card.scope) lines.push('楼层：' + floorNames(card).join('、'), '专家：' + card.experts.map((p) => p.name).join('、'));
  return lines.join('\n');
}
function floorNames(c) {
  const names = { build: '开发层', research: '研究层', survey: '调研层', writing: '写作层', ops: '运营层' };
  return c.addFloor
    ? [names[c.addFloor]]
    : c.target && !c.establish
      ? [c.floorName || '开发层']
      : c.research
        ? ['调研层', '研究层', '写作层']
        : ['开发层'];
}
module.exports = {
  keepQuestions,
  intent,
  tentative,
  casual,
  delegated,
  summary,
  conversation,
  validate,
  prompt,
  parse,
  apply,
  missing,
  background,
  floorNames,
  compactGoal,
};

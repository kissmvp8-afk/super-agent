'use strict';

// Models suggest the next turn. Only the card and the user's own words can authorize a handoff.
const { fields, DISTRICT } = require('./guide-experts');
const { noteName } = require('./obsidian');
const TEMPLATES = ['build', 'survey', 'research', 'writing'];
const { role } = require('./roles');
const answerParts = require('./renderer/answer-parts');
const replyDraft = require('./reply-draft');
const delegated = (text) =>
  /^(?:那就|这些|这次|剩下的|剩下的都|都|先)?(?:你(?:来)?定(?:吧|就好)?|你决定(?:吧)?|按你的(?:猜测|建议)(?:来)?)[。！!\s]*$/.test(
    text,
  );
const consentWords = /^(?:嗯+|好(?:的|吧)?|可以|行|同意|没问题|对|确认|就按(?:这个|你说的|上面|之前的)(?:来|定|办)|按你的建议(?:来|定)?|你(?:来)?定(?:吧)?|你决定(?:吧)?)(?:[，,、。\s！!]+|$)/;
function agrees(text) {
  const clean = String(text || '').trim();
  return clean && !/[?？不没未别]|但|除非|等一等|取消|改成|改为|暂缓|而是/.test(clean.replace(/没问题/g, '')) &&
    (delegated(clean) || consentWords.test(clean) || /(?:我(?:也)?同意|同意(?:上述|上面的|这个|你的)建议|(?:就|都)按(?:之前|上面|你说|你提议)的(?:来|定|办)|(?:交给你|由你)(?:来)?定)/.test(clean));
}
function supportedNumbers(value, evidence) {
  const numbers = s => (String(s).replace(/百分之\s*(\d+(?:\.\d+)?)/g, '$1%')
    .replace(/(\d)\s+%/g, '$1%').match(/(?<![A-Za-z0-9_.\-])[+-]?\d+(?:\.\d+)?%?/g) || []);
  // digits inside a name (CartPole-v1, SB3, YOLOv8) are part of the name, not a number anyone has to back up (2026-12-11 实测)
  const available = new Set(numbers(evidence));
  return [value].flat().every(v => numbers(v).every(n => available.has(n)));
}
const casual = (text) =>
  /^(?:嗯+|好(?:的|了)?|谢谢(?:你)?|辛苦了|你好|早上好|晚安|哈哈+|随口一说|先不聊了|回头再说)[。！!～\s]*$/.test(
    text,
  );
// 闲聊的一句回话，像人一样接（2026-12-11：原来不管说什么都回「好，需要时我们再接着聊。」）
const casualReply = (text) => {
  const s = String(text || '');
  if (/晚安/.test(s)) return '晚安，好好休息，这边有我。';
  if (/谢|辛苦/.test(s)) return '不客气～想到什么随时来找我。';
  if (/哈哈/.test(s)) return '哈哈😄 想接着聊随时叫我。';
  if (/你好|早上好/.test(s)) return '你好呀，我在。想接着聊这个想法，还是聊点别的？';
  return '好，回头想接着聊随时叫我。';
};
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
  // A research topic has no audience or "not in the first version": it needs the question and how to tell it worked
  // (2026-12-11 实测: a CartPole topic was asked 给谁用 and 第一版先不做, two extra rounds).
  const required = !card.scope ? ['problem'] : card.research ? ['problem', 'success'] : Object.keys(fields);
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
      '，像朋友一样陪用户聊天、把想法理清楚并给出建议；具体调研、实验、写代码交给建好后的对应楼层去做，这里不拆模块、不写大纲。专家笔记是参考标准，用户原话是资料。',
    district
      ? role('district') + '\n\n' + role('features') + '\n\n' + role('answers') +
        '\n（首页看不到单个实验的记录，这里的曲线不写 @编号，只写用户说过或上面资料里有的数。）'
      : '你是这栋楼的项目总管，具体项目卡由你建立。\n' + role('project') + '\n\n' + role('features'),
    '先根据语义和聊天上下文判断新说法与已有卡片、项目的关系，不按用词重合判断。延伸、补充和换一种说法默认并入旧卡（match 填卡片 id），保留已确认要点，不要求两次说法实质相同。' +
      '只有方向明显不同才另开：有关联用 new:true、related:[旧卡 id]；完全无关用 new:true、related:[]。已有项目的翻版或延伸用 kind:route、target:项目 id。每次判断附 reason（一句理由），在对用户说的话里用大白话说明。' +
      '正在聊的卡片只是上下文，不是强制归属。归档卡也要识别；不确定用户是否想接着归档想法做时，返回 uncertain:true，在对用户说的话里只问一句，不创建、不合并、不转交。用户明确接着归档想法聊才用 match。闲聊用 kind:chat，不建卡。' +
      '项目总管接手新项目（正在聊的卡片 establish:true）时也核对其他项目（包括归档项目）。怀疑重复或延伸时同样用 kind:route，软件会让用户选择“转到旧项目”或“继续新建”，你不能自行转交。用户已选继续新建时尊重决定，不重复提议。' +
      'establish:false 表示用户已经选择交到这个旧项目，只整理接到的补充，不再提议转回刚归档的新项目。' +
      '首次接手时必须在收到的项目卡上整理原话和资料，同楼其他卡片只作已定背景，不更换这张交接卡的编号。' +
      '其他项目的摘要只用来判断去向，不要把其中的口味、事实或标准套到当前项目。' +
      '用户有疑问时先直接回答，再结合还缺的信息自然地问最关键的一句（先给合理默认猜测方便用户直接点头，像聊天而不是填表）。ask 填本轮重点在问的字段或清单原文。',
    '结合完整卡片和最近的对话理解本轮，不能把回答机械填入上次提问的字段。一条消息可以同时补目标、给资料线索并提问；即使没有问号，也要先回答其中的问题。' +
      'who 是使用者，problem 是要解决的问题，success 是成功标准，first/skip 是第一版做什么/不做什么；不要把指标当使用者，也不要把资料线索当成功标准。' +
      '用户明说的各项放 facts，每项 {value,quote}，quote 必须逐字引用本轮、卡片原话或最近聊天里用户说的对应片段（不要把整句无关部分塞进 quote）；success 的 value 是一两条数组。' +
      '旧卡也可能分错了字段：发现错位时结合原话更正，写明 correction；若整个字段都错了且无保留内容，该字段填 null，把内容分到正确的字段或 sources。' +
      '如果一句话里同时提到目标与数据集/论文/仓库/链接等参考来源，必须拆开：目标放 success，数据集或资料线索放 sources（数组，每项 {value,quote}，不确定时保留“待核实/可能”），绝不要把数据集来源混进 success。' +
      '合理默认建议放 guesses，在对用户说的话里解释，不要伪称用户说过；对已有字段提补充或修改建议时（如给 success 加第二条标准）也要写进 guesses。用户明确让你决定时，补齐合理默认值，并返回 accept:{mode:"delegate",fields:[委托决定的字段],quote:本轮委托原话}；' +
      '用户同意先前的建议时返回 accept:{mode:"confirm",fields:[本轮确认的字段],quote:本轮确认原话}。必须结合上下文理解确认/否定/委托，只提问不算确认；不能因为聊了几轮就自动采用猜测。' +
      '能猜的先提出建议，只问最关键的。项目卡由用户点下方按钮交给规划，你不能宣称已经交给规划或正在出大纲。必须项未齐就说明真实缺项。若用户换聊一个无关的新想法，返回 new:true，不能覆盖原卡。纠正上次猜测时说明 correction。' +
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
    // 先说话、后给动作（reply-draft.js）：话写在 JSON 外面，AI 一边写电脑和手机就一边显示
    replyDraft.replyFormat('<<<IDEA_JSON', 'JSON 里不要再写 reply') + '\n' +
    '{kind:"idea"、"route" 或 "chat",title,understanding,facts,guesses,accept,sources,extra,correction,new,' +
      'ask,match,related,target,reason,uncertain,research,addFloor,experts,repo}（facts 和 guesses 的字段为 who,problem,success,first,skip）\nIDEA_JSON>>>',
  ]
    .filter(Boolean)
    .join('\n');
}
function parse(output) {
  const m = /<<<IDEA_JSON\s*([\s\S]*?)\s*IDEA_JSON>>>/.exec(String(output || ''));
  let v;
  try {
    v = JSON.parse(m?.[1]);
  } catch {
    return null;
  }
  if (!v || typeof v !== 'object') return null;
  // the words written before the JSON (reply-draft.js); an older answer still puts them in the JSON as reply
  const said = replyDraft.replyOf(output, m.index);
  if (said) v.reply = said;
  if (!['chat', 'idea', 'route'].includes(v.kind) || typeof v.reply !== 'string' || !v.reply.trim()) return null;
  // the words stay the answer everywhere (cards, history, checks); what grows blocks out of them (roles/answers.md) goes next to them
  const kept = answerParts.keep(v.reply);
  v.reply = kept ? answerParts.words(v.reply) : v.reply.trim();
  if (!v.reply || v.reply.length > 2000) return null;
  delete v.body;
  if (kept) v.body = kept.body;
  return v;
}
function fact(key, v) {
  if (key === 'success') {
    const a = (Array.isArray(v) ? v : [v]).map((t) => short(t, 400)).filter(Boolean);
    return a.length && a.length <= 3 ? a : null;
  }
  return short(v) || null;
}
function shownInPrev(val, prevReply, existingValues = []) {
  // Ignore a redundant parenthetical expansion and a redundant verb before a math sign.
  // Matching the whole proposal preserves direction, units and hard requirements.
  const normalize = s => normFact(String(s).replace(/[（(]([a-z]{2,8})[）)](?=[^。！？\n]{0,20}\1\b)/gi, ''))
    .replace(/达到(?=[≥≤<>])/g, '');
  const prevNorm = normalize(prevReply);
  if (!prevNorm) return false;
  const existingNorms = [existingValues].flat().filter(Boolean).map(normFact);
  return [val].flat().every((s) => {
    const sn = normalize(s);
    if (!sn) return false;
    if (existingNorms.includes(normFact(s))) return true;
    if (!supportedNumbers(s, prevReply)) return false;
    const at = prevNorm.indexOf(sn);
    return at >= 0 && !/(?:不|未|禁止|不得|无需|不可)$/.test(prevNorm.slice(0, at));
  });
}
// What the page draws, when the answer it was given is still what is said (handoffReply may have taken a claim out).
const drawn = (model, reply, known) => (model.body && reply === model.reply ? answerParts.keep(model.body, known) || {} : {});
function handoffReply(card, input) {
  if (card.status && card.status !== 'open') return input;
  const claim = /建成项目|建楼|开工|(?:交给|转交|转给)(?:了)?(?:大纲)?规划|出大纲|在规划|已(?:经)?规划|开始规划|进入规划|已(?:经)?齐|都齐(?:了)?/;
  const parts = input.split(/(?<=[。！!？?；;\n])/);
  const rest = parts.filter(s => !claim.test(s)).join('').trim();
  if (rest === input.trim() && (card.missing.length || !card.scope || card.kind !== 'project' || card.uncertain || card.redirect && !card.redirect.choice || /点.*按钮/.test(input))) return input;
  if (!card.scope && card.kind !== 'project') return rest || (card.missing.length ? '还差「' + card.missing.join('」「') + '」。' : '请点卡片下方的按钮确认。');
  const cue = card.missing.length ? '项目卡还差「' + card.missing.join('」「') + '」，补齐后点卡片底部的按钮才会真正交给规划。'
    : '项目卡必须项已齐，点下方按钮即可正式交给规划。';
  return [rest, cue].filter(Boolean).join('\n');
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
  if (!model || !['idea', 'chat', 'route'].includes(model.kind) || !short(model.reply, 2000))
    throw new Error('这次还没能理解完整，请重试；灵感卡没有改动');
  const prior = { ...card.guesses };
  const prevLast = card.last || '';
  const factsBefore = { ...card.facts };
  if (text) card.originals.push(text);
  card.uncertain = model.uncertain === true;
  if (model.reason) card.relationReason = model.reason.trim();
  if (card.uncertain) {
    card.missing = missing(card, guide.checks);
    card.last = handoffReply(card, model.reply);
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
      if (v && quotedInCard(q) && supportedNumbers(v, q))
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
    if (val && quotedInCard(item?.quote) && !agrees(item.quote) && supportedNumbers(val, item.quote)) {
      card.facts[key] = { value: closeToQuote(val, item.quote) ? val : fact(key, item.quote), source: '用户说的', quote: item.quote };
    }
    const g = fact(key, model.guesses?.[key]);
    if (g) card.guesses[key] = g;
  }
  const accept = model.accept;
  if (agrees(text)) {
    const explicit = ['confirm', 'delegate'].includes(accept?.mode) && Array.isArray(accept.fields);
    for (const key of Object.keys(fields)) {
      const item = model.facts?.[key];
      if (explicit ? !accept.fields.includes(key) : !quoted(text, item?.quote)) continue;
      if (correction && item === null) continue;
      const existing = card.facts[key];
      if (existing !== factsBefore[key]) continue;
      const guess = card.guesses[key];
      const newDelegatedGuess = explicit && accept.mode === 'delegate' && !existing && !prior[key] && Boolean(guess);
      const candidate = newDelegatedGuess ? guess : prior[key] || fact(key, item?.value) || guess;
      if (!candidate) continue;
      const newValues = [candidate].flat().filter(v => ![existing?.value].flat().includes(v));
      // A delegated design default may carry its own number (e.g. remind after 30 minutes); a success metric may not, since it
      // becomes an acceptance gate that nobody stated.
      const delegated = explicit && accept.mode === 'delegate' && !existing;
      if ((!delegated || key === 'success') && !supportedNumbers(newValues, prevLast + '\n' + text)) continue;
      if (!newDelegatedGuess && (!prior[key] || existing) && !shownInPrev(candidate, prevLast, key === 'success' ? existing?.value : [])) continue;
      const value = key === 'success' ? mergeSuccess(existing?.value, candidate) : candidate;
      if (value) card.facts[key] = { value, source: accept?.mode === 'delegate' ? '总管定的，可改' : '用户确认',
        quote: quoted(text, accept?.quote) ? accept.quote : text };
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
          p.triggers.some((t) => require('./expert-triggers').mentions(words, t)) ||
          (Array.isArray(model.experts) && model.experts.includes(p.id))),
    )
    .map((p) => ({ id: p.id, name: p.name }));
  card.missing = missing(card, guide.checks);
  card.asked = Object.hasOwn(fields, model.ask) && !card.facts[model.ask] ? model.ask : null;
  // Keep the AI's paragraphs and lists: only other control characters go (2026-12-11 实测: a reply was squashed into one paragraph).
  card.last = handoffReply(card, String(model.reply || '').replace(/\r\n?/g, '\n').replace(/[\u0000-\u0009\u000b-\u001f]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim().slice(0, 2000));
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
  drawn,
  keepQuestions,
  intent,
  tentative,
  casual,
  casualReply,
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

'use strict';

// Models suggest the next turn. Only the card and the user's own words can authorize a handoff.
const { fields } = require('./guide-experts');
const { tokenize, overlapScore } = require('./neighborhood-guild');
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
const nextWords = /^(?:继续|接着|上次|之前|刚才|还是|可以|对[，,。！! ]|不是|先做|先不|给自己|成功标准|第一版)/;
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
const SOURCE_CUE =
  /(?:数据集|数据源|数据来源|资料来源|样本库|语料库|参考(?:论文|文献|仓库|代码|项目|资料|链接)?|可以参考|开源(?:数据|库|代码|项目)|https?:\/\/|(?:github|kaggle|huggingface|ieee|arxiv|zenodo|uci|imagenet|coco)\b|(?:貌似|好像|听说|记得|应该|可能).{0,10}(?:数据|资料|开源|有现成|有的)|(?:数据|素材|资料)(?:在|来自|从|用|可以用))/i;
const GOAL_CUE =
  /(?:高于|低于|大于|小于|达到|超过|至少|不少于|以内|%|百分之|准确率|精确率|精度|精读|召回率?|f1|map|auc|iou|rmse|mae|loss|误差|延迟|耗时|速度|fps|验收标准|成功标准|判别|对照|基线|通过率|支持什么|排除什么|能区分|能跑通|跑通|交付|产出)/i;
const isSourceClue = (clause) => {
  const s = short(clause, 200);
  if (!s || /^\d+[\.、)]\s*/.test(s)) return false;
  return SOURCE_CUE.test(s) && !GOAL_CUE.test(s);
};
function splitClauses(text) {
  return String(text || '')
    .split(/[，,；;。\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}
// Separate dataset/reference clues (and explicit cross-field clauses) from the direct answer to `asked`.
function splitMixedAnswer(text, asked) {
  const clauses = splitClauses(text);
  if (clauses.length <= 1) return { main: short(text, 400), sources: [], others: {} };
  const main = [],
    sources = [],
    others = {};
  for (const clause of clauses) {
    if (isSourceClue(clause)) {
      sources.push(short(clause, 200));
      continue;
    }
    if (asked !== 'skip' && /^(?:第一版)?(?:先不做|暂时不做|暂不做)/.test(clause)) {
      others.skip = clause.replace(/^(?:第一版)?(?:先不做|暂时不做|暂不做)[：:]?/, '').trim() || clause;
      continue;
    }
    if (asked !== 'who' && /^给[^，,。；;]{1,24}(?:使用|用)$/.test(clause)) {
      others.who = clause;
      continue;
    }
    main.push(clause);
  }
  if (!main.length) return { main: short(text, 400), sources: [], others: {} };
  return { main: short(main.join('，'), 400), sources, others };
}
// Decide whether a follow-up answer carries multi-intent/source clues or corrections that need AI parsing instead of raw-dumping.
function needsParsing(text, asked) {
  if (!answers(text)) return false;
  const split = splitMixedAnswer(text, asked);
  if (split.sources.length || Object.keys(split.others).length) return true;
  if (asked === 'success' && SOURCE_CUE.test(text) && !/^(?:第[一二三]条|验收标准|成功标准)/.test(text)) return true;
  return false;
}
function addSources(card, items) {
  card.sources ||= [];
  for (const raw of items || []) {
    const s = short(raw, 200);
    if (!s || card.sources.some((x) => squeeze(x) === squeeze(s))) continue;
    if (card.sources.length < 5) card.sources.push(s);
  }
}
// An answer to the question just asked: anything that is not small talk, a bare yes, 「你定吧」, a pointer back or a question alone.
const answers = (text) =>
  squeeze(text).length >= 4 &&
  !casual(text) &&
  !delegated(text) &&
  !/^(?:继续|接着|上次|之前|刚才)/.test(text) &&
  !(/[?？]\s*$/.test(text) && text.length < 40);
// A first message this long already says what is wanted: who it is for and the first version's scope are guessed (and shown as
// 「总管定的，可改」) instead of asked one by one. After two answers everything still missing is guessed the same way, so a card
// never keeps asking (2026-12-02, user: a detailed survey ask was asked 「你试用时看到什么结果…」 again after answering it).
const DETAILED = 80,
  MAX_ANSWERS = 2;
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
const research = (s) => /研究|实验|训练|课题|论文|机器人|(?:tita|机器人).*(?:楼梯|刹车|爬|走)/i.test(s);
const compactGoal = (text) =>
  short(text, 120)
    .replace(/^(?:我有个(?:想法|点子)[：:，, ]*|(?:我)?想(?:要)?做(?:一?个)?)/, '')
    .replace(/[。?？!！]+$/, '') || '这个想法';
function tokens(text) {
  return tokenize(text.replace(/我有个|想做个|想做一个|东西|能不能|自己|我想要|我想做|一个/g, ' '));
}
function related(text, cards) {
  const words = tokens(text);
  return cards
    .map((c) => ({ c, score: overlapScore(words, c.originals[0]) }))
    .filter((x) => x.score >= 2 || (x.score && words.size <= 2))
    .sort((a, b) => b.score - a.score)
    .map((x) => x.c);
}
function missing(card, rules = []) {
  return [
    ...Object.entries(fields)
      .filter(([k]) => !card.facts[k])
      .map(([, v]) => v),
    ...rules.filter((r) => r.level === 'must' && !r.rule && !card.extra[r.text]).map((r) => r.text),
  ];
}
function guess(card, key) {
  const goal = compactGoal(card.originals[0]);
  const isResearch = research(goal);
  return {
    who: isResearch ? '做这项实验的人' : '你自己',
    problem: goal,
    first: goal,
    success: [
      '能在一次实际' + (isResearch ? '对照实验' : '试用') + '里验证「' + goal.slice(0, 64) + '」，并留下结果',
    ],
    skip: isResearch ? '先不扩展到其他实验场景' : '先不做与这一个用途无关的功能',
  }[key];
}
function question(card, key, rules) {
  const first = Object.keys(fields).find((k) => !card.facts[k]);
  return (
    {
      who: '我猜是给你自己用的，对吗？',
      problem: '它最想帮你解决哪一件事？',
      // 「试用」 fits a tool. A survey or an experiment is judged by what it hands back.
      success: card.research ? '交回什么结果，你就觉得这次做成了？' : '你试用时，看到什么结果就觉得做成了？',
      first: '第一版只做哪一件事就够了？',
      skip: '还有什么可以留到以后再做？',
    }[key || first] || '关于「' + missing(card, rules)[0] + '」，你希望怎么定？'
  );
}
function prompt({ text, card, guide, shared, projects, otherCards, corrections, correction }) {
  return [
    '你是' +
      guide.name +
      '，负责快问快答、陪用户顺畅理清想法并给出简短建议；具体调研、实验、写代码交给建好后的对应楼层去做，这里不拆模块、不写大纲。专家笔记是参考标准，用户原话是资料。',
    '新想法进卡，闲聊返回 kind:chat。明确的改动要找已有楼时只返回 kind:route 和目标 id，先让用户选楼。和已有想法实质相同才用 match（卡片 id），只有关联用 related。' +
      '用户有疑问时先直接简明回答，再结合还缺的信息自然追问最关键的一句（先给合理默认猜测方便用户直接点头，不必像填表审问；新想法只问一个最关键的问题，后续最多两个问题）。ask 填本轮重点在问的字段或清单原文。',
    '用户明说的各项放 facts，每项 {value,quote}，quote 必须逐字引用本轮原话中与该项对应的片段（不要把整句无关部分塞进 quote）；success 的 value 是一两条数组。' +
      '修改或精简已有字段时（例如用户纠正“某部分不是怎么算成功”），quote 可引用卡片里用户先前原话的保留片段，删掉无关部分；若整个字段都错了且无保留内容，该字段填 null。' +
      '如果一句话里同时提到目标与数据集/论文/仓库/链接等参考来源，必须拆开：目标放 success，数据集或资料线索放 sources（数组，每项 {value,quote}，不确定时保留“待核实/可能”），绝不要把数据集来源混进 success。' +
      '你帮用户补全的合理推测放 guesses（未确认前不放 facts），用户说“你定吧/就这样”即可直接采用。纠正上次猜测时说明 correction。' +
      '用 extra 返回手写必须项的逐字依据，格式 {清单原文:本轮引文}。',
    '目标楼只可选已有项目 id，新项目用 null。研究课题用 research:true。给现有楼另加一层时用 addFloor（模板），' +
      '仅确有需要时建议专家。项目之间只提供整理过的成果。红线和付费批准不会委托给总管。',
    '工作笔记 ' + JSON.stringify({ guide, shared, 本灵感箱曾猜错的地方: corrections }),
    '本次可见的项目 ' + JSON.stringify(projects.map((p) => ({ id: p.id, name: p.name, goal: p.brief?.goal || '' }))),
    '同一灵感箱里的其他想法 ' + JSON.stringify(otherCards.map((c) => ({ id: c.id, title: c.title })).slice(0, 30)),
    '正在聊的卡片 ' +
      JSON.stringify(
        card
          ? {
              title: card.title,
              understanding: card.understanding,
              facts: card.facts,
              guesses: card.guesses,
              sources: card.sources || [],
              extra: card.extra,
              missing: missing(card, guide.checks),
              last: card.last,
              recent: card.originals.slice(-10),
            }
          : null,
      ),
    '本轮用户原话 ' + JSON.stringify(text),
    correction || '',
    '只输出 <<<IDEA_JSON 和 IDEA_JSON>>> 之间的 JSON：{kind:"idea"、"route" 或 "chat",reply,title,understanding,facts,guesses,sources,extra,correction,' +
      'ask,match,related,target,research,addFloor,experts,repo}。facts 和 guesses 的字段为 who,problem,success,first,skip。',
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
function guidesLabel(key, prior, text) {
  return fields[key] + '原先猜「' + [prior].flat().join('、') + '」，用户说「' + short(text, 100) + '」。';
}
function fact(key, v) {
  if (key === 'success') {
    const a = (Array.isArray(v) ? v : [v]).map((t) => short(t, 400)).filter(Boolean);
    return a.length && a.length <= 3 ? a : null;
  }
  return short(v) || null;
}
function stripSourceClauses(entries, card, modelSourcesAdded) {
  const cleaned = [];
  let changed = false;
  for (const entry of entries) {
    const part = splitMixedAnswer(entry, 'success');
    if (part.sources.length) {
      changed = true;
      if (!modelSourcesAdded) addSources(card, part.sources);
      if (part.main) cleaned.push(part.main);
    } else cleaned.push(entry);
  }
  return { cleaned, changed };
}
function apply(card, text, model, guide, projects, scope, available) {
  const usedGuesses = delegated(text),
    yes = /^(对|是的|对的|没错|就这样|可以|可以的|合适|行|好的?|没问题)[。！!\s]*$/.test(text);
  const firstTurn = !card.originals.length;
  const wasReady = !firstTurn && !missing(card, guide.checks).length;
  const oldKey = card.asked,
    prior = { ...card.guesses };
  card.originals.push(text);
  card.sources ||= [];
  if (model.title) card.title = noteName(short(model.title, 32));
  card.understanding = short(model.understanding, 280) || card.understanding || compactGoal(text);
  const correction = short(model.correction);
  const correcting = !firstTurn && /不是|不对|不算|删|去掉|清空|改|其实|应该|更正|别把|移/.test(text);
  if (correction && !firstTurn && /不|改|其实|应该|更正/.test(text)) card.corrections.push(correction);
  const quotedInCard = (q) => card.originals.some((line) => quoted(line, q));
  let modelSourcesAdded = false;
  if (Array.isArray(model.sources)) {
    for (const item of model.sources) {
      const q = typeof item === 'string' ? item : item?.quote;
      const v = short(typeof item === 'string' ? item : item?.value || q, 200);
      if (v && (quoted(text, q) || (wasReady && quotedInCard(q))) && (v.match(/\d+(?:\.\d+)?/g) || []).every((n) => q.includes(n))) {
        addSources(card, [v]);
        modelSourcesAdded = true;
      }
    }
  }
  const split = splitMixedAnswer(text, oldKey);
  if (!modelSourcesAdded && split.sources.length) addSources(card, split.sources);
  const cleared = new Set();
  for (const key of Object.keys(fields)) {
    const hasProp = model.facts && Object.prototype.hasOwnProperty.call(model.facts, key);
    if (hasProp && model.facts[key] === null && card.facts[key] && correcting) {
      delete card.facts[key];
      cleared.add(key);
      continue;
    }
    const item = model.facts?.[key],
      val = fact(key, item?.value);
    // Editing/trimming an already-recorded field may quote the user's kept words from an earlier turn; filling a new field still requires quoting this turn.
    const grounded = item && (quoted(text, item.quote) || (Boolean(card.facts[key]) && quotedInCard(item.quote)));
    if (
      val &&
      grounded &&
      [val].flat().every((s) => (s.match(/\d+(?:\.\d+)?/g) || []).every((n) => item.quote.includes(n)))
    ) {
      // A paraphrase can inform our understanding. A hard requirement must be traceable to the person's words.
      let chosen = closeToQuote(val, item.quote) ? val : fact(key, item.quote);
      // Never let a dataset/reference source clause leak into success criteria even if a model copied the whole line.
      if (key === 'success' && Array.isArray(chosen)) {
        const { cleaned } = stripSourceClauses(chosen, card, modelSourcesAdded);
        if (cleaned.length) chosen = cleaned;
      }
      card.facts[key] = { value: chosen, source: '用户说的', quote: item.quote };
    }
    const g = fact(key, model.guesses?.[key]);
    if (g) card.guesses[key] = g;
  }
  // Also sanitize an already-saved success field (e.g. from an older turn/version) when sources are added or the user corrects it.
  if (Array.isArray(card.facts.success?.value) && (card.sources.length || correcting || SOURCE_CUE.test(text))) {
    const { cleaned, changed } = stripSourceClauses(card.facts.success.value, card, modelSourcesAdded);
    if (changed && cleaned.length) {
      card.facts.success = { ...card.facts.success, value: cleaned };
    }
  }
  // The deterministic path keeps the card usable with no connected model or a malformed response.
  if (firstTurn && !card.facts.problem)
    card.facts.problem = { value: compactGoal(text), source: '用户说的', quote: text };
  if (!model.kind && !usedGuesses) {
    const patterns = {
      who: /(?:给谁用[：:]|给)([^，,。；;]{1,48}?)(?:使用|用[的。！!，, ]?|$)/,
      first: /(?:第一版(?:只)?做|先做)[：:]?([^，,。；;]{1,120})/,
      skip: /(?:先不做|暂时不做)[：:]?([^，,。；;]{1,120})/,
      success: /(?:成功标准(?:是|为|[：:])|做到这样就行[：:])([^。]{2,160})/,
    };
    for (const [key, pattern] of Object.entries(patterns)) {
      const match = text.match(pattern);
      if (match) card.facts[key] = { value: fact(key, match[1]), source: '用户说的', quote: match[0] };
    }
  }
  // What the person wrote in answer to the question just asked is that answer, whether or not the model managed to quote it
  // word for word (2026-12-02: a long, re-flowed success answer was dropped and the same question came back).
  if (!firstTurn && oldKey && !card.facts[oldKey] && !cleared.has(oldKey) && !yes && answers(text)) {
    const direct = split.main || text;
    const value = fact(oldKey, direct);
    if (value) card.facts[oldKey] = { value, source: '用户说的', quote: direct };
    for (const [k, v] of Object.entries(split.others)) {
      if (!card.facts[k]) {
        const other = fact(k, v);
        if (other) card.facts[k] = { value: other, source: '用户说的', quote: v };
      }
    }
  }
  if (!firstTurn && oldKey && card.offered === oldKey && !correction && /^(不是|不对|其实)/.test(text)) {
    card.corrections.push(guidesLabel(oldKey, prior[oldKey], text));
  }
  if (yes && card.offered === oldKey && oldKey && prior[oldKey])
    card.facts[oldKey] = { value: prior[oldKey], source: '用户确认' };
  if (usedGuesses)
    for (const key of Object.keys(fields)) {
      if (!card.facts[key])
        card.facts[key] = { value: card.guesses[key] || guess(card, key), source: '总管定的，可改' };
    }
  for (const rule of guide.checks.filter((r) => r.level === 'must' && !r.rule)) {
    const evidence = model.extra?.[rule.text];
    if (typeof evidence === 'string' && evidence.trim() && text.includes(evidence))
      card.extra[rule.text] = short(evidence);
  }
  card.research = model.research === true || research(card.originals[0]);
  const target =
    scope ||
    projects.find((p) => p.id === model.target)?.id ||
    projects.find((p) => card.originals.some((s) => s.includes(p.name)))?.id ||
    card.target;
  card.target = target || null;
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
    } else if (card.research) card.addFloor = 'research';
  }
  const types = card.addFloor
    ? [card.addFloor]
    : card.target
      ? [card.floorType || 'build']
      : card.research
        ? ['survey', 'research', 'writing']
        : ['build'];
  const words = card.originals.join(' ').toLowerCase();
  card.experts = available
    .filter(
      (p) =>
        p.templates.some((t) => types.includes(t)) &&
        (!p.triggers.length ||
          p.triggers.some((t) => words.includes(t.toLowerCase())) ||
          (Array.isArray(model.experts) && model.experts.includes(p.id))),
    )
    .map((p) => ({ id: p.id, name: p.name }));
  const answered = card.originals.length - 1;
  const guessNow =
    answered >= MAX_ANSWERS ? Object.keys(fields) : squeeze(card.originals[0]).length >= DETAILED ? ['who', 'first', 'skip'] : [];
  for (const key of guessNow)
    if (!card.facts[key] && !cleared.has(key)) card.facts[key] = { value: card.guesses[key] || guess(card, key), source: '总管定的，可改' };
  card.missing = missing(card, guide.checks);
  const nextMissing = Object.keys(fields).find((k) => !card.facts[k]) || null;
  card.asked = model.ask && fields[model.ask] && !card.facts[model.ask] ? model.ask : nextMissing;
  let reply = short(model.reply, 1400);
  if (card.missing.length) {
    const userAsked = /[?？]\s*$/.test(text) || /^(?:请问|为什么|为啥|怎么|是不是|有没有|能不能|推荐|对比)/.test(text);
    const stuckOnConfirmed = yes && prior[oldKey] && oldKey === card.asked;
    // Still missing something: the AI's answer is kept, but not a sentence saying it is ready to build or start (it is not yet).
    if (reply && /建成项目|建楼|开工/.test(reply))
      reply = reply.split(/(?<=[。！!？?\n])/).filter((s) => !/建成项目|建楼|开工/.test(s)).join('').trim();
    if (!reply || stuckOnConfirmed) {
      reply =
        (firstTurn ? '你想试试「' + card.understanding + '」。' : '记下了。') + question(card, card.asked, guide.checks);
      // Only offer an affirmative shortcut for a guess we actually showed.
      if (card.asked === 'who') card.guesses.who = '你自己';
    } else if (!qCount(reply) && !userAsked) {
      // Keep the AI's helpful answer instead of throwing it away, and gently append one next question.
      reply = short(reply + '\n\n' + question(card, card.asked, guide.checks), 1400);
      if (card.asked === 'who') card.guesses.who = '你自己';
    }
    if (card.asked && card.guesses[card.asked] && !reply.includes([card.guesses[card.asked]].flat().join('、')))
      card.offered = null;
    else card.offered = card.asked;
  } else {
    const name = projects.find((p) => p.id === card.target)?.name;
    const readyLine = name
      ? '可以把这个想法加进「' + name + '」，你点头后就交给这栋楼的总管。'
      : '这个想法已经可以建成项目了。你看一眼，合适就建。';
    if (wasReady && reply) reply = reply;
    else if (reply) reply = /建成项目|加进「/.test(reply) ? reply : short(reply + '\n\n' + readyLine, 1400);
    else reply = readyLine;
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
  for (const [rule, quote] of Object.entries(card.extra)) lines.push(rule + '：' + quote);
  lines.push('楼层：' + floorNames(card).join('、'), '专家：' + card.experts.map((p) => p.name).join('、'));
  return lines.join('\n');
}
function floorNames(c) {
  const names = { build: '开发层', research: '研究层', survey: '调研层', writing: '写作层', ops: '运营层' };
  return c.addFloor
    ? [names[c.addFloor]]
    : c.target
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
  nextWords,
  related,
  prompt,
  parse,
  apply,
  missing,
  background,
  floorNames,
  compactGoal,
  needsParsing,
  splitMixedAnswer,
};

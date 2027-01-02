'use strict';
// Guidance for research decisions, not additional approval gates. Search plans live in the existing document ledger.
const { scrubText } = require('./redaction');
const privatePattern = /(?:^|[\s"'`])(?:\/(?:Users|home|etc|var|tmp|private|opt|root)\/|[A-Za-z]:\\|\\\\)|\S+@\S+\.\S+/i;

const METHODS = [
  '科研方法提示（按课题取用，不是必须逐项完成的清单）：先明确当前要判断的问题、已有办法的不足和成功标准；用户已说明的不要重复问。',
  '探索阶段可以提出尚无证据的新假设，考虑竞争解释，优先设计能区分它们的小实验。正式验证沿用已经确认的指标、数据划分和协议；探索发现不能冒充验证结果。',
  '按问题选择资料：前沿进展可看预印本、项目与标准草案；工程问题可看官方文档、源码、数据发布页和事故复盘；结论需要回到原始研究或记录。媒体与社区适合发现线索，不按网站名直接判真伪。',
  '主动寻找可能改变判断的反例、复现失败和替代解释，区分真正独立的来源与同一材料的转载。引用多、发表新或来自名校都不等于结论正确。',
  '是否继续检索由关键问题的证据覆盖和新增信息决定，不凑篇数、来源种类或覆盖评分。单篇直接证据也可能足够；没有论文也可以用可核验的官方数据或源码。',
  '缺资料先自己换检索词、换来源、追原文或向调研层递单。检索没有结果不等于方向无价值；能在已批准范围内用小实验查清的，可明确列为待验证假设。',
  '用户只处理目标取舍、授权和费用等确实需要他决定的事。查资料、整理证据和调整检索由 AI 完成；不能编造数字、出处或把未知写成已证实。',
].join('\n');

// How deep one survey goes and how much it may read (2026-12-30, the user: 「篇数改由 AI 按任务定」). Asked once, of a cheap model, before
// anything is searched. The tiers' own numbers (deep-research.js) stand in when no usable answer comes: a survey never stops here.
const MOST_PAPERS = 100;   // against a runaway answer only
// A fact check is told apart here, by the AI that reads the goal, before anything is spent (2027-01-02, the user: 不用关键词正则猜意图).
const FACT_CHECK = 'factCheck：只有目标就是核对一个或几个点名对象的既有事实（某数据集的许可、版本、字段、官方划分，某篇论文的原文、DOI），打开官方原文就能定，才写 true；软件会跳过选题价值评估和撞车检查，直接核对原文。'
  + '只要还要找研究方向、综述文献、比较方法、判断创新或价值，或同时包含这些事，就写 false。拿不准写 false。它和难不难是两回事：简单的课题仍是 false。';
function scopePrompt(goal, tiers) {
  return ['为一次调研定深浅和阅读量。只判断需要查多深，不要开始调研，也不用联网。调研目标：' + goal,
    'quick：查具体参数、事实、出处，列清单，或快速扫一眼，读到就能回答。',
    'standard：默认档。日常科研课题探索、创新性初判、方法比较、确定下一步实验切入点，都选它；直接检索多个论文库和平台，不开网页 Deep Research。',
    'deep：只有用户明确要求深度综述、全面系统的文献调研或引文追踪，或者课题跨好几个学科、体量极大时才选；会开 Deep Research、追引文，又慢又费额度。只是要判断创新性或价值、会影响后面的实验，还不用选它。拿不准选 standard。',
    'papers 是整次调研最多读几篇（首批约 10 篇，之后按缺口补查）。参考：' + Object.values(tiers).map(t => t.id + ' ' + t.paperLimit).join('，') + '；按课题自己定，窄的少读，争议多、方向宽的多读。',
    'papersSaid：用户在目标里点名了要读几篇才写 true，这时 papers 就写他说的数，首批直接按这个数读；你自己估的写 false。',
    FACT_CHECK,
    '用户在目标里说了快慢、深浅或篇数的，一律照用户说的定，优先于上面的分档。',
    '只返回 <<<SURVEY_SCOPE_JSON 和 SURVEY_SCOPE_JSON>>> 之间的 JSON：{"depth":"quick|standard|deep","papers":16,"papersSaid":false,"factCheck":false,"reason":"一句话理由"}'].join('\n');
}
function parseScope(text, tiers) {
  const match = String(text || '').match(/<<<SURVEY_SCOPE_JSON\s*([\s\S]*?)\s*SURVEY_SCOPE_JSON>>>/);
  if (!match) throw Error('没有交回调研深浅');
  const raw = JSON.parse(match[1]);
  if (!Object.hasOwn(tiers, raw?.depth)) throw Error('调研深浅不对');
  const n = Math.trunc(Number(raw.papers));
  const reason = typeof raw.reason === 'string' ? String(scrubText(raw.reason)?.text || '').replace(/\s+/g, ' ').trim().slice(0, 160) : '';
  return { depth: raw.depth, papers: n >= 1 ? Math.min(n, MOST_PAPERS) : tiers[raw.depth].paperLimit, reason,
    ...(n >= 1 && raw.papersSaid === true ? { papersSaid: true } : {}), ...(raw.factCheck === true ? { factCheck: true } : {}) };
}

function planPrompt(goal, { indexes, platforms, web, remaining, critic = null, needsSources = false, history = [], snowball = false, papersSaid = false }) {
  return [METHODS, '你是研究负责人，为本次查证选择下一步。目标：' + goal,
    '可调用论文库：' + JSON.stringify(indexes), '可调用平台：' + platforms.join('、'),
    ...(web ? ['需要 AI 联网查的内容，按课题拆成 3～5 个互不重叠的角度写进 angles（例如最新进展、可复现的实现、失败与反例；问题很窄就少拆），每个角度给一两个检索词。软件把每个角度交给一位 AI，同时去查。'] : []),
    web ? '未列出的官方库、注册库、监管机构、标准、负面结果和地方语言资料，可以把 site:域名 与问题写进 webQueries，交给已有 AI 联网搜索。不要编造网址。' : '本次没有已连接的 AI 联网搜索，webQueries 留空，从可调用的来源中选。',
    '本次剩余查阅额度：' + remaining + '。limit 是这一批要读的篇数：' + (papersSaid ? '用户点名要读这么多，首批就按这个数' : '首批读 10 篇左右') + '，补查按缺口定，不必用满。空批次也消耗一次查阅机会，避免无结果地循环。',
    '按课题选来源，不必每个库都搜。since 是最早年份，可为寻找经典或历史证据往前取；kind 只是展示分类，不限制选哪些来源。',
    'snowball 是顺着读到的论文追引文，慢。这次的深度默认' + (snowball ? '追，不需要时写 false' : '不追，写 false；确实要靠引文脉络才能判断时可以写 true') + '，和默认不一样就在 reason 里说明理由。',
    'queries/counterQueries 用适合所选论文库的检索词；platformQueries 给 code/model/dataset/pitfall 各自短词，可留空；webQueries 可用当地语言。检索词要短，几个关键词就好，整句话搜不到东西。只写可公开词，不发私人项目名、原话、路径、账号或密钥。',
    '已经查过的批次（包括空结果）：' + JSON.stringify(history),
    ...(needsSources ? ['资料读取结果：尚未取得可核对的原始材料。请考虑别的来源或检索范围；不要把搜索摘要当成原文。'] : []),
    ...(critic ? ['独立点评：' + JSON.stringify(critic)] : []),
    ...(history.length ? ['决定哪些缺口值得继续查。可以调整来源或范围；确实无需再搜时 action=finish，说明已有依据、仍未知什么或下一步如何实验，保留点评分歧。'] : ['这是首批查证，请先给 search 计划。']),
    '只返回 <<<SURVEY_PLAN_JSON 和 SURVEY_PLAN_JSON>>> 之间的 JSON：',
    '{"action":"search|finish","reason":"本批要解决的问题与选源理由","kind":"applied|engineering|academic|product|hybrid","queries":[],"counterQueries":[],"webQueries":[],"angles":[{"title":"角度","queries":["检索词"]}],"platformQueries":{"code":[],"model":[],"dataset":[],"pitfall":[]},"indexes":[],"platforms":[],"since":2020,"limit":10,"snowball":' + snowball + ',"simple":false,"factCheck":false}',
    '首批计划里用 simple 说明这次调研难不难：只是查事实、参数、出处或列清单，读到就能回答的写 true；要比较方案、判断创新性或价值、证据可能互相矛盾、会决定后面实验怎么做的写 false。拿不准写 false。',
    ...(history.length ? [] : [FACT_CHECK]),
    'finish 只需 action 和 reason。search 的三个查询数组至少一项非空；indexes/platforms 只填上面可调用的 id。',
  ].join('\n');
}

function parsePlan(text, { indexes, platforms, web, remaining, snowball = false }) {
  const match = text.match(/<<<SURVEY_PLAN_JSON\s*([\s\S]*?)\s*SURVEY_PLAN_JSON>>>/);
  if (!match) throw Error('研究负责人没有交回检索计划');
  const raw = JSON.parse(match[1]);
  if (!['search', 'finish'].includes(raw.action) || typeof raw.reason !== 'string' || !raw.reason.trim())
    throw Error('检索计划需要写明行动和理由');
  const scrubbed = scrubText(raw.reason);
  if (!scrubbed) throw Error('检索理由不是有效文本');
  const reason = scrubbed.text.slice(0, 800);
  if (raw.action === 'finish') return { action: raw.action, reason };
  // 能收就收 (2026-12-25, the user): what cannot be used is left out by itself. How a query is worded is
  // the AI's: it sees what each one found and asks again. A query with
  // private information never leaves the app: it is dropped, whole. The plan is refused only when nothing usable is left.
  let secret = 0;
  const list = (values, allowed = null) => [...new Set((Array.isArray(values) ? values : typeof values === 'string' ? [values] : [])
    .filter(v => typeof v === 'string' && v.trim()).map(v => v.trim()).filter(v => !allowed || allowed.includes(v)))];
  const queryList = values => [...new Set(list(values).filter(q => {
    const publicText = scrubText(q);
    const open = !privatePattern.test(q) && publicText && !publicText.redactions.length;
    if (!open) secret += 1;
    return open;
  }))];
  const queries = queryList(raw.queries), counterQueries = queryList(raw.counterQueries), asked = queryList(raw.webQueries);
  // 按角度分几路 (2026-12-23, the user): an angle that is not usable is left out; its words still pass the private-information check
  const angles = (web && Array.isArray(raw.angles) ? raw.angles : []).filter(a => typeof a?.title === 'string' && a.title.trim()
    && Array.isArray(a.queries) && a.queries.some(q => typeof q === 'string' && q.trim()))
    .map(a => ({ title: queryList([a.title.trim().slice(0, 60)])[0], queries: queryList(a.queries).slice(0, 4) }))
    .filter(a => a.title && a.queries.length).slice(0, 5);
  const webQueries = web ? [...new Set([...asked, ...angles.flatMap(a => a.queries)])] : [];
  const selectedIndexes = list(raw.indexes ?? [], Object.keys(indexes)), selectedPlatforms = list(raw.platforms ?? [], platforms);
  const rawPlatformQueries = raw.platformQueries && typeof raw.platformQueries === 'object' && !Array.isArray(raw.platformQueries) ? raw.platformQueries : {};
  const platformQueries = Object.fromEntries(['code', 'model', 'dataset', 'pitfall'].map(k => [k, queryList(rawPlatformQueries[k])]));
  const kind = ['applied', 'engineering', 'academic', 'product', 'hybrid'].includes(raw.kind) ? raw.kind : 'hybrid';
  const year = new Date().getFullYear(), asYear = Math.trunc(Number(raw.since)), asLimit = Math.trunc(Number(raw.limit));
  const since = asYear >= 1800 ? Math.min(asYear, year) : year - 6;
  const limit = Math.min(asLimit >= 1 ? asLimit : 10, remaining);   // never more than what is left to read
  if (secret && ![...queries, ...counterQueries, ...webQueries, ...Object.values(platformQueries).flat()].length)
    throw Error('检索词都含私人信息，请改成公开检索词');
  if ((!selectedIndexes.length && !selectedPlatforms.length && !webQueries.length) ||
    (![...queries, ...counterQueries, ...webQueries, ...Object.values(platformQueries).flat()].length))
    throw Error('请选可调用的来源并给出检索词');
  if (selectedIndexes.length && !queries.length && !counterQueries.length) {   // paper databases with no words of their own use the others'
    queries.push(...[...webQueries, ...Object.values(platformQueries).flat()].slice(0, 4));
  }
  return { action: 'search', reason, kind, queries, counterQueries, webQueries, ...(angles.length > 1 ? { angles } : {}), ...(raw.simple === true ? { simple: true } : {}), ...(raw.factCheck === true ? { factCheck: true } : {}), platformQueries: { ...platformQueries, kind },
    indexes: selectedIndexes, platforms: selectedPlatforms, since, limit, snowball: raw.snowball === undefined ? snowball === true : raw.snowball === true };   // not said: what this depth does by itself
}

function planKey(plan) {
  return JSON.stringify([plan.since, plan.snowball, ...['indexes', 'platforms', 'queries', 'counterQueries', 'webQueries'].map(k =>
    plan[k].map(x => x.toLowerCase()).sort()), ...['code', 'model', 'dataset', 'pitfall'].map(k => plan.platformQueries[k].map(x => x.toLowerCase()).sort())]);
}

// One decision loop; each genuinely new batch is re-read and independently reviewed. The existing per-survey allowance,
// monthly budget, cancellation and duplicate-plan detection bound execution, and so does maxRounds, which the caller sets by depth.
// 补查要有理由 (2027-01-02, the user): with original material in hand, only a critic that disagrees and says what is missing starts another
// round. What a critic that agrees would still look up, and what is left when the rounds are used up, comes back as `open` for the report.
// Nothing readable found at all is different: that gets one more round at any depth.
async function followups({ current, history, remaining, maxRounds = Infinity, propose, collect, assess, save, signal }) {
  const seen = new Set(history.map(h => planKey(h.plan)));
  const gaps = () => current.critic?.missingQueries || [];
  const wanted = () => current.needsSources || (current.critic?.agree === false && gaps().length > 0);
  const allowed = () => (current.needsSources ? Math.max(1, maxRounds) : maxRounds);
  if (current.needsSources) remaining = Math.max(1, remaining);
  let reason = '', rounds = 0;
  while (wanted() && remaining > 0 && rounds < allowed()) {
    signal.throwIfAborted();
    const plan = await propose({ critic: current.critic, needsSources: current.needsSources, history, remaining });
    if (plan.action === 'finish') { reason = plan.reason; break; }
    const key = planKey(plan);
    if (seen.has(key)) { reason = '已查过同一组来源和检索词，保留现有证据及尚未解决的分歧'; break; }
    seen.add(key);
    const { added, read } = await collect(plan);
    remaining -= Math.max(1, read);
    rounds += 1;
    history.push({ plan, added });
    await save(history);
    current = await assess(history);
  }
  if (!reason && wanted()) reason = remaining <= 0 ? '本次查阅额度已用完，保留有依据的结论和仍需验证的问题'
    : (rounds ? '已补查 ' + rounds + ' 轮，到了这次深度的上限' : '这次的深度不再补查') + '，没追完的缺口留作待后续核实或实验验证';
  else if (!reason && gaps().length) reason = '独立点评已同意主判断，附带建议的检索词不再单独补查，留作待后续核实或实验验证';
  return { ...current, history, reason, open: [...gaps()] };
}

// No AI could write a usable first plan: search the papers and platforms with topic words derived without AI, so the
// survey still reads original material instead of failing at its first step. The queries are already public words.
function fallbackPlan({ queries, indexes, platforms, remaining, since, snowball = false }) {
  const clean = [...new Set((queries || []).filter(q => typeof q === 'string' && q.trim() && q.length <= 160 && !privatePattern.test(q) && scrubText(q)?.redactions.length === 0)
    .map(q => q.trim()))].slice(0, 6);
  if (!clean.length) return null;
  return { action: 'search', reason: '检索计划暂不可用，先按课题关键词检索论文与平台', kind: 'hybrid', fallback: true,
    queries: clean, counterQueries: [], webQueries: [], platformQueries: { code: [], model: [], dataset: [], pitfall: [], kind: 'hybrid' },
    indexes: [...indexes], platforms: [...platforms], since, limit: Math.max(1, Math.min(remaining, 12)), snowball };
}

const LATER = '待后续核实/实验验证';   // the heading the leftover gaps go under, in every report
module.exports = { METHODS, LATER, scopePrompt, parseScope, planPrompt, parsePlan, planKey, followups, fallbackPlan };

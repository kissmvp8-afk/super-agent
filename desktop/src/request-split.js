'use strict';
// 一句话里有几件事、每件该放到哪一层（2026-12-03 用户：始终要在正确理解用户需求的前提下让用户尽可能省心；没有对应楼层就自动新建）。
//   · AI 判断：项目总管在楼里收到一条新需求时，先让轻量 AI 看这句话里有几件独立的事、各属哪类层（开发 / 调研 / 研究 / 写作），
//     连用户没明说、但目标显然要几种工作方式才能做完的（「想就 X 发篇论文」= 调研 → 实验 → 写作）也拆开。一件事就照旧直接建，
//     放到 AI 说的那类层；两件以上出一张勾选卡片，人勾了才建，每条落到自己那层，楼里没有就自动加一层（floor-actions.js placed）。
//   · 关键词：AI 不在或答不上来时的兜底。调研、研究、写作三组词只在这里定义一次，先后顺序也只有一处（kindOf），
//     「已有层里找」和「要不要新建一层」用的是同一个顺序（以前 floorForWords 先调研、neededFloor 先写作，同一句话会落到不同层）。
// 这里只放判断和解析，不调用 AI、不读写数据；main.js / floor-actions.js 负责接线。

const LABEL = Object.freeze({ build: '开发层', survey: '调研层', research: '研究层', writing: '写作层', ops: '运营层' });
const KINDS = Object.keys(LABEL);

const RESEARCHY = /训练|实验|调参|超参|奖励函数|奖励曲线|reward|收敛|强化学习|\bRL\b|仿真|isaac|\bppo\b|消融|ablation|sim2real|策略网络/i;
const SURVEYISH = /调研|文献|综述|相关工作|查资料|找资料|方案对比|对比.{0,6}方案|选型|\bsurvey\b|literature/i;
const WRITINGISH = /写论文|写成.{0,6}论文|论文写作|撰写|写作|章节|摘要|投稿|润色/;
// 先后顺序只有这一处：写成文 > 查资料下结论 > 做实验。「把实验结果写成论文的摘要」是写作，「调研一下奖励函数怎么设计」是调研。
const ORDER = [['writing', WRITINGISH], ['survey', SURVEYISH], ['research', RESEARCHY]];

const WHY = Object.freeze({
  writing: '这件事是写成文，放在写作层会按章节写、每句话都对上证据',
  survey: '这件事要先查资料、比较方案再下结论，放在调研层会带出处交一份结论，而不是当成代码去写',
  research: '这件事要靠反复做实验、看数字来判断，放在研究层会先拟一张实验路线图，按门槛自动判断过没过',
});

const looksLikeResearch = text => RESEARCHY.test(String(text || ''));
// 这句话的字面上提到了哪几类层（按上面的顺序）；开发不算，没有就是空数组。
function kindsOf(text) {
  const words = String(text || '');
  return ORDER.filter(([, re]) => re.test(words)).map(([kind]) => kind);
}
// 只按字面该放哪类层：'writing' | 'survey' | 'research'，都不像就是 null（开发层）。
function kindOf(text) {
  return kindsOf(text)[0] || null;
}
function normalizeKind(value) {
  const v = String(value || '').trim().toLowerCase();
  return KINDS.includes(v) ? v : null;
}

// 值不值得问 AI：一句短短的、只说一件开发上的事（「另外采集附近气温」）不问，照旧零 token 直接建。够长、提到调研/研究/写作、
// 提到论文，或者带「然后」「同时」「顺便」这类连接词的，才可能是几件事或隐含几种工作方式，问一次。
const SEVERAL = /论文|发表|投稿|然后|并且|同时|还要|以及|顺便|接着|之后再|再把|再做|再写|再去|此外|[；;]/;
function worthAsking(text) {
  const words = String(text || '').trim();
  return Array.from(words).length >= 20 || kindsOf(words).length > 0 || SEVERAL.test(words);
}

const SPLIT_START = '<<<拆分';
const SPLIT_END = '拆分>>>';
const MAX_ITEMS = 5;   // 后端一张建议卡最多认 5 条

// floors: 这栋楼现有的层（{template, name, state}），让 AI 知道哪些层已经有了；没有的会自动新建，不影响它怎么分。
function splitPrompt(text, floors = []) {
  const here = (Array.isArray(floors) ? floors : []).filter(f => f && f.state !== 'done' && LABEL[f.template])
    .map(f => LABEL[f.template] + (f.name && f.name !== LABEL[f.template] ? '「' + String(f.name).slice(0, 20) + '」' : ''));
  return [
    '你在帮项目总管看用户的一句话里有几件要做的事、每件该交给哪一层。只做判断，不要动手做事。',
    '这栋楼里各层的工作方式：',
    '- build（开发层）：写代码，做软件、网页、App、小工具，改界面，修 bug。',
    '- survey（调研层）：查资料、读文献、比较方案，最后交一份带出处的结论。',
    '- research（研究层）：反复做实验、训练、调参，看数字判断过没过。',
    '- writing（写作层）：把东西写成文，比如论文、报告的章节、摘要，每句话对上证据。',
    '这栋楼现在有：' + (here.length ? [...new Set(here)].join('、') : '还没有分层（默认是开发层）') + '。缺哪层会自动加，不用顾虑。',
    '规则：',
    '1. 只有需要不同的工作方式、或者彼此独立能分开验收的事才拆开。同一件事的几个步骤、几个功能点不拆，例如「做个记账 App，能导出 Excel、按月统计」是一件事。',
    '2. 用户没明说、但他的目标显然要几种工作方式才能做完的，也按先后顺序拆开，例如「想就四足机器人步态发一篇论文」通常是先调研相关工作、再做实验、最后写论文。拿不准就不拆。',
    '3. 最多 ' + MAX_ITEMS + ' 件，按应该先做的在前。每件的 text 用用户的原意写成一句能直接交给那一层的话，不要加用户没说的要求、数字或技术选型。',
    '4. 只有一件事时 items 里只写一条。',
    '只输出一个 JSON 对象，放在下面两行标记之间，标记外不要写字：',
    SPLIT_START,
    JSON.stringify({ items: [{ title: '简短标题（不超过 20 个字）', text: '交给这一层的一句话', floor: 'build | survey | research | writing', reason: '一句话说为什么放这一层' }] }),
    SPLIT_END,
    '用户说：\n<<<用户输入\n' + String(text || '').trim() + '\n用户输入>>>',
  ].join('\n');
}

const clip = (s, n) => Array.from(String(s || '').replace(/\s+/g, ' ').trim()).slice(0, n).join('');

// AI 的回答 → [{title, text, floor, reason}]，读不出来就是 null（照旧按一件事、按关键词放）。
function parseSplit(output) {
  const raw = String(output || '');
  const s = raw.lastIndexOf(SPLIT_START);
  const e = s >= 0 ? raw.indexOf(SPLIT_END, s + SPLIT_START.length) : -1;
  let body = s >= 0 && e >= 0 ? raw.slice(s + SPLIT_START.length, e) : null;
  if (body === null) {
    const m = raw.match(/\{[\s\S]*"items"[\s\S]*\}/);
    if (!m) return null;
    body = m[0];
  }
  let parsed;
  try { parsed = JSON.parse(body.trim()); } catch { return null; }
  const list = Array.isArray(parsed?.items) ? parsed.items : null;
  if (!list) return null;
  const seen = new Set();
  const items = [];
  for (const x of list) {
    if (!x || typeof x.text !== 'string') continue;
    const text = clip(x.text, 500);
    if (Array.from(text).length < 2 || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    items.push({
      title: clip(x.title || text, 24),
      text,
      floor: normalizeKind(x.floor) || kindOf(text) || 'build',
      reason: clip(x.reason, 120),
    });
    if (items.length >= MAX_ITEMS) break;
  }
  return items.length ? items : null;
}

// 拆成几件时，总管说的那句话和勾选卡片上的每一条。
function proposal(items) {
  const labels = items.map(x => LABEL[x.floor] || LABEL.build);
  const uniq = [...new Set(labels)];
  return {
    reply: '这句话里有 ' + items.length + ' 件事，我按工作方式分到了' + uniq.join('、')
      + '（楼里没有的层会自动加上）。勾上要做的，点一键创建，每条会落到自己那一层：',
    suggestions: items.map(x => ({
      title: x.title, text: x.text, mode: 'plan', floor: x.floor,
      reason: '放到' + (LABEL[x.floor] || LABEL.build) + (x.reason ? '：' + x.reason : ''),
    })),
  };
}

module.exports = {
  LABEL, KINDS, WHY, RESEARCHY, SURVEYISH, WRITINGISH, looksLikeResearch, kindsOf, kindOf, normalizeKind,
  worthAsking, splitPrompt, parseSplit, proposal, SPLIT_START, SPLIT_END, MAX_ITEMS,
};

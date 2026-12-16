'use strict';
// 层层细分（2026-12-15 用户：「我要的是尽量细分整个过程」）。蜂群不再只分一层：
//   写作层：章 → 小节 → 更小的小节（正文拆成「实验的提出 / 目的 / 进行 / 结果」），每片叶子一路同时起草，本层协调者按顺序合成一章，
//           检查者再核整章（paper-work.js chapterRound）。
//   研究层：一轮 → 影响因素 → 方向（温度 → 升温 / 降温；奖励函数 → …），每片叶子是一条分支实验（research-fork.js）。做完先在每个
//           因素里挑出最好的方向，下一轮把各因素的赢家合起来再试（combinePlan）。
// 谁决定拆多细：默认是这一层的协调者（一次轻量 AI 调用给出树）：拆到每片叶子只改一个变量、一段写得完就停，最多三级（章/轮算第一级）。
// 用户可以改：「/swarm 细分 温度」要它多分、「/swarm 不细分 温度」把它收回去（SwarmStore splits，白板节点上也有这两个按钮）。
// 额度：一棵树（一章、一轮）最多 MAX_LEAVES 片叶子，超出的按协调者给的先后剪掉并说出来；同时在跑的叶子总数是 /swarm N（多出来的排队），
// 研究叶子的训练还受训练机槽位限制。子协调者听上级的：拿上级的目标和约束、只在分到的叶子数里往下分，结果交回上级（合稿 / 挑赢家）。

const MAX_LEAVES = 12;
const MAX_DEPTH = 3;          // 章/轮 → 小节/因素 → 更小的小节/方向
const MAX_KIDS = 5;
const cut = (t, n) => String(t ?? '').replace(/\s+/g, ' ').trim().slice(0, n);

// Find the JSON object an AI answered with: inside <<<TREE_JSON … TREE_JSON>>> when marked, else the first {...}.
function readJson(text) {
  const raw = String(text || '');
  const marked = /<<<TREE_JSON\s*([\s\S]+?)\s*TREE_JSON>>>/.exec(raw);
  const body = marked ? marked[1] : (/\{[\s\S]*\}/.exec(raw) || [null])[0];
  if (!body) return null;
  try { return JSON.parse(body); } catch { return null; }
}

// ---- 用户的细分 / 不细分 --------------------------------------------------------------------------------------------------
// splits: { 词: 'more' | 'none' }. The word matches a node whose title contains it (or the other way round, for short titles).
function want(splits, title) {
  if (!splits || typeof splits !== 'object') return null;
  const t = cut(title, 80);
  if (!t) return null;
  let hit = null;
  for (const [w, mode] of Object.entries(splits)) {
    const word = cut(w, 40);
    if (!word || (mode !== 'more' && mode !== 'none')) continue;
    if (t === word) return mode;
    if (t.includes(word) || (t.length >= 2 && word.includes(t))) hit = mode;
  }
  return hit;
}
// What the user said, for the splitting prompt (words only; the AI decides where they apply).
function wishes(splits) {
  const e = Object.entries(splits && typeof splits === 'object' ? splits : {}).filter(([w, m]) => cut(w, 40) && (m === 'more' || m === 'none'));
  if (!e.length) return '';
  const more = e.filter(([, m]) => m === 'more').map(([w]) => '「' + cut(w, 40) + '」');
  const none = e.filter(([, m]) => m === 'none').map(([w]) => '「' + cut(w, 40) + '」');
  return '\n用户的要求：' + [more.length ? more.join('、') + '要细分得更细（作为单独的分支，至少分 2–3 个更小的方向或小节）' : '',
    none.length ? none.join('、') + '不要再往下分' : ''].filter(Boolean).join('；') + '。';
}

// ---- 写作：章 → 小节 ------------------------------------------------------------------------------------------------------
// [{ title, brief, children: [...] }] → a tree no deeper than `depth` below the chapter, at most `max` leaves. A node the user said
// 「不细分」 keeps no children; nodes past the budget are trimmed from the end (the AI lists them in order of importance in the text, and
// the chapter reads in that order, so the last ones go). Returns { nodes, trimmed: [titles] }.
function shape(list, { max = MAX_LEAVES, depth = MAX_DEPTH - 1, splits = null } = {}) {
  const trimmed = [];
  const clean = (arr, d) => (Array.isArray(arr) ? arr : []).filter(x => x && cut(x.title, 40)).slice(0, MAX_KIDS).map(x => {
    const node = { title: cut(x.title, 40), brief: cut(x.brief || x.what || '', 300) };
    const kids = d > 1 && want(splits, node.title) !== 'none' ? clean(x.children, d - 1) : [];
    if (kids.length >= 2) node.children = kids;
    return node;
  });
  const nodes = clean(list, depth);
  // trim: drop children from the last nodes first (the node itself stays, written whole), then whole nodes from the end
  let n = count(nodes);
  for (let i = nodes.length - 1; i >= 0 && n > max; i--) {
    if (!nodes[i].children) continue;
    n -= nodes[i].children.length - 1;
    for (const k of nodes[i].children) trimmed.push(nodes[i].title + ' · ' + k.title);
    delete nodes[i].children;
  }
  while (n > max && nodes.length > 2) { trimmed.push(nodes.pop().title); n = count(nodes); }
  return { nodes, trimmed };
}
const count = nodes => nodes.reduce((a, x) => a + (x.children ? count(x.children) : 1), 0);

// The leaves in reading order: [{ key: '0', '1.0', …, path: ['实验', '实验的提出'], title, brief, depth }].
function leaves(nodes, prefix = '', path = []) {
  const out = [];
  (nodes || []).forEach((x, i) => {
    const key = prefix ? prefix + '.' + i : String(i);
    if (x.children?.length) out.push(...leaves(x.children, key, [...path, x.title]));
    else out.push({ key, path: [...path, x.title], title: x.title, brief: x.brief || '', depth: path.length + 1 });
  });
  return out;
}

function sectionPrompt({ goal, chapter, chapters, splits, max = MAX_LEAVES, more = false }) {
  return '你是写作层这一章的协调者，先把这一章拆开，分给几位执行者同时起草。\n目标：' + cut(goal, 600) + '\n全文目录：' + (chapters || []).join('、')
    + '\n本章：' + cut(chapter, 60)
    + '\n把本章拆成 2–' + MAX_KIDS + ' 个按阅读顺序排列的小节（例如正文的实验部分可以拆成「实验的提出」「实验目的」「实验的进行」「实验结果」）。'
    + '某个小节内容还多、几段才写得完时，可以再拆成 2–3 个更小的小节（最多再拆一级）。一段就能写完的就不要拆。'
    + '整章最多 ' + max + ' 个最小的小节。' + (more ? '用户要求这一章细分，请至少拆成 2 个小节。' : '本章很短、一段就能写完时返回空的 sections。')
    + wishes(splits)
    + '\n每个小节给 brief：这一节要讲清什么（不超过 80 字），执行者只看得到自己那一节的 brief 和其余小节的标题。'
    + '\n只输出 <<<TREE_JSON\n{"sections":[{"title":"小节名（不超过 16 字，不带编号）","brief":"要讲清什么","children":[]}]}\nTREE_JSON>>>';
}
function parseSections(text, opts = {}) {
  const v = readJson(text);
  if (!v || !Array.isArray(v.sections)) return null;
  return shape(v.sections, opts);
}

// The chapter's body from its leaves, in order: a heading per node (### for the first level, #### below it), then the text.
function mergeBody(nodes, bodies, prefix = '', level = 3) {
  const out = [];
  (nodes || []).forEach((x, i) => {
    const key = prefix ? prefix + '.' + i : String(i);
    out.push('#'.repeat(Math.min(level, 6)) + ' ' + x.title);
    if (x.children?.length) out.push(mergeBody(x.children, bodies, key, level + 1));
    else out.push(String(bodies[key] || '').trim());
  });
  return out.filter(Boolean).join('\n\n');
}

// ---- 研究：一轮 → 影响因素 → 方向 -----------------------------------------------------------------------------------------
function factorPrompt({ goal, conclusion, plan, roadmap, splits, max = MAX_LEAVES }) {
  return '你是研究层这一轮的协调者。上一轮的结论只给了几个笼统的方案；这一轮要按影响因素分开同时试，每片叶子是一条分支实验，只改一个因素的一个方向。'
    + '\n目标：' + cut(goal, 600)
    + '\n路线图：' + cut(JSON.stringify({ thresholds: roadmap?.thresholds || [], train: roadmap?.trainSummary || undefined }), 1200)
    + '\n上一轮的结论：' + cut(conclusion, 1500)
    + '\n本来要做的方案：' + cut(JSON.stringify(plan || {}), 600)
    + '\n列出 2–4 个最可能影响主要指标的因素（例如温度、环境、奖励函数、学习率），每个因素给 1–3 个方向（例如温度：升温 / 降温），'
    + '方向要具体到改什么、往哪边改、预期哪个指标怎么变。只在上一轮结论或路线图支持时列这个因素；整轮最多 ' + max + ' 个方向。'
    + wishes(splits)
    + '\n只输出 <<<TREE_JSON\n{"factors":[{"name":"因素（不超过 12 字）","why":"为什么可能影响结果（不超过 80 字）","directions":[{"title":"方向（不超过 16 字）","what":"改什么、往哪边改、预期指标怎么变（不超过 200 字）"}]}]}\nTREE_JSON>>>';
}
// The changes a plan names, 「n_steps 改成 128」 → 'n_steps=128': [name, value] pairs from its title (and, when the title names none,
// from what it says it changes). Empty when it names no concrete setting.
const CHANGE = /([A-Za-z_][\w.]*)\s*(?:(?:从|由)?\s*[-+]?\d[\d.eE+-]*\s*)?(?:改成|改为|改到|调到|调成|设为|设成|换成|改|调|=|→|->|到)\s*([-+]?\d[\d.eE+-]*)/g;
function changes(plan) {
  const read = t => [...String(t || '').matchAll(CHANGE)].map(m => m[1].toLowerCase() + '=' + Number(m[2]));
  const fromTitle = read(plan?.title);
  return [...new Set(fromTitle.length ? fromTitle : read(plan?.what))].sort();
}
// Whether two plans make the same change (12th CartPole run: the round's own plan 「Zoo 组 n_steps 改成 128」 and the leaf
// 「n_steps 改成 128」 both ran, took two swarm lanes and gave two identical lines in the paper's facts). Same named settings and values,
// else titles equal once spacing and punctuation go, or one title inside the other when the shorter names a number.
const bare = t => String(t || '').toLowerCase().replace(/[\s，。、；：:,.;!?！？（）()「」『』"'“”‘’\-—·]+/g, '');
function samePlan(a, b) {
  if (!a || !b) return false;
  const ca = changes(a), cb = changes(b);
  if (ca.length && cb.length) return ca.join('&') === cb.join('&');
  const ta = bare(a.title), tb = bare(b.title);
  if (!ta || !tb) return false;
  if (ta === tb) return true;
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  return short.length >= 4 && /\d/.test(short) && long.includes(short);
}

// { factors: [{ name, why, directions: [{ title, what }] }], trimmed, merged } or null. Budget `max` leaves: every factor keeps its first
// direction before any factor gets a second (the user's 「细分」 factors first), so trimming cuts the last directions of the last factors.
// A direction that makes the same change as `plan` (the round's own plan, which runs as a branch anyway) or as an earlier direction is
// left out and named in `merged`.
function parseFactors(text, { max = MAX_LEAVES, splits = null, plan = null } = {}) {
  const v = readJson(text);
  if (!v || !Array.isArray(v.factors)) return null;
  const merged = [], seen = plan ? [plan] : [];
  let factors = v.factors.filter(f => f && cut(f.name, 12)).slice(0, 6).map(f => ({ name: cut(f.name, 12), why: cut(f.why, 120),
    directions: (Array.isArray(f.directions) ? f.directions : []).filter(d => d && cut(d.title, 20) && cut(d.what, 300))
      .slice(0, want(splits, f.name) === 'more' ? 4 : 3).map(d => ({ title: cut(d.title, 20), what: cut(d.what, 300) })) }))
    .filter(f => want(splits, f.name) !== 'none')
    .map(f => ({ ...f, directions: f.directions.filter(d => {
      if (seen.some(p => samePlan(p, d))) { merged.push(f.name + ' · ' + d.title); return false; }
      seen.push(d);
      return true;
    }) }))
    .filter(f => f.directions.length);
  factors.sort((a, b) => (want(splits, b.name) === 'more') - (want(splits, a.name) === 'more'));
  if (!factors.length) return null;
  const trimmed = [];
  const keep = factors.map(() => 0);
  let left = Math.max(1, max);
  for (let round = 0; left > 0; round++) {
    let took = false;
    factors.forEach((f, i) => { if (left > 0 && f.directions.length > round) { keep[i]++; left--; took = true; } });
    if (!took) break;
  }
  factors = factors.map((f, i) => {
    for (const d of f.directions.slice(keep[i])) trimmed.push(f.name + ' · ' + d.title);
    return { ...f, directions: f.directions.slice(0, keep[i]) };
  }).filter(f => f.directions.length);
  return { factors, trimmed, merged };
}

// The best direction of each factor among the branches that finished: { factor: child }. `better(a, b)` ranks two rounds.
function bestPerFactor(children, roundOf, better) {
  const out = {};
  for (const c of children) {
    if (!c.factor || !c.done || c.failed) continue;
    const r = roundOf(c);
    if (!r) continue;
    const top = out[c.factor];
    if (!top || better(r, roundOf(top))) out[c.factor] = c;
  }
  return out;
}

// The next round's plan when two or more factors each found a direction: their winners together.
function combinePlan(best) {
  const kids = Object.values(best || {});
  if (kids.length < 2) return null;
  return { title: cut('合并各因素最优：' + kids.map(c => c.title).join(' + '), 30),
    what: cut('把这一轮各因素里最好的方向一起用上：' + kids.map(c => c.factor + '取「' + c.title + '」（' + cut(c.plan?.what, 80) + '）').join('；')
      + '。看合起来是否比单独改一个因素更好。', 400), newSeed: false, stop: false, combine: kids.map(c => c.id) };
}

module.exports = { MAX_LEAVES, MAX_DEPTH, want, wishes, shape, leaves, count, sectionPrompt, parseSections, mergeBody,
  factorPrompt, parseFactors, bestPerFactor, combinePlan, readJson, samePlan, changes };

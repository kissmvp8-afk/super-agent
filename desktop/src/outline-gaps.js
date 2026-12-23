'use strict';
// 自己补漏掉的模块（2026-12-22 用户：「现在各层新加模块还要用户自己说吗？不应该根据需求自己决定吗」，选了「自己补，告诉我一声」）。
// 开工以后，写代码、检查或看整个成品的 AI 发现大纲漏了一整块时，在汇报里写 new_modules；账本（super_agent/local_work.py）记下来，
// work.next 一条一条交给软件（action: extend）。这里决定三件事：
//   1. 要不要先问：只有加了会改变目标，或明显多花（costly）时才问；其余直接加，在项目对话里说一声。
//   2. 谁来做：按难度打分公式和各家表现挑推荐模型（assign），和规划时同一套算法；检查的一定是另一家（只连着一家时除外）。
//   3. 怎么说：卡片和对话里的话。
// 其实是另一件事的（main.js 用 request-scope.js 判断）不加，照旧进「范围外」勾选卡片。
// 这里只有判断和文字，不调用 AI、不读写账本；接线在 main.js 的 onNewModule，执行在 worker.js 的 extend。

const costs = require('./costs');

// 一个模块大约要多少额度：难的用高档模型、想得更深，按常规的两倍算。
const UNITS = Object.freeze({ light: 1, normal: 2, hard: 4, unknown: 2 });
const FREE_UNITS = 4;      // 再小的需求，自己补这么多（两个常规，或一个难的）也不算多
const FREE_SHARE = 0.5;    // 大的需求：自己补的合计不超过原计划的一半

const unitsOf = level => UNITS[level] || UNITS.normal;
const levelOf = (points, limits) => (points <= limits.light ? 'light' : points >= limits.hard ? 'hard' : 'normal');

// 明显多花的原因（一句话），不算多花时为 null。planned: 现在的全部模块（added: 之前自己补的）。
function costly({ planned, level, dispatch }) {
  const sum = list => list.reduce((n, m) => n + unitsOf(m.difficulty), 0);
  const original = planned.filter(m => !m.added);
  const extra = sum(planned.filter(m => m.added)) + unitsOf(level);
  const metered = job => Boolean(job) && costs.billingOf(job.provider) === 'metered';
  if ((metered(dispatch.write) || metered(dispatch.review)) && !planned.some(m => metered(m.dispatch?.write) || metered(m.dispatch?.review))) {
    return '它要用按量付费的 AI，原来的计划里没有用到';
  }
  if (extra > Math.max(FREE_UNITS, sum(original) * FREE_SHARE)) {
    return '加上它，自己补的部分大约要多用原计划 ' + Math.round(extra / Math.max(1, sum(original)) * 100) + '% 的额度';
  }
  return null;
}

// 谁写、谁检查。agents: 现在能派活的（main.js agents()）；fallback: 提出它的那个模块的分工（一家都挑不出时照用）。
function assign(module, { agents, level, tiers, modelFor, feasible = () => true, ranking, roles = {}, cells = null, mode, quotas = {}, choices = null, fallback }) {
  const job = (id, role) => ({ provider: id, model: role === 'write' ? tiers[id]?.[level] ?? modelFor(id, level) ?? null : modelFor(id, 'normal') ?? null });
  const ids = agents.map(a => a.id);
  const first = (role, except) => [roles[role], ...(ranking[role] || []), ...ids]
    .find(id => id && id !== except && ids.includes(id) && feasible(job(id, role)));
  const writer = first('write') || null;
  if (!writer) return { ...fallback, kind: costs.classify(module.name, module.what) };
  const reviewer = first('review', writer) || writer;
  const listed = agents.flatMap(a => (a.models || []).map(m => ({ provider: a.id, model: m.model ?? null }))).filter(feasible);
  const task = { name: module.name, what: module.what, difficulty: level, dispatch: { write: job(writer, 'write'), review: job(reviewer, 'review') } };
  const picked = reviewer === writer ? { ...task.dispatch, kind: costs.classify(module.name, module.what) }
    : costs.recommend(task, listed, cells, mode, {}, { quotas, tiers });
  const out = { write: picked.write || task.dispatch.write, review: picked.review || task.dispatch.review, kind: picked.kind };
  if (choices) for (const role of ['write', 'review']) {   // 用户自己以前改过的选择（model-choices.js）
    if (roles[role]) continue;
    const want = choices.steer(role, out.kind, out[role], listed, ids.length > 1 ? out[role === 'write' ? 'review' : 'write'].provider : null);
    if (want) out[role] = role === 'write' ? job(want.provider, 'write') : want;
  }
  return out;
}

const cut = (text, max) => { const t = String(text || '').replace(/\s+/g, ' ').trim(); return Array.from(t).length > max ? Array.from(t).slice(0, max - 1).join('') + '…' : t; };
const sentence = text => cut(text, 200).replace(/[。.;；]+$/, '');

// 对话里说的一声。
function addedText({ title, module, why, who, asked = false }) {
  return (asked ? '按你说的，给「' + cut(title, 24) + '」' : '「' + cut(title, 24) + '」做到一半，发现大纲漏了一块，我自己') + '补上了「' + cut(module.name, 40) + '」：' + sentence(why) + '。\n' + who + '，不用你做什么。';
}

function askCard({ title, module, why, who, changesGoal, costs: more }) {
  return {
    message: '「' + cut(title, 24) + '」漏了一块：「' + cut(module.name, 40) + '」，要加上吗？',
    detail: '为什么要它：' + sentence(why) + '。\n它做什么：' + cut(module.what, 300) + '\n' + who + '。\n\n'
      + '先问你，是因为' + [changesGoal ? '加了它会改变原来定的目标或做法' : '', more || ''].filter(Boolean).join('；') + '。\n'
      + '推荐加上：少了它，这条需求做不完整。选「不加」，就用现有的模块尽量做完，做不到的地方交付时告诉你。\n别的模块照常在做，不等这个回答。',
    buttons: ['加上（推荐）', '不加'],
  };
}

module.exports = { UNITS, FREE_UNITS, FREE_SHARE, levelOf, costly, assign, addedText, askCard };

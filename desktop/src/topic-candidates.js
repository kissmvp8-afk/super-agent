'use strict';
// 多候选题（2026-12-22，用户「全部都改」）：建研究课题前，可以先让研究负责人从一句话目标拆出 3 个具体的研究问题，每个快速查几篇论文
// （只看摘要），再按选题价值四项打分（topic-value.js 的口径），按分数排好给用户挑。挑中的问题当课题目标，后面照常走调研、研究、写作。
// 这只是快速摸底：读的是摘要，分数是 AI 判断；正式的「值不值得做」仍在调研层开工前做（field-papers.js + topic-value.gate）。
//   candidatesPrompt(goal) / parseCandidates(text)
//   scorePrompt(goal, rows) / parseScores(text, rows)
//   rank(rows)

const tv = require('./topic-value');
const clean = (v, max = 400) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);
const PRIVATE = /(?:^|[\s"'`])(?:\/(?:Users|home|etc|var|tmp|private|opt|root)\/|[A-Za-z]:\\|\\\\)|\S+@\S+\.\S+/i;

function candidatesPrompt(goal) {
  return ['你是研究负责人。用户只给了一句课题目标，请拆出 3 个具体、可以在几个月内验证的研究问题，供用户比较后挑一个。',
    '三个问题要真的不同（切入点、对象或方法不同），不是同一句话换说法；每个都要能写成一篇论文的核心问题。',
    '课题目标：' + goal,
    '每个给 question（一句话，最多 120 字）、why（为什么值得问，一句话）、queries（2 条英文学术检索式，只写公开学术词）。',
    '用 <<<CANDIDATES_JSON 和 CANDIDATES_JSON>>> 两行包住 JSON {"candidates":[{"question","why","queries":[]}]}。'].join('\n');
}
function parseCandidates(text) {
  const m = String(text || '').match(/<<<CANDIDATES_JSON\s*([\s\S]+?)\s*CANDIDATES_JSON>>>/);
  if (!m) throw Error('研究负责人没有交回候选题');
  const list = JSON.parse(m[1])?.candidates;
  if (!Array.isArray(list)) throw Error('候选题格式不对');
  const rows = list.map(c => ({ question: clean(c?.question, 160), why: clean(c?.why, 300),
    queries: (Array.isArray(c?.queries) ? c.queries : []).map(q => clean(q, 160)).filter(q => q && !PRIVATE.test(q)).slice(0, 2) }))
    .filter(c => c.question && c.queries.length);
  const seen = new Set();
  const unique = rows.filter(c => !seen.has(c.question) && seen.add(c.question)).slice(0, 3);   // the first of the same question stays
  if (unique.length < 2) throw Error('候选题不到两个，换个说法再试');
  return unique;
}

// 每个候选题配上它查到的论文（编号在本题内从 1 开始），一次请研究负责人给三个题打分。
function scorePrompt(goal, rows) {
  return ['下面是从同一个课题目标拆出的几个候选研究问题，每个附了刚查到的几篇论文摘要。请按选题价值四项给每个问题打分：',
    '新颖性、重要性、可行性、被抢先风险，各 1～5 分（5 最好；3 表示证据不足）。出处只能用该题自己的论文编号 [n]；没有出处的高于 3 分会按 3 分记。',
    '新颖性要在 nearest 里列该题最相近的论文和差别；找不到相近工作就照实说，不要说「无人做过」。宁可打低分说清楚，也不要都打高分。',
    '课题目标：' + goal, '',
    ...rows.flatMap((r, i) => ['## 候选 ' + (i + 1) + '：' + r.question,
      ...(r.papers.length ? r.papers.map((p, j) => '[' + (j + 1) + '] ' + p.title + '（' + (p.year || '?') + '）' + (p.link || '') + '\n  ' + clean(p.abstract, 700))
        : ['（这次没查到论文）']), '']),
    '用 <<<CANDIDATE_SCORES_JSON 和 CANDIDATE_SCORES_JSON>>> 两行包住 JSON 数组，每个候选一项：',
    '[{"n":候选编号,"value":{"novelty":{"score","reason","nearest":[{"ref":"[编号]","diff"}]},"significance":{"score","reason","refs":[]},"feasibility":{"score","reason","refs":[]},"scoop":{"score","reason","refs":[]}},"summary":"一句话：这个题的长处和最大风险"}]'].join('\n');
}
function parseScores(text, rows) {
  const m = String(text || '').match(/<<<CANDIDATE_SCORES_JSON\s*([\s\S]+?)\s*CANDIDATE_SCORES_JSON>>>/);
  if (!m) throw Error('候选题没有交回打分');
  const list = JSON.parse(m[1]);
  if (!Array.isArray(list)) throw Error('候选题打分格式不对');
  return rows.map((r, i) => {
    const hit = list.find(x => Number(x?.n) === i + 1);
    // 出处只认本题自己的论文：把它们当作「读过的摘要」交给 topic-value 校验
    const notes = r.papers.map(p => ({ ...p, depth: p.abstract ? '摘要' : '未读到', excerpt: p.abstract }));
    const value = hit ? tv.parseValue({ ...hit.value, contribution: r.question, collisionQueries: [] }, notes, []) : null;
    const gate = tv.gate(value);
    const total = value ? Object.keys(tv.DIMENSIONS).reduce((sum, k) => sum + value[k].score, 0) : 0;
    return { ...r, value, total, pass: gate.pass, reasons: gate.reasons, summary: clean(hit?.summary, 300) };
  });
}
// 先看关口过没过，再看总分；分数相同保持研究负责人给的顺序
function rank(rows) {
  return rows.map((r, i) => ({ r, i })).sort((a, b) => (b.r.pass - a.r.pass) || (b.r.total - a.r.total) || (a.i - b.i)).map(x => x.r);
}
function view(rows) {
  return rank(rows).map(r => ({ question: r.question, why: r.why, summary: r.summary, total: r.total, pass: r.pass, reasons: r.reasons,
    scores: r.value ? Object.fromEntries(Object.keys(tv.DIMENSIONS).map(k => [k, r.value[k].score])) : null,
    nearest: (r.value?.novelty?.refs || []).map(x => ({ title: x.title, link: x.link, diff: x.diff })),
    papers: r.papers.map(p => ({ title: p.title, year: p.year || null, link: p.link || '' })) }));
}

module.exports = { candidatesPrompt, parseCandidates, scorePrompt, parseScores, rank, view };

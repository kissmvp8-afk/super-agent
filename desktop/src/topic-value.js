'use strict';
// 选题价值关口（2026-12-22，用户「全部都改」）：调研层判断「值不值得做」时，研究负责人按四项打分并给出处，另一家 AI 唱反调也打分，
// 再拿「本课题拟新增的贡献」不限年份查一次撞车。任何一项分低、两家差得多、可能已有人做过或空白都没有出处，都不自动往下，交给用户。
// 分数是 AI 的判断，不是事实：报告里照实写，出处必须是本次真的读过的材料。
//   VALUE_PROMPT                      研究负责人随 FIELD_JSON 交回的 value 写法
//   parseValue(v, notes, items)       校验分数和出处；没出处的高分降到 3 分并标明
//   CRITIC_VALUE_PROMPT / criticValue 点评方的反向审稿分数
//   collisionPrompt / parseCollision  撞车检查：逐篇判断「做过同样的事 / 部分重叠 / 不同」
//   fieldTrend(queries, fetcher)      OpenAlex 逐年发文数，只作参考
//   coverage(judged)                  列出的空白有没有出处
//   gate(value, extra)                汇总成 {pass, reasons}

const { sourceKey } = require('./source-link');

const DIMENSIONS = Object.freeze({
  novelty: '新颖性',
  significance: '重要性',
  feasibility: '可行性',
  scoop: '被抢先风险',
});
const PASS_SCORE = 3;      // 低于 3 分（即 1、2 分）不自动放行
const DISAGREE = 2;        // 两家同一项差 2 分及以上交给用户
const clean = (v, max = 600) => String(v == null ? '' : v).replace(/\s+/g, ' ').trim().slice(0, max);

const VALUE_PROMPT = '同时附 value：选题价值打分，各项 1～5 分（5 最好；3 表示证据不足、说不清），每项都要给出处，没有出处的高于 3 分会被按 3 分记：'
  + '{novelty:{score,reason,nearest:[{ref:"[编号]或已读材料链接",diff:"和本课题差在哪"}]},'
  + 'significance:{score,reason,refs:[]},feasibility:{score,reason,refs:[]},'
  + 'scoop:{score,reason,refs:[]},contribution:"一句话写本课题拟新增的贡献（不是目标原话）",collisionQueries:["2～3 条描述这个贡献的英文检索式"]}。'
  + 'novelty 的 nearest 列已读材料里最相近的 1～3 项，说清差别；找不到相近工作就说明查过什么，不要凭空说「无人做过」。'
  + 'significance 看谁需要它、解决后能改变什么，引用多或发表新都不等于重要。feasibility 结合用户本地资源与算力。'
  + 'scoop 5 分表示近期没看到同类工作在做，1 分表示已有人做过或几乎同时在做。宁可打低分说清楚，不为了往下走给高分。';

const CRITIC_VALUE_PROMPT = '请按顶会审稿人的口径先论证「这个题为什么可能不值得做」（没新意、不重要、做不成、已被抢先），再独立打分，'
  + '在 JSON 里附 value:{novelty:{score,reason},significance:{score,reason},feasibility:{score,reason},scoop:{score,reason}}，各 1～5 分，口径与研究负责人相同。'
  + '不要因为研究负责人说值得做就跟着打高分。';

function refIndex(ref, notes, items) {
  const text = clean(ref, 400);
  const num = text.match(/^\[?(\d+)\]?$/);
  if (num) {
    const n = notes[Number(num[1]) - 1];
    return n && !n.retracted && n.depth !== '未读到' ? { ref: '[' + num[1] + ']', title: n.title, link: n.link || '' } : null;
  }
  const link = text.match(/https?:\/\/\S+/)?.[0];
  if (!link) return null;
  const key = sourceKey(link);
  const note = notes.find(n => n.link && sourceKey(n.link) === key && !n.retracted && n.depth !== '未读到');
  if (note) return { ref: link, title: note.title, link: note.link };
  const item = items.find(i => i.link && sourceKey(i.link) === key && !i.retracted && (i.abstract || i.text));
  return item ? { ref: link, title: item.title, link: item.link } : null;
}
function score(value) {
  const n = Number(value);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : null;
}
// The lead's scores, each with sources this survey really read. A high score with no such source is kept at 3 and marked.
function parseValue(v, notes = [], items = []) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const key of Object.keys(DIMENSIONS)) {
    const d = v[key];
    const s = score(d?.score);
    if (!d || s == null) return null;
    const raw = key === 'novelty' ? (Array.isArray(d.nearest) ? d.nearest : []) : (Array.isArray(d.refs) ? d.refs : []);
    const refs = raw.map(r => {
      const found = refIndex(typeof r === 'object' && r ? r.ref : r, notes, items);
      return found ? { ...found, ...(key === 'novelty' ? { diff: clean(r?.diff, 300) } : {}) } : null;
    }).filter(Boolean).slice(0, 5);
    const unsupported = s > PASS_SCORE && !refs.length;
    out[key] = { score: unsupported ? PASS_SCORE : s, ...(unsupported ? { claimed: s, unsupported: true } : {}),
      reason: clean(d.reason), refs };
  }
  out.contribution = clean(v.contribution, 300);
  out.collisionQueries = (Array.isArray(v.collisionQueries) ? v.collisionQueries : [])
    .map(q => clean(q, 160)).filter(Boolean).slice(0, 3);
  return out;
}
function criticValue(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const out = {};
  for (const key of Object.keys(DIMENSIONS)) {
    const s = score(v[key]?.score);
    if (s == null) return null;
    out[key] = { score: s, reason: clean(v[key]?.reason) };
  }
  return out;
}

// 撞车检查：候选是按「贡献」不限年份查到的论文（只看摘要）加上研究负责人列的最近邻。
function collisionPrompt(contribution, candidates) {
  return ['请判断下面每篇材料是否已经做过「本课题拟新增的贡献」。只看材料里写明的内容，不要按标题猜。',
    '本课题拟新增的贡献：' + contribution, '',
    ...candidates.map((c, i) => '[' + (i + 1) + '] ' + c.title + '（' + (c.year || '?') + '）' + (c.link || '') + '\n  ' + clean(c.abstract || c.excerpt || '', 1200)), '',
    'relation：same（已经做了同样的事，本课题的贡献不再成立）、overlap（部分重叠，需要说清差别）、different（不同）。',
    '用 <<<COLLISION_JSON 和 COLLISION_JSON>>> 两行包住 JSON 数组 [{n,relation,reason:"一句话依据"}]，每篇一条。'].join('\n');
}
function parseCollision(text, candidates) {
  const m = String(text || '').match(/<<<COLLISION_JSON\s*([\s\S]+?)\s*COLLISION_JSON>>>/);
  if (!m) throw Error('撞车检查没有交回判断');
  const rows = JSON.parse(m[1]);
  if (!Array.isArray(rows)) throw Error('撞车检查的格式不对');
  return candidates.map((c, i) => {
    const r = rows.find(x => Number(x?.n) === i + 1);
    const relation = ['same', 'overlap', 'different'].includes(r?.relation) ? r.relation : 'unknown';
    return { title: clean(c.title, 300), link: c.link || '', year: c.year || null, relation, reason: clean(r?.reason, 300) };
  });
}
// The candidates to check: papers found for the contribution (any year), and the lead's own nearest works, each once.
function collisionCandidates(found, value, notes, max = 10) {
  const seen = new Set(), out = [];
  const add = p => {
    const key = sourceKey(p.link || '') || clean(p.title, 200).toLowerCase();
    if (!key || seen.has(key) || p.retracted) return;
    if (!clean(p.abstract || p.excerpt)) return;
    seen.add(key); out.push({ title: p.title, link: p.link || '', year: p.year || null, abstract: p.abstract || p.excerpt || '' });
  };
  for (const r of value?.novelty?.refs || []) {
    const n = notes.find(x => (x.link && r.link && sourceKey(x.link) === sourceKey(r.link)) || x.title === r.title);
    if (n) add(n);
  }
  for (const p of found || []) add(p);
  return out.slice(0, max);
}

// OpenAlex 按年份计数：近几个完整年份的发文数和最近一年相对前三年的变化。只作参考，不进放行判断。
async function fieldTrend(queries, fetcher, now = new Date()) {
  const year = now.getFullYear();
  const out = [];
  for (const q of (queries || []).filter(Boolean).slice(0, 2)) {
    try {
      const url = 'https://api.openalex.org/works?search=' + encodeURIComponent(q) + '&group_by=publication_year&per-page=200';
      const res = await fetcher(url, { headers: { Accept: 'application/json', 'User-Agent': 'Super-Agent' }, signal: AbortSignal.timeout(15000) });
      if (!res.ok) continue;
      const body = await res.json();
      const counts = Object.fromEntries((body.group_by || []).map(g => [String(g.key), Number(g.count) || 0]));
      const years = [year - 4, year - 3, year - 2, year - 1].map(y => ({ year: y, count: counts[y] || 0 }));
      const before = (years[0].count + years[1].count + years[2].count) / 3;
      out.push({ query: clean(q, 160), years, growth: before > 0 ? Math.round((years[3].count / before - 1) * 100) : null });
    } catch (error) {
      if (error?.name === 'AbortError' && !String(error.message).includes('timeout')) throw error;
    }
  }
  return out;
}
function trendText(trend) {
  if (!trend?.length) return '';
  return trend.map(t => '「' + t.query + '」逐年发文（OpenAlex）：' + t.years.map(y => y.year + ' 年 ' + y.count).join('，')
    + (t.growth == null ? '' : '；最近一年比前三年平均' + (t.growth >= 0 ? '多 ' : '少 ') + Math.abs(t.growth) + '%')).join('\n');
}

const CITED = /\[\d+\]|https?:\/\//;
function coverage(judged) {
  const gaps = Array.isArray(judged?.gaps) ? judged.gaps : [];
  const cited = gaps.filter(g => CITED.test(String(g))).length;
  return { gaps: gaps.length, cited };
}

function gate(value, { critic = null, collision = null, cover = null, verdict = 'worth' } = {}) {
  const reasons = [];
  if (!value) reasons.push('研究负责人没有交回价值评分');
  else {
    for (const [key, label] of Object.entries(DIMENSIONS)) {
      const s = value[key].score;
      if (s < PASS_SCORE) reasons.push(label + '只有 ' + s + ' 分：' + (value[key].reason || '没写理由'));
    }
    if (!value.novelty.refs.length) reasons.push('新颖性没有列出可核对的最相近工作');
    if (critic) for (const [key, label] of Object.entries(DIMENSIONS)) {
      const c = critic[key].score, l = value[key].score;
      if (c < PASS_SCORE) reasons.push('点评方给' + label + ' ' + c + ' 分：' + (critic[key].reason || '没写理由'));
      else if (Math.abs(c - l) >= DISAGREE) reasons.push('两家对' + label + '的评分差 ' + Math.abs(c - l) + ' 分（' + l + ' 对 ' + c + '）');
    }
  }
  const same = (collision?.rows || []).filter(r => r.relation === 'same');
  if (same.length) reasons.push('可能已有人做过：' + same.slice(0, 2).map(r => r.title + (r.year ? '（' + r.year + '）' : '')).join('；'));
  if (cover && cover.gaps > 0 && cover.cited === 0) reasons.push('列出的空白都没有出处支撑');
  if (verdict !== 'worth') reasons.push('研究负责人的结论不是「值得做」');
  return { pass: reasons.length === 0, reasons };
}

function valueMarkdown(field) {
  const v = field?.value;
  if (!v && !field?.valueGate) return '';
  const rows = v ? Object.entries(DIMENSIONS).map(([k, label]) => '| ' + label + ' | ' + v[k].score + (v[k].unsupported ? '（自评 ' + v[k].claimed + '，无出处按 3 分记）' : '')
    + ' | ' + (field.criticValue?.[k]?.score ?? '—') + ' | ' + String(v[k].reason || '').replace(/\|/g, '\\|')
    + (v[k].refs.length ? ' ' + v[k].refs.map(r => r.ref + (r.diff ? '（差别：' + r.diff + '）' : '')).join('、') : '') + ' |') : [];
  return ['## 选题价值评估', '',
    ...(v ? ['| 项 | 研究负责人 | 点评方 | 理由与出处 |', '|---|---|---|---|', ...rows, ''] : []),
    ...(v?.contribution ? ['拟新增的贡献：' + v.contribution, ''] : []),
    ...(field.collision?.rows?.length ? ['### 撞车检查（不限年份）', '',
      ...field.collision.rows.map(r => '- ' + ({ same: '已做过', overlap: '部分重叠', different: '不同', unknown: '未判断' })[r.relation] + ' · ' + r.title
        + (r.year ? '（' + r.year + '）' : '') + (r.reason ? ' · ' + r.reason : '') + (r.link ? ' · ' + r.link : '')), ''] : field.collision?.error ? ['撞车检查没做成：' + field.collision.error, ''] : []),
    ...(field.trend?.length ? ['### 方向热度（只作参考）', '', trendText(field.trend), ''] : []),
    field.valueGate?.pass ? '结论：价值关口通过。' : '结论：价值关口没通过，需要你决定：' + (field.valueGate?.reasons || []).join('；'), ''].join('\n');
}

module.exports = { DIMENSIONS, PASS_SCORE, DISAGREE, VALUE_PROMPT, CRITIC_VALUE_PROMPT, parseValue, criticValue, collisionPrompt, parseCollision,
  collisionCandidates, fieldTrend, trendText, coverage, gate, valueMarkdown };

'use strict';
// Three passes selected by the AI: screen broadly, read relevant sources, reconstruct only the pivotal ones.
const { words } = require('./research-method');
function block(text, tag) {
  const m = text.match(new RegExp('<<<' + tag + '\\s*([\\s\\S]*?)\\s*' + tag + '>>>'));
  if (!m) throw Error('阅读记录没有交回 ' + tag);
  return JSON.parse(m[1]);
}
function screen(text, papers) {
  const rows = block(text, 'READING_JSON');
  if (!Array.isArray(rows) || rows.length !== papers.length || new Set(rows.map(r => r?.n)).size !== papers.length)
    throw Error('初筛需要对每篇材料各记一次取舍');
  return papers.map((_, i) => {
    const row = rows.find(r => r?.n === i + 1);
    if (!row || !['read', 'reconstruct', 'defer', 'skip'].includes(row.action)) throw Error('阅读取舍的编号或行动不对');
    const overview = row.overview && typeof row.overview === 'object' && !Array.isArray(row.overview)
      ? Object.fromEntries(['category', 'context', 'correctness', 'contribution', 'clarity']
        .filter(k => row.overview[k] != null && (typeof row.overview[k] !== 'string' || row.overview[k].trim()))
        .map(k => [k, words(row.overview[k])]))
      : null;
    return { action: row.action, reason: words(row.reason),
      ...(overview && Object.keys(overview).length ? { overview } : {}) };
  });
}
async function readInPasses({ goal, papers, ai, study, summary, read, onRead, signal }) {
  if (!papers.length) return [];
  signal.throwIfAborted();
  let choices;
  try {
    choices = screen(await ai('先做第一遍鸟瞰，决定哪些值得精读、哪些是值得重构的核心论文，哪些暂缓或不相关。不要凑阅读数量，也不要因为没被引或发表早就丢弃。'
      + '没有摘要时可以读原文再判断。可按 5C 记类型、上下文、假设可信性、贡献、清晰度，只记看得到的内容，不确定或不适用就省略；初筛不是判真伪。\n课题：' + goal
      + '\n返回 <<<READING_JSON 和 READING_JSON>>> 包住数组 [{n,action:"read|reconstruct|defer|skip",reason,overview?:{category,context,correctness,contribution,clarity}}]。'
      + '\n' + JSON.stringify(papers.map((p, i) => ({ n: i + 1, title: p.title, year: p.year, abstract: p.abstract, link: p.link, retracted: p.retracted }))), '筛选资料'), papers);
  } catch (error) {
    if (signal.aborted || error?.name === 'AbortError') throw error;
    choices = papers.map(() => ({ action: 'read', reason: '初筛未按格式返回，直接精读原文' }));
  }
  const selected = papers.filter((_, i) => ['read', 'reconstruct'].includes(choices[i].action));
  const originals = new Map();
  const readNotes = await study({ goal, papers: selected, ai, read, onRead, signal,
    onSource: (paper, source) => originals.set(paper, source.text) });
  let at = 0;
  const notes = papers.map((p, i) => {
    const chosen = choices[i];
    const note = ['read', 'reconstruct'].includes(chosen.action) ? readNotes[at++] : { ...summary(p), depth: '未读到' };
    return { ...note, reading: { pass: note.excerpt ? 2 : 1, ...chosen } };
  });
  for (const [i, note] of notes.entries()) {
    if (note.reading.action !== 'reconstruct' || !note.excerpt) continue;
    signal.throwIfAborted();
    try {
      const raw = block(await ai('第三遍：只对这篇关键材料做思想上的重构，不运行实验，不声称已复现。'
        + '写清原研究的隐含假设、复现步骤、能区分竞争解释的检查、仍缺什么。无法从摘录得知的保持未知。'
        + '\n课题：' + goal + '\n材料：' + note.title + '\n实际读到的材料（' + note.depth + '）：\n' + String(originals.get(papers[i]) || '').slice(0, 16000)
        + '\n返回 <<<RECONSTRUCTION_JSON 和 RECONSTRUCTION_JSON>>> 包住 {assumptions,recipe,checks,gaps}，四项均为文字。', '精读核心论文'), 'RECONSTRUCTION_JSON');
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('思想重构格式不对');
      note.reading.reconstruction = Object.fromEntries(['assumptions', 'recipe', 'checks', 'gaps'].map(k => [k, words(raw[k])]));
      note.reading.pass = 3;
    } catch (error) {
      if (signal.aborted || error?.name === 'AbortError') throw error;
    }
  }
  return notes;
}
function readingText(note) {
  if (!note.reading) return '';
  const r = note.reading;
  const action = { read: '精读', reconstruct: '精读并重构', defer: '暂缓', skip: '略过' };
  const labels = { category: '类型', context: '研究背景', correctness: '假设依据', contribution: '贡献', clarity: '清晰度',
    assumptions: '前提', recipe: '复现思路', checks: '判别检查', gaps: '仍缺什么' };
  const detail = values => Object.entries(values).map(([k, v]) => labels[k] + '：' + v).join('；');
  return '\n  阅读取舍：' + action[r.action] + '；' + r.reason + '（第 ' + r.pass + ' 遍）'
    + (r.overview ? '\n  初筛笔记：' + detail(r.overview) : '')
    + (r.reconstruction ? '\n  思想重构（尚未实际复现）：' + detail(r.reconstruction) : '');
}
module.exports = { screen, readInPasses, readingText };

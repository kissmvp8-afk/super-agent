'use strict';
// 并行过程卡的数据（2026-12-23）：分几路同时做的活 → renderer/run-card.js 画的一份样子（格式见那边开头）。纯函数，只搬账上有的，
// 没有的就不写：没报来源数就没有来源数，结论里没标出处的理由就不连到哪一路。现在接了调研层；开发、写作、实验的蜂群后面接到这里。
//   survey(doc) -> run | null    doc：documents.js 里的调研文稿（field / fieldStopped、prismaSearch、prismaScreening）
// 只有一路，或者还没分工就结束了：null，照旧用步骤清单。
const { INDEX_NAMES } = require('./field-papers');

const SITES = { github_repos: 'GitHub 仓库', github_issues: 'GitHub 议题', github_awesome: 'GitHub 清单', github_datasets: 'GitHub 数据集', gitlab: 'GitLab',
  hf_models: 'Hugging Face 模型', hf_datasets: 'Hugging Face 数据集', hn: 'Hacker News', stackoverflow: 'Stack Overflow', reddit: 'Reddit', npm: 'npm', pypi: 'PyPI',
  crates: 'crates.io', uspto_patents: '美国专利', sec_edgar: 'SEC 公告', wikipedia: '维基百科', wikipedia_zh: '中文维基百科' };
const VERDICT = { worth: '值得做', pivot: '建议换个角度', drop: '不建议做' };
const clip = (v, n) => { const a = Array.from(String(v ?? '').replace(/\s+/g, ' ').trim()); return a.length > n ? a.slice(0, n - 1).join('') + '…' : a.join(''); };
const ms = date => { const n = Date.parse(date); return Number.isFinite(n) ? n : null; };

// One line per library or site, however many words were asked of it
function searched(events, names, busy) {
  const by = new Map();
  for (const e of events) {
    const name = names[e.database];
    if (!name) continue;
    const at = by.get(name) || { ok: false, n: 0, bad: 0 };
    if (e.status === 'searched' || e.status === 'cache') { at.ok = true; at.n += Number(e.retrieved) || 0; } else if (e.status === 'failed') at.bad += 1;
    by.set(name, at);
  }
  const rows = [...by].filter(([, v]) => v.ok || v.bad);
  const steps = rows.map(([name, v]) => (v.ok ? { id: name, icon: 'search', text: name + ' 找到 ' + v.n + ' 条', state: 'done' } : { id: name, icon: 'alert', text: name + ' 连不上', state: 'bad' }));
  if (busy) steps.push({ id: 'now', icon: 'search', text: rows.length ? '等其他几处返回' : '正在查', state: 'now' });
  return { steps, answered: rows.filter(([, v]) => v.ok).length, n: rows.reduce((s, [, v]) => s + v.n, 0) };
}

function survey(d) {
  const f = d?.field || d?.fieldStopped;
  if (d?.template !== 'survey' || !f || !f.startedAt || f.followup || f.offline) return null;
  const stopped = !d.field, finished = ['done', 'asked', 'stopped'].includes(f.status), failed = f.status === 'failed';
  const judging = f.stage === 'judge' || f.stage === 'collision', live = !stopped && !finished && !failed;
  const endedAt = live ? null : f.endedAt || f.at || null, stages = f.stages || {};
  const mine = e => { const at = ms(e.date); return at !== null && at >= f.startedAt && (!endedAt || at <= endedAt + 1000); };
  const events = (Array.isArray(d.prismaSearch) ? d.prismaSearch : []).filter(mine);
  const finding = live && f.stage === 'find', cut = stopped || failed, state = stage => (f.stage !== stage || finished ? 'done' : live ? 'busy' : 'dropped');   // cut short in the middle of it
  const lanes = [];
  const lane = (id, title, names, unit) => {
    const own = events.filter(e => names[e.database]);
    if (!own.length) return;
    const got = searched(own, names, finding), last = Math.max(...own.map(e => ms(e.date)));
    lanes.push({ id, title, state: !finding && !got.answered ? 'failed' : state('find'), startedAt: f.searchAt || f.startedAt, ...(finding ? {} : { endedAt: last }), steps: got.steps,
      ...(finding ? {} : { end: got.answered ? got.answered + ' 处' + unit + '，找到 ' + got.n + ' 条' : '都没连上' }) });
  };
  lane('papers', '查论文库', INDEX_NAMES, '论文库');
  lane('sites', '查代码、数据和讨论', Object.fromEntries(Object.entries(SITES).filter(([id]) => !INDEX_NAMES[id])), '网站');
  for (const t of Array.isArray(f.searchTeam) ? f.searchTeam : []) {
    if (!t?.provider) continue;
    const busy = live && t.status === 'working', words = Array.isArray(t.queries) ? t.queries : [];
    const st = busy ? 'busy' : t.dropped || (!busy && t.status === 'working') ? 'dropped' : t.status === 'failed' ? 'failed' : 'done';
    lanes.push({ id: 'ai:' + (t.name || t.provider), title: t.angle ? clip(t.angle, 40) : '联网搜', ai: t.provider, state: st, startedAt: t.startedAt || null,
      ...(busy ? { canDrop: true } : { endedAt: t.startedAt && Number.isFinite(t.elapsed) ? t.startedAt + t.elapsed : endedAt }),
      steps: (words.length ? words : ['这个课题']).slice(0, 6).map((q, i) => ({ id: 'q' + i, icon: 'web', text: '搜「' + clip(q, 48) + '」', state: busy ? 'now' : 'done' })),
      ...(busy ? {} : { end: st === 'done' ? '找到 ' + (t.count || 0) + ' 条' : st === 'dropped' ? (/没再等/.test(t.error || '') ? '太久没回，先放下了' : cut && t.status === 'working' ? '没查完就停了' : '先放下了') : '没搜成，用别的几路的结果' }) });
  }
  if (stages.read) {
    const busy = live && f.stage === 'read', notes = (Array.isArray(d.prismaScreening) ? d.prismaScreening : []).filter(mine).filter(n => n.depth && n.depth !== '未读到');
    const steps = notes.map((n, i) => ({ id: 'p' + i, icon: 'read', text: clip(n.title || n.source, 64), state: 'done' }));
    const read = f.read || 0;
    if (busy) steps.push({ id: 'now', icon: 'read', text: '在读原文，读完 ' + read + (f.total ? ' / ' + f.total : '') + ' 篇', state: 'now' });
    lanes.push({ id: 'read', title: '读论文', state: state('read'), startedAt: stages.read, ...(busy ? {} : { endedAt: stages.judge || endedAt || Date.now(), end: '读了 ' + read + ' 篇' + (f.fulltext ? '，' + f.fulltext + ' 篇是全文' : '') }), steps });
  }
  if (lanes.length < 2 && !(live && !judging)) return null;
  const refs = text => (/\[\d+\]/.test(text) && lanes.some(l => l.id === 'read') ? { lane: 'read' } : {});
  const points = [...(f.done || []).slice(0, 2), ...(f.gaps || []).slice(0, 2)].map(t => ({ text: clip(t, 160), ...refs(String(t)) }));
  if (f.suggestion && f.verdict === 'pivot') points.push({ text: '可以改成：' + clip(f.suggestion, 160) });
  return { key: 'survey:' + d.request + ':' + f.startedAt, request: d.request, icon: 'search', title: '调研', sub: '几路同时查', question: clip(d.goal, 120),
    split: '拆成 ' + lanes.length + ' 路同时查',
    state: stopped ? 'stopped' : failed ? 'failed' : finished ? 'done' : judging ? 'write' : lanes.length ? 'run' : 'plan',
    ...(live && judging ? { words: f.stage === 'collision' ? '在查有没有人做过' : '在判断值不值得做' } : {}),
    startedAt: f.startedAt, ...(endedAt ? { endedAt } : {}), unit: '来源', ...(Number.isFinite(f.found) ? { sources: f.found } : {}),
    ...(f.tokens ? { tokens: f.tokens } : {}), lanes, ...(finished ? { full: true } : {}),
    ...(finished && f.verdict ? { answer: { title: f.thin ? '证据不够' : VERDICT[f.verdict] || '结论', lead: clip(f.reason, 400), points } } : {}) };
}

module.exports = { survey };

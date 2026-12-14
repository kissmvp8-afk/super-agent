'use strict';

// Generates a self-contained, print-ready, privacy-sanitized HTML progress brief for any project/research floor
// so users can share group-meeting updates with advisors or teammates in one click.
const fs = require('node:fs');
const path = require('node:path');
const { figures, draw } = require('./paper-figures');

function escapeHtml(text) {
  return String(text ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function sanitizeText(text) {
  return String(text ?? '')
    // Mask local absolute paths (macOS, Linux, Windows)
    .replace(/(?:\/Users|\/home)\/[^\s'"`),;]+/g, '<本地路径>')
    .replace(/[A-Za-z]:\\Users\\[^\s'"`),;]+/g, '<本地路径>')
    // Mask common API keys / tokens
    .replace(/\b(?:sk-[A-Za-z0-9_-]{12,}|ghp_[A-Za-z0-9]{20,}|gho_[A-Za-z0-9]{20,}|AIza[A-Za-z0-9_-]{20,})\b/g, '<已脱敏密钥>')
    .trim();
}

const fmtNum = n => (typeof n !== 'number' || !Number.isFinite(n) ? '—' : Math.abs(n) >= 1000 ? String(Math.round(n)) : String(Number(n.toPrecision(4))));
const fmtOp = op => (op === '<=' ? '≤' : '≥');

function buildProgressBriefHtml({ projectName, floorName = '研究层', goal, state, survey = null, cycles = [], best = null, exportedAt = new Date() }) {
  const dateStr = exportedAt.toISOString().slice(0, 10);
  const title = sanitizeText(projectName || '项目进展');
  const cleanGoal = sanitizeText(goal || state?.goal || '');
  const thresholds = state?.roadmap?.thresholds || [];
  const rounds = (state?.rounds || []).filter(r => r && (r.data?.metrics || r.conclusion || r.plan));
  const bestRound = best != null ? rounds.find(r => r.n === best) : null;
  const statusLabel = state?.status === 'done' ? '已完成本层目标' : state?.running ? '实验进行中' : '阶段性进展';

  // Generate real measured SVG charts using paper-figures.js
  const expPayload = rounds.some(r => r.data?.metrics) ? [{
    name: floorName,
    thresholds,
    rounds: rounds.filter(r => r.data?.metrics).map(r => ({
      n: r.n,
      metrics: Object.fromEntries(Object.entries(r.data.metrics || {}).filter(([, v]) => Number.isFinite(v))),
      curves: r.data.curves || {},
    })),
  }] : [];
  const figs = expPayload.length ? figures(expPayload) : [];

  const thresholdRows = thresholds.map(t => {
    const measured = bestRound?.data?.metrics?.[t.key];
    const verdict = bestRound?.verdict?.find(v => v.key === t.key);
    const passed = verdict ? verdict.pass : (Number.isFinite(measured) ? (t.op === '<=' ? measured <= t.target : measured >= t.target) : null);
    const badge = passed === true ? '<span class="badge ok">已达标</span>' : passed === false ? '<span class="badge warn">未达标</span>' : '<span class="badge">待测</span>';
    return `<tr>
      <td>${escapeHtml(t.label || t.key)}</td>
      <td class="num">${escapeHtml(fmtOp(t.op) + ' ' + fmtNum(t.target) + (t.unit ? ' ' + t.unit : ''))}</td>
      <td class="num">${escapeHtml(fmtNum(measured) + (Number.isFinite(measured) && t.unit ? t.unit : ''))}</td>
      <td>${badge}</td>
    </tr>`;
  }).join('\n');

  const roundRows = rounds.map(r => {
    const vals = thresholds.map(t => `<td class="num">${escapeHtml(fmtNum(r.data?.metrics?.[t.key]))}</td>`).join('');
    const note = sanitizeText(r.conclusion?.text || r.plan?.what || r.title || '').slice(0, 140);
    const isBest = bestRound && r.n === bestRound.n;
    return `<tr${isBest ? ' class="best"' : ''}>
      <td>第 ${r.n} 轮${isBest ? ' <span class="badge ok">最优</span>' : ''}</td>
      <td>${escapeHtml(sanitizeText(r.title || '—'))}</td>
      ${vals}
      <td>${escapeHtml(note || '—')}</td>
    </tr>`;
  }).join('\n');

  const chartCards = figs.map(f => {
    const rendered = draw(f.series, f.target);
    return `<figure class="chart-card">
      <figcaption>${escapeHtml(sanitizeText(f.caption))}</figcaption>
      <div class="svg-wrap">${rendered.svg}</div>
    </figure>`;
  }).join('\n');

  const surveyHtml = survey ? `<section class="card">
    <div class="tag">前置调研结论</div>
    <p>${escapeHtml(sanitizeText(survey.chosen ? '推荐方向：' + survey.chosen + (survey.reason ? ' — ' + survey.reason : '') : survey.summary || ''))}</p>
    ${Array.isArray(survey.sources) && survey.sources.length ? `<ul class="sources">${survey.sources.slice(0, 10).map(s => `<li>${escapeHtml(sanitizeText(s))}</li>`).join('')}</ul>` : ''}
  </section>` : '';

  const cyclesHtml = cycles.length > 1 ? `<section class="card">
    <div class="tag">研究大循环路线</div>
    <ul class="cycle-list">${cycles.map(c => `<li><strong>第 ${c.n} 轮循环</strong>：包含第 ${c.rounds.join('、') || '—'} 轮${c.best ? '，最佳第 ' + c.best.round + ' 轮' : ''}${c.reason ? ' · ' + escapeHtml(sanitizeText(c.reason)) : ''}</li>`).join('')}</ul>
  </section>` : '';

  const reproHtml = (state?.roadmap?.train || bestRound?.trace) ? `<section class="card">
    <div class="tag">可复现记录（已自动脱敏路径与密钥）</div>
    <dl class="meta-grid">
      ${bestRound ? `<div><dt>最优轮次</dt><dd>第 ${bestRound.n} 轮 · ${escapeHtml(sanitizeText(bestRound.title || ''))}</dd></div>` : ''}
      ${bestRound?.trace?.commit ? `<div><dt>代码版本</dt><dd><code>${escapeHtml(String(bestRound.trace.commit).slice(0, 12))}</code></dd></div>` : ''}
      ${bestRound?.trace?.seed != null ? `<div><dt>随机种子</dt><dd>${escapeHtml(String(bestRound.trace.seed))}</dd></div>` : ''}
      ${state?.roadmap?.train ? `<div class="wide"><dt>训练命令</dt><dd><code>${escapeHtml(sanitizeText(state.roadmap.train))}</code></dd></div>` : ''}
      ${state?.roadmap?.eval ? `<div class="wide"><dt>评估命令</dt><dd><code>${escapeHtml(sanitizeText(state.roadmap.eval))}</code></dd></div>` : ''}
    </dl>
  </section>` : '';

  return `<!doctype html>
<html lang="zh-CN">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)} · 进展汇报 (${dateStr})</title>
<style>
  :root { --bg: #faf8f4; --panel: #ffffff; --text: #1f1d1a; --muted: #6e675e; --line: #e7e1d7; --accent: #b4532a; --ok: #2f6f4e; --ok-bg: #edf5f0; --warn-bg: #fbf0ea; }
  * { box-sizing: border-box; }
  body { margin: 0; padding: 32px 20px 56px; background: var(--bg); color: var(--text); font: 15px/1.68 -apple-system, BlinkMacSystemFont, "PingFang SC", "Noto Sans CJK SC", sans-serif; }
  main { max-width: 860px; margin: 0 auto; display: grid; gap: 18px; }
  header.hero { background: var(--panel); border: 1px solid var(--line); border-radius: 18px; padding: 24px 28px; }
  header.hero h1 { margin: 6px 0 8px; font: 600 24px/1.35 Georgia, "Songti SC", serif; }
  header.hero p { margin: 0; color: var(--muted); }
  .eyebrow { display: flex; justify-content: space-between; align-items: center; gap: 12px; font-size: 12.5px; color: var(--muted); }
  .card { background: var(--panel); border: 1px solid var(--line); border-radius: 16px; padding: 18px 22px; }
  .tag { font-size: 12px; font-weight: 600; color: var(--accent); letter-spacing: .04em; margin-bottom: 10px; }
  table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
  th, td { padding: 9px 10px; border-bottom: 1px solid var(--line); text-align: left; vertical-align: top; }
  th { font-weight: 600; color: var(--muted); font-size: 12.5px; }
  td.num, th.num { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; }
  tr.best { background: #f8fbf9; }
  .badge { display: inline-block; padding: 2px 8px; border-radius: 999px; font-size: 11.5px; background: #f2ede5; color: var(--muted); }
  .badge.ok { background: var(--ok-bg); color: var(--ok); font-weight: 600; }
  .badge.warn { background: var(--warn-bg); color: var(--accent); font-weight: 600; }
  .charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(320px, 1fr)); gap: 14px; }
  .chart-card { margin: 0; border: 1px solid var(--line); border-radius: 14px; padding: 12px 14px; background: var(--bg); }
  .chart-card figcaption { font-size: 12.5px; color: var(--muted); margin-bottom: 6px; }
  .svg-wrap svg { width: 100%; height: auto; display: block; }
  .sources, .cycle-list { margin: 8px 0 0; padding-left: 18px; color: var(--muted); font-size: 13.5px; }
  .meta-grid { margin: 0; display: grid; grid-template-columns: repeat(auto-fit, minmax(180px, 1fr)); gap: 10px 16px; }
  .meta-grid .wide { grid-column: 1 / -1; }
  .meta-grid dt { font-size: 12px; color: var(--muted); }
  .meta-grid dd { margin: 2px 0 0; font-size: 13.5px; overflow-wrap: anywhere; }
  code { font: 12.5px/1.5 ui-monospace, SFMono-Regular, Menlo, monospace; background: #f3efe8; padding: 2px 6px; border-radius: 6px; }
  footer { text-align: center; font-size: 12px; color: var(--muted); margin-top: 8px; }
  @media print { body { background: #fff; padding: 0; } .card, header.hero { break-inside: avoid; } }
</style>
</head>
<body>
<main>
  <header class="hero">
    <div class="eyebrow"><span>${escapeHtml(title)} · ${escapeHtml(sanitizeText(floorName))}</span><span>${escapeHtml(statusLabel)} · ${dateStr}</span></div>
    <h1>${escapeHtml(cleanGoal || title)}</h1>
    <p>共记录 ${rounds.length} 轮实验${bestRound ? ' · 当前最优：第 ' + bestRound.n + ' 轮（' + escapeHtml(sanitizeText(bestRound.title || '')) + '）' : ''}。</p>
  </header>
  ${surveyHtml}
  ${thresholds.length ? `<section class="card">
    <div class="tag">核心验收门槛对照</div>
    <table>
      <thead><tr><th>指标</th><th class="num">目标门槛</th><th class="num">最优实测</th><th>状态</th></tr></thead>
      <tbody>${thresholdRows}</tbody>
    </table>
  </section>` : ''}
  ${figs.length ? `<section class="card">
    <div class="tag">实测曲线与趋势</div>
    <div class="charts">${chartCards}</div>
  </section>` : ''}
  ${rounds.length ? `<section class="card">
    <div class="tag">每轮实测对比</div>
    <table>
      <thead><tr><th>轮次</th><th>尝试方向</th>${thresholds.map(t => `<th class="num">${escapeHtml(t.label || t.key)}</th>`).join('')}<th>结论摘录</th></tr></thead>
      <tbody>${roundRows}</tbody>
    </table>
  </section>` : ''}
  ${cyclesHtml}
  ${reproHtml}
  <footer>由 Super Agent 根据核准实测记录自动生成 · 可直接打印或另存为 PDF</footer>
</main>
</body>
</html>
`;
}

function writeProgressBrief(root, request, payload) {
  if (!/^[\w-]{1,80}$/.test(String(request || ''))) throw new Error('需求编号不对');
  const dir = path.join(root, request);
  fs.mkdirSync(dir, { recursive: true });
  const now = payload.exportedAt || new Date();
  const stamp = now.toISOString().slice(0, 10);
  const name = 'progress-brief-' + stamp + '.html';
  const file = path.join(dir, name);
  const html = buildProgressBriefHtml({ ...payload, exportedAt: now });
  fs.writeFileSync(file + '.tmp', html, 'utf8');
  fs.renameSync(file + '.tmp', file);
  return { file, name };
}

module.exports = { buildProgressBriefHtml, writeProgressBrief, sanitizeText, escapeHtml };

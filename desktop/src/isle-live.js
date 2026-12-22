'use strict';
// 灵动岛的微缩实况（2026-12-22 用户选的「平时：微缩实况」）：一条正在做的活，画成顶栏胶囊里那么小的一张图要用的几个数。
//   roomLive({ template, view, research, document }) -> null 或
//     { kind: 'curve', points: [数…], target, unit, label }   研究：训练正在出数就是这一轮的实时曲线，否则是每一轮的主指标
//     { kind: 'cells', done, total, doing }                   开发：一个模块一格
//     { kind: 'bars', parts: [0..1…] }                        写作：一章一条
//   forkOf(research) -> 等你选下一轮时的几条路 [{ title, what, stop }] 和推荐的那条（pending-cards.js 做成选项）
// 只出数和标题；命令、日志、机器地址不出现在这里（手机也读同一份简报，见 neighborhood.js）。
const { mainSeries } = require('./research-report');
const { readableName } = require('./metric-names');
const { training, thin } = require('./renderer/isle-figure');

const MAX_CELLS = 24;
const num = v => typeof v === 'number' && Number.isFinite(v);

function researchLive(state) {
  const now = state?.rounds?.at(-1);
  const running = now && now.step !== 'decided' ? training(now.run?.live?.series) : null;
  if (running) return { ...running, label: readableName(running.label) || running.label };
  const main = mainSeries(state);
  return main?.points.length ? { kind: 'curve', points: thin(main.points.map(p => p.v)), target: num(main.goal) ? main.goal : null, unit: main.unit, label: main.label } : null;
}

function buildLive(view) {
  const total = Math.min(MAX_CELLS, view?.total || 0);
  if (!total) return null;
  const doing = new Set((view.workerSteps || []).map(s => s.module).filter(m => m !== undefined && m !== null)).size;
  const done = Math.min(total, view.done || 0);
  return { kind: 'cells', done, total, doing: Math.min(doing, total - done) };
}

function writingLive(d) {
  const sections = d?.paper?.sections || [];
  if (!sections.length) return null;
  const at = d.paper.index || 0;
  return { kind: 'bars', parts: sections.slice(0, MAX_CELLS).map((c, i) => (d.status === 'done' || i < at ? 1 : i === at && c.body ? .5 : 0)) };
}

function roomLive({ template, view, research, document }) {
  if (template === 'research') return researchLive(research);
  if (template === 'writing' || template === 'survey') return writingLive(document);
  return buildLive(view);
}

function forkOf(state) {
  const r = state?.rounds?.at(-1), c = r?.step === 'decided' ? r.conclusion : null;
  if (!c?.options?.length) return null;
  return { options: c.options.slice(0, 4).map(o => ({ title: String(o.title || ''), what: String(o.what || ''), stop: Boolean(o.stop) })),
    recommended: Number.isInteger(c.recommended) ? c.recommended : null };
}

module.exports = { roomLive, forkOf };

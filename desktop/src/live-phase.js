'use strict';
// 一件活走到了哪一段（2026-12-22 用户要在 iPhone 灵动岛看进度，pushward.js）：只分几段大的，段一换才往手机推一次，
// 所以这里刻意不出百分比、模块数这种一直在变的数。
//   phaseOf({ template, view, research, document }) -> { step, total, labels, label } 或 null
//     step 从 1 数；total = labels.length；label 是这一段在灵动岛上说的一句（不含等你、卡住，那由简报里的 need 说）
//     step === total 就是做完了；stopped: true 是被停下的（研究层「暂停实验」）
// 只看账本里的几个状态字段，不看 AI 写的字。
const BUILD = ['规划', '开发', '验收', '完成'];
const RESEARCH = ['路线图', '实验', '收尾'];
const WRITING = ['准备', '写作', '复核', '交付'];

const at = (labels, step, label) => ({ step, total: labels.length, labels, label });

function buildPhase(view) {
  switch (view?.stage) {
    case 'applied': return at(BUILD, 4, '已交付');
    case 'finished': return at(BUILD, 3, '全部做完了，等你验收');
    case 'merge': return at(BUILD, 3, '在 GitHub 上等你合并');
    case 'working': return at(BUILD, 2, '在写代码');
    case 'approved': return at(BUILD, 1, '大纲已确认，准备开工');
    case 'outline': return at(BUILD, 1, '大纲写好了');
    case 'planning': return at(BUILD, 1, '在规划');
    default: return null;
  }
}

function researchPhase(state) {
  if (!state) return null;
  if (state.status === 'done') return at(RESEARCH, 3, '实验已结束');
  const rounds0 = Array.isArray(state.rounds) ? state.rounds : [];
  if (state.status === 'stopped') return { ...at(RESEARCH, rounds0.length ? 2 : 1, '实验已暂停'), stopped: true };
  const rounds = Array.isArray(state.rounds) ? state.rounds : [];
  if (!rounds.length) return at(RESEARCH, 1, '在准备实验路线图');
  const n = rounds.at(-1)?.n;
  return at(RESEARCH, 2, Number.isInteger(n) && n > 0 ? '在做第 ' + n + ' 轮实验' : '在跑基线');
}

function writingPhase(d) {
  if (!d) return null;
  if (d.status === 'done') return at(WRITING, 4, '已交付');
  if (d.step === 'review') return at(WRITING, 3, '在独立复核');
  if (Array.isArray(d.paper?.sections) && d.paper.sections.length) return at(WRITING, 2, '在写');
  return at(WRITING, 1, '在准备');
}

function phaseOf({ template, view, research, document }) {
  if (template === 'research') return researchPhase(research);
  if (template === 'writing' || template === 'survey') return writingPhase(document);
  return buildPhase(view);
}

module.exports = { phaseOf, BUILD, RESEARCH, WRITING };

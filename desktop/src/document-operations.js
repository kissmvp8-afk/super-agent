'use strict';
// What is done to a paper outside its own steps (an export, a check, a whole-paper review), in words: 过程卡 (run-lanes.js), the desktop
// board (collaboration.js) and the action that starts it (floor-actions.js) say it the same way.
const documentOperations = {
  'correct-evidence': '证据与图表核查',
  'confirm-evidence': '证据与图表核查',
  'figure-meta-update': '证据与图表核查',
  'ai-disclosure-update': 'AI 披露检查',
  'checklist-evaluate': '报告清单检查',
  'checklist-update': '报告清单检查',
  'checklist-export': '导出报告清单',
  'export-docx': '导出 Word 论文',
  'export-bibtex': '导出 BibTeX 书目',
  'export-overleaf': '生成 Overleaf 兼容包',
  'export-zip': '导出归档',
  'export-repro-zip': '导出可复现归档',
};
const reviews = { 'mock-review': '独立红队预审（Mock Review）', 'paper-review': '专家团整篇审稿' };
const operationName = step => documentOperations[step] || reviews[step] || '';

module.exports = { documentOperations, operationName };

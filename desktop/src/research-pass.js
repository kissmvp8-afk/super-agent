'use strict';
// Isolated Read-only Research Sub-pass (#25):
// For larger existing projects (>= MIN_FILES_FOR_RESEARCH files) on a module's first round, runs a fast, read-only
// exploration pass on a throwaway snapshot and returns only a bounded <= 1,500-char brief to the writer so huge
// file reads never pollute the main coding context.

const fs = require('node:fs');
const path = require('node:path');

const RESEARCH_START = '<<<RESEARCH_BRIEF';
const RESEARCH_END = 'RESEARCH_BRIEF>>>';
const MIN_FILES_FOR_RESEARCH = 25;
const MAX_RESEARCH_BRIEF_CHARS = 1500;
const SKIP_DIRS = new Set(['.git', 'node_modules', '.venv', 'venv', '__pycache__', 'dist', 'build', 'target']);

function countProjectFiles(folder, limit = MIN_FILES_FOR_RESEARCH + 5) {
  if (!folder || typeof folder !== 'string' || !fs.existsSync(folder)) return 0;
  let count = 0;
  function walk(dir, depth) {
    if (count >= limit || depth > 4) return;
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (count >= limit) return;
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name) || e.isSymbolicLink()) continue;
      const full = path.join(dir, e.name);
      if (e.isDirectory()) walk(full, depth + 1);
      else count += 1;
    }
  }
  walk(folder, 0);
  return count;
}

function shouldRunResearch({ projectFileCount = 0, round = 1 } = {}) {
  return Number(projectFileCount) >= MIN_FILES_FOR_RESEARCH && Number(round) === 1;
}

function buildResearchPrompt({ moduleName, moduleFolder, taskSummary }) {
  return [
    '你是一个只读代码调研助手（隔离上下文，不要修改、创建或删除任何文件）。',
    `接下来写代码的主力 AI 要开发模块「${moduleName || '未命名模块'}」` + (moduleFolder ? `（目标目录：modules/${moduleFolder}/）` : '') + '。',
    '任务简介：\n' + String(taskSummary || '').slice(0, 1200),
    '请快速浏览当前代码库，只提炼写代码时最关键的事实（总字数不超过 1200 字）：',
    '1. 涉及的现有关键文件路径与职责；',
    '2. 必须遵守的现有接口、数据结构或命名约定；',
    '3. 容易踩坑的依赖、调用方或边界条件。',
    `请把精简调研简报放在下面两行标记之间（不要粘贴整段大文件源码）：\n${RESEARCH_START}\n（简报正文）\n${RESEARCH_END}`,
  ].join('\n\n');
}

function parseResearchBrief(output) {
  const text = String(output || '');
  const s = text.lastIndexOf(RESEARCH_START);
  const e = s >= 0 ? text.indexOf(RESEARCH_END, s + RESEARCH_START.length) : -1;
  const raw = s >= 0 && e > s ? text.slice(s + RESEARCH_START.length, e).trim() : text.trim();
  if (!raw) return '';
  return raw.slice(0, MAX_RESEARCH_BRIEF_CHARS);
}

module.exports = {
  RESEARCH_START,
  RESEARCH_END,
  MIN_FILES_FOR_RESEARCH,
  MAX_RESEARCH_BRIEF_CHARS,
  countProjectFiles,
  shouldRunResearch,
  buildResearchPrompt,
  parseResearchBrief,
};

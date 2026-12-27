'use strict';
// AI 用的工具叫什么，全软件一份（2026-12-26）：「实时动态」的数由主进程算（collaboration.js），页面兜底（collab-stream.js）和「执行回放」
// （swarm-figures.js）自己画，以前三处各写一张表，同一个动作叫法不一样。改叫法、加工具只改这里。
// 两端共用：页面用 window.ToolWords，主进程 require。
(function (root) {
  const WORDS = Object.freeze({
    read: '读文件', edit: '改代码', multiedit: '批量改代码', write: '写文件',
    bash: '跑命令', shell: '跑命令', exec: '跑命令',
    websearch: '联网检索', web_search: '联网检索', search: '搜索', webfetch: '读网页', fetch: '读网页',
    grep: '搜代码', glob: '找文件', agent: '子任务', task: '子任务', todowrite: '更新清单',
  });
  const OTHER = '其他工具';
  const wordOf = name => { const key = String(name || '').toLowerCase(); return Object.hasOwn(WORDS, key) ? WORDS[key] : OTHER; };
  const api = Object.freeze({ WORDS, OTHER, wordOf });
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.ToolWords = api;
})(typeof window !== 'undefined' ? window : globalThis);

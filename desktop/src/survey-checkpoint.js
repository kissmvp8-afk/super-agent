'use strict';
// 调研「判断值不值得做」的存档：查到读到的材料和研究负责人交回的原话先落盘，这一步后面出错时重试接着用，
// 不再从头搜索、也不再让 AI 重写一遍（2026-12-23 实测：判断写了 11 分钟，格式检查退回后全丢了）。
// 目标、构题、深度研究或篇数设置变了就不算同一次；判断收下后由调用方清掉。
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const { writeStateJson } = require('./state-json');
const KEEP_MS = 24 * 60 * 60 * 1000;

function open(dataDir, request, inputs, { now = Date.now } = {}) {
  const file = path.join(dataDir, 'documents', request + '-判断存档.json');
  const key = createHash('sha256').update(JSON.stringify(inputs)).digest('hex');
  let state = null;
  try {
    const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (saved?.key === key && saved.gathered && now() - saved.at < KEEP_MS) state = saved;
  } catch { /* 没有存档或读不出来：照常从头做 */ }
  const write = () => {   // 存不下不影响这一次调研
    try { fs.mkdirSync(path.dirname(file), { recursive: true }); writeStateJson(file, state); } catch { /* best-effort */ }
  };
  return {
    gathered: () => (state ? JSON.parse(JSON.stringify(state.gathered)) : null),   // 副本：后面几轮补查会往里加
    answer: provider => (state?.answer?.provider === provider ? state.answer.text : null),
    saveGathered(gathered) { state = { key, at: now(), gathered: JSON.parse(JSON.stringify(gathered)) }; write(); },
    saveAnswer(provider, text) { if (state) { state.answer = { provider, text: String(text || '') }; write(); } },
    clear() { state = null; try { fs.rmSync(file, { force: true }); } catch { /* best-effort */ } },
  };
}

module.exports = { open, KEEP_MS };

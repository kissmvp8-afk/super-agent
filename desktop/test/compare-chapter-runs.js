'use strict';
// Read-only local comparison. Never print IDs, document content, prompts or failure details.
const fs = require('node:fs');
const path = require('node:path');
const { Usage } = require('../src/usage');
const { chapterAuthors } = require('../src/paper');
const { canonical } = require('../src/providers');

function compare(dir, requests) {
  const usage = new Usage(path.join(dir, 'usage.json'));
  return requests.map((id, index) => {
    if (!/^[a-zA-Z0-9_-]{1,80}$/.test(id)) throw new Error('需求编号不对');
    let state;
    try {
      state = JSON.parse(fs.readFileSync(path.join(dir, 'documents', id + '.json'), 'utf8'));
    } catch { throw new Error('第 ' + (index + 1) + ' 份分章记录无法读取'); }
    const { sections, run } = state?.paper || {};
    if (state?.request !== id || !Array.isArray(sections) || !Number.isFinite(run?.at))
      throw new Error('第 ' + (index + 1) + ' 份记录没有可用的分章时间');
    // Window only the latest pass. An older accepted chapter skipped during a revision earns no new credit.
    const end = Number.isFinite(run.endedAt) ? run.endedAt : Infinity;
    const used = usage.forRequest(id, run.at, end);
    let touched = 0, signed = 0, redrafts = 0, rechecks = 0;
    for (const c of sections) {
      const calls = (c.aiCalls || []).filter(call => call.at >= run.at && call.at <= end);
      if (!calls.length) continue;
      touched++;
      const reviews = calls.filter(call => call.step === 'review').length;
      redrafts += Math.max(0, calls.filter(call => call.step === 'draft').length - 1);
      rechecks += Math.max(0, reviews - 1);
      if (reviews && c.author && c.reviewer && !chapterAuthors(c).includes(canonical(c.reviewer)) &&
          c.reviewPass === true && c.proofIdentity && c.proofIdentity === c.proof?.identity && !c.expertProblems?.length) signed++;
    }
    return {
      run: index + 1, completed: end !== Infinity, elapsedMs: end === Infinity ? null : end - run.at,
      touched, signed, redrafts, rechecks, calls: used?.runs ?? null, failed: used?.failed ?? null,
      serviceMs: used?.ms ?? null, activeMs: used?.activeMs ?? null,
      promptChars: used?.promptChars ?? null, promptCounted: used?.promptCounted ?? 0,
      tokens: used?.counted ? used.tokens : null, counted: used?.counted ?? 0,
      tokenCost: used?.tokenCost ?? null, costCounted: used?.costCounted ?? 0,
    };
  });
}

if (require.main === module) {
  const [dir, ...requests] = process.argv.slice(2);
  try {
    if (!dir || !requests.length) throw new Error('用法为 node desktop/test/compare-chapter-runs.js 数据目录 需求编号 [另一需求编号]');
    console.table(compare(dir, requests));
    console.log('按输入顺序列出各需求最近一轮分章。null 表示未知。费用仅涵盖有价格记录的调用，覆盖次数见 costCounted。');
  } catch (error) { console.error(error.message); process.exitCode = 1; }
}
module.exports = { compare };

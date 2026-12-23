'use strict';
// 论文真实页数（2026-12-23，用户选「按 PDF 真实页数判断，超页自动精简」）：排版时在正文结尾和每张图里写一个记号，xelatex 把它
// 实际落在第几页写进日志，这里读出来。正文算到附录、参考文献和 AI 使用声明之前。只有投稿超页会直接退稿的会议才自动精简，
// 其余刊会照旧只提醒。AI 只改写指定的章节，改完照常由另一家独立复核；没改成就用回原来的正文，不耽误交付。
const HARD = Object.freeze({ neurips: 9, icml: 8, iclr: 9, cvpr: 8 });
const ROUNDS = 2, MOST = 0.35, SMALL = 300;
const MARK = '\\write-1{SA-BODY-END \\thepage}';

const words = (text) => {
  const t = String(text || '').replace(/\{\{F\d+\}\}|\[\[S\d+\]\]/g, ' ');
  return (t.match(/[\u4e00-\u9fff]/g) || []).length + (t.replace(/[\u4e00-\u9fff]/g, ' ').match(/[A-Za-z0-9]+/g) || []).length;
};
// Where the body ends in the log: the last mark, a figure pushed past the last paragraph included. Null without marks.
function read(log) {
  const at = [...String(log || '').matchAll(/^SA-BODY-END (\d+)\s*$/gm)].map((m) => Number(m[1]));
  return at.length ? Math.max(...at) : null;
}
// The count that can be trusted: not when the venue's class was missing and the general one stood in for it.
function measured(p, bundle) {
  if (!bundle?.pdf || !Number.isInteger(bundle.bodyPages) || (bundle.problems || []).some((x) => x.kind === 'missing-file')) return null;
  return { format: p.format, body: bundle.bodyPages };
}
const over = (p) => (p.pages?.format === p.format && Object.hasOwn(HARD, p.format) ? Math.max(0, p.pages.body - HARD[p.format]) : 0);

// Which chapters to shorten and to how many words: the longest first, none by more than a third; never the abstract, the
// conclusion or an appendix.
function plan(p, skip = () => false) {
  const pages = over(p);
  if (!pages) return [];
  const list = p.sections.map((c, i) => ({ i, c, n: words(c.body) }));
  const total = list.reduce((sum, x) => sum + x.n, 0);
  let cut = Math.ceil((total / p.pages.body) * pages * 1.2);   // figures and tables stay, so the text gives a little more
  const out = [];
  for (const x of list.filter(({ c, n }) => n >= SMALL && !skip(c) && !/^(?:附录|appendix)/i.test(String(c.title).trim())).sort((a, b) => b.n - a.n)) {
    if (cut <= 0) break;
    const less = Math.min(cut, Math.floor(x.n * MOST));
    cut -= less;
    out.push({ index: x.i, from: x.n, to: x.n - less,
      note: 'PDF 正文现在有 ' + p.pages.body + ' 页，目标刊会最多 ' + HARD[p.format] + ' 页。把本章从约 ' + x.n + ' 字精简到约 ' + (x.n - less) +
        ' 字：合并重复的话，删去套话和次要细节。主要结果、局限说明、{{F编号}} 实测数字和 [[S编号]] 引用都要保留，不改变任何结论。' });
  }
  return out;
}

module.exports = { HARD, ROUNDS, MARK, words, read, measured, over, plan };

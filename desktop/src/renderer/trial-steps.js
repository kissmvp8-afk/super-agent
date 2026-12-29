'use strict';
(function (root) {
  function describe(step) {
    if (step.op === 'fill') return '在「' + step.target + '」填入「' + step.value + '」';
    if (step.op === 'click') return '点「' + step.target + '」';
    if (step.op === 'reload') return '刷新页面';
    if (step.op === 'gone') return '没有「' + step.text + '」';
    return '看到「' + step.text + '」';
  }
  function counterexample(item) {
    const steps = (item && (item.steps || item.short) || []).map(describe).join(' → ');
    const shrunk = item && item.before && item.steps && item.before.length > item.steps.length
      ? '（由 ' + item.before.length + ' 步缩到 ' + item.steps.length + ' 步）' : '';
    return '反例 · 最短复现：' + steps + shrunk;
  }
  if (typeof module === 'object' && module.exports) module.exports = { describe, counterexample };
  else root.TrialSteps = { describe, counterexample };
})(globalThis);

'use strict';
(function (root) {
  function describe(step) {
    if (step.op === 'fill') return '在「' + step.target + '」填入「' + step.value + '」';
    if (step.op === 'click') return '点「' + step.target + '」';
    if (step.op === 'reload') return '刷新页面';
    return '看到「' + step.text + '」';
  }
  if (typeof module === 'object' && module.exports) module.exports = { describe };
  else root.TrialSteps = { describe };
})(globalThis);

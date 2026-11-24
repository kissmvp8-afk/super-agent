'use strict';
// What the AIs did, in a line a person reads at a glance (2026-11-24, after T3 Code's folded activity): instead of the programs' raw
// output, "写了 3 次 · 检查了 2 次 · 改了 12 个文件" and the last few steps in one sentence each. The raw output stays one click away.
// Pure functions, no page access: the page (app.js) uses them as window.Activity; the tests require this file.
(root => {
  const SHOWN = 3;

  function short(text, n = 16) {
    const s = String(text || '').replace(/\s+/g, ' ').trim();
    return s.length > n ? s.slice(0, n - 1) + '…' : s;
  }

  // One finished step in one sentence. who: the AI's name (or the role's).
  function sentence(step, module, who) {
    const name = '「' + short(module.name) + '」';
    const files = step.file_count ? '，改了 ' + step.file_count + ' 个文件' : '';
    if (step.outcome === 'stopped') return name + '这一步停下了，改动没有保留';
    if (step.outcome === 'failed') return who + ' 在' + name + '上没做成';
    if (step.kind === 'write') {
      if (step.outcome === 'changes') return who + ' 写' + name + '时动了别的模块，退回重写';
      return who + (step.round > 1 ? ' 按意见改好了' : ' 写好了') + name + files;
    }
    if (step.kind === 'review') return who + ' 检查了' + name + (step.outcome === 'changes' ? '：有要改的地方，退回重写' : '：通过');
    return who + ' 处理了' + name + files;
  }

  // work: the work state (modules with their steps); nameOf(providerId) → the AI's name.
  // Returns {headline, lines: [{text, bad}] newest first, trouble} or null when nothing has finished yet.
  function summary(work, nameOf = id => id) {
    const done = [];
    for (const m of (work && work.modules) || []) {
      for (const st of m.steps || []) if (st.outcome && st.finished_at) done.push({ st, m });
    }
    if (!done.length) return null;
    done.sort((a, b) => b.st.finished_at - a.st.finished_at || b.st.step_no - a.st.step_no);
    let writes = 0, reviews = 0, files = 0, others = 0;
    for (const { st } of done) {
      if (st.outcome === 'stopped' || st.outcome === 'failed') continue;
      if (st.kind === 'write') { writes++; if (st.outcome === 'ok') files += st.file_count || 0; }
      else if (st.kind === 'review') reviews++;
      else others++;
    }
    const parts = [];
    if (writes) parts.push('写了 ' + writes + ' 次');
    if (reviews) parts.push('检查了 ' + reviews + ' 次');
    if (others) parts.push('其他 ' + others + ' 步');
    if (files) parts.push('改了 ' + files + ' 个文件');
    const lines = done.slice(0, SHOWN).map(({ st, m }) => ({
      text: sentence(st, m, st.role || nameOf(st.provider) || 'AI'),
      bad: st.outcome === 'failed' || st.outcome === 'stopped',
    }));
    const trouble = ((work && work.modules) || []).some(m => m.state === 'failed') || lines[0].bad;
    return { headline: parts.length ? '到现在：' + parts.join(' · ') : '到现在还没有做成的步骤', lines, trouble };
  }

  const api = { summary, sentence };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.Activity = api;
})(typeof window === 'object' ? window : globalThis);

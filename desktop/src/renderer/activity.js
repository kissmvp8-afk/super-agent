'use strict';
// Plain-Chinese live activity summary for the work view (works in both browser via window.Activity and Node tests via require).
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.Activity = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  function elapsedWords(seconds) {
    if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds < 0) return '';
    const s = Math.floor(seconds);
    if (s < 60) return s + ' 秒';
    const m = Math.floor(s / 60);
    const rem = s % 60;
    if (m < 60) return rem ? m + ' 分 ' + rem + ' 秒' : m + ' 分';
    const h = Math.floor(m / 60);
    const rm = m % 60;
    return rm ? h + ' 小时 ' + rm + ' 分' : h + ' 小时';
  }

  function stepOutcomeLabel(st) {
    if (st.outcome === 'ok') return st.kind === 'review' ? '检查通过' : '写好了';
    if (st.outcome === 'changes') return '退回修改';
    if (st.outcome === 'failed') return '没完成';
    if (st.outcome === 'stopped') return '已停下';
    return '进行中';
  }

  function shortLine(text, max = 56) {
    if (!text) return '';
    const first = String(text).split('\n')[0].trim();
    return first.length > max ? first.slice(0, max - 1) + '…' : first;
  }

  function summary(workState, { providerName = id => String(id || ''), now = Date.now() / 1000 } = {}) {
    if (!workState || !Array.isArray(workState.modules)) {
      return { headline: '', running: [], recent: [], trouble: [], doneCount: 0, totalCount: 0, runningCount: 0 };
    }
    const modules = workState.modules;
    const totalCount = modules.length;
    const doneCount = modules.filter(m => m.done).length;
    const runs = Array.isArray(workState.runs) && workState.runs.length
      ? workState.runs : (workState.running ? [workState.running] : []);

    const running = runs.map(r => {
      const m = modules[r.module];
      const who = providerName(r.provider);
      const verb = r.kind === 'review' ? '检查' : '写';
      const modName = m ? m.name : '模块 ' + (r.module + 1);
      const elapsed = typeof r.started_at === 'number' ? elapsedWords(Math.max(0, now - r.started_at)) : '';
      const stage = m && m.stage ? m.stage : (who + ' 正在' + verb + '「' + modName + '」');
      return {
        module: r.module, name: modName, provider: r.provider, who, kind: r.kind,
        startedAt: typeof r.started_at === 'number' ? r.started_at : null,
        elapsed, text: stage,
      };
    });

    const trouble = [];
    for (const m of modules) {
      if (m.state === 'accepting') {
        trouble.push({ module: m.index, name: m.name, kind: 'accepting', text: '等你验收' });
      } else if (m.state === 'failed') {
        trouble.push({ module: m.index, name: m.name, kind: 'failed', text: shortLine(m.question || m.reason || '需要你看一下', 64) });
      }
    }

    const recentSteps = [];
    for (const m of modules) {
      for (const st of m.steps || []) {
        if (!st.finished_at) continue;
        recentSteps.push({
          module: m.index, name: m.name, step: st.step_no, kind: st.kind, outcome: st.outcome,
          who: providerName(st.provider), role: st.role || null,
          fileCount: typeof st.file_count === 'number' ? st.file_count : 0,
          duration: typeof st.started_at === 'number' ? elapsedWords(Math.max(0, st.finished_at - st.started_at)) : '',
          finishedAt: st.finished_at,
          badge: stepOutcomeLabel(st),
          summary: shortLine(st.summary, 64),
        });
      }
    }
    recentSteps.sort((a, b) => b.finishedAt - a.finishedAt || b.step - a.step);
    const recent = recentSteps.slice(0, 4);

    let headline = '';
    if (workState.applied) {
      headline = '全部 ' + totalCount + ' 个模块已放进项目文件夹';
    } else if (workState.finished) {
      headline = '全部 ' + totalCount + ' 个模块已做好，等你确认放进项目';
    } else if (running.length > 1) {
      headline = running.length + ' 家 AI 并行推进中 · 已完成 ' + doneCount + ' / ' + totalCount + ' 个模块';
    } else if (running.length === 1) {
      headline = running[0].text + ' · 已完成 ' + doneCount + ' / ' + totalCount + ' 个模块';
    } else if (trouble.length) {
      const first = trouble[0];
      headline = (first.kind === 'accepting' ? '「' + first.name + '」等你验收' : '「' + first.name + '」需要你看一下')
        + (trouble.length > 1 ? '（共 ' + trouble.length + ' 项待处理）' : '');
    } else {
      headline = '已完成 ' + doneCount + ' / ' + totalCount + ' 个模块';
    }

    return { headline, running, recent, trouble, doneCount, totalCount, runningCount: running.length };
  }

  return { elapsedWords, summary, stepOutcomeLabel };
});

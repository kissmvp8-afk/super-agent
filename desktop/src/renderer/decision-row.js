'use strict';
// 一条「等你拿主意」能不能就地拍板（decidable），和它就地的那排按钮（decisionRow）。「待你处理」列表、各层对话里要补一句的
// 递单、稿子页的「跨层待办」都用它，点了什么交给 app.js 的 decideOnBoard。样式在 floor-steps.css（.city-decide）。2026-12-26 从旧 3D 小区的 neighborhood.js 拆出来。
window.DecisionRow = (() => {
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const button = (cls, text, fn) => {
    const el = node('button', cls, text); el.type = 'button'; el.addEventListener('click', fn); return el;
  };
  // What can be decided right on the board (and in 待你处理): a pivot, a review split, a paper's sentences (phone), an expert draft,
  // a lost training run, a 递单 for this floor, a joint training plan, redoing a floor's synthesis, reopening a floor (computer). The rest open where they are
  // dealt with (attention.js says where).
  function decidable(it, phone = false) {
    return it.kind === 'pivot' || it.kind === 'field-verdict' || it.kind === 'paper-left' || it.kind === 'review-split' || it.kind === 'expert-draft' || it.kind === 'ticket' || it.kind === 'joint-plan'
      || it.kind === 'synthesis'
      || (phone && it.kind === 'paper-proof') || (!phone && it.kind === 'reopen')
      || (it.kind === 'patrol' && it.patrol === 'train' && Boolean(it.request));
  }
  function decisionRow(it, onDecide) {
    const row = node('div', 'city-decide');
    const busy = on => { for (const x of row.querySelectorAll('button, input')) x.disabled = on; };
    const pick = (label, value, main) => button('city-decide-btn' + (main ? ' main' : ''), label, async () => {
      busy(true);
      try { await onDecide(it, typeof value === 'function' ? value() : value); } catch { busy(false); }
    });
    // 会审中断、还没有建议时（continueOnly），只能照原样继续
    if (it.kind === 'pivot') row.append(...(it.continueOnly ? [pick('先照原样继续', false, true)] : [pick('同意回头', true, true), pick('先照原样继续', false)]));
    else if (it.kind === 'paper-proof') {
      for (const issue of (it.issues || []).slice(0, 3)) row.append(node('p', '', issue));
      row.append(pick('这几句我看过，没问题', true, true));
    } else if (it.kind === 'paper-left') row.append(pick('按这些再改一轮', true, true), pick('就这样，不改了', false));
    else if (it.kind === 'field-verdict') row.append(pick(it.verdict === 'pivot' ? '按新角度继续' : it.verdict === 'mixed' ? '按各自的结论继续' : '还是继续做', true, true), pick('先不做了', false));
    else if (it.kind === 'expert-draft') row.append(pick('留下', true, true), pick('放弃草稿', false));
    else if (it.kind === 'patrol' && it.patrol === 'train') row.append(pick('停下本轮止损', 'stop', false));
    else if (it.kind === 'ticket') {
      if (it.needsMaterial) {
        const say = node('input', 'city-decide-input');
        say.placeholder = '输入开放全文链接，或补充检索词'; say.maxLength = 400; say.setAttribute('aria-label', '补充文献链接或说明');
        const submit = pick('补充后继续', () => ({ approve: true, detail: say.value }), true);
        submit.disabled = true; say.addEventListener('input', () => { submit.disabled = !say.value.trim(); });
        row.append(say);
        if (typeof window !== 'undefined' && window.superAgent?.importFloorMaterial) {
          const uploadBtn = button('city-decide-btn main', '导入本地文献并继续', async () => {
            busy(true);
            try {
              const res = await window.superAgent.importFloorMaterial({ project: it.project });
              if (!res || res.canceled || !res.relPath) { busy(false); return; }
              if (res.note) window.Isle.say(document.getElementById('isle'), res.note);
              await onDecide(it, { approve: true, files: [res.relPath], detail: say.value });
            } catch { busy(false); }
          });
          row.append(uploadBtn);
        }
        row.append(submit, pick('不做', { approve: false }));
      } else if (it.needsDetail) {   // the order has no steps yet: one line of what to do and where the result goes, then it is planned
        const say = node('input', 'city-decide-input');
        say.placeholder = '补一句：做到什么程度、结果放哪'; say.maxLength = 400; say.setAttribute('aria-label', '补充这张递单');
        const go = pick('补充后去做', () => ({ approve: true, detail: say.value }), true);
        go.disabled = true; say.addEventListener('input', () => { go.disabled = !say.value.trim(); });
        row.append(say, go, pick('不做', { approve: false }));
      } else row.append(pick('同意，去做', { approve: true }, true), pick('不做', { approve: false }));
    } else if (it.kind === 'joint-plan') row.append(pick('同意联合训练', true, true), pick('先不', false));
    else if (it.kind === 'synthesis') row.append(pick('重做综合', true, true));
    else if (it.kind === 'reopen') row.append(pick('批准重开这一层', true, true), pick('暂不重开', false));
    else {
      const a = it.plannerBy || 'Claude', c = it.criticBy || 'Gemini';
      if (it.planner) row.append(node('p', '', a + '：' + it.planner));
      if (it.critic) row.append(node('p', '', c + '：' + it.critic));
      row.append(pick('听 ' + a + ' 的', 'planner', true), pick('听 ' + c + ' 的', 'critic'));
    }
    return row;
  }
  return { decidable, decisionRow };
})();

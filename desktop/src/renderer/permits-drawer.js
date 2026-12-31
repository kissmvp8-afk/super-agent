'use strict';
// 控制室里的「要不要你点头」：展示生效批准、自动放行习惯、红线与额度限流（页面只可撤销或请求扩围，永不越过原生对话框直接授权）。

window.createPermitsDrawer = function ({
  ui, api, el, button, dayTime, plainError,
  getRequest, refreshHeader, showToast, openMemory = null,
}) {
  const DECISION_WORDS = { approved: '同意', denied: '拒绝', auto: '自动放行', revoked: '撤销' };
  let permitsView = null;
  const shortFolder = folder => (folder ? folder.split(/[\\/]/).filter(Boolean).pop() || folder : '所有项目');

  async function loadPermits() {
    ui.permitsError.textContent = '';
    try { permitsView = await api.permitsList(); } catch (error) { ui.permitsError.textContent = plainError(error); return; }
    renderPermits();
  }

  async function permitAct(action) {
    ui.permitsError.textContent = '';
    try { permitsView = await action(); renderPermits(); } catch (error) { ui.permitsError.textContent = plainError(error); }
    await refreshHeader().catch(() => {});
  }

  // Each thing the app does on its own is a switch that is on; turning it off takes the permission back. A switch cannot be turned on
  // here: only a real approval in the chat can do that (chat-ask.js), so what always asks has words instead of a switch.
  function line(id, name, note, control, cls = '') {
    const row = el('div', 'permit' + cls);
    row.dataset.id = id;   // the same row when the list is drawn anew: one switched off leaves, the others slide up
    const words = el('div', 'what');
    words.append(el('div', 'name', name));
    if (note) words.append(el('div', 'sub', note));
    row.append(words, control);
    return row;
  }
  function offSwitch(label, take) {
    const box = document.createElement('input');
    box.type = 'checkbox'; box.setAttribute('role', 'switch'); box.checked = true;
    box.setAttribute('aria-label', label); box.title = label;
    box.addEventListener('change', () => { box.disabled = true; permitAct(take); });
    return box;
  }

  function renderPermits() {
    const v = permitsView;
    if (!v) return;
    const parts = [];
    for (const p of v.permits) {
      const item = p.request && getRequest(p.request);
      parts.push(line('permit ' + p.id, p.words + ' · ' + shortFolder(p.folder), (item ? item.text.slice(0, 30) + ' · ' : '') + (p.until ? '到 ' + dayTime(p.until) : '到这条需求做完'),
        offSwitch('撤销「' + p.words + '」', () => api.revokePermit(p.id))));
    }
    for (const r of v.rules) {
      const row = line('rule ' + r.id, r.words + ' · ' + (r.folder ? shortFolder(r.folder) : '所有项目'), r.uses ? '替你点过 ' + r.uses + ' 次头' : '学到于 ' + dayTime(r.createdAt),
        offSwitch('不再自动放行「' + r.words + '」', () => api.revokeRule(r.id)), ' low');
      if (r.folder) row.querySelector('.what').append(button('所有项目都这样', 'link', () => permitAct(() => api.widenRule(r.id))));
      parts.push(row);
    }
    for (const l of v.learnable.filter(l => l.streaks && !v.rules.some(r => r.category === l.category))) {
      const pips = el('span', 'permit-pips');
      pips.title = '同一个项目里连着同意 ' + v.learnAfter + ' 次，以后就不再问';
      const n = Math.min(v.learnAfter, l.count || 1);
      for (let i = 0; i < v.learnAfter; i++) pips.append(el('i', i < n ? 'on' : ''));
      parts.push(line('learn ' + l.category, l.words, '正在学你的习惯', pips));
    }
    const limited = v.throttle.filter(t => t.throttled || v.lifts.some(l => l.provider === t.provider));
    for (const t of limited) {
      const lift = v.lifts.find(l => l.provider === t.provider);
      parts.push(line('throttle ' + t.provider, t.name + ' 省着用', t.throttled ? '额度剩 ' + Math.round(t.left) + '%，一次只做一步' : '已放开，到 ' + dayTime(lift.until),
        t.throttled ? button('放开', 'secondary', () => permitAct(() => api.liftThrottle(t.provider)))
          : button('恢复', 'secondary', () => permitAct(() => api.restoreThrottle(t.provider)))));
    }
    parts.push(line('red', v.red.map(r => r.words).join('、'), '', el('em', 'always', '每次都问你'), ' red'));

    if (v.log.length) {
      const past = document.createElement('details');
      past.className = 'permit-past';
      past.dataset.id = 'past';
      const log = el('ul', 'permit-log');
      for (const entry of v.log.slice(0, 50)) {
        const li = el('li', entry.decision);
        li.append(el('time', '', dayTime(entry.at)), el('span', '', entry.words + (entry.folder ? ' · ' + shortFolder(entry.folder) : '')), el('b', '', DECISION_WORDS[entry.decision] || entry.decision));
        log.append(li);
      }
      past.append(el('summary', '', '最近的记录'), log);
      past.open = Boolean(ui.permitsBody.querySelector('.permit-past')?.open);
      parts.push(past);
    }
    ui.permitsBody.replaceChildren(...parts);
  }

  api.onPermitsChanged(payload => {
    if (!ui.settings.hidden) loadPermits();
    if (payload && payload.quietThrottle) {
      const q = payload.quietThrottle;
      showToast(q.name + ' 额度剩 ' + q.left + '%，已静默限流为一次一步，其他 AI 照常并行');
    }
  });

  return { loadPermits };
};

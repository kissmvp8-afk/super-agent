'use strict';
// 授权记录抽屉：展示生效批准、自动放行习惯、红线与额度限流（页面只可撤销或请求扩围，永不越过原生对话框直接授权）。

window.createPermitsDrawer = function ({
  ui, api, el, button, glide, dayTime, plainError,
  getRequest, closeOver, refreshHeader, showToast,
}) {
  const DECISION_WORDS = { approved: '同意', denied: '拒绝', auto: '自动放行', revoked: '撤销' };
  let permitsView = null;
  const shortFolder = folder => (folder ? folder.split(/[\\/]/).filter(Boolean).pop() || folder : '所有项目');

  async function openPermits() {
    glide(ui.permits, true);
    await loadPermits();
  }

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

  function renderPermits() {
    const v = permitsView;
    if (!v) return;
    const parts = [];
    const section = (title, note) => { parts.push(el('h3', null, title)); if (note) parts.push(el('div', 'note', note)); };

    section('批准过的开工', '在批准的范围内继续做不会再问你。撤销后，正在做的那一步做完就停下。');
    if (!v.permits.length) parts.push(el('div', 'muted', '现在没有还在生效的批准。'));
    for (const p of v.permits) {
      const row = el('div', 'permit');
      const item = p.request && getRequest(p.request);
      row.append(
        el('div', 'name', p.words + ' · ' + shortFolder(p.folder)),
        el('div', 'note', (item ? '需求：' + item.text.slice(0, 30) + ' · ' : '') + '批准于 ' + dayTime(p.createdAt)
          + (p.until ? ' · 到 ' + dayTime(p.until) : ' · 到这条需求做完')),
        button('撤销', 'secondary', () => permitAct(() => api.revokePermit(p.id))),
      );
      parts.push(row);
    }

    section('按你的习惯自动放行', '同一个项目里连续同意 ' + v.learnAfter + ' 次的低风险操作，以后自动放行；30 天没用到会自己失效。拒绝一次就会取消。');
    if (!v.rules.length) parts.push(el('div', 'muted', '还没有学到的习惯。'));
    for (const r of v.rules) {
      const row = el('div', 'permit low');
      row.append(
        el('div', 'name', r.words + ' · ' + (r.folder ? shortFolder(r.folder) : '所有项目')),
        el('div', 'note', '学到于 ' + dayTime(r.createdAt) + (r.uses ? ' · 已自动放行 ' + r.uses + ' 次' : '')
          + (r.lastUsedAt ? ' · 上次 ' + dayTime(r.lastUsedAt) : '')),
      );
      const actions = el('div', 'actions');
      if (r.folder) actions.append(button('所有项目都这样', 'secondary', () => permitAct(() => api.widenRule(r.id))));
      actions.append(button('撤销', 'secondary', () => permitAct(() => api.revokeRule(r.id))));
      row.append(actions);
      parts.push(row);
    }
    const learning = v.learnable.filter(l => l.streaks && !v.rules.some(r => r.category === l.category));
    for (const l of learning) parts.push(el('div', 'note', '正在学习：「' + l.words + '」'));

    section('始终问你', '这些操作每一次都会单独问你，不会被任何批准范围或习惯覆盖。');
    const red = el('ul', 'crit');
    for (const r of v.red) red.append(el('li', 'permit red', r.words));
    parts.push(red);

    section('额度限流', '某个 AI 的额度剩不到一半时，它一次只做一步（不会停下），其他 AI 照常同时做。你可以手动解除，到额度刷新为止。');
    if (!v.throttle.length) parts.push(el('div', 'muted', '没有能读到额度的 AI。'));
    for (const t of v.throttle) {
      const row = el('div', 'permit' + (t.throttled ? ' red' : ''));
      const lift = v.lifts.find(l => l.provider === t.provider);
      row.append(
        el('div', 'name', t.name),
        el('div', 'note', t.throttled ? '已限流：额度剩 ' + Math.round(t.left) + '%，一次只做一步'
          : lift ? '你已解除限流，到 ' + dayTime(lift.until) + (t.low ? '（额度剩 ' + Math.round(t.left) + '%）' : '')
            : t.low ? '额度剩 ' + Math.round(t.left) + '%' : '额度充足，不限流'),
      );
      if (t.throttled) row.append(button('解除限流', 'secondary', () => permitAct(() => api.liftThrottle(t.provider))));
      else if (lift) row.append(button('恢复限流', 'secondary', () => permitAct(() => api.restoreThrottle(t.provider))));
      parts.push(row);
    }

    section('最近的记录');
    const log = el('ul', 'permit-log');
    for (const entry of v.log.slice(0, 50)) {
      log.append(el('li', null, dayTime(entry.at) + ' · ' + (DECISION_WORDS[entry.decision] || entry.decision) + ' · ' + entry.words
        + (entry.folder ? ' · ' + shortFolder(entry.folder) : '')));
    }
    if (!v.log.length) log.append(el('li', 'muted', '还没有记录。'));
    parts.push(log);
    ui.permitsBody.replaceChildren(...parts);
  }

  ui.permitsButton.addEventListener('click', () => { closeOver(); openPermits(); });
  ui.permitsClose.addEventListener('click', () => glide(ui.permits, false));
  api.onPermitsChanged(payload => {
    if (!ui.permits.hidden) loadPermits();
    if (payload && payload.quietThrottle) {
      const q = payload.quietThrottle;
      showToast(q.name + ' 额度剩 ' + q.left + '%，已静默限流为一次一步，其他 AI 照常并行');
    }
  });

  return { openPermits, loadPermits };
};

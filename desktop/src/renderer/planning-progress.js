'use strict';

window.PlanningDisplay = (() => {
  const names = { survey: '调研层', research: '研究层', writing: '写作层', planning: '大纲规划' };
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text != null) el.textContent = text;
    return el;
  };
  const seconds = (since, now) => Math.max(0, Math.floor((now - since) / 1000));
  function elapsed(since, now) {
    const s = seconds(since, now);
    return [Math.floor(s / 60), s % 60].map((n) => String(n).padStart(2, '0')).join(':');
  }
  function clocks(root = document, now = Date.now()) {
    for (const el of root.querySelectorAll('[data-progress-since]')) {
      const beat = el.dataset.heartbeat;
      el.textContent =
        (el.dataset.observed ? '已观察 ' : '已耗时 ') +
        elapsed(Number(el.dataset.progressSince), now) +
        (beat ? ' · 最近输出 ' + seconds(Number(beat), now) + ' 秒前' : '');
      if (beat) el.parentElement.querySelector('.progress-slow').hidden = seconds(Number(beat), now) <= 35;
    }
  }
  function outline(root, p) {
    root.hidden = !p;
    if (!p) {
      root.replaceChildren();
      return;
    }
    const steps = node('ol', 'plan-timeline');
    const labels = ['准备', p.kind === 'critique' ? '点评' : p.kind === 'refine' ? '细化' : '起草', '会审', '保存'];
    labels.forEach((label, index) => {
      const n = index + 1,
        skipped = n === 3 && p.kind === 'critique';
      const status = skipped ? 'skipped' : n === p.stepIndex ? 'current' : n < p.stepIndex ? 'done' : 'pending';
      const li = node('li', 'plan-step ' + status);
      if (status === 'current') li.setAttribute('aria-current', 'step');
      const title = label + (status === 'current' && p.providerName ? ' · ' + p.providerName : '');
      li.append(
        node('span', 'plan-dot', { done: '✓', current: '●', pending: '○', skipped: '–' }[status]),
        node('span', '', title)
      );
      li.setAttribute(
        'aria-label',
        title + '，' + { done: '已完成', current: '进行中', pending: '待进行', skipped: '单独点评无需会审' }[status]
      );
      steps.append(li);
    });
    const detail = node('div', 'plan-summary', p.summary);
    const time = node('span', 'progress-clock');
    time.dataset.progressSince = p.startedAt;
    time.dataset.heartbeat = p.lastActivityAt;
    const slow = node('span', 'progress-slow', '模型正在深度思考或响应偏慢，可继续等待或点击取消');
    slow.hidden = true;
    const meta = node('div', 'plan-time');
    meta.append(time, slow);
    root.replaceChildren(steps, detail, meta);
    clocks(root);
  }
  function hub(root, rows, onOpen) {
    root.hidden = !rows.length;
    root.replaceChildren();
    if (!rows.length) return;
    root.append(node('h3', '', '正在推进'));
    if (root.dataset.research === 'true') {
      const pipe = node('div', 'research-pipeline');
      for (const type of ['survey', 'research', 'writing']) {
        if (pipe.childElementCount) pipe.append(node('span', 'pipe-arrow', ' → '));
        const active = rows.some((r) => r.template === type);
        const layer = node('span', active ? 'active' : '', names[type]);
        if (active) layer.setAttribute('aria-label', names[type] + '，活跃');
        pipe.append(layer);
      }
      root.append(pipe);
    }
    for (const row of rows) {
      const line = node('div', 'progress-row');
      line.append(
        node('b', '', names[row.template]),
        node('span', '', row.name),
        node('span', 'progress-index', '第 ' + row.stepIndex + '/' + row.stepTotal + ' 步')
      );
      if (row.providerName) line.append(node('span', '', row.providerName));
      if (row.state !== 'doing')
        line.append(node('span', 'progress-status', row.state === 'wait' ? '等你拍板' : '需要处理'));
      const since = row.since ?? row.observedAt;
      if (since != null) {
        const time = node('span', 'progress-clock');
        time.dataset.progressSince = since;
        if (row.since == null) time.dataset.observed = '1';
        line.append(time);
      }
      const open = node('button', 'link', row.template === 'planning' ? '查看大纲' : '查看楼层');
      open.type = 'button';
      open.addEventListener('click', () => onOpen(row));
      line.append(open);
      if (row.substep || row.basis) {
        const detail = node('div', 'progress-detail');
        if (row.substep) detail.append(node('span', 'progress-substep', row.substep));
        if (row.basis) detail.append(node('span', 'progress-basis', row.basis));
        line.append(detail);
      }
      root.append(line);
    }
    clocks(root);
  }
  return { outline, hub, clocks };
})();

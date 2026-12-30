'use strict';

(() => {
  const states = { doing: '进行中', wait: '等你处理', stuck: '受阻', pending: '等回单', todo: '待开始', done: '已完成', paused: '已暂停' };
  const tickets = { asked: '已提出', accepted: '已接单', running: '办理中', done: '已回交', declined: '已拒绝' };
  const task = (f, room) => {
    const data = room.collaboration || {};
    const plan = data.plan || (f.steps?.request === room.id ? f.steps : null);
    const steps = plan?.steps || [];
    const current = steps.find(s => s.state !== 'done');
    const calls = data.calls || [];
    const reviewing = data.review?.status === 'running';
    const state = room.need?.kind === 'stuck' || room.state === 'failed' || (!data.waiting && current?.state === 'stuck') ? 'stuck'
      : data.waiting ? 'pending' : room.need ? 'wait' : reviewing || calls.length ? 'doing' : room.done ? 'done'
      : room.paused || plan?.title?.includes('已暂停') ? 'paused' : current?.state || (room.running ? 'doing' : 'todo');
    const group = ['wait', 'stuck'].includes(state) ? 'attention' : state === 'doing' ? 'active' : state;
    const summary = data.waiting || room.need?.words || (reviewing && '专家团正在审稿') || (data.waitingSlot && '等待空闲训练机') || calls[0]?.task || (f.state === 'shell' ? '等待本层启动' :
      room.done ? '任务已完成' : current?.progressLabel || current?.name || room.words || states[state]);
    return { f, room, data, plan, steps, calls, state, group, summary,
      title: room.direction || data.title || room.text || plan?.title || f.name };
  };

  const dataBranches = data => data.review?.branches || data.search || [];
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  }
  function button(cls, text, id, click, pressed) {
    const b = el('button', cls, text);
    b.type = 'button';
    b.dataset.focus = id;
    if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', click);
    return b;
  }
  // What was written down about one task besides its steps: who divided it how, the plan's review, the science records, how you rated
  // it, the slips and hand-overs. The 成果与执行 pane (artifacts-pane.js) folds it under the steps. Nothing written: nothing drawn.
  function record(panel, item, { nameOf, rate = null, floors = [], threads = [], automatic = false }) {
    const { room, f, data, steps } = item;
    const who = a => a.machine ? '训练机' : [a.provider ? nameOf(a.provider) || a.provider : '本机', a.model].filter(Boolean).join(' · ');
    const heading = text => panel.append(el('h3', '', text));
    const facts = (name, value, warn = false) => {
      const line = el('div', 'co-fact' + (warn ? ' co-warn' : ''));
      line.append(el('span', '', name), el('span', '', value));
      panel.append(line);
    };
    // Each branch, its comments and its hand-over are on the 任务关系 figure above; only the gathering step is written out.
    const branches = dataBranches(data);
    if (branches.length) {
      const review = data.review;
      if (review) {
        const editor = review.editor;
        const action = review.status === 'stale' ? '稿件已更新，本次意见未采用' :
          review.status === 'unavailable' ? '本次审稿未完成' :
          editor.status === 'returned' ? '已汇总意见' : editor.status === 'working' ? '正在汇总意见' :
          review.status === 'completed' ? '由软件合并意见，无总分' : '等待审稿意见';
        facts('责任编辑', [editor.previous && (nameOf(editor.previous) || editor.previous) + ' 未交回', editor.provider && who(editor), action].filter(Boolean).join(' → '));
      } else facts('交回调研层', '线索数按核验和去重前统计，不能当作已读论文数。');
    }
    if (data.order) {
      const o = data.order;
      const status = ({ ready: '待执行', working: '执行中', waiting: '暂停', done: '已交回' })[o.status];
      heading('最近执行单 · ' + [o.planner, o.runner].filter(Boolean).map(id => nameOf(id) || id).join(' → ') + ' · ' + status);
      for (const [i, step] of o.steps.entries()) facts('第 ' + (i + 1) + ' 步' + (step.done ? ' ✓' : ''), step.action + ' → ' + step.result);
    }
    if (data.debate) {
      const { planner, critic, self, items } = data.debate;
      heading('路线图会审 · ' + (self ? '同一模型自查' : (nameOf(critic) || critic) + ' → ' + (nameOf(planner) || planner)));
      for (const x of items) {
        const box = el('details', 'co-thread');
        box.dataset.thread = 'review-' + x.point;
        box.append(el('summary', '', (x.stance === 'agree' ? '同意' : x.reply === 'adopt' ? '采纳修改' : '保留原案') + ' · ' + x.point),
          el('p', '', '点评 · ' + x.reason), el('p', '', '负责人 · ' + x.replyReason));
        panel.append(box);
      }
    }
    if (data.work?.length) {
      heading('分工与产出');
      for (const a of data.work) facts(a.label, [who(a), a.detail].filter(Boolean).join(' ｜ '));
    } else if (!steps.some(s => s.output) && room.team?.some(a => !a.working)) {
      heading('已安排或参与过');
      for (const a of room.team.filter(a => !a.working)) facts(a.job, who(a));
    }
    if (data.checks?.length) {
      panel.append(el('h3', '', '科研记录'));
      for (const a of data.checks) facts(a.name, a.detail, a.warn);
    }
    if (rate && data.ratings?.length) {
      panel.append(el('h3', '', '这次的成果好用吗？'));
      panel.append(el('p', 'co-meta', '只记在本机，重复点选可撤回。' + (automatic ? '同类评价满 3 次后可影响下次派活。' : '在「设置 → 团队 → 规划由谁做」选择「按我的评价自动分配」后生效。') + '各项目合计看顶栏「排行榜 → 研究实测」。'));
      for (const a of data.ratings) {
        const box = el('div', 'co-rating');
        const line = el('div', 'co-line');
        line.append(el('b', '', a.label + ' · ' + who(a)));
        for (const [vote, label] of [['success', '满意'], ['failure', '需改进']]) {
          line.append(button('co-vote', label, a.key + vote, async () => {
            const buttons = line.querySelectorAll('button');
            buttons.forEach(b => { b.disabled = true; });
            try { await rate(room.id, a.key, a.vote === vote ? 'unknown' : vote); }
            finally { buttons.forEach(b => { b.disabled = false; }); }
          }, a.vote === vote));
        }
        box.append(line, el('span', 'co-meta', a.total ? '近 90 天 · ' + a.total + ' 次评价，' + a.positive + ' 次满意' : '近 90 天还没有评价'));
        if (a.reason) box.append(el('p', 'co-meta', '派活时的依据 · ' + a.reason));
        panel.append(box);
      }
    }
    const byId = id => floors.find(x => x.id === id)?.name || '其他楼层';
    const messages = threads.filter(t => t.floor === f.id).reverse();
    const hasHandoff = messages.length || f.handoff || room.affects?.length;
    if (f.tickets?.length || hasHandoff) panel.append(el('h3', '', '本层协作与交接'));
    for (const link of room.affects || []) {
      const other = f.rooms.find(r => r.id === link.room);
      if (other) facts('影响 ' + (other.direction || other.text), link.why);
    }
    for (const t of [...(f.tickets || [])].reverse()) {
      facts(byId(t.from) + ' → ' + byId(t.to), (t.needsUser ? '等你处理' : tickets[t.status] || '待核对') + ' · ' + t.text, t.needsUser);
    }
    if (f.handoff) facts('交接摘要', f.handoff);
    for (const t of messages) {
      const box = el('details', 'co-thread');
      box.dataset.thread = t.id;
      box.append(el('summary', '', t.title + ' · ' + t.lines.length + ' 条'));
      for (const line of t.lines) box.append(el('p', '', line.who + (line.to ? ' → ' + line.to : '') + ' · ' + [line.tone, line.text].filter(Boolean).join(' ｜ ')));
      panel.append(box);
    }
  }
  if (typeof module !== 'undefined') module.exports = { task, record };
  if (typeof window !== 'undefined') window.Collaboration = { task, record };
})();

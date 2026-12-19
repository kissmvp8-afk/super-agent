'use strict';

(() => {
  const states = { doing: '进行中', wait: '等你处理', stuck: '受阻', pending: '等回单', todo: '待开始', done: '已完成', paused: '已暂停' };
  const filters = { all: '全部', active: '进行中', attention: '需处理', pending: '等回单', done: '已完成' };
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
      title: room.direction || room.text || plan?.title || f.name };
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
  function mount(host, { nameOf, open, rate, samples }) {
    let folder, floors, threads, automatic, selected, filter = 'all', signature;
    const who = a => a.machine ? '训练机' : [a.provider ? nameOf(a.provider) || a.provider : '本机', a.model].filter(Boolean).join(' · ');
    const figures = window.SwarmFigures.create({ who, open, samples });
    const badge = state => el('span', 'co-badge co-' + state, states[state]);
    function row(item) {
      const { title, state, room, steps, summary, calls } = item;
      const b = button('co-row', null, 'room-' + room.id, () => { selected = room.id; draw(true); }, selected === room.id);
      const head = el('span', 'co-line');
      head.append(el('b', '', title), badge(state));
      b.append(head, el('span', 'co-summary', summary));
      if (steps.length && item.data.review?.status !== 'running') {
        const bar = el('span', 'co-bar');
        bar.setAttribute('aria-label', '清单已完成 ' + steps.filter(s => s.state === 'done').length + ' / ' + steps.length);
        const waitingAt = item.data.waiting && steps.find(s => s.state !== 'done');
        steps.forEach(s => bar.append(el('i', 'co-' + (s === waitingAt ? 'pending' : s.state))));
        b.append(bar);
      }
      const children = dataBranches(item.data);
      if (children.length) b.append(el('span', 'co-meta', '子任务 ' + children.length + ' · ' +
        children.filter(a => a.status === 'working').length + ' 项执行中 · ' + children.filter(a => a.status === 'returned').length + ' 项已交回'));
      else if (calls.length) b.append(el('span', 'co-meta', calls.length + ' 项运行中 · ' + calls.map(a => who(a)).join('、')));
      return b;
    }
    function detail(item, panel) {
      const { room, title, f, data, plan, steps, calls, state, summary } = item;
      const head = el('div', 'co-line');
      head.append(el('span', 'co-meta', [f.level + 'F ' + f.name, plan?.title].filter(Boolean).join('  /  ')));
      if (f.state !== 'shell') head.append(button('co-open', state === 'wait' || state === 'stuck' ? '去处理 ↗' : '打开任务 ↗', 'open', () => open(room.id)));
      panel.append(head, el('h2', '', title));
      const lead = el('div', 'co-lead');
      lead.append(badge(state), el('span', '', data.waiting || room.need?.words || (data.waitingSlot || calls.length || data.review?.status === 'running' ? summary : room.done ? room.summary || summary : plan?.lead || summary)));
      panel.append(lead);
      figures.show(panel, item, floors);
      const section = text => panel.append(el('h3', '', text));
      const facts = (name, value, warn = false) => {
        const line = el('div', 'co-fact' + (warn ? ' co-warn' : ''));
        line.append(el('span', '', name), el('span', '', value));
        panel.append(line);
      };
      const branches = dataBranches(data);
      if (branches.length) {
        const review = data.review;
        const returned = branches.filter(a => a.status === 'returned').length;
        section((review ? '专家团审稿' : '各家 AI 最近一次检索') + ' · ' + returned + ' / ' + branches.length + ' 项交回');
        const tree = el('div', 'co-tree');
        for (const branch of branches) {
          const node = el('div', 'co-branch co-' + branch.status);
          const label = ({ working: '执行中', queued: '排队', returned: '已交回', failed: '未交回' })[branch.status];
          const head = el('div', 'co-line');
          head.append(el('b', '', branch.name), el('span', '', label));
          const from = branch.previous ? (nameOf(branch.previous) || branch.previous) + ' 未交回 → ' : '';
          const count = Number.isInteger(branch.count) ? branch.count + (review ? ' 条意见' : ' 条线索') : '';
          const elapsed = Number.isFinite(branch.elapsed) ? (branch.elapsed < 1000 ? '不到 1 秒' : Math.ceil(branch.elapsed / 1000) + ' 秒')
            : branch.startedAt ? new Date(branch.startedAt).toLocaleTimeString('zh-CN') + ' 开始' : '';
          const live = branch.status === 'working' && calls.find(a => a.provider === branch.provider && a.task.endsWith(branch.name));
          node.append(head, el('span', 'co-meta', from + who(live || branch)));
          if (count || elapsed) node.append(el('div', 'co-meta', [count, elapsed].filter(Boolean).join(' · ')));
          if (branch.focus || branch.summary) {
            const more = el('details', 'co-more');
            more.dataset.thread = 'branch-' + branch.name;
            more.append(el('summary', '', branch.summary ? '查看意见' : '查看分工'), el('p', '', branch.summary || branch.focus));
            node.append(more);
          }
          tree.append(node);
        }
        panel.append(tree);
        if (review) {
          const editor = review.editor;
          const action = review.status === 'stale' ? '稿件已更新，本次意见未采用' :
            review.status === 'unavailable' ? '本次审稿未完成' :
            editor.status === 'returned' ? '已汇总意见' : editor.status === 'working' ? '正在汇总意见' :
            review.status === 'completed' ? '由软件合并意见，无总分' : '等待审稿意见';
          facts('责任编辑', [editor.previous && (nameOf(editor.previous) || editor.previous) + ' 未交回', editor.provider && who(editor), action].filter(Boolean).join(' → '));
        } else facts('交回调研层', '线索数按核验和去重前统计，不能当作已读论文数。');
      }
      if (calls.length && data.review?.status !== 'running') {
        section('正在执行 · ' + calls.length);
        for (const a of calls) facts(a.task, who(a) + (a.startedAt ? ' · ' + new Date(a.startedAt).toLocaleTimeString('zh-CN') + ' 开始' : ''));
      }
      if (steps.length) {
        section('执行步骤');
        const list = el('ol', 'co-steps');
        const current = steps.find(s => s.state !== 'done');
        steps.forEach((s, i) => {
          const status = data.waiting && s === current ? 'pending' : s.state;
          const line = el('li', 'co-' + status);
          const text = s.progressLabel && !s.progressLabel.includes(s.name) ? s.name + ' · ' + s.progressLabel : s.name;
          const elapsed = Number.isFinite(s.took) ? ' · ' + Math.ceil(s.took / 1000) + ' 秒' : '';
          const description = el('span', '', text);
          if (s.output) description.append(el('span', 'co-meta', [who(s.output), s.output.detail].filter(Boolean).join(' ｜ ')));
          line.append(el('span', 'co-num', status === 'done' ? '✓' : i + 1), description, el('small', '', states[status] + elapsed));
          list.append(line);
        });
        panel.append(list);
      }
      if (data.order) {
        const o = data.order;
        const status = ({ ready: '待执行', working: '执行中', waiting: '暂停', done: '已交回' })[o.status];
        section('最近执行单 · ' + [o.planner, o.runner].filter(Boolean).map(id => nameOf(id) || id).join(' → ') + ' · ' + status);
        for (const [i, step] of o.steps.entries()) facts('第 ' + (i + 1) + ' 步' + (step.done ? ' ✓' : ''), step.action + ' → ' + step.result);
      }
      if (data.debate) {
        const { planner, critic, self, items } = data.debate;
        section('路线图会审 · ' + (self ? '同一模型自查' : (nameOf(critic) || critic) + ' → ' + (nameOf(planner) || planner)));
        for (const x of items) {
          const box = el('details', 'co-thread');
          box.dataset.thread = 'review-' + x.point;
          box.append(el('summary', '', (x.stance === 'agree' ? '同意' : x.reply === 'adopt' ? '采纳修改' : '保留原案') + ' · ' + x.point),
            el('p', '', '点评 · ' + x.reason), el('p', '', '负责人 · ' + x.replyReason));
          panel.append(box);
        }
      }
      if (data.work?.length) {
        section('分工与产出');
        for (const a of data.work) facts(a.label, [who(a), a.detail].filter(Boolean).join(' ｜ '));
      } else if (!steps.some(s => s.output) && room.team?.some(a => !a.working)) {
        section('已安排或参与过');
        for (const a of room.team.filter(a => !a.working)) facts(a.job, who(a));
      }
      if (data.checks?.length) {
        section('科研记录');
        for (const a of data.checks) facts(a.name, a.detail, a.warn);
      }
      if (data.ratings?.length) {
        section('这次的成果好用吗？');
        panel.append(el('p', 'co-meta', '只记在本机，重复点选可撤回。' + (automatic ? '同类评价满 3 次后可影响下次派活。' : '在「设置 → 高级 → 规划由谁做」选择「按我的评价自动分配」后生效。')));
        for (const a of data.ratings) {
          const box = el('div', 'co-rating');
          const line = el('div', 'co-line');
          line.append(el('b', '', a.label + ' · ' + who(a)));
          for (const [vote, label] of [['success', '满意'], ['failure', '需改进']]) {
            line.append(button('co-vote', label, a.key + vote, async () => {
              const buttons = line.querySelectorAll('button');
              buttons.forEach(b => { b.disabled = true; });
              figures.refresh();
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
      if (f.tickets?.length || messages.length || f.handoff || room.affects?.length) section('本层协作与交接');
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

    function draw(reset = false) {
      const tasks = floors.flatMap(f => (f.rooms || []).map(r => task(f, r)));
      const visible = tasks.filter(t => filter === 'all' || t.group === filter);
      const picked = visible.find(t => t.room.id === selected) || visible.find(t => t.group === 'attention')
        || visible.find(t => t.group === 'active') || visible[0];
      const same = !reset && selected === picked?.room.id;
      selected = picked?.room.id;
      const bar = el('div', 'co-filters');
      for (const [id, label] of Object.entries(filters)) {
        const count = id === 'all' ? tasks.length : tasks.filter(t => t.group === id).length;
        bar.append(button('co-filter', label + ' ' + count, 'filter-' + id, () => { filter = id; draw(true); }, id === filter));
      }
      const nav = el('div', 'co-rooms');
      for (const f of floors) {
        const rows = visible.filter(t => t.f === f);
        if (!rows.length) continue;
        nav.append(el('h3', '', f.level + 'F   ' + f.name + ' · ' + rows.length), ...rows.map(row));
      }
      const panel = el('div', 'co-detail');
      const active = host.contains(document.activeElement) && document.activeElement.dataset.focus;
      const openIds = new Set([...host.querySelectorAll('details[open]')].map(n => n.dataset.thread));
      const y = host.querySelector('.co-rooms')?.scrollTop || 0, top = host.querySelector('.co-detail')?.scrollTop || 0;
      host.replaceChildren(bar, nav, panel);
      if (picked) detail(picked, panel);
      else {
        figures.stop();
        panel.append(el('p', 'co-meta', tasks.length ? '目前没有这类任务。选择「全部」查看其他进度。' : '创建课题或给楼层分配任务后，这里会显示每条任务的步骤和分工。'));
      }
      nav.scrollTop = y;
      if (same) {
        for (const n of panel.querySelectorAll('details')) n.open = openIds.has(n.dataset.thread);
        panel.scrollTop = top;
      }
      if (active) [...host.querySelectorAll('[data-focus]')].find(n => n.dataset.focus === active)?.focus({ preventScroll: true });
    }
    return {
      stop: figures.stop,
      update(project, levels, messages, personal) {
        if (project !== folder) { folder = project; filter = 'all'; selected = null; signature = null; host.replaceChildren(); }
        floors = levels; threads = messages; automatic = personal;
        const next = JSON.stringify([levels.map(f => [f.id, f.name, f.level, f.state, f.rooms, f.tickets, f.handoff]), messages, personal]);
        if (next !== signature) { signature = next; draw(); }
      },
    };
  }
  if (typeof module !== 'undefined') module.exports = { task };
  if (typeof window !== 'undefined') window.Collaboration = { mount };
})();

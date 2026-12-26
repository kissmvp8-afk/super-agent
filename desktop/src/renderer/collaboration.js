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
  function mount(host, { nameOf, open, rate, samples, cards = () => [], onPick, onDrop, notify }) {
    let folder, floors, threads, automatic, selected, filter = 'all', signature, waiting, shown, pillAt;
    const folds = new Set();
    const calm = () => typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const who = a => a.machine ? '训练机' : [a.provider ? nameOf(a.provider) || a.provider : '本机', a.model].filter(Boolean).join(' · ');
    const workingOf = item => {
      const branches = dataBranches(item.data);
      const activeBranches = branches.filter(a => a.status === 'working').length;
      if (Number.isInteger(item.data.workingCount) && item.data.workingCount >= 0) {
        return Math.max(item.data.workingCount, item.data.review?.status === 'running' ? activeBranches : 0);
      }
      return Math.max(activeBranches, item.calls.length, item.state === 'doing' ? 1 : 0);
    };
    const figures = window.SwarmFigures.create({ who, open, samples, onPick, onDrop, notify });
    const badge = state => {
      const n = el('span', 'co-badge co-' + state);
      n.append(el('i', 'co-dot'), states[state]);
      return n;
    };
    function row(item) {
      const { title, state, room, steps, summary, calls } = item;
      const b = button('co-row co-is-' + state, null, 'room-' + room.id, () => { selected = room.id; draw(true); }, selected === room.id);
      const head = el('span', 'co-line');
      head.append(el('b', '', title), badge(state));
      b.append(head);
      if (state === 'done') return b;
      b.append(el('span', 'co-summary', summary));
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
      const working = workingOf(item);
      const head = el('div', 'co-line co-head-bar');
      head.append(el('span', 'co-meta', [f.level + 'F ' + f.name, plan?.title].filter(Boolean).join('  /  ')));
      const headActions = el('div', 'co-head-actions');
      if (working > 0) {
        const live = el('span', 'co-working-pill co-doing');
        live.append(el('i', 'co-dot'), working + ' 执行中');
        headActions.append(live);
      }
      if (f.state !== 'shell') headActions.append(button('co-open', state === 'wait' || state === 'stuck' ? '去处理 ↗' : '打开任务 ↗', 'open', () => open(room.id)));
      if (headActions.childNodes.length) head.append(headActions);
      panel.append(head, el('h2', '', title));
      const lead = el('div', 'co-lead');
      lead.dataset.state = state;
      lead.append(badge(state), el('span', '', data.waiting || room.need?.words || (data.waitingSlot || calls.length || data.review?.status === 'running' ? summary : room.done ? room.summary || summary : plan?.lead || summary)));
      panel.append(lead);
      if (steps.length) {
        const list = el('ol', 'co-steps co-stage-strip');
        list.setAttribute('aria-label', '执行阶段');
        const current = steps.find(s => s.state !== 'done');
        steps.forEach((s, i) => {
          const status = data.waiting && s === current ? 'pending' : s.state;
          const line = el('li', 'co-' + status);
          const text = s.progressLabel && !s.progressLabel.includes(s.name) ? s.name + ' · ' + s.progressLabel : s.name;
          const elapsed = Number.isFinite(s.took) ? Math.ceil(s.took / 1000) + ' 秒' : '';
          line.title = [text, states[status], elapsed, s.output && [who(s.output), s.output.detail].filter(Boolean).join(' ｜ ')].filter(Boolean).join(' · ');
          line.append(el('span', 'co-num', status === 'done' ? '✓' : i + 1), el('span', 'co-stage-name', text));
          if (status !== 'todo' && status !== 'done') line.append(el('small', '', states[status] + (elapsed ? ' · ' + elapsed : '')));
          else if (elapsed) line.append(el('small', '', elapsed));
          list.append(line);
        });
        panel.append(list);
      }
      panel.append(el('div', 'co-figure'));   // the figure is drawn once the panel stands (draw)
      // These entries are already in the live stream. Keep them for the other tabs.
      const history = el('div', 'co-stream-covered');
      panel.append(history);
      const section = text => history.append(el('h3', '', text));
      const facts = (name, value, warn = false, target = panel) => {
        const line = el('div', 'co-fact' + (warn ? ' co-warn' : ''));
        line.append(el('span', '', name), el('span', '', value));
        target.append(line);
      };
      const past = (name, value) => facts(name, value, false, history);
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
          past('责任编辑', [editor.previous && (nameOf(editor.previous) || editor.previous) + ' 未交回', editor.provider && who(editor), action].filter(Boolean).join(' → '));
        } else facts('交回调研层', '线索数按核验和去重前统计，不能当作已读论文数。');
      }
      if (calls.length && data.review?.status !== 'running') {
        section('正在执行 · ' + calls.length);
        for (const a of calls) past(a.task, who(a) + (a.startedAt ? ' · ' + new Date(a.startedAt).toLocaleTimeString('zh-CN') + ' 开始' : ''));
      }
      if (data.order) {
        const o = data.order;
        const status = ({ ready: '待执行', working: '执行中', waiting: '暂停', done: '已交回' })[o.status];
        section('最近执行单 · ' + [o.planner, o.runner].filter(Boolean).map(id => nameOf(id) || id).join(' → ') + ' · ' + status);
        for (const [i, step] of o.steps.entries()) past('第 ' + (i + 1) + ' 步' + (step.done ? ' ✓' : ''), step.action + ' → ' + step.result);
      }
      if (data.debate) {
        const { planner, critic, self, items } = data.debate;
        section('路线图会审 · ' + (self ? '同一模型自查' : (nameOf(critic) || critic) + ' → ' + (nameOf(planner) || planner)));
        for (const x of items) {
          const box = el('details', 'co-thread');
          box.dataset.thread = 'review-' + x.point;
          box.append(el('summary', '', (x.stance === 'agree' ? '同意' : x.reply === 'adopt' ? '采纳修改' : '保留原案') + ' · ' + x.point),
            el('p', '', '点评 · ' + x.reason), el('p', '', '负责人 · ' + x.replyReason));
          history.append(box);
        }
      }
      if (data.work?.length) {
        section('分工与产出');
        for (const a of data.work) past(a.label, [who(a), a.detail].filter(Boolean).join(' ｜ '));
      } else if (!steps.some(s => s.output) && room.team?.some(a => !a.working)) {
        panel.append(el('h3', '', '已安排或参与过'));
        for (const a of room.team.filter(a => !a.working)) facts(a.job, who(a));
      }
      if (data.checks?.length) {
        panel.append(el('h3', '', '科研记录'));
        for (const a of data.checks) facts(a.name, a.detail, a.warn);
      }
      if (data.ratings?.length) {
        panel.append(el('h3', '', '这次的成果好用吗？'));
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
      const hasHandoff = messages.length || f.handoff || room.affects?.length;
      if (f.tickets?.length || hasHandoff) panel.append(el('h3', hasHandoff ? '' : 'co-stream-covered', '本层协作与交接'));
      for (const link of room.affects || []) {
        const other = f.rooms.find(r => r.id === link.room);
        if (other) facts('影响 ' + (other.direction || other.text), link.why);
      }
      const ticketList = el('div', 'co-stream-covered');
      if (f.tickets?.length) panel.append(ticketList);
      for (const t of [...(f.tickets || [])].reverse()) {
        facts(byId(t.from) + ' → ' + byId(t.to), (t.needsUser ? '等你处理' : tickets[t.status] || '待核对') + ' · ' + t.text, t.needsUser, ticketList);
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
      const pill = el('span', 'co-pill');
      bar.append(pill);
      for (const [id, label] of Object.entries(filters)) {
        const count = id === 'all' ? tasks.length : tasks.filter(t => t.group === id).length;
        // An empty filter has nothing to show; it stays only while it is the one chosen.
        if (!count && id !== 'all' && id !== filter) continue;
        const b = button('co-filter', null, 'filter-' + id, () => { filter = id; draw(true); }, id === filter);
        b.append(label, el('span', 'co-count', String(count)));
        bar.append(b);
      }
      const nav = el('div', 'co-rooms');
      for (const f of floors) {
        const rows = visible.filter(t => t.f === f);
        if (!rows.length) continue;
        nav.append(el('h3', '', f.level + 'F  ' + f.name));
        const done = rows.filter(t => t.state === 'done');
        // Finished tasks fold into one line, so the running ones are what the eye lands on.
        const fold = filter !== 'done' && done.length > 1;
        nav.append(...rows.filter(t => !fold || t.state !== 'done').map(row));
        if (fold) {
          const group = el('details', 'co-fold');
          group.dataset.thread = 'fold-' + f.id;
          group.open = folds.has(f.id) || done.some(t => t.room.id === selected);
          const summary = el('summary', 'co-fold-head');
          summary.append(el('i', 'co-fold-tick'), el('b', '', '已完成'), el('span', 'co-count', String(done.length)), el('i', 'co-chevron'));
          const list = el('div', 'co-fold-list');
          list.append(...done.map(row));
          group.append(summary, list);
          group.addEventListener('toggle', () => { if (group.open) folds.add(f.id); else folds.delete(f.id); });
          nav.append(group);
        }
      }
      // The same task again: its panel and its figure stay where they are, so what moves in the figure goes on moving.
      const existingFigure = host.querySelector('.co-detail > .co-figure');
      const stays = same && picked && existingFigure ? existingFigure.parentElement : null;
      const panel = stays || el('div', 'co-detail');
      const active = host.contains(document.activeElement) && document.activeElement.dataset.focus;
      const openIds = new Set([...host.querySelectorAll('details[open]')].map(n => n.dataset.thread));
      const y = host.querySelector('.co-rooms')?.scrollTop || 0, top = host.querySelector('.co-detail')?.scrollTop || 0;
      if (stays) {
        host.querySelector('.co-filters').replaceWith(bar);
        host.querySelector('.co-rooms').replaceWith(nav);
        const next = el('div'), figure = existingFigure;
        detail(picked, next);
        const words = [...next.children], at = words.findIndex(n => n.classList.contains('co-figure'));
        for (const n of [...panel.children]) if (n !== figure) n.remove();
        figure.before(...words.slice(0, at));
        figure.after(...words.slice(at + 1));
      } else {
        host.replaceChildren(bar, nav, panel);
        if (picked) detail(picked, panel);
      }
      const figureHost = existingFigure && stays ? existingFigure : panel.querySelector('.co-figure');
      if (picked) waiting = JSON.stringify(picked.cards = cards(picked.f.id, picked.room.id));
      if (picked) figures.show(figureHost, picked, floors);
      else {
        figures.stop();
        panel.append(el('p', 'co-meta', tasks.length ? '目前没有这类任务。选择「全部」查看其他进度。' : '创建课题或给楼层分配任务后，这里会显示每条任务的步骤和分工。'));
      }
      nav.scrollTop = y;
      // The filter pill glides from where it was; a newly chosen task rises into the detail pane.
      requestAnimationFrame(() => {
        const on = bar.querySelector('[aria-pressed=true]');
        if (!on || !bar.isConnected) return;
        const to = { x: on.offsetLeft, y: on.offsetTop, w: on.offsetWidth };
        Object.assign(pill.style, { width: to.w + 'px', height: on.offsetHeight + 'px', transform: 'translate(' + to.x + 'px, ' + to.y + 'px)', opacity: 1 });
        if (pillAt && (pillAt.x !== to.x || pillAt.w !== to.w) && !calm())
          pill.animate([{ transform: 'translate(' + pillAt.x + 'px, ' + pillAt.y + 'px) scaleX(' + pillAt.w / to.w + ')' }, { transform: 'translate(' + to.x + 'px, ' + to.y + 'px)' }],
            { duration: 420, easing: 'linear(0, .041, .14, .266, .4, .528, .642, .74, .82, .883, .931, .965, .989, 1.005, 1.014, 1.019, 1.02, 1.019, 1.017, 1.015, 1.012, 1.01, 1.007, 1.005, 1)' });
        pillAt = to;
      });
      if (picked && shown !== picked.room.id && shown !== undefined && !calm()) {
        panel.animate([{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 400, easing: 'cubic-bezier(.33, 1, .68, 1)', fill: 'backwards' });
        nav.querySelector('.co-row[aria-pressed=true]')?.classList.add('co-just');
      }
      shown = picked?.room.id ?? null;
      if (same) {
        for (const n of panel.querySelectorAll('details')) n.open = openIds.has(n.dataset.thread);
        panel.scrollTop = top;
      }
      if (active) [...host.querySelectorAll('[data-focus]')].find(n => n.dataset.focus === active)?.focus({ preventScroll: true });
    }
    return {
      stop: figures.stop,
      // what waits for the person changed; the tasks themselves did not
      refresh() {
        const f = floors?.find(x => x.rooms?.some(r => r.id === selected));
        if (f && JSON.stringify(cards(f.id, selected)) !== waiting) draw();
      },
      update(project, levels, messages, personal) {
        if (project !== folder) { figures.stop(); folder = project; filter = 'all'; selected = null; signature = null; shown = undefined; pillAt = null; folds.clear(); host.replaceChildren(); }
        floors = levels; threads = messages; automatic = personal;
        const next = JSON.stringify([levels.map(f => [f.id, f.name, f.level, f.state, f.rooms, f.tickets, f.handoff]), messages, personal]);
        if (next !== signature) { signature = next; draw(); }
      },
    };
  }
  if (typeof module !== 'undefined') module.exports = { task };
  if (typeof window !== 'undefined') window.Collaboration = { mount };
})();

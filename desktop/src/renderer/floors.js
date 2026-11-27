// The building of a project (docs/desktop-floors-research.md): one floor per stretch of work, each with its template (造东西,
// 研究实验, ...), drawn as a small building on the project page. Floors still to come are shells (scaffolding, a name and a one-line
// goal); the floor being worked on has its lights on; a finished floor is warm. A tap on a floor shows its requests below and makes
// the input box talk to that floor; 「加高一层」 puts a shell on top. The ground floor's lobby is where the experts and the
// project assistant are, shared by every floor.
//
//   const view = FloorsView.mount(host, { onSelect(id | null), onAdd([{template, goal, name}]), onRemove(id) })
//   view.update({ floors, templates, selected })
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const STATE = { shell: '毛坯', active: '在做', done: '做完了' };

  function paperOptions(topic) {
    const options = document.createElement('details'), title = el('summary', '', '论文章节和会议模板');
    const chapters = el('input'); chapters.value = topic.chapters; chapters.setAttribute('aria-label', '论文章节'); chapters.oninput = () => { topic.chapters = chapters.value; };
    const format = el('select'); format.setAttribute('aria-label', '论文模板');
    for (const [v, label] of [['article', '通用论文'], ['ieee', 'IEEE 会议'], ['acm', 'ACM 会议'], ['markdown', '只出 Markdown']]) format.append(new Option(label, v));
    format.value = topic.format; format.onchange = () => { topic.format = format.value; };
    options.append(title, chapters, format); return options;
  }

  function mount(host, { onSelect = () => {}, onAdd = async () => {}, onRemove = async () => {},
    onTopic = async () => {}, onExperts = () => {}, onUseRelay = async () => {}, onDismissRelay = async () => {}, onResolveReopen = async () => {} }) {
    let data = { floors: [], templates: {}, selected: null };
    let adding = false, pick = 'research', error = '';
    let topic = null, loading = false, signature = '';
    const root = el('section', 'fl');
    root.setAttribute('aria-label', '这栋楼的楼层');
    host.append(root);

    function floorWords(f) {
      if (f.pendingReopen) return '下楼补单等你确认：' + f.pendingReopen.note;
      if (f.relayDraft && !f.requests.length) return '已从「' + f.relayDraft.fromFloorName + '」接棒，点下面即可直接开干';
      if (f.template === 'research' && f.research) {
        const items = Object.values(f.research).filter(Boolean);
        const ask = items.find(x => x.ask);
        if (ask) return '等你：' + ask.ask.words;
        const run = items.find(x => x.running);
        if (run) return run.step === 'run' ? '训练在跑' : '在做';
        if (items.length) return '做了 ' + items.reduce((s, x) => s + x.rounds, 0) + ' 轮实验';
      }
      if (f.state === 'shell') return f.goal || '还没开工';
      const n = f.requests.length;
      return (f.goal ? f.goal + ' · ' : '') + (n ? n + ' 条需求' : '还没有需求');
    }

    function addForm() {
      const form = el('form', 'fl-add');
      const chips = el('div', 'fl-templates');
      for (const [id, t] of Object.entries(data.templates)) {
        const b = el('button', 'fl-template' + (pick === id ? ' on' : ''), t.name + (t.ready ? '' : '（以后）'));
        b.type = 'button';
        b.disabled = !t.ready;
        b.addEventListener('click', () => { pick = id; render(); });
        chips.append(b);
      }
      const goal = el('input', 'fl-goal');
      goal.placeholder = '这一层要做成什么？一句话，比如「找出 1 米/秒下刹车最稳的奖励设置」';
      goal.maxLength = 300;
      const position = el('select'); position.setAttribute('aria-label', '新楼层的位置');
      position.append(new Option('加在楼顶', ''));
      for (const f of data.floors.filter(f => f.state === 'shell' && !f.virtual)) position.append(new Option('插在「' + f.name + '」下面', f.id));
      const go = el('button', 'secondary small', '加上这一层');
      go.type = 'submit';
      const cancel = el('button', 'link', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { adding = false; error = ''; render(); });
      const bar = el('div', 'fl-add-bar');
      bar.append(go, cancel);
      form.append(chips, goal, ...(position.options.length > 1 ? [position] : []), el('p', 'note', '上面的层先是毛坯：只有名字和一句话目标，轮到它时再细化。'), bar);
      if (error) form.append(el('div', 'error', error));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        try { await onAdd([{ template: pick, goal: goal.value }], position.value || null); adding = false; error = ''; } catch (err) { error = String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
        render();
      });
      requestAnimationFrame(() => goal.focus({ preventScroll: true }));
      return form;
    }

    function topicForm() {
      const form = el('form', 'fl-add'), input = el('input', 'fl-goal');
      input.placeholder = '说一句课题目标，比如缩短 tita 的刹车距离并写成论文'; input.maxLength = 300; input.required = true;
      input.value = topic.goal; input.setAttribute('aria-label', '研究课题目标');
      input.oninput = () => { topic.goal = input.value; };
      if (topic.tasks) {
        form.append(el('b', '', topic.goal));
        topic.tasks.forEach((t, i) => form.append(el('p', '', (i + 1) + ' 楼 · ' + t.name + '　' + t.text)));
        form.append(paperOptions(topic));
      } else form.append(input);
      if (error) form.append(el('p', 'error', error));
      const go = el('button', 'primary small', topic.tasks ? '确认并从调研开始' : '查看三层安排'); go.type = 'submit'; go.disabled = loading;
      const cancel = el('button', 'link', '取消'); cancel.type = 'button'; cancel.disabled = loading;
      cancel.onclick = () => { topic = null; error = ''; render(); };
      form.append(go, cancel);
      form.onsubmit = async event => {
        event.preventDefault(); if (loading) return;
        const draft = topic;
        loading = true; go.disabled = true; cancel.disabled = true;
        try {
          if (draft.tasks) { await onTopic('confirm', { ...draft, paper: { chapters: draft.chapters.split(/[、,，\\n]/), format: draft.format } }); if (topic === draft) topic = null; }
          else { const plan = await onTopic('preview', { goal: draft.goal }); if (topic === draft) Object.assign(draft, plan); }
          error = '';
        } catch (e) { error = e.message; } finally { loading = false; render(); }
      };
      return form;
    }

    function render() {
      const floors = data.floors;
      const building = el('div', 'fl-building');
      const roof = el('div', 'fl-roof');
      const up = el('button', 'fl-up', '＋ 加高一层');
      up.type = 'button';
      up.hidden = adding;
      up.addEventListener('click', () => { adding = true; render(); });
      roof.append(up);
      if (floors.length === 1 && floors[0].virtual && !floors[0].requests.length && !topic && !adding) {
        const study = el('button', 'secondary small', '研究课题'); study.type = 'button';
        study.onclick = () => { topic = { goal: '', chapters: '摘要、引言、相关工作、方法、实验、结论', format: 'article' }; error = ''; render(); root.querySelector('input')?.focus(); }; roof.append(study);
      }
      building.append(roof);
      for (const f of [...floors].reverse()) {
        const row = el('div', 'fl-floor ' + f.state + ' t-' + f.template + (data.selected === f.id ? ' on' : ''));
        const b = el('button', 'fl-floor-main');
        b.type = 'button';
        b.setAttribute('aria-pressed', String(data.selected === f.id));
        const windows = el('span', 'fl-windows');
        windows.setAttribute('aria-hidden', 'true');
        const lit = f.state === 'shell' ? 0 : Math.min(6, Math.max(1, f.requests.length));
        for (let i = 0; i < 6; i++) windows.append(el('i', i < lit ? 'lit' : ''));
        const text = el('span', 'fl-text');
        const name = el('span', 'fl-name');
        name.append(el('b', '', f.name), el('span', 'fl-chip', f.templateName), el('span', 'fl-state', STATE[f.state] || ''));
        text.append(name, el('span', 'fl-what', floorWords(f)));
        b.append(el('span', 'fl-level', f.level + 'F'), text, windows);
        b.addEventListener('click', () => onSelect(data.selected === f.id ? null : f.id));
        row.append(b);
        if (f.state === 'shell' && (!f.requests.length || (f.seed && !f.dispatched && f.requests.length === 1)) && !f.virtual) {
          const x = el('button', 'link fl-remove', '拆掉');
          x.type = 'button';
          x.title = '还没开工的毛坯层可以拆掉';
          x.addEventListener('click', () => onRemove(f.id));
          row.append(x);
        }
        building.append(row);
      }
      const lobby = el('div', 'fl-lobby');
      lobby.append(el('span', '', '大堂 · 请来的专家和门卫全楼共用　'));
      const experts = el('button', 'link', '查看大堂专家'); experts.type = 'button'; experts.onclick = onExperts; lobby.append(experts);
      building.append(lobby);

      const banners = [];
      for (const f of floors) {
        for (const ticket of [f.pendingReopen,...(f.reopenQueue || [])].filter(Boolean)) {
          const banner = el('div', 'fl-banner'); banner.dataset.ticket = ticket.id;
          const txt = el('div', 'fl-banner-text');
          txt.append(el('b', '', '电梯补单 · ' + f.level + 'F ' + f.name), document.createTextNode(ticket.reason + '（' + ticket.note + '）'));
          const acts = el('div', 'fl-banner-actions');
          const ok = el('button', 'primary small', '批准重开这一层');
          ok.type = 'button';
          ok.addEventListener('click', () => onResolveReopen(f.id, true, ticket.id));
          const no = el('button', 'link', '暂不重开');
          no.type = 'button';
          no.addEventListener('click', () => onResolveReopen(f.id, false, ticket.id));
          acts.append(ok, no);
          banner.append(txt, acts);
          banners.push(banner);
        }
        if (!f.pendingReopen && f.relayDraft && !f.requests.length) {
          const banner = el('div', 'fl-banner');
          const txt = el('div', 'fl-banner-text');
          txt.append(el('b', '', f.level + 'F ' + f.name + '已自动破壳'), document.createTextNode('已衔接「' + f.relayDraft.fromFloorName + '」交接结论，可直接发起首条任务'));
          const acts = el('div', 'fl-banner-actions');
          const go = el('button', 'primary small', '一键接力开工');
          go.type = 'button';
          go.addEventListener('click', () => onUseRelay(f));
          const skip = el('button', 'link', '先收起');
          skip.type = 'button';
          skip.addEventListener('click', () => onDismissRelay(f.id));
          acts.append(go, skip);
          banner.append(txt, acts);
          banners.push(banner);
        }
      }
      root.replaceChildren(building, ...banners, ...(adding ? [addForm()] : []), ...(topic ? [topicForm()] : []));
    }

    render();
    return { update(next) { const stamp = JSON.stringify(next); if (stamp === signature) return; signature = stamp; if (data.folder !== next.folder) { topic = null; adding = false; error = ''; } data = { ...data, ...next }; render(); }, get selected() { return data.selected; } };
  }

  window.FloorsView = { mount, paperOptions };
})();

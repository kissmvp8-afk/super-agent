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

  function mount(host, { onSelect = () => {}, onAdd = async () => {}, onRemove = async () => {},
    onUseRelay = async () => {}, onDismissRelay = async () => {}, onResolveReopen = async () => {} }) {
    let data = { floors: [], templates: {}, selected: null };
    let adding = false, pick = 'research', error = '';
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
      const go = el('button', 'secondary small', '加上这一层');
      go.type = 'submit';
      const cancel = el('button', 'link', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { adding = false; error = ''; render(); });
      const bar = el('div', 'fl-add-bar');
      bar.append(go, cancel);
      form.append(chips, goal, el('p', 'note', '上面的层先是毛坯：只有名字和一句话目标，轮到它时再细化。'), bar);
      if (error) form.append(el('div', 'error', error));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        try { await onAdd([{ template: pick, goal: goal.value }]); adding = false; error = ''; } catch (err) { error = String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
        render();
      });
      requestAnimationFrame(() => goal.focus({ preventScroll: true }));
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
        if (f.state === 'shell' && !f.requests.length && !f.virtual) {
          const x = el('button', 'link fl-remove', '拆掉');
          x.type = 'button';
          x.title = '还没开工的毛坯层可以拆掉';
          x.addEventListener('click', () => onRemove(f.id));
          row.append(x);
        }
        building.append(row);
      }
      const lobby = el('div', 'fl-lobby');
      lobby.append(el('span', '', '大堂 · 专家室和门卫全楼共用'));
      building.append(lobby);

      const banners = [];
      for (const f of floors) {
        if (f.pendingReopen) {
          const banner = el('div', 'fl-banner');
          const txt = el('div', 'fl-banner-text');
          txt.append(el('b', '', '电梯补单 · ' + f.level + 'F ' + f.name), document.createTextNode(f.pendingReopen.reason + '（' + f.pendingReopen.note + '）'));
          const acts = el('div', 'fl-banner-actions');
          const ok = el('button', 'primary small', '批准重开这一层');
          ok.type = 'button';
          ok.addEventListener('click', () => onResolveReopen(f.id, true, f.pendingReopen.id));
          const no = el('button', 'link', '暂不重开');
          no.type = 'button';
          no.addEventListener('click', () => onResolveReopen(f.id, false, f.pendingReopen.id));
          acts.append(ok, no);
          banner.append(txt, acts);
          banners.push(banner);
        } else if (f.relayDraft && !f.requests.length) {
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
      root.replaceChildren(building, ...banners, ...(adding ? [addForm()] : []));
    }

    render();
    return { update(next) { data = { ...data, ...next }; render(); }, get selected() { return data.selected; } };
  }

  window.FloorsView = { mount };
})();

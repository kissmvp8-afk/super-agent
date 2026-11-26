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
    onUseRelay = async () => {}, onDismissRelay = async () => {}, onResolveReopen = async () => {},
    onPlanTopic = async () => {}, onConfirmTopic = async () => {}, onCancelTopic = async () => {} }) {
    let data = { floors: [], templates: {}, topicPending: null, selected: null };
    let adding = false, topicOpen = false, topicBusy = false, confirmBusy = false, pick = 'research', insertAfter = '', error = '';
    const topicDrafts = new Map();
    const root = el('section', 'fl');
    root.setAttribute('aria-label', '这栋楼的楼层');
    host.append(root);

    const cleanErr = err => String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
    const isEmptyBuilding = floors => floors.length === 1 && floors[0].virtual && !floors[0].requests.length;

    function floorWords(f) {
      if (f.pendingReopen) return '下楼补单等你确认：' + f.pendingReopen.note;
      if (f.relayDraft && !f.requests.length) return '已从「' + f.relayDraft.fromFloorName + '」接棒，点下面即可直接开干';
      if (f.queuedRequest && !f.requests.length) {
        return (data.topicPending ? '第一条需求：' : '待接棒：') + f.queuedRequest;
      }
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
      const realFloors = data.floors.filter(f => !f.virtual);
      let pos = null;
      if (realFloors.length >= 2) {
        pos = el('select', 'fl-pos');
        pos.setAttribute('aria-label', '放在哪里');
        const topOpt = document.createElement('option');
        topOpt.value = '';
        topOpt.textContent = '放在最顶上（' + (realFloors.length + 1) + 'F）';
        pos.append(topOpt);
        for (let i = 0; i < realFloors.length - 1; i++) {
          const low = realFloors[i], high = realFloors[i + 1];
          const opt = document.createElement('option');
          opt.value = low.id;
          opt.textContent = '插在 ' + low.level + 'F ' + low.name + ' 和 ' + high.level + 'F ' + high.name + ' 之间';
          pos.append(opt);
        }
        pos.value = realFloors.some(f => f.id === insertAfter) ? insertAfter : '';
        pos.addEventListener('change', () => { insertAfter = pos.value; });
      }
      const go = el('button', 'secondary small', '加上这一层');
      go.type = 'submit';
      const cancel = el('button', 'link', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { adding = false; insertAfter = ''; error = ''; render(); });
      const bar = el('div', 'fl-add-bar');
      bar.append(go, cancel);
      form.append(chips, ...(pos ? [pos] : []), goal, el('p', 'note', '上面的层先是毛坯：只有名字和一句话目标，轮到它时再细化。'), bar);
      if (error) form.append(el('div', 'error', error));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        try {
          const after = pos && pos.value ? pos.value : null;
          await onAdd([{ template: pick, goal: goal.value }], after ? { after } : null);
          adding = false; insertAfter = ''; error = '';
        } catch (err) { error = cleanErr(err); }
        render();
      });
      requestAnimationFrame(() => goal.focus({ preventScroll: true }));
      return form;
    }

    function topicForm() {
      const form = el('form', 'fl-card fl-topic-form');
      form.append(
        el('div', 'fl-topic-head', '研究课题 · 一键建三层楼'),
        el('p', 'note', '自动盖 1F 调研层 → 2F 研究层 → 3F 写作层。说一句目标，总管拆成各层的第一条需求，你看一眼确认就开工。')
      );
      const goal = el('input', 'fl-goal fl-topic-goal');
      goal.placeholder = '例如：让 tita 在 1 米/秒下刹车距离小于 0.5 米，并写成论文';
      goal.maxLength = 600;
      goal.disabled = topicBusy;
      const go = el('button', 'primary small', topicBusy ? '总管正在拆解…' : '生成三层需求');
      go.type = 'submit';
      go.disabled = topicBusy;
      const cancel = el('button', 'link', '取消');
      cancel.type = 'button';
      cancel.disabled = topicBusy;
      cancel.addEventListener('click', () => { topicOpen = false; error = ''; render(); });
      const bar = el('div', 'fl-add-bar');
      bar.append(go, cancel);
      form.append(goal, bar);
      if (error) form.append(el('div', 'error', error));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        const text = goal.value.trim();
        if (!text) { error = '请先说一句课题目标'; render(); return; }
        topicBusy = true; error = ''; render();
        try {
          await onPlanTopic(text);
          topicOpen = false;
          topicDrafts.clear();
        } catch (err) { error = cleanErr(err); }
        topicBusy = false;
        render();
      });
      requestAnimationFrame(() => goal.focus({ preventScroll: true }));
      return form;
    }

    function topicConfirmCard() {
      const card = el('form', 'fl-card fl-topic-confirm');
      card.append(
        el('div', 'fl-topic-head', '三层楼和第一条需求已拆好，确认后从 1 楼开工'),
        el('p', 'note', '可微调各层第一条需求；1 楼调研完后，结论会自动送进 2 楼研究层的路线图。之后随时可加层、插层或拆层。')
      );
      const list = el('div', 'fl-topic-list');
      for (const f of data.floors) {
        if (!f.queuedRequest && f.state !== 'shell') continue;
        const row = el('label', 'fl-topic-row');
        const head = el('span', 'fl-topic-row-head');
        head.append(el('b', '', f.level + 'F ' + f.name), el('span', 'fl-chip', f.templateName));
        const input = el('textarea', 'fl-topic-req');
        input.rows = 2;
        input.dataset.floor = f.id;
        input.disabled = confirmBusy;
        input.value = topicDrafts.has(f.id) ? topicDrafts.get(f.id) : (f.queuedRequest || f.goal || '');
        input.addEventListener('input', () => { topicDrafts.set(f.id, input.value); });
        row.append(head, input);
        list.append(row);
      }
      const go = el('button', 'primary small', confirmBusy ? '正在开工…' : '确认开工');
      go.type = 'submit';
      go.disabled = confirmBusy;
      const cancel = el('button', 'link', '取消');
      cancel.type = 'button';
      cancel.disabled = confirmBusy;
      cancel.addEventListener('click', async () => {
        try { await onCancelTopic(); topicDrafts.clear(); error = ''; } catch (err) { error = cleanErr(err); }
        render();
      });
      const bar = el('div', 'fl-add-bar');
      bar.append(go, cancel);
      card.append(list, bar);
      if (error) card.append(el('div', 'error', error));
      card.addEventListener('submit', async e => {
        e.preventDefault();
        confirmBusy = true; error = ''; render();
        const overrides = {};
        for (const f of data.floors) {
          const v = topicDrafts.has(f.id) ? topicDrafts.get(f.id).trim() : (f.queuedRequest || '').trim();
          if (v) overrides[f.id] = v;
        }
        try {
          await onConfirmTopic(overrides);
          topicDrafts.clear();
        } catch (err) { error = cleanErr(err); }
        confirmBusy = false;
        render();
      });
      return card;
    }

    function render() {
      const floors = data.floors;
      const building = el('div', 'fl-building');
      const roof = el('div', 'fl-roof');
      if (isEmptyBuilding(floors) && !data.topicPending) {
        const topicBtn = el('button', 'fl-topic-btn', '研究课题');
        topicBtn.type = 'button';
        topicBtn.hidden = adding || topicOpen;
        topicBtn.title = '一键盖三层（调研层 → 研究层 → 写作层），说一句目标就开工';
        topicBtn.addEventListener('click', () => { topicOpen = true; adding = false; error = ''; render(); });
        roof.append(topicBtn);
      }
      const up = el('button', 'fl-up', '＋ 加高一层');
      up.type = 'button';
      up.hidden = adding || topicOpen;
      up.addEventListener('click', () => { adding = true; topicOpen = false; error = ''; render(); });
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
      if (data.topicPending && floors.length) banners.push(topicConfirmCard());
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
      root.replaceChildren(building, ...banners, ...(topicOpen ? [topicForm()] : []), ...(adding ? [addForm()] : []));
    }

    render();
    return { update(next) { data = { ...data, ...next }; if (!data.topicPending) topicDrafts.clear(); render(); }, get selected() { return data.selected; } };
  }

  window.FloorsView = { mount };
})();

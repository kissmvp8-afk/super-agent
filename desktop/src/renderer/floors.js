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
    options.className = 'fl-paper-opts';
    const body = el('div', 'fl-paper-opts-body');
    const chapters = el('input'); chapters.value = topic.chapters; chapters.setAttribute('aria-label', '论文章节'); chapters.oninput = () => { topic.chapters = chapters.value; };
    const format = el('select'); format.setAttribute('aria-label', '论文模板');
    for (const [v, label] of [['article', '通用论文'], ['ieee', 'IEEE 会议'], ['acm', 'ACM 会议'], ['markdown', '只出 Markdown']]) format.append(new Option(label, v));
    format.value = topic.format; format.onchange = () => { topic.format = format.value; };
    const chLabel = el('label', 'fl-field'); chLabel.append(el('span', '', '章节（顿号或逗号分开）'), chapters);
    const fmtLabel = el('label', 'fl-field'); fmtLabel.append(el('span', '', '模板'), format);
    body.append(chLabel, fmtLabel);
    options.append(title, body); return options;
  }

  function intakeForm(intake, data, onInventory, close) {
    const panel = el('section', 'card fl-intake'),
      chosen = new Set(intake.layers),
      runs = new Set(intake.info.research.runs.map((r) => r.id));
    panel.append(el('h3', 'fl-intake-title', '目前进度'), el('p', 'note', '勾选要接手的楼层，改好后一次确认。'));
    const layersBox = el('div', 'fl-intake-group');
    for (const [k, name] of Object.entries({ survey: '调研', research: '研究', writing: '写作', build: '开发' })) {
      const row = el('div', 'fl-intake-layer');
      const label = el('label', 'fl-check'),
        box = el('input');
      box.type = 'checkbox';
      box.checked = chosen.has(k);
      box.onchange = () => (box.checked ? chosen.add(k) : chosen.delete(k));
      label.append(box, document.createTextNode(name + '层'));
      const details = el('details', 'fl-intake-detail'),
        area = el('textarea');
      area.rows = 3;
      area.value = intake.notes[k];
      area.setAttribute('aria-label', name + '层目前进度');
      area.oninput = () => (intake.notes[k] = area.value);
      details.append(el('summary', '', '查看或修改' + name + '进度'), area);
      row.append(label, details);
      layersBox.append(row);
    }
    panel.append(layersBox);
    if (intake.advisors?.length) panel.append(el('p', 'note', '一起核对的专家：' + intake.advisors.join('、')));
    const note = el('button', 'link fl-intake-note', '把盘点草稿写进 Obsidian');
    note.type = 'button';
    note.onclick = async () => {
      try {
        if (await onInventory('save-draft', { folder: data.folder })) note.textContent = '草稿已保存';
      } catch (e) {
        panel.append(el('p', 'error', e.message));
      }
    };
    panel.append(note);
    const best = el('select');
    best.setAttribute('aria-label', '接着哪一轮做');
    best.add(new Option('选择继续的实验', ''));
    if (intake.info.research.runs.length) {
      const runsBox = el('div', 'fl-intake-group');
      for (const r of intake.info.research.runs) {
        const runRow = el('div', 'fl-intake-layer');
        const l = el('label', 'fl-check'),
          cb = el('input');
        cb.type = 'checkbox';
        cb.checked = true;
        cb.onchange = () => (cb.checked ? runs.add(r.id) : runs.delete(r.id));
        l.append(cb, document.createTextNode(r.id));
        best.add(new Option(r.id, r.id));
        const editor = el('details', 'fl-intake-detail');
        editor.append(el('summary', '', '核对指标、配置和权重'));
        const fields = el('div', 'fl-intake-grid');
        for (const [k, v] of Object.entries(r.metrics)) {
          const field = el('label', 'fl-field'),
            n = el('input');
          n.type = 'number';
          n.step = 'any';
          n.value = v;
          n.oninput = () => (r.metrics[k] = n.value === '' ? null : Number(n.value));
          field.append(el('span', '', k), n);
          fields.append(field);
        }
        for (const [key, what, paths] of [
          [
            'checkpoint',
            '权重',
            intake.info.research.assets.filter((a) => /\.(pt|pth|ckpt|safetensors|onnx)$/i.test(a.path)).map((a) => a.path),
          ],
          ['config', '配置', intake.info.research.configs],
        ]) {
          const label = el('label', 'fl-field'),
            select = el('select');
          select.add(new Option('待确认', ''));
          for (const p of paths) select.add(new Option(p, p));
          select.value = r[key] || '';
          select.onchange = () => (r[key] = select.value || null);
          label.append(el('span', '', what), select);
          fields.append(label);
        }
        editor.append(fields);
        runRow.append(l, editor);
        runsBox.append(runRow);
      }
      best.value = intake.best || '';
      if (runs.size) {
        const bestRow = el('label', 'fl-field');
        bestRow.append(el('span', '', '接着哪一轮继续实验'), best);
        runsBox.append(bestRow);
      }
      panel.append(runsBox);
    }
    if (intake.info.research.gaps.length) {
      const help = el('button', 'link fl-intake-note', '请 AI 帮我核对不清楚的记录');
      help.type = 'button';
      help.onclick = async () => {
        help.disabled = true;
        try {
          panel.append(el('p', 'note', await onInventory('help', { folder: data.folder })));
        } catch (e) {
          panel.append(el('p', 'error', e.message));
          help.disabled = false;
        }
      };
      panel.append(help);
    }
    const goal = el('input', 'fl-goal');
    if (intake.layers.join(',') === 'survey,research,writing' && data.floors.every((f) => f.virtual && !f.requests.length)) {
      goal.maxLength = 300;
      goal.placeholder = '接下来想做什么（可选）';
      goal.setAttribute('aria-label', goal.placeholder);
      panel.append(goal);
    }
    const done = el('button', 'primary small', '对，就是这样'),
      cancel = el('button', 'link', '稍后');
    done.type = 'button';
    cancel.type = 'button';
    done.onclick = async () => {
      done.disabled = true;
      try {
        await onInventory('confirm', {
          folder: data.folder,
          id: intake.id,
          goal: goal.value,
          layers: [...chosen],
          notes: intake.notes,
          experiments: intake.info.research.runs.map(({ id, metrics, config, checkpoint }) => ({
            id,
            metrics,
            config,
            checkpoint,
          })),
          runIds: [...runs],
          best: best.value || null,
        });
        close();
      } catch (e) {
        panel.append(el('p', 'error', e.message));
        done.disabled = false;
      }
    };
    cancel.onclick = () => {
      close();
    };
    const bar = el('div', 'fl-add-bar');
    bar.append(done, cancel);
    panel.append(bar);
    return panel;
  }
  function mount(host, { onSelect = () => {}, onAdd = async () => {}, onRemove = async () => {},
    onRoutine = async () => {}, onInventory = async () => {}, onTopic = async () => {}, onExperts = () => {}, onOffice = null, onUseRelay = async () => {}, onDismissRelay = async () => {}, onResolveReopen = async () => {} }) {
    let data = { floors: [], templates: {}, selected: null };
    let adding = false, pick = 'research', error = '';
    let intake=null;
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
      let readSchedule;
      const options = el('div', 'fl-field');
      if (pick === 'ops') {
        goal.required = true;
        goal.placeholder = '例如：每周五更新实验对比表，有退步再告诉我';
        const freq = el('select'), time = el('input'), source = el('select'), ai = el('input');
        freq.setAttribute('aria-label','检查日期'); time.setAttribute('aria-label','检查时间'); time.type='time';
        source.setAttribute('aria-label','什么变化了才做'); ai.type='checkbox';
        freq.add(new Option('每天','daily')); freq.add(new Option('工作日','weekdays'));
        Array.from('日一二三四五六').forEach((name,i)=>freq.add(new Option('每周'+name,i)));
        source.add(new Option('有新实验结果','rounds')); source.add(new Option('有新提交或需求进展','project'));
        let custom=false;
        const infer=()=>{
          if (custom) return;
          const s=window.RoutineSchedule.schedule(goal.value);
          freq.value=s.period==='weekly'?String(s.day):s.period; time.value=s.time; source.value=s.source; ai.checked=s.ai;
        };
        const summary=el('p','note'), details=el('details'), toggle=el('summary','','调整时间和条件');
        readSchedule=()=>({period:/^\d$/.test(freq.value)?'weekly':freq.value,day:/^\d$/.test(freq.value)?Number(freq.value):5,
          time:time.value,source:source.value,ai:ai.checked});
        const update=()=>{summary.textContent=window.RoutineSchedule.words(readSchedule());};
        goal.oninput=()=>{try {infer();update();} catch {summary.textContent='请在下面确认时间';}};
        for (const control of [freq,time,source,ai]) control.onchange=()=>{custom=true;update();};
        const label=el('label','','请 AI 写一段简报');label.prepend(ai);
        details.append(toggle,freq,time,source,label);options.append(summary,details);infer();update();
      }
      const position = el('select', 'fl-pos'); position.setAttribute('aria-label', '新楼层的位置');
      position.append(new Option('加在楼顶', ''));
      for (const f of data.floors.filter(f => f.state === 'shell' && !f.virtual)) position.append(new Option('插在「' + f.name + '」下面', f.id));
      const go = el('button', 'secondary small', '加上这一层');
      go.type = 'submit';
      const cancel = el('button', 'link', '取消');
      cancel.type = 'button';
      cancel.addEventListener('click', () => { adding = false; error = ''; render(); });
      const bar = el('div', 'fl-add-bar');
      bar.append(go, cancel);
      form.append(chips, goal, ...(pick === 'ops' ? [options] : []), ...(position.options.length > 1 ? [position] : []), el('p', 'note', '上面的层先是毛坯：只有名字和一句话目标，轮到它时再细化。'), bar);
      if (error) form.append(el('div', 'error', error));
      form.addEventListener('submit', async e => {
        e.preventDefault();
        try { await onAdd([{ template: pick, goal: goal.value, ...(readSchedule ? {schedule:readSchedule()} : {}) }], position.value || null); adding = false; error = ''; } catch (err) { error = String(err && err.message || err).replace(/^Error invoking remote method '[^']+': (Error: )?/, ''); }
        render();
      });
      requestAnimationFrame(() => goal.focus({ preventScroll: true }));
      return form;
    }

    function topicForm() {
      const form = el('form', 'fl-add fl-topic-form'), input = el('input', 'fl-goal');
      input.placeholder = '说一句课题目标，比如缩短 tita 的刹车距离并写成论文'; input.maxLength = 300; input.required = true;
      input.value = topic.goal; input.setAttribute('aria-label', '研究课题目标');
      input.oninput = () => { topic.goal = input.value; };
      if (topic.tasks) {
        form.append(el('div', 'fl-intake-title', topic.goal), el('p', 'note', '三层首条需求已拆好，可以直接微调后再开工：'));
        const list = el('div', 'fl-topic-list');
        topic.tasks.forEach((t, i) => {
          const row = el('label', 'fl-field');
          row.append(el('span', '', (i + 1) + ' 楼 · ' + t.name));
          const edit = el('input', 'fl-goal');
          edit.value = t.text;
          edit.maxLength = 600;
          edit.setAttribute('aria-label', (i + 1) + ' 楼' + t.name + '需求');
          edit.oninput = () => { t.text = edit.value; };
          row.append(edit);
          list.append(row);
        });
        form.append(list, paperOptions(topic));
      } else {
        form.append(el('div', 'fl-intake-title', '研究课题 · 一键建三层楼'), el('p', 'note', '自动盖 1 楼调研层 → 2 楼研究层 → 3 楼写作层，确认后从调研开工。'), input);
      }
      if (error) form.append(el('p', 'error', error));
      const go = el('button', 'primary small', topic.tasks ? '确认并从调研开始' : '查看三层安排'); go.type = 'submit'; go.disabled = loading;
      const cancel = el('button', 'link', '取消'); cancel.type = 'button'; cancel.disabled = loading;
      cancel.onclick = () => { topic = null; error = ''; render(); };
      const bar = el('div', 'fl-add-bar'); bar.append(go, cancel);
      form.append(bar);
      form.onsubmit = async event => {
        event.preventDefault(); if (loading) return;
        const draft = topic;
        loading = true; go.disabled = true; cancel.disabled = true;
        try {
          if (draft.tasks) { await onTopic('confirm', { ...draft, paper: { chapters: draft.chapters.split(/[、,，\n]/), format: draft.format } }); if (topic === draft) topic = null; }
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
      if (data.inventory) {
        const open=el('button','secondary small', data.inventory.confirmed?'查看接手进度':'接手已有进度');
        open.onclick=async()=>{const folder=data.folder;try{const s=await onInventory('preview');if(folder===data.folder){intake=s;render();}}catch(e){error=e.message;render();}};
        roof.append(open);
      }
      building.append(roof);
      if (intake) building.append(intakeForm(intake,data,onInventory,()=>{intake=null;render();}));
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
        // the floor's few actions sit quietly inside its row (on hover, focus, or the picked floor), so every floor is as wide
        const acts = el('span', 'fl-acts');
        if (onOffice && data.selected === f.id && f.requests.length) {   // 选中的这一层：进它的办公室看看谁在做什么
          const office = el('button', 'link fl-office', '办公室');
          office.type = 'button';
          office.addEventListener('click', () => onOffice(f.id));
          acts.append(office);
        }
        if (f.state === 'shell' && (!f.requests.length || (f.seed && !f.dispatched && f.requests.length === 1)) && !f.virtual) {
          const x = el('button', 'link fl-remove', '拆掉');
          x.type = 'button';
          x.title = '还没开工的毛坯层可以拆掉';
          x.addEventListener('click', () => onRemove(f.id));
          acts.append(x);
        }
        if (acts.childElementCount) row.append(acts);
        building.append(row);
        if (f.routine) {
          const r=f.routine, box=el('div','fl-banner'), body=el('div','fl-banner-text');
          const words={scheduled:'已排好时间',skipped:'检查过，没有新变化',checking:'正在查有没有变化',working:'正在整理简报',
            paused:'已暂停',done:'报告已更新',waiting:'等待重试'};
          body.append(el('div','',window.RoutineSchedule.words(r.schedule)),el('p','note',
            (words[r.status] || '')+(r.checked ? ' · '+new Date(r.checked).toLocaleString() : '')+(r.error ? ' · '+r.error : '')));
          const action=(label,kind)=>{
            const button=el('button','link',label);button.type='button';
            button.onclick=async()=>{button.disabled=true;try{await onRoutine(f.id,kind);}catch(e){error=e.message;render();}finally{button.disabled=false;}};
            return button;
          };
          if(r.reports?.length){
            const last=r.reports.at(-1), details=el('details');details.append(el('summary','','查看最近报告'),el('pre','tech-text',last.body+(last.note?'\n\n'+last.note:'')));
            if(r.vault)details.append(action('存进我的笔记','note'));body.append(details);
          }
          if(r.enabled)body.append(action('现在检查','run'));
          body.append(action(r.enabled?'暂停':'恢复',r.enabled?'pause':'resume'));box.append(body);building.append(box);
        }
      }
      // the lobby (experts and the gatekeeper every floor shares) is one link on the roof line, not a row of its own (2026-11-29)
      const experts = el('button', 'link fl-lobby-link', '查看大堂专家'); experts.type = 'button'; experts.onclick = onExperts;
      experts.title = '大堂：请来的专家和门卫，全楼共用';
      roof.prepend(experts);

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
      root.classList.toggle('picked', Boolean(data.selected && floors.some(f => f.id === data.selected)));
      root.replaceChildren(building, ...banners, ...(adding ? [addForm()] : []), ...(topic ? [topicForm()] : []));
    }

    render();
    return { update(next) { const stamp = JSON.stringify(next); if (stamp === signature) return; signature = stamp; if (data.folder !== next.folder) { topic = null; intake=null; adding = false; error = ''; } data = { ...data, ...next }; render(); }, get selected() { return data.selected; } };
  }

  window.FloorsView = { mount, paperOptions };
})();

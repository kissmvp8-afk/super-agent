// What a project's floors need a form or an answer for, in the chat room under the conversation (2026-12-23 用户选「只留白板」: the 现场
// panel that drew the building beside the chat is gone; the floors, their steps and who works on them are on the 白板, workflow-pane.js, artifacts-pane.js).
// Here stay only the forms the project assistant opens (研究课题、接手已有进度), a floor ready to take over from the one below
// (一键接力), a 补单 opened from 待你处理, and the @'ed ops floor's routine. With none of these it takes no room.
//
//   const view = FloorsView.mount(host, { onTopic, onInventory, ... })
//   view.update({ folder, floors, selected, inventory }); view.openTopic(goal) / openInventory() / openTicket(id)
(() => {
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  const paperFormats = { article: '通用论文', nature:'Nature', science:'Science', cell:'Cell Press', ieee: 'IEEE 会议', ral: 'IEEE RA-L', tro: 'IEEE T-RO', icra: 'ICRA', iros: 'IROS', acm: 'ACM 会议', neurips: 'NeurIPS 版式', icml: 'ICML 版式',
    iclr: 'ICLR 版式', cvpr: 'CVPR 版式', lncs: 'LNCS', markdown: '仅 Markdown',
    prd: '产品需求文档', adr: '架构决定记录', 'tech-selection': '技术选型', competitor: '竞品调研', weekly: '周报' };

  function identityOptions(config) {
    const box = el('div', 'fl-field'), label = el('label'), check = el('input');
    check.type = 'checkbox'; check.checked = Boolean(config.anonymous);
    label.append(check, ' 匿名投稿');
    const terms = el('div', 'fl-field');
    for (const [key, title] of [['authorNames', '隐去的作者名'], ['institutions', '隐去的机构名']]) {
      const row = el('label'), input = el('input');
      input.value = (config[key] || []).join('、');
      input.placeholder = '多个名称用顿号分开';
      input.oninput = () => { config[key] = input.value.split(/[、；;\n]/).map(x => x.trim()).filter(Boolean); };
      row.append(title, input); terms.append(row);
    }
    terms.hidden = !check.checked;
    check.onchange = () => { config.anonymous = check.checked; terms.hidden = !check.checked; };
    box.append(label, terms);
    return box;
  }
  function paperOptions(topic) {
    const options = document.createElement('details'), title = el('summary', '', '论文章节和会议模板');
    options.className = 'fl-paper-opts';
    const body = el('div', 'fl-paper-opts-body');
    const chapters = el('input'); chapters.value = topic.chapters; chapters.setAttribute('aria-label', '论文章节'); chapters.oninput = () => { topic.chapters = chapters.value; };
    const format = el('select'); format.setAttribute('aria-label', '论文模板');
    for (const [v, label] of Object.entries(paperFormats)) format.append(new Option(label, v));
    format.value = topic.format; format.onchange = () => { topic.format = format.value; };
    const chLabel = el('label', 'fl-field'); chLabel.append(el('span', '', '章节（顿号或逗号分开）'), chapters);
    const fmtLabel = el('label', 'fl-field'); fmtLabel.append(el('span', '', '模板'), format);
    body.append(chLabel, fmtLabel, identityOptions(topic));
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
  function mount(host, { onInventory = async () => {}, onTopic = async () => {}, onUseRelay = async () => {},
    onDismissRelay = async () => {}, onResolveReopen = async () => {}, onShown = () => {} }) {
    let data = { floors: [], selected: null };
    let error = '';
    let intake = null, ticket = null;
    let topic = null, loading = false, signature = '';
    const root = el('section', 'fl');
    root.setAttribute('aria-label', '楼层要办的事');
    host.append(root);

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
        // 多候选题（topic-candidates.js）：拆 3 个具体研究问题，各查几篇摘要并打分，挑一个当课题目标
        const compare = el('button', 'link', topic.candidates ? '重新比较候选题' : '先出 3 个候选题比一比（约 1～2 分钟）');
        compare.type = 'button'; compare.disabled = loading;
        compare.onclick = async () => {
          if (loading || !topic.goal.trim()) { input.focus(); return; }
          const draft = topic;
          loading = true; render();
          try { const r = await onTopic('candidates', { goal: draft.goal }); if (topic === draft) draft.candidates = r.candidates; error = ''; }
          catch (e) { error = e.message; } finally { loading = false; render(); }
        };
        form.append(compare);
        if (topic.candidates) form.append(candidateList(topic));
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
          if (draft.tasks) { await onTopic('confirm', { ...draft, paper: { chapters: draft.chapters.split(/[、,，\n]/), format: draft.format, anonymous: draft.anonymous, authorNames: draft.authorNames, institutions: draft.institutions } }); if (topic === draft) topic = null; }
          else { const plan = await onTopic('preview', { goal: draft.goal }); if (topic === draft) Object.assign(draft, plan); }
          error = '';
        } catch (e) { error = e.message; } finally { loading = false; render(); }
      };
      return form;
    }

    // 候选题：按「关口过没过、总分」排好；分数是 AI 读摘要后的判断，正式的价值评估仍在调研层开工前做
    const SCORE_NAMES = { novelty: '新颖', significance: '重要', feasibility: '可行', scoop: '没被抢先' };
    function candidateList(t) {
      const list = el('div', 'fl-candidates');
      list.append(el('p', 'note', '分数是 AI 读论文摘要后的初判（1～5 分），挑中的题开工前还会正式查一遍值不值得做。'));
      t.candidates.forEach((c, i) => {
        const card = el('div', 'fl-candidate' + (c.pass ? ' pass' : ''));
        card.append(el('div', 'fl-candidate-q', (i + 1) + '. ' + c.question));
        if (c.scores) card.append(el('div', 'fl-candidate-scores', Object.entries(SCORE_NAMES).map(([k, n]) => n + ' ' + c.scores[k]).join(' · ') + ' · 合计 ' + c.total + ' / 20'));
        if (c.summary || c.why) card.append(el('p', 'note', c.summary || c.why));
        if (!c.pass && c.reasons?.length) card.append(el('p', 'note fl-candidate-risk', '风险：' + c.reasons.join('；')));
        if (c.nearest?.length) card.append(el('p', 'note', '最相近：' + c.nearest.map(n => n.title + (n.diff ? '（差别：' + n.diff + '）' : '')).join('；')));
        const use = el('button', 'secondary small', '用这个题'); use.type = 'button'; use.disabled = loading;
        use.onclick = async () => {
          if (loading) return;
          const draft = topic;
          draft.goal = c.question.slice(0, 300);
          loading = true; render();
          try { const plan = await onTopic('preview', { goal: draft.goal }); if (topic === draft) { delete draft.candidates; Object.assign(draft, plan); } error = ''; }
          catch (e) { error = e.message; } finally { loading = false; render(); }
        };
        card.append(use);
        list.append(card);
      });
      return list;
    }

    function openTopicFlow(goal = '') {
      topic = { goal: typeof goal === 'string' ? goal : '', chapters: '摘要、引言、相关工作、方法、实验、结论', format: 'article' };
      error = '';
      render();
      root.querySelector('input')?.focus({ preventScroll: true });
    }

    async function openInventoryFlow() {
      const folder = data.folder;
      try {
        const s = await onInventory('preview');
        if (folder === data.folder) { intake = s; render(); }
      } catch (e) { error = e.message; render(); }
    }

    // An ops floor's routine: when it runs, how the last check went, the latest report. Pausing, checking now and keeping a note are said
    // to the floor (floor-talk in main.js), so there is no button here.
    function routineCard(f) {
      const r = f.routine, box = el('div', 'fl-banner'), body = el('div', 'fl-banner-text');
      const words = { scheduled: '已排好时间', skipped: '检查过，没有新变化', checking: '正在查有没有变化', working: '正在整理简报',
        paused: '已暂停', done: '报告已更新', waiting: '等待重试', started: '已按时开工' };
      body.append(el('div', '', window.RoutineSchedule.words(r.schedule)),
        ...(r.note ? [el('p', 'note', '补充关注：' + r.note)] : []),
        el('p', 'note', (words[r.status] || '') + (r.checked ? ' · ' + new Date(r.checked).toLocaleString() : '') + (r.error ? ' · ' + r.error : '')));
      if (r.schedule?.action === 'work') {
        const last = r.runs?.at(-1);
        body.append(el('p', 'note', r.authorized ? '已批准例行授权：到点自动开工，做完只开合并请求。'
          : '还没批准：进这一层说「批准例行任务」，批准一次后到点自动开工。'));
        if (last) body.append(el('p', 'note', '上次：' + new Date(last.at).toLocaleString() + (last.blocked ? ' · 没有开工：' + last.blocked : ' · 已新建需求并开工')));
      }
      if (r.reports?.length) {
        const last = r.reports.at(-1), details = el('details');
        details.append(el('summary', '', '查看最近报告'), el('pre', 'tech-text', last.body + (last.note ? '\n\n' + last.note : '')));
        body.append(details);
      }
      body.append(el('p', 'note', r.enabled ? '想马上查一次、暂停或存进笔记，进这一层说一句就行。' : '已暂停，进这一层说「恢复」就接着查。'));
      box.append(body);
      return box;
    }

    // one line of words and its buttons: [label, run, primary?]
    function banner(title, words, acts, id = null) {
      const box = el('div', 'fl-banner'), text = el('div', 'fl-banner-text'), bar = el('div', 'fl-banner-actions');
      if (id) box.dataset.ticket = id;
      text.append(el('b', '', title), document.createTextNode(words));
      for (const [label, run, primary] of acts) {
        const b = el('button', primary ? 'primary small' : 'link', label);
        b.type = 'button';
        b.addEventListener('click', run);
        bar.append(b);
      }
      box.append(text, bar);
      return box;
    }

    function render() {
      const cards = [];
      if (intake) cards.push(intakeForm(intake, data, onInventory, () => { intake = null; render(); }));
      for (const f of data.floors) {
        const place = f.level + 'F ' + f.name;
        const t = ticket && [f.pendingReopen, ...(f.reopenQueue || [])].find(x => x && x.id === ticket);
        if (t) cards.push(banner('补单 · ' + place, t.reason + '（' + t.note + '）', [
          ['批准重开这一层', () => onResolveReopen(f.id, true, t.id), true], ['暂不重开', () => onResolveReopen(f.id, false, t.id)]], t.id));
        if (!f.pendingReopen && f.relayDraft && !(f.requests || []).length) cards.push(banner(place + '可以接着做了', '「' + f.relayDraft.fromFloorName + '」的结论已经交过来，点一下就开工',
          [['一键接力开工', () => onUseRelay(f), true], ['先收起', () => onDismissRelay(f.id)]]));
        if (f.routine && f.id === data.selected) cards.push(routineCard(f));
      }
      if (topic) cards.push(topicForm());
      root.replaceChildren(...cards);
      host.hidden = !cards.length;
    }

    render();
    return {
      update(next) {
        if (data.folder !== next.folder) { topic = null; intake = null; ticket = null; error = ''; }
        const stamp = JSON.stringify([next.folder, next.inventory, next.floors, next.selected]);
        if (stamp === signature) return;
        signature = stamp;
        data = { ...data, ...next };
        render();
      },
      openTopic: goal => { openTopicFlow(goal); onShown(); },
      openInventory: async () => { await openInventoryFlow(); onShown(); },
      openTicket: id => { ticket = id; render(); onShown(); return root.querySelector('.fl-banner[data-ticket]'); },
    };
  }

  window.FloorsView = { mount, paperOptions, paperFormats, identityOptions };
})();

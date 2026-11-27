// Private cards, field-by-field public previews, and seats in the current project's lobby.
(() => {
  const el = (tag, label, cls) => {
    const node = document.createElement(tag);
    if (label !== undefined) node.textContent = label;
    if (cls) node.className = cls;
    return node;
  };
  async function open(api, start, changed) {
    const dialog = el('dialog', undefined, 'city-dialog');
    dialog.setAttribute('aria-label', '专家公寓');
    const heading = el('h2'),
      status = el('p', '', 'note'),
      body = el('div');
    status.setAttribute('role', 'status');
    let pending = false;
    function button(label, run) {
      const b = el('button', label, 'link');
      b.type = 'button';
      b.onclick = async () => {
        if (pending) return;
        pending = true;
        b.disabled = true;
        status.textContent = '';
        try {
          await run();
        } catch (e) {
          status.textContent = String(e.message || e).replace(/^Error invoking remote method '[^']+': (Error: )?/, '');
        } finally {
          pending = false;
          b.disabled = false;
        }
      };
      return b;
    }
    const close = el('button', '关闭', 'link');
    close.onclick = () => dialog.close();
    dialog.append(close, heading, status, body);
    document.body.append(dialog);
    dialog.onclose = () => {
      dialog.remove();
      changed();
    };
    dialog.showModal();
    function field(label, control) {
      const wrap = el('label', label + ' ');
      wrap.append(control);
      body.append(wrap, el('br'));
      return control;
    }
    function choices(label, rows) {
      const group = el('fieldset');
      group.append(el('legend', label));
      const inputs = rows.map((text) => {
        const l = el('label'),
          check = el('input');
        check.type = 'checkbox';
        l.append(check, document.createTextNode(' ' + text));
        group.append(l, el('br'));
        return check;
      });
      if (rows.length) body.append(group);
      return () => inputs.flatMap((v, i) => (v.checked ? [i] : []));
    }
    function standards(container, p) {
      if (p.problem) container.append(el('p', p.problem, 'error'));
      container.append(el('p', '出场条件 · ' + (p.triggers.join('、') || '该模板的工作')));
      for (const c of p.checks) container.append(el('p', (c.level === 'must' ? '必须 · ' : '建议 · ') + c.text));
      if (p.ideas) container.append(el('p', '引导过 ' + p.ideas.total + ' 个想法，' + p.ideas.grown + ' 个已长成，' + p.ideas.archived + ' 个已归档，' + p.ideas.open + ' 个还在聊。'));
      container.append(el('small', '请过 ' + p.used + ' 次，挡下 ' + p.blocked + ' 个问题'));
    }
    function page(title) {
      heading.textContent = title;
      body.replaceChildren();
    }
    const back = () => button('返回专家公寓', () => home('all'));
    async function share(id) {
      const p = await api('share-preview', { id });
      page('分享前预览 · ' + p.name);
      standards(body, p);
      if (p.knowledgeUnavailable) body.append(el('p', '连接 AI 后可为知识逐条脱敏。'));
      const knowledge = choices(
        '勾选要公开的脱敏知识',
        p.knowledge.map((k) => k.text),
      );
      const tastes = choices('勾选要公开的个人偏好', p.tastes);
      body.append(
        button('提交公共库合并请求', async () => {
          const url = await api('share-upload', { token: p.token, knowledge: knowledge(), tastes: tastes() });
          if (url) {
            await home('all');
            status.textContent = '已提交公共库合并请求 · ' + url;
          }
        }),
        back(),
      );
    }
    async function imported(id) {
      const p = await api('import-preview', { id });
      page(p.name + ' · v' + p.origin.version);
      body.append(el('p', '作者 @' + p.origin.author + ' · ' + p.adoptions + ' 人公开请用'));
      standards(body, p);
      const knowledge = choices(
        '勾选要保留的公共知识',
        p.knowledge.map((k) => k.text),
      );
      const tastes = choices('勾选要采用的偏好', p.tastes);
      const record = choices('公开记录', ['以我的 GitHub 账号登记本次请用']);
      body.append(
        button('确认放入我的公寓', async () => {
          await api('adopt', { id, knowledge: knowledge(), tastes: tastes(), record: record().length > 0 });
          await home('all');
          status.textContent = '已保留所选内容。';
        }),
        back(),
      );
    }
    async function publicCards(owned) {
      const entries = await api('public');
      page('公共专家');
      if (!entries.length) body.append(el('p', '公共库暂时没有专家。'));
      for (const p of entries) {
        const local = owned.find((c) => c.origin?.series === p.series && c.origin?.author === p.author);
        body.append(
          button(
            p.name + ' · @' + p.author + ' · v' + p.version + (local && local.origin.version < p.version ? ' · 有新版本' : ''),
            () => imported(p.id),
          ),
          el('br'),
        );
      }
      body.append(back());
    }
    function add(view) {
      page('培养专家');
      const name = field('专家名', el('input')),
        url = field('官方文档地址', el('input'));
      url.type = 'url';
      body.append(
        button('读文档并起草', async () => {
          await api('official', { name: name.value, url: url.value });
          await home('all');
        }),
      );
      const entries = [
        ...(view.habits || []).map((text) => ({ from: 'habit', text })),
        ...(view.lessons || []).map((text) => ({ from: 'lesson', text })),
      ];
      if (entries.length) {
        const selected = field('从已有习惯或经验起草', el('select'));
        for (const [i, x] of entries.entries()) selected.add(new Option(x.text, i));
        const template = field('适用楼层', el('select'));
        for (const [k, v] of Object.entries({ research: '研究', survey: '调研', writing: '写作', build: '开发' }))
          template.add(new Option(v, k));
        const trigger = field('遇到什么工作时请它', el('input')),
          level = field('标准', el('select'));
        level.add(new Option('建议', 'advice'));
        level.add(new Option('必须', 'must'));
        body.append(
          button('生成本地草稿', async () => {
            await api('personal', {
              ...entries[selected.value],
              name: name.value,
              template: template.value,
              trigger: trigger.value,
              level: level.value,
            });
            await home('all');
          }),
        );
      }
      body.append(back());
    }
    async function home(tab) {
      const view = await api('view');
      page(tab === 'lobby' ? '本项目的大堂' : '专家公寓');
      body.append(button(tab === 'lobby' ? '查看专家公寓' : '查看项目大堂', () => home(tab === 'lobby' ? 'all' : 'lobby')));
      if (tab === 'all')
        body.append(
          button('培养专家', () => add(view)),
          button('浏览公共专家', () => publicCards(view.cards)),
          button('同步到我的 Obsidian', async () => {
            await api('sync');
            await home('all');
          }),
        );
      if (tab === 'all' && view.vault)
        body.append(
          button('更换经验库', async () => {
            await api('choose-vault');
            await home('all');
          }),
        );
      for (const p of view.drafts) {
        const d = el('details');
        d.append(el('summary', '待你决定 · ' + p.name), el('p', p.source));
        standards(d, { ...p, used: 0, blocked: 0 });
        for (const k of p.knowledge) d.append(el('p', k.text));
        for (const [a, label] of [
          ['keep', '留下'],
          ['discard', '放弃草稿'],
        ])
          d.append(
            button(label, async () => {
              await api(a, { id: p.id });
              await home(tab);
            }),
          );
        body.append(d);
      }
      const list = tab === 'lobby' ? view.cards.filter((p) => p.present || p.dismissed) : view.cards;
      if (!list.length) body.append(el('p', '开工时，层主管会按这项工作的需要请专家到大堂。'));
      for (const p of list) {
        const card = el('details'),
          title = el('summary', p.name + ' · 请过 ' + p.used + ' 次，挡下 ' + p.blocked + ' 个问题');
        card.append(title);
        standards(card, p);
        for (const note of p.advice || []) card.append(el('p', '本楼交付建议 · ' + note));
        if (p.origin) card.append(el('small', '来自公共库 · @' + p.origin.author + ' · v' + p.origin.version));
        for (const k of p.knowledge) card.append(el('p', k.source + ' · ' + k.text));
        for (const t of p.tastes) card.append(el('p', '偏好 · ' + t));
        if (p.present || p.dismissed)
          card.append(
            button(p.dismissed ? '请回本楼' : '请出本楼', async () => {
              await api(p.dismissed ? 'restore' : 'dismiss', { id: p.id });
              await home(tab);
            }),
          );
        if (view.vault) card.append(button('打开 Obsidian 卡片', () => api('open', { id: p.id })));
        card.append(button('分享', () => share(p.id)));
        body.append(card);
      }
    }
    try {
      await home(start);
    } catch (e) {
      status.textContent = e.message;
    }
  }
  window.ExpertOffice = { open };
})();

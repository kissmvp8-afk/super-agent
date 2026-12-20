// Private cards, field-by-field public previews, and seats in the current project's lobby.
(() => {
  const el = (tag, label, cls) => {
    const node = document.createElement(tag);
    if (label !== undefined) node.textContent = label;
    if (cls) node.className = cls;
    return node;
  };
  // Authors who shared without a GitHub account carry an id from their computer's submission key (yugong-inbox.js).
  const who = (author) => {
    const anon = /^anon-([0-9a-f]{16})$/i.exec(String(author || ''));
    return anon ? '匿名投稿者 #' + anon[1].slice(0, 4) : '@' + author;
  };
  async function open(api, start, changed) {
    const dialog = el('dialog', undefined, 'city-dialog expert-dialog');
    dialog.setAttribute('aria-label', '专家公寓');
    const bar = el('header', undefined, 'city-bar'),
      heading = el('h2'),
      close = el('button', '关闭', 'city-close'),
      status = el('p', '', 'eo-status'),
      body = el('div', undefined, 'eo-body');
    close.type = 'button';
    close.onclick = () => dialog.close();
    bar.append(heading, close);
    status.setAttribute('role', 'status');
    let pending = false;
    function button(label, run, variant = 'eo-btn') {
      const b = el('button', label, variant);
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
    dialog.append(bar, status, body);
    document.body.append(dialog);
    dialog.addEventListener('click', (e) => {
      if (e.target !== dialog) return;
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
    });
    dialog.onclose = () => {
      dialog.remove();
      changed();
    };
    dialog.showModal();
    function field(parent, label, control) {
      const wrap = el('label', undefined, 'eo-field');
      wrap.append(el('span', label), control);
      parent.append(wrap);
      return control;
    }
    function choices(label, rows) {
      if (!rows.length) return () => [];
      const group = el('fieldset', undefined, 'eo-fieldset');
      group.append(el('legend', label));
      const inputs = rows.map((text) => {
        const l = el('label', undefined, 'eo-choice'),
          check = el('input');
        check.type = 'checkbox';
        l.append(check, el('span', text));
        group.append(l);
        return check;
      });
      body.append(group);
      return () => inputs.flatMap((v, i) => (v.checked ? [i] : []));
    }
    function standards(container, p) {
      if (p.problem) container.append(el('p', p.problem, 'eo-problem'));
      container.append(el('p', '出场条件 · ' + (p.triggers.join('、') || '该模板的工作'), 'eo-meta'));
      if (p.checks.length) {
        const list = el('div', undefined, 'eo-checks');
        for (const c of p.checks) {
          const row = el('div', undefined, 'eo-check');
          row.append(
            el('span', c.level === 'must' ? '必须' : '建议', 'eo-badge ' + (c.level === 'must' ? 'must' : 'advice')),
            el('span', c.text, 'eo-check-text'),
          );
          list.append(row);
        }
        container.append(list);
      }
      if (p.ideas) {
        container.append(
          el(
            'p',
            '引导过 ' + p.ideas.total + ' 个想法，' + p.ideas.grown + ' 个已长成，' + p.ideas.archived + ' 个已归档，' + p.ideas.open + ' 个还在聊。',
            'eo-meta',
          ),
        );
      }
      container.append(el('small', '请过 ' + p.used + ' 次，挡下 ' + p.blocked + ' 个问题', 'eo-stat'));
    }
    function page(title) {
      heading.textContent = title;
      body.replaceChildren();
    }
    const back = () => button('返回专家公寓', () => home('all'), 'eo-btn-quiet');
    async function share(id) {
      const p = await api('share-preview', { id });
      page('分享前预览 · ' + p.name);
      const box = el('section', undefined, 'eo-section');
      standards(box, p);
      body.append(box);
      if (p.knowledgeUnavailable) body.append(el('p', '连接 AI 后可为知识逐条脱敏。', 'eo-meta'));
      const knowledge = choices(
        '勾选要公开的脱敏知识',
        p.knowledge.map((k) => k.text),
      );
      const tastes = choices('勾选要公开的个人偏好', p.tastes);
      const actions = el('div', undefined, 'eo-actions');
      actions.append(
        button(
          '提交公共库合并请求',
          async () => {
            const url = await api('share-upload', { token: p.token, knowledge: knowledge(), tastes: tastes() });
            if (url) {
              await home('all');
              status.textContent = '已提交公共库合并请求 · ' + url;
            }
          },
          'eo-btn-main',
        ),
        back(),
      );
      body.append(actions);
    }
    async function imported(id) {
      const p = await api('import-preview', { id });
      page(p.name + ' · v' + p.origin.version);
      const box = el('section', undefined, 'eo-section');
      box.append(el('p', '作者 ' + who(p.origin.author) + ' · ' + p.adoptions + ' 人公开请用', 'eo-meta'));
      standards(box, p);
      body.append(box);
      const knowledge = choices(
        '勾选要保留的公共知识',
        p.knowledge.map((k) => k.text),
      );
      const tastes = choices('勾选要采用的偏好', p.tastes);
      const record = choices('公开记录', ['以我的 GitHub 账号登记本次请用']);
      const actions = el('div', undefined, 'eo-actions');
      actions.append(
        button(
          '确认放入我的公寓',
          async () => {
            await api('adopt', { id, knowledge: knowledge(), tastes: tastes(), record: record().length > 0 });
            await home('all');
            status.textContent = '已保留所选内容。';
          },
          'eo-btn-main',
        ),
        back(),
      );
      body.append(actions);
    }
    async function publicCards(owned) {
      const entries = await api('public');
      page('公共专家');
      if (!entries.length) {
        body.append(el('p', '公共库暂时没有专家。', 'eo-empty'));
      } else {
        const list = el('div', undefined, 'eo-list');
        for (const p of entries) {
          const local = owned.find((c) => c.origin?.series === p.series && c.origin?.author === p.author);
          const hasUpdate = local && local.origin.version < p.version;
          const row = button(
            p.name + ' · ' + who(p.author) + ' · v' + p.version + (hasUpdate ? ' · 有新版本' : ''),
            () => imported(p.id),
            'eo-pub-row' + (hasUpdate ? ' update' : ''),
          );
          list.append(row);
        }
        body.append(list);
      }
      const actions = el('div', undefined, 'eo-actions');
      actions.append(back());
      body.append(actions);
    }
    function add(view) {
      page('培养专家');
      const docSec = el('section', undefined, 'eo-section');
      docSec.append(el('h3', '从官方文档起草', 'eo-subhead'));
      const name = field(docSec, '专家名', el('input'));
      name.placeholder = '例如：前端组件规范 / 接口安全 / 巡检运维';
      const url = field(docSec, '官方文档地址', el('input'));
      url.type = 'url';
      url.placeholder = 'https://...';
      const docAct = el('div', undefined, 'eo-actions');
      docAct.append(
        button(
          '读文档并起草',
          async () => {
            await api('official', { name: name.value, url: url.value });
            await home('all');
          },
          'eo-btn-main',
        ),
      );
      docSec.append(docAct);
      body.append(docSec);

      const entries = [
        ...(view.habits || []).map((text) => ({ from: 'habit', text })),
        ...(view.lessons || []).map((text) => ({ from: 'lesson', text })),
      ];
      if (entries.length) {
        const localSec = el('section', undefined, 'eo-section');
        localSec.append(el('h3', '从我的习惯或经验长出来', 'eo-subhead'));
        const selected = field(localSec, '已有习惯或经验', el('select'));
        for (const [i, x] of entries.entries()) selected.add(new Option(x.text, i));
        const grid = el('div', undefined, 'eo-grid');
        const template = field(grid, '适用楼层', el('select'));
        for (const [k, v] of Object.entries({ build: '开发', survey: '调研', research: '研究', writing: '写作', ops: '运营' }))
          template.add(new Option(v, k));
        const level = field(grid, '标准', el('select'));
        level.add(new Option('建议', 'advice'));
        level.add(new Option('必须', 'must'));
        localSec.append(grid);
        const trigger = field(localSec, '遇到什么工作时请它', el('input'));
        trigger.placeholder = '例如：做页面、写接口、查日志、调奖励';
        const localAct = el('div', undefined, 'eo-actions');
        localAct.append(
          button(
            '生成本地草稿',
            async () => {
              await api('personal', {
                ...entries[selected.value],
                name: name.value,
                template: template.value,
                trigger: trigger.value,
                level: level.value,
              });
              await home('all');
            },
            'eo-btn',
          ),
        );
        localSec.append(localAct);
        body.append(localSec);
      }
      const foot = el('div', undefined, 'eo-actions');
      foot.append(back());
      body.append(foot);
    }
    let filter = 'all';
    const FILTER_LABELS = { all: '全部', build: '开发', survey: '调研', writing: '写作', ops: '运营', research: '研究', guide: '指引' };
    const filterKeyOf = p => (p.templates || []).map(t => (['district', 'project', 'planning'].includes(t) ? 'guide' : t));
    async function home(tab) {
      const view = await api('view');
      page(tab === 'lobby' ? '本项目的大堂' : '专家公寓');
      const toolbar = el('div', undefined, 'eo-toolbar');
      toolbar.append(button(tab === 'lobby' ? '查看专家公寓' : '查看项目大堂', () => { filter = 'all'; return home(tab === 'lobby' ? 'all' : 'lobby'); }, 'eo-btn'));
      if (tab === 'all') {
        toolbar.append(
          button('培养专家', () => add(view), 'eo-btn-main'),
          button('浏览公共专家', () => publicCards(view.cards), 'eo-btn'),
          button(
            '同步到我的 Obsidian',
            async () => {
              await api('sync');
              await home('all');
              status.textContent = '已同步到 Obsidian。';
            },
            'eo-btn',
          ),
        );
      }
      if (tab === 'all' && view.vault) {
        toolbar.append(
          button(
            '更换经验库',
            async () => {
              await api('choose-vault');
              await home('all');
            },
            'eo-btn-quiet',
          ),
        );
      }
      body.append(toolbar);

      const drafts = el('div', undefined, 'eo-list');
      for (const p of view.drafts) {
        const d = el('details', undefined, 'eo-card draft');
        d.open = true;
        d.append(el('summary', '待你决定 · ' + p.name));
        const inner = el('div', undefined, 'eo-card-body');
        if (p.source) inner.append(el('p', p.source, 'eo-meta'));
        standards(inner, { ...p, used: 0, blocked: 0 });
        for (const k of p.knowledge) inner.append(el('p', k.text, 'eo-item'));
        const actions = el('div', undefined, 'eo-actions');
        actions.append(
          button(
            '留下',
            async () => {
              await api('keep', { id: p.id });
              await home(tab);
            },
            'eo-btn-main',
          ),
          button(
            '放弃草稿',
            async () => {
              await api('discard', { id: p.id });
              await home(tab);
            },
            'eo-btn-quiet',
          ),
        );
        inner.append(actions);
        d.append(inner);
        drafts.append(d);
      }
      if (drafts.childElementCount) body.append(drafts);

      const list = tab === 'lobby' ? view.cards.filter((p) => p.present || p.dismissed) : view.cards;
      const filters = el('div', undefined, 'eo-filters');
      const cards = el('div', undefined, 'eo-list');
      function drawCards() {
        const visible = filter === 'all' ? list : list.filter((p) => filterKeyOf(p).includes(filter));
        const rows = [];
        for (const p of visible) {
          const card = el('details', undefined, 'eo-card' + (p.dismissed ? ' muted' : '')),
            summary = el('summary');
          summary.append(
            el('span', p.name, 'eo-card-name'),
            el('small', '请过 ' + p.used + ' 次 · 挡下 ' + p.blocked + ' 个问题', 'eo-card-stat'),
          );
          card.append(summary);
          const inner = el('div', undefined, 'eo-card-body');
          standards(inner, p);
          for (const note of p.advice || []) inner.append(el('p', '本楼交付建议 · ' + note, 'eo-advice'));
          if (p.origin) inner.append(el('small', '来自公共库 · ' + who(p.origin.author) + ' · v' + p.origin.version, 'eo-stat'));
          for (const k of p.knowledge) inner.append(el('p', k.source + ' · ' + k.text, 'eo-item'));
          for (const t of p.tastes) inner.append(el('p', '偏好 · ' + t, 'eo-item'));
          const actions = el('div', undefined, 'eo-actions');
          if (p.present || p.dismissed) {
            actions.append(
              button(
                p.dismissed ? '请回本楼' : '请出本楼',
                async () => {
                  await api(p.dismissed ? 'restore' : 'dismiss', { id: p.id });
                  await home(tab);
                },
                'eo-btn',
              ),
            );
          }
          if (view.vault) actions.append(button('打开 Obsidian 卡片', () => api('open', { id: p.id }), 'eo-btn'));
          actions.append(button('分享', () => share(p.id), 'eo-btn-quiet'));
          inner.append(actions);
          card.append(inner);
          rows.push(card);
        }
        cards.replaceChildren(...rows);
      }
      if (!list.length && !view.drafts.length) {
        body.append(el('p', '开工时，层主管会按这项工作的需要请专家到大堂。', 'eo-empty'));
      } else if (list.length > 4) {
        const presentKeys = ['all', ...['build', 'survey', 'writing', 'ops', 'research', 'guide'].filter((k) => list.some((p) => filterKeyOf(p).includes(k)))];
        if (!presentKeys.includes(filter)) filter = 'all';
        const rebuildFilters = () => {
          filters.replaceChildren(...presentKeys.map((k) => {
            const count = k === 'all' ? list.length : list.filter((p) => filterKeyOf(p).includes(k)).length;
            const chip = el('button', FILTER_LABELS[k] + ' (' + count + ')', 'eo-filter' + (filter === k ? ' on' : ''));
            chip.type = 'button';
            chip.setAttribute('aria-pressed', String(filter === k));
            chip.onclick = () => { filter = k; rebuildFilters(); drawCards(); };
            return chip;
          }));
        };
        rebuildFilters();
        body.append(filters);
      }
      if (list.length) {
        drawCards();
        body.append(cards);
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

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
  const SVG_NS = 'http://www.w3.org/2000/svg';
  const AI_NAMES = { claude: 'Claude', codex: 'ChatGPT', antigravity: 'Gemini', deepseek: 'DeepSeek', kimi: 'Kimi', grok: 'Grok', glm: 'GLM' };
  const AI_COLOURS = { claude: '#d97757', codex: '#10a37f', antigravity: 'var(--ai-antigravity, #4285f4)', deepseek: 'var(--ai-deepseek, #7c5cff)', kimi: 'var(--ai-kimi, #5b6b8a)', grok: '#5a554e', glm: 'var(--ai-glm, #2e6fd8)' };
  const SHIRTS = ['#c0674a', '#4f7a5a', 'var(--art-blue, #3f7fd0)', 'var(--art-violet, #8a64c0)', '#c49a4a', '#3d9a7a', '#b5583a', 'var(--art-blue-2, #6d87a6)'];
  const HAIR = ['#3b2f26', '#6b4a2f', '#1f1d1a', '#8a6a4a', '#4a453f'];
  const SCENE_W = 180, SCENE_H = 42;
  const hashOf = text => { let h = 7; for (const c of String(text)) h = (h * 31 + c.codePointAt(0)) >>> 0; return h; };
  const rect = (x, y, w, h, fill, op = 1) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" fill="${fill}"${op < 1 ? ` opacity="${op}"` : ''}/>`;
  const deskBlock = (x, y, w) => rect(x, y, w, 3, '#c49a70') + rect(x, y + 3, w, 2, '#8a6a4a') + rect(x + 3, y + 5, 3, 7, '#7d5d40') + rect(x + w - 6, y + 5, 3, 7, '#7d5d40');

  function inferRoleKind(label, template, job = '') {
    const s = String(label || '') + ' ' + String(job || '');
    if (/设计|界面|UI|前端|样式|视觉|配色|排版/i.test(s)) return 'designer';
    if (/测试|用例|QA|单测|回归|检查员|验收|挑刺/i.test(s)) return 'tester';
    if (/安全|漏洞|审计|鉴权|权限|隐私/i.test(s)) return 'security';
    if (/文档|README|手册|说明|撰稿|写论文|写作|主笔|润色/i.test(s)) return 'writer';
    if (/调研|竞品|对比|选型|出处|资料|分析/i.test(s)) return 'surveyor';
    if (/运维|巡检|监控|日志|例行|定时|部署|告警/i.test(s)) return 'ops';
    if (/实验|训练|奖励|科研|仿真|算法/i.test(s)) return 'researcher';
    if (/规划|架构|拆解|大纲/i.test(s)) return 'planner';
    if (template === 'survey') return 'surveyor';
    if (template === 'writing') return 'writer';
    if (template === 'ops') return 'ops';
    if (template === 'research') return 'researcher';
    return 'dev';
  }

  // The person's own team roles (custom-roles.js) only take part in building software: their steps are 规划 / 写 / 复核 / 检查 / 补充
  // of a module. Other floors (调研、研究、写作、运维) never hand them work, so they are not drawn there (2026-12-01: a 前端规划师 sat in
  // the 调研层 office because its summary says 规划 and 检查).
  function rolesForFloor(f, customRoles) {
    if (!Array.isArray(customRoles) || !customRoles.length) return [];
    return (f.template || 'build') === 'build' ? customRoles : [];
  }

  function buildSceneMarkup(template, state, working, hasAlert, f = null, customRoles = []) {
    let s = '';
    const isShell = state === 'shell';
    if (!isShell) {
      s += rect(0, 35, SCENE_W, 2, '#d5cab8') + rect(0, 37, SCENE_W, 5, '#c9a77e')
        + Array.from({ length: 8 }, (_, i) => rect(i * 24 + 4, 37, 1, 5, '#b08a63', 0.45)).join('');
      s += rect(89, 0, 2, 3, '#6b645b') + rect(84, 3, 12, 2, working || hasAlert ? '#f2c46b' : '#b8afa3');
      if (working) s += rect(76, 5, 28, 12, '#f2c46b', 0.14);
    } else {
      s += rect(0, 36, SCENE_W, 6, '#c8c0b4') + rect(8, 30, SCENE_W - 16, 2, '#a77f5b') + rect(8, 32, SCENE_W - 16, 1, '#7d5d40');
      for (const sx of [10, 166]) s += rect(sx, 2, 3, 34, '#6b645b');
      s += rect(10, 14, 24, 2, '#8b8378', 0.7) + rect(SCENE_W - 34, 14, 24, 2, '#8b8378', 0.7);
      for (let i = 0; i < 6; i++) {
        s += rect(14 + i * 3, 16 + i * 2, 2, 2, '#7b746b') + rect(30 - i * 3, 16 + i * 2, 2, 2, '#7b746b');
        s += rect(SCENE_W - 32 + i * 3, 16 + i * 2, 2, 2, '#7b746b') + rect(SCENE_W - 16 - i * 3, 16 + i * 2, 2, 2, '#7b746b');
      }
      s += rect(20, 32, 8, 4, '#c0674a') + rect(29, 32, 8, 4, '#b5583a') + rect(24, 28, 8, 4, '#c8775a');
      s += rect(144, 6, 16, 13, 'var(--art-blue, #3f7fd0)') + rect(146, 8, 12, 9, 'var(--art-water-2, #dceafb)');
      if (template === 'survey') s += rect(148, 10, 5, 5, '#c0674a', 0.6) + rect(154, 10, 5, 5, '#4f9a62', 0.6);
      else if (template === 'writing') s += rect(148, 10, 8, 1, 'var(--art-blue, #3f7fd0)') + rect(148, 12, 9, 1, 'var(--art-blue, #3f7fd0)') + rect(148, 14, 7, 1, '#c0674a');
      else if (template === 'ops') s += rect(148, 10, 3, 5, '#4f9a62') + rect(152, 12, 3, 3, '#f2c14e') + rect(156, 9, 3, 6, 'var(--art-blue, #3f7fd0)');
      else s += rect(148, 10, 8, 1, 'var(--art-blue, #3f7fd0)') + rect(148, 12, 6, 1, 'var(--art-blue, #3f7fd0)') + rect(148, 14, 9, 1, 'var(--art-blue, #3f7fd0)');
      s += rect(120, 25, 14, 5, '#d99a3a') + rect(125, 24, 4, 2, '#6b645b');
      return s;
    }

    const roleText = [...(customRoles || []).map(r => (r.name || '') + ' ' + (r.summary || '')), f?.goal || ''].join(' ');
    if (template === 'survey') {
      s += rect(8, 5, 36, 32, '#7d5d40') + rect(10, 7, 32, 8, '#4a3d31') + rect(10, 17, 32, 8, '#4a3d31') + rect(10, 27, 32, 8, '#4a3d31');
      const books = ['#c0674a', '#4f9a62', 'var(--art-blue, #3f7fd0)', '#e0b44c', '#f4efe6', 'var(--art-violet, #8a64c0)'];
      [8, 18, 28].forEach((by, row) => {
        for (let i = 0; i < 6; i++) s += rect(12 + i * 5, by + (i % 2), 4, 7 - (i % 2), books[(i + row) % books.length]);
      });
      s += rect(50, 6, 30, 15, '#c9a77e') + rect(52, 8, 12, 11, '#fdfcfa') + rect(66, 8, 12, 11, '#fdfcfa')
        + rect(54, 10, 7, 1, '#c0674a') + rect(54, 13, 8, 1, '#6b645b') + rect(54, 16, 5, 2, '#4f9a62')
        + rect(68, 10, 7, 1, 'var(--art-blue, #3f7fd0)') + rect(68, 13, 8, 1, '#6b645b') + rect(68, 16, 6, 2, '#e0b44c');
      s += deskBlock(110, 25, 58);
      s += rect(118, 22, 16, 3, '#fdfcfa') + rect(125, 22, 2, 3, '#cfc5b6') + rect(140, 21, 10, 4, '#f1ebe2') + rect(142, 22, 6, 1, '#6b645b');
      s += rect(156, 21, 5, 4, 'var(--art-water, #8ec5eb)') + rect(154, 23, 3, 2, '#6b645b');
    } else if (template === 'research') {
      s += rect(10, 6, 48, 19, '#4a453f') + rect(12, 8, 44, 15, 'var(--art-screen, #252e38)');
      const trace = working ? '#8ff5cf' : 'var(--art-line, #6fa3e8)';
      s += rect(15, 19, 5, 2, trace) + rect(22, 17, 5, 4, trace) + rect(29, 15, 5, 6, trace) + rect(36, 12, 5, 9, '#f2c14e') + rect(43, 10, 8, 11, '#8ff5cf');
      s += rect(14, 9, 3, 2, '#d9604a') + rect(19, 9, 3, 2, '#f2c14e') + rect(24, 9, 3, 2, '#4f9a62');
      s += deskBlock(102, 25, 68);
      s += rect(110, 19, 6, 6, 'var(--art-blue, #3f7fd0)') + rect(112, 16, 2, 3, 'var(--art-water, #b8d7f5)') + rect(120, 20, 6, 5, '#4f9a62') + rect(122, 17, 2, 3, '#c7ebd2');
      s += rect(138, 16, 14, 9, '#6b645b') + rect(140, 18, 10, 5, '#a39e95') + rect(142, 25, 6, 2, '#4a453f');
      s += rect(158, 22, 8, 3, '#fdfcfa') + rect(159, 23, 6, 1, '#c0674a');
    } else if (template === 'writing') {
      s += rect(10, 6, 30, 18, '#fdfcfa') + rect(9, 5, 32, 1, '#8a6a4a') + rect(9, 24, 32, 1, '#8a6a4a');
      s += rect(13, 9, 12, 2, '#c0674a') + rect(13, 13, 22, 1, '#77726a') + rect(13, 16, 18, 1, '#77726a') + rect(13, 19, 20, 1, '#4f7a5a');
      s += rect(34, 8, 4, 4, '#f2c14e');
      s += rect(48, 12, 20, 25, '#8a6a4a') + rect(50, 14, 16, 8, '#4a3d31') + rect(50, 24, 16, 8, '#4a3d31')
        + rect(52, 15, 4, 7, '#c0674a') + rect(57, 16, 4, 6, '#4f9a62') + rect(62, 15, 3, 7, '#e0b44c');
      s += deskBlock(96, 25, 72);
      s += rect(104, 19, 3, 6, '#b8913f') + rect(100, 14, 11, 5, '#4f7a5a') + rect(102, 19, 7, 3, '#f2c46b', working ? 0.55 : 0.25);
      s += rect(120, 22, 18, 3, '#fdfcfa') + rect(122, 23, 10, 1, '#4a453f') + rect(144, 19, 14, 6, '#f4efe6') + rect(144, 21, 14, 1, '#cfc5b6');
      s += rect(161, 21, 4, 4, 'var(--art-screen, #2b3440)');
    } else if (template === 'ops') {
      s += rect(12, 7, 16, 16, '#8a6a4a') + rect(14, 9, 12, 12, '#fdfcfa') + rect(19, 11, 2, 5, '#2b2926') + rect(20, 14, 4, 2, '#c0674a');
      s += rect(34, 7, 40, 16, '#4a453f') + rect(36, 9, 36, 12, 'var(--art-screen, #252e38)')
        + rect(39, 11, 4, 4, '#4f9a62') + rect(46, 12, 22, 2, '#8ff5cf')
        + rect(39, 16, 4, 4, working ? '#f2c14e' : '#4f9a62') + rect(46, 17, 18, 2, 'var(--art-line, #6fa3e8)');
      s += deskBlock(96, 25, 72);
      s += rect(104, 11, 12, 14, '#3a3631') + rect(106, 13, 8, 2, '#4f9a62') + rect(106, 17, 8, 2, working ? '#f2c14e' : '#8ff5cf') + rect(106, 21, 8, 2, '#4f9a62');
      s += rect(122, 15, 22, 10, '#4a453f') + rect(124, 17, 18, 6, 'var(--art-screen, #2b3440)') + rect(126, 19, 12, 2, '#8ff5cf');
      s += rect(150, 20, 7, 5, '#c0674a') + rect(151, 19, 5, 1, '#f4efe6');
    } else {
      // build studio: plant, UI wireframe/palette board, QA/security pegboard, and dual IDE workstations
      s += rect(10, 26, 12, 11, '#c8775a') + rect(12, 18, 8, 8, '#4f9a62') + rect(10, 20, 4, 4, '#86c48f') + rect(18, 19, 4, 5, '#86c48f');
      const hasDesign = /设计|界面|前端|UI|样式/i.test(roleText);
      const hasGuard = /测试|安全|审计|检查/i.test(roleText);
      s += rect(30, 7, 26, 15, '#c9a77e') + rect(32, 9, 22, 11, '#fdfcfa')
        + rect(34, 11, 10, 2, hasDesign ? '#c86454' : 'var(--art-blue, #3f7fd0)')
        + rect(34, 15, 6, 3, hasDesign ? '#f2c14e' : '#4f9a62')
        + rect(42, 15, 9, 3, 'var(--art-line, #6fa3e8)');
      if (hasGuard) {
        s += rect(60, 8, 14, 12, '#4a453f') + rect(62, 10, 10, 8, 'var(--art-screen, #252e38)')
          + rect(64, 12, 3, 3, '#4f9a62') + rect(68, 13, 3, 2, '#f2c14e');
      }
      s += deskBlock(82, 25, 86);
      s += rect(92, 12, 26, 12, '#4a453f') + rect(94, 14, 22, 8, 'var(--art-screen, #252f3a)')
        + rect(96, 15, 12, 1, '#8ff5cf') + rect(96, 17, 16, 1, 'var(--art-line, #6fa3e8)') + rect(96, 19, 9, 1, '#8ff5cf') + rect(102, 24, 6, 1, '#6b645b');
      s += rect(122, 12, 26, 12, '#4a453f') + rect(124, 14, 22, 8, 'var(--art-screen, #252f3a)')
        + rect(126, 15, 14, 1, '#f2c14e') + rect(126, 17, 17, 1, '#8ff5cf') + rect(126, 19, 11, 1, '#8ff5cf') + rect(132, 24, 6, 1, '#6b645b');
      s += rect(154, 18, 8, 7, '#3a3631') + rect(157, 20, 2, 2, working ? '#8ff5cf' : '#4f9a62');
      s += rect(84, 21, 5, 4, '#f4efe6') + rect(85, 22, 3, 1, '#6b4a2f');
    }
    return s;
  }

  function makeSceneSvg(template, state, working, hasAlert, f, customRoles) {
    const svg = document.createElementNS(SVG_NS, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + SCENE_W + ' ' + SCENE_H);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('class', 'fl-scene');
    svg.setAttribute('shape-rendering', 'crispEdges');
    svg.setAttribute('aria-hidden', 'true');
    svg.innerHTML = buildSceneMarkup(template, state, working, hasAlert, f, customRoles);
    return svg;
  }

  function personMiniSvg(name) {
    const h = hashOf(name);
    const shirt = SHIRTS[h % SHIRTS.length], hair = HAIR[(h >>> 4) % HAIR.length];
    const rows = ['..HHHH..', '.HHHHHH.', '.HSSSSH.', '.SESSES.', '.SSSSSS.', '.CCCCCC.', 'CCCCCCCC', '.CCCCCC.'];
    const fill = { H: hair, S: '#f1c9a5', E: '#1f1d1a', C: shirt };
    const paths = {};
    rows.forEach((row, y) => [...row].forEach((c, x) => { if (fill[c]) (paths[c] = paths[c] || []).push('M' + x + ' ' + y + 'h1v1h-1z'); }));
    const pic = document.createElementNS(SVG_NS, 'svg');
    pic.setAttribute('viewBox', '0 0 8 8');
    pic.setAttribute('class', 'fl-lobby-person');
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    pic.innerHTML = Object.entries(paths).map(([c, d]) => '<path fill="' + fill[c] + '" d="' + d.join('') + '"/>').join('');
    return pic;
  }

  const ROLE_ICON_GRIDS = {
    designer: [['..CCCC..', '.CCYYCC.', 'CCWWWWCC', 'CCWWWWCC', '.CCKCKC.', '..CCCC..'], { C: '#c86454', Y: '#f2c14e', W: '#fdfcfa', K: '#4f9a62' }],
    dev: [['KKKKKKKK', 'KggggggK', 'KgWWWWgK', 'KgWggWgK', 'KggggggK', 'KKKKKKKK'], { K: '#3a3631', g: '#4f9a62', W: '#8ff5cf' }],
    tester: [['.GGGGGG.', 'GGGGGGGG', 'GGGGWGgG', 'GGGWGGgG', '.GWGGGG.', '..GGGG..'], { G: '#4f9a62', g: '#3a7a4a', W: '#fdfcfa' }],
    security: [['.YYYYYY.', 'YYYYYYYY', 'YYGGGGYY', 'YYGGGGYY', '.YYYYYY.', '..YYYY..'], { Y: '#e0b44c', G: '#4f9a62' }],
    writer: [['.WWWWWW.', 'WKKKKKKW', 'WWWWWWWC', 'WKKKKKWC', 'WWWWWWWC', '.WWWWWW.'], { W: '#f4efe6', K: '#6b645b', C: '#c86454' }],
    surveyor: [['..LLLL..', '.LWWWWL.', 'LWWWWWWL', '.LWWWWL.', '..LLLLK.', '......KK'], { L: 'var(--art-blue, #3f7fd0)', W: 'var(--art-water-2, #e8f3ff)', K: '#4a453f' }],
    ops: [['.KKKKKK.', 'KGGGGGGK', 'KggggggK', 'KYYYYYYK', 'KGGGGGGK', '.KKKKKK.'], { K: '#4a453f', G: '#4f9a62', g: '#8ff5cf', Y: '#f2c14e' }],
    planner: [['LLLLLLLL', 'LWWWWWWL', 'LWLWWLWL', 'LWWWWWWL', 'LLLLLLLL', '........'], { L: 'var(--art-blue, #3f7fd0)', W: '#fdfcfa' }],
    researcher: [['..KKKK..', '...KK...', '..GGGG..', '.GggggG.', 'GGGGGGGG', '.GGGGGG.'], { K: '#6b645b', G: '#3f8a77', g: '#8ff5cf' }],
  };

  function roleMiniSvg(kind) {
    const entry = ROLE_ICON_GRIDS[kind] || ROLE_ICON_GRIDS.dev;
    const [rows, palette] = entry;
    const paths = {};
    rows.forEach((row, y) => [...row].forEach((c, x) => {
      if (palette[c]) (paths[c] = paths[c] || []).push('M' + x + ' ' + y + 'h1v1h-1z');
    }));
    const pic = document.createElementNS(SVG_NS, 'svg');
    pic.setAttribute('viewBox', '0 0 8 6');
    pic.setAttribute('class', 'fl-role-ico');
    pic.setAttribute('shape-rendering', 'crispEdges');
    pic.setAttribute('aria-hidden', 'true');
    pic.innerHTML = Object.entries(paths).map(([c, d]) => '<path fill="' + palette[c] + '" d="' + d.join('') + '"/>').join('');
    return pic;
  }

  function roleVerb(template, job, working, need) {
    if (need) return '等你确认';
    if (template === 'survey') return /点|查|复|核/.test(job) ? '核对出处' : '查方案';
    if (template === 'research') {
      // job may come as "实验执行 实验" (seat title and job together)
      if (/(?:^|\s)实验$|实验执行/.test(job)) return working ? '跑实验' : '看实验';
      if (/点|查|评/.test(job)) return '点评方案';
      return /算法/.test(job) ? '写算法' : '定路线';
    }
    if (template === 'writing') return /点|查|审/.test(job) ? '核对引用' : '写正文';
    if (template === 'ops') return /复|查/.test(job) ? '基线复核' : '巡检中';
    if (/设计|界面|前端/.test(job)) return '调界面';
    if (/测|qa/i.test(job)) return '跑测试';
    if (/安全|审/.test(job)) return '查安全';
    if (/文档|说明/.test(job)) return '写文档';
    if (/规划|架构/.test(job)) return '拆模块';
    return /检|查/.test(job) ? '查代码' : '敲代码';
  }

  function seatRoleTitle(template, job, matchedRoles, usedTitles = new Set()) {
    // Always the seat's own title: two AIs on the same job (a relay, two writers) both keep it. Taking the next free title instead
    // labelled a second writer 测试验收 and a second runner 实验规划, which says the wrong thing about who does what (2026-11-30).
    const pick = (candidates) => candidates.find(Boolean);
    if (template === 'survey') {
      return /点|查|复|核/.test(job) ? pick(['独立核查', '资料比对', '调研分析']) : pick(['调研分析', '独立核查', '资料比对']);
    }
    if (template === 'research') {
      if (job === '实验') return pick(['实验执行', '实验规划', '独立点评']);
      if (/点|查|评/.test(job)) return pick(['独立点评', '实验规划', '实验执行']);
      if (/算法/.test(job)) return pick(['算法设计', '实验规划', '独立点评']);
      return pick(['实验规划', '独立点评', '实验执行']);
    }
    if (template === 'writing') {
      return /点|查|审/.test(job) ? pick(['审校编辑', '结构大纲', '主笔作者']) : pick(['主笔作者', '审校编辑', '结构大纲']);
    }
    if (template === 'ops') {
      return /复|查/.test(job) ? pick(['异常复核', '基线维护', '值班巡检']) : pick(['值班巡检', '异常复核', '基线维护']);
    }
    if (/规划/.test(job)) return pick([matchedRoles.find(r => r.steps?.includes('plan'))?.name, '架构规划', '全栈开发']);
    if (/检|查|点评/.test(job)) return pick([matchedRoles.find(r => r.steps?.includes('review') || r.steps?.includes('check'))?.name, '测试验收', '安全审计']);
    return pick([matchedRoles.find(r => r.steps?.includes('write'))?.name, '全栈开发', '测试验收', '架构规划']);
  }

  function altProvider(base, defaultAi) {
    const pool = [...new Set([defaultAi?.research, defaultAi?.writing, defaultAi?.survey, defaultAi?.build, defaultAi?.ops, 'claude', 'codex', 'antigravity'].filter(Boolean))];
    return pool.find(p => p && p !== base) || (base === 'claude' ? 'antigravity' : 'claude');
  }

  const STANDBY_ROLES = {
    build: [
      { role: '开发工程师', roleKind: 'dev', job: '写代码', activeVerb: '敲代码', doneVerb: '已开发', idleVerb: '写代码' },
      { role: '测试验收', roleKind: 'tester', job: '查代码', activeVerb: '跑验收', doneVerb: '已验收', idleVerb: '查质量', critic: true },
    ],
    survey: [
      { role: '调研分析', roleKind: 'surveyor', job: '调研', activeVerb: '比方案', doneVerb: '已调研', idleVerb: '查资料' },
      { role: '独立核查', roleKind: 'tester', job: '点评', activeVerb: '核出处', doneVerb: '已复核', idleVerb: '交叉查', critic: true },
    ],
    writing: [
      { role: '主笔作者', roleKind: 'writer', job: '写正文', activeVerb: '写正文', doneVerb: '已定稿', idleVerb: '拟文稿' },
      { role: '审校编辑', roleKind: 'tester', job: '核对', activeVerb: '查引用', doneVerb: '已审校', idleVerb: '核出处', critic: true },
    ],
    ops: [
      { role: '值班巡检', roleKind: 'ops', job: '巡检', activeVerb: '盯指标', doneVerb: '已巡检', idleVerb: '排班巡检' },
      { role: '异常复核', roleKind: 'security', job: '复核', activeVerb: '查告警', doneVerb: '已确认', idleVerb: '对基线', critic: true },
    ],
    research: [
      { role: '实验研究员', roleKind: 'researcher', job: '实验', activeVerb: '跑实验', doneVerb: '已结题', idleVerb: '定实验' },
      { role: '独立点评', roleKind: 'planner', job: '点评', activeVerb: '评结论', doneVerb: '已复核', idleVerb: '查对照', critic: true },
    ],
  };

  // What model drives a figure (main.js drivers): the one it runs now when the office knows, else its AI's usual model.
  function usualDrive(data, provider) {
    return data.drivers?.[provider] || null;
  }
  const driveLine = drive => drive || '开工时按派活规则选模型';

  function floorAgents(f, data) {
    const shellJobs = {
      build: ['搭开发工位', '待建开发与测试工作台'],
      survey: ['设调研白板', '待建调研与取证工位'],
      writing: ['搭撰稿书桌', '待建写作与审校工位'],
      ops: ['装巡检机柜', '待建值班与监控工位'],
      research: ['搭实验架台', '待建实验与复核工位'],
    };
    const fallbackProvider = f.gate?.provider || (data.defaultAi && (data.defaultAi[f.template] || data.defaultAi.default)) || 'claude';
    if (f.state === 'shell') {
      const prep = shellJobs[f.template] || ['施工待建', '脚手架搭好了'];
      const ai = AI_NAMES[fallbackProvider] || fallbackProvider;
      return [{
        kind: 'worker',
        provider: fallbackProvider,
        key: f.id + ':worker:' + fallbackProvider,
        name: ai,
        job: prep[0],
        working: true,
        cap: '施工待建',
        sub: ai + ' · ' + prep[0],
        drive: usualDrive(data, fallbackProvider),
        tip: ai + ' · ' + (f.goal ? '毛坯待建：' + f.goal : prep[1]) + '（点此切换这一层，开工后自动建成正式办公室）',
      }];
    }
    const matchedRoles = rolesForFloor(f, data.customRoles);
    const criticProvider = altProvider(fallbackProvider, data.defaultAi);
    // The research floor has four seats: astra plans, Claude decides the algorithm, the runner does, another AI reviews (2026-11-29).
    const seats = f.template === 'research' ? 4 : 3;
    const candidates = [];
    for (const room of f.rooms || []) {
      for (const t of room.team || []) {
        if (!t || !t.provider) continue;
        const score = (t.working ? 4 : 0) + (room.need ? 2 : 0) + (room.done ? 0 : 1);
        candidates.push({
          kind: 'ai',
          provider: t.provider,
          job: t.job || '干活',
          working: Boolean(t.working || room.running),
          alert: Boolean(room.need),
          requestId: room.id,
          requestText: room.text || '',
          needWords: room.need?.words || '',
          drive: t.drive || usualDrive(data, t.provider),
          score,
        });
      }
    }
    candidates.sort((a, b) => b.score - a.score);
    const chosen = [], seenNames = new Set(), usedTitles = new Set();
    for (const c of candidates) {
      const roleTitle = seatRoleTitle(f.template, c.job, matchedRoles, usedTitles);
      const sig = c.provider + ':' + roleTitle;
      if (seenNames.has(sig)) continue;
      seenNames.add(sig);
      usedTitles.add(roleTitle);
      const ai = AI_NAMES[c.provider] || c.provider;
      const roleKind = inferRoleKind(roleTitle, f.template, c.job);
      const verb = roleVerb(f.template, roleTitle + ' ' + c.job, c.working, c.alert);
      chosen.push({
        ...c,
        roleKind,
        key: f.id + ':' + sig,
        name: roleTitle,
        cap: roleTitle,
        sub: ai + ' · ' + verb,
        tip: roleTitle + '（由 ' + ai + ' 负责 ' + c.job + '）· ' + (c.needWords ? c.needWords : c.working ? '正在' + verb + (c.requestText ? '：' + c.requestText : '') : verb + (c.requestText ? ' · ' + c.requestText : '')),
      });
      if (chosen.length >= seats) break;
    }
    const researchRunning = f.template === 'research' && f.research && Object.values(f.research).some(x => x && x.running);
    const researchAsk = f.template === 'research' && f.research && Object.values(f.research).find(x => x && x.ask);
    const opsRunning = f.template === 'ops' && f.routine && (f.routine.status === 'checking' || f.routine.status === 'working');
    const floorWorking = Boolean(researchRunning || opsRunning || (f.state === 'active' && f.requests?.length && (f.rooms || []).some(r => r.running)));
    const floorAlert = Boolean(researchAsk || f.pendingReopen);

    // Add configured custom roles (e.g. 界面设计师, 测试员, 安全员, 文档员) when space remains on the floor.
    for (const r of matchedRoles) {
      if (chosen.length >= seats) break;
      if (chosen.some(c => c.name === r.name)) continue;
      const roleKind = inferRoleKind(r.name, f.template, r.summary);
      const step = r.steps?.[0] || 'write';
      const fixed = (r.parts?.[step]?.ai) || r.ai;
      const provider = fixed?.provider || fallbackProvider;
      const ai = AI_NAMES[provider] || provider;
      const verb = roleVerb(f.template, r.name, floorWorking, floorAlert);
      usedTitles.add(r.name);
      chosen.push({
        kind: 'role',
        roleId: r.id,
        roleKind,
        provider,
        job: r.summary || r.name,
        working: floorWorking && f.state === 'active',
        alert: false,
        requestId: (f.requests && f.requests[0]) || null,
        key: f.id + ':role:' + r.id,
        name: r.name,
        cap: r.name,
        sub: ai + ' · ' + (f.state === 'done' ? '已参与' : verb),
        drive: fixed?.model ? '由 ' + ai + '（' + fixed.model + '）驱动' : usualDrive(data, provider),
        tip: r.name + '（' + ai + '）· ' + (r.summary || verb),
      });
    }

    // Ensure every scenario (build, survey, writing, ops, research) clearly displays active team roles even before tasks start.
    const defaults = STANDBY_ROLES[f.template] || STANDBY_ROLES.build;
    for (const d of defaults) {
      if (chosen.length >= 2) break;
      if (chosen.some(c => c.roleKind === d.roleKind || c.name === d.role)) continue;
      const provider = d.critic ? criticProvider : fallbackProvider;
      const ai = AI_NAMES[provider] || provider;
      const verb = floorAlert && !d.critic ? '等你确认' : floorWorking ? d.activeVerb : f.state === 'done' ? d.doneVerb : d.idleVerb;
      chosen.push({
        kind: 'ai',
        roleKind: d.roleKind,
        provider,
        job: d.job,
        working: floorWorking && !d.critic,
        alert: floorAlert && !d.critic,
        requestId: (f.requests && f.requests[0]) || null,
        key: f.id + ':' + d.roleKind + ':' + provider,
        name: d.role,
        cap: d.role,
        sub: ai + ' · ' + verb,
        drive: usualDrive(data, provider),
        tip: d.role + '（' + ai + '）· ' + (researchAsk ? researchAsk.ask.words : f.state === 'done' ? '这一层已经做好' : verb),
      });
    }
    return chosen.slice(0, seats);
  }

  function mount(host, { onSelect = () => {}, onAgentClick = null, onAdd = async () => {}, onRemove = async () => {},
    onRoutine = async () => {}, onInventory = async () => {}, onTopic = async () => {}, onExperts = () => {}, onOffice = null, onUseRelay = async () => {}, onDismissRelay = async () => {}, onResolveReopen = async () => {} }) {
    let data = { floors: [], templates: {}, selected: null, lobby: [], gate: null, defaultAi: null, customRoles: [] };
    let adding = false, pick = 'research', error = '';
    let intake = null;
    let topic = null, loading = false, signature = '';
    let prevSelected = null, opening = null, openingTimer = null;
    const prevStates = new Map();
    const constructing = new Map();
    // 现场 (2026-12-11, was 整栋楼 with every floor open): a floor opens when it is @'ed in the chat room (data.selected) or, with
    // nobody @'ed, when it waits on you; every other floor and the lobby stay one line. The ▾ on a row opens or shuts it by hand,
    // remembered per project folder; @'ing a floor again always opens it. ids are floor ids plus 'lobby'.
    let manual = new Map();
    const foldKey = () => 'floors.scene.' + (data.folder || '');
    function loadFolded() {
      try { const v = JSON.parse(localStorage.getItem(foldKey()) || '{}'); manual = new Map(Object.entries(v && typeof v === 'object' ? v : {}).map(([k, x]) => [String(k), Boolean(x)])); }
      catch { manual = new Map(); }
    }
    function keepFolded() { try { localStorage.setItem(foldKey(), JSON.stringify(Object.fromEntries(manual))); } catch { /* only a convenience */ } }
    function setFold(id, shut) { manual.set(id, !shut); keepFolded(); render(); }
    function foldButton(id, label, shut) {
      const t = el('button', 'fl-fold');
      t.type = 'button';
      t.setAttribute('aria-expanded', String(!shut));
      t.setAttribute('aria-label', (shut ? '展开' : '收起') + label);
      t.title = shut ? '展开看看' : '收成一行';
      t.addEventListener('click', e => { e.stopPropagation(); setFold(id, !shut); });
      return t;
    }
    const root = el('section', 'fl');
    root.setAttribute('aria-label', '这栋楼的楼层');
    host.append(root);

    // Hover card for figures (2026-12-05): who this is and which model drives it, in the app's own colours.
    const tipCard = el('div', 'fl-model-tip');
    tipCard.hidden = true;
    tipCard.setAttribute('role', 'tooltip');
    (document.body || host).append(tipCard);
    function showTip(target) {
      tipCard.replaceChildren(el('b', '', target.dataset.tipTitle || ''), el('span', '', target.dataset.tipDrive || ''));
      tipCard.hidden = false;
      const r = target.getBoundingClientRect(), w = tipCard.offsetWidth, h = tipCard.offsetHeight;
      const left = Math.max(6, Math.min(window.innerWidth - w - 6, r.left + r.width / 2 - w / 2));
      const top = r.top - h - 8 >= 6 ? r.top - h - 8 : r.bottom + 8;
      tipCard.style.left = left + 'px';
      tipCard.style.top = top + 'px';
    }
    root.addEventListener('mouseover', e => {
      const target = e.target.closest?.('[data-tip-title]');
      if (target && root.contains(target)) showTip(target); else tipCard.hidden = true;
    });
    root.addEventListener('mouseleave', () => { tipCard.hidden = true; });
    root.addEventListener('scroll', () => { tipCard.hidden = true; }, true);

    // A topic's three floors each carry the whole 课题 in their goal (research-topic.js): on the card the quoted 课题 reads 本课题
    // and the rest is cut to a line, so the cards do not repeat one long paragraph (2026-12-11 实测). Quoted 「课题」 read as a
    // placeholder left unfilled (2026-12-12 实测).
    function shortGoal(goal) {
      const g = String(goal || '').replace(/「[^」]{12,}」/g, '本课题').trim();
      return g.length > 30 ? g.slice(0, 29) + '…' : g;
    }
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
      if (f.state === 'shell') return shortGoal(f.goal) || '还没开工';
      const n = f.requests.length;
      return (f.goal ? shortGoal(f.goal) + ' · ' : '') + (n ? n + ' 条需求' : '还没有需求');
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

    function render() {
      const floors = data.floors;
      const building = el('div', 'fl-building');
      // (2026-12-02) the building is a picture now: no buttons on the roof. 加一层、研究课题、接手已有进度 are said to the project
      // assistant (assistant-intents.js), which opens the same forms below (openAdd / openTopic / openInventory).
      const roof = el('div', 'fl-roof');
      roof.append(el('span', 'fl-scene-hint', '@ 到哪，这里就亮到哪'));
      building.append(roof);
      if (intake) building.append(intakeForm(intake, data, onInventory, () => { intake = null; render(); }));
      for (const f of [...floors].reverse()) {
        const isConstructing = constructing.has(f.id);
        const floorRoles = rolesForFloor(f, data.customRoles);
        const agents = floorAgents(f, data);
        const hasAlert = agents.some(a => a.alert);
        const working = agents.some(a => a.working);
        const byHand = manual.get(String(f.id));
        const shut = !(data.selected === f.id || (byHand ?? (!data.selected && hasAlert)));
        const sv = f.swarm || f.steps?.swarmView || null;
        const row = el('div', 'fl-floor ' + f.state + ' t-' + f.template + (data.selected === f.id ? ' on' : '') + (isConstructing ? ' is-constructing' : '') + (shut ? ' is-folded' : '') + (!shut && opening === f.id ? ' is-opening' : '') + (sv ? ' has-swarm s-' + (sv.status || 'armed') : ''));
        row.dataset.floorId = f.id;

        const head = el('div', 'fl-floor-head');
        const b = el('button', 'fl-floor-main');
        b.type = 'button';
        b.setAttribute('aria-pressed', String(data.selected === f.id));
        const text = el('span', 'fl-text');
        const name = el('span', 'fl-name');
        // (5th CartPole run) a project with nothing in it yet keeps a placeholder floor; it read 「1F 开发层 待建」 before the project card
        // was even confirmed, for a research project. Until a request lands, it is just the empty lot.
        const lot = f.virtual && !(f.requests || []).length;
        if (lot) name.append(el('b', '', '还没有楼层'));
        else name.append(el('b', '', f.name), el('span', 'fl-chip', f.templateName), el('span', 'fl-state', f.state === 'active' && f.steps?.paused ? '已暂停' : STATE[f.state] || ''));
        if (!lot && sv) {
          const badge = el('span', 'fl-swarm s-' + (sv.status || 'armed'));
          if (sv.status === 'active') badge.append(el('span', 'fl-swarm-dot'));
          const label = window.FloorSteps?.swarmBadge ? window.FloorSteps.swarmBadge(sv)
            : (sv.status === 'active' ? '蜂群 ' + sv.active + '/' + sv.limit + '路' : '蜂群 ×' + sv.limit);
          badge.append(document.createTextNode(label));
          const adjText = Array.isArray(sv.adjustments) && sv.adjustments.length
            ? ' · ' + sv.adjustments.map(a => a && a.text).filter(Boolean).join('；')
            : '';
          badge.title = (sv.scope ? sv.scope + ' · ' : '') + (sv.summary || '') + (sv.capReason ? '（' + sv.capReason + '）' : '') + adjText + (sv.cost?.detail ? ' · ' + sv.cost.detail : '');
          name.append(badge);
        }
        const what = el('span', 'fl-what', lot ? '跟项目总管说要做什么，楼层会自己建起来' : (sv && sv.status === 'active' ? sv.scope + ' · ' + sv.summary : floorWords(f)));
        if (f.goal) what.title = f.goal;
        text.append(name, what);
        b.append(el('span', 'fl-level', lot ? '' : f.level + 'F'), text);
        b.addEventListener('click', () => onSelect(data.selected === f.id ? null : f.id));
        head.append(b);

        // folded: the picture is gone, so the row keeps the one thing worth knowing at a glance
        if (shut && hasAlert) head.append(el('span', 'fl-fold-alert', '等你确认'));
        else if (shut && working && f.state !== 'shell') head.append(el('span', 'fl-fold-busy', '在做'));
        else if (shut && f.state === 'done') head.append(el('span', 'fl-fold-done', '✓ 做完了'));
        else if (shut && f.state === 'shell' && !lot) head.append(el('span', 'fl-fold-idle', '待建'));
        head.append(foldButton(String(f.id), f.level + 'F ' + f.name, shut));

        // 办公室 and 拆掉 are said to the assistant now (「看看研究层办公室」「拆掉写作层」)
        row.append(head);
        if (shut) { building.append(row); continue; }
        const facade = el('div', 'fl-facade');
        facade.title = f.level + 'F ' + f.name + ' · 点楼层切换对话，点窗内角色查看或进入工作';
        facade.addEventListener('click', () => onSelect(data.selected === f.id ? null : f.id));
        facade.append(makeSceneSvg(f.template, f.state, working, hasAlert, f, floorRoles));

        const agentsLayer = el('div', 'fl-agents' + (agents.length > 3 ? ' four' : ''));
        const slots = agents.length === 1 ? [36] : agents.length === 2 ? [27, 68] : agents.length === 3 ? [18, 49, 80] : [13, 38, 62, 87];
        agents.forEach((a, idx) => {
          // a figure in the window, not a button: a click anywhere on the floor enters that floor
          const btn = el('span', 'fl-win-agent' + (a.kind === 'worker' ? ' is-worker' : ' is-role') + (a.working ? ' is-working' : ''));
          btn.style.left = slots[idx] + '%';
          btn.dataset.roleKind = a.roleKind || a.kind || 'ai';
          // the hover card (showTip) says the role and the model behind it; title='' keeps the facade's own tooltip away
          btn.title = '';
          btn.dataset.tipTitle = a.tip;
          btn.dataset.tipDrive = driveLine(a.drive);
          btn.setAttribute('role', 'img');
          btn.setAttribute('aria-label', a.tip + '。' + driveLine(a.drive));
          if (a.provider) btn.style.setProperty('--bird', AI_COLOURS[a.provider] || 'var(--muted)');
          const bird = el('span', 'bird' + (a.working ? ' active' : ''));
          const sprite = a.kind === 'worker'
            ? window.Mascots?.worker?.(a.provider)
            : (a.roleKind && window.Mascots?.role
              ? window.Mascots.role(a.roleKind, a.working, a.provider)
              : window.Mascots?.picture?.(a.provider, a.working ? 'side' : 'front'));
          if (sprite) bird.append(sprite);
          if (a.alert) bird.append(el('span', 'fl-win-alert', '!'));
          btn.append(bird);
          const cap = el('span', 'fl-win-cap');
          if (a.kind !== 'worker' && a.roleKind) cap.append(roleMiniSvg(a.roleKind));
          cap.append(el('span', 'fl-win-cap-txt', a.cap));
          btn.append(cap);
          if (a.sub) btn.append(el('span', 'fl-win-sub', a.sub));
          agentsLayer.append(btn);
        });
        facade.append(agentsLayer, el('div', 'fl-panes'));
        if (hasAlert) facade.append(el('span', 'fl-win-badge', '等你确认'));
        if (isConstructing) facade.append(el('div', 'fl-build-fx'));
        row.append(facade);

        building.append(row);
        if (f.routine) {
          const r = f.routine, box = el('div', 'fl-banner'), body = el('div', 'fl-banner-text');
          const words = { scheduled: '已排好时间', skipped: '检查过，没有新变化', checking: '正在查有没有变化', working: '正在整理简报',
            paused: '已暂停', done: '报告已更新', waiting: '等待重试', started: '已按时开工' };
          const work = r.schedule?.action === 'work';
          body.append(el('div', '', window.RoutineSchedule.words(r.schedule)),
            ...(r.note ? [el('p', 'note', '补充关注：' + r.note)] : []),
            el('p', 'note',
            (words[r.status] || '') + (r.checked ? ' · ' + new Date(r.checked).toLocaleString() : '') + (r.error ? ' · ' + r.error : '')));
          if (work) {
            const last = r.runs?.at(-1);
            body.append(el('p', 'note', r.authorized ? '已批准例行授权：到点自动开工，做完只开合并请求。'
              : '还没批准：进这一层说「批准例行任务」，批准一次后到点自动开工。'));
            if (last) body.append(el('p', 'note', '上次：' + new Date(last.at).toLocaleString() + (last.blocked ? ' · 没有开工：' + last.blocked : ' · 已新建需求并开工')));
          }
          if (r.reports?.length) {
            const last = r.reports.at(-1), details = el('details'); details.append(el('summary', '', '查看最近报告'), el('pre', 'tech-text', last.body + (last.note ? '\n\n' + last.note : '')));
            body.append(details);
          }
          // 现在检查、暂停、恢复、存进笔记: said to this floor (floor-talk in main.js)
          body.append(el('p', 'note', r.enabled ? '想马上查一次、暂停或存进笔记，进这一层说一句就行。' : '已暂停，进这一层说「恢复」就接着查。'));
          box.append(body); building.append(box);
        }
      }

      // the lobby (experts and gatekeeper) sits in the roof link + shared ground glass strip under 1F
      // (2026-12-01) no 「查看大堂专家」 link on the roof any more: the lobby strip below already opens the same place

      const lobbyResidents = [...new Set([...(data.lobby || []), ...floors.flatMap(f => f.experts || [])].filter(Boolean))];
      // the bird is the project assistant, coloured by the AI that answers routine turns now (not a floor's planner)
      const gateProvider = data.assistant?.provider || data.gate || floors.find(f => f.gate?.provider)?.gate?.provider || data.defaultAi?.default || 'claude';
      // (2026-12-02) a picture too: 「叫个专家来」「看看专家席」 said to the assistant opens the experts
      const lobbyShut = !(manual.get('lobby') ?? false);
      const lobbyStrip = el('div', 'fl-lobby-strip' + (lobbyShut ? ' is-folded' : ''));
      lobbyStrip.title = '想调整专家，跟项目总管说「叫个专家来」或「看看专家席」';
      const lHead = el('div', 'fl-lobby-head');
      lHead.append(el('b', '', '大堂 · 总管' + (lobbyResidents.length ? ' + ' + lobbyResidents.length + ' 位专家' : '')), foldButton('lobby', '大堂', lobbyShut));
      const lGlass = el('div', 'fl-lobby-glass');
      const gateBird = el('span', 'bird');
      gateBird.style.setProperty('--bird', AI_COLOURS[gateProvider] || 'var(--muted)');
      const gatePic = window.Mascots?.picture?.(gateProvider, 'front');
      if (gatePic) gateBird.append(gatePic);
      gateBird.title = '';
      gateBird.dataset.tipTitle = '项目助手';
      gateBird.dataset.tipDrive = (data.assistant?.drive ? driveLine(data.assistant.drive) : driveLine(data.drivers?.[gateProvider])) +
        '。日常问答走便宜快速档，只有纠错、方案权衡、带图时才临时换强模型';
      lGlass.append(gateBird);
      for (const exp of lobbyResidents.slice(0, 4)) {
        const seat = el('span', 'fl-lobby-seat');
        seat.title = '';
        seat.dataset.tipTitle = '专家「' + exp + '」';
        seat.dataset.tipDrive = '专家本身不单独调用模型：TA 的清单写进干活 AI 的要求里，再由各层负责复核的 AI 逐项核对';
        seat.append(personMiniSvg(exp));
        lGlass.append(seat);
      }
      lGlass.append(el('span', 'fl-lobby-count', lobbyResidents.length ? lobbyResidents.length + ' 位专家入席' : '按需从专家公寓入席'));
      lobbyStrip.append(lHead, ...(lobbyShut ? [] : [lGlass]));
      building.append(lobbyStrip);

      const banners = [];
      for (const f of floors) {
        for (const ticket of [f.pendingReopen, ...(f.reopenQueue || [])].filter(Boolean)) {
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
    return {
      update(next) {
        const sameFolder = data.folder === next.folder;
        if (!sameFolder) {
          for (const t of constructing.values()) clearTimeout(t);
          constructing.clear();
          prevStates.clear();
          topic = null; intake = null; adding = false; error = '';
        } else {
          for (const f of next.floors || []) {
            if (prevStates.get(f.id) === 'shell' && f.state !== 'shell') {
              clearTimeout(constructing.get(f.id));
              const id = f.id;
              constructing.set(id, setTimeout(() => {
                constructing.delete(id);
                const elRow = root.querySelector('.fl-floor[data-floor-id="' + CSS.escape(id) + '"]');
                elRow?.classList.remove('is-constructing');
              }, 1150));
            }
          }
        }
        for (const f of next.floors || []) prevStates.set(f.id, f.state);
        const stamp = JSON.stringify([next.folder, next.inventory, next.floors, next.templates, next.selected, next.lobby, next.gate, next.defaultAi, next.customRoles, next.assistant, next.drivers]);
        if (stamp === signature && !constructing.size) return;
        signature = stamp;
        data = { ...data, ...next };
        if (!sameFolder) loadFolded();
        if (next.selected && next.selected !== prevSelected) {
          manual.delete(String(next.selected)); keepFolded();
          // the floor just @'ed unrolls its room once (room.css .is-opening); later redraws show it still
          opening = next.selected;
          clearTimeout(openingTimer);
          openingTimer = setTimeout(() => { opening = null; root.querySelectorAll('.fl-floor.is-opening').forEach(n => n.classList.remove('is-opening')); }, 600);
        }
        prevSelected = next.selected || null;
        render();
      },
      openTopic: openTopicFlow,
      openAdd: () => { adding = true; render(); },
      openInventory: openInventoryFlow,
      get selected() { return data.selected; },
    };
  }

  window.FloorsView = { mount, paperOptions, paperFormats, identityOptions };
})();

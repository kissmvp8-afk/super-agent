'use strict';
// Memory 页（2026-12-22，左栏「设置」上面的「Memory」）：软件记下的你的喜好，一页看全，每一条都能忘掉。
//   做东西的样子   一件小样品，照你喜欢的配色、风格、平台画出来（窗口、手机、海报、稿纸），旁边牵线标出是哪几条；
//                 学到过「做海报时」这类场合的，上面多几个签，点一个，样品跟着换。样品背后一团淡淡的霞雾，全页只有这一处
//   你常说的       一笔是一次的「正」字；已经定成规矩的是酒红，还在数的是淡金
//   派活你爱用谁   原来是谁 → 你换成了谁，横条是你的选择在排名里占的份
//   你拍过的板     一次一颗菱形，实心是答应，空心是没答应；点开看是哪件事
//   不用再问你     连续同意三次后自动放行的事；和设置里的「点头」是同一份，哪边撤都一样
//   本项目避坑     （项目记忆里）这个项目做错又改对后学到的，规划和开发自动参考；2026-12-26 从聊天输入框上方搬来
// 数据和忘掉都在 src/memory-page.js（主进程），这里只管画。
(function () {
  const COLOURS = [[/蓝/, '#2f6db5'], [/绿/, '#3f8f6c'], [/红/, '#b8404a'], [/紫/, '#7d5fb0'], [/橙|橘/, '#d8803a'], [/粉/, '#d9799a'], [/黄|金/, '#c99a2e'],
    [/黑白|灰/, '#4a4d54'], [/米|奶油|暖/, '#b98a5a']];
  const BARS = [34, 55, 42, 70, 40, 96, 60];
  // 「正」的五笔，按笔顺
  const STROKES = ['M4 4H28', 'M16 4V28', 'M16 15H26', 'M8 14V28', 'M2 28H30'];
  const EFFORT = { low: '低', medium: '中', high: '高', xhigh: '最高' };
  let api = null, root = null, opener = null, onToggle = () => {}, toast = () => {}, openPermits = null, data = null, scene = '', picked = '', unfold = '', closing = 0;

  const make = (tag, cls, ...kids) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.append(...kids.filter(k => k !== null && k !== undefined && k !== ''));
    return n;
  };
  function svg(box, paths, cls) {
    const NS = 'http://www.w3.org/2000/svg', s = document.createElementNS(NS, 'svg');
    s.setAttribute('viewBox', box);
    s.setAttribute('aria-hidden', 'true');
    if (cls) s.setAttribute('class', cls);
    for (const [d, c] of paths) { const p = document.createElementNS(NS, 'path'); p.setAttribute('d', d); if (c) p.setAttribute('class', c); s.append(p); }
    return s;
  }

  // ---- the sample, drawn from the words ---------------------------------------------------------------------------------------
  // words → what it looks like; anything the words do not say stays plain.
  function styleOf(items) {
    const t = items.map(i => i.text).join(' ');
    const hue = COLOURS.find(([re]) => re.test(t));
    return { hue: hue ? hue[1] : '', dark: /深色|暗色/.test(t), round: /可爱|卡通|活泼/.test(t), serif: /正式|沉稳|学术/.test(t), big: /字大|大字/.test(t),
      airy: /简洁|简约|极简|留白|克制/.test(t), bold: /大胆|鲜艳|高对比/.test(t), phone: /手机|小程序/.test(t) };
  }
  function shapeOf(name) {
    if (/海报|宣传|主视觉/.test(name)) return 'poster';
    return /论文|写作|稿/.test(name) ? 'paper' : 'app';
  }
  function screen(cls, look) {
    const bars = make('div', 'mem-bars', ...BARS.map((v, i) => {
      const b = make('i', i === 5 ? 'top' : '');
      b.style.height = v + '%';
      return b;
    }));
    return make('div', cls, make('div', 'mem-in', make('small', '', '十二月'), make('strong', '', '¥2,486'), bars, look.airy ? null : make('div', 'mem-lines', make('i'), make('i')),
      cls === 'mem-phone' ? make('u') : null));
  }
  function sample(shape, look) {
    const box = make('div', 'mem-sample is-' + shape + ['dark', 'round', 'serif', 'big', 'bold'].filter(k => look[k]).map(k => ' ' + k).join(''));
    box.setAttribute('aria-hidden', 'true');
    if (look.hue) box.style.setProperty('--hue', look.hue);
    if (shape === 'poster') box.append(make('div', 'mem-poster', make('i'), make('strong', '', '春日市集'), make('small', '', '周六 · 河边广场')));
    else if (shape === 'paper') box.append(make('div', 'mem-paper', make('strong', '', '摘要'), ...[96, 100, 92, 98, 64].map(w => { const l = make('i'); l.style.width = w + '%'; return l; }),
      make('div', 'mem-plot', svg('0 0 200 60', [['M2 54C40 50 60 34 92 30S150 12 198 6'], ['M2 56C50 54 90 46 120 42S170 34 198 30', 'b']]))));
    else {
      box.append(screen('mem-window', look));
      if (look.phone) box.append(screen('mem-phone', look));
    }
    return box;
  }

  // ---- forgetting ---------------------------------------------------------------------------------------------------------------
  function forgetButton(row, item, label) {
    const b = make('button', 'mem-x', svg('0 0 24 24', [['M6 6l12 12M18 6L6 18']]));
    b.type = 'button';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        const next = await api.memoryForget(item);
        await leave(row);
        data = next;
        window.Motion.flow(() => root.querySelectorAll('.mem-part, .mem-rows > li, .mem-tags > li'), paint, { keyOf: n => (n.matches('.mem-part') ? n.className : n.parentElement.className + n.textContent) });
      } catch {
        b.disabled = false;
        note('没能忘掉，请再试一次');
      }
    });
    return b;
  }
  // the row fades to mist, then the rest closes up
  async function leave(row) {
    const go = window.Motion.animate(row, [{ opacity: 1, filter: 'blur(0)' }, { opacity: 0, filter: 'blur(6px)' }], { duration: 'exit', easing: 'in', fill: 'forwards' });
    if (go) await go.finished.catch(() => {});
  }
  const note = words => { root.querySelector('.mem-note').textContent = words; };

  // ---- the parts ----------------------------------------------------------------------------------------------------------------
  function section(name, aside, cls, ...body) {
    return make('section', 'mem-part ' + cls, make('h3', '', name, aside ? make('small', '', aside) : null), ...body);
  }
  function looks() {
    const names = ['', ...new Set(data.scenes.map(s => s.scene))];
    if (!names.includes(scene)) scene = '';
    const items = scene ? data.scenes.filter(s => s.scene === scene).map(s => ({ ...s, item: { type: 'scene', scene: s.scene, text: s.text } }))
      : data.looks.map(l => ({ ...l, item: { type: 'look', text: l.text } }));
    const style = styleOf(items);
    const tabs = names.length > 1 ? make('div', 'mem-tabs', ...names.map(n => {
      const b = make('button', n === scene ? 'on' : '', n || '平时');
      b.type = 'button';
      b.setAttribute('aria-pressed', String(n === scene));
      b.addEventListener('click', () => { if (n !== scene) { scene = n; paint(); arrive(root.querySelector('.mem-stage')); } });
      return b;
    })) : null;
    const tags = make('ul', 'mem-tags', ...items.map(l => {
      const swatch = COLOURS.find(([re]) => re.test(l.text));
      const dot = swatch && (scene || l.kind === 'colour') ? make('i', 'mem-dot') : null;
      if (dot) dot.style.background = swatch[1];
      const li = make('li', '', dot, make('span', '', l.text));
      li.title = scene ? '来自 ' + l.projects.join('、') : { request: '从你的需求里听到的', answer: '你回答问题时说的', project: '从你的项目里看到的' }[l.source] || '';
      li.append(forgetButton(li, l.item, '忘掉「' + l.text + '」'));
      return li;
    }));
    const empty = items.length ? null : make('p', 'mem-empty', '说过喜欢什么颜色、什么样子，这里就会照着画出来。');
    return section('做东西的样子', items.length ? '新项目默认照这样' : '', 'mem-looks', tabs, make('div', 'mem-stage' + (items.length ? '' : ' none'), sample(shapeOf(scene), style), empty || tags));
  }
  function said() {
    if (!data.said.length) return section('你常说的', '', 'mem-said', make('p', 'mem-empty', '你退回或修改时说的话，会在这里一笔一笔记着。'));
    return section('你常说的', '一笔是一次', 'mem-said', make('ul', 'mem-rows', ...data.said.map(s => {
      const n = Math.min(5, s.times);
      const li = make('li', s.rule ? 'rule' : 'wait', svg('0 0 32 32', STROKES.map((d, i) => [d, i < n ? 'ink' : '']), 'mem-tally'), make('span', 'mem-words', s.text),
        make('small', '', s.rule ? '已是规矩' : s.times >= 2 ? '等你定成规矩' : '再说一次就问你'));
      li.querySelector('svg').setAttribute('aria-hidden', 'false');
      li.querySelector('svg').setAttribute('role', 'img');
      li.querySelector('svg').setAttribute('aria-label', s.times ? '说过 ' + s.times + ' 次' : '你直接定的');
      li.title = s.times > 5 ? '说过 ' + s.times + ' 次' : '';
      li.append(forgetButton(li, { type: 'said', text: s.text }, '忘掉「' + s.text + '」'));
      return li;
    })));
  }
  function face(id) {
    return window.AiFace.fill(make('span', 'mem-face'), id);
  }
  function choices() {
    if (!data.choices.length) return null;
    return section('派活你爱用谁', '横条是你的选择占的份', 'mem-who', make('ul', 'mem-rows', ...data.choices.map(c => {
      const bar = make('i');
      bar.style.setProperty('--w', c.share + '%');
      const li = make('li', '', make('span', 'mem-words', c.words), make('span', 'mem-move', c.from ? face(c.from) : null, c.to ? face(c.to) : null,
        c.effort ? make('em', '', '强度' + EFFORT[c.effort]) : null), make('span', 'mem-share', bar), make('small', '', '改过 ' + c.changes + ' 次'));
      li.title = (c.name ? '你换成了 ' + c.name + '，' : '') + '你的选择占 ' + c.share + '%';
      li.append(forgetButton(li, { type: 'choice', role: c.role, kind: c.kind }, '忘掉「' + c.words + '」的选择，重新按公共评分派'));
      return li;
    })));
  }
  const day = at => { const d = new Date(at); return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日'; };
  const keyOf = d => d.folder + '\n' + d.at;
  function parallel(now) {
    const box = make('details', '', make('summary', '', '平行世界'));
    const content = make('div', 'mem-project');
    box.append(content);
    const call = (action, id, extra) => api.world({ action, folder: now.folder, at: now.at, id, ...extra });
    const fail = e => toast(String(e.message || e).split('Error: ').at(-1));
    const button = (text, run) => action(text, async e => {
      const b = e.currentTarget;
      b.disabled = true;
      try { await run(); } catch (error) { fail(error); } finally { b.disabled = false; }
    });
    async function show() {
      const { bytes, worlds } = await call('list');
      window.Motion.size(box, () => draw(bytes, worlds));
    }
    function draw(bytes, worlds) {
      content.replaceChildren(make('small', '', bytes === null ? '这次决定没有代码快照，无法从这里分叉。'
        : '本地副本约 ' + Math.ceil(bytes / 1024) + ' KB，不启动付费任务。'));
      if (bytes !== null) content.append(button('从此处分叉', async () => { await call('fork'); await show(); }));
      for (const { id, title, draft, notes, detail } of worlds) {
        const edit = Object.assign(make('textarea'), { value: draft, placeholder: '分支草稿' });
        const log = Object.assign(make('textarea'), { value: notes, placeholder: '分支会话笔记' });
        const choices = make('div');
        content.append(make('details', '', make('summary', '', title), make('small', '', detail), edit, log,
          button('保存草稿和笔记', async () => { await call('save', id, { draft: edit.value, notes: log.value }); toast('已保存到本分支'); }),
          button('打开代码副本', () => call('open', id)),
          button('选择性合回', async () => {
            const { head, files } = await call('changes', id);
            choices.replaceChildren(files.length ? '勾选要合回的文件' : '副本还没有改动');
            const picks = files.map(f => {
              const input = Object.assign(make('input'), { type: 'checkbox', value: f.path });
              choices.append(make('div', '', make('label', '', input, ({ A: '新增 ', D: '删除 ', M: '修改 ' })[f.status] + f.path)));
              return input;
            });
            if (files.length) choices.append(button('比较并重新验收', async () => {
              const paths = picks.filter(p => p.checked).map(p => p.value);
              if (!paths.length) return toast('请先选文件');
              close();
              const r = await call('merge', id, { selection: { head, paths } });
              toast(r.conflicts ? '主线和分支有冲突，未写入。请处理 ' + r.conflicts.join('、')
                : r.unchanged ? '主线已有这些改动' : r.declined ? '没有写入' : '已合回 ' + r.files.join('、'));
            }));
          }), choices, button('取消分支', () => {
            choices.replaceChildren(button('确认删除私有副本、草稿和笔记', async () => {
              const kept = await call('cancel', id);
              if (kept.length) toast('已保留被引用的证据');
              await show();
            }));
          })));
      }
    }
    box.addEventListener('toggle', () => { if (box.open) show().catch(fail); });
    if (unfold === keyOf(now)) { unfold = ''; box.open = true; }
    return box;
  }

  function decisions() {
    if (!data.decisions.length) return null;
    const yes = data.decisions.filter(d => d.yes).length;
    const now = data.decisions.find(d => keyOf(d) === picked);
    const row = make('div', 'mem-gems', ...[...data.decisions].reverse().map(d => {
      const b = make('button', (d.yes ? 'yes' : 'no') + (d === now ? ' on' : ''), make('i'));
      b.type = 'button';
      b.title = d.q + ' ' + d.answer;
      b.setAttribute('aria-label', d.q + '：' + d.answer);
      b.setAttribute('aria-pressed', String(d === now));
      b.addEventListener('click', () => { picked = d === now ? '' : keyOf(d); paint(); arrive(root.querySelector('.mem-said-yes')); });
      return b;
    }));
    let foot;
    if (now) {
      foot = make('div', 'mem-said-yes one', make('b', '', now.answer), make('span', 'mem-words', now.q), make('small', '', now.project + ' · ' + day(now.at)));
      if (!now.copy) foot.append(forgetButton(foot, { type: 'decision', folder: now.folder, at: now.at }, '忘掉这一次'));
    } else {
      foot = make('div', 'mem-said-yes', make('span', '', make('b', '', String(yes)), '答应了'), make('span', '', make('b', '', String(data.decisions.length - yes)), '没答应'));
    }
    return section('你拍过的板', '最近 ' + data.decisions.length + ' 次', 'mem-calls', row, foot, now ? parallel(now) : null);
  }

  // the buttons of a row turn into the question, in place
  function turn(box, ...kids) {
    box.replaceChildren(...kids);
    window.Motion.animate(box, [{ opacity: 0 }, { opacity: 1 }], { duration: 'fast', easing: 'out' });
  }
  const action = (title, run, cls = '') => {
    const b = make('button', cls, title);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  };
  const sources = { chat: '聊天中记下', confirmed: '已确认的建议', idea: '立项时记录', manual: '手动添加', edit: '手动修改', legacy: '已有记录' };

  // Literal search stays on this page. The optional preview uses the worker's
  // actual selection and excerpts without starting a model or recording a hit.
  function projectPanel(project) {
    const panel = make('div', 'mem-project');
    const summary = make('aside', 'mem-summary');
    const status = Object.assign(make('p', 'mem-feedback'), { role: 'status' });
    const list = make('ul', 'mem-list');
    const search = Object.assign(make('input'), { type: 'search', placeholder: '搜索记忆和归档，或输入一项任务', maxLength: 3000 });
    search.setAttribute('aria-label', '搜索记忆或输入任务');
    let filter = 'all', limit = 6, preview = null, busy = false, generation = 0;
    const fail = error => { status.textContent = String(error.message || error).split('Error: ').at(-1); };

    async function save(kind, row, text) {
      if (busy) return;
      busy = true;
      try {
        const next = { ...await api.saveProjectMemory({ action: kind, id: row?.id, text, revision: project.revision }), gotchas: project.gotchas, skill: project.skill };
        if (!panel.isConnected) return;
        data.project = project = next;
        if (kind !== 'forget') { filter = 'all'; search.value = ''; }
        const words = { add: '已记下', forget: '已从项目记忆中删除，原聊天仍保留。', edit: '已更新', restore: '已移回当前记忆', pin: '已置顶', unpin: '已取消置顶' }[kind];
        moved(() => { render(); status.textContent = words; });
      } catch (error) { fail(error); } finally { busy = false; }
    }

    // the rows below make room for what comes, and close up after what goes
    const moved = change => window.Motion.list(list, '.mem-entry[data-id], .mem-editor', change, { keyOf: n => n.dataset.id || 'editor', also: () => [pits] });

    function edit(row) { moved(() => editing(row)); list.querySelector('textarea')?.focus({ preventScroll: true }); }
    function editing(row) {
      render();
      const input = Object.assign(make('textarea'), { rows: 2, value: row?.text || '', placeholder: '写下本项目以后要遵守的一条约定' });
      input.setAttribute('aria-label', '记忆内容');
      const submit = action('保存', () => save(row ? 'edit' : 'add', row, input.value.trim()), 'mem-primary');
      const check = () => { submit.disabled = !input.value.trim() || input.value.trim() === row?.text; };
      input.addEventListener('input', check);
      check();
      const editor = make('li', 'mem-editor', input, make('div', 'mem-ops', make('small', '', row?.archived ? '保存后移回当前记忆' : '仅本项目可用'),
        action('取消', () => moved(render)), submit));
      if (row) list.querySelector('[data-id="' + row.id + '"]').replaceWith(editor);
      else list.prepend(editor);
    }

    const tryTask = action('预览匹配', async () => {
      if (preview) { moved(render); return; }
      const ticket = ++generation;
      try {
        const result = await api.memoryPage({ query: search.value, revision: project.revision });
        if (ticket !== generation || !panel.isConnected) return;
        preview = result;
        moved(() => render(true));
      } catch (error) { if (ticket === generation) fail(error); }
    });
    tryTask.title = '按当前任务预览开发助手会读到的项目记忆，不调用模型';
    const refresh = action('刷新', () => load().catch(fail));
    const pits = make('section', 'mem-pits');
    const add = action('＋ 记一条', () => edit(null), 'mem-primary');
    const bar = make('div', 'mem-tools', search, tryTask, add);
    search.addEventListener('input', () => { limit = 6; render(); });
    panel.append(summary, make('div', 'mem-main', bar, status, list, pits));

    // 避坑: learned by itself after something went wrong and was put right; it can only be shared or forgotten, not written by hand
    let allPits = false;
    function drawPits(q) {
      const all = project.gotchas || [], found = all.filter(g => g.text.toLowerCase().includes(q));
      const skill = project.skill;
      const skillOn = Boolean(skill && (skill.current || skill.holdout || skill.abandonReason));
      pits.hidden = Boolean(preview) || filter !== 'all' || (!found.length && !skillOn);
      if (pits.hidden) { pits.replaceChildren(); return; }
      const rows = found.slice(0, allPits || q ? found.length : 4).map(g => {
        const line = make('li', 'mem-entry mem-pit'), ops = make('div', 'mem-ops');
        const share = action('分享', async () => {
          share.disabled = true;
          toast('正在去掉隐私、写好说明，好了会出一张卡请你点一下');
          try { const r = await api.shareLesson(g.text); if (r.held) toast('先没有分享：' + r.held); } catch (error) { fail(error); }
          share.disabled = false;
        });
        const drop = action('忘掉', () => turn(ops, make('small', '', '以后规划和开发不再参考这条。'), action('取消', () => drawPits(q)), action('确认忘掉', async () => {
          try {
            await api.forgetGotcha(g.text);
            project.gotchas = project.gotchas.filter(x => x.text !== g.text);
            data.project = project;
            window.Motion.list(pits, '.mem-pit', () => { drawPits(q); status.textContent = '已忘掉这条避坑。'; });
          } catch (error) { fail(error); }
        }, 'mem-danger')));
        drop.setAttribute('aria-label', '忘掉「' + g.text + '」');
        ops.append(make('small', '', g.at ? day(g.at) : ''), share, drop);
        line.append(make('p', '', g.text), ops);
        return line;
      });
      const left = found.length - rows.length;
      const skillBox = skillOn ? make('div', 'mem-ops',
        make('small', '', '当前 Skill 第 ' + skill.current + ' 版'
          + (skill.abandonReason ? '。' + skill.abandonReason : skill.autoPropose ? '' : '。已改回人工维护')),
        action('对照评测', async () => {
          try {
            const report = await api.skillEval({ action: 'eval', candidate: skill.text || '', paid: false });
            project.skill = report.view;
            data.project = project;
            const gain = report.gain > 0 ? '候选多过 ' + report.gain + ' 条' : '没有净收益';
            toast(gain + (report.signals?.[0] ? '。' + report.signals[0].text : ''));
            drawPits(q);
          } catch (error) { fail(error); }
        }),
        skill.current ? action('回滚到上一版', async () => {
          try {
            const view = await api.skillEval({ action: 'rollback', version: Math.max(0, skill.current - 1) });
            project.skill = view;
            data.project = project;
            toast('已回到第 ' + view.current + ' 版');
            drawPits(q);
          } catch (error) { fail(error); }
        }) : null,
        skill.current ? action('回滚到原版', async () => {
          try {
            const view = await api.skillEval({ action: 'rollback', version: 0 });
            project.skill = view;
            data.project = project;
            toast('已回到原版');
            drawPits(q);
          } catch (error) { fail(error); }
        }) : null) : null;
      pits.replaceChildren(make('h3', '', '本项目避坑', make('small', '', '做错又改对后记下的，规划和开发自动参考')), make('ul', 'mem-list', ...rows,
        left ? make('li', '', action('再看 ' + left + ' 条', () => { allPits = true; window.Motion.list(pits, '.mem-pit', () => drawPits(q)); })) : null), ...(skillBox ? [skillBox] : []));
    }

    function render(showPreview = false) {
      generation++;
      if (!showPreview) preview = null;
      tryTask.textContent = preview ? '返回搜索' : '预览匹配';
      const rows = project.entries;
      const pins = rows.filter(r => r.pinned).length, archive = rows.filter(r => r.archived).length;
      const current = rows.length - archive - pins;
      const ring = make('div', 'mem-ring', make('b', '', String(rows.length)), make('small', '', '条记忆'));
      ring.style.setProperty('--pinned', (pins / (rows.length || 1) * 100) + '%');
      ring.style.setProperty('--active', ((pins + current) / (rows.length || 1) * 100) + '%');
      ring.setAttribute('aria-hidden', 'true');
      const category = row => row.pinned ? 'pin' : row.archived ? 'archive' : 'current';
      const filters = make('div', 'mem-filters');
      for (const [key, label, count] of [['all', '全部', rows.length], ['pin', '置顶', pins], ['current', '常规', current], ['archive', '归档', archive]]) {
        const btn = action(label, () => { filter = key; limit = 6; moved(render); }, 'is-' + key);
        btn.setAttribute('aria-pressed', String(!preview && filter === key));
        btn.append(make('span', '', String(count)));
        filters.append(btn);
      }
      summary.replaceChildren(make('h3', '', project.name, refresh), make('div', 'mem-chart', ring, filters),
        make('p', 'mem-empty', '最多置顶 ' + project.maxPins + ' 条，每条 ' + project.pinLength + ' 字以内。归档内容只在任务相关时引用。'));
      const q = search.value.trim().toLowerCase();
      const found = preview || rows.filter(r => (filter === 'all' || category(r) === filter) && r.text.toLowerCase().includes(q))
        .sort((a, b) => b.pinned - a.pinned);
      drawPits(q);
      status.textContent = preview ? '开发助手将读到以下 ' + found.length + ' 条项目记忆。本次预览未调用模型。'
        : q ? '找到 ' + found.length + ' 条记忆' : '';
      list.replaceChildren();
      if (!found.length) list.append(make('li', 'mem-empty', rows.length ? '这里还没有匹配的记忆。' : '用「记一条」保存约定，也可以在聊天时输入「/remember 图表要附原始数据」。'));
      for (const row of found.slice(0, preview ? found.length : limit)) {
        const line = make('li', 'mem-entry is-' + category(row));
        line.dataset.id = row.id;
        const meta = make('div', 'mem-ops');
        if (row.reason || row.pinned || row.archived) meta.append(make('span', 'mem-badge', row.reason || (row.pinned ? '置顶' : '归档')));
        if (row.reason && row.archived) meta.append(make('small', '', '来自归档'));
        if (!preview) {
          meta.append(make('small', '', (sources[row.source] || '已有记录') + (row.at ? ' · ' + new Date(row.at).toLocaleDateString('zh-CN') : '')));
          if (row.archived) meta.append(action('恢复', () => save('restore', row)));
          meta.append(action(row.pinned ? '取消置顶' : '置顶', () => save(row.pinned ? 'unpin' : 'pin', row)), action('修改', () => edit(row)),
            action('忘掉', () => turn(meta, make('small', '', '仅删除项目记忆，保留原聊天。'),
              action('取消', () => moved(render)), action('确认忘掉', () => save('forget', row), 'mem-danger'))));
        }
        const body = make('p', '', row.text);
        const at = q && !preview ? row.text.toLowerCase().indexOf(q) : -1;
        if (at >= 0) body.replaceChildren(row.text.slice(0, at), make('mark', '', row.text.slice(at, at + q.length)), row.text.slice(at + q.length));
        line.append(body, meta);
        list.append(line);
      }
      if (!preview && found.length > limit) list.append(make('li', '', action('再看 ' + Math.min(found.length - limit, 12) + ' 条', () => { limit += 12; moved(render); })));
    }
    render();
    return panel;
  }

  let scope = '';
  function paintScope() {
    const personal = root.querySelector('.mem-grid'), slot = root.querySelector('.mem-project-slot');
    const tabs = root.querySelector('.mem-scope');
    if (!data.project) scope = 'personal';
    if (!scope) scope = data.project.entries.length || data.project.gotchas?.length ? 'project' : 'personal';
    tabs.replaceChildren();
    if (data.project) {
      for (const [key, label] of [['project', '项目记忆'], ['personal', '偏好与习惯']]) {
        const tab = action(label, () => { if (scope === key) return; scope = key; paintScope(); arrive(key === 'project' ? root.querySelector('.mem-project-slot') : root.querySelector('.mem-grid')); }, scope === key ? 'on' : '');
        tab.setAttribute('aria-pressed', String(scope === key));
        tabs.append(tab);
      }
    }
    personal.hidden = scope === 'project';
    slot.hidden = !personal.hidden;
    if (!slot.hidden) slot.replaceChildren(projectPanel(data.project));
  }

  function paint() {
    const top = root.scrollTop;
    note('');
    root.querySelector('.mem-grid').replaceChildren(make('div', 'mem-col', looks(), decisions() || ''), make('div', 'mem-col', said(), choices() || ''));
    root.scrollTop = top;
  }
  const arrive = el => window.Motion.animate(el, [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], { duration: 'base', easing: 'out' });

  // ---- coming and going -----------------------------------------------------------------------------------------------------------
  const isOpen = () => Boolean(root) && !root.hidden && !closing;
  let loading = 0;
  async function load(keepEditor = false) {
    const ticket = ++loading;
    const next = await api.memoryPage();
    if (ticket !== loading || !isOpen()) return;
    data = next;
    paint();
    // A background preference announcement must not clear a draft or search.
    if (!keepEditor || scope !== 'project') paintScope();
  }
  // initial: 'project' | 'personal'; at: the part to bring into view, e.g. '.mem-who' (from 排行榜「重置个人偏好」)
  // world: { folder, at }, the decision whose 平行世界 is to be open
  async function open(initial = '', at = '', world = null) {
    if (world) { picked = keyOf(world); unfold = picked; }
    if (isOpen()) {
      if (world && data) paint();
      if (initial && data) { scope = initial; paintScope(); show(at); }
      return;
    }
    scope = initial;
    for (const node of root.querySelectorAll('.mem-project-slot, .mem-scope, .mem-grid')) node.replaceChildren();
    clearTimeout(closing);
    closing = 0;
    root.classList.remove('closing');
    root.hidden = false;
    void root.offsetWidth;
    root.classList.add('open');
    onToggle();
    try { await load(); } catch { note('Memory 还没准备好，稍后再打开看看。'); return; }
    [...root.querySelectorAll('.mem-part')].forEach((p, i) => window.Motion.animate(p, [{ opacity: 0, translate: '0 14px' }, { opacity: 1, translate: '0 0' }],
      { duration: 'slow', easing: 'out', delay: window.Motion.ms('stagger') * (i + 1), fill: 'backwards' }));
    show(at);
  }
  function show(at) {
    const part = at && root.querySelector(at);
    if (!part) return;
    part.scrollIntoView({ block: 'center', behavior: window.Motion.calm() ? 'instant' : 'smooth' });
    part.classList.remove('is-called');
    void part.offsetWidth;
    part.classList.add('is-called');
  }
  function close() {
    if (!isOpen()) return;
    root.classList.remove('open');
    root.classList.add('closing');
    closing = setTimeout(() => { closing = 0; root.hidden = true; root.classList.remove('closing'); }, window.Motion.calm() ? 0 : window.Motion.ms('exit'));
    onToggle();
  }
  // something new was learned while the page is open: it appears here too
  const refresh = () => { if (isOpen()) load(true).catch(() => {}); };

  function mount(options) {
    ({ api, root, opener, onToggle, toast = toast, openPermits = null } = options);
    root.replaceChildren(make('div', 'mem-inner', make('header', 'mem-head', make('h2', '', 'Memory'), make('small', '', '保存在这台电脑上'),
      Object.assign(make('span', 'mem-note'), { role: 'status' })), make('div', 'mem-tabs mem-scope'), make('div', 'mem-project-slot'), make('div', 'mem-grid')));
    opener.addEventListener('click', () => (isOpen() ? close() : open()));
  }

  const out = { mount, open, close, isOpen, refresh, styleOf, shapeOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.MemoryPage = out;
})();

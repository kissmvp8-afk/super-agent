'use strict';
// 成果与执行面板（UI-3，2026-12-30）：一次看一条任务。头部是来源、标题和一颗状态胶囊，下面一行是谁在做、分支、提交和用时，再一条分段进度；
// 主体按任务内容自己选「执行 / 实验 / 文稿 / 回放」里最相关的一项，几项都有才出切换。
//
//   const pane = ArtifactsPane.mount(host, callbacks);
//   pane.update({ floors, threads, prs, automatic })   floors 是 floors:list(true) 的；同样的内容不动
//   pane.focusTarget(target)    接 WorkflowPane 的 onSelectNode：换到那条任务、切到对应一项、亮一下并滚到那一行
//   pane.output(request, text, { module })   正在跑的那一步打印的字，进它的终端日志
//   pane.request / pane.view    现在看的是哪条、哪一项
//   pane.destroy()
//
// callbacks 都可以不给，不给的那颗按钮就不出：
//   nameOf(provider) · load(kind, request) → Promise（kind: work / document / research / story / flow）· onOpen(request) · onCommand(text)
//   openCode(request, module, part) · preview(request, index) · revoke(request, index, id) · exportFlow(request)
//   document(request, action, input) · explore(request, version) · replay(request, title, { story, from })
//   spell(text, evidence, style) · needsReview(chapter) · rate(request, key, vote) · onDrop(request, lane) · notify(text) · token(floor)
// 数据只从 load 和 update 来，面板自己不碰 window.superAgent，也不找页面上的固定元素，UI-4 直接挂。
(() => {
  const WORD = { doing: '进行中', wait: '待确认', stuck: '受阻', pending: '等回单', todo: '待开始', done: '已完成', paused: '已暂停' };
  const VIEWS = { run: '执行', lab: '实验', doc: '文稿', replay: '回放' };
  const taskOf = () => (typeof window !== 'undefined' && window.Collaboration ? window.Collaboration : require('./collaboration')).task;
  const effortLabel = effort => {
    const stepFlow = typeof window !== 'undefined' ? window.StepFlow : require('./step-flow');
    const word = stepFlow?.effortWord(effort);
    return word ? '强度' + word : '';
  };

  // Which of the four this task has something in, most relevant first word = the one it opens on
  function viewsOf(item) {
    if (!item) return { list: ['run'], first: 'run' };
    const t = item.f.template, room = item.room, begun = item.steps.some(s => s.state !== 'todo');
    const lab = t === 'research', doc = t === 'writing' || t === 'survey';
    const list = ['run', ...(lab ? ['lab'] : []), ...(doc ? ['doc'] : []), ...((item.data.history || []).length || (item.data.stream || []).length || room.done ? ['replay'] : [])];
    const first = lab && item.state !== 'wait' && item.state !== 'stuck' && item.steps.some(s => /^(?:round|step:(?:train|test|run|analy|decide))/.test(s.part || '') && s.state !== 'todo') ? 'lab'
      : doc && begun && (room.done || (item.data.lanes || []).some(l => l.kind === 'chapter' && l.status !== 'queued')) ? 'doc' : 'run';
    return { list, first };
  }
  // The thin bar: one segment a step, in its state's colour
  const segments = item => (item?.steps || []).map(s => ({ name: s.name, state: item.data.waiting && s === item.steps.find(x => x.state !== 'done') ? 'pending' : s.state }));
  const span = ms => {
    if (!Number.isFinite(ms) || ms < 0) return '';
    const s = Math.round(ms / 1000);
    return s < 60 ? s + ' 秒' : s < 3600 ? Math.floor(s / 60) + ' 分 ' + String(s % 60).padStart(2, '0') + ' 秒' : Math.floor(s / 3600) + ' 小时 ' + String(Math.floor((s % 3600) / 60)).padStart(2, '0') + ' 分';
  };
  function elapsedOf(item, now = Date.now()) {
    const run = item?.room.run;
    if (run?.startedAt) return span((run.endedAt || (item.state === 'doing' ? now : Math.max(...(item.data.history || []).map(h => h.end || 0), run.startedAt))) - run.startedAt);
    const took = (item?.steps || []).reduce((n, s) => n + (Number.isFinite(s.took) ? s.took : 0), 0);
    return took ? span(took) : '';
  }
  // A target from the workflow pane → which view, and the row to stand on
  function placeFor(target, item) {
    const views = viewsOf(item).list, has = v => views.includes(v);
    const lane = target.lane || target.stepKey || '';
    if (target.view && has(target.view)) return { view: target.view, key: target.stepKey || null };
    if ((Number.isInteger(target.chapter) || /^chapter:/.test(lane)) && has('doc')) return { view: 'doc', key: 'chapter:' + (target.chapter ?? lane.split(':')[1]) };
    if ((Number.isInteger(target.round) || Number.isInteger(target.seed) || /^(?:fork|seed):/.test(lane)) && has('lab')) return { view: 'lab', key: Number.isInteger(target.round) ? 'round:' + target.round : null };
    if (Number.isInteger(target.module) || /^module:/.test(lane)) return { view: 'run', key: 'module:' + (target.module ?? lane.split(':')[1]) };
    const steps = item?.steps || [], at = steps.find(s => s.part && s.part === target.stepKey) || steps.find(s => s.state === 'doing') || steps.find(s => s.state !== 'done') || steps.at(-1);
    if (target.kind === 'floor' || target.kind === 'work' || !target.role) return { view: viewsOf(item).first, key: at ? keyOf(at, steps.indexOf(at)) : null };
    return { view: 'run', key: at ? keyOf(at, steps.indexOf(at)) : null };
  }
  const keyOf = (s, i) => s.part || 'step:' + i;
  // How many lines a module's files gained and lost: from its real diff, else from the parts the writer listed
  function diffStats(m) {
    let added = 0, removed = 0;
    const raw = m.professional?.diff || '';
    if (raw) for (const line of String(raw).split('\n')) {
      if (line.startsWith('+++') || line.startsWith('---')) continue;
      if (line.startsWith('+')) added++; else if (line.startsWith('-')) removed++;
    } else if (Array.isArray(m.parts)) for (const p of m.parts) {
      const s = Number(p.start) || 0, e = Number(p.end) || s;
      if (e >= s && e > 0) added += e - s + 1;
    }
    return { added, removed };
  }
  const clock = at => { const d = new Date(at); return Number.isFinite(at) && at > 0 ? String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0') : ''; };
  // What the log box of a step says: its own runs, from the ledger, else the events of its lane
  const OUTCOME = { ok: '通过', changes: '退回重做', failed: '没成', recheck: '重新核对', null: '正在跑' };
  function logOf(step, item, work, nameOf = p => p) {
    const no = /^module:(\d+)$/.exec(step.part || '')?.[1], m = no != null && work?.modules?.find(x => x.index === Number(no));
    const by = a => a.machine ? '训练机' : [[nameOf(a.provider), a.model].filter(Boolean).join(' '), effortLabel(a.effort)].filter(Boolean).join(' · ');
    if (m) return (m.steps || []).map(s => clock(s.started_at * 1000) + '  ' + (s.role ? '「' + s.role + '」' : s.kind === 'write' ? '写代码' : '检查') + ' · ' + by(s)
      + ' · 第 ' + s.round + ' 轮 · ' + (OUTCOME[String(s.outcome)] || s.outcome) + (s.file_count ? ' · ' + s.file_count + ' 个文件' : '') + (s.summary ? '\n       ' + s.summary : ''));
    const parallel = step.part && (item.data.lanes || []).some(l => l.id === step.part);
    const events = (item.data.stream || []).filter(e => (parallel ? e.lane === step.part : e.title === step.name || (step.state === 'doing' && e.state === 'working')));
    return [...events].sort((a, b) => a.at - b.at).map(e => [clock(e.at) + '  ' + [e.badge, e.title, e.actor && by(e.actor)].filter(Boolean).join(' · '),
      e.subtitle, e.detail?.tools?.length && e.detail.tools.map(t => t.label + (t.count > 1 ? ' × ' + t.count : '')).join('  '), e.detail?.summary].filter(Boolean).join('\n       '));
  }
  // 封存前抽检：the one sentence a chapter waits on (1E). null when this chapter is not the one asked about.
  function sampleOf(d, idx) {
    const audit = d?.paper?.finalEval, sample = audit?.rows?.find(r => r.id === audit.pending && r.index === idx);
    return sample && d.status === 'waiting' && idx === d.paper.index && !sample.human ? { sample, identity: audit.identity } : null;
  }

  const pure = { viewsOf, segments, elapsedOf, placeFor, diffStats, logOf, sampleOf, span, keyOf, WORD };
  if (typeof module !== 'undefined' && module.exports) module.exports = { ...pure, mount: (...a) => mount(...a), diffCard: (...a) => diffCard(...a), sampleBox: (...a) => sampleBox(...a), counterexamples: (...a) => counterexamples(...a), decisions: (...a) => decisions(...a) };
  if (typeof window !== 'undefined') window.ArtifactsPane = { mount, diffCard, sampleBox, counterexamples, decisions, ...pure };

  function el(tag, cls, text) { const n = document.createElement(tag); if (cls) n.className = cls; if (text != null) n.textContent = text; return n; }
  function caption(cls, text, effort) {
    const n = el('span', cls);
    n.append(el('span', 'ap-caption-text', text));
    if (effort) n.append(el('span', 'ap-effort', (text ? ' · ' : '') + effort));
    return n;
  }
  function button(cls, text, click, pressed) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (pressed != null) b.setAttribute('aria-pressed', String(pressed));
    b.addEventListener('click', click);
    return b;
  }
  const icon = name => (typeof window !== 'undefined' && window.Icon ? window.Icon(name) : el('span'));

  // ---- pieces the request page and the document page draw too: one copy each ----------------------------------------------------
  function diffCard(m, openPart) {
    if (!m?.parts?.length) return null;
    const card = el('div', 'diff-summary-card'), stats = diffStats(m), files = new Set(m.parts.map(p => p.file).filter(Boolean));
    const head = el('div', 'diff-card-head'), title = el('span', 'diff-card-title'), counts = el('span', 'diff-card-counts'), list = el('ul', 'parts');
    title.append(icon('file-diff'), document.createTextNode((files.size || m.parts.length) + ' 个文件改动'));
    if (stats.added) counts.append(el('span', 'diff-stat-add', '+' + stats.added));
    if (stats.removed) counts.append(el('span', 'diff-stat-del', '-' + stats.removed));
    head.append(title, counts);
    for (const p of m.parts) {
      const li = el('li'), open = button('part', null, () => openPart?.(p));
      open.append(el('span', 'part-name', p.name), el('span', 'part-what', p.what), el('span', 'part-where', p.file + ' · 第 ' + p.start + '–' + p.end + ' 行'));
      li.append(open);
      list.append(li);
    }
    card.append(head, list);
    return card;
  }
  // 验收反例（1C），一条一颗「撤销误报」
  function counterexamples(found, onRevoke) {
    if (!found?.length) return null;
    const box = el('div', 'artifact-box');
    box.append(el('div', 'tag', '验收反例'));
    for (const item of found) {
      const detail = el('details');
      detail.open = true;
      detail.append(el('summary', '', window.TrialSteps.counterexample(item)), el('div', 'note', item.words || ''), button('link', '撤销误报', () => onRevoke(item)));
      box.append(detail);
    }
    return box;
  }
  // 决定账本 (floor-steps.js decisionsOf, decision-log.js): what you were asked, what you chose, and whether that was the advice
  function decisions(list) {
    const all = (Array.isArray(list) ? list : []).filter(d => d && Array.isArray(d.options));
    if (!all.length) return null;
    const d = el('details', 'ap-fold ap-picks');
    d.append(el('summary', '', '你拍过的板 · ' + all.length + ' 次，照推荐 ' + all.filter(x => x.chosen === x.rec).length + ' 次'));
    for (const x of all.slice(0, 20)) {
      const said = x.said || (x.chosen < 0 && x.own), row = el('p', 'ap-note');
      row.append(el('b', '', x.q || '选了'), ' ' + (said ? said + '（你的主意）' : (x.options[x.chosen] || '') + (x.chosen === x.rec ? '（照推荐）' : '（推荐的是' + (x.options[x.rec] || '没写') + '）')));
      if (x.example) row.append('。例子：' + [x.example.given, x.example.result && '结果：' + x.example.result, x.rule && '定下：' + x.rule].filter(Boolean).join('；'));
      d.append(row);
    }
    return d;
  }
  // 细分 (swarm-tree.js): a chapter's sections, a round's factors and their directions
  function twigs(list, depth = 0) {
    const box = el('div', 'ap-twigs');
    for (const n of (list || []).slice(0, 12)) {
      const line = el('div', 'ap-twig s-' + (n.state || 'todo'));
      line.append(el('i', 'ap-dot'), el('span', '', n.label), el('small', '', n.best ? '最好' : n.detail || WORD[n.state] || ''));
      box.append(line);
      if (n.children?.length && depth < 2) box.append(twigs(n.children, depth + 1));
    }
    return box;
  }
  function sampleBox(d, idx, act) {
    const at = sampleOf(d, idx);
    if (!at) return null;
    const { sample, identity } = at, box = el('div', 'doc-proof');
    box.append(el('p', 'doc-proof-issue', '封存前抽检 · ' + { supported: '支持', unsupported: '不支持', uncertain: '存疑' }[sample.verdict] + ' · ' + sample.text),
      el('p', 'note', sample.where.join('、') || '未定位到页、表或图，请核对原始材料'));
    for (const excerpt of sample.excerpts) box.append(el('p', 'note', excerpt));
    const answer = supported => () => ({ sample: sample.id, identity, supported });
    box.append(act('原文支持', 'primary', 'confirm-evidence', answer(true)), act('依据不足，退回修订', 'link', 'confirm-evidence', answer(false)));
    return box;
  }

  function mount(host, cb = {}) {
    const nameOf = cb.nameOf || (p => p), load = cb.load || (async () => null), logs = new Map(), open = new Set(), shut = new Set();
    let snap = { floors: [] }, items = [], request = null, view = null, chosen = false, seen = '', seq = 0, figures = null, pending = null, flash = 0, gone = false, busy = false;
    let data = { request: null }, folds = { record: false, stream: false };
    const root = el('section', 'ap-pane'), head = el('header', 'ap-head'), body = el('div', 'ap-body');
    root.setAttribute('aria-label', '成果与执行');
    root.append(head, body);
    host.replaceChildren(root);
    const current = () => items.find(i => i.room.id === request) || null;
    const who = a => (a.machine ? '训练机' : [a.provider ? nameOf(a.provider) || a.provider : '本机', a.model].filter(Boolean).join(' · '));

    // Every button that does something: once at a time, what went wrong said in words, and the page read again after
    async function act(fn) {
      if (busy) return;
      busy = true;
      try { await fn(); } catch (error) { cb.notify?.(cb.plainError ? cb.plainError(error) : error.message); }
      finally { busy = false; }
      if (!gone) await read(true);
    }
    const doc = (label, cls, action, input) => button(cls === 'primary' ? 'ap-act is-main' : cls === 'link' ? 'ap-act is-quiet' : 'ap-act', label, () => act(() => cb.document(request, action, typeof input === 'function' ? input() : input)));

    function drawHead(item) {
      if (!item) { head.replaceChildren(el('b', 'ap-title', '还没有任务')); return; }
      const top = el('div', 'ap-top'), text = el('div', 'ap-words'), mark = el('span', 'ap-mark');
      mark.append(icon({ research: 'rank', writing: 'book', survey: 'search' }[item.f.template] || 'file-diff'));
      text.append(el('small', '', [item.f.name, item.plan?.title || item.room.phase?.label].filter(Boolean).join(' · ')), el('b', 'ap-title', item.title));
      text.querySelector?.('.ap-title')?.setAttribute('title', item.title);
      const pill = el('span', 'ap-pill s-' + item.state);
      pill.append(el('i', 'ap-dot'), WORD[item.state]);
      top.append(mark, text, pill);
      const meta = el('div', 'ap-meta'), on = item.calls[0] || (item.data.work || [])[0] || (item.data.history || []).at(-1);
      if (on?.provider) { const f = el('span', 'ap-face sf-face'); window.AiFace?.fill(f, on.provider, { live: item.calls.length > 0 }); f.setAttribute('aria-hidden', 'true'); meta.append(f); }
      const by = on ? who(on) : '还没派人', effort = effortLabel(on?.effort);
      const label = caption('ap-who', by, effort);
      label.title = [by, effort].filter(Boolean).join(' · ');
      meta.append(label);
      const work = data.request === request && data.work, link = work?.github?.link, pr = work?.github?.pr || snap.prs?.[request];
      const chip = (name, words) => { const c = el('span', 'ap-chip'); if (name) c.append(icon(name)); c.append(words); meta.append(c); };
      if (pr?.branch || link?.branch) chip('github', pr?.branch || link.branch);
      if (pr?.number) chip(null, 'PR #' + pr.number);
      const commit = work?.modules?.map(m => m.commit).filter(Boolean).at(-1);
      if (commit) chip(null, String(commit).slice(0, 7));
      const ring = item.plan?.cost && window.StepFlow?.costRing(item.plan.cost), time = elapsedOf(item);
      if (ring) meta.append(ring);
      if (time) meta.append(el('time', 'ap-time', time));
      const segs = segments(item), bar = el('div', 'ap-bar');
      bar.setAttribute('role', 'img');
      bar.setAttribute('aria-label', '已完成 ' + segs.filter(s => s.state === 'done').length + ' / ' + segs.length + ' 步');
      for (const s of segs) { const i = el('i', 's-' + s.state); i.title = s.name + ' · ' + WORD[s.state]; bar.append(i); }
      const { list } = viewsOf(item), tabs = el('div', 'ap-tabs');
      tabs.setAttribute('role', 'group');
      tabs.setAttribute('aria-label', '看哪一项');
      for (const v of list) { const b = button('', VIEWS[v], () => { chosen = true; pick(v); }, v === view); b.dataset.view = v; tabs.append(b); }
      const at = head.contains(document.activeElement) ? document.activeElement.dataset?.view : null;
      head.replaceChildren(top, meta, ...(segs.length ? [bar] : []), ...(list.length > 1 ? [tabs] : []));
      if (at) [...tabs.children].find(b => b.dataset.view === at)?.focus({ preventScroll: true });
    }

    // ---- 执行 -------------------------------------------------------------------------------------------------------------------
    function moduleParts(m) {
      const out = [], id = request;
      const card = diffCard(m, cb.openCode && (p => cb.openCode(id, m, p)));
      if (card) out.push(card);
      const cex = cb.revoke && counterexamples(data.work?.counterexamples?.[String(m.index)]?.found, x => act(() => cb.revoke(id, m.index, x.id)));
      if (cex) out.push(cex);
      if (m.commit && !data.work.applied && cb.preview) out.push(button('ap-act', '先在沙盒里试玩', () => act(() => cb.preview(id, m.index))));
      return out;
    }
    const STEP_ICON = { done: 'check', stuck: 'x', wait: 'bell', pending: 'bell' };
    function row(item, s, i) {
      const key = keyOf(s, i), work = data.request === request ? data.work : null, no = /^module:(\d+)$/.exec(s.part || '')?.[1], m = no != null && work?.modules?.find(x => x.index === Number(no));
      const box = el('div', 'ap-row s-' + s.state);
      box.dataset.key = key;
      const isOpen = open.has(key) || (s.state === 'doing' && !shut.has(key)), line = button('ap-line', null, () => { if (isOpen) { open.delete(key); shut.add(key); } else { shut.delete(key); open.add(key); } unfold(); });
      line.setAttribute('aria-expanded', String(isOpen));
      const mark = el('span', 'ap-state'); mark.setAttribute('aria-hidden', 'true');
      if (STEP_ICON[s.state]) mark.append(icon(STEP_ICON[s.state]));
      const other = t => (t && t !== s.name ? t : '');
      const said = other(s.live?.action) || other(s.live?.step) || (s.progressLabel && s.progressLabel !== s.name ? s.progressLabel : '') || [s.run?.ai || s.who, s.run?.model].filter(Boolean).join(' · ');
      const effort = effortLabel(s.run?.effort);
      const since = Number.isFinite(s.took) ? span(s.took) : s.state === 'doing' && s.since ? span(Date.now() - s.since) : '';
      line.append(mark, el('b', '', s.name), caption('ap-said ap-caption', said, effort), el('time', '', since), icon('chevron-right'));   // turned by its aria-expanded
      line.title = [s.name, WORD[s.state], said, effort].filter(Boolean).join(' · ');
      box.append(line);
      if (!isOpen) return box;
      const more = el('div', 'ap-more');
      const live = logs.get(request + '|' + (no ?? 'main')) || logs.get(request + '|main'), log = logOf(s, item, work, nameOf);
      if (log.length || (live && s.state === 'doing')) {
        const pre = el('pre', 'ap-log', [...log, ...(live && s.state === 'doing' ? [live] : [])].join('\n'));
        pre.tabIndex = 0;
        pre.setAttribute('aria-label', '「' + s.name + '」的运行日志');
        more.append(pre);
      }
      if (window.BoardDetail && (s.facts?.length || s.live || s.trouble)) more.append(window.BoardDetail.render({ kind: 'leaf', id: key, state: s.state, step: s, floor: { ...item.f, steps: item.plan || { steps: item.steps } }, lane: s.lane }, { live: s.state === 'doing', when: '' }));
      if (s.tree?.length) more.append(twigs(s.tree));
      if (m) more.append(...moduleParts(m));
      const acts = el('div', 'ap-acts');
      if (cb.onCommand && s.part && s.value && cb.token) acts.append(button('ap-act is-quiet', '给这一步换模型', () => cb.onCommand(cb.token(item.f) + ' /model ' + s.value + ' ')));
      if (acts.childElementCount) more.append(acts);
      if (!more.childElementCount) more.append(el('p', 'ap-note', s.state === 'todo' ? '还没开始。' : '这一步没有更多记录。'));
      box.append(more);
      return box;
    }
    function drawRun(item) {
      const out = [], ask = item.state === 'wait' || item.state === 'stuck';
      if (ask && cb.onOpen) {
        const need = el('div', 'ap-need');
        need.append(icon('bell'), el('span', '', item.room.need?.words || item.summary), button('ap-act is-main', '去处理', () => cb.onOpen(request)));
        out.push(need);
      } else if (item.data.waiting) out.push(el('p', 'ap-note', item.data.waiting));
      const list = el('div', 'ap-rows');
      item.steps.forEach((s, i) => list.append(row(item, s, i)));
      if (item.steps.length) out.push(list); else out.push(el('p', 'ap-note', item.f.state === 'shell' ? '等前面的层交付后自动开始。' : item.summary || '还没有步骤记录。'));
      const flow = data.request === request && data.flow;
      if (flow?.words) { const p = el('div', 'ap-flow'); p.append(el('span', '', flow.words)); if (flow.canExport && cb.exportFlow) p.append(button('ap-act', '导出流程报告', () => act(() => cb.exportFlow(request)))); out.push(p); }
      if (item.room.done && item.room.summary) out.push(el('p', 'ap-summary', item.room.summary));
      const picks = decisions(item.plan?.decisions);
      if (picks) out.push(picks);
      if (window.Collaboration?.record) {
        const slot = el('div', 'co-record sw-ground');
        window.Collaboration.record(slot, item, { nameOf, floors: snap.floors, threads: snap.threads || [], automatic: snap.automatic, rate: cb.rate && ((id, key, vote) => act(() => cb.rate(id, key, vote))) });
        if (slot.childElementCount) out.push(fold('record', '分工、会审与交接', slot));
      }
      return out;
    }
    function fold(id, words, ...inner) {
      const d = el('details', 'ap-fold');
      d.open = folds[id];
      const line = el('summary', '', words);
      d.append(line, ...inner);
      // 「toggle」 comes a moment later, and a refresh in between would fold it again: the click itself is written down
      line.addEventListener('click', () => { folds[id] = !d.open; });
      return d;
    }

    // ---- 实验 -------------------------------------------------------------------------------------------------------------------
    function drawLab() {
      const v = data.request === request && data.research;
      if (!v) return [el('p', 'ap-note', data.failed || '正在读取实验记录…')];
      const out = [], rounds = v.rounds || [], best = rounds.find(r => r.n === v.best), thresholds = v.roadmap?.thresholds || [];
      if (best) {
        const top = el('div', 'ap-best');
        top.append(el('span', 'ap-note', '目前最好 · 第 ' + best.n + ' 轮'));
        const metrics = best.data?.metrics || {};
        const shown = best.card?.metrics?.length ? best.card.metrics.map(m => ({ ...m, value: m.lanes.find(l => l.kind === 'this')?.value })) : thresholds.filter(t => t.key in metrics).map(t => ({ ...t, label: t.label || t.key, value: metrics[t.key] }));
        for (const m of shown.slice(0, 3)) { const c = el('span', 'ap-metric'); c.append(el('small', '', m.label), el('b', '', [Number.isFinite(m.value) ? String(Math.round(m.value * 1e4) / 1e4) : String(m.value), m.unit].filter(Boolean).join(' '))); top.append(c); }
        out.push(top);
      }
      if (v.exploration && cb.explore) {
        const card = el('div', 'ap-offer');
        card.append(el('b', '', '保留本轮候选'), el('p', '', v.exploration.words), button('ap-act is-main', '按这个复验', () => act(() => cb.explore(request, v.exploration.version))));
        out.push(card);
      }
      const charts = rounds.length && window.ResearchCharts?.panel(thresholds, rounds, v.cycles, v.curveLabels, request);
      if (charts) out.push(charts); else out.push(el('p', 'ap-note', '第一轮出成绩后，曲线会画在这里。'));
      if (rounds.length) {
        const list = el('div', 'ap-rows');
        for (const r of [...rounds].reverse()) {
          const box = el('div', 'ap-row s-' + (r.verdict ? 'done' : 'doing')), line = button('ap-line', null, () => cb.onOpen?.(request)), mark = el('span', 'ap-state');
          box.dataset.key = 'round:' + r.n;
          if (r.verdict) mark.append(icon('check'));
          line.append(mark, el('b', '', '第 ' + r.n + ' 轮'), el('span', 'ap-said', r.title || r.goal || ''), el('time', '', r.n === v.best ? '最好' : r.startedAt && r.endedAt ? span(r.endedAt - r.startedAt) : ''), icon('chevron-right'));
          box.append(line);
          list.append(box);
        }
        out.push(list);
      }
      return out;
    }

    // ---- 文稿 -------------------------------------------------------------------------------------------------------------------
    function drawDoc() {
      const d = data.request === request && data.document;
      if (!d) return [el('p', 'ap-note', data.failed || '正在读取文稿…')];
      const out = [], spell = cb.spell || (t => t || '');
      const chapters = d.paper?.sections || [];
      chapters.forEach((c, idx) => {
        const key = 'chapter:' + idx, sample = cb.document && sampleBox(d, idx, doc), needs = Boolean(sample) || Boolean(cb.needsReview?.(c));
        const box = el('details', 'ap-row ap-chapter s-' + (needs ? 'wait' : c.reviewer ? 'done' : c.body ? 'doing' : 'todo'));
        box.dataset.key = key;
        box.open = !shut.has(key) && (open.has(key) || Boolean(sample));
        const line = el('summary', 'ap-line'), mark = el('span', 'ap-state');
        line.addEventListener('click', () => { const on = !box.open; (on ? open : shut).add(key); (on ? shut : open).delete(key); });
        if (c.reviewer && !needs) mark.append(icon('check')); else if (needs) mark.append(icon('bell'));
        line.append(mark, el('b', '', c.title), el('span', 'ap-said', c.author ? nameOf(c.author) + ' 起草' + (c.reviewer ? ' · ' + nameOf(c.reviewer) + ' 复核' : '') : ''), el('time', '', needs ? '等你核对' : c.reviewer ? '已复核' : c.body ? '待复核' : '待写作'), icon('chevron-right'));
        const more = el('div', 'ap-more');
        if (sample) more.append(sample);
        if (needs && !sample && cb.onOpen) more.append(button('ap-act is-main', '去核对', () => cb.onOpen(request)));
        more.append(c.body ? el('div', 'ap-text', spell(c.body, d.paper.evidence, c.factStyle)) : el('p', 'ap-note', '这一章还没写。'));
        box.append(line, more);
        out.push(box);
      });
      if (!chapters.length) out.push(el('div', d.handoff ? 'ap-text' : 'ap-note', d.handoff || '文稿还没写出来。'));
      const bundle = d.paper?.bundle, bar = el('div', 'ap-acts'), done = d.status === 'done';
      if (cb.document && bundle) {
        if (bundle.pdf) bar.append(doc(done ? '预览 PDF' : '预览上一版 PDF', 'primary', 'pdf'));
        if (done) {
          bar.append(doc('导出 Word (.docx)', '', 'export-docx'));
          if (bundle.files?.includes('main.tex')) bar.append(doc('导出 Overleaf 兼容包', '', 'export-overleaf'));
          bar.append(doc('导出投稿 ZIP', '', 'export-zip'), doc(d.paper.anonymous ? '导出匿名可复现包' : '导出可复现归档包', '', 'export-repro-zip'));
        }
      }
      if (cb.onOpen) bar.append(button('ap-act is-quiet', '打开完整文稿页', () => cb.onOpen(request)));
      if (bar.childElementCount) out.unshift(bar);
      return out;
    }

    // ---- 回放 -------------------------------------------------------------------------------------------------------------------
    function drawReplay(item) {
      const out = [], story = data.request === request && data.story;
      if (story && window.RequestScroll) {
        const thumb = el('div', 'ap-scroll'), id = request;
        out.push(thumb);
        void Promise.resolve(window.RequestScroll.thumb(thumb, { story, title: item.title, onOpen: from => cb.replay?.(id, item.title, { story, from }) })).catch(() => { thumb.hidden = true; });
        if (cb.replay) out.push(button('ap-act', '全屏回放', () => cb.replay(id, item.title, { story })));
      }
      out.push(el('div', 'co-record sw-ground ap-figures'));
      return out;
    }

    function draw() {
      if (gone) return;
      const item = current(), y = body.scrollTop, had = body.contains(document.activeElement) ? document.activeElement.closest?.('[data-key]')?.dataset.key : null;
      root.dataset.view = view || '';
      drawHead(item);
      if (!item) { stopFigures(); body.replaceChildren(el('p', 'ap-note', '给某一层分配任务后，这里会显示它的执行、实验和文稿。')); return; }
      const slot = view === 'replay' && body.querySelector('.ap-figures');
      if (view !== 'replay') figures?.stop();   // which figure was open is kept for when you come back
      if (slot && figures?.request === request && figures.story === data.story) { figures.show(slot, item, snap.floors); return; }
      body.replaceChildren(...(view === 'lab' ? drawLab() : view === 'doc' ? drawDoc() : view === 'replay' ? drawReplay(item) : drawRun(item)));
      if (view === 'replay' && window.SwarmFigures) {
        if (figures?.request !== request) stopFigures();
        figures ||= Object.assign(window.SwarmFigures.create({ who, open: cb.onOpen, onDrop: cb.onDrop, notify: cb.notify, tabs: ['replay', 'map', 'stream'] }), { request });
        figures.story = data.story;
        figures.show(body.querySelector('.ap-figures'), item, snap.floors);
      }
      for (const pre of body.querySelectorAll('.ap-log')) pre.scrollTop = pre.scrollHeight;
      body.scrollTop = y;
      if (had) [...body.querySelectorAll('[data-key]')].find(n => n.dataset.key === had)?.querySelector('.ap-line')?.focus({ preventScroll: true });
      land();
    }
    // One row opened or closed by hand: the rows under it make room or close up, they do not jump
    function unfold() {
      const rows = () => body.querySelectorAll('.ap-rows > .ap-row, .ap-rows ~ *');
      if (window.Motion?.flow) window.Motion.flow(rows, draw, { keyOf: n => n.dataset.key || n.className, axis: 'y' }); else draw();
    }
    function stopFigures() { figures?.stop(); figures = null; }
    // The row the workflow pane pointed at: lit for a moment and brought into sight, once it is drawn
    function land() {
      if (!pending) return;
      const node = [...body.querySelectorAll('[data-key]')].find(n => n.dataset.key === pending);
      if (!node) return;
      pending = null;
      for (const n of body.querySelectorAll('.is-target')) n.classList.remove('is-target');
      node.classList.add('is-target');
      node.scrollIntoView?.({ block: 'nearest', behavior: window.Motion?.calm() ? 'auto' : 'smooth' });
      clearTimeout(flash);
      flash = setTimeout(() => node.classList.remove('is-target'), 2200);
      flash?.unref?.();
    }

    const NEEDS = { run: item => (item.f.template && item.f.template !== 'build' ? [] : ['work', 'flow']), lab: () => ['research'], doc: () => ['document'], replay: item => (item.f.template && item.f.template !== 'build' ? [] : ['story']) };
    // What the view on hand needs is read when it is shown, and again when its task moved
    async function read(redraw = false) {
      const item = current(), mine = ++seq, id = request;
      if (!item) return;
      const kinds = NEEDS[view](item);
      if (data.request !== id) data = { request: id };
      if (!kinds.length) { if (redraw) draw(); return; }
      const got = await Promise.all(kinds.map(k => Promise.resolve().then(() => load(k, id)).then(value => [k, value], error => ['failed', cb.plainError ? cb.plainError(error) : error.message])));
      if (gone || mine !== seq || id !== request) return;
      data = { ...data, failed: '', ...Object.fromEntries(got) };
      draw();
    }
    function pick(next) { if (view !== next) body.scrollTop = 0; view = next; draw(); void read(); }
    function goTo(id) {
      if (request === id) return;
      request = id; chosen = false; pending = null; open.clear(); shut.clear(); data = { request: id };
      view = viewsOf(current()).first;
    }
    return {
      update(next = {}) {
        snap = { ...next, floors: (next.floors || []).filter(f => !f.virtual || f.rooms?.length) };
        items = snap.floors.flatMap(f => (f.rooms || []).map(r => taskOf()(f, r)));
        const rank = { wait: 0, stuck: 1, doing: 2, pending: 3, paused: 4, todo: 5, done: 6 };
        if (!current()) { const first = [...items].sort((a, b) => rank[a.state] - rank[b.state])[0]; if (first) goTo(first.room.id); else request = null; }
        const item = current(), views = viewsOf(item);
        if (!view || !views.list.includes(view) || (!chosen && !item)) view = views.first;
        const sign = JSON.stringify([request, view, item && [item.f.name, item.f.state, item.f.tickets, item.f.handoff, item.room, item.steps], snap.threads, snap.prs?.[request], snap.automatic]);
        if (sign === seen) return;
        seen = sign;
        // while you are typing or choosing something in here, only the head moves
        draw();
        void read();
      },
      focusTarget(target = {}) {
        const item = items.find(i => i.room.id === target.request) || (target.floor && items.find(i => i.f.id === target.floor));
        if (!item) return false;
        goTo(item.room.id);
        const at = placeFor(target, item);
        chosen = true;
        view = at.view;
        if (at.key) { open.add(at.key); shut.delete(at.key); }
        pending = at.key;
        seen = '';
        draw();
        void read();
        return true;
      },
      output(id, text, { module = null, replace = false } = {}) {
        const key = id + '|' + (module ?? 'main');
        logs.set(key, ((replace ? '' : logs.get(key) || '') + text).slice(-8000));
        if (id !== request || view !== 'run') return;
        const item = current();
        if (!item) return;   // the project was changed this very moment
        const i = item.steps.findIndex(s => s.state === 'doing' && (module == null || s.part === 'module:' + module)), s = item.steps[i];
        const at = s && [...body.querySelectorAll('[data-key]')].find(n => n.dataset.key === keyOf(s, i)), pre = at?.querySelector('.ap-log');
        if (pre) { pre.textContent = [...logOf(s, item, data.request === id ? data.work : null, nameOf), logs.get(key)].join('\n'); pre.scrollTop = pre.scrollHeight; }
        else if (at?.querySelector('.ap-more')) draw();   // its first line
      },
      refresh: () => read(true),
      stop: stopFigures,
      get request() { return request; }, get view() { return view; },
      destroy() { gone = true; seq++; clearTimeout(flash); stopFigures(); root.remove(); },
    };
  }
})();

'use strict';
// 项目主区（2026-12-12 用户在决定卡片上选「类型视图占主区，聊天收成侧栏」；看了原型说「这一版我很喜欢，继续升级吧」）。
// 一个项目的主区放它最要紧的那样东西，按项目类型定，不是按 @ 了哪层：
//   探究型（有研究层）→ 实验曲线：每条研究需求是一条线，每一轮的主指标是线上的点；几条线叠在一起看或分开看；
//                      在跑的一轮是线头上转着的进度环；等你定下一步时，选项从线头分叉出去，卡片就挂在线头旁边。
//   开发型（只有开发层）→ 模块胶囊：排队 / 在做 / 等你验收 / 已交付四站，点一颗胶囊像灵动岛一样就地展开成卡片；
//                      验收后它收回、打勾、顺着轨道滑进「已交付」；AI 做完一步时胶囊自己滑到下一站。
//   写作型（有写作层）→ 稿件：左边章节，中间正文，右边页边批注（核稿意见、要你核对的句子、你提的修改），细线连到它说的话。
// 聊天收成右边一栏；主区头部能换看另一种（有几层就有几种），也能收起只看聊天。这里只管画和交互；数据从已有的接口读：
// research:view、work:state、floors:document 的 peek（只读，不会新建文档）。上面这些纯函数在 test/stage.test.js 里测。
(function () {
  const VIEWS = {
    // 2026-12-15 用户：「这个白板应该是放在最显眼的位置的」：有层在干活就先看导图（board.js mapOnly，app.js ctx.drawMap）
    map: { label: '白板', template: 'build', fc: 'var(--gold, var(--accent))' },
    lab: { label: '实验曲线', template: 'research', fc: 'var(--accent)' },
    paper: { label: '稿件', template: 'writing', fc: 'var(--pool-1)' },
    design: { label: '版本墙', template: 'build', fc: 'var(--accent)' },
    build: { label: '模块', template: 'build', fc: 'var(--pool-3)' },
  };
  const LINE_COLORS = ['var(--accent)', 'var(--pool-1)', 'var(--pool-3)', 'var(--pool-4)', 'var(--pool-2)'];
  const RUN_STEPS = ['change', 'review', 'run', 'analyze', 'critique'];

  // ---- 纯函数 -----------------------------------------------------------------------------------------------------------------
  // Which views this project can show, in the order its type puts them: a research floor makes it 探究型 (curves first), a writing
  // floor 写作型, otherwise 开发型. A view only counts when there is something to draw (a research request, a started paper or
  // build work), so a brand-new project keeps the plain chat.
  function designFirst(floors, designs, hint = false) {
    return (hint === true || (Array.isArray(designs) && designs.length > 0)) && !(Array.isArray(floors) ? floors : []).some(f => f && !f.virtual && ['research', 'writing'].includes(f.template));
  }

  function available(floors, items, designs = [], designHint = false) {
    floors = (floors || []).filter(f => f && !f.virtual);
    items = items || [];
    const out = [];
    const research = floors.filter(f => f.template === 'research' && f.state !== 'shell');
    const labReqs = research.flatMap(f => f.requests.filter(r => f.research && f.research[r]));
    if (labReqs.length) out.push({ id: 'lab', floor: research.find(f => f.requests.some(r => labReqs.includes(r))), requests: labReqs });
    const writing = floors.filter(f => f.template === 'writing' && f.state !== 'shell' && f.requests.length);
    if (writing.length) out.push({ id: 'paper', floor: writing[0], requests: writing.flatMap(f => f.requests) });
    const placed = new Map();
    for (const f of floors) for (const r of f.requests || []) placed.set(r, f);
    const build = items.filter(i => i.work && i.work.total > 0 && (!placed.has(i.id) || placed.get(i.id).template === 'build'));
    if (build.length) {
      // the work still going first; when everything is delivered, the latest one
      const open = build.filter(i => !i.work.applied);
      const shown = (open.length ? open : build.slice().sort((a, b) => (b.work.finished_at || 0) - (a.work.finished_at || 0)).slice(0, 1)).slice(0, 4);
      out.push({ id: 'build', floor: placed.get(shown[0].id) || floors.find(f => f.template === 'build') || null, requests: shown.map(i => i.id) });
    }
    if ((Array.isArray(designs) && designs.some(d => d && typeof d.id === 'string')) || designHint === true) {
      const wall = {id: 'design', floor: null, requests: []};
      if (designFirst(floors, designs, designHint)) out.unshift(wall); else out.push(wall);
    }
    if (floors.some(f => f.state !== 'shell' && Array.isArray(f.steps?.steps) && f.steps.steps.length)) out.unshift({ id: 'map', floor: null, requests: [] });
    for (const v of out) v.requests = v.requests.filter((r, i, a) => a.indexOf(r) === i);
    return out;
  }

  // the view to open: what the person picked last time in this project, else the first of its type
  function pick(list, saved) {
    if (saved === 'off') return 'off';
    if (saved && list.some(v => v.id === saved)) return saved;
    return list[0] ? list[0].id : null;
  }

  const num = v => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(+v) ? +v : null);

  // One research request as a line: its primary threshold is the y axis, every finished round with a number is a point.
  function labLine(v, name) {
    if (!v) return null;
    const metric = v.roadmap && Array.isArray(v.roadmap.thresholds) && v.roadmap.thresholds[0];
    const rounds = Array.isArray(v.rounds) ? v.rounds : [];
    const points = [];
    if (metric) for (const r of rounds) {
      if (!Array.isArray(r.verdict) || r.ablationId) continue;
      const hit = r.verdict.find(x => x.key === metric.key);
      const value = num(hit && hit.value);
      if (value === null) continue;
      points.push({ n: r.n, title: String(r.title || ''), at: num(r.run && r.run.startedAt) || num(r.startedAt) || 0, value,
        met: r.verdict.filter(x => x.pass).length, of: r.verdict.length, pass: Boolean(hit.pass), rerun: Boolean(r.seedOnly) });
    }
    points.sort((a, b) => a.at - b.at || a.n - b.n);
    const last = rounds[rounds.length - 1];
    let live = null;
    if (v.running && last && last.step && last.step !== 'decided') {
      const i = RUN_STEPS.indexOf(last.step);
      live = { n: last.n, title: String(last.title || ''), step: last.step, word: (v.stepWords && v.stepWords[last.step]) || '在做',
        progress: i < 0 ? 0.1 : (i + 0.5) / RUN_STEPS.length };
    }
    let ask = null;
    if (v.ask) {
      const c = v.ask.kind === 'choose' && last && last.conclusion;
      ask = { kind: v.ask.kind, words: String(v.ask.words || ''),
        options: c && Array.isArray(c.options) ? c.options.slice(0, 3).map(o => ({ title: String(o.title || ''), what: String(o.what || ''), stop: o.stop === true })) : null,
        recommended: c && Number.isInteger(c.recommended) ? c.recommended : 0 };
    }
    const best = points.find(p => p.n === v.best) || null;
    const claim = v.roadmap && v.roadmap.hypothesis && v.roadmap.hypothesis.claim;
    return { id: String(v.request || ''), name: String(name || v.goal || '').slice(0, 40), metric: metric || null, points, live, ask, best,
      claim: String(claim || v.goal || ''), done: v.status === 'done' };
  }

  // whether b is better than a on this metric (lower is better for <=)
  const better = (metric, a, b) => (metric && metric.op === '>=' ? b > a : b < a);
  const fmt = v => (v === null || v === undefined ? '—' : Math.abs(v) >= 100 ? String(Math.round(v)) : String(+v.toFixed(Math.abs(v) >= 10 ? 1 : 2)));

  // (9th CartPole run) what the claim line says the line is at: a finished floor still said 「在验证」
  function claimStatus(L) {
    if (!L.done) return '在验证';
    return L.best ? (L.best.pass ? '已验证 · 达标' : '已结束 · 没达标') : '已结束';
  }

  // A round's change on the record card: { words, tone: 'up' | 'down' | '' }. (9th CartPole run) a re-run with other seeds is not what
  // the next round is compared with: the rounds after it go back to the usual seeds, so they (and the re-run itself) are compared with
  // the last round run on those; and a re-run says which way its number moved (「差 84%」 did not), as seeds' noise, not progress.
  function recDelta(L, p) {
    const at = L.points.indexOf(p);
    const prev = L.points.slice(0, at).filter(q => !q.rerun).at(-1);
    if (!prev) return { words: p.rerun ? '换种子重跑' : '起点', tone: '' };
    const d = p.value - prev.value, pct = prev.value ? Math.abs(d / prev.value * 100) : 0;
    const by = pct >= 1 ? Math.round(pct) + '%' : fmt(Math.abs(d));
    const up = better(L.metric, prev.value, p.value);
    const skipped = L.points[at - 1] !== prev;
    if (p.rerun) return { words: d === 0 ? '换种子重跑 · 和第 ' + prev.n + ' 轮一样' : '换种子重跑 · 比第 ' + prev.n + ' 轮' + (up ? '好 ' : '差 ') + by + '（种子起伏，不算进退）', tone: '' };
    if (d === 0) return { words: skipped ? '和第 ' + prev.n + ' 轮一样' : '和上一轮一样', tone: '' };
    return { words: (up ? '更好 ' : '变差 ') + by + (skipped ? '（比第 ' + prev.n + ' 轮，同一组种子）' : ''), tone: up ? 'up' : 'down' };
  }

  // y range for a set of lines, with the target inside and a little air
  function domain(lines) {
    const vals = [];
    for (const l of lines) { for (const p of l.points) vals.push(p.value); if (l.metric && num(l.metric.target) !== null) vals.push(num(l.metric.target)); }
    if (!vals.length) return [0, 1];
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo === hi) { const d = Math.abs(lo) * 0.2 || 1; lo -= d; hi += d; }
    const pad = (hi - lo) * 0.14;
    return [lo - pad, hi + pad];
  }
  function ticks(lo, hi, n = 4) {
    const raw = (hi - lo) / n, mag = Math.pow(10, Math.floor(Math.log10(raw)));
    const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(s => s >= raw) || raw;
    const out = [];
    for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(+v.toFixed(10));
    return out;
  }
  // can the lines share one chart: the same metric (key and unit)
  const sameMetric = lines => lines.every(l => l.metric && lines[0].metric && l.metric.key === lines[0].metric.key && (l.metric.unit || '') === (lines[0].metric.unit || ''));

  // A module's stop on the track.
  function stopOf(m) {
    if (m.state === 'done') return 'done';
    if (m.state === 'accepting' || m.state === 'failed') return 'gate';
    if (m.working || m.state === 'reviewing') return 'doing';
    return 'queue';
  }
  // The capsules of one or more build requests: [{key, request, label, stop, module}], in module order within each request.
  function capsules(states) {
    const out = [];
    const many = states.filter(s => s.state && s.state.modules && s.state.modules.length).length > 1;
    for (const s of states) {
      if (!s.state || !Array.isArray(s.state.modules)) continue;
      for (const m of s.state.modules) out.push({ key: s.request + ':' + m.index, request: s.request, label: many ? s.label : '', stop: stopOf(m), module: m });
    }
    return out;
  }
  function capsuleMeta(c) {
    const m = c.module;
    const checks = (m.criteria || []).filter(x => x.result !== null && x.result !== undefined);
    const passed = checks.filter(x => x.result === true || x.result === 'pass' || x.result === 'passed').length;
    if (c.stop === 'done') return '';
    if (c.stop === 'gate') return m.state === 'failed' ? '需要你看一下' : (passed ? passed + ' 项检查过了 · ' : '') + '等你验收';
    if (c.stop === 'doing') return m.state === 'reviewing' ? '在检查' : (m.stage || '在写') + (m.round > 1 ? ' · 第 ' + m.round + ' 轮' : '');
    return m.waiting_for && m.waiting_for.length ? '等「' + m.waiting_for.slice(0, 2).join('」「') + '」' : '排队中';
  }

  // The manuscript: chapters, the one to show, and the notes in its margin.
  const plain = t => String(t || '').replace(/\[\[S\d+\]\]|\{\{F\d+\}\}/g, '');
  const countWords = t => plain(t).replace(/\s+/g, '').length;
  function paperModel(doc, writingNow) {
    if (!doc) return null;
    const running = doc.status === 'running';
    const sections = Array.isArray(doc.sections) ? doc.sections : [{ index: 0, title: doc.title || '全文', body: doc.document || '', review: (doc.reviews || []).slice(-1)[0]?.note || '',
      reviewPass: null, feedback: '', flagged: [] }];
    const chapters = sections.map((c, i) => {
      const words = countWords(c.body);
      const writing = running && (doc.index === null || doc.index === undefined ? i === 0 : doc.index === i);
      const state = writing ? 'writing' : c.body ? (c.reviewPass === false || (c.flagged || []).length ? 'notes' : 'done')
        : /^用户修改意见/.test(c.feedback || '') ? 'revising' : 'todo';
      return { index: i, title: c.title || '第 ' + (i + 1) + ' 章', words, state };
    });
    const longest = Math.max(1200, ...chapters.map(c => c.words));
    for (const c of chapters) c.fill = c.state === 'todo' || c.state === 'revising' ? 0 : Math.min(1, c.words / longest);
    const focus = writingNow !== undefined && writingNow !== null && chapters[writingNow] ? writingNow
      : (chapters.find(c => c.state === 'writing') || chapters.find(c => c.state === 'notes') || chapters.filter(c => c.words).pop() || chapters[0]).index;
    const sec = sections[focus] || {};
    const notes = [];
    for (const f of sec.flagged || []) notes.push({ kind: f.decision === 'BLOCK' ? 'block' : 'check', anchor: plain(f.text).slice(0, 80), by: f.decision === 'BLOCK' ? '核对没过' : '这句要你核对', text: f.reason || f.text });
    if (sec.review) notes.push({ kind: sec.reviewPass === false ? 'block' : 'review', anchor: '', by: sec.reviewPass === false ? '核稿 · 要改' : '核稿', text: sec.review, revise: sec.reviewPass === false });
    if (/^用户修改意见/.test(sec.feedback || '')) notes.push({ kind: 'mine', anchor: '', by: '你的修改意见', text: sec.feedback.replace(/^用户修改意见：/, '') });
    return { title: doc.title || '', running, chapters, focus, section: { index: focus, title: sec.title || '', body: sec.body || '' }, notes: notes.slice(0, 6),
      error: doc.error || '', paged: Array.isArray(doc.sections) };
  }

  // ---- DOM ----------------------------------------------------------------------------------------------------------------------
  const SVG = 'http://www.w3.org/2000/svg';
  function h(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined && text !== null) e.textContent = text; return e; }
  function s(tag, attrs) { const e = document.createElementNS(SVG, tag); for (const k in attrs || {}) e.setAttribute(k, attrs[k]); return e; }
  const M = () => window.Motion || { ms: n => ({ press: 100, fast: 180, base: 280, slow: 400, exit: 260, stagger: 40 })[n] || 0, ease: () => 'ease', calm: () => false, animate: () => null };
  const calm = () => M().calm();
  const spring = () => M().ease('spring');
  const ago = at => { const d = new Date(at); return (d.getMonth() + 1) + '/' + d.getDate(); };
  const clock = at => { const d = new Date(at); return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'); };

  function mount(host, ctx) {
    let snap = null, list = [], viewId = null, sig = '', busy = false, refreshTimer = null, closed = false;
    const data = { lab: null, paper: null, build: null };
    const reopen = h('button', 'stage-reopen');
    reopen.type = 'button'; reopen.hidden = true;
    reopen.title = '展开主区'; reopen.setAttribute('aria-label', '展开主区');
    reopen.append(h('span', 'stage-reopen-dot'), h('span', '', ''));
    reopen.addEventListener('click', () => choose(list[0] && list[0].id));
    if (ctx.reopenHost) ctx.reopenHost.prepend(reopen);

    const head = h('header', 'stage-head');
    // the @'ed floor's step checklist sits here, under the head, while the main area is up (app.js moves it in from 现场)
    const dock = h('div', 'stage-dock');
    const body = h('div', 'stage-body');
    host.replaceChildren(head, dock, body);
    host.addEventListener('keydown', e => { if (e.key === 'Escape' && caps.current) { e.stopPropagation(); caps.close(caps.current); } });

    const keyOf = () => 'stage.view.' + (snap && snap.folder);
    const saved = () => { try { const v = localStorage.getItem(keyOf()) ?? localStorage.getItem('stage.' + snap?.folder); return v === 'off' || Object.hasOwn(VIEWS, v) ? v : null; } catch { return null; } };
    const save = v => { try { localStorage.setItem(keyOf(), v); } catch { /* private mode */ } };

    function update(next) {
      snap = next;
      if (!next) { show(false); return; }
      list = available(next.floors, next.items, next.designs, next.designHint);
      const want = pick(list, saved());
      const nextSig = next.folder + '|' + list.map(v => v.id + ':' + v.requests.join(',')).join(';') + '|' + JSON.stringify(next.designs || []);
      const changedProject = !sig.startsWith(next.folder + '|');
      if (changedProject) { data.lab = data.paper = data.build = null; lab.reset(); caps.reset(); }
      const viewChanged = want !== viewId;
      viewId = want;
      show(Boolean(want && want !== 'off'));
      reopen.hidden = !(want === 'off' && list.length);
      if (!want || want === 'off') return;
      drawHead();
      if (nextSig !== sig || viewChanged) { sig = nextSig; load(true); }
    }
    function show(on) {
      host.hidden = !on;
      ctx.onLayout && ctx.onLayout(on);
    }
    function choose(id) {
      if (!snap) return;
      save(id || 'off');
      const before = viewId;
      viewId = id || 'off';
      show(Boolean(id));
      reopen.hidden = Boolean(id) || !list.length;
      if (!id) return;
      drawHead();
      if (before !== id) { body.classList.remove('in'); void body.offsetWidth; body.classList.add('in'); }
      load(true);
    }
    function current() { return list.find(v => v.id === viewId) || null; }
    function drawHead() {
      const v = current();
      if (!v) return;
      const f = v.floor;
      head.className = 'stage-head t-' + VIEWS[v.id].template;
      const who = h('span', 'stage-who', f ? (f.level ? f.level + 'F' : '层') : '总');
      const title = h('h2', '', f ? f.name : VIEWS[v.id].label);
      const sub = h('span', 'stage-sub', subline(v));
      const tabs = h('div', 'stage-tabs');
      tabs.setAttribute('role', 'tablist');
      for (const o of list) {
        const b = h('button', 'stage-tab' + (o.id === v.id ? ' on' : ''), VIEWS[o.id].label);
        b.type = 'button'; b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', String(o.id === v.id));
        b.style.setProperty('--fc', VIEWS[o.id].fc);
        b.addEventListener('click', () => { if (o.id !== viewId) choose(o.id); });
        tabs.append(b);
      }
      const hide = h('button', 'icon-btn stage-hide');
      hide.type = 'button'; hide.title = '收起主区，只看聊天'; hide.setAttribute('aria-label', '收起主区，只看聊天');
      hide.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-chevrons-right"/></svg>';
      hide.addEventListener('click', () => choose(null));
      head.replaceChildren(who, title, sub, tabs, ...((ctx.headExtras && ctx.headExtras()) || []), hide);
      if (list.length < 2) tabs.hidden = true;
    }
    function subline(v) {
      if (v.id === 'map') {
        const fl = (snap?.floors || []).filter(f => !f.virtual && f.state !== 'shell' && f.steps?.steps?.length), all = fl.flatMap(f => f.steps.steps);
        return fl.length + ' 层在干活 · ' + all.filter(x => x.state === 'done').length + ' / ' + all.length + ' 步做完 · 点任何一格看它在干什么';
      }
      if (v.id === 'lab' && data.lab) {
        const n = data.lab.length, running = data.lab.filter(l => l.live).length, asks = data.lab.filter(l => l.ask).length;
        return n + ' 条实验线' + (running ? '，' + running + ' 条在跑' : '') + (asks ? '，' + asks + ' 条等你定' : '');
      }
      if (v.id === 'build' && data.build) {
        const all = capsules(data.build), done = all.filter(c => c.stop === 'done').length;
        return all.length + ' 个模块，已交付 ' + done;
      }
      if (v.id === 'paper' && data.paper && data.paper.model) {
        const m = data.paper.model;
        return (m.title ? '《' + m.title.slice(0, 18) + '》' : '稿件') + ' · ' + m.chapters.length + ' 章' + (m.running ? '，在写第 ' + (m.focus + 1) + ' 章' : '');
      }
      return '';
    }

    async function load(force) {
      const v = current();
      if (!v || closed || !snap) return;
      const folder = snap.folder;
      try {
        if (v.id === 'lab') {
          const views = await Promise.all(v.requests.map(r => ctx.api.researchView(r).catch(() => null)));
          if (folder !== snap?.folder) return;
          const names = new Map((snap.items || []).map(i => [i.id, i.text]));
          data.lab = views.map((x, i) => x && labLine({ ...x, request: x.request || v.requests[i] }, shortName(names.get(v.requests[i]) || x.goal)))
            .filter(Boolean).map((l, i) => ({ ...l, color: LINE_COLORS[i % LINE_COLORS.length] }));
        } else if (v.id === 'build') {
          const states = await Promise.all(v.requests.map(r => ctx.api.workState(r).catch(() => null)));
          if (folder !== snap?.folder) return;
          const names = new Map((snap.items || []).map(i => [i.id, i.text]));
          data.build = v.requests.map((r, i) => ({ request: r, label: shortName(names.get(r)), state: states[i] }));
        } else if (v.id === 'paper') {
          const r = (data.paper && v.requests.includes(data.paper.request)) ? data.paper.request : v.requests[v.requests.length - 1];
          const doc = await ctx.api.floorDocument(r, 'peek').catch(() => null);
          if (folder !== snap?.folder) return;
          const keep = data.paper && data.paper.request === r ? data.paper.pick : null;
          data.paper = { request: r, doc, pick: keep, model: paperModel(doc, keep) };
        }
      } catch { /* a project that closed mid-way draws nothing */ }
      if (!snap || current() !== v) return;
      drawHead();
      body.classList.toggle('dw-body', v.id === 'design');
      body.classList.toggle('map-body', v.id === 'map');
      host.classList.toggle('on-map', v.id === 'map');
      if (v.id === 'map') { ctx.drawMap && ctx.drawMap(body); return; }
      if (v.id !== 'design') body._dwClean?.();
      if (v.id === 'lab') lab.draw(body, data.lab || [], force);
      else if (v.id === 'build') caps.draw(body, data.build || []);
      else if (v.id === 'design') {
        if (body.querySelector('.dw-pin-editor:focus-within')) return;
        body.classList.add('dw-body');
        window.DesignWall.draw(body, {...ctx.designContext(), api: ctx.api}, snap.designs || [], ctx.designFocus?.());
      }
      else paper.draw(body, data.paper);
    }
    function refresh(kind) {
      if (!snap || closed || (kind && kind !== viewId)) return;
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => load(false), 260);
    }
    const shortName = t => { const x = String(t || '').split(/[\n。！？!?；;]/)[0].trim(); return x.length > 18 ? x.slice(0, 17) + '…' : x; };

    // ---- 实验曲线 ----------------------------------------------------------------------------------------------------------------
    const lab = (() => {
      let focus = null, mode = null, drawn = new Set(), root = null, resizeObs = null;
      function reset() { focus = null; mode = null; drawn = new Set(); }
      function draw(into, lines, force) {
        if (!lines.length) { into.replaceChildren(empty('研究层还没有跑完的一轮', '路线图定下来、第一轮跑完，这里就会画出第一个点。')); root = null; return; }
        if (!lines.some(l => l.id === focus)) focus = (lines.find(l => l.ask) || lines.find(l => l.live) || lines[0]).id;
        const shared = sameMetric(lines);
        if (!mode) mode = shared && lines.length <= 4 ? 'over' : 'split';
        if (!shared) mode = 'split';
        if (!root || root.parentElement !== into || force) {
          root = h('div', 'lab');
          into.replaceChildren(root);
          if (resizeObs) resizeObs.disconnect();
          if (typeof ResizeObserver === 'function') { let last = 0; resizeObs = new ResizeObserver(() => { const w = root.clientWidth; if (Math.abs(w - last) > 4) { last = w; paint(true); } }); resizeObs.observe(root); }
        }
        root._lines = lines; root._shared = shared;
        paint(false);
      }
      function paint(quiet) {
        if (!root) return;
        const lines = root._lines, shared = root._shared, L = lines.find(l => l.id === focus) || lines[0];
        root.replaceChildren();
        const claim = h('div', 'lab-claim');
        claim.style.setProperty('--c', L.color);
        // (9th CartPole run) a finished floor still said 「在验证」: once done, say how it ended (its best round against the target)
        claim.classList.toggle('done', L.done);
        claim.append(h('span', 'k', claimStatus(L)), h('span', 'v', L.claim || L.name));
        if (L.metric && num(L.metric.target) !== null)
          claim.append(h('span', 'goal', '目标 ' + (L.metric.label || L.metric.key) + ' ' + (L.metric.op === '>=' ? '≥ ' : '≤ ') + fmt(num(L.metric.target)) + (L.metric.unit ? ' ' + L.metric.unit : '')));
        const side = h('div', 'lab-lines' + (lines.length > 1 ? ' focusable' : ''));
        side.append(h('div', 'lab-lines-h', '实验线'));
        for (const l of lines) side.append(lineCard(l));
        const plot = h('div', 'lab-plot');
        const toggle = h('div', 'lab-mode');
        for (const [m, t] of [['over', '叠在一起'], ['split', '分开看']]) {
          const b = h('button', m === mode ? 'on' : '', t); b.type = 'button';
          if (m === 'over' && !shared) { b.disabled = true; b.title = '这几条线量的不是同一个指标，只能分开看'; }
          b.addEventListener('click', () => { if (mode !== m) { mode = m; paint(false); } });
          toggle.append(b);
        }
        if (lines.length > 1) plot.append(toggle);
        const recs = h('div', 'lab-recs');
        root.append(claim, side, plot, recs);
        records(recs, L);
        requestAnimationFrame(() => chart(plot, lines, quiet));
      }
      function lineCard(l) {
        const b = h('button', 'lab-line' + (l.id === focus ? ' on' : '') + (l.done ? ' done' : ''));
        b.type = 'button'; b.style.setProperty('--c', l.color);
        b.setAttribute('aria-pressed', String(l.id === focus));
        b.append(h('b', '', l.name || '一条实验线'));
        const best = h('span', 'best', l.best ? fmt(l.best.value) : l.points.length ? fmt(l.points[l.points.length - 1].value) : '—');
        best.append(h('small', '', (l.best ? '最好' : '最新') + (l.metric && l.metric.unit ? ' · ' + l.metric.unit : '')));
        const st = h('span', 'st' + (l.ask ? ' ask' : ''));
        if (l.live) st.append(ring(l.live.progress));
        st.append(document.createTextNode(l.ask ? '等你定下一步' : l.live ? '第 ' + l.live.n + ' 轮 · ' + l.live.word : l.done ? '这条线做完了' : l.points.length + ' 轮'));
        b.append(best, st);
        b.addEventListener('click', () => { focus = l.id; paint(true); });
        return b;
      }
      function ring(p) {
        const svg = s('svg', { class: 'lab-ring', viewBox: '0 0 14 14', 'aria-hidden': 'true' });
        svg.append(s('circle', { class: 'bg', cx: 7, cy: 7, r: 5 }), s('circle', { class: 'fg', cx: 7, cy: 7, r: 5, 'stroke-dasharray': (p * 31.4).toFixed(1) + ' 31.4' }));
        return svg;
      }
      function chart(plot, lines, quiet) {
        const W = plot.clientWidth, H = plot.clientHeight;
        if (W < 40 || H < 40) return;
        const L = lines.find(l => l.id === focus);
        const now = Date.now();
        const ats = lines.flatMap(l => l.points.map(p => p.at)).filter(Boolean);
        const t0 = ats.length ? Math.min(...ats) : now - 864e5, t1 = Math.max(lines.some(l => l.live) ? now : 0, ...(ats.length ? ats : [now]));
        const span = Math.max(t1 - t0, 36e5);
        // one line, or rounds that all ran within a couple of hours: rounds side by side (第 n 轮) read better than clock time
        const ns = lines.flatMap(l => l.points.map(p => p.n).concat(l.live ? [l.live.n] : []));
        const ordinal = lines.length === 1 || (ats.length > 1 && Math.max(...ats) - Math.min(...ats) < 2 * 36e5);
        const n0 = ns.length ? Math.min(...ns) : 0, n1 = Math.max(n0 + 1, ...(ns.length ? ns : [1]));
        const askOpen = L && L.ask;
        // the card at the tip needs its own column; when that would leave the chart too thin it docks over the top-right corner
        const gutter = askOpen ? 268 : lines.some(l => l.live) ? 124 : 36;
        const dock = askOpen && W - gutter < 330;
        const X0 = 52, X1 = W - (dock ? 36 : gutter);
        const xt = t => X0 + 12 + (t - t0) / span * (X1 - X0 - 24);
        const xn = n => X0 + 24 + (n - n0) / (n1 - n0) * (X1 - X0 - 48);
        const xp = p => (ordinal ? xn(p.n) : xt(p.at));
        const svg = s('svg', { viewBox: '0 0 ' + W + ' ' + H, class: 'lab-svg' + (mode === 'over' && lines.length > 1 ? ' focus' : '') });
        let tip = null;
        const panel = (top, ph, set, labels) => {
          const [lo, hi] = domain(set);
          const pad = mode === 'split' ? 26 : 10;
          const Y = v => top + pad + (hi - v) / (hi - lo) * (ph - 26 - pad);
          for (const v of ticks(lo, hi, labels)) {
            svg.append(s('line', { class: 'grid', x1: X0, x2: X1, y1: Y(v), y2: Y(v) }));
            const t = s('text', { class: 'lbl', x: X0 - 10, y: Y(v) + 4, 'text-anchor': 'end' }); t.textContent = fmt(v); svg.append(t);
          }
          const m = set[0] && set[0].metric, target = m && num(m.target);
          if (target !== null && target >= lo && target <= hi) {
            const yT = Y(target), edge = m.op === '>=' ? top + pad : top + ph - 26;
            svg.append(s('rect', { class: 'band', x: X0, width: X1 - X0, y: Math.min(yT, edge), height: Math.abs(edge - yT) }),
              s('line', { class: 'band-line', x1: X0, x2: X1, y1: yT, y2: yT }));
            const t = s('text', { class: 'lbl ok', x: X0 + 6, y: m.op === '>=' ? yT - 6 : yT + 14, 'text-anchor': 'start' }); t.textContent = '目标 ' + fmt(target); svg.append(t);
          }
          for (const l of set) {
            const on = l.id === focus, shown = on || mode === 'split';
            const g = s('g', { class: 'ser' + (on ? ' on' : '') });
            g.style.setProperty('--c', l.color);
            const P = l.points.map(p => [xp(p), Y(p.value)]);
            const key = l.id + ':' + l.points.length + ':' + mode;
            const fresh = !quiet && !drawn.has(key) && !calm();
            drawn.add(key);
            if (fresh) g.classList.add('fresh');
            if (P.length > 1) {
              const d = 'M' + P.map(p => p[0].toFixed(1) + ' ' + p[1].toFixed(1)).join(' L');
              const gid = 'fade-' + l.id.replace(/\W/g, '') + '-' + Math.round(top);
              const grad = s('linearGradient', { id: gid, x1: 0, y1: 0, x2: 0, y2: 1 });
              grad.append(s('stop', { offset: 0, class: 'fade-top' }), s('stop', { offset: 1, class: 'fade-end' }));
              g.append(grad);
              g.append(s('path', { class: 'area', fill: 'url(#' + gid + ')', d: d + ' L' + P[P.length - 1][0].toFixed(1) + ' ' + (top + ph - 26) + ' L' + P[0][0].toFixed(1) + ' ' + (top + ph - 26) + 'Z' }));
              const path = s('path', { class: 'l', d, pathLength: 1 });
              g.append(path);
            }
            P.forEach((p, i) => {
              const pt = l.points[i];
              const c = s('circle', { class: 'p' + (pt.pass ? ' pass' : '') + (l.best && l.best.n === pt.n ? ' best' : ''), cx: p[0], cy: p[1], r: on ? 5 : 4 });
              c.style.setProperty('--i', i);
              const tt = s('title'); tt.textContent = '第 ' + pt.n + ' 轮「' + pt.title + '」 ' + fmt(pt.value) + (l.metric && l.metric.unit ? ' ' + l.metric.unit : '');
              c.append(tt); g.append(c);
              if (shown && (P.length <= 8 || i === P.length - 1 || (l.best && l.best.n === pt.n))) {
                // the number sits on the side away from where the line goes next, so the line never runs through it
                const nx = P[i + 1], up = !nx || nx[1] >= p[1];
                const t = s('text', { class: 'v', x: nx ? p[0] + 9 : p[0] + 10, y: up ? p[1] - 9 : p[1] + 17, 'text-anchor': 'start' }); t.textContent = fmt(pt.value); t.style.setProperty('--i', i); g.append(t);
              }
            });
            const last = P[P.length - 1];
            if (l.live) {
              const lx = Math.min(ordinal ? xn(l.live.n) : xt(now), X1 - 8), ly = last ? last[1] : top + ph / 2;
              if (last) g.append(s('path', { class: 'tail', d: 'M' + last[0] + ' ' + last[1] + ' L' + lx + ' ' + ly }));
              const live = s('g', { class: 'live' });
              const C = 2 * Math.PI * 7;
              live.append(s('circle', { class: 'halo', cx: lx, cy: ly, r: 7 }), s('circle', { class: 'track', cx: lx, cy: ly, r: 7 }),
                s('circle', { class: 'prog', cx: lx, cy: ly, r: 7, 'stroke-dasharray': (l.live.progress * C).toFixed(1) + ' ' + C.toFixed(1) }));
              if (shown || !focus) { const t = s('text', { class: 'tip', x: lx + 13, y: ly + 4 }); t.textContent = '第 ' + l.live.n + ' 轮 · ' + l.live.word; live.append(t); }
              g.append(live);
            }
            if (l.ask && on && last) {
              const opts = l.ask.options && l.ask.options.length ? l.ask.options : [null];
              const reach = dock ? Math.min(X1 - 6, last[0] + 70) : X1 + 10;
              opts.forEach((o, i) => {
                const dy = (i - (opts.length - 1) / 2) * 30;
                g.append(s('path', { class: 'fork' + (i === l.ask.recommended ? ' rec' : ''), d: 'M' + last[0] + ' ' + last[1] + ' C ' + (last[0] + 50) + ' ' + last[1] + ', ' + (reach - 40) + ' ' + (last[1] + dy) + ', ' + reach + ' ' + (last[1] + dy) }));
              });
              tip = { x: reach + 6, y: last[1], line: l };
            }
            if (mode === 'split') {
              const t = s('text', { class: 'small-t', x: X0, y: top + 12 }); t.textContent = l.name + (l.metric ? '  ' + (l.metric.label || l.metric.key) : '');
              g.append(t);
            }
            svg.append(g);
          }
        };
        if (mode === 'over') panel(36, H - 36, lines, 4);
        else {
          const gap = 14, n = lines.length, ph = (H - 36 - gap * (n - 1)) / n;
          lines.forEach((l, i) => panel(36 + i * (ph + gap), ph, [l], ph > 150 ? 3 : 2));
        }
        // time along the bottom
        if (ordinal) {
          const every = Math.max(1, Math.ceil((n1 - n0 + 1) / 6));
          for (let n = n0; n <= n1; n += every) {
            const tx = s('text', { class: 'lbl', x: xn(n), y: H - 4, 'text-anchor': 'middle' });
            tx.textContent = '第 ' + n + ' 轮'; svg.append(tx);
          }
        } else {
          const days = span > 2 * 864e5;
          for (let i = 0; i <= 4; i++) {
            const t = t0 + span * i / 4, tx = s('text', { class: 'lbl', x: xt(t), y: H - 4, 'text-anchor': 'middle' });
            tx.textContent = days ? ago(t) : clock(t); svg.append(tx);
          }
        }
        plot.querySelectorAll('svg, .lab-ask').forEach(n => n.remove());
        plot.prepend(svg);
        if (tip) {
          const card = askCard(tip.line);
          if (dock) card.classList.add('docked');
          plot.append(card);
          if (!dock) {
            // centred on the line tip, kept inside the chart
            const ch = card.offsetHeight;
            card.style.left = Math.min(tip.x, W - card.offsetWidth) + 'px';
            card.style.top = Math.max(36, Math.min(H - ch, tip.y - ch / 2)) + 'px';
          }
        }
      }
      function askCard(l) {
        const a = l.ask;
        const card = h('div', 'lab-ask');
        card.style.setProperty('--c', l.color);
        card.append(h('span', 'k', l.name + ' · 等你定'));
        if (a.options && a.options.length) {
          card.append(h('p', 'w', a.words));
          const box = h('div', 'opts');
          a.options.forEach((o, i) => {
            const b = h('button', 'opt' + (i === a.recommended ? ' rec' : ''));
            b.type = 'button';
            const t = h('b', '', o.title);
            if (i === a.recommended) t.append(h('em', '', '推荐'));
            b.append(t, h('span', '', o.what));
            b.addEventListener('click', () => act(b, () => o.stop ? ctx.api.researchEnd(l.id) : ctx.api.researchChoose(l.id, i), 'lab'));
            box.append(b);
          });
          card.append(box);
        } else {
          card.append(h('b', '', { roadmap: '路线图等你过目', paid: '要花钱，先问你', collect: '等你录入这一轮的实测', stuck: '卡住了', transfer: '要交接给下一层' }[a.kind] || '等你处理'), h('p', 'w', a.words));
          const go = h('button', 'go', '去处理'); go.type = 'button';
          go.addEventListener('click', () => ctx.open(l.id));
          card.append(go);
        }
        return card;
      }
      function records(recs, L) {
        recs.replaceChildren();
        recs.style.setProperty('--c', L.color);
        const head = h('div', 'lab-recs-h');
        head.append(h('b', '', L.name), document.createTextNode('最近几轮'));
        const more = h('button', 'link', '看整条线'); more.type = 'button'; more.addEventListener('click', () => ctx.open(L.id));
        head.append(more);
        recs.append(head);
        const pts = L.points.slice(-3);
        pts.forEach((p, i) => {
          const n = h('div', 'lab-rec' + (L.best && L.best.n === p.n ? ' best' : ''));
          n.style.setProperty('--i', i);
          const top = h('div', 'h'); top.append(h('span', 'mono', '第 ' + p.n + ' 轮'), h('span', '', p.met + '/' + p.of + ' 项达标'));
          const val = h('div', 'r', fmt(p.value)); if (L.metric && L.metric.unit) val.append(' ', h('small', '', L.metric.unit));
          const d = recDelta(L, p);
          const dl = h('div', 'delta' + (d.tone ? ' ' + d.tone : ''), d.words);
          n.append(top, h('b', '', p.title || '这一轮'), val, dl);
          recs.append(n);
        });
        const nx = h('div', 'lab-rec next');
        nx.append(h('b', '', L.live ? '在跑' : L.ask ? '下一轮' : L.done ? '收尾' : '接下来'),
          document.createTextNode(L.live ? '第 ' + L.live.n + ' 轮「' + L.live.title + '」' + L.live.word + '，跑完自动画上图。' : L.ask ? '等你在线头上选一条路。' : L.done ? '这条线已经交给下一层。' : '研究层会接着排下一轮。'));
        recs.append(nx);
      }
      return { draw, reset };
    })();

    // ---- 模块胶囊 ----------------------------------------------------------------------------------------------------------------
    const caps = (() => {
      const STOPS = [['queue', '排队', '等前面的'], ['doing', '在做', '写和自查'], ['gate', '等你验收', '点开看改动'], ['done', '已交付', '放进项目了']];
      let root = null, rows = {}, nodes = new Map(), sum = null, current = null;
      const api = { draw, reset, close: c => close(c), get current() { return current; } };
      function reset() { root = null; nodes = new Map(); current = null; }
      function build(into) {
        root = h('div', 'caps');
        sum = h('div', 'caps-sum');
        const flow = h('div', 'caps-flow');
        rows = {};
        for (const [id, name, hint] of STOPS) {
          const stop = h('div', 'caps-stop s-' + id);
          const dot = h('i', '', ''); dot.setAttribute('aria-hidden', 'true');
          const t = h('div'); t.append(h('b', '', name), document.createTextNode(hint));
          stop.append(dot, t);
          const row = h('div', 'caps-row'); row.dataset.stop = id;
          rows[id] = { stop, row, dot };
          flow.append(stop, row);
        }
        root.append(sum, flow);
        into.replaceChildren(root);
        nodes = new Map();
      }
      function draw(into, states) {
        const all = capsules(states);
        if (!all.length) { into.replaceChildren(empty('模块还没排出来', '大纲批准开工以后，每个模块会变成这里的一颗胶囊。')); root = null; return; }
        if (!root || root.parentElement !== into) build(into);
        // where everything is now, so whatever moved can glide to its new place
        const before = new Map([...nodes].map(([k, n]) => [k, n.getBoundingClientRect()]));
        const seen = new Set();
        for (const id of Object.keys(rows)) {
          const want = all.filter(c => c.stop === id);
          rows[id].dot.textContent = id === 'done' ? '✓' : String(want.length);
          rows[id].stop.classList.toggle('empty', !want.length);
          for (const c of want) {
            seen.add(c.key);
            let n = nodes.get(c.key);
            const moved = n && n.dataset.stop !== id;
            if (!n) { n = capsule(c); nodes.set(c.key, n); }
            else if (n !== current) fill(n, c);
            else n._c = c;
            if (moved && n === current) close(n, true);
            n.dataset.stop = id;
            rows[id].row.append(n);
          }
        }
        for (const [k, n] of nodes) if (!seen.has(k)) { n.remove(); nodes.delete(k); }
        summary(all);
        if (calm()) return;
        for (const [k, n] of nodes) {
          const a = before.get(k), b = n.getBoundingClientRect();
          if (!a) { M().animate(n, [{ opacity: 0, transform: 'scale(.9)' }, { opacity: 1, transform: 'none' }], { duration: 'slow', easing: 'out' }); continue; }
          const dx = a.left - b.left, dy = a.top - b.top;
          if (Math.abs(dx) + Math.abs(dy) > 1 && n !== current) M().animate(n, [{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 'slow', easing: '' });
        }
      }
      function summary(all) {
        const done = all.filter(c => c.stop === 'done').length, gate = all.filter(c => c.stop === 'gate').length;
        const seg = h('div', 'seg');
        const order = { done: 0, gate: 1, doing: 2, queue: 3 };
        for (const c of all.slice().sort((a, b) => order[a.stop] - order[b.stop])) seg.append(h('i', 'g-' + c.stop));
        const n = h('b', '', String(done));
        const words = h('span', 'eta', gate ? gate + ' 个等你验收' : all.some(c => c.stop === 'doing') ? '在做 ' + all.filter(c => c.stop === 'doing').length + ' 个' : done === all.length ? '全部交付了' : '排着队');
        sum.replaceChildren(h('span', 'k', '已交付'), n, h('span', 'k', '/ ' + all.length), seg, words);
        if (gate) sum.classList.add('ask'); else sum.classList.remove('ask');
      }
      function glyph(c) {
        const g = h('span', 'gl g-' + c.stop + (c.module.state === 'failed' ? ' failed' : ''));
        g.setAttribute('aria-hidden', 'true');
        if (c.stop === 'done') g.textContent = '✓';
        return g;
      }
      function fill(n, c) {
        n._c = c;
        n.className = 'cap c-' + c.stop + (c.module.state === 'failed' ? ' failed' : '');
        const pill = h('div', 'pill');
        pill.append(glyph(c), h('span', 'nm', c.module.name));
        const meta = capsuleMeta(c);
        if (meta) pill.append(h('span', 'mt', meta));
        if (c.label) pill.append(h('span', 'tag', c.label));
        const x = h('button', 'x'); x.type = 'button'; x.setAttribute('aria-label', '收起');
        x.innerHTML = '<svg class="ico" aria-hidden="true"><use href="#i-x"/></svg>';
        x.addEventListener('click', e => { e.stopPropagation(); close(n); });
        n.replaceChildren(pill, cardBody(c), x);
        n.setAttribute('aria-label', c.module.name + (meta ? '，' + meta : ''));
      }
      function capsule(c) {
        const n = h('div', 'cap');
        n.tabIndex = 0; n.setAttribute('role', 'button'); n.setAttribute('aria-expanded', 'false');
        fill(n, c);
        n.addEventListener('click', e => { if (e.target.closest('.body button, .body a')) return; if (!n.classList.contains('open')) open(n); });
        n.addEventListener('keydown', e => { if ((e.key === 'Enter' || e.key === ' ') && e.target === n) { e.preventDefault(); n.classList.contains('open') ? close(n) : open(n); } });
        return n;
      }
      function cardBody(c) {
        const m = c.module, b = h('div', 'body');
        if (m.what) b.append(h('p', 'what', m.what));
        if (c.stop === 'doing' || c.stop === 'gate' && m.state === 'failed') {
          const steps = (m.steps || []).slice().sort((a, b2) => (a.started_at || 0) - (b2.started_at || 0)).slice(-4);
          if (steps.length) {
            const box = h('div', 'steps');
            steps.forEach((st, i) => {
              const row = h('div', i === steps.length - 1 && m.working ? 'n' : st.outcome === 'ok' ? 'd' : st.outcome ? 'bad' : '');
              row.append(h('span', '', (st.kind === 'review' ? '检查' : st.kind === 'write' ? '写' : st.kind) + (st.provider ? ' · ' + st.provider : '')),
                h('em', '', String(st.summary || '').split('\n')[0].slice(0, 60)));
              box.append(row);
            });
            b.append(box);
          }
        }
        if (m.problems && m.problems.length && c.stop !== 'done') {
          const p = h('div', 'problems');
          for (const x of m.problems.slice(0, 3)) p.append(h('div', '', typeof x === 'string' ? x : x.text || JSON.stringify(x)));
          b.append(p);
        }
        if (m.files && m.files.length) {
          const f = h('div', 'files');
          for (const path of m.files.slice(0, 5)) f.append(h('div', '', path));
          if (m.files.length > 5) f.append(h('div', 'more', '还有 ' + (m.files.length - 5) + ' 个文件'));
          b.append(f);
        }
        const crit = (m.criteria || []).slice(0, 6);
        if (crit.length && c.stop !== 'queue') {
          const box = h('div', 'checks');
          for (const k of crit) box.append(h('span', k.result === true || k.result === 'pass' || k.result === 'passed' ? 'ok' : k.result === null || k.result === undefined ? 'wait' : 'warn', k.text));
          b.append(box);
        }
        const acts = h('div', 'acts');
        const floor = snap && (snap.floors || []).find(f => f.requests && f.requests.includes(c.request));
        const say = (label, words) => { const x = h('button', '', label); x.type = 'button'; x.addEventListener('click', () => { close(nodes.get(c.key), true); ctx.say(floor ? floor.id : null, words); }); return x; };
        const detail = h('button', '', '看详情'); detail.type = 'button'; detail.addEventListener('click', () => ctx.open(c.request));
        if (c.stop === 'gate' && m.state === 'accepting') {
          const go = h('button', 'go', '验收'); go.type = 'button';
          go.addEventListener('click', () => accept(c, go));
          acts.append(go, say('要改', '「' + m.name + '」要改：'), detail);
        } else if (c.stop === 'gate') acts.append(detail, say('插一句话', '「' + m.name + '」：'));
        else if (c.stop === 'done') acts.append(detail);
        else acts.append(say('插一句话', '「' + m.name + '」：'), detail);
        b.append(acts);
        return b;
      }
      // the capsule stretches sideways first, then grows down while its round ends settle into card corners; the others make room
      function make(row, change) {
        const sibs = [...row.children], before = new Map(sibs.map(n => [n, n.getBoundingClientRect()]));
        change();
        if (calm()) return;
        for (const n of sibs) {
          if (n.classList.contains('open') || n.dataset.anim) continue;
          const a = before.get(n), b = n.getBoundingClientRect(), dx = a.left - b.left, dy = a.top - b.top;
          if (dx || dy) M().animate(n, [{ transform: 'translate(' + dx + 'px,' + dy + 'px)' }, { transform: 'none' }], { duration: 'slow', easing: 'out' });
        }
      }
      async function open(n) {
        if (current && current !== n) await close(current, true);
        current = n; root.classList.add('focus');
        const w0 = n.offsetWidth, h0 = n.offsetHeight;
        const W = Math.min(n.parentElement.clientWidth, 640);
        n.dataset.anim = '1';
        make(n.parentElement, () => { n.classList.add('open'); n.style.width = W + 'px'; });
        const H = n.scrollHeight;
        n.style.height = H + 'px';
        n.setAttribute('aria-expanded', 'true');
        if (calm()) { n.classList.add('shown'); delete n.dataset.anim; return; }
        const a = n.animate([
          { width: w0 + 'px', height: h0 + 'px', borderRadius: (h0 / 2) + 'px' },
          { width: W + 'px', height: (h0 + 6) + 'px', borderRadius: (h0 / 2 + 2) + 'px', offset: 0.42 },
          { width: W + 'px', height: H + 'px', borderRadius: '16px' }], { duration: M().ms('slow', 1.6), easing: spring() });
        setTimeout(() => { if (n.classList.contains('open')) n.classList.add('shown'); }, M().ms('slow', 0.75));
        try { await a.finished; } catch { /* replaced */ }
        delete n.dataset.anim;
        n.style.height = 'auto';
      }
      async function close(n, quick) {
        if (!n || !n.classList.contains('open')) return;
        n.classList.remove('shown');
        const W = n.offsetWidth, H = n.offsetHeight;
        n.classList.remove('open'); n.style.width = ''; n.style.height = '';
        const w0 = n.offsetWidth, h0 = n.offsetHeight;
        n.classList.add('open'); n.style.width = W + 'px'; n.style.height = H + 'px';
        if (!calm()) {
          const a = n.animate([
            { width: W + 'px', height: H + 'px', borderRadius: '16px' },
            { width: W + 'px', height: (h0 + 4) + 'px', borderRadius: (h0 / 2) + 'px', offset: 0.5 },
            { width: w0 + 'px', height: h0 + 'px', borderRadius: (h0 / 2) + 'px' }], { duration: M().ms(quick ? 'exit' : 'slow'), easing: M().ease('') });
          try { await a.finished; } catch { /* replaced */ }
        }
        n.dataset.anim = '1';
        make(n.parentElement, () => { n.classList.remove('open'); n.style.width = ''; n.style.height = ''; });
        delete n.dataset.anim;
        n.setAttribute('aria-expanded', 'false');
        if (current === n) { current = null; root && root.classList.remove('focus'); }
        if (n._c) fill(n, n._c);
      }
      // 验收: the card folds back into a capsule, turns into a tick and slides along the track into 已交付
      async function accept(c, button) {
        const n = nodes.get(c.key);
        button.disabled = true; button.classList.add('busy');
        try { await ctx.api.decideAll(c.request, c.module.index); }
        catch (e) { button.disabled = false; button.classList.remove('busy'); ctx.toast(e); return; }
        await close(n);
        const done = { ...c, stop: 'done', module: { ...c.module, state: 'done', done: true } };
        fill(n, done);
        n.querySelector('.mt')?.remove();
        n.querySelector('.pill').append(h('span', 'mt', '刚交付'));
        M().animate(n.querySelector('.gl'), [{ transform: 'scale(.5)' }, { transform: 'scale(1.18)', offset: 0.6 }, { transform: 'none' }], { duration: 'slow', easing: 'spring' });
        await new Promise(r => setTimeout(r, M().ms('slow')));
        const a = n.getBoundingClientRect(), row = rows.done.row;
        const sibs = [...row.children], before = new Map(sibs.map(x => [x, x.getBoundingClientRect()]));
        n.dataset.stop = 'done';
        row.prepend(n);
        const b = n.getBoundingClientRect();
        M().animate(n, [{ transform: 'translate(' + (a.left - b.left) + 'px,' + (a.top - b.top) + 'px)' }, { transform: 'none' }], { duration: M().ms('slow', 1.5), easing: '' });
        for (const x of sibs) { const p = before.get(x), q = x.getBoundingClientRect(); M().animate(x, [{ transform: 'translate(' + (p.left - q.left) + 'px,' + (p.top - q.top) + 'px)' }, { transform: 'none' }], { duration: M().ms('slow', 1.5), easing: '' }); }
        rows.done.row.parentElement && refresh('build');
      }
      return api;
    })();

    // ---- 稿件 --------------------------------------------------------------------------------------------------------------------
    const paper = (() => {
      let leaderTimer = null;
      function draw(into, d) {
        const m = d && d.model;
        if (!m) { into.replaceChildren(empty('稿子还没开写', '写作层拿到下层交来的材料就会开写，正文会一章一章出现在这里。')); return; }
        const wrap = h('div', 'pap');
        const toc = h('nav', 'pap-toc');
        toc.append(h('h3', '', '章节 · 共 ' + m.chapters.length + ' 章'));
        for (const c of m.chapters) {
          const b = h('button', 'pap-ch s-' + c.state + (c.index === m.focus ? ' on' : ''));
          b.type = 'button';
          b.append(h('b', '', c.title), h('span', '', { writing: '正在写', notes: '有批注 · ' + c.words + ' 字', done: c.words + ' 字', revising: '按你的意见重写', todo: '还没开始' }[c.state]));
          const bar = h('div', 'fill'); const i = h('i'); i.style.width = Math.round(c.fill * 100) + '%'; bar.append(i); b.append(bar);
          b.addEventListener('click', () => { d.pick = c.index; d.model = paperModel(d.doc, c.index); draw(into, d); });
          toc.append(b);
        }
        const sheet = h('div', 'pap-wrap');
        const art = h('article', 'pap-sheet');
        art.append(h('div', 'sec', m.paged ? '第 ' + (m.focus + 1) + ' 章' : '全文'), h('h2', '', m.section.title));
        const chapter = m.chapters[m.focus];
        const anchors = [];
        if (m.section.body) {
          for (const block of String(m.section.body).split(/\n\s*\n/)) {
            const t = block.trim();
            if (!t) continue;
            const hd = /^#{1,4}\s+(.*)$/.exec(t);
            if (hd) { art.append(h('h3', '', plain(hd[1]))); continue; }
            art.append(para(t, m.notes, anchors));
          }
        } else art.append(h('p', 'pap-empty', chapter.state === 'revising' ? '按你的意见重写中，旧稿先收起来了。' : '这一章还没写。'));
        if (chapter.state === 'writing') {
          const last = art.lastElementChild && art.lastElementChild.tagName === 'P' ? art.lastElementChild : art.appendChild(h('p'));
          last.append(h('span', 'caret'), h('span', 'writer', '写作层在写'));
        }
        if (m.error) art.append(h('p', 'pap-err', m.error));
        art.append(h('div', 'wc', '本章 ' + chapter.words + ' 字'));
        sheet.append(art);
        const margin = h('aside', 'pap-margin');
        m.notes.forEach((n, i) => {
          const note = h('div', 'pap-note k-' + n.kind);
          note.style.setProperty('--i', i);
          const by = h('div', 'by'); by.append(h('i', '', n.kind === 'mine' ? '你' : '写'), h('b', '', n.by)); note.append(by, h('p', '', n.text.slice(0, 280)));
          if (n.revise && m.paged) {
            const b = h('button', 'go', '按这条改'); b.type = 'button';
            b.addEventListener('click', () => act(b, () => ctx.api.floorDocument(d.request, 'revise-section', { index: m.focus, note: n.text.slice(0, 1200) }), 'paper'));
            note.append(b);
          } else if (n.kind === 'check' || n.kind === 'block') {
            const b = h('button', '', '去核对'); b.type = 'button'; b.addEventListener('click', () => ctx.open(d.request)); note.append(b);
          }
          note._anchor = anchors.find(a => a.note === n)?.el || null;
          // pointing at a note lights up the words it is about, and the thread between them
          const lit = on => { note.classList.toggle('lit', on); note._anchor?.classList.toggle('lit', on); note._path?.classList.toggle('lit', on); };
          note.addEventListener('mouseenter', () => lit(true));
          note.addEventListener('mouseleave', () => lit(false));
          if (note._anchor) {
            note._anchor.addEventListener('mouseenter', () => lit(true));
            note._anchor.addEventListener('mouseleave', () => lit(false));
          }
          margin.append(note);
        });
        if (!m.notes.length) margin.append(h('p', 'pap-quiet', m.running ? '写完这一章，核稿的意见会贴在这里。' : '这一章没有批注。'));
        const more = h('button', 'link pap-more', '打开完整稿件'); more.type = 'button'; more.addEventListener('click', () => ctx.open(d.request));
        margin.append(more);
        wrap.append(toc, sheet, margin);
        into.replaceChildren(wrap);
        clearTimeout(leaderTimer);
        leaderTimer = setTimeout(() => leaders(wrap, sheet, margin), 60);
        sheet.addEventListener('scroll', () => { clearTimeout(leaderTimer); leaderTimer = setTimeout(() => leaders(wrap, sheet, margin), 30); }, { passive: true });
      }
      // a paragraph with its [[S1]] / {{F1}} marks as small superscripts and the sentences a note talks about highlighted
      function para(text, notes, anchors) {
        const p = h('p');
        const marks = notes.filter(n => n.anchor && plain(text).includes(n.anchor));
        let rest = text;
        const pieces = [];
        for (const n of marks) {
          const at = plain(rest).indexOf(n.anchor);
          if (at < 0) continue;
          // find the same place in the marked-up text: walk until that many plain characters have passed
          const cut = locate(rest, at), end = locate(rest, at + n.anchor.length);
          pieces.push([rest.slice(0, cut), null], [rest.slice(cut, end), n]);
          rest = rest.slice(end);
        }
        pieces.push([rest, null]);
        for (const [t, n] of pieces) {
          if (!t) continue;
          const host = n ? h('mark', 'hl k-' + n.kind) : p;
          inline(host, t);
          if (n) { p.append(host); anchors.push({ note: n, el: host }); }
        }
        return p;
      }
      function locate(t, plainIndex) {
        let i = 0, k = 0;
        while (i < t.length && k < plainIndex) {
          const m = /^(\[\[S\d+\]\]|\{\{F\d+\}\})/.exec(t.slice(i));
          if (m) { i += m[1].length; continue; }
          i++; k++;
        }
        return i;
      }
      function inline(host, t) {
        for (const part of t.split(/(\[\[S\d+\]\]|\{\{F\d+\}\})/)) {
          if (!part) continue;
          const m = /^\[\[(S\d+)\]\]$|^\{\{(F\d+)\}\}$/.exec(part);
          if (m) { const sup = h('sup', m[1] ? 'cite' : 'fact', m[1] || m[2]); sup.title = m[1] ? '出处 ' + m[1] : '实测 ' + m[2]; host.append(sup); }
          else host.append(document.createTextNode(part.replace(/\*\*/g, '')));
        }
      }
      // thin lines from each note to the words it is about; notes slide down so none covers another
      function leaders(wrap, sheet, margin) {
        wrap.querySelector('svg.pap-lead')?.remove();
        const box = wrap.getBoundingClientRect();
        const svg = s('svg', { class: 'pap-lead', width: box.width, height: box.height });
        let floor = 0;
        for (const note of margin.querySelectorAll('.pap-note')) {
          const a = note._anchor;
          note.style.marginTop = '';
          const nb = note.getBoundingClientRect();
          if (a) {
            const r = a.getClientRects(), t = r[r.length - 1];
            if (!t) continue;
            const want = t.top - 14 - nb.top;
            if (want > 0 && nb.top + want > floor) note.style.marginTop = Math.round(want) + 'px';
            const nb2 = note.getBoundingClientRect();
            floor = nb2.bottom + 8;
            const sheetRight = sheet.querySelector('.pap-sheet').getBoundingClientRect().right;
            if (t.bottom < box.top || t.top > box.bottom) continue;
            const path = s('path', { d: 'M' + (t.right - box.left) + ' ' + (t.bottom - box.top - 2) + ' H' + (sheetRight - box.left) + ' L' + (nb2.left - box.left) + ' ' + (nb2.top - box.top + 14) });
            path.setAttribute('class', 'k-' + note.className.split('k-')[1].split(' ')[0]);
            note._path = path;
            svg.append(path);
          } else floor = nb.bottom + 8;
        }
        wrap.append(svg);
      }
      return { draw };
    })();

    async function act(button, fn, kind) {
      button.disabled = true; button.classList.add('busy');
      try { await fn(); M().animate(button, [{ transform: 'scale(.94)' }, { transform: 'none' }], { duration: 'base', easing: 'spring' }); refresh(kind); }
      catch (e) { ctx.toast(e); }
      finally { button.disabled = false; button.classList.remove('busy'); }
    }
    function empty(title, words) {
      const e = h('div', 'stage-empty');
      e.append(h('b', '', title), h('p', '', words));
      return e;
    }
    return {
      update, refresh, choose, dock,
      get shown() { return !host.hidden; },
      close() { closed = true; body._dwClean?.(); },
    };
  }

  const api = { designFirst, available, pick, labLine, claimStatus, recDelta, domain, ticks, sameMetric, capsules, capsuleMeta, stopOf, paperModel, plain, mount };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Stage = api;
})();

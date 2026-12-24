'use strict';
window.Neighborhood = (() => {
  const node = (tag, cls, text) => {
    const el = document.createElement(tag);
    if (cls) el.className = cls;
    if (text) el.textContent = text;
    return el;
  };
  const button = (cls, text, fn) => {
    const el = node('button', cls, text); el.type = 'button'; el.addEventListener('click', fn); return el;
  };
  const blockSize = 6;
  // What can be decided right on the board (and in 待你处理): a pivot, a review split, a paper's sentences (phone), an expert draft,
  // a lost training run, a 递单 for this floor, a joint training plan, redoing a floor's synthesis, reopening a floor (computer). The rest open where they are
  // dealt with (attention.js says where).
  function decidable(it, phone = false) {
    return it.kind === 'pivot' || it.kind === 'field-verdict' || it.kind === 'paper-left' || it.kind === 'review-split' || it.kind === 'expert-draft' || it.kind === 'ticket' || it.kind === 'joint-plan'
      || it.kind === 'synthesis'
      || (phone && it.kind === 'paper-proof') || (!phone && it.kind === 'reopen')
      || (it.kind === 'patrol' && it.patrol === 'train' && Boolean(it.request));
  }
  function decisionRow(it, onDecide) {
    const row = node('div', 'city-decide');
    const busy = on => { for (const x of row.querySelectorAll('button, input')) x.disabled = on; };
    const pick = (label, value, main) => button('city-decide-btn' + (main ? ' main' : ''), label, async () => {
      busy(true);
      try { await onDecide(it, typeof value === 'function' ? value() : value); } catch { busy(false); }
    });
    // 会审中断、还没有建议时（continueOnly），只能照原样继续
    if (it.kind === 'pivot') row.append(...(it.continueOnly ? [pick('先照原样继续', false, true)] : [pick('同意回头', true, true), pick('先照原样继续', false)]));
    else if (it.kind === 'paper-proof') {
      for (const issue of (it.issues || []).slice(0, 3)) row.append(node('p', '', issue));
      row.append(pick('这几句我看过，没问题', true, true));
    } else if (it.kind === 'paper-left') row.append(pick('按这些再改一轮', true, true), pick('就这样，不改了', false));
    else if (it.kind === 'field-verdict') row.append(pick(it.verdict === 'pivot' ? '按新角度继续' : it.verdict === 'mixed' ? '按各自的结论继续' : '还是继续做', true, true), pick('先不做了', false));
    else if (it.kind === 'expert-draft') row.append(pick('留下', true, true), pick('放弃草稿', false));
    else if (it.kind === 'patrol' && it.patrol === 'train') row.append(pick('停下本轮止损', 'stop', false));
    else if (it.kind === 'ticket') {
      if (it.needsMaterial) {
        const say = node('input', 'city-decide-input');
        say.placeholder = '输入开放全文链接，或补充检索词'; say.maxLength = 400; say.setAttribute('aria-label', '补充文献链接或说明');
        const submit = pick('补充后继续', () => ({ approve: true, detail: say.value }), true);
        submit.disabled = true; say.addEventListener('input', () => { submit.disabled = !say.value.trim(); });
        row.append(say);
        if (typeof window !== 'undefined' && window.superAgent?.importFloorMaterial) {
          const uploadBtn = button('city-decide-btn main', '导入本地文献并继续', async () => {
            busy(true);
            try {
              const res = await window.superAgent.importFloorMaterial({ project: it.project });
              if (!res || res.canceled || !res.relPath) { busy(false); return; }
              if (res.note) window.Isle.say(document.getElementById('isle'), res.note);
              await onDecide(it, { approve: true, files: [res.relPath], detail: say.value });
            } catch { busy(false); }
          });
          row.append(uploadBtn);
        }
        row.append(submit, pick('不做', { approve: false }));
      } else if (it.needsDetail) {   // the order has no steps yet: one line of what to do and where the result goes, then it is planned
        const say = node('input', 'city-decide-input');
        say.placeholder = '补一句：做到什么程度、结果放哪'; say.maxLength = 400; say.setAttribute('aria-label', '补充这张递单');
        const go = pick('补充后去做', () => ({ approve: true, detail: say.value }), true);
        go.disabled = true; say.addEventListener('input', () => { go.disabled = !say.value.trim(); });
        row.append(say, go, pick('不做', { approve: false }));
      } else row.append(pick('同意，去做', { approve: true }, true), pick('不做', { approve: false }));
    } else if (it.kind === 'joint-plan') row.append(pick('同意联合训练', true, true), pick('先不', false));
    else if (it.kind === 'synthesis') row.append(pick('重做综合', true, true));
    else if (it.kind === 'reopen') row.append(pick('批准重开这一层', true, true), pick('暂不重开', false));
    else {
      const a = it.plannerBy || 'Claude', c = it.criticBy || 'Gemini';
      if (it.planner) row.append(node('p', '', a + '：' + it.planner));
      if (it.critic) row.append(node('p', '', c + '：' + it.critic));
      row.append(pick('听 ' + a + ' 的', 'planner', true), pick('听 ' + c + ' 的', 'critic'));
    }
    return row;
  }
  function mount(host, { onVisit, onOpen, onDismiss, onItem, onIdeas, onRename, onDecide, onSeen, phone = false, canAct = () => true }) {
    const preview = button('city-preview', '', () => zoomIn());
    preview.setAttribute('aria-haspopup', 'dialog');
    const miniature = node('canvas', 'city-mini'), caption = node('span', 'city-caption');
    miniature.setAttribute('aria-hidden', 'true');
    const miniStreet = node('div','city-street'), miniStage = node('div','city-mini-stage');
    miniature.addEventListener('click',() => zoomIn()); preview.append(caption);
    miniStage.append(miniature,miniStreet,preview); host.append(miniStage);
    const dialog = node('dialog', 'city-dialog');
    dialog.setAttribute('aria-labelledby', 'city-title');
    const bar = node('header', 'city-bar'), title = node('h2', 'city-named'); title.id = 'city-title';
    const DEFAULT = '我的小区';
    // 小区的名字存在电脑上（设置里的 districtName），手机和电脑看到的是同一个；还没有这项设置时就叫「我的小区」
    let cityName = DEFAULT;
    const nameText = node('span', '', cityName), pen = button('city-rename', '', () => renaming());
    pen.hidden = true;   // 电脑还没告诉名字（旧版本）时不给改
    function named(name) {
      const next = typeof name === 'string' && name.trim() ? name.trim().slice(0, 20) : DEFAULT;
      if (next === cityName) return;
      cityName = next; nameText.textContent = cityName; relabel();
    }
    pen.setAttribute('aria-label', '给小区改名');
    pen.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 20h4L19 9l-4-4L4 16v4zM14 6l4 4"/></svg>';
    title.append(nameText, pen);
    function renaming() {
      const input = node('input', 'city-name-input'); input.value = cityName; input.maxLength = 20;
      input.setAttribute('aria-label', '小区的名字'); input.enterKeyHint = 'done';
      title.replaceChildren(input); input.focus(); input.select();
      let done = false;
      const finish = keep => {
        if (done) return; done = true;
        const before = cityName, typed = input.value.trim().slice(0, 20);
        title.replaceChildren(nameText, pen);
        if (!keep || typed === before) return;
        named(typed);
        Promise.resolve(onRename(typed)).then(saved => named(saved), () => named(before));   // 没存上就改回原来的名字
      };
      input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); finish(true); } else if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); finish(false); } });
      input.addEventListener('blur', () => finish(true));
    }
    const close = button('city-close', '收起', () => dismiss());
    bar.append(title);
    bar.append(close);
    const scene = node('canvas', 'city-scene'), directory = node('div', 'city-directory');
    scene.setAttribute('aria-hidden', 'true');
    const hint = node('p', 'city-hint');
    const motion = matchMedia('(prefers-reduced-motion: reduce)');
    function hintText() { hint.textContent = (motion.matches ? '' : '拖动可旋转，') + '点楼顶进项目，点楼层看进度'; }
    motion.addEventListener('change', hintText); hintText();
    const pages = node('nav', 'city-pages'), pageNumber = node('span');
    const prev = button('', '上一组', () => turn(-1)), next = button('', '下一组', () => turn(1));
    pages.setAttribute('aria-label', '小区分页'); pages.append(prev, pageNumber, next);
    const stage = node('div','city-stage'), street = node('div','city-street'), card = node('section','city-card');
    card.hidden = true; stage.append(scene,street);
    dialog.append(bar, stage, card, hint, pages, directory); document.body.append(dialog);
    const miniStaff = window.CityStreet.mount(miniStreet, openCard), staff = window.CityStreet.mount(street, openCard, () => full.repaint());
    const mini = window.CityModel.view(miniature, null, miniStaff.camera);
    const full = window.CityModel.view(scene, ({ project, floor }) => visit(project, floor), staff.camera);
    let district = { items: [] }, cardType = null, boardGroup = null, prevIds = null, cardStamp = '';
    // what the board showed while it was open: told to the app once the card or the dialog closes (a notice then leaves the list)
    const looked = new Set();
    function lookedDone() { if (!looked.size) return; const ids = [...looked]; looked.clear(); onSeen?.(ids); }
    function openCard(type, group = null) {
      show();
      cardType = type; boardGroup = group; renderCard(true);
    }
    function renderCard(focus = false) {
      if (!cardType) { card.hidden = true; return; }
      const sig = JSON.stringify([cardType,boardGroup,district.items,
        phone && cardType === 'board' && district.items.map(canAct),
        cardType === 'guard' && district.patrolAt,cardType === 'cleaner' && [district.cleaning,district.cleaningStatus]]);
      if (!focus && sig === cardStamp) return;
      cardStamp = sig; card.hidden = false;
      const previous = card.contains(document.activeElement) ? document.activeElement.dataset.entry : null;
      const heading = node('h3','', { board:'小区公告栏', guard:'保安', cleaner:'清洁工' }[cardType]);
      heading.tabIndex = -1;
      const header = node('div','city-card-head');
      header.append(heading,button('city-card-close','收起卡片',() => {
        const kind = cardType; cardType = null; card.hidden = true; street.querySelector('.city-' + kind)?.focus(); lookedDone();
      }));
      const rows = [header], date = at => new Date(at).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      let target = heading;
      if (cardType === 'board') {
        const groups = new Map();
        for (const it of district.items) {
          looked.add(it.id);
          const key = it.project || 'district';
          if (!groups.has(key)) groups.set(key,[]);
          groups.get(key).push(it);
        }
        for (const [key,items] of groups) {
          const group = node('section','city-group'); group.dataset.project = key; group.tabIndex = -1;
          if (key === boardGroup) target = group;
          const gh = node('h4',''); gh.append(node('span','',items[0].projectName), node('em','',items.length + ' 件')); group.append(gh);
          for (const it of items) {
            const allowed = !phone || (it.mobile && canAct(it));
            const b = allowed ? button('city-entry','',() => { dismiss(true); onItem?.(it); }) : node('div','city-entry');
            b.dataset.entry = it.id;
            if (it.seen) b.classList.add('seen');
            b.append(node('span','',it.label),node('small','',[it.floorName,it.text, !allowed && '请在电脑上处理', it.seen && !it.notice && '已看过，等你决定'].filter(Boolean).join(' · ')));
            group.append(b);
            if (allowed && onDecide && decidable(it, phone)) group.append(decisionRow(it, onDecide));
          }
          rows.push(group);
        }
        if (!groups.size) rows.push(node('p','','暂时没有要你处理的事'));
      } else if (cardType === 'guard') {
        const findings = district.items.filter(it => it.kind === 'patrol');
        rows.push(node('p','',district.patrolAt ? '最近巡查 · ' + date(district.patrolAt) : '还没有巡查记录'));
        if (district.patrolAt && !findings.length) rows.push(node('p','','这次巡查一切正常'));
        for (const it of findings) rows.push(button('city-entry',it.projectName + ' · ' + it.label,() => openCard('board',it.project || 'district')));
      } else {
        const last = district.cleaning;
        rows.push(node('p','',last ? '最近打扫 · ' + date(last.at) : '还没有清洁记录'));
        if (district.cleaningStatus) rows.push(node('p','',district.cleaningStatus));
        if (last) {
          rows.push(node('p','',last.summary));
          for (const name of last.names) rows.push(node('small','city-note-name',name));
          if (last.archive) rows.push(node('small','city-note-name','原文归档 · ' + last.archive));
        }
      }
      card.replaceChildren(...rows);
      if (focus) target.focus();
      else if (previous) [...card.querySelectorAll('[data-entry]')].find(b => b.dataset.entry === previous)?.focus({preventScroll:true});
    }
    function relabel() {
      const label = projects.length ? cityName + ' · ' + projects.length + ' 栋楼' : cityName;
      caption.textContent = label + ' ›'; preview.setAttribute('aria-label', '展开' + label);
    }
    let projects = [], page = 0, signature = '', last = new Map(), lights = new Map();
    function visit(p, id) {
      if (p.brief.folderMissing) return;
      const f = id ? p.brief.floors.find(f => f.id === id) : null;
      dismiss(true); onVisit(p, f);
    }
    function zoomIn() {
      if (dialog.open) return;
      const from = miniature.getBoundingClientRect();
      show();
      if (!dialog.animate || matchMedia('(prefers-reduced-motion: reduce)').matches || !from.width) return;
      for (const a of dialog.getAnimations()) a.cancel();
      dialog.style.opacity = '0';
      requestAnimationFrame(() => requestAnimationFrame(() => { dialog.style.opacity = ''; play(); }));
      function play() {
      const to = dialog.getBoundingClientRect(), at = stage.getBoundingClientRect();
      const M = window.Motion;
      if (!M) return;
      const ease = M.ease('out'), span = M.ms('slow', 1.1);
      dialog.animate([
        { clipPath: 'inset(' + (from.top - to.top) + 'px ' + (to.right - from.right) + 'px ' + (to.bottom - from.bottom) + 'px ' + (from.left - to.left) + 'px round 16px)', background: 'transparent', borderColor: 'transparent', boxShadow: 'none' },
        { clipPath: 'inset(0px 0px 0px 0px round 22px)' },
      ], { duration: span, easing: ease });
      const k = from.width / at.width;
      stage.animate([
        { transform: 'translate(' + (from.left + from.width / 2 - (at.left + at.width / 2)) + 'px,' + (from.top + from.height / 2 - (at.top + at.height / 2)) + 'px) scale(' + k + ')' },
        { transform: 'none' },
      ], { duration: span, easing: ease });
      [bar, hint, card, directory, pages].filter(e => !e.hidden).forEach((e, i) =>
        e.animate([{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: M.ms('base'), delay: M.ms('fast') + i * M.ms('stagger'), easing: ease, fill: 'backwards' }));
      try { dialog.animate([{ opacity: 0 }, { opacity: 1 }], { duration: M.ms('slow'), easing: ease, pseudoElement: '::backdrop' }); } catch {}
      }
    }
    function turn(step) { page += step; draw(); }
    function show() {
      if (dialog.open) return;
      dialog.showModal(); miniStaff.activity(false); staff.activity(true); onOpen?.(); draw(); close.focus({ preventScroll: true });
    }
    function dismiss(navigating = false, fromHistory = false) {
      if (!dialog.open) return;
      dialog.close(); staff.activity(false); miniStaff.activity(true); cardType = null; card.hidden = true; lookedDone();
      if (!fromHistory) onDismiss?.(navigating);
    }
    dialog.addEventListener('cancel', e => { e.preventDefault(); dismiss(); });
    dialog.addEventListener('click', e => { if (e.target === dialog) {
      const r = dialog.getBoundingClientRect();
      if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dismiss();
    } });
    function draw() {
      const pagesCount = Math.max(1, Math.ceil(projects.length / blockSize));
      page = Math.min(pagesCount - 1, Math.max(0, page));
      const visible = projects.slice(page * blockSize, (page + 1) * blockSize);
      full.update(visible, lights);
      pages.hidden = pagesCount < 2; prev.disabled = page === 0; next.disabled = page >= pagesCount - 1;
      pageNumber.textContent = (page + 1) + ' / ' + pagesCount;
      hint.hidden = !visible.length;
      // Keep the user's place, open floor lists, and keyboard focus across a background update.
      const expanded = new Set([...directory.querySelectorAll('details[open]')].map(d => d.dataset.project));
      const focused = directory.contains(document.activeElement) ? document.activeElement.dataset.key : null;
      const rows = [];
      for (const p of visible) {
        const row = node('section', 'city-address'), b = p.brief;
        const status = b.folderMissing ? '文件夹暂未连接' : b.unavailable ? '进度暂不可用' : b.waiting ? b.waiting + ' 件等你' : b.working ? '正在做' : b.complete ? '已交付' : '';
        const open = button('city-name', '', () => visit(p, null)); open.dataset.key = p.id; open.disabled = Boolean(b.folderMissing);
        open.append(node('strong', '', p.name), node('span', b.waiting ? 'city-wait' : '', status));
        const floors = node('details', 'city-levels'); floors.dataset.project = p.id;
        const summary = node('summary', '', b.floors.length + ' 层'); summary.dataset.key = p.id + '-levels';
        floors.append(summary); floors.open = expanded.has(p.id);
        for (const f of b.floors) {
          const level = button('city-level', '', () => visit(p, f.id)); level.dataset.key = p.id + '/' + f.id; level.disabled = Boolean(b.folderMissing);
          const need = f.rooms.find(r => r.need);
          const words = need?.need.words || (f.state === 'done' ? '已完成' : f.state === 'shell' ? '待开工' : f.rooms.some(r => r.running) ? '正在做' : f.rooms.some(r => r.retrying) ? '自己在重试' : f.rooms.some(r => r.fetching) ? '在等资料' : f.goal);
          level.append(node('span', '', f.level + ' 楼 · ' + f.name), node('small', need ? 'city-wait' : '', words));
          floors.append(level);
        }
        row.append(open, floors); rows.push(row);
      }
      if (!rows.length) rows.push(node('p', 'city-empty', '建好第一个项目，这里就会多一栋楼。'));
      directory.replaceChildren(...rows);
      if (focused) [...directory.querySelectorAll('[data-key]')].find(e => e.dataset.key === focused)?.focus({ preventScroll: true });
    }
    return { show, dismiss, board: group => openCard('board',group), get open() { return dialog.open; }, update(list, snapshot = { items: [] }) {
      district = snapshot;
      if (snapshot && 'name' in snapshot) { named(snapshot.name); pen.hidden = !onRename; }
      const ids = new Set(district.items.map(it => it.id)), fresh = prevIds && [...ids].some(id => !prevIds.has(id));
      prevIds = ids; miniStaff.update(district.items,fresh); staff.update(district.items,fresh);
      if (dialog.open) renderCard();
      const sorted = list.map(p => ({ id: p.id || p.folder, cityId: p.cityId || p.id, name: p.name, brief: p.brief || {
        floors: [{ id: 'f-default', name: '开发层', level: 1, state: p.total ? 'active' : 'shell', rooms: [] }],
        waiting: p.waiting || 0, working: p.working || 0, complete: false,
      } })).sort((a, b) => a.name.localeCompare(b.name, 'zh-CN') || a.id.localeCompare(b.id));
      const sig = JSON.stringify(sorted); if (sig === signature) return;
      signature = sig; projects = sorted; lights = new Map();
      for (const p of projects) if (last.get(p.id) === false && p.brief.complete) lights.set(p.id, performance.now() + 600);
      last = new Map(projects.map(p => [p.id, p.brief.complete]));
      miniature.hidden = false;
      relabel();
      mini.update(projects.slice(0, blockSize), lights);
      if (dialog.open) draw();
    } };
  }
  return { mount, decidable, decisionRow };
})();

'use strict';
// 作品页（2026-12-22，左栏「Memory」上面的「作品」；用户选了多宝格）：各项目交付的东西摆在一座架子上，点开就在原地用。
//   架子     每七件一座，格子大小不一：最新的占最大一格，竖的（文稿、海报）进竖格；换「网页 / 文稿 / 图 / 设计」时东西自己挪位置
//   打开     那件东西从格子里飞出来变成舞台，返回时飞回自己那一格；网页、文稿都在里面直接用（iframe，地址由 src/works.js 给）
//   说一句   底下一句话交给那个项目的总管
//   分享     公开链接（先查隐私、点头才公开）、更新、收回，或存成一个文件
(function () {
  const Face = typeof window === 'undefined' ? require('./work-face') : window.WorkFace;
  // [columns, rows, tall]
  const SHELVES = {
    3: [['1 / 8', '1 / 4'], ['8 / 13', '1 / 3', true], ['8 / 13', '3 / 4']],
    4: [['1 / 8', '1 / 3'], ['8 / 13', '1 / 3', true], ['1 / 6', '3 / 4'], ['6 / 13', '3 / 4']],
    5: [['1 / 7', '1 / 3'], ['7 / 10', '1 / 3', true], ['10 / 13', '1 / 3', true], ['1 / 6', '3 / 4'], ['6 / 13', '3 / 4']],
    6: [['1 / 7', '1 / 3'], ['7 / 10', '1 / 3', true], ['10 / 13', '1 / 2'], ['10 / 13', '2 / 3'], ['1 / 6', '3 / 4', true], ['6 / 13', '3 / 4']],
    7: [['1 / 7', '1 / 3'], ['7 / 10', '1 / 3', true], ['10 / 13', '1 / 2'], ['10 / 13', '2 / 3'], ['1 / 4', '3 / 4', true], ['4 / 9', '3 / 4'], ['9 / 13', '3 / 4', true]],
  };
  const mirror = cols => { const [a, b] = cols.split(' / ').map(Number); return (14 - b) + ' / ' + (14 - a); };
  // Works onto shelves: [{ cols, rows, item | null }] per shelf. The newest takes the big niche; the others the first niche of their shape.
  function arrange(items) {
    const shelves = [];
    for (let i = 0; i < items.length; i += 7) {
      const left = items.slice(i, i + 7), niches = SHELVES[Math.max(3, left.length)], flip = shelves.length % 2 === 1;
      const placed = niches.map(([cols, rows]) => ({ cols: flip ? mirror(cols) : cols, rows, item: null }));
      placed[0].item = left.shift();
      const fill = fits => niches.forEach(([, , tall], n) => {
        if (placed[n].item) return;
        const k = left.findIndex(w => fits(w, Boolean(tall)));
        if (k >= 0) placed[n].item = left.splice(k, 1)[0];
      });
      fill((w, tall) => Face.tall(w) === tall);
      fill(() => true);
      shelves.push(placed);
    }
    return shelves;
  }

  let api = null, root = null, opener = null, hooks = {}, items = [], kind = '', opened = null, closing = 0, seq = 0;
  const shots = new Map();   // id:at → picture
  const $ = sel => root.querySelector(sel);
  const make = (tag, cls, ...kids) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.append(...kids.filter(k => k !== null && k !== undefined && k !== ''));
    return n;
  };
  const button = (cls, words, go) => { const b = make('button', cls, words); b.type = 'button'; b.addEventListener('click', go); return b; };
  const go = (n, frames, o) => window.Motion.animate(n, frames, o);
  const shown = () => items.filter(w => !kind || w.kind === kind);

  // ---- the shelves ----------------------------------------------------------------------------------------------------------------
  const nicheOf = id => $('.wk-niche[data-id="' + id + '"]');
  function tabs() {
    const have = Face.KINDS.filter(([k]) => !k || items.some(w => w.kind === k));
    $('.wk-tabs').replaceChildren(...(have.length < 3 ? [] : have.map(([k, words]) => {
      const b = button(k === kind ? 'on' : '', words, () => { if (k !== kind) { kind = k; tabs(); shelve(true); } });
      b.setAttribute('aria-pressed', String(k === kind));
      return b;
    })));
  }
  function niche({ cols, rows, item }) {
    const n = item ? button('wk-niche', '', () => openWork(item.id)) : make('div', 'wk-niche empty');
    n.style.gridColumn = cols; n.style.gridRow = rows;
    if (!item) return n;
    n.dataset.id = item.id;
    n.setAttribute('aria-label', '打开「' + item.title + '」');
    const face = Face.draw(item);
    n.append(make('div', 'wk-stand', face), make('div', 'wk-cap', item.fresh ? make('i', 'wk-new') : null, make('span', '', item.title), make('small', '', Face.when(item.at))));
    wantShot(item, face);
    return n;
  }
  const key = w => w.id + ':' + w.at;
  async function wantShot(item, face) {
    if (item.look && item.look !== 'scroll') return;
    if (!shots.has(key(item))) shots.set(key(item), api.workShot(item.id).catch(() => null));
    const src = await shots.get(key(item));
    if (!src) shots.delete(key(item));   // not there yet (never built, or taken away): asked again next time
    Face.picture(face, src);
  }
  // moving: a tab was changed, so what stays slides to its new niche and the rest comes up
  function shelve(moving = false) {
    const faces = () => [...root.querySelectorAll('.wk-niche[data-id]')].map(n => [n, n.querySelector('.wf') || n.firstElementChild]);
    const from = new Map(moving ? faces().map(([n, face]) => [n.dataset.id, face.getBoundingClientRect()]) : []);
    const list = shown();
    $('.wk-shelves').replaceChildren(...arrange(list).map(s => make('div', 'wk-shelf', ...s.map(niche))));
    $('.wk-none').hidden = items.length > 0;
    if (!moving || window.Motion.calm()) return;
    const at = faces().map(([n, face]) => [n, face, from.get(n.dataset.id), face.getBoundingClientRect()]);
    let late = 0;
    for (const [n, face, a, b] of at) {
      if (a?.width && b.width) {   // it leaves its old niche and grows or shrinks to the new one: over the shelves on the way, not cut off by them
        n.classList.add('is-moving');
        const run = go(face, [{ transform: 'translate(' + (a.left + a.width / 2 - b.left - b.width / 2) + 'px, ' + (a.top + a.height / 2 - b.top - b.height / 2) + 'px) scale(' + Math.min(a.width / b.width, a.height / b.height) + ')' }, { transform: 'none' }], { duration: 'float', easing: 'out' });
        run.finished.then(() => n.classList.remove('is-moving'), () => {});
      } else go(n.firstElementChild, [{ opacity: 0, translate: '0 8px' }, { opacity: 1, translate: '0 0' }], { duration: 'slow', easing: 'out', delay: window.Motion.ms('fast') + window.Motion.ms('stagger') * Math.min(late++, 6), fill: 'backwards' });
    }
  }

  // ---- one work, opened -----------------------------------------------------------------------------------------------------------
  // A copy of the thing flies between its niche and the stage; the real page comes up under it.
  function fly(id, back) {
    const n = nicheOf(id), stage = $('.wk-screen');
    const face = n?.querySelector('.wf');
    if (!face || window.Motion.calm()) return Promise.resolve();
    const a = face.getBoundingClientRect(), b = stage.getBoundingClientRect(), o = root.getBoundingClientRect();
    const size = Math.min(b.width / a.width, b.height / a.height);
    const copy = face.cloneNode(true);
    copy.classList.add('wk-fly');
    Object.assign(copy.style, { left: a.left - o.left + 'px', top: a.top - o.top + 'px', width: a.width + 'px', height: a.height + 'px' });
    root.append(copy);
    face.style.visibility = 'hidden';
    const far = 'translate(' + (b.left + b.width / 2 - a.left - a.width / 2) + 'px, ' + (b.top + b.height / 2 - a.top - a.height / 2) + 'px) scale(' + size + ')';
    const frames = [{ transform: 'none', opacity: 1 }, { transform: far, opacity: 1, offset: .8 }, { transform: far, opacity: 0 }];
    const run = go(copy, back ? [{ transform: far, opacity: 0 }, { transform: far, opacity: 1, offset: .12 }, { transform: 'none', opacity: 1 }] : frames, { duration: 'float', easing: 'out', fill: 'both' });
    const done = () => { copy.remove(); face.style.visibility = ''; };
    return run ? run.finished.then(done, done) : (done(), Promise.resolve());
  }
  function openWork(id) {
    const w = items.find(x => x.id === id);
    if (!w || opened) return;
    opened = { id, item: w, frame: null, phone: false, seq: ++seq };
    if (w.fresh) { w.fresh = false; nicheOf(id)?.querySelector('.wk-new')?.remove(); }
    const op = $('.wk-op');
    op.hidden = false;
    paintOpened();
    void op.offsetWidth;
    op.classList.add('on');
    $('.wk-shelf-page').inert = true;
    fly(id, false);
    load(opened);
    $('.wk-back').focus({ preventScroll: true });
  }
  async function load(at) {
    try { arrived(at.id, await api.workOpen(at.id)); }
    catch (error) { if (opened === at) stageSays(hooks.plain(error), true); }
  }
  // the state of a work from the main process: building, starting, ready with its address, failed
  function arrived(id, st) {
    if (!opened || opened.id !== id || !st.state) return;
    if (st.state === 'ready' && opened.url !== st.url) {
      opened.url = st.url;
      const frame = document.createElement('iframe');
      frame.title = opened.item.title;
      frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-modals allow-downloads');
      frame.addEventListener('load', () => frame.classList.add('in'), { once: true });
      frame.src = st.url;
      $('.wk-screen').replaceChildren(frame);
    } else if (st.state === 'building') stageSays('第一次打开，正在做成网页，要一两分钟');
    else if (st.state === 'starting') stageSays('正在启动');
    else if (st.state === 'failed') stageSays('没能打开。跟它说一句「打不开，修一下」，会有 AI 去看', true);
  }
  function stageSays(words, bad = false) {
    $('.wk-screen').replaceChildren(make('div', 'wk-wait' + (bad ? ' bad' : ''), bad ? null : make('i'), make('p', '', words)));
  }
  function paintOpened() {
    const w = opened.item;
    $('.wk-screen').replaceChildren(make('div', 'wk-wait', make('i')));
    $('.wk-screen').classList.remove('is-phone');
    $('.wk-op h3').textContent = w.title;
    $('.wk-op-from').textContent = (w.project === w.title ? '' : w.project + ' · ') + Face.when(w.at) + '交付';
    const seg = w.kind === 'web' ? make('div', 'wk-seg', ...[['电脑', false], ['手机', true]].map(([words, phone]) => {
      const b = button(opened.phone === phone ? 'on' : '', words, () => {
        opened.phone = phone;
        turnScreen(phone);
        for (const x of b.parentNode.children) { x.classList.toggle('on', x === b); x.setAttribute('aria-pressed', String(x === b)); }
      });
      b.setAttribute('aria-pressed', String(opened.phone === phone));
      return b;
    })) : null;
    const act = fn => () => fn(w.id).catch(error => hooks.toast(hooks.plain(error)));
    const share = button('wk-pill main', '分享', () => (sharing() ? foldShare() : unfoldShare()));
    share.setAttribute('aria-expanded', 'false');
    $('.wk-tools').replaceChildren(...[seg, w.pdf ? button('wk-pill', '打开 PDF', act(api.workPdf)) : null, w.kind === 'web' ? button('wk-pill', '打开文件夹', act(api.workFolder)) : null, share].filter(Boolean));
    const dots = (w.versions || []).map((v, i, all) => { const d = make('i', i === all.length - 1 ? 'on' : ''); d.title = Face.when(v.at) + '：' + v.text; return d; });
    $('.wk-versions').replaceChildren(...(w.count > 1 ? [...dots, make('span', '', '第 ' + w.count + ' 版')] : []));
    $('.wk-said').replaceChildren();
    $('.wk-say textarea').value = '';
    sayReady();
  }
  // 电脑 / 手机: the frame takes its new size at once and out of sight, so the page in it is laid out once; the empty screen glides there, then it shows
  function turnScreen(phone) {
    const screen = $('.wk-screen'), frame = screen.querySelector('iframe'), was = screen.getBoundingClientRect();
    screen.classList.toggle('is-phone', phone);
    const now = screen.getBoundingClientRect();
    if (window.Motion.calm() || Math.abs(now.width - was.width) < 1) return;
    const px = r => ({ width: r.width + 'px', height: r.height + 'px', maxWidth: 'none', maxHeight: 'none' });
    if (frame) Object.assign(frame.style, { inset: 'auto', left: '50%', top: '50%', translate: '-50% -50%', width: now.width - 2 + 'px', height: now.height - 2 + 'px' });
    const run = go(screen, [px(was), px(now)], { duration: 'slow', easing: 'ease' });
    if (!frame) return;
    go(frame, [{ opacity: 0 }, { opacity: 0, offset: .4 }, { opacity: 1 }], { duration: 'float', easing: 'linear' });
    run.finished.then(() => frame.removeAttribute('style'), () => {});
  }
  function shut() {
    if (!opened) return false;
    const { id } = opened, op = $('.wk-op');
    foldShare();
    opened = null;
    op.classList.remove('on');
    $('.wk-shelf-page').inert = false;
    fly(id, true);
    api.workClose(id).catch(() => {});
    const gone = ++seq;
    setTimeout(() => { if (seq === gone) { op.hidden = true; $('.wk-screen').replaceChildren(); } }, window.Motion.calm() ? 0 : window.Motion.ms('exit'));
    nicheOf(id)?.focus({ preventScroll: true });
    if (stale) load0(true).catch(() => {});
    return true;
  }

  // ---- 说一句 ------------------------------------------------------------------------------------------------------------------------
  function sayReady() { const t = $('.wk-say textarea'); $('.wk-say button').disabled = !t.value.trim() || t.disabled; }
  async function say(event) {
    event?.preventDefault();
    const t = $('.wk-say textarea'), words = t.value.trim(), at = opened;
    if (!words || !at || t.disabled) return;
    t.disabled = true; sayReady();
    $('.wk-say').classList.add('busy');
    try {
      const r = await api.workSay(at.id, words);
      if (opened !== at) return;
      t.value = '';
      const line = make('p', '', make('span', '', r.created ? '交给「' + r.project + '」了' + (r.floorName ? '，在 ' + r.floorName : '') : r.reply || '「' + r.project + '」的总管收到了'),
        button('wk-link', '去看看 ›', () => hooks.goTo(r.folder, r.created?.id)));
      $('.wk-said').replaceChildren(line);
      go(line, [{ opacity: 0, translate: '0 10px' }, { opacity: 1, translate: '0 0' }], { duration: 'slow', easing: 'spring' });
    } catch (error) { hooks.toast(hooks.plain(error)); }
    finally { t.disabled = false; $('.wk-say').classList.remove('busy'); sayReady(); }
  }

  // ---- 分享 -------------------------------------------------------------------------------------------------------------------------
  const STEPS = [['check', '查隐私'], ['upload', '放上去'], ['live', '等它上线']];
  const sharing = () => root.querySelector('.wk-share');
  function foldShare() {
    const box = sharing();
    $('.wk-tools .main')?.setAttribute('aria-expanded', 'false');
    if (!box) return false;
    box.classList.remove('wk-share');
    box.inert = true;
    const run = go(box, [{ opacity: 1, scale: 1 }, { opacity: 0, scale: .9 }], { duration: 'exit', easing: 'in', fill: 'forwards' });
    if (run) run.finished.then(() => box.remove(), () => box.remove()); else box.remove();
    return true;
  }
  function unfoldShare() {
    $('.wk-tools .main').setAttribute('aria-expanded', 'true');
    const box = make('div', 'wk-pop wk-share');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', '分享');
    $('.wk-op').append(box);
    paintShare(opened.sharing || null);
    go(box, [{ opacity: 0, scale: .86 }, { opacity: 1, scale: 1 }], { duration: 'base', easing: 'spring' });
  }
  function paintShare(step = null) {
    const box = sharing(), w = opened?.item;
    if (!box) return;
    if (box.childElementCount && !window.Motion.calm()) { window.Motion.size(box, () => fillShare(box, w, step)); return; }
    fillShare(box, w, step);
  }
  function fillShare(box, w, step) {
    const link = w.shared, run = w.runs === 'server';
    const parts = [make('h4', '', link ? '公开链接' : '分享')];
    if (step) {
      const at = STEPS.findIndex(([s]) => s === step);
      parts.push(make('ol', 'wk-steps', ...STEPS.map(([, words], i) => make('li', i < at ? 'done' : i === at ? 'now' : '', make('i'), words))));
      if (step === 'check') parts.push(make('p', '', '查好了，请在下面的卡片上点一下。'));
    } else if (run) parts.push(make('p', '', '这件要在电脑上运行，做不成链接。想给别人用，跟它说一句「做成网页版」。'));
    else {
      if (link) {
        const url = make('span', '', link.url.replace(/^https?:\/\//, ''));
        const copy = button('wk-link', '复制', () => api.workCopy(w.id).then(() => { copy.textContent = '已复制'; go(copy, [{ scale: .8 }, { scale: 1 }], { duration: 'base', easing: 'spring' }); }, fail));
        parts.push(make('div', 'wk-url', url, copy));
      }
      parts.push(make('p', '', link ? (link.old ? '作品改过了，链接还是上一版。' : '拿到链接的人都能打开，电脑关着也行。') : '放到你的 GitHub 上，拿到链接的人都能打开，电脑关着也行。公开前先查隐私。'));
      parts.push(make('div', 'wk-acts',
        !link ? button('wk-pill main', '公开一条链接', share) : link.old ? button('wk-pill main', '更新到最新', share) : null,
        button('wk-pill', '存成一个文件', save),
        link ? button('wk-link quiet', '收回链接', takeBack) : null));
    }
    box.replaceChildren(...parts);
  }
  const fail = error => { paintShare(); hooks.toast(hooks.plain(error)); };
  // one of the box's own buttons is working: it says so until the box is drawn again
  function busy(event) { for (const b of sharing().querySelectorAll('button')) b.disabled = true; event.currentTarget.classList.add('busy'); }
  async function share(event) {
    busy(event);
    const at = opened;
    try {
      const r = await api.workShare(at.id);
      at.sharing = null;
      if (r.need === 'github') {
        if (opened !== at) return;
        sharing()?.replaceChildren(make('h4', '', '先登录 GitHub'), make('p', '', '链接放在你自己的 GitHub 上，免费。登录一次就行。'), make('div', 'wk-acts', button('wk-pill main', '登录 GitHub', hooks.github)));
        return;
      }
      if (r.url) {
        at.item.shared = { url: r.url, old: false };
        hooks.toast(r.live ? '链接已经公开，也复制好了' : '链接复制好了，一两分钟后能打开');
      }
      if (opened === at) paintShare();
    } catch (error) { at.sharing = null; if (opened === at) fail(error); else hooks.toast(hooks.plain(error)); }
  }
  async function save(event) {
    busy(event);
    try { const r = await api.workSave(opened.id); hooks.toast('存好了：' + r.name); paintShare(); } catch (error) { fail(error); }
  }
  async function takeBack(event) {
    busy(event);
    const w = opened.item;
    try { await api.workTakeBack(w.id); w.shared = null; hooks.toast('链接收回了，几分钟后打不开；旧文件还留在那个仓库的历史里'); paintShare(); } catch (error) { fail(error); }
  }

  // ---- coming and going -----------------------------------------------------------------------------------------------------------
  const isOpen = () => Boolean(root) && !root.hidden && !closing;
  let stale = false;
  async function load0(again = false) {
    stale = false;
    items = await api.works();
    if (!items.some(w => w.kind === kind)) kind = '';
    tabs(); shelve(again);
  }
  async function open() {
    if (isOpen()) return;
    clearTimeout(closing);
    closing = 0;
    root.classList.remove('closing');
    root.hidden = false;
    void root.offsetWidth;
    root.classList.add('open');
    hooks.onToggle();
    try { await load0(); } catch (error) { hooks.toast(hooks.plain(error)); return; }
    [...root.querySelectorAll('.wk-stand')].slice(0, 7).forEach((n, i) => go(n, [{ opacity: 0, translate: '0 22px' }, { opacity: 1, translate: '0 0' }],
      { duration: 'slow', easing: 'spring', delay: window.Motion.ms('stagger') * (i + 2), fill: 'backwards' }));
  }
  function close() {
    if (!isOpen()) return;
    shut();
    root.classList.remove('open');
    root.classList.add('closing');
    closing = setTimeout(() => { closing = 0; root.hidden = true; root.classList.remove('closing'); }, window.Motion.calm() ? 0 : window.Motion.ms('exit'));
    hooks.onToggle();
  }
  // Esc: one thing at a time
  const back = () => isOpen() && (foldShare() || shut());
  // something was delivered while the page is open
  let soon = 0;
  function refresh() {
    clearTimeout(soon);
    soon = setTimeout(async () => {
      if (!isOpen()) return;
      if (opened) { stale = true; return; }
      const now = await api.works().catch(() => null);
      if (now && !opened && JSON.stringify(now) !== JSON.stringify(items)) load0(true).catch(() => {});
    }, 800);
  }

  function mount(options) {
    ({ api, root, opener, ...hooks } = options);
    const words = document.createElement('textarea');
    Object.assign(words, { rows: 1, maxLength: 2000, placeholder: '想改哪里，直接说一句' });
    words.setAttribute('aria-label', '想改哪里');
    words.addEventListener('input', sayReady);
    hooks.enterSends(words, () => say());
    const send = make('button', '', '↑');
    send.setAttribute('aria-label', '发送');
    const form = make('form', 'wk-say', words, send);
    form.addEventListener('submit', say);
    const op = make('div', 'wk-op',
      make('header', 'wk-op-head', button('wk-pill wk-back', '‹ 作品', shut), make('h3'), make('small', 'wk-op-from'), make('div', 'wk-tools')),
      make('div', 'wk-stage', make('div', 'wk-screen')),
      make('footer', 'wk-op-foot', make('div', 'wk-versions'), make('div', 'wk-talk', Object.assign(make('div', 'wk-said'), { role: 'status' }), form), make('div')));
    op.hidden = true;
    op.addEventListener('pointerdown', event => { if (sharing() && !event.target.closest('.wk-share, .wk-tools .main')) foldShare(); });
    const none = make('div', 'wk-none', make('div', 'wk-shelf', ...SHELVES[5].map(([cols, rows]) => niche({ cols, rows, item: null }))), make('p', '', '做完、放进项目的东西会摆到这里'));
    none.hidden = true;
    root.replaceChildren(make('div', 'wk-shelf-page', make('header', 'wk-head', make('h2', '', '作品'), make('div', 'wk-tabs')), make('div', 'wk-shelves'), none), op);
    opener.addEventListener('click', () => (isOpen() ? close() : open()));
    api.onWorkState(st => {
      if (st.share) { const w = opened?.id === st.id ? opened : null; if (w) { w.sharing = st.share; paintShare(st.share); } return; }
      arrived(st.id, st);
    });
  }

  const out = { mount, open, close, isOpen, back, refresh, arrange };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.WorksPage = out;
})();

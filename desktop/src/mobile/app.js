'use strict';
// The phone's page (docs/mobile.md): a remote control for Super Agent on the user's computer. No framework, no build step.
// It keeps its token and the last thing it saw in this browser (localStorage), so when the computer is away the page still shows
// the last progress, and a request written meanwhile waits here and is sent when the computer is back.
(() => {
  const $ = id => document.getElementById(id);
  const store = {
    get(key, fallback) { try { const v = localStorage.getItem('sa.' + key); return v === null ? fallback : JSON.parse(v); } catch { return fallback; } },
    set(key, value) { try { localStorage.setItem('sa.' + key, JSON.stringify(value)); } catch { /* private mode: fine */ } },
    drop(key) { try { localStorage.removeItem('sa.' + key); } catch { /* ignore */ } },
  };
  const esc = text => String(text).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const TONE = { planning: 'todo', outline: 'wait', approved: 'todo', working: 'todo', finished: 'done', applied: 'done' };

  let token = store.get('token', null);
  let online = null;
  let state = store.get('state', null);           // { project, working, allowStart }
  let projects = store.get('projects', []);         // [{ id, name, current, total, done, waiting, working }]
  let viewing = null;                             // the project whose requests are shown (its id), null on the project list
  let requests = [];
  let seenAt = store.get('seenAt', null);
  let open = null;                                // the request shown in the detail page
  const known = new Set(requests.map(r => r.id));

  // ---- talking to the computer -------------------------------------------------------------------------------------------

  class Away extends Error {}
  async function api(name, body = {}) {
    let res;
    try {
      res = await fetch('/api/' + name, {
        method: 'POST', cache: 'no-store',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}) },
        body: JSON.stringify(body),
      });
    } catch {
      setOnline(false);
      throw new Away('电脑不在线');
    }
    setOnline(true);
    const data = await res.json().catch(() => null);
    if (res.status === 401 && name !== 'pair') { forgetToken(); throw new Error(data && data.error || '需要重新连接'); }
    if (!res.ok) throw new Error(data && data.error || '没能完成，请再试一次');
    return data;
  }

  function setOnline(yes) {
    if (online === yes) return;
    online = yes;
    for (const el of [$('link'), $('link-p')]) {
      el.classList.toggle('on', yes);
      el.classList.toggle('off', !yes);
      el.querySelector('span').textContent = yes ? '已连上电脑' : awayWords();
    }
    if (yes) sendQueued();
  }

  function awayWords() {
    if (!seenAt) return '电脑不在线';
    const minutes = Math.round((Date.now() - seenAt) / 60000);
    return '电脑不在线 · 显示的是' + (minutes < 1 ? '刚才' : minutes < 60 ? ' ' + minutes + ' 分钟前' : ' ' + Math.round(minutes / 60) + ' 小时前') + '的进度';
  }

  function forgetToken() {
    token = null;
    store.drop('token');
    show('pair');
  }

  // ---- pairing -------------------------------------------------------------------------------------------------------------

  async function pair(code) {
    history.replaceState(null, '', location.pathname);   // the code is used once; keep it out of the address bar
    show('pair');
    $('pair').classList.add('busy');
    $('pair-words').textContent = '正在连接你的电脑…';
    try {
      const name = /iPhone/.test(navigator.userAgent) ? 'iPhone' : /iPad/.test(navigator.userAgent) ? 'iPad' : /Android/.test(navigator.userAgent) ? 'Android 手机' : '手机';
      const result = await api('pair', { code, name });
      token = result.token;
      store.set('token', token);
      toast('连上了');
      start();
    } catch (error) {
      $('pair-words').textContent = error.message;
    } finally {
      $('pair').classList.remove('busy');
    }
  }

  // ---- the home page: the requests, like the threads of a project ----------------------------------------------------------

  function show(view) {
    $('pair').hidden = view !== 'pair';
    $('projects').hidden = view !== 'projects';
    $('home').hidden = view !== 'home';
    $('composer').hidden = view !== 'home';
  }

  async function refresh() {
    const at = viewing;
    try {
      const [s, list] = await Promise.all([api('state'), at ? api('requests', { project: at }) : api('projects')]);
      state = s;
      seenAt = Date.now();
      store.set('state', state);
      store.set('seenAt', seenAt);
      if (!at) { projects = list; store.set('projects', projects); }
      else if (viewing === at) { requests = list; store.set('requests.' + at, requests); }
    } catch (error) {
      if (!(error instanceof Away)) toast(error.message);
      if (at && /找不到/.test(error.message)) return leaveProject();
    }
    if (viewing) drawHome(); else drawProjects();
    if (open) loadDetail();
  }

  // ---- the first page: every project folder chosen on the computer --------------------------------------------------------

  function drawProjects() {
    $('project-list').innerHTML = projects.map(p => {
      const words = [p.total ? p.total + ' 条需求' : '还没有需求'];
      if (p.waiting) words.push(p.waiting + ' 条等你确认');
      const live = p.working ? '<span class="live">' + p.working + ' 条在做</span>' : '';
      return '<button class="card" type="button" data-project="' + esc(p.id) + '"><span class="folder" aria-hidden="true">' + esc(Array.from(p.name)[0] || '·') + '</span>'
        + '<span class="body"><div class="text">' + esc(p.name) + (p.current ? '<span class="here">电脑上打开的</span>' : '') + '</div>'
        + '<div class="words">' + (live ? live + ' · ' : '') + esc(words.join(' · ')) + '</div></span></button>';
    }).join('');
    $('projects-empty').hidden = projects.length > 0;
  }

  $('project-list').addEventListener('click', event => {
    const b = event.target.closest('[data-project]');
    if (b) enterProject(b.dataset.project);
  });

  function enterProject(id) {
    viewing = id;
    requests = store.get('requests.' + id, []);
    for (const r of requests) known.add(r.id);
    show('home');
    drawHome();
    history.pushState({ project: id }, '');
    refresh();
  }

  function leaveProject(fromHistory) {
    if (!viewing) return;
    viewing = null;
    requests = [];
    show('projects');
    drawProjects();
    if (!fromHistory) history.back();
    refresh();
  }

  $('to-projects').addEventListener('click', () => leaveProject());

  const isLive = id => Boolean(state && Array.isArray(state.working) && state.working.includes(id));
  function iconOf(r) {
    if (isLive(r.id)) return 'turning';
    if (r.stage === 'finished' || r.stage === 'applied') return 'done';
    if (r.stage === 'outline') return 'ask';
    return '';
  }

  function drawHome() {
    const p = projects.find(x => x.id === viewing);
    $('project').textContent = p ? p.name : state && state.projectId === viewing && state.project ? state.project : '项目';
    const queued = store.get('queue', []).filter(q => q.project === viewing);
    $('list').innerHTML = queued.map(q => '<div class="card"><span class="ring"></span><span class="body"><div class="text">' + esc(q.text)
        + '</div><div class="words">等电脑上线后发送</div></span></div>').join('')
      + requests.map(r => '<button class="card' + (known.has(r.id) ? '' : ' new') + '" type="button" data-open="' + esc(r.id) + '">'
        + '<span class="ring ' + iconOf(r) + '"></span><span class="body"><div class="text">' + esc(r.text) + '</div>'
        + '<div class="words">' + esc(isLive(r.id) ? '正在做 · ' + r.words : r.words) + '</div>'
        + (r.total ? '<div class="bar"><b data-pct="' + Math.round(r.done / r.total * 100) + '"></b></div>' : '') + '</span></button>').join('');
    fill($('list'));
    for (const r of requests) known.add(r.id);
    $('empty').hidden = Boolean(requests.length || queued.length);
    $('queued').hidden = !queued.length;
    $('queued').textContent = queued.length ? queued.length + ' 条需求等电脑上线后自动发送' : '';
  }

  // progress widths are set from script: the page's rules allow no inline styles
  function fill(root) {
    for (const el of root.querySelectorAll('[data-pct]')) requestAnimationFrame(() => { el.style.width = el.dataset.pct + '%'; });
  }

  // ---- sending a request ---------------------------------------------------------------------------------------------------

  const ask = $('ask');
  ask.addEventListener('input', () => {
    $('send').disabled = !ask.value.trim();
    ask.style.height = 'auto';
    ask.style.height = Math.min(ask.scrollHeight, 140) + 'px';
  });
  $('composer').addEventListener('submit', async event => {
    event.preventDefault();
    const text = ask.value.trim();
    if (!text) return;
    const draft = { draft: 'd' + Date.now().toString(36) + Math.random().toString(36).slice(2, 8), text, project: viewing };
    ask.value = '';
    ask.dispatchEvent(new Event('input'));
    try {
      await api('submit', draft);
      toast('记下了，电脑会开始规划');
      refresh();
    } catch (error) {
      if (error instanceof Away) {
        store.set('queue', [...store.get('queue', []), draft]);
        toast('电脑不在线，等它上线后自动发送');
        drawHome();
      } else {
        ask.value = text;
        ask.dispatchEvent(new Event('input'));
        toast(error.message);
      }
    }
  });

  let sending = false;
  async function sendQueued() {
    if (sending) return;
    sending = true;
    try {
      for (let queue = store.get('queue', []); queue.length; queue = store.get('queue', [])) {
        await api('submit', queue[0]);   // the same draft id is safe to send again: the computer keeps it once
        store.set('queue', store.get('queue', []).slice(1));
      }
    } catch (error) {
      if (!(error instanceof Away)) { toast(error.message); store.set('queue', store.get('queue', []).slice(1)); }
    } finally {
      sending = false;
      drawHome();
    }
  }

  // ---- one request, laid out like a project thread in the Claude app --------------------------------------------------------
  // Top: back, a pill with the progress (tap it: the module list drops down), and "…". Below: the conversation, with decision
  // cards where the user is needed. At the bottom, a box to say something when there is something to say.

  let detail = { outline: null, work: null };
  let drawnFor = null;

  async function openRequest(id) {
    open = id;
    detail = store.get('detail.' + id, { outline: null, work: null });
    drawnFor = null;
    drawDetail();
    $('detail').classList.add('open');
    $('detail').setAttribute('aria-hidden', 'false');
    history.pushState({ open: id }, '');
    await loadDetail();
  }

  function closeRequest(fromHistory) {
    if (!open) return;
    togglePlan(false);
    open = null;
    if (moduleOpen !== null) { moduleOpen = null; $('module').classList.remove('open'); }
    if (overviewOpen) { overviewOpen = false; $('overview').classList.remove('open'); }
    $('detail').classList.remove('open');
    $('detail').setAttribute('aria-hidden', 'true');
    $('reply').hidden = true;
    if (!fromHistory) { skipPop = true; history.back(); }   // that back is ours: it must not leave the project too
  }

  async function loadDetail() {
    const id = open;
    if (!id) return;
    try {
      const [outline, work] = await Promise.all([api('outline', { request: id }), api('work', { request: id })]);
      if (open !== id) return;
      detail = { outline, work };
      store.set('detail.' + id, detail);
    } catch (error) {
      if (!(error instanceof Away)) toast(error.message);
    }
    drawDetail();
  }

  // the steps the pill counts: the work's modules once it started, otherwise the outline's
  function steps() {
    const { outline, work } = detail;
    if (work) return work.modules.map(m => ({ index: m.index, name: m.name, kind: m.working ? 'turning' : m.state === 'done' ? 'done' : m.state === 'failed' ? 'need'
      : m.state === 'accepting' ? 'ask' : '', words: m.working ? '正在做' : m.words, done: m.state === 'done', need: m.state === 'failed' }));
    if (outline) return outline.modules.map(m => ({ index: m.index, name: m.name, kind: '', words: m.criteria.length + ' 条验收标准', done: false, need: false }));
    return [];
  }

  function drawDetail() {
    const r = requests.find(x => x.id === open);
    if (!r) return;
    const { outline, work } = detail;
    const list = steps();
    const done = list.filter(s => s.done).length;
    const live = isLive(open) || Boolean(work && work.live);
    const icon = live || (outline && outline.running) || (!outline && !work) ? 'turning' : work && work.finished ? 'done' : '';
    const title = r.text.length > 14 ? r.text.slice(0, 13) + '…' : r.text;
    for (const [i, t, c] of [['pill-icon', 'pill-title', 'pill-count'], ['plan-icon', 'plan-title', 'plan-count']].map(x => x.map($))) {
      i.className = 'ring ' + icon;
      t.textContent = title;
      c.textContent = list.length ? (work ? done + '/' + list.length : list.length + ' 个模块') : '';
    }
    $('plan-list').innerHTML = list.length ? stepRows(list) : '<li><span class="ring turning"></span><span class="t"><div class="n">正在规划</div></span></li>';

    const stream = $('stream');
    const page = $('detail');
    // like a chat: it opens at the latest (the card waiting for the user sits just above the box), and follows something new
    // only while the user is at the bottom; otherwise nothing moves under their finger
    const first = drawnFor !== open;
    const atBottom = page.scrollHeight - page.scrollTop - page.clientHeight < 120;
    const before = stream.children.length;
    stream.classList.toggle('still', !first);   // only the first drawing glides in; refreshes stay still
    drawnFor = open;
    stream.innerHTML = conversation(r);
    fill(stream);
    composerFor();
    if (first || (atBottom && stream.children.length > before && $('confirm').hidden)) page.scrollTop = page.scrollHeight;
    drawModule();
    drawOverview();
  }

  // ---- the overview: every module of this request by where it stands (needs you, working, not started, done) ---------------

  let overviewOpen = false;
  const shut = new Set();   // groups the user folded

  function openOverview() {
    togglePlan(false);
    overviewOpen = true;
    drawOverview();
    $('overview').classList.add('open');
    $('overview').setAttribute('aria-hidden', 'false');
    $('overview').scrollTop = 0;
    history.pushState({ overview: true }, '');
  }

  function closeOverview(fromHistory) {
    if (!overviewOpen) return;
    overviewOpen = false;
    $('overview').classList.remove('open');
    $('overview').setAttribute('aria-hidden', 'true');
    if (!fromHistory) { skipPop = true; history.back(); }
  }

  function ago(seconds) {
    const m = Math.max(0, Math.round((Date.now() / 1000 - seconds) / 60));
    return m < 1 ? '刚刚' : m < 60 ? m + ' 分钟' : m < 1440 ? Math.round(m / 60) + ' 小时' : Math.round(m / 1440) + ' 天';
  }

  function drawOverview() {
    if (!overviewOpen) return;
    const { outline, work } = detail;
    const live = isLive(open) || Boolean(work && work.live);
    let html = live ? '<button class="ostop" type="button" data-act="stop">停下这条需求</button>' : '';
    const row = (m, kind, words, at, extra = '') => '<li><button class="orow' + extra + '" type="button" data-module="' + m.index + '">'
      + '<span class="ring ' + kind + '"></span><span class="t"><div class="n"><b>' + esc(m.name) + '</b>' + (at ? '<time>' + ago(at) + '</time>' : '') + '</div>'
      + '<div class="s">' + esc(words) + '</div></span></button></li>';
    const groups = [['need', '等你处理', []], ['work', '正在做', []], ['todo', '还没开始', []], ['done', '已完成', []]];
    const put = (key, html) => groups.find(g => g[0] === key)[2].push(html);
    if (work) {
      for (const m of work.modules) {
        const last = m.steps[m.steps.length - 1];
        const at = last && last.at;
        if (m.state === 'accepting') put('need', row(m, 'ask', '做好了，等你验收', at));
        else if (m.state === 'failed') put('need', row(m, 'need', m.reason || '遇到了问题', at, ' is-need'));
        else if (m.working) put('work', row(m, 'turning', last && !last.outcome ? (KIND[last.kind] || '正在做') + (aiName(last) ? ' · ' + aiName(last) : '') : '正在做', at));
        else if (m.state === 'done') put('done', row(m, 'done', last && last.summary ? last.summary : '已完成', at, ' is-done'));
        else put('todo', row(m, '', m.round ? m.words : m.what, at));
      }
    } else if (outline) {
      for (const m of outline.modules) put('todo', row(m, '', m.what, null));
    }
    for (const [key, title, rows] of groups) {
      if (!rows.length) continue;
      html += '<section class="ogroup' + (shut.has(key) ? ' shut' : '') + '"><button class="ghead" type="button" data-group="' + key + '">' + title + ' · ' + rows.length
        + '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg></button><ul class="orows">' + rows.join('') + '</ul></section>';
    }
    if (!groups.some(g => g[2].length)) html += '<p class="muted">大纲出来后，模块会列在这里。</p>';
    $('overview-body').innerHTML = html;
  }

  function conversation(r) {
    const { outline, work } = detail;
    const allow = state && state.allowStart;
    let html = '<div class="me">' + esc(r.text) + '</div>';
    if (!outline && !work) return html + '<div class="ai"><p class="muted">电脑上的 AI 正在规划，大纲出来后会显示在这里。</p></div>' + typing();

    if (outline) {
      html += '<div class="ai"><p>大纲出来了' + (outline.version > 1 ? '（第 ' + outline.version + ' 版）' : '') + '，一共 ' + outline.modules.length
        + ' 个模块。</p><p>' + esc(outline.goal) + '</p>' + (work ? '' : '<ul class="mods">' + outline.modules.map(outlineModule).join('') + '</ul>') + '</div>';
      if (outline.questions.length) html += '<div class="ai"><p>还有几件事想跟你确认：</p>' + outline.questions.map(q => '<p>· ' + esc(q) + '</p>').join('') + '</div>';
      if (outline.running) return html + '<div class="event">正在按你说的修改大纲</div>' + typing();
      if (!outline.approved && !work) {
        if (!allow) return html + '<div class="event">在电脑上确认这一版大纲后就会开工</div>';
        return html + card('按第 ' + outline.version + ' 版大纲开工？', '', [
          ['start-outline', '确认，按这一版开工', '开工前选批准范围，随时可以停下', true],
          ['say', '想改一改', '在下面说一句哪里要改', false],
        ]);
      }
      html += card('按第 ' + outline.version + ' 版大纲开工？', '', [['', '确认，按这一版开工', '', true]], true);
    }
    if (!work) return html + typing();

    html += '<div class="event">开始做了</div>';
    const done = work.modules.filter(m => m.state === 'done').length;
    html += '<div class="dcard checklist"><div class="q">进度 ' + done + '/' + work.modules.length + '</div><ol class="steps inline">' + stepRows(steps()) + '</ol></div>';
    for (const m of work.modules) {
      if (m.state === 'accepting') html += acceptCard(m);
      else if (m.state === 'failed') html += card('「' + m.name + '」遇到了问题', m.reason, [['retry:' + m.index, '再试一次', '也可以在下面补一句提示', true]], false, 'card-m' + m.index);
    }
    if (work.finished) {
      html += '<div class="ai"><p>' + work.modules.length + ' 个模块全部做完了。</p><p class="muted">'
        + (work.applied ? '已经放进项目文件夹。' : '放进项目文件夹这一步，请在电脑上确认。') + '</p></div>';
    } else if (work.live || isLive(open)) {
      const now = work.modules.find(m => m.working);
      html += '<div class="ai"><p class="muted">做了 ' + done + ' / ' + work.modules.length + ' 个模块' + (now ? '，正在做「' + esc(now.name) + '」' : '') + '。</p></div>' + typing();
    } else if (work.other) {
      html += '<div class="event">电脑正在做另一条需求，等它停下再继续</div>';
    } else if (!work.modules.some(m => m.state === 'accepting' || m.state === 'failed')) {
      html += allow ? card('暂停了，做了 ' + done + ' / ' + work.modules.length + ' 个模块。要接着做吗？', '', [['start-work', '继续做', '随时可以停下', true]])
        : '<div class="event">在电脑上点「继续做」就能接着做</div>';
    }
    return html;
  }

  const typing = () => '<div class="typing" aria-label="正在进行"><i></i><i></i><i></i></div>';
  const CHEV = '<svg class="chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  const TICK = '<svg class="tick" viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>';

  function card(question, reason, options, decided = false, id = null) {
    return '<div class="dcard' + (decided ? ' decided' : '') + '"' + (id ? ' id="' + id + '"' : '') + '><div class="q">' + esc(question) + '</div>'
      + (reason ? '<div class="reason">' + esc(reason) + '</div>' : '')
      + options.map(([act, label, consequence, main]) => '<button class="opt' + (main ? ' main' : '') + (decided ? ' chosen' : '') + '" type="button" data-act="' + esc(act) + '">'
        + '<span class="l"><div class="b">' + esc(label) + '</div>' + (consequence ? '<div class="c">' + esc(consequence) + '</div>' : '') + '</span>'
        + (decided ? TICK : '') + '</button>').join('') + '</div>';
  }

  function acceptCard(m) {
    const rows = m.criteria.map(c => '<div class="crow"><span class="ct">' + esc(c.text) + '</span>'
      + (c.result === true ? '<span class="yes">通过</span>' : c.result === false ? '<span class="no">不对</span>'
        : '<span class="judge"><button class="ok" type="button" data-pass="' + m.index + ':' + c.index + '">通过</button>'
          + '<button type="button" data-fail="' + m.index + ':' + c.index + '">不对</button></span>') + '</div>').join('');
    return '<div class="dcard" id="card-m' + m.index + '"><div class="q">「' + esc(m.name) + '」做好了，按这几条验收一下</div>' + rows + '</div>';
  }

  function outlineModule(m) {
    return '<li><button class="head" type="button" data-module="' + m.index + '"><span class="no">' + (m.index + 1) + '</span>'
      + '<span class="name">' + esc(m.name) + '</span>' + CHEV + '</button></li>';
  }

  // the module checklist (the pill's card and the progress card in the conversation): done ones struck through, tap one for its page
  function stepRows(list) {
    return list.map(s => '<li class="' + (s.done ? 'is-done' : '') + (s.need ? ' is-need' : '') + '"><button type="button" data-module="' + s.index + '">'
      + '<span class="ring ' + s.kind + '"></span><span class="t"><div class="n">' + esc(s.name) + '</div>'
      + (s.done ? '' : '<div class="s">' + esc(s.words) + '</div>') + '</span>' + CHEV + '</button></li>').join('');
  }

  // ---- one module's page: what it is, how it is checked, who does it, what happened. Read only: decisions stay on the request page.

  const NAMES = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini', kimi: 'Kimi', grok: 'Grok', deepseek: 'DeepSeek', glm: 'GLM' };
  const KIND = { write: '写代码', review: '检查', act: '操作', check: '核对' };
  const OUTCOME = { ok: '完成', changes: '要改', failed: '没成功', stopped: '停下了' };
  const aiName = w => w ? (NAMES[w.provider] || w.provider) + (w.model ? ' · ' + w.model : '') : '';
  let moduleOpen = null;
  let skipPop = false;

  function openModule(index) {
    togglePlan(false);
    moduleOpen = index;
    drawModule();
    $('module').classList.add('open');
    $('module').setAttribute('aria-hidden', 'false');
    $('module').scrollTop = 0;
    history.pushState({ module: index }, '');
  }

  function closeModule(fromHistory) {
    if (moduleOpen === null) return;
    moduleOpen = null;
    $('module').classList.remove('open');
    $('module').setAttribute('aria-hidden', 'true');
    if (!fromHistory) { skipPop = true; history.back(); }   // that back is ours: it must not close the request page too
  }

  function drawModule() {
    if (moduleOpen === null) return;
    const { outline, work } = detail;
    const w = work && work.modules.find(m => m.index === moduleOpen);
    const o = outline && outline.modules.find(m => m.index === moduleOpen);
    const m = w || o;
    if (!m) return;
    const total = (work || outline).modules.length;
    const kind = w ? (w.working ? 'turning' : w.state === 'done' ? 'done' : w.state === 'failed' ? 'need' : w.state === 'accepting' ? 'ask' : '') : '';
    $('module-icon').className = 'ring ' + kind;
    $('module-title').textContent = m.name;
    $('module-count').textContent = (moduleOpen + 1) + '/' + total;

    let html = '<h1 class="mtitle' + (w && w.state === 'done' ? ' struck' : '') + '">' + esc(m.name) + '</h1>'
      + '<div class="mstate">' + esc(w ? (w.working ? '正在做' : w.words) : '还没开始') + (w && w.round > 1 ? ' · 第 ' + w.round + ' 轮' : '') + '</div>';
    if (w && (w.state === 'accepting' || w.state === 'failed')) {
      html += '<button class="go" type="button" data-go="' + w.index + '">' + (w.state === 'accepting' ? '等你验收，回到主页面处理' : '需要你看一下，回到主页面处理') + CHEV + '</button>';
    }
    if (w && w.reason) html += '<div class="reason">' + esc(w.reason) + '</div>';
    html += '<section><h2>做什么</h2><p>' + esc(m.what) + '</p></section>';
    const crit = w ? w.criteria : o.criteria.map(text => ({ text, result: null }));
    html += '<section><h2>怎么算做好了</h2><ul class="clist">' + crit.map(c => '<li class="' + (c.result === true ? 'yes' : c.result === false ? 'no' : '') + '">'
      + '<span class="cm">' + (c.result === true ? '✓' : c.result === false ? '✗' : '') + '</span><span>' + esc(c.text) + '</span></li>').join('') + '</ul></section>';
    if (w && w.problems.length) html += '<section><h2>检查发现的问题</h2><ul class="plist">' + w.problems.map(p => '<li>' + esc(p) + '</li>').join('') + '</ul></section>';
    const people = m.who || {};
    if (people.write || people.review) {
      html += '<section><h2>由谁来做</h2><div class="who">' + (people.write ? '<div><span>写代码</span><b>' + esc(aiName(people.write)) + '</b></div>' : '')
        + (people.review ? '<div><span>检查</span><b>' + esc(aiName(people.review)) + '</b></div>' : '') + '</div></section>';
    }
    if (m.parts && m.parts.length) html += '<section><h2>组成部分</h2><ul class="plist">' + m.parts.map(p => '<li><b>' + esc(p.name) + '</b> ' + esc(p.what) + '</li>').join('') + '</ul></section>';
    if (w && w.steps.length) {
      html += '<section><h2>经过</h2><ol class="steps inline log">' + w.steps.slice().reverse().map(st => '<li class="' + (st.outcome ? 'is-past' : '') + '"><div class="row">'
        + '<span class="ring ' + (st.outcome ? (st.outcome === 'ok' ? 'done' : st.outcome === 'failed' ? 'need' : '') : 'turning') + '"></span>'
        + '<span class="t"><div class="n">' + esc((st.role ? st.role : KIND[st.kind] || st.kind) + ' · ' + aiName(st)) + '</div>'
        + '<div class="s">' + esc(st.outcome ? OUTCOME[st.outcome] || st.outcome : '正在进行') + (st.at ? ' · ' + when(st.at) : '') + '</div>'
        + (st.summary ? '<p>' + esc(st.summary) + '</p>' : '') + '</span></div></li>').join('') + '</ol></section>';
    }
    $('module-body').innerHTML = html;
  }

  function when(seconds) {
    const d = new Date(seconds * 1000);
    const pad = n => String(n).padStart(2, '0');
    return (d.toDateString() === new Date().toDateString() ? '' : (d.getMonth() + 1) + '月' + d.getDate() + '日 ') + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

  $('module-back').addEventListener('click', () => closeModule(false));

  // the box at the bottom: there when there is something to say ("想改哪里" before the start, a hint for a module that failed)
  let sayAction = null;
  function composerFor() {
    const { outline, work } = detail;
    const failed = work && work.modules.find(m => m.state === 'failed');
    sayAction = null;
    if (outline && !outline.approved && !outline.running && !work) sayAction = { kind: 'revise', hint: '想改哪里？说一句就行' };
    else if (failed) sayAction = { kind: 'retry', module: failed.index, hint: '给「' + failed.name + '」补一句提示，让它再试一次' };
    $('reply').hidden = !sayAction;
    if (sayAction) $('say').placeholder = sayAction.hint;
  }

  const say = $('say');
  say.addEventListener('input', () => {
    $('say-send').disabled = !say.value.trim();
    say.style.height = 'auto';
    say.style.height = Math.min(say.scrollHeight, 140) + 'px';
  });
  $('reply').addEventListener('submit', async event => {
    event.preventDefault();
    const note = say.value.trim();
    if (!note || !sayAction) return;
    const id = open;
    say.value = '';
    say.dispatchEvent(new Event('input'));
    if (sayAction.kind === 'revise') await act(() => api('revise', { request: id, note }), '收到，正在改大纲');
    else await act(() => api('retry', { request: id, module: sayAction.module, note }), '在重新做了');
  });

  // the progress card that drops down from the pill
  function togglePlan(yes = $('plan').hidden) {
    const plan = $('plan');
    $('pill').setAttribute('aria-expanded', String(yes));
    if (yes) {
      plan.hidden = false;
      // the card grows out of the pill (like the Claude app): it starts clipped to the pill's shape and opens to its full size
      plan.style.transition = 'none';
      plan.style.clipPath = pillShape();
      void plan.offsetHeight;
      plan.style.transition = '';
      plan.style.clipPath = '';
      plan.classList.add('show');
      addShade(() => togglePlan(false));
    } else if (!plan.hidden) {
      plan.classList.remove('show');
      plan.style.clipPath = pillShape();
      dropShade();
      setTimeout(() => { if (!plan.classList.contains('show')) { plan.hidden = true; plan.style.clipPath = ''; } }, 460);
    }
  }

  function pillShape() {
    const p = $('pill').getBoundingClientRect();
    const c = $('plan').getBoundingClientRect();
    const px = n => Math.round(n) + 'px';
    return 'inset(' + [p.top - c.top, c.right - p.right, c.bottom - p.bottom, p.left - c.left].map(px).join(' ') + ' round ' + px(p.height / 2) + ')';
  }

  let shade = null;
  function addShade(onTap) {
    dropShade();
    shade = document.createElement('div');
    shade.className = 'shade';
    shade.addEventListener('click', onTap);
    $('detail').appendChild(shade);
  }
  function dropShade() {
    if (shade) shade.remove();
    shade = null;
  }

  $('pill').addEventListener('click', () => togglePlan());
  $('plan-close').addEventListener('click', () => togglePlan(false));
  $('more').addEventListener('click', () => openOverview());
  $('overview-back').addEventListener('click', () => closeOverview(false));

  // ---- confirm sheet -------------------------------------------------------------------------------------------------------

  // choices: [{ value, label }] shows one button each (the first stands out) in place of the single yes; the answer carries the value
  let sheets = 0;   // which sheet is showing: a closing one must not hide the next (the scope sheet is followed by another at once)
  function confirmSheet({ title, words, yes, note, no = '先不了', choices = null }) {
    const mine = ++sheets;
    return new Promise(resolve => {
      $('confirm-title').textContent = title;
      $('confirm-words').textContent = words || '';
      $('confirm-yes').textContent = yes || '';
      $('confirm-yes').hidden = Boolean(choices);
      $('confirm-no').textContent = no;
      const box = $('confirm-choices');
      box.replaceChildren(...(choices || []).map((c, i) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.className = i === 0 ? 'primary' : 'secondary';
        b.textContent = c.label;
        b.onclick = () => done({ ok: true, value: c.value });
        return b;
      }));
      const area = $('confirm-note');
      area.hidden = !note;
      area.value = '';
      area.placeholder = note || '';
      $('veil').hidden = false;
      $('confirm').hidden = false;
      requestAnimationFrame(() => requestAnimationFrame(() => { $('veil').classList.add('show'); $('confirm').classList.add('show'); }));
      const done = answer => {
        $('veil').classList.remove('show');
        $('confirm').classList.remove('show');
        setTimeout(() => { if (sheets === mine) { $('veil').hidden = true; $('confirm').hidden = true; } }, 320);
        $('confirm-yes').onclick = $('confirm-no').onclick = $('veil').onclick = null;
        resolve(answer);
      };
      $('confirm-yes').onclick = () => {
        if (note && !area.value.trim()) { area.focus(); return; }
        done({ ok: true, note: area.value.trim() });
      };
      $('confirm-no').onclick = $('veil').onclick = () => done({ ok: false });
      if (note) setTimeout(() => area.focus(), 350);
    });
  }

  async function act(fn, success) {
    try {
      await fn();
      if (success) toast(success);
    } catch (error) {
      toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message);
    }
    refresh();
  }

  // The start, as on the computer: the same explanation, then the same choice of how far the approval reaches (this project for
  // 7 days, until this request is done, or 2 hours), with "until done" explained once more. Already covered: one confirm.
  async function startFlow(kind) {
    const id = open;
    let words;
    try {
      words = await api('start-words', { request: id });
    } catch (error) {
      return toast(error instanceof Away ? '电脑不在线，稍后再试' : error.message);
    }
    let scope = null;
    if (words.covered) {
      const answer = await confirmSheet({ title: words.title, words: words.detail + '\n\n在你之前批准的范围里，确认后直接开工。',
        yes: kind === 'outline' ? '确认，按这一版开工' : '继续做', no: '再看看' });
      if (!answer.ok) return;
    } else {
      for (;;) {
        const answer = await confirmSheet({ title: words.title, words: words.detail, choices: words.scopes.map(s => ({ value: s.kind, label: s.label })) });
        if (!answer.ok) return;
        if (answer.value === 'request' && words.requestWords) {
          const sure = await confirmSheet({ title: '“这条需求做完为止”管什么', words: words.requestWords, yes: '明白了，开工', no: '换一个范围' });
          if (!sure.ok) continue;
        }
        scope = answer.value;
        break;
      }
    }
    if (kind === 'outline') await act(() => api('approve', { request: id, version: detail.outline.version, scope }), '开工了');
    else await act(() => api('start', { request: id, scope }), '接着做了');
  }

  // ---- taps ----------------------------------------------------------------------------------------------------------------

  document.addEventListener('click', async event => {
    const t = event.target.closest('button');
    if (!t) return;
    const d = t.dataset;
    if (d.open) return openRequest(d.open);
    if (d.group) {
      if (shut.has(d.group)) shut.delete(d.group); else shut.add(d.group);
      return drawOverview();
    }
    if (d.module !== undefined) return openModule(Number(d.module));
    if (d.go !== undefined) {   // back to the request's page, at the card that needs the user
      if (overviewOpen) {   // came through the overview: both pages close, in one step back
        moduleOpen = null;
        overviewOpen = false;
        for (const id of ['module', 'overview']) { $(id).classList.remove('open'); $(id).setAttribute('aria-hidden', 'true'); }
        skipPop = true;
        history.go(-2);
      } else closeModule(false);
      const target = $('card-m' + d.go);
      if (target) setTimeout(() => target.scrollIntoView({ behavior: 'smooth', block: 'center' }), 380);
      return;
    }
    if (d.act === 'stop') {
      const answer = await confirmSheet({ title: '停下这条需求？', words: '正在进行的这一步做完就停，不会留下做了一半的东西。之后可以接着做。', yes: '停下' });
      if (answer.ok) act(() => api('stop', { request: open }), '会在这一步做完后停下');
      return;
    }
    if (d.act === 'start-outline') return startFlow('outline');
    if (d.act === 'start-work') return startFlow('work');
    if (d.act === 'say') { say.focus(); return; }
    if (d.act && d.act.startsWith('retry:')) return act(() => api('retry', { request: open, module: Number(d.act.slice(6)), note: '' }), '在重新做了');
    if (d.pass || d.fail) {
      const [module, criterion] = (d.pass || d.fail).split(':').map(Number);
      if (d.pass) return act(() => api('decide', { request: open, module, criterion, passed: true }));
      const answer = await confirmSheet({ title: '哪里不对？', words: '说一句就行，会让 AI 照着改。', yes: '让它改', note: '比如：按钮点了没反应' });
      if (answer.ok) act(() => api('decide', { request: open, module, criterion, passed: false, reason: answer.note }), '已经告诉它了');
    }
  });
  $('back').addEventListener('click', () => closeRequest(false));
  window.addEventListener('popstate', () => {
    if (skipPop) { skipPop = false; return; }
    if (moduleOpen !== null) closeModule(true);
    else if (overviewOpen) closeOverview(true);
    else if (open) closeRequest(true);
    else leaveProject(true);
  });

  let toastTimer = null;
  function toast(text) {
    const el = $('toast');
    el.textContent = text;
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), 2400);
  }

  // ---- live updates --------------------------------------------------------------------------------------------------------
  // A fetch stream of server-sent events (the token goes in a header, which EventSource cannot do). Any event: refresh.

  let pending = null;
  function soon() {
    clearTimeout(pending);
    pending = setTimeout(refresh, 250);
  }

  async function listen() {
    let wait = 2000;
    for (;;) {
      if (!token) return;
      try {
        const res = await fetch('/api/events', { headers: { Authorization: 'Bearer ' + token }, cache: 'no-store' });
        if (res.status === 401) return forgetToken();
        if (!res.ok || !res.body) throw new Error();
        setOnline(true);
        wait = 2000;
        soon();
        const reader = res.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const parts = buffer.split('\n\n');
          buffer = parts.pop();
          if (parts.some(p => p.startsWith('data:'))) soon();
        }
      } catch { /* the computer went away */ }
      setOnline(false);
      await new Promise(r => setTimeout(r, wait));
      wait = Math.min(wait * 2, 30000);
    }
  }

  document.addEventListener('visibilitychange', () => { if (!document.hidden && token) refresh(); });
  setInterval(() => { if (token && !document.hidden) refresh(); }, 30000);

  function start() {
    show('projects');
    drawProjects();
    refresh();
    listen();
  }

  const code = (location.hash.match(/^#pair=([A-Za-z0-9_-]{10,60})$/) || [])[1];
  if (code) pair(code);
  else if (token) start();
  else show('pair');
})();

'use strict';
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory;
  else root.HelpersDrawer = factory;
})(globalThis, { mount: function mount(services) {
  const { chosen, show, ui, providerEdits, el, api, $, showToast, plainError, nameOf, renderAttention, loadProjects,
    teamChanged, renderDocument, renderHeader, renderFloors, renderNudge, roleShares, remembered,
    pickedFloor, remember, openFloorBoard, talkDraft, afterMotion, openSettings, goTo, closeOver, openRanking, openPart, githubLoggedIn,
    mendAfter } = services;

  // ---- ① which AI services ---------------------------------------------------------------------------------------------------
  function renderChoices() {
    const have = chosen();
    const open = services.editing || have.length === 0;
    show(ui.editor, open);
    show(ui.summary, !open);
    ui.summaryText.textContent = '你有：' + have.map(p => p.name).join('、');
    ui.choices.replaceChildren(...services.state.providers.map(p => {
      const checked = providerEdits.get(p.id) ?? p.chosen;
      const label = el('label', 'choice' + (checked ? ' on' : ''));
      label.dataset.id = p.id;
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = checked;
      box.addEventListener('change', () => {
        services.editing = true;
        providerEdits.set(p.id, box.checked);
        label.classList.toggle('on', box.checked);
        ui.saveChoices.disabled = sameAsSaved();
      });
      const text = el('div');
      text.append(el('div', 'name', p.name), el('div', 'account', p.account));
      label.append(box, text);
      return label;
    }));
    ui.saveChoices.disabled = sameAsSaved();
  }

  function sameAsSaved() {
    return services.state.providers.every(p => !providerEdits.has(p.id) || providerEdits.get(p.id) === p.chosen);
  }

  ui.editChoices.addEventListener('click', () => { services.editing = true; renderChoices(); });
  ui.saveChoices.addEventListener('click', async () => {
    await services.loadingProviderChoices;   // include saved choices even if the user clicks before the opening IPC reply
    const selected = services.state.providers.filter(p => providerEdits.get(p.id) ?? p.chosen).map(p => p.id);
    services.state = await api.chooseProviders(selected);
    providerEdits.clear();
    services.editing = false;
    renderAll();
    await lookForPrograms();
    services.state = await api.state();   // a default job whose program turned out missing has moved to the next recommendation
    renderAll();
  });

  // Looks for the programs of the chosen services. Two looks can overlap (the drawer opening, then a choice saved), and the earlier
  // one may answer last with a list that lacks the service just added: only the latest look counts. null: a newer one is on its way.
  let looks = 0;
  async function lookForPrograms() {
    const look = ++looks, found = await api.detectProviders();
    if (look !== looks) return null;
    services.detected = found;
    return found;
  }

  // ---- ② connect -------------------------------------------------------------------------------------------------------------
  const directPanel = $('direct-api');
  const directProtocol = $('direct-protocol');
  const directKey = $('direct-key');
  const directPrices = ['input', 'output', 'cached', 'cacheWrite'];
  function directHints() {
    const [url, model] = {
      chat: ['https://api.openai.com/v1', 'gpt-4.1-mini'],
      responses: ['https://api.openai.com/v1', 'gpt-4.1-mini'],
      anthropic: ['https://api.anthropic.com/v1', 'claude-sonnet-4-6'],
      gemini: ['https://generativelanguage.googleapis.com/v1beta', 'gemini-2.5-flash'],
    }[directProtocol.value];
    $('direct-url').placeholder = url;
    $('direct-model').placeholder = model;
  }
  directProtocol.addEventListener('change', () => {
    directKey.value = $('direct-url').value = $('direct-model').value = '';
    for (const key of directPrices) $('direct-' + key).value = '';
    directHints();
  });
  directPanel.addEventListener('toggle', () => {
    directKey.value = '';
    if (!directPanel.open) return;
    const saved = services.state.directApi;
    directProtocol.value = saved?.protocol || 'responses';
    $('direct-url').value = saved?.baseUrl || '';
    $('direct-model').value = saved?.model || '';
    for (const key of directPrices) $('direct-' + key).value = saved?.prices?.[key] ?? '';
    directHints();
    $('direct-message').textContent = services.state.keychain ? '' : '系统钥匙串不可用，无法安全保存 Key。';
    $('direct-form').querySelector('button').disabled = !services.state.keychain;
  });
  function configureDirect() {
    directPanel.open = true;
    directPanel.scrollIntoView({ block: 'nearest' });
    directProtocol.focus();
  }
  $('direct-start').addEventListener('click', () => { openHelpers(); configureDirect(); });
  $('direct-form').addEventListener('submit', async event => {
    event.preventDefault();
    const config = { protocol: directProtocol.value, baseUrl: $('direct-url').value.trim(), model: $('direct-model').value.trim() };
    const prices = {};
    for (const key of directPrices) {
      const field = $('direct-' + key);
      if (field.value !== '') prices[key] = field.valueAsNumber;
    }
    if (Object.keys(prices).length) config.prices = prices;
    secretCard('openai-compat', config.baseUrl || $('direct-url').placeholder, config);
  });

  // Only a human gesture in Settings opens this dialog. No chat, draft or model tool receives its input.
  function secretCard(id, target, config) {
    const card = $('secret-card');
    if (card.open || !services.state.keychain) return;
    const form = card.querySelector('form'), save = form.querySelector('[type=submit]');
    $('secret-target').textContent = '连接到 ' + target;
    $('secret-error').textContent = directKey.value = '';
    card.onclose = () => { directKey.value = ''; form.onsubmit = null; };
    card.querySelector('[type=button]').onclick = () => card.close();
    form.onsubmit = async event => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      try {
        const saving = api.saveKey(id, directKey.value, config);
        directKey.value = '';
        services.state = await saving;
        if (config) {
          directPanel.open = false;
          providerEdits.delete(id);
          if (!providerEdits.size) services.editing = false;
        }
        card.close();
        renderAll();
        showToast(config ? '已启用 API 直连，首次调用时验证 Key' : '已保存密钥');
      } catch {
        $('secret-error').textContent = '未能保存，请核对连接配置、密钥和系统钥匙串。';
      } finally { directKey.value = ''; save.disabled = false; }
    };
    card.showModal();
  }

  function statusOf(p) {
    if (p.method === 'http') return { installed: true, text: p.ready ? '已配置' : '待填写 Key', cls: p.ready ? 'ok' : 'wait' };
    const d = services.detected && services.detected.providers.find(x => x.id === p.id);
    if (!d) return { text: '检查中…', cls: 'off' };
    const u = updating.get(p.id);
    if (u && u.status === 'queued') return { text: '排队中', cls: 'wait', installed: d.installed, busy: true };
    if (u && u.status === 'running') return { text: { install: '安装中', reinstall: '重装中' }[u.kind] || '更新中', cls: 'wait', installed: d.installed, busy: true };
    // Signed in (its quota reads) but the program was not found: it is on this computer somewhere the app did not look, so say that
    // instead of "未安装" next to a live quota.
    const q = liveQuota.get(p.id);
    if (!d.installed && p.ready && q && q.status === 'ok') return { text: '没找到程序', cls: 'wait', installed: false, missing: true };
    if (!d.installed) return { text: '未安装', cls: 'off', installed: false };
    // There, but it cannot start (an install or update cut off half way): the one thing to do is put it back.
    if (d.broken) return { text: '打不开', cls: 'wait', installed: true, broken: true };
    if (d.outdated) return { text: '版本过旧', cls: 'wait', installed: true, outdated: true };
    if (!p.ready) return { text: p.method === 'apikey' ? '待填写 Key' : '待登录', cls: 'wait', installed: true };
    return { text: '已连接', cls: 'ok', installed: true };
  }

  function button(label, cls, onClick, disabled = false) {
    const b = el('button', cls + ' small', label);
    b.disabled = disabled;
    b.addEventListener('click', onClick);
    return b;
  }

  // ---- what is left of each subscription (quota.js in the main process) ----------------------------------------------------------
  const LIVE_QUOTA = new Set(['claude', 'codex', 'antigravity']);
  const liveQuota = new Map();      // provider → last result
  const quotaLoading = new Set();

  function resetText(ms) {
    if (!ms) return '';
    const d = new Date(ms);
    const now = new Date();
    const hm = String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
    if (d.toDateString() === now.toDateString()) return '今天 ' + hm + ' 恢复';
    const tomorrow = new Date(now);
    tomorrow.setDate(now.getDate() + 1);
    if (d.toDateString() === tomorrow.toDateString()) return '明天 ' + hm + ' 恢复';
    if (ms - now.getTime() < 6 * 24 * 3600 * 1000) return '周' + '日一二三四五六'[d.getDay()] + ' ' + hm + ' 恢复';
    return (d.getMonth() + 1) + ' 月 ' + d.getDate() + ' 日恢复';
  }

  function quotaView(q) {
    const box = el('div', 'meters');
    if (q.status !== 'ok') { box.append(el('div', 'note', q.message || '暂时读不到剩余额度')); return box; }
    if (q.plan) box.append(el('div', 'meters-plan', '套餐：' + q.plan));
    const pools = [...new Set(q.windows.map(w => w.group).filter(Boolean))];   // same colours as the circles of the ring
    for (const w of byGroupThenLength(q.windows)) {
      const left = 100 - w.usedPercent;
      const row = el('div', 'meter' + levelOf(left));
      const head = el('div', 'meter-head');
      const label = el('span', 'meter-label', w.label);
      label.title = w.label;   // a long Antigravity pool name is cut short; the whole name shows on hover
      const at = pools.indexOf(w.group);
      if (at >= 0 && at < 4) label.prepend(el('span', 'pool-key pool-' + (at + 1)));
      head.append(label, el('span', 'meter-left', '剩 ' + left + '%'));
      const bar = el('div', 'meter-bar');
      const fill = el('span', 'meter-fill');
      fill.style.width = left + '%';
      bar.append(fill);
      row.append(head, bar);
      if (w.resetsAt) row.append(el('div', 'meter-reset', resetText(w.resetsAt)));
      box.append(row);
    }
    return box;
  }

  function levelOf(left) { return left <= 10 ? ' low' : left <= 30 ? ' mid' : ''; }

  async function loadQuota(id, force) {
    if (quotaLoading.has(id)) return;
    quotaLoading.add(id);
    const place = () => $('cost-providers').querySelector('[data-id="' + id + '"] .meters');
    if (force && place()) place().replaceWith(el('div', 'meters note', '正在读取剩余额度……'));
    let q;
    try { q = await api.liveQuota(id, force); } catch (error) { q = { status: 'error', message: plainError(error) }; }
    quotaLoading.delete(id);
    if (!q) return;
    liveQuota.set(id, q);
    const shown = place();
    if (shown) shown.replaceWith(quotaView(q));
    else if (q.status === 'ok') renderHelpers();   // a program not found but signed in: its card now says so (statusOf)
    renderRings();
  }

  // ---- the rings under the message box: one per connected AI with a quota, showing its tightest window ------------------------
  const RING_R = 9;
  const RING_C = 2 * Math.PI * RING_R;
  const RING_SVG_NS = 'http://www.w3.org/2000/svg';

  function ringSvg(tag, attrs) {
    const e = document.createElementNS(RING_SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, String(v));
    return e;
  }

  function ringProviders() {
    return (services.state && services.state.providers || []).filter(p => p.ready && LIVE_QUOTA.has(p.id));
  }

  // One ring per AI; an AI whose quota comes in separate pools (Antigravity: one per group of models) gets one ring per pool.
  function ringsOf(p, q) {
    const short = p.name.replace(/（.*）$/, '');
    if (q.status !== 'ok' || !q.windows.length) return [{ id: p.id, name: short, who: short, windows: [], message: q.message }];
    const groups = new Map();
    for (const w of q.windows) {
      const key = w.group || '';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(w);
    }
    if (groups.size === 1 && groups.has('')) return [{ id: p.id, name: short, who: short, windows: q.windows }];
    // Separate pools: one ring with a circle of its own colour per pool, inside one another.
    const pools = [...groups].map(([group, windows]) => ({ name: group || short, windows }));
    return [{ id: p.id, name: short, who: short, windows: q.windows, pools }];
  }

  function tightest(windows) { return windows.reduce((a, b) => (b.usedPercent > a.usedPercent ? b : a)); }

  // 5 hours first, then the week, then anything longer or per model (the order the user reads them in).
  function lengthRank(label) {
    const tail = label.split(' · ').pop();
    if (tail === '5 小时') return 0;
    if (label === '本周' || tail === '本周') return label.startsWith('本周 · ') ? 2 : 1;
    return label.startsWith('本周 · ') ? 2 : 3;
  }
  function byGroupThenLength(windows) {
    const groups = [...new Set(windows.map(w => w.group || ''))];
    return groups.flatMap(g => byLength(windows.filter(w => (w.group || '') === g)));
  }
  function byLength(windows) { return windows.map((w, i) => [w, i]).sort((a, b) => lengthRank(a[0].label) - lengthRank(b[0].label) || a[1] - b[1]).map(x => x[0]); }

  function ringView(r) {
    const ring = el('button', 'ring');
    ring.type = 'button';
    ring.dataset.id = r.id;
    if (r.pool) ring.dataset.pool = r.pool;
    const pic = ringSvg('svg', { viewBox: '0 0 24 24', width: r.pools ? 24 : 22, height: r.pools ? 24 : 22, 'aria-hidden': 'true' });
    pic.append(ringSvg('circle', { cx: 12, cy: 12, r: RING_R, class: 'ring-track' }));
    const keys = [];
    let text;
    // The details on hover are drawn here (a system tooltip cannot be coloured): each line in the colour of its circle.
    const tip = el('span', 'ring-tip');
    tip.setAttribute('role', 'tooltip');
    const tipLine = (w, cls, label = w.label) => el('span', 'tip-line ' + cls,
      label + '：剩 ' + (100 - w.usedPercent) + '%' + (w.resetsAt ? '，' + resetText(w.resetsAt) : ''));
    if (r.pools) {
      pic.replaceChildren();
      const step = 8 / Math.max(1, r.pools.length);
      tip.append(el('span', 'tip-head', r.who + ' 剩余额度 · 每圈一个额度池，从外到内'));
      r.pools.slice(0, 4).forEach((pool, i) => {
        const radius = 10 - i * Math.max(2.6, step);
        const c = 2 * Math.PI * radius;
        const left = 100 - tightest(pool.windows).usedPercent;
        pic.append(ringSvg('circle', { cx: 12, cy: 12, r: radius.toFixed(2), class: 'ring-track pool' }),
          ringSvg('circle', { cx: 12, cy: 12, r: radius.toFixed(2), class: 'ring-fill pool pool-' + (i + 1), transform: 'rotate(-90 12 12)',
            'stroke-dasharray': c.toFixed(2), 'stroke-dashoffset': (c * (1 - left / 100)).toFixed(2) }));
        const key = el('span', 'pool-key pool-' + (i + 1));
        key.dataset.pool = pool.name;
        keys.push(key);
        const head = el('span', 'tip-pool pool-text-' + (i + 1));
        head.append(el('span', 'pool-key pool-' + (i + 1)), document.createTextNode(['外圈', '第二圈', '第三圈', '内圈'][i] + ' · ' + pool.name));
        tip.append(head, ...byLength(pool.windows).map(w => tipLine(w, 'pool-text-' + (i + 1),
          w.label.startsWith(pool.name + ' · ') ? w.label.slice(pool.name.length + 3) : w.label)));
      });
      const tight = tightest(r.windows);
      const left = 100 - tight.usedPercent;
      ring.className = 'ring pools' + levelOf(left);
      text = left + '%';
      ring.setAttribute('aria-label', r.who + ' 剩余额度：' + r.pools.map(pool => pool.name + ' ' + (100 - tightest(pool.windows).usedPercent) + '%').join('，'));
    } else if (r.windows.length) {
      const tight = tightest(r.windows);
      const left = 100 - tight.usedPercent;
      ring.className = 'ring' + levelOf(left);
      pic.append(ringSvg('circle', { cx: 12, cy: 12, r: RING_R, class: 'ring-fill', transform: 'rotate(-90 12 12)',
        'stroke-dasharray': RING_C.toFixed(2), 'stroke-dashoffset': (RING_C * (1 - left / 100)).toFixed(2) }));
      text = left + '%';
      // One circle: each line in the colour its own ring would have (green, yellow when under 30%, red under 10%).
      tip.append(el('span', 'tip-head', r.who + ' 剩余额度'), ...byLength(r.windows).map(w => tipLine(w, 'lvl' + (levelOf(100 - w.usedPercent) || ' ok'))));
      ring.setAttribute('aria-label', r.who + ' 剩余额度 ' + left + '%（' + tight.label + '）');
    } else {
      ring.className = 'ring off';
      text = '—';
      tip.append(el('span', 'tip-head', r.who), el('span', 'tip-line', r.message || '暂时读不到剩余额度'));
      ring.setAttribute('aria-label', r.who + ' 剩余额度读不到');
    }
    tip.append(el('span', 'tip-foot', '点一下看够不够做完'));
    ring.append(pic, el('span', 'ring-name', r.name), ...(keys.length ? [el('span', 'pool-keys')] : []), el('span', 'ring-text', text), tip);
    if (keys.length) ring.querySelector('.pool-keys').append(...keys);
    ring.addEventListener('click', () => openCosts());
    return ring;
  }

  function renderRings() {
    const shown = ringProviders().filter(p => liveQuota.has(p.id));
    show(ui.rings, shown.length > 0);
    ui.rings.replaceChildren(...shown.flatMap(p => ringsOf(p, liveQuota.get(p.id)).map(ringView)));
  }

  // Read each connected AI's quota (the app keeps it 5 minutes; a failed read waits for "刷新额度"), then draw the rings.
  async function refreshRings() {
    await Promise.all(ringProviders().map(async p => {
      try {
        const q = await api.liveQuota(p.id, false);
        if (q) liveQuota.set(p.id, q);
      } catch { /* the drawer shows why */ }
    }));
    renderRings();
  }

  // The AI's own mark (ai-face.js) sits in the corner of its card; it turns over once when the pointer comes to the card.
  const factsOpen = new Set();   // the AI 助手 cards whose 「详情」 the user opened: kept open across redraws
  function helperFace(p) {
    const face = el('span', 'helper-face');
    return window.AiFace.fill(face, p.id);
  }
  ui.list.addEventListener('pointerover', event => { const li = event.target.closest && event.target.closest('.helper'); if (li) li.querySelector('.helper-face')?.classList.add('active'); });
  ui.list.addEventListener('pointerout', event => {
    const li = event.target.closest && event.target.closest('.helper');
    if (li && !li.contains(event.relatedTarget)) li.querySelector('.helper-face')?.classList.remove('active');
  });
  // How much of it is left, as a ring with the figure in it (the tightest window, the same reading as the rings by the input box).
  // An AI whose quota cannot be read, or that is not connected yet, keeps an empty ring. Tapping it unfolds the card.
  function helperDial(p) {
    const q = p.ready ? liveQuota.get(p.id) : null, ok = q && q.status === 'ok' && q.windows.length;
    const tight = ok ? tightest(q.windows) : null, left = ok ? 100 - tight.usedPercent : null;
    const dial = el('button', 'helper-dial' + (ok ? levelOf(left) : ' off'));
    dial.type = 'button';
    dial.setAttribute('aria-label', p.name + (ok ? '，还剩 ' + left + '%（' + tight.label + '）' : '') + '，看详情');
    const pic = ringSvg('svg', { viewBox: '0 0 104 104', 'aria-hidden': 'true' }), C = 2 * Math.PI * 46;
    pic.append(ringSvg('circle', { cx: 52, cy: 52, r: 46, class: 'hd-track' }));
    if (ok) pic.append(ringSvg('circle', { cx: 52, cy: 52, r: 46, class: 'hd-left', transform: 'rotate(-90 52 52)', 'stroke-dasharray': C.toFixed(1),
      style: '--len:' + C.toFixed(1) + ';--to:' + (C * (1 - left / 100)).toFixed(1) }));
    dial.append(pic);
    if (ok) { const n = el('span', 'hd-num', String(left)); n.append(el('small', '', tight.label.split(' · ').pop() + ' 剩 %')); dial.append(n); }
    dial.append(helperFace(p));
    dial.addEventListener('click', () => { const d = dial.closest('.helper').querySelector('.helper-facts'); if (d) d.open = !d.open; });
    return dial;
  }
  function renderProviderCosts(list) {
    const rows = [];
    for (const p of list) {
      const row = el('div', 'cost-part');
      row.dataset.id = p.id;
      const actions = el('div', 'row');
      const used = services.state.usage?.[p.id];
      if (p.method === 'http') {
        const week = used?.week;
        if (week?.runs) {
          const totals = ['最近 7 天 ' + week.runs + ' 次'];
          if (week.counted) totals.push('已记录 ' + tokenWords(week.tokens));
          if (week.tokenCost != null) totals.push('按量核算 ¥' + Number(week.tokenCost.toFixed(8)));
          if (week.estimatedRuns) totals.push('另有 ' + week.estimatedRuns + ' 次按时长估算');
          row.append(el('div', 'usage', totals.join(' · ')));
        }
      } else if (used) {
        const top = Object.entries(used.models).sort((a, b) => b[1] - a[1]).map(([m, n]) => m + ' ' + n + ' 次').join('、');
        row.append(el('div', 'usage', '软件用它：今天 ' + used.today.runs + ' 次 · 最近 7 天 ' + used.week.runs + ' 次（' +
          used.week.minutes + ' 分钟' + (top ? '；' + top : '') + '）· 最近 30 天 ' + used.month.runs + ' 次' +
          (used.week.counted ? ' · 最近 7 天记到 ' + used.week.counted + ' 次的 token：共 ' + tokenWords(used.week.tokens) : '')));
      }
      const s = statusOf(p);
      // While the program is missing or being installed, a failed quota read (an expired sign-in) is not shown: it would contradict
      // the "安装中" next to it, and signing in again needs the program anyway.
      const quotaShown = s.installed !== false || (liveQuota.get(p.id) && liveQuota.get(p.id).status === 'ok');
      if (p.ready && LIVE_QUOTA.has(p.id)) {
        if (!liveQuota.has(p.id)) loadQuota(p.id, false);
        if (quotaShown) {
          row.append(liveQuota.has(p.id) ? quotaView(liveQuota.get(p.id)) : el('div', 'meters note', '正在读取剩余额度……'));
          actions.append(button('刷新额度', 'secondary', () => loadQuota(p.id, true)));
        }
      } else if (p.ready && p.method !== 'http') {
        actions.append(button('查看额度', 'secondary', async () => {
          const shown = row.querySelector('.quota');
          if (shown) { shown.remove(); return; }
          const box = el('pre', 'quota', '正在读取……');
          row.append(box);
          try {
            const q = await api.checkQuota(p.id);
            if (q.inSession) { box.remove(); await openTerminal(p, 'connect'); ui.tip.textContent = q.inSession; show(ui.done, false); return; }
            box.textContent = q.what + '：\n' + (q.text ? q.text.trim() || '（没有内容）' : q.error);
          } catch (error) { box.textContent = plainError(error); }
        }));
      }
      if (!row.childElementCount && !actions.childElementCount) continue;
      actions.prepend(el('b', '', p.name));
      row.prepend(actions);
      rows.push(row);
    }
    const box = $('cost-providers');
    box.hidden = !rows.length;
    box.replaceChildren(...rows);
  }

  function renderHelpers() {
    const list = chosen();
    show(ui.connectStep, list.length > 0);
    const npmFor = id => { const p = services.state.providers.find(x => x.id === id); return !p || p.needsNpm !== false; };
    show(ui.npmMissing, Boolean(services.detected) && !services.detected.npm && services.detected.providers.some(d => (!d.installed || d.outdated) && npmFor(d.id)));
    renderUpdateAll(list);
    renderProviderCosts(list);
    ui.list.replaceChildren(...list.map(p => {
      const s = statusOf(p);
      const li = el('li', 'helper' + (p.ready ? ' ready' : ''));
      li.dataset.id = p.id;
      li.append(helperDial(p));
      const d = services.detected && services.detected.providers.find(x => x.id === p.id);
      if (d && d.version) { li.dataset.version = d.version; li.title = p.name + ' ' + d.version; }
      const blocked = Boolean(services.detected) && !services.detected.npm && p.needsNpm !== false;
      const who = el('div', 'who');
      if (p.method === 'http') {
        const actions = el('div', 'actions');
        actions.append(button(p.ready ? '修改配置' : '配置', p.ready ? 'secondary' : 'primary', configureDirect));
        if (p.ready) actions.append(button('删除 Key', 'secondary', async () => {
          services.state = await api.removeKey(p.id);
          renderAll();
        }));
        who.append(el('div', 'name', p.name), el('div', 'sub', services.state.directApi?.model || '无需安装程序'));
        li.append(who, el('span', 'pill ' + s.cls, s.text), actions);
        return li;
      }
      who.append(el('div', 'name', p.name), el('div', 'sub', p.method === 'apikey' ? 'API Key · 用 OpenCode 打开' : '账号登录'));
      // One line in colour, only when there is something to do (a newer version, an old copy to remove); everything else
      // (the installed version, why this program, which copy is in use) folds into 「详情」.
      const facts = [];
      if (p.note) facts.push(p.note);
      if (s.broken && !s.busy) {
        who.append(el('div', 'note', '装是装了，但打不开：' + (d.interrupted ? '上次更新被打断了，' : d.broken !== 'failed' ? '多半是上次安装或更新被打断了，' : '') +
          '程序没装完整。点「重装」修好它，账号和设置都不会丢'));
        if (d.path) facts.push('打不开的是 ' + d.path);
      }
      if (d && d.installed && d.version) {
        facts.push('已装版本 ' + d.version + (d.outdated && d.latest ? '，最新 ' + d.latest : d.latest ? '（已是最新）' : ''));
        if (d.leftovers && d.leftovers.length) {
          const mb = Math.round(d.leftovers.reduce((n, b) => n + b.bytes, 0) / 1024 / 1024);
          who.append(el('div', 'note', '有更新时留下的旧版本备份（' + mb + ' MB），确认新版本能用后可以删掉'));
        }
        if (d.removable && d.removable.length) {
          who.append(el('div', 'note', '电脑上有一份旧的，可以删掉'));
          facts.push('比较旧的那份：' + d.removable.join('、'));
        } else if (d.outdated && !updating.has(p.id)) {
          who.append(el('div', 'note', d.latest ? '有新版本 ' + d.latest : '有新版本'));
          if (d.path) facts.push('正在用的是 ' + d.path + '；如果更新后还是旧版本，可能电脑里还有别的旧版本');
        }
      }
      if (facts.length) {
        const more = el('details', 'more helper-facts');
        more.open = factsOpen.has(p.id);
        more.addEventListener('toggle', () => { if (more.open) factsOpen.add(p.id); else factsOpen.delete(p.id); });
        more.append(el('summary', null, '详情'), ...facts.map(f => el('div', 'fact', f)));
        who.append(more);
      }
      const actions = el('div', 'actions');
      if (s.busy) {
        actions.append(button('取消', 'secondary', () => api.cancelUpdate(p.id)));
      } else if (s.missing) {
        who.append(el('div', 'note', '能读到它的登录和额度，说明电脑上装过，但软件没找到它在哪。点「重新查找」，还不行再点「安装」'));
        actions.append(button('重新查找', 'primary', async () => { await lookForPrograms(); renderHelpers(); }),
          button('安装', 'secondary', () => startUpdates([p.id]), blocked));
      } else if (s.installed === false) {
        actions.append(button(p.method === 'apikey' ? '安装 OpenCode' : '安装', 'primary', () => startUpdates([p.id]), blocked));
      } else if (s.broken) {
        actions.append(button('重装', 'primary', () => startUpdates([p.id]), blocked));
      } else if (s.outdated) {
        actions.append(button('更新', 'primary', () => startUpdates([p.id]), blocked));
      }
      if (d && ((d.removable && d.removable.length) || (d.leftovers && d.leftovers.length))) {
        actions.append(button(d.removable && d.removable.length ? '删除旧的那份' : '删除旧版本备份', 'primary', async () => {
          const result = await api.removeOldCopy(p.id);
          if (result.message) ui.tip.textContent = result.message;
          await lookForPrograms();
          renderHelpers();
        }));
      }
      // Already the newest: no Update button. Only when the newest version could not be looked up (offline) is it offered anyway.
      if (s.installed && !s.busy && !s.outdated && !s.broken && p.method === 'login' && !(d && d.latest)) {
        actions.append(button('更新', 'secondary', () => startUpdates([p.id]), blocked));
      }
      if (s.broken) {
        // nothing to sign in to until it starts again
      } else if (s.installed && p.method === 'login') {
        actions.append(button(p.ready ? '重新登录' : '连接', p.ready ? 'secondary' : 'primary', () => openTerminal(p, 'connect')));
      } else if (s.installed && p.method === 'apikey') {
        if (p.ready) {
          actions.append(button('打开', 'primary', () => openTerminal(p, 'connect')),
            button('删除 Key', 'secondary', async () => { services.state = await api.removeKey(p.id); renderAll(); }));
        } else {
          actions.append(button('填写 Key', 'primary', () => secretCard(p.id, p.name), !services.state.keychain));
        }
      }
      li.append(who, el('span', 'pill ' + s.cls, s.text), actions);
      if (updating.has(p.id)) li.append(updateTrack(updating.get(p.id)));
      if (s.installed && p.method === 'apikey' && !p.ready && !services.state.keychain) {
        li.append(el('div', 'note', '这台电脑没有可用的系统钥匙串，不能安全保存 Key。'));
      }
      return li;
    }));
  }

  // ---- ③ who does which job --------------------------------------------------------------------------------------------------
  function renderRoles() {
    const list = chosen();
    show(ui.rolesStep, list.length > 0);
    // Who plans goes by the kind of project (software: the planning default below, Claude when connected; research topics: the research
    // lead, GPT's Astra by default); a missing or exhausted one is replaced automatically (research-roles.js). Only the defaults are here.
    const row = (id, label, current, options, onChange, why) => {
      const li = el('li', 'role');
      li.dataset.role = id;
      const select = document.createElement('select');
      for (const [value, text] of options) {
        const option = new Option(text, value);
        option.selected = current === value;
        select.append(option);
      }
      select.addEventListener('change', async () => { services.state = await onChange(select.value); renderAll(); });
      li.append(el('span', 'label', label), select, el('span', 'why', why));
      return li;
    };
    const plan = services.state.roles.find(r => r.id === 'plan');
    const rec = services.state.recommendation.plan;
    const research = services.state.research || { provider: 'codex', model: 'gpt-6.3-astra' };
    const astraWords = model => String(model || 'gpt-6.3-astra').replace(/^gpt-/, 'GPT-').replace(/-([a-z])/g, (_, c) => '-' + c.toUpperCase());
    const researchName = id => nameOf(id) + (id !== 'codex' ? '' : services.state.researchModelTurnedDown && research.provider === 'codex'
      ? ' · 默认模型（账号用不了 ' + astraWords(research.model) + '）' : ' · ' + astraWords(research.provider === 'codex' ? research.model : null));
    ui.roleList.replaceChildren(
      row('plan', '软件开发', plan && plan.provider || '', [...(plan && plan.provider ? [] : [['', '还没选']]), ...list.map(p => [p.id, p.name + (rec && rec.provider === p.id ? '（推荐）' : '')])],
        value => api.setRole('plan', value || null), rec && rec.provider ? '推荐 ' + nameOf(rec.provider) + '：' + rec.reason : ''),
      row('research', '研究课题', services.state.personalRouting ? '' : research.provider,
        [['', '按我的评价自动分配'], ...[...new Set([research.provider, ...list.map(p => p.id)])].map(id => [id, researchName(id)])],
        value => api.setRole('research', value ? { provider: value, model: value === 'codex' ? 'gpt-6.3-astra' : null } : null),
        services.state.personalRouting ? '按白板上的同类评价选人。样本不足时沿用原分工。' : '定方向、排实验、要不要回头'));
  }

  // ---- 派活: one dial (省钱 / 均衡 / 质量优先) and the weekly bill (costs.js in the main process) ------------------------------------
  const DIAL_WORDS = {
    save: '简单的活优先用便宜的模型。容易返工的活，也会考虑换更稳的模型。',
    balanced: '简单的活优先省钱，难活和检查优先选更可靠的模型。',
    quality: '优先保证决策和复核质量，研究执行员仍优先用轻量模型。预计超过月度上限时会先问你。',
  };
  const strict = $('review-strict'), alwaysTwo = $('review-always'), counterexamplesOn = $('counterexamples-on');
  $('blind-review').addEventListener('change', async () => {
    strict.disabled = alwaysTwo.disabled = true;
    try {
      services.state.blindReview = await api.setBlindReview({ strict: strict.checked, alwaysTwo: alwaysTwo.checked });
    } catch { showToast('盲审设置没能保存，请再试一次'); }
    finally { strict.disabled = alwaysTwo.disabled = false; renderCost(); }
  });
  counterexamplesOn?.addEventListener('change', async () => {
    counterexamplesOn.disabled = true;
    try { services.state.counterexamples = await api.setCounterexamples(counterexamplesOn.checked); }
    catch { showToast('反例设置没能保存，请再试一次'); counterexamplesOn.checked = !counterexamplesOn.checked; }
    finally { counterexamplesOn.disabled = false; }
  });
  let pendingMode = null;
  ui.dial.addEventListener('change', async ({ target }) => {
    const saving = pendingMode !== null;
    pendingMode = target.value;
    ui.dialWords.textContent = DIAL_WORDS[pendingMode];
    if (saving) return;
    while (pendingMode !== null) {
      const mode = pendingMode;
      try { services.state.dispatchMode = (await api.setDispatchMode(mode)).dispatchMode; }
      catch { showToast('派活偏好没能保存，请再试一次'); }
      if (pendingMode === mode) pendingMode = null;
    }
    renderCost();
  });
  const yuan = n => (n >= 100 ? Math.round(n) : n >= 10 ? n.toFixed(1) : n.toFixed(2));
  function renderBudget() {
    const v = services.state.budget;
    if (!v) return;
    const input = $('budget-limit');
    if (input.dataset.saved !== String(v.limit)) {
      input.value = v.limit ?? '';
      input.dataset.saved = String(v.limit);
    }
    renderSpendGauge(v);
    $('budget-total').textContent = v.error || [v.reserved ? '运行中最多还会用 ¥' + v.reserved : '', v.reached ? '已到上限' : ''].filter(Boolean).join(' · ');
    $('budget-pending').replaceChildren(...v.pending.map(p => {
      const box = el('div', 'bill'); box.dataset.id = p.id;
      box.append(el('strong', '', p.label), el('p', '', '本次估算上限 ¥' + p.amount + '。' + p.words));
      const answer = async allow => {
        try { services.state.budget = await api.answerBudget(p.id, allow, p.version); }
        catch (e) { showToast(plainError(e)); }
        renderBudget(); renderAttention();
      };
      box.append(button(p.words ? '仅本次允许超支' : '批准这一次', 'primary', () => answer(true)),
        button('取消这次调用', 'link', () => answer(false)));
      return box;
    }));
  }
  // This month's spend: the number, a bar up to the cap with the part it will reach by the month's end at this pace drawn lighter
  // behind it, and that pace in a few words.
  function renderSpendGauge(v) {
    const box = $('spend-gauge');
    if (!v || v.error || typeof v.spent !== 'number') { box.hidden = true; return; }
    box.hidden = false;
    const now = new Date(), days = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate(), today = Math.max(1, now.getDate());
    const pace = v.spent / today * days;
    const cap = v.limit > 0 ? v.limit : Math.max(pace, v.spent, 1) * 1.25;
    const share = x => (Math.max(0, Math.min(1, x / cap)) * 100).toFixed(1) + '%';
    const over = v.reached || (v.limit > 0 && pace > v.limit);
    const say = el('p', 'sg-say');
    say.append(el('span', '', v.limit === null ? '不设上限' : '上限 ¥' + v.limit),
      el('span', over ? 'over' : '', v.reached ? '到上限了，再花会先问你' : today < 3 ? '月初刚开始' : '照这样月底约 ¥' + yuan(pace)));
    const bar = el('div', 'sg-bar' + (over ? ' over' : ''));
    const later = el('i', 'sg-pace'), spent = el('i', 'sg-spent');
    later.style.setProperty('--w', share(pace)); spent.style.setProperty('--w', share(v.spent));
    bar.append(later, spent);
    box.replaceChildren(el('strong', 'sg-num', '¥' + yuan(v.spent)), say, bar);
  }
  $('budget-form').addEventListener('submit', async e => {
    e.preventDefault();
    const value = $('budget-limit').value;
    try {
      services.state.budget = await api.setBudget(value === '' ? null : Number(value));
      renderBudget(); renderAttention(); showToast('月度预算已保存');
    } catch (err) { showToast(plainError(err)); }
  });
  api.onPatrolChanged((_items,v) => {
    if (v.revised) loadProjects();
    teamChanged();
  });
  api.onBudgetWarning(words => window.Isle.say($('isle'), { text: words, tone: 'coin', keep: true, onOpen: openCosts }));
  const budgetNeeds = v => JSON.stringify([v?.error,v?.reached,v?.pending]);
  let lastBudgetNotice;
  api.onBudgetChanged(v => {
    const needs = budgetNeeds(v);
    services.state.budget = v; renderBudget(); riverChanged();
    if (needs !== lastBudgetNotice) { lastBudgetNotice = needs; loadProjects(); teamChanged(); }
  });
  function renderCleaning() {
    const v = services.state.cleaner;
    if (!v) return;
    $('cleaner-frequency').value = v.frequency;
    $('cleaner-audits').replaceChildren(...v.pending.map(p => {
      const row = el('div','bill'); row.dataset.id = p.id;
      row.append(el('p','',p.name + ' · ' + p.reason),button('保留原文，处理完毕','link', async () => {
        try { services.state.cleaner = await api.cleaning('keep',p.id); renderCleaning(); await loadProjects(); }
        catch (error) { showToast(plainError(error)); }
      }));
      return row;
    }));
  }
  $('cleaner-frequency').onchange = async e => {
    try { services.state.cleaner = await api.cleaning('frequency',e.target.value); } catch(error) { showToast(plainError(error)); }
    renderCleaning();
  };
  // 调研层读论文的设置（floor-actions.js papers:settings）
  const PAPER_KEYS = { core: ['CORE', '开放全文最多'], ieee: ['IEEE Xplore', '电子、机器人方向'], springer: ['Springer Nature', 'Springer 旗下期刊'],
    github: ['GitHub', '查代码不限流；不填就用已登录的 GitHub 账号'], patentsview: ['PatentsView', '查美国专利'] };
  const docMemberPanel = el('div');
  const memberSettingsPanel = $('papers-member-help');
  let memberStatus = null, memberPairing = null, copiedPairing = false;
  let memberPoll = null, memberReading = false, memberBusy = false, memberGeneration = 0;

  function renderMemberPanel(box) {
    const paired = memberStatus?.paired === true;
    const valid = memberPairing && memberPairing.expiresAt > Date.now();
    const key = JSON.stringify([paired, memberStatus?.listening, valid && memberPairing.expiresAt, Boolean(memberPairing), copiedPairing, memberBusy]);
    if (box.dataset.memberView === key) return;
    box.dataset.memberView = key;
    const inSettings = box === memberSettingsPanel;
    const row = el('div', 'doc-actions');
    const nodes = [];
    if (paired) {
      nodes.push(el('p', 'muted', memberStatus.listening
        ? '浏览器扩展已配对。浏览器没开着时，软件会自己在后台打开它，报告会自动送回。'
        : '浏览器扩展已配对，电脑端的连接服务还未就绪。'));
      if (inSettings) row.append(button('断开扩展连接', 'link', () => memberAction('member-disconnect'), memberBusy));
    } else {
      if (inSettings) nodes.push(el('p', 'muted', '连接一次常用浏览器，标准和深入调研会自动使用已登录的 Gemini 会员。'));
      if (valid) {
        const steps = el('ol', 'note');
        for (const step of [
          '在已登录 Gemini 的 Chrome 打开 chrome://extensions，或在 Edge 打开 edge://extensions，启用“开发者模式”。',
          '选择“加载已解压的扩展程序”，选下方按钮打开的文件夹。',
          '从浏览器的扩展菜单打开“Super Agent · Gemini 研究助手”，输入下方配对码。',
        ]) steps.append(el('li', '', step));
        const code = el('strong', '', memberPairing.code);
        code.setAttribute('aria-label', '六位配对码 ' + memberPairing.code);
        const line = el('p');
        line.append('配对码 ', code, ' · ', new Date(memberPairing.expiresAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' }), ' 到期');
        nodes.push(steps, line);
        row.append(button('打开扩展文件夹', 'secondary', () => memberAction('member-folder'), memberBusy),
          button(copiedPairing ? '已复制配对码' : '复制配对码', 'link', async () => {
            const value = memberPairing?.code;
            if (!value) return;
            try {
              // The sandbox denies background clipboard access. This click copies the visible selection.
              window.getSelection().selectAllChildren(code);
              if (!document.execCommand('copy')) await navigator.clipboard.writeText(value);
              if (value === memberPairing?.code) { copiedPairing = true; drawMemberConnection(); }
            } catch { showToast('已选中配对码，请用系统的“复制”。'); }
          }, memberBusy));
      } else {
        if (memberPairing) nodes.push(el('p', 'note', '配对码已过期。'));
        row.append(button(memberPairing ? '获取新的配对码' : '连接浏览器扩展', 'secondary', () => memberAction('member-pair'), memberBusy));
      }
    }
    if (row.childElementCount) nodes.push(row);
    box.replaceChildren(...nodes);
  }
  function drawMemberConnection() {
    renderMemberPanel(memberSettingsPanel);
    if (docMemberPanel.isConnected) renderMemberPanel(docMemberPanel);
    clearTimeout(memberPoll);
    const visible = !document.hidden && [memberSettingsPanel, docMemberPanel].some(box => !box.hidden && box.getClientRects().length);
    if (visible && memberPairing?.expiresAt > Date.now()) memberPoll = setTimeout(refreshMemberConnection, 2000);
  }
  function receiveMemberView(view) {
    if (!view?.member) return;
    const justPaired = view.member.paired && !memberStatus?.paired;
    if (memberStatus && memberStatus.paired !== view.member.paired) ++memberGeneration;
    memberStatus = view.member;
    if (memberStatus.paired) { memberPairing = null; copiedPairing = false; }
    else if (view.pairing) { memberPairing = view.pairing; copiedPairing = false; }
    drawMemberConnection();
    if (justPaired && services.documentOpen && docMemberPanel.isConnected) renderDocument();
  }
  async function refreshMemberConnection() {
    if (memberReading || memberBusy || document.hidden) return;
    memberReading = true;
    const version = memberGeneration;
    try {
      const view = await api.papers('view');
      if (version === memberGeneration) receiveMemberView(view);
    } catch { /* An outstanding pairing is checked again while its code is visible. */ }
    finally { memberReading = false; drawMemberConnection(); }
  }
  async function memberAction(action) {
    if (memberBusy) return;
    ++memberGeneration;
    memberBusy = true;
    drawMemberConnection();
    try {
      const view = await api.papers(action);
      if (action === 'member-disconnect') { memberPairing = null; copiedPairing = false; }
      receiveMemberView(view);
    } catch (error) { showToast(plainError(error)); }
    finally { memberBusy = false; drawMemberConnection(); }
  }
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden && memberPairing && [memberSettingsPanel, docMemberPanel].some(box => box.getClientRects().length))
      refreshMemberConnection();
    else drawMemberConnection();
  });
  function renderPapers(v, memberCurrent) {
    if (!v) return;
    $('papers-depth').value = v.depth || 'standard';
    $('papers-engine').value = v.engine || 'gemini-member';
    $('papers-engine-label').hidden = v.depth === 'quick';
    memberSettingsPanel.hidden = v.depth === 'quick' || $('papers-engine').value !== 'gemini-member';
    if (memberCurrent) receiveMemberView(v);
    const count = $('papers-count');
    count.replaceChildren(...v.counts.map(n => new Option(String(n), String(n))));
    count.value = String(v.count);
    $('papers-scholar').checked = v.scholar;
    $('papers-scholar-stopped').hidden = !v.scholarStopped;
    $('papers-scholar-stopped').textContent = v.scholarStopped ? '自动查 Google Scholar 已停用：' + v.scholarStopped + '。重新勾选上面这项即可恢复。' : '';
    $('papers-keys').replaceChildren(...Object.entries(PAPER_KEYS).filter(([id]) => !v.academic || id !== 'ieee').map(([id, [name, note]]) => {
      const row = el('div', 'row');
      if (v.keys[id]) row.append(el('span', '', name + '：已填钥匙'), button('删除钥匙', 'link', () => papersDo('key-remove', id)));
      else {
        const input = el('input'); input.type = 'password'; input.placeholder = name + ' 的钥匙（' + note + '）'; input.autocomplete = 'off';
        input.setAttribute('aria-label', name + ' 的钥匙');
        row.append(input, button('保存', 'link', () => { if (input.value.trim()) papersDo('key-save', id, input.value); }, !v.keychain));
      }
      return row;
    }));
    if (v.academic) window.ResearchDesign?.keys($('papers-keys'),v.academic,api,()=>papersDo('view'),v.keychain);
    if (Array.isArray(v.connectivity)) {
      $('papers-connectivity').replaceChildren(...v.connectivity.map(c => el('div', '', (c.ok ? '✓ ' : '✗ ') + c.name + ' · ' + (c.ok ? c.ms + 'ms' : (c.diagnosis?.label || '不可达')))));
    }
  }
  async function papersDo(action, value, key) {
    const version = memberGeneration;
    try {
      const view = await api.papers(action, value, key);
      renderPapers(view, version === memberGeneration && !memberBusy);
    } catch (error) { showToast(plainError(error)); }
  }
  $('papers-settings').addEventListener('toggle', () => { if ($('papers-settings').open) papersDo('view'); });
  $('papers-depth').onchange = e => papersDo('depth', e.target.value);
  $('papers-engine').onchange = e => papersDo('engine', e.target.value);
  $('papers-count').onchange = e => papersDo('count', Number(e.target.value));
  $('papers-scholar').onchange = e => papersDo('scholar', e.target.checked);
  if ($('papers-diagnose')) $('papers-diagnose').onclick = async () => {
    $('papers-connectivity').textContent = '正在检测各调研数据源连通性…';
    await papersDo('diagnose');
  };
  api.onCleaningChanged(v => { services.state.cleaner = v; renderCleaning(); loadProjects(); });
  function professionalOffer(id, pending) {
    const box = $(id);
    box.hidden = !pending;
    if (!pending) { box.replaceChildren(); return; }
    box.replaceChildren(el('span', null, '想自己定架构和接口、看详细的测试和改动吗？'),
      button('打开专业模式', 'link', () => setProfessional(null, true)),
      button('保持现在这样', 'link', () => setProfessional(null, false)));
  }
  async function setProfessional(floor, value) {
    try {
      services.state = await api.setProfessional(services.state.project.folder, floor, value);
      professionalOffer('professional-offer-chat', services.state.professional.pending);
      if (services.current) {
        await services.loadOutline();
        if (services.outlineState?.professionalMode && services.outlineState.latest && !services.outlineState.latest.outline.professional && !services.outlineState.running)
          await services.runPlanner('revise');
      }
    } catch (error) { showToast(plainError(error)); }
    renderProfessionalSettings();
  }
  function renderProfessionalSettings() {
    const box = $('professional-settings');
    box.hidden = !services.state.project;
    if (!services.state.project) return;
    const config = services.state.professional || {};
    const enabled = $('professional-enabled');
    enabled.checked = config.enabled === true;
    enabled.onchange = () => setProfessional(null, enabled.checked);
    const rows = (services.floorsData?.floors || []).map(f => {
      const label = el('label', 'row', f.name + ' ');
      const select = el('select');
      for (const [value, words] of [['inherit', '跟随项目'], ['on', '打开'], ['off', '关闭']]) select.add(new Option(words, value));
      const override = config.floors?.[f.id];
      select.value = override === undefined ? 'inherit' : override ? 'on' : 'off';
      select.onchange = () => setProfessional(f.id, select.value === 'inherit' ? null : select.value === 'on');
      label.append(select);
      return label;
    });
    $('professional-floors').replaceChildren(...rows);
  }
  function renderCost() {
    renderProfessionalSettings();
    renderCleaning();
    show(ui.costStep, true);
    renderBudget();
    if (!strict.disabled) {
      strict.checked = Boolean(services.state.blindReview?.strict);
      alwaysTwo.checked = Boolean(services.state.blindReview?.alwaysTwo);
    }
    if (counterexamplesOn && !counterexamplesOn.disabled) counterexamplesOn.checked = services.state.counterexamples !== false;
    const mode = pendingMode || services.state.dispatchMode || 'balanced';
    for (const radio of ui.dial.querySelectorAll('input')) radio.checked = radio.value === mode;
    ui.dialWords.textContent = DIAL_WORDS[mode];
    // 派活默认按公共评分表；你改过的那几类任务，按你的选择加权（model-choices.js）
    const choices = services.state.modelChoices || [];
    $('dispatch-links').replaceChildren(choices.length ? '你改过 ' + choices.length + ' 类活派给谁。' : '哪类活派给谁，照公共评分来。',
      services.link('排行榜 ›', () => { services.room.close(); openRanking(); }),
      ...(choices.length ? [services.link('Memory 里改回 ›', () => { services.room.close(); window.MemoryPage.open('personal', '.mem-who'); })] : []));
    const bill = services.state.bill;
    if (!bill || !bill.runs) {
      ui.bill.replaceChildren(el('div', 'bill-empty muted', '近 7 天还没有派过活。'));
      return;
    }
    const rows = [el('div', 'bill-head', '这周')];
    const money = el('div', 'bill-row');
    money.append(el('span', 'bill-label', '花了'), el('span', 'bill-value', bill.spent > 0 ? '约 ¥' + yuan(bill.spent) : '¥0'),
      el('span', 'bill-note', bill.subscriptions.length ? '另用了订阅额度：' + bill.subscriptions.map(s => s.name + ' ' + s.runs + ' 次').join('、') : '按量付费的部分'));
    rows.push(money);
    if (bill.saved > 0) {
      const saved = el('div', 'bill-row');
      saved.append(el('span', 'bill-label', '省了'), el('span', 'bill-value ok', '约 ¥' + yuan(bill.saved)), el('span', 'bill-note', '比全部交给最贵的模型'));
      rows.push(saved);
    }
    if (bill.best) {
      const best = el('div', 'bill-row');
      best.append(el('span', 'bill-label', '最稳'), el('span', 'bill-value', bill.best.name),
        el('span', 'bill-note', bill.best.modules + ' 个模块，' + bill.best.firstPass + '% 一次过审'));
      rows.push(best);
    }
    const kinds = (services.state.usageKinds || []).filter(k => k.counted);
    if (kinds.length) {
      const spent = el('details', 'bill-details');
      spent.append(el('summary', '', '这周哪类活最费 token'));
      for (const k of kinds) spent.append(el('p', '', k.kind + '：' + k.runs + ' 次，记到 ' + k.counted + ' 次共 ' + tokenWords(k.tokens) +
        '，平均每次 ' + tokenWords(Math.round(k.tokens / k.counted))));
      spent.append(el('p', 'muted', 'Claude 和 Codex 会报告每次用了多少 token，其他几家的程序暂时不报告，所以没算进来。'));
      rows.push(spent);
    }
    ui.bill.replaceChildren(...rows);
  }

  const scoreKind = kind => ({ ui: '界面', test: '测试', data: '数据', docs: '文档', chore: '杂活', logic: '功能', chapter: '论文章节', draft: '文稿',
    research: '实验方案', algorithm: '算法方案', execution: '照单执行', 'config-review': '实验改动', 'result-review': '实验结论' }[kind] || kind);
  function tokenWords(n) {
    return n >= 10000 ? (n / 10000).toFixed(n >= 100000 ? 0 : 1) + ' 万 token' : n + ' token';
  }

  function renderAll() {
    renderHeader();
    renderChoices();
    renderHelpers();
    renderCost();
    renderRoles();
    renderCustomRoles();
    if (services.state.project && !services.atHome && services.floorsView) renderFloors();
    // the home line under the question follows the AI list too: connecting one in the drawer (key saved, login done, picked)
    // only re-renders the drawer and the header, and 「先连上一个 AI」 stayed after the 3rd CartPole run had connected one
    if (services.atHome || !services.state.project) renderNudge();
    helpersDrawerSig = drawerSig();
  }

  // ---- ④ your team: the user's own roles (desktop/src/custom-roles.js, docs/desktop-roles.md) -------------------------------------
  // One picture of how a module goes (做规划 → 写代码 → 写完后补充 → 检查代码 → 再查一遍), with the user's roles as chips on the
  // jobs they are for. Without any role the two built-in jobs are still there, with the built-in requirements. One way in (导入角色…),
  // and one way to say where a role goes (the same row of job chips when importing, writing or changing a role).
  const STEP_NAMES = { plan: '规划', write: '执行', review: '复核', act: '做完后补充', check: '再查一遍' };
  const FLOW = ['plan', 'write', 'act', 'review', 'check'];
  const STEP_HINTS = { act: '执行后补充，可以改动这个模块的文件', check: '只读检查，有问题时说明需要改哪里' };
  let team = null;      // importing: {text} while writing, {busy}, or {drafts, by} to confirm
  let openRole = null;  // the role whose card is open under the picture

  function aiWords(job) {
    return job ? nameOf(job.provider) + '（' + (job.model === null ? '默认模型' : job.model) + '）' : '由做规划的 AI 分配';
  }
  // A role may be split among several AIs (custom-roles.js parts): who does one of its steps, and what that step is about.
  const roleAi = (r, step) => (r.parts && r.parts[step] && r.parts[step].ai) || r.ai || null;
  const roleTask = (r, step) => (r.parts && r.parts[step] && r.parts[step].task) || '';
  const extraOf = r => r.steps.find(s => STEP_HINTS[s]) || null;
  // the short name people know: ChatGPT for ChatGPT（Codex）, Gemini for Antigravity（Gemini）
  const shortAi = job => job.provider === 'antigravity' ? 'Gemini' : (nameOf(job.provider) || job.provider).replace(/（.*）/, '');
  const gapOf = (r, step) => (services.state.teamGaps || []).some(g => g.role === r.name && g.steps.includes(step));
  // The role's jobs, one line each: 做规划 · 设计前端 · Claude.
  function partList(r) {
    const list = el('div', 'role-parts');
    for (const step of r.steps) {
      const job = roleAi(r, step), task = roleTask(r, step);
      const row = el('div', 'role-part');
      row.dataset.step = step;
      const face = el('span', 'part-face');
      if (job) window.AiFace.fill(face, job.provider);
      row.append(face, el('span', 'pill role-step', STEP_NAMES[step]), el('span', 'part-task', task || r.summary),
        el('span', 'part-who' + (gapOf(r, step) ? ' gap' : ''), !job ? '自动安排' : gapOf(r, step) ? shortAi(job) + ' 没连上，先自动安排' : shortAi(job)));
      list.append(row);
    }
    return list;
  }

  // The job chips: any together, except 写完后补充 and 再查一遍 (a role does at most one of the two).
  function stepPicker(steps, onChange) {
    const row = el('div', 'step-pick');
    row.setAttribute('role', 'group');
    const draw = () => {
      for (const chip of row.children) chip.setAttribute('aria-pressed', String(steps.includes(chip.dataset.step)));
    };
    for (const step of FLOW) {
      const chip = el('button', 'step-chip' + (STEP_HINTS[step] ? ' extra' : ''), STEP_NAMES[step]);
      chip.type = 'button';
      chip.dataset.step = step;
      if (STEP_HINTS[step]) chip.title = STEP_HINTS[step];
      chip.addEventListener('click', () => {
        const on = steps.includes(step);
        const next = on ? steps.filter(s => s !== step) : STEP_HINTS[step] ? steps.filter(s => !STEP_HINTS[s]).concat(step) : steps.concat(step);
        steps.splice(0, steps.length, ...FLOW.filter(s => next.includes(s)));
        draw();
        onChange(steps);
      });
      row.append(chip);
    }
    draw();
    return row;
  }

  function renderCustomRoles() {
    show(ui.customStep, chosen().length > 0 || drawerStarters);   // a role can be picked before any AI is connected
    const roles = services.state.customRoles;
    if (openRole && !roles.some(r => r.id === openRole)) openRole = null;
    ui.teamFlow.replaceChildren(...FLOW.filter(step => !STEP_HINTS[step] || roles.some(r => r.steps.includes(step))).map((step, i) => {
      const station = el('div', 'station' + (STEP_HINTS[step] ? ' extra' : ''));
      station.dataset.step = step;
      if (i) station.append(el('span', 'flow-arrow', '→'));
      const body = el('div', 'station-body');
      body.append(el('div', 'station-name', STEP_NAMES[step]));
      const here = roles.filter(r => r.steps.includes(step));
      if (!here.length) body.append(el('div', 'station-default', step === 'plan' ? 'AI 自己判断' : '内置要求'));
      for (const r of here) {
        const used = step === 'plan' && services.state.planRole === r.id;
        const chip = el('button', 'role-chip' + (openRole === r.id ? ' open' : '') + (step === 'plan' && !used ? ' idle' : ''), r.name);
        chip.type = 'button';
        chip.dataset.role = r.id;
        chip.setAttribute('aria-expanded', String(openRole === r.id));
        if (used) chip.append(el('span', 'chip-mark', '在用'));
        chip.addEventListener('click', () => { openRole = openRole === r.id ? null : r.id; services.roleDraft = null; renderCustomRoles(); });
        body.append(chip);
      }
      station.append(body);
      return station;
    }));
    const role = roles.find(r => r.id === openRole);
    const card = Boolean(role) && !services.roleDraft && !team;   // one thing open at a time
    show(ui.roleDetail, card);
    ui.roleDetail.replaceChildren(...(card ? [roleCard(role)] : []));
    show(ui.customForm, Boolean(services.roleDraft));
    ui.customForm.replaceChildren(...(services.roleDraft ? [roleForm(services.roleDraft.draft, services.roleDraft.replaces)] : []));
    show(ui.teamBox, Boolean(team));
    if (team) ui.teamBox.replaceChildren(...teamParts());
    show(ui.customActions, !team && !services.roleDraft);
    show(ui.starterRoles, drawerStarters);
    if (drawerStarters) {
      ui.starterRoles.replaceChildren(el('div', 'tag', '常用角色（加进来以后就是你自己的，可以改）'), ...(services.state.starters || []).map(r => {
        const row = el('div', 'public-role');
        row.dataset.role = r.id;
        const text = el('div', 'who');
        text.append(el('span', 'name', r.name), ...(r.parts ? [el('div', 'sub', r.summary), partList(r)]
          : [...r.steps.map(step => el('span', 'pill role-step', STEP_NAMES[step])), el('div', 'sub', r.summary)]));
        row.append(text, r.mine ? el('span', 'note', '已在你的团队里') : button('加进团队', 'secondary small', () => addStarter(r)));
        return row;
      }), services.link('收起', () => { drawerStarters = false; renderCustomRoles(); }));
    }
    show(ui.publicRoles, Boolean(services.publicRoles));
    if (services.publicRoles) ui.publicRoles.replaceChildren(...publicRoleList());
  }

  // One role, opened from its chip: what it is, and what can be done with it.
  function roleCard(r) {
    const card = el('div', 'custom-role');
    card.dataset.role = r.id;
    const head = el('div', 'custom-role-head');
    head.append(el('span', 'name', r.name), ...(r.parts ? [] : r.steps.map(step => el('span', 'pill role-step', STEP_NAMES[step]))));
    const prompt = document.createElement('details');
    prompt.append(el('summary', null, '看看要求'), el('pre', 'tech-text', r.prompt));
    card.append(head, el('div', 'sub', r.summary));
    if (r.steps.includes('plan')) {
      const used = services.state.planRole === r.id;
      const row = el('div', 'plan-use');
      row.append(el('span', 'note', used ? '规划时按它的要求来做。' : '现在规划时没用它。'),
        services.link(used ? '规划时不用它' : '规划时用它', () => customAction(async () => { services.state = await api.setPlanRole(used ? null : r.id); })));
      card.append(row);
    }
    if (r.parts) card.append(partList(r));
    else if (r.ai) card.append(el('div', 'note', '固定由 ' + aiWords(r.ai) + ' 来做'));
    const actions = el('div', 'actions');
    actions.append(services.link('改', () => { services.roleDraft = { draft: services.clone(r), replaces: r.id }; renderCustomRoles(); }),
      services.link('导出', () => customAction(() => api.exportRole(r.id))),
      services.link('分享', () => shareRole(r.id)),
      services.link('删除', () => customAction(async () => { services.state = await api.removeRole(r.id); })));
    card.append(prompt, actions);
    if (roleShares.has(r.id)) card.append(roleShareBox(r.id));
    return card;
  }

  // ---- the team as a picture, outside the drawer --------------------------------------------------------------------------------
  // What each job does when no role is given (the app's built-in requirements), in the user's words.
  const BUILT_IN = { plan: '把需求拆成模块，写清每个模块怎么算做好', write: '按大纲写这个模块', review: '逐条对照验收标准检查，有问题就退回重写' };
  let teamFolded = remembered('team.folded', true);   // one line; 「看看团队」 said to the assistant opens it (2026-12-02: no 看看 button)

  // The main conversation: who is on the team and what each one is for, along the way a module goes. Shown once the user has a role.
  let teamCardSig = '';
  // Each duty and the seat jobs (floor-office.js) that fill it. On the research floor astra plans the experiments, Claude decides
  // the algorithm and code (2026-11-27, the user), the runner prepares them and another AI reviews.
  const FLOOR_DUTIES = {
    research: [['规划实验', ['规划']], ['算法设计', ['算法']], ['做实验', ['实验']], ['复核结果', ['点评', '检查']]],
    survey: [['确定调研方向', ['规划']], ['做调研', ['调研']], ['复核出处和结论', ['点评', '检查']]],
    writing: [['确定写作大纲', ['规划']], ['写论文', ['写论文']], ['复核引用和数据', ['点评', '检查']]],
    build: [['规划', ['规划']], ['执行', ['写']], ['复核', ['点评', '检查']]],
  };
  function teamFloors() {
    const floors = services.floorsData.floors || [], current = pickedFloor();
    if (current) return current.template === 'build' ? [] : [current];
    return floors.some(f => f.template !== 'build') ? floors : [];
  }
  function floorTeamWords(f) {
    const team = (f.rooms || []).flatMap(room => room.team || []);
    return (FLOOR_DUTIES[f.template] || FLOOR_DUTIES.build).map(([job, jobs]) => {
      const people = new Set(team.filter(t => jobs.includes(t.job)).map(shortAi));
      return [job, [...people].join('、')].filter(Boolean).join(' ');
    }).join(' · ');
  }
  function teamLine(roles) {
    const floors = services.state.project && !services.atHome ? teamFloors() : [];
    if (floors.length) return floors.length === 1 ? floorTeamWords(floors[0]) : floors.map(f => f.name).join(' → ');
    const who = [['plan', '规划'], ['write', '执行'], ['review', '复核']].map(([id, words]) => {
      const ai = setAi(id);
      return ai ? words + ' ' + shortAi({ provider: ai }) : null;
    }).filter(Boolean);
    const mine = roles.length ? ['角色 ' + roles.map(r => r.name).slice(0, 3).join('、') + (roles.length > 3 ? ' 等 ' + roles.length + ' 个' : '')] : [];
    return [...who, ...mine].join(' · ') || '规划 → 执行 → 复核';
  }
  function renderTeamCard() {
    const roles = services.state.customRoles || [];
    const rules = services.state.rules || [];
    show(ui.teamCard, Boolean(services.state.project));
    if (!services.state.project) { teamCardSig = ''; return; }
    const sig = JSON.stringify([
      services.state.project.folder, teamFolded, services.state.planRole, services.state.critics, services.state.rules, services.state.teamGaps, services.state.research,
      services.selectedFloor, (services.floorsData.floors || []).map(f => [f.id, f.name, f.template, (f.rooms || []).map(r => r.team)]),
      services.state.planningNow, services.state.critiquingNow, services.state.working, services.state.roles,
      (offices.get('chat') || {}).picked || null,
      (services.state.providers || []).map(p => [p.id, p.chosen, p.ready]),
      roles.map(r => [r.id, r.name, r.steps, r.ai, r.parts]),
    ]);
    if (sig === teamCardSig && ui.teamCard.childElementCount) return;
    teamCardSig = sig;
    const head = el('div', 'team-card-head');
    const openFold = () => { teamFolded = !teamFolded; remember('team.folded', teamFolded); renderTeamCard(); };
    // (2026-12-02) the one quiet line has no 「看看」 button: say 「看看团队」 to the assistant to open it
    if (teamFolded) {
      ui.teamCard.classList.add('folded');
      head.append(el('span', 'team-card-title', '你的团队'), el('span', 'note', teamLine(roles)));
      ui.teamCard.replaceChildren(head);
      return;
    }
    const floors = teamFloors(), customized = roles.length || rules.length;
    ui.teamCard.classList.remove('folded');
    head.append(el('span', 'team-card-title', '你的团队'));
    if (!floors.length) head.append(el('span', 'note', customized ? '规划定下目标，执行按大纲做，复核逐项检查'
      : '团队会自动分工。你也可以给某个岗位加上自己的要求。'));
    // roles are picked and kept in 设置 → 团队 only (2026-12-26): here is the way there
    if (customized) head.append(services.link('管理', () => openTeam()));
    else head.append(services.link('挑几个常用的', () => openTeam(true)));
    head.append(services.link('收拢', openFold));
    const parts = [head];
    if (floors.length) {
      for (const f of floors) {
        const line = el('div', 'team-rule-line');
        line.append(services.link(f.name, () => openFloorBoard(f.id)), el('span', 'note', floorTeamWords(f)));
        parts.push(line);
      }
      const floor = pickedFloor() || floors.find(f => f.template === 'research') || floors[0];
      const planner = floor.gate || (['research', 'survey'].includes(floor.template) ? services.state.research?.provider : setAi('plan'));
      parts.push(criticLine(planner));
    } else {
      const activity = chatActivity(), rooms = officeRooms(roles, activity), planner = rooms[0].planner;
      parts.push(officeView('chat', rooms, activity.working));
      if (customized) parts.push(el('div', 'office-legend', (planner?.name || '规划 AI') + ' 拆分模块、定验收标准。'
        + '大纲确认后，各模块按分工执行和复核。点小人可以看它负责什么。'));
      parts.push(criticLine(planner?.provider));
    }
    for (const g of services.state.teamGaps || []) parts.push(el('div', 'team-gap', g.text));
    if (rules.length) {
      const list = el('div', 'team-rule-line');
      list.append(el('span', 'map-step', '团队规矩（每个岗位都照做）'), ...rules.map(r => el('span', 'rule-chip', r)));
      parts.push(list);
    }
    ui.teamCard.replaceChildren(...parts);
  }

  // What the AIs are doing now, in any request: the steps running (by job) and whether a request is being planned.
  function chatActivity() {
    const working = [];
    for (const a of services.state.working || []) {
      const item = services.requestsById.get(a.request);
      for (const st of a.steps || []) working.push({ step: st.kind, provider: st.provider, key: a.request + ':' + st.module,
        text: '正在' + (st.kind === 'write' ? '写' : '检查') + '模块 ' + (st.module + 1) + (item ? '（' + item.text.slice(0, 16) + '）' : '') });
    }
    return { working, planning: (services.state.planningNow || []).length > 0, critiquing: (services.state.critiquingNow || []).map(c => c.provider) };
  }

  // ---- the 点评席 ------------------------------------------------------------------------------------------------------------------
  // In a room the lead AI does the job (it walks, asks, writes); AIs on the 点评席 look at what it made and say what they would change.
  // The planning room's 点评席: connected AIs the user seated there, never the planning AI itself.
  const autoCritics = planner => (services.state.critics || []).filter(id => id !== planner && services.state.providers.some(p => p.id === id && p.chosen && p.ready));
  function criticLine(planner) {
    const line = el('div', 'critic-line');
    const others = services.state.providers.filter(p => p.chosen && p.ready && p.id !== planner);
    line.append(el('span', 'map-step', '规划室点评席'));
    if (!others.length) {
      line.append(el('span', 'note', '连接第二家 AI 后，就能安排独立点评。'));
      return line;
    }
    const seated = new Set(autoCritics(planner));
    for (const p of others) {
      const chip = el('button', 'critic-chip' + (seated.has(p.id) ? ' on' : ''), (seated.has(p.id) ? '✓ ' : '＋ ') + shortAi({ provider: p.id }));
      chip.type = 'button';
      chip.dataset.id = p.id;
      chip.setAttribute('aria-pressed', String(seated.has(p.id)));
      chip.addEventListener('click', async () => {
        const next = new Set(services.state.critics || []);
        if (next.has(p.id)) next.delete(p.id); else next.add(p.id);
        try { services.state = await api.setCritics([...next]); } catch (error) { ui.error.textContent = plainError(error); }
        renderTeamCard();
      });
      line.append(chip);
    }
    line.append(el('span', 'note', seated.size ? '优先请选中的 AI 点评。' : '自动安排点评，也可以点选你信任的 AI。'));
    return line;
  }

  // ---- the office (office.js) -----------------------------------------------------------------------------------------------------
  // Each room is an office with its own name; the job it is for goes beside the name.
  const ROOM_NAMES = { plan: '规划室', write: '开发室', act: '补充工坊', review: '检查室', check: '复查室' };
  // Who does a job by default: the AI set for planning, writing or checking; the extra jobs (补充, 复查) go to another AI than the one
  // that writes (a second pair of eyes), the checking AI when it is another, else any other connected one.
  const setAi = id => { const r = (services.state.roles || []).find(x => x.id === id); return r && r.provider ? r.provider : null; };
  const defaultAi = step => {
    if (step !== 'act' && step !== 'check') return setAi({ plan: 'plan', write: 'write', review: 'review' }[step]);
    const writer = setAi('write'), checker = setAi('review');
    if (checker && checker !== writer) return checker;
    const other = services.state.providers.find(p => p.chosen && p.ready && p.id !== writer);
    return other ? other.id : writer || checker;
  };
  const strengthsOf = id => ((services.state.providers || []).find(p => p.id === id) || {}).strengths || '';
  // The rooms of the user's team: the planning room (the experts, the planning AI) and a room for each job that has someone in it.
  // activity: {working: [{step, provider, role?, text}], planning, marks: [{step, role?, provider, state, text}]}
  function officeRooms(roles, activity = {}) {
    const planRole = roles.find(r => r.id === services.state.planRole && r.steps.includes('plan'));
    const planFixed = planRole && roleAi(planRole, 'plan') && !gapOf(planRole, 'plan') ? roleAi(planRole, 'plan').provider : null;
    const plannerId = planFixed || defaultAi('plan');
    const rooms = [{ step: 'plan', name: ROOM_NAMES.plan, job: '做规划', walking: Boolean(activity.planning),
      figures: roles.filter(r => r.steps.includes('plan')).map(r => ({ key: r.id + ':plan', kind: 'person', name: r.name,
        duty: roleTask(r, 'plan') || r.summary, who: r.id === services.state.planRole ? '规划时给规划 AI 提要求' : '在团队里，现在规划时没用它' })),
      planner: plannerId ? { key: 'planner', kind: 'ai', provider: plannerId, name: shortAi({ provider: plannerId }),
        colour: services.AI_COLOURS[plannerId], duty: '写整份大纲：拆模块（前端、后端都在里面）、定验收标准、给每个模块派 AI 和角色',
        who: shortAi({ provider: plannerId }) + ' 担任' + (planRole ? '，照「' + planRole.name + '」的要求' : ''),
        state: activity.planning ? 'working' : null, recent: activity.planning ? '正在写大纲，边写边想要问你的问题' : '' } : null,
      // the 点评席: the AIs that give a second opinion on each outline (one room may have a lead and reviewers; docs/desktop-roles.md)
      critics: autoCritics(plannerId).map(provider => ({ key: 'critic:' + provider, kind: 'ai', seat: 'critic', provider,
        name: shortAi({ provider }), colour: services.AI_COLOURS[provider],
        duty: '点评：' + shortAi({ provider: plannerId }) + ' 每写完一版大纲，它马上看一遍，挑出问题和建议，你在大纲页一条条决定采不采纳',
        who: shortAi({ provider }) + ' 坐点评席（在团队卡片下面可以换人）',
        state: (activity.critiquing || []).includes(provider) ? 'working' : null,
        recent: (activity.critiquing || []).includes(provider) ? '正在给大纲挑毛病' : '' })) }];
    for (const step of FLOW.filter(x => x !== 'plan' && (!STEP_HINTS[x] || roles.some(r => r.steps.includes(x))))) {
      // the experts (roles) sit at desks; the room's AIs are drawn once each, however many experts they work for
      const here = roles.filter(r => r.steps.includes(step)).map(r => {
        const fixed = roleAi(r, step), gap = gapOf(r, step), provider = (fixed && !gap ? fixed.provider : null) || defaultAi(step);
        return { key: r.id + ':' + step, kind: 'person', provider, role: r.name, name: r.name,
          duty: roleTask(r, step) || r.summary,
          who: fixed ? (gap ? shortAi(fixed) + ' 还没连上，先由 ' + shortAi({ provider }) + ' 做' : shortAi(fixed) + ' 担任')
            : '规划时分给合适的 AI' + (provider ? '（平时是 ' + shortAi({ provider }) + '）' : '') };
      });
      const providers = [...new Set(here.map(f => f.provider).filter(Boolean))];
      if (!providers.length && defaultAi(step)) providers.push(defaultAi(step));
      const ais = providers.map(provider => {
        const mine = here.filter(f => f.provider === provider);
        return { key: step + ':' + provider, kind: 'ai', provider, name: shortAi({ provider }), colour: services.AI_COLOURS[provider],
          duty: mine.length ? '在' + ROOM_NAMES[step] + '按' + mine.map(f => '「' + f.name + '」').join('、') + '的要求' + STEP_NAMES[step]
            : '按内置要求' + STEP_NAMES[step] + '：' + (BUILT_IN[step] || ''),
          who: shortAi({ provider }) + (mine.length ? ' 担任' : ' 担任（可以按模块换）')
            + ((step === 'act' || step === 'check') && provider !== defaultAi('write') ? '；和写代码的不是同一家，换一双眼睛' : '') };
      });
      rooms.push({ step, name: ROOM_NAMES[step], job: STEP_NAMES[step], extra: Boolean(STEP_HINTS[step]), figures: here, ais });
    }
    // what is happening, drawn on the figures: the one doing it types; waiting for the user, a "!"; sent back, a red card
    // the state goes on the room's AI (it does the work); what happened is also noted on the expert it worked for
    const note = (f, text) => { f.recent = (f.recent ? f.recent.split('；') : []).concat(text).slice(-3).join('；'); };   // the last three things
    const place = (mark, state) => {   // a "!" or red card also remembers its module, so a click can open it
      const room = rooms.find(r => r.step === mark.step);
      if (!room || room.step === 'plan') return;
      const ai = room.ais.find(x => x.provider === mark.provider) || room.ais[0];
      const expert = mark.role && room.figures.find(x => x.role === mark.role);
      if (expert) note(expert, mark.text);
      if (!ai) return;
      if (state && (!ai.state || state === 'working' || (state === 'alert' && ai.state === 'red'))) {
        ai.state = state;
        if (mark.module !== undefined && state !== 'working') ai.module = mark.module;
      }
      note(ai, mark.text);
    };
    for (const m of activity.marks || []) place(m, m.state);
    for (const w of activity.working || []) place(w, 'working');
    return rooms;
  }

  // One office per place (the conversation, a request's page), kept while nothing changed, so a redraw never restarts what moves;
  // a module that went on to another room sends a paper plane there.
  const offices = new Map();   // place -> {key, node, picked, at: Map(module key -> room)}
  // hooks (a request's page): pick(figure or null) after a click, more(figure) the popover's extra lines.
  function officeView(place, rooms, moving, hooks = {}) {
    const seen = offices.get(place) || { key: '', node: null, picked: null, at: new Map() };
    const key = JSON.stringify([rooms, seen.picked, hooks.key || '']);
    const everyone = r => r.figures.concat(r.ais || [], r.planner ? [r.planner] : [], r.critics || []);
    const redraw = () => { seen.key = ''; place === 'chat' ? renderTeamCard() : renderWorkTeam(); };
    if (seen.key !== key || !seen.node) {
      const wrap = el('div', 'office-wrap');
      wrap.append(window.Office.render({ rooms, picked: seen.picked, picture: services.mascotPicture,
        onPick: k => {
          seen.picked = seen.picked === k ? null : k;
          if (hooks.pick) hooks.pick(seen.picked && rooms.flatMap(everyone).find(x => x.key === seen.picked) || null);
          redraw();
        } }));
      const f = seen.picked && rooms.flatMap(everyone).find(x => x.key === seen.picked);
      if (f) {
        const pop = el('div', 'office-pop');
        const head = el('div', 'office-pop-head');
        const where = rooms.find(r => everyone(r).includes(f)) || {};
        head.append(el('span', 'name', f.name), el('span', 'note', (where.name || '') + (where.job ? ' · ' + where.job : '')),
          services.link('关上', () => { seen.picked = null; if (hooks.pick) hooks.pick(null); redraw(); }));
        pop.append(head, el('div', 'member-duty', '负责：' + (f.duty || '')), el('div', 'note', '由谁来做：' + (f.who || '')),
          ...(f.kind === 'ai' && strengthsOf(f.provider) ? [el('div', 'note office-pop-strengths', '擅长：' + strengthsOf(f.provider))] : []),
          el('div', 'note', '最近：' + (f.recent || '没在做事')), ...(hooks.more ? hooks.more(f) : []));
        wrap.append(pop);
      } else if (seen.picked) { seen.picked = null; if (hooks.pick) hooks.pick(null); }
      seen.node = wrap;
      seen.key = key;
    }
    const next = new Map((moving || []).map(m => [m.key, m.step]));
    const office = seen.node.querySelector('.office');
    for (const [k, step] of next) {
      const before = seen.at.get(k);
      if (before && before !== step) requestAnimationFrame(() => window.Office.fly(office, before, step));
    }
    seen.at = next;
    offices.set(place, seen);
    return seen.node;
  }

  // A common role picked in 设置 → 团队 joins the team (it is then the user's own to change).
  async function addStarter(r) {
    try {
      const result = await api.saveRole({ name: r.name, summary: r.summary, steps: r.steps, prompt: r.prompt, ai: null, parts: r.parts || null }, null);
      services.state = result.state;
    } catch (error) { ui.error.textContent = plainError(error); }
    renderAll();
    renderHeader();
  }

  // ---- habits: something the user asked for again and again becomes a team rule with one click (desktop/src/habits.js) -----------
  function renderHabits() {
    const h = services.state.habit;
    for (const box of [ui.habitChat, ui.habitWork]) {
      show(box, Boolean(h));
      if (!h) { box.replaceChildren(); delete box.dataset.key; continue; }
      if (box.dataset.key === h.key) continue;   // keep what the user is typing
      box.dataset.key = h.key;
      const input = document.createElement('input');
      input.maxLength = 200;
      input.value = h.text;
      input.setAttribute('aria-label', '要记下的规矩');
      const message = el('div', 'error');
      const run = fn => async () => {
        try { services.state = await fn(); } catch (error) { message.textContent = plainError(error); return; }
        renderHeader();
        renderAll();
      };
      const row = el('div', 'actions');
      row.append(button('不用', 'secondary small', run(() => api.dismissHabit(h.key))),
        button('记进团队规矩', 'primary small', run(() => api.keepRule(input.value, h.key))));
      box.replaceChildren(el('div', 'habit-title', '你已经 ' + h.times + ' 次提到类似的要求'),
        el('div', 'habit-said', h.said.map(t => '“' + t + '”').join('  ')),
        el('div', 'note', '记进团队规矩，以后新的大纲里每个岗位都照这个做（可以先改改字）：'), input, row, message);
    }
  }

  // A request's page: who told whom what between modules.
  function renderWorkTeam() {
    const w = services.workState;
    const hasMessages = (w.messages || []).length > 0;
    const canSteer = !w.applied && (w.modules || []).length > 0;
    if (!hasMessages && !canSteer && !(w.contracts || []).length) { show(ui.workTeam, false); ui.workTeam.replaceChildren(); return; }
    const parts = [...((w.contracts || []).length ? [contractList(w)] : []), messageList(w.messages || [], null, canSteer ? w : null)];
    const hadFocus = document.activeElement && ui.workTeam.contains(document.activeElement)
      ? { key: document.activeElement.dataset && document.activeElement.dataset.draftKey,
        start: document.activeElement.selectionStart, end: document.activeElement.selectionEnd } : null;
    show(ui.workTeam, true);
    ui.workTeam.replaceChildren(...parts);
    if (hadFocus && hadFocus.key) {
      const next = ui.workTeam.querySelector('[data-draft-key="' + hadFocus.key + '"]');
      if (next) {
        next.focus();
        if (typeof hadFocus.start === 'number' && typeof next.setSelectionRange === 'function') {
          try { next.setSelectionRange(hadFocus.start, hadFocus.end); } catch { /* ignore */ }
        }
      }
    }
  }

  function jumpToModule(idx) {
    if (!services.workState || !services.workState.modules[idx]) return;
    services.pickModule(idx);
  }

  // Who told whom what (super_agent/local_work.py, work_messages): each message goes through the work ledger, which checks it, keeps
  // it and hands it to the other module's writer the next time it works. only: a module index, to list only what it sent or got.
  // 接口约定 (outline `contracts`, as their owners changed them since): what one module offers the others, fixed before they start.
  function contractList(w) {
    const box = el('div', 'talk contracts');
    const head = el('div', 'talk-head');
    head.append(el('div', 'tag', '接口约定'), el('span', 'note', '开工前定好，只有提供它的模块能改，改了会通知用到它的模块'));
    const names = Object.fromEntries((w.modules || []).filter(m => m.folder).map(m => [m.folder, m.name]));
    const list = el('ul', 'contract-list');
    for (const c of w.contracts) {
      const li = el('li', 'contract-item' + (c.version > 1 ? ' changed' : ''));
      const top = el('div', 'contract-top');
      top.append(el('span', 'contract-name', c.name), el('span', 'contract-version', '第 ' + c.version + ' 版'),
        el('span', 'contract-who', (names[c.owner] || c.owner) + ' 提供 → ' + c.users.map(u => names[u] || u).join('、')));
      const details = document.createElement('details');
      details.append(el('summary', null, c.version > 1 && c.why ? '改过：' + c.why : '看约定内容'), el('pre', 'contract-text', c.text));
      li.append(top, details);
      list.append(li);
    }
    box.append(head, list);
    return box;
  }

  const MESSAGE_WORDS = { inbox: '还没读', reopened: x => '「' + x.to_name + '」本来已经做好，为这条消息又改了一轮',
    over: x => '「' + x.to_name + '」被叫回改的次数到上限了，没再让它改，请你看一下' };
  let messagesOpen = false;
  const ROLE_WORDS = { review: ' 的检查员', check: ' 的检查岗位', contract: '（接口约定）' };
  function messageList(messages, only, steerWork = null) {
    const mine = only === null ? messages : messages.filter(x => x.from === only || x.to === only);
    const box = el('div', 'talk');
    if (only === null) {
      const head = el('div', 'talk-head');
      head.append(el('div', 'tag', '模块之间的消息'),
        el('span', 'note', mine.length ? mine.length + ' 条 · 经中台转交，对方正在干活就马上收到' : '经中台转交，对方正在干活就马上收到；你也可以中途给模块留句话'));
      if (services.current && services.workState && (services.workState.modules || []).length) {
        const title = String(services.current.title || services.current.text || services.workState.goal || '').slice(0, 40);
        const notes = async mode => {
          try {
            const done = await api.syncNotes(services.current.id, title, mode);
            if (done && done.vault) showToast('已同步 ' + done.count + ' 篇笔记到 ' + done.dir + '，之后每一步做完会自动更新');
            else if (done) showToast('不再自动同步，已写的笔记都还在');
            services.workState = await api.workState(services.current.id);
            renderWorkTeam();
          } catch (error) { showToast(plainError(error)); }
        };
        const syncBox = el('span', 'notes-sync');
        if (services.workState.notesVault) {
          syncBox.title = '同步到 ' + services.workState.notesVault + '：每一步做完自动更新；你在笔记「我的笔记」里写的不会被覆盖';
          syncBox.append(el('span', 'notes-on', '● 已同步到 Obsidian'), services.link('改位置', () => notes('again')), services.link('停止同步', () => notes('off')));
        } else {
          syncBox.append(services.link('同步到 Obsidian', () => notes('sync')));
          syncBox.title = '把模块、真实接口、接口约定和消息写成 Obsidian 笔记，之后自动跟着项目更新，方便以后接手维护';
        }
        head.append(syncBox);
      }
      box.append(head);
    }
    if (mine.length) {
      const list = el('ol', 'talk-list');
      const shown = only === null && !messagesOpen ? mine.slice(-4) : mine;
      const whoNode = (idx, label) => {
        if (typeof idx === 'number' && idx >= 0 && services.workState && services.workState.modules[idx]) {
          const b = el('button', 'talk-who-btn', label);
          b.type = 'button';
          b.title = '查看模块「' + label + '」';
          b.addEventListener('click', () => jumpToModule(idx));
          return b;
        }
        return el('span', 'talk-who', label);
      };
      for (const x of shown) {
        const li = el('li', 'talk-item' + (x.from < 0 ? ' from-user' : '') + (x.effect === 'over' ? ' over' : x.read ? ' read' : ''));
        li.dataset.id = String(x.number);
        const route = el('div', 'talk-route');
        route.append(whoNode(x.from, x.from_name + (ROLE_WORDS[x.role] || '')), el('span', 'talk-arrow', '→'), whoNode(x.to, x.to_name),
          ...(x.reply_to ? [el('span', 'talk-reply-to', '回复 #' + x.reply_to)] : []), el('span', 'talk-when', '#' + x.number + ' · ' + services.clock(x.sent_at)));
        const st = x.to < 0 ? '给你的回复' : x.effect === 'over' ? MESSAGE_WORDS.over(x) : x.read ? '已读' + (x.effect === 'reopened' ? ' · ' + MESSAGE_WORDS.reopened(x) : '')
          : x.effect === 'reopened' ? MESSAGE_WORDS.reopened(x) : x.seen ? '对方正在干活，已经看到' : MESSAGE_WORDS.inbox;
        const stateRow = el('div', 'talk-state', st);
        if (steerWork && services.current && x.from >= 0) {
          const answer = el('button', 'talk-answer', '回复');
          answer.type = 'button';
          answer.addEventListener('click', () => {
            talkDraft.reply = x.number;
            talkDraft.to = String(x.from);
            renderWorkTeam();
            const box = ui.workTeam.querySelector('[data-draft-key="talk-input"]');
            if (box) box.focus();
          });
          stateRow.append(answer);
        }
        li.append(route, el('div', 'talk-text', x.text), stateRow);
        list.append(li);
      }
      box.append(list);
      if (only === null && mine.length > 4) {
        box.append(services.link(messagesOpen ? '只看最近 4 条' : '看全部 ' + mine.length + ' 条', () => { messagesOpen = !messagesOpen; renderWorkTeam(); }));
      }
    }
    if (only === null && steerWork && services.current) {
      const form = el('form', 'talk-compose');
      const target = document.createElement('select');
      target.setAttribute('aria-label', '发给哪个模块');
      const unfinished = steerWork.modules.filter(m => !m.done);
      if (unfinished.length) target.append(new Option('发给：所有未完成模块', 'all'));
      for (const m of steerWork.modules) {
        target.append(new Option('发给：模块 ' + (m.index + 1) + ' ' + m.name + (m.done ? '（已完成）' : ''), String(m.index)));
      }
      if ([...target.options].some(o => o.value === talkDraft.to)) target.value = talkDraft.to;
      else if (target.options.length) { target.value = target.options[0].value; talkDraft.to = target.value; }
      target.addEventListener('change', () => { talkDraft.to = target.value; });
      const input = document.createElement('input');
      input.type = 'text';
      input.maxLength = 300;
      input.placeholder = talkDraft.reply ? '回复 #' + talkDraft.reply + '…' : '中途给模块补充一句（经中台转交，对方正在干活就马上收到）…';
      input.value = talkDraft.text;
      input.dataset.draftKey = 'talk-input';
      input.addEventListener('input', () => { talkDraft.text = input.value; sendBtn.disabled = !input.value.trim(); err.textContent = ''; });
      const sendBtn = el('button', 'secondary small', '转告模块');
      sendBtn.type = 'submit';
      sendBtn.disabled = !input.value.trim();
      const err = el('span', 'error');
      err.setAttribute('role', 'alert');
      form.addEventListener('submit', async event => {
        event.preventDefault();
        const text = input.value.trim();
        if (!text || !services.current) return;
        sendBtn.disabled = true;
        err.textContent = '';
        const to = target.value === 'all' ? null : Number(target.value);
        try {
          const sent = await api.sendModuleMessage(services.current.id, to, text, talkDraft.reply);
          talkDraft.text = '';
          talkDraft.reply = null;
          services.workState = await api.workState(services.current.id);
          services.renderOutline();
          // 一条需求只做一件事：超出这条需求的话没有转告模块，交给了项目总管另开（request-scope.js）
          const off = sent && sent.spunOff;
          if (off) showToast(off.proposed ? '这句不属于这条需求，没有转告模块；已放进项目总管的建议清单，勾上就另开一条'
            : '这句不属于这条需求，没有转告模块；项目总管已另开一条新需求' + (off.created?.title ? '「' + off.created.title + '」' : ''));
          else showToast(to === null ? '已转告所有未完成模块' : '已转告模块「' + services.workState.modules[to].name + '」');
        } catch (error) {
          err.textContent = plainError(error);
          sendBtn.disabled = false;
        }
      });
      const controls = el('div', 'talk-compose-row');
      if (talkDraft.reply) {
        const chip = el('button', 'talk-reply-chip', '回复 #' + talkDraft.reply + ' ×');
        chip.type = 'button';
        chip.title = '不回复了，改成新消息';
        chip.addEventListener('click', () => { talkDraft.reply = null; renderWorkTeam(); });
        controls.append(chip);
      }
      controls.append(target, sendBtn);
      form.append(input, controls, err);
      box.append(form);
    }
    return box;
  }

  function stepOutcome(st) {
    const words = services.STEP_WORDS[st.kind === 'write' ? 'write' : 'review'];
    return words[String(st.outcome)] || '做完了';
  }

  // ---- importing: pasted text or files; role files are read directly, anything else the planning AI sorts into jobs -------------
  function teamParts() {
    if (team.busy) return [el('div', 'note', '正在请做规划的 AI 读你的提示词，放到合适的岗位上……通常一两分钟。')];
    if (!team.drafts) {
      const text = document.createElement('textarea');
      text.rows = 7;
      text.maxLength = 200000;
      text.placeholder = '把你给 AI 写的提示词粘贴在这里，一段或一整套都行。也可以直接选文件。';
      text.value = team.text || '';
      const run = async pasted => {
        team = { busy: true };
        renderCustomRoles();
        try {
          const result = await api.importTeam(pasted);
          team = result ? { drafts: result.roles.map(d => ({ ...d, steps: [...d.steps] })), by: result.by } : { text: pasted || '' };
          if (team.drafts && !team.drafts.length) { team = { text: pasted || '' }; ui.customError.textContent = '没有从里面读出角色。'; }
        } catch (error) { team = { text: pasted || '' }; ui.customError.textContent = plainError(error); }
        renderCustomRoles();
      };
      const go = button('整理', 'primary small', () => run(text.value), !text.value.trim());
      text.addEventListener('input', () => { team.text = text.value; go.disabled = !text.value.trim(); });
      const row = el('div', 'actions');
      row.append(button('取消', 'secondary small', () => { team = null; ui.customError.textContent = ''; renderCustomRoles(); }),
        button('选择文件…', 'secondary small', () => run(null)), go);
      return [el('div', 'tag', '导入角色'), text, row];
    }
    const count = () => team.drafts.filter(d => d.steps.length).length;
    const save = button('', 'primary small', () => customAction(async () => {
      for (const d of team.drafts.filter(x => x.steps.length && !x.saved)) {
        const result = await api.saveRole({ name: d.name, summary: d.summary, prompt: d.prompt, steps: d.steps, ai: d.ai || null, parts: d.parts || null }, null);
        services.state = result.state;
        d.saved = true;
      }
      team = null;
    }));
    const label = () => {
      const n = count();
      save.textContent = n ? '保存 ' + n + ' 个角色' : '一个都不要';
      save.disabled = !n;
    };
    label();
    const n = team.drafts.length;
    const out = [el('div', 'tag', (team.by ? team.by + ' 整理出 ' : '读出了 ') + n + ' 个角色，看看岗位放得对不对')];
    team.drafts.forEach((d, i) => {
      const box = el('div', 'team-draft' + (d.steps.length ? '' : ' skipped'));
      box.dataset.index = String(i);
      const head = el('div', 'team-head');
      head.append(el('span', 'name', d.name), el('span', 'sub', d.summary));
      const pick = stepPicker(d.steps, steps => { box.classList.toggle('skipped', !steps.length); label(); });
      const prompt = document.createElement('textarea');
      prompt.rows = 5;
      prompt.maxLength = 4000;
      prompt.value = d.prompt;
      prompt.addEventListener('input', () => { d.prompt = prompt.value; });
      const details = document.createElement('details');
      details.append(el('summary', null, '看看要求' + (d.why ? '，为什么放在这里' : '')), ...(d.why ? [el('div', 'note', d.why)] : []), prompt);
      box.append(head, pick, details);
      out.push(box);
    });
    const row = el('div', 'actions');
    row.append(el('span', 'muted', '不想要的，把岗位都点掉就行。'),
      button('取消', 'secondary small', () => { team = null; renderCustomRoles(); }), save);
    out.push(row);
    return out;
  }

  // 分享到愚公 (share-offers.js): made ready in the background, then the card above the chat box asks once.
  async function shareRole(id) {
    await shareInto(roleShares, id, () => api.shareRole(id), renderCustomRoles);
  }
  async function shareInto(map, key, send, redraw) {
    map.set(key, { busy: true });
    redraw();
    try {
      const result = await send();
      if (result.url || result.held) map.set(key, result); else map.delete(key);   // 这次不了: back to the button
    } catch (error) { map.set(key, { error: plainError(error) }); }
    redraw();
  }
  function shareStatus(st, close, again) {
    const box = el('div', 'share');
    if (st.busy) box.append(el('div', 'note', '正在去掉隐私、写好说明，好了会出一张卡请你点一下'));
    else if (st.url) box.append(el('div', 'note', '已交给愚公，收录了告诉你'), services.link('看看这份分享', () => api.openLink(st.url)));
    else {
      box.append(el('div', 'error', st.held ? '先没有分享：' + st.held : st.error));
      if (/登录 GitHub/.test(st.error || '')) box.append(button('登录 GitHub', 'secondary small', () => services.openGithub()));
      box.append(services.link('再试一次', again), services.link('关闭', close));
    }
    return box;
  }
  function roleShareBox(id) {
    return shareStatus(roleShares.get(id), () => { roleShares.delete(id); renderCustomRoles(); }, () => shareRole(id));
  }

  function submissionNotes(info) {
    const details = document.createElement('details');
    details.append(el('summary', null, 'AI 填写的分享说明（会一起公开）'),
      el('div', 'note', '提交类型：' + ({ module: '模块', role: '角色 / 专家', lesson: '经验' })[info.type]),
      el('pre', 'tech-text', '解决了什么问题：\n' + info.problem + '\n\n怎么复现解决过程：\n' + info.reproduction));
    return details;
  }
  async function loadPublicLibrary() {
    const [directory, feedback] = await Promise.allSettled([api.publicLibrary(), api.publicShares()]);
    if (directory.status === 'rejected') throw directory.reason;
    return { ...directory.value, feedback };
  }

  // The roles other people shared: add one to yours (it is then yours to change; it never fixes an AI).
  function publicRoleList() {
    const out = [el('div', 'tag', '公共库里的角色（别人分享的，仓库主人审核过）')];
    if (services.publicRoles.error) out.push(el('div', 'vague', services.publicRoles.error + '（显示的是上次下载的）'));
    if (!services.publicRoles.roles.length) out.push(el('div', 'muted', '公共库里还没有角色。'));
    for (const r of services.publicRoles.roles) {
      const row = el('div', 'public-role');
      row.dataset.role = r.id;
      const text = el('div', 'who');
      text.append(el('span', 'name', r.name), ...r.steps.map(step => el('span', 'pill role-step', STEP_NAMES[step])), el('div', 'sub', r.summary));
      row.append(text, r.mine ? el('span', 'note', '已在你的团队里')
        : button('加到我的团队', 'secondary small', () => customAction(async () => {
          services.state = await api.adoptRole(r.id);
          services.publicRoles = await loadPublicLibrary();
        })));
      out.push(row);
    }
    out.push(el('div', 'tag', '公共模块'));
    if (!services.publicRoles.modules.length) out.push(el('div', 'muted', '还没有收录模块。'));
    for (const entry of services.publicRoles.modules) out.push(el('div', 'note', entry.name + ' · ' + entry.summary));
    out.push(el('div', 'muted', '相关模块会在规划时供 AI 参考。'));
    out.push(el('div', 'tag', '公共经验'));
    if (!services.publicRoles.lessons.length) out.push(el('div', 'muted', '还没有收录经验。'));
    for (const entry of services.publicRoles.lessons) {
      const row = el('div', 'public-role');
      row.append(el('div', 'name', entry.name), el('div', 'sub', entry.summary), button('阅读', 'secondary small', async () => {
        try {
          const lesson = await api.publicLesson(entry.id);
          row.replaceChildren(el('div', 'name', entry.name), el('pre', 'tech-text', lesson.text), submissionNotes(lesson.submission));
        } catch (error) { showToast(plainError(error)); }
      }));
      out.push(row);
    }
    out.push(el('div', 'tag', '我的分享与反馈'));
    if (services.publicRoles.feedback.status === 'rejected') out.push(el('div', 'error', '分享反馈没读到：' + plainError(services.publicRoles.feedback.reason)));
    else {
      if (!services.publicRoles.feedback.value.length) out.push(el('div', 'muted', '还没有提交过分享。'));
      for (const entry of services.publicRoles.feedback.value) {
        const row = el('div', 'public-role');
        row.append(el('div', 'note', entry.message), services.link('查看合并请求', () => api.openLink(entry.url)));
        if (entry.repair) row.append(submissionNotes(entry.repair), button('补齐并重新提交', 'secondary small', () => customAction(async () => {
          await api.retryShare(entry.url);
          services.publicRoles = await loadPublicLibrary();
        })));
        out.push(row);
      }
    }
    out.push(button('刷新目录与反馈', 'secondary small', () => customAction(async () => { services.publicRoles = await loadPublicLibrary(); })));
    out.push(services.link('收起', () => { services.publicRoles = null; renderCustomRoles(); }));
    return out;
  }

  async function customAction(fn) {
    ui.customError.textContent = '';
    try {
      await fn();
      renderAll();
    } catch (error) {
      ui.customError.textContent = plainError(error);
    }
  }

  // Writing or changing one role: a name, the jobs, the requirements. The one-line description and a fixed AI are optional.
  function roleForm(draft, replaces) {
    const box = el('div', 'role-form');
    const field = (label, control) => { const wrap = el('label', 'model-pick'); wrap.append(el('span', 'sub', label), control); return wrap; };
    const name = document.createElement('input');
    name.maxLength = 60;
    name.value = draft.name || '';
    name.placeholder = '例如：前端设计师';
    const steps = [...(draft.steps || [])];
    const prompt = document.createElement('textarea');
    prompt.rows = 7;
    prompt.maxLength = 4000;
    prompt.value = draft.prompt || '';
    prompt.placeholder = '你的要求，比如：\n页面要符合无障碍标准（WCAG AA）；\n按钮文字至少 16px；\n配色只用品牌色和灰色。';
    const summary = document.createElement('input');
    summary.maxLength = 300;
    summary.value = draft.summary || '';
    summary.placeholder = '不写就用要求的第一句';
    // 分工: each job of the role can go to its own AI (自动 = the planning AI chooses), with a few words on what that job is about.
    const split = {};
    for (const step of steps) split[step] = { task: roleTask(draft, step), ai: roleAi(draft, step) };
    const aiChoices = services.agentList.length ? services.agentList : chosen().map(p => ({ id: p.id, name: p.name, models: [{ model: null, label: '默认模型' }] }));
    const partsBox = el('div', 'part-rows');
    const drawParts = () => {
      partsBox.replaceChildren(...steps.map(step => {
        const part = split[step] || (split[step] = { task: '', ai: null });
        const row = el('div', 'part-row');
        row.dataset.step = step;
        const who = document.createElement('select');
        who.setAttribute('aria-label', STEP_NAMES[step] + '由谁来做');
        who.append(new Option('自动安排', ''));
        for (const a of aiChoices) for (const m of a.models) who.append(new Option(a.name.replace(/（.*）/, '') + (m.model ? '（' + m.label + '）' : ''), a.id + '|' + (m.model || '')));
        if (part.ai) {
          const value = part.ai.provider + '|' + (part.ai.model || '');
          if (![...who.options].some(o => o.value === value)) who.append(new Option(aiWords(part.ai), value));
          who.value = value;
        }
        who.addEventListener('change', () => {
          const [provider, model] = who.value ? who.value.split('|') : [];
          part.ai = provider ? { provider, model: model || null } : null;
        });
        const task = document.createElement('input');
        task.maxLength = 80;
        task.value = part.task;
        task.placeholder = '负责什么（可不写），例如：审核前端';
        task.setAttribute('aria-label', STEP_NAMES[step] + '负责什么');
        task.addEventListener('input', () => { part.task = task.value; });
        row.append(el('span', 'pill role-step', STEP_NAMES[step]), task, who);
        return row;
      }));
    };
    drawParts();
    const more = document.createElement('details');
    more.className = 'more';
    more.append(el('summary', null, '更多设置'), field('一句话说明（做规划的 AI 看这句来挑角色）', summary));
    const read = () => {
      const parts = {};
      for (const step of steps) if (split[step]) parts[step] = { task: split[step].task, ai: split[step].ai };
      return { name: name.value, summary: summary.value, prompt: prompt.value, steps, ai: null, parts };
    };
    const save = el('button', 'primary small', '保存');
    save.addEventListener('click', () => customAction(async () => {
      const result = await api.saveRole(read(), replaces);
      services.state = result.state;
      services.roleDraft = null;
      openRole = result.saved.id;
    }));
    const cancel = el('button', 'secondary small', '取消');
    cancel.addEventListener('click', () => { services.roleDraft = null; ui.customError.textContent = ''; renderCustomRoles(); });
    const actions = el('div', 'actions');
    actions.append(cancel, save);
    const jobs = el('div', 'model-pick');
    jobs.append(el('span', 'sub', '放在哪个岗位'), stepPicker(steps, drawParts));
    const crew = el('div', 'model-pick');
    crew.append(el('span', 'sub', '分工（每个岗位可以交给不同的 AI，不选就自动安排）'), partsBox);
    box.append(field('名称', name), jobs, crew, field('要求', prompt), more, actions);
    return box;
  }

  ui.customNew.addEventListener('click', () => {
    services.roleDraft = { draft: { name: '', summary: '', steps: ['write'], prompt: '', ai: null }, replaces: null };
    services.publicRoles = null;
    renderCustomRoles();
  });
  ui.teamImport.addEventListener('click', () => { team = { text: '' }; services.roleDraft = null; ui.customError.textContent = ''; renderCustomRoles(); });
  let drawerStarters = false;
  async function openTeam(starters = false) {
    if (starters || !chosen().length) { drawerStarters = true; renderCustomRoles(); }   // before any AI is connected 团队 has only the common roles to show
    await openPart('custom-roles-step');
  }
  ui.customStarters.addEventListener('click', () => { drawerStarters = !drawerStarters; renderCustomRoles(); });
  ui.customPublic.addEventListener('click', () => customAction(async () => { services.publicRoles = await loadPublicLibrary(); }));

  // ---- who does a module ---------------------------------------------------------------------------------------------------
  // The model and how hard it thinks, as the app knows it (model-info.js): "Opus · 思考强度 高"; Codex's default is named.
  function modelLabel(providerId, model) {
    const agent = services.agentList.find(a => a.id === providerId);
    const option = agent && agent.models.find(m => m.model === (model === undefined ? null : model));
    if (option && option.detail) return option.detail;
    if (model === null || model === undefined) return '默认模型';
    return option ? option.label.replace(/（.*）$/, '') : model;
  }

  // who writes a module: an ordinary one Claude thinks about at medium (providers.workEffort), unless 质量优先 is on
  function writerLabel(m) {
    const job = m.dispatch.write, said = whoLabel(job);
    return job.provider === 'claude' && job.model !== 'haiku' && (m.difficulty || m.level) !== 'hard' && services.state.dispatchMode !== 'quality' ? said.replace('思考强度 高', '思考强度 中') : said;
  }
  const effortOf = words => ({ 低: 1, 中: 2, 高: 3, 很高: 4, 最高: 4 })[(/思考强度 ([^）· ]+)/.exec(words) || [])[1]] || 0;
  function whoLabel(job) { return nameOf(job.provider) + '（' + modelLabel(job.provider, job.model) + '）'; }

  let helpersOpenSeq = 0;
  let helpersDrawerSig = '';
  function drawerSig() {
    return JSON.stringify([
      services.editing, services.detected, [...updating.entries()],
      (services.state.providers || []).map(p => [p.id, p.chosen, p.ready]),
      services.state.roles, services.state.recommendation, services.state.keychain, services.state.usage, services.state.budget,
      services.state.customRoles, services.state.planRole, services.state.rules, services.state.teamGaps,
    ]);
  }
  function renderDrawer(force = false) {
    const sig = drawerSig();
    if (!force && sig === helpersDrawerSig && ui.list.childElementCount) return;
    helpersDrawerSig = sig;
    renderChoices();
    renderHelpers();
    renderRoles();
    renderCustomRoles();
  }
  async function loadHelpers() {
    const seq = ++helpersOpenSeq;
    const discardDraft = providerEdits.size > 0;
    providerEdits.clear();
    renderDrawer(discardDraft);
    services.loadingProviderChoices = api.state().then(fresh => {
      if (seq === helpersOpenSeq && !ui.settings.hidden) services.state = fresh;
    });
    const [, updateList] = await Promise.all([services.loadingProviderChoices, api.listUpdates(), afterMotion(ui.settings, 360)]);
    if (seq !== helpersOpenSeq || ui.settings.hidden) return;
    updating.clear();
    for (const u of updateList) updating.set(u.id, u);
    renderDrawer();
    if (chosen().length) {
      const before = JSON.stringify(services.detected), found = await lookForPrograms();
      if (!found || seq !== helpersOpenSeq || ui.settings.hidden) return;
      if (JSON.stringify(found) !== before) {
        helpersDrawerSig = '';
        renderHelpers();
      }
    }
  }


  // 花销：the river picture first (quota-river.js), from the quota rings, the island and the budget warning
  async function openCosts() {
    await openSettings();
    services.room.go('cost-step');
  }
  // Read again when the page opens and when something it shows changed while it is open; the rivers flow into their new shape.
  let river = null, riverSeq = 0, riverSoon = 0;
  const readRiver = () => api.quotaMap().catch(() => null);
  async function loadRiver(reading = readRiver()) {
    const box = $('quota-river'), seq = ++riverSeq;
    const map = await reading;
    if (seq !== riverSeq || !map) return;
    if (river?.isConnected && window.QuotaRiver.update(river, map)) return;
    river = window.QuotaRiver.render(map, {
      onOpen: ({ project, request }) => { const p = services.projectsCache.find(x => x.cityId === project); if (p) { services.room.close(); goTo(p.folder, request); } },
      onAi: () => services.room.go('helpers'),
    });
    box.replaceChildren(river || el('p', 'muted', '接上 AI、做过活以后，这里会画出各家还剩多少额度、花在了哪。'));
  }
  function riverChanged() {
    clearTimeout(riverSoon);
    if (services.room.isOpen && river) riverSoon = setTimeout(() => { if (services.room.isOpen) loadRiver(); }, 1500);
  }
  async function openHelpers() {
    services.room.open('helpers');   // opening the page loads every part (openRoom); asked for again, this part is read afresh
    await (services.roomLoading || loadHelpers());
  }

  // ---- updating several AI programs at once (updates.js in the main process) -----------------------------------------------------
  // Each install or update runs on its own, three at a time; its row shows the step it is at, a bar, and how it ended. The raw output
  // is folded under "看过程".
  const updating = new Map();   // provider id -> { status, kind, from, to, step, percent, text, slow, tail }

  async function startUpdates(ids) {
    await closeTerminal();
    applyUpdates(await api.startUpdates(ids));
  }

  function updateTrack(u) {
    const box = el('div', 'update-track is-' + u.status + (u.slow ? ' is-slow' : ''));
    box.dataset.status = u.status;
    const head = el('div', 'track-head');
    head.append(el('span', 'track-text', trackText(u)));
    if (u.from && u.to && u.status !== 'done') head.append(el('span', 'track-versions', u.from + ' → ' + u.to));
    const bar = el('div', 'track-bar');
    const fill = el('div', 'track-fill');
    fill.style.width = Math.max(0, Math.min(100, u.percent || 0)) + '%';
    bar.append(fill);
    box.append(head);
    if (u.status !== 'cancelled') box.append(bar);
    const foot = el('div', 'track-foot');
    if (u.tail && u.tail.length) {
      const log = document.createElement('details');
      log.className = 'track-log';
      log.open = openLogs.has(u.id);
      log.addEventListener('toggle', () => { if (log.open) openLogs.add(u.id); else openLogs.delete(u.id); });
      const pre = el('pre', '', u.tail.join('\n'));
      log.append(el('summary', '', '看过程'), pre);
      requestAnimationFrame(() => { pre.scrollTop = pre.scrollHeight; });
      foot.append(log);
    }
    if (foot.childNodes.length) box.append(foot);
    return box;
  }
  const openLogs = new Set();
  const trackText = u => (u.status === 'done' ? '✓ ' : u.status === 'failed' ? '✗ ' : '') + (u.text || '');

  // The line above the list: one button for every update there is, then how the batch is going, then how it ended.
  function renderUpdateAll(list) {
    const items = list.map(p => updating.get(p.id)).filter(Boolean);
    const going = items.filter(u => u.status === 'queued' || u.status === 'running');
    const blocked = Boolean(services.detected) && !services.detected.npm;
    const old = services.detected ? list.filter(p => { const s = statusOf(p); return s.outdated && !s.busy && !(blocked && p.needsNpm !== false); }) : [];
    const broken = services.detected ? list.filter(p => { const s = statusOf(p); return s.broken && !s.busy && !(blocked && p.needsNpm !== false); }) : [];
    const box = ui.updateAll;
    if (going.length) {
      const running = going.filter(u => u.status === 'running').length;
      const waiting = going.length - running;
      const done = items.filter(u => u.status === 'done').length;
      box.replaceChildren(el('span', 'update-all-text', '正在更新 ' + running + ' 个' + (waiting ? '，还有 ' + waiting + ' 个在排队' : '') +
        (done ? '，已好 ' + done + ' 个' : '') + '。关掉这个面板没关系，但先别退出软件，不然程序可能只装一半、打不开。'));
    } else if (items.length) {
      const done = items.filter(u => u.status === 'done').length;
      const failed = items.filter(u => u.status === 'failed').length;
      const text = failed ? (done ? done + ' 个更新好了，' : '') + failed + ' 个没成功，原因写在下面。' : (items.length > 1 ? '全部 ' + done + ' 个都更新好了。' : '更新好了。');
      const again = items.filter(u => u.status === 'failed').map(u => u.id);
      box.replaceChildren(el('span', 'update-all-text', text));
      if (again.length > 1) box.append(button('全部重试', 'secondary', () => startUpdates(again)));
      box.append(button('知道了', 'link', async () => applyUpdates(await api.clearUpdates())));
      box.classList.toggle('bad', failed > 0);
    } else if (broken.length) {
      box.replaceChildren(el('span', 'update-all-text', broken.map(p => p.name).join('、') + ' 打不开了：程序没装完整，多半是上次更新被打断。'),
        button(broken.length > 1 ? '全部重装' : '一键重装', 'primary', () => startUpdates(broken.map(p => p.id))));
      box.classList.add('bad');
    } else if (old.length >= 2) {
      box.replaceChildren(el('span', 'update-all-text', old.length + ' 个 AI 有新版本：' + old.map(p => p.name).join('、')),
        button('全部更新', 'primary', () => startUpdates(old.map(p => p.id))));
    } else {
      box.replaceChildren();
    }
    if ((!items.length && !broken.length) || going.length) box.classList.remove('bad');
    show(box, box.childNodes.length > 0);
  }

  // A change from the main process: a step or a percentage is drawn in place (nothing re-plays); when one ends, the programs are
  // looked for again and the list is drawn anew.
  let redetecting = null;
  function applyUpdates(list) {
    const before = new Map(updating);
    updating.clear();
    for (const u of list) updating.set(u.id, u);
    const ended = list.some(u => ['done', 'failed', 'cancelled'].includes(u.status) && (!before.get(u.id) || before.get(u.id).status !== u.status));
    const shape = u => u ? u.status + '|' + Boolean(u.tail && u.tail.length) : '';
    const sameShape = list.length === before.size && list.every(u => shape(before.get(u.id)) === shape(u));
    if (ended) {
      if (!redetecting) redetecting = lookForPrograms().finally(() => { redetecting = null; renderHelpers(); });
      return;
    }
    if (!sameShape || ui.settings.hidden) { if (!ui.settings.hidden) renderHelpers(); return; }
    for (const u of list) patchTrack(u);
    renderUpdateAll(chosen());
  }

  function patchTrack(u) {
    const row = ui.list.querySelector('.helper[data-id="' + u.id + '"]');
    const old = row && row.querySelector('.update-track');
    if (!old) return;
    old.classList.toggle('is-slow', Boolean(u.slow));
    old.querySelector('.track-text').textContent = trackText(u);
    const fill = old.querySelector('.track-fill');
    if (fill) fill.style.width = Math.max(0, Math.min(100, u.percent || 0)) + '%';
    const versions = old.querySelector('.track-versions');
    if (!versions && u.from && u.to) old.querySelector('.track-head').append(el('span', 'track-versions', u.from + ' → ' + u.to));
    const pre = old.querySelector('.track-log pre');
    if (pre && u.tail) { pre.textContent = u.tail.join('\n'); pre.scrollTop = pre.scrollHeight; }
  }
  api.onUpdates(applyUpdates);
  api.onOpenHelpers(() => { closeOver(); openHelpers(); });
  // A run found an AI whose program cannot start: its card says so (and work goes to another AI meanwhile).
  // One changed because the quota will not last (quota-plan.js) opens the picture that shows it.
  api.onAiNotice((words, open, tone) => window.Isle.say($('isle'), { text: words, tone: tone || 'swap', keep: true, ...(open === 'quota' ? { onOpen: openCosts } : {}) }));
  api.onProvidersBroken(async () => {
    services.state = await api.state();
    renderHeader();
    if (services.atHome || !services.state.project) renderNudge();
    if (!ui.settings.hidden) { await lookForPrograms(); renderHelpers(); }
  });   // the app asked at start to put a broken AI program back

  // ---- terminal --------------------------------------------------------------------------------------------------------------
  async function openTerminal(p, kind) {
    await closeTerminal();
    show(ui.box, true);
    ui.tip.textContent = kind === 'install' || kind === 'update'
      ? (kind === 'update' ? '正在更新到最新版本' : '正在安装') + '，下面会显示过程。完成后这个窗口会提示结束。'
      : p.method === 'apikey'
        ? '这是通用编程助手 OpenCode，已经用你保存的 ' + p.name + ' Key 打开。第一次用时可以在里面选模型。'
        : '在下面的窗口里按提示登录 ' + p.name + '（可能会打开浏览器）。登录好了，点“我已登录好了”。';
    show(ui.done, kind === 'connect' && p.method === 'login');
    show(ui.progress, false);
    show(ui.bar, false);
    ui.closeTerminal.textContent = kind === 'install' || kind === 'update' ? '取消' : '关闭这个窗口';
    services.term = new window.Terminal({ cursorBlink: true, fontSize: 13, theme: { background: '#111111' } });
    services.fit = new window.FitAddon.FitAddon();
    services.term.loadAddon(services.fit);
    services.term.open(ui.screen);
    ui.box.scrollIntoView({ block: 'end' });
    services.fit.fit();
    services.terminalFor = { provider: p, kind };
    try {
      services.terminalId = await api.openTerminal(p.id, kind, services.term.cols, services.term.rows);
    } catch (error) {
      services.term.write(plainError(error) + '\r\n');
      return;
    }
    services.term.onData(data => { if (services.terminalId !== null) api.input(services.terminalId, data); });
    services.term.onResize(({ cols, rows }) => { if (services.terminalId !== null) api.resize(services.terminalId, cols, rows); });
    services.term.focus();
  }

  async function closeTerminal() {
    const was = services.terminalFor;
    if (services.terminalId !== null) await api.closeTerminal(services.terminalId);
    services.terminalId = null;
    services.terminalFor = null;
    if (services.term) services.term.dispose();
    services.term = null;
    show(ui.progress, false);
    show(ui.bar, false);
    show(ui.box, false);
    if (services.githubLoginWatch) githubLoggedIn();
    if (was && was.kind === 'connect' && (was.provider.id === 'claude' || was.provider.id === 'codex')) {
      services.state = await api.state();
      renderAll();
    }
    if (was && was.kind === 'connect' && was.provider.id !== 'github') await mendAfter('login');
  }

  api.onTerminalData(({ id, data }) => { if (id === services.terminalId && services.term) services.term.write(data); });
  // How far an install or update has come, and a warning when it is slow or still (progress.js).
  api.onTerminalProgress(({ id, level, text, percent }) => {
    if (id !== services.terminalId) return;
    ui.progress.textContent = text;
    ui.progress.className = level === 'ok' || level === 'done' ? 'muted' : 'warning';
    show(ui.progress, true);
    // A bar that fills when the total is known; otherwise a moving one (a <progress> without a value).
    if (level === 'done') ui.bar.value = 100;
    else if (typeof percent === 'number') ui.bar.value = percent;
    else ui.bar.removeAttribute('value');
    ui.bar.dataset.level = level;
    show(ui.bar, true);
  });
  api.onTerminalExit(async ({ id }) => {
    const exitedFor = services.terminalFor;
    if (exitedFor && exitedFor.provider.id === 'github') githubLoggedIn();
    if (id !== services.terminalId || !services.term) return;
    services.terminalId = null;
    services.term.write('\r\n\x1b[90m（这个窗口里的程序已经结束了，可以关闭）\x1b[0m\r\n');
    if (exitedFor && (exitedFor.kind === 'install' || exitedFor.kind === 'update')) {
      await lookForPrograms();
      renderHelpers();
      await mendAfter('install');
    } else if (exitedFor && exitedFor.kind === 'connect' && (exitedFor.provider.id === 'claude' || exitedFor.provider.id === 'codex')) {
      services.state = await api.state();
      renderHelpers();
      renderHeader();
      refreshRings();
    }
  });
  let fitRaf = 0;
  window.addEventListener('resize', () => {
    if (!services.fit || fitRaf) return;
    fitRaf = requestAnimationFrame(() => { fitRaf = 0; if (services.fit) services.fit.fit(); });
  });

  ui.done.addEventListener('click', async () => {
    if (!services.terminalFor) return;
    services.state = await api.setConnected(services.terminalFor.provider.id, true);
    await closeTerminal();
    renderAll();
  });
  ui.closeTerminal.addEventListener('click', closeTerminal);
  ui.connectNow.addEventListener('click', openHelpers);

  return { renderHabits, renderTeamCard, button, openHelpers, openTeam, jumpToModule, openCosts, renderProfessionalSettings,
    get teamFolded() { return teamFolded; }, set teamFolded(value) { teamFolded = value; }, docMemberPanel,
    renderMemberPanel, refreshMemberConnection, refreshRings, loadHelpers, get river() { return river; },
    set river(value) { river = value; }, readRiver, loadRiver, directPanel, directKey,
    get helpersOpenSeq() { return helpersOpenSeq; }, set helpersOpenSeq(value) { helpersOpenSeq = value; },
    closeTerminal, papersDo, renderCost, renderRoles, professionalOffer, effortOf, modelLabel, extraOf, roleTask,
    whoLabel, roleAi, aiWords, STEP_NAMES, writerLabel, scoreKind, renderWorkTeam, strengthsOf, autoCritics,
    messageList, shareInto, shareStatus, openTerminal, riverChanged, shortAi, partList, liveQuota, LIVE_QUOTA,
    renderRings, startUpdates };
} });

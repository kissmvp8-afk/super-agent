'use strict';
// 只读代码与改动对比弹窗：行号、轻量语法高亮、多文件切换、复制与外部编辑器打开。

window.createCodeViewer = function ({ $, el, show, glide, api, plainError, showToast, getCurrentId }) {
  const code = {
    view: $('code-view'), part: $('code-part'), file: $('code-file'), body: $('code-body'), error: $('code-error'),
    tabCode: $('code-tab-code'), tabDiff: $('code-tab-diff'), editor: $('code-editor'), close: $('code-close'),
    subbar: $('code-subbar'), files: $('code-files'), stats: $('code-stats'), copy: $('code-copy'),
  };
  let codeOpen = null;
  let codeMode = 'code';
  let searchQuery = '';
  let onlyChanges = false;
  let hunkIndex = -1;
  let hunkRows = [];
  let toolsBar = null;
  let searchInput = null;
  let searchCount = null;
  let onlyBtn = null;
  let navCount = null;
  let prevBtn = null;
  let nextBtn = null;
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;
  const KEYWORDS = new Set((
    'const let var function return if else for while do switch case break continue new class extends import '
    + 'export from default async await try catch finally throw typeof instanceof in of this null undefined true false def lambda '
    + 'elif pass None True False self with as yield not and or is public private static void int string bool'
  ).split(' '));

  function ensureTools() {
    if (toolsBar || !code.body || !code.body.parentElement) return;
    toolsBar = el('div', 'cv-tools');
    toolsBar.style.cssText = 'display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 12px;border-bottom:1px solid var(--line);background:color-mix(in srgb, var(--panel) 85%, transparent);';
    searchInput = document.createElement('input');
    searchInput.type = 'search';
    searchInput.className = 'cv-search';
    searchInput.placeholder = '搜索文件或内容…';
    searchInput.setAttribute('aria-label', '搜索文件或内容');
    searchInput.style.cssText = 'flex:1 1 160px;min-width:120px;padding:4px 10px;border-radius:var(--r-pill);border:1px solid var(--line);background:var(--bg, var(--panel));color:var(--text);font-size:var(--fs-xs);';
    searchCount = el('span', 'cv-match-count muted', '');
    searchCount.style.cssText = 'font-size:var(--fs-2xs);font-variant-numeric:tabular-nums;white-space:nowrap;';
    onlyBtn = el('button', 'cv-btn cv-only-diff', '仅看变更');
    onlyBtn.type = 'button';
    onlyBtn.setAttribute('aria-pressed', 'false');
    onlyBtn.style.cssText = 'padding:3px 10px;border-radius:var(--r-pill);border:1px solid var(--line);background:transparent;color:var(--text);font-size:var(--fs-xs);cursor:pointer;white-space:nowrap;';
    prevBtn = el('button', 'cv-btn cv-hunk-prev', '上一个改动');
    prevBtn.type = 'button';
    prevBtn.title = '上一个改动 (p)';
    prevBtn.style.cssText = onlyBtn.style.cssText;
    nextBtn = el('button', 'cv-btn cv-hunk-next', '下一个改动');
    nextBtn.type = 'button';
    nextBtn.title = '下一个改动 (n)';
    nextBtn.style.cssText = onlyBtn.style.cssText;
    navCount = el('span', 'cv-hunk-pos muted', '');
    navCount.style.cssText = searchCount.style.cssText;
    searchInput.addEventListener('input', () => {
      searchQuery = searchInput.value.trim();
      if (codeOpen) {
        renderCodeSubbar(codeOpen.mod, codeOpen.file);
        renderCode(codeMode);
      }
    });
    onlyBtn.addEventListener('click', () => {
      onlyChanges = !onlyChanges;
      onlyBtn.setAttribute('aria-pressed', String(onlyChanges));
      onlyBtn.classList.toggle('on', onlyChanges);
      if (codeOpen) renderCode(onlyChanges ? 'diff' : codeMode);
    });
    prevBtn.addEventListener('click', () => jumpHunk(-1));
    nextBtn.addEventListener('click', () => jumpHunk(1));
    toolsBar.append(searchInput, searchCount, onlyBtn, prevBtn, navCount, nextBtn);
    code.body.parentElement.insertBefore(toolsBar, code.body);
  }

  function jumpHunk(step) {
    if (!hunkRows.length) return;
    hunkIndex = hunkIndex < 0 ? 0 : (hunkIndex + step + hunkRows.length) % hunkRows.length;
    const row = hunkRows[hunkIndex];
    if (navCount) navCount.textContent = (hunkIndex + 1) + ' / ' + hunkRows.length;
    row.scrollIntoView({ block: 'center', behavior: calm() ? 'auto' : 'smooth' });
    if (!calm() && row.animate) {
      row.animate([
        { boxShadow: 'inset 0 0 0 2px var(--gold, #b88a44)' },
        { boxShadow: 'inset 0 0 0 0 transparent' },
      ], { duration: 750, easing: 'ease-out' });
    }
  }

  function colour(line) {
    const out = [];
    const re = /(\/\/.*$|#.*$|\/\*.*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`)|(\b\d+(?:\.\d+)?\b)|([A-Za-z_$][\w$]*)/g;
    let last = 0;
    let match;
    while ((match = re.exec(line))) {
      if (match.index > last) out.push(document.createTextNode(line.slice(last, match.index)));
      const [text, comment, string, number, word] = match;
      if (comment) out.push(el('span', 'tok-comment', text));
      else if (string) out.push(el('span', 'tok-string', text));
      else if (number) out.push(el('span', 'tok-number', text));
      else if (word && KEYWORDS.has(word)) out.push(el('span', 'tok-keyword', text));
      else out.push(document.createTextNode(text));
      last = match.index + text.length;
    }
    if (last < line.length) out.push(document.createTextNode(line.slice(last)));
    return out;
  }

  function diffCounts(diff) {
    let added = 0, removed = 0;
    for (const line of String(diff || '').split('\n')) {
      if (line.startsWith('+') && !line.startsWith('+++')) added++;
      else if (line.startsWith('-') && !line.startsWith('---')) removed++;
    }
    return { added, removed };
  }

  function renderCodeSubbar(m, activeFile) {
    if (!code.subbar) return;
    ensureTools();
    const entries = [];
    const seen = new Set();
    for (const p of (m && m.parts) || []) {
      if (seen.has(p.file)) continue;
      seen.add(p.file);
      entries.push({ file: p.file, part: p });
    }
    for (const f of (m && m.files) || []) {
      if (seen.has(f)) continue;
      seen.add(f);
      entries.push({ file: f, part: { name: f.split('/').pop(), file: f, start: 1, end: 0 } });
    }
    const q = searchQuery.toLowerCase();
    const filtered = q ? entries.filter(e => e.file.toLowerCase().includes(q) || e.file === activeFile) : entries;
    const counts = codeOpen ? diffCounts(codeOpen.diff) : { added: 0, removed: 0 };
    const total = counts.added + counts.removed;
    const hasStats = total > 0;
    show(code.subbar, entries.length > 1 || hasStats);
    code.files.replaceChildren(...filtered.map(entry => {
      const b = el('button', 'code-file-btn' + (entry.file === activeFile ? ' on' : ''), entry.file.split('/').pop());
      b.type = 'button';
      b.title = entry.file;
      b.addEventListener('click', () => openCode(m, entry.part, codeOpen.request));
      return b;
    }));
    const stats = [];
    if (counts.added) stats.push(el('span', 'stat-add', '+' + counts.added));
    if (counts.removed) stats.push(el('span', 'stat-del', '-' + counts.removed));
    if (total > 0) {
      const bar = el('span', 'cv-ratio');
      bar.style.cssText = 'display:inline-flex;width:44px;height:6px;border-radius:3px;overflow:hidden;vertical-align:middle;margin-left:6px;background:color-mix(in srgb,var(--text) 10%,transparent);';
      const addBar = el('i', 'cv-ratio-add');
      addBar.style.cssText = 'display:block;height:100%;background:var(--ok,#2e7d32);width:' + Math.round(100 * counts.added / total) + '%;';
      const delBar = el('i', 'cv-ratio-del');
      delBar.style.cssText = 'display:block;height:100%;background:var(--bad,#c62828);width:' + Math.round(100 * counts.removed / total) + '%;';
      bar.append(addBar, delBar);
      bar.title = '新增 ' + counts.added + ' 行 / 删除 ' + counts.removed + ' 行';
      stats.push(bar);
    }
    code.stats.replaceChildren(...stats);
  }

  function renderCode(mode) {
    ensureTools();
    const v = codeOpen;
    codeMode = mode;
    code.tabCode.classList.toggle('on', mode === 'code');
    code.tabDiff.classList.toggle('on', mode === 'diff');
    if (onlyBtn) {
      const isOnly = mode === 'diff' && onlyChanges;
      onlyBtn.setAttribute('aria-pressed', String(isOnly));
      onlyBtn.classList.toggle('on', isOnly);
    }
    const table = el('div', 'code-lines');
    const frag = document.createDocumentFragment();
    const q = searchQuery.toLowerCase();
    let mark = null;
    let matches = 0;
    hunkRows = [];
    hunkIndex = -1;
    if (mode === 'code') {
      v.text.split('\n').forEach((line, i) => {
        const n = i + 1;
        const hit = q && line.toLowerCase().includes(q);
        if (hit) matches++;
        const row = el('div', 'code-line' + (v.part.end >= v.part.start && n >= v.part.start && n <= v.part.end ? ' marked' : '') + (hit ? ' cv-hit' : ''));
        if (hit) {
          row.style.background = 'color-mix(in srgb, var(--gold, #b88a44) 18%, transparent)';
          hunkRows.push(row);
        }
        row.dataset.line = String(n);
        const text = el('span', 'code-text');
        text.append(...colour(line));
        row.append(el('span', 'code-no', String(n)), text);
        frag.append(row);
        if (n === v.part.start && v.part.end >= v.part.start) mark = row;
      });
    } else {
      const raw = v.diff ? v.diff.split('\n').filter(l => !/^(diff --git|index |--- |\+\+\+ )/.test(l)) : ['（这个模块没有改动这个文件）'];
      const lines = onlyChanges ? raw.filter(l => l.startsWith('+') || l.startsWith('-') || l.startsWith('@@')) : raw;
      let prevChanged = false;
      for (const line of lines.length ? lines : ['（没有可显示的变更行）']) {
        const kind = line.startsWith('+') ? ' added' : line.startsWith('-') ? ' removed' : line.startsWith('@@') ? ' hunk' : '';
        const isChanged = kind === ' added' || kind === ' removed';
        const hit = q && line.toLowerCase().includes(q);
        if (hit) matches++;
        const row = el('div', 'code-line' + kind + (hit ? ' cv-hit' : ''));
        if (hit) row.style.outline = '1px solid var(--gold, #b88a44)';
        if (kind === ' hunk' || (isChanged && !prevChanged)) hunkRows.push(row);
        prevChanged = isChanged;
        row.append(el('span', 'code-text', line));
        frag.append(row);
      }
    }
    if (searchCount) searchCount.textContent = q ? (matches ? matches + ' 处匹配' : '无匹配') : '';
    const hasNav = hunkRows.length > 0;
    if (prevBtn) prevBtn.disabled = !hasNav;
    if (nextBtn) nextBtn.disabled = !hasNav;
    if (navCount) navCount.textContent = hasNav ? '0 / ' + hunkRows.length : '';
    table.append(frag);
    code.body.replaceChildren(table);
    if (mark && !q) mark.scrollIntoView({ block: 'center' });
    else if (q && hunkRows[0]) hunkRows[0].scrollIntoView({ block: 'center' });
  }

  async function openCode(m, p, request = getCurrentId()) {
    ensureTools();
    glide(code.view, true);
    code.error.textContent = '';
    code.part.textContent = p.name;
    code.file.textContent = p.end >= p.start ? p.file + ' · 第 ' + p.start + '–' + p.end + ' 行' : p.file;
    code.body.replaceChildren(el('div', 'note', '正在读取……'));
    try {
      const v = await api.viewCode(request, m.index, p.file);
      codeOpen = { ...v, request, part: p, module: m.index, mod: m };
      renderCodeSubbar(m, p.file);
      renderCode('code');
    } catch (error) {
      codeOpen = null;
      if (code.subbar) show(code.subbar, false);
      code.body.replaceChildren();
      code.error.textContent = plainError(error);
    }
  }

  code.tabCode.addEventListener('click', () => { onlyChanges = false; if (codeOpen) renderCode('code'); });
  code.tabDiff.addEventListener('click', () => { if (codeOpen) renderCode('diff'); });
  code.close.addEventListener('click', () => { glide(code.view, false); codeOpen = null; });
  code.view.addEventListener('click', event => {
    if (event.target !== code.view) return;
    glide(code.view, false);
    codeOpen = null;
  });
  document.addEventListener('keydown', e => {
    if (!codeOpen || code.view.hidden) return;
    const tag = e.target && e.target.tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || e.metaKey || e.ctrlKey || e.altKey) return;
    if (e.key === 'n') { e.preventDefault(); jumpHunk(1); }
    else if (e.key === 'p') { e.preventDefault(); jumpHunk(-1); }
  });
  if (code.copy) {
    let copyTimer = 0;
    const baseCopyLabel = code.copy.textContent || '复制';
    code.copy.addEventListener('click', async () => {
      if (!codeOpen) return;
      const payload = codeMode === 'diff' ? (codeOpen.diff || '') : (codeOpen.text || '');
      try {
        await navigator.clipboard.writeText(payload);
        showToast(codeMode === 'diff' ? '已复制这次改动的内容' : '已复制代码到剪贴板');
        code.copy.textContent = '已复制 ✓';
        if (!calm() && code.copy.animate) {
          code.copy.animate([
            { transform: 'scale(.92)' },
            { transform: 'scale(1.06)' },
            { transform: 'scale(1)' },
          ], { duration: 280, easing: 'cubic-bezier(.34,1.56,.64,1)' });
        }
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { code.copy.textContent = baseCopyLabel; }, 1600);
      } catch {
        showToast('没能复制到剪贴板');
      }
    });
  }
  code.editor.addEventListener('click', async () => {
    if (!codeOpen) return;
    try { await api.openInEditor(codeOpen.request, codeOpen.module, codeOpen.file, codeOpen.part.start); }
    catch (error) { code.error.textContent = plainError(error); }
  });

  return { code, openCode };
};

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
  const KEYWORDS = new Set((
    'const let var function return if else for while do switch case break continue new class extends import '
    + 'export from default async await try catch finally throw typeof instanceof in of this null undefined true false def lambda '
    + 'elif pass None True False self with as yield not and or is public private static void int string bool'
  ).split(' '));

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
    const counts = codeOpen ? diffCounts(codeOpen.diff) : { added: 0, removed: 0 };
    const hasStats = counts.added > 0 || counts.removed > 0;
    show(code.subbar, entries.length > 1 || hasStats);
    code.files.replaceChildren(...entries.map(entry => {
      const b = el('button', 'code-file-btn' + (entry.file === activeFile ? ' on' : ''), entry.file.split('/').pop());
      b.type = 'button';
      b.title = entry.file;
      b.addEventListener('click', () => openCode(m, entry.part));
      return b;
    }));
    const stats = [];
    if (counts.added) stats.push(el('span', 'stat-add', '+' + counts.added));
    if (counts.removed) stats.push(el('span', 'stat-del', '-' + counts.removed));
    code.stats.replaceChildren(...stats);
  }

  function renderCode(mode) {
    const v = codeOpen;
    codeMode = mode;
    code.tabCode.classList.toggle('on', mode === 'code');
    code.tabDiff.classList.toggle('on', mode === 'diff');
    const table = el('div', 'code-lines');
    const frag = document.createDocumentFragment();
    let mark = null;
    if (mode === 'code') {
      v.text.split('\n').forEach((line, i) => {
        const n = i + 1;
        const row = el('div', 'code-line' + (v.part.end >= v.part.start && n >= v.part.start && n <= v.part.end ? ' marked' : ''));
        row.dataset.line = String(n);
        const text = el('span', 'code-text');
        text.append(...colour(line));
        row.append(el('span', 'code-no', String(n)), text);
        frag.append(row);
        if (n === v.part.start && v.part.end >= v.part.start) mark = row;
      });
    } else {
      const lines = v.diff ? v.diff.split('\n').filter(l => !/^(diff --git|index |--- |\+\+\+ )/.test(l)) : ['（这个模块没有改动这个文件）'];
      for (const line of lines) {
        const kind = line.startsWith('+') ? ' added' : line.startsWith('-') ? ' removed' : line.startsWith('@@') ? ' hunk' : '';
        const row = el('div', 'code-line' + kind);
        row.append(el('span', 'code-text', line));
        frag.append(row);
      }
    }
    table.append(frag);
    code.body.replaceChildren(table);
    if (mark) mark.scrollIntoView({ block: 'center' });
  }

  async function openCode(m, p) {
    glide(code.view, true);
    code.error.textContent = '';
    code.part.textContent = p.name;
    code.file.textContent = p.end >= p.start ? p.file + ' · 第 ' + p.start + '–' + p.end + ' 行' : p.file;
    code.body.replaceChildren(el('div', 'note', '正在读取……'));
    try {
      const v = await api.viewCode(getCurrentId(), m.index, p.file);
      codeOpen = { ...v, part: p, module: m.index, mod: m };
      renderCodeSubbar(m, p.file);
      renderCode('code');
    } catch (error) {
      codeOpen = null;
      if (code.subbar) show(code.subbar, false);
      code.body.replaceChildren();
      code.error.textContent = plainError(error);
    }
  }

  code.tabCode.addEventListener('click', () => { if (codeOpen) renderCode('code'); });
  code.tabDiff.addEventListener('click', () => { if (codeOpen) renderCode('diff'); });
  code.close.addEventListener('click', () => { glide(code.view, false); codeOpen = null; });
  code.view.addEventListener('click', event => {
    if (event.target !== code.view) return;
    glide(code.view, false);
    codeOpen = null;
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
        clearTimeout(copyTimer);
        copyTimer = setTimeout(() => { code.copy.textContent = baseCopyLabel; }, 1600);
      } catch {
        showToast('没能复制到剪贴板');
      }
    });
  }
  code.editor.addEventListener('click', async () => {
    if (!codeOpen) return;
    try { await api.openInEditor(getCurrentId(), codeOpen.module, codeOpen.file, codeOpen.part.start); }
    catch (error) { code.error.textContent = plainError(error); }
  });

  return { code, openCode };
};

'use strict';
// Both screens render the reviewed module from the same read-only report.
window.ProfessionalView = (() => {
  const fields = { architecture: '架构', interfaces: '接口', data: '数据结构', stack: '技术选型' };
  function node(tag, text) {
    const item = document.createElement(tag);
    if (text) item.textContent = text;
    return item;
  }
  function report(value, { part, index, openPr, read } = {}) {
    const section = node('section');
    section.className = 'professional-report';
    section.append(node('p', value.summary), node('h3', '专业汇报'));
    const rows = [['改动文件', value.files?.join('\n') || '没有可展示的文件改动'],
      ['新增接口', value.added], ['改动接口', value.changed], ['删除接口', value.removed],
      ['测试已覆盖', value.covered], ['尚未覆盖', value.uncovered]];
    if (value.automated) rows.push(['软件实际运行的检查', value.automated]);
    for (const [name, text] of rows) section.append(node('strong', name), node('p', text));
    const patch = node('details');
    patch.className = 'professional-diff';
    const tools = node('div');
    tools.className = 'professional-diff-tools';
    const wrapBtn = node('button', '自动换行');
    wrapBtn.type = 'button';
    wrapBtn.className = 'link';
    wrapBtn.setAttribute('aria-pressed', 'false');
    wrapBtn.onclick = () => {
      const wrapped = patch.classList.toggle('wrap');
      wrapBtn.setAttribute('aria-pressed', String(wrapped));
      wrapBtn.textContent = wrapped ? '横向滚动' : '自动换行';
    };
    tools.append(wrapBtn);
    patch.append(node('summary', value.shortened ? '查看 diff（部分文件过大）' : '查看 diff'), tools,
      node('pre', value.diff || '没有文本改动'));
    if (value.next) {
      const more = node('button', '继续查看 diff');
      more.type = 'button'; more.className = 'link';
      Object.assign(more.dataset, { patch: part, index, revision: value.revision, offset: value.next });
      if (read) more.onclick = () => nextPart(more, read);
      patch.append(more);
    }
    section.append(patch);
    if (value.pr && /^https:\/\/github\.com\/[\w-]+\/[\w.-]+\/pull\/\d+$/.test(value.pr)) {
      const link = node('a', '查看 GitHub PR');
      link.href = value.pr;
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      if (openPr) link.onclick = ev => { ev.preventDefault(); openPr(); };
      section.append(link);
    }
    return section;
  }
  async function nextPart(button, read) {
    if (button.disabled) return;
    const row = button.dataset;
    button.disabled = true;
    try {
      const page = await read(row.patch, Number(row.index), row.revision, Number(row.offset));
      button.parentNode.querySelector('pre').append(document.createTextNode(page.diff));
      if (!page.next) button.remove();
      else { row.offset = page.next; button.textContent = '继续查看 diff'; }
    } catch {
      button.textContent = '暂时读不到，点此重试';
    } finally { button.disabled = false; }
  }
  function label(source, approved) {
    return source === 'user' ? '你定的' : approved ? 'AI 定的，已确认' : 'AI 定的，等你确认';
  }
  return { fields, label, report, nextPart };
})();

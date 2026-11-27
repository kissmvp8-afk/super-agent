'use strict';
// Shared by the paired phone and desktop. Opening the box is always a read-only action.
window.IdeaBox = function ({ scope, call, resume, planted, selected = null }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'city-dialog idea-box';
  document.body.append(dialog);
  const node = (tag, text) => {
    const e = document.createElement(tag);
    e.textContent = text;
    return e;
  };
  const button = (title, fn) => {
    const b = node('button', title);
    b.type = 'button';
    b.onclick = async () => {
      b.disabled = true;
      error.textContent = '';
      try {
        await fn();
      } catch (err) {
        error.textContent = err.message;
      } finally {
        b.disabled = false;
      }
    };
    return b;
  };
  const title = node('h2', scope ? '项目灵感角' : '灵感箱');
  const list = Object.assign(node('div', ''), { className: 'idea-list' }),
    error = node('p', '');
  error.setAttribute('role', 'status');
  dialog.append(
    title,
    list,
    error,
    Object.assign(button('关闭', () => dialog.close()), { className: 'idea-close' }),
  );
  dialog.setAttribute('aria-label', title.textContent);
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  async function showCard(ref) {
    const c = await call('read', scope, ref);
    list.replaceChildren(
      node('h3', c.title),
      node('p', c.understanding),
      node('p', c.known),
      node('p', c.sync || ''),
    );
    if (c.missing.length) list.append(node('p', '还差：' + c.missing.join('、')));
    const original = node('details', '');
    original.append(node('summary', '当时说的话'), ...c.originals.map((s) => node('p', s)));
    list.append(original);
    for (const id of c.related) list.append(button('相关的想法', () => showCard({ id })));
    if (c.ready && c.action === '建成项目') list.append(node('p', '建在电脑文稿的「Super Agent 项目」文件夹。'));
    if (c.ready)
      list.append(
        button(c.action, async () => {
          const r = await call('confirm', scope, c);
          dialog.close();
          await planted(r);
        }),
      );
    if (c.status === 'open')
      list.append(
        button('接着聊', () => {
          dialog.close();
          resume(c);
        }),
        button('划掉，放进归档', async () => {
          await call('archive', scope, c);
          await showList();
        }),
      );
    if (!c.readOnly && c.sync !== '已同步到 Obsidian')
      list.append(
        button('同步笔记', async () => {
          await call('sync', scope, c);
          await showCard(c);
        }),
      );
    if (c.result) list.append(node('p', '已交给「' + c.result.name + '」'));
    list.append(button('返回灵感箱', showList));
  }
  async function showList() {
    const cards = await call('list', scope);
    list.replaceChildren();
    const archive = node('details', '');
    archive.append(node('summary', '已长成和归档的想法'));
    for (const c of cards) {
      const b = button(c.title, () => showCard(c));
      b.className = 'idea-row';
      b.append(node('small', { open: c.ready ? '可以交接' : '接着聊', planting: '继续交接', archived: '已归档', grown: '已长成' }[c.status]));
      (['archived', 'grown'].includes(c.status) ? archive : list).append(b);
    }
    if (!list.childElementCount) list.append(node('p', '还没有在聊的想法。随口说一句就能记在这里。'));
    if (archive.childElementCount > 1) list.append(archive);
  }
  dialog.showModal();
  (selected ? showCard(selected) : showList()).catch((err) => {
    error.textContent = err.message;
  });
};

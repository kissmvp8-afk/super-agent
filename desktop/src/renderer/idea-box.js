'use strict';
// Shared by the paired phone and desktop. Opening the box is always a read-only action.
window.IdeaBox = function ({ scope, call, resume, planted, selected = null }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'city-dialog idea-box';
  document.body.append(dialog);
  const node = (tag, text, cls) => {
    const e = document.createElement(tag);
    if (text !== undefined) e.textContent = text;
    if (cls) e.className = cls;
    return e;
  };
  const button = (title, fn, cls = '') => {
    const b = node('button', title, cls);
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
  const bar = node('header', undefined, 'city-bar');
  const title = node('h2', scope ? '项目灵感角' : '灵感箱');
  const close = button('关闭', () => dialog.close(), 'city-close idea-close');
  bar.append(title, close);
  const list = node('div', '', 'idea-list'),
    error = node('p', '', 'idea-error');
  error.setAttribute('role', 'status');
  dialog.append(bar, error, list);
  dialog.setAttribute('aria-label', title.textContent);
  dialog.addEventListener('click', (e) => {
    if (e.target !== dialog) return;
    const r = dialog.getBoundingClientRect();
    if (e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom) dialog.close();
  });
  dialog.addEventListener('close', () => (window.Motion ? window.Motion.gone(dialog) : dialog.remove()), { once: true });

  const titles = new Map();
  async function ensureTitles() {
    if (titles.size) return;
    try {
      for (const item of await call('list', scope)) titles.set(item.id, item.title);
    } catch { /* best-effort labels */ }
  }

  async function showCard(ref) {
    const [c] = await Promise.all([call('read', scope, ref), ensureTitles()]);
    if (c.id && c.title) titles.set(c.id, c.title);
    const items = [
      button('← 返回灵感箱', showList, 'idea-back'),
      node('h3', c.title),
    ];
    if (c.sync) items.push(node('span', c.sync, 'idea-sync'));
    if (c.understanding) items.push(node('p', c.understanding, 'idea-body'));
    if (c.known) items.push(node('p', c.known, 'idea-known'));
    if (c.missing.length) items.push(node('p', '还差：' + c.missing.join('、'), 'idea-missing'));
    if (c.result) items.push(node('p', '已交给「' + c.result.name + '」', 'idea-result'));
    if (c.ready && c.action === '建成项目') items.push(node('p', '建在电脑文稿的「Super Agent 项目」文件夹。', 'idea-hint'));

    const actions = node('div', undefined, 'idea-actions');
    if (c.ready) {
      actions.append(
        button(
          c.action,
          async () => {
            const r = await call('confirm', scope, c);
            dialog.close();
            await planted(r);
          },
          'idea-btn-main',
        ),
      );
    }
    if (c.status === 'open') {
      actions.append(
        button(
          '接着聊',
          () => {
            dialog.close();
            resume(c);
          },
          c.ready ? 'idea-btn-sub' : 'idea-btn-main',
        ),
      );
    }
    if (!c.readOnly && c.sync !== '已同步到 Obsidian') {
      actions.append(
        button(
          '同步笔记',
          async () => {
            await call('sync', scope, c);
            await showCard(c);
          },
          'idea-btn-sub',
        ),
      );
    }
    if (c.status === 'open') {
      actions.append(
        button(
          '划掉，放进归档',
          async () => {
            await call('archive', scope, c);
            await showList();
          },
          'idea-btn-quiet',
        ),
      );
    }
    if (actions.childElementCount) items.push(actions);

    const original = node('details', undefined, 'idea-details');
    original.append(node('summary', '当时说的话'), ...c.originals.map((s) => node('p', s)));
    items.push(original);

    if (c.related.length) {
      const rel = node('div', undefined, 'idea-related');
      rel.append(node('small', '相关的想法', 'idea-rel-head'));
      for (const id of c.related) {
        const label = titles.get(id) ? '相关 · ' + titles.get(id) : '相关的想法';
        rel.append(button(label, () => showCard({ id }), 'idea-row'));
      }
      items.push(rel);
    }
    list.replaceChildren(...items);
  }

  async function showList() {
    const cards = await call('list', scope);
    for (const c of cards) titles.set(c.id, c.title);
    list.replaceChildren();
    const archive = node('details', '');
    archive.append(node('summary', '已长成和归档的想法'));
    for (const c of cards) {
      const b = button(c.title, () => showCard(c), 'idea-row');
      const stateLabel = { open: c.ready ? '可以交接' : '接着聊', planting: '继续交接', archived: '已归档', grown: '已长成' }[c.status];
      b.append(node('small', stateLabel, c.ready && c.status === 'open' ? 'ready' : ''));
      (['archived', 'grown'].includes(c.status) ? archive : list).append(b);
    }
    if (!list.childElementCount) list.append(node('p', '还没有在聊的想法。随口说一句就能记在这里。', 'idea-empty'));
    if (archive.childElementCount > 1) list.append(archive);
  }
  dialog.showModal();
  (selected ? showCard(selected) : showList()).catch((err) => {
    error.textContent = err.message;
  });
};

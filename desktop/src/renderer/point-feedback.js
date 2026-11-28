'use strict';

window.pointFeedback = function ({ src, anchors, criteria, send, view, onDone }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'point-feedback';
  const element = (tag, text) => Object.assign(document.createElement(tag), { textContent: text });
  const title = element('h3', '点出要改的位置');
  const canvas = document.createElement('canvas'),
    context = canvas.getContext('2d');
  canvas.setAttribute('aria-label', '点选截图中要修改的元素');
  const image = new Image();
  const target = document.createElement('select');
  target.setAttribute('aria-label', '要改的位置');
  target.add(new Option('在图上点一处，或从这里选', ''));
  anchors.forEach((a, i) => target.add(new Option(a.label || a.tag, String(i))));
  const criterion = document.createElement('select');
  criterion.setAttribute('aria-label', '对应的验收标准');
  criteria.forEach((c) => criterion.add(new Option(c.text, c.index)));
  criterion.hidden = criteria.length === 1;
  const note = element('input', '');
  note.placeholder = '这里要怎么改？';
  note.maxLength = 80;
  const rows = element('ol', ''),
    error = element('div', '');
  error.setAttribute('role', 'status');
  const add = element('button', '再指出一处'),
    submit = element('button', '交给这个模块修改'),
    close = element('button', '关闭');
  submit.className = 'primary';
  add.className = 'secondary';
  close.className = 'link';
  const notes = [];
  const paint = () => {
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    const a = target.value === '' ? null : anchors[Number(target.value)];
    if (!a) return;
    const [x, y, w, h] = a.rect;
    context.strokeStyle = '#88643b';
    context.lineWidth = 3;
    context.strokeRect(x * canvas.width, y * canvas.height, w * canvas.width, h * canvas.height);
  };
  image.onload = () => {
    canvas.width = image.naturalWidth;
    canvas.height = image.naturalHeight;
    paint();
  };
  image.src = src;
  target.onchange = () => {
    paint();
    note.focus();
  };
  canvas.onclick = (e) => {
    const b = canvas.getBoundingClientRect(),
      x = (e.clientX - b.left) / b.width,
      y = (e.clientY - b.top) / b.height;
    const hit = anchors
      .map((a, i) => ({ rect: a.rect, i }))
      .filter(({ rect: [l, t, w, h] }) => x >= l && x <= l + w && y >= t && y <= t + h)
      .sort((a, b) => a.rect[2] * a.rect[3] - b.rect[2] * b.rect[3])[0];
    if (hit) {
      target.value = String(hit.i);
      target.onchange();
      error.textContent = '';
    }
  };
  const render = () => {
    rows.replaceChildren();
    notes.forEach((p, i) => {
      const row = element('li', (anchors[p.index].label || anchors[p.index].tag) + ' · ' + p.note + ' ');
      const remove = element('button', '撤回');
      remove.className = 'link';
      remove.onclick = () => {
        notes.splice(i, 1);
        render();
      };
      row.append(remove);
      rows.append(row);
    });
  };
  const collect = () => {
    if (notes.length >= 4) throw new Error('一次最多指出四处');
    if (target.value === '' || !note.value.trim()) throw new Error('请先点一处，再写一句修改意见');
    notes.push({ view, index: Number(target.value), criterion: Number(criterion.value), note: note.value.trim() });
    note.value = '';
    target.value = '';
    paint();
    render();
    error.textContent = '';
  };
  add.onclick = () => {
    try {
      collect();
    } catch (e) {
      error.textContent = e.message;
    }
  };
  submit.onclick = async () => {
    try {
      if (note.value.trim() || target.value !== '' || !notes.length) collect();
      submit.disabled = true;
      await send(notes);
      dialog.close();
      onDone();
    } catch (e) {
      error.textContent = e.message;
      submit.disabled = false;
    }
  };
  close.onclick = () => dialog.close();
  dialog.addEventListener('close', () => dialog.remove(), { once: true });
  const bar = element('div', '');
  bar.className = 'row';
  bar.append(add, submit, close);
  dialog.append(title, canvas, target, criterion, note, rows, error, bar);
  document.body.append(dialog);
  dialog.showModal();
};

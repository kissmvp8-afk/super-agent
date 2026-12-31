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
  let zoom = 1;
  let hotIdx = -1;
  const calm = () => typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  const tools = document.createElement('div');
  tools.className = 'pf-tools';
  const zoomBtns = [1, 1.5, 2].map(z => {
    const b = element('button', Math.round(z * 100) + '%');
    b.type = 'button';
    b.className = 'pf-tool' + (z === 1 ? ' on' : '');
    b.setAttribute('aria-pressed', String(z === 1));
    b.onclick = () => setZoom(z);
    return b;
  });
  const undoBtn = element('button', '撤销上一点');
  undoBtn.type = 'button';
  undoBtn.className = 'pf-tool';
  undoBtn.disabled = true;
  undoBtn.onclick = () => {
    if (!notes.length) return;
    notes.pop();
    hotIdx = -1;
    render();
    paint();
  };
  const clearBtn = element('button', '清空');
  clearBtn.type = 'button';
  clearBtn.className = 'pf-tool';
  clearBtn.disabled = true;
  clearBtn.onclick = () => {
    if (!notes.length) return;
    notes.length = 0;
    hotIdx = -1;
    render();
    paint();
  };
  tools.append(...zoomBtns, element('span', ''), undoBtn, clearBtn);

  const stage = document.createElement('div');
  stage.className = 'pf-stage';
  const frame = document.createElement('div');
  frame.className = 'pf-frame';
  const pinLayer = document.createElement('div');
  pinLayer.className = 'pf-pins';
  frame.append(canvas, pinLayer);
  stage.append(frame);

  const applyHot = idx => {
    hotIdx = idx;
    pinLayer.querySelectorAll('.pf-pin').forEach((p, i) => p.classList.toggle('is-hot', i === idx));
    rows.querySelectorAll('li').forEach((li, i) => li.classList.toggle('is-hot', i === idx));
  };

  const setZoom = z => {
    zoom = Math.max(1, Math.min(2.5, Math.round(z * 100) / 100));
    frame.style.width = zoom === 1 ? '' : Math.round(zoom * 100) + '%';
    canvas.style.maxHeight = zoom === 1 ? '50vh' : 'none';
    canvas.style.width = zoom === 1 ? '' : '100%';
    zoomBtns.forEach((b, i) => {
      const match = [1, 1.5, 2][i] === zoom;
      b.classList.toggle('on', match);
      b.setAttribute('aria-pressed', String(match));
    });
  };
  stage.addEventListener('wheel', e => {
    if (!e.ctrlKey && !e.metaKey && !e.altKey) return;
    e.preventDefault();
    setZoom(zoom + (e.deltaY < 0 ? 0.25 : -0.25));
  }, { passive: false });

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
    renderPins(false);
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
  const renderPins = animateLast => {
    pinLayer.replaceChildren();
    notes.forEach((p, i) => {
      const a = anchors[p.index];
      if (!a) return;
      const [l, t, w, h] = a.rect;
      const pin = element('button', String(i + 1));
      pin.type = 'button';
      pin.className = 'pf-pin' + (i === hotIdx ? ' is-hot' : '') + (animateLast && i === notes.length - 1 && !calm() ? ' is-new' : '');
      pin.style.left = ((l + w / 2) * 100).toFixed(2) + '%';
      pin.style.top = ((t + h / 2) * 100).toFixed(2) + '%';
      pin.title = (a.label || a.tag) + ' · ' + p.note;
      pin.setAttribute('aria-label', '第 ' + (i + 1) + ' 处：' + (a.label || a.tag));
      pin.addEventListener('pointerenter', () => applyHot(i));
      pin.addEventListener('pointerleave', () => applyHot(-1));
      pin.addEventListener('click', e => {
        e.stopPropagation();
        applyHot(i);
        rows.children[i]?.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
      });
      pinLayer.append(pin);
    });
  };
  const render = (animateLast = false) => {
    rows.replaceChildren();
    undoBtn.disabled = !notes.length;
    clearBtn.disabled = !notes.length;
    notes.forEach((p, i) => {
      const row = element('li', (anchors[p.index].label || anchors[p.index].tag) + ' · ' + p.note + ' ');
      if (i === hotIdx) row.classList.add('is-hot');
      const remove = element('button', '撤回');
      remove.className = 'link';
      remove.onclick = () => {
        notes.splice(i, 1);
        hotIdx = -1;
        render(false);
        paint();
      };
      row.addEventListener('pointerenter', () => applyHot(i));
      row.addEventListener('pointerleave', () => applyHot(-1));
      row.append(remove);
      rows.append(row);
    });
    renderPins(animateLast);
  };
  const collect = () => {
    if (notes.length >= 4) throw new Error('一次最多指出四处');
    if (target.value === '' || !note.value.trim()) throw new Error('请先点一处，再写一句修改意见');
    notes.push({ view, index: Number(target.value), criterion: Number(criterion.value), note: note.value.trim() });
    note.value = '';
    target.value = '';
    paint();
    render(true);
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
  dialog.addEventListener('close', () => (window.Motion ? window.Motion.gone(dialog) : dialog.remove()), { once: true });
  const bar = element('div', '');
  bar.className = 'row';
  bar.append(add, submit, close);
  dialog.append(title, tools, stage, target, criterion, note, rows, error, bar);
  document.body.append(dialog);
  dialog.showModal();
};

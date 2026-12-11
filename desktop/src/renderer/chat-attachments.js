'use strict';

// One attachment draft per conversation. Reading files and sending are mutually exclusive.
window.ChatAttachments = (() => {
  const types = window.AttachmentTypes;
  // During a native Finder/Explorer drag, files is protected (empty) until drop. Inspect types/items
  // while hovering, and snapshot the actual File objects synchronously when the drop arrives.
  const fileDrag = event => {
    const data = event.dataTransfer;
    return Array.from(data?.types || []).includes('Files') ||
      Array.from(data?.items || []).some(item => item.kind === 'file') || Boolean(data?.files?.length);
  };
  function read(files) {
    if (files.length > types.maxFiles) throw new Error('一次最多附带 4 个文件或图片');
    for (const file of files) {
      if (!types.extensions.includes(types.extension(file.name))) throw new Error('「' + file.name + '」暂不支持，请用图片、PDF、Office 文档或文本文件');
      if (!file.size || file.size > types.maxBytes) throw new Error('「' + file.name + '」不能为空，单个附件不能超过 5 MB');
    }
    return Promise.all(files.map(file => new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve({ dataUrl: String(reader.result), name: file.name, size: file.size });
      reader.onerror = () => reject(new Error('读不到「' + file.name + '」，请重新选择'));
      reader.onabort = reader.onerror;
      reader.readAsDataURL(file);
    })));
  }
  function tile(item, remove, preview) {
    const box = document.createElement('span');
    box.className = 'ref-thumb';
    const image = /^data:image\//i.test(item.dataUrl) || types.images.includes(types.extension(item.name));
    const icon = document.createElement(image ? 'img' : 'span');
    if (image) {
      icon.src = item.dataUrl;
      icon.alt = item.name;
      icon.addEventListener('click', () => preview(item.dataUrl, item.name));
    } else { icon.className = 'ref-file'; icon.textContent = types.extension(item.name).toUpperCase(); }
    const name = document.createElement('span');
    name.className = 'ref-name'; name.textContent = item.name; name.title = item.name;
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'memory-x'; x.append(window.Icon ? window.Icon('x') : '×');
    x.setAttribute('aria-label', '移除 ' + item.name);
    x.addEventListener('click', remove);
    box.append(icon, name, x);
    return box;
  }
  function bind({ form, dropZone = form, strip, input, picker, add, key = () => 'home', changed, error, preview }) {
    const drafts = new Map();
    let queue = Promise.resolve(), reading = 0, busy = false, dragDepth = 0;
    const hint = document.createElement('div');
    hint.className = 'chat-drop-hint'; hint.hidden = true;
    hint.textContent = '松开即可添加文件或图片'; hint.setAttribute('role', 'status');
    dropZone.classList.add('chat-drop-zone'); dropZone.append(hint);
    function clearDrag() {
      dragDepth = 0; hint.hidden = true; form.classList.remove('drop-ready');
    }
    const empty = [];
    const items = () => drafts.get(key()) || empty;
    let rendered = null, locked = null;
    function render() {
      if (busy || (dragDepth && !dropZone.getClientRects().length)) clearDrag();
      strip.hidden = !items().length;
      if (rendered !== items() || locked !== (busy || reading > 0)) {
        rendered = items(); locked = busy || reading > 0;
        strip.replaceChildren(...items().map(item => tile(item, () => {
          if (busy || reading) return;
          drafts.set(key(), items().filter(other => other !== item)); render();
        }, preview)));
        for (const button of strip.querySelectorAll('button')) button.disabled = busy || reading > 0;
      }
      add.disabled = busy || reading > 0;
      form.classList.toggle('reading-files', reading > 0);
      changed();
    }
    function attach(files) {
      if (busy) return;
      const at = key(), batch = Array.from(files || []);
      if (!batch.length) return;
      reading++; render();
      queue = queue.then(async () => {
        const existing = drafts.get(at) || [];
        const unique = batch; // same name/size can still contain different data
        if (existing.length + unique.length > types.maxFiles) throw new Error('一次最多附带 4 个文件或图片，请先移除多余的附件');
        drafts.set(at, [...existing, ...await read(unique)]);
      }).catch(err => error(err.message)).finally(() => { reading--; render(); });
      return queue;
    }
    picker.accept = types.accept;
    add.addEventListener('click', () => picker.click());
    picker.addEventListener('change', () => { attach(picker.files); picker.value = ''; });
    input.addEventListener('paste', event => {
      if (event.clipboardData?.files.length) { event.preventDefault(); attach(event.clipboardData.files); }
    });
    dropZone.addEventListener('dragenter', event => {
      if (!fileDrag(event)) return;
      event.preventDefault(); dragDepth++;
      if (!busy) { form.classList.add('drop-ready'); hint.hidden = false; }
    });
    dropZone.addEventListener('dragover', event => {
      if (!fileDrag(event)) return;
      event.preventDefault(); event.dataTransfer.dropEffect = busy ? 'none' : 'copy';
    });
    dropZone.addEventListener('dragleave', event => {
      // Cancelling an external drag can deliver dragleave with an already-cleared data store.
      if (!dragDepth) return;
      if (--dragDepth <= 0 || (event.relatedTarget && !dropZone.contains(event.relatedTarget))) clearDrag();
    });
    dropZone.addEventListener('drop', event => {
      if (!fileDrag(event)) return;
      event.preventDefault(); clearDrag();
      if (busy) { error('正在发送，请稍后再拖入文件'); return; }
      try {
        const data = event.dataTransfer, entries = Array.from(data.items || []);
        if (entries.some(item => item.webkitGetAsEntry?.()?.isDirectory)) {
          error('请拖入文件或图片，暂不支持整个文件夹'); return;
        }
        const files = data.files?.length ? Array.from(data.files)
          : entries.filter(item => item.kind === 'file').map(item => item.getAsFile());
        if (!files.length || files.some(file => !file)) { error('这次没读到拖入的文件，请再拖一次'); return; }
        attach(files);
        input.focus({ preventScroll: true }); // add a caption without another click; never steal focus after an async read
      } catch {
        error('读不到拖入的文件，请确认文件已下载到这台电脑');
      }
    });
    window.addEventListener('dragend', clearDrag);
    window.addEventListener('blur', clearDrag);
    const binding = { items, render, reading: () => reading > 0, busy: () => busy,
      setBusy(value) { busy = value; render(); }, clear(at = key()) { drafts.delete(at); render(); }, key,
      // a sentence taken back or not sent gives its files back, unless that conversation already has new ones
      restore(list, at = key()) { if (Array.isArray(list) && list.length && !(drafts.get(at) || []).length) { drafts.set(at, list.slice(0, types.maxFiles)); render(); } } };
    render();
    return binding;
  }
  // A misplaced file drop must not replace the app with the dropped document.
  for (const name of ['dragover', 'drop']) window.addEventListener(name, event => {
    if (!fileDrag(event)) return;
    // Outside the active conversation show the forbidden cursor, rather than pretending we accepted the file.
    if (!event.defaultPrevented) event.dataTransfer.dropEffect = 'none';
    event.preventDefault();
  });
  return { bind, read, tile };
})();

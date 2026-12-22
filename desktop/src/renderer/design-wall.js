'use strict';
// Version wall: lightweight metadata first; thumbnails load only near the viewport, originals only for comparison/zoom.
// Both chat and wall call choose(), so repeated taps and stale decisions share one boundary.
(function () {
  const MAX_IMAGES = 8;
  const busy = new Set();
  const h = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  };
  const button = (text, fn, cls = 'secondary') => {
    const b = h('button', cls, text);
    b.type = 'button';
    b.addEventListener('click', fn);
    return b;
  };
  const op = () => crypto.randomUUID();
  const error = (into, e) => {
    const n = h(
      'p',
      'dw-error',
      String(e?.message || e || '暂时打不开，请再试一次').replace(/^Error invoking remote method '[^']+': Error: /, '')
    );
    n.setAttribute('role', 'alert');
    into.append(n);
  };
  function focusTarget(value, folder, now) {
    return value?.folder === folder && typeof value.id === 'string' && /^[a-zA-Z0-9_-]{1,100}$/.test(value.id) &&
      Number.isFinite(value.until) && Number.isFinite(now) && value.until >= now ? value.id : null;
  }
  function versions(d) {
    return (Array.isArray(d?.versions) ? d.versions : [])
      .slice(-100)
      .filter((v) => v && Number.isInteger(v.n) && v.n > 0 && v.n <= 100 && Array.isArray(v.options));
  }
  function selection(d, n) {
    const c = d?.chosen;
    return c && Number.isInteger(n) && c.n === n && typeof c.key === 'string' && /^[A-H]$/.test(c.key) ? c.key : null;
  }
  function candidates(designs, text) {
    if (typeof text !== 'string' || text.length > 20000) return [];
    return (Array.isArray(designs) ? designs : [])
      .slice(0, 40)
      .flatMap((d) =>
        typeof d?.name === 'string' && text.includes(d.name)
          ? versions(d)
              .filter((v) => new RegExp('(?:^|[^0-9])v' + v.n + '(?:[^0-9]|$)', 'i').test(text))
              .map((v) => ({ id: d.id, n: v.n, key: v.options[0]?.key, name: d.name }))
          : []
      )
      .slice(0, MAX_IMAGES);
  }
  async function choose(ctx, d, v, key) {
    const token = ctx.folder + '|' + d.id + '|' + v.n;
    if (busy.has(token)) return;
    busy.add(token);
    try {
      ctx.busy?.();
      await ctx.api.designChoose({ folder: ctx.folder, id: d.id, n: v.n, key, op: op() });
      await ctx.changed?.();
    } finally {
      busy.delete(token);
    }
  }
  function card(ctx, d, v) {
    const chosen = selection(d, v.n);
    return window.Room.card({
      id: 'design-' + d.id + '-' + v.n,
      tag: d.name + ' · v' + v.n,
      question: '这一版选哪个方案？',
      why: '请对照画面和意见选定。',
      recommended: null,
      chosen: chosen ? v.options.findIndex((o) => o.key === chosen) : null,
      busy: busy.has(ctx.folder + '|' + d.id + '|' + v.n),
      options: v.options.map((o) => ({ label: '选 ' + o.key, consequence: '把 ' + o.key + ' 记为这一版的选择' })),
      onChoose: (i) => choose(ctx, d, v, v.options[i].key).catch(ctx.error),
    });
  }
  function picture(ctx, o, thumbnail = true) {
    const frame = h('div', 'dw-picture'),
      img = h('img');
    img.alt = (thumbnail ? '设计稿缩略图' : '设计稿大图') + ' · ' + o.key;
    img.loading = 'lazy';
    img.decoding = 'async';
    img.width = o.w;
    img.height = o.h;
    frame.append(img);
    let loaded = false;
    const load = async () => {
      if (loaded) return;
      loaded = true;
      try {
        const url = await ctx.api.designImage({ folder: ctx.folder, image: o.image, thumbnail });
        if (frame.isConnected && /^data:image\/(png|jpeg|gif|webp);base64,/.test(url)) img.src = url;
      } catch (e) {
        if (frame.isConnected) error(frame, '这张图暂时读不到，请刷新或重新添加');
      }
    };
    if (typeof IntersectionObserver === 'function') {
      const observer = new IntersectionObserver(
        (entries) => {
          if (entries.some((e) => e.isIntersecting)) {
            observer.disconnect();
            load();
          }
        },
        { rootMargin: '100px' }
      );
      observer.observe(frame);
      ctx.cleanups?.push(() => observer.disconnect());
    } else queueMicrotask(load);
    return frame;
  }
  function importer(ctx, attachment = null, prefer = null) {
    const dialog = h('dialog', 'dw-dialog'),
      form = h('form', 'dw-import');
    form.method = 'dialog';
    const title = h('h2', '', attachment ? '存为设计稿' : '加一版');
    const pick = h('select');
    pick.setAttribute('aria-label', '保存到哪份设计');
    pick.append(new Option('新设计', ''));
    for (const d of ctx.designs || []) pick.append(new Option(d.name, d.id));
    if (prefer) pick.value = prefer;
    const name = h('input');
    name.maxLength = 80;
    name.placeholder = '这份设计叫什么';
    name.setAttribute('aria-label', '设计名称');
    const type = h('select');
    type.setAttribute('aria-label', '版本或方案');
    function update() {
      name.hidden = Boolean(pick.value);
      name.required = !pick.value;
      type.replaceChildren(new Option('新版本', ''));
      const d = (ctx.designs || []).find((d) => d.id === pick.value);
      for (const v of versions(d).slice().reverse())
        if (d.chosen?.n !== v.n && v.options.length < MAX_IMAGES)
          type.append(new Option('v' + v.n + ' 的另一个方案', String(v.n)));
      type.hidden = !d;
    }
    pick.addEventListener('change', update);
    update();
    const note = h('input');
    note.maxLength = 500;
    note.placeholder = '这一版改了什么（可不填）';
    note.setAttribute('aria-label', '版本说明');
    const status = h('div');
    const cancel = button('取消', () => dialog.close());
    const submit = button(
      attachment ? '保存' : '从电脑选图片',
      async () => {
        if (submit.disabled || !form.reportValidity()) return;
        submit.disabled = true;
        status.replaceChildren();
        try {
          const result = await ctx.api.designAdd({
            folder: ctx.folder,
            op: submit.dataset.op || (submit.dataset.op = op()),
            ...(pick.value ? { id: pick.value } : { name: name.value }),
            ...(type.value ? { n: Number(type.value) } : {}),
            note: note.value,
            ...(attachment
              ? { source: 'attachment', messageId: attachment.messageId, imageId: attachment.id }
              : { source: 'file' }),
          });
          if (!result.canceled) {
            await ctx.changed?.();
            ctx.open?.(result.result);
            dialog.close();
          } else delete submit.dataset.op;
        } catch (e) {
          error(status, e);
        } finally {
          submit.disabled = false;
        }
      },
      'primary'
    );
    form.addEventListener('submit', (e) => e.preventDefault());
    form.append(
      title,
      pick,
      name,
      type,
      note,
      status,
      h('p', 'note', '图片保存在应用内，不会改动项目文件。'),
      cancel,
      submit
    );
    dialog.append(form);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
  }
  function pinForm(ctx, figure, d, v, o, x, y, message = null) {
    figure.querySelector('.dw-pin-editor')?.remove();
    const form = h('form', 'dw-pin-editor'),
      input = h('textarea');
    input.maxLength = 2000;
    input.placeholder = '这一处，你怎么看？';
    input.setAttribute('aria-label', '设计意见');
    const status = h('div'),
      submit = button(
        '钉上意见',
        async () => {
          if (submit.disabled || !input.value.trim()) return;
          submit.disabled = true;
          status.replaceChildren();
          try {
            await ctx.api.designPin({
              folder: ctx.folder,
              id: d.id,
              n: v.n,
              key: o.key,
              x,
              y,
              text: input.value,
              op: submit.dataset.op || (submit.dataset.op = op()),
              ...(message ? { messageId: message.id } : {}),
            });
            await ctx.changed?.();
            form.remove();
          } catch (e) {
            error(status, e);
          } finally {
            submit.disabled = false;
          }
        },
        'primary'
      );
    input.value = message?.text || '';
    form.addEventListener('submit', (e) => e.preventDefault());
    form.append(
      input,
      submit,
      button('取消', () => form.remove()),
      status
    );
    figure.append(form);
    input.focus();
  }
  function draw(host, ctx, designs, focus = null) {
    host._dwClean?.();
    const cleanups = [];
    ctx = { ...ctx, designs, cleanups };
    let mode = 'wall',
      chosenId = focus?.id || host.dataset.design || designs[0]?.id,
      compare = [],
      redrawing = false;
    let disposed = false;
    host._dwClean = () => {
      disposed = true;
      for (const f of cleanups.splice(0)) f();
    };
    const paint = () => {
      if (disposed || redrawing) return;
      redrawing = true;
      for (const f of cleanups.splice(0)) f();
      host.replaceChildren();
      const d = designs.find((d) => d.id === chosenId) || designs[0];
      const bar = h('div', 'dw-toolbar');
      const select = h('select');
      select.setAttribute('aria-label', '选择设计');
      for (const item of designs) select.append(new Option(item.name, item.id));
      select.value = d?.id || '';
      select.hidden = !designs.length;
      select.addEventListener('change', () => {
        chosenId = select.value;
        host.dataset.design = chosenId;
        compare = [];
        paint();
      });
      bar.append(select);
      for (const [id, label] of [
        ['wall', '版本墙'],
        ['assets', '素材'],
        ['specs', '规范'],
      ]) {
        const b = button(
          label,
          () => {
            mode = id;
            paint();
          },
          'dw-tab' + (mode === id ? ' on' : '')
        );
        b.setAttribute('aria-pressed', String(mode === id));
        bar.append(b);
      }
      bar.append(button('加一版', () => importer(ctx, null, d?.id), 'primary'));
      host.append(bar);
      if (ctx.issue) error(host, ctx.issue);
      if (!d) {
        const blank = h('div', 'stage-empty dw-empty');
        blank.append(
          h('b', '', '第一张稿，从这里开始'),
          h('p', '', '把聊天里的图片存成设计稿，或从电脑加一版。每次修改都能留下来。'),
          button('加一版', () => importer(ctx), 'primary')
        );
        host.append(blank);
        redrawing = false;
        return;
      }
      if (mode === 'specs') {
        const info = h('section', 'dw-specs');
        info.append(h('h3', '', d.name + ' · 稿件规格'), h('p', 'note', '按存档中的原图列出，尺寸和说明随版本保留。'));
        for (const v of versions(d).slice().reverse())
          for (const o of v.options) {
            const row = h('p');
            row.append(
              h('b', '', 'v' + v.n + ' · ' + o.key + '　'),
              h('span', '', o.w + ' × ' + o.h + ' 像素 · ' + o.ext.toUpperCase() + (v.note ? ' · ' + v.note : ''))
            );
            info.append(row);
          }
        host.append(info);
        redrawing = false;
        return;
      }
      const rail = h('div', 'dw-rail' + (mode === 'assets' ? ' dw-assets' : ''));
      const all = versions(d);
      for (const [index, v] of all.entries()) {
        const sheet = h('article', 'dw-version' + (index === all.length - 1 ? ' latest' : ''));
        sheet.dataset.designVersion = d.id + ':' + v.n;
        const title = h('header', 'dw-version-head');
        title.append(h('b', '', 'v' + v.n), h('span', 'note', new Date(v.at).toLocaleDateString('zh-CN')));
        const check = h('input');
        check.type = 'checkbox';
        check.setAttribute('aria-label', '对比 v' + v.n);
        check.checked = compare.includes(v.n);
        check.addEventListener('change', () => {
          compare = compare.filter((n) => n !== v.n);
          if (check.checked) compare.push(v.n);
          compare = compare.slice(-2);
          if (compare.length === 2) {
            const a = all.find((x) => x.n === compare[0]),
              b = all.find((x) => x.n === compare[1]);
            comparison(ctx, d, [
              { v: a, o: a.options[0] },
              { v: b, o: b.options[0] },
            ]);
          }
          paint();
        });
        if (mode === 'wall') title.append(check);
        sheet.append(title);
        for (const o of v.options) {
          const figure = h('figure', 'dw-figure');
          figure.dataset.designOption = o.key;
          const image = picture(ctx, o);
          figure.append(image);
          const caption = h('figcaption', '', o.key + (selection(d, v.n) === o.key ? ' · 已选定' : ''));
          const allItems = all.flatMap((ver) => ver.options.map((opt) => ({ v: ver, o: opt })));
          const openZoom = (e) => {
            e.stopPropagation();
            const start = allItems.findIndex((it) => it.v.n === v.n && it.o.key === o.key);
            lightbox(ctx, d, allItems, Math.max(0, start));
          };
          caption.append(button('放大', openZoom, 'dw-zoom-btn secondary small'));
          figure.append(caption);
          image.addEventListener('dblclick', openZoom);
          image.tabIndex = 0;
          image.setAttribute('aria-label', '在 v' + v.n + ' ' + o.key + ' 上钉意见');
          image.addEventListener('click', (e) => {
            if (e.target.closest('.dw-pin')) return;
            const r = image.getBoundingClientRect();
            pinForm(ctx, figure, d, v, o, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
          });
          image.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') {
              e.preventDefault();
              pinForm(ctx, figure, d, v, o, 0.5, 0.5);
            }
          });
          // Full-size image is fetched once on intentional detail inspection, never on each pointer move.
          let zoom = null;
          let loading = false;
          image.addEventListener('pointermove', (e) => {
            if (e.pointerType === 'touch' || e.target.closest('.dw-pin')) return;
            const r = image.getBoundingClientRect();
            if (zoom) {
              zoom.style.objectPosition =
                ((e.clientX - r.left) / r.width) * 100 + '% ' + ((e.clientY - r.top) / r.height) * 100 + '%';
              return;
            }
            if (loading) return;
            loading = true;
            ctx.api
              .designImage({ folder: ctx.folder, image: o.image, thumbnail: false })
              .then((url) => {
                if (disposed || !image.matches(':hover')) return;
                zoom = h('img', 'dw-loupe');
                zoom.alt = '放大细节';
                zoom.src = url;
                image.append(zoom);
              })
              .catch(() => {})
              .finally(() => {
                loading = false;
              });
          });
          image.addEventListener('pointerleave', () => {
            zoom?.remove();
            zoom = null;
          });
          const notes = h('ol', 'dw-notes');
          (o.pins || []).forEach((p, i) => {
            const pin = button(
              String(i + 1),
              (e) => {
                e.stopPropagation();
                ctx.jump?.(p.messageId);
              },
              'dw-pin' + (p.by !== 'user' ? ' floor' : '')
            );
            pin.style.left = p.x * 100 + '%';
            pin.style.top = p.y * 100 + '%';
            pin.title = p.text;
            pin.setAttribute('aria-label', '意见 ' + (i + 1) + '：' + p.text);
            pin.dataset.pin = p.id;
            const template = p.by.startsWith('floor:') ? ctx.floorTemplate?.(p.by.slice(6)) : null;
            if (['survey', 'research', 'writing', 'build', 'ops'].includes(template))
              pin.classList.add('t-' + template);
            image.append(pin);
            const row = h('li');
            row.append(button(p.text, () => ctx.jump?.(p.messageId), 'dw-note-link'));
            notes.append(row);
          });
          figure.append(notes);
          sheet.append(figure);
        }
        if (v.note) sheet.append(h('p', 'note', v.note));
        if (mode === 'wall' && v.options.length >= 2) {
          sheet.append(
            button('对比方案', () =>
              comparison(
                ctx,
                d,
                v.options.slice(0, 2).map((o) => ({ v, o }))
              )
            )
          );
          if (d.choosing === v.n || d.chosen?.n === v.n) sheet.append(card(ctx, d, v));
        }
        if (v.messageId) sheet.append(button('回到对话', () => ctx.jump?.(v.messageId), 'dw-chat-link'));
        rail.append(sheet);
      }
      host.append(rail);
      redrawing = false;
      if (focus?.n) {
        const node = host.querySelector('[data-design-version="' + d.id + ':' + focus.n + '"]');
        node?.scrollIntoView({ block: 'nearest', inline: 'center' });
        const pin = focus.pinId && host.querySelector('[data-pin="' + focus.pinId + '"]');
        (pin || node)?.classList.add('dw-highlight');
      }
    };
    paint();
    return () => host._dwClean?.();
  }
  function lightbox(ctx, d, items, startIndex = 0) {
    if (!items.length) return;
    let idx = Math.max(0, Math.min(startIndex, items.length - 1));
    let scale = 1,
      tx = 0,
      ty = 0,
      dragging = false,
      sx = 0,
      sy = 0,
      stx = 0,
      sty = 0;
    const dialog = h('dialog', 'dw-lightbox');
    dialog.setAttribute('aria-label', d.name + ' 大图检视');
    const bar = h('header', 'dw-lightbox-bar');
    const title = h('b', 'dw-lightbox-title', '');
    const pct = h('span', 'dw-lightbox-pct', '100%');
    const stage = h('div', 'dw-lightbox-stage');
    const img = h('img', 'dw-lightbox-img');
    img.draggable = false;
    stage.append(img);
    const apply = () => {
      img.style.transform = 'translate3d(' + tx + 'px,' + ty + 'px,0) scale(' + scale + ')';
      stage.classList.toggle('is-zoomed', scale > 1.01);
      pct.textContent = Math.round(scale * 100) + '%';
    };
    const setScale = (next) => {
      scale = Math.max(1, Math.min(4, Math.round(next * 20) / 20));
      if (scale === 1) {
        tx = 0;
        ty = 0;
      }
      apply();
    };
    let loadSeq = 0;
    const show = (nextIdx) => {
      idx = ((nextIdx % items.length) + items.length) % items.length;
      const item = items[idx];
      title.textContent = d.name + ' · v' + item.v.n + ' · ' + item.o.key + ' (' + (idx + 1) + '/' + items.length + ')';
      img.alt = d.name + ' v' + item.v.n + ' ' + item.o.key;
      scale = 1;
      tx = 0;
      ty = 0;
      apply();
      const seq = ++loadSeq;
      ctx.api
        .designImage({ folder: ctx.folder, image: item.o.image, thumbnail: false })
        .then((url) => {
          if (seq === loadSeq && dialog.open && /^data:image\/(png|jpeg|gif|webp);base64,/.test(url)) img.src = url;
        })
        .catch(() => {});
    };
    const tools = h('div', 'dw-lightbox-tools');
    const prev = button('←', () => show(idx - 1), 'secondary small');
    prev.setAttribute('aria-label', '上一张');
    prev.hidden = items.length < 2;
    const next = button('→', () => show(idx + 1), 'secondary small');
    next.setAttribute('aria-label', '下一张');
    next.hidden = items.length < 2;
    tools.append(
      prev,
      next,
      button('−', () => setScale(scale - 0.5), 'secondary small'),
      pct,
      button('+', () => setScale(scale + 0.5), 'secondary small'),
      button('100%', () => setScale(1), 'secondary small'),
      button('关闭', () => dialog.close(), 'secondary small')
    );
    bar.append(title, tools);
    stage.addEventListener(
      'wheel',
      (e) => {
        e.preventDefault();
        setScale(scale + (e.deltaY < 0 ? 0.25 : -0.25));
      },
      { passive: false }
    );
    stage.addEventListener('pointerdown', (e) => {
      if (scale <= 1.01) return;
      dragging = true;
      sx = e.clientX;
      sy = e.clientY;
      stx = tx;
      sty = ty;
      stage.classList.add('is-panning');
      stage.setPointerCapture?.(e.pointerId);
    });
    stage.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      tx = stx + (e.clientX - sx);
      ty = sty + (e.clientY - sy);
      apply();
    });
    const endPan = () => {
      dragging = false;
      stage.classList.remove('is-panning');
    };
    stage.addEventListener('pointerup', endPan);
    stage.addEventListener('pointercancel', endPan);
    dialog.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' && items.length > 1) {
        e.preventDefault();
        show(idx - 1);
      } else if (e.key === 'ArrowRight' && items.length > 1) {
        e.preventDefault();
        show(idx + 1);
      }
    });
    dialog.append(bar, stage);
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    show(idx);
    dialog.showModal();
  }
  function comparison(ctx, d, pair) {
    const dialog = h('dialog', 'dw-compare-dialog');
    let mode = 'split',
      ratio = 50,
      dragging = false;
    const top = h('header', 'dw-compare-head');
    top.append(
      h('h2', '', d.name + ' · 对比'),
      button('大图缩放', () => lightbox(ctx, d, pair, 0), 'secondary small'),
      button('关闭', () => dialog.close())
    );
    const tabs = h('div', 'dw-compare-tabs'),
      canvas = h('div', 'dw-compare split');
    canvas.style.setProperty('--dw-ratio', String(pair[0].o.w / pair[0].o.h));
    const picks = [];
    for (const x of pair) {
      const pane = h('div', 'dw-compare-pane');
      pane.append(picture(ctx, x.o, false), h('span', 'dw-compare-label', 'v' + x.v.n + ' · ' + x.o.key));
      canvas.append(pane);
      picks.push(pane);
    }
    const curtain = h('div', 'dw-curtain');
    curtain.setAttribute('aria-hidden', 'true');
    const grip = h('span', 'dw-curtain-grip', '‹›');
    curtain.append(grip);
    const slider = h('input', 'dw-slider');
    slider.type = 'range';
    slider.min = '0';
    slider.max = '100';
    slider.value = '50';
    slider.setAttribute('aria-label', '对比分割线');
    const set = () => {
      ratio = Math.max(0, Math.min(100, ratio));
      canvas.style.setProperty('--split', ratio + '%');
      slider.value = String(Math.round(ratio));
    };
    const updateFromClientX = (clientX) => {
      const rect = canvas.getBoundingClientRect();
      if (!rect.width) return;
      ratio = ((clientX - rect.left) / rect.width) * 100;
      set();
    };
    slider.addEventListener('input', () => {
      ratio = Number(slider.value);
      set();
    });
    slider.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 2;
        ratio += e.key === 'ArrowRight' ? step : -step;
        set();
      }
    });
    canvas.append(curtain, slider);
    set();
    const tabBtns = [];
    for (const [id, label] of [
      ['split', '卷帘对比'],
      ['side', '并排查看'],
      ['blink', '叠加闪烁'],
    ]) {
      const tb = button(
        label,
        () => {
          mode = id;
          canvas.className = 'dw-compare ' + id;
          slider.hidden = id !== 'split';
          curtain.hidden = id !== 'split';
          for (const [btnId, elBtn] of tabBtns) {
            elBtn.classList.toggle('on', btnId === id);
            elBtn.setAttribute('aria-pressed', String(btnId === id));
          }
        },
        'dw-compare-tab' + (mode === id ? ' on' : '')
      );
      tb.setAttribute('aria-pressed', String(mode === id));
      tabBtns.push([id, tb]);
      tabs.append(tb);
    }
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reduced) tabs.append(h('p', 'note', '已减少动态效果，叠加时按住画面看另一版。'));
    canvas.addEventListener('pointerdown', (e) => {
      canvas.classList.add('held');
      if (mode === 'split' && e.target !== slider) {
        dragging = true;
        updateFromClientX(e.clientX);
        canvas.setPointerCapture?.(e.pointerId);
      }
    });
    canvas.addEventListener('pointermove', (e) => {
      if (dragging && mode === 'split') updateFromClientX(e.clientX);
    });
    const endDrag = () => {
      dragging = false;
      canvas.classList.remove('held');
    };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', () => {
      if (!dragging) canvas.classList.remove('held');
    });
    dialog.append(top, tabs, canvas);
    if (pair[0].v.n === pair[1].v.n && (d.choosing === pair[0].v.n || d.chosen?.n === pair[0].v.n)) {
      const local = {
        ...ctx,
        changed: async () => {
          await ctx.changed?.();
          const state = await ctx.api.designList({ folder: ctx.folder });
          if (!dialog.open || ctx.valid?.() === false) return;
          const fresh = state.designs.find((x) => x.id === d.id);
          if (!fresh) return;
          dialog.querySelector('.room-card')?.replaceWith(
            card(
              local,
              fresh,
              fresh.versions.find((v) => v.n === pair[0].v.n)
            )
          );
        },
      };
      dialog.append(card(local, d, pair[0].v));
    }
    document.body.append(dialog);
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.showModal();
  }
  function chat(host, m, ctx) {
    if (m.attachmentKey) {
      const strip = h('div', 'dw-chat-images');
      host.append(strip);
      ctx.api
        .designAttachments({ folder: ctx.folder, messageId: m.id })
        .then((items) => {
          if (!strip.isConnected) return;
          for (const item of items) {
            const tile = h('div', 'dw-chat-image'),
              img = h('img');
            img.src = item.dataUrl;
            img.alt = item.name;
            img.loading = 'lazy';
            tile.append(
              img,
              button('存为设计稿', () => importer(ctx, { ...item, messageId: m.id }))
            );
            strip.append(tile);
          }
        })
        .catch(() => {
          if (strip.isConnected) error(strip, '附件暂时读不到，请稍后重试');
        });
    }
    const r = m.design,
      d = r && (ctx.designs || []).find((d) => d.id === r.id),
      v = d && versions(d).find((v) => v.n === r.n);
    if (d && v) {
      host.append(button('查看 ' + d.name + ' v' + v.n, () => ctx.open?.(r), 'dw-chat-link'));
      if (m.kind === 'design-version' && v.options.length > 1 && (d.choosing === v.n || d.chosen?.n === v.n))
        host.append(card(ctx, d, v));
    }
    if (m.role === 'floor' && !m.design) {
      for (const r of candidates(ctx.designs, m.text))
        host.append(
          button('钉回 ' + r.name + ' v' + r.n, async () => {
            try {
              await ctx.api.designPin({
                folder: ctx.folder,
                ...r,
                messageId: m.id,
                x: 0.5,
                y: 0.5,
                text: m.text.slice(0, 2000),
                op: op(),
              });
              await ctx.changed?.();
              ctx.open?.(r);
            } catch (e) {
              ctx.error(e);
            }
          })
        );
    }
  }
  const api = { focusTarget, versions, selection, candidates, choose, card, picture, importer, draw, chat };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.DesignWall = api;
})();

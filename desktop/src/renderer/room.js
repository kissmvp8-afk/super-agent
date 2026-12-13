'use strict';
// 项目聊天室（2026-12-11 用户：「项目总管的对话框以及各个楼层的对话框可以砍掉了，直接换成一个聊天室的形式，用户可以直接 @ 某一个具体的位置」）。
// 一个项目只有一条对话：项目总管、各层的回答、层与层之间的递单都在里面。句首 @ 某层，这句话就交给那一层拍板的 AI（floor-talk.js）；
// 不 @ 或 @项目总管，就是跟项目总管说。这里只放和页面无关的几样：认出句首的 @、改写句首的 @、@ 的候选、输入框上的 @ 选择器，
// 以及决定卡片（选项一行一个：粗体写选项、下面一句后果；推荐的标「推荐」并写理由；点一下就定，定了那一行打勾、其余变淡）。
(function () {
  const COORD = ['项目总管', '总管'];

  const floorLabel = f => (f.level ? f.level + 'F ' : '') + f.name;
  const floorToken = f => '@' + (f.level ? f.level + 'F' : '') + f.name;

  // The ways a floor may be named after @: 「2F研究层」「2F 研究层」「研究层」「2F」「2楼」. Longest first, so 「2F研究层」 wins over 「2F」.
  function aliases(floors) {
    const out = [];
    for (const f of floors || []) {
      if (!f || !f.id || !f.name) continue;
      const names = [f.name];
      if (f.level) names.push(f.level + 'F' + f.name, f.level + 'F ' + f.name, f.level + 'F', f.level + '楼');
      for (const n of names) out.push({ text: n.toLowerCase(), floor: f });
    }
    for (const n of COORD) out.push({ text: n, floor: null });
    return out.sort((a, b) => b.text.length - a.text.length);
  }

  // What the sentence is addressed to: { floor: id | null, text: the words without the @, mention: the @ as typed | null }.
  // Only a leading @ routes (an @ in the middle of a sentence is just words); one not naming anything here is left as typed.
  function parse(text, floors) {
    const raw = String(text || '');
    const lead = raw.match(/^\s*[@＠]/);
    if (!lead) return { floor: null, text: raw.trim(), mention: null };
    const rest = raw.slice(lead[0].length);
    const lower = rest.toLowerCase();
    for (const a of aliases(floors)) {
      if (!lower.startsWith(a.text)) continue;
      const after = rest.slice(a.text.length);
      if (after && !/^[\s,，:：、.。!！?？]/.test(after)) continue;   // 「@研究层的人」 is not 「@研究层」
      const words = after.replace(/^[\s,，:：、]+/, '').trim();
      return { floor: a.floor ? a.floor.id : null, text: words, mention: '@' + rest.slice(0, a.text.length) };
    }
    return { floor: null, text: raw.trim(), mention: null };
  }

  // The same sentence addressed to `floor` (null: to the project 总管, i.e. no @): a leading @ is replaced, never stacked.
  function address(text, floor, floors) {
    const now = parse(text, floors);
    const body = now.mention ? now.text : String(text || '').replace(/^\s+/, '');
    return floor ? floorToken(floor) + ' ' + body : body;
  }

  // What the @ picker offers: the project 总管, then the floors from the top down, each with where it stands.
  function targets(floors, status) {
    const list = [{ id: null, token: '@项目总管', label: '项目总管', level: '总', note: '不 @ 也是跟总管说' }];
    const sorted = (floors || []).filter(f => f && f.id && f.name && !f.virtual).slice().sort((a, b) => (b.level || 0) - (a.level || 0));
    for (const f of sorted) list.push({ id: f.id, token: floorToken(f), label: floorLabel(f), level: f.level ? f.level + 'F' : '层',
      template: f.template, note: status ? status(f) : '' });
    return list;
  }

  const el = (tag, cls, text) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  };

  // The @ picker on a text box: typing @ at the start of the box lists where the sentence can go; ↑↓ to move, Enter or Tab to pick,
  // Esc to close. Picking writes 「@2F研究层 」 at the start of the box. `list()` is asked each time, so it follows the floors.
  function picker(input, { list, onPick, anchor }) {
    const box = el('div', 'mention-pop');
    box.setAttribute('role', 'listbox');
    box.setAttribute('aria-label', '@ 给谁');
    box.hidden = true;
    (anchor || input.parentElement).append(box);
    let items = [], at = 0;
    const query = () => {
      const before = input.value.slice(0, input.selectionStart ?? input.value.length);
      const m = before.match(/^\s*[@＠]([^\s@＠]*)$/);
      return m ? m[1].toLowerCase() : null;
    };
    const close = () => { box.hidden = true; items = []; input.removeAttribute('aria-activedescendant'); };
    const pick = i => {
      const t = items[i];
      if (!t) return;
      const rest = input.value.slice(input.selectionStart ?? input.value.length);
      input.value = (t.id ? t.token + ' ' : '') + rest.replace(/^\s+/, '');
      const end = input.value.length - rest.replace(/^\s+/, '').length;
      input.setSelectionRange?.(end, end);
      close();
      input.dispatchEvent(new Event('input', { bubbles: true }));
      onPick?.(t);
      input.focus();
    };
    const draw = () => {
      box.replaceChildren(el('div', 'mention-head', '交给谁'), ...items.map((t, i) => {
        const row = el('button', 'mention-item' + (i === at ? ' on' : '') + (t.template ? ' t-' + t.template : ' t-coord'));
        row.type = 'button';
        row.id = 'mention-' + i;
        row.setAttribute('role', 'option');
        row.setAttribute('aria-selected', String(i === at));
        row.append(el('span', 'mention-badge', t.level), el('span', 'mention-name', t.label), el('span', 'mention-note', t.note || ''));
        row.addEventListener('mousedown', e => { e.preventDefault(); pick(i); });
        return row;
      }));
      input.setAttribute('aria-activedescendant', 'mention-' + at);
    };
    const update = () => {
      const q = query();
      if (q === null) { close(); return; }
      items = list().filter(t => !q || t.label.toLowerCase().replace(/\s/g, '').includes(q) || t.token.toLowerCase().includes(q));
      if (!items.length) { close(); return; }
      at = Math.min(at, items.length - 1);
      box.hidden = false;
      draw();
    };
    input.addEventListener('input', () => { at = 0; update(); });
    input.addEventListener('click', update);
    input.addEventListener('blur', () => setTimeout(close, 120));
    // capture: this runs before the box's own Enter-sends handler, so Enter picks while the list is open
    input.addEventListener('keydown', e => {
      if (box.hidden || !items.length) return;
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        at = (at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
        draw(); e.preventDefault(); e.stopImmediatePropagation();
      } else if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') {
        pick(at); e.preventDefault(); e.stopImmediatePropagation();
      } else if (e.key === 'Escape') { close(); e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    return { close, update, isOpen: () => !box.hidden };
  }

  // A decision card (2026-12-11 用户：照 Claude 的决定卡片做；推荐也标清楚). spec:
  //   tag, question, why (the reason for the recommendation), options [{label, consequence}], recommended (index or null: no
  //   recommendation, say it is yours to judge), chosen (index, once answered), doneText (answered, but which one is not known),
  //   busy, onChoose(i), more (a node shown folded under the question), draft {choice, node} (a row that needs a sentence first).
  // Choosing (2026-12-11 用户：选中要有令人眼前一亮的动效，像刷脸支付那样连贯): the tap starts a ring of segments spinning beside the
  // option; when the answer lands the spin slows, the segments close into one ring, it fills and the tick draws itself — one
  // movement (room.css .decision-mark). The card is redrawn often, so where the movement is lives here, not in the element:
  // a redraw mid-way carries on from the same moment (a negative delay) instead of starting over or snapping to the end.
  const picking = new Map();   // card id -> the option tapped, until the answer lands
  const landed = new Map();    // card id -> when the answer landed
  const LAND_MS = 1100;
  const SVG = 'http://www.w3.org/2000/svg';
  function mark() {
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('class', 'decision-mark');
    svg.setAttribute('aria-hidden', 'true');
    const ring = document.createElementNS(SVG, 'circle');
    for (const [k, v] of Object.entries({ cx: 12, cy: 12, r: 10, pathLength: 100, class: 'dm-ring' })) ring.setAttribute(k, v);
    const tick = document.createElementNS(SVG, 'path');
    for (const [k, v] of Object.entries({ d: 'M7.4 12.3l3.1 3.1 6.1-6.5', pathLength: 100, class: 'dm-tick' })) tick.setAttribute(k, v);
    svg.append(ring, tick);
    return svg;
  }
  function card(spec) {
    const answered = Number.isInteger(spec.chosen) || Boolean(spec.doneText);
    const id = spec.id || null;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (id && answered && picking.has(id)) { landed.set(id, now); picking.delete(id); }
    if (id && !answered && !spec.busy) picking.delete(id);   // it came back without an answer (an error, or a sentence first)
    const since = id && landed.has(id) ? now - landed.get(id) : Infinity;
    if (since >= LAND_MS) landed.delete(id);
    const box = el('div', 'decision-card need room-card' + (answered ? ' done' : ''));
    if (spec.id) box.dataset.need = spec.id;
    if (spec.tag) box.append(el('div', 'tag', spec.tag));
    box.append(el('div', 'question', spec.question));
    const rec = Number.isInteger(spec.recommended) && spec.options[spec.recommended] ? spec.recommended : null;
    // the reason stays once answered (quieter): taking it away would jump the options up while the tick is drawing
    if (spec.why && (!answered || rec !== null)) {
      const why = el('div', 'evidence decision-why');
      if (rec !== null) why.append(el('b', null, '推荐「' + spec.options[rec].label + '」'), document.createTextNode('：' + spec.why));
      else why.textContent = spec.why;
      box.append(why);
    } else if (!answered && rec === null) box.append(el('div', 'evidence decision-why', '这件事要你判断，我不替你推荐。'));
    if (spec.more) box.append(spec.more);
    const list = el('div', 'decision-options');
    spec.options.forEach((o, i) => {
      const chosen = spec.chosen === i;
      const row = el('div', 'decision-option' + (i === rec ? ' recommended' : '') + (chosen ? ' chosen' : '') + (answered && !chosen ? ' faded' : '')
        + (!answered && id && picking.get(id) === i ? ' picking' : '') + (since < LAND_MS && (chosen || answered) ? ' landing' : ''));
      if (since < LAND_MS) row.style.setProperty('--land-at', -Math.round(since) + 'ms');
      const b = el('button', 'decision-pick');
      b.type = 'button';
      b.disabled = answered || Boolean(spec.busy);
      const words = el('span', 'decision-words');
      const head = el('span', 'decision-label', o.label);
      if (i === rec) head.append(el('span', 'decision-badge', '推荐'));
      words.append(head);
      if (o.consequence) words.append(el('span', 'consequence', o.consequence));
      const tick = el('span', 'decision-tick');
      tick.append(mark());
      b.append(words, tick);
      b.setAttribute('aria-pressed', String(chosen));
      b.setAttribute('aria-label', o.label + (i === rec ? '（推荐）' : '') + (o.consequence ? '：' + o.consequence : ''));
      if (!answered) b.addEventListener('click', () => {
        if (id) { picking.set(id, i); row.classList.add('picking'); }
        spec.onChoose?.(i);
      });
      row.append(b);
      if (!answered && spec.draft && spec.draft.choice === i && spec.draft.node) row.append(spec.draft.node);
      list.append(row);
    });
    box.append(list);
    if (spec.doneText && !Number.isInteger(spec.chosen)) box.append(el('div', 'note route-done', spec.doneText));
    return box;
  }

  // who said it, as a round face at the left of the message: 总 for the project 总管, the floor's number in its colour for a floor
  function avatar(floor) {
    const a = document.createElement('span');
    a.className = 'room-ava ' + (floor ? 't-' + (floor.template || 'build') : 'coord');
    a.setAttribute('aria-hidden', 'true');
    a.textContent = floor ? (floor.level ? floor.level + 'F' : '层') : '总';
    return a;
  }
  // @ 快捷签（2026-12-13）：输入框上方一排小签，项目总管和各层各一个，点一下就把这句话交给它（句首写上 @），再点一次收回给总管。
  // 签子跟着句首的 @ 亮：手打 @2F 也会亮到 2F 那个签上。亮的那块底色从上一个签滑到这一个（Motion，减少动效时直接到位）。
  // `list()` 和 Room.targets 一样；`active` 是现在交给谁（层 id，或 null = 总管）；`onPick(id)` 由页面写进输入框。
  function chips(box, { list, active, onPick }) {
    if (!box) return;
    const items = list() || [];
    const floors = items.filter(t => t.id);
    box.hidden = !floors.length;   // 只有总管时不用选
    const sig = JSON.stringify(items.map(t => [t.id, t.label, t.template || '', t.note || '']));
    if (box.dataset.sig !== sig) {
      box.dataset.sig = sig;
      const glide = el('span', 'mention-chip-glide');
      glide.setAttribute('aria-hidden', 'true');
      box.replaceChildren(glide, ...items.map(t => {
        const b = el('button', 'mention-chip ' + (t.template ? 't-' + t.template : 't-coord'));
        b.type = 'button';
        b.dataset.target = t.id || '';
        b.title = (t.id ? '交给' + t.label : '跟项目总管说') + (t.note ? '（' + t.note + '）' : '');
        b.append(el('span', 'mention-chip-badge', t.level), el('span', 'mention-chip-name', t.id ? t.label.replace(/^\d+F\s*/, '') : '总管'));
        // mousedown keeps the caret in the box; the click itself does the picking
        b.addEventListener('mousedown', e => e.preventDefault());
        b.addEventListener('click', () => onPick?.(t.id && b.classList.contains('on') ? null : t.id));
        return b;
      }));
      box._at = undefined;
    }
    const want = active || '';
    const on = [...box.querySelectorAll('.mention-chip')].find(b => b.dataset.target === want) || null;
    for (const b of box.querySelectorAll('.mention-chip')) {
      b.classList.toggle('on', b === on);
      b.setAttribute('aria-pressed', String(b === on));
    }
    const glide = box.querySelector('.mention-chip-glide');
    if (!glide || box.hidden || !on) { if (glide) glide.hidden = !on; box._at = want; return; }
    glide.hidden = false;
    const was = box._at;
    const from = was !== undefined && was !== want ? { x: parseFloat(glide.style.left) || 0, w: parseFloat(glide.style.width) || 0 } : null;
    const to = { x: on.offsetLeft, w: on.offsetWidth };
    glide.className = 'mention-chip-glide ' + [...on.classList].find(c => c.startsWith('t-'));
    glide.style.left = to.x + 'px';
    glide.style.width = to.w + 'px';
    box._at = want;
    const motion = typeof window !== 'undefined' ? window.Motion : null;
    if (from && from.w && motion) {
      // 先拉长到两个签之间、再收到新签上：像一滴水滑过去，不是瞬移
      motion.animate(glide, [
        { left: from.x + 'px', width: from.w + 'px' },
        { left: Math.min(from.x, to.x) + 'px', width: Math.abs(to.x - from.x) + (to.x > from.x ? to.w : from.w) + 'px', offset: .45 },
        { left: to.x + 'px', width: to.w + 'px' },
      ], { duration: 'slow', easing: 'spring' });
      motion.animate(on, [{ scale: .94 }, { scale: 1 }], { duration: 'base', easing: 'spring' });
    }
  }

  const api = { parse, address, targets, floorLabel, floorToken, picker, card, avatar, chips };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Room = api;
})();

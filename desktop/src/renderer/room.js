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
      template: f.template, note: status ? status(f) : '', swarm: f.swarm || f.steps?.swarmView || null });
    return list;
  }

  // The other projects, under the floors (ask-across.js, 2026-12-26): picking one writes 「@官网 」, and what follows is asked of its 总管.
  // Not on the chips above the box: those are who is in this room. `askAs` is what the computer calls it here (two of one name differ).
  function projectTargets(projects, current) {
    return (projects || []).filter(p => p && p.folder !== current && !p.archived && !p.brief?.folderMissing && (p.askAs || p.name))
      .map(p => ({ id: 'project:' + p.cityId, token: '@' + (p.askAs || p.name), label: p.askAs || p.name, level: '问', project: true, note: '问这个项目' }));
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
        const row = el('button', 'mention-item' + (i === at ? ' on' : '') + (t.template ? ' t-' + t.template : t.project ? ' t-project' : ' t-coord'));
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
    // leaving the box closes the list a moment later (a tap on an item lands first); typing again in the meantime keeps it
    let closing = null;
    input.addEventListener('input', () => { clearTimeout(closing); at = 0; update(); });
    input.addEventListener('click', update);
    input.addEventListener('focus', () => clearTimeout(closing));
    input.addEventListener('blur', () => { clearTimeout(closing); closing = setTimeout(close, 120); });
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
        window.OwnWords?.drop(id);
        if (id) { picking.set(id, i); row.classList.add('picking'); }
        spec.onChoose?.(i);
      });
      row.append(b);
      if (!answered && spec.draft && spec.draft.choice === i && spec.draft.node) row.append(spec.draft.node);
      list.append(row);
    });
    box.append(list);
    if (answered) window.OwnWords?.drop(id);
    else if (spec.onCustom && !spec.busy) box.append(window.OwnWords.keep(id, { send: text => spec.onCustom(text) }));   // none of them will do: said in the person's own words, right here
    if (spec.doneText && !Number.isInteger(spec.chosen)) box.append(el('div', 'note route-done', spec.doneText));
    if (answered) {   // all that is left of it in the 三框 chat (three-pane.css)
      const label = spec.options[spec.chosen]?.label;
      box.append(el('div', 'decision-done', !label ? spec.doneText : /^(?:同意|批准)/.test(label) ? '已批准' : '已确认 · ' + label));
    }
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
  // A research round's report card (2026-12-13, research-report.js): the main number over the rounds as one small curve, the
  // target as a dashed line, the latest round a dot, the best a ring. sparkModel is the arithmetic (test/room.test.js); spark
  // draws it. The line grows each time the room is opened: the room is redrawn often, so a redraw mid-way carries on
  // from the same moment (a negative delay) instead of starting over.
  function sparkModel(rep, W = 300, H = 46) {
    const pts = (rep && Array.isArray(rep.points) ? rep.points : []).filter(p => typeof p.value === 'number' && Number.isFinite(p.value));
    if (!pts.length) return null;
    const m = rep.metric || {}, target = typeof m.target === 'number' && Number.isFinite(m.target) ? m.target : null;
    const vals = pts.map(p => p.value).concat(target === null ? [] : [target]);
    let lo = Math.min(...vals), hi = Math.max(...vals);
    if (lo === hi) { const d = Math.abs(lo) * 0.2 || 1; lo -= d; hi += d; }
    const pad = (hi - lo) * 0.16, top = 4, bottom = H - 4;
    lo -= pad; hi += pad;
    const y = v => +(bottom - (v - lo) / (hi - lo) * (bottom - top)).toFixed(2);
    const x = i => +(pts.length === 1 ? W * 0.94 : i / (pts.length - 1) * W * 0.94).toFixed(2);
    const xy = pts.map((p, i) => [x(i), y(p.value)]);
    const better = (a, b) => (m.op === '>=' ? b > a : b < a);
    let best = 0;
    pts.forEach((p, i) => { if (better(pts[best].value, p.value)) best = i; });
    return { W, H, xy, line: xy.map((q, i) => (i ? 'L' : 'M') + q[0] + ' ' + q[1]).join(' '),
      area: pts.length > 1 ? 'M' + xy.map(q => q[0] + ' ' + q[1]).join(' L') + ' L' + xy[xy.length - 1][0] + ' ' + H + ' L0 ' + H + 'Z' : '',
      goal: target === null ? null : y(target), last: xy[xy.length - 1], best: best === pts.length - 1 ? null : xy[best],
      goalWords: target === null ? '' : '目标 ' + (m.op === '>=' ? '≥ ' : '≤ ') + fmtNum(target) + (m.unit ? ' ' + m.unit : '') };
  }
  const fmtNum = v => (Math.abs(v) >= 100 ? String(Math.round(v)) : String(+v.toFixed(Math.abs(v) >= 10 ? 1 : Math.abs(v) >= 1 ? 2 : 3)));
  const sparkSeen = new Map();   // card id -> when its line was first drawn
  let sparkCount = 0;
  const SPARK_MS = 2200;
  // uncovered left to right (a clip, so it stays exact however wide the card is), the area after it, the dots as the line gets there.
  // Script animations, not CSS ones: redraw.js finishes the CSS entrances of what a redraw merely replaces, and the room is redrawn
  // right after it opens. since: how long ago it began.
  function growSpark(box, since) {
    const M = window.Motion;
    if (!M || since >= SPARK_MS) return;
    const go = (n, frames, duration, delay, easing) => n && M.animate(n, frames, { duration, delay: delay - since, easing, fill: 'backwards' });
    go(box.querySelector('svg'), [{ clipPath: 'inset(-6px 100% -6px 0)' }, { clipPath: 'inset(-6px 0 -6px 0)' }], 1400, 200, 'flow');
    go(box.querySelector('.rep-area'), [{ opacity: 0 }, { opacity: 1 }], 700, 1000, 'out');
    go(box.querySelector('.rep-best'), [{ opacity: 0, scale: .3 }, { opacity: 1, scale: 1 }], 'slow', 1000, 'spring');
    go(box.querySelector('.rep-last'), [{ opacity: 0, scale: .3 }, { opacity: 1, scale: 1 }], 'slow', 1450, 'spring');
  }
  // the room is opened again: its curves grow again (2026-12-23), those still standing in it and those about to be drawn
  function growAgain(root) {
    sparkSeen.clear();
    for (const b of root?.querySelectorAll('.rep-viz') || []) if (b._spark) { sparkSeen.set(b._spark, performance.now()); growSpark(b, 0); }
  }
  function spark(rep, id, onDraft) {
    const g = sparkModel(rep);
    if (!g) return null;
    const box = document.createElement('div');
    box.className = 'rep-viz';
    if (id) box._spark = id;
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (id && !sparkSeen.has(id)) sparkSeen.set(id, now);
    const since = id ? now - sparkSeen.get(id) : Infinity;
    const svg = document.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 ' + g.W + ' ' + g.H);
    svg.setAttribute('preserveAspectRatio', 'none');
    svg.setAttribute('aria-hidden', 'true');
    const add = (tag, attrs) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); svg.append(n); return n; };
    if (g.area) {
      // the area fades downwards, in the floor's colour
      const fade = 'rep-fade-' + (++sparkCount);
      const defs = add('defs', {}), grad = document.createElementNS(SVG, 'linearGradient');
      for (const [k, v] of Object.entries({ id: fade, x1: 0, y1: 0, x2: 0, y2: 1 })) grad.setAttribute(k, v);
      for (const [off, op] of [[0, 0.22], [1, 0]]) {
        const stop = document.createElementNS(SVG, 'stop');
        stop.setAttribute('offset', off); stop.setAttribute('stop-color', 'currentColor'); stop.setAttribute('stop-opacity', op);
        grad.append(stop);
      }
      defs.append(grad);
      add('path', { class: 'rep-area', d: g.area, fill: 'url(#' + fade + ')' });
    }
    if (g.goal !== null) add('line', { class: 'rep-goal-line', x1: 0, x2: g.W, y1: g.goal, y2: g.goal });
    if (rep.points.length > 1) add('path', { class: 'rep-line', d: g.line });
    box.append(svg);
    // the dots are HTML, so they stay round however wide the card is
    const dot = (q, cls) => { const d = document.createElement('span'); d.className = cls; d.style.left = (q[0] / g.W * 100) + '%'; d.style.top = q[1] + 'px'; box.append(d); };
    if (g.best) dot(g.best, 'rep-best');
    dot(g.last, 'rep-last');
    if (g.goalWords) {
      const w = document.createElement('span');
      w.className = 'rep-goal' + (g.goal < g.H / 2 ? ' low' : '');
      w.style.top = g.goal + 'px';
      w.textContent = g.goalWords;
      box.append(w);
    }
    growSpark(box, since);
    const said = rep.points.map(p => (p.n ? '第 ' + p.n + ' 轮 ' : '基线 ') + fmtNum(p.value)).join('，');
    box.setAttribute('role', 'img');
    box.setAttribute('aria-label', (rep.metric?.label || '主指标') + '：' + said + (g.goalWords ? '；' + g.goalWords : ''));
    if (!window.ResearchCharts || rep.points.length !== g.xy.length) return box;
    const wrap = document.createElement('div');
    wrap.append(box);
    const title = rep.metric?.label || '主指标';
    window.ResearchCharts.cursor(wrap, svg, rep.points.map((p, i) => ({
      id: p.n, x: g.xy[i][0], dots: [{ y: g.xy[i][1] }], at: p.at,
      label: p.n ? '第 ' + p.n + ' 轮' : '基线', detail: title + ' ' + Number(p.value.toPrecision(8)) + (rep.metric?.unit ? ' ' + rep.metric.unit : ''),
    })), {
      key: JSON.stringify(['report', rep.request, id]), title, top: 0, bottom: g.H,
      onAsk: onDraft && (p => onDraft('请分析' + p.label + '（' + p.detail + '）的变化原因，下一步应该验证什么？')),
    });
    if (rep.points.length > 1) box.setAttribute('role', 'group');
    return wrap;
  }

  // @ 快捷签（2026-12-13）：输入框上方一排小签，项目总管和各层各一个，点一下就把这句话交给它（句首写上 @），再点一次收回给总管。
  // 签子跟着句首的 @ 亮：手打 @2F 也会亮到 2F 那个签上。亮的那块底色从上一个签滑到这一个（Motion，减少动效时直接到位）。
  // `list()` 和 Room.targets 一样；`active` 是现在交给谁（层 id，或 null = 总管）；`onPick(id)` 由页面写进输入框。
  function chips(box, { list, active, onPick }) {
    if (!box) return;
    const items = list() || [];
    const floors = items.filter(t => t.id);
    box.hidden = !floors.length;   // 只有总管时不用选
    const sig = JSON.stringify(items.map(t => [t.id, t.label, t.template || '', t.note || '', t.swarm ? [t.swarm.status, t.swarm.active, t.swarm.limit] : null]));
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
        // (2026-12-17) the chips are who is in the room now that the room's head of round faces is gone: a floor waiting for you carries
        // a dot, and a running swarm its count of parallel runs (what the faces used to show)
        if (t.note === '等你') b.append(el('span', 'mention-chip-dot'));
        const sv = t.swarm;
        if (sv && sv.status !== 'done') {
          b.classList.add('has-swarm');
          b.title += ' · ' + (sv.scope || '蜂群') + (sv.summary ? '（' + sv.summary + '）' : '');
          b.append(el('span', 'mention-chip-swarm', sv.status === 'active' ? sv.active + '/' + sv.limit : '×' + sv.limit));
        }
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


  // 「/」命令块（2026-12-14 用户：模仿 Antigravity，输入 / 弹出一排命令块，用英文名）。句首（@ 某层之后也行）打 / 就弹出，
  // 接着打字筛选；↑↓←→ 挑、Enter 或 Tab 选、Esc 关。命令表在 ../slash-commands.js（主进程认同一份）。
  // onPick(command, input): 选中后做什么由页面定（/swarm 留在框里等你写事情，/team 这类直接发，/board 打开白板）。
  // 逐级选项（2026-12-14 用户：「/model 打出来之后下面应该给出来具体的任务模块」）：命令写完、空一格，命令块就换成下一级
  // （SlashCommands.next：/model 环节 → 模型，/effort 环节 → 档位，/swarm 几路，/rerun 怎么重跑，/stop /status /review 哪一层），
  // 顶上一行面包屑写着走到哪了。选一项把字接在命令后面；带 send 的选了就发（onOption），带 at 的把这句交给那一层（句首写 @）。
  // 接着打字就按字筛；打的字哪项都不是，命令块就收起，回车照常发出。floors() 给 /stop 这类列层：[{ token, label, note, template, parts? }]；
  // parts 是这层手上那条能单独指定的步骤（floor-steps.js），/model /effort 第一级列出来；句首 @ 了哪层就只列那层的。
  function slashPicker(input, { onPick, onOption, anchor, floors = () => [], activeFloor = () => null,
    available = () => null, rooms = () => [], chapters = () => [],
    commands = () => (typeof window !== 'undefined' ? window.SlashCommands : null) } = {}) {
    const box = el('div', 'slash-pop');
    box.setAttribute('role', 'listbox');
    box.setAttribute('aria-label', '/ 命令');
    box.hidden = true;
    (anchor || input.parentElement).append(box);
    let items = [], at = 0, lead = '', cols = 3, level = null, lastQuery = '';
    const before = () => input.value.slice(0, input.selectionStart ?? input.value.length);
    const query = () => {
      const m = before().match(/^(\s*(?:[@＠][^/／\n]+?\s+)?)[/／]([^\s/／]*)$/);
      if (!m) return null;
      lead = m[1];
      return m[2].toLowerCase();
    };
    // 「/model 写代码 op」: the command and what follows it, when the command is a known one and a space was typed after it
    const deeper = () => {
      const m = before().match(/^(\s*(?:[@＠][^/／\n]+?\s+)?)[/／]([A-Za-z]+)\s([\s\S]*)$/);
      return m ? { lead: m[1], name: m[2].toLowerCase(), args: m[3] } : null;
    };
    const close = () => { box.hidden = true; items = []; level = null; input.removeAttribute('aria-activedescendant'); };
    const put = (value, caret) => {
      input.value = value;
      input.setSelectionRange?.(caret ?? value.length, caret ?? value.length);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.focus();
    };
    const pickCommand = c => {
      const rest = input.value.slice(input.selectionStart ?? input.value.length).replace(/^\S*/, '').replace(/^\s+/, '');
      close();
      put(lead + '/' + c.name + ' ' + rest, (lead + '/' + c.name + ' ').length);
      onPick?.(c, input);
    };
    const pickOption = o => {
      const { name, args } = level, kept = String(args).replace(/\S*$/, '');   // the word being typed is replaced by the choice
      const head = o.at !== undefined ? (o.at ? o.at + ' ' : '') : lead;
      const tail = input.value.slice(input.selectionStart ?? input.value.length).replace(/^\S*/, '').replace(/^\s+/, '');
      const prefix = head + '/' + name + ' ' + kept + (o.value ? o.value + ' ' : '');
      close();
      put(prefix + tail, prefix.length);
      if (o.send) onOption?.(o, input);
    };
    const pick = i => { const it = items[i]; if (!it) return; if (level) pickOption(it); else pickCommand(it); };
    const makeBtn = (c, i) => {
      const b = el('button', 'slash-item ' + (level ? 'slash-opt' + (c.on ? ' rec' : '') + (c.template ? ' t-' + c.template : '') : 'k-' + c.kind) + (i === at ? ' on' : ''));
      b.type = 'button';
      b.id = 'slash-' + i;
      b.setAttribute('role', 'option');
      b.setAttribute('aria-selected', String(i === at));
      if (level) b.append(el('span', 'slash-title', c.title || c.value), el('span', 'slash-note', c.note || ''));
      else {
        b.append(el('span', 'slash-name', '/' + c.name), el('span', 'slash-title', c.title), el('span', 'slash-note', c.note || ''));
        if (c.hint) b.title = '例：' + c.hint;
      }
      b.addEventListener('mousedown', e => { e.preventDefault(); pick(i); });
      return b;
    };
    const draw = () => {
      const head = el('div', 'slash-head');
      if (level) {
        const crumbs = el('span', 'slash-crumbs');
        const said = String(level.args).trim().split(/\s+/).filter(Boolean);
        if (!/\s$/.test(level.args) && level.args) said.pop();
        crumbs.append(el('b', 'slash-crumb-cmd', '/' + level.name), ...said.flatMap(w => [el('i', 'slash-crumb-sep', '›'), el('span', 'slash-crumb', w)]),
          el('i', 'slash-crumb-sep', '›'), el('span', 'slash-crumb-now', level.title));
        head.append(crumbs, el('span', 'slash-keys', (level.hint ? level.hint + ' · ' : '') + '↑↓ 挑 · Enter 选 · Esc 关'));
      } else head.append(el('span', null, '命令（支持中文/英文检索）'), el('span', 'slash-keys', '↑↓←→ 挑 · Enter 选 · Esc 关'));
      const table = commands();
      const bodyNodes = [];
      let firstGrid = null;
      if (!level && !lastQuery && Array.isArray(table?.GROUPS)) {
        const activeTpl = activeFloor?.() || null;
        const grouped = [];
        const seen = new Set();
        if (activeTpl) {
          const pin = items.map((c, i) => ({ c, i })).filter(({ c }) => Array.isArray(c.floors) && c.floors.includes(activeTpl));
          if (pin.length) { grouped.push({ title: '本层常用', list: pin }); for (const x of pin) seen.add(x.i); }
        }
        for (const g of table.GROUPS) {
          const list = items.map((c, i) => ({ c, i })).filter(({ c, i }) => !seen.has(i) && c.group === g.id);
          if (list.length) grouped.push({ title: g.title, list });
        }
        const leftover = items.map((c, i) => ({ c, i })).filter(({ i }) => !grouped.some(g => g.list.some(x => x.i === i)));
        if (leftover.length) grouped.push({ title: '其他', list: leftover });
        for (const sec of grouped) {
          const g = el('div', 'slash-grid');
          g.append(...sec.list.map(({ c, i }) => makeBtn(c, i)));
          if (!firstGrid) firstGrid = g;
          bodyNodes.push(el('div', 'slash-group-title', sec.title), g);
        }
      } else {
        const grid = el('div', 'slash-grid' + (level ? ' slash-options' : ''));
        grid.append(...items.map((c, i) => makeBtn(c, i)));
        firstGrid = grid;
        bodyNodes.push(grid);
      }
      box.replaceChildren(head, ...bodyNodes);
      input.setAttribute('aria-activedescendant', 'slash-' + at);
      cols = Math.max(1, Math.round((firstGrid?.clientWidth || 1) / (firstGrid?.firstElementChild?.offsetWidth || firstGrid?.clientWidth || 1)) || 1);
      box.querySelector('#slash-' + at)?.scrollIntoView?.({ block: 'nearest' });
    };
    const update = () => {
      const table = commands();
      if (!table) { close(); return; }
      const q = query();
      if (q !== null) {
        level = null;
        lastQuery = q;
        const tpl = activeFloor?.() || null;
        items = typeof table.offered === 'function' ? table.offered(q, { floorTemplate: tpl }) : table.match(q);
      } else {
        const d = deeper();
        const step = d && typeof table.next === 'function' && table.match(d.name).some(c => c.name === d.name)
          ? table.next(d.name, d.args, { floors: floors() || [], at: String(d.lead || '').trim(), available: available?.() || null, rooms: rooms?.() || [], chapters: chapters?.() || [] }) : null;
        if (!step) { close(); return; }
        lead = d.lead;
        const was = level && level.name === d.name && level.title === step.title;
        level = { name: d.name, args: d.args, title: step.title, hint: step.hint || '' };
        items = step.items;
        if (!was) at = Math.max(0, items.findIndex(x => x.on));
      }
      if (!items.length) { close(); return; }
      at = Math.min(at, items.length - 1);
      box.hidden = false;
      draw();
    };
    let closing = null;
    input.addEventListener('input', () => { clearTimeout(closing); if (!level) at = 0; update(); });
    input.addEventListener('click', update);
    input.addEventListener('focus', () => clearTimeout(closing));
    input.addEventListener('blur', () => { clearTimeout(closing); closing = setTimeout(close, 120); });
    input.addEventListener('keydown', e => {
      if (box.hidden || !items.length) return;
      const step = { ArrowDown: cols, ArrowUp: -cols, ArrowRight: 1, ArrowLeft: -1 }[e.key];
      if (step) {
        at = Math.min(items.length - 1, Math.max(0, at + step));
        draw(); e.preventDefault(); e.stopImmediatePropagation();
      } else if ((e.key === 'Enter' && !e.shiftKey && !e.isComposing) || e.key === 'Tab') {
        pick(at); e.preventDefault(); e.stopImmediatePropagation();
      } else if (e.key === 'Escape') { close(); e.preventDefault(); e.stopImmediatePropagation(); }
    }, true);
    return { close, update, isOpen: () => !box.hidden };
  }

  const api = { parse, address, targets, projectTargets, floorLabel, floorToken, picker, slashPicker, card, avatar, chips, spark, sparkModel, growAgain };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.Room = api;
})();

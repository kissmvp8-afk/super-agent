'use strict';
// 手机上的项目聊天室（2026-12-13，把手机端换成和电脑一样的「一个聊天室 + @」）。电脑那边的说明见 renderer/room.js：
// 一个项目只有一条对话，项目总管、各层的回答、层间递单、幕后来往都在里面；句首 @ 某层，这句就交给那层。
// 这个文件只放手机特有的几样，认 @、@ 候选、决定卡片都直接用电脑的 renderer/room.js（window.Room），不复制逻辑：
//   · 成员头像一排（项目总管 + 各层，带状态点：在干活 / 等你 / 卡住），点头像在输入框句首放上「@这层」，再点一次取消；
//   · 一层说的话、层间递单（一行淡线）、幕后（一行淡线），点淡线从底部升起一张卡看全文；
//   · 现场：从底部上拉的抽屉，半屏看被 @ 那层（没 @ 就看等你处理的层），全屏看所有层；
//   · 舞台卡：聊天流顶上一张可收起的卡，探究型 = 迷你实验曲线、开发型 = 一行模块胶囊、写作型 = 正在写的章节和待核对数，
//     数据用 renderer/stage.js 里已有的纯函数整理（labLine、capsules、paperModel）；
//   · 底部卡片的手势：拖着跟手，松手按速度和位置决定开合（sheet()）。
// 页面拼 HTML 一律经过 esc()；上面这些纯函数在 test/phone-room.test.js 里测。
(function () {
  const esc = text => String(text ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
  const MAX_FLOORS = 16, MAX_LINES = 3, MAX_POINTS = 24, MAX_CAPSULES = 24, MAX_CHAPTERS = 30;
  const ID = /^[A-Za-z0-9_.:-]{1,120}$/;
  const list = v => (Array.isArray(v) ? v : []);

  // ---- 纯函数 ------------------------------------------------------------------------------------------------------------------
  // Where a floor stands, for the dot on its face: ask (等你), stuck (卡住), work (在干活), done, shell (待建) or idle.
  function floorTone(f) {
    if (!f) return 'idle';
    const rooms = list(f.rooms);
    if (rooms.some(r => r && r.need && (r.need.kind === 'failed' || r.need.kind === 'stuck'))) return 'stuck';
    if (rooms.some(r => r && r.need) || list(f.tickets).some(t => t && t.needsUser)) return 'ask';
    if (rooms.some(r => r && r.running)) return 'work';
    if (f.state === 'shell') return 'shell';
    if (f.state === 'done') return 'done';
    return 'idle';
  }
  const TONE_WORDS = { ask: '等你', stuck: '卡住了', work: '在干活', done: '做完了', shell: '待建', idle: '' };

  // The floors the room can show, top floor first, at most MAX_FLOORS; anything without an id and a name is left out.
  function roomFloors(floors) {
    return list(floors).filter(f => f && typeof f.id === 'string' && ID.test(f.id) && typeof f.name === 'string' && f.name && !f.virtual)
      .slice(0, MAX_FLOORS).sort((a, b) => (Number(b.level) || 0) - (Number(a.level) || 0));
  }

  // What the 现场 drawer shows first: the floor the box's @ names; with none, the floors waiting on you; with none of those, the
  // ones working. The rest is under 「全部各层」 (the drawer pulled to full height).
  function sceneFocus(floors, at) {
    const all = roomFloors(floors);
    const named = at && all.find(f => f.id === at);
    if (named) return { focus: [named], why: 'at' };
    const waiting = all.filter(f => ['ask', 'stuck'].includes(floorTone(f)));
    if (waiting.length) return { focus: waiting, why: 'wait' };
    const working = all.filter(f => floorTone(f) === 'work');
    return { focus: working, why: working.length ? 'work' : 'none' };
  }

  // The chat room's entries from the floors: what was said to each floor and its answers, the 递单 that reached it (one quiet
  // line, or a decision card when it waits for you) and the 幕后 threads. Each has `at` for sorting into the 总管's messages.
  function floorEntries(floors, backstage) {
    const out = [];
    const all = roomFloors(floors);
    for (const f of all) {
      for (const m of list(f.chat).slice(-30)) if (m && m.id && typeof m.text === 'string') out.push({ at: Number(m.at) || 0, key: 'fc:' + f.id + ':' + m.id, floor: f, said: m });
      for (const t of list(f.tickets)) {
        if (!t || !t.id || t.to !== f.id) continue;
        out.push(t.needsUser ? { at: Number(t.at) || 0, key: 'ticket:' + t.id, floor: f, ticket: t } : { at: Number(t.at) || 0, key: 'handoff:' + t.id, floor: f, handoff: t });
      }
    }
    for (const t of list(backstage)) {
      const f = t && all.find(x => x.id === t.floor);
      if (f && t.id) out.push({ at: Number(t.at) || 0, key: 'bs:' + t.id, floor: f, backstage: t });
    }
    return out;
  }

  // The project's stage card: which kind it shows (its type decides, as on the computer: a research floor makes it 探究型, a
  // writing floor 写作型, else 开发型) and which requests to read for it. Null when there is nothing to draw yet.
  function stageKind(floors, items) {
    const all = roomFloors(floors);
    const research = all.find(f => f.template === 'research' && f.state !== 'shell' && list(f.rooms).length);
    if (research) return { kind: 'lab', floor: research, requests: list(research.rooms).map(r => r.id).filter(id => ID.test(String(id))).slice(0, MAX_LINES) };
    const writing = all.find(f => f.template === 'writing' && f.state !== 'shell' && list(f.rooms).length);
    if (writing) {
      const room = list(writing.rooms).find(r => !r.done) || list(writing.rooms)[0];
      return room && ID.test(String(room.id)) ? { kind: 'paper', floor: writing, requests: [room.id] } : null;
    }
    const placed = new Map();
    for (const f of all) for (const r of list(f.rooms)) placed.set(r.id, f);
    const build = list(items).filter(i => i && i.total > 0 && ID.test(String(i.id)) && (!placed.has(i.id) || placed.get(i.id).template === 'build'));
    if (!build.length) return null;
    const open = build.filter(i => i.stage !== 'applied');
    const shown = (open.length ? open : build.slice(0, 1)).slice(0, 2);
    return { kind: 'build', floor: placed.get(shown[0].id) || null, requests: shown.map(i => i.id) };
  }

  // The phone's experiment card (neighborhood.js experimentCard: thresholds and rounds' verdicts) as Stage.labLine reads it.
  function labView(card, request) {
    if (!card || typeof card !== 'object') return null;
    const thresholds = list(card.charts && card.charts.thresholds);
    const first = thresholds[0];
    const passOf = v => !first || typeof v !== 'number' ? false : first.op === '<=' ? v <= Number(first.target) : v >= Number(first.target);
    return {
      request, goal: String(card.goal || ''), status: card.status, best: null,
      roadmap: { thresholds },
      rounds: list(card.charts && card.charts.rounds).slice(-MAX_POINTS).map(r => ({ n: r.n, title: r.title, step: 'decided',
        verdict: list(r.verdict).map(v => ({ key: v.key, value: v.value, pass: v.key === (first && first.key) ? passOf(v.value) : false })) })),
      running: Boolean(card.live) || card.status === 'running',
      ask: card.kind ? { kind: card.kind } : null,
    };
  }

  // ---- 画 --------------------------------------------------------------------------------------------------------------------
  const levelOf = f => (f.level ? f.level + 'F' : '层');
  // the row of faces at the top: the 总管, then every floor; the one the box's @ names is ringed
  function facesHtml(floors, at) {
    const face = (id, cls, pic, name, tone, on, sv = null) => {
      const st = sv && ['active', 'armed', 'done', 'idle', 'unsupported'].includes(sv.status) ? sv.status : (sv ? 'armed' : '');
      const swBadge = sv && st !== 'done'
        ? '<span class="room-face-swarm" aria-hidden="true">' + esc(st === 'active' ? sv.active + '/' + sv.limit : '×' + sv.limit) + '</span>'
        : '';
      const swTip = sv ? '，' + (sv.scope || '蜂群') + (sv.summary ? '：' + sv.summary : '') : '';
      return '<button type="button" class="m-face ' + cls + (on ? ' on' : '') + (tone ? ' is-' + tone : '') + (sv ? ' has-swarm s-' + st : '') + '" data-face="' + esc(id)
        + '" aria-pressed="' + on + '" aria-label="' + esc(name + (TONE_WORDS[tone] ? '，' + TONE_WORDS[tone] : '') + swTip + (id ? (on ? '，再点一下取消 @' : '，点一下 @ 这一层') : '')) + '">'
        + '<span class="m-face-pic">' + esc(pic) + '</span>' + swBadge + '<span class="m-face-name">' + esc(name) + '</span></button>';
    };
    return face('', 'coord', '总', '项目总管', 'coord', !at)
      + roomFloors(floors).map(f => face(f.id, 't-' + (f.template || 'build'), levelOf(f), f.name, floorTone(f), at === f.id, f.swarm || f.steps?.swarmView || null)).join('');
  }

  const clock = at => { const t = new Date(at); return String(t.getHours()).padStart(2, '0') + ':' + String(t.getMinutes()).padStart(2, '0'); };
  const paras = text => String(text || '').split(/\n+/).filter(Boolean).map(l => '<p>' + esc(l) + '</p>').join('');
  // one entry of a floor in the stream (the 总管's own words are drawn by app.js, as before)
  function entryHtml(e, { cont = false } = {}) {
    const f = e.floor, t = 't-' + (f.template || 'build');
    if (e.said) {
      const m = e.said, time = m.at ? '<span class="m-time">' + clock(m.at) + '</span>' : '';
      if (m.role === 'user') return '<div class="turn m-mine" data-id="' + esc(e.key) + '"><div class="me"><span class="room-at ' + t + '">' + esc(window.Room ? window.Room.floorToken(f) : '@' + f.name) + '</span> ' + esc(m.text) + time + '</div></div>';
      return '<div class="turn m-msg' + (cont ? ' cont' : '') + '" data-id="' + esc(e.key) + '"><span class="room-ava ' + t + '" aria-hidden="true">' + esc(levelOf(f)) + '</span>'
        + '<div class="m-body"><p class="m-who">' + esc(f.name + (m.who ? ' · ' + m.who : '')) + '</p><div class="m-bubble">' + paras(m.text) + time + '</div></div></div>';
    }
    if (e.handoff) {
      const h = e.handoff;
      return '<button type="button" class="m-line" data-id="' + esc(e.key) + '" data-read="' + esc(e.key) + '"><span class="m-line-tag">层间递单</span>'
        + '<span class="m-line-text"><b class="' + t + '">' + esc(f.name) + '</b> ' + esc(String(h.text || '').split('\n')[0]) + '</span>' + chevron + '</button>';
    }
    if (e.backstage) {
      const b = e.backstage;
      return '<button type="button" class="m-line bs" data-id="' + esc(e.key) + '" data-read="' + esc(e.key) + '"><span class="m-line-tag">幕后</span>'
        + '<span class="m-line-text"><b class="' + t + '">' + esc(f.name) + '</b> ' + esc(b.title) + '</span><span class="m-line-n">' + list(b.lines).length + ' 句</span>' + chevron + '</button>';
    }
    // a 递单 waiting for you: the floor asks, its decision card is put in the slot by app.js (Room.card, the computer's own)
    return '<div class="turn m-msg asks" data-id="' + esc(e.key) + '"><span class="room-ava ' + t + '" aria-hidden="true">' + esc(levelOf(f)) + '</span>'
      + '<div class="m-body"><p class="m-who">' + esc(f.name) + ' <span class="room-at-you">@你</span></p><div class="m-card" data-card="' + esc(e.key) + '"></div></div></div>';
  }
  const chevron = '<svg class="m-chev" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';

  // the whole of a 递单 or a 幕后 thread, for the sheet that rises from the bottom
  const TICKET_WORDS = { open: '等对方接', running: '在做', done: '做完了', declined: '退回了', waiting: '等你' };
  function readerHtml(e, floors) {
    const f = e.floor;
    if (e.handoff) {
      const h = e.handoff, from = roomFloors(floors).find(x => x.id === h.from);
      return '<p class="sheet-kicker">层间递单 · 不用你管</p><h2>' + esc((from ? from.name + ' → ' : '') + f.name) + '</h2>' + paras(h.text)
        + (h.why ? '<p class="muted">为什么：' + esc(h.why) + '</p>' : '') + (TICKET_WORDS[h.status] ? '<p class="sheet-state">' + esc(TICKET_WORDS[h.status]) + '</p>' : '');
    }
    const b = e.backstage;
    return '<p class="sheet-kicker">幕后 · ' + esc(f.name) + '</p><h2>' + esc(b.title) + '</h2><div class="bs-lines">'
      + list(b.lines).map(l => '<div class="bs-line"><p class="bs-who">' + esc(l.who + (l.to ? ' → ' + l.to : '') + (l.tone ? ' · ' + l.tone : '')) + '</p><div class="bs-text">' + paras(l.text) + '</div></div>').join('')
      + '</div>';
  }

  function swarmTag(f) {
    const sv = f && (f.swarm || f.steps?.swarmView);
    if (!sv) return '';
    const text = sv.status === 'active' ? '蜂群 ' + sv.active + '/' + sv.limit + '路'
      : sv.status === 'done' ? '蜂群完成'
      : sv.status === 'unsupported' ? '蜂群 ×' + sv.asked + '（顺序）'
      : '蜂群 ×' + sv.limit;
    const st = ['active', 'armed', 'done', 'idle', 'unsupported'].includes(sv.status) ? sv.status : 'armed';
    return '<span class="m-swarm-tag s-' + st + '">' + esc(text) + '</span>';
  }

  function sceneCardSub(f) {
    const tone = floorTone(f);
    const sv = f.swarm || f.steps?.swarmView;
    return sv && sv.status === 'active' ? sv.scope + ' · ' + sv.summary : (TONE_WORDS[tone] || (f.handoff || f.goal || ''));
  }
  function sceneLineSub(f) {
    const sv = f.swarm || f.steps?.swarmView;
    return sv && sv.status === 'active' ? sv.scope + ' · ' + sv.summary : (TONE_WORDS[floorTone(f)] || (list(f.rooms).length ? list(f.rooms).length + ' 条需求' : '还没有需求'));
  }
  function sceneRoomsHtml(f) {
    const room = r => '<li><button type="button" class="srow" data-open="' + esc(r.id) + '"><span class="ring ' + (r.done ? 'done' : r.need ? 'ask' : r.running ? 'turning' : '') + '"></span>'
      + '<span class="t"><b>' + esc(r.text) + '</b><span>' + esc(r.need ? r.need.words : r.words || '') + '</span></span></button></li>';
    return list(f.rooms).slice(0, 8).map(room).join('');
  }
  function sceneStructKey(floors, at) {
    const all = roomFloors(floors);
    const { focus, why } = sceneFocus(floors, at);
    return all.map(f => f.id).join(',') + '|' + (at || '') + '|' + why + ':' + focus.map(f => f.id).join(',');
  }

  // the 现场 drawer: the floors in focus with their requests and steps (FloorSteps mounts into [data-steps]), then every floor
  function sceneHtml(floors, at) {
    const all = roomFloors(floors);
    if (!all.length) return '<p class="muted scene-empty">这个项目还没有分层。说一句想做什么，项目总管会把它放进合适的一层。</p>';
    const { focus, why } = sceneFocus(floors, at);
    const head = { at: '你 @ 的这一层', wait: '等你处理的层', work: '正在干活的层', none: '现在没有层在干活' }[why];
    const card = f => {
      const sv = f.swarm || f.steps?.swarmView;
      const roomsHtml = sceneRoomsHtml(f);
      return '<section class="sfloor t-' + esc(f.template || 'build') + (sv ? ' has-swarm s-' + esc(sv.status || 'armed') : '') + '" data-scene-floor="' + esc(f.id) + '">'
        + '<div class="sfloor-head"><span class="room-ava t-' + esc(f.template || 'build') + '" aria-hidden="true">' + esc(levelOf(f)) + '</span>'
        + '<span class="sfloor-name"><b>' + esc(f.name) + swarmTag(f) + '</b><span>' + esc(sceneCardSub(f)) + '</span></span>'
        + '<button type="button" class="sfloor-at" data-face="' + esc(f.id) + '">' + (at === f.id ? '取消 @' : '@ 它') + '</button></div>'
        + (f.goal ? '<p class="sfloor-goal">' + esc(f.goal) + '</p>' : '')
        + '<div class="floor-steps-slot" data-steps="' + esc(f.id) + '"></div>'
        + (roomsHtml ? '<ul class="srooms">' + roomsHtml + '</ul>' : '')
        + '<button type="button" class="sfloor-office" data-office="' + esc(f.id) + '">看这一层的办公室</button></section>';
    };
    const line = f => '<button type="button" class="sline" data-scene-go="' + esc(f.id) + '"><span class="room-ava t-' + esc(f.template || 'build') + '" aria-hidden="true">' + esc(levelOf(f)) + '</span>'
      + '<span class="t"><b>' + esc(f.name) + swarmTag(f) + '</b><span>' + esc(sceneLineSub(f)) + '</span></span>' + chevron + '</button>';
    const rest = all.filter(f => !focus.includes(f));
    return '<p class="scene-kicker">' + esc(head) + '</p>' + (focus.length ? focus.map(card).join('') : '<p class="muted scene-empty">各层都在等新的事。</p>')
      + (rest.length ? '<p class="scene-kicker">全部各层</p><div class="slines">' + rest.map(line).join('') + '</div>' : '');
  }
  // the one line on the drawer's handle
  function scenePeek(floors, at) {
    const all = roomFloors(floors);
    if (!all.length) return '现场';
    const named = at && all.find(f => f.id === at);
    if (named) {
      const sv = named.swarm || named.steps?.swarmView;
      const sw = sv && sv.status === 'active' ? ' · 蜂群 ' + sv.active + '/' + sv.limit + '路' : '';
      return '现场 · ' + named.name + (TONE_WORDS[floorTone(named)] ? ' ' + TONE_WORDS[floorTone(named)] : '') + sw;
    }
    const n = t => all.filter(f => floorTone(f) === t).length;
    const swActive = all.reduce((sum, f) => { const sv = f.swarm || f.steps?.swarmView; return sum + (sv && sv.status === 'active' ? (sv.active || 0) : 0); }, 0);
    const parts = [
      swActive && '蜂群 ' + swActive + ' 路并行',
      n('ask') + n('stuck') && (n('ask') + n('stuck')) + ' 层等你',
      n('work') && n('work') + ' 层在干活',
    ].filter(Boolean);
    return '现场 · ' + (parts.join('，') || all.length + ' 层');
  }

  // ---- the stage card -----------------------------------------------------------------------------------------------------------
  const fmt = v => (v === null || v === undefined ? '—' : Math.abs(v) >= 100 ? String(Math.round(v)) : String(+Number(v).toFixed(Math.abs(v) >= 10 ? 1 : 2)));
  // a small line chart, plain SVG (no inline styles: the page's rules forbid them), one polyline per experiment line
  function sparkSvg(lines, { w = 300, h = 74, big = false } = {}) {
    const S = window.Stage;
    const drawn = lines.filter(l => l && l.points.length);
    if (!drawn.length || !S) return '';
    const [lo, hi] = S.domain(drawn);
    const xs = Math.max(2, ...drawn.map(l => l.points.length));
    const pad = big ? 10 : 6;
    const x = i => pad + (w - pad * 2) * (xs === 1 ? 0.5 : i / (xs - 1));
    const y = v => pad + (h - pad * 2) * (1 - (v - lo) / ((hi - lo) || 1));
    let out = '<svg class="m-spark" viewBox="0 0 ' + w + ' ' + h + '" preserveAspectRatio="none" role="img" aria-label="实验曲线">';
    const target = drawn[0].metric && Number(drawn[0].metric.target);
    if (Number.isFinite(target)) out += '<line class="m-target" x1="0" x2="' + w + '" y1="' + y(target).toFixed(1) + '" y2="' + y(target).toFixed(1) + '"/>';
    drawn.forEach((l, k) => {
      const pts = l.points.slice(-MAX_POINTS);
      out += '<polyline class="m-line-' + k + '" points="' + pts.map((p, i) => x(i).toFixed(1) + ',' + y(p.value).toFixed(1)).join(' ') + '"/>';
      const last = pts[pts.length - 1];
      out += '<circle class="m-dot-' + k + (l.live ? ' live' : '') + '" cx="' + x(pts.length - 1).toFixed(1) + '" cy="' + y(last.value).toFixed(1) + '" r="' + (big ? 4 : 3) + '"/>';
    });
    return out + '</svg>';
  }
  // the run going on now: a ring that fills with the round's progress
  const ringHtml = p => '<svg class="m-ring" viewBox="0 0 20 20" aria-hidden="true"><circle class="m-ring-bg" cx="10" cy="10" r="8"/><circle class="m-ring-fg" cx="10" cy="10" r="8" pathLength="100" stroke-dasharray="'
    + Math.round(Math.max(.05, Math.min(1, p)) * 100) + ' 100"/></svg>';

  const STOP_WORDS = { queue: '排队', doing: '在做', gate: '等你验收', done: '已交付' };
  // the card, folded or not; `big` is the full-screen sheet's drawing of the same
  function stageHtml(model, { folded = false, big = false } = {}) {
    if (!model) return '';
    const S = window.Stage;
    let title = '', line = '', body = '';
    if (model.kind === 'lab') {
      const lines = list(model.lines).filter(Boolean);
      const metric = lines.find(l => l.metric)?.metric;
      const live = lines.find(l => l.live);
      title = '实验曲线';
      line = live ? '「' + live.name + '」' + (live.live.word || '在跑') : lines.length ? lines.length + ' 条实验线' + (metric ? ' · ' + (metric.label || metric.key) : '') : '还没跑出数';
      body = sparkSvg(lines, big ? { w: 340, h: 200, big: true } : {})
        + '<ul class="m-legend">' + lines.map((l, k) => {
          const last = l.points[l.points.length - 1];
          return '<li class="k' + k + '"><i></i><span>' + esc(l.name) + '</span><b>' + (last ? fmt(last.value) + (metric && metric.unit ? ' ' + esc(metric.unit) : '') : '—') + '</b>'
            + (l.live ? ringHtml(l.live.progress) : l.ask ? '<em>等你</em>' : '') + '</li>';
        }).join('') + '</ul>'
        + (big && metric ? '<p class="muted">门槛：' + esc(metric.label || metric.key) + ' ' + esc(metric.op || '≥') + ' ' + esc(fmt(Number(metric.target))) + (metric.unit ? ' ' + esc(metric.unit) : '') + '</p>' : '');
    } else if (model.kind === 'build') {
      const caps = list(model.capsules).slice(0, MAX_CAPSULES);
      const n = s => caps.filter(c => c.stop === s).length;
      title = '模块';
      line = [n('doing') && n('doing') + ' 个在做', n('gate') && n('gate') + ' 个等你验收', caps.length && n('done') + ' / ' + caps.length + ' 已交付'].filter(Boolean).join(' · ') || '还没拆出模块';
      const pill = c => '<button type="button" class="m-cap s-' + c.stop + '" data-open="' + esc(c.request) + '"><span class="m-cap-dot"></span><span class="m-cap-name">' + esc(c.module.name || '模块') + '</span>'
        + (big ? '<span class="m-cap-meta">' + esc(S ? S.capsuleMeta(c) || STOP_WORDS[c.stop] : STOP_WORDS[c.stop]) + '</span>' : '') + '</button>';
      body = big ? ['gate', 'doing', 'queue', 'done'].filter(s => n(s)).map(s => '<p class="scene-kicker">' + STOP_WORDS[s] + ' · ' + n(s) + '</p><div class="m-caps col">' + caps.filter(c => c.stop === s).map(pill).join('') + '</div>').join('')
        : '<div class="m-caps">' + caps.map(pill).join('') + '</div>';
    } else if (model.kind === 'paper') {
      const p = model.paper;
      if (!p) return '';
      const chapters = list(p.chapters).slice(0, MAX_CHAPTERS);
      const now = chapters.find(c => c.state === 'writing') || chapters[p.focus] || chapters[0];
      const checks = list(p.notes).filter(x => x.kind === 'check' || x.kind === 'block').length;
      title = '稿件';
      line = (now ? (now.state === 'writing' ? '正在写「' : '「') + now.title + '」' : '还没开写') + (checks ? ' · ' + checks + ' 处待核对' : '');
      const WORDS = { writing: '在写', notes: '有批注', done: '写好了', revising: '在改', todo: '没开始' };
      body = '<ol class="m-chapters' + (big ? ' big' : '') + '">' + chapters.slice(0, big ? MAX_CHAPTERS : 6).map(c => '<li class="c-' + esc(c.state) + '"><span>' + esc(c.title) + '</span><em>' + esc(WORDS[c.state] || '') + '</em></li>').join('') + '</ol>'
        + (big && p.notes.length ? '<p class="scene-kicker">页边批注</p>' + p.notes.map(x => '<div class="m-note n-' + esc(x.kind) + '"><b>' + esc(x.by) + '</b>' + paras(x.text) + '</div>').join('') : '');
    }
    if (big) return '<p class="sheet-kicker">' + esc(model.floor ? model.floor.name : '项目') + '</p><h2>' + esc(title) + '</h2><p class="muted">' + esc(line) + '</p>' + body;
    return '<div class="stage-top"><button type="button" class="stage-open" data-stage-open><span class="stage-title">' + esc(title) + '</span><span class="stage-line">' + esc(line) + '</span></button>'
      + '<button type="button" class="stage-fold" data-stage-fold aria-expanded="' + !folded + '" aria-label="' + (folded ? '展开' : '收起') + '"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 10l5 5 5-5"/></svg></button></div>'
      + (folded ? '' : '<div class="stage-body" data-stage-open>' + body + '</div>');
  }

  // ---- a bottom sheet you can drag --------------------------------------------------------------------------------------------
  // snaps: heights as fractions of the window, lowest first. The sheet follows the finger on its handle (or its top, when its
  // content is scrolled to the top); let go, it goes to the snap the motion points at: a quick flick goes on in its direction,
  // a slow drop to the nearest; below the lowest by a third, or flicked down from it, it closes.
  function sheet(el, { snaps = [0.5, 0.92], onClose, onSnap } = {}) {
    const handle = el.querySelector('[data-grab]') || el;
    const body = el.querySelector('.sheet-body') || el;
    let at = 0, start = null;
    const H = () => window.innerHeight;
    const set = (px, animate) => {
      el.classList.toggle('dragging', !animate);
      el.style.setProperty('--sheet-h', Math.max(0, Math.round(px)) + 'px');
    };
    function open(i = 0) {
      at = Math.max(0, Math.min(snaps.length - 1, i));
      el.hidden = false;
      el.classList.add('open');
      requestAnimationFrame(() => set(snaps[at] * H(), true));
      onSnap?.(at);
    }
    function close() {
      if (el.hidden) return;
      el.classList.remove('open');
      set(0, true);
      const done = () => { if (!el.classList.contains('open')) el.hidden = true; };
      const reduce = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
      if (reduce) done(); else setTimeout(done, (window.Motion ? window.Motion.ms('base') : 280) + 60);
      onClose?.();
    }
    const down = e => {
      if (e.button > 0 || el.classList.contains('docked')) return;   // a column beside the chat (wide screens) is not dragged
      if (e.currentTarget === body && body.scrollTop > 0) return;
      start = { y: e.clientY, h: el.getBoundingClientRect().height, t: performance.now(), lastY: e.clientY, lastT: performance.now(), v: 0, moved: false, id: e.pointerId };
    };
    const move = e => {
      if (!start || e.pointerId !== start.id) return;
      const dy = e.clientY - start.y;
      if (!start.moved && Math.abs(dy) < 6) return;
      if (!start.moved) { start.moved = true; try { el.setPointerCapture(e.pointerId); } catch { /* fine */ } }
      const now = performance.now();
      start.v = (e.clientY - start.lastY) / Math.max(1, now - start.lastT);
      start.lastY = e.clientY; start.lastT = now;
      set(Math.min(H() * snaps[snaps.length - 1] + 24, start.h - dy), false);
      e.preventDefault();
    };
    const up = e => {
      if (!start || e.pointerId !== start.id) return;
      const s = start; start = null;
      if (!s.moved) { el.classList.remove('dragging'); return; }
      const h = el.getBoundingClientRect().height / H();
      const v = s.v;   // px per ms, down is positive
      let next;
      if (v > 0.6) next = snaps.reduce((best, x, i) => (x < h - 0.02 ? i : best), -1);   // flicked down: the next snap below, or shut
      else if (v < -0.6) { next = snaps.findIndex(x => x > h + 0.02); if (next < 0) next = snaps.length - 1; }   // flicked up
      else {
        if (h < snaps[0] * 0.66) next = -1;
        else next = snaps.reduce((best, x, i) => (Math.abs(x - h) < Math.abs(snaps[best] - h) ? i : best), 0);
      }
      if (next < 0) close(); else { at = next; set(snaps[at] * H(), true); onSnap?.(at); }
    };
    for (const t of new Set([handle, body])) t.addEventListener('pointerdown', down);
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
    window.addEventListener('resize', () => { if (el.classList.contains('open')) set(snaps[at] * H(), true); });
    return { open, close, get at() { return at; }, get isOpen() { return el.classList.contains('open'); } };
  }

  const api = { floorTone, roomFloors, sceneFocus, floorEntries, stageKind, labView, facesHtml, entryHtml, readerHtml, swarmTag, sceneCardSub, sceneLineSub, sceneRoomsHtml, sceneStructKey, sceneHtml, scenePeek, stageHtml, sheet, TONE_WORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.PhoneRoom = api;
})();

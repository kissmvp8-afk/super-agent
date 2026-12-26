'use strict';
// Live multi-lane collaboration stream + inline review queue for 「蜂群协作」.
// Exposes window.CollabStream in the renderer and pure layout/derivation helpers via module.exports for unit tests.
(() => {
  const DEFAULT_UNDO_MS = 4000;
  const MAX_LANES = 6;
  const MAX_EVENTS = 40;
  const MAX_PENDING = 12;
  const SVG_NS = 'http://www.w3.org/2000/svg';

  const ALLOW_ACTIONS = Object.freeze([
    'work-answer', 'work-decide-all', 'work-decide', 'work-retry', 'work-go-on', 'work-halt',
    'outline-revise', 'doc-confirm-evidence', 'doc-revise-section', 'doc-supply', 'doc-start',
    'field-verdict', 'paper-left', 'review-choice', 'research-confirm', 'research-choose',
    'research-end', 'research-retry', 'research-pivot', 'research-stop', 'research-joint',
    'research-redo-synthesis', 'ticket-decide', 'floor-reopen', 'drop-lane',
  ]);

  const TOOL_LABELS = {
    agent: '派生帮手', task: '委派任务', websearch: '联网检索', web_search: '联网检索', search: '检索',
    webfetch: '读取网页', fetch: '读取网页', edit: '编辑', multiedit: '批量编辑', write: '写入',
    read: '读取', grep: '检索内容', glob: '查找文件', shell: '运行命令', bash: '运行命令',
    exec: '执行', todowrite: '更新计划',
  };

  const STATE_BADGE = {
    working: '进行中', doing: '进行中', done: '已推进', returned: '已交回',
    wait: '等你处理', pending: '等回单', failed: '受阻', stuck: '受阻',
    queued: '已开始', cancelled: '已停下',
  };

  function pad2(n) { return n < 10 ? '0' + n : String(n); }

  function formatClock(ts) {
    const num = Number(ts);
    if (ts == null || !Number.isFinite(num) || num <= 0) return '';
    const d = new Date(num);
    if (Number.isNaN(d.getTime())) return '';
    return pad2(d.getHours()) + ':' + pad2(d.getMinutes());
  }

  function formatElapsed(ms) {
    if (!Number.isFinite(ms) || ms < 0) return '';
    if (ms < 1000) return '< 1 秒';
    if (ms < 60000) return Math.round(ms / 1000) + ' 秒';
    return (ms / 60000).toFixed(1) + ' 分钟';
  }

  function laneTone(slot) {
    const idx = ((Number(slot) || 0) % MAX_LANES + MAX_LANES) % MAX_LANES;
    return 'cs-slot-' + idx;
  }

  function badgeTone(state, badge) {
    const s = String(state || '');
    const b = String(badge || '');
    if (s === 'failed' || s === 'stuck' || b === '受阻') return 'red';
    if (b === '已退回' || s === 'wait' || s === 'pending' || b === '等你处理') return 'gold';
    if (s === 'working' || s === 'doing' || b === '进行中' || b === '核查中') return 'blue';
    if (s === 'done' || s === 'returned' || b === '已通过' || b === '已交回' || b === '已推进') return 'green';
    if (s === 'queued' || b === '已开始') return 'purple';
    return 'gray';
  }

  function normalizeStatus(raw) {
    const s = String(raw || '').toLowerCase();
    if (s === 'working' || s === 'doing' || s === 'busy' || s === 'running' || s === 'now') return 'working';
    if (s === 'wait' || s === 'waiting' || s === 'ask' || s === 'pending') return 'wait';
    if (s === 'failed' || s === 'stuck' || s === 'bad' || s === 'error') return 'failed';
    if (s === 'done' || s === 'returned' || s === 'ok' || s === 'completed') return 'done';
    return 'queued';
  }

  function actorLabel(actor, who) {
    if (!actor) return '';
    if (typeof actor === 'string') return actor;
    if (typeof who === 'function') {
      const s = who(actor);
      if (s) return s;
    }
    if (actor.machine) return '训练机';
    return [actor.provider, actor.model].filter(Boolean).join(' · ');
  }

  function actorKey(actor) {
    if (!actor) return '';
    if (typeof actor === 'string') return actor;
    if (actor.provider) return String(actor.provider);
    if (actor.machine) return '训练机';
    return String(actor.model || '');
  }

  // Build normalized lanes, pending cards, stream events, and workingCount.
  // Uses backend-projected arrays when present and falls back cleanly for legacy/offline fixtures.
  function deriveStreamData(item, who) {
    const data = item?.data || {};
    const room = item?.room || {};
    const floor = item?.f || {};
    const steps = item?.steps || data.plan?.steps || [];
    const calls = item?.calls || data.calls || [];
    const fmtWho = a => actorLabel(a, who);

    // 1. Lanes
    let lanes;
    if (Array.isArray(data.lanes) && data.lanes.length) {
      lanes = data.lanes.slice(0, MAX_LANES).map((l, i) => ({
        id: String(l.id || (i === 0 ? 'main' : 'lane:' + i)),
        label: String(l.label || (i === 0 ? (floor.name || '主线') : '分支 ' + i)),
        kind: String(l.kind || (i === 0 ? 'main' : 'fork')),
        provider: l.provider || null,
        model: l.model || null,
        status: normalizeStatus(l.status),
        colorSlot: Number.isInteger(l.colorSlot) ? l.colorSlot % MAX_LANES : i % MAX_LANES,
        canDrop: Boolean(l.canDrop),
        dropKey: l.dropKey || null,
      }));
      if (!lanes.some(l => l.id === 'main')) {
        lanes.unshift({
          id: 'main',
          label: floor.name || '主线',
          kind: 'main',
          provider: null,
          model: null,
          status: normalizeStatus(item?.state || (room.done ? 'done' : 'queued')),
          colorSlot: 0,
          canDrop: false,
          dropKey: null,
        });
        lanes = lanes.slice(0, MAX_LANES);
      }
    } else {
      lanes = [{
        id: 'main',
        label: floor.name || '主线',
        kind: 'main',
        provider: null,
        model: null,
        status: normalizeStatus(item?.state || (room.done ? 'done' : 'queued')),
        colorSlot: 0,
        canDrop: false,
        dropKey: null,
      }];
      const addLane = lane => {
        if (lanes.length >= MAX_LANES || lanes.some(x => x.id === lane.id)) return;
        lanes.push({ ...lane, colorSlot: lanes.length % MAX_LANES });
      };
      if (data.review?.branches?.length) {
        data.review.branches.forEach((b, i) => addLane({
          id: 'seat:' + i,
          label: b.name || ('审稿 ' + (i + 1)),
          kind: 'review',
          provider: b.provider || null,
          model: b.model || null,
          status: normalizeStatus(b.status),
          canDrop: false,
          dropKey: null,
        }));
      } else if (data.search?.length) {
        data.search.forEach((b, i) => addLane({
          id: 'search:' + (b.provider || i),
          label: b.name || b.group || ('检索 ' + (i + 1)),
          kind: 'search',
          provider: b.provider || null,
          model: b.model || null,
          status: normalizeStatus(b.status),
          canDrop: b.status === 'working',
          dropKey: b.name ? ('ai:' + b.name) : null,
        }));
      } else if (room.run?.lanes?.length) {
        room.run.lanes.forEach((l, i) => addLane({
          id: String(l.id || 'lane:' + i),
          label: l.title || l.name || ('分支 ' + (i + 1)),
          kind: 'fork',
          provider: l.ai || null,
          model: null,
          status: normalizeStatus(l.state),
          canDrop: Boolean(l.canDrop && normalizeStatus(l.state) === 'working'),
          dropKey: l.dropKey || (l.canDrop ? String(l.id || '') : null),
        }));
      } else if (data.plan?.swarmView?.lanes?.length) {
        data.plan.swarmView.lanes.filter(x => x.label !== '空闲槽位').forEach((l, i) => addLane({
          id: 'fork:' + i,
          label: l.label || ('分支 ' + (i + 1)),
          kind: 'fork',
          provider: l.who || null,
          model: null,
          status: normalizeStatus(l.status || l.state),
          canDrop: false,
        }));
      } else if (calls.length) {
        calls.forEach((c, i) => addLane({
          id: c.lane || ('call:' + i),
          label: c.task || ('助手 ' + (i + 1)),
          kind: c.kind || 'fork',
          provider: c.provider || null,
          model: c.model || null,
          status: 'working',
          canDrop: false,
        }));
      }
    }

    // Merge live-overlaid paperReviews branches into lanes if not already projected
    if (data.review?.branches?.length && !lanes.some(l => l.kind === 'review')) {
      data.review.branches.forEach((b, i) => {
        const id = 'seat:' + i;
        if (lanes.length >= MAX_LANES || lanes.some(x => x.id === id)) return;
        lanes.push({
          id,
          label: b.name || ('审稿 ' + (i + 1)),
          kind: 'review',
          provider: b.provider || null,
          model: b.model || null,
          status: normalizeStatus(b.status),
          colorSlot: lanes.length % MAX_LANES,
          canDrop: false,
          dropKey: null,
        });
      });
    }

    // 2. Pending queue
    let pending;
    if (Array.isArray(data.pending)) {
      pending = data.pending.slice(0, MAX_PENDING).map((card, i) => ({
        ...card,
        id: String(card.id || 'pending:' + i),
        lane: String(card.lane || 'main'),
        title: String(card.title || '待你处理'),
        summary: String(card.summary || ''),
        actions: card.actions || { mode: 'open-only', undoable: false, openFallback: true },
      }));
    } else {
      pending = [];
      const seenPending = new Set();
      const pushPending = card => {
        if (!card || seenPending.has(card.id) || pending.length >= MAX_PENDING) return;
        seenPending.add(card.id);
        pending.push(card);
      };
      if (room.need) {
        const need = room.need;
        const waitStep = steps.find(s => s.state === 'wait' || s.state === 'stuck');
        pushPending({
          id: 'fallback:need:' + (need.kind || 'wait') + ':' + (room.id || 'room'),
          kind: need.kind || 'wait',
          scope: 'room',
          lane: 'main',
          at: waitStep?.live?.updatedAt || null,
          actor: waitStep?.live?.who ? { provider: waitStep.live.who } : null,
          title: waitStep?.name || (need.kind === 'stuck' ? '任务受阻，等你处理' : '等待你的决定'),
          summary: need.words || item?.summary || '需要你查看并决定下一步。',
          checking: null,
          basis: (waitStep?.live?.basis || data.plan?.lead) ? { text: waitStep?.live?.basis || data.plan?.lead } : null,
          actions: { mode: 'open-only', undoable: false, openFallback: true },
        });
      }
      if (!pending.length) {
        for (const [idx, s] of steps.entries()) {
          if (s.state !== 'wait' && s.state !== 'stuck') continue;
          pushPending({
            id: 'fallback:step:' + (s.part || idx) + ':' + (room.id || 'room'),
            kind: s.state === 'stuck' ? 'stuck' : 'wait',
            scope: 'room',
            lane: 'main',
            at: s.live?.updatedAt || null,
            actor: s.live?.who ? { provider: s.live.who } : (s.run?.ai ? { provider: s.run.ai, model: s.run.model } : null),
            title: s.name,
            summary: s.live?.step || s.progressLabel || item?.summary || (s.state === 'stuck' ? '步骤受阻，请查看原因' : '等你确认后继续推进'),
            checking: null,
            basis: s.live?.basis ? { text: s.live.basis } : null,
            actions: { mode: 'open-only', undoable: false, openFallback: true },
          });
        }
      }
      for (const t of (floor.tickets || [])) {
        if (!t.needsUser || t.to !== floor.id) continue;
        pushPending({
          id: 'fallback:ticket:' + (t.id || t.text),
          kind: 'ticket',
          scope: 'floor',
          lane: 'main',
          at: t.at || null,
          actor: null,
          title: '楼层递单待确认',
          summary: t.text || '需要确认是否交给本层办理。',
          checking: null,
          basis: null,
          actions: {
            mode: 'approve-sendback',
            undoable: true,
            primary: { label: '同意交给本层', action: 'ticket-decide', payload: { floor: floor.id, ticket: t.id, approve: true } },
            secondary: { label: '暂不办理', action: 'ticket-decide', payload: { floor: floor.id, ticket: t.id, approve: false } },
            sendBack: null,
            openFallback: true,
          },
        });
      }
    }
    // Live paperReviews overlay (applied in floor-actions after collaboration() runs)
    if (data.review?.status === 'running' && data.review.branches?.length
      && !pending.some(p => p.kind === 'review' || p.checking) && pending.length < MAX_PENDING) {
      const done = data.review.branches.filter(b => b.status === 'returned').length;
      const total = data.review.branches.length;
      const activeIdx = Math.max(0, data.review.branches.findIndex(b => b.status === 'working'));
      const activeBranch = data.review.branches[activeIdx];
      pending.push({
        id: 'fallback:review:' + (room.id || 'room'),
        kind: 'review',
        scope: 'room',
        lane: activeBranch ? 'seat:' + activeIdx : 'main',
        at: null,
        actor: activeBranch?.provider ? { provider: activeBranch.provider, model: activeBranch.model } : null,
        title: '专家团审稿核查',
        summary: done + ' / ' + total + ' 位专家已交回意见，全部汇总后供你复核。',
        checking: { done, total, label: '核查中 ' + done + '/' + total },
        basis: {
          text: data.review.branches.map(b => b.name + '（' + (STATE_BADGE[b.status] || '排队中') + '）').join(' · '),
          metrics: [
            { label: '已交回', value: done + ' / ' + total, tone: done === total ? 'ok' : 'warn' },
            { label: '执行中', value: String(data.review.branches.filter(b => b.status === 'working').length), tone: 'ok' },
          ],
        },
        actions: { mode: 'open-only', undoable: false, openFallback: true },
      });
    }

    // 3. Stream events
    let stream;
    const hasBackendStream = Array.isArray(data.stream) && (data.stream.length > 0 || (!data.history?.length && !data.review?.branches?.length && !data.search?.length));
    if (hasBackendStream) {
      stream = data.stream.slice(0, MAX_EVENTS).map((ev, i) => ({
        ...ev,
        id: String(ev.id || 'ev:' + i),
        lane: String(ev.lane || 'main'),
        badge: String(ev.badge || STATE_BADGE[ev.state] || '已推进'),
        state: normalizeStatus(ev.state),
        title: String(ev.title || '任务动态'),
      }));
    } else {
      const rawEvents = [];
      const seenEv = new Set();
      const pushEv = ev => {
        if (!ev || seenEv.has(ev.id)) return;
        seenEv.add(ev.id);
        rawEvents.push(ev);
      };
      const laneIds = new Set(lanes.map(l => l.id));
      const matchLane = (hint, name) => {
        if (hint && laneIds.has(hint)) return hint;
        if (name) {
          const hit = lanes.find(l => l.id !== 'main' && (name.includes(l.label) || l.label.includes(name)));
          if (hit) return hit.id;
        }
        return 'main';
      };

      // From history
      (data.history || []).forEach((h, i) => {
        const st = normalizeStatus(h.status);
        const tools = (h.actions || []).reduce((acc, a) => {
          const label = TOOL_LABELS[String(a.name || '').toLowerCase()] || '工具调用';
          const prev = acc.find(x => x.label === label);
          if (prev) prev.count += (a.count || 1);
          else acc.push({ label, count: a.count || 1 });
          return acc;
        }, []);
        const actor = h.machine ? { machine: true } : { provider: h.provider, model: h.model };
        const elapsedMs = (h.end != null && h.start != null) ? Math.max(0, h.end - h.start) : null;
        pushEv({
          id: 'fb:hist:' + (h.id || i + ':' + (h.queued || 0)),
          at: h.end ?? h.start ?? h.queued ?? (Date.now() - (100 - i) * 1000),
          lane: matchLane(h.lane, h.name),
          kind: st === 'working' ? 'working' : st === 'failed' ? 'fail' : 'return',
          badge: h.status === 'returned' ? '已交回' : (STATE_BADGE[h.status] || STATE_BADGE[st] || '已推进'),
          state: st,
          actor,
          title: h.name || '执行调用',
          subtitle: fmtWho(actor),
          detail: (elapsedMs != null || tools.length || h.more) ? {
            elapsedMs,
            tools: tools.length ? tools : undefined,
            summary: h.more ? '另有 ' + h.more + ' 项过程记录' : undefined,
          } : null,
        });
      });

      // From review branches
      (data.review?.branches || []).forEach((b, i) => {
        const st = normalizeStatus(b.status);
        const actor = b.provider ? { provider: b.provider, model: b.model } : null;
        pushEv({
          id: 'fb:rev:' + i + ':' + (b.name || ''),
          at: b.at || null,
          lane: matchLane('seat:' + i, b.name),
          kind: st === 'working' ? 'working' : st === 'failed' ? 'fail' : 'return',
          badge: b.status === 'returned' ? '已交回' : (STATE_BADGE[b.status] || '排队'),
          state: st,
          actor,
          title: '专家审稿 · ' + (b.name || ('席位 ' + (i + 1))),
          subtitle: [fmtWho(actor), Number.isInteger(b.count) ? b.count + ' 条意见' : ''].filter(Boolean).join(' · '),
          detail: (b.summary || b.previous || b.elapsed != null) ? {
            summary: b.summary || undefined,
            basis: b.previous ? fmtWho({ provider: b.previous }) + ' 未交回，已自动转派' : undefined,
            elapsedMs: b.elapsed ?? undefined,
          } : null,
        });
      });

      // From search branches
      (data.search || []).forEach((b, i) => {
        const st = normalizeStatus(b.status);
        const actor = b.provider ? { provider: b.provider, model: b.model } : null;
        pushEv({
          id: 'fb:srch:' + i + ':' + (b.name || b.provider || ''),
          at: b.at || null,
          lane: matchLane('search:' + (b.provider || i), b.name),
          kind: st === 'working' ? 'working' : st === 'failed' ? 'fail' : 'return',
          badge: b.status === 'cancelled' ? '已停下' : b.status === 'returned' ? '已交回' : (STATE_BADGE[b.status] || '进行中'),
          state: st,
          actor,
          title: [b.group, b.name].filter(Boolean).join(' · ') || '联网检索',
          subtitle: [fmtWho(actor), Number.isInteger(b.count) ? b.count + ' 条线索' : ''].filter(Boolean).join(' · '),
          detail: (b.detail || b.elapsed != null) ? {
            summary: b.detail || undefined,
            elapsedMs: b.elapsed ?? undefined,
          } : null,
        });
      });

      // From steps & step.live
      steps.forEach((s, i) => {
        if (s.state === 'todo') return;
        const st = normalizeStatus(s.state);
        const actor = s.live?.who ? { provider: s.live.who }
          : s.output ? { provider: s.output.provider, model: s.output.model }
          : s.run?.ai ? { provider: s.run.ai, model: s.run.model } : null;
        pushEv({
          id: 'fb:step:' + (s.part || i) + ':' + s.name,
          at: s.live?.updatedAt || s.since || null,
          lane: matchLane(s.part, s.name),
          kind: st === 'working' ? 'working' : st === 'wait' ? 'judge' : st === 'failed' ? 'fail' : 'return',
          badge: st === 'working' ? '进行中' : st === 'wait' ? '等你处理' : st === 'failed' ? '受阻' : '已推进',
          state: st,
          actor,
          title: s.live?.step ? s.name + ' · ' + s.live.step : s.name,
          subtitle: [fmtWho(actor), s.progressLabel && s.progressLabel !== s.name ? s.progressLabel : ''].filter(Boolean).join(' · '),
          detail: (s.live?.basis || s.live?.action || s.output?.detail || Number.isFinite(s.took)) ? {
            basis: s.live?.basis || undefined,
            action: s.live?.action || undefined,
            summary: s.output?.detail || undefined,
            elapsedMs: Number.isFinite(s.took) ? s.took : undefined,
          } : null,
        });
      });

      // From active calls if not covered
      calls.forEach((c, i) => {
        const actor = c.machine ? { machine: true } : { provider: c.provider, model: c.model };
        pushEv({
          id: 'fb:call:' + i + ':' + (c.task || ''),
          at: c.updatedAt || c.startedAt || null,
          lane: matchLane(c.lane, c.task),
          kind: 'working',
          badge: '进行中',
          state: 'working',
          actor,
          title: c.task || '正在执行',
          subtitle: fmtWho(actor),
          detail: c.liveAction ? { action: c.liveAction } : null,
        });
      });

      // Newest first (preserve relative order for null timestamps)
      rawEvents.sort((a, b) => {
        const ta = Number.isFinite(a.at) ? a.at : -1;
        const tb = Number.isFinite(b.at) ? b.at : -1;
        if (ta !== tb) return tb - ta;
        const wa = a.state === 'working' ? 1 : 0;
        const wb = b.state === 'working' ? 1 : 0;
        return wb - wa;
      });
      stream = rawEvents.slice(0, MAX_EVENTS);
    }

    // 4. Working count
    const activeReviewCount = data.review?.status === 'running'
      ? (data.review.branches || []).filter(b => b.status === 'working').length
      : 0;
    let workingCount;
    if (Number.isInteger(data.workingCount) && data.workingCount >= 0) {
      workingCount = Math.max(data.workingCount, activeReviewCount);
    } else {
      const activeBranchCount = activeReviewCount
        + (data.search || []).filter(b => b.status === 'working').length;
      const activeLaneCount = lanes.filter(l => l.id !== 'main' && l.status === 'working').length;
      workingCount = Math.max(activeBranchCount, calls.length, activeLaneCount, item?.state === 'doing' ? 1 : 0);
    }

    return { workingCount, lanes, pending, stream };
  }

  // Pure SVG multi-lane metro-rail layout calculator.
  function computeRailLayout({
    lanes = [],
    pending = [],
    events = [],
    railWidth = 84,
    totalHeight = 200,
    nowY = 48,
    pendingY = {},
    eventY = {},
  } = {}) {
    const readY = (map, id) => {
      if (!map) return null;
      const v = typeof map.get === 'function' ? map.get(id) : map[id];
      return Number.isFinite(v) ? v : null;
    };
    const w = Math.max(40, Number(railWidth) || 84);
    const h = Math.max(80, Number(totalHeight) || 200);
    const ny = Math.max(12, Math.min(h - 12, Number.isFinite(nowY) ? nowY : 48));

    const safeLanes = lanes.length ? lanes.slice(0, MAX_LANES) : [{ id: 'main', label: '主线', kind: 'main', status: 'queued', colorSlot: 0 }];
    const count = safeLanes.length;
    const leftPad = w < 56 ? 12 : 16;
    const rightPad = w < 56 ? 10 : 14;
    const span = Math.max(8, w - leftPad - rightPad);
    const step = count > 1 ? Math.min(16, span / (count - 1)) : 0;

    const tracks = safeLanes.map((l, idx) => ({
      id: l.id,
      x: Math.round((leftPad + idx * step) * 10) / 10,
      colorSlot: Number.isInteger(l.colorSlot) ? l.colorSlot % MAX_LANES : idx % MAX_LANES,
      status: normalizeStatus(l.status),
      kind: l.kind || (idx === 0 ? 'main' : 'fork'),
    }));
    const byId = new Map(tracks.map(t => [t.id, t]));
    const mainTrack = byId.get('main') || tracks[0];
    const x0 = mainTrack.x;

    // Collect measured event coordinates
    const eventDots = [];
    const laneEventYs = new Map();
    let maxEvY = ny + 20;
    for (const ev of events) {
      const ey = readY(eventY, ev.id);
      if (ey == null) continue;
      const track = byId.get(ev.lane) || mainTrack;
      eventDots.push({
        id: ev.id,
        lane: track.id,
        colorSlot: track.colorSlot,
        x: track.x,
        y: Math.round(ey * 10) / 10,
        state: normalizeStatus(ev.state),
        live: normalizeStatus(ev.state) === 'working',
      });
      if (!laneEventYs.has(track.id)) laneEventYs.set(track.id, []);
      laneEventYs.get(track.id).push(ey);
      if (ey > maxEvY) maxEvY = ey;
    }

    const bottomY = Math.min(h - 10, Math.max(ny + 24, maxEvY + 14));
    const trunk = {
      x: x0,
      y1: ny,
      y2: bottomY,
      colorSlot: mainTrack.colorSlot,
      d: 'M ' + x0 + ' ' + ny + ' L ' + x0 + ' ' + bottomY,
    };

    // Pending curves rising across '现在' into pending cards above
    const pendingCurves = [];
    const lanesWithPending = new Set();
    const xEnd = Math.round((w - 3) * 10) / 10;
    for (const card of pending) {
      const py = readY(pendingY, card.id);
      if (py == null) continue;
      const track = byId.get(card.lane) || mainTrack;
      lanesWithPending.add(track.id);
      const yCard = Math.round(py * 10) / 10;
      const dy = Math.max(0, ny - yCard);
      const dx = Math.max(4, xEnd - track.x);
      const r = Math.round(Math.min(12, dy * 0.45, dx * 0.45) * 10) / 10;
      const d = dy > 2
        ? 'M ' + track.x + ' ' + ny + ' L ' + track.x + ' ' + (yCard + r) + ' Q ' + track.x + ' ' + yCard + ' ' + (track.x + r) + ' ' + yCard + ' L ' + xEnd + ' ' + yCard
        : 'M ' + track.x + ' ' + yCard + ' L ' + xEnd + ' ' + yCard;
      pendingCurves.push({
        id: card.id,
        lane: track.id,
        colorSlot: track.colorSlot,
        xStart: track.x,
        xEnd,
        yEnd: yCard,
        checking: Boolean(card.checking),
        d,
      });
    }

    // Parallel branch curves below '现在'
    const branches = [];
    const activeNodes = [];
    for (const track of tracks) {
      const isWorking = track.status === 'working';
      if (isWorking) {
        activeNodes.push({ id: track.id, x: track.x, y: ny, colorSlot: track.colorSlot });
      }
      if (track.id === mainTrack.id) continue;
      const ys = (laneEventYs.get(track.id) || []).slice().sort((a, b) => a - b);
      const goesUp = isWorking || lanesWithPending.has(track.id);
      if (ys.length) {
        const topY = ys[0];
        const botY = ys[ys.length - 1];
        const forkY = Math.min(bottomY, botY + 16);
        const topTargetY = goesUp ? ny : Math.max(ny + 4, topY - 14);
        let d = 'M ' + x0 + ' ' + forkY
          + ' C ' + x0 + ' ' + (botY + 5) + ' ' + track.x + ' ' + (botY + 11) + ' ' + track.x + ' ' + botY
          + ' L ' + track.x + ' ' + topY;
        if (goesUp) {
          d += ' L ' + track.x + ' ' + ny;
        } else if (topY > topTargetY + 2) {
          d += ' C ' + track.x + ' ' + (topY - 9) + ' ' + x0 + ' ' + (topTargetY + 5) + ' ' + x0 + ' ' + topTargetY;
        }
        branches.push({
          id: track.id,
          x: track.x,
          colorSlot: track.colorSlot,
          status: track.status,
          live: isWorking,
          d,
        });
      } else if (goesUp) {
        const base = Math.min(bottomY, ny + 22);
        const d = 'M ' + x0 + ' ' + base + ' C ' + x0 + ' ' + (ny + 10) + ' ' + track.x + ' ' + (ny + 12) + ' ' + track.x + ' ' + ny;
        branches.push({
          id: track.id,
          x: track.x,
          colorSlot: track.colorSlot,
          status: track.status,
          live: isWorking,
          d,
        });
      }
    }

    return { width: w, height: h, nowY: ny, tracks, trunk, branches, pendingCurves, eventDots, activeNodes };
  }

  // ---- Renderer UI Engine (keyed in-place updates, zero flicker) ----
  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  function svgEl(tag, attrs = {}) {
    const n = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, String(v));
    return n;
  }

  function setAttr(node, k, v) {
    const s = String(v);
    if (node.getAttribute(k) !== s) node.setAttribute(k, s);
  }

  function setText(node, text) {
    const s = text == null ? '' : String(text);
    if (node.textContent !== s) node.textContent = s;
  }

  function renderAvatar(node, actor, live) {
    const key = actorKey(actor);
    const sig = key + '|' + (live ? '1' : '0');
    if (node.dataset.avSig === sig) return;
    node.dataset.avSig = sig;
    node.className = 'cs-avatar';
    if (key && typeof window !== 'undefined' && window.AiFace?.fill) {
      node.replaceChildren();
      window.AiFace.fill(node, key, { live: Boolean(live) });
      if (node.classList.contains('has-mark')) return;
    }
    node.classList.remove('has-mark');
    node.classList.toggle('is-live', Boolean(live));
    const letter = key ? key.slice(0, 2) : 'AI';
    setText(node, letter);
  }

  function renderDiffFiles(box, files) {
    box.replaceChildren();
    if (!files?.length) { box.hidden = true; return; }
    box.hidden = false;
    for (const f of files.slice(0, 8)) {
      const row = el('div', 'cs-file');
      row.append(el('span', 'cs-file-path', f.path || ''));
      const add = Math.max(0, Number(f.added) || 0);
      const del = Math.max(0, Number(f.removed) || 0);
      if (add || del) {
        const stats = el('span', 'cs-file-stat');
        if (add) stats.append(el('span', 'cs-add', '+' + add));
        if (del) stats.append(el('span', 'cs-del', '-' + del));
        const total = Math.max(1, add + del);
        const bar = el('span', 'cs-diff-bar');
        bar.setAttribute('aria-hidden', 'true');
        if (add) {
          const a = el('i', 'cs-diff-add');
          a.style.flexGrow = String(Math.max(1, Math.round((add / total) * 10)));
          bar.append(a);
        }
        if (del) {
          const d = el('i', 'cs-diff-del');
          d.style.flexGrow = String(Math.max(1, Math.round((del / total) * 10)));
          bar.append(d);
        }
        row.append(stats, bar);
      }
      box.append(row);
    }
  }

  function renderMetrics(box, metrics) {
    box.replaceChildren();
    if (!metrics?.length) { box.hidden = true; return; }
    box.hidden = false;
    for (const m of metrics.slice(0, 8)) {
      const chip = el('span', 'cs-metric');
      if (m.tone) chip.dataset.tone = m.tone;
      chip.append(el('span', 'cs-metric-k', m.label || ''), el('b', 'cs-metric-v', m.value || ''));
      box.append(chip);
    }
  }

  function renderIssues(list, issues) {
    list.replaceChildren();
    if (!issues?.length) { list.hidden = true; return; }
    list.hidden = false;
    for (const text of issues.slice(0, 6)) list.append(el('li', '', text));
  }

  function mount(host, { who, open, onAction, notify, undoMs = DEFAULT_UNDO_MS } = {}) {
    const calm = () => typeof matchMedia !== 'function' || matchMedia('(prefers-reduced-motion: reduce)').matches;
    const uiState = {
      expandedPending: new Set(),
      expandedEvents: new Set(),
      openSendBack: new Set(),
      drafts: new Map(),
      seenEventIds: new Set(),
      initialized: false,
      hiddenPendingIds: new Set(),
      submittingIds: new Set(),
      pendingCommit: null,
    };

    const root = el('div', 'cs-root');
    const stage = el('div', 'cs-stage');
    const railWrap = el('div', 'cs-rail');
    railWrap.setAttribute('aria-hidden', 'true');
    const railSvg = svgEl('svg', { class: 'cs-rail-svg', width: '84', height: '200', viewBox: '0 0 84 200' });
    const gTrunk = svgEl('g', { class: 'cs-g-trunk' });
    const gBranches = svgEl('g', { class: 'cs-g-branches' });
    const gPending = svgEl('g', { class: 'cs-g-pending' });
    const gDots = svgEl('g', { class: 'cs-g-dots' });
    const gActive = svgEl('g', { class: 'cs-g-active' });
    railSvg.append(gTrunk, gBranches, gPending, gDots, gActive);
    railWrap.append(railSvg);

    const col = el('div', 'cs-col');

    // Band 1: Pending review queue above '现在'
    const pendingSec = el('section', 'cs-pending');
    pendingSec.setAttribute('aria-label', '待你处理');
    const pendingHead = el('div', 'cs-pending-head');
    const pendingLabel = el('span', 'cs-pending-title', '待你处理');
    const pendingCount = el('span', 'cs-pending-count', '0');
    pendingHead.append(pendingLabel, pendingCount);
    const pendingEmpty = el('p', 'cs-pending-empty', '目前没有等你处理的事项');
    const pendingList = el('div', 'cs-pending-list');
    pendingSec.append(pendingHead, pendingEmpty, pendingList);

    // Band 2: Live '现在' divider
    const nowBar = el('div', 'cs-now');
    const nowTime = el('span', 'cs-now-time');
    const nowClock = el('time', 'cs-now-clock', formatClock(Date.now()));
    nowTime.append(nowClock, el('span', 'cs-now-word', '现在'));
    const nowLine = el('span', 'cs-now-line');
    const nowPill = el('span', 'cs-now-pill');
    const nowDot = el('i', 'cs-now-dot');
    const nowPillText = el('span', '');
    nowPill.append(nowDot, nowPillText);
    nowBar.append(nowTime, nowLine, nowPill);

    // Band 3: Real-time event stream below '现在'
    const eventsSec = el('section', 'cs-events');
    eventsSec.setAttribute('aria-label', '实时动态流');
    const eventsEmpty = el('p', 'cs-events-empty', '任务启动后，助手的每一步推进、工具调用和交回会实时流过这里。');
    const eventsList = el('div', 'cs-events-list');
    eventsSec.append(eventsEmpty, eventsList);

    col.append(pendingSec, nowBar, eventsSec);
    stage.append(railWrap, col);

    // Scoped sticky bottom undo toast
    const toast = el('div', 'cs-toast');
    toast.setAttribute('role', 'status');
    toast.setAttribute('aria-live', 'polite');
    toast.hidden = true;
    const toastRow = el('div', 'cs-toast-row');
    const toastText = el('span', 'cs-toast-text', '');
    const toastUndo = el('button', 'cs-toast-undo', '撤销');
    toastUndo.type = 'button';
    const toastBar = el('span', 'cs-toast-bar');
    toastBar.setAttribute('aria-hidden', 'true');
    toastRow.append(toastText, toastUndo);
    toast.append(toastRow, toastBar);

    root.append(stage, toast);
    host.replaceChildren(root);

    const pendingMap = new Map();
    const eventMap = new Map();
    const svgCache = new Map();

    let currentItem = null;
    let currentDerived = null;
    let rafId = 0;
    let ro = null;
    let disposed = false;

    const clockTimer = typeof setInterval === 'function' ? setInterval(() => {
      if (disposed || !root.isConnected) return;
      setText(nowClock, formatClock(Date.now()));
    }, 15000) : 0;

    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(() => {
        if (!disposed && root.isConnected) scheduleRail();
      });
      ro.observe(col);
      ro.observe(railWrap);
    }

    function scheduleRail() {
      if (disposed) return;
      if (typeof requestAnimationFrame !== 'function') { drawRail(); return; }
      if (rafId) return;
      rafId = requestAnimationFrame(() => {
        rafId = 0;
        if (!disposed) drawRail();
      });
    }

    function measureRelY(node, stageRect) {
      if (!node || !stageRect) return null;
      if (typeof node.getBoundingClientRect === 'function') {
        const r = node.getBoundingClientRect();
        if (r && (r.height > 0 || r.top !== stageRect.top)) {
          return (r.top - stageRect.top) + r.height / 2;
        }
      }
      if (Number.isFinite(node.offsetTop)) return node.offsetTop + (node.offsetHeight || 24) / 2;
      return null;
    }

    function drawRail() {
      if (!currentDerived) return;
      const stageRect = typeof stage.getBoundingClientRect === 'function' ? stage.getBoundingClientRect() : { top: 0, height: 220 };
      const railRect = typeof railWrap.getBoundingClientRect === 'function' ? railWrap.getBoundingClientRect() : { width: 84 };
      const railWidth = Math.max(44, Math.round(railRect.width || railWrap.offsetWidth || 84));
      const totalHeight = Math.max(120, Math.round(stageRect.height || stage.offsetHeight || 220));
      const nowY = measureRelY(nowBar, stageRect) ?? 52;

      const visiblePending = currentDerived.pending.filter(c => !uiState.hiddenPendingIds.has(c.id));
      const pendingY = new Map();
      visiblePending.forEach((c, i) => {
        const entry = pendingMap.get(c.id);
        const y = measureRelY(entry?.head || entry?.el, stageRect);
        pendingY.set(c.id, y != null ? y : Math.max(16, nowY - 24 - (visiblePending.length - 1 - i) * 44));
      });

      const eventY = new Map();
      currentDerived.stream.forEach((ev, i) => {
        const entry = eventMap.get(ev.id);
        const y = measureRelY(entry?.btn || entry?.el, stageRect);
        eventY.set(ev.id, y != null ? y : nowY + 26 + i * 40);
      });

      const layout = computeRailLayout({
        lanes: currentDerived.lanes,
        pending: visiblePending,
        events: currentDerived.stream,
        railWidth,
        totalHeight,
        nowY,
        pendingY,
        eventY,
      });

      setAttr(railSvg, 'width', layout.width);
      setAttr(railSvg, 'height', layout.height);
      setAttr(railSvg, 'viewBox', '0 0 ' + layout.width + ' ' + layout.height);

      const used = new Set();
      const upsert = (key, parent, tag, cls, attrs) => {
        used.add(key);
        let n = svgCache.get(key);
        if (!n) {
          n = svgEl(tag, { class: cls });
          svgCache.set(key, n);
          parent.append(n);
        } else if (n.getAttribute('class') !== cls) {
          n.setAttribute('class', cls);
        }
        for (const [k, v] of Object.entries(attrs)) setAttr(n, k, v);
        return n;
      };

      // Trunk
      upsert('trunk', gTrunk, 'path', 'cs-rail-trunk ' + laneTone(layout.trunk.colorSlot), { d: layout.trunk.d });

      // Parallel branches
      for (const b of layout.branches) {
        upsert('branch:' + b.id, gBranches, 'path',
          'cs-rail-branch ' + laneTone(b.colorSlot) + (b.live ? ' is-live' : ''),
          { d: b.d });
      }

      // Pending upward dashed curves
      for (const pc of layout.pendingCurves) {
        upsert('pcurve:' + pc.id, gPending, 'path',
          'cs-rail-pending ' + laneTone(pc.colorSlot) + (pc.checking ? ' is-checking' : ''),
          { d: pc.d });
        upsert('pdot:' + pc.id, gPending, 'circle',
          'cs-rail-pdot ' + laneTone(pc.colorSlot),
          { cx: pc.xEnd, cy: pc.yEnd, r: 3 });
      }

      // Event dots
      for (const d of layout.eventDots) {
        upsert('edot:' + d.id, gDots, 'circle',
          'cs-rail-dot ' + laneTone(d.colorSlot) + ' is-' + d.state,
          { cx: d.x, cy: d.y, r: d.live ? 4.2 : 3.4 });
      }

      // Active working lane nodes on '现在'
      for (const a of layout.activeNodes) {
        upsert('alive-ring:' + a.id, gActive, 'circle',
          'cs-rail-pulse ' + laneTone(a.colorSlot),
          { cx: a.x, cy: a.y, r: 7 });
        upsert('alive:' + a.id, gActive, 'circle',
          'cs-rail-nowdot ' + laneTone(a.colorSlot),
          { cx: a.x, cy: a.y, r: 4 });
      }

      for (const [key, node] of svgCache) {
        if (!used.has(key)) { node.remove(); svgCache.delete(key); }
      }
    }

    function showUndoToast(commit) {
      setText(toastText, commit.label);
      toast.hidden = false;
      toastBar.style.transition = 'none';
      toastBar.style.transform = 'scaleX(1)';
      if (!calm()) {
        void toastBar.offsetWidth;
        toastBar.style.transition = 'transform ' + commit.durationMs + 'ms linear';
        toastBar.style.transform = 'scaleX(0)';
      }
    }

    function hideUndoToast() {
      toast.hidden = true;
      toastBar.style.transition = 'none';
      toastBar.style.transform = 'scaleX(0)';
    }

    async function executeCommit(commit) {
      if (!commit) return;
      uiState.submittingIds.add(commit.id);
      try {
        if (typeof onAction === 'function') {
          await onAction(commit.action, commit.payload || {}, commit.note || '');
        }
        uiState.drafts.delete(commit.id);
        uiState.openSendBack.delete(commit.id);
        uiState.expandedPending.delete(commit.id);
        uiState.hiddenPendingIds.delete(commit.id);
      } catch (err) {
        uiState.hiddenPendingIds.delete(commit.id);
        if (commit.wasExpanded) uiState.expandedPending.add(commit.id);
        if (commit.wasSendBack) uiState.openSendBack.add(commit.id);
        if (commit.draftBefore) uiState.drafts.set(commit.id, commit.draftBefore);
        if (typeof notify === 'function') notify(err?.message || String(err));
      } finally {
        uiState.submittingIds.delete(commit.id);
        if (!disposed && currentItem) sync(currentItem);
      }
    }

    function flush() {
      const commit = uiState.pendingCommit;
      if (!commit) return null;
      clearTimeout(commit.timer);
      uiState.pendingCommit = null;
      hideUndoToast();
      return executeCommit(commit);
    }

    function cancelUndo() {
      const commit = uiState.pendingCommit;
      if (!commit) return;
      clearTimeout(commit.timer);
      uiState.pendingCommit = null;
      hideUndoToast();
      uiState.hiddenPendingIds.delete(commit.id);
      if (commit.wasExpanded) uiState.expandedPending.add(commit.id);
      if (commit.draftBefore != null && commit.wasSendBack) {
        uiState.drafts.set(commit.id, commit.draftBefore);
        uiState.expandedPending.add(commit.id);
        uiState.openSendBack.add(commit.id);
      }
      if (currentItem) sync(currentItem);
    }

    toastUndo.addEventListener('click', cancelUndo);

    function dispatchCardAction(card, spec, note, wasSendBack = false) {
      if (!spec || !spec.action) return;
      if (!ALLOW_ACTIONS.includes(spec.action)) {
        notify?.('暂不支持该操作');
        return;
      }
      if (uiState.submittingIds.has(card.id)) return;
      const undoable = Boolean(card.actions?.undoable) && undoMs > 0;
      const label = (spec.label || '已提交') + ' · ' + card.title;
      const draftBefore = uiState.drafts.get(card.id) || '';
      const wasExpanded = uiState.expandedPending.has(card.id);

      if (undoable) {
        // Flush any previous queued undo commit so user intent is never dropped
        if (uiState.pendingCommit) void flush();
        uiState.hiddenPendingIds.add(card.id);
        const commit = {
          id: card.id,
          card,
          label,
          action: spec.action,
          payload: spec.payload || {},
          note: note || '',
          draftBefore,
          wasExpanded,
          wasSendBack,
          durationMs: undoMs,
          timer: 0,
        };
        commit.timer = setTimeout(() => {
          if (uiState.pendingCommit === commit) {
            uiState.pendingCommit = null;
            hideUndoToast();
            void executeCommit(commit);
          }
        }, undoMs);
        uiState.pendingCommit = commit;
        showUndoToast(commit);
        if (currentItem) sync(currentItem);
      } else {
        void executeCommit({
          id: card.id,
          card,
          label,
          action: spec.action,
          payload: spec.payload || {},
          note: note || '',
          draftBefore,
          wasExpanded,
          wasSendBack,
        });
      }
    }

    function createPendingNode(card) {
      const cardEl = el('article', 'cs-pcard');
      cardEl.dataset.pendingId = card.id;

      const head = el('div', 'cs-pcard-head');
      const pip = el('i', 'cs-pip');
      const avatar = el('span', 'cs-avatar');
      const titleWrap = el('div', 'cs-pcard-title');
      const titleEl = el('b', '');
      const sumEl = el('span', 'cs-pcard-sum');
      titleWrap.append(titleEl, sumEl);

      const right = el('div', 'cs-pcard-right');
      const checkingBox = el('span', 'cs-checking');
      const checkingLabel = el('span', 'cs-checking-label');
      const checkingTrack = el('span', 'cs-checking-track');
      const checkingFill = el('i', 'cs-checking-fill');
      checkingTrack.append(checkingFill);
      checkingBox.append(checkingLabel, checkingTrack);
      checkingBox.hidden = true;

      const toggleBtn = el('button', 'cs-pcard-toggle');
      toggleBtn.type = 'button';
      right.append(checkingBox, toggleBtn);
      head.append(pip, avatar, titleWrap, right);

      const reviewWrap = el('div', 'cs-review-wrap');
      const reviewBody = el('div', 'cs-review-body');
      const reviewInner = el('div', 'cs-review-inner');

      const basisText = el('p', 'cs-basis-text');
      const basisFiles = el('div', 'cs-files');
      const basisMetrics = el('div', 'cs-metrics');
      const basisIssues = el('ul', 'cs-issues');
      const actionsRow = el('div', 'cs-actions');
      const choicesRow = el('div', 'cs-choices');

      const sendBackBox = el('div', 'cs-sendback');
      sendBackBox.hidden = true;
      const sendBackInput = el('textarea', 'cs-sendback-input');
      sendBackInput.rows = 2;
      const sendBackErr = el('p', 'cs-sendback-err');
      sendBackErr.hidden = true;
      const sendBackFoot = el('div', 'cs-sendback-foot');
      const sendBackHint = el('span', 'cs-sendback-hint', '⌘/Ctrl + 回车发送 · Esc 取消');
      const sendBackCancel = el('button', 'cs-btn cs-btn-ghost', '取消');
      sendBackCancel.type = 'button';
      const sendBackSubmit = el('button', 'cs-btn cs-btn-warn', '确认退回');
      sendBackSubmit.type = 'button';
      sendBackFoot.append(sendBackHint, sendBackCancel, sendBackSubmit);
      sendBackBox.append(sendBackInput, sendBackErr, sendBackFoot);

      reviewInner.append(basisText, basisFiles, basisMetrics, basisIssues, choicesRow, actionsRow, sendBackBox);
      reviewBody.append(reviewInner);
      reviewWrap.append(reviewBody);
      cardEl.append(head, reviewWrap);

      const entry = {
        el: cardEl,
        head,
        pip,
        avatar,
        titleEl,
        sumEl,
        checkingBox,
        checkingLabel,
        checkingFill,
        toggleBtn,
        reviewWrap,
        reviewBody,
        basisText,
        basisFiles,
        basisMetrics,
        basisIssues,
        choicesRow,
        actionsRow,
        sendBackBox,
        sendBackInput,
        sendBackErr,
        sendBackCancel,
        sendBackSubmit,
        card,
        actionSig: '',
        basisSig: '',
      };

      const setOpen = yes => {
        if (yes) uiState.expandedPending.add(entry.card.id);
        else {
          uiState.expandedPending.delete(entry.card.id);
          uiState.openSendBack.delete(entry.card.id);
        }
        syncPendingOpen(entry);
        scheduleRail();
      };

      toggleBtn.addEventListener('click', () => setOpen(!uiState.expandedPending.has(entry.card.id)));
      reviewWrap.addEventListener('transitionend', () => scheduleRail());

      sendBackInput.addEventListener('input', () => {
        uiState.drafts.set(entry.card.id, sendBackInput.value);
        if (!sendBackErr.hidden) sendBackErr.hidden = true;
      });

      const doSendBack = () => {
        const sb = entry.card.actions?.sendBack;
        if (!sb) return;
        const note = sendBackInput.value.trim();
        if (sb.required && !note) {
          setText(sendBackErr, '请先写一句说明再退回');
          sendBackErr.hidden = false;
          sendBackInput.focus();
          return;
        }
        sendBackErr.hidden = true;
        dispatchCardAction(entry.card, sb, note, true);
      };

      sendBackSubmit.addEventListener('click', doSendBack);
      sendBackCancel.addEventListener('click', () => {
        uiState.openSendBack.delete(entry.card.id);
        syncPendingOpen(entry);
        scheduleRail();
      });

      sendBackInput.addEventListener('keydown', e => {
        if (e.key === 'Escape') {
          e.preventDefault();
          e.stopPropagation();
          uiState.openSendBack.delete(entry.card.id);
          syncPendingOpen(entry);
          toggleBtn.focus();
          scheduleRail();
        } else if ((e.metaKey || e.ctrlKey) && e.key === 'Enter') {
          e.preventDefault();
          e.stopPropagation();
          doSendBack();
        }
      });

      cardEl.addEventListener('keydown', e => {
        if (e.key !== 'Escape') return;
        if (uiState.openSendBack.has(entry.card.id)) {
          e.preventDefault();
          e.stopPropagation();
          uiState.openSendBack.delete(entry.card.id);
          syncPendingOpen(entry);
          toggleBtn.focus();
          scheduleRail();
        } else if (uiState.expandedPending.has(entry.card.id)) {
          e.preventDefault();
          e.stopPropagation();
          setOpen(false);
          toggleBtn.focus();
        }
      });

      return entry;
    }

    function syncPendingOpen(entry) {
      const openCard = uiState.expandedPending.has(entry.card.id);
      const openSb = openCard && uiState.openSendBack.has(entry.card.id) && Boolean(entry.card.actions?.sendBack);
      entry.el.classList.toggle('is-open', openCard);
      entry.toggleBtn.setAttribute('aria-expanded', String(openCard));
      const collapsedLabel = entry.card.actions?.mode === 'approve-sendback' ? '审核' : '查看';
      setText(entry.toggleBtn, openCard ? '关闭' : collapsedLabel);
      entry.sendBackBox.hidden = !openSb;
      if (openSb) {
        const draft = uiState.drafts.get(entry.card.id);
        if (draft !== undefined && entry.sendBackInput.value !== draft && document.activeElement !== entry.sendBackInput) {
          entry.sendBackInput.value = draft;
        }
      }
    }

    function syncPendingCard(entry, card, laneSlot) {
      entry.card = card;
      const cls = 'cs-pcard ' + laneTone(laneSlot)
        + (uiState.expandedPending.has(card.id) ? ' is-open' : '')
        + (card.checking ? ' is-checking' : '');
      if (entry.el.className !== cls) entry.el.className = cls;
      entry.el.dataset.lane = card.lane || 'main';

      renderAvatar(entry.avatar, card.actor, Boolean(card.checking));
      setText(entry.titleEl, card.title);
      setText(entry.sumEl, card.summary);

      if (card.checking) {
        entry.checkingBox.hidden = false;
        const done = Math.max(0, Number(card.checking.done) || 0);
        const total = Math.max(1, Number(card.checking.total) || 1);
        setText(entry.checkingLabel, card.checking.label || ('核查中 ' + done + '/' + total));
        entry.checkingFill.style.width = Math.min(100, Math.round((done / total) * 100)) + '%';
      } else {
        entry.checkingBox.hidden = true;
      }

      const basisSig = JSON.stringify(card.basis || null);
      if (entry.basisSig !== basisSig) {
        entry.basisSig = basisSig;
        const basis = card.basis || null;
        if (basis?.text) { entry.basisText.hidden = false; setText(entry.basisText, basis.text); }
        else { entry.basisText.hidden = true; setText(entry.basisText, ''); }
        renderDiffFiles(entry.basisFiles, basis?.files);
        renderMetrics(entry.basisMetrics, basis?.metrics);
        renderIssues(entry.basisIssues, basis?.issues);
      }

      const actions = card.actions || { mode: 'open-only', undoable: false, openFallback: true };
      const busy = uiState.submittingIds.has(card.id);
      const actionSig = JSON.stringify([actions, busy]);
      if (entry.actionSig !== actionSig) {
        entry.actionSig = actionSig;
        entry.choicesRow.replaceChildren();
        entry.actionsRow.replaceChildren();
        const mode = actions.mode || 'open-only';

        if (mode === 'choices' && Array.isArray(actions.choices) && actions.choices.length) {
          entry.choicesRow.hidden = false;
          for (const choice of actions.choices) {
            const b = el('button', 'cs-btn cs-choice' + (choice.recommended ? ' is-rec' : ''));
            b.type = 'button';
            b.disabled = busy;
            b.append(el('span', 'cs-choice-label', choice.label || '选择'));
            if (choice.detail) b.append(el('span', 'cs-choice-detail', choice.detail));
            b.addEventListener('click', () => dispatchCardAction(entry.card, choice, null, false));
            entry.choicesRow.append(b);
          }
        } else {
          entry.choicesRow.hidden = true;
        }

        if (mode === 'approve-sendback') {
          if (actions.primary) {
            const pBtn = el('button', 'cs-btn cs-btn-primary', actions.primary.label || '通过');
            pBtn.type = 'button';
            pBtn.disabled = busy;
            pBtn.addEventListener('click', () => dispatchCardAction(entry.card, actions.primary, null, false));
            entry.actionsRow.append(pBtn);
          }
          if (actions.sendBack) {
            const sbBtn = el('button', 'cs-btn cs-btn-secondary', actions.sendBack.label || '退回并留言');
            sbBtn.type = 'button';
            sbBtn.disabled = busy;
            sbBtn.addEventListener('click', () => {
              const nextOpen = !uiState.openSendBack.has(entry.card.id);
              if (nextOpen) {
                uiState.expandedPending.add(entry.card.id);
                uiState.openSendBack.add(entry.card.id);
              } else {
                uiState.openSendBack.delete(entry.card.id);
              }
              syncPendingOpen(entry);
              if (nextOpen) entry.sendBackInput.focus();
              scheduleRail();
            });
            entry.actionsRow.append(sbBtn);
          }
          if (actions.secondary) {
            const sBtn = el('button', 'cs-btn cs-btn-secondary', actions.secondary.label || '暂不');
            sBtn.type = 'button';
            sBtn.disabled = busy;
            sBtn.addEventListener('click', () => dispatchCardAction(entry.card, actions.secondary, null, false));
            entry.actionsRow.append(sBtn);
          }
        } else if (mode === 'choices') {
          if (actions.sendBack) {
            const sbBtn = el('button', 'cs-btn cs-btn-secondary', actions.sendBack.label || '自定义意见');
            sbBtn.type = 'button';
            sbBtn.disabled = busy;
            sbBtn.addEventListener('click', () => {
              const nextOpen = !uiState.openSendBack.has(entry.card.id);
              if (nextOpen) {
                uiState.expandedPending.add(entry.card.id);
                uiState.openSendBack.add(entry.card.id);
              } else {
                uiState.openSendBack.delete(entry.card.id);
              }
              syncPendingOpen(entry);
              if (nextOpen) entry.sendBackInput.focus();
              scheduleRail();
            });
            entry.actionsRow.append(sbBtn);
          }
        } else {
          if (actions.sendBack) {
            const sbBtn = el('button', 'cs-btn cs-btn-secondary', actions.sendBack.label || '退回并留言');
            sbBtn.type = 'button';
            sbBtn.disabled = busy;
            sbBtn.addEventListener('click', () => {
              const nextOpen = !uiState.openSendBack.has(entry.card.id);
              if (nextOpen) {
                uiState.expandedPending.add(entry.card.id);
                uiState.openSendBack.add(entry.card.id);
              } else {
                uiState.openSendBack.delete(entry.card.id);
              }
              syncPendingOpen(entry);
              if (nextOpen) entry.sendBackInput.focus();
              scheduleRail();
            });
            entry.actionsRow.append(sbBtn);
          } else {
            const note = el('span', 'cs-open-note', '此项需在任务页核对完整内容后处理');
            entry.actionsRow.append(note);
          }
        }

        if (actions.openFallback && typeof open === 'function' && currentItem?.room?.id) {
          const openCls = mode === 'open-only' ? 'cs-btn cs-btn-primary' : 'cs-btn cs-btn-link';
          const oBtn = el('button', openCls, '打开处理 ↗');
          oBtn.type = 'button';
          oBtn.addEventListener('click', () => open(currentItem.room.id));
          entry.actionsRow.append(oBtn);
        }

        if (actions.sendBack) {
          entry.sendBackInput.placeholder = actions.sendBack.placeholder || '写一句退回说明或修改要求…';
          setText(entry.sendBackSubmit, actions.sendBack.label || '确认退回');
          entry.sendBackSubmit.disabled = busy;
        }
      }

      syncPendingOpen(entry);
    }

    function createEventNode(ev, isNew) {
      const rowEl = el('div', 'cs-ev' + (isNew && !calm() ? ' cs-ev-new' : ''));
      rowEl.dataset.eventId = ev.id;

      const head = el('div', 'cs-ev-head');
      const btn = el('button', 'cs-ev-btn');
      btn.type = 'button';
      btn.setAttribute('aria-expanded', 'false');

      const timeEl = el('time', 'cs-ev-time');
      const avatar = el('span', 'cs-avatar cs-ev-avatar');
      const main = el('span', 'cs-ev-main');
      const titleEl = el('span', 'cs-ev-title');
      const subEl = el('span', 'cs-ev-sub');
      main.append(titleEl, subEl);
      const badgeEl = el('span', 'cs-ev-badge');
      const chev = el('i', 'cs-ev-chev');
      chev.setAttribute('aria-hidden', 'true');
      btn.append(timeEl, avatar, main, badgeEl, chev);

      const dropBtn = el('button', 'cs-ev-drop', '先放下');
      dropBtn.type = 'button';
      dropBtn.hidden = true;
      head.append(btn, dropBtn);

      const detailWrap = el('div', 'cs-ev-detail-wrap');
      const detailBody = el('div', 'cs-ev-detail-body');
      const detailInner = el('div', 'cs-ev-detail');
      detailBody.append(detailInner);
      detailWrap.append(detailBody);

      rowEl.append(head, detailWrap);

      const entry = {
        el: rowEl,
        head,
        btn,
        timeEl,
        avatar,
        titleEl,
        subEl,
        badgeEl,
        chev,
        dropBtn,
        detailWrap,
        detailInner,
        ev,
        detailSig: '',
        dropLaneId: null,
      };

      btn.addEventListener('click', () => {
        if (!entry.hasDetail) return;
        const nextOpen = !uiState.expandedEvents.has(entry.ev.id);
        if (nextOpen) uiState.expandedEvents.add(entry.ev.id);
        else uiState.expandedEvents.delete(entry.ev.id);
        entry.el.classList.toggle('is-open', nextOpen);
        entry.btn.setAttribute('aria-expanded', String(nextOpen));
        scheduleRail();
      });
      detailWrap.addEventListener('transitionend', () => scheduleRail());

      dropBtn.addEventListener('click', e => {
        e.stopPropagation();
        const laneId = entry.dropLaneId;
        if (!laneId || !currentItem?.room?.id || typeof onAction !== 'function') return;
        dropBtn.disabled = true;
        Promise.resolve(onAction('drop-lane', { request: currentItem.room.id, lane: laneId }, ''))
          .catch(err => notify?.(err?.message || String(err)))
          .finally(() => { dropBtn.disabled = false; });
      });

      return entry;
    }

    function hasDetailContent(d) {
      if (!d) return false;
      return Boolean(d.basis || d.action || d.summary || d.files?.length || d.metrics?.length
        || d.problems?.length || d.tools?.length || Number.isFinite(d.elapsedMs));
    }

    function syncEventRow(entry, ev, laneObj, canShowDrop) {
      entry.ev = ev;
      const openRow = uiState.expandedEvents.has(ev.id);
      const hasDet = hasDetailContent(ev.detail);
      entry.hasDetail = hasDet;
      const keepNew = entry.el.classList.contains('cs-ev-new');
      const cls = 'cs-ev ' + laneTone(laneObj?.colorSlot || 0)
        + (openRow && hasDet ? ' is-open' : '')
        + (hasDet ? ' has-detail' : '')
        + (ev.state === 'working' ? ' is-working' : '')
        + (keepNew ? ' cs-ev-new' : '');
      if (entry.el.className !== cls) entry.el.className = cls;
      entry.el.dataset.lane = ev.lane || 'main';
      entry.btn.setAttribute('aria-expanded', String(openRow && hasDet));
      entry.chev.hidden = !hasDet;

      setText(entry.timeEl, formatClock(ev.at) || '—');
      renderAvatar(entry.avatar, ev.actor, ev.state === 'working');
      setText(entry.titleEl, ev.title);
      const sub = ev.subtitle || (laneObj && laneObj.id !== 'main' ? laneObj.label : actorLabel(ev.actor, who));
      if (sub) { entry.subEl.hidden = false; setText(entry.subEl, sub); }
      else { entry.subEl.hidden = true; setText(entry.subEl, ''); }

      const tone = badgeTone(ev.state, ev.badge);
      entry.badgeEl.className = 'cs-ev-badge sw-' + tone;
      setText(entry.badgeEl, ev.badge);

      entry.dropLaneId = canShowDrop ? (laneObj.dropKey || laneObj.id) : null;
      entry.dropBtn.hidden = !canShowDrop;

      const detSig = JSON.stringify(ev.detail || null);
      if (entry.detailSig !== detSig) {
        entry.detailSig = detSig;
        entry.detailInner.replaceChildren();
        const d = ev.detail;
        if (d) {
          if (d.action) {
            const p = el('p', 'cs-ev-kv');
            p.append(el('span', 'cs-ev-k', '动作'), el('span', '', d.action));
            entry.detailInner.append(p);
          }
          if (d.basis) {
            const p = el('p', 'cs-ev-kv');
            p.append(el('span', 'cs-ev-k', '依据'), el('span', '', d.basis));
            entry.detailInner.append(p);
          }
          if (d.summary) {
            const p = el('p', 'cs-ev-summary', d.summary);
            entry.detailInner.append(p);
          }
          if (d.files?.length) {
            const filesBox = el('div', 'cs-files');
            renderDiffFiles(filesBox, d.files);
            entry.detailInner.append(filesBox);
          }
          if (d.metrics?.length) {
            const metricsBox = el('div', 'cs-metrics');
            renderMetrics(metricsBox, d.metrics);
            entry.detailInner.append(metricsBox);
          }
          if (d.problems?.length) {
            const issuesBox = el('ul', 'cs-issues');
            renderIssues(issuesBox, d.problems);
            entry.detailInner.append(issuesBox);
          }
          if (d.tools?.length || Number.isFinite(d.elapsedMs)) {
            const foot = el('div', 'cs-ev-meta');
            if (d.tools?.length) {
              for (const t of d.tools.slice(0, 6)) {
                foot.append(el('span', 'cs-tool-pill', (t.label || '工具') + (t.count > 1 ? ' × ' + t.count : '')));
              }
            }
            if (Number.isFinite(d.elapsedMs)) {
              foot.append(el('span', 'cs-elapsed', '用时 ' + formatElapsed(d.elapsedMs)));
            }
            entry.detailInner.append(foot);
          }
        }
      }
    }

    function sync(item) {
      if (disposed) return;
      currentItem = item;
      const derived = deriveStreamData(item, who);
      currentDerived = derived;
      const laneById = new Map(derived.lanes.map(l => [l.id, l]));

      // Clean hiddenPendingIds for cards no longer in backend pending list (unless active undo toast owns it)
      const incomingPendingIds = new Set(derived.pending.map(c => c.id));
      for (const hid of [...uiState.hiddenPendingIds]) {
        if (!incomingPendingIds.has(hid) && uiState.pendingCommit?.id !== hid) {
          uiState.hiddenPendingIds.delete(hid);
        }
      }

      // 1. Keyed pending reconciliation (prune removed cards FIRST so surviving cards never move & blur focused inputs)
      const visiblePending = derived.pending.filter(c => !uiState.hiddenPendingIds.has(c.id));
      pendingCount.hidden = visiblePending.length === 0;
      setText(pendingCount, String(visiblePending.length));
      pendingEmpty.hidden = visiblePending.length > 0;
      pendingList.hidden = visiblePending.length === 0;

      const activePendingIds = new Set(visiblePending.map(c => c.id));
      for (const [id, entry] of pendingMap) {
        if (!activePendingIds.has(id)) {
          entry.el.remove();
          pendingMap.delete(id);
        }
      }
      let prevPendingEl = null;
      for (const card of visiblePending) {
        let entry = pendingMap.get(card.id);
        if (!entry) {
          entry = createPendingNode(card);
          pendingMap.set(card.id, entry);
        }
        const laneObj = laneById.get(card.lane) || derived.lanes[0];
        syncPendingCard(entry, card, laneObj?.colorSlot || 0);
        const expectedNext = prevPendingEl ? prevPendingEl.nextElementSibling : pendingList.firstElementChild;
        if (entry.el !== expectedNext) {
          pendingList.insertBefore(entry.el, expectedNext || null);
        }
        prevPendingEl = entry.el;
      }

      // 2. Live '现在' bar
      setText(nowClock, formatClock(Date.now()));
      if (derived.workingCount > 0) {
        nowPill.className = 'cs-now-pill is-live';
        setText(nowPillText, derived.workingCount + ' 位助手执行中');
      } else if (visiblePending.length > 0) {
        nowPill.className = 'cs-now-pill is-wait';
        setText(nowPillText, visiblePending.length + ' 项等待处理');
      } else {
        nowPill.className = 'cs-now-pill is-idle';
        setText(nowPillText, '已同步');
      }

      // 3. Keyed real-time event stream reconciliation (prune removed rows FIRST to avoid unnecessary DOM moves)
      eventsEmpty.hidden = derived.stream.length > 0;
      eventsList.hidden = derived.stream.length === 0;
      const activeEventIds = new Set(derived.stream.map(ev => ev.id));
      for (const [id, entry] of eventMap) {
        if (!activeEventIds.has(id)) {
          entry.el.remove();
          eventMap.delete(id);
        }
      }
      const dropClaimed = new Set();
      let prevEventEl = null;
      for (const ev of derived.stream) {
        const isNew = uiState.initialized && !uiState.seenEventIds.has(ev.id);
        uiState.seenEventIds.add(ev.id);
        let entry = eventMap.get(ev.id);
        if (!entry) {
          entry = createEventNode(ev, isNew);
          eventMap.set(ev.id, entry);
        }
        const laneObj = laneById.get(ev.lane) || derived.lanes[0];
        const canDrop = Boolean(laneObj?.canDrop && laneObj.status === 'working'
          && ev.state === 'working' && !dropClaimed.has(laneObj.id) && typeof onAction === 'function');
        if (canDrop) dropClaimed.add(laneObj.id);
        syncEventRow(entry, ev, laneObj, canDrop);
        const expectedNext = prevEventEl ? prevEventEl.nextElementSibling : eventsList.firstElementChild;
        if (entry.el !== expectedNext) {
          eventsList.insertBefore(entry.el, expectedNext || null);
        }
        prevEventEl = entry.el;
      }
      uiState.initialized = true;

      scheduleRail();
    }

    function stop() {
      const flushed = flush();
      disposed = true;
      clearInterval(clockTimer);
      if (rafId && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = 0;
      ro?.disconnect?.();
      return flushed;
    }

    return { sync, stop, flush, state: uiState, redrawRail: drawRail };
  }

  const api = {
    mount,
    deriveStreamData,
    computeRailLayout,
    formatClock,
    formatElapsed,
    laneTone,
    badgeTone,
    DEFAULT_UNDO_MS,
    ALLOW_ACTIONS,
  };
  if (typeof module !== 'undefined') module.exports = api;
  if (typeof window !== 'undefined') window.CollabStream = api;
})();

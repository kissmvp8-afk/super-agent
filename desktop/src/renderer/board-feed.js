'use strict';
// What the 白板 (board.js, the web) is fed: each floor as { id, name, template, tone, words, steps, token, handoffs }, from a floor of
// floors:list (the computer) or of a project brief (neighborhood.js buildingBrief plus its 递单, for the phone). One copy of it, so the
// computer's board and the phone's (2026-12-18 用户：手机只留白板和聊天，白板用蛛网) draw the same thing.
//
//   BoardFeed.live(floors, { tone?, swarmBadge?, token? })  ->  [{ id, name, template, tone, words, steps, token, handoffs, atWork? }]
//   BoardFeed.steps(floor, swarmBadge?)                       ->  a floor's 步骤 for the board (null: nothing to draw)
//   BoardFeed.handoffs(floor)                                  ->  the 递单 this floor sent that are not done yet
//   BoardFeed.tone(floor)                                      ->  'ask' | 'active' | 'done' | 'shell'
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.BoardFeed = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const WORDS = { ask: '等你', active: '在做', done: '做完了', shell: '待建' };
  // A floor waiting for you: a 递单 to it that needs you, a joint plan asked, a research round asking, a reopen; or (a brief's floor)
  // a request on it that needs you.
  function tone(f) {
    if (!f) return 'active';
    if (f.pendingReopen || (f.reopenTickets || []).length || (f.tickets || []).some(t => t && t.to === f.id && t.needsUser) || f.joint?.status === 'asked') return 'ask';
    if (f.template === 'research' && f.research && Object.values(f.research).some(x => x && x.ask)) return 'ask';
    if ((f.rooms || []).some(r => r && r.need)) return 'ask';
    if (f.state === 'done') return 'done';
    if (f.state === 'shell') return 'shell';
    return 'active';
  }
  // its one word: a floor whose request in hand was stopped says so (floor-steps.js paused)
  // and one on which nothing runs says that instead of 「在做」 (floor-steps.js standing, the same word on the left panel, the board and the phone)
  const STANDING = { work: '在做', retry: '自己在重试', paused: '已暂停', ticket: '在等资料', rest: '停着', todo: '还没开始' };
  const standing = f => STANDING[f?.steps?.standing] || '';
  const word = (f, t = tone(f)) => (t === 'active' && f?.steps?.paused ? '已暂停' : (t === 'active' && standing(f)) || WORDS[t] || '');
  // one step's state in words: the app trying it again by itself is not 「在做」
  const STEP = { done: '做完了', doing: '在做', wait: '等你', stuck: '卡住了', todo: '还没做' };
  const stepWord = s => (s?.state === 'doing' && s.trouble?.quiet ? '重试中' : STEP[s?.state] || '');
  const SWARM_WORDS = sv => (!sv ? '' : sv.status === 'active' ? '蜂群 ' + sv.active + '/' + sv.limit + '路' : sv.status === 'done' ? '蜂群完成'
    : sv.status === 'unsupported' ? '蜂群 ×' + sv.asked + '（顺序）' : '蜂群 ×' + sv.limit);
  // 层间递单（2026-12-17 用户：「层与层之间的递单可以用一条缓慢延伸再缓慢消失的线来代替」）：这一层递出去、还没办完的单（白板蛛网里画线）
  const HAND_LIVE = new Set(['asked', 'accepted', 'running']);
  const handoffs = f => (Array.isArray(f?.tickets) ? f.tickets : []).filter(t => t && t.from === f.id && t.to && t.to !== f.id && HAND_LIVE.has(t.status))
    .slice(-6).map(t => ({ id: String(t.id || ''), to: t.to, kind: t.kind || '', status: t.status, text: String(t.text || '').slice(0, 80), ...(t.why ? { why: String(t.why).slice(0, 80) } : {}),
      ...(Number.isFinite(t.at) ? { at: t.at } : {}), ...(t.needsUser ? { needsUser: true } : {}) })).concat(asked(f));
  // 层与层互问的一句（floor-ask.js）：问着的时候光点送过去，答了以后光点往回走，留十分钟
  const ASKED_FOR = 10 * 60e3;
  const asked = f => (Array.isArray(f?.asks) ? f.asks : []).filter(a => a && a.to && a.to !== f.id && (a.status === 'asking' || Date.now() - a.doneAt < ASKED_FOR))
    .slice(-4).map(a => ({ id: String(a.id || ''), to: a.to, kind: 'ask', status: a.status === 'asking' ? 'running' : a.status, text: String(a.text || '').slice(0, 120),
      ...(a.status !== 'asking' && a.answer ? { answer: String(a.answer).slice(0, 240) } : {}), ...(Number.isFinite(a.at) ? { at: a.at } : {}) }));
  // What the board's 步骤 card of a floor shows: only plain words and states (the board draws them as they are).
  function steps(f, swarmBadge = SWARM_WORDS) {
    const st = f && f.steps;
    if (!st || !Array.isArray(st.steps) || !st.steps.length) return null;   // a finished floor stays on the map, all ticked (2026-12-15: the map is the main area's first view)
    const sv = st.swarmView;
    const badge = sv ? swarmBadge(sv) || '' : '';
    return { request: typeof st.request === 'string' ? st.request : null, title: st.title || '', lead: st.lead || '', tuning: st.tuning || '', about: Array.isArray(st.about) ? st.about : [],
      ...(Array.isArray(st.past) ? { past: st.past } : {}),   // the rounds before this one (步骤树)
      ...(Array.isArray(st.decisions) && st.decisions.length ? { decisions: st.decisions } : {}),   // 决定账本：你拍过的板（研究层每轮选的方向、开发层验收卡），蛛网上一颗颗菱形
      ...(st.cost && st.cost.runs ? { cost: st.cost } : {}),   // 花费：各家 AI 在这一层跑了几次、多少 token、多久（蛛网层胶囊上的小环、步骤树顶上的大环）
      swarm: sv ? badge + (sv.scope ? ' · ' + sv.scope : '') + (sv.summary ? '：' + sv.summary : '') : '', swarmShort: badge,
      ...(sv?.team?.members?.length ? { team: sv.team } : {}),   // 协调者 / 执行者 / 检查者（swarm-team.js）
      // 几个方向各开了蜂群：每个一张分工卡（floor-steps.js swarms，在看的这条在前）
      ...(Array.isArray(st.swarms) && st.swarms.length > 1 ? { teams: st.swarms.filter(x => x?.view?.team?.members?.length).map(x => ({ request: x.request, title: x.title || '', current: Boolean(x.current), team: x.view.team })) } : {}),
      steps: st.steps.map(s => ({ name: s.name, state: s.state, part: s.part || null, value: s.value || '', tag: s.tag || '', who: s.who || '',
        progressLabel: s.progressLabel || '', facts: Array.isArray(s.facts) ? s.facts : [], since: s.since || null, took: s.took ?? null,
        ...(s.live && typeof s.live === 'object' ? { live: s.live } : {}),
        lane: Number.isInteger(s.swarm) ? s.swarm : 0, ...(s.trouble ? { trouble: s.trouble } : {}),   // 卡在哪（trouble-figure.js）
        // 步骤树（step-flow.js）：谁做 · 哪个模型 · 思考强度、查它的那位、模块等谁、做了多久、下一轮的几个方向
        ...(s.run ? { run: s.run } : {}), ...(s.check ? { check: s.check } : {}), ...(Array.isArray(s.after) ? { after: s.after } : {}),
        ...(Number.isFinite(s.spent) ? { spent: s.spent } : {}), ...(Array.isArray(s.next) ? { next: s.next } : {}),
        ...(s.loop && Array.isArray(s.loop.rounds) ? { loop: s.loop } : {}),   // 复核往返：写的 ⇄ 查的，一轮一颗珠
        // 层层细分（swarm-tree.js）：小节 / 影响因素 → 方向，白板折叠成摘要、点开逐级展开
        ...(Array.isArray(s.tree) && s.tree.length ? { tree: s.tree, detail: s.detail || '', ...(s.factor ? { factor: s.factor } : {}), ...(s.best ? { best: true } : {}) } : {}) })), swarmScope: sv?.scope || '', swarmLive: sv?.status === 'active', swarmDone: sv?.status === 'done',
      swarmRun: sv ? [sv.active || 0, sv.limit || sv.asked || 0] : null,
      // 每个蜂群一张小卡，在步骤树顶上：加减路数、为什么没开满、花了多少（floor-steps.js swarmCard）
      swarmCards: (Array.isArray(st.swarms) && st.swarms.length ? st.swarms : sv ? [{ request: st.request, title: st.title, view: sv }] : []).filter(x => x && x.view).map(x => ({ request: x.request || null, title: x.title || '',
        view: { status: x.view.status, capReason: x.view.capReason || '', asked: x.view.asked || 0, limit: x.view.limit || 0,
          adjustments: x.view.adjustments || [], cost: x.view.cost || null } })),
      // 一层几个蜂群（2026-12-16 用户：「如果一层有多个蜂群在跑怎么办」）：每个一组，在看的这条在前；别的那几条带上自己的各路
      swarmList: (Array.isArray(st.swarms) ? st.swarms : []).filter(x => x && x.view).map(x => ({ request: x.request || '', title: x.title || '', current: Boolean(x.current),
        scope: x.view.scope || '', live: x.view.status === 'active', run: [x.view.active || 0, x.view.limit || x.view.asked || 0],
        lanes: x.current ? null : (Array.isArray(x.view.lanes) ? x.view.lanes : []).slice(0, 12).map((l, i) => ({ key: String(i), label: l.label || '', state: l.state || 'todo',
          detail: l.detail || '', who: l.who || '', ...(l.best ? { best: true } : {}) })) })) };
  }
  // the AI at work on this floor right now (a seat that is working, floor-office.js occupants): the 小人 of a step that does not name its own AI
  function atWork(f) {
    const rooms = Array.isArray(f?.rooms) ? f.rooms : [], own = rooms.find(r => r && r.id && r.id === f.steps?.request);
    for (const r of own ? [own] : rooms) for (const t of Array.isArray(r?.team) ? r.team : []) if (t && t.working && t.provider) return t.provider;
    return '';
  }
  const token = f => '@' + (f.level ? f.level + 'F' : '') + f.name;
  function live(floors, opts = {}) {
    const toneOf = opts.tone || tone, badge = opts.swarmBadge || SWARM_WORDS, tokenOf = opts.token || token;
    return (Array.isArray(floors) ? floors : []).filter(f => f && !f.virtual).slice().reverse().map(f => ({ id: f.id, name: (f.level ? f.level + 'F ' : '') + f.name, template: f.template,
      tone: toneOf(f), words: word(f, toneOf(f)), steps: steps(f, badge), token: tokenOf(f) || '', handoffs: handoffs(f), ...(atWork(f) ? { atWork: atWork(f) } : {}) }));
  }
  return { live, steps, handoffs, tone, word, standing, stepWord, WORDS };
});

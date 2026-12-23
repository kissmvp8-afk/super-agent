'use strict';
// 大纲页的「转轮」（2026-12-22 用户在三版样张里选的；同日又说「一个写就没了，写里面还有很多模块呢」，所以「写」「查」两个转轮下面把模块一行行列出来）：
// 定大纲、写、查、看成品四个滚轮停在同一条横带里，拨哪个就换哪个阶段的模型；点一行模块，「写」「查」两个滚轮就只管这一块。
// 拨动立刻画出来，停手半秒后一次存下（主进程 outline-dials.js 写进大纲或这条需求的设定）；存着的时候再拨，叠在上面接着存。
//
//   StageDials.standing / order / jobsOp / resetOp / applied   （纯函数，node 里可测，test/outline-dials.test.js）
//   StageDials.mount(host, { face, proof, send, saved, failed, picked, changed, redo }) -> { render(request, view, opts), flush(), view() }
(function () {
  const STAGES = [['plan', '定大纲'], ['write', '写'], ['review', '查'], ['final', '看成品']];
  const TUNED = { plan: 'plan', write: 'code', review: 'check', final: 'final' };
  const LEVELS = [['low', '低'], ['medium', '中'], ['high', '高'], ['xhigh', '很高']];
  const isSide = stage => stage === 'write' || stage === 'review';
  const other = side => (side === 'write' ? 'review' : 'write');
  const keyOf = job => (job ? job.provider + '|' + (job.model ?? '') : null);
  const rowOf = (view, key) => view.rows.find(r => keyOf(r) === key) || null;
  const jobOf = r => ({ provider: r.provider, model: r.model ?? null });
  const open = (m, side) => !m.done && !m[side].fixed;   // a finished module, or one whose role names its AI, is not turned
  const families = view => new Set(view.rows.filter(r => !r.away).map(r => r.provider)).size;

  // Where a drum stands: a row's key, 'auto' (每块都照推荐), or 'mixed'. said: the row last chosen for the whole stage; it stays on it
  // although the modules that AI wrote itself keep their own checker.
  function standing(view, stage, folder = null, said = null) {
    if (stage === 'plan') return keyOf(view.plan.job);
    if (stage === 'final') return view.final && view.final.job ? keyOf(view.final.job) : 'auto';
    if (folder) return keyOf(view.modules.find(m => m.folder === folder)?.[stage]);
    const mine = view.modules.filter(m => open(m, stage));
    const all = mine.length ? mine : view.modules;
    if (said && said !== 'auto' && all.every(m => keyOf(m[stage]) === said || (stage === 'review' && m.write.provider === said.split('|')[0]))) return said;
    if (all.every(m => !m[stage].best || keyOf(m[stage]) === keyOf(m[stage].best))) return 'auto';
    const keys = new Set(all.map(m => keyOf(m[stage])));
    return keys.size === 1 ? [...keys][0] : 'mixed';
  }

  function bestOf(view, stage, folder = null) {
    if (stage === 'plan') return keyOf(view.plan.best);
    if (stage === 'final' || !folder) return 'auto';
    return keyOf(view.modules.find(m => m.folder === folder)?.[stage].best);
  }

  // The rows of a drum from top to bottom: the recommended one a little below the top, the next best ones around it.
  function order(view, stage, folder, now) {
    const best = bestOf(view, stage, folder);
    const fits = view.rows.filter(r => !r.away || keyOf(r) === now).sort((a, b) => b.fit[stage] - a.fit[stage]).map(keyOf);
    const rest = fits.filter(k => k !== best);
    const mid = [best && (best === 'auto' || fits.includes(best)) ? best : null, now === 'mixed' ? 'mixed' : null].filter(Boolean);
    return [rest[3], rest[1], ...mid, rest[0], rest[2], ...rest.slice(4)].filter(Boolean);
  }

  // The checker (or writer) that takes over when both sides of a module would be one family: the recommended one, else the best fit.
  function stepAside(view, module, side, family) {
    if (module[side].fixed || families(view) < 2) return null;
    if (module[side].best && module[side].best.provider !== family) return jobOf(module[side].best);
    const next = view.rows.filter(r => !r.away && r.provider !== family).sort((a, b) => b.fit[side] - a.fit[side])[0];
    return next ? jobOf(next) : null;
  }

  // Turning 写 or 查 to a job, for one module or (folder null) for all of them; job null: every module back to its recommended one.
  // null: nothing it could change (a checker of the family that writes this module).
  function jobsOp(view, side, folder, job) {
    const jobs = [];
    for (const m of view.modules) {
      if ((folder && m.folder !== folder) || !open(m, side)) continue;
      const to = job || m[side].best;
      if (!to) continue;
      const clash = families(view) > 1 && to.provider === m[other(side)].provider;
      if (clash && side === 'review') { if (!job) { const free = stepAside(view, m, 'review', to.provider); if (free) jobs.push({ folder: m.folder, side, job: free }); } continue; }
      jobs.push({ folder: m.folder, side, job: jobOf(to) });
      if (clash) { const free = stepAside(view, m, 'review', to.provider); if (free) jobs.push({ folder: m.folder, side: 'review', job: free, moved: true }); }
    }
    return jobs.length ? { kind: 'jobs', every: !folder, ...(folder || job ? {} : { auto: true }), jobs } : null;
  }
  function resetOp(view) {
    return { kind: 'reset', jobs: view.modules.filter(m => !m.done).flatMap(m => ['write', 'review'].filter(s => m[s].best && !m[s].fixed).map(side => ({ folder: m.folder, side, job: jobOf(m[side].best) }))) };
  }

  // The view as it will be once these turns are saved.
  function applied(view, ops) {
    const next = JSON.parse(JSON.stringify(view));
    const put = jobs => { for (const { folder, side, job } of jobs) {
      const m = next.modules.find(x => x.folder === folder);
      if (m) m[side] = { ...m[side], ...job, effort: rowOf(next, keyOf(job))?.tunable ? m[side].effort || 'high' : null };
    } };
    for (const op of ops) {
      if (op.kind === 'jobs') put(op.jobs);
      else if (op.kind === 'reset') { put(op.jobs); next.plan.job = next.plan.best; next.plan.effort = null; if (next.final) Object.assign(next.final, { job: null, effort: 'high' }); }
      else if (op.kind === 'stage' && next[op.stage]) next[op.stage].job = op.job || next[op.stage].best;
      else if (op.kind === 'effort') {
        const side = op.stage === 'code' ? 'write' : op.stage === 'check' ? 'review' : null;
        if (!side) { if (next[op.stage]) next[op.stage].effort = op.level; }
        else for (const m of next.modules) if ((!op.folder || m.folder === op.folder) && !m.done && m[side].effort) m[side].effort = op.level;
      }
    }
    return next;
  }

  // How hard it thinks at this stage: { level, tunable }. Of several modules, the level most of them have.
  function effortOf(view, stage, folder = null) {
    if (!isSide(stage)) {
      const s = view[stage];
      return { level: s.effort, tunable: s.job ? Boolean(rowOf(view, keyOf(s.job))?.tunable) : true };
    }
    const levels = view.modules.filter(m => !folder || m.folder === folder).map(m => m[stage].effort).filter(Boolean);
    const count = l => levels.filter(x => x === l).length;
    return { level: [...levels].sort((a, b) => count(b) - count(a))[0] || null, tunable: levels.length > 0 };
  }

  // A rough measure of the quota the whole request takes, only to compare with the recommended choice.
  function cost(view, pick) {
    const rate = job => rowOf(view, keyOf(job))?.rate ?? 2;
    let sum = 0;
    for (const m of view.modules) {
      const weight = 1 + Math.max(0, m.points ?? (m.level === 'hard' ? 5 : 1)) * .5;
      sum += weight * (rate(pick(m.write)) + .4 * rate(pick(m.review)));
    }
    if (view.plan.job) sum += 2 * rate(pick(view.plan));
    return sum;
  }
  const usage = view => cost(view, s => (s.job !== undefined ? s.job : s)) / cost(view, s => s.best || (s.job !== undefined ? s.job : s));
  const touched = view => ['write', 'review'].some(s => view.modules.some(m => !m.done && m[s].best && !m[s].fixed && keyOf(m[s]) !== keyOf(m[s].best)))
    || keyOf(view.plan.job) !== keyOf(view.plan.best) || Boolean(view.final && view.final.job);

  const api = { standing, order, jobsOp, resetOp, applied, effortOf, usage, touched, bestOf, keyOf };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof document === 'undefined') return;

  const ROW = 48;   // px between two rows of a drum
  const SAVE_AFTER = 500;
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  const calm = () => window.Motion.calm();

  function mount(host, { face, proof = () => null, send, saved, failed, picked, changed, redo }) {
    let request = null, server = null, opts = { pick: null, locked: false, maker: null };
    let pending = [], flying = [], timer = null, pump = null;
    let said = {}, planned = false;
    const now = () => (server ? applied(server, [...flying, ...pending]) : null);

    // ---- saving: half a second after the last turn, one change at a time -------------------------------------------------------
    function push(op) {
      if (!op) return;
      const last = pending[pending.length - 1];
      if (op.kind === 'effort' && last?.kind === 'effort' && last.stage === op.stage && last.folder === op.folder) pending.pop();
      if (op.kind === 'reset') pending = [];
      pending.push(op);
      clearTimeout(timer);
      timer = setTimeout(flush, SAVE_AFTER);
      paint();
      changed();
    }
    function flush() {
      clearTimeout(timer);
      timer = null;
      if (!pump && pending.length) pump = (async () => {
        try {
          while (pending.length) {
            const to = request;
            flying = pending;
            pending = [];
            try {
              await send(to, flying);
              if (request === to) await saved();
            } catch (error) {
              if (request === to) { pending = []; flying = []; said = {}; await saved(); failed(error); }
            }
            flying = [];
          }
        } finally { pump = null; flying = []; if (server) { paint(); changed(); } }
      })();
      return pump || Promise.resolve();
    }

    // ---- the drums ----------------------------------------------------------------------------------------------------------------
    const top = el('div', 'sd-top'), scope = el('button', 'sd-scope'), back = el('button', 'sd-back', '按推荐'), use = el('span', 'sd-use');
    scope.type = back.type = 'button';
    use.append(el('span', null, '用量'), el('i'));
    top.append(scope, back, use);
    const heads = el('div', 'sd-heads'), window_ = el('div', 'sd-window'), band = el('div', 'sd-band'), drums = el('div', 'sd-drums'), under = el('div', 'sd-under'), list = el('div', 'sd-list');
    window_.append(band, drums);
    host.append(top, heads, window_, under, list);
    scope.addEventListener('click', () => picked(null));
    back.addEventListener('click', () => { said = {}; planned = false; push(resetOp(now())); });

    const parts = {};
    for (const [stage, word] of STAGES) {
      const head = el('span', 'sd-head', word), drum = el('div', 'sd-drum'), foot = el('div', 'sd-foot');
      drum.tabIndex = 0;
      drum.dataset.stage = stage;
      drum.setAttribute('role', 'listbox');
      const fit = el('div', 'sd-fit'), why = el('span', 'sd-why'), bars = el('div', 'sd-bars'), again = el('button', 'sd-redo', '让它重拟');
      again.type = 'button';
      again.addEventListener('click', async () => { again.disabled = true; try { await flush(); planned = false; await redo(); } finally { again.disabled = false; } });
      fit.append(el('i'));
      bars.setAttribute('role', 'group');
      bars.setAttribute('aria-label', word + '的思考强度');
      for (const [level, name] of LEVELS) {
        const b = el('button');
        b.type = 'button';
        b.dataset.level = level;
        b.title = '思考强度 ' + name;
        b.setAttribute('aria-label', '思考强度 ' + name);
        b.addEventListener('click', () => push({ kind: 'effort', stage: TUNED[stage], folder: isSide(stage) ? opts.pick : null, level }));
        bars.append(b);
      }
      foot.append(fit, why, again, bars);
      heads.append(head); drums.append(drum); under.append(foot);
      const p = parts[stage] = { stage, head, drum, foot, fit, why, bars, again, keys: [], sig: '', x: 0, to: 0, v: 0, held: false, rows: [], raf: 0 };
      wire(p);
    }

    function draw(p) {
      const near = Math.round(p.x);
      p.rows.forEach((row, i) => {
        const off = i - p.x, turn = Math.max(-90, Math.min(90, off * 28));
        row.style.transform = `translateY(${(Math.sin(turn * Math.PI / 180) * 100).toFixed(2)}px) rotateX(${(-turn).toFixed(2)}deg) scale(${(1 - Math.min(.22, Math.abs(off) * .1)).toFixed(3)})`;
        row.style.opacity = Math.abs(turn) >= 88 ? '0' : String((1 - Math.min(.88, Math.abs(off) * .46)).toFixed(3));
        row.classList.toggle('is-near', i === near);
      });
    }
    function roll(p) {
      if (calm()) { p.x = p.to; p.v = 0; draw(p); return; }
      if (p.raf) return;
      let last = 0;
      const step = t => {
        p.raf = 0;
        const dt = Math.min(.034, last ? (t - last) / 1000 : .016);
        last = t;
        if (!p.held) for (let i = 0; i < 4; i++) { p.v += (190 * (p.to - p.x) - 24 * p.v) * dt / 4; p.x += p.v * dt / 4; }
        const still = !p.held && Math.abs(p.to - p.x) < .002 && Math.abs(p.v) < .02;
        if (still) { p.x = p.to; p.v = 0; }
        draw(p);
        if (!still && !p.held) p.raf = requestAnimationFrame(step);
      };
      p.raf = requestAnimationFrame(step);
    }

    const clamp = (p, i) => Math.max(0, Math.min(p.keys.length - 1, Math.round(i)));
    function settle(p, i) {
      const view = now(), key = p.keys[clamp(p, i)], folder = isSide(p.stage) ? opts.pick : null;
      const at = standing(view, p.stage, folder, folder ? null : said[p.stage]);
      if (key === at || key === 'mixed') { p.to = Math.max(0, p.keys.indexOf(at)); roll(p); return; }
      const r = rowOf(view, key);
      let op;
      if (isSide(p.stage)) op = jobsOp(view, p.stage, folder, r && jobOf(r));
      else { op = { kind: 'stage', stage: p.stage, job: r && key !== bestOf(view, p.stage) ? jobOf(r) : null }; if (p.stage === 'plan') planned = true; }
      if (!op) {   // it writes this module itself: the drum goes there, says why, and comes back
        p.to = clamp(p, i);
        roll(p);
        p.refused = true;
        foot(p, view);
        setTimeout(() => { p.refused = false; paint(); }, 1100);
        return;
      }
      if (!folder) said[p.stage] = key;
      p.to = clamp(p, i);
      push(op);
    }

    function wire(p) {
      const d = p.drum;
      let from = null, start = 0, moved = 0, speed = 0, lastY = 0, lastT = 0, wheel = 0;
      const locked = () => d.getAttribute('aria-disabled') === 'true';
      d.addEventListener('pointerdown', e => {
        if (locked() || e.button) return;
        from = lastY = e.clientY; start = p.x; moved = speed = 0; lastT = e.timeStamp;
        p.held = true; p.v = 0;
        d.setPointerCapture(e.pointerId);
      });
      d.addEventListener('pointermove', e => {
        if (from === null) return;
        moved = Math.max(moved, Math.abs(e.clientY - from));
        if (e.timeStamp > lastT) speed = (e.clientY - lastY) / (e.timeStamp - lastT);
        lastY = e.clientY; lastT = e.timeStamp;
        const end = p.keys.length - 1;
        let x = start - (e.clientY - from) / ROW;
        if (x < 0) x *= .35; else if (x > end) x = end + (x - end) * .35;   // past the end it gives, like a rubber band
        p.x = x;
        draw(p);
      });
      const up = e => {
        if (from === null) return;
        p.held = false;
        from = null;
        if (e.type === 'pointercancel') return settle(p, start);
        if (moved >= 5) return settle(p, p.x - speed * 2.2);
        const box = d.getBoundingClientRect();
        settle(p, Math.round(start) + Math.round((e.clientY - box.top - box.height / 2) / (ROW * .92)));
      };
      d.addEventListener('pointerup', up);
      d.addEventListener('pointercancel', up);
      // the wheel turns only a drum that was clicked: scrolling the page past it must never change who does the work
      d.addEventListener('wheel', e => {
        if (locked() || document.activeElement !== d) return;
        e.preventDefault();
        wheel += e.deltaY;
        if (Math.abs(wheel) > 40) { settle(p, p.to + Math.sign(wheel)); wheel = 0; }
      }, { passive: false });
      d.addEventListener('keydown', e => {
        const by = { ArrowDown: 1, ArrowUp: -1 }[e.key];
        if (!by || locked()) return;
        e.preventDefault();
        settle(p, p.to + by);
      });
    }

    // ---- painting -------------------------------------------------------------------------------------------------------------------
    function crowd(jobs) {   // several AIs at once, one behind the other
      const box = el('span', 'sd-crowd');
      for (const provider of [...new Set(jobs.filter(Boolean).map(j => j.provider))].slice(0, 3)) box.append(face(provider));
      return box;
    }
    const AUTO = { write: '按难度配', review: '换一家查', final: '自动挑' };
    const nameFor = (view, stage, key) => (key === 'auto' ? AUTO[stage] : key === 'mixed' ? '各块不同' : rowOf(view, key)?.label || '');
    function rowFor(view, p, key, best) {
      const box = el('div', 'sd-row');
      box.setAttribute('role', 'option');
      box.dataset.key = key;
      if (key === 'auto' && p.stage !== 'final') box.append(crowd(view.modules.map(m => m[p.stage].best)));
      else if (key === 'mixed') box.append(crowd(view.modules.map(m => m[p.stage])));
      else if (key === 'auto') box.append(crowd(view.rows.filter(r => !r.away)));
      else box.append(face(rowOf(view, key).provider));
      box.append(el('span', null, nameFor(view, p.stage, key)));
      if (key === best) { const seal = el('i', 'sd-seal', '荐'); seal.title = '推荐'; box.append(seal); }
      return box;
    }
    function lockOf(view, stage, module) {
      if (opts.locked || view.over) return ' ';
      if (stage === 'plan') return view.started || module ? ' ' : '';
      if (stage === 'final') return module ? ' ' : '';
      if (module) return module.done ? '做完了' : module[stage].fixed ? '角色「' + module[stage].fixed + '」固定由它做' : '';
      return view.modules.some(m => open(m, stage)) ? '' : ' ';
    }
    function foot(p, view) {
      const module = opts.pick ? view.modules.find(m => m.folder === opts.pick) : null;
      const mine = isSide(p.stage) ? module : null, lock = lockOf(view, p.stage, module);
      const at = standing(view, p.stage, mine?.folder || null, said[p.stage]), r = rowOf(view, at);
      const fits = isSide(p.stage) && !r ? view.modules.map(m => rowOf(view, keyOf(m[p.stage]))?.fit[p.stage] || 0) : null;
      p.fit.firstChild.style.width = (r ? r.fit[p.stage] : fits ? fits.reduce((a, b) => a + b, 0) / fits.length : Math.max(...view.rows.map(x => x.fit[p.stage]))) + '%';
      let why = r ? r.why[p.stage] : at === 'auto' ? { write: '难的给强的，常规的给省的', review: '写和查总是两家', final: '挑没碰过代码的一家' }[p.stage] : '', warn = false;
      if (r && r.away) { why = '还没连接'; warn = true; }
      const kept = p.stage === 'review' && !mine && r ? view.modules.filter(m => m.write.provider === r.provider).length : 0;
      if (kept && families(view) > 1) { why = kept + ' 块是它写的，那几块仍由另一家查'; warn = true; }
      const did = mine && proof(mine.folder, p.stage, mine[p.stage]);   // moved here by its record in your projects: why
      if (did) why = did.brief;
      p.why.title = did ? did.words : '';
      if (p.refused) { why = '这块是它写的，得换一家查'; warn = true; }
      if (lock.trim()) { why = lock; warn = false; }
      p.why.textContent = why;
      p.why.classList.toggle('is-warn', warn);
      p.drum.setAttribute('aria-disabled', String(Boolean(lock)));
      for (const box of [p.head, p.drum, p.foot]) box.classList.toggle('is-off', Boolean(lock) && !(mine && lock.trim()));
      const effort = effortOf(view, p.stage, mine?.folder || null), level = LEVELS.findIndex(([id]) => id === effort.level);
      p.bars.classList.toggle('is-none', !effort.tunable);
      [...p.bars.children].forEach((b, i) => { b.classList.toggle('on', i <= level); b.setAttribute('aria-pressed', String(i === level)); b.disabled = Boolean(lock) || !effort.tunable; });
      const ask = p.stage === 'plan' && !lock && view.plan.job && (planned || (opts.maker && opts.maker !== view.plan.job.provider)) && at !== null;
      p.again.hidden = !ask;
      p.why.hidden = Boolean(ask);
      return at;
    }
    // a long list: the drums it turns come back into sight
    function toDrums() {
      const page = host.parentElement.getBoundingClientRect(), box = window_.getBoundingClientRect();
      if (box.top < page.top) top.scrollIntoView({ block: 'start', behavior: calm() ? 'auto' : 'smooth' });
    }
    let listSig = '';
    const chips = new Map();
    function paintList(view) {
      list.hidden = view.modules.length < 2;
      if (list.hidden) return;
      const sig = view.modules.map(m => m.folder + m.name).join('|');
      if (sig !== listSig) {
        listSig = sig;
        chips.clear();
        const line = (folder, name) => {
          const row = el('div', 'sd-line'), pick = el('button', 'sd-name', name);
          pick.type = 'button';
          pick.addEventListener('click', () => { picked(opts.pick === folder ? null : folder); toDrums(); });
          row.append(pick);
          const c = { row, pick, write: null, review: null };
          for (const side of ['write', 'review']) if (folder) {
            const chip = c[side] = el('button', 'sd-chip');
            chip.type = 'button';
            chip.addEventListener('click', () => { if (opts.pick !== folder) picked(folder); parts[side].drum.focus({ preventScroll: true }); toDrums(); });
            row.append(chip);
          }
          c.end = el('span', 'sd-end');
          row.append(c.end);
          chips.set(folder, c);
          return row;
        };
        list.replaceChildren(line(null, '全部 ' + view.modules.length + ' 块'), ...view.modules.map(m => line(m.folder, m.name)));
      }
      for (const [folder, c] of chips) {
        const m = view.modules.find(x => x.folder === folder);
        c.row.classList.toggle('is-on', opts.pick === folder);
        c.pick.setAttribute('aria-pressed', String(opts.pick === folder));
        if (!m) continue;
        c.row.classList.toggle('is-done', m.done);
        c.end.textContent = m.done ? '✓' : m.added ? '新' : m.level === 'hard' ? '难' : '';
        c.end.classList.toggle('is-new', m.added && !m.done);
        c.end.title = m.done ? '做完了' : m.added ? '后来加的模块' : m.level === 'hard' ? '难度：难' : '';
        for (const side of ['write', 'review']) {
          const chip = c[side], job = m[side], did = proof(folder, side, job);
          const mark = keyOf(job) + '|' + job.effort + '|' + (keyOf(job) !== keyOf(job.best)) + '|' + (did ? did.text : '');
          if (chip.dataset.mark === mark) continue;
          const first = !chip.dataset.mark, face_ = face(job.provider), label = rowOf(view, keyOf(job))?.label || '';
          const word = LEVELS.find(([id]) => id === job.effort)?.[1], ticks = el('span', 'sd-ticks');
          if (word) LEVELS.forEach((_, i) => ticks.append(el('i', i <= LEVELS.findIndex(([id]) => id === job.effort) ? 'on' : '')));
          chip.replaceChildren(face_, el('span', null, label), ticks, ...(did ? [el('span', 'sd-proof', did.text)] : []));
          chip.title = did ? did.words : '';
          chip.classList.toggle('is-mine', Boolean(job.best) && !job.fixed && keyOf(job) !== keyOf(job.best));
          chip.setAttribute('aria-label', m.name + '，' + (side === 'write' ? '写' : '查') + '：' + label + (word ? '，思考强度 ' + word : '') + (did ? '，' + did.words : ''));
          if (!first && chip.dataset.mark.split('|').slice(0, 2).join() !== mark.split('|').slice(0, 2).join()) {
            window.Motion.animate(face_, [{ transform: 'rotateY(90deg)' }, { transform: 'none' }], { duration: 'base', easing: 'out' });
          }
          chip.dataset.mark = mark;
        }
      }
    }
    function paint() {
      const view = now();
      if (!view) return;
      if (opts.pick && !view.modules.some(m => m.folder === opts.pick)) opts.pick = null;
      host.style.setProperty('--sd-cols', view.final ? 4 : 3);
      const module = opts.pick && view.modules.find(m => m.folder === opts.pick);
      scope.textContent = module ? '只改「' + module.name + '」' : '';
      scope.classList.toggle('is-shown', Boolean(module));
      scope.disabled = !module;
      scope.setAttribute('aria-label', module ? '不再只改「' + module.name + '」，回到全部' : '');
      const off = touched(view) && !opts.locked && !view.over;
      back.classList.toggle('is-shown', off);
      back.disabled = !off;
      const ratio = usage(view), more = Math.round((ratio - 1) * 100);
      use.lastChild.style.setProperty('--at', Math.max(6, Math.min(100, ratio * 50)) + '%');
      use.title = '粗估：' + (Math.abs(more) < 3 ? '和推荐的差不多' : '比推荐的' + (more > 0 ? '多' : '少') + '用 ' + Math.abs(more) + '%');
      use.setAttribute('aria-label', '用量' + use.title);
      for (const p of Object.values(parts)) {
        const gone = p.stage === 'final' && !view.final;
        for (const box of [p.head, p.drum, p.foot]) box.hidden = gone;
        if (gone || p.refused) continue;
        const folder = isSide(p.stage) ? opts.pick : null;
        const at = foot(p, view), best = bestOf(view, p.stage, folder), keys = order(view, p.stage, folder, at);
        const sig = [folder, best, ...keys].join(' ') + (keys.includes('mixed') || best === 'auto' ? view.modules.map(m => m[p.stage]?.provider).join() : '');
        if (sig !== p.sig && !p.held) {
          const was = p.keys[clamp(p, p.x)], first = !p.sig;
          p.sig = sig;
          p.keys = keys;
          p.rows = keys.map(k => rowFor(view, p, k, best));
          p.drum.replaceChildren(...p.rows);
          p.drum.setAttribute('aria-label', STAGES.find(([s]) => s === p.stage)[1] + (folder ? '「' + module.name + '」' : ''));
          // the new rows come in where the old one stood, a little off, and roll into place
          p.x = first ? Math.max(0, keys.indexOf(at)) + (calm() ? 0 : 1.6) : keys.includes(was) ? keys.indexOf(was) : Math.max(0, keys.indexOf(at)) + 1.2;
        }
        const target = p.keys.indexOf(at);
        p.rows.forEach((r, i) => r.setAttribute('aria-selected', String(i === target)));
        if (target >= 0) p.to = target;
        roll(p);
      }
      paintList(view);
    }

    return {
      view: now,
      flush,
      render(id, view, options = {}) {
        if (id !== request) { request = id; pending = []; said = {}; planned = false; clearTimeout(timer); for (const p of Object.values(parts)) p.sig = ''; listSig = ''; }
        server = view || null;
        opts = { pick: null, locked: false, maker: null, ...options };
        host.hidden = !server;
        if (server) paint();
      },
    };
  }
  window.StageDials = { ...api, mount };
})();

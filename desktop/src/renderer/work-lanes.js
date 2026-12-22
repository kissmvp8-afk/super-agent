// 动工这一折上的工位条（2026-12-22 折页）：一个模块一行，从「写」经「查」到「好」，干活的 AI 就站在这个模块走到的地方。
// place() is pure (test/fold-book.test.js); the rows are kept by module and updated in place, so the figure walks on instead of jumping.
(() => {
  // how far a module is along its lane, 0–100, and which AI stands there
  function place(m, run) {
    const last = (m.steps || []).filter(s => s.outcome).slice(-1)[0];
    const writer = (m.rescuer || m.dispatch?.write)?.provider || null, reviewer = (m.rescue_reviewer || m.dispatch?.review)?.provider || null;
    if (m.done) return { at: 100, kind: 'done', who: writer };
    if (m.state === 'accepting') return { at: 80, kind: 'accepting', who: reviewer };
    if (m.state === 'failed') return { at: last?.kind === 'review' ? 62 : 26, kind: 'failed', who: last?.provider || writer };
    if (m.working || run) return (run ? run.kind === 'review' : /检查|查/.test(m.stage || '')) ? { at: 64, kind: 'working', who: run?.provider || reviewer } : { at: 26, kind: 'working', who: run?.provider || writer };
    if (last) return { at: last.kind === 'write' && last.outcome === 'ok' ? 50 : 0, kind: 'todo', who: writer };
    return { at: 0, kind: 'todo', who: null };
  }
  function words(m, elapsed) {
    if (m.done) return '好了';
    if (m.state === 'accepting') return '等你验收';
    if (m.state === 'failed') return '要你看一下';
    if (m.working) return elapsed || '正在做';
    if (m.waiting_for && m.waiting_for.length) return '等「' + m.waiting_for[0] + '」' + (m.waiting_for.length > 1 ? '等 ' + m.waiting_for.length + ' 块' : '');
    return '排队';
  }
  // one line under the name: what came out of the last step, never a repeat of the words on the right
  function note(m) {
    const last = (m.steps || []).filter(s => s.outcome).slice(-1)[0];
    if (m.tweak) return '「' + m.tweak + '」';
    if (last?.summary) return last.summary;
    return m.what || '';
  }
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  function mount(host, { face, onPick }) {
    const rows = new Map();
    let book = null;
    return {
      row: index => rows.get(index)?.row || null,
      update(request, w, { selected = null, elapsed = () => '' } = {}) {
        if (book !== request) { book = request; rows.clear(); host.replaceChildren(); }
        const runs = w.runs || (w.running ? [w.running] : []);
        for (const m of w.modules) {
          const run = runs.find(r => r.module === m.index), p = place(m, run);
          let r = rows.get(m.index);
          if (!r) {
            const row = el('button', 'lane');
            row.type = 'button';
            row.dataset.index = String(m.index);
            row.addEventListener('click', () => onPick(m.index));
            const name = el('span', 'lane-name'), track = el('span', 'lane-track'), fill = el('i', 'lane-fill'), who = el('span', 'lane-who'), end = el('span', 'lane-end');
            const b = el('b'), sub = el('small');
            name.append(b, sub);
            track.append(fill);
            for (const [word, at] of [['写', 0], ['查', 50], ['好', 100]]) { const s = el('i', 'lane-stop'); s.style.left = at + '%'; s.append(el('em', null, word)); track.append(s); }
            track.append(who);
            row.append(name, track, end);
            rows.set(m.index, r = { row, b, sub, who, end, face: null });
            host.append(row);
          }
          r.row.dataset.state = p.kind;
          r.row.style.setProperty('--at', p.at + '%');
          r.b.textContent = m.name;
          r.sub.textContent = note(m);
          r.end.textContent = words(m, elapsed(run));
          r.row.setAttribute('aria-expanded', String(selected === m.index));
          r.row.classList.toggle('again', (m.round || 1) > 1 && !m.done);
          if (r.face !== p.who) { r.face = p.who; r.who.replaceChildren(...(p.who ? [face(p.who)] : [])); }
        }
      },
    };
  }
  const api = { place, words, note, mount };
  if (typeof window !== 'undefined') window.WorkLanes = api;
  if (typeof module !== 'undefined') module.exports = api;
})();

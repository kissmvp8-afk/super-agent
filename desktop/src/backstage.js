'use strict';
// 幕后（2026-12-12 用户问「聊天室里能否看到各个层与专家的对话」，答「做进去」）：各层内部、AI 和 AI、专家和专家之间的来往，
// 在项目聊天室里各占一行淡色的线，点开才看全文。这里只把已经存着的记录整理成一段段「来往」，不调用 AI、不改任何状态：
//   · 研究层几条实验线之间互相发的信（floors 的 f.talk，按轮次分段）；
//   · 研究层每一轮里另一家 AI 审改动、挑毛病提的意见（research 状态里 rounds[].review / critique）；
//   · 写作层论文的审稿专家团：各个席位的意见和责任编辑的汇总（documents 的 paper.mockReview）；
//   · 层与层之间互问的一句（floor-ask.js 的 project.asks），一问一答带原句，记在提问的那一层；
//   · 开发层模块和模块之间的留言（work.state 的 messages，不含你自己发的）。
// 每段：{ id, floor, kind, at, title, lines: [{ who, to, text, at, tone }] }，按时间排，最多留最近的 MAX 段。
const MAX = 40;
const cut = (t, n) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };
const KIND_WORDS = { 'heads-up': '提醒', question: '问', answer: '答', joint: '提议一起训练' };

// names: request id → a short name of that line / request
function researchTalk(floor, names) {
  const groups = new Map();
  for (const m of floor.talk || []) {
    if (!m || !m.text) continue;
    const key = String(m.round ?? '') || 'r';
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(m);
  }
  const out = [];
  for (const [round, list] of groups) {
    const who = [...new Set(list.flatMap(m => [m.from, m.to]).filter(x => x && x !== 'all'))].map(r => names[r] || '一条实验线');
    out.push({
      id: 'talk:' + floor.id + ':' + round, floor: floor.id, kind: 'lines', at: Math.max(...list.map(m => m.at || 0)),
      title: (who.length > 1 ? who.slice(0, 3).join(' ↔ ') : (who[0] || '几条实验线')) + (round !== 'r' ? ' · 第 ' + round + ' 轮' : ''),
      lines: list.slice(-12).map(m => ({ who: names[m.from] || '一条实验线', to: m.to === 'all' ? '大家' : names[m.to] || '', text: cut(m.text, 400),
        at: m.at || 0, tone: KIND_WORDS[m.kind] || '' })),
    });
  }
  return out;
}

// another AI checking a round's change (审改动) and picking holes in its conclusion (挑毛病)
function researchChecks(floor, request, state, names) {
  const out = [];
  for (const r of (state && state.rounds || []).slice(-6)) {
    const lines = [];
    for (const [key, word] of [['review', '审改动'], ['critique', '挑毛病']]) {
      const v = r[key];
      if (!v || !Array.isArray(v.problems)) continue;
      const problems = v.problems.map(p => typeof p === 'string' ? p : p && (p.text || p.problem)).filter(Boolean);
      lines.push({ who: (v.by || '另一家 AI') + ' · ' + word, to: '', at: r.startedAt || 0, tone: v.verdict === 'ok' ? '通过' : '要改',
        text: problems.length ? problems.slice(0, 4).map(p => cut(p, 200)).join('；') : '没发现问题。' });
    }
    if (r.conclusion && r.conclusion.text && lines.length) lines.push({ who: r.conclusion.by || '研究层', to: '', at: r.startedAt || 0, tone: '结论', text: cut(r.conclusion.text, 300) });
    if (!lines.length) continue;
    out.push({ id: 'check:' + request + ':' + r.n, floor: floor.id, kind: 'checks', at: r.startedAt || 0,
      title: (names[request] || '实验线') + ' · 第 ' + r.n + ' 轮的复核', lines });
  }
  return out;
}

// the paper's review panel: each seat's view, then the handling editor
function reviewPanel(floor, request, doc) {
  const m = doc && doc.paper && doc.paper.mockReview;
  if (!m || m.status !== 'completed' || !Array.isArray(m.panel) || !m.panel.length) return [];
  const words = { accept: '建议接收', minor: '小修', major: '大修', reject: '拒稿' };
  const lines = m.panel.map(p => ({ who: p.name || p.seat || '审稿人', to: '', at: m.at || 0, tone: words[p.recommendation] || p.recommendation || '',
    text: cut(p.summary || (p.comments ? p.comments + ' 条意见' : ''), 400) }));
  if (m.summary) lines.push({ who: '责任编辑', to: '', at: m.at || 0, tone: words[m.decision] || m.decision || '汇总', text: cut(m.summary, 500) });
  return [{ id: 'panel:' + request + ':' + (m.at || 0), floor: floor.id, kind: 'panel', at: m.at || 0, title: '审稿专家团 · ' + m.panel.length + ' 位', lines }];
}

// modules leaving each other notes while they are written; your own notes are already in the chat
function moduleNotes(floor, request, messages) {
  const list = (messages || []).filter(m => m && m.role !== 'user' && m.from_name !== '你' && m.text);
  const out = [];
  let cur = null;
  for (const m of list) {
    const at = (m.sent_at || 0) * (m.sent_at < 1e12 ? 1000 : 1);
    const pair = [m.from_name, m.to_name].sort().join('|');
    if (!cur || cur.pair !== pair || at - cur.at > 30 * 60e3) {
      cur = { pair, at, thread: { id: 'mod:' + request + ':' + m.number, floor: floor.id, kind: 'modules', at, title: m.from_name + ' ↔ ' + m.to_name, lines: [] } };
      out.push(cur.thread);
    }
    cur.at = at;
    cur.thread.at = at;
    cur.thread.lines.push({ who: m.from_name, to: m.to_name, text: cut(m.text, 300), at, tone: m.effect === 'reopened' ? '退回重做' : '' });
  }
  return out;
}

// one floor asked another something it had on record: the question, the answer, and the words it rests on
function floorQuestions(asks, floors, aiName) {
  const name = id => floors.find(f => f.id === id)?.name || '另一层';
  return (asks || []).filter(a => a && a.text).slice(-20).map(a => {
    const from = name(a.from), to = name(a.to), at = a.doneAt || a.at || 0, over = a.status !== 'asking';
    return { id: 'ask:' + a.id, floor: a.from, kind: 'ask', at: a.at || 0, title: '问' + to + '：' + cut(a.text, 60),
      state: { done: '答了', none: '记录里没有', failed: '没答上' }[a.status] || '在翻记录',
      lines: [{ who: from, to, text: cut(a.text, 600), at: a.at || 0, tone: '问' },
        ...(over ? [{ who: to + (a.by ? ' · ' + aiName(a.by) : ''), to: from, text: cut(a.answer, 1200), at, tone: { done: '答', none: '记录里没有' }[a.status] || '没答上' }] : []),
        ...(a.quotes || []).slice(0, 4).map(q => ({ who: cut(q.label, 60), to: '', text: '「' + cut(q.quote, 300) + '」', at, tone: '原句' }))] };
  });
}

// floors: the project's floors (store objects); names: request → short name; research/docs/work: request → its state
function collect({ floors = [], names = {}, research = {}, docs = {}, work = {}, asks = [], aiName = id => id }) {
  const out = floorQuestions(asks, floors, aiName);
  for (const f of floors) {
    if (!f || !f.id) continue;
    if (f.template === 'research') {
      out.push(...researchTalk(f, names));
      for (const r of f.requests || []) out.push(...researchChecks(f, r, research[r], names));
    }
    if (f.template === 'writing') for (const r of f.requests || []) out.push(...reviewPanel(f, r, docs[r]));
    if (f.template === 'build') for (const r of f.requests || []) out.push(...moduleNotes(f, r, work[r]));
  }
  return out.filter(t => t.lines.length).sort((a, b) => a.at - b.at).slice(-MAX);
}

module.exports = { collect, researchTalk, researchChecks, reviewPanel, moduleNotes, floorQuestions, MAX };

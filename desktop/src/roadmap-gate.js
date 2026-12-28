'use strict';
// 路线图在等用户时，用户在对话里说的话直接办（2026-12-27 用户：「收到命令却不执行」，选「替你答好，最后点一下开跑」）。
// 以前「不用管伦理批件了，直接开始吧，就用公开数据集」最多被记成一条备注，研究层照样停着。现在总管或这一层的 AI 读懂后在动作里写 gate，
// 这里照它替用户答数据来源、走完伦理判断，或者重拟路线图，再把真实结果接在 AI 的话后面。
//   · 话的意思只由 AI 判断，这里不认关键词。
//   · AI 判断不用批件、用户也说了要开始，才替用户定下来；必须有批件或拿不准，照旧问用户。批件号只能由用户填。
//   · 开跑永远是用户点卡片，这里没有这个动作。
const WAIT_MS = 90 * 1000;   // 等伦理判断多久才先回话；没等到的，判断完照样接着办
const words = (v, n) => { const s = Array.from(typeof v === 'string' ? v.replace(/\s+/g, ' ').trim() : ''); return s.length > n ? s.slice(0, n - 1).join('') + '…' : s.join(''); };

// AI 写的 gate；没写或都是空的返回 null
function clean(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const gate = { data: words(raw.data, 300) || null, go: raw.go === true, redraw: words(raw.redraw, 500) || null };
  return gate.data || gate.go || gate.redraw ? gate : null;
}

// research(): research.js 的那一个；goAhead(request): 用户让它接着做
function make({ research, goAhead = () => {}, wait = WAIT_MS }) {
  function waiting(request) {
    const s = research()?.get?.(request);
    return s?.roadmap && !s.confirmed && s.ask?.kind === 'roadmap' && !s.evidenceReview && !(s.early && !s.early.readyToConfirm)
      && !research().running(request) ? s : null;
  }
  const open = requests => requests.filter(r => waiting(r.id));

  // 写进提示词的一段：在等什么、gate 怎么写
  function note(requests) {
    const list = open(requests);
    if (!list.length) return '';
    return '【路线图在等用户】下面的研究写好了路线图，正停着等用户：\n' + list.map(r => {
      const s = waiting(r.id), rm = s.roadmap, v = research().ethicsView(s), said = rm.ethicsAsk?.answer?.text;
      return '[' + r.id + '] ' + words(rm.goal || r.text, 160)
        + (rm.datasets ? '\n- 路线图里的数据：' + words(JSON.stringify(rm.datasets), 400) : '') + (rm.collection === 'manual' ? '\n- 现在的路线是自己采集数据' : '')
        + (said ? '\n- 用户答过数据从哪来：' + words(said, 200) : '')
        + '\n- ' + (v ? '现在问用户：' + words(v.question, 240) + (v.options.length ? ' 选项：' + v.options.map(o => o.label).join('、') : '') : '数据和伦理都定了，只等用户点卡片开跑');
    }).join('\n')
      + '\n用户这句话（连同前面说过、还没办成的）如果是在答这一步、让你开始，或者要改这份路线图，就用 "route_existing" 带上它的 id，并在 JSON 里多写一项 "gate": {"data": 用户说的数据从哪来，照他的意思写一句；没说过就写 null，别替他编；已经定了又没改主意也写 null, '
      + '"go": 他要开始、或者不想为批件停着就写 true, "redraw": 要换数据来源以外的目标或做法，或者现在的路线是自己采数据而他要公开数据，写清怎么改，否则 null}。'
      + '软件会照着办：替他答好，请 AI 判断要不要伦理批件，不用的就记下来，必须有的再问他；最后开跑由他点一张卡片。办成了什么，软件会接在你的话后面，所以你只说去办，别说已经开跑。只是想知道情况的，照常 "answer"。';
  }

  // 判断回来以后：不用批件、用户又说了要开始的，替他定
  function settle(request, at, go) {
    const s = waiting(request), e = s?.roadmap.ethicsAsk;
    if (!e || e.answer?.at !== at) return '路线图刚更新过，看一下新的卡片。';
    const v = e.verdict, step = research().ethicsView(s)?.step;
    if (step === 'confirm' && go && v?.needs === 'no') {
      research().answerEthics(request, { how: 'none' });
      return 'AI 判断不用伦理批件（' + v.why.replace(/[。；;\s]+$/, '') + '），理由已经写进路线图。' + last(request);
    }
    if (!step) return last(request);
    return (v?.needs === 'yes' ? 'AI 判断要先有伦理批件（' + v.why.replace(/[。；;\s]+$/, '') + '），这一步我不能替你定' : '要不要伦理批件' + (v?.needs === 'no' ? '，AI 说不用，等你确认' : '还说不准，要你定')) + '，在卡片上选一个。';
  }
  const last = request => research().startLacks(request) || '最后一步留给你：在卡片上点「按这份路线开始」，就开跑。';

  // → { text: 真的办成了什么（接在 AI 的话后面）, same: 还停在原来那一步，要把卡片再挂出来 }；request 不在等就返回 null
  async function take(request, raw, { instruction = '' } = {}) {
    let s = waiting(request);
    if (!s) return null;
    const gate = clean(raw) || { data: null, go: false, redraw: null }, r = research(), before = r.ethicsView(s)?.step || null;
    try {
      if (gate.redraw) {
        await r.retry(request, { note: [gate.data && '数据来源：' + gate.data, gate.redraw].filter(Boolean).join('；'), regenRoadmap: true });
        goAhead(request); r.resume(request);
        return { text: '路线图正在按你的话重拟，拟好会再请你看一眼。', same: false };
      }
      if (instruction) r.supply(request, { note: instruction });
      if (before === 'judging') return { text: 'AI 正在看要不要伦理批件，看完会出卡片。', same: false };
      if (gate.data) {
        s = waiting(request);
        if (before !== 'source') r.answerEthics(request, { how: 'reopen' });   // 换了说法，重新判断
        if (r.ethicsView(waiting(request))?.step === 'source') {
          const { judged } = r.answerEthics(request, { text: gate.data });
          const at = r.get(request).roadmap.ethicsAsk.answer.at, head = '数据来源记成「' + gate.data.replace(/[。；;\s]+$/, '') + '」。';
          const done = judged.then(() => settle(request, at, gate.go));
          done.catch(() => {});
          let timer;
          const late = new Promise(resolve => { timer = setTimeout(resolve, wait, null); });
          const end = await Promise.race([done, late]).finally(() => clearTimeout(timer));
          return { text: head + (end || 'AI 还在看要不要伦理批件，看完会出卡片。'), same: false };
        }
      }
      s = waiting(request);
      const at = s.roadmap.ethicsAsk?.answer?.at, now = r.ethicsView(s);
      if (!now) return { text: last(request), same: before === null };
      if (now.step === 'source') return { text: '还差一句才能往下走：' + now.question, same: true };
      const text = settle(request, at, gate.go);
      return { text, same: (r.ethicsView(waiting(request))?.step || null) === before };
    } catch (error) {
      return { text: '没办成：' + error.message + '。研究层还停在原来的地方。', same: true };
    }
  }
  return { open, note, take, waiting: request => Boolean(waiting(request)) };
}

module.exports = { make, clean };

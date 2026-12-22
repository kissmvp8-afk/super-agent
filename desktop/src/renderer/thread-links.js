'use strict';
// 新开的需求挂在总管那句话下面（2026-12-03，用户喜欢的样式）：总管说「好，各开一条」之后，下面一列弯折的细线，每条挂一个
// 需求标题，正在做的后面有三个跳动的小点；正文里用「」提到的需求变成带小图标的蓝色胶囊，点开就是那条需求。
// 电脑（项目总管对话）和手机（项目对话）共用这一份（手机经 phone.js 同一文件）。只管怎么画，哪条需求是什么状态由调用方给。
(function () {
  // what a row shows at its end: live 三个跳动的点；ask 等你处理的小圆点；done 一个勾；其余什么都不放
  const STATES = new Set(['live', 'ask', 'done', 'idle']);
  const stateOf = s => (STATES.has(s) ? s : 'idle');
  const WORDS = { live: '正在做', ask: '等你处理', done: '已完成', idle: '还没开始' };

  // the first line of a request, short enough for one row
  function titleOf(text, max = 28) {
    const line = Array.from(String(text || '').trim().split(/\r?\n/)[0]);
    if (!line.length) return '这条需求';
    return line.length > max ? line.slice(0, max - 1).join('') + '…' : line.join('');
  }

  // Splits what the coordinator said into plain text and 「…」 that name a known request (whole text or its start, as the
  // coordinator quotes them cut short). requests: [{ id, text }]. Only a quote that names exactly one request becomes a link.
  function segments(text, requests) {
    const src = String(text || '');
    const known = (requests || []).filter(r => r && r.id != null && r.text);
    const out = [];
    let last = 0;
    const re = /「([^「」\n]{2,80})」/g;
    let m;
    while ((m = re.exec(src))) {
      const inner = m[1].trim().replace(/(…|\.\.\.)$/, '').trim();
      if (Array.from(inner).length < 2) continue;
      const hits = known.filter(r => { const t = String(r.text).trim(); return t === inner || t.startsWith(inner); });
      const ids = new Set(hits.map(r => String(r.id)));
      if (ids.size !== 1) continue;
      if (m.index > last) out.push({ text: src.slice(last, m.index) });
      out.push({ id: String(hits[0].id), title: m[1] });
      last = m.index + m[0].length;
    }
    if (last < src.length) out.push({ text: src.slice(last) });
    return out;
  }

  // a small original glyph: a line that branches off to the right (a thread taken off the conversation)
  const GLYPH = '<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4 2.5v5.2a3 3 0 0 0 3 3h5.5"/><path d="M10 8.2l2.6 2.5L10 13.2"/></svg>';
  const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const markHtml = state => {
    const s = stateOf(state);
    if (s === 'live') return '<span class="thread-state live" title="正在做"><i></i><i></i><i></i></span>';
    if (s === 'idle') return '';
    return '<span class="thread-state ' + s + '" title="' + WORDS[s] + '"></span>';
  };

  // rows: [{ id, title, state }] → one list; each row is a button with data-open = the request's id
  function listHtml(rows) {
    if (!rows || !rows.length) return '';
    return '<div class="thread-list" role="list">' + rows.map(r => '<button type="button" class="thread-row is-' + stateOf(r.state) + '" role="listitem" data-open="'
      + esc(r.id) + '" aria-label="' + esc(titleOf(r.title, 80) + '，' + WORDS[stateOf(r.state)]) + '"><span class="thread-hook" aria-hidden="true"></span>'
      + '<span class="thread-title">' + esc(titleOf(r.title)) + '</span>' + markHtml(r.state) + '</button>').join('') + '</div>';
  }

  function pillHtml(id, title) {
    return '<button type="button" class="thread-pill" data-open="' + esc(id) + '" title="打开这条需求">' + GLYPH
      + '<span>' + esc(title) + '</span></button>';
  }
  // the coordinator's words with the requests it names as pills (escaped; newlines kept by the caller's white-space)
  const textHtml = (text, requests) => segments(text, requests).map(s => (s.id ? pillHtml(s.id, s.title) : esc(s.text))).join('');

  // DOM versions for the computer: onOpen(id) runs on a click
  function fromHtml(html) { const t = document.createElement('template'); t.innerHTML = html; return t.content; }
  function wire(root, onOpen) {
    for (const b of root.querySelectorAll('[data-open]')) b.addEventListener('click', e => { e.stopPropagation(); onOpen(b.dataset.open); });
    return root;
  }
  function listNode(rows, onOpen) {
    const frag = fromHtml(listHtml(rows));
    const node = frag.firstElementChild;
    return node ? wire(node, onOpen) : null;
  }
  function textNode(text, requests, onOpen, cls = 'hub-msg-text') {
    const n = document.createElement('div');
    n.className = cls;
    n.append(wire(fromHtml(textHtml(text, requests)), onOpen));
    return n;
  }

  // the same pills inside words already on the page (answer-view.js): only the plain runs, the bold ones stay as they are
  function pillsIn(node, requests, onOpen) {
    for (const run of node.querySelectorAll(':scope > span')) {
      if (!run.textContent.includes('「') || !segments(run.textContent, requests).some(s => s.id)) continue;
      run.replaceChildren(wire(fromHtml(textHtml(run.textContent, requests)), onOpen));
    }
  }

  const api = { pillsIn, titleOf, segments, listHtml, pillHtml, textHtml, listNode, textNode, WORDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.ThreadLinks = api;
})();

'use strict';
// 边写边长的回答（2026-12-22 用户：「我想要的是GPT在聊天中的那种流式输出和intelligence UI」）。AI 的回答是文字里夹着图块：
//
//   前馈那条**最接近目标**：
//   :::curve 刹车距离 unit=米 goal=0.5        图块名、标题、参数写在一行
//   速度前馈 | 0.82 0.61 0.54                 一行一项，写完一项长出一项
//   :::
//
// 这个文件只管读：read() 把写到一半的回答读成「文字段 + 图块」，没写完的结尾自动补上；words() 是同一段话的纯文字（手机、通知、
// 以后的提示词用它）；choice() 把岔路图块变成一道选择题（coordinator-choice.js）；guessed() 找出数字在记录里没有出处的图块。
// 主进程和页面共用。画在 answer-blocks.js，边写边放在 answer-view.js。
(function () {
  const BLOCKS = ['curve', 'bars', 'fork', 'lanes', 'mix', 'steps', 'compare', 'pick', 'sketch'];
  const MAX = 12000;
  const cells = line => line.split('|').map(s => s.trim());

  // "刹车距离 unit=米 goal=0.5" / "调研进度 @f1" → { title, attrs }
  function head(rest) {
    const title = [], attrs = {};
    for (const word of rest.trim().split(/\s+/)) {
      const m = /^([a-z]+)=(.*)$/.exec(word);
      if (m) { attrs[m[1]] = m[2]; continue; }
      const at = /^@\[?([^\s\]]+)\]?$/.exec(word);
      if (at) { if (!attrs.floor) attrs.floor = at[1]; continue; }
      if (word) title.push(word);
    }
    return { title: title.join(' '), attrs };
  }

  // end: the AI has finished, so the last line is whole too.
  function read(source, end = false) {
    const out = [], lines = String(source || '').replace(/\r/g, '').split('\n');
    let block = null, code = null;
    lines.forEach((line, i) => {
      const whole = end || i < lines.length - 1;
      if (block) {
        if (/^\s*:{1,3}\s*$/.test(line)) { if (line.trim() === ':::') { block.closed = true; block = null; } }
        else if (block.type === 'sketch') block.items.push({ text: line, whole });
        else if (line.trim()) block.items.push({ text: line.trim().replace(/^[-•]\s+/, ''), whole });
        return;
      }
      if (/^\s*```/.test(line)) { if (code) code = null; else if (whole) out.push(code = { type: 'code', text: '' }); return; }
      if (code) { code.text += (code.text ? '\n' : '') + line; return; }
      const text = line.trim(), last = out[out.length - 1];
      if (!text) { if (last?.type === 'table') last.closed = true; return; }
      if (text.startsWith(':::') || (!whole && /^:{1,2}$/.test(text))) {
        if (!whole || text === ':::') return;       // what to draw is known once its first line is
        const m = /^:::\s*([a-z]+)\s*(.*)$/.exec(text);
        if (!m) return;
        block = { type: BLOCKS.includes(m[1]) ? m[1] : 'list', ...head(m[2]), items: [], closed: false };
        out.push(block);
        return;
      }
      if (text.startsWith('|')) {                    // a Markdown table is the compare block written the usual way
        if (/^\|[\s:|-]*$/.test(text)) return;
        const row = { text: text.replace(/^\|/, '').replace(/\|$/, ''), whole };
        if (last?.type === 'table' && !last.closed) last.items.push(row);
        else out.push({ type: 'table', title: '', attrs: {}, items: [row], closed: false });
        return;
      }
      const li = /^(?:[-*•]|(\d+)[.、)])\s+(.*)$/.exec(text), h = /^#{1,6}\s+(.*)$/.exec(text);
      if (li) out.push({ type: 'li', mark: li[1] ? li[1] + '.' : '', text: li[2] });
      else if (!whole && /^(?:[-*•#]+|\d+[.、)]?)$/.test(text)) return;
      else out.push({ type: 'p', text: h ? '**' + h[1] + '**' : text });
    });
    for (const b of out) if (b.type === 'table') { b.type = 'compare'; b.closed = true; }
    if (end) for (const b of out) if (b.items) b.closed = true;
    return out;
  }

  // **重点** and `代码` as [char, 'b' | 'c' | ''], markers never shown, an unfinished one already in effect.
  function letters(text) {
    const out = [];
    let bold = false, code = false;
    const chars = Array.from(text);
    for (let i = 0; i < chars.length; i++) {
      if (chars[i] === '`') { code = !code; continue; }
      if (!code && chars[i] === '*' && chars[i + 1] === '*') { bold = !bold; i++; continue; }
      if (!code && chars[i] === '*' && i === chars.length - 1) continue;
      out.push([chars[i], code ? 'c' : bold ? 'b' : '']);
    }
    return out;
  }
  const bare = text => letters(text).map(x => x[0]).join('');

  // Anything here a plain line of text would not show?
  const rich = source => read(source, true).some(b => b.type !== 'p' || /\*\*|`/.test(b.text));

  function words(source) {
    return read(source, true).map(b => {
      if (b.type === 'p') return bare(b.text);
      if (b.type === 'li') return (b.mark || '·') + ' ' + bare(b.text);
      if (b.type === 'code') return b.text;
      const title = b.title || '';
      if (b.type === 'sketch') return '（画了一张图' + (title ? '：' + title : '') + '）';
      const items = b.items.map(i => cells(i.text).filter(Boolean).join(' ')).join('；');
      return (title ? title + '：' : '') + (items.length > 400 ? items.slice(0, 399) + '…' : items);
    }).filter(Boolean).join('\n').trim();
  }

  // 名字 | 代价 | 选了会怎样 | 推荐 | /命令
  function way(text) {
    const [name = '', cost = '', then = '', ...rest] = cells(text);
    const say = rest.find(x => /^[/／]/.test(x)) || '';
    const rec = rest.find(x => /^推荐/.test(x));
    return { name, cost, then, say, recommended: rec !== undefined, why: rec ? rec.replace(/^推荐[：:，,\s]*/, '') : '' };
  }
  function choice(source) {
    const list = read(source, true), at = list.findIndex(b => b.type === 'fork');
    if (at < 0) return null;
    const ways = list[at].items.map(i => way(i.text)).filter(w => w.name);
    const best = ways.findIndex(w => w.recommended);
    const before = list.slice(0, at).filter(b => b.type === 'p').pop();
    return { question: list[at].title || (before && bare(before.text)) || '接下来怎么走？',
      options: ways.map(w => ({ label: w.name, consequence: [w.cost, w.then].filter(Boolean).join('。'), say: w.say })),
      recommended: best < 0 ? null : best, why: best < 0 ? '' : ways[best].why };
  }

  // Numbers drawn as results that the AI was never given: their blocks (by position) are marked as an estimate.
  function guessed(source, known) {
    const has = new Set((String(known || '').match(/\d+(?:\.\d+)?/g) || []).map(Number));
    const out = [];
    read(source, true).forEach((b, i) => {
      if (!['curve', 'bars'].includes(b.type)) return;
      const nums = b.items.flatMap(x => (cells(x.text)[1] || '').startsWith('@') ? [] : (cells(x.text)[1] || '').match(/\d+(?:\.\d+)?/g) || []);
      if (nums.some(n => !has.has(Number(n)))) out.push(i);
    });
    return out;
  }

  // The same answer away from its project (the first page, the phone): each `名字 | @需求编号` becomes the rounds on record now.
  // seriesOf(id) → research-report.js mainSeries, or null.
  function pinned(source, seriesOf) {
    let head = -1;
    const out = String(source || '').split('\n');
    out.forEach((line, i) => {
      if (/^\s*:::\s*curve\b/.test(line)) { head = i; return; }
      const m = head >= 0 && /^([^|]+)\|\s*@\[?([\w-]+)\]?\s*$/.exec(line);
      if (!m) return;
      const s = seriesOf(m[2]);
      if (!s?.points?.length) { out[i] = null; return; }
      out[i] = m[1] + '| ' + s.points.map(p => p.v).join(' ');
      for (const [k, v] of [['goal', s.goal], ['unit', s.unit]]) if (v !== undefined && v !== null && v !== '' && !out[head].includes(k + '=')) out[head] += ' ' + k + '=' + v;
    });
    return out.filter(l => l !== null).join('\n');
  }

  // What a message keeps next to its words: { body, guessed } — nothing when the words say it all.
  function keep(source, known = null) {
    const body = String(source || '').trim().slice(0, MAX);
    if (!body || !rich(body)) return null;
    const g = known === null ? [] : guessed(body, known);
    return { body, ...(g.length ? { guessed: g } : {}) };
  }

  // Once the project is built, a sentence that still asks for the card to be confirmed is taken out of the answer above it.
  const ASKS = /[^。！？!?\n]*(?:确认卡|点[^。！？!?\n]{0,14}(?:确认|按钮|建成项目|建项目))[^。！？!?\n]*[。！？!?]?/g;
  const settled = source => String(source || '').replace(ASKS, '').replace(/\n{3,}/g, '\n\n').trim() || '好，这个想法已经建成项目了。';

  const api = { BLOCKS, MAX, read, letters, bare, cells, rich, words, way, choice, guessed, pinned, keep, settled };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.AnswerParts = api;
})();

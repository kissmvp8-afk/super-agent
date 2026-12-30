'use strict';
// 一段回答在页面上的样子（answer-parts.js 的格式）：边收边放，字一个个淡进来，图块写到哪长到哪。
//
//   const v = AnswerView.open(key, ctx);     同一个 key 从开始写到以后每次重画都是同一个元素，拖过的滑块、在跑的小动画都还在
//   v.write(source, done)                    到目前为止写出来的全部内容；done 表示写完了
//   AnswerView.show(key, source, ctx)        已经说完的旧话：一次画好，不放动画
//   AnswerView.rename(from, to)              正在写的气泡变成正式的那条消息
//   AnswerView.slot(key)                     重画聊天室时占个位置；AnswerView.swap(host, nodes) 换上新节点，把各段回答原样挪过去
//
// ctx（由 app.js 给）：series(id) 读一条需求的真实实验记录；say(text) 替你说一句；draft(text) 放进输入框；chosen() 这道选择题选了哪项；
// choose(i) 选；own() 都没选、自己说了哪句；reply(text) 不选、用自己的话回答这道题（没有就用 say）；picked() 多选题已经交了什么；pills(node, text) 把「」里的需求名变成胶囊；grew() 内容变高了。
(function () {
  const { read, letters } = window.AnswerParts;
  const live = new Map();   // key -> view
  const make = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };
  const RATE = [55, 420];   // letters a second: never slower than this, never faster than that
  const BEHIND = 1.1;       // seconds: how far the page may run behind the AI

  class View {
    constructor(key, ctx) {
      this.key = key; this.ctx = ctx || {};
      this.el = make('div', 'answer');
      this.source = ''; this.shown = 0; this.done = false; this.nodes = []; this.frame = null; this.last = 0; this.quiet = false;
    }
    write(source, done = false) {
      source = String(source || '');
      if (!source.startsWith(this.source.slice(0, this.shown))) { this.shown = 0; this.nodes = []; this.el.replaceChildren(); }   // a second try, from the start
      this.source = source; this.done = done;
      if (window.Motion?.calm() || document.hidden) return this.finish();
      if (!this.sizes) { this.sizes = new ResizeObserver(() => this.ctx.grew?.(this.el)); this.sizes.observe(this.el); }
      if (!this.frame) { this.last = performance.now(); this.frame = requestAnimationFrame(t => this.step(t)); }
    }
    step(now) {
      this.frame = null;
      const left = this.source.length - this.shown, dt = Math.min(.1, (now - this.last) / 1000);
      this.last = now;
      if (left > 0) {
        const n = this.nodes.at(-1), drawing = n?.type === 'sketch' && !n.b.closed;   // its source is not read letter by letter
        const rate = drawing ? 6000 : Math.min(RATE[1], Math.max(RATE[0], left / BEHIND));
        this.shown = Math.min(this.source.length, this.shown + Math.max(1, Math.round(dt * rate)));
        this.paint();
      }
      if (this.shown < this.source.length) this.frame = requestAnimationFrame(t => this.step(t));
      else if (this.done && !this.ended) {
        this.ended = true; this.paint(); this.sync();
        setTimeout(() => { this.settle(); this.sizes?.disconnect(); this.sizes = null; }, window.Motion?.ms('float') ?? 560);   // once the last letters are in
      }
    }
    finish() {                     // everything at once
      cancelAnimationFrame(this.frame); this.frame = null;
      this.quiet = true; this.shown = this.source.length;
      if (this.done) this.ended = true;
      this.paint();
      if (this.done) this.settle();
      this.quiet = false;
    }
    paint() {
      const end = this.done && this.shown >= this.source.length;
      read(this.source.slice(0, this.shown), end).forEach((b, i) => {
        let n = this.nodes[i];
        if (n && n.type !== b.type) { for (const x of this.nodes.splice(i)) x.el.remove(); n = null; }
        if (!n) {
          n = this.nodes[i] = { type: b.type, el: null, n: 0, at: i };
          if (b.items) {
            n.el = make('div', 'an-part an-b-' + b.type);
            const inner = make('div', 'an-in');
            n.el.append(inner);
            this.el.append(n.el);
            const card = window.AnswerBlocks;
            n.block = (card.draw[b.type] || card.draw.list)(inner, b, { view: this, at: i, enter: (el, frames, o) => (this.quiet ? null : card.enter(el, frames, o)) });
            if (!this.quiet) card.unfold(n.el);
          } else {
            n.el = make(b.type === 'code' ? 'pre' : 'p', b.type === 'li' ? 'an-li' : '');
            if (b.type === 'li') n.el.append(make('i', '', b.mark || ''));
            this.el.append(n.el);
          }
        }
        n.b = b;
        if (b.items) n.block.update(b.items, b.closed);
        else if (b.type === 'code') n.el.textContent = b.text;
        else this.type(n, b.text);
      });
    }
    type(n, text) {
      const all = letters(text);
      while (n.n < all.length) {
        const kind = all[n.n][1];
        let s = '';
        while (n.n < all.length && all[n.n][1] === kind) s += all[n.n++][0];
        const e = make(kind === 'b' ? 'strong' : kind === 'c' ? 'code' : 'span', '', s);
        n.el.append(e);
        if (!this.quiet) window.Motion?.animate(e, [{ opacity: 0, filter: 'blur(3px)' }, { opacity: 1, filter: 'none' }], { duration: 'slow', easing: 'out' });
      }
    }
    settle() {                     // written: requests named in 「」 become pills, guessed numbers say so
      for (const n of this.nodes) {
        if (!n.b.items && n.b.type !== 'code' && !n.el.querySelector('button')) {
          let last = null;              // the runs the letters came in, joined again
          for (const e of [...n.el.children]) {
            if (last && last.tagName === e.tagName && e.tagName !== 'I') { last.textContent += e.textContent; e.remove(); } else last = e;
          }
          this.ctx.pills?.(n.el);
        }
        if (this.ctx.guessed?.includes(n.at) && !n.el.querySelector('.an-guess')) n.el.append(make('small', 'an-guess', 'AI 自己写的数，记录里没有'));
      }
      this.sync();
    }
    sync() { for (const n of this.nodes) n.block?.sync?.(); }          // a choice was made, the records moved on
  }

  function open(key, ctx) {
    let v = live.get(key);
    if (!v) live.set(key, v = new View(key, ctx));
    else if (ctx) v.ctx = ctx;
    return v;
  }
  function show(key, source, ctx) {
    const had = live.has(key), v = open(key, ctx);
    if (!had) { v.source = source; v.done = true; v.finish(); }
    else if (!v.done || v.source !== source) v.write(source, true);
    else if (v.ended && !v.sizes) v.settle();
    return v;
  }
  // The context of an answer in the 小区总管's conversation (the first page and the phone): a way picked or a list handed back is said
  // by you, to the one who asked. said(): what you said after this answer; say(text), draft(text), grew(node): the page's own.
  function talk(m, { said, say, draft, grew }) {
    const ways = (window.AnswerParts.choice(m.body || '')?.options || []).map((o, i) => m.ways?.[i] || (m.from && o.say) || '我选「' + o.label + '」');
    let sent = null;
    const chosen = () => { if (sent !== null) return sent; const at = ways.findIndex(w => said().includes(w)); return at < 0 ? null : at; };
    return { guessed: m.guessed || [], grew, draft, say, chosen,
      own: () => m.own || null, reply: text => { if (chosen() !== null || m.own) return; m.own = text; say(text); },   // kept on the message
      choose: i => { if (chosen() !== null || !ways[i]) return; sent = i; say(ways[i]); },
      picked: lead => said().find(t => t.startsWith(lead))?.slice(lead.length) ?? null };
  }
  function rename(from, to) {
    const v = live.get(from);
    if (!v || from === to) return v || null;
    live.delete(from); v.key = to; live.set(to, v);
    return v;
  }
  function slot(key) { const s = make('div', 'answer-slot'); s.dataset.answer = key; return s; }
  // moveBefore keeps a node alive across the move (its animations, its focus, the page inside a sketch's frame); it needs both ends in
  // the document, so the new nodes go in next to the old ones before the old ones leave.
  function put(into, el) {
    if (into.isConnected && el.isConnected && into.moveBefore) { try { into.moveBefore(el, null); return; } catch { /* below */ } }
    into.append(el);
  }
  function swap(host, nodes) {
    const old = [...host.childNodes].filter(n => !nodes.includes(n));
    // Leave a retained first child attached, including focus and an in-flight pointer press.
    host.append(...(nodes[0] === host.firstChild ? nodes.slice(1) : nodes));
    for (const s of host.querySelectorAll('.answer-slot')) {
      if (old.some(o => o.contains(s))) continue;
      const v = live.get(s.dataset.answer);
      if (v && v.el.parentNode !== s) put(s, v.el);
    }
    window.OwnWords?.place(host, old, put);   // 「我自己说」写到一半的那一行也是（own-words.js）
    window.RunCard?.place(host, old, put);   // 并行过程卡也原样挪过去（run-card.js）
    for (const o of old) o.remove();
    if (live.size > 60) for (const [k, v] of live) if (!v.el.isConnected && !v.frame) live.delete(k);
  }

  window.AnswerView = { open, show, talk, rename, slot, swap, get: key => live.get(key) || null, drop: key => { const v = live.get(key); if (v) { cancelAnimationFrame(v.frame); v.el.remove(); live.delete(key); } },
    refresh: () => { for (const v of live.values()) if (v.el.isConnected) v.sync(); } };
})();

'use strict';
// 「AI 在干什么」的圈（2026-12-28 用户发来录屏：「这个圈圈显示AI在干什么的也做进去」）：左栏正在干活的那一行，行尾是正在干活的那家 AI 的头像和一个
// 转着的圈，圈里是它此刻的动作，动作换了图标就地换。还不知道在做什么（在想、刚开始、这家 AI 报不出来）时圈小一号、里面空着，照样转。
//
//   DoingRing.make({ folder, request, state, onWords }) → 一个元素；state 见 STATES，request 给了就只看这一件（没有 AI 在做时不显示）
//   DoingRing.hear({ folder, runs })                    → 主进程报来的此刻（ai-doing.js），画面上的圈就地更新，不重画列表
//   DoingRing.wordsOf(runs)                             → 「Claude 在跑命令，Codex 在看文件」
//
// 转的只有「在做」这一种；等你是行尾的数字，做完是「已交付」，停下、出了问题、自己在重试、在等资料各有自己不动的圈。
(() => {
  // 16×16，一笔描出来，跟着文字颜色走
  const ICON = {
    read: '<path d="M8 4.6C6.7 3.6 5 3.3 2.9 3.4v8.4c2.1-.1 3.8.2 5.1 1.2 1.3-1 3-1.3 5.1-1.2V3.4C11 3.3 9.3 3.6 8 4.6zM8 4.6V13"/>',
    find: '<circle cx="7" cy="7" r="3.7"/><path d="M9.8 9.8 13 13"/>',
    web: '<circle cx="8" cy="8" r="5.1"/><path d="M2.9 8h10.2M8 2.9c3.2 3 3.2 7.2 0 10.2M8 2.9c-3.2 3-3.2 7.2 0 10.2"/>',
    edit: '<path d="M3.3 12.7l.6-2.7 6.7-6.7 2.1 2.1-6.7 6.7zM9.2 4.7l2.1 2.1"/>',
    run: '<path d="M3.6 4.7 7 8l-3.4 3.3M8.4 11.5h4.1"/>',
    python: '<path d="M3.7 11.2V4.4h2.2a2 2 0 0 1 0 4H3.7M8.9 6.7l1.9 4.3M12.8 6.7l-2.6 6.3"/>',
    test: '<path d="M6.3 2.9h3.4M7 2.9v3.7l-3.3 5.2c-.4.8 0 1.5.9 1.5h6.8c.9 0 1.3-.7.9-1.5L9 6.6V2.9M5.3 10h5.4"/>',
    agent: '<circle cx="6" cy="6" r="2"/><path d="M2.6 12.7c.2-2 1.5-3.2 3.4-3.2s3.2 1.2 3.4 3.2"/><path d="M10 4.2a2 2 0 0 1 .3 3.7M11.3 9.9c1.2.4 1.9 1.3 2.1 2.8"/>',
    plan: '<path d="M7.3 4.5h5.5M7.3 8h5.5M7.3 11.5h5.5M3 4.4l.8.8 1.4-1.5M3 7.9l.8.8 1.4-1.5M3 11.4l.8.8 1.4-1.5"/>',
    server: '<rect x="3" y="3.3" width="10" height="4" rx="1"/><rect x="3" y="8.7" width="10" height="4" rx="1"/><path d="M5.2 5.3h.1M5.2 10.7h.1"/>',
    tool: '<path d="M6 2.9v2.8M10 2.9v2.8M4.3 5.7h7.4v1.9A3.7 3.7 0 0 1 8 11.3a3.7 3.7 0 0 1-3.7-3.7zM8 11.3v2"/>',
    paused: '<path d="M6.3 5.3v5.4M9.7 5.3v5.4"/>',
    trouble: '<path d="M8 4.5v4.2M8 11.2v.1"/>',
    retry: '<path d="M11.4 6.6A3.7 3.7 0 1 0 11.7 8.9M11.7 4.3v2.5H9.2"/>',
    wait: '<path d="M8 4.2V8.3l2.8 1.7"/>',
  };
  const SAYS = { read: '在看文件', find: '在翻找文件', web: '在查网上的资料', edit: '在改文件', run: '在跑命令', python: '在跑 Python', test: '在跑测试',
    agent: '在请帮手一起看', plan: '在列要做的几步', server: '在服务器上干活', tool: '在用外接的工具', think: '在想' };
  // 一行此刻怎样：图标和说法；转的只有 work
  const STATES = { work: { words: '在干活' }, retry: { icon: 'retry', words: '停了一下，自己在重试' }, wait: { icon: 'wait', words: '在等资料' },
    paused: { icon: 'paused', words: '停着，说「继续」接着做' }, trouble: { icon: 'trouble', words: '停在半路，要你看一下' } };
  const HOLD = 700;    // 一个图标至少留这么久：一秒里换三次谁也看不清
  const FACES = 2;     // 几家一起做：最近有动作的两家露脸，其余记成 +n，悬停的话里都有

  const nameOf = ai => (typeof window !== 'undefined' && window.AiFace ? window.AiFace.nameOf(ai) : String(ai || ''));
  const iconOf = kind => (kind && kind !== 'think' && Object.hasOwn(ICON, kind) ? kind : null);
  // 一家同时做几件时只说最近的那件
  const perAi = runs => { const seen = new Set(); return (runs || []).filter(r => !seen.has(r.ai) && seen.add(r.ai)); };
  const wordsOf = runs => perAi(runs).map(r => nameOf(r.ai) + ' ' + (SAYS[r.kind] || '在干活')).join('，');
  const about = (runs, request) => (request ? runs.filter(r => r.request === request || r.root === request) : runs);

  const all = new Map();      // folder → runs, as last heard
  const shown = new Map();    // folder + request → { kind, at }: what the ring shows, kept when the row is drawn again
  const live = new Set();     // the rings on the page
  const keyOf = o => o.folder + '\n' + (o.request || '');

  // The icon to show now, holding the last one for HOLD; `wait`: ms until it may change (0: it is up to date).
  function settle(was, kind, now) {
    if (!was) return { kind, at: now, wait: 0 };
    if (was.kind === kind) return { ...was, wait: 0 };
    const left = was.at + HOLD - now;
    return left > 0 ? { ...was, wait: left } : { kind, at: now, wait: 0 };
  }

  if (typeof document === 'undefined') { module.exports = { settle, wordsOf, about, ICON, SAYS, STATES, HOLD }; return; }

  const tag = (name, cls) => { const e = document.createElement(name); if (cls) e.className = cls; return e; };
  function glyph(kind) {
    const i = tag('span', 'dr-icon');
    i.dataset.kind = kind;
    i.innerHTML = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false">' + ICON[kind] + '</svg>';
    return i;
  }
  const calm = () => window.Motion.calm();
  function swap(ring, kind) {
    const old = ring.querySelector('.dr-icon:not(.gone)');
    if ((old?.dataset.kind || null) === kind) return;
    ring.classList.toggle('empty', !kind);
    const next = kind && glyph(kind), moves = old || ring.dataset.drawn;
    if (next) ring.append(next);
    ring.dataset.drawn = '1';
    if (old) {
      old.classList.add('gone');
      if (calm()) old.remove();
      else old.animate([{ opacity: 1, scale: 1 }, { opacity: 0, scale: .55 }], { duration: window.Motion.ms('fast'), easing: window.Motion.ease('in'), fill: 'forwards' }).finished.finally(() => old.remove());
    }
    if (next && moves && !calm()) next.animate([{ opacity: 0, scale: .55 }, { opacity: 1, scale: 1 }], { duration: window.Motion.ms('base'), easing: window.Motion.ease('out'), fill: 'backwards' });
  }
  function draw(one) {
    const { box, faces, ring, state } = one;
    const runs = state === 'work' ? about(all.get(one.folder) || [], one.request) : [], each = perAi(runs);
    if (one.request) box.hidden = !runs.length;
    const sig = each.map(r => r.ai).sort().join();   // the same AIs keep their places, whichever moved last
    if (faces.dataset.sig !== sig) {
      faces.dataset.sig = sig;
      faces.replaceChildren(...each.slice(0, FACES).reverse().map(r => window.AiFace.fill(tag('span', 'dr-face'), r.ai)));
      if (each.length > FACES) { const more = tag('span', 'dr-more'); more.textContent = '+' + (each.length - FACES); faces.append(more); }
    }
    let icon = STATES[state].icon || null;
    if (state === 'work') {
      const k = keyOf(one), look = settle(shown.get(k), iconOf(runs[0]?.kind), Date.now());
      shown.set(k, { kind: look.kind, at: look.at });
      icon = look.kind;
      clearTimeout(one.timer);
      if (look.wait) one.timer = setTimeout(() => { if (live.has(one)) draw(one); }, look.wait);
    }
    swap(ring, icon);
    const words = runs.length ? wordsOf(runs) : STATES[state].words;
    if (words === one.words) return;
    one.words = words;
    box.title = words;
    box.setAttribute('aria-label', words);
    one.onWords?.(words);
  }
  function make({ folder, request = null, state = 'work', onWords = null }) {
    const box = tag('span', 'doing-ring is-' + state), faces = tag('span', 'dr-faces'), ring = tag('span', 'dr-ring empty');
    box.setAttribute('role', 'img');
    if (state === 'work') {
      const arc = tag('span', 'dr-arc');
      arc.style.animationDelay = -(Date.now() % window.Motion.ms('tide', .42)) + 'ms';   // redrawn, it goes on from where it was
      ring.append(arc);
    }
    box.append(faces, ring);
    const one = { box, faces, ring, folder, request, state, onWords, timer: 0, words: null };
    live.add(one);
    draw(one);
    return box;
  }
  function hear({ folder, runs }) {
    if (runs?.length) all.set(folder, runs); else all.delete(folder);
    for (const one of live) {
      if (!one.box.isConnected) { live.delete(one); clearTimeout(one.timer); continue; }   // its row was drawn again
      if (one.folder === folder && one.state === 'work') draw(one);
    }
    if (!runs?.length) for (const k of shown.keys()) if (k.startsWith(folder + '\n')) shown.delete(k);
  }
  window.DoingRing = { make, hear, wordsOf };
})();

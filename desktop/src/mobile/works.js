'use strict';
// 手机上的作品页（2026-12-22 用户选「手机也有，能打开用」）：各项目交付的东西一张卡一件，点开就在手机上用；底下一句话交给那个项目的总管。
// 画法和电脑同一份（renderer/work-face.js）。作品从电脑上来，电脑要开着；它在自己的隔离框里跑（没有本页的身份，拿不到连接电脑的凭证），
// 它自己记的东西由本页替它存在这台手机上（src/phone.js 塞进去的一小段垫片把每次改动发上来）。
(function () {
  const KEEP = 300 * 1024;   // what one work may keep on this phone
  const Face = window.WorkFace;

  function mount({ api, store, toast, away, el, button, calm }) {
    const $ = id => document.getElementById(id);
    const list = $('works-list'), view = $('work-view'), screen = $('work-screen'), words = $('work-say');
    let items = store.get('works', []), at = null, reading = false, drawn = '';
    const shots = new Map();

    function card(w) {
      const face = Face.draw(w), title = el('span', 'wc-name', w.title);
      const c = button('wcard', '', () => open(w, c));
      const stand = el('span', 'wc-stand');
      stand.append(face);
      const line = el('span', 'wc-line');
      if (w.fresh) line.append(el('i', 'wc-new'));
      line.append(title, el('small', '', Face.when(w.at)));
      c.append(stand, line);
      if (!w.look || w.look === 'scroll') shot(w).then(src => Face.picture(face, src));
      return c;
    }
    async function shot(w) {
      const key = w.id + ':' + w.at;
      if (!shots.has(key)) shots.set(key, api('work-shot', { id: w.id }).then(r => r.src, () => null));
      const src = await shots.get(key);
      if (!src) shots.delete(key);
      return src;
    }
    function draw() {
      const sig = JSON.stringify(items);
      $('works-none').hidden = items.length > 0 || reading;
      if (sig === drawn) return;
      drawn = sig;
      list.replaceChildren(...items.map(card));
    }
    async function load() {
      reading = !items.length;
      draw();
      try { items = await api('works'); store.set('works', items); } catch { /* the last ones stay */ }
      reading = false;
      draw();
    }

    // ---- one work ---------------------------------------------------------------------------------------------------------------
    // The card grows into the whole screen, and goes back into its place.
    function grow(from, back) {
      if (calm() || !from) return null;
      const a = from.getBoundingClientRect(), W = window.innerWidth, H = window.innerHeight;
      const small = { clipPath: 'inset(' + Math.max(0, a.top) + 'px ' + (W - a.right) + 'px ' + Math.max(0, H - a.bottom) + 'px ' + a.left + 'px round 22px)', opacity: .3 };
      const whole = { clipPath: 'inset(0 0 0 0 round 0)', opacity: 1 };
      return Motion.animate(view, back ? [whole, small] : [small, whole], { duration: back ? 'base' : 'slow', easing: back ? 'in' : 'out', fill: back ? 'forwards' : 'none' });
    }
    function open(w, from) {
      if (at) return;
      at = { w, from };
      w.fresh = false;
      from.querySelector('.wc-new')?.remove();
      $('work-title').textContent = w.title;
      $('work-share').hidden = !w.shared;
      words.value = ''; ready();
      says('');
      view.hidden = false;
      $('app').inert = true;
      grow(from, false);
      show(at);
    }
    async function show(mine) {
      for (;;) {
        let r;
        try { r = await api('work-open', { id: mine.w.id }); }
        catch (error) { if (at === mine) says(away(error) ? '电脑不在线，开着时才能打开' : error.message, true); return; }
        if (at !== mine) return;
        if (r.path) {
          const frame = document.createElement('iframe');
          frame.title = mine.w.title;
          frame.setAttribute('sandbox', 'allow-scripts allow-forms allow-modals');
          frame.name = JSON.stringify(store.get('work.' + mine.w.id, {}));   // what it kept here last time
          frame.addEventListener('load', () => frame.classList.add('in'), { once: true });
          frame.src = r.path;
          mine.frame = frame;
          screen.replaceChildren(frame);
          return;
        }
        says('第一次打开，电脑正在做成网页，要一两分钟');
        await new Promise(done => setTimeout(done, 2500));
        if (at !== mine) return;
      }
    }
    function says(text, bad = false) {
      const box = el('div', 'work-wait' + (bad ? ' bad' : ''));
      if (!bad) box.append(el('i', 'doing-dot'));
      if (text) box.append(el('p', '', text));
      screen.replaceChildren(box);
    }
    function shut() {
      if (!at) return;
      const { from } = at;
      at = null;
      words.blur();
      $('app').inert = false;
      const hide = () => { if (at) return; view.hidden = true; screen.replaceChildren(); for (const a of view.getAnimations()) a.cancel(); };
      const run = grow(from.isConnected ? from : null, true);
      if (run) run.finished.then(hide, hide); else hide();
    }
    window.addEventListener('message', event => {
      if (!at?.frame || event.source !== at.frame.contentWindow || typeof event.data?.saWork !== 'string' || event.data.saWork.length > KEEP) return;
      try { store.set('work.' + at.w.id, JSON.parse(event.data.saWork)); } catch { /* not ours */ }
    });

    // ---- 说一句 -------------------------------------------------------------------------------------------------------------------
    const ready = () => { $('work-send').disabled = !words.value.trim() || words.disabled; };
    words.addEventListener('input', ready);
    $('work-form').addEventListener('submit', async event => {
      event.preventDefault();
      const text = words.value.trim(), mine = at;
      if (!text || !mine || words.disabled) return;
      words.disabled = true; ready();
      $('work-form').classList.add('busy');
      try {
        const r = await api('work-say', { id: mine.w.id, text });
        if (at === mine) words.value = '';
        toast(r.created ? '交给「' + mine.w.project + '」了' : r.reply || '「' + mine.w.project + '」的总管收到了');
      } catch (error) { toast(error.message); }
      finally { words.disabled = false; $('work-form').classList.remove('busy'); ready(); }
    });
    $('work-back').addEventListener('click', shut);
    $('work-share').addEventListener('click', async () => {
      const url = at?.w.shared?.url;
      if (!url) return;
      try { if (navigator.share) { await navigator.share({ title: at.w.title, url }); return; } } catch (error) { if (error.name === 'AbortError') return; }
      const box = document.createElement('textarea');   // a home Wi-Fi address is not https: the plain way to copy still works
      box.value = url; view.append(box); box.select();
      const ok = document.execCommand('copy'); box.remove();
      toast(ok ? '链接复制好了' : url);
    });
    draw();
    return { load, shut, get opened() { return Boolean(at); } };
  }
  window.PhoneWorks = { mount };
})();

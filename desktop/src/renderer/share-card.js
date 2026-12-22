'use strict';
// 分享到愚公的卡片里那份清单（share-offers.js 备好的）：一件一行，勾着的才交；写明隐藏了什么，拿不准的灰着、勾不上；「看看内容」展开全文。
// 电脑（ask-card.js）和手机（mobile/app.js）画同一份。
(function () {
  const el = (tag, cls, text) => { const n = document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };

  function list(share, ticks, { open, onTick, always = false, onAlways = () => {} }) {
    const box = el('div', 'share-card');
    const ul = el('ul', 'share-list');
    share.items.forEach((it, i) => {
      const li = el('li', 'share-item' + (it.held ? ' is-held' : ticks.has(i) ? ' is-on' : ''));
      const row = el('label', 'share-row');
      const tick = el('input');
      tick.type = 'checkbox';
      tick.checked = ticks.has(i);
      tick.disabled = it.held;
      tick.addEventListener('change', () => { if (tick.checked) ticks.add(i); else ticks.delete(i); li.classList.toggle('is-on', tick.checked); onTick(); });
      const words = el('span', 'share-words');
      words.append(el('b', '', it.name), el('small', '', it.note));
      row.append(tick, words, el('span', 'share-kind', it.kind));
      li.append(row);
      if (open && it.text) li.append(el('pre', 'share-text', it.text));
      ul.append(li);
    });
    box.append(ul, el('div', 'share-foot', share.foot));
    if (share.always) {   // 以后默认分享: off unless the person turns it on, and it counts only together with 分享
      const row = el('label', 'share-always'), words = el('span', 'share-words'), on = el('input');
      words.append(el('b', '', '以后默认分享'), el('small', '', '项目做完，查过没问题的自动交，不再问；设置里能关'));
      on.type = 'checkbox';
      on.setAttribute('role', 'switch');
      on.checked = always;
      on.addEventListener('change', () => onAlways(on.checked));
      row.append(words, on);
      box.append(row);
    }
    return box;
  }
  const go = (word, share, ticks) => (share.items.filter(i => !i.held).length > 1 ? word + ' ' + ticks.size + ' 件' : word);

  // a tick changes only the button's words: the card is not drawn again, so what is unfolded and scrolled stays
  const refresh = (button, word, share, ticks) => { if (button) { button.textContent = go(word, share, ticks); button.disabled = !ticks.size; } };

  window.ShareCard = { list, go, refresh };
})();

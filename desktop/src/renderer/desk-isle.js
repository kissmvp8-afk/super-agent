'use strict';
// 桌面顶上的灵动岛：主窗口告诉它画什么（desk-isle.js），点了什么就交回去。等你定的事先是一张小卡，点「稍后」收成「待你处理」，再点一下又长出来。停着的活旁边有一颗「继续」。
(function () {
  const api = window.deskIsle, root = document.getElementById('isle'), ask = document.getElementById('isle-ask'), chip = document.getElementById('attention-button'), rest = document.getElementById('isle-rest');
  const { Isle } = window;
  let view = null, open = null, folded = null, over = false, shrink = 0;

  // the window is only as tall as what is in it: grown before the card unfolds, and back once it has folded
  async function room(big) {
    clearTimeout(shrink);
    if (big) await api.size('big'); else shrink = setTimeout(() => api.size('small'), 600);
  }
  async function unfold(card) {
    if (open === card.id) return;
    open = card.id;
    ask.replaceChildren(Isle.askCard(card, { live: card.live, onLater: () => { folded = card.id; fold(); api.act('later', card.id); }, onOpen: () => api.act('open', card.id),
      onPick: async i => {
        const answer = await api.act('pick', card.id, i);
        if (answer.how === 'error') throw new Error(answer.words);
        folded = card.id;
        fold();
        if (answer.how === 'done') Isle.say(root, { text: card.options[i].label, tone: 'ok' });
        return answer.how;
      } }));
    await room(true);
    Isle.sync(root);
    Isle.openAsk(root);
    ask.hidden = false;
  }
  function fold() {
    if (!open) return;
    open = null;
    ask.hidden = true;
    Isle.closeAsk(root);
    room(false);
  }
  async function goOn() {
    const { items, card } = view.held;
    if (card) { unfold(card); return 'open'; }
    const answer = await api.act('go-on', items[0].id);
    if (answer.how === 'error') throw new Error(answer.words);
    if (answer.how === 'done') Isle.say(root, { text: '接着做了：' + items[0].name, tone: 'ok' });
    return answer.how;
  }
  function draw(next) {
    view = next;
    if (!view) { fold(); return; }
    Isle.show(root, view.items);
    Isle.morph(root, () => {
      chip.hidden = !view.waits;
      chip.textContent = '待你处理 ' + view.waits;
      chip.classList.toggle('all-seen', view.seen);
      rest.hidden = Boolean(view.items.length || view.waits || view.held.items.length || !view.rest);   // nothing going on: the quiet capsule
      if (!rest.hidden) rest.textContent = view.rest;
      Isle.sync(root);
    });
    Isle.held(root, view.held.items, { onGo: goOn, onOpen: () => api.act('open') });
    if (view.card && !view.card.later && view.card.id !== folded) unfold(view.card);
    else if (open && ![view.card?.id, view.held.card?.id].includes(open)) fold();
    Isle.sync(root);
  }
  for (const b of root.querySelectorAll('.isle-live, .isle-more')) b.addEventListener('click', () => api.act('open'));
  rest.addEventListener('click', () => api.act('back'));
  chip.addEventListener('click', () => { if (view?.card) { folded = null; unfold(view.card); } else api.act('open'); });

  // the clear part of the window belongs to what is under it
  addEventListener('mousemove', event => {
    const hit = event.target.closest?.('.isle') !== null && event.target !== document.documentElement;
    if (hit !== over) { over = hit; api.over(hit); }
  });
  document.documentElement.addEventListener('mouseleave', () => { if (over) { over = false; api.over(false); } });
  api.onView(draw);
  api.ready();
})();

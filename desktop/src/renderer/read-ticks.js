'use strict';
// 已读小勾（2026-12-05，用户：给用户的发言加一个很小的已读提醒，跟 WhatsApp 差不多）：你发出的每句话右下角一个小勾。
// 一个灰勾 = 已发出，总管还没接手；两个蓝勾 = 总管已经开始处理（电脑发来第一条「正在…」或回复已到）。
// 消息上的 seen 字段只有 false 才算「已发出」；旧消息没有这个字段，都算已读。
// ReadTicks.node(seen) 画一个；ReadTicks.mark(el, seen) 就地换状态（不重画整段对话，第二个勾淡入）。
((root, factory) => {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.ReadTicks = factory();
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const SVG = 'http://www.w3.org/2000/svg';
  const read = seen => seen !== false;
  const words = seen => read(seen) ? '已读' : '已发出';

  function mark(el, seen) {
    if (!el) return el;
    el.classList.toggle('seen', read(seen));
    el.setAttribute('aria-label', words(seen));
    el.title = words(seen);
    return el;
  }

  function node(seen) {
    const doc = document;
    const el = doc.createElement('span');
    el.className = 'read-tick';
    el.setAttribute('role', 'img');
    const svg = doc.createElementNS(SVG, 'svg');
    svg.setAttribute('viewBox', '0 0 16 11');
    svg.setAttribute('aria-hidden', 'true');
    // 第一个勾（总在）和第二个勾（已读时出现），线条和 WhatsApp 一样细
    for (const [cls, d] of [['tick-one', 'M1.2 6.1 L4.3 9.2 L10.6 1.8'], ['tick-two', 'M6.9 8.4 L7.7 9.2 L14 1.8']]) {
      const p = doc.createElementNS(SVG, 'path');
      p.setAttribute('class', cls);
      p.setAttribute('d', d);
      svg.append(p);
    }
    el.append(svg);
    return mark(el, seen);
  }

  return { node, mark, read };
});

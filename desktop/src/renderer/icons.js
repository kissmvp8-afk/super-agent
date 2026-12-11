'use strict';
// (2026-12-11, 简洁不简陋) The line icons for scripts: Icon('x') gives the same <svg><use></svg> as the page's own buttons, drawn from
// the sprite at the top of index.html, so every icon has one stroke, one size and sits on the text's line. A name the sprite does
// not have still gives an (empty) icon rather than throwing, so a typo never breaks a whole view.
(() => {
  const NS = 'http://www.w3.org/2000/svg';
  function Icon(name, cls) {
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('class', 'ico' + (cls ? ' ' + cls : ''));
    svg.setAttribute('aria-hidden', 'true');
    svg.setAttribute('focusable', 'false');
    const use = document.createElementNS(NS, 'use');
    use.setAttribute('href', '#i-' + name);
    svg.append(use);
    return svg;
  }
  // a button that is only an icon: it keeps a spoken name, because the picture alone has none
  function IconButton(name, label, onClick, cls) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = cls || 'icon-only';
    b.title = label;
    b.setAttribute('aria-label', label);
    b.append(Icon(name));
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  window.Icon = Icon;
  window.IconButton = IconButton;
})();

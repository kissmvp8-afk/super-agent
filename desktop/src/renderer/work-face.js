'use strict';
// 一件作品在架子上的样子（2026-12-22，电脑的 works-page.js 和手机的 works.js 共用）：
//   shot 网页或设计稿的画面（设计稿挂成一轴）   paper 一叠文稿，字是它自己的摘要   book 线装书   curve 实验的曲线
// 数据是 src/works.js 给的一件 item，图另外取（api 各自不同），到了再交给 picture()。
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const make = (tag, cls, ...kids) => {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    n.append(...kids.filter(k => k !== null && k !== undefined && k !== ''));
    return n;
  };
  const shape = (tag, at) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(at)) n.setAttribute(k, v); return n; };

  // rounds → points in a 100×60 box, the best one marked; the goal is a dashed line
  function plot(points, goal) {
    const vs = points.map(p => p.value).concat(goal === null || goal === undefined ? [] : [goal]);
    const lo = Math.min(...vs), span = Math.max(...vs) - lo || 1;
    const at = points.map((p, i) => ({ x: 6 + i * 88 / Math.max(1, points.length - 1), y: 52 - (p.value - lo) / span * 44, best: Boolean(p.best) }));
    return { at, goal: goal === null || goal === undefined ? null : 52 - (goal - lo) / span * 44 };
  }
  function curve(item) {
    const p = plot(item.points || [], item.goal), svg = shape('svg', { viewBox: '0 0 100 60', class: 'wf-plot', 'aria-hidden': 'true' });
    for (const y of [8, 30, 52]) svg.append(shape('path', { d: 'M4 ' + y + 'H96', class: 'g' }));
    if (p.goal !== null) svg.append(shape('path', { d: 'M4 ' + p.goal.toFixed(1) + 'H96', class: 'goal' }));
    svg.append(shape('path', { d: 'M' + p.at.map(a => a.x.toFixed(1) + ' ' + a.y.toFixed(1)).join('L'), class: 'line', pathLength: 1 }));
    for (const a of p.at) svg.append(shape('circle', { cx: a.x.toFixed(1), cy: a.y.toFixed(1), r: a.best ? 2.4 : 1.5, class: a.best ? 'best' : '' }));
    return svg;
  }

  const lookOf = item => item.look || 'shot';
  const tall = item => ['paper', 'book'].includes(lookOf(item)) || (item.kind === 'design' && (item.shape || 1) < 1);
  function draw(item) {
    const look = lookOf(item), box = make('div', 'wf is-' + look);
    box.setAttribute('aria-hidden', 'true');
    if (look === 'paper') box.append(make('div', 'wf-body', make('b', '', item.title), make('p', '', item.text || '')));
    else if (look === 'book') box.append(make('div', 'wf-body', make('b', '', item.title), make('small', '', item.text || '')));
    else if (look === 'curve') box.append(make('div', 'wf-body', make('b', '', item.metric || item.title), curve(item)));
    else {
      if (look === 'scroll') box.style.setProperty('--shape', String(Math.min(2.4, Math.max(.4, item.shape || 1))));
      box.append(make('div', 'wf-body wait', make('b', '', item.title)));
    }
    return box;
  }
  // the picture arrives: it fades in over the title
  function picture(box, src) {
    const body = box.querySelector('.wf-body');
    body.classList.remove('wait');
    if (!src) return;
    const img = make('img');
    img.alt = '';
    img.addEventListener('load', () => img.classList.add('in'), { once: true });
    img.src = src;
    body.append(img);
  }

  function when(at, now = Date.now()) {
    const day = t => { const d = new Date(t); return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime(); };
    const days = Math.round((day(now) - day(at)) / 86400000), d = new Date(at);
    if (days <= 0) { const h = Math.floor((now - at) / 3600000); return h < 1 ? '刚才' : h + ' 小时前'; }
    if (days === 1) return '昨天';
    if (days < 7) return '周' + '日一二三四五六'[d.getDay()];
    return (d.getFullYear() === new Date(now).getFullYear() ? '' : d.getFullYear() + '年') + (d.getMonth() + 1) + '月' + d.getDate() + '日';
  }

  const out = { draw, picture, plot, tall, when, KINDS: [['', '全部'], ['web', '网页'], ['doc', '文稿'], ['chart', '图'], ['design', '设计']] };
  if (typeof module !== 'undefined' && module.exports) module.exports = out;
  if (typeof window !== 'undefined') window.WorkFace = out;
})();

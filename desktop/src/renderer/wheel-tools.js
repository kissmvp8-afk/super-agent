'use strict';
// 圆环菜单里放什么（tool-wheel.js 画）：八格，每格中间写的都是软件此刻真实的数，没有就直说没有。
//
//   WheelTools.items(facts, go) → tool-wheel.js 要的八格
//     facts  页面手里现成的状态（app.js wheelFacts）；手机和服务器要去主进程数的，没数到之前是 null，中间先写它是什么
//     go     去哪儿：app.js 里原有的那些函数，和按钮、⌘K 点的是同一批
//
// 不和看得见的入口重复（2026-12-28 用户：「会不会造成入口重叠？」「圆环去重」）：首页、项目、作品、Memory、设置在左栏，排行榜在右上角，AI 班底一开
// 设置就是，都一步能到，不放进来。放进来的是藏得深的：要先开设置再翻到那一节的（额度、手机、服务器、团队、专家公寓、点头、浏览器），和只有快捷键
// 没有按钮的（搜索）。「等你」和「白板」各有自己的按钮，只是不一定在眼前，外圈直接到某一件、某一种看法，用户说留着。加一格之前先数一数现在要点几下。
//
// 只放「带你过去」的事：手一松就算选中，所以开工、发送、花钱、合并、删除都不放进来，那些仍在原处点，原有的确认都在。
(() => {
  const short = (words, n = 5) => { const s = [...String(words || '').trim()]; return s.length > n ? s.slice(0, n).join('') + '…' : s.join(''); };

  function items(f, go) {
    const here = f.project, q = f.quota;
    const act = (label, big, small, run) => ({ label, hub: { big, small }, run });
    const count = (n, some, none, what) => (n === null ? what : n ? { big: String(n), small: some } : none);
    return [
      { id: 'waits', label: '等你', icon: 'w-bell', hub: f.waits.length ? { big: String(f.waits.length), small: '件等你处理' } : { big: '0', small: '没有事等你' }, run: go.waits, acts: [
        ...f.waits.filter(w => !w.opens).slice(0, 2).map(w => act(short(w.project || w.label), short(w.project || '等你', 8), w.label, () => go.wait(w.id))),
        act('点头', '点头', '哪些事已经不用再问你', () => go.part('permits')),
      ] },
      { id: 'board', label: '白板', icon: 'w-board', hub: !here ? { big: '白板', small: '先进一个项目才有' } : here.total ? { big: here.done + '/' + here.total, small: '件做完，' + short(here.name, 8) } : { big: '白板', small: short(here.name, 8) + '还没开工' },
        run: () => (here ? go.board() : go.home()), acts: here ? [
          act('剖面', '剖面', '一层一层看做到哪', () => go.board('tower')),
          act('蛛网', '蛛网', '步骤连成一张网', () => go.board('web')),
          act('蜂群', '蜂群', '几路 AI 怎么分工', () => go.board('team')),
        ] : [] },
      { id: 'search', label: '搜索', icon: 'w-search', hub: { big: '搜索', small: '项目、需求、页面和设置' }, run: go.search, acts: [] },
      { id: 'costs', label: '额度', icon: 'w-gauge', hub: q ? { big: q.left + '%', small: q.name + ' ' + q.window + '还剩' } : { big: '额度', small: '各家还剩多少、花在哪' }, run: go.costs, acts: [] },
      { id: 'phone', label: '手机', icon: 'w-phone', hub: count(f.phones, '台手机连着', { big: '手机', small: '还没连，扫码就能接着看' }, { big: '手机', small: '在手机上接着看' }), run: go.phone, acts: [] },
      { id: 'servers', label: '服务器', icon: 'w-server', hub: count(f.servers, '台你的服务器', { big: '0', small: '还没加过服务器' }, { big: '服务器', small: '你的训练机和云主机' }), run: () => go.part('servers-step'), acts: [] },
      { id: 'team', label: '团队', icon: 'w-team', hub: { big: '团队', small: '规划、角色由谁做' }, run: go.team, acts: [
        act('专家公寓', '专家公寓', '你的专家和他们的规范', go.experts),
      ] },
      { id: 'browser', label: '浏览器', icon: 'w-globe', hub: { big: '浏览器', small: '开一个小窗，AI 也能看' }, run: go.browser, acts: [] },
    ];
  }

  const api = { items, short };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.WheelTools = api;
})();

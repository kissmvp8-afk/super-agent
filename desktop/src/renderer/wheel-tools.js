'use strict';
// 圆环菜单里放什么（tool-wheel.js 画）：八格，每格中间写的都是软件此刻真实的数，没有就直说没有。
//
//   WheelTools.items(facts, go) → tool-wheel.js 要的八格
//     facts  页面手里现成的状态（app.js wheelFacts）；作品和 Memory 要去主进程数的，没数到之前是 null，中间先写它是什么
//     go     去哪儿：app.js 里原有的那些函数，和左栏、顶栏、⌘K 点的是同一批
//
// 只放「带你过去」的事（2026-12-28）：手一松就算选中，所以开工、发送、花钱、合并、删除、点头都不放进来，那些仍在原处点，原有的确认都在。
// 现有的入口一个没少，这里只是更快的一条路。
(() => {
  const short = (words, n = 5) => { const s = [...String(words || '').trim()]; return s.length > n ? s.slice(0, n).join('') + '…' : s.join(''); };
  const KINDS = { web: '能打开用', doc: '文稿', chart: '实验结果', design: '设计稿' };

  function items(f, go) {
    const busy = f.projects.filter(p => p.kind === 'work').length, here = f.project, q = f.quota;
    const others = f.projects.filter(p => !p.current && !p.away).slice(0, 3);
    const act = (label, big, small, run) => ({ label, hub: { big, small }, run });
    return [
      { id: 'home', label: '首页', icon: 'w-home', hub: busy ? { big: String(busy), small: '个项目正在干活' } : { big: '安静', small: '现在没有项目在干活' }, run: go.home, acts: [
        act('想法', '想法', '跟小区总管说一句', go.idea),
        act('灵感箱', f.ideas ? String(f.ideas) : '灵感', f.ideas ? '个想法还在聊' : '聊过的想法都在这里', go.ideas),
        act('搜索', '搜索', '项目、需求、页面和设置', go.search),
      ] },
      { id: 'waits', label: '等你', icon: 'w-bell', hub: f.waits.length ? { big: String(f.waits.length), small: '件等你处理' } : { big: '0', small: '没有事等你' }, run: go.waits,
        acts: f.waits.filter(w => !w.opens).slice(0, 3).map(w => act(short(w.project || w.label), short(w.project || '等你', 8), w.label, () => go.wait(w.id))) },
      { id: 'projects', label: '项目', icon: 'w-folder', hub: here ? { big: here.name, small: here.words } : f.projects.length ? { big: String(f.projects.length), small: '个项目' } : { big: '0', small: '还没有项目，去首页说个想法' },
        run: () => (here ? go.project(here.folder) : f.projects[0] ? go.project(f.projects[0].folder) : go.idea()),
        acts: others.map(p => act(short(p.name), p.name, p.words, () => go.project(p.folder))) },
      { id: 'board', label: '白板', icon: 'w-board', hub: !here ? { big: '白板', small: '先进一个项目才有' } : here.total ? { big: here.done + '/' + here.total, small: '件做完，' + short(here.name, 8) } : { big: '白板', small: short(here.name, 8) + '还没开工' },
        run: () => (here ? go.board() : go.home()), acts: here ? [
          act('剖面', '剖面', '一层一层看做到哪', () => go.board('tower')),
          act('蛛网', '蛛网', '步骤连成一张网', () => go.board('web')),
          act('蜂群', '蜂群', '几路 AI 怎么分工', () => go.board('team')),
        ] : [] },
      { id: 'works', label: '作品', icon: 'w-works', hub: !f.works ? { big: '作品', small: '做完的东西，点开就能用' } : f.works.length ? { big: String(f.works.length), small: '件做完的作品' } : { big: '0', small: '还没有做完的作品' }, run: () => go.works(),
        acts: (f.works || []).slice(0, 3).map(w => act(short(w.title), w.title, [w.project !== w.title && w.project, KINDS[w.kind]].filter(Boolean).join(' · ') || '打开看看', () => go.works(w.id))) },
      { id: 'memory', label: 'Memory', icon: 'w-memory', hub: !f.memory ? { big: 'Memory', small: '记下的偏好和项目经验' } : { big: String((f.memory.project ?? 0) + f.memory.personal), small: '条记着的事' }, run: () => go.memory(), acts: [
        ...(f.memory && f.memory.project === null ? [] : [act('项目', f.memory ? String(f.memory.project) : '项目', f.memory ? '条这个项目的记忆' : '这个项目的记忆', () => go.memory('project'))]),
        act('偏好', f.memory ? String(f.memory.personal) : '偏好', f.memory ? '条你的偏好与习惯' : '你的偏好与习惯', () => go.memory('personal')),
      ] },
      { id: 'ai', label: 'AI', icon: 'w-ai', hub: q ? { big: q.left + '%', small: q.name + ' ' + q.window + '还剩' } : f.ready ? { big: String(f.ready), small: '家 AI 已连上' } : { big: '0', small: '还没有连接 AI' }, run: go.helpers, acts: [
        act('额度', q ? q.left + '%' : '额度', q ? q.name + '最紧，看够不够做完' : '各家还剩多少、花在哪', go.costs),
        act('排行榜', '排行', '各家模型按任务排名', go.ranking),
        act('班底', String(f.ready), '家 AI 已连上', go.helpers),
      ] },
      { id: 'settings', label: '设置', icon: 'w-gear', hub: { big: '设置', small: '手机、服务器、团队都在这里' }, run: go.settings, acts: [
        act('手机', '手机', '扫码，在手机上接着看', go.phone),
        act('服务器', '服务器', '你的训练机和云主机', () => go.part('servers-step')),
        act('团队', '团队', '规划、角色由谁做', () => go.part('custom-roles-step')),
      ] },
    ];
  }

  const api = { items, short };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  if (typeof window !== 'undefined') window.WheelTools = api;
})();

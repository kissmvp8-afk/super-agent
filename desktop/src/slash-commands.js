'use strict';
// 「/」命令（2026-12-14 用户：「就模仿反重力吧，输入/的时候弹出很多命令块，我们也搞一个英文名」）。聊天室输入框打 / 弹出一排命令块
// （renderer/room.js slashPicker），主进程和手机发来的话也认同一份（main.js coordinatorTurn 先 expand）：
//   /swarm [N] 要做的事   这件事让 N 个子代理同时干（默认 3，最多 6）；/swarm off 改回一件一件做；不写 /swarm 各层一件一件做（swarm.js 记在需求上）
//   其余命令换成总管本来就听得懂的一句话（assistant-intents.js），或者只在电脑上开一个面板（/board、/pin）。
//   action 类（/model /effort /review /research /plan /rerun /remember /status /stop）由主进程 slash-actions.js 真的去做，
//   不经过 AI 猜意思；/model /effort /plan 后面接需求时，这句需求照常交给总管，建出来的需求记上这次的临时设定（request-tuning.js）。
// 两端共用：页面用 window.SlashCommands，主进程 require。
(function (root) {
  const SWARM_DEFAULT = 3, SWARM_MAX = 6;
  // kind: swarm（带上要做的事）| say（直接换成一句话发出去）| lead（换成一句话的开头，后面接你写的内容）| panel（只在页面上打开）
  //       | action（主进程 slash-actions.js 直接做；args 原样带过去）。go: true 的不用接字，选了就发
  const COMMANDS = [
    { name: 'swarm', kind: 'swarm', title: '子代理同时干', hint: '/swarm 4 把论文写完', note: '几个子代理分头做同一件事：写作分章、研究多种子、开发多模块。默认 3 路，最多 6 路' },
    { name: 'model', kind: 'action', title: '指定模型', hint: '/model opus 把登录页做完', note: '这条需求临时换个模型；不接需求就管这层手上那条' },
    { name: 'effort', kind: 'action', title: '思考强度', hint: '/effort 写代码 high', note: '这一环多想点或少想点：low · medium · high · xhigh' },
    { name: 'plan', kind: 'action', title: '只出方案', hint: '/plan 给项目加登录', note: '先出大纲给你看，不自动开工' },
    { name: 'research', kind: 'action', title: '先查资料', hint: '/research 选哪个向量数据库', note: '交给调研层查清楚，带出处交结论' },
    { name: 'review', kind: 'action', go: true, title: '再审一遍', hint: '/review', note: '写作层请审稿专家团，开发层叫另一家 AI 把代码再查一遍' },
    { name: 'rerun', kind: 'action', go: true, title: '重跑实验', hint: '/rerun', note: '研究层重跑卡住的那步，或换随机种子复现上一轮' },
    { name: 'status', kind: 'action', go: true, title: '各层进度', note: '一句话说清各层做到哪、预计什么时候交付' },
    { name: 'stop', kind: 'action', go: true, title: '叫停', hint: '@2F研究层 /stop', note: '叫停这一层手上的活；不 @ 就停这个项目在跑的' },
    { name: 'remember', kind: 'action', title: '记住偏好', hint: '/remember 注释一律用中文', note: '让总管记下，以后都照这个来' },
    { name: 'pin', kind: 'panel', title: '钉到白板', note: '把聊天室里最近一条回答钉到白板' },
    { name: 'topic', kind: 'lead', say: '研究课题：', title: '开研究课题', hint: '/topic 让 tita 刹车更稳', note: '自动排好调研、研究、写作三层' },
    { name: 'floor', kind: 'lead', say: '加一层：', title: '加一层', hint: '/floor 写作层 整理成周报', note: '给这栋楼加一层，冒号后写这层要做什么' },
    { name: 'board', kind: 'panel', title: '白板', note: '打开现场白板，钉过的卡片都在上面' },
    { name: 'building', kind: 'say', say: '看看整栋楼', title: '整栋楼', note: '展开这栋楼的每一层' },
    { name: 'team', kind: 'say', say: '看看团队', title: '我的团队', note: '谁在哪层、用哪家 AI' },
    { name: 'experts', kind: 'say', say: '专家席', title: '专家公寓', note: '请专家、看专家席' },
    { name: 'inventory', kind: 'say', say: '盘点进度', title: '盘点进度', note: '接手已有的代码和进度' },
    { name: 'report', kind: 'say', say: '导出进展页', title: '导出进展页', note: '做一页给别人看的进展' },
    { name: 'watch', kind: 'say', say: '我盯着', title: '我盯着', note: '每一步都等你确认' },
    { name: 'easy', kind: 'say', say: '省心托管', title: '省心托管', note: '小事 AI 自己定，大事问你' },
    { name: 'full', kind: 'say', say: '全交给 AI', title: '全交给 AI', note: '除了花钱，都让 AI 定' },
    { name: 'ai', kind: 'say', say: '打开AI助手', title: '连接 AI', note: '登录、连接各家 AI' },
    { name: 'settings', kind: 'say', say: '打开设置', title: '设置', note: '花钱上限、派活方式' },
  ];
  const byName = new Map(COMMANDS.map(c => [c.name, c]));

  // The command a sentence starts with: { command, args } or null. Only a leading /word that names a command counts.
  function read(text) {
    const m = /^\s*[/／]([A-Za-z]+)(?=\s|$)\s*([\s\S]*)$/.exec(String(text || ''));
    if (!m) return null;
    const command = byName.get(m[1].toLowerCase());
    return command ? { command, args: m[2].trim() } : null;
  }

  // How many at once for /swarm's first word, when it is a number (2..6); otherwise the default and the words as they are.
  // 「/swarm off」「/swarm 关」「/swarm 1」「/swarm 0」: n 0, back to one thing at a time. A number past 6 is taken as 6, with a note.
  function swarmArgs(args) {
    const off = /^(?:off|关|关掉|关闭|停|停掉|取消|0|1)(?:\s*(?:路|个))?(?:\s+|$)([\s\S]*)$/i.exec(args);
    if (off) return { n: 0, text: off[1].trim(), note: null };
    const m = /^(\d{1,2})(?:\s*(?:路|个|x|×))?(?:\s+|$)([\s\S]*)$/i.exec(args);
    if (!m) return { n: SWARM_DEFAULT, text: args, note: null };
    const asked = Number(m[1]);
    return { n: Math.min(SWARM_MAX, asked), text: m[2].trim(), note: asked > SWARM_MAX ? '最多 ' + SWARM_MAX + ' 路，按 ' + SWARM_MAX + ' 路做' : null };
  }

  // What the main process does with a sentence: { text, swarm: n | null, panel: name | null, command: name | null, action: name | null }.
  // A sentence without a command comes back as it is.
  function expand(text) {
    const raw = String(text || '');
    const hit = read(raw);
    if (!hit) return { text: raw.trim(), swarm: null, panel: null, command: null, action: null };
    const c = hit.command;
    if (c.kind === 'swarm') { const s = swarmArgs(hit.args); return { text: s.text, swarm: s.n, panel: null, command: c.name, action: null, ...(s.note ? { swarmNote: s.note } : {}) }; }
    if (c.kind === 'lead') return { text: c.say + hit.args, swarm: null, panel: null, command: c.name, action: null };
    if (c.kind === 'say') return { text: c.say, swarm: null, panel: null, command: c.name, action: null };
    if (c.kind === 'action') return { text: hit.args, swarm: null, panel: null, command: c.name, action: c.name };
    return { text: hit.args, swarm: null, panel: c.name, command: c.name, action: null };
  }

  // The blocks the picker shows for what is typed after /: names starting with it first, then names or titles containing it.
  function match(query) {
    const q = String(query || '').toLowerCase();
    if (!q) return COMMANDS.slice();
    const starts = COMMANDS.filter(c => c.name.startsWith(q));
    return [...starts, ...COMMANDS.filter(c => !starts.includes(c) && (c.name.includes(q) || c.title.includes(q)))];
  }

    // The commands a client can offer: the phone has no board, so panel commands are left out there.
  const offered = (query, { panels = true } = {}) => match(query).filter(c => panels || c.kind !== 'panel');

  const api = { COMMANDS, SWARM_DEFAULT, SWARM_MAX, read, swarmArgs, expand, match, offered };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SlashCommands = api;
})(typeof window !== 'undefined' ? window : globalThis);

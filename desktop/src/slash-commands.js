'use strict';
// 「/」命令（2026-12-14 用户：「就模仿反重力吧，输入/的时候弹出很多命令块，我们也搞一个英文名」）。聊天室输入框打 / 弹出一排命令块
// （renderer/room.js slashPicker），主进程和手机发来的话也认同一份（main.js coordinatorTurn 先 expand）：
//   /swarm [N] [哪一步] 要做的事   这件事让 N 个子代理同时干（默认 3，最多 6）；哪一步：多模块 / 分章 / 多方案 / 多种子，不写就是能并行的都并行；
//                       /swarm off 改回一件一件做；不写 /swarm 各层一件一件做（swarm.js 记在需求上）
//   其余命令换成总管本来就听得懂的一句话（assistant-intents.js），或者只在电脑上开一个面板（/board、/pin）。
//   action 类（/model /effort /review /research /plan /rerun /remember /status /stop）由主进程 slash-actions.js 真的去做，
//   不经过 AI 猜意思；/model /effort /plan 后面接需求时，这句需求照常交给总管，建出来的需求记上这次的临时设定（request-tuning.js）。
// 两端共用：页面用 window.SlashCommands，主进程 require。
(function (root) {
  const SWARM_DEFAULT = 3, SWARM_MAX = 6;
  // kind: swarm（带上要做的事）| say（直接换成一句话发出去）| lead（换成一句话的开头，后面接你写的内容）| panel（只在页面上打开）
  //       | action（主进程 slash-actions.js 直接做；args 原样带过去）。go: true 的不用接字：下一级选项（next）里选一项就发
  const COMMANDS = [
    { name: 'swarm', kind: 'swarm', title: '子代理同时干', hint: '/swarm 4 分章 把论文写完', note: '几个子代理分头做同一件事：可只并行一步（多模块、分章、多方案、多种子）。默认 3 路，最多 6 路' },
    { name: 'model', kind: 'action', title: '指定模型', hint: '/model 模块2 opus', note: '换个模型：整条需求、某一环，或具体到某个模块、某一章、研究的某一步' },
    { name: 'effort', kind: 'action', title: '思考强度', hint: '/effort 第3章 high', note: '某一环或某一步多想点或少想点：low · medium · high · xhigh' },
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

  // ---- 具体步骤的说法（2026-12-15 用户：「要细分到某一个步骤」）。request-tuning.js 用同一份 --------------------------------------
  // 「模块2」「M2」开发层的第 2 个模块；「第3章」「C3」论文第 3 章；研究层每轮的一步：定路线图、改配置、审改动、写结论、挑毛病。
  // 模块和章节后面可以再接一个字说写的那一半还是查的那一半：「模块2 检查」「第3章 核稿」（不写就是写的那一半）。
  const RESEARCH_STEPS = Object.freeze({ roadmap: '定路线图', change: '改配置', review: '审改动', analyze: '写结论', critique: '挑毛病' });
  const RESEARCH_ALIASES = [
    ['roadmap', /^(?:定?路线图)$/], ['change', /^(?:改配置|改实验代码|改动)$/], ['review', /^(?:审改动)$/],
    ['analyze', /^(?:写结论|分析)$/], ['critique', /^(?:挑毛病|挑刺)$/],
  ];
  const SIDE_CHECK = /^(?:检查|核稿|复核|查)$/;
  const SIDE_WRITE = /^(?:编写|写|起草)$/;
  const MAX_PART = 200;
  // One word naming a part: { kind: 'module' | 'chapter', index (from 0) } | { kind: 'step', step } | null.
  function partWord(word) {
    const w = String(word || '').trim();
    let m;
    if ((m = /^(?:模块|[Mm])\s*(\d{1,3})$/.exec(w)) && Number(m[1]) >= 1 && Number(m[1]) <= MAX_PART) return { kind: 'module', index: Number(m[1]) - 1 };
    if ((m = /^(?:第\s*(\d{1,3})\s*章|章节?\s*(\d{1,3})|[Cc](\d{1,3}))$/.exec(w))) {
      const n = Number(m[1] || m[2] || m[3]);
      if (n >= 1 && n <= MAX_PART) return { kind: 'chapter', index: n - 1 };
    }
    const step = (RESEARCH_ALIASES.find(([, re]) => re.test(w)) || [null])[0];
    return step ? { kind: 'step', step } : null;
  }

  // The command a sentence starts with: { command, args } or null. Only a leading /word that names a command counts.
  function read(text) {
    const m = /^\s*[/／]([A-Za-z]+)(?=\s|$)\s*([\s\S]*)$/.exec(String(text || ''));
    if (!m) return null;
    const command = byName.get(m[1].toLowerCase());
    return command ? { command, args: m[2].trim() } : null;
  }

  // How many at once for /swarm's first word, when it is a number (2..6); otherwise the default and the words as they are.
  // 「/swarm off」「/swarm 关」「/swarm 1」「/swarm 0」: n 0, back to one thing at a time. A number past 6 is taken as 6, with a note.
  // 「/swarm 3 分章 把论文写完」: after the number (or first), one word may name the only step to go side by side (swarm.js SCOPES).
  const SWARM_SCOPES = [
    { value: '全部', scope: null, title: '能并行的都并行', note: '开发多模块、论文分章、研究多方案和多种子', re: /^全部$/ },
    { value: '多模块', scope: 'modules', title: '开发：多模块', note: '开发层几个模块同时写', re: /^(?:多模块|分模块|模块)$/ },
    { value: '分章', scope: 'chapters', title: '写作：分章', note: '论文几章同时写', re: /^(?:分章|章节)$/ },
    { value: '多方案', scope: 'forks', title: '研究：多方案', note: '一轮里几个方案同时试', re: /^(?:多方案|方案)$/ },
    { value: '多种子', scope: 'seeds', title: '研究：多种子', note: '复现时几个随机种子同时跑', re: /^(?:多种子|种子|复现)$/ },
  ];
  function swarmScope(text) {
    const m = /^(\S+)(?:\s+|$)([\s\S]*)$/.exec(text);
    const hit = m && SWARM_SCOPES.find(x => x.re.test(m[1]));
    return hit ? { scope: hit.scope, text: m[2].trim() } : { scope: null, text };
  }
  const SWARM_OFF = /^(?:off|关|关掉|关闭|停|停掉|取消|0|1)$/i;
  // 「/swarm 细分 温度」「/swarm 不细分 温度」（层层细分，swarm-tree.js）：给在分路做的蜂群说哪个分支再分细、哪个收回去
  const SWARM_SPLIT = /^(再细分|细分|拆细|分细|不细分|别细分|不用细分|收回去|合并回去)\s+([\s\S]{1,40})$/;
  function swarmArgs(args) {
    const split = SWARM_SPLIT.exec(args);
    if (split) return { n: null, text: '', note: null, scope: null, split: { word: split[2].trim(), mode: /^(?:不|别|收|合)/.test(split[1]) ? 'none' : 'more' } };
    const off = /^(?:off|关|关掉|关闭|停|停掉|取消|0|1)(?:\s*(?:路|个))?(?:\s+|$)([\s\S]*)$/i.exec(args);
    if (off) return { n: 0, text: off[1].trim(), note: null, scope: null };
    const m = /^(\d{1,2})(?:\s*(?:路|个|x|×))?(?:\s+|$)([\s\S]*)$/i.exec(args);
    if (!m) return { n: SWARM_DEFAULT, note: null, ...swarmScope(args) };
    const asked = Number(m[1]);
    return { n: Math.min(SWARM_MAX, asked), note: asked > SWARM_MAX ? '最多 ' + SWARM_MAX + ' 路，按 ' + SWARM_MAX + ' 路做' : null, ...swarmScope(m[2].trim()) };
  }

  // What the main process does with a sentence: { text, swarm: n | null, panel: name | null, command: name | null, action: name | null }.
  // A sentence without a command comes back as it is.
  function expand(text) {
    const raw = String(text || '');
    const hit = read(raw);
    if (!hit) return { text: raw.trim(), swarm: null, panel: null, command: null, action: null };
    const c = hit.command;
    if (c.kind === 'swarm') {
      const s = swarmArgs(hit.args);
      return { text: s.text, swarm: s.n, panel: null, command: c.name, action: null, ...(s.split ? { swarmSplit: s.split } : {}), ...(s.note ? { swarmNote: s.note } : {}), ...(s.scope ? { swarmScope: s.scope } : {}) };
    }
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

    // ---- 逐级选项（2026-12-14 用户：「/model 打出来之后下面应该给出来具体的任务模块」）------------------------------------------
  // 选了命令以后，命令块换成下一级：/model 先选环节再选模型，/effort 先选环节再选档位，/swarm 选几路，/rerun 选怎么重跑，
  // /stop /status /review 选哪一层。next(name, args, { floors }) -> { title, hint, items: [{ value, title, note, send?, at?, on? }] } | null
  //   value: 选中后接在命令后面的字；send: 选了就发；at: 选了就把这句交给那一层（句首写 @，'' 是整个项目）；on: 推荐/默认那一项。
  // 页面（renderer/room.js slashPicker）和手机共用；主进程认同样的字（request-tuning.js parseModel / parseEffort、slash-actions.js）。
  const STAGES = [
    { value: '规划', note: '拟大纲、定路线图' }, { value: '写代码', note: '开发层写模块' }, { value: '检查', note: '独立复核代码和大纲' },
    { value: '实验', note: '研究层改代码、跑训练、写结论' }, { value: '写稿', note: '写作和调研层起草' }, { value: '审稿', note: '专家团整篇审' },
  ];
  const MODELS = [
    { value: 'opus', title: 'Claude Opus', note: '最强，写代码和长推理' }, { value: 'sonnet', title: 'Claude Sonnet', note: '又快又稳，省额度' },
    { value: 'haiku', title: 'Claude Haiku', note: '最快最省，适合杂活' }, { value: 'sol', title: 'Codex Sol', note: 'ChatGPT 写代码主力' },
    { value: 'luna', title: 'Codex Luna', note: 'ChatGPT 轻量档' }, { value: 'astra', title: 'Codex Astra', note: '跨模块规划、调查' },
    { value: 'neon', title: 'Gemini 4 Neon', note: '长上下文，读资料' }, { value: 'hydrogen', title: 'Gemini 4 Hydrogen', note: '快，谷歌免费档' },
    { value: 'deepseek', title: 'DeepSeek V4.1 Flash', note: '按量付费，便宜' }, { value: 'glm', title: '智谱 GLM-5.3', note: '按量付费' },
    { value: 'kimi', title: 'Kimi', note: '用 Kimi 自己的默认模型' }, { value: 'grok', title: 'Grok', note: '用 Grok 自己的默认模型' },
  ];
  const LEVELS = [
    { value: 'low', title: 'low', note: '少想点，快、省额度' }, { value: 'medium', title: 'medium', note: '一般' },
    { value: 'high', title: 'high', note: '多想一会儿' }, { value: 'xhigh', title: 'xhigh', note: '想得最久，最费额度' },
  ];
  const STAGE_SET = new Set(STAGES.map(x => x.value));
  const MODEL_SET = new Set(MODELS.map(x => x.value));
  const LEVEL_SET = new Set(LEVELS.map(x => x.value));
  const ON_HAND = { value: '', title: '就管手上那条', note: '不接需求：这层（或项目里）最新那条在做的', send: true };
  const FLOOR_KINDS = { review: ['build', 'writing'] };
  // The steps of the floor the sentence goes to (@ at the start), else of every floor, that /model /effort can name on their own
  // (floor-steps.js parts: [{ value: '模块2', title, note, check? }]). Picked from another floor, the sentence goes there (at).
  function partsFor(floors, at) {
    const mine = (floors || []).find(f => f && at && f.token === at);
    const list = mine ? [mine] : (floors || []);
    const out = [];
    for (const f of list) for (const p of (f && Array.isArray(f.parts) ? f.parts : []).slice(0, 40)) {
      if (!p || !p.value || !partWord(p.value)) continue;
      out.push({ value: p.value, title: p.title || p.value, note: (mine || list.length < 2 ? '' : f.label + ' · ') + (p.note || ''), part: true,
        ...(p.check ? { check: true } : {}), ...(mine ? {} : { at: f.token }), template: f.template });
    }
    return out.slice(0, 40);
  }
  const SIDES = [{ value: '编写', title: '写的那一半', note: '写代码或起草', on: true }, { value: '检查', title: '查的那一半', note: '独立复核这一块' }];
  function next(name, args, { floors = [], at = '' } = {}) {
    const raw = String(args || '');
    const done = raw.trim() ? raw.trim().split(/\s+/) : [];
    const typing = /\s$/.test(raw) || !raw ? '' : done.pop();   // the word being typed filters the list
    const pickFrom = (title, list, hint = '') => {
      const q = typing.toLowerCase();
      const items = list.filter(x => !q || String(x.value).toLowerCase().includes(q) || String(x.title || x.value).toLowerCase().includes(q));
      return items.length ? { title, hint, items } : null;
    };
    // 「/model 模块2 [检查] opus」「/effort 第3章 high」: a step of its own, then (for a module or chapter) which half, then the model / level
    const partFlow = (list, title) => {
      if (!done.length || !partWord(done[0])) return undefined;
      const p = partWord(done[0]);
      const side = p.kind !== 'step' && done[1] && (SIDE_CHECK.test(done[1]) || SIDE_WRITE.test(done[1])) ? 1 : 0;
      if (done.length === 1 && p.kind !== 'step') return pickFrom('这一块的哪一半', [...SIDES, ...list.map(x => ({ ...x, note: '（写的那一半）' + (x.note || '') }))]);
      if (done.length === 1 + side) return pickFrom(title, list);
      const set = new Set(list.map(x => x.value));
      if (done.length === 2 + side && set.has(done[1 + side])) return typing ? null : { title: '回车发出，管这一层手上那条', hint: '回车发出', items: [ON_HAND] };
      return null;
    };
    if (name === 'model') {
      const flow = partFlow(MODELS, '换成哪个模型');
      if (flow !== undefined) return flow;
      if (!done.length) { const own = partsFor(floors, at); return pickFrom(own.length ? '用在哪一环，或具体哪一步' : '用在哪一环', [{ value: '全部', title: '全部环节', note: '检查和审稿仍由另一家把关', on: true },
        ...STAGES.map(x => ({ ...x, title: x.value })), ...own]); }
      const stageFirst = done[0] === '全部' || STAGE_SET.has(done[0]);
      if (stageFirst && done.length === 1) return pickFrom('换成哪个模型', MODELS);
      if ((stageFirst && done.length === 2 && MODEL_SET.has(done[1])) || (!stageFirst && done.length === 1 && MODEL_SET.has(done[0])))
        return typing ? null : { title: '接着写要做的事，或者', hint: '回车发出', items: [ON_HAND] };
      return null;
    }
    if (name === 'effort') {
      const flow = partFlow(LEVELS, '多想点还是少想点');
      if (flow !== undefined) return flow;
      if (!done.length) { const own = partsFor(floors, at); return pickFrom(own.length ? '用在哪一环，或具体哪一步' : '用在哪一环', [{ value: '默认', title: '最费脑那一环', note: '开发写代码、研究做实验、写作写稿', on: true },
        ...STAGES.map(x => ({ ...x, title: x.value })), ...own]); }
      if (done.length === 1 && (done[0] === '默认' || STAGE_SET.has(done[0]))) return pickFrom('多想点还是少想点', LEVELS);
      if (done.length === 2 && LEVEL_SET.has(done[1])) return typing ? null : { title: '接着写要做的事，或者', hint: '回车发出', items: [ON_HAND] };
      return null;
    }
    if (name === 'swarm') {
      // 「/swarm off」 with several swarms (one per 实验方向 or piece of work, each with its own 协调者): which one stops (swarm.js offPick)
      if (done.length === 1 && SWARM_OFF.test(done[0])) {
        const mine = (floors || []).find(f => f && at && f.token === at);
        const list = (mine ? [mine] : (floors || [])).flatMap(f => (Array.isArray(f?.swarms) ? f.swarms : []).filter(x => x && x.title)
          .map(x => ({ value: x.title.replace(/\s+/g, '').slice(0, 16), title: x.title, note: (mine ? '' : f.label + ' · ') + (x.n ? x.n + ' 路' : '') + (x.scope ? ' · ' + x.scope : ''), send: true })));
        if (list.length < 2) return typing ? null : { title: '回车发出', hint: '回车发出', items: [{ value: '', title: list.length ? '停掉「' + list[0].title + '」' : '改回一件一件做', send: true, on: true }] };
        return pickFrom('停哪一个蜂群', [...list, { value: '全部', title: '全部停', note: list.length + ' 个都改回一件一件做', send: true }]);
      }
      if (!done.length) return pickFrom('几路同时干', [2, 3, 4, 5, 6].map(n => ({ value: String(n), title: n + ' 路', note: n === SWARM_DEFAULT ? '默认' : n === SWARM_MAX ? '最多' : '',
        on: n === SWARM_DEFAULT })).concat([{ value: 'off', title: '停掉蜂群', note: '改回一件一件做；有几个蜂群时再选停哪一个' }]), '选完再挑并行哪一步');
      if (done.length === 1 && /^\d{1,2}$/.test(done[0])) {
        // the floor the sentence goes to decides which step is recommended
        const here = (floors || []).find(f => f && at && f.token === at);
        const rec = { build: '多模块', writing: '分章', survey: '分章', research: '多种子' }[here?.template] || '全部';
        return pickFrom('并行哪一步', SWARM_SCOPES.map(x => ({ value: x.value, title: x.title, note: x.note, on: x.value === rec })), '选完接着写要做的事');
      }
      if (done.length === 2 && /^\d{1,2}$/.test(done[0]) && SWARM_SCOPES.some(x => x.value === done[1]))
        return typing ? null : { title: '接着写要做的事，或者', hint: '回车发出', items: [{ ...ON_HAND, note: '不接要做的事：这层（或项目里）最新那条在做的' }] };
      return null;
    }
    if (name === 'rerun') {
      if (done.length) return null;
      return pickFrom('怎么重跑', [{ value: '', title: '看情况', note: '卡住就重跑那一步，跑完了就换种子复现', send: true, on: true },
        { value: '换种子', title: '换种子复现', note: '代码和设置不动，换个没用过的随机种子', send: true },
        { value: '卡住的那步', title: '重跑卡住的那步', note: '只重跑卡住的那一步', send: true }]);
    }
    if (['stop', 'status', 'review'].includes(name)) {
      if (done.length) return null;
      const kinds = FLOOR_KINDS[name];
      const list = (floors || []).filter(f => f && f.token && (!kinds || kinds.includes(f.template)));
      const whole = { value: '', at: '', title: name === 'review' ? '自动挑' : '整个项目', send: true, on: true,
        note: { stop: '停这个项目里在跑的所有活', status: '每一层都说一句', review: '有论文先审论文，没有就查代码' }[name] };
      return pickFrom(name === 'stop' ? '叫停哪一层' : name === 'status' ? '看哪一层' : '审哪一层',
        [whole, ...list.map(f => ({ value: '', at: f.token, title: f.label, note: f.note || '', send: true, template: f.template }))]);
    }
    return null;
  }

  // The commands a client can offer: the phone has no board, so panel commands are left out there.
  const offered = (query, { panels = true } = {}) => match(query).filter(c => panels || c.kind !== 'panel');

  const api = { COMMANDS, SWARM_DEFAULT, SWARM_MAX, SWARM_SCOPES, STAGES, MODELS, LEVELS, RESEARCH_STEPS, SIDE_CHECK, SIDE_WRITE,
    partWord, read, swarmArgs, expand, match, offered, next };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SlashCommands = api;
})(typeof window !== 'undefined' ? window : globalThis);

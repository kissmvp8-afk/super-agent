'use strict';
// 「/」命令（2026-12-14 用户：「就模仿反重力吧，输入/的时候弹出很多命令块，我们也搞一个英文名」；
// 2026-12-15 精细化分化重构：6 大功能域 × 两级子命令树 + 8 档细化环节 + 上下文置顶 + 中英文别名检索）。
// 聊天室输入框打 / 弹出分组命令块（renderer/room.js slashPicker），主进程和手机发来的话也认同一份（main.js coordinatorTurn 先 expand）。
//   · 调研与文献：/survey（含 new/frame/verify/cite/depth/gemini）、/research
//   · 立项与实验：/topic、/exp（含 seed/retry/ablation/mock-review/power/record/direction/joint/pivot/end）、/rerun、/machine
//   · 写作与审稿：/paper（含 revise/format/blind/review/checklist/disclosure/evidence）、/rebuttal、/submit
//   · 导出与同步：/export（含 brief/pdf/zip/repro/prisma/prereg/obsidian）、/report
//   · 模型与编排：/model、/effort、/swarm、/plan、/review、/stop、/resume、/snooze、/pr
//   · 状态与协作：/status、/floor、/memory、/remember、/mode、/watch、/easy、/full、/help
//   · 视图与设置（仅电脑端）：/board、/pin、/building、/team、/experts、/inventory、/ai、/settings
// 两端共用：页面用 window.SlashCommands，主进程 require。
(function (root) {
  const SWARM_DEFAULT = 3, SWARM_MAX = 6;
  const GROUPS = Object.freeze([
    { id: 'survey', title: '调研与文献' },
    { id: 'research', title: '立项与实验' },
    { id: 'writing', title: '写作与审稿' },
    { id: 'export', title: '导出与同步' },
    { id: 'run', title: '模型与编排' },
    { id: 'workspace', title: '状态与协作' },
    { id: 'view', title: '视图与设置' },
  ]);

  // kind: swarm | say | lead | panel | action
  // go: true 的命令选定子项或直接发即可执行；desktopOnly: true 在手机端过滤，避免假执行
  const COMMANDS = [
    // ---- 模型与编排 (run) ----
    { name: 'swarm', kind: 'swarm', group: 'run', title: '子代理同时干', hint: '/swarm 4 把论文写完',
      keywords: '并行 多路 子代理 多种子 分章 parallel batch',
      note: '几个子代理分头做同一件事：写作分章、研究多种子、开发多模块。默认 3 路，最多 6 路' },
    { name: 'model', kind: 'action', group: 'run', title: '指定模型', hint: '/model 写稿 opus',
      keywords: '模型 切换 opus sonnet haiku sol luna astra neon hydrogen deepseek glm kimi grok reset',
      note: '按 8 个精细环节或整条需求换模型；检查、挑毛病和审稿默认保持独立 AI' },
    { name: 'effort', kind: 'action', group: 'run', title: '思考强度', hint: '/effort 挑毛病 xhigh',
      keywords: '强度 思考 推理 low medium high xhigh reset',
      note: '按环节调思考强度：low · medium · high · xhigh · reset' },
    { name: 'plan', kind: 'action', group: 'run', title: '只出方案', hint: '/plan 给项目加登录',
      keywords: '方案 大纲 路线图 规划 先看 outline roadmap',
      note: '全楼层生效：先出大纲、调研判断或实验路线图等你确认，不自动开工' },
    { name: 'review', kind: 'action', group: 'run', go: true, title: '再审一遍', hint: '/review',
      floors: ['writing', 'research', 'build'], keywords: '审稿 预审 查代码 复核 专家团 mock-review',
      note: '写作层请 6 席专家团整篇审，研究层跑立项预审，开发层叫另一家 AI 查代码' },
    { name: 'stop', kind: 'action', group: 'run', go: true, title: '叫停', hint: '@2F研究层 /stop',
      keywords: '停止 暂停 取消 cancel pause abort',
      note: '叫停在跑的实验、文稿、大纲规划、审稿或开发任务；做过的都留着' },
    { name: 'resume', kind: 'action', group: 'run', go: true, title: '继续做', hint: '@2F研究层 /resume',
      keywords: '恢复 继续 重启 continue start',
      note: '恢复暂停或停下的研究层、调研/写作层或开发层任务' },
    { name: 'snooze', kind: 'action', group: 'run', title: '暂缓处理', hint: '/snooze 3',
      keywords: '暂缓 延后 稍后 放几天 defer later',
      note: '把当前需求先放几天再提醒，或 /snooze off 取消暂缓' },
    { name: 'pr', kind: 'action', group: 'run', floors: ['build'], title: 'GitHub PR', hint: '/pr status',
      keywords: 'github pull request 合并 分支 提交 merge',
      note: '查看或推进开发层 GitHub 分支与 PR 状态（status / feedback / create）' },

    // ---- 调研与文献 (survey) ----
    { name: 'survey', kind: 'action', group: 'survey', floors: ['survey'], title: '调研与文献', hint: '/survey verify 10.1145/...',
      keywords: '文献 调研 构题 核验 doi issn 撤稿 补文献 prisma 深度 gemini framing cite verify depth',
      note: '细分调研动作：new 新建 · frame 构题 · verify 核验 DOI · cite 补文献单 · depth 深度 · gemini' },
    { name: 'research', kind: 'action', group: 'survey', floors: ['survey'], title: '先查资料', hint: '/research 选哪个向量数据库',
      keywords: '调研 查资料 文献综述 survey literature',
      note: '快捷建一条调研层任务（等同 /survey new），带出处交结论' },

    // ---- 立项与实验 (research) ----
    { name: 'topic', kind: 'lead', group: 'research', floors: ['survey', 'research'], say: '研究课题：', title: '开研究课题', hint: '/topic 让 tita 刹车更稳',
      keywords: '课题 立项 三层 流水线 research pipeline',
      note: '自动排好调研、研究、写作三层科研流水线' },
    { name: 'exp', kind: 'action', group: 'research', floors: ['research'], title: '实验控制', hint: '/exp ablation',
      keywords: '实验 研究 消融 复现 种子 重试 预审 功效 录数据 新方向 联合 转向 结束 ablation seed retry mock-review power record direction joint pivot end',
      note: '细分研究层动作：seed 换种子 · retry 重试 · ablation 消融 · mock-review 预审 · power · record · direction · pivot · end' },
    { name: 'rerun', kind: 'action', group: 'research', floors: ['research'], go: true, title: '重跑实验', hint: '/rerun 换种子',
      keywords: '重跑 复现 换种子 卡住 seed retry reproduce',
      note: '研究层快捷重跑：卡住就重试（含路线图），跑完（含已达标）可换新种子复现' },
    { name: 'machine', kind: 'action', group: 'research', floors: ['research'], go: true, title: '训练机与槽位', hint: '/machine status',
      keywords: 'gpu 机器 算力 槽位 排队 ssh slurm autodl check slots approve',
      note: '查看训练机连通性、GPU 槽位占用与排队（status / check / approve）' },

    // ---- 写作与审稿 (writing) ----
    { name: 'paper', kind: 'action', group: 'writing', floors: ['writing'], title: '论文写作', hint: '/paper revise 实验 补充误差分析',
      keywords: '论文 写作 重写 单章 模板 期刊 双盲 匿名 审稿 清单 披露 证据 revise format blind review checklist disclosure evidence ieee neurips icml iclr cvpr',
      note: '细分写作层动作：revise 单章重写 · format 换模板 · blind 双盲 · review 专家团 · checklist 清单 · disclosure 披露 · evidence 证据' },
    { name: 'rebuttal', kind: 'action', group: 'writing', floors: ['writing'], title: '审稿返修', hint: '/rebuttal status',
      keywords: '返修 审稿意见 回复信 派单 diff plan status route letter',
      note: '审稿意见拆解与返修闭环：plan 拆解 · status 进度 · route 续派补单 · letter 回复信 · diff 对照' },
    { name: 'submit', kind: 'action', group: 'writing', floors: ['writing'], title: '投稿准备', hint: '/submit audit 1234-5678',
      keywords: '投稿 拟刊 核查 期刊 投稿信 拒稿 分诊 清样 audit cover triage galley doaj issn',
      note: '投稿工具链：audit 拟刊核查 · cover 投稿信 · triage 拒稿分诊 · galley 清样清单' },

    // ---- 导出与同步 (export) ----
    { name: 'export', kind: 'action', group: 'export', floors: ['writing', 'research', 'survey'], title: '导出与同步', hint: '/export repro',
      keywords: '导出 同步 简报 pdf latex zip 可复现 匿名 prisma prereg 预注册 obsidian brief repro',
      note: '按格式导出科研制品：brief 简报 · pdf · zip 投稿包 · repro 可复现包 · prisma · prereg 预注册 · obsidian' },
    { name: 'report', kind: 'action', group: 'export', go: true, title: '导出进展页', hint: '/report',
      keywords: '进展页 简报 html 汇报 brief',
      note: '主进程直接导出 HTML 研究进展页（电脑与手机端均可真实执行）' },

    // ---- 状态与协作 (workspace) ----
    { name: 'status', kind: 'action', group: 'workspace', go: true, title: '状态与下钻', hint: '/status pending',
      keywords: '进度 状态 待处理 递单 费用 账单 额度 幕后 pending tickets cost quota backstage eta',
      note: '各层进度与预计交付，支持下钻：pending 待拍板 · tickets 递单 · cost 费用 · quota 额度 · backstage 幕后' },
    { name: 'floor', kind: 'lead', group: 'workspace', say: '加一层：', title: '加一层', hint: '/floor 研究层 跑消融实验',
      keywords: '楼层 加层 调研层 研究层 写作层 开发层 运营层 add floor',
      note: '给这栋楼加一层：先选层类型，再写这一层要做的目标' },
    { name: 'memory', kind: 'action', group: 'workspace', title: '记忆与规矩', hint: '/memory rule 结论必须标出处',
      keywords: '记忆 偏好 决策 团队规矩 习惯 忘记 remember rule list forget',
      note: '管理项目决策与团队规矩：add 记项目决策 · rule 记团队规矩 · list 查看 · forget 忘掉' },
    { name: 'remember', kind: 'action', group: 'workspace', title: '记住偏好', hint: '/remember 注释一律用中文',
      keywords: '记住 偏好 决策 memory',
      note: '快捷写入一条项目决策记忆（等同 /memory add）' },
    { name: 'mode', kind: 'action', group: 'workspace', title: '托管与节奏', hint: '/mode notify action',
      keywords: '托管 模式 通知 汇报 专业模式 建议 watch easy full notify brief detailed propose pro',
      note: '细调协作节奏：watch/easy/full 托管 · notify 通知 · brief/detailed 汇报 · propose 先列建议 · pro 专业模式' },
    { name: 'watch', kind: 'say', group: 'workspace', say: '我盯着', title: '我盯着', keywords: '托管 确认', note: '每一步都等你确认' },
    { name: 'easy', kind: 'say', group: 'workspace', say: '省心托管', title: '省心托管', keywords: '托管 省心', note: '小事 AI 自己定，大事问你' },
    { name: 'full', kind: 'say', group: 'workspace', say: '全交给 AI', title: '全交给 AI', keywords: '托管 自动', note: '除了花钱，都让 AI 定' },
    { name: 'help', kind: 'action', group: 'workspace', go: true, title: '命令帮助', hint: '/help research',
      keywords: '帮助 清单 用法 说明 docs commands',
      note: '列出当前楼层最常用的 / 命令与子命令示例' },

    // ---- 视图与设置 (view, desktopOnly) ----
    { name: 'pin', kind: 'panel', group: 'view', desktopOnly: true, title: '钉到白板', keywords: '白板 固定 收藏', note: '把聊天室里最近一条回答钉到白板' },
    { name: 'board', kind: 'panel', group: 'view', desktopOnly: true, title: '白板', keywords: '白板 卡片 画布', note: '打开现场白板，钉过的卡片都在上面' },
    { name: 'building', kind: 'say', group: 'view', desktopOnly: true, say: '看看整栋楼', title: '整栋楼', keywords: '楼层 侧边栏', note: '展开这栋楼的每一层' },
    { name: 'team', kind: 'say', group: 'view', desktopOnly: true, say: '看看团队', title: '我的团队', keywords: '团队 成员', note: '谁在哪层、用哪家 AI' },
    { name: 'experts', kind: 'say', group: 'view', desktopOnly: true, say: '专家席', title: '专家公寓', keywords: '专家 角色 公共库', note: '请专家、看专家席' },
    { name: 'inventory', kind: 'say', group: 'view', desktopOnly: true, say: '盘点进度', title: '盘点进度', keywords: '接手 盘点 已有代码', note: '接手已有的代码和进度' },
    { name: 'ai', kind: 'say', group: 'view', desktopOnly: true, say: '打开AI助手', title: '连接 AI', keywords: '登录 模型 账号', note: '登录、连接各家 AI' },
    { name: 'settings', kind: 'say', group: 'view', desktopOnly: true, say: '打开设置', title: '设置', keywords: '配置 预算 派活', note: '花钱上限、派活方式' },
  ];
  const byName = new Map(COMMANDS.map(c => [c.name, c]));
  const CHAINABLE = new Set(['model', 'effort', 'plan']);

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
    const status = /^(?:status|状态|查看)(?:\s+|$)([\s\S]*)$/i.exec(args);
    if (status) return { n: null, status: true, text: status[1].trim(), note: null };
    const off = /^(?:off|关|关掉|关闭|停|停掉|取消|0|1)(?:\s*(?:路|个))?(?:\s+|$)([\s\S]*)$/i.exec(args);
    if (off) return { n: 0, text: off[1].trim(), note: null };
    const m = /^(\d{1,2})(?:\s*(?:路|个|x|×))?(?:\s+|$)([\s\S]*)$/i.exec(args);
    if (!m) return { n: SWARM_DEFAULT, text: args, note: null };
    const asked = Number(m[1]);
    return { n: Math.min(SWARM_MAX, asked), text: m[2].trim(), note: asked > SWARM_MAX ? '最多 ' + SWARM_MAX + ' 路，按 ' + SWARM_MAX + ' 路做' : null };
  }

  // Extract a single prefix modifier (/model [stage] <val>, /effort [stage] <val>, /plan) when chained before another /command.
  function splitChainedModifier(name, args) {
    if (name === 'plan') {
      const m = /^([/／][A-Za-z]+[\s\S]*)$/.exec(args);
      return m ? { modArgs: '', rest: m[1] } : null;
    }
    const idx = args.search(/\s+[/／][A-Za-z]+(?=\s|$)/);
    if (idx <= 0) return null;
    const head = args.slice(0, idx).trim();
    const tail = args.slice(idx).trim();
    if (!head || head.split(/\s+/).length > 2) return null;
    return read(tail) ? { modArgs: head, rest: tail } : null;
  }

  // What the main process does with a sentence: { text, swarm: n | null, panel: name | null, command: name | null, action: name | null }.
  // Supports chained prefix modifiers like "/model opus /effort high /swarm 3 写论文".
  function expand(text) {
    const raw = String(text || '');
    const hit = read(raw);
    if (!hit) return { text: raw.trim(), swarm: null, panel: null, command: null, action: null };
    const modifiers = [];
    let cur = hit;
    while (cur && CHAINABLE.has(cur.command.name)) {
      const split = splitChainedModifier(cur.command.name, cur.args);
      if (!split) break;
      modifiers.push({ action: cur.command.name, text: split.modArgs });
      cur = read(split.rest);
    }
    const c = cur.command;
    const extra = modifiers.length ? { modifiers } : {};
    if (c.kind === 'swarm') {
      const s = swarmArgs(cur.args);
      if (s.status) return { text: 'status', swarm: null, panel: null, command: c.name, action: 'swarm-status', ...extra };
      return { text: s.text, swarm: s.n, panel: null, command: c.name, action: null, ...(s.note ? { swarmNote: s.note } : {}), ...extra };
    }
    if (c.kind === 'lead') return { text: c.say + cur.args, swarm: null, panel: null, command: c.name, action: null, ...extra };
    if (c.kind === 'say') return { text: c.say, swarm: null, panel: null, command: c.name, action: null, ...extra };
    if (c.kind === 'action') return { text: cur.args, swarm: null, panel: null, command: c.name, action: c.name, ...extra };
    return { text: cur.args, swarm: null, panel: c.name, command: c.name, action: null, ...extra };
  }

  // The blocks the picker shows for what is typed after /: names starting with it first, then names, titles, or keywords containing it.
  function match(query) {
    const q = String(query || '').trim().toLowerCase();
    if (!q) return COMMANDS.slice();
    const starts = COMMANDS.filter(c => c.name.startsWith(q));
    const mid = COMMANDS.filter(c => !starts.includes(c) && (c.name.includes(q) || c.title.toLowerCase().includes(q)));
    const kw = COMMANDS.filter(c => !starts.includes(c) && !mid.includes(c) && String(c.keywords || '').toLowerCase().includes(q));
    return [...starts, ...mid, ...kw];
  }

  // ---- 逐级选项：8 细化环节 + 动态模型目录 + 6 域二级子命令树 ----
  const STAGES = [
    { value: '规划', note: '拟大纲、定研究路线图、方向转向' },
    { value: '精读', note: '调研层检索规划、批量读论文与提炼' },
    { value: '写代码', note: '开发层写模块、研究层改实验代码' },
    { value: '检查', note: '独立复核代码、单章核稿与文献依据核对' },
    { value: '实验', note: '研究层跑实验分析、出结论与选方案' },
    { value: '挑毛病', note: '研究层独立质疑实验结论与统计漏洞' },
    { value: '写稿', note: '写作层分章起草、调研层出结论' },
    { value: '审稿', note: '6 席专家团整篇模拟审稿、立项预审与返修' },
  ];
  const MODELS = [
    { value: 'opus', provider: 'claude', title: 'Claude Opus', note: '最强，写代码、论文与长推理' },
    { value: 'sonnet', provider: 'claude', title: 'Claude Sonnet', note: '又快又稳，省额度' },
    { value: 'haiku', provider: 'claude', title: 'Claude Haiku', note: '最快最省，适合批量读文献' },
    { value: 'sol', provider: 'codex', title: 'Codex Sol', note: 'ChatGPT 写代码与实验主力' },
    { value: 'luna', provider: 'codex', title: 'Codex Luna', note: 'ChatGPT 轻量档' },
    { value: 'astra', provider: 'codex', title: 'Codex Astra', note: '跨模块规划、调查与深推理' },
    { value: 'neon', provider: 'antigravity', title: 'Gemini 4 Neon', note: '长上下文，读论文与整篇审稿' },
    { value: 'hydrogen', provider: 'antigravity', title: 'Gemini 4 Hydrogen', note: '快，谷歌免费档' },
    { value: 'deepseek', provider: 'deepseek', title: 'DeepSeek V4.1 Flash', note: '按量付费，便宜' },
    { value: 'glm', provider: 'glm', title: '智谱 GLM-5.4', note: '按量付费，强推理档' },
    { value: 'glm-flash', provider: 'glm', title: '智谱 GLM-5.3 Flash', note: '按量付费，便宜快档' },
    { value: 'kimi', provider: 'kimi', title: 'Kimi', note: '用 Kimi 自己的默认模型' },
    { value: 'grok', provider: 'grok', title: 'Grok', note: '用 Grok 自己的默认模型' },
    { value: 'reset', provider: null, title: '恢复默认', note: '清除当前需求的模型覆写', send: true },
  ];
  const LEVELS = [
    { value: 'low', title: 'low', note: '少想点，快、省额度' },
    { value: 'medium', title: 'medium', note: '一般' },
    { value: 'high', title: 'high', note: '多想一会儿' },
    { value: 'xhigh', title: 'xhigh', note: '想得最久，最费额度' },
    { value: 'reset', title: '恢复默认', note: '清除当前需求的强度覆写', send: true },
  ];
  const STAGE_SET = new Set(STAGES.map(x => x.value));
  const MODEL_SET = new Set(MODELS.filter(x => x.value !== 'reset').map(x => x.value));
  const LEVEL_SET = new Set(LEVELS.filter(x => x.value !== 'reset').map(x => x.value));
  const ON_HAND = { value: '', title: '就管手上那条', note: '不接需求：这层（或项目里）最新那条在做的', send: true };
  const FLOOR_KINDS = { review: ['build', 'writing', 'research'] };

  const SUBCOMMANDS = {
    survey: {
      title: '调研与文献动作',
      items: [
        { value: 'new', title: 'new · 新建调研', note: '接主题，交给调研层检索与精读', on: true },
        { value: 'frame', title: 'frame · 构题框架', note: 'PICO / SPIDER / SPICE / PCC / 工程' },
        { value: 'verify', title: 'verify · 核验文献', note: '接 DOI / ISSN 查收录与撤稿状态' },
        { value: 'cite', title: 'cite · 补文献单', note: '接问题或链接，向调研层发起补查' },
        { value: 'depth', title: 'depth · 检索深度', note: '切换 quick / standard / deep' },
        { value: 'gemini', title: 'gemini · 会员深度研究', note: '重试、跳过或查看 Gemini 扩展状态' },
      ],
      second: {
        frame: { title: '选择构题框架', items: ['PICO', 'SPIDER', 'SPICE', 'PCC', '工程'].map((v, i) => ({ value: v, title: v, note: '按该框架整理研究问题与反查词', send: true, on: i === 0 })) },
        depth: { title: '设置调研深度', items: [
          { value: 'quick', title: 'quick · 快速', note: '少篇快查，适合初筛', send: true },
          { value: 'standard', title: 'standard · 标准', note: '常规多库检索与精读', send: true, on: true },
          { value: 'deep', title: 'deep · 深度', note: '广检索 + 全文精读 + 持续追踪', send: true },
        ] },
        gemini: { title: 'Gemini 深度研究操作', items: [
          { value: 'status', title: 'status · 查看状态', note: '查看当前扩展桥接任务', send: true, on: true },
          { value: 'retry', title: 'retry · 重试', note: '重跑当前等待中的会员调研', send: true },
          { value: 'skip', title: 'skip · 跳过', note: '不等扩展，直接用本地多库检索', send: true },
        ] },
      },
    },
    exp: {
      title: '实验与研究控制',
      items: [
        { value: 'seed', title: 'seed · 换种子复现', note: '代码不动，换新随机种子重跑（支持已达标轮次）', send: true, on: true },
        { value: 'retry', title: 'retry · 重试卡住步骤', note: '重试卡住的轮次、路线图或转向交接', send: true },
        { value: 'ablation', title: 'ablation · 启动消融', note: '从获胜轮次发起结构化消融实验', send: true },
        { value: 'mock-review', title: 'mock-review · 立项预审', note: '用目标刊会评分卡预审当前路线图', send: true },
        { value: 'power', title: 'power · 功效与样本量', note: '查看或估算所需样本量与功效', send: true },
        { value: 'record', title: 'record · 线下实测状态', note: '查看问卷/湿实验数据录入进度', send: true },
        { value: 'direction', title: 'direction · 新开方向房', note: '接方向名，同层并行探索新思路' },
        { value: 'joint', title: 'joint · 多方向联合', note: '接方案，联合已有多间方向办公室' },
        { value: 'pivot', title: 'pivot · 停滞转向', note: '触发方向会审或回调研层查新思路', send: true },
        { value: 'end', title: 'end · 冻结结算', note: '按当前最好轮次冻结快照并结束研究层', send: true },
      ],
      second: {
        'mock-review': { title: '选择预审刊会轨道', items: [
          { value: 'neurips', title: 'NeurIPS', note: '机器学习顶会评分卡', send: true, on: true },
          { value: 'iclr-2026', title: 'ICLR', note: '表征学习评分卡', send: true },
          { value: 'cvpr', title: 'CVPR', note: '计算机视觉评分卡', send: true },
          { value: 'ieee-transactions', title: 'IEEE Trans.', note: '工程与控制期刊', send: true },
          { value: 'nature-flagship', title: 'Nature 系', note: '综合顶刊标准', send: true },
          { value: 'scientific-reports', title: 'Scientific Reports', note: '严谨性优先', send: true },
        ] },
      },
    },
    machine: {
      title: '训练机与 GPU 槽位',
      items: [
        { value: 'status', title: 'status · 机器与槽位', note: '列出所有训练机、GPU 占用与排队', send: true, on: true },
        { value: 'check', title: 'check · 探测连通性', note: '检测训练机 SSH/本地环境状态', send: true },
        { value: 'approve', title: 'approve · 租机授权说明', note: '查看待确认的付费训练报价', send: true },
      ],
    },
    paper: {
      title: '论文写作与核查',
      items: [
        { value: 'revise', title: 'revise · 定向重写单章', note: '只重写并独立复核指定章节', on: true },
        { value: 'format', title: 'format · 切换期刊模板', note: '切换 IEEE / NeurIPS / ICML / CVPR 等模板' },
        { value: 'blind', title: 'blind · 双盲匿名', note: '开启或关闭双盲匿名模式（on / off）' },
        { value: 'review', title: 'review · 6 席专家团审稿', note: '统计/领域/复现/因果/伦理/写作 + 责任编辑', send: true },
        { value: 'checklist', title: 'checklist · 报告规范清单', note: '核查 NeurIPS / CONSORT / PRISMA / ARRIVE / REFORMS' },
        { value: 'disclosure', title: 'disclosure · AI 披露台账', note: '刷新并查看论文 AI 使用披露合规状态', send: true },
        { value: 'evidence', title: 'evidence · 证据缺口核对', note: '列出待签字核对的章节与引用状态', send: true },
      ],
      second: {
        format: { title: '选择目标模板', items: ['ieee', 'neurips', 'icml', 'iclr', 'cvpr', 'acm', 'lncs', 'article', 'markdown']
          .map((v, i) => ({ value: v, title: v.toUpperCase(), note: '切换模板并保留章节正文', send: true, on: i === 0 })) },
        blind: { title: '双盲匿名模式', items: [
          { value: 'on', title: 'on · 开启双盲', note: '隐藏作者与单位信息', send: true, on: true },
          { value: 'off', title: 'off · 关闭双盲', note: '显示完整作者署名', send: true },
        ] },
        checklist: { title: '选择报告规范清单', items: [
          { value: 'neurips', title: 'NeurIPS', note: '机器学习论文清单', send: true, on: true },
          { value: 'consort', title: 'CONSORT', note: '随机对照临床试验', send: true },
          { value: 'prisma', title: 'PRISMA', note: '系统综述与 Meta 分析', send: true },
          { value: 'arrive', title: 'ARRIVE', note: '动物实验报告规范', send: true },
          { value: 'reforms', title: 'REFORMS', note: '基于机器学习的科学研究', send: true },
        ] },
      },
    },
    rebuttal: {
      title: '审稿意见与返修闭环',
      items: [
        { value: 'status', title: 'status · 返修进度', note: '查看每条审稿意见与补单完成情况', send: true, on: true },
        { value: 'plan', title: 'plan · 拆解审稿意见', note: '后面粘贴审稿意见全文，自动拆解并派单' },
        { value: 'route', title: 'route · 续派补单', note: '把剩余待补实验/补文献项继续派给下层', send: true },
        { value: 'letter', title: 'letter · 生成回复信', note: '汇总逐条回复生成 Response Letter', send: true },
        { value: 'diff', title: 'diff · 导出对照稿', note: '导出回复信与带改动标记的 marked-diff', send: true },
      ],
    },
    submit: {
      title: '投稿准备与期刊核查',
      items: [
        { value: 'audit', title: 'audit · 拟刊核查', note: '接 ISSN 或刊名，查 DOAJ / Crossref / On Hold', on: true },
        { value: 'cover', title: 'cover · 生成投稿信', note: '按目标期刊生成 Cover Letter', send: true },
        { value: 'triage', title: 'triage · 拒稿分诊', note: '评估改投、级联转投或申诉策略', send: true },
        { value: 'galley', title: 'galley · 清样清单', note: '生成接收后 72 小时校样核查清单', send: true },
      ],
    },
    export: {
      title: '导出科研制品',
      items: [
        { value: 'brief', title: 'brief · HTML 进展页', note: '导出可分享的图文进展简报', send: true, on: true },
        { value: 'pdf', title: 'pdf · 论文 PDF', note: '打开或检查已编译论文 PDF', send: true },
        { value: 'zip', title: 'zip · 投稿工程 ZIP', note: '打包 LaTeX 源文件与图表', send: true },
        { value: 'repro', title: 'repro · 匿名可复现包', note: '打包代码补丁、原始实测与离线验算脚本', send: true },
        { value: 'prisma', title: 'prisma · PRISMA-S 记录', note: '导出调研检索式与纳排审计日志', send: true },
        { value: 'prereg', title: 'prereg · 预注册包', note: '导出 OSF / Stage 1 预注册稿', send: true },
        { value: 'obsidian', title: 'obsidian · 同步笔记库', note: '将定稿与实验记录同步到 Obsidian', send: true },
      ],
    },
    floor: {
      title: '添加哪一种楼层',
      items: [
        { value: '调研层', title: '调研层 (survey)', note: '多库检索、精读论文与构题论证', on: true },
        { value: '研究层', title: '研究层 (research)', note: '实验路线图、训练机与指标验证' },
        { value: '写作层', title: '写作层 (writing)', note: '分章锁稿、专家团审稿与投稿导出' },
        { value: '开发层', title: '开发层 (build)', note: '大纲规划、模块化开发与代码验收' },
        { value: '运营层', title: '运营层 (ops)', note: '定期巡检与例行任务' },
      ],
    },
    memory: {
      title: '项目记忆与团队规矩',
      items: [
        { value: 'add', title: 'add · 记项目决策', note: '仅对当前项目生效', on: true },
        { value: 'rule', title: 'rule · 记团队规矩', note: '跨项目长期生效的写作/研究/代码规矩' },
        { value: 'list', title: 'list · 查看记忆', note: '列出当前项目已记下的决策与规矩', send: true },
        { value: 'forget', title: 'forget · 忘掉条目', note: '接关键词删除对应项目记忆' },
      ],
    },
    mode: {
      title: '调整托管与汇报模式',
      items: [
        { value: 'watch', title: 'watch · 我盯着', note: '每一步都等你确认', send: true },
        { value: 'easy', title: 'easy · 省心托管', note: '小事 AI 自定，大事问你', send: true, on: true },
        { value: 'full', title: 'full · 全交给 AI', note: '除花钱外全自动推进', send: true },
        { value: 'notify', title: 'notify · 通知节奏', note: 'quiet / action / all' },
        { value: 'brief', title: 'brief · 简短汇报', note: '总管回复更精炼', send: true },
        { value: 'detailed', title: 'detailed · 详细汇报', note: '总管回复包含更多过程细节', send: true },
        { value: 'propose', title: 'propose · 先列建议', note: '开工前先出建议清单（on / off）' },
        { value: 'pro', title: 'pro · 专业模式', note: '开启或关闭严格科研/工程规范（on / off）' },
      ],
      second: {
        notify: { title: '设置通知频率', items: [
          { value: 'quiet', title: 'quiet · 安静', note: '尽量不打扰', send: true },
          { value: 'action', title: 'action · 仅拍板', note: '只在等你拿主意时提醒', send: true, on: true },
          { value: 'all', title: 'all · 全部', note: '每步进展都提醒', send: true },
        ] },
        propose: { title: '先列建议再开工', items: [
          { value: 'on', title: 'on · 开启', note: '开工前先列建议等你挑', send: true, on: true },
          { value: 'off', title: 'off · 关闭', note: '直接进入正常流程', send: true },
        ] },
        pro: { title: '专业模式', items: [
          { value: 'on', title: 'on · 开启', note: '严格门禁与证据标准', send: true, on: true },
          { value: 'off', title: 'off · 关闭', note: '常规模式', send: true },
        ] },
      },
    },
    snooze: {
      title: '暂缓当前需求',
      items: [
        { value: '1', title: '放 1 天', note: '明天再提醒', send: true },
        { value: '3', title: '放 3 天', note: '3 天后再提醒', send: true, on: true },
        { value: '7', title: '放 7 天', note: '一周后再提醒', send: true },
        { value: 'off', title: 'off · 取消暂缓', note: '立刻恢复提醒', send: true },
      ],
    },
    pr: {
      title: 'GitHub PR 操作',
      items: [
        { value: 'status', title: 'status · 查看 PR 状态', note: '查看当前分支、PR 链接与改动文件', send: true, on: true },
        { value: 'feedback', title: 'feedback · 拉取评审意见', note: '同步 GitHub PR 上的 Review 评论', send: true },
      ],
    },
    help: {
      title: '按功能域查看命令帮助',
      items: [
        { value: '', title: '全部常用命令', note: '按当前楼层列出最常用命令', send: true, on: true },
        ...GROUPS.filter(g => g.id !== 'view').map(g => ({ value: g.id, title: g.title, note: '查看「' + g.title + '」全部子命令', send: true })),
      ],
    },
  };

  function next(name, args, { floors = [], available = null, rooms = [], chapters = [] } = {}) {
    const raw = String(args || '');
    const done = raw.trim() ? raw.trim().split(/\s+/) : [];
    const typing = /\s$/.test(raw) || !raw ? '' : done.pop();   // the word being typed filters the list
    const pickFrom = (title, list, hint = '') => {
      const q = typing.toLowerCase();
      const items = list.filter(x => !q || String(x.value).toLowerCase().includes(q)
        || String(x.title || x.value).toLowerCase().includes(q)
        || String(x.note || '').toLowerCase().includes(q));
      return items.length ? { title, hint, items } : null;
    };
    const modelItems = () => {
      const avail = Array.isArray(available) && available.length ? new Set(available) : null;
      return MODELS.map(m => {
        if (!avail || !m.provider) return m;
        const ok = avail.includes(m.provider);
        return { ...m, note: (ok ? '已连接 · ' : '未连接 · ') + m.note, on: m.value === 'opus' && ok };
      });
    };
    if (name === 'model') {
      if (!done.length) return pickFrom('用在哪一环', [{ value: '全部', title: '全部环节', note: '检查、挑毛病和审稿仍由另一家把关', on: true },
        ...STAGES.map(x => ({ ...x, title: x.value })), { value: 'reset', title: 'reset · 恢复默认', note: '清除当前需求的模型设定', send: true }]);
      const stageFirst = done[0] === '全部' || STAGE_SET.has(done[0]);
      if (stageFirst && done.length === 1) return pickFrom('换成哪个模型', modelItems());
      if ((stageFirst && done.length === 2 && MODEL_SET.has(done[1])) || (!stageFirst && done.length === 1 && MODEL_SET.has(done[0])))
        return typing ? null : { title: '接着写要做的事，或者', hint: '回车发出', items: [ON_HAND] };
      return null;
    }
    if (name === 'effort') {
      if (!done.length) return pickFrom('用在哪一环', [{ value: '默认', title: '最费脑那一环', note: '开发写代码、研究做实验、调研精读、写作写稿', on: true },
        ...STAGES.map(x => ({ ...x, title: x.value })), { value: 'reset', title: 'reset · 恢复默认', note: '清除当前需求的强度设定', send: true }]);
      const stageFirst = done[0] === '默认' || STAGE_SET.has(done[0]);
      if (stageFirst && done.length === 1) return pickFrom('多想点还是少想点', LEVELS);
      if ((stageFirst && done.length === 2 && LEVEL_SET.has(done[1])) || (!stageFirst && done.length === 1 && LEVEL_SET.has(done[0])))
        return typing ? null : { title: '接着写要做的事，或者', hint: '回车发出', items: [ON_HAND] };
      return null;
    }
    if (name === 'swarm') {
      if (done.length) return null;
      return pickFrom('几路同时干', [
        ...[2, 3, 4, 5, 6].map(n => ({ value: String(n), title: n + ' 路', note: n === SWARM_DEFAULT ? '默认（不接任务则作用于当前层）' : n === SWARM_MAX ? '最多' : '支持直接作用于当前需求', on: n === SWARM_DEFAULT })),
        { value: 'off', title: 'off · 关闭分路', note: '改回一件一件做', send: true },
        { value: 'status', title: 'status · 并行状态', note: '查看正在分路运行的任务', send: true },
      ], '选完可直接回车或接着写要做的事');
    }
    if (name === 'rerun') {
      if (done.length) return null;
      return pickFrom('怎么重跑', [{ value: '', title: '看情况', note: '卡住就重跑那一步，跑完了就换种子复现', send: true, on: true },
        { value: '换种子', title: '换种子复现', note: '代码和设置不动，换个没用过的随机种子（支持已达标）', send: true },
        { value: '卡住的那步', title: '重跑卡住的那步', note: '只重跑卡住的那一步或路线图', send: true }]);
    }
    if (name === 'status') {
      if (done.length) return null;
      const list = (floors || []).filter(f => f && f.token);
      return pickFrom('查看进度或下钻', [
        { value: '', at: '', title: '整个项目', note: '每一层进度、待你处理件数与预计交付', send: true, on: true },
        { value: 'pending', title: 'pending · 待你处理', note: '列出所有等你拍板的事项', send: true },
        { value: 'tickets', title: 'tickets · 跨层递单', note: '查看各层之间在办的补实验/补文献单', send: true },
        { value: 'cost', title: 'cost · 用量与费用', note: '今日/近 7 天调用次数与预估费用', send: true },
        { value: 'quota', title: 'quota · 订阅额度', note: '各家已连接 AI 当前余量', send: true },
        { value: 'backstage', title: 'backstage · 幕后通信', note: '最近跨层与专家通信记录', send: true },
        ...list.map(f => ({ value: '', at: f.token, title: f.label, note: f.note || '', send: true, template: f.template })),
      ]);
    }
    if (['stop', 'resume', 'review'].includes(name)) {
      if (done.length) return null;
      const kinds = FLOOR_KINDS[name];
      const list = (floors || []).filter(f => f && f.token && (!kinds || kinds.includes(f.template)));
      const whole = { value: '', at: '', title: name === 'review' ? '自动挑' : '整个项目', send: true, on: true,
        note: {
          stop: '停这个项目里在跑的所有活（含规划与审稿）',
          resume: '恢复暂停或停下的楼层任务',
          review: '优先审已完稿论文，其次研究层预审或开发层代码',
        }[name] };
      return pickFrom(name === 'stop' ? '叫停哪一层' : name === 'resume' ? '继续哪一层' : '审哪一层',
        [whole, ...list.map(f => ({ value: '', at: f.token, title: f.label, note: f.note || '', send: true, template: f.template }))]);
    }
    const spec = SUBCOMMANDS[name];
    if (spec) {
      if (!done.length) return pickFrom(spec.title, spec.items);
      const sub = done[0].toLowerCase();
      if (done.length === 1 && name === 'paper' && sub === 'revise' && Array.isArray(chapters) && chapters.length) {
        return pickFrom('重写哪一章', chapters.map((ch, idx) => ({ value: String(idx + 1), title: (idx + 1) + '. ' + ch, note: '选完接着写修改要求' })), '选完接着写修改要求');
      }
      if (done.length === 1 && name === 'exp' && ['seed', 'retry', 'ablation', 'end'].includes(sub) && Array.isArray(rooms) && rooms.length > 1) {
        return pickFrom('选择方向办公室', rooms.map((rm, idx) => ({ value: rm.name || String(idx + 1), title: rm.name || ('方向 ' + (idx + 1)), note: rm.note || '', send: true, on: idx === 0 })));
      }
      if (done.length === 1 && spec.second?.[sub]) {
        return pickFrom(spec.second[sub].title, spec.second[sub].items);
      }
      return null;
    }
    return null;
  }

  // The commands a client can offer: filters desktop-only commands on mobile, and prioritizes commands for the active floor when query is empty.
  function offered(query, { panels = true, mobile = false, floorTemplate = null } = {}) {
    const list = match(query).filter(c => {
      if (!panels && c.kind === 'panel') return false;
      if (mobile && (c.desktopOnly || c.kind === 'panel')) return false;
      return true;
    });
    if (!query && floorTemplate) {
      const top = list.filter(c => Array.isArray(c.floors) && c.floors.includes(floorTemplate));
      const rest = list.filter(c => !top.includes(c));
      return [...top, ...rest];
    }
    return list;
  }

  const api = { GROUPS, COMMANDS, SWARM_DEFAULT, SWARM_MAX, STAGES, MODELS, LEVELS, read, swarmArgs, expand, match, offered, next };
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.SlashCommands = api;
})(typeof window !== 'undefined' ? window : globalThis);

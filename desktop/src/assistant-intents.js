'use strict';

// Short sentences said to the project assistant that stand for what used to be buttons on the project page (2026-12-02: the
// user cut about 80% of the buttons; everything else goes through the assistant). Pure: words in, an action out, or null when the
// sentence is an ordinary request or question. The assistant guesses first (a floor kind from the words, a floor from its name or
// number) and asks only when there is nothing to guess from. Steps that cannot be taken back (拆楼, handing more over to the AI)
// come back as offers: the reply carries the button that does it, and the button is the user's yes.

const KINDS = [
  ['survey', /调研|查资料|找资料|文献|读论文|竞品|调查/],
  ['writing', /写作|写论文|论文|写文章|写报告|写稿|文档/],
  ['ops', /运营|运维|例行|定期|每周|每天|每月|巡检|值守/],
  ['research', /研究|实验|训练|调参|跑模型/],
  ['build', /开发|写代码|代码|造东西|做软件|做网站|做app|做应用|编程/i],
];
const FLOOR_WORD = { survey: '调研层', writing: '写作层', research: '研究层', ops: '运营层', build: '开发层' };
const CN = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 十: 10, 十一: 11, 十二: 12 };
const HANDS_ORDER = ['watch', 'easy', 'full'];
const HANDS_NAME = { watch: '我盯着', easy: '省心托管', full: '全交给 AI' };

const tail = '[。！!~～.？?\\s]*$';
const RE = {
  back: new RegExp('^(?:回到?|切回|返回|回去)(?:项目)?(?:助手|总管|大厅)(?:那边|这边)?(?:吧)?' + tail),
  building: new RegExp('^(?:请|帮我)?(?:打开|看看?|展开|显示|看一下)(?:一下)?(?:整栋楼|整栋|大楼|楼的全貌)' + tail),
  buildingHide: new RegExp('^(?:收起|关掉|关闭|隐藏)(?:整栋楼|大楼)' + tail),
  addFloor: /(?:加|盖|添|新增|增加|再加|新建|建|多加|再盖|加高)(?:高)?\s*(?:一|1|个|一个)?\s*(?:层|楼(?!的))|(?:加|盖|添|新增|增加|再加|新建|建|多加)\s*(?:一个|个|一)?\s*(?:调研|研究|写作|开发|运营|运维|例行)(?:层|楼)/,
  removeFloor: /(?:拆掉?|拆了|删掉?|删除|去掉|不要了?)/,
  inventory: /接手(?:已有|现有|之前|原来|原有|目前)?的?(?:进度|代码|项目|工作)|盘点(?:一下)?(?:已有|现有|目前)?的?(?:进度|代码|项目)?$|(?:查看|看看?)接手(?:的)?进度/,
  experts: /^(?:请|帮我)?(?:叫|请|找|喊|加|管理|打开|看看?|换|调整)(?:一下)?(?:一?个|几个|一位|位)?.{0,6}专家(?:来|进来|过来|席|们)?(?:吧)?[。！!]?$|专家(?:席|公寓)|^(?:看看?|打开|去)大堂/,
  office: /(?:看看?|打开|进|去)(?:一下)?(.{0,10}?)(?:的)?办公室/,
  topic: /^(?:请|帮我)?(?:做|开|新建|建|来)?(?:一?个)?研究课题(?:吧)?[:：，,\s]*(.*)$/,
  settings: new RegExp('^(?:请|帮我)?(?:打开|看看?|去)?(?:一下)?(?:设置|花钱上限|预算上限|预算|派活设置|派活和花钱|授权记录)(?:页|页面)?' + tail),
  helpers: new RegExp('^(?:请|帮我)?(?:打开|看看?|去)?(?:一下)?(?:连接|连上|接入|登录)?\\s*(?:AI 助手|AI助手|各家 ?AI|AI)(?:吧)?' + tail, 'i'),
  team: new RegExp('^(?:请|帮我)?(?:打开|看看?|展开|看一下)(?:一下)?(?:我的|你的)?团队' + tail),
  // 过程回放（长卷）：「回放一下」「回放一下登录页」「看看月度报表的过程回放」；「经验回放」是强化学习里的词，不算
  replay: [/^(?:请|帮我|给我)*回放(?:一下|一遍)?(.{0,30}?)(?:的过程|是?怎么做(?:出来)?的)?(?:吧)?$/, /^(?:请|帮我|给我)*(?:打开|看一下|看看?|放|播放)?(?:一下|一遍)?(.{0,30}?)的?过程回放(?:一下|一遍)?(?:吧)?$/, /^(?:请|帮我|给我)*(?:把)?(.{0,30}?)(?:的过程)?回放(?:一下|一遍)(?:吧)?$/],
  exportBrief: /导出.{0,8}进展(?:页|报告)?|(?:做|生成|出)(?:一份|一个)?进展页/,
  full: /全(?:部)?交给\s*AI|全托管|完全托管|全自动|你们自己(?:定|做|看着办)吧?$/i,
  easy: /省心托管|半托管|^托管(?:吧|一下)?[。！!]?$|^(?:开|打开|开启)托管/,
  watch: /我(?:来|自己)?盯着|别托管|不要托管|取消托管|关(?:掉|闭)托管|退出托管|我自己(?:确认|验收)/,
};

function levelOf(text) {
  const m = /([1-9]|1[0-2]|[一二两三四五六七八九十]|十[一二])\s*(?:F|f|楼|层)/.exec(text);
  if (!m) return null;
  return /\d/.test(m[1]) ? Number(m[1]) : CN[m[1]] || null;
}

function kindOf(text) {
  for (const [kind, re] of KINDS) if (re.test(text)) return kind;
  return null;
}

// The floor these words point at: its number (3楼, 3F), its own name, or its kind (研究层). `here` is the floor being talked to.
function floorIn(text, floors, here = null) {
  const real = floors.filter(f => !f.virtual || f.requests?.length);
  if (/这一?层|当前(?:这)?层|这层楼/.test(text) && here) return floors.find(f => f.id === here) || null;
  const level = levelOf(text);
  if (level) return floors.find(f => f.level === level) || null;
  const byName = [...real].sort((a, b) => b.name.length - a.name.length).find(f => f.name && text.includes(f.name));
  if (byName) return byName;
  const kind = kindOf(text);
  if (!kind) return null;
  const same = floors.filter(f => f.template === kind);
  return same.find(f => f.state === 'shell') || same.find(f => f.state === 'active') || same[0] || null;
}

function goalAfter(text) {
  const m = /[:：，,]\s*(?:目标是|要|做|用来)?\s*(.+)$/.exec(text);
  return m ? m[1].trim().slice(0, 300) : '';
}

// ctx: { floors: [{id,name,level,template,state,virtual,requests,seed,dispatched}], here: floor id or null, hands: 'watch'|… }
function parse(text, ctx = {}) {
  const words = String(text || '').trim();
  if (!words || words.length > 80) return null;
  const floors = Array.isArray(ctx.floors) ? ctx.floors : [];
  const here = ctx.here || null;

  if (RE.back.test(words)) return { do: 'floor', floor: null };
  if (RE.buildingHide.test(words)) return { do: 'building', show: false };
  if (RE.building.test(words)) return { do: 'building', show: true };

  const topic = RE.topic.exec(words);
  if (topic) return { do: 'topic', goal: topic[1].trim().slice(0, 300) };

  const head = words.split(/[:：，,]/)[0];   // what comes after the colon is the new floor's goal, not part of the command
  if (RE.addFloor.test(head) && !/模块|功能|按钮|页面/.test(head)) {
    const rawGoal = goalAfter(words);
    const leadMatch = /^([^\s:：，,]{1,12}?)\s+(.+)$/.exec(rawGoal);
    const kindFromHead = kindOf(head);
    const kindFromLead = leadMatch ? kindOf(leadMatch[1]) : (rawGoal && rawGoal.length <= 12 ? kindOf(rawGoal) : null);
    const kind = kindFromHead || kindFromLead || kindOf(words);
    const goal = !kindFromHead && kindFromLead ? (leadMatch ? leadMatch[2].trim() : '') : rawGoal;
    return { do: 'add-floor', template: kind, goal };
  }

  if (RE.removeFloor.test(words) && /层|楼|\dF/i.test(words) && words.length <= 24 && !/模块|文件|代码|需求|功能/.test(words)) {
    const f = floorIn(words, floors, here);
    return { do: 'remove-floor', floor: f ? f.id : null };
  }

  if (RE.inventory.test(words) && words.length <= 24) return { do: 'inventory' };

  const office = RE.office.exec(words);
  if (office && words.length <= 24) {
    const f = floorIn(office[1] || '', floors, here) || floorIn(words, floors, here) || (here && floors.find(x => x.id === here)) || null;
    return { do: 'office', floor: f ? f.id : null };
  }

  if (RE.team.test(words)) return { do: 'team' };
  const said = words.replace(/[。！!~～.？?\s]+$/, '');
  const replay = !/经验回放/.test(said) && said.length <= 40 && RE.replay.map(re => re.exec(said)).find(Boolean);
  if (replay) {
    const which = (replay[1] || '').trim().replace(/^[「“"']|[」”"']$/g, '');
    return /^(?:这条|这个|刚才|上一?[条个]|最近|它)/.test(which) || !which ? { do: 'replay' } : { do: 'replay', goal: which };
  }
  if (RE.experts.test(words) && words.length <= 24) return { do: 'experts' };
  if (RE.exportBrief.test(words) && words.length <= 24) return { do: 'export-brief' };
  if (RE.settings.test(words)) return { do: 'settings' };
  if (RE.helpers.test(words)) return { do: 'helpers' };

  if (words.length <= 24) {
    const level = RE.full.test(words) ? 'full' : RE.watch.test(words) ? 'watch' : RE.easy.test(words) ? 'easy' : null;
    if (level) return { do: 'hands', level };
  }

  // 「去研究层」「跟写作层说」「进 3 楼」: talk to that floor from now on (the floor strip used to do this)
  const enter = /^(?:请|帮我)?(?:去|进|进入|切到|切换到|到|跟|和|找|打开)\s*(.{1,12}?)(?:聊聊|说说|聊|说|对话|看看|那边)?(?:吧)?[。！!]?$/.exec(words);
  if (enter && /层|楼|F$/i.test(enter[1])) {
    const f = floorIn(enter[1], floors, here);
    if (f) return { do: 'floor', floor: f.id };
  }
  return null;
}

// What a parsed action would do, in the words an AI is asked about (heard-first.js): 「猜他是要软件现在就去做这件事：……」
function words(a, floors = []) {
  const f = a.floor && floors.find(x => x.id === a.floor), at = f ? '「' + f.name + '」' : '某一层';
  if (a.do === 'add-floor') return '给项目新加一层' + (a.template ? FLOOR_WORD[a.template] : '') + (a.goal ? '，目标是「' + a.goal.slice(0, 60) + '」' : '');
  if (a.do === 'remove-floor') return '拆掉' + at;
  if (a.do === 'hands') return '把托管程度改成「' + HANDS_NAME[a.level] + '」';
  if (a.do === 'topic') return '开一个研究课题' + (a.goal ? '「' + a.goal.slice(0, 60) + '」' : '') + '，一次盖好调研、研究、写作三层';
  return { floor: '把接下来的话直接交给' + at, inventory: '盘点项目已有的进度', experts: '打开专家席', office: '打开白板看' + at + '每一步是谁在做',
    'export-brief': '导出一份研究进展页' }[a.do] || '';
}

const removable = f => f && f.state === 'shell' && !f.virtual && !f.dispatched && (!f.requests.length || (f.seed && f.requests.length === 1));
const raises = (from, to) => HANDS_ORDER.indexOf(to) > HANDS_ORDER.indexOf(from || 'watch');

// What a stored message may keep of an action (the reply's offer buttons are drawn from it).
const DOES = new Set(['add-floor', 'remove-floor', 'hands', 'floor', 'building', 'inventory', 'experts', 'office', 'topic', 'export-brief', 'settings', 'helpers', 'team', 'replay', 'choose', 'swarm']);
const id = v => typeof v === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(v) ? v : null;
function cleanAction(a, depth = 0) {
  if (!a || typeof a !== 'object' || !DOES.has(a.do)) return null;
  const out = { do: a.do };
  if (a.floor !== undefined) out.floor = id(a.floor);
  if (typeof a.template === 'string' && FLOOR_WORD[a.template]) out.template = a.template;
  if (typeof a.goal === 'string') out.goal = a.goal.slice(0, 300);
  if (typeof a.level === 'string' && HANDS_ORDER.includes(a.level)) out.level = a.level;
  if (typeof a.show === 'boolean') out.show = a.show;
  if (typeof a.label === 'string') out.label = a.label.slice(0, 40);
  if (a.confirm === true) out.confirm = true;
  if (a.auto === true) out.auto = true;
  if (typeof a.done === 'string') out.done = a.done.slice(0, 80);
  // 跟总管说「第三章分头写」时的选择卡（swarm-intent.js）：哪条需求、几路、哪一步、哪一章
  if (a.do === 'swarm') {
    const request = typeof a.request === 'string' && /^[A-Za-z0-9_-]{1,80}$/.test(a.request) ? a.request : null;
    if (!request || !Number.isInteger(a.n) || a.n < 2 || a.n > 6) return null;
    out.request = request;
    out.n = a.n;
    if (['modules', 'chapters', 'forks', 'seeds'].includes(a.scope)) out.scope = a.scope;
    if (typeof a.part === 'string' && a.part.trim()) out.part = a.part.trim().slice(0, 30);
  }
  if (depth === 0 && Array.isArray(a.choices)) out.choices = a.choices.slice(0, 6).map(c => cleanAction(c, 1)).filter(Boolean);
  return out;
}

// 开工前准备 (2026-12-02, user: the assistant asks more, or puts one card with every choice the start needs, so the user picks them
// all at once instead of being asked one by one). What can be guessed is filled in; the card's one button is the user's yes.
const WHY = {
  survey: '先查资料、比较方案，带出处交结论',
  research: '反复做实验、看数字，按门槛判断过没过',
  writing: '按章节写成文，每句话对上证据',
  build: '写代码、跑测试，做出能用的东西',
};
const PAPER_FORMATS = ['none', 'article', 'ieee', 'ral', 'tro', 'icra', 'iros', 'acm', 'neurips', 'icml', 'iclr', 'cvpr', 'lncs', 'markdown'];
function prepFor(text, { floors = [], hands = 'watch', dispatch = 'balanced', budget = null, githubLinked = true } = {}) {
  const words = String(text || '');
  const have = new Set(floors.filter(f => !f.virtual || f.requests?.length).map(f => f.template));
  const want = [];
  const research = /研究|实验|训练|调参|课题/.test(words), paper = /论文|报告|写成文|投稿/.test(words);
  if (/调研|查资料|文献|综述|竞品|对比|选型/.test(words) || (research && paper)) want.push('survey');
  if (research) want.push('research');
  if (paper || /写作|撰写|文章/.test(words)) want.push('writing');
  if (!want.length || /开发|代码|软件|网站|app|应用|功能|页面|做一个|做个/i.test(words)) want.unshift('build');
  // A research ask: whether it ends in a paper is asked, not assumed (2026-12-02, user: 「我想做一项研究」 should bring the question
  // 要不要形成论文, and the 写作层 is built from the answer). Guessed from the words; a literature survey is offered beside it.
  const asksPaper = (research || have.has('research')) && !have.has('writing');
  if (asksPaper && !want.includes('survey') && !have.has('survey')) want.push('survey');
  const guessed = new Set(want.filter(t => t !== 'survey' || !asksPaper || paper || /调研|文献|综述|对比|选型/.test(words)));
  const list = [...new Set(want)].filter(t => !have.has(t) && !(asksPaper && t === 'writing'))
    .map(t => ({ template: t, name: FLOOR_WORD[t], why: WHY[t], on: guessed.has(t) }));
  return { floors: list, hands: HANDS_ORDER.includes(hands) ? hands : 'watch', dispatch, budget: Number.isFinite(budget) ? budget : null,
    ...(asksPaper ? { paper: paper ? (/\bra-?l\b/i.test(words) ? 'ral' : /\bt-?ro\b/i.test(words) ? 'tro' : /icra/i.test(words) ? 'icra' : /iros/i.test(words) ? 'iros' : /ieee/i.test(words) ? 'ieee' : /neurips/i.test(words) ? 'neurips' : 'article') : 'none' } : {}),
    ...(githubLinked ? {} : { github: false }) };
}
function cleanPrep(p) {
  if (!p || typeof p !== 'object') return null;
  return {
    floors: (Array.isArray(p.floors) ? p.floors : []).filter(f => f && FLOOR_WORD[f.template]).slice(0, 5)
      .map(f => ({ template: f.template, name: FLOOR_WORD[f.template], why: WHY[f.template] || '', on: f.on !== false })),
    hands: HANDS_ORDER.includes(p.hands) ? p.hands : 'watch',
    dispatch: ['save', 'balanced', 'quality'].includes(p.dispatch) ? p.dispatch : 'balanced',
    budget: Number.isFinite(p.budget) && p.budget >= 0 ? p.budget : null,
    ...(typeof p.github === 'boolean' ? { github: p.github } : {}),
    ...(typeof p.paper === 'string' && PAPER_FORMATS.includes(p.paper) ? { paper: p.paper } : {}),
    ...(typeof p.done === 'string' ? { done: p.done.slice(0, 200) } : {}),
  };
}

module.exports = { parse, words, cleanAction, prepFor, cleanPrep, PAPER_FORMATS, kindOf, floorIn, levelOf, removable, raises, FLOOR_WORD, HANDS_NAME, HANDS_ORDER };

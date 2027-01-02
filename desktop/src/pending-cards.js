'use strict';
// 待你处理，在项目总管的对话里一张张卡片列出来（2026-12-03 用户：「待我处理的事情项目总管没有以卡片形式输出并给出推荐」）。
// 问「有什么要我处理的」「进度怎么样」时，总管不再只回一段字：它读和「待你处理」看板同一份条目（attention.js districtView），
// 每件事一张卡片：一个问题、两三个选项（每个一句话说选了会怎样）、推荐哪一个和为什么。
// 能当场答的（按推荐先做了的决定、等你验收的模块、研究回头、递单……）卡片上的按钮直接答；要到别处去看的（大纲开工要原生对话框、
// 放进项目、合并、付费）按钮把你带过去。没把握推荐的（会审两边意见不一）不硬推，写明要你判断。

const { cardView } = require('./decision-cards');

const MAX_CARDS = 8;
const words = (value, max) => {
  const chars = Array.from(String(value ?? '').trim());
  return chars.length > max ? chars.slice(0, max - 1).join('') + '…' : chars.join('');
};

// 一句话的要点（2026-12-04 用户：卡片总结不够精炼、太长显示不全又点不开）：去掉括号里的核对提示，取第一句，过长就截断。
// 完整的原文放进卡片的 detail，页面上点「看完整内容」展开。
const CHECK_RE = /[（(]核对提示[:：][^）)]*[）)]/g;
function gist(value, max) {
  const text = String(value ?? '').replace(CHECK_RE, '').replace(/\s+/g, ' ').trim();
  const first = (text.match(/^[\s\S]*?[。；;！!？?](?=\s|$|[^」』”》）)])/) || [text])[0].replace(/[。；;]$/, '');
  return words(first || text, max);
}
const checks = value => (String(value ?? '').match(CHECK_RE) || []).length;
const SHORT_QUESTION = 90;
const TICKET_KIND = { experiment: '补做一次实验', literature: '补查一批文献', data: '找一份数据', check: '核对一份结果' };

// 「有什么要我处理的？」「待我处理的事情」「需要我拍板的有哪些」：问的是等我做的事，不是让总管去做一个这样的页面。
const ASK_RE = /(?:待|等|需要|要)\s*(?:我|你)\s*(?:来|去)?\s*(?:处理|拍板|决定|做决定|验收|确认|看一?下|定)|(?:我|你)\s*(?:要|该|得|需要|还要|还得)\s*(?:处理|拍板|决定|验收|确认|做)\s*(?:什么|哪些|啥|的)|有\s*(?:什么|哪些|啥|几件|几个)\s*(?:事|事情|决定)?\s*(?:要|需要|等|在等|得)\s*(?:我|你)|待办|卡在我这/;
const BUILD_RE = /(?:做一个|做个|加一个|加个|新增|页面|界面|按钮|功能|改成|修复|实现|开发|显示成|列表页|组件|接口)/;
// 要像在问（「……有哪些」「……吗」「列一下……」）或者就是「待我处理的事情」这样一个短语；「等我确认后再开工」是交代，不是问。
const ASKING_RE = /(?:什么|哪些|啥|几件|几个|多少|吗|呢|么|[？?]|列|有没有|看看|看一?下|说说)/;
const PHRASE_RE = /^(?:我的|你的)?(?:待|等|需要)(?:我|你)(?:处理|拍板|决定|验收|确认)的(?:事|事情|东西|决定)?[。！!~～\s]*$|^待办[。！!~～\s]*$/;
function isPendingAsk(text) {
  const input = String(text || '').trim();
  if (!input || input.length > 40 || input.includes('\n') || BUILD_RE.test(input)) return false;
  return ASK_RE.test(input) && (ASKING_RE.test(input) || PHRASE_RE.test(input));
}

// 一句话的选项：label 是按钮上的字，consequence 是选了会怎样，act 是按下去做什么（页面照它去做）。
const opt = (label, consequence, act) => ({ label, consequence, act });
const OPEN = { do: 'open' };
const MEMBER_ASK = 'Gemini 会员报告还没拿到，要跳过它继续查论文吗？';

// 电脑首页和灵动岛上的卡片点一下就办（2026-12-25 用户：「所有问题尽量能让用户在灵动岛就能选择选项，不要再让用户打开软件」）：
// 选项带着要做的事（card-actions.js 按项目去办），「打开看看」只作为另一个选项。手机只有 ON_PHONE 这几种走这里，总管对话里的卡片不走。
// 退回也点一下就行，不用打字；说得更细就选「我自己写」，到软件里写。
const REASONS = ['没做到这一条', '和我想的不一样', '用起来有问题', '样子不好看'];
const raised = limit => { const step = limit >= 200 ? 100 : 50; return Math.ceil(limit * 1.5 / step) * step; };
function directOptions(it, raw) {
  switch (it.kind) {
    case 'outline': {
      const names = (raw?.modules || []).map(m => m?.name).filter(Boolean), version = raw?.outline?.versions;
      if (!Number.isInteger(version)) return null;
      return ['大纲写好了，开工吗？' + (names.length ? '一共 ' + names.length + ' 个模块。' : ''), [
        opt('开工，这条做完为止', '做完前不再问你；删文件、花钱、碰账号仍会单独问。', { do: 'start', scope: 'request', version }),
        opt('开工，这个项目 7 天内不再问', '这 7 天里这个项目的新需求也直接开工。', { do: 'start', scope: 'project', version }),
        opt('先看大纲', '打开软件看大纲，想改再改。', OPEN),
      ], 0, '在软件自己的副本里做，做完放进项目前还会问你。', names.map((n, i) => (i + 1) + '. ' + n).join('\n')];
    }
    case 'finished':
      return ['全部做好了，放进项目吗？', [
        opt('放进项目', '先列出要改哪些文件，你点头就放。', { do: 'apply' }),
        opt('先试一下', '打开软件，跑起来看看再定。', OPEN),
      ], 0, '每个模块都验收过了；原文件会先备份，能退回上一版。'];
    case 'merge':
      return ['改动在 GitHub 上等你合并。', [
        opt('合并', '先列出改了哪些文件，你点头就合并，电脑上跟着更新。', { do: 'merge' }),
        opt('先看改动', '打开软件看这次改了什么。', OPEN),
      ], 0, '每个模块都验收过了；GitHub 上每一版都留着。'];
    case 'paid':
      return it.rent ? ['这一轮训练要花钱，跑吗？', [
        opt('同意，跑这一轮', '只管这一轮，下一轮再单独问你。', { do: 'rent', version: it.rent.version }),
        opt('不花，到此为止', '不再跑新的一轮，用已有的结果收尾。', { do: 'rent', end: true }),
        opt('先看看', '打开这条实验，看结果再定。', OPEN),
      ], null, '', it.rent.words] : null;
    case 'budget':
      if (it.payment) return ['这次调用最多花 ¥' + it.amount + '，同意吗？', [
        opt('同意这一次', '只管这一次，下次再问。', { do: 'pay', id: it.payment, version: it.terms, allow: true }),
        opt('不花', '这一步停下，不花这笔钱。', { do: 'pay', id: it.payment, version: it.terms, allow: false }),
      ], null, '', it.text];
      return it.limit > 0 ? ['本月花钱到上限了（¥' + it.limit + '），加一点吗？', [
        opt('加到 ¥' + raised(it.limit), '到了新的上限再停下问你。', { do: 'limit', amount: raised(it.limit) }),
        opt('去看花销', '打开软件，看钱花在哪再定。', OPEN),
      ], null, '不加的话，要花钱的步骤会一直等着。'] : null;
    case 'roadmap':
      if (it.ethics) return [it.ethics.question, it.ethics.options.map(o => opt(o.label, o.consequence, o.how === 'have' ? OPEN
        : { do: 'ethics', at: it.ethics.at, ...(o.how ? { how: o.how } : { pick: o.pick }) })), it.ethics.recommended, it.ethics.why, it.ethics.detail];
      return it.road ? ['实验路线图写好了，按它开始吗？', [
        opt('按这份路线开始', '从基线做起，每一轮照路线图来。', { do: 'road' }),
        opt('先看路线图', '打开软件，想改再改。', OPEN),
      ], 0, '中途还能改主意、换方向。', it.road] : null;
    case 'project-card': {
      if (!it.intake) return null;
      const go = action => ({ do: 'idea', action, ...it.intake });
      if (it.moveTo) return ['这个新项目像是「' + it.moveTo.name + '」的延续，转过去吗？', [
        opt('转到旧项目', '说过的话和资料一起带过去，接着做。', go('transfer')), opt('继续新建', '当成一个新项目做。', go('stay')),
      ], 0, it.moveTo.reason || ''];
      if (!it.prepared) return ['项目卡还没整理好。', [opt('接着整理', '项目总管再整理一次，之前说的都还在。', go('prepare')), opt('去看看', '打开项目。', OPEN)], 0, ''];
      if (it.ready) return ['项目卡整理好了，开始规划吗？', [opt('确认，开始规划', '照这张卡片出大纲，开工前还会问你。', go('confirm')), opt('先看项目卡', '打开项目看一眼。', OPEN)], 0, '', it.text];
      return [it.missing?.length ? '项目卡还差「' + it.missing.join('」「') + '」。' : it.text || '项目总管有一句话要问你。', [
        opt('你替我定', '项目总管按最合适的定，接着往下走。', go('delegate')), opt('我来说', '打开项目，在对话里说一句。', OPEN),
      ], 0, '定了还能改。', it.missing?.length ? it.text : ''];
    }
    case 'paper-proof':
      return it.identity ? [it.label + '。', [
        opt('核对过了，放行', '这几句保留，论文接着往下写。', { do: 'proof', identity: it.identity }), opt('逐句去看', '打开论文，对着原文看。', OPEN),
      ], null, '软件没能自动核实这几句，要你看过才算数。', (it.issues || []).map(x => '· ' + x).join('\n')] : null;
    case 'ticket':
      if (it.needsMaterial) return ['「' + (it.fromName || '另一层') + '」要一份资料，软件没找到全文。', [
        opt('不等了，先往下做', '按手上已有的材料继续。', { do: 'board', value: { approve: false } }), opt('我来补', '打开软件，贴链接或导入文献。', OPEN),
      ], 0, '手上有这份资料再补，不然不用等。', it.text];
      return it.needsDetail ? ['「' + (it.fromName || '另一层') + '」想请「' + (it.floorName || '这一层') + '」' + (TICKET_KIND[it.ticketKind] || '帮忙做一件事') + '，做到什么程度没说清。', [
        opt('你们看着办', '做到够对方接着往下做为止，结果自动送回去。', { do: 'board', value: { approve: true, detail: '做到够提出这张单子的那一层接着往下做为止，范围和深度你来定，结果写进本层的交付里。' } }),
        opt('不做', '这张单子作废，对方按手上的材料继续。', { do: 'board', value: { approve: false } }),
        opt('我来补一句', '打开软件，写清楚要什么。', OPEN),
      ], 0, '对方要用到这份结果。', it.text] : null;
    case 'gemini-member-report':
      return [MEMBER_ASK, [
        opt('跳过会员报告，继续查论文', '不等 Gemini 了，用论文库和联网检索接着做。', { do: 'member-skip' }),
        opt('去处理', '打开这份调研，看它停在哪，或者把报告导入进来。', OPEN),
      ], 0, '少这一份报告，调研照样能做完。', it.label];
    case 'machine-release':
      return ['训练机上还有 ' + it.left + ' 份模型没取回来。', [
        opt('先取回来', '存到你选的文件夹，取完就能放心释放。', { do: 'fetch', machine: it.machine }), opt('去看看', '打开软件看是哪几份。', OPEN),
      ], 0, '机器释放以后就取不回来了。'];
    case 'model-copy-failed':
      return ['有一份模型没能取回来。', [opt('再取一次', '从训练机重新取。', { do: 'fetch' }), opt('去看看', '打开这条实验。', OPEN)], 0, '', it.text];
    case 'choice':
      return [it.label, (it.options || []).map((o, i) => opt(o.label, o.consequence, { do: 'say', message: it.message, index: i })), it.recommended, it.why];
    default: return null;
  }
}

// 一件待你处理的事 → 一张卡片。it 是看板条目（attention.js），raw 是它那条需求在列表里的样子（找等你验收的那张卡）。
const ON_PHONE = new Set(['finished', 'paid', 'budget']);   // 2026-12-26 用户「红线手机上也要能点」；合并手机上另有自己的确认
function cardFor(it, raw, { direct = false, phone = false } = {}) {
  const base = { id: it.id, kind: it.kind, request: it.request || null, module: Number.isInteger(it.module) ? it.module : null,
    where: [it.floorName, it.request ? words(raw?.text || '', 24) : ''].filter(Boolean).join(' · ') };
  // 问题太长：卡片上只放第一句，全文进 detail（点开看）。自己写好摘要和详情的（detail 给了）不再截。
  const make = (question, options, recommended, why, detail) => {
    const full = String(question ?? '').trim();
    const long = !detail && Array.from(full).length > SHORT_QUESTION;
    const more = [long ? full : '', detail].filter(Boolean).join('\n\n');
    return { ...base, question: long ? gist(full, SHORT_QUESTION) : words(full, 160), options: options.slice(0, 4),
      recommended: Number.isInteger(recommended) && recommended >= 0 && recommended < options.length ? recommended : null, why: words(why, 300),
      ...(more ? { detail: words(more, 3000) } : {}) };
  };
  const now = (direct || (phone && ON_PHONE.has(it.kind))) && !it.trouble ? directOptions(it, raw) : null;
  if (now) return make(...now);
  const ledgerCard = c => {
    const v = cardView(c);
    if (!v) return null;
    return make(v.question, v.options.map((o, i) => opt(o.label, o.consequence, { do: 'answer', card: v.number, choice: i, why: i > 0 })).map(o => (direct && o.act.why ? { ...o, reasons: REASONS } : o)),
      v.recommended, (v.going ? '已经按推荐「' + v.options[v.recommended].label + '」先往下做了，还没放进项目，随时能改。' : '') + v.why);
  };
  // 出错：一张图、一个按钮（trouble-figure.js）；登录、安装这类要在电脑上做的，页面照 trouble.kind 带过去
  if (it.trouble) return { ...make(it.trouble.head, [opt(it.trouble.go, '', { do: 'fix' }), opt('去看看', '', OPEN)], 0, ''), trouble: it.trouble };
  switch (it.kind) {
    case 'decision': {
      const c = (raw?.decisions || []).find(x => x.number === it.card);
      return (c && ledgerCard(c)) || make(it.text || it.label, (it.options || []).map((o, i) =>
        opt(o.label, o.consequence, { do: 'answer', card: it.card, choice: i, why: i > 0 })), it.recommended, '已经按推荐先往下做了，确认一下就行。');
    }
    case 'accepting': {
      const c = Number.isInteger(it.module) && (raw?.decisions || []).find(x => x.module === it.module && x.status === 'waiting');
      const card = c && ledgerCard(c);
      if (card) return card;
      return make(it.label + '：做好了，要你看一眼。', [
        opt('去验收', '打开这个模块，逐条看验收标准，通过或写一句哪里不行退回。', OPEN),
      ], 0, '验收标准里有要你亲眼看或亲手试的，AI 替不了你。');
    }
    case 'failed':
      return make(it.label + '。', [opt('去看失败原因', '打开这个模块，看 AI 卡在哪，再决定重试、换人还是改要求。', OPEN)], 0,
        'AI 自己试过几次没过，先看原因再定下一步最省事。');
    case 'project-card': {   // 项目总管整理的项目卡：在项目对话里补充、确认；这里把人带过去
      const go = (label, consequence) => [opt(label, consequence, OPEN)];
      if (it.moveTo) return make('这个新项目像是「' + it.moveTo.name + '」的延续，转过去还是继续新建？', go('去选一下', '打开项目卡，点「转到旧项目」或「继续新建」。'), 0, it.moveTo.reason || '');
      if (!it.prepared) return make('项目卡还没整理好。', go('让项目总管接着整理', '打开项目，点卡片上的按钮再整理一次，之前说的都还在。'), 0, '项目已经建好，差这一步才能往下走。');
      if (it.ready) return make('项目卡整理好了，确认后就开始规划。', go('去看项目卡并确认', '打开项目卡看一眼，没问题就点确认。'), 0, '照这张卡片规划，看一眼能避免做偏。', it.text);
      if (it.missing?.length) return make('项目卡还差「' + it.missing.join('」「') + '」。', go('去补一句', '打开项目，在对话里说一句就行，也可以让项目总管替你定。'), 0, '补齐后才能开始规划。', it.text);
      return make('项目总管有一句话要问你。', go('去看看', '打开项目，看它问了什么。'), 0, '答了这一句才能往下走。', it.text);
    }
    case 'outline':
      return make('大纲写好了，要不要开工？', [
        opt('去看大纲并开工', '打开大纲，看过后在弹出的确认框里批准，AI 就开始写。', OPEN),
      ], 0, '开工要你在电脑的确认框里亲自批准，这一步不能替你点。');
    case 'finished':
      return make('全部做好了，放进项目吗？', [
        opt('去试一下再放进项目', '打开这条需求，先试一试，没问题再点放进项目（会再问你一次）。', OPEN),
      ], 0, '放进项目文件夹撤不回，先试一下再放更稳。');
    case 'merge':
      return make('GitHub 上的改动等你合并。', [opt('去看改动并合并', '打开这条需求，看过改动后点合并，合并后会同步到电脑上。', OPEN)], 0,
        '合并会改动仓库的主线，要你自己点。');
    case 'pivot':
      if (it.continueOnly) return make(it.label + '。' + (it.text || ''), [opt('先照原样继续', '按原来的实验计划接着做。', { do: 'board', value: false })], 0,
        '会审还没给出完整建议，现在能选的只有照原样继续。');
      return make(it.label + '。' + (it.text || ''), [
        opt('同意回头', '按会审的建议改方向，下一轮按新计划做。', { do: 'board', value: true }),
        opt('先照原样继续', '不改方向，按原计划接着做。', { do: 'board', value: false }),
      ], 0, '会审看了这几轮的数字后建议这样走。');
    case 'choose':   // 等你选下一轮：几条路和推荐都是这一轮的结论里写好的（research.js），和研究页上那几张一样
      if (!it.fork) return make(it.label + '。', [opt('去选下一轮', '打开这条实验线，看完结论再选。', OPEN)], 0, '结论还没列出现成的方案，要你看一眼。');
      return make('这一轮做完了，下一步怎么走？', it.fork.options.map((o, i) =>
        opt(words(o.title, 40), words(o.what, 200), { do: 'choose', value: o.stop ? { end: true } : { pick: i } })),
      it.fork.recommended, it.fork.recommended === null ? '几条路各有取舍，要你判断。' : '分析这一轮结果的 AI 推荐这样走。');
    case 'field-verdict': {
      // 同一层几项调研一起问（attention.js mergeFieldVerdicts）：一张卡、一次决定，每项一句新角度，全文在详情里。
      if (it.requests?.length > 1) {
        const head = String(it.label || '').replace(/[，,]?\s*要继续吗[？?]?$/, '');
        const n = checks(it.detail || it.text);
        return make(head + '。' + (n ? '（有 ' + n + ' 处数字待核对，见详情）' : ''), [
          opt(it.verdict === 'pivot' ? '按新角度继续' : it.verdict === 'mixed' ? '按各自的结论继续' : '还是继续做',
            '这一层 ' + it.requests.length + ' 项调研都按各自评估的结论接着做。', { do: 'board', value: true }),
          opt('先不做了', '这几项调研都停下来，已做的留着。', { do: 'board', value: false }),
        ], 0, '几项调研读的是同一个课题，一起定省得来回跑。', [it.text, it.detail].filter(Boolean).join('\n\n'));
      }
      // 一句结论 + 一句新角度；理由、新角度全文、点评、核对提示都在详情里。
      const reason = it.reason ?? '', suggestion = it.suggestion ?? '';
      const head = String(it.label || '').replace(/[，,]?\s*要继续吗[？?]?$/, '');
      const pivot = it.verdict === 'pivot' && suggestion;
      const n = checks(reason) + checks(suggestion);
      const detail = (reason || suggestion || it.criticNote || it.valueNote) ? [reason && '评估理由：' + reason, suggestion && '新角度：' + suggestion,
        it.criticNote && '点评：' + it.criticNote, it.valueNote && '选题价值评估没过：' + it.valueNote].filter(Boolean).join('\n\n') : (it.text || '');
      const question = head + '。' + (pivot ? '新角度：' + gist(suggestion, 60) + '。' : '') + (n ? '（有 ' + n + ' 处数字待核对，见详情）' : '');
      // 价值评估没过时不替你推荐继续：分低、两家分歧或可能撞车，要你判断
      const valueFailed = Boolean(it.valueNote) && !pivot;
      return make(question, [
        opt(pivot ? '按新角度继续' : '还是继续做', pivot ? '按上面的新角度改题，接着做。' : '按原来的方向接着做。', { do: 'board', value: true }),
        opt('先不做了', '这个课题停下来，已做的留着。', { do: 'board', value: false }),
      ], valueFailed ? null : 0, valueFailed ? gist(it.valueNote, 80) + '。这一项要你判断，我不替你推荐。' : reason ? gist(reason, 80) + '。' : '这是读完论文后评估给出的结论，照它走最省事。', detail);
    }
    case 'paper-left':
      return make(it.label + '。' + (it.text ? '没改好的：' + gist(it.text, 120) : ''), [
        opt('按这些再改一轮', '退回对应的章节改，要补的实验和文献递给下面几层，改完直接交付，不再自动审。', { do: 'board', value: true }),
        opt('就这样，不改了', '论文保持现在这一版，这些意见留在审稿记录里。', { do: 'board', value: false }),
      ], 0, '审稿人认为这几条会影响结论站不站得住，投稿前改掉更稳。', it.text || '');
    case 'review-split':
      return make('这条意见听谁的？' + (it.text ? '「' + it.text + '」' : ''), [
        opt('听 ' + (it.plannerBy || '规划') + ' 的', it.planner ? words(it.planner, 200) : '按写大纲的 AI 的意见改。', { do: 'board', value: 'planner' }),
        opt('听 ' + (it.criticBy || '检查') + ' 的', it.critic ? words(it.critic, 200) : '按挑毛病的 AI 的意见改。', { do: 'board', value: 'critic' }),
      ], null, '两个 AI 意见不一样，各有道理，这条要你判断，我不替你推荐。');
    case 'expert-draft':
      return make(it.label + '。', [
        opt('留下', '放进专家公寓，以后相关的活会请它出场。', { do: 'board', value: true }),
        opt('放弃草稿', '这张草稿删掉，不影响正在做的事。', { do: 'board', value: false }),
      ], 0, 'AI 是照着正在做的活起草的，留下以后用得上，不想要随时能删。');
    case 'ticket':
      if (it.needsDetail || it.needsMaterial) return make(it.label + '：' + (it.text || ''), [
        opt('去补一句再交给这一层', it.needsMaterial ? '打开这一层，补充文献链接或导入本地文献后继续。' : '打开这一层，补一句做到什么程度、结果放哪。', OPEN),
      ], 0, '这张递单还缺你的一句话，补上才能做。');
      {
        // 大白话：哪一层发现了什么、要这一层做什么、同意后会怎样；递单原文（一串术语）放详情。
        const from = it.fromName ? '「' + it.fromName + '」' : '另一层', here = it.floorName ? '「' + it.floorName + '」' : '这一层';
        const task = TICKET_KIND[it.ticketKind] || '帮忙做一件事';
        const question = from + (it.why ? '做事时发现：' + gist(it.why, 50) + '。' : '做事时卡住了，') + '想请' + here + task + '，要同意吗？';
        const detail = ['递单原文：' + (it.text || '（没有写）'), it.why && '为什么要：' + it.why].filter(Boolean).join('\n\n');
        return make(question, [
          opt('同意，去做', '交给' + here + task + '，做完结果自动送回' + from + '。', { do: 'board', value: { approve: true } }),
          opt('不做', '这张递单作废，' + from + '按手上已有的材料继续。', { do: 'board', value: { approve: false } }),
        ], 0, from + '要用到这份结果才能接着往下做。', detail);
      }
    case 'joint-plan':
      return make(it.label + '。' + (it.text || ''), [
        opt('同意联合训练', '几个方向按这份方案一起训练。', { do: 'board', value: true }),
        opt('先不', '各方向照旧各做各的。', { do: 'board', value: false }),
      ], 0, '几个方向共用一次训练比分开做省机器。');
    case 'gemini-member-report':   // 对话里和手机上的卡片没有「跳过」这条路（card-actions.js 只接首页和灵动岛），不放点了没用的按钮
      return make(MEMBER_ASK, [opt('去处理', '打开这份调研，点「跳过会员报告，继续查论文」，或者导入报告。', OPEN)], 0,
        '跟项目总管说「跳过 Gemini」也行，说了就跳。', it.label);
    case 'synthesis':
      return make(it.label + '。' + (it.text || ''), [opt('重做综合', '用已交的结论重写综合，不重跑实验。', { do: 'board', value: true })], 0, '不重跑实验，花得少。');
    case 'reopen':
      return make(it.label + '：' + (it.text || ''), [
        opt('批准重开这一层', '这一层重新打开，补做上面说的需求。', { do: 'board', value: true }),
        opt('暂不重开', '这一层保持做完的样子。', { do: 'board', value: false }),
      ], 0, '是别的楼层要用到这一层补的东西，不补它们接不上。');
    case 'patrol':
      if (it.patrol === 'train' && it.request) return make(it.label + '。', [
        opt('去看训练机', '打开这轮实验，看训练机现在怎样。', OPEN),
        opt('停下本轮止损', '这一轮实验停下，不再花训练机的钱。', { do: 'board', value: 'stop' }),
      ], 0, '可能只是一时连不上，先看一眼再决定停不停。');
      return make(it.label + '。', [opt('去看看', '打开相关的地方。', OPEN)], 0, '只是让你知道一下，看过就会从待你处理里拿掉。');
    case 'budget':
      return make(it.label + '。' + (it.text || ''), [opt('去确认', '打开花钱设置，在那里批准或拒绝。', OPEN)], 0, '花钱的事每次都要你亲自确认。');
    case 'stuck':
      if (it.go) return make(it.label + '。', [opt(it.go, '从停下的地方接着做。', { do: 'go-on' }), opt('去看看', '打开它，看停在哪。', OPEN)], 0, it.text ? it.text + '。' : '');
    // falls through
    default:
      return make(it.label + (it.text ? '：' + it.text : '') + '。', [opt('去处理', '打开要你处理的地方。', OPEN)], 0, '要你本人看一下。');
  }
}

// 这个项目里待你处理的条目（看板同一份），变成卡片；没看过的在前（看板已排好）。
function cardsFor(items, rawItems = []) {
  const byId = new Map((rawItems || []).map(r => [r.id, r]));
  return (items || []).slice(0, MAX_CARDS).map(it => cardFor(it, byId.get(it.request))).filter(c => c && c.options.length);
}

// 首页牌桌（renderer/home-sky.js）：所有项目里待你处理的事，每件一张卡片，带上是哪个项目（看板已按要紧程度排好）。
// raw 是 listProjects 的项目（带 items），用来找每件事那条需求里的决定卡片。最多 MAX_HOME 张。
const MAX_HOME = 12;
// direct：电脑上的（首页、灵动岛），点一下就办。
function homeCards(items, raw = [], { direct = false, phone = false } = {}) {
  const byId = new Map();
  for (const p of raw || []) for (const r of p.items || []) byId.set(r.id, r);
  return (items || []).slice(0, MAX_HOME).map(it => {
    const c = cardFor(it, byId.get(it.request), { direct, phone });
    return c && c.options.length ? { ...c, project: it.project || null, projectName: words(it.projectName || '', 40) } : null;
  }).filter(Boolean);
}

// 卡片上面那句话；手机只看得到字，所以每件事和推荐也写进字里。
function replyFor(cards, total = cards.length, lead = '', where = '') {
  const at = where ? where + '这一层' : '';
  if (!cards.length) return (lead ? lead + '\n' : '') + (where ? at + '现在没有要你处理的事。' : '现在没有要你处理的事，有了我会在这里和「待你处理」里告诉你。');
  const lines = cards.map((c, i) => (i + 1) + '. ' + words(c.question, 60) + (c.recommended === null ? '（要你判断）' : '（推荐：' + c.options[c.recommended].label + '）'));
  return [lead, (where ? where + ' ' : '') + '有 ' + total + ' 件事等你处理' + (total > cards.length ? '，先列最要紧的 ' + cards.length + ' 件' : '') + '，每件我都写了推荐，点按钮就行：', ...lines]
    .filter(Boolean).join('\n');
}

// 总管 AI 的回答里说到有事等你：在它后面挂上卡片（AI 只会写字）。
const MENTION_RE = /(?:等你|待你|需要你|要你)(?:来)?(?:处理|拍板|决定|验收|确认|看一?下)/;
function mentionsPending(reply) {
  return MENTION_RE.test(String(reply || ''));
}

// 只会说「等你确认」、不会说等什么的卡片：点开给它那一层账上的原因（stop-reasons.js told）。
const wantsWhy = c => ['roadmap', 'stuck', 'collect'].includes(c.kind) && !c.detail && !c.trouble && Boolean(c.request);
// 用户问在等他什么、而有活停着时，写给总管的一段：要办的卡片软件会挂好，话里说清楚每一件到底等什么。
function askNote({ cards, total }) {
  return '用户问的是在等他什么。' + (cards.length ? '软件会把下面 ' + cards.length + ' 件做成卡片挂在你的回答下面，不用照抄：' + cards.map((c, i) => (i + 1) + '. ' + words(c.question, 80)).join(' ') + (total > cards.length ? '（一共 ' + total + ' 件）' : '') + '。' : '')
    + '上面的目录只写了停着的活各有什么，具体内容翻它的记录。翻过再把停着的说全：每一件要他定什么、定之前必须先办的（批件、花钱、服务器连不上这类）、别的 AI 指出的风险、哪些资料没补到。先说非他不可的，软件自己会办的一句带过。';
}

// 存进对话前再过一遍：只留认得的字段、限长（project-store.js 存的是这份）。
const ACTS = new Set(['open', 'answer', 'board', 'choose', 'fix', 'go-on']);
function cleanAct(a) {
  if (!a || !ACTS.has(a.do)) return null;
  if (['open', 'fix', 'go-on'].includes(a.do)) return { do: a.do };
  if (a.do === 'answer') return Number.isSafeInteger(a.card) && a.card > 0 && Number.isInteger(a.choice) && a.choice >= 0 && a.choice <= 3
    ? { do: 'answer', card: a.card, choice: a.choice, why: a.why === true } : null;
  const v = a.value;
  if (a.do === 'choose') return v?.end === true ? { do: 'choose', value: { end: true } }
    : Number.isInteger(v?.pick) && v.pick >= 0 && v.pick <= 3 ? { do: 'choose', value: { pick: v.pick } } : null;
  if (typeof v === 'boolean' || ['planner', 'critic', 'stop'].includes(v)) return { do: 'board', value: v };
  if (v && typeof v === 'object' && typeof v.approve === 'boolean') return { do: 'board', value: { approve: v.approve } };
  return null;
}
const text = (v, n) => (typeof v === 'string' && v ? words(v, n) : null);
const cleanTrouble = t => ({ cause: text(t.cause, 20) || 'other', kind: text(t.kind, 20) || 'retry', head: text(t.head, 80) || '', go: text(t.go, 40) || '再试一次', note: text(t.note, 40) || '', advice: text(t.advice, 300) || '',
  who: text(t.who, 40), whoName: text(t.whoName, 40), other: text(t.other, 40), machine: text(t.machine, 40), rounds: Number.isInteger(t.rounds) ? t.rounds : null,
  type: text(t.type, 20), request: text(t.request, 120), module: Number.isInteger(t.module) ? t.module : null, remote: t.remote === true });
function cleanCards(list) {
  if (!Array.isArray(list)) return [];
  return list.slice(0, MAX_CARDS).map(c => {
    if (!c || typeof c.id !== 'string' || !c.id || c.id.length > 200) return null;
    const options = (Array.isArray(c.options) ? c.options : []).slice(0, 4).map(o => {
      const act = cleanAct(o && o.act);
      return act && o.label ? { label: words(o.label, 40), consequence: words(o.consequence, 200), act } : null;
    }).filter(Boolean);
    if (!options.length) return null;
    return { id: c.id, kind: words(c.kind, 32), request: typeof c.request === 'string' ? words(c.request, 80) : null,
      module: Number.isInteger(c.module) ? c.module : null, where: words(c.where, 80), question: words(c.question, 300), options,
      recommended: Number.isInteger(c.recommended) && c.recommended >= 0 && c.recommended < options.length ? c.recommended : null,
      why: words(c.why, 300), ...(c.trouble ? { trouble: cleanTrouble(c.trouble) } : {}), ...(c.detail ? { detail: words(c.detail, 3000) } : {}) };
  }).filter(Boolean);
}

// 问的是某一层（「研究层在等我决定什么」）：只留这一层的；没点名哪一层（scope 为空）就是整个项目。
const onFloor = (items, scope) => (items || []).filter(i => !scope || i.floor === scope.id);

module.exports = { cleanTrouble, MAX_CARDS, MAX_HOME, isPendingAsk, onFloor, cardFor, cardsFor, homeCards, replyFor, mentionsPending, wantsWhy, askNote, cleanCards };

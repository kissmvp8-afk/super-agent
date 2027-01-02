'use strict';
// 听「停下」和「继续」（2026-12-23）。纯函数，只认一眼就是在叫停 / 叫继续的短句，不花 AI；绕着说的（「第三章先别写了」）交给对话里的 AI，
// 它有 stop / resume 两个动作（coordinator.js、floor-talk.js）。两条路最后都走 stop-work.js，由软件真的去停。
//   hear(text)        -> { do: 'stop' | 'resume', kind, training, scold } 或 null
//                        after：要刚叫过停才算（「怎么还在跑」）
//                        kind：话里点了哪类层；training：点名要停训练（不再问一次）；scold：「我不是让你停了吗」
//   onlyStop(text)    整句就是叫停（「用户要求暂停调研，保留进度」）：只去停，不当补充说明存下来
//   goesOn(text)      「恢复调研……同意按新角度继续」：点了哪类层或说了按新角度接着做，后面还带着话 -> { kind, angle } 或 null
//   goOnNote(text)    补充里有叫停的话时附在提示词后面的一句：这件事既然又在跑，那次叫停就过去了
//                        levels / kinds / all：话里点名的楼层号（「第一层」「1F」）、层的类型、是不是说全都停
//   named(text)       -> { levels, kinds, all, keep }   keep：说了要接着跑的（「除了调研都停」「实验别停」）
//   scope(said, floors, talk) 这句叫停管到哪几层（2027-01-02：一句「停掉吧」把在跑的几层全停了）：
//                        { floors, by } 只停这几层 | { all } 整个项目 | { none } 没有这一层 | { ask } 说不清，请用户点
//                        floors：[{ id, level, name, template, active, requests }]；talk：刚才那一问一答，新的在后
//   mentionsStop(text) 话里有叫停的意思；asksStopped(text) 只是在问停了没有；claimsStopped(reply) 回答里说自己停了

const KIND = [['survey', /调研|调查|查资料|查文献/], ['research', /研究|实验|训练/], ['writing', /写作|论文|写稿|稿子/], ['build', /开发|写代码|编码/]];
const NUM = '[一二三四五六七八九十\\d]{1,3}';
const FLOOR = '(?:@?(?:第' + NUM + '[层楼]|\\d{1,2}[FfＦ层楼]|[Ff]\\d{1,2}|[一二三四五六七八九十]楼|[二三四五六七八九十]层))';
const THING = '(?:' + FLOOR + '|(?:这|那|整|本)?(?:一|个|条|件|些)?(?:项目|层|楼|活儿?|工作|任务|事情?|需求|步骤?)|手(?:上|头|里)的?(?:活儿?|工作|事情?)?|所有(?:的)?|全部(?:的)?|一切|调研|调查|研究|实验|训练|写作|论文|开发|写代码|查资料|查文献)';
const OBJ = '(?:' + THING + '|的|层|都|全都|全部|统统)*';
const LEAD = '(?:(?:只要?|仅|好了?|行了?|那|请|麻烦|你们?|给我|帮我|赶紧|赶快|快|马上|立刻|立即|现在|先|都|全都|全部|统统|就|把|将)[，,\\s]*)*';
const TAIL = '(?:下来|下|掉|一下|一停|住|了|吧|啊|呀|呗|哈|先|都|再说|就行|就好|就可以|不要(?:再)?(?:做|跑|继续)了?|别(?:再)?(?:做|跑|继续|动)了?|[，,\\s])*';
const HALT = '(?:停止|暂停|中止|中断|叫停|停)';
const DONT = '(?:别|不要|先别|先不要?)(?:再|继续)*(?:做|干|跑|弄|查|写|调研|研究|开发|继续|进行)(?:下去)?';
const STOP = [
  new RegExp('^' + LEAD + OBJ + LEAD + HALT + TAIL + OBJ + TAIL + '$'),
  new RegExp('^' + LEAD + OBJ + LEAD + DONT + OBJ + '(?:了|吧|啊|呀|[，,\\s]|' + HALT + TAIL + ')*$'),
  /^(?:please\s+)?(?:stop|pause)(?:\s+(?:it|now|please|everything|all))*$/i,
];
const RESUME = new RegExp('^(?:(?:好的?了?|嗯|行|那|请|麻烦|你们?|现在|可以|都|就|把|重新)[，,\\s]*)*' + OBJ + '(?:可以|都|再|就|重新)*(?:继续|恢复|接着(?:做|干|跑|弄|查|写|来)|往下做|重新开始)(?:做|干|跑|弄|推进|下去)*' + OBJ + '(?:了|吧|啊|呀|呗|[，,\\s])*$');
// 「我不是让你暂停了吗」：不是在问，是说你没停住。「怎么还在跑」没有前文就只是在问，所以标 after：刚叫过停才算
const SCOLD = /^(?:我|你|都|这)?(?:不是|早就|刚才|已经|明明|都).{0,3}(?:让|叫|要|说|喊)(?:你们?|了|过|要)*.{0,3}(?:停|暂停)(?:下来|下|住|一下)?(?:了|的)?(?:吗|嘛|么)?$/;
const STILL = /^(?:你们?)?(?:怎么|为什么|为啥|咋)(?:还|又)(?:在|没)(?:继续)?(?:做|跑|干|查|写|停|动|调研|研究|运行)(?:下来|下)?(?:啊|呀|呢|了)?$/;
// 「训练停了」「实验中断了」「调研恢复了」：多半是在说它停了，不是叫停（2026-12-27），交给对话里的 AI 听；「把调研停了」「都停了吧」照旧是叫停
const HAPPENED = new RegExp('^(?:' + THING + '|的|层|都|全都|全部|又|突然|刚才|已经|自己)+(?:' + HALT + '|继续|恢复|重新开始)(?:下来|掉)?了$');
const NOT = /(?:别|不要|不用|不能|不许|不准)(?:停|暂停)/;

const kindIn = text => KIND.find(([, re]) => re.test(text))?.[0] || null;
// 「把 1F 停了」：中文和字母数字之间的空格不算停顿
const clean = text => String(text || '').trim().replace(/[。．.！!～~？?…\s]+$/u, '').trim().replace(/(?<=[\u4e00-\u9fff]) +(?=\S)|(?<=\S) +(?=[\u4e00-\u9fff])/gu, '');

// 「暂停按钮」「停车场」是在说别的东西，先去掉再看
const OTHER = /(?:停止|暂停|停)(?:按钮|按键|键|图标|功能|状态|页|动画|播放)|停(?:车|机|用|留|顿|电|牌)|(?:别|不要|不用|不能)(?:停|暂停)/g;
// 点名的是哪一层。「三层都停」说的是几层，不是第三层
const LEVEL = /第([一二三四五六七八九十\d]{1,3})[层楼]|(?<![\d.A-Za-z])(\d{1,2})(?:[FfＦ](?![A-Za-z])|[层楼](?!都|全))|(?<![A-Za-z])[Ff](\d{1,2})(?!\d)|([一二三四五六七八九十])楼|(?<![这那某每哪几上下同十第])([二三四五六七八九十])层(?!都|全)/g;
const number = v => { if (/^\d+$/.test(v)) return Number(v); const [a, b] = v.split('十'), d = c => '一二三四五六七八九'.indexOf(c) + 1;
  return b === undefined ? d(a) : (a ? d(a) : 1) * 10 + (b ? d(b) : 0); };
const levelsIn = text => [...new Set([...text.matchAll(LEVEL)].map(m => number(m.slice(1).find(Boolean))).filter(n => n > 0))];
const kindsIn = text => KIND.filter(([, re]) => re.test(text)).map(([kind]) => kind);
const ALL = /全部|所有|一切|统统|每一?层|(?:整个?|这个?|本)(?:项目|楼)|停.{0,3}项目|全(?:都)?停|都(?:先|给我)?(?:停|暂停|别|不要)|\b(?:everything|all)\b/i;
const ENDS = /(?:别|不要|不用|先别|不)(?:再)?(?:继续|接着)/g;   // 「别继续了」是叫停
const KEEPS = /除了|除.+(?:以外|之外)|(?:别|不要|不用|不能)(?:再)?(?:停|暂停|动)|不停|继续|接着|照常|留着|保留/;
function named(text) {
  const out = { levels: [], kinds: [], all: false, keep: { levels: [], kinds: [] }, words: [], keepWords: [], mixed: false };
  for (const part of String(text || '').split(/[，,。．；;！!…\n]+/).map(clean).filter(Boolean)) {
    const keeps = KEEPS.test(part.replace(ENDS, '')), into = keeps ? out.keep : out;
    into.levels.push(...levelsIn(part)); into.kinds.push(...kindsIn(part));
    (keeps ? out.keepWords : out.words).push(part);
    // 一口气说了停这个、接着做那个，分不出哪个停哪个不停
    if (keeps && !/除/.test(part) && (levelsIn(part).length || kindsIn(part).length) && /停|中止|中断/.test(part.replace(OTHER, ''))) out.mixed = true;
    if (!keeps && ALL.test(part)) out.all = true;
  }
  return out;
}
// 点了层号就只认层号（「停第二层的实验」）；层的名字整个说出来也算
const hits = (floors, { levels, kinds }, words) => {
  const own = floors.filter(f => f.name && words.some(w => w.includes(clean(f.name))));
  if (levels.length) return floors.filter(f => levels.includes(f.level));
  return own.length ? own : floors.filter(f => kinds.includes(f.template));
};
function scope(said, floors, talk = []) {
  const n = named(said), active = floors.filter(f => f.active);
  if (n.mixed && active.length) return { ask: active };
  const spoken = hits(floors, n, n.words), kept = hits(floors, n.keep, n.keepWords);
  const missing = n.levels.filter(level => !floors.some(f => f.level === level));
  if (missing.length) return { none: missing.map(level => level + 'F').join('、') };
  const mine = spoken.filter(f => !kept.includes(f));
  // 「论文里那个实验别跑了」提到两类，说的多半是其中一类
  if (mine.length > 1 && n.kinds.length > 1 && !n.levels.length && !n.words.some(w => /[和、跟与及]|都/.test(w))) return { ask: mine };
  if (mine.length) return { floors: mine, by: 'named' };
  if (!n.all && n.kinds.length && !spoken.length) return { none: n.kinds.map(k => KIND_NAME[k]).join('、') };
  if (kept.length) { const rest = active.filter(f => !kept.includes(f)); return rest.length ? { floors: rest, by: 'named' } : { none: '别的层' }; }
  if (n.all || !active.length) return { all: true };
  // 刚才在说哪一层：用户那句和总管那句对得上同一层才算，各说各的就问
  const about = talk.map(m => { const w = named(m.text), words = [...w.words, ...w.keepWords], at = { levels: [...w.levels, ...w.keep.levels], kinds: [...w.kinds, ...w.keep.kinds] };
    return active.filter(f => (m.request && f.requests?.includes(m.request)) || hits(active, at, words).includes(f)); }).filter(list => list.length);
  const same = about.length ? about.reduce((a, b) => a.filter(f => b.includes(f))) : [];
  if (active.length === 1) return { floors: active, by: 'only' };
  return same.length === 1 ? { floors: same, by: 'talk' } : { ask: active };
}
const KIND_NAME = { survey: '调研层', research: '研究层', writing: '写作层', build: '开发层' };
const floorTitle = f => (f.level ? f.level + 'F ' : '') + (f.name || KIND_NAME[f.template] || '这一层');
// 「停哪一层？」：点一个就是用户说的「只停 1F」（order 只有软件自己能写，coordinator-choice.js）
function stopChoice(active) {
  const shown = active.slice(0, 3);
  return { text: '现在有 ' + active.length + ' 层在跑：' + active.map(floorTitle).join('、') + '。还没停，先问清楚你要停哪一层。' + (active.length > 3 ? '没列出来的，说「停 ' + active[3].level + 'F」就行。' : ''),
    choice: { question: '要停哪一层？', recommended: null, options: [
      ...shown.map(f => ({ label: Array.from('只停 ' + floorTitle(f)).slice(0, 24).join(''), consequence: '其他层继续跑', say: '只停 ' + f.level + 'F', order: '只停 ' + f.level + 'F' })),
      { label: '全部停下', consequence: '在跑的 ' + active.length + ' 层都停，做好的留着，说「继续」再接着做', say: '全部停下', order: '全部停下' },
    ] } };
}

function hear(text) {
  const raw = String(text || '').trim(), w = clean(raw);
  if (!w || w.length > 30) return null;
  const kind = kindIn(w);
  const asks = /[？?]\s*$/.test(raw) || /(?:吗|没有?|么|嘛)$/.test(w);
  if (NOT.test(w)) return null;
  if (SCOLD.test(w)) return { do: 'stop', kind: null, training: false, scold: true };
  if (STILL.test(w)) return { do: 'stop', kind: null, training: false, scold: true, after: true };
  if (asks || HAPPENED.test(w)) return null;
  if (STOP.some(re => re.test(w))) return { do: 'stop', kind, training: /训练/.test(w), scold: false, ...named(w) };
  if (RESUME.test(w)) return { do: 'resume', kind, training: false, scold: false, levels: levelsIn(w), kinds: kindsIn(w) };
  return null;
}

const mentionsStop = text => /停|中止|中断|别(?:再)?(?:做|干|跑|弄|查|写|继续)|先不(?:做|干|跑|弄|查|写|继续)|\b(?:stop|pause)\b/i.test(String(text || '').replace(OTHER, ''));
const asksStopped = text => /(?:停|暂停)(?:下来|下|住|止)?(?:了|好了?|住)?(?:吗|没有?|么|嘛)[？?。\s]*$/.test(String(text || '').trim());
const claimsStopped = reply => /(?:已经?|现在|立即|立刻|马上|这就|收到|好的?|先).{0,8}(?:停止|停下|暂停|停住|停掉|停了|叫停)/.test(String(reply || '').slice(0, 300).replace(OTHER, ''))
  && !/(?:还没|没有|没能|不能|无法).{0,4}(?:停|暂停)/.test(String(reply || '').slice(0, 300));

// 一句话按停顿拆开看。有一段不是叫停、也不是跟着叫停说的客套，就不算（「不涨就停止训练」「加开始和停止两个按钮」）
const clauses = text => String(text || '').split(/[，,。．；;！!…\n]+/).map(clean).filter(Boolean);
const SAID = /^(?:用户|对方)?(?:现在|刚才|已经?)?(?:明确)?(?:要求|说了?|希望|想要?|指示)(?:你们?|我们|先)?/;
const RIDER = /^(?:并|请|先)?(?:保留|留着|留好).{0,10}(?:进度|结果|材料|内容|成果)$|^(?:请|先)?(?:等|待).{0,8}(?:通知|消息|再说|确认|指示|再继续)$|^(?:以后|回头|晚点|稍后|改天)?再说$/;
function onlyStop(text) {
  const parts = clauses(text);
  if (!parts.length || String(text).length > 120 || /[？?]/.test(text)) return false;
  let stops = 0;
  for (const part of parts) {
    const h = hear(part) || hear(part.replace(SAID, ''));
    if (h?.do === 'stop' && !h.after) stops++;
    else if (!RIDER.test(part)) return false;
  }
  return stops > 0;
}

const ANGLE = /(?:同意|可以|就|按|照|换).{0,8}(?:新(?:的)?|这个|那个|上面(?:的)?|建议的?)角度/;
const NOT_ANGLE = /(?:不同意|不要|别|先不|不想|不用|不换).{0,10}角度|角度.{0,4}(?:不行|不对|不好)/;
function goesOn(text) {
  const raw = String(text || '').trim();
  if (!raw || raw.length > 600 || /(?:[？?]|吗|么|嘛)[。！!\s]*$/.test(raw)) return null;
  const parts = clauses(raw), back = parts.find(p => RESUME.test(p) && kindIn(p));
  const angle = !NOT_ANGLE.test(raw) && parts.some(p => ANGLE.test(p) && /同意|继续|接着|往下|就按|就照/.test(p));
  return back || angle ? { kind: back ? kindIn(back) : null, angle } : null;
}

const GO_ON = '【软件说明】用户之后已经让这件事继续了。前面如果有让整件事停下、暂停或先别做的话，那是当时的指令，现在不再有效：不要回答「已暂停」，把这一步做完。'
  + '只针对其中一部分的（比如某一章先别写）和停止条件（比如不再提升就停止训练）照旧。';
const goOnNote = text => (mentionsStop(text) ? '\n' + GO_ON : '');

module.exports = { hear, named, scope, stopChoice, floorTitle, onlyStop, goesOn, goOnNote, GO_ON, kindIn, mentionsStop, asksStopped, claimsStopped };

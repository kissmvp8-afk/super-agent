'use strict';
// 听「停下」和「继续」（2026-12-23）。纯函数，只认一眼就是在叫停 / 叫继续的短句，不花 AI；绕着说的（「第三章先别写了」）交给对话里的 AI，
// 它有 stop / resume 两个动作（coordinator.js、floor-talk.js）。两条路最后都走 stop-work.js，由软件真的去停。
//   hear(text)        -> { do: 'stop' | 'resume', kind, training, scold } 或 null
//                        after：要刚叫过停才算（「怎么还在跑」）
//                        kind：话里点了哪类层；training：点名要停训练（不再问一次）；scold：「我不是让你停了吗」
//   mentionsStop(text) 话里有叫停的意思；asksStopped(text) 只是在问停了没有；claimsStopped(reply) 回答里说自己停了

const KIND = [['survey', /调研|调查|查资料|查文献/], ['research', /研究|实验|训练/], ['writing', /写作|论文|写稿|稿子/], ['build', /开发|写代码|编码/]];
const THING = '(?:(?:这|那|整|本)?(?:一|个|条|件|些)?(?:项目|层|楼|活儿?|工作|任务|事情?|需求|步骤?)|手(?:上|头|里)的?(?:活儿?|工作|事情?)?|所有(?:的)?|全部(?:的)?|一切|调研|调查|研究|实验|训练|写作|论文|开发|写代码|查资料|查文献)';
const OBJ = '(?:' + THING + '|的|层|都|全都|全部|统统)*';
const LEAD = '(?:(?:好了?|行了?|那|请|麻烦|你们?|给我|帮我|赶紧|赶快|快|马上|立刻|立即|现在|先|都|全都|全部|统统|就|把|将)[，,\\s]*)*';
const TAIL = '(?:下来|下|掉|一下|一停|住|了|吧|啊|呀|呗|哈|先|都|再说|不要(?:再)?(?:做|跑|继续)了?|别(?:再)?(?:做|跑|继续|动)了?|[，,\\s])*';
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
const NOT = /(?:别|不要|不用|不能|不许|不准)(?:停|暂停)/;

const clean = text => String(text || '').trim().replace(/[。．.！!～~？?…\s]+$/u, '').trim();

function hear(text) {
  const raw = String(text || '').trim(), w = clean(raw);
  if (!w || w.length > 30) return null;
  const kind = KIND.find(([, re]) => re.test(w))?.[0] || null;
  const asks = /[？?]\s*$/.test(raw) || /(?:吗|没有?|么|嘛)$/.test(w);
  if (NOT.test(w)) return null;
  if (SCOLD.test(w)) return { do: 'stop', kind: null, training: false, scold: true };
  if (STILL.test(w)) return { do: 'stop', kind: null, training: false, scold: true, after: true };
  if (asks) return null;
  if (STOP.some(re => re.test(w))) return { do: 'stop', kind, training: /训练/.test(w), scold: false };
  if (RESUME.test(w)) return { do: 'resume', kind, training: false, scold: false };
  return null;
}

// 「暂停按钮」「停车场」是在说别的东西，先去掉再看
const OTHER = /(?:停止|暂停|停)(?:按钮|按键|键|图标|功能|状态|页|动画|播放)|停(?:车|机|用|留|顿|电|牌)|(?:别|不要|不用|不能)(?:停|暂停)/g;
const mentionsStop = text => /停|中止|中断|别(?:再)?(?:做|干|跑|弄|查|写|继续)|先不(?:做|干|跑|弄|查|写|继续)|\b(?:stop|pause)\b/i.test(String(text || '').replace(OTHER, ''));
const asksStopped = text => /(?:停|暂停)(?:下来|下|住|止)?(?:了|好了?|住)?(?:吗|没有?|么|嘛)[？?。\s]*$/.test(String(text || '').trim());
const claimsStopped = reply => /(?:已经?|现在|立即|立刻|马上|这就|收到|好的?|先).{0,8}(?:停止|停下|暂停|停住|停掉|停了|叫停)/.test(String(reply || '').slice(0, 300).replace(OTHER, ''))
  && !/(?:还没|没有|没能|不能|无法).{0,4}(?:停|暂停)/.test(String(reply || '').slice(0, 300));

module.exports = { hear, mentionsStop, asksStopped, claimsStopped };

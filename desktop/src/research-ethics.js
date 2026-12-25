'use strict';
// 伦理和数据来源由软件主动问（2026-12-25 用户：「这个不应该由软件自己来问我吗？就是用公开数据集还是我自己收集的数据集」
// 「这个理由应该是软件自己替我们想好的」）。以前是一张表单：替你勾好四项，要批件号，取消还得自己写理由。现在是两道选择题：
//   source   数据从哪来。题目和选项由拟路线图的 AI 按课题写（research-compliance.js ETHICS_PROMPT 的 ask），没写就用下面这一题。
//   judging  AI 按回答判断要不要正式伦理批件，把理由也写好（research.js answerEthics）。
//   confirm  你点一下定下来。要不要批件由你拍板；批件号只能由你填，软件和 AI 都不写。
//   waiting  还没有批件，先停着。
// 状态存在 roadmap.ethicsAsk：{ ask, answer, verdict, decided }；定下来的那一份另存在 state.ethicsDecided，重拟路线图后不用再问。
const { flags, labels, validateCompliance } = require('./research-compliance');

const MARKS = ['<<<ETHICS_JSON', 'ETHICS_JSON>>>'];
const NEEDS = ['yes', 'no', 'unsure'];
const text = (v, n) => {
  const s = Array.from(typeof v === 'string' ? v.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim() : '');
  return s.length > n ? s.slice(0, n - 1).join('') + '…' : s.join('');
};
const clause = s => s.replace(/[。；;.\s]+$/, '');

const SOURCE = {
  question: '这个课题用的数据从哪来？',
  options: [
    { label: '用公开数据集', consequence: '网上能下载、已经去掉个人信息的数据，多半不用伦理批件。' },
    { label: '我自己收集', consequence: '找人测试、发问卷或自己采集，可能要先拿到伦理批件。' },
    { label: '单位或别人给的', consequence: '医院、公司、合作者手里的数据，要看有没有授权、去没去掉个人信息。' },
    { label: '仿真或程序生成', consequence: '不涉及真实的人和动物，不用伦理批件。' },
  ],
  recommended: 0,
  why: '手上没有现成数据的话，公开数据集最省事，结果也容易和别人比。',
};

// The question the roadmap's author wrote for this study; anything unusable falls back to SOURCE.
function question(raw) {
  const options = (Array.isArray(raw?.options) ? raw.options : [])
    .map(o => ({ label: text(o?.label, 24), consequence: text(o?.consequence, 80) })).filter(o => o.label).slice(0, 4);
  if (!text(raw?.question, 90) || options.length < 2) return SOURCE;
  const rec = Number.isInteger(raw.recommended) && raw.recommended >= 0 && raw.recommended < options.length ? raw.recommended : null;
  return { question: text(raw.question, 90), options, recommended: rec, why: rec === null ? '' : text(raw.why, 120) };
}

const passes = compliance => { try { return !compliance || validateCompliance(compliance).ok; } catch { return false; } };

// Which question is open now, or null when there is nothing to ask.
function step(state, judging = false) {
  const rm = state?.roadmap;
  if (!rm || state.confirmed || state.status === 'done') return null;
  const e = rm.ethicsAsk || {};
  if (e.decided?.how === 'wait') return passes(rm.compliance) && !e.asked ? null : 'waiting';
  if (e.decided) return passes(rm.compliance) ? null : 'source';
  if (passes(rm.compliance) && !e.asked) return null;
  if (!e.answer) return 'source';
  return e.verdict || !judging ? 'confirm' : 'judging';
}

const HAVE = { how: 'have', label: '已经有批件', consequence: '填上审批机构、批件号和方案版本就能开跑。' };
const PUBLIC = { how: 'public', label: '改用公开数据集', consequence: 'AI 按公开数据重拟路线图，多半就不用批件了。' };

// AI did not answer (or the app closed meanwhile): the person's own words are the reason, and nothing is claimed.
function fallback(rm) {
  return { needs: 'unsure', why: 'AI 这会儿没判断成，按你说的来定', reason: '数据来源：' + (rm.ethicsAsk?.answer?.text || '未说明'), todo: '', by: null };
}

// What the cards draw: { step, at, question, options: [{ label, consequence, how | pick }], recommended, why, detail }
function view(state, judging = false) {
  const now = step(state, judging), rm = state?.roadmap;
  if (!now) return null;
  const e = rm.ethicsAsk || {}, base = { step: now, at: rm.ethicsScreen?.at ?? null };
  if (now === 'source') {
    const q = question(e.ask);
    return { ...base, ...q, options: q.options.map((o, i) => ({ ...o, pick: i })), detail: rm.ethicsScreen?.why || '' };
  }
  const v = e.verdict || fallback(rm);
  if (now === 'judging') return { ...base, question: 'AI 正在看要不要伦理批件……', options: [], recommended: null, why: '', detail: '' };
  if (now === 'waiting') return { ...base, question: '伦理批件拿到了吗？没有它先不开跑。', recommended: null, why: v.todo || '',
    options: [{ ...HAVE, label: '拿到了，去填' }, PUBLIC, { how: 'reopen', label: '重新说数据从哪来', consequence: '回到第一问，AI 再判断一次。' }], detail: '' };
  const none = { how: 'none', label: '不用批件，就这样定', consequence: '理由软件已经写好，记进路线图。' };
  const wait = { how: 'wait', label: v.needs === 'yes' ? '去申请，先停着' : '先问清楚再说', consequence: v.todo ? clause(v.todo) + '。' : '问学校或单位的伦理委员会，有结果再开跑。' };
  const detail = [v.reason && '软件写好的理由：' + v.reason, v.todo && '下一步：' + v.todo].filter(Boolean).join('\n');
  if (v.needs === 'no') return { ...base, question: '这个课题不用伦理批件：' + clause(v.why) + '。', options: [none, HAVE, wait], recommended: 0, why: '是按你说的数据来源判断的，最后由你定。', detail };
  return { ...base, question: (v.needs === 'yes' ? '这个课题要先有伦理批件：' : '要不要伦理批件还说不准：') + clause(v.why) + '。',
    options: [wait, HAVE, PUBLIC, { ...none, label: '不用批件，我来负责', consequence: v.needs === 'yes' ? '和 AI 的判断不一样，会照实记下是你定的。' : '理由软件已经写好，照实记下是你定的。' }],
    recommended: 0, why: '没批件就开跑，论文投稿时会被拦下，数据也可能作废。', detail };
}

function prompt(state) {
  const rm = state.roadmap, screen = rm.ethicsScreen || {};
  return ['研究者刚回答了数据从哪来。请判断这个课题开跑前要不要先拿到正式伦理批件，并替研究者把理由写好。最后由研究者拍板。',
    '课题：' + state.goal,
    '路线图：' + JSON.stringify({ goal: rm.goal, notes: rm.notes, study: rm.study, datasets: rm.datasets, collection: rm.collection, instrument: rm.instrument }),
    '拟路线图时的初步判断：' + (flags.filter(k => screen.flags?.[k]).map(k => labels[k]).join('、') || '不涉及') + (screen.why ? '（' + screen.why + '）' : ''),
    '问：' + question(rm.ethicsAsk?.ask).question,
    '研究者的回答：' + rm.ethicsAsk.answer.text,
    '以回答为准，它和初步判断不一致时听回答的。一般来说，公开且已去标识、许可允许二次分析的数据，以及纯仿真，不需要批件；招募或测量人、用能认出个人的数据、用动物做实验，需要。拿不准就写 unsure，并说清该去问谁、问什么。',
    '只写课题和回答里有的事实。不要写批件号、审批机构的名字、法规条款号，也不要说已经通过了审批。',
    '用大白话。按下面的格式回答：', MARKS[0],
    JSON.stringify({ needs: 'yes|no|unsure', flags: Object.fromEntries(flags.map(k => [k, false])), why: '一句话说明为什么，40 字以内', reason: '记进路线图的理由，1～2 句，说清数据来源和为什么这样判断', todo: '需要或拿不准时，研究者下一步做什么，30 字以内；不需要就留空' }),
    MARKS[1]].join('\n');
}

// Lenient: only `needs` is required. Throws when there is no usable judgement.
function parse(output) {
  const s = String(output || ''), from = s.lastIndexOf(MARKS[0]), body = from >= 0 ? s.slice(from + MARKS[0].length) : s;
  const v = JSON.parse(body.slice(body.indexOf('{'), body.lastIndexOf('}') + 1));
  if (!NEEDS.includes(v?.needs)) throw new Error('没有给出判断');
  const why = text(v.why, 100), reason = text(v.reason, 300) || why;
  if (!why && !reason) throw new Error('没有给出理由');
  return { needs: v.needs, why: why || text(reason, 100), reason, todo: text(v.todo, 60),
    flags: Object.fromEntries(flags.map(k => [k, v.flags?.[k] === true])) };
}

// The person's last word, put on the roadmap. how: none | have | wait.
function decide(rm, how, input, now) {
  const e = (rm.ethicsAsk ??= {}), v = e.verdict || fallback(rm), screen = (rm.ethicsScreen ??= { flags: {}, by: 'none', why: '' });
  const set = flags.filter(k => rm.compliance?.[k] || screen.flags?.[k] || v.flags?.[k]);
  const on = value => Object.fromEntries(flags.map(k => [k, value && set.includes(k)]));
  if (how === 'have') {
    // an approval in hand is for something: when no judgement says what, it stays registered without a flag
    const made = validateCompliance({ ...on(true), licenses: rm.compliance?.licenses, ethics: { ...input, isFormalApproval: true } });
    const x = made.compliance.ethics;
    if (!x.committee || !x.approvalNumber || !x.protocolVersion) throw new Error('把审批机构、批件号和方案版本都填上');
    rm.compliance = made.compliance;
    delete screen.override;
  } else {
    rm.compliance = validateCompliance({ ...on(how !== 'none'), licenses: rm.compliance?.licenses }).compliance;
    if (how === 'none') screen.override = { flags: set, reason: text(v.reason, 300), at: now, by: v.by || null, needs: v.needs };
    else delete screen.override;
  }
  e.decided = { how, at: now, flags: set };
  return { ...e, compliance: rm.compliance, override: screen.override || null };
}

// A redrawn roadmap keeps what was settled, unless it now touches something the person was not asked about.
function carry(rm, before) {
  if (!before?.decided) return false;
  const known = new Set(before.decided.flags);
  if (flags.some(k => rm.ethicsScreen?.flags?.[k] && !known.has(k))) return false;
  const { compliance, override, ...e } = structuredClone(before);
  rm.ethicsAsk = e;
  rm.compliance = { ...compliance, licenses: rm.compliance?.licenses || compliance.licenses };
  if (override) rm.ethicsScreen.override = override;
  return true;
}

// Asked again from the first question (改主意).
function reopen(rm) {
  const screen = rm.ethicsScreen;
  rm.ethicsAsk = { ...(rm.ethicsAsk?.ask ? { ask: rm.ethicsAsk.ask } : {}), asked: true };
  rm.compliance = validateCompliance({ ...Object.fromEntries(flags.map(k => [k, screen?.flags?.[k] === true])), licenses: rm.compliance?.licenses }).compliance;
  if (screen) delete screen.override;
}

module.exports = { MARKS, SOURCE, question, step, view, prompt, parse, fallback, decide, carry, reopen };

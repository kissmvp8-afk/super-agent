'use strict';
// Results that arrive after a paper was delivered flow back into it without anyone pressing a button (2026-12-09):
//   · a structured ablation finished on a research floor below → the chapter on results is rewritten with it, and the next
//     build carries the ablation table and effect-size figure (paper.evidence already reads them);
//   · the answers (回单) to the 补实验 / 补文献 tickets sent for reviewer comments → the chapter each comment points at is
//     rewritten, and once that chapter has passed review again the reply to the comment is drafted in the response letter;
//   · a writing comment of the whole-paper mock review (paper-mock-review.js) → its chapter is rewritten straight away.
// Every rewrite goes through the ordinary chapter loop of paper-work.advance (draft → another AI's independent review → proof
// gate), so numbers still come only from {{F}} measured records and citations only from [[S]] sources with readable text.
// The drafted reply carries no number of its own: the letter quotes the reviewed before/after excerpt of the revision.
const { createHash } = require('node:crypto');
const { reviseSection } = require('./paper-work');
const rebuttal = require('./paper-rebuttal');

const NOTE_MAX = 1200;
const ABLATION = [/消融|ablation/i, /结果|results?|evaluation|评估|评测/i, /实验|experiments?/i, /讨论|分析|discussion|analysis/i];
const EXPERIMENT = [/结果|results?|evaluation|评估|评测/i, /实验|experiments?/i, /消融|ablation/i, /讨论|分析|discussion|analysis/i];
const LITERATURE = [/相关工作|相关研究|文献|related/i, /背景|background/i, /引言|绪论|introduction/i, /讨论|discussion/i];
const WRITING = [/讨论|discussion/i, /方法|methods?/i, /引言|绪论|introduction/i];
const FINAL = new Set(['done', 'declined']);
const clip = (text, n) => {
  const t = String(text ?? '').replace(/\s+/g, ' ').trim();
  return t.length > n ? t.slice(0, n - 1) + '…' : t;
};
const digest = (value) => createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
const written = (c) => Boolean(c && (c.body || c.previousBody));

// The chapter a kind of result belongs in: the last chapter whose title matches the first pattern that matches any; with no
// matching title, the written chapter citing the most measured records.
function chapterFor(sections, patterns) {
  const list = (sections || []).map((c, i) => ({ c, i })).filter(({ c }) => written(c));
  for (const re of patterns) {
    const hit = list.filter(({ c }) => re.test(String(c.title || '')));
    if (hit.length) return hit.at(-1).i;
  }
  const count = (c) => (String(c.body || c.previousBody).match(/\{\{F\d+\}\}/g) || []).length;
  const top = [...list].sort((a, b) => count(b.c) - count(a.c))[0];
  return top ? top.i : null;
}

// A plan that measured at least one variant besides the full method, keyed by what it measured (a variant added later, or
// the plan finished after stopping early, gives a new key).
const { resultKey: ablationKey } = require('./research-ablation');

function ablationNote(request, plan) {
  const total = plan.variants.length,
    done = plan.variants.filter((v) => v.status === 'done').length;
  const vs = plan.variants.filter((v) => v.role === 'external' && v.status === 'done').map((v) => '「' + v.variant + '」');
  return (
    (vs.length ? '这一组里有和已发表方法' + vs.join('、') + '在同样条件下的对比，请写明相对它们的差值与区间，并引用对应论文。' : '') +
    '研究层的结构化消融有了结果（研究记录 ' + request + '，主指标 ' + plan.primaryKey + '，' + done + '/' + total +
    ' 个变体已实测）。请在本章写入消融分析：逐个说明移除各组件后主指标的变化与区间，数字只用 {{F编号}} 引用核准实测记录里注明「消融」的条目，不要手写数字；消融表和效应量图由软件插入。' +
    (done < total ? '尚未实测的变体如实写明未测，不推断其结果。' : '')
  );
}

// Labels for the papers a literature 回单 read and a second AI checked against the original: each becomes a source the
// chapter may cite once its text is readable (paper-work.evidenceFor resolves the link).
function literatureSources(ticket) {
  return (ticket.papers || [])
    .filter((p) => p && p.checkedBy && !p.gap && typeof p.link === 'string' && /^https:\/\//.test(p.link))
    .slice(0, 12)
    .map((p) => clip(p.title || '未命名文献', 200) + ' ' + p.link);
}

// A 递单 that was answered on the spot (the floor already held the measurement) has no ticket: kept on the item instead.
function recordInstant(s, itemId, kind, result) {
  const q = rebuttal.allItems(s).find((x) => x.id === itemId);
  if (!q || !['experiment', 'literature'].includes(kind) || !String(result || '').trim()) return false;
  (q.instantReturns ??= []).push({ id: 'instant-' + digest([itemId, kind, result]), kind, status: 'done', result: clip(result, 1500) });
  if (q.status !== 'done') q.status = 'in_progress';
  return true;
}

function returnsOf(q, byId) {
  const own = (q.tickets || []).map((id) => byId.get(id) || { id, status: 'declined', decision: '这张单子已不在楼里', kind: null });
  return [...own, ...(q.instantReturns || [])];
}

// Replies to comments whose chapter has passed review again since its 回单 came back.
function draftReplies(s) {
  const p = s.paper;
  if (s.status !== 'done' || !p?.rebuttal) return false;
  let drafted = false;
  for (const q of rebuttal.allItems(s)) {
    const auto = q.autoReply;
    if (auto?.status !== 'revising') continue;
    const c = p.sections[auto.section];
    if (!c?.body || !c.reviewer) continue;
    const hunks = rebuttal.changes(s).filter((h) => h.sectionIndex === auto.section);
    if (!hunks.length) {
      auto.status = 'unchanged';
      drafted = true;
      continue;
    }
    const h = hunks.reduce((a, b) => (b.afterCount > a.afterCount ? b : a));
    const en = !/[一-鿿]/.test(q.comment || '');
    const title = c.title,
      mine = !q.response;
    const reply =
      auto.kind === 'writing'
        ? en
          ? 'Thank you for this comment. We revised the section "' + title + '" accordingly; the before/after excerpt is quoted below.'
          : '感谢审稿人的意见。我们按意见修订了「' + title + '」，修订前后对照见下文。'
        : auto.kind === 'experiment+literature'
        ? en
          ? 'Thank you for this suggestion. We ran the requested additional experiments, added the comparison with the relevant literature, and report both in the revised section "' + title + '"; the before/after excerpt is quoted below.'
          : '感谢审稿人的建议。我们按意见补充了实验并与相关文献进行了对比，实测结果与文献讨论均已写入修订稿「' + title + '」，修订前后对照见下文。'
        : auto.kind === 'experiment'
        ? en
          ? 'Thank you for this suggestion. We ran the requested additional experiments and report the measured results in the revised section "' + title + '"; the before/after excerpt is quoted below.'
          : '感谢审稿人的建议。我们按意见补充了实验，实测结果已写入修订稿「' + title + '」，修订前后对照见下文。'
        : en
          ? 'Thank you for pointing us to this literature. We added the comparison with the relevant work to the revised section "' + title + '"; the before/after excerpt is quoted below.'
          : '感谢审稿人的提醒。我们补充了与相关文献的对比，写入修订稿「' + title + '」，修订前后对照见下文。';
    rebuttal.updateRebuttalItem(s, q.id, {
      ...(q.response ? {} : { response: reply }),
      ...(q.stance ? {} : { stance: 'agree' }),
      sectionIndex: auto.section,
      diffIndex: h.index,
      ...(q.sectionRef ? {} : { sectionRef: title }),
      ...(q.revisionKind ? {} : { revisionKind: { experiment: 'experiment', 'experiment+literature': 'experiment', writing: 'structure' }[auto.kind] || 'citation' }),
      status: 'done',
    });
    Object.assign(auto, { status: 'drafted', at: Date.now(), byApp: mine });
    drafted = true;
  }
  if (drafted) {
    try {
      rebuttal.buildNobleResponseLetter(s);
    } catch {
      /* the letter is rebuilt when the person opens it */
    }
  }
  return drafted;
}

// One pass over what came back for this paper. Returns 'revise' when chapters were sent back to be rewritten (the caller
// starts the writer), 'saved' when only records changed, null when nothing did. plans: [{ request, plan }] of the finished
// research offices below; tickets: the tickets this paper sent.
function follow(s, { plans = [], tickets = [] } = {}) {
  const p = s?.paper;
  if (!p?.bundle || !Array.isArray(p.sections) || ['running', 'setup'].includes(s.status)) return null;
  let saved = draftReplies(s);
  const followed = (p.followed ??= { ablation: {} });
  const notes = new Map(),
    log = [],
    add = (i, text) => notes.set(i, [...(notes.get(i) || []), text]);
  for (const { request, plan } of plans) {
    const key = ablationKey(plan);
    if (!key || followed.ablation[request] === key) continue;
    const i = chapterFor(p.sections, ABLATION);
    if (i == null) continue;
    followed.ablation[request] = key;
    add(i, ablationNote(request, plan));
    log.push({ kind: 'ablation', request, section: p.sections[i].title });
    saved = true;
  }
  // writing comments of the whole-paper mock review (paper-mock-review.js) need nothing from another floor: straight back
  // to their chapter, once
  for (const q of p.rebuttal?.mock && !p.rebuttal.mock.final ? rebuttal.allItems(s) : []) {
    if (!q.autoWrite || q.autoReply || q.status === 'done') continue;
    const i = written(p.sections[q.sectionIndex]) ? q.sectionIndex : chapterFor(p.sections, WRITING);
    if (i == null) continue;
    add(i, '回应审稿意见 ' + q.id + '：' + clip(q.comment, 400) + '\n按意见修订本章的论证与表述；不新增没有 {{F编号}} 实测记录或 [[S编号]] 出处支持的论断，做不到的如实写进局限。');
    q.autoReply = { status: 'revising', kind: 'writing', section: i, at: Date.now() };
    if (q.sectionIndex !== i) {
      q.sectionIndex = i;
      delete q.diffIndex;
      delete q.diffIdentity;
    }
    q.status = 'in_progress';
    log.push({ kind: 'mock-review', item: q.id, section: p.sections[i].title });
    saved = true;
  }
  const byId = new Map(tickets.map((t) => [t.id, t]));
  for (const q of p.rebuttal ? rebuttal.allItems(s) : []) {
    if (q.returns || !(q.tickets?.length || q.instantReturns?.length)) continue;
    const back = returnsOf(q, byId);
    if (!back.every((t) => FINAL.has(t.status))) continue;
    q.returns = back.map((t) => ({ id: t.id, kind: t.kind, status: t.status, result: clip(t.result || t.decision || '', 600), at: Date.now() }));
    saved = true;
    const done = back.filter((t) => t.status === 'done');
    if (!done.length) {
      q.autoReply = { status: 'declined', at: Date.now() };
      if (q.status === 'in_progress') q.status = 'pending';
      continue;
    }
    const hasExp = done.some((t) => t.kind === 'experiment');
    const hasLit = done.some((t) => t.kind === 'literature');
    const kind = hasExp ? 'experiment' : 'literature';
    const parent = p.rebuttal.items.find((item) => item === q || item.subItems?.includes(q));
    const chosen = [q.sectionIndex, parent?.sectionIndex].find((i) => Number.isInteger(i) && written(p.sections[i]));
    const i = chosen ?? chapterFor(p.sections, hasExp ? EXPERIMENT : LITERATURE);
    if (i == null) continue;
    if (hasLit) {
      const labels = done.filter((t) => t.kind === 'literature').flatMap(literatureSources);
      if (labels.length) p.supplementSources = [...new Set([...(p.supplementSources || []), ...labels])].slice(-40);
    }
    const guidance = [
      hasExp ? '把补充实验写进本章；实测数字只用 {{F编号}} 引用核准实测记录，不照抄回单里的数字，没有对应实测记录的结论不写。' : '',
      hasLit ? '把与这些文献的对比写进本章；只用 [[S编号]] 引用能读到原文的出处，论断要能在原文里核对到。' : '',
    ].filter(Boolean).join('\n');
    add(
      i,
      '回应审稿意见 ' + q.id + '：' + clip(q.comment, 300) + '\n下层回单：' + clip(done.map((t) => t.result).join('；'), 500) + '\n' + guidance
    );
    q.autoReply = { status: 'revising', kind: hasExp && hasLit ? 'experiment+literature' : kind, section: i, at: Date.now() };
    if (q.sectionIndex !== i) {
      q.sectionIndex = i;
      delete q.diffIndex;
      delete q.diffIdentity;
    }
    if (q.status !== 'done') q.status = 'in_progress';
    log.push({ kind: 'rebuttal', item: q.id, section: p.sections[i].title });
  }
  if (log.length) p.followLog = [...(p.followLog || []), ...log.map((x) => ({ ...x, at: Date.now() }))].slice(-30);
  if (!notes.size) return saved ? 'saved' : null;
  const from = s.status === 'done' ? Infinity : p.index;
  for (const [i, texts] of [...notes].sort((a, b) => a[0] - b[0])) {
    const note = texts.join('\n').slice(0, NOTE_MAX).trim();
    reviseSection(s, i, note);
    p.sections[i].feedback = '补充结果后的修订：' + note;
  }
  p.index = Math.min(from, ...notes.keys());
  return 'revise';
}

module.exports = { follow, draftReplies, recordInstant, chapterFor, ablationKey, literatureSources };

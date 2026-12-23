'use strict';
const { buildRebuttalPlan } = require('./paper-bib');
const { venue, exportText } = require('./paper-submission');
const { createHash } = require('node:crypto');
const flags = {
  agree: ['同意。', 'We agree.'],
  partial: ['部分同意。', 'We agree in part.'],
  respectful_disagree: ['感谢这一意见，我们有不同判断。', 'We respectfully disagree.'],
};
const kinds = {
  experiment: ['补充实验', 'Experiments'],
  citation: ['补齐引用', 'References'],
  structure: ['结构修订', 'Manuscript structure'],
};
const keyOf = (text) => createHash('sha256').update(text).digest('hex');
function rating(value, guide) {
  const score = value == null ? '' : String(value).trim(),
    label = guide?.overallScale?.labels?.[score] || score;
  return { score, label, borderline: /borderline|marginally|leaning|边缘|边界/i.test(label) };
}
function letterSuffix(i) {
  let s = '';
  for (let n = i + 1; n; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(97 + ((n - 1) % 26)) + s;
  return s;
}
function splitReviewerComments(raw, options = {}) {
  if (typeof raw !== 'string' || !raw.trim() || raw.length > 20000) throw Error('请粘贴 1～20000 字的审稿意见');
  const guide = options.venueId ? venue(options.venueId) : null,
    ratings = { ...(options.reviewers || {}) },
    blocks = [],
    seq = new Map();
  let reviewer = 'R1',
    current = '';
  const flush = () => {
    if (current.trim()) blocks.push({ reviewer, text: current.replace(/(?:\r?\n)+$/, '') });
    current = '';
  };
  for (const m of raw.matchAll(/[^\r\n]*(?:\r\n|\n|\r|$)/g)) {
    const line = m[0];
    if (!line) continue;
    const tagged = line.match(/^\s*\[?R(\d+)\]?\s*[-/]\s*Q(\d+)\b/i);
    if (tagged) {
      flush();
      reviewer = 'R' + Number(tagged[1]);
      current = line;
      continue;
    }
    const standaloneScore = line
      .trim()
      .match(/^(?:overall\s+)?(?:score|rating|recommendation|评分|档位)\s*[:：=]\s*(.+)$/i);
    if (standaloneScore) {
      const value = standaloneScore[1].trim();
      ratings[reviewer] ??= value.match(/^\d+(?:\.\d+)?(?=\s*[/(:（]|\s*$)/)?.[0] || value;
      continue;
    }
    const heading = line.match(/^\s*\[?(?:reviewer\s*#?\s*|审稿人\s*|R)(\d+)\]?\s*(?=[(:：\[（\s]|$)/i);
    if (heading) {
      flush();
      reviewer = 'R' + Number(heading[1]);
      const rest = line.slice(heading[0].length);
      const score = rest.match(
        /(?:score|rating|recommendation|评分|档位)\s*[:：=]?\s*(\d+(?:\.\d+)?|borderline (?:accept|reject)|marginally [\w ]+|[^)\]）：:\n]+)/i
      );
      if (score) ratings[reviewer] ??= score[1].trim();
      const text = rest
        .replace(/^\s*[(（\[]?(?:score|rating|recommendation|评分|档位)\s*[:：=]?\s*[^)\]）\n:：]+[)\]）]?\s*/i, '')
        .replace(/^\s*[:：]\s*/, '');
      if (text.trim()) current = text;
    } else {
      if (/^\s*(?:[-*•]\s+|\d+[.)、]\s*|(?:weakness|comment|question|Q)\s*\d+\s*[:.)：])/i.test(line)) flush();
      current += line;
    }
  }
  flush();
  if (!blocks.length) throw Error('未能从输入中拆出具体的审稿意见条款');
  return blocks.map(({ reviewer, text }, i) => {
    const num = (seq.get(reviewer) || 0) + 1;
    seq.set(reviewer, num);
    const parts = text.match(/[^?？;；]+(?:[?？;；]+|$)/g) || [text];
    const questions = parts
      .flatMap((part) =>
        part.split(
          /\s+(?=\([a-z0-9]+\)|(?:and|also)\s+(?:please|could you|can you|why|how|compare|report|clarify|justify|add|explain|provide|cite|show|include|test)\b)|(?=另外[，,]|其次[，,]|同时请|(?:并|并且)(?:请|补充|解释|说明|报告|提供))/i
        )
      )
      .filter((s) => s.trim());
    const score = rating(ratings[reviewer], guide),
      actionsOf = (part) => buildRebuttalPlan(part)[0]?.actions || ['writing:修订正文说明'];
    const subItems = questions.map((question, j) => ({
      id: reviewer + '-Q' + num + letterSuffix(j),
      comment: question,
      actions: actionsOf(question),
      status: 'pending',
    }));
    const actions = [...new Set(subItems.flatMap((q) => q.actions))],
      core =
        actions.some((a) => a.startsWith('research:')) ||
        /core|central|method|soundness|validity|核心|方法|证据|结论/i.test(text);
    return {
      id: 'R' + (i + 1),
      reviewer,
      score: score.score,
      scoreLabel: score.label,
      priority: score.borderline && core ? 'high' : 'normal',
      comment: text,
      actions,
      status: 'pending',
      subItems,
    };
  });
}
function planRebuttal(s, text, options = {}) {
  if (!s?.paper?.bundle) throw Error('请等论文成品生成后再拆解审稿意见');
  const old = s.paper.rebuttal,
    // fresh: a new review that says the same thing word for word is still a new round, not the old items already answered
    sameText = !options.fresh && old?.originalText === text;
  const reviewers = sameText
    ? Object.fromEntries(old.items.map((r) => [r.reviewer, r.score]).filter(([, score]) => score))
    : {};
  const items = splitReviewerComments(text, {
    ...options,
    venueId: options.venueId || (sameText ? old.venueId : null),
    reviewers: { ...reviewers, ...options.reviewers },
  });
  if (sameText) {
    for (const [i, r] of old.items.entries()) {
      const fresh = items[i];
      Object.assign(r, { priority: fresh.priority, score: fresh.score, scoreLabel: fresh.scoreLabel });
    }
    old.venueId = options.venueId || old.venueId;
    delete old.letter;
    return old;
  }
  const baseline = (s.paper.sections || []).map((c, i) => ({
    index: i,
    id: c.id,
    title: c.title,
    body: c.body ?? c.previousBody ?? '',
  }));
  s.paper.rebuttal = {
    at: Date.now(),
    originalText: text,
    items,
    baseline,
    venueId: options.venueId || null,
    ...(old
      ? {
          history: [
            ...(old.history || []),
            Object.fromEntries(Object.entries(old).filter(([k]) => k !== 'history')),
          ],
        }
      : {}),
  };
  return s.paper.rebuttal;
}
function allItems(s) {
  return (s?.paper?.rebuttal?.items || []).flatMap((p) => [p, ...(p.subItems || [])]);
}
const hunkKey = (h) =>
  keyOf(JSON.stringify([h.title, h.beforeStart, h.beforeCount, h.beforeExcerpt, h.afterExcerpt]));
function updateRebuttalItem(s, id, patch = {}) {
  if (!Array.isArray(s?.paper?.rebuttal?.items)) throw Error('还没有拆解审稿意见');
  const all = allItems(s),
    old = all.find((i) => i.id === id);
  if (!old) throw Error('找不到这条审稿意见');
  const item = { ...old };
  if (['pending', 'in_progress', 'done'].includes(patch.status)) item.status = patch.status;
  if (typeof patch.response === 'string') item.response = patch.response.trim().slice(0, 20000);
  if (Array.isArray(patch.tickets)) {
    const previous = patch.sentActions ? old.tickets || [] : [];
    item.tickets = [...new Set([...previous, ...patch.tickets].filter((t) => typeof t === 'string'))].slice(0, 4);
  }
  if (Array.isArray(patch.sentActions))
    item.sentActions = [
      ...new Set([...(old.sentActions || []), ...patch.sentActions.filter((a) => old.actions?.includes(a))]),
    ];
  if (patch.stance !== undefined) {
    if (patch.stance && !Object.hasOwn(flags, patch.stance)) throw Error('请选择有效的回复立场');
    item.stance = patch.stance;
  }
  if (patch.sectionIndex === null || patch.sectionIndex === '') {
    delete item.sectionIndex;
    delete item.diffIndex;
    delete item.diffIdentity;
  }
  if (patch.sectionIndex != null && patch.sectionIndex !== '') {
    if (!Number.isInteger(patch.sectionIndex) || !s.paper.sections?.[patch.sectionIndex])
      throw Error('该章节不存在');
    if (item.sectionIndex !== patch.sectionIndex) {
      delete item.diffIndex;
      delete item.diffIdentity;
    }
    item.sectionIndex = patch.sectionIndex;
  }
  if (typeof patch.sectionRef === 'string') item.sectionRef = patch.sectionRef.trim();
  if (patch.diffIndex === null) {
    delete item.diffIndex;
    delete item.diffIdentity;
  }
  if (patch.diffIndex != null) {
    if (!Number.isInteger(patch.diffIndex) || patch.diffIndex < 0) throw Error('修改区块无效');
    const h = changes(s).find((h) => h.sectionIndex === item.sectionIndex && h.index === patch.diffIndex);
    if (!h) throw Error('请重新选择当前稿的修订区块');
    item.diffIndex = patch.diffIndex;
    item.diffIdentity = hunkKey(h);
  }
  if (patch.revisionKind !== undefined) {
    if (patch.revisionKind && !Object.hasOwn(kinds, patch.revisionKind)) throw Error('修改类型无效');
    item.revisionKind = patch.revisionKind;
  }
  if (patch.conflictWith !== undefined) {
    const other = typeof patch.conflictWith === 'string' ? patch.conflictWith.trim() : '';
    if (other) {
      if (other === id || !all.some((i) => i.id === other) || !patch.decision?.trim() || !patch.rationale?.trim())
        throw Error('互斥意见须填写另一条有效编号、取舍及理由');
    }
    Object.assign(item, {
      conflictWith: other,
      decision: other ? patch.decision.trim() : '',
      rationale: other ? patch.rationale.trim() : '',
    });
  }
  Object.assign(old, item);
  delete s.paper.rebuttal.letter;
  return old;
}
// Line ranges stay relative to the submitted and revised section, including pure additions and deletions.
function lineDiff(before, after) {
  if (before === after) return [];
  const a = before ? before.split(/\r?\n/) : [],
    b = after ? after.split(/\r?\n/) : [],
    blocks = [];
  let first = 0,
    ae = a.length,
    be = b.length;
  while (first < ae && first < be && a[first] === b[first]) first++;
  while (ae > first && be > first && a[ae - 1] === b[be - 1]) {
    ae--;
    be--;
  }
  const add = (i, j, x, y) =>
    blocks.push({
      beforeStart: i + 1,
      beforeCount: x - i,
      afterStart: j + 1,
      afterCount: y - j,
      beforeExcerpt: a.slice(i, x).join('\n'),
      afterExcerpt: b.slice(j, y).join('\n'),
    });
  if ((ae - first + 1) * (be - first + 1) > 200000) {
    add(first, first, ae, be);
    return blocks;
  }
  const width = be - first + 1,
    table = new Uint32Array((ae - first + 1) * width),
    at = (i, j) => (i - first) * width + j - first;
  for (let i = ae - 1; i >= first; i--)
    for (let j = be - 1; j >= first; j--)
      table[at(i, j)] =
        a[i] === b[j] ? 1 + table[at(i + 1, j + 1)] : Math.max(table[at(i + 1, j)], table[at(i, j + 1)]);
  let i = first,
    j = first,
    fromI = i,
    fromJ = j;
  while (i < ae || j < be) {
    if (i < ae && j < be && a[i] === b[j]) {
      if (fromI < i || fromJ < j) add(fromI, fromJ, i, j);
      i++;
      j++;
      fromI = i;
      fromJ = j;
    } else if (j >= be || (i < ae && table[at(i + 1, j)] >= table[at(i, j + 1)])) i++;
    else j++;
  }
  if (fromI < i || fromJ < j) add(fromI, fromJ, i, j);
  return blocks;
}
function changes(s) {
  const sections = s.paper.sections || [],
    baseline = s.paper.rebuttal?.baseline,
    used = new Set();
  const pairs = sections.map((sec, i) => {
    const available = (baseline || []).filter((b) => !used.has(b));
    const prior =
      (sec.id && available.find((b) => b.id === sec.id)) ||
      available.find((b) => b.title === sec.title) ||
      available.find(
        (b) => b.index === i && !sections.some((other) => other.title === b.title || (b.id && other.id === b.id))
      );
    if (prior) used.add(prior);
    return {
      title: sec.title,
      sectionIndex: i,
      before: prior?.body ?? (baseline ? '' : sec.previousBody),
      after: sec.body,
    };
  });
  for (const prior of baseline || [])
    if (!used.has(prior)) pairs.push({ title: prior.title, sectionIndex: null, before: prior.body, after: '' });
  return pairs.flatMap(({ title, sectionIndex, before, after }) =>
    typeof before === 'string' && typeof after === 'string'
      ? lineDiff(before, after).map((h, index) => ({ ...h, index, title, sectionIndex }))
      : []
  );
}
const range = (start, count) =>
  count === 0 ? '∅' : count === 1 ? String(start) : start + '–' + (start + count - 1);
function markedDiff(s, hunks = changes(s)) {
  const lines = ['# Tracked manuscript revisions'];
  for (const h of hunks) {
    lines.push(
      '## ' + h.title,
      '@@ -' + h.beforeStart + ',' + h.beforeCount + ' +' + h.afterStart + ',' + h.afterCount + ' @@'
    );
    if (h.beforeCount) lines.push(...h.beforeExcerpt.split('\n').map((t) => '- ' + t));
    if (h.afterCount) lines.push(...h.afterExcerpt.split('\n').map((t) => '+ ' + t));
  }
  if (!hunks.length) lines.push('未检测到可定位的版本差异。');
  return exportText(s, lines.join('\n'));
}
function buildNobleResponseLetter(s) {
  const plan = s?.paper?.rebuttal,
    items = plan?.items;
  if (!Array.isArray(items) || !items.length) throw Error('还没有拆解审稿意见');
  const en = !/[\u4e00-\u9fff]/.test(items.map((x) => x.comment).join('')),
    pick = (zh, eng) => (en ? eng : zh),
    guideId = plan.venueId || s.paper.submission?.venueId;
  const g = guideId ? venue(guideId) : null,
    transparent = !!(
      g?.transparentReviewPublicLetter ||
      g?.peerReviewModel === 'transparent-peer-review' ||
      g?.specialFlags?.some((f) => /transparent_peer_review/.test(f))
    );
  const hunks = changes(s),
    missing = [],
    missingDetails = [],
    points = [],
    summary = [],
    conflicts = [],
    warnings = [],
    responses = [];
  const lines = [
    pick('尊敬的审稿人：', 'Dear Reviewers,'),
    pick(
      '感谢各位审稿人的仔细审阅和建议。以下逐条回复。',
      'Thank you for your careful reading and suggestions. We respond to each point below.'
    ),
    pick('主要修订总览', 'Executive Summary of Major Revisions'),
  ];
  for (const item of items) {
    const sub = item.subItems || [];
    const targets = sub.length > 1 ? (item.response ? [item, ...sub] : sub) : sub[0]?.response ? [sub[0]] : [item];
    points.push(pick('审稿意见 ', 'Reviewer comment ') + item.id, item.comment);
    for (const q of targets) {
      const response = q.response || '',
        stance = q.stance || (targets.length === 1 ? item.stance : null),
        idx = q.sectionIndex ?? item.sectionIndex,
        matching = hunks.filter((h) => h.sectionIndex === idx);
      const chosen = q.diffIndex ?? item.diffIndex;
      const identity = q.diffIdentity ?? item.diffIdentity;
      const h = identity
          ? matching.find((h) => hunkKey(h) === identity)
          : chosen != null
            ? matching[chosen]
            : matching.length === 1
              ? matching[0]
              : null,
        ref = [
          q.sectionRef || item.sectionRef,
          h &&
            h.title +
              ' · ' +
              pick('原稿行 ', 'original lines ') +
              range(h.beforeStart, h.beforeCount) +
              ' / ' +
              pick('修订行 ', 'revised lines ') +
              range(h.afterStart, h.afterCount),
        ]
          .filter(Boolean)
          .join(' · ');
      if (!response) {
        if (q !== item && item.response) missingDetails.push(q.id);
        else missing.push(q.id);
      }
      if (!stance || !ref || (!h && (matching.length || chosen != null || q.revisionKind || item.revisionKind)))
        missingDetails.push(q.id);
      responses.push({
        id: q.id,
        reviewer: item.reviewer || null,
        originalComment: exportText(s, item.comment),
        stance: stance || null,
        response: exportText(s, response),
        sectionRef: exportText(s, ref),
        beforeExcerpt: h ? exportText(s, h.beforeExcerpt) : null,
        afterExcerpt: h ? exportText(s, h.afterExcerpt) : null,
      });
      if (q !== item) points.push(q.id + ' ' + q.comment);
      points.push(
        pick('回复：', 'Response: ') +
          (stance ? flags[stance][en ? 1 : 0] + ' ' : '') +
          (response || pick('【待补：这一条还没写回复】', '[TODO: response not written yet]'))
      );
      if (ref) points.push(ref);
      if (h) {
        q.diffExcerpt = { beforeExcerpt: h.beforeExcerpt, afterExcerpt: h.afterExcerpt, sectionRef: ref };
        points.push(
          pick('修订前', 'Before') + '\n' + (h.beforeExcerpt || '∅'),
          pick('修订后', 'After') + '\n' + (h.afterExcerpt || '∅')
        );
      } else {
        delete q.diffExcerpt;
        if (typeof idx === 'number')
          points.push(
            matching.length
              ? pick('请选择要引用的修订区块。', 'Select the revision hunk for this response.')
              : pick('尚无可核对的前后改动。', 'No verified revision excerpt yet.')
          );
      }
      const kind = q.revisionKind || item.revisionKind;
      if (response && h && kinds[kind])
        summary.push(kinds[kind][en ? 1 : 0] + ' · ' + q.id + ' · ' + ref + ' — ' + response);
      if (
        transparent &&
        /obviously (?:wrong|ignorant)|(?:reviewer|you) (?:clearly )?(?:failed to|did not|cannot) (?:read|understand)|ridiculous|incompetent|荒谬|无知|根本没读|显然没看懂/i.test(
          response
        )
      )
        warnings.push(q.id + ' · 透明评议下请重写可能被理解为讽刺或防御的措辞');
    }
  }
  for (const r of allItems(s).filter((q) => q.conflictWith))
    conflicts.push(r.id + ' / ' + r.conflictWith + ' — ' + r.decision + ' (' + r.rationale + ')');
  if (!summary.length)
    summary.push(
      ...[...new Set(hunks.map((h) => h.title))].map(
        (title) => pick('已定位章节修改 · ', 'Verified section changes · ') + title
      )
    );
  lines.push(...(summary.length ? summary : [pick('尚无可核实的修订。', 'No verified revisions yet.')]), ...points);
  if (conflicts.length)
    lines.push(pick('提交编辑的取舍说明', 'Editorial note on conflicting requests'), ...conflicts);
  lines.push(pick('此致\n作者', 'Sincerely,\nThe authors'));
  const result = {
    at: Date.now(),
    responses,
    text: exportText(s, lines.join('\n\n')),
    missing,
    missingDetails: [...new Set(missingDetails)],
    summary: summary.map((t) => exportText(s, t)),
    markedDiff: markedDiff(s, hunks),
    conflictCoverLetter: exportText(
      s,
      conflicts.length ? [pick('尊敬的编辑：', 'Dear Editor,'), ...conflicts].join('\n\n') : ''
    ),
    transparent,
    warnings,
    revisionIdentity: keyOf(JSON.stringify(hunks)),
  };
  plan.letter = result;
  return result;
}
function routeItems(s) {
  const handled = (q) => q.status === 'done' || (q.tickets?.length && !q.sentActions);
  return (s.paper?.rebuttal?.items || [])
    .flatMap((item) => {
      if (handled(item)) return [];
      const children = item.subItems || [];
      if (children.length === 1 && handled(children[0])) return [];
      return (children.length > 1 ? children : [item])
        .filter((q) => !handled(q))
        .map((q) => ({
          ...q,
          priority: item.priority,
          actions: (q.actions || []).filter((a) => /^(research|survey):/.test(a) && !q.sentActions?.includes(a)),
        }))
        .filter((q) => q.actions.length);
    })
    .sort((a, b) => Number(b.priority === 'high') - Number(a.priority === 'high'));
}
module.exports = {
  allItems,
  splitReviewerComments,
  planRebuttal,
  updateRebuttalItem,
  buildNobleResponseLetter,
  lineDiff,
  changes,
  markedDiff,
  routeItems,
};

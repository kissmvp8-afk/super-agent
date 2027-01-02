'use strict';
(() => {
  const labels = {
    planning: '拟刊时',
    preSubmit: '提交前',
    doaj: 'DOAJ',
    crossref: 'Crossref',
    'wos-clarivate': 'WoS',
  };
  const tri = [
    ['', '待核对'],
    ['yes', '是'],
    ['no', '否'],
  ];
  const lines = (s) =>
    s
      .split('\n')
      .map((v) => v.trim())
      .filter(Boolean);
  const optional = (v) => (v === '' ? null : v === 'yes');
  const triValue = (v) => (v === true ? 'yes' : v === false ? 'no' : '');
  const el = (tag, txt) => {
    const n = document.createElement(tag);
    if (txt != null) n.textContent = txt;
    return n;
  };
  function note(parent, txt) {
    const n = el('p', txt);
    n.className = 'note';
    parent.append(n);
  }
  function form(parent, label, node) {
    const l = el('label', label);
    l.className = 'rs-field';
    l.append(node);
    parent.append(l);
    return node;
  }
  function field(parent, label, value = '', multi = false) {
    const n = el(multi ? 'textarea' : 'input');
    n.value = value ?? '';
    if (multi) n.rows = 2;
    return form(parent, label, n);
  }
  function select(parent, label, options, selected) {
    const n = el('select');
    for (const [value, title] of options) n.add(new Option(title, value));
    if (selected != null && options.some(([value]) => String(value) === String(selected))) n.value = selected;
    return form(parent, label, n);
  }
  function box(parent, label, on = false) {
    const n = el('input');
    n.type = 'checkbox';
    n.checked = on === true;
    return form(parent, label, n);
  }
  function button(txt, onClick) {
    const b = el('button', txt);
    b.type = 'button';
    b.className = 'link';
    b.addEventListener('click', onClick);
    return b;
  }
  function preview(parent, label, text) {
    if (!text) return;
    const n = field(parent, label, text, true);
    n.rows = 7;
    n.readOnly = true;
  }
  function candidatesPanel(parent, s, opts, fold, act, venue) {
    note(parent, opts.notice);
    const rows = el('div'),
      cards = [];
    const add = button('添加候选期刊', () => makeJournal({}));
    parent.append(rows, add);
    function makeJournal(c) {
      if (cards.length >= 5) return;
      const part = fold(c.name || '候选期刊', 'journal-' + (c.issn || ''));
      part.open = !c.name || part.open;
      rows.append(part);
      const name = field(part, '刊名', c.name),
        issn = field(part, 'ISSN', c.issn),
        pub = field(part, '出版商', c.publisher);
      const tier = field(part, '候选梯队', c.tier),
        apc = field(part, 'APC 金额、币种及来源', c.apc),
        rate = field(part, '自引率（%）', c.selfCitation),
        days = field(part, '承诺录用天数（如有）', c.promisedAcceptanceDays);
      const unit = box(part, '已核对本单位目录', c.institutionChecked),
        policy = field(part, '单位文件及报销依据', c.unitPolicy),
        wos = select(
          part,
          'WoS 官方目录人工核查',
          [
            ['unknown', '待核对'],
            ['listed', '在列'],
            ['on-hold', 'On Hold'],
          ],
          c.wosStatus
        ),
        wosSource = field(part, '官方目录来源及核对日期', c.wosSource);
      const diligence = Object.entries(opts.diligence).map(([k, t]) => [k, box(part, t, c.diligence?.[k])]);
      const flags = Object.entries(opts.flags).map(([key, title]) => [key, box(part, title, c.redFlags?.[key])]);
      const observations = field(part, '其他尽调记录', c.observations, true);
      for (const stage of ['planning', 'preSubmit']) {
        const result = c.checks?.[stage];
        note(part, labels[stage] + ' · ' + (result ? new Date(result.at).toLocaleString() : '尚未核查'));
        if (result)
          for (const hit of result.sources) {
            const status =
              hit.status === 'unavailable'
                ? '查询暂不可用'
                : hit.status === 'unconfigured'
                  ? '未配置密钥'
                  : hit.indexed === true
                    ? '目录查到收录'
                    : hit.indexed === false
                      ? '目录未查到'
                      : hit.title
                        ? '查到期刊元数据，收录状态待核对'
                        : '收录状态待核对';
            note(
              part,
              labels[hit.id] +
                ' · ' +
                status +
                (hit.title ? ' · ' + hit.title : '') +
                (hit.note ? ' · ' + hit.note : '')
            );
          }
        if (result?.alerts?.length) note(part, '⚠ ' + result.alerts.join('；'));
      }
      const reader = () => ({
        tier: tier.value,
        diligence: Object.fromEntries(diligence.map(([k, v]) => [k, v.checked])),
        name: name.value,
        issn: issn.value,
        publisher: pub.value,
        apc: apc.value,
        selfCitation: rate.value,
        promisedAcceptanceDays: days.value,
        institutionChecked: unit.checked,
        unitPolicy: policy.value,
        wosStatus: wos.value,
        wosSource: wosSource.value,
        redFlags: Object.fromEntries(flags.map(([k, v]) => [k, v.checked])),
        observations: observations.value,
      });
      cards.push(reader);
      add.disabled = cards.length === 5;
      part.append(
        button('移除此候选', () => {
          cards.splice(cards.indexOf(reader), 1);
          part.remove();
          add.disabled = false;
        })
      );
    }
    for (const c of s.journals?.length ? s.journals : [{}]) makeJournal(c);
    const pre = fold('预印本冲突自检', 'preprint'),
      v = s.preprint || s.coverInput?.preprint || {};
    parent.append(pre);
    const status = select(
        pre,
        '预印本状态',
        [
          ['unknown', '待核对'],
          ['none', '无预印本'],
          ['planned', '计划公开'],
          ['posted', '已公开'],
        ],
        v.status
      ),
      patent = select(pre, '拟申请发明专利', tri, triValue(v.patentPlanned)),
      blind = select(
        pre,
        '匿名期政策',
        [
          ['unknown', '待核对'],
          ['permitted', '已核对允许发布及引用'],
          ['restricted', '限制发布或引用'],
        ],
        v.blindPolicy
      ),
      doi = field(pre, '预印本 DOI', v.doi),
      letter = box(pre, '投稿信已披露 DOI', v.letterDisclosed),
      form = box(pre, '投稿表单已披露 DOI', v.formDisclosed);
    for (const x of v.checks || [])
      note(
        pre,
        { na: '不适用', risk: '⚠ 风险', checked: '已核对', needs_human: '待人工核对' }[x.status] + ' · ' + x.text
      );
    const preprint = () => ({
      status: status.value,
      patentPlanned: optional(patent.value),
      blindPolicy: blind.value,
      doi: doi.value,
      letterDisclosed: letter.checked,
      formDisclosed: form.checked,
    });
    for (const stage of ['planning', 'preSubmit'])
      parent.append(
        act('记录' + labels[stage] + '核查', 'secondary', 'journal-audit', () => ({
          stage,
          candidates: cards.map((f) => f()),
          preprint: preprint(),
          venueId: venue.value,
        }))
      );
    return preprint;
  }
  function coverPanel(parent, s, paper, act, venue, preprint) {
    const v = s.coverInput || {};
    const lang = select(
        parent,
        '草稿语言',
        [
          ['zh', '中文'],
          ['en', 'English'],
        ],
        v.language
      ),
      journal = field(parent, '目标期刊', v.journal || s.journals?.[0]?.name),
      type = field(parent, '文章类型', v.articleType),
      fit = field(parent, '与该刊读者及近期论文的契合点', v.fit, true);
    const available = Object.keys(paper.evidence?.facts || {}).filter(
      (id) =>
        paper.evidence.factInfo?.[id]?.origin === 'machine' && paper.evidence.factInfo[id].type === 'measurement'
    );
    const chosen = v.factIds || available.slice(0, 2);
    const facts = available.map((id) => [
      id,
      box(parent, id + ' · ' + paper.evidence.facts[id], chosen.includes(id)),
    ]);
    const finding = field(parent, '作者明确提供的核心发现（可留空）', v.explicitFinding, true),
      refs = field(
        parent,
        '关联文献（每行一篇，可填已读来源 S 编号，最多两篇）',
        (v.references || []).join('\n'),
        true
      ),
      interests = field(parent, '作者利益冲突声明', v.interests),
      patentNote = field(parent, '专利状态说明', v.patentNote),
      reviewerNote = field(parent, '审稿人建议或回避理由（选填）', v.reviewerNote),
      confirm = box(parent, '全体作者已确认原创性、未同时送审并同意提交', v.originalityConfirmed);
    const input = () => ({
      venueId: venue.value,
      language: lang.value,
      journal: journal.value,
      articleType: type.value,
      fit: fit.value,
      explicitFinding: finding.value,
      factIds: facts.filter(([, n]) => n.checked).map(([id]) => id),
      references: lines(refs.value),
      preprint: preprint(),
      interests: interests.value,
      originalityConfirmed: confirm.checked,
      patentNote: patentNote.value,
      reviewerNote: reviewerNote.value,
    });
    parent.append(
      act('预览投稿信', 'secondary', 'cover-letter', input),
      act('导出投稿信', 'link', 'cover-letter', () => ({ ...input(), export: true }))
    );
    if (!s.coverLetter) return;
    const l = s.coverLetter;
    note(
      parent,
      '约 ' + l.wordCount + (l.language === 'en' ? ' 个英文词' : ' 个字') + ' · 一页建议上限 ' + l.limit
    );
    for (const warning of l.warnings) note(parent, '⚠ ' + warning);
    if (!l.required) note(parent, '该刊会规则未要求投稿信。');
    if (l.elements?.length) note(parent, '目标刊要求 · ' + l.elements.join('；'));
    preview(parent, 'Cover Letter 草稿', l.text);
  }
  function rebuttalPanel(parent, doc, act, venue, fold) {
    const paper = doc.paper,
      r = paper.rebuttal || {};
    if (!paper.bundle) {
      note(parent, '论文成品生成后可导入审稿意见。');
      return;
    }
    const m = paper.mockReview;
    if (m) {
      const head = {
        completed: '专家团整篇审稿 · ' + (m.venueId || '') +
          (m.panel?.length ? ' · ' + m.panel.length + ' 位审稿人' + (m.editor ? '，责任编辑 ' + m.editor : '，责任编辑未答，已合并各位意见') : ' · ' + (m.by || '')) +
          (m.decision ? ' · ' + ({ accept: '接受', minor: '小修', major: '大修', reject: '拒稿' }[m.decision] || m.decision) : '') +
          (m.overallScore != null ? ' · 总评 ' + m.overallScore : '') +
          (m.comments?.length ? ' · ' + m.comments.length + (paper.mockLeft ? ' 条意见，等你决定改不改' : ' 条意见已自动交给返修') : ' · 没有需要返修的意见'),
        unavailable: '专家团整篇审稿没做成：' + (m.reason || ''),
        stale: '专家团审稿期间论文改过了，会在下次交付后重审',
      }[m.status];
      if (head) note(parent, head);
      const rounds = paper.mockRounds || [];
      if (rounds.length > 1) note(parent, rounds.map((x, i) => (i ? '再审 ' + i : '初审') + '：严重意见 ' + x.serious + ' 条，共 ' + x.comments + ' 条').join('；'));
      if (m.undone?.length) note(parent, '改完反而变差，已退回上一版：' + m.undone.map((x) => '「' + x.title + '」' + (x.why ? '（' + x.why + '）' : '')).join('；')
        + (m.comments?.length ? '。其余章节的修改都留着。' : '。其余章节的修改都留着，没有别的要改。'));
      if (m.summary) preview(parent, '审稿总结', m.summary);
      if (m.panel?.length)
        preview(parent, '各位审稿人', m.panel.map((r) => r.name + '（' + r.by + '）：' + (r.comments ? r.comments + ' 条意见' : '没有意见') +
          (r.summary ? '。' + r.summary : '')).join('\n') + (m.missing?.length ? '\n没能答上：' + m.missing.join('、') : ''));
      if (m.rulings?.length)
        preview(parent, '责任编辑的裁决', m.rulings.map((r) => (r.decision === 'adopt' ? '采纳：' : '驳回：') + r.issue + '。' + r.why).join('\n'));
    }
    if (!r.originalText || r.mock)
      parent.append(act(m ? '请专家团再审一次' : '请专家团整篇审稿', 'link', 'paper-mock-review', {}));
    if (r.mock) note(parent, '下面是专家团模拟审稿的意见；收到真实审稿意见后粘贴进来，会替换这些模拟意见。');
    const original = field(parent, '审稿意见原文', r.originalText || '', true);
    const scores = Object.fromEntries((r.items || []).filter((x) => x.score).map((x) => [x.reviewer, x.score]));
    const ratings = field(
      parent,
      '评分或档位（每行 R1 | 评分）',
      Object.entries(scores)
        .map(([k, v]) => k + ' | ' + v)
        .join('\n'),
      true
    );
    parent.append(
      act('拆解审稿意见', 'secondary', 'plan-rebuttal', () => ({
        venueId: venue.value,
        text: original.value,
        reviewers: Object.fromEntries(
          lines(ratings.value).map((line) => {
            const m = line.match(/^(R\d+)\s*[|｜]\s*(.+)$/i);
            if (!m) throw Error('评分请填写 R1 | 评分');
            return [m[1].toUpperCase(), m[2]];
          })
        ),
      }))
    );
    if (!r.items?.length) return;
    const ids = r.items.flatMap((i) => [i, ...(i.subItems || [])]).map((i) => [i.id, i.id]);
    for (const item of r.items) {
      const part = fold(
        item.id +
          ' · ' +
          (item.reviewer || '审稿意见') +
          (item.scoreLabel ? ' · ' + item.scoreLabel : '') +
          (item.priority === 'high' ? ' · 高优先级' : ''),
        'review-' + item.id
      );
      parent.append(part);
      const quote = el('pre', item.comment);
      quote.className = 'document-text';
      part.append(quote);
      const targets = item.subItems?.length > 1 ? item.subItems : [item];
      if (targets !== item.subItems && item.subItems?.[0]?.response) targets[0] = item.subItems[0];
      if (targets === item.subItems && item.response) preview(part, '已保存的整条回复', item.response);
      for (const q of targets) {
        const area = fold(
          q.id + ' · ' + { done: '已处理', pending: '待处理', in_progress: '处理中' }[q.status || 'pending'],
          'edit-' + q.id
        );
        part.append(area);
        if (q !== item) note(area, q.comment);
        if (q.actions?.length) note(area, q.actions.join(' / '));
        if (q.tickets?.length) note(area, '已递单 · ' + q.tickets.join('、'));
        for (const r of q.returns || [])
          note(area, (r.status === 'done' ? '回单 · ' : '没办成 · ') + (r.result || ''));
        const auto = {
          revising: '回单已到，正在按回单重写所定位的章节，复核通过后自动起草回复。',
          drafted: '已按回单重写并复核章节，回复已自动起草，请过目后再导出。',
          declined: '递单没有办成，这一条请手动回复。',
          unchanged: '按回单重写后这一章没有可对照的改动，这一条请手动回复。',
        }[q.autoReply?.status];
        if (auto) note(area, auto);
        const stance = select(
            area,
            '回复立场',
            [
              ['', '待确定'],
              ['agree', '同意'],
              ['partial', '部分同意'],
              ['respectful_disagree', '礼貌持异议'],
            ],
            q.stance
          ),
          response = field(area, '逐点回复', q.response, true),
          section = select(
            area,
            '定位章节',
            [['', '未选择'], ...(paper.sections || []).map((s, i) => [String(i), s.title])],
            q.sectionIndex
          ),
          ref = field(area, '具体章节、段落或行号', q.sectionRef),
          hunk = select(area, '修订区块', [], null),
          kind = select(
            area,
            '修订类型',
            [
              ['', '未指定'],
              ['experiment', '新增实验'],
              ['citation', '补齐引用'],
              ['structure', '结构修订'],
            ],
            q.revisionKind
          );
        function hunkOptions() {
          hunk.replaceChildren(new Option('单一区块自动定位', ''));
          for (const h of doc.submissionOptions.hunks || [])
            if (section.value !== '' && h.sectionIndex === Number(section.value))
              hunk.add(new Option('原稿行 ' + h.beforeStart + ' / 修订行 ' + h.afterStart, String(h.index)));
        }
        hunkOptions();
        if (q.diffIndex != null) hunk.value = String(q.diffIndex);
        section.addEventListener('change', hunkOptions);
        const conflicts = select(
            area,
            '互斥意见编号',
            [['', '无'], ...ids.filter(([id]) => id !== q.id)],
            q.conflictWith
          ),
          decision = field(area, '意见取舍', q.decision),
          rationale = field(area, '向编辑说明的理由', q.rationale),
          status = select(
            area,
            '处理状态',
            [
              ['pending', '待处理'],
              ['in_progress', '处理中'],
              ['done', '已处理'],
            ],
            q.status
          );
        area.append(
          act('保存逐条回复', 'link', 'rebuttal-response', () => ({
            id: q.id,
            stance: stance.value,
            status: status.value,
            response: response.value,
            sectionIndex: section.value === '' ? null : Number(section.value),
            diffIndex: hunk.value === '' ? null : Number(hunk.value),
            sectionRef: ref.value,
            revisionKind: kind.value,
            conflictWith: conflicts.value,
            decision: decision.value,
            rationale: rationale.value,
          }))
        );
        if (paper.sections?.length) {
          const revise = act('按此意见重写所选章节', 'link', 'rebuttal-revise', () => ({
            id: q.id,
            index: Number(section.value),
          }));
          revise.disabled = section.value === '';
          section.addEventListener('change', () => {
            revise.disabled = section.value === '';
          });
          area.append(revise);
        }
      }
    }
    parent.append(
      act('按优先级派发补实验与补文献', 'secondary', 'rebuttal-route', {}),
      act('预览自包含回复信', 'secondary', 'rebuttal-letter', {}),
      act('导出回复信与 marked-diff.md', 'link', 'rebuttal-diff', {})
    );
    if (r.routed)
      note(
        parent,
        '已递出 ' + r.routed.sent + ' 项' + (r.routed.skipped?.length ? ' · ' + r.routed.skipped.join('；') : '')
      );
    if (r.letter) {
      const l = r.letter;
      if (l.transparent) note(parent, '目标刊启用透明同行评议，回复信可能公开。');
      for (const w of l.warnings || []) note(parent, '⚠ ' + w);
      if (l.missing.length) note(parent, '待填回复 · ' + l.missing.join('、'));
      if (l.missingDetails?.length) note(parent, '待补立场、定位或逐项核实 · ' + l.missingDetails.join('、'));
      preview(parent, '回复信草稿', l.text);
      const copy = button('复制回复信', async () => {
        try { await window.CopyText.copy(l.text); copy.textContent = '已复制'; }
        catch { copy.textContent = '没能复制'; }
        setTimeout(() => { copy.textContent = '复制回复信'; }, 1600);
      });
      parent.append(copy);
      preview(parent, '向编辑说明意见取舍', l.conflictCoverLetter);
      preview(parent, '修订对照', l.markedDiff);
    }
  }
  function rejectionPanel(parent, s, opts, act) {
    const v = s.rejection || {},
      c = v.cascade || {},
      kind = select(
        parent,
        '拒稿原因',
        [
          ['fit', '范围或优先级'],
          ['quality', '方法或证据'],
        ],
        v.kind
      ),
      reason = field(parent, '编辑决策依据', v.reason, true),
      noveltyOnly = box(parent, '本次分歧仅涉及创新度评价', v.noveltyOnly),
      reports = select(parent, '级联转投随附审稿报告', tri, triValue(c.reportsTravel)),
      listed = select(parent, '推荐刊符合单位目录', tri, triValue(c.unitListed)),
      downgrade = select(parent, '存在降级分流', tri, triValue(c.downgrade));
    const proofs = Object.entries(opts.appealKinds).map(([key, label]) => {
      const old = v.evidence?.find((e) => e.kind === key);
      return {
        kind: key,
        description: field(parent, label + '证据', old?.description),
        reference: field(parent, label + '出处或文件定位', old?.reference),
      };
    });
    parent.append(
      act('评估改投、级联与申诉', 'secondary', 'rejection-triage', () => ({
        kind: kind.value,
        noveltyOnly: noveltyOnly.checked,
        reason: reason.value,
        reportsTravel: optional(reports.value),
        unitListed: optional(listed.value),
        downgrade: optional(downgrade.value),
        evidence: proofs
          .map((x) => ({ kind: x.kind, description: x.description.value, reference: x.reference.value }))
          .filter((x) => x.description || x.reference),
      }))
    );
    for (const route of v.paths || [])
      note(parent, { resubmit: '改投', cascade: '级联', appeal: '申诉' }[route.id] + ' · ' + route.text);
  }
  function galleyPanel(parent, s, opts, act) {
    const v = s.galley || {};
    note(parent, opts.redLine);
    const received = field(parent, '实际收到清样的时间（含时区）', v.receivedAt);
    received.placeholder = 'YYYY-MM-DDThh:mm:ss+08:00';
    parent.append(
      button('以当前时间登记收到清样', () => {
        received.value = new Date().toISOString();
      })
    );
    if (v.deadline) note(parent, '72 小时核对截止 · ' + new Date(v.deadline).toLocaleString());
    const checks = Object.entries(opts.proofItems).map(([k, title]) => [k, box(parent, title, v.checks?.[k])]);
    const authorRows = el('div'),
      authors = [];
    parent.append(authorRows);
    function addAuthor(a = {}) {
      const row = el('div');
      authorRows.append(row);
      const name = field(row, '清样作者姓名', a.name),
        affiliation = field(row, '作者单位', a.affiliation),
        email = field(row, '核对用邮箱', a.email),
        orcid = field(row, 'ORCID', a.orcid);
      const read = () => ({
        name: name.value,
        affiliation: affiliation.value,
        email: email.value,
        orcid: orcid.value,
      });
      authors.push(read);
      row.append(
        button('移除此条核对记录', () => {
          authors.splice(authors.indexOf(read), 1);
          row.remove();
        })
      );
    }
    for (const a of v.authors || []) addAuthor(a);
    parent.append(button('添加作者核对记录', () => addAuthor()));
    const funding = field(parent, '清样基金号及核对依据', v.fundingRef);
    const rows = el('div'),
      queries = [];
    parent.append(rows);
    function add(q = {}) {
      const block = el('div');
      rows.append(block);
      const question = field(block, 'Author Query 原文', q.question),
        answer = field(block, '逐条答复', q.answer, true),
        done = box(block, '本条已答复', q.done);
      const read = () => ({ question: question.value, answer: answer.value, done: done.checked });
      queries.push(read);
      block.append(
        button('移除此条问询', () => {
          queries.splice(queries.indexOf(read), 1);
          block.remove();
        })
      );
    }
    for (const q of v.queries || []) add(q);
    parent.append(button('添加 Author Query', () => add()));
    const oa = select(
        parent,
        '可自存档版本',
        [
          ['', '待核对'],
          ['Preprint', 'Preprint'],
          ['Post-print', 'Post-print / AAM'],
          ['VoR', 'VoR'],
        ],
        v.oaVersion
      ),
      permission = field(parent, '绿色 OA 许可依据及禁运期', v.permission),
      plain = field(parent, '通俗摘要草稿', v.plainSummary, true);
    parent.append(
      act('保存清样核对表', 'secondary', 'galley-checklist', () => ({
        receivedAt: received.value,
        checks: Object.fromEntries(checks.map(([k, v]) => [k, v.checked])),
        authors: authors.map((fn) => fn()),
        fundingRef: funding.value,
        queries: queries.map((fn) => fn()),
        oaVersion: oa.value,
        permission: permission.value,
        plainSummary: plain.value,
      }))
    );
  }
  let lastDoc,
    opened = new Set();
  function panel(doc, act) {
    const identity = doc.folder + '\0' + doc.request;
    if (lastDoc !== identity) {
      opened = new Set();
      lastDoc = identity;
    }
    const current = opened;
    function fold(title, key) {
      const f = el('details');
      f.className = 'doc-revise';
      f.open = current.has(key);
      f.append(el('summary', title));
      f.addEventListener('toggle', () => {
        if (f.isConnected) {
          if (f.open) current.add(key);
          else current.delete(key);
        }
      });
      return f;
    }
    const s = doc.paper.submission || {},
      o = doc.submissionOptions,
      card = fold('投稿与返修', 'root');
    card.classList.add('card');
    const venue = select(
      card,
      '目标刊会规则',
      o.venues,
      s.venueId ||
        doc.paper.rebuttal?.venueId ||
        { nature: 'nature-flagship', ieee: 'ieee-transactions', iclr: 'iclr-2026' }[doc.paper.format] ||
        (o.venues.some(([id]) => id === doc.paper.format) ? doc.paper.format : o.defaultVenue)
    );
    const journals = fold('选刊尽调与预印本', 'journals'),
      cover = fold('一页投稿信', 'cover'),
      rebuttal = fold('审稿意见与返修回复', 'rebuttal'),
      rejection = fold('拒稿后三条路径', 'rejection'),
      galley = fold('录用后 72 小时清样', 'galley');
    card.append(journals, cover, rebuttal, rejection, galley);
    const pre = candidatesPanel(journals, s, o, fold, act, venue);
    coverPanel(cover, s, doc.paper, act, venue, pre);
    rebuttalPanel(rebuttal, doc, act, venue, fold);
    rejectionPanel(rejection, s, o, act);
    galleyPanel(galley, s, o, act);
    return card;
  }
  window.PaperSubmission = { panel };
})();

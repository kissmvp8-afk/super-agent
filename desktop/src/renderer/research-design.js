'use strict';
(() => {
  const make = (tag, value) => {
    const node = document.createElement(tag);
    if (value != null) node.textContent = value;
    return node;
  };
  function details(name, state, key) {
    const box = make('details');
    box.className = 'card doc-revise';
    box.open = !!state[key];
    box.append(make('summary', name));
    box.ontoggle = () => {
      if (box.isConnected) state[key] = box.open;
    };
    return box;
  }
  function field(box, label, input) {
    const row = make('label');
    row.className = 'rs-field';
    input.setAttribute('aria-label', label);
    row.append(make('span', label), input);
    box.append(row);
    return input;
  }
  function input(box, label, state, key, { type = 'text', area = false } = {}) {
    const el = make(area ? 'textarea' : 'input');
    if (!area) el.type = type;
    if (type === 'checkbox') {
      el.checked = !!state[key];
      el.onchange = () => (state[key] = el.checked);
    } else {
      el.value = state[key] ?? '';
      el.oninput = () => (state[key] = el.value);
    }
    return field(box, label, el);
  }
  function select(box, label, choices, state, key) {
    const el = make('select');
    for (const [value, name] of choices) el.add(new Option(name, value));
    el.value = state[key] ?? choices[0]?.[0];
    state[key] = el.value;
    el.onchange = () => (state[key] = el.value);
    return field(box, label, el);
  }
  function action(box, title, fn) {
    const b = make('button', title);
    b.type = 'button';
    b.className = 'secondary small';
    const message = make('span');
    message.setAttribute('role', 'status');
    b.onclick = async () => {
      b.disabled = true;
      message.textContent = '';
      try {
        await fn();
      } catch (e) {
        message.textContent = e.message;
      } finally {
        b.disabled = false;
      }
    };
    box.append(b, message);
    return b;
  }
  const flagLabels = {
    involvesHuman: '人体受试者',
    involvesAnimal: '实验动物',
    involvesSensitivePersonalData: '敏感个人数据',
    involvesHighRiskAlgorithm: '高风险算法',
  };
  function compliance(box, draft, current = {}, screen = null) {
    const state = (draft.ethicsForm ||= structuredClone(current || {}));
    state.ethics ||= {};
    const flagged = Object.keys(flagLabels).filter((k) => screen?.flags?.[k]);
    const approved =
      state.ethics.isFormalApproval && state.ethics.committee && state.ethics.approvalNumber && state.ethics.protocolVersion;
    // The AI already judged the study: a pane that needs the approval number opens by itself.
    if (draft.openEthics == null && flagged.length && !approved) draft.openEthics = true;
    // (6th CartPole run) a pure-simulation study still showed 「伦理批件与资产许可」: when the AI judged nothing needs approval, the
    // pane is about reused assets, and the approval fields fold away under one line (still there if the person disagrees)
    const clear = !flagged.length && screen && screen.by !== 'none' && !approved;
    const pane = details(clear ? '复用资产许可' : '伦理批件与资产许可' + (flagged.length && !approved ? ' · 需要正式批件' : ''), draft, 'openEthics');
    if (screen && screen.by !== 'none')
      pane.append(
        make(
          'p',
          (flagged.length ? 'AI 判断涉及' + flagged.map((k) => flagLabels[k]).join('、') : 'AI 判断不涉及人体、动物或敏感数据') +
            (screen.why ? '：' + screen.why : '') +
            (flagged.length ? '。已替你勾选，取消勾选须写明理由。' : '')
        )
      );
    const ethicsBox = clear ? details('其实涉及人体、动物或敏感数据？展开登记', draft, 'openEthicsFields') : pane;
    for (const [key, label] of [
      ['involvesHuman', '涉及人体受试者'],
      ['involvesAnimal', '涉及实验动物'],
      ['involvesSensitivePersonalData', '涉及敏感个人数据'],
      ['involvesHighRiskAlgorithm', '涉及高风险算法'],
    ])
      input(ethicsBox, label, state, key, { type: 'checkbox' });
    ethicsBox.append(
      make('p', '任一项涉及伦理审批时，立项申报意见函不可替代正式伦理批件，须登记审批机构、正式批件号与方案版本。')
    );
    input(ethicsBox, '审批机构', state.ethics, 'committee');
    input(ethicsBox, '正式批件号', state.ethics, 'approvalNumber');
    input(ethicsBox, '批准的方案版本', state.ethics, 'protocolVersion');
    input(ethicsBox, '已取得正式实施批件', state.ethics, 'isFormalApproval', { type: 'checkbox' });
    if (ethicsBox !== pane) pane.append(ethicsBox);
    if (flagged.length) {
      draft.ethicsOverride ??= screen.override?.reason || '';
      input(pane, '如取消了 AI 勾选的项目，请写明理由', draft, 'ethicsOverride');
    }
    draft.licenseText ??= (state.licenses || []).map((l) => [l.asset, l.spdx, l.role].join(' | ')).join('\n');
    input(pane, '复用资产（每行填写名称 | 许可证 | 用途）', draft, 'licenseText', { area: true });
    box.append(pane);
  }
  function complianceValue(draft) {
    if (!draft.ethicsForm) return {};
    const licenses = (draft.licenseText || '')
      .split('\n')
      .filter((s) => s.trim())
      .map((line) => {
        const [asset, spdx, role] = line.split('|').map((v) => v.trim());
        return { asset, spdx, role };
      });
    return {
      compliance: { ...draft.ethicsForm, licenses },
      ...(draft.ethicsOverride ? { ethicsOverride: draft.ethicsOverride } : {}),
    };
  }
  function research(box, { v, api, request, act, state }) {
    const pane = details('立项预审、功效与预注册', state, 'openDesign'),
      audit = v.methodology?.audit || {};
    if (state.venue == null && v.mockVenue) state.venue = v.mockVenue;
    const venue = select(
      pane,
      '预审轨道',
      (v.mockVenues || []).map((p) => [p.id, p.name]),
      state,
      'venue'
    );
    action(pane, '请另一家 AI 预审', () => act(() => api.researchMockReview(request, venue.value)));
    const review = v.methodology?.mockReview;
    if (audit.mockReview?.status === 'unavailable')
      pane.append(make('p', '自动预审没做成，可手动再试：' + audit.mockReview.reason));
    if (review) {
      pane.append(
        make('p', (audit.mockReview?.auto ? '自动预审 · ' : '') + review.venueId + ' · ' + review.by + ' · 总评 ' + review.overallScore)
      );
      for (const d of review.dimensions) pane.append(make('p', d.id + ' · ' + (d.score ?? '') + ' ' + d.note));
      for (const risk of review.fatalRisks)
        pane.append(make('p', risk.title + ' · ' + risk.why + ' · ' + risk.mitigation));
      pane.append(make('p', review.limitationsCheck));
    }
    const power = details('事前功效与最小可检测效应', state, 'openPower');
    const form = (state.powerForm ||= {
      ...{ kind: 'two-sample-mean', mode: 'size', alpha: 0.05, power: 0.8, dropoutRate: 0, allocationRatio: 1 },
      ...audit.power?.parameters,
    });
    select(
      power,
      '设计',
      [
        ['two-sample-mean', '两组均值'],
        ['two-sample-proportion', '两组比例'],
        ['correlation', '相关性'],
      ],
      form,
      'kind'
    );
    select(
      power,
      '计算目标',
      [
        ['size', '样本量'],
        ['mde', '最小可检测效应'],
      ],
      form,
      'mode'
    );
    for (const [k, label] of [
      ['effectSize', '预期 d 或 r'],
      ['p1', '基线比例 p1'],
      ['p2', '比较组比例 p2'],
      ['perGroup', '可分析样本数（第一组或单队列）'],
      ['alpha', '双侧 α'],
      ['power', '目标功效'],
      ['dropoutRate', '预期脱落率'],
      ['allocationRatio', '第二组与第一组之比'],
    ])
      input(power, label, form, k, { type: 'number' }).step = 'any';
    select(
      power,
      '比例效应方向',
      [
        ['increase', '上升'],
        ['decrease', '下降'],
      ],
      form,
      'direction'
    );
    action(power, '估算并登记', () =>
      act(() =>
        api.researchPowerCalc(
          request,
          Object.fromEntries(
            Object.entries(form)
              .filter(([, v]) => v !== '' && v != null)
              .map(([k, v]) => [k, ['mode', 'kind', 'direction'].includes(k) ? v : Number(v)])
          )
        )
      )
    );
    const result = audit.power?.result;
    if (audit.power?.source === 'ai')
      power.append(make('p', 'AI 按路线图预填' + (audit.power.basis ? ' · 效应量出处：' + audit.power.basis : '') + '，可改参数重新估算'));
    if (result)
      power.append(
        make(
          'p',
          result.mde != null
            ? 'MDE ' + result.mde.toPrecision(4)
            : '分析样本 ' + result.groupSizes.join(' + ') + ' · 含脱落共 ' + result.totalWithDropout
        ),
        make('p', result.disclaimer)
      );
    pane.append(power);
    if (audit.preregistration?.status === 'unavailable')
      pane.append(make('p', '预注册草稿自动冻结失败。请在有结果前核对设计并导出，已有结果后保存的草稿会标明时间。'));
    if (audit.preregistration?.auto)
      pane.append(make('p', '确认路线图时已自动冻结预注册草稿（尚无实验结果），导出即可提交到 OSF'));
    const blind = input(pane, '导出匿名只读稿', state, 'anonymous', { type: 'checkbox' });
    const extra = input(pane, '匿名稿额外隐藏的姓名或机构（每行一项）', state, 'privateTerms', { area: true });
    extra.parentElement.hidden = !blind.checked;
    blind.addEventListener('change', () => {
      extra.parentElement.hidden = !blind.checked;
    });
    action(pane, '导出 OSF / Stage 1 预注册稿', () =>
      act(() =>
        api.researchExportPrereg(request, {
          anonymous: !!state.anonymous,
          extraSensitive: (state.privateTerms || '').split('\n'),
        })
      )
    );
    select(
      pane,
      '跳过的柔性审计',
      [
        ['mockReview', '模拟预审'],
        ['power', '功效估算'],
        ['preregistration', '预注册'],
      ],
      state,
      'skipItem'
    );
    input(pane, '跳过理由', state, 'skipReason');
    action(pane, '记录跳过理由', () =>
      act(() => api.researchDesignUpdate(request, { skip: { item: state.skipItem, reason: state.skipReason } }))
    );
    for (const [key, label] of [
      ['mockReview', '预审'],
      ['power', '功效'],
      ['preregistration', '预注册'],
    ])
      if (audit[key]?.status === 'skipped') pane.append(make('p', label + '已跳过 · ' + audit[key].reason));
    for (const warning of v.methodology?.compliance?.licenseWarnings || []) pane.append(make('p', warning));
    box.append(pane);
  }
  const surveys = new Map();
  async function survey(doc, api, onSaved) {
    const schema = await api.surveyFramingOptions(),
      id = doc.request;
    const state = surveys.get(id) || structuredClone(doc.framing || {});
    surveys.set(id, state);
    state.framework ||= 'engineering';
    state.fields ||= {};
    state.finer ||= {};
    state.gap ||= {};
    state.crossText ??= (state.crossChecks || []).map((c) => [c.query, c.finding, c.source].join(' | ')).join('\n');
    const pane = details('选题压测与检索日志', state, 'open');
    const which = select(
      pane,
      '构题范式',
      Object.keys(schema.frameworks).map((k) => [k, k]),
      state,
      'framework'
    );
    const fields = make('div');
    const draw = () => {
      fields.replaceChildren();
      for (const [k, label] of Object.entries(schema.frameworks[state.framework]))
        input(fields, label, state.fields, k);
    };
    which.onchange = () => {
      state.framework = which.value;
      draw();
    };
    draw();
    pane.append(fields);
    for (const [k, label] of Object.entries(schema.finer)) input(pane, 'FINER · ' + label, state.finer, k);
    select(pane, 'Miles 空白类型', [['', '请选择'], ...Object.entries(schema.gaps)], state.gap, 'type');
    input(pane, '空白依据', state.gap, 'rationale');
    input(pane, '跨词反查（每行填写检索式 | 发现 | 来源）', state, 'crossText', { area: true });
    const save = async (status) => {
      const crossChecks = state.crossText
        .split('\n')
        .filter((s) => s.trim())
        .map((line) => {
          const [query, finding, source] = line.split('|');
          return { query, finding, source };
        });
      await api.surveyFramingUpdate(id, {
        framework: state.framework,
        fields: state.fields,
        finer: state.finer,
        gap: state.gap,
        crossChecks,
        status,
        reason: state.reason,
      });
      await onSaved();
    };
    action(pane, '保存构题草稿', () => save('draft'));
    action(pane, '完成 FINER 压测', () => save('completed'));
    input(pane, '跳过压测的理由', state, 'reason');
    action(pane, '跳过并留档', () => save('skipped'));
    if (doc.framing)
      pane.append(
        make(
          'p',
          { completed: '压测已完成', draft: '构题草稿已保存', skipped: '已跳过 · ' + doc.framing.reason }[
            doc.framing.status
          ]
        )
      );
    if (doc.framing?.by)
      pane.append(make('p', doc.framing.by + ' 已随领域判断起草压测，跨词反查只保留实际执行过的检索；核对后可直接完成'));
    action(pane, '导出 PRISMA-S 检索与纳排记录', () => api.surveyExportPrisma(id));
    const lookup = details('核验 DOI、ISSN 与撤稿记录', state, 'openLookup');
    const sources = await api.academicKeyStatus();
    select(
      lookup,
      '数据源',
      sources.filter((p) => p.enabled).map((p) => [p.id, p.name]),
      state,
      'provider'
    );
    select(
      lookup,
      '核验类型',
      [
        ['doi', 'DOI'],
        ['issn', 'ISSN / 在录状态'],
        ['retraction', 'Retraction Watch 撤稿记录'],
      ],
      state,
      'lookupKind'
    );
    input(lookup, '待核验标识', state, 'identifier');
    const output = make('p');
    output.setAttribute('role', 'status');
    action(lookup, '查询状态', async () => {
      const r = await api.surveyVerifySource(id, {
        kind: state.lookupKind,
        provider: state.provider,
        value: state.identifier,
      });
      output.textContent = !r
        ? '未查到对应记录'
        : [
            r.title || r.issn || r.doi,
            r.sourceProvider,
            r.indexed === true
              ? '已收录'
              : r.indexed === false
                ? '目录未显示当前收录'
                : state.lookupKind === 'issn'
                  ? '当前收录状态未知'
                  : null,
            r.retracted === true ? '有撤稿记录' : state.lookupKind === 'retraction' ? '未发现肯定撤稿记录' : null,
            r.note,
          ]
            .filter(Boolean)
            .join(' · ');
    });
    lookup.append(output);
    pane.append(lookup);
    return pane;
  }
  function keys(container, providers, api, reload, keychain) {
    for (const p of providers.filter((p) => p.keySupported)) {
      const slots = p.id === 'scopus-elsevier' ? [false, true] : [false];
      for (const institution of slots) {
        const row = make('div');
        row.className = 'row';
        const name = p.name + (institution ? ' · Insttoken' : '');
        const configured = institution ? p.institutionTokenConfigured : p.keyConfigured;
        row.append(make('span', name + ' · ' + (configured ? '已配置' : '未配置')));
        if (configured)
          action(row, '移除', async () => {
            await api.academicKeyRemove(p.id, { institution });
            await reload();
          });
        else {
          const key = make('input');
          key.type = 'password';
          key.autocomplete = 'off';
          key.setAttribute('aria-label', name + ' Key');
          row.append(key);
          action(row, '保存', async () => {
            const value = key.value;
            key.value = '';
            await api.academicKeySet(p.id, value, { institution });
            await reload();
          }).disabled = !keychain;
        }
        container.append(row);
      }
    }
  }
  window.ResearchDesign = { compliance, complianceValue, research, survey, keys };
})();

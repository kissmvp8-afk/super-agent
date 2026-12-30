'use strict';
(() => {
  function el(tag, text) {
    const x = document.createElement(tag);
    if (text != null) x.textContent = text;
    return x;
  }
  function fold(text) {
    const d = el('details');
    d.className = 'card doc-revise';
    d.append(el('summary', text));
    return d;
  }
  function field(parent, text, node) {
    const label = el('label', text);
    label.className = 'rs-field';
    label.append(node);
    parent.append(label);
    return node;
  }
  function input(parent, label, value = '', tag = 'input') {
    const n = el(tag);
    n.value = value;
    return field(parent, label, n);
  }
  function choice(parent, label, options, selected) {
    const x = el('select');
    for (const [id, name] of options) x.add(new Option(name, id));
    if (selected != null) x.value = selected;
    return field(parent, label, x);
  }
  function check(parent, label, value) {
    const n = el('input');
    n.type = 'checkbox';
    n.checked = !!value;
    return field(parent, label, n);
  }
  function reporting(doc, act) {
    const data = doc.paper,
      options = doc.reportingOptions,
      card = fold('出版图表与报告规范'),
      group = fold('报告清单');
    for (const def of options.guides) {
      const r = options.reports.find((r) => r.id === def.id),
        part = fold(def.name + ' · ' + (r?.done || 0) + ' / ' + def.count);
      group.append(part);
      part.append(act(r ? '重新核查' : '采用此清单', 'secondary', 'checklist-evaluate', { checklistId: def.id }));
      if (!r) continue;
      part.append(
        act('导出 Markdown 与 JSON', 'link', 'checklist-export', { checklistId: def.id }),
        act('取消选用', 'link', 'checklist-evaluate', { checklistId: def.id, selected: false })
      );
      for (const item of r.items) {
        const row = fold(item.id + ' · ' + item.title + ' · ' + item.status);
        row.append(
          el('p', item.requirement),
          el('p', '机检 ' + item.machineStatus + (item.evidence.length ? ' · ' + item.evidence.join('、') : ''))
        );
        const status = choice(
          row,
          '人工核查',
          [['pending', '待核对'], ['done', '已核对'], ...(item.naAllowed ? [['na', '不适用']] : [])],
          item.human.status
        );
        const ref = input(row, '章节或页码', item.human.sectionRef || ''),
          na = item.naAllowed ? input(row, '不适用理由', item.human.naReason || '') : null;
        const level = item.levels
          ? choice(row, 'TOP 等级', [['', '未选择'], ...Object.entries(item.levels)], item.human.level)
          : null;
        const evidence = level ? input(row, '仓储引用或独立核验凭据', item.human.verification || '') : null;
        row.append(
          act('保存本项', 'link', 'checklist-update', () => ({
            checklistId: def.id,
            itemId: item.id,
            status: status.value,
            sectionRef: ref.value,
            naReason: na?.value || '',
            level: level?.value || null,
            verification: evidence?.value || '',
          }))
        );
        part.append(row);
      }
    }
    card.append(group);
    const cols = choice(
      card,
      '图表刊物栏宽',
      [
        ['single', '单栏'],
        ...(['nature', 'science', 'cell'].includes(data.format) ? [['oneAndHalf', '中间栏宽']] : []),
        ['double', '通栏'],
      ],
      data.figureColumns || 'single'
    );
    card.append(act('应用栏宽', 'link', 'figure-columns', () => ({ cols: cols.value })));
    const hi = fold('Highlights 与 Key Points'),
      publisher = choice(
        hi,
        '出版商',
        [
          ['elsevier', 'Elsevier'],
          ['cell', 'Cell Press'],
          ['agu', 'AGU'],
        ],
        data.highlights?.publisher
      );
    const entries = input(hi, '每行一条 Highlights', (data.highlights?.items || []).join('\n'), 'textarea'),
      counts = el('p');
    const tally = () => {
      counts.textContent = entries.value
        .split('\n')
        .filter((s) => s.trim())
        .map((s, i) => i + 1 + ' · ' + [...s.trim()].length + ' 字符')
        .join('，');
    };
    entries.oninput = tally;
    tally();
    hi.append(
      counts,
      act('核对并保存 Highlights', 'secondary', 'highlights-update', () => ({
        publisher: publisher.value,
        items: entries.value
          .split('\n')
          .map((t) => t.trim())
          .filter(Boolean),
      }))
    );
    card.append(hi);
    const author = fold('作者资格与 CRediT 贡献矩阵'),
      rows = el('div'),
      forms = [];
    rows.className = 'doc-people';   // one added or taken out: the others make room (steady.js)
    function add(person = {}) {
      const box = el('fieldset');
      box.dataset.key = 'person-' + forms.length;
      const name = input(box, '作者姓名', person.name || ''),
        flags = Object.entries(options.icmje).map(([k, v]) => [k, check(box, v, person.icmje?.[k])]);
      const roles = options.roles.map((r) => [r, check(box, r, person.roles?.includes(r))]);
      const remove = el('button', '移除此人');
      remove.type = 'button';
      remove.onclick = () => box.remove();
      box.append(remove);
      rows.append(box);
      forms.push(() =>
        box.isConnected
          ? {
              name: name.value,
              icmje: Object.fromEntries(flags.map(([k, e]) => [k, e.checked])),
              roles: roles.filter(([, e]) => e.checked).map(([k]) => k),
            }
          : null
      );
    }
    for (const p of data.authorship || []) add(p);
    const addBtn = el('button', '添加贡献者');
    addBtn.type = 'button';
    addBtn.onclick = () => add();
    author.append(
      rows,
      addBtn,
      act('保存已填写的确认', 'secondary', 'authorship-update', () => ({
        authors: forms.map((f) => f()).filter(Boolean),
      }))
    );
    card.append(author);
    return card;
  }
  window.PaperReporting = { reporting };
})();

'use strict';
// The coordinator can describe inputs, never supply markup, formulas or actions.
// Shared by the parser, project store and browser so old messages get the same checks.
(() => {
  const words = (s, max) => typeof s === 'string' ? s.replace(/\s+/g, ' ').trim().slice(0, max) : '';
  function clean(raw) {
    const title = words(raw?.title, 48);
    if (!title || !Array.isArray(raw.items) || raw.items.length < 2) return null;
    const { kind } = raw;
    if (kind === 'select' && raw.items.length <= 8) {
      const items = raw.items.map(i => ({ label: words(i?.label, 60), checked: i?.checked === true }));
      if (items.every(i => i.label)) return { kind, title, items };
    }
    if (!['product', 'sum'].includes(kind) || raw.items.length > 5) return null;
    const items = [];
    for (const i of raw.items) {
      const label = words(i?.label, 24);
      if (!label) return null;
      const { min, max, value, step = 1 } = i;
      if (![min, max, value, step].every(n => Number.isFinite(n) && n >= 0 && n <= 1e9)
        || min >= max || value < min || value > max || step <= 0 || step > max - min
        || (max - min) / step > 1e6 || Math.abs((value - min) / step - Math.round((value - min) / step)) > 1e-6) return null;
      items.push({ label, min, max, step, value, unit: words(i.unit, 12) });
    }
    return { kind, title, unit: words(raw.unit, 12), items };
  }

  const fmt = v => String(+v.toPrecision(10));
  const calculate = (kind, values) => kind === 'product' ? values.reduce((a, b) => a * b) : values.reduce((a, b) => a + Number(b), 0);
  const drafts = new Map(); // UI state only, scoped to a project + message across room refreshes
  const node = (tag, cls, text) => {
    const e = document.createElement(tag);
    e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  };
  function render(raw, id, onDraft) {
    const spec = clean(raw);
    if (!spec) return null;
    const { kind, title, items, unit } = spec;
    const multi = kind === 'select';
    const initial = items.map(i => multi ? i.checked : i.value);
    const base = calculate(kind, initial);
    const key = JSON.stringify([id, spec]);
    const values = drafts.get(key) || initial.slice();
    const card = node('section', 'chat-interactive');
    card.setAttribute('aria-label', title);
    const head = node('div', 'ci-row');
    const reset = node('button', 'link small', '重置');
    reset.type = 'button';
    head.append(node('strong', '', title), reset);
    const preview = node('div', 'ci-preview');
    const total = node('output', 'ci-total');
    const info = node('span', 'ci-info');
    const graph = node('div', 'ci-graph');
    graph.setAttribute('aria-hidden', 'true');
    const baseline = node('i', 'ci-base'), current = node('i', 'ci-now');
    graph.append(current, baseline);
    preview.append(total, info, graph);
    card.append(head, preview);
    const controls = items.map((item, i) => {
      const row = node('label', multi ? 'ci-select' : 'ci-adjust');
      const input = node('input', '');
      input.type = multi ? 'checkbox' : 'range';
      input.setAttribute('aria-label', item.label);
      const label = node('span', '', item.label);
      const reading = node('b', '');
      if (multi) row.append(input, label);
      else {
        input.min = item.min; input.max = item.max; input.step = item.step;
        row.append(label, input, reading);
      }
      input.addEventListener('input', () => {
        values[i] = multi ? input.checked : input.valueAsNumber;
        drafts.set(key, values);
        if (drafts.size > 128) drafts.delete(drafts.keys().next().value);
        update();
      });
      card.append(row);
      return { input, reading };
    });
    const foot = node('div', 'ci-row ci-foot');
    const draft = node('button', 'secondary', '带入输入框');
    draft.type = 'button';
    foot.append(node('span', '', '仅预览，发送后再讨论'), draft);
    card.append(foot);
    function update() {
      controls.forEach(({ input, reading }, i) => {
        if (multi) input.checked = values[i];
        else {
          input.value = values[i];
          reading.textContent = fmt(values[i]) + ' ' + items[i].unit;
          input.setAttribute('aria-valuetext', reading.textContent);
        }
      });
      const value = calculate(kind, values);
      total.textContent = multi ? '已选 ' + value + ' / ' + items.length : '预计 ' + fmt(value) + ' ' + unit;
      info.textContent = multi ? '可多选' : values.map(fmt).join(kind === 'sum' ? ' + ' : ' × ') + '　初始 ' + fmt(base) + ' ' + unit;
      const scale = multi ? items.length : Math.max(base, value) * 1.15 || 1;
      current.style.width = (value / scale * 100) + '%';
      baseline.style.left = (base / scale * 100) + '%';
      baseline.hidden = multi;
      reset.disabled = initial.every((v, i) => values[i] === v);
      draft.disabled = multi && !value;
    }
    reset.onclick = () => { drafts.delete(key); values.splice(0, values.length, ...initial); update(); };
    draft.onclick = () => {
      const description = multi ? items.filter((_, i) => values[i]).map(i => i.label).join('、')
        : items.map((item, i) => item.label + ' ' + fmt(values[i]) + item.unit).join('，') + '，' + total.textContent;
      onDraft('关于「' + title + '」，我选了' + description + '。这个方案有哪些取舍？');
    };
    update();
    return card;
  }
  if (typeof module !== 'undefined') module.exports = { clean, calculate };
  if (typeof window !== 'undefined') window.ChatInteractive = { render };
})();

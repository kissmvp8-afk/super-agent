'use strict';
// 「补充资料」一格（2026-12-26 从研究页和报告页各一份合成一份）：写一句、导入本地资料（每份一颗签，能移除），两样都空时不能交。
//   MaterialSupply.box({ api, el, button, draft, placeholder, label, compact, busy(), submit, onError(error), onNote(words) }) → node
//   draft { note, files }：写到一半的话和导入的资料，由那一页自己留着，重画时还在。submit：交出去的那颗按钮，由那一页给（点了做什么、忙时怎样各页自己管）。
//   compact：路线图底下那一条，一行里排开，回车就交。
window.MaterialSupply = (() => {
  const PICK = '导入本地资料（PDF/文档/数据）';
  const empty = draft => !draft.note.trim() && !draft.files.length;

  function box({ api, el, button, draft, placeholder, label = '补充资料或说明', compact = false, busy = () => false, submit, onError, onNote = () => {} }) {
    const node = el('div', 'material-supply'), text = el('textarea'), files = el('div', 'material-files'), bar = el('div', 'rs-actions');
    Object.assign(text, { rows: compact ? 1 : 2, maxLength: 2000, value: draft.note, placeholder });
    text.setAttribute('aria-label', label);
    submit.classList.add('material-send');
    const sync = () => { submit.disabled = busy() || empty(draft); };
    const icon = (name, plain) => (window.Icon ? window.Icon(name) : plain);
    function drawFiles() {
      files.replaceChildren(...draft.files.map((file, i) => {
        const chip = el('span', 'material-chip', file);
        const drop = button('', 'chip-x', () => { draft.files.splice(i, 1); drawFiles(); sync(); });
        drop.append(icon('x', '×'));
        drop.setAttribute('aria-label', '移除 ' + file);
        chip.append(drop);
        return chip;
      }));
    }
    text.addEventListener('input', () => { draft.note = text.value; sync(); });
    if (compact) text.addEventListener('keydown', e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); submit.click(); } });
    if (api.importFloorMaterial) {
      const pick = button(compact ? '' : PICK, compact ? 'material-pick' : 'link', async () => {
        try {
          const got = await api.importFloorMaterial();
          if (got?.note) onNote(got.note);
          if (got && !got.canceled && got.relPath && !draft.files.includes(got.relPath)) { draft.files.push(got.relPath); drawFiles(); sync(); }
        } catch (error) { onError(error); }
      });
      if (compact) { pick.append(icon('plus', '+')); pick.title = PICK; pick.setAttribute('aria-label', PICK); }
      bar.append(pick);
    }
    drawFiles();
    sync();
    bar.append(submit);
    node.append(text, files, bar);
    return node;
  }
  return { box, empty };
})();

'use strict';
// 复制（2027-01-02）：沙盒页面里 navigator.clipboard 一律被拒绝；聊天里复制的是 AI 说的话，不是它下面那张卡片的问题。
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { page, settled } = require('./mini-dom');

const read = name => fs.readFileSync(path.join(__dirname, '..', 'src', 'renderer', name), 'utf8').replace(/\r\n/g, '\n');
// allow: what the browser says to execCommand('copy'); web: what it says to writeText, as main.js has it: no
function desk({ allow = true, web = async () => { throw new Error('NotAllowedError'); } } = {}) {
  const p = page(), box = { text: '我之前复制的提问', asked: 0 };
  p.document.execCommand = what => {
    assert.equal(what, 'copy');
    const at = p.document.activeElement;
    if (allow && at.tagName === 'TEXTAREA') box.text = at.value.slice(at.selectionStart, at.selectionEnd);
    return allow;
  };
  p.window.navigator.clipboard = { writeText: async text => { box.asked++; await web(text); box.text = text; } };
  p.run(read('copy-text.js'));
  return { ...p, box };
}

test('the words reach the clipboard although the page may not use navigator.clipboard, and the page is left as it was', async () => {
  const s = desk(), field = s.document.createElement('input'), set = [];
  s.document.body.append(field);
  field.focus();
  await s.window.CopyText.copy('第一行\n第二行');
  assert.deepEqual([s.box.text, s.box.asked], ['第一行\n第二行', 0]);
  assert.equal(s.document.activeElement, field);
  assert.equal(s.document.body.querySelector('textarea'), null);
  const button = s.document.createElement('button');   // and words marked on the page stay marked
  s.document.body.append(button);
  button.focus();
  s.window.getSelection = () => ({ rangeCount: 1, anchorNode: 'a', anchorOffset: 1, focusNode: 'b', focusOffset: 2, setBaseAndExtent: (...a) => set.push(a) });
  await s.window.CopyText.copy('x');
  assert.deepEqual(set, [['a', 1, 'b', 2]]);
});

test('the other way is tried when the first fails; neither: it says so, and so does nothing to copy', async () => {
  const second = desk({ allow: false, web: async () => {} });
  await second.window.CopyText.copy('正文');
  assert.deepEqual([second.box.text, second.box.asked], ['正文', 1]);
  const none = desk({ allow: false });
  await assert.rejects(none.window.CopyText.copy('正文'), /NotAllowed/);
  assert.equal(none.document.body.querySelector('textarea'), null);
  await assert.rejects(desk().window.CopyText.copy(''), /没有可以复制/);
});

test('inside an open dialog the words are selected in that dialog, where the focus may go', async () => {
  const s = desk(), dialog = s.document.createElement('dialog'), button = s.document.createElement('button');
  dialog.setAttribute('open', '');
  s.document.body.append(dialog);
  dialog.append(button);
  button.focus();
  const inside = s.document.execCommand;
  s.document.execCommand = what => { assert.ok(s.document.activeElement.closest('dialog')); return inside(what); };
  await s.window.CopyText.copy('正文');
  assert.equal(s.box.text, '正文');
});

test('the page loads it before those who use it, and nobody writes to the clipboard by himself', () => {
  const html = read('index.html');
  for (const name of ['code-viewer.js', 'paper-submission.js', 'project-hub-view.js']) {
    assert.ok(html.indexOf('"copy-text.js"') > 0 && html.indexOf('"copy-text.js"') < html.indexOf('"' + name + '"'), name);
    assert.match(read(name), /CopyText\.copy\(/, name);
    assert.doesNotMatch(read(name), /clipboard\??\.writeText/, name);
  }
});

// ---- 聊天里的「复制这段话」 ----
// the buttons under a message, as project-hub-view.js ships them
function room(records = [], options) {
  const s = desk(options), source = read('project-hub-view.js');
  const from = source.indexOf('  const recordOf = '), to = source.indexOf('  function renderProjectHub() {');
  assert.ok(from > 0 && to > from);
  const el = (tag, cls, text) => { const n = s.document.createElement(tag); if (cls) n.className = cls; if (text !== undefined) n.textContent = text; return n; };
  Object.assign(s.window, { el, roomRecords: () => records, pinButton: () => el('button', 'room-pin'), Icon: () => el('svg'),
    IconButton: (_icon, label, onClick, cls) => { const b = el('button', cls); b.title = label; b.addEventListener('click', onClick); return b; } });
  const { messageActs, saidIn } = s.run('(() => {' + source.slice(from, to) + '; return { messageActs, saidIn }; })()');
  const message = (id, ...parts) => { const n = el('div', 'hub-msg has-ava'); n.dataset.id = id; n.append(...parts); s.document.body.append(n); n.append(messageActs(n, () => null)); return n; };
  const copied = async n => { const b = n.querySelector('.msg-copy'); b.click(); await settled(); return [s.box.text, b.title]; };
  const card = question => { const c = el('div', 'decision-card'); c.append(el('p', 'question', question)); return c; };
  return { ...s, el, message, copied, card, saidIn };
}

test('with a card under it, what the 总管 said is copied and not the question on the card', async () => {
  const s = room([{ id: 'm1', text: '查了三家，都能用。' }]);
  const n = s.message('m1', s.el('div', 'hub-msg-text', '查了三家，都能用。截止 18:00'), s.card('按钮用什么颜色？'));
  assert.deepEqual(await s.copied(n), ['查了三家，都能用。截止 18:00', '已复制'], 'a time in the words is theirs');
  assert.deepEqual(await s.copied(s.message('m2', s.card('按钮用什么颜色？'))), ['按钮用什么颜色？', '已复制'], 'only a card: its question');
});

test('neither the time stamp nor the folded steps are copied, and an answer with blocks gives all its words', async () => {
  const full = '结论：可行。\n\n- 第一条\n- 第二条', s = room([{ id: 'floor:1', text: full }]);
  const body = (...parts) => { const t = s.el('div', 'hub-msg-text'); t.append(...parts, s.el('span', 'room-time', '09:41')); return t; };
  const steps = () => s.el('div', 'ws-fold', '用了 3 步 · 12 秒查资料');
  assert.deepEqual(await s.copied(s.message('floor:1', body(steps(), s.el('div', 'answer-slot', '结论：可行。选项 1 选项 2')))), [full, '已复制'], 'a floor');
  assert.deepEqual(await s.copied(s.message('m9', body(steps(), s.el('div', 'answer-slot', '只在屏幕上的话')))), ['只在屏幕上的话', '已复制'], 'not in the record yet');
  const plain = s.message('m3', body('就这一句'));
  assert.deepEqual(await s.copied(plain), ['就这一句', '已复制']);
  assert.equal(s.saidIn(plain), '就这一句', 'what is pinned to the board');
  assert.ok(plain.querySelector('.room-time'), 'the message itself keeps its stamp');
});

test('a report is copied with its headline', async () => {
  const s = room([{ id: 'r', text: '今天做完两件。还剩一件在查。' }]), card = s.el('div', 'rep-card');
  card.append(s.el('div', 'rep-head', '今天做完两件。'), s.el('div', 'hub-msg-text', '还剩一件在查。'));
  assert.deepEqual(await s.copied(s.message('r', card)), ['今天做完两件。还剩一件在查。', '已复制']);
});

test('nothing reached the clipboard: the button says 没能复制', async () => {
  const s = room([], { allow: false });
  assert.deepEqual(await s.copied(s.message('m1', s.el('div', 'hub-msg-text', '正文'))), ['我之前复制的提问', '没能复制']);
});

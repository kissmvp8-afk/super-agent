'use strict';
// 决定卡片 (docs/desktop-decision-cards.md): what waits for the person is one question, two to four options with one sentence each on
// what happens, and the recommended one. A card that can be undone and has a clear recommendation does not stop the work: the
// module goes on as recommended and the card stays open until the person answers it. The computer, the phone and the 待你处理 board
// read the cards from the same place (the work ledger, super_agent/local_work.py) through these helpers.

const MAX_CARDS = 20;
const STATUSES = new Set(['waiting', 'going', 'answered', 'dropped']);
const words = (value, max) => String(value ?? '').slice(0, max);

// One card as the pages may show it: only known fields, bounded lengths.
function cardView(c) {
  if (!c || typeof c !== 'object' || !Number.isSafeInteger(c.number) || !Number.isSafeInteger(c.module) || !STATUSES.has(c.status)) return null;
  const options = (Array.isArray(c.options) ? c.options : []).slice(0, 4)
    .map(o => ({ label: words(o && o.label, 40), consequence: words(o && o.consequence, 200) })).filter(o => o.label);
  if (options.length < 2) return null;
  const recommended = Number.isInteger(c.recommended) && c.recommended >= 0 && c.recommended < options.length ? c.recommended : 0;
  return {
    number: c.number, module: c.module, question: words(c.question, 300), why: words(c.why, 600), options, recommended,
    reversible: c.reversible === true, status: c.status, going: c.status === 'going', open: c.status === 'going' || c.status === 'waiting',
    chosen: Number.isInteger(c.chosen) ? c.chosen : null, reason: c.reason ? words(c.reason, 500) : null,
  };
}

// The cards still open on a request (its work state), oldest first.
function openCards(state) {
  return (Array.isArray(state && state.decisions) ? state.decisions : []).map(cardView).filter(c => c && c.open).slice(0, MAX_CARDS);
}

// The 待你处理 entries for cards that went on as recommended (a card that waits stops its module, which the board already lists as
// 等你验收; listing it twice would ask the same thing twice).
function goingNeeds(item) {
  return (Array.isArray(item && item.decisions) ? item.decisions : []).map(cardView).filter(c => c && c.going).slice(0, MAX_CARDS)
    .map(c => ({
      kind: 'decision', card: c.number, module: c.module, words: '已按推荐「' + c.options[c.recommended].label + '」先做了，等你确认',
      text: c.question, options: c.options, recommended: c.recommended,
    }));
}

// The person's answer, checked before it goes to the ledger: choice 1 and up needs a sentence of why.
function cleanAnswer(card, choice, reason) {
  if (!Number.isSafeInteger(card) || card < 1 || !Number.isInteger(choice) || choice < 0 || choice > 3) throw new Error('请求格式不对');
  if (choice === 0) return { card, choice, reason: null };
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (!why) throw new Error('请写一下哪里不行');
  if (why.length > 500) throw new Error('写得太长了（最多 500 字）');
  return { card, choice, reason: why };
}

module.exports = { MAX_CARDS, cardView, openCards, goingNeeds, cleanAnswer };

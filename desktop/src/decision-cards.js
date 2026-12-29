'use strict';
// 决定卡片 (docs/desktop-decision-cards.md): what waits for the person is one question, two to four options with one sentence each on
// what happens, and the recommended one. A card that can be undone and has a clear recommendation does not stop the work: the
// module goes on as recommended and the card stays open until the person answers it. The computer, the phone and the 待你处理 board
// read the cards from the same place (the work ledger, super_agent/local_work.py) through these helpers.
//
// 实例澄清（1B, docs/evolution-dod.md）: a sentence of the request that can be read several ways is asked about with concrete examples, not
// with the readings themselves. The readings come as plain data (exampleSpec), nextExample picks the example that tells the most of the
// ones still standing apart, and what the person answered becomes one readable rule plus examples that can be played back (acceptance).
// Nothing is asked when one reading is left. Only numbers and named choices fit in here: how something looks never becomes a check.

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
    ...(exampleView(c.example) ? { example: exampleView(c.example) } : {}),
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

// ---- 实例澄清 -------------------------------------------------------------------------------------------------------------------------
const NEITHER = '都不对', INPUTS_MAX = 3, GRID_MAX = 5000, RULES_MAX = 6;
const OPS = { '>=': [(a, b) => a >= b, '≥'], '>': [(a, b) => a > b, '>'], '<=': [(a, b) => a <= b, '≤'], '<': [(a, b) => a < b, '<'], '=': [(a, b) => a === b, '='] };
const line = (value, max) => words(value, max * 4).replace(/\s+/g, ' ').trim().slice(0, max);

// What a card says about its example, as every page and the log may show it.
function exampleView(e) {
  if (!e || typeof e !== 'object' || !line(e.given, 200)) return null;
  return { topic: line(e.topic, 24), given: line(e.given, 200), result: line(e.result, 60), when: line(e.when, 200) };
}

// The readings of one sentence, checked: { topic, inputs: [{ name, unit, from, to } | { name, choices }], results: [two],
// when (optional): what it is about, in a few words; rules: [{ text, if: [{ sum: { input: times }, op, value } | { input, value }], result, otherwise }], known: [{ given, result }] }.
function exampleSpec(raw) {
  const bad = message => { throw new Error(message); };
  const topic = line(raw?.topic, 24);
  if (!topic) bad('请写 topic：这条规则叫什么，十来个字以内');
  const inputs = (Array.isArray(raw.inputs) ? raw.inputs : []).map(i => {
    const name = line(i?.name, 16), choices = Array.isArray(i?.choices) ? i.choices.map(c => line(c, 16)) : null;
    if (!name) bad('inputs 里每一项都要有 name');
    if (choices) {
      if (choices.length < 2 || choices.length > 8 || choices.some(c => !c) || new Set(choices).size !== choices.length) bad('「' + name + '」的 choices 要有 2 到 8 个不同的值');
      return { name, choices };
    }
    if (!Number.isSafeInteger(i.from) || !Number.isSafeInteger(i.to) || i.from >= i.to) bad('「' + name + '」要写整数的 from 和 to，或者写 choices');
    return { name, unit: line(i.unit, 6), from: i.from, to: i.to };
  });
  if (!inputs.length || inputs.length > INPUTS_MAX || new Set(inputs.map(i => i.name)).size !== inputs.length) bad('inputs 要有 1 到 ' + INPUTS_MAX + ' 项，名字不能重复');
  if (inputs.reduce((n, i) => n * (i.choices ? i.choices.length : i.to - i.from + 1), 1) > GRID_MAX) bad('inputs 的范围太大了，收到分界点附近就够');
  const results = (Array.isArray(raw.results) ? raw.results : []).map(r => line(r, 18));
  if (results.length !== 2 || results.some(r => !r || r === NEITHER) || results[0] === results[1]) bad('results 要正好写两种不同的结果');
  const byName = new Map(inputs.map(i => [i.name, i]));
  const rules = (Array.isArray(raw.rules) ? raw.rules : []).map(r => {
    const text = line(r?.text, 60);
    if (!text) bad('每种理解都要有 text：一句大白话');
    const conditions = (Array.isArray(r.if) ? r.if : []).map(c => {
      const chosen = c?.sum === undefined && byName.get(c?.input);
      if (chosen?.choices) { if (!chosen.choices.includes(c.value)) bad('「' + chosen.name + '」没有这个值'); return { input: chosen.name, value: c.value }; }
      const sum = Object.entries(c?.sum && typeof c.sum === 'object' ? c.sum : {});
      if (!sum.length || sum.some(([n, k]) => !byName.has(n) || byName.get(n).choices || !Number.isSafeInteger(k) || !k)) bad('「' + text + '」的条件里，sum 要写 {输入的名字: 乘几}');
      if (!Object.hasOwn(OPS, c.op) || !Number.isFinite(c.value)) bad('「' + text + '」的条件要有 op（>=、>、<=、<、=）和数字 value');
      return { sum: Object.fromEntries(sum), op: c.op, value: c.value };
    });
    if (!conditions.length || conditions.length > 4) bad('「' + text + '」要有 1 到 4 个条件');
    if (!results.includes(r.result) || !results.includes(r.otherwise) || r.result === r.otherwise) bad('「' + text + '」的 result 和 otherwise 要是 results 里的两种');
    return { text, if: conditions, result: r.result, otherwise: r.otherwise };
  });
  if (!rules.length || rules.length > RULES_MAX) bad('rules 要有 1 到 ' + RULES_MAX + ' 种理解');
  const spec = { topic, inputs, results, rules, when: line(raw.when, 60) };
  const known = (Array.isArray(raw.known) ? raw.known : []).slice(0, 5).map(k => {
    if (!inside(inputs, k?.given) || !results.includes(k.result)) bad('known 要写全每个输入的值和结果，都在上面写的范围里');
    return { given: pickInputs(inputs, k.given), result: k.result };
  });
  return { ...spec, known };
}
const inside = (inputs, given) => Boolean(given) && typeof given === 'object'
  && inputs.every(i => Object.hasOwn(given, i.name) && (i.choices ? i.choices.includes(given[i.name]) : Number.isSafeInteger(given[i.name]) && given[i.name] >= i.from && given[i.name] <= i.to));
const pickInputs = (inputs, given) => Object.fromEntries(inputs.map(i => [i.name, given[i.name]]));

// What a reading says about one example.
const resultOf = (rule, given) => (rule.if.every(c => (c.sum ? OPS[c.op][0](Object.entries(c.sum).reduce((n, [name, k]) => n + k * given[name], 0), c.value) : given[c.input] === c.value)) ? rule.result : rule.otherwise);

function* examplesOf(inputs, given = {}) {
  if (!inputs.length) { yield given; return; }
  const [i, ...rest] = inputs;
  if (i.choices) for (const c of i.choices) yield* examplesOf(rest, { ...given, [i.name]: c });
  else for (let n = i.from; n <= i.to; n += 1) yield* examplesOf(rest, { ...given, [i.name]: n });
}
// How much there is to take in: fewer inputs that matter first, then smaller numbers. A choice counts from its first value.
function weight(inputs, given) {
  let used = 0, size = 0;
  for (const i of inputs) { const n = i.choices ? i.choices.indexOf(given[i.name]) : Math.abs(given[i.name]); if (n) used += 1; size += n; }
  return [used, size];
}
const simpler = (a, b) => a[0] - b[0] || a[1] - b[1];
// The simplest example that ok() takes and score() likes best (lowest), or null.
function findExample(inputs, score) {
  let best = null;
  for (const given of examplesOf(inputs)) {
    const s = score(given);
    if (s === null) continue;
    const w = weight(inputs, given);
    if (!best || s < best.s || (s === best.s && simpler(w, best.w) < 0)) best = { given, s, w };
  }
  return best && best.given;
}

const standing = (spec, answers = []) => spec.rules.filter(r => [...spec.known, ...answers].every(a => resultOf(r, a.given) === a.result));

// The example to ask about next: the one after which the fewest readings are left in the worse case. null: nothing left to ask.
function nextExample(spec, answers = []) {
  const left = standing(spec, answers);
  if (left.length < 2) return null;
  return findExample(spec.inputs, given => {
    const n = left.filter(r => resultOf(r, given) === spec.results[0]).length;
    return n && n < left.length ? Math.max(n, left.length - n) : null;
  });
}

const givenWords = (inputs, given) => inputs.map(i => i.name + ' ' + given[i.name] + (i.choices || !i.unit ? '' : ' ' + i.unit)).join('、');
const rangeWords = inputs => inputs.map(i => i.name + ' ' + (i.choices ? i.choices.join(' / ') : i.from + ' 到 ' + i.to + (i.unit ? ' ' + i.unit : ''))).join('、');
const whenWords = spec => (spec.when ? spec.when + '；' : '') + '核对的范围是' + rangeWords(spec.inputs);
const cardWords = e => ['例子：' + e.given, '结果：' + e.result, '适用条件：' + e.when].join('\n');

// The card for one example: the results are the buttons, 都不对 stands beside them (free: the one that takes the person's own words).
function exampleCard(spec, given, answers = []) {
  const left = standing(spec, answers), when = whenWords(spec);
  const means = r => '选「' + r + '」，就是' + left.filter(x => resultOf(x, given) === r).map(x => x.text).join('，或者');
  const at = givenWords(spec.inputs, given);
  return { message: at + '：' + spec.results.join('还是') + '？', buttons: [...spec.results, NEITHER], free: spec.results.length,
    detail: cardWords({ given: at, result: spec.results.map(means).join('；'), when }),
    example: exampleView({ topic: spec.topic, given: at, when }) };
}

// One reading is left (or those left say the same everywhere): the rule in words, and examples to play back. said: the person answered this
// one; the others follow from the rule, one for each reading that was turned down. null while there is still something to ask.
function acceptance(spec, answers = []) {
  const left = standing(spec, answers);
  if (!left.length || nextExample(spec, answers)) return null;
  const rule = left[0], seen = new Set(), cases = [];
  const add = (given, expect, said) => { const key = JSON.stringify(given); if (!given || seen.has(key)) return; seen.add(key); cases.push({ given, text: givenWords(spec.inputs, given), expect, ...(said ? { said: true } : {}) }); };
  for (const a of [...spec.known, ...answers]) add(pickInputs(spec.inputs, a.given), a.result, true);
  for (const other of spec.rules) {
    if (left.includes(other)) continue;
    const given = findExample(spec.inputs, g => (resultOf(other, g) !== resultOf(rule, g) && !seen.has(JSON.stringify(g)) ? 0 : null));
    if (given) add(given, resultOf(rule, given), false);
  }
  for (const r of spec.results) {   // both sides of the line, or something that always says the same would pass
    if (!cases.some(c => c.expect === r)) add(findExample(spec.inputs, g => (resultOf(rule, g) === r ? 0 : null)), r, false);
  }
  return { topic: spec.topic, words: rule.text, formula: formula(rule), when: whenWords(spec), inputs: spec.inputs, results: spec.results, rule, cases };
}
const formula = rule => rule.if.map(c => {
  if (!c.sum) return c.input + '是' + c.value;
  return Object.entries(c.sum).map(([n, k], i) => (k < 0 ? (i ? ' − ' : '−') : i ? ' + ' : '') + (Math.abs(k) === 1 ? '' : Math.abs(k) + ' × ') + n).join('') + ' ' + OPS[c.op][1] + ' ' + c.value;
}).join('，并且') + ' → ' + rule.result + '；其他 → ' + rule.otherwise;

// Where a new decision says something else than the one that stands (accept: acceptance()), simplest first. [] when they agree.
// Two that are not about the same things can only be compared by what they say.
function differences(old, next) {
  const same = old.inputs.length === next.inputs.length && old.inputs.every(i => next.inputs.some(j => j.name === i.name && Boolean(i.choices) === Boolean(j.choices)));
  const row = (given, was, now) => ({ given, was, now });
  if (!same) return old.words === next.words ? [] : [row('', old.words, next.words)];
  const out = [], keys = new Set();
  const look = given => {
    const was = resultOf(old.rule, given), now = resultOf(next.rule, given), at = givenWords(next.inputs, given);
    if (was !== now && !keys.has(at)) { keys.add(at); out.push(row(at, was, now)); }
  };
  const first = findExample(next.inputs, g => (resultOf(old.rule, g) !== resultOf(next.rule, g) ? 0 : null));
  if (first) look(first);
  for (const c of [...old.cases, ...next.cases]) look(c.given);
  return out.slice(0, 3);
}
// The card for that: the old one stands unless the person says otherwise.
function conflictCard(old, next, diff) {
  const d = diff[0];
  return { message: '「' + next.topic + '」和你之前定的不一样，要改吗？', buttons: ['保留原来的', '改成这次的'], cancelId: 0, recommended: 0,
    detail: '原来：' + old.words + '\n这次：' + next.words + '\n' + cardWords({ given: d.given || '写法不同，没法拿同一个例子比', result: '原来 ' + d.was + '，这次 ' + d.now, when: next.when }),
    example: exampleView({ topic: next.topic, given: d.given || next.words, result: '原来 ' + d.was + '，这次 ' + d.now, when: next.when }) };
}

module.exports = { MAX_CARDS, NEITHER, cardView, openCards, goingNeeds, cleanAnswer, exampleView, exampleSpec, resultOf, nextExample, standing, exampleCard, acceptance, differences, conflictCard };
